-- ============================================================================
-- M&Q DESIGNER — Agenda: status, liberação de vaga, reagendamento e cancelamento
--
-- Contrato desta migração (nomes fixos para Backend e Frontend):
--   • appointments.status: 10 valores exatos
--   • appointments.booking_origin: 7 valores exatos
--   • appointments.cancelled_at / cancelled_by / cancellation_reason / slot_released
--   • get_available_slots e mq_slot_check: ocupam só 'confirmed' e 'in_progress'
--   • admin_reschedule_appointment(...)
--   • admin_cancel_appointment(...)
--
-- Nomes reais do banco usados aqui:
--   appointments.pre_registered_client_id  (o contrato chama de pre_client_id)
--   pre_registration_tokens.pre_registered_client_id
--
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de: 20261208000000_etapa4_motor_agendamentos.sql
--             20261208010000_reconcilia_pre_cadastro_rpcs.sql
--             20261209000000_pre_cadastro_canais_whatsapp_instagram.sql
--             20261209010000_claim_arquiva_pre_cadastro.sql
-- ============================================================================

-- ============================================================================
-- 1. STATUS, ORIGEM, COLUNAS DE CANCELAMENTO E LIBERAÇÃO DE VAGA
-- ============================================================================

-- 1.1 Status exatamente com os 10 valores do contrato.
--     Linhas antigas em 'pending'/'cancelled' são convertidas antes do CHECK.
update public.appointments set status = 'confirmed' where status = 'pending';
update public.appointments set status = 'cancelled_by_admin' where status = 'cancelled';

alter table public.appointments
  drop constraint if exists appointments_status_check;

alter table public.appointments
  add constraint appointments_status_check check (
    status in (
      'confirmed',
      'in_progress',
      'completed',
      'cancelled_in_time',
      'cancelled_by_admin',
      'rescheduled',
      'missed_deadline',
      'suspended',
      'cancelled_after_suspension',
      'no_show'
    )
  );

-- 1.2 Origem da reserva com os 7 valores do contrato.
alter table public.appointments
  drop constraint if exists appointments_booking_origin_check;

alter table public.appointments
  add constraint appointments_booking_origin_check check (
    booking_origin in (
      'standard',
      'rescheduled',
      'missed_deadline_queue',
      'admin_for_registered',
      'admin_for_preregistered',
      'late_reschedule_by_admin',
      'admin_rescheduled_preregistered'
    )
  );

-- 1.3 Colunas de cancelamento e liberação de vaga.
alter table public.appointments
  add column if not exists cancelled_at timestamptz;

alter table public.appointments
  add column if not exists cancelled_by uuid;

alter table public.appointments
  add column if not exists cancellation_reason text;

alter table public.appointments
  add column if not exists slot_released boolean not null default false;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'appointments_cancelled_by_fkey'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_cancelled_by_fkey
      foreign key (cancelled_by) references public.profiles (id)
      on delete set null;
  end if;
end
$migration$;

-- 1.4 A vaga única vale só para agendamentos ativos.
drop index if exists public.appointments_active_slot_unique;

create unique index if not exists appointments_active_slot_unique
  on public.appointments (scheduled_date, start_time)
  where status in ('confirmed', 'in_progress');

-- 1.5 Agenda pública: só 'confirmed' e 'in_progress' ocupam o horário.
create or replace function public.get_available_slots(
  p_date date,
  p_service_id uuid
)
returns table (start_time time, end_time time, period text)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_duration integer;
  v_buffer integer;
  v_allowed text[];
  v_step integer;
  v_dow integer;
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
  v_period text;
  v_period_start time;
  v_period_end time;
  v_cursor time;
  v_end time;
begin
  select
    s.duration_minutes,
    coalesce(s.buffer_minutes, 0),
    s.allowed_periods
  into v_duration, v_buffer, v_allowed
  from public.services s
  where s.id = p_service_id
    and coalesce(s.is_published, true);

  if v_duration is null then
    raise exception 'Serviço não encontrado ou indisponível para agendamento.'
      using errcode = 'P0002';
  end if;

  v_duration := greatest(15, v_duration);
  v_buffer := greatest(0, v_buffer);

  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  select greatest(15, least(120, coalesce(slot_interval_minutes, 30)))
  into v_step
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_step := coalesce(v_step, 30);

  if p_date < v_now::date then
    return;
  end if;

  v_dow := extract(dow from p_date)::integer;

  for v_period, v_period_start, v_period_end in
    select ap.period_name, ap.start_time, ap.end_time
    from public.availability_periods ap
    where ap.day_of_week = v_dow
      and ap.is_active
      and ap.period_name = any (v_allowed)
    order by ap.start_time
  loop
    if exists (
      select 1
      from public.blocked_times b
      where p_date between b.start_date and b.end_date
        and (
          b.block_type = 'full_day'
          or (b.block_type = 'period' and b.period_name = v_period)
        )
    ) then
      continue;
    end if;

    v_cursor := v_period_start;

    while v_cursor < v_period_end loop
      v_end := v_cursor + (v_duration || ' minutes')::interval;

      if v_end <= v_cursor or v_end > v_period_end then
        exit;
      end if;

      if p_date = v_now::date and v_cursor < v_now::time then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      -- Só 'confirmed' e 'in_progress' ocupam. Cancelado/reagendado libera.
      if exists (
        select 1
        from public.appointments a
        left join public.services svc on svc.id = a.service_id
        where a.appointment_date = p_date
          and a.status in ('confirmed', 'in_progress')
          and v_cursor < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
          and a.start_time < (v_end + (v_buffer || ' minutes')::interval)
      ) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      if exists (
        select 1
        from public.blocked_times b
        where p_date between b.start_date and b.end_date
          and b.block_type = 'custom_slot'
          and v_cursor < b.end_time
          and b.start_time < v_end
      ) then
        v_cursor := v_cursor + (v_step || ' minutes')::interval;
        continue;
      end if;

      start_time := v_cursor;
      end_time := v_end;
      period := v_period;
      return next;

      v_cursor := v_cursor + (v_step || ' minutes')::interval;
    end loop;
  end loop;
end;
$function$;

-- 1.6 Checagem usada pelo painel: mesma regra de ocupação.
create or replace function public.mq_slot_check(
  p_date date,
  p_start time,
  p_end time,
  p_service_id uuid,
  p_exclude_appointment_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'public'
as $function$
declare
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
  v_dow integer;
  v_period text;
  v_allowed text[];
  v_buffer integer := 0;
begin
  if p_date < v_now::date then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;
  if p_date = v_now::date and p_start < v_now::time then
    return jsonb_build_object('ok', false, 'code', 'past_time');
  end if;
  if p_service_id is not null then
    select s.allowed_periods, coalesce(s.buffer_minutes, 0)
    into v_allowed, v_buffer
    from public.services s where s.id = p_service_id;
  end if;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;
  v_dow := extract(dow from p_date)::integer;
  select ap.period_name into v_period
  from public.availability_periods ap
  where ap.day_of_week = v_dow and ap.is_active
    and ap.period_name = any (v_allowed)
    and p_start >= ap.start_time and p_end <= ap.end_time
  order by ap.start_time limit 1;
  if v_period is null then
    return jsonb_build_object('ok', false, 'code', 'outside_availability');
  end if;
  if exists (
    select 1 from public.blocked_times b
    where p_date between b.start_date and b.end_date
      and (b.block_type = 'full_day'
        or (b.block_type = 'period' and b.period_name = v_period)
        or (b.block_type = 'custom_slot' and p_start < b.end_time and b.start_time < p_end))
  ) then
    return jsonb_build_object('ok', false, 'code', 'blocked');
  end if;
  if exists (
    select 1
    from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_date
      and a.status in ('confirmed', 'in_progress')
      and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
      and p_start < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (p_end + (v_buffer || ' minutes')::interval)
  ) then
    return jsonb_build_object('ok', false, 'code', 'slot_taken');
  end if;
  return jsonb_build_object('ok', true, 'period', v_period);
end;
$function$;

-- ============================================================================
-- 2. REAGENDAMENTO PELO ADMIN
-- ============================================================================
create or replace function public.admin_reschedule_appointment(
  p_appointment_id uuid,
  p_new_date date,
  p_new_start_time time,
  p_new_period text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_service public.services%rowtype;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_tolerance integer;
  v_studio text;
  v_booking_code text;
  v_new_id uuid;
  v_client_type text;
  v_channel text;
  v_name text;
  v_phone text;
  v_origin text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_actor is null or not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem reagendar pelo painel.'
    );
  end if;

  if p_appointment_id is null or p_new_date is null or p_new_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o agendamento, a nova data e o novo horário.'
    );
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  if v_appt.status = 'completed' then
    return jsonb_build_object(
      'ok', false, 'code', 'already_completed',
      'message', 'Agendamento concluído não pode ser reagendado.'
    );
  end if;

  if v_appt.status in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension') then
    return jsonb_build_object(
      'ok', false, 'code', 'cancelled',
      'message', 'Agendamento cancelado não pode ser reagendado.'
    );
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;

  v_duration := greatest(
    15,
    coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60)
  );

  v_end := p_new_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_new_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário de término deve ser maior que o início.'
    );
  end if;

  v_period := nullif(btrim(coalesce(p_new_period, '')), '');

  if v_period is not null and v_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Período inválido. Use morning, afternoon ou night.'
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtext('mq_appointments:' || p_new_date::text)
  );

  v_slot := public.mq_slot_check(
    p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível reagendar para uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(
    v_period,
    nullif(v_slot ->> 'period', ''),
    public.derive_period(p_new_start_time)
  );

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp
  into v_tolerance, v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);

  if v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_name, v_phone, v_channel
    from public.pre_registered_clients pc
    where pc.id = v_appt.pre_registered_client_id;
    v_origin := 'admin_rescheduled_preregistered';
  else
    v_client_type := 'registered';
    select p.full_name, p.phone
    into v_name, v_phone
    from public.profiles p
    where p.id = v_appt.client_id;
    v_channel := 'whatsapp';
    v_origin := 'rescheduled';
  end if;

  -- Libera a vaga antiga imediatamente.
  update public.appointments
     set status = 'rescheduled',
         slot_released = true,
         updated_at = now()
   where id = v_appt.id;

  v_booking_code := public.generate_booking_code();

  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name,
    service_snapshot_name, price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status,
    booking_origin, rescheduled_from_id, booking_code,
    late_tolerance_snapshot_minutes, notes
  ) values (
    v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id,
    coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    v_appt.price_snapshot, v_appt.price_snapshot, v_duration,
    p_new_date, p_new_date, p_new_start_time, v_end, v_period, 'confirmed',
    v_origin, v_appt.id, v_booking_code, v_tolerance, v_reason
  )
  returning id into v_new_id;

  -- Pré-cadastro: revoga tokens ativos. O Backend emite o novo link.
  if v_appt.pre_registered_client_id is not null then
    update public.pre_registration_tokens
       set status = 'revoked'
     where pre_registered_client_id = v_appt.pre_registered_client_id
       and status = 'active';
  end if;

  insert into public.appointment_status_history (
    appointment_id, old_status, new_status, changed_by, reason
  ) values (
    v_appt.id, v_appt.status, 'rescheduled', v_actor,
    coalesce(v_reason, 'Reagendado pelo painel')
  );

  insert into public.appointment_status_history (
    appointment_id, old_status, new_status, changed_by, reason
  ) values (
    v_new_id, null, 'confirmed', v_actor,
    coalesce(v_reason, 'Novo horário criado pelo painel')
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_reschedule_appointment',
    'appointments',
    jsonb_build_object(
      'old_appointment_id', v_appt.id,
      'new_appointment_id', v_new_id,
      'old_date', v_appt.appointment_date,
      'old_start_time', v_appt.start_time,
      'new_date', p_new_date,
      'new_start_time', p_new_start_time,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'reason', v_reason
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message,
    category, action_url, metadata
  ) values (
    'client',
    v_appt.client_id,
    'appointment_rescheduled_by_admin',
    'Seu horário foi reagendado',
    format(
      '%s foi reagendada de %s às %s para %s às %s (%s).',
      coalesce(v_name, 'A cliente'),
      to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
      to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'),
      to_char(p_new_start_time, 'HH24:MI'),
      coalesce(v_appt.service_snapshot_name, v_appt.service_name)
    ),
    'reschedules',
    '/portal/agendamentos',
    jsonb_build_object(
      'old_appointment_id', v_appt.id,
      'new_appointment_id', v_new_id,
      'old_booking_code', v_appt.booking_code,
      'new_booking_code', v_booking_code,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'pre_client_id', v_appt.pre_registered_client_id,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'old_appointment_id', v_appt.id,
    'old_date', v_appt.appointment_date,
    'old_start_time', v_appt.start_time,
    'old_booking_code', v_appt.booking_code,
    'new_appointment_id', v_new_id,
    'new_booking_code', v_booking_code,
    'new_date', p_new_date,
    'new_start_time', p_new_start_time,
    'new_end_time', v_end,
    'new_period', v_period,
    'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    'price', v_appt.price_snapshot,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_id', v_appt.client_id,
    'pre_client_id', v_appt.pre_registered_client_id,
    'client_name', v_name,
    'client_phone', v_phone,
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio,
    'requires_new_preregistration_token', (v_appt.pre_registered_client_id is not null)
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Já existe um atendimento ativo neste horário.'
    );
end;
$function$;

revoke execute on function public.admin_reschedule_appointment(
  uuid, date, time, text, text
) from public, anon;
grant execute on function public.admin_reschedule_appointment(
  uuid, date, time, text, text
) to authenticated, service_role;

comment on function public.admin_reschedule_appointment(
  uuid, date, time, text, text
) is
  'Reagenda pelo painel: libera a vaga antiga, cria o novo horário e revoga tokens ativos do pré-cadastro.';

-- ============================================================================
-- 3. CANCELAMENTO PELO ADMIN
-- ============================================================================
create or replace function public.admin_cancel_appointment(
  p_appointment_id uuid,
  p_cancel_type text default 'cancelled_by_admin',
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_type text := lower(btrim(coalesce(p_cancel_type, 'cancelled_by_admin')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before boolean;
  v_client_type text;
  v_channel text;
  v_name text;
  v_phone text;
  v_studio text;
begin
  if v_actor is null or not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem cancelar pelo painel.'
    );
  end if;

  if v_type not in ('cancelled_by_admin', 'no_show') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Tipo de cancelamento inválido. Use cancelled_by_admin ou no_show.'
    );
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  if v_appt.status in ('completed', 'cancelled_by_admin', 'cancelled_in_time') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Este agendamento não pode mais ser cancelado.',
      'status', v_appt.status
    );
  end if;

  v_before := (
    (v_appt.appointment_date + v_appt.start_time)
      at time zone 'America/Porto_Velho'
  ) > now();

  update public.appointments
     set status = v_type,
         cancelled_at = now(),
         cancelled_by = v_actor,
         cancellation_reason = v_reason,
         slot_released = v_before,
         updated_at = now()
   where id = v_appt.id;

  update public.appointment_renewal_requests
     set status = 'require_new_booking',
         admin_decision_by = v_actor,
         admin_decision_note = v_reason,
         decided_at = now()
   where appointment_id = v_appt.id
     and status = 'pending';

  if v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_name, v_phone, v_channel
    from public.pre_registered_clients pc
    where pc.id = v_appt.pre_registered_client_id;
  else
    v_client_type := 'registered';
    select p.full_name, p.phone
    into v_name, v_phone
    from public.profiles p
    where p.id = v_appt.client_id;
    v_channel := 'whatsapp';
  end if;

  select bs.phone_whatsapp into v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  insert into public.appointment_status_history (
    appointment_id, old_status, new_status, changed_by, reason
  ) values (
    v_appt.id, v_appt.status, v_type, v_actor,
    coalesce(v_reason, 'Cancelado pelo painel')
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_cancel_appointment',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'old_status', v_appt.status,
      'new_status', v_type,
      'slot_released', v_before,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'reason', v_reason
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message,
    category, action_url, metadata
  ) values (
    'client',
    v_appt.client_id,
    'appointment_cancelled_by_admin',
    case when v_type = 'no_show' then 'Falta registrada' else 'Agendamento cancelado' end,
    format(
      '%s: %s em %s às %s (%s).',
      case when v_type = 'no_show' then 'Falta registrada para' else 'Cancelamento de' end,
      coalesce(v_name, 'a cliente'),
      to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
      to_char(v_appt.start_time, 'HH24:MI'),
      coalesce(v_appt.service_snapshot_name, v_appt.service_name)
    ),
    'cancellations',
    '/portal/agendamentos',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'status', v_type,
      'slot_released', v_before,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'pre_client_id', v_appt.pre_registered_client_id,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'appointment_id', v_appt.id,
    'booking_code', v_appt.booking_code,
    'status', v_type,
    'slot_released', v_before,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_name,
    'client_phone', v_phone,
    'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    'appointment_date', v_appt.appointment_date,
    'start_time', v_appt.start_time,
    'studio_whatsapp', v_studio
  );
end;
$function$;

revoke execute on function public.admin_cancel_appointment(uuid, text, text)
  from public, anon;
grant execute on function public.admin_cancel_appointment(uuid, text, text)
  to authenticated, service_role;

comment on function public.admin_cancel_appointment(uuid, text, text) is
  'Cancela ou registra falta pelo painel, libera a vaga quando o cancelamento é antes do horário e encerra renovações pendentes.';
