-- ============================================================================
-- M&Q DESIGNER — Fuso oficial Amazonas (America/Manaus, UTC-4), intervalo 0 min
-- e múltiplos agendamentos da mesma cliente no mesmo dia (horários diferentes).
--
-- Corrige:
--   1. Padroniza todas as funções do motor de agendamentos, atrasos e recibos
--      para `America/Manaus` (UTC-4), eliminando suspensões prematuras por 1h.
--   2. Permite `business_settings.slot_interval_minutes = 0` (sem intervalo
--      obrigatório entre serviços) para encaixes imediatos em sequência.
--   3. Permite múltiplos agendamentos para a mesma cliente no mesmo dia (mesmo
--      serviço ou serviços diferentes) desde que as faixas de horário não se
--      sobreponham dentro dos turnos ativos.
--   4. Apenas status ativos (`pending`, `confirmed`, `in_progress`) ocupam vaga.
--
-- Idempotente: CREATE OR REPLACE / DROP CONSTRAINT IF EXISTS.
-- ============================================================================

-- 1. PERMITE slot_interval_minutes = 0 EM business_settings ------------------
alter table public.business_settings
  drop constraint if exists business_settings_slot_interval_minutes_check;

alter table public.business_settings
  add constraint business_settings_slot_interval_minutes_check
  check (slot_interval_minutes between 0 and 120);

-- 2. CÓDIGO DE RESERVA NO FUSO DO AMAZONAS -----------------------------------
create or replace function public.generate_booking_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'MQ-'
    || to_char(now() at time zone 'America/Manaus', 'YYMMDD')
    || '-'
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
$$;

-- 3. DISPONIBILIDADE COM FUSO AMERICA/MANAUS E INTERVALO 0 MIN ---------------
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
  v_interval integer;
  v_step integer;
  v_effective_buffer integer;
  v_dow integer;
  v_now timestamp := now() at time zone 'America/Manaus';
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

  select greatest(0, least(120, coalesce(slot_interval_minutes, 30)))
  into v_interval
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_interval := coalesce(v_interval, 30);
  v_step := case when v_interval = 0 then 15 else v_interval end;
  v_effective_buffer := case when v_interval = 0 then 0 else v_buffer end;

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

    -- Inclui a grade do turno + término exato de reservas ativas quando intervalo = 0 min
    for v_cursor in
      select distinct candidate_time
      from (
        select (v_period_start + (gs.n * v_step || ' minutes')::interval)::time as candidate_time
        from generate_series(
          0,
          greatest(0, floor(extract(epoch from (v_period_end - v_period_start)) / 60 / v_step)::integer)
        ) as gs(n)
        union all
        select a.end_time as candidate_time
        from public.appointments a
        where v_interval = 0
          and a.appointment_date = p_date
          and a.status in ('pending', 'confirmed', 'in_progress')
          and a.end_time >= v_period_start
          and a.end_time < v_period_end
      ) candidates
      where candidate_time >= v_period_start
        and candidate_time < v_period_end
      order by candidate_time
    loop
      v_end := v_cursor + (v_duration || ' minutes')::interval;

      if v_end <= v_cursor or v_end > v_period_end then
        continue;
      end if;

      if p_date = v_now::date and v_cursor < v_now::time then
        continue;
      end if;

      if exists (
        select 1
        from public.appointments a
        left join public.services svc on svc.id = a.service_id
        where a.appointment_date = p_date
          and a.status in ('pending', 'confirmed', 'in_progress')
          and v_cursor < (
            a.end_time + (
              (case when v_interval = 0 then 0 else coalesce(svc.buffer_minutes, 0) end) || ' minutes'
            )::interval
          )
          and a.start_time < (v_end + (v_effective_buffer || ' minutes')::interval)
      ) then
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
        continue;
      end if;

      start_time := v_cursor;
      end_time := v_end;
      period := v_period;
      return next;
    end loop;
  end loop;
end;
$function$;

-- 4. CHECAGEM DE VAGA (PAINEL E CLIENTE) EM AMERICA/MANAUS -------------------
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
  v_now timestamp := now() at time zone 'America/Manaus';
  v_dow integer;
  v_period text;
  v_allowed text[];
  v_buffer integer := 0;
  v_interval integer := 30;
  v_effective_buffer integer := 0;
begin
  if p_date < v_now::date then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;
  if p_date = v_now::date and p_start < v_now::time then
    return jsonb_build_object('ok', false, 'code', 'past_time');
  end if;

  select greatest(0, least(120, coalesce(slot_interval_minutes, 30)))
  into v_interval
  from public.business_settings
  order by updated_at desc
  limit 1;
  v_interval := coalesce(v_interval, 30);

  if p_service_id is not null then
    select s.allowed_periods, coalesce(s.buffer_minutes, 0)
    into v_allowed, v_buffer
    from public.services s where s.id = p_service_id;
  end if;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_effective_buffer := case when v_interval = 0 then 0 else greatest(0, v_buffer) end;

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
      and a.status in ('pending', 'confirmed', 'in_progress')
      and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
      and p_start < (
        a.end_time + (
          (case when v_interval = 0 then 0 else coalesce(svc.buffer_minutes, 0) end) || ' minutes'
        )::interval
      )
      and a.start_time < (p_end + (v_effective_buffer || ' minutes')::interval)
  ) then
    return jsonb_build_object('ok', false, 'code', 'slot_taken');
  end if;

  return jsonb_build_object('ok', true, 'period', v_period);
end;
$function$;

-- 5. RESERVA DA CLIENTE: FUSO MANAUS, 0 MIN E MESMA CLIENTE NO MESMO DIA -----
create or replace function public.create_appointment(
  p_client_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_notes text default null,
  p_booking_origin text default 'standard',
  p_rescheduled_from_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_end time;
  v_slot jsonb;
  v_period text;
  v_origin text := coalesce(nullif(btrim(p_booking_origin), ''), 'standard');
  v_booking_code text;
  v_id uuid;
  v_client_name text;
begin
  if p_client_id is null or p_service_id is null
     or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, serviço, data e horário.'
    );
  end if;

  if v_actor is not null and v_actor <> p_client_id
     and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você só pode agendar para a própria conta.'
    );
  end if;

  if v_origin not in ('standard', 'rescheduled', 'missed_deadline_queue') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_origin',
      'message', 'Origem de reserva inválida.'
    );
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  select *
  into v_service
  from public.services s
  where s.id = p_service_id
    and coalesce(s.is_published, true);

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'service_not_found',
      'message', 'Serviço indisponível ou não encontrado.'
    );
  end if;

  v_end := p_start_time + (greatest(15, v_service.duration_minutes) || ' minutes')::interval;
  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  v_slot := public.mq_slot_check(p_appointment_date, p_start_time, v_end, v_service.id, null);
  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível agendar em uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento configurados.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Este horário já está reservado. Escolha outro horário disponível.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(v_slot ->> 'period', public.derive_period(p_start_time));
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reserva criada pelo motor de agendamentos', true);

  insert into public.appointments (
    client_id, service_id, service_name, price, duration_minutes,
    scheduled_date, start_time, end_time, status, notes,
    appointment_date, period, booking_origin, rescheduled_from_id,
    booking_code, price_snapshot
  ) values (
    p_client_id, v_service.id, v_service.name, v_service.price,
    greatest(15, v_service.duration_minutes),
    p_appointment_date, p_start_time, v_end, 'confirmed',
    nullif(btrim(coalesce(p_notes, '')), ''),
    p_appointment_date, v_period, v_origin, p_rescheduled_from_id,
    v_booking_code, v_service.price
  )
  returning id into v_id;

  select p.full_name into v_client_name
  from public.profiles p
  where p.id = p_client_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created',
    case
      when v_origin = 'missed_deadline_queue' then 'Nova reserva pela fila de reagendamento'
      else 'Nova reserva confirmada'
    end,
    format(
      '%s reservou %s em %s às %s.',
      coalesce(v_client_name, 'Cliente'),
      v_service.name,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI')
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'client_id', p_client_id,
      'service_id', v_service.id,
      'booking_origin', v_origin,
      'rescheduled_from_id', p_rescheduled_from_id,
      'booking_code', v_booking_code
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_id', p_client_id,
    'service_id', v_service.id,
    'service_name', v_service.name,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'booking_origin', v_origin,
    'rescheduled_from_id', p_rescheduled_from_id,
    'price_snapshot', v_service.price
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Este horário acabou de ser reservado. Escolha outro horário disponível.'
    );
end;
$$;

-- 6. VERIFICAÇÃO DE ATRASOS NO FUSO DO AMAZONAS (UTC-4) ----------------------
create or replace function public.sync_overdue_appointments()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_default_tolerance integer;
  v_row record;
  v_suspended integer := 0;
begin
  select coalesce(bs.late_tolerance_minutes, 15)
  into v_default_tolerance
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_default_tolerance := coalesce(v_default_tolerance, 15);

  perform set_config(
    'mq.audit_reason',
    'Suspenso automaticamente após exceder a tolerância de atraso (horário do Amazonas).',
    true
  );

  for v_row in
    select
      a.id,
      a.client_id,
      a.pre_registered_client_id,
      a.service_name,
      a.appointment_date,
      a.start_time,
      coalesce(a.late_tolerance_snapshot_minutes, v_default_tolerance) as tolerance_min
    from public.appointments a
    where a.status in ('pending', 'confirmed')
      and (
        ((a.appointment_date + a.start_time) at time zone 'America/Manaus')
        + (coalesce(a.late_tolerance_snapshot_minutes, v_default_tolerance) || ' minutes')::interval
      ) <= now()
    for update skip locked
  loop
    update public.appointments
       set status = 'suspended',
           suspended_at = now()
     where id = v_row.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin',
      'appointment_suspended',
      'Agendamento suspenso por atraso',
      format(
        'O atendimento de %s em %s às %s excedeu a tolerância de %s min e foi suspenso.',
        v_row.service_name,
        to_char(v_row.appointment_date, 'DD/MM/YYYY'),
        to_char(v_row.start_time, 'HH24:MI'),
        v_row.tolerance_min
      ),
      jsonb_build_object(
        'appointment_id', v_row.id,
        'client_id', v_row.client_id,
        'pre_registered_client_id', v_row.pre_registered_client_id,
        'tolerance_minutes', v_row.tolerance_min
      )
    );

    v_suspended := v_suspended + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'suspended_count', v_suspended,
    'timezone', 'America/Manaus'
  );
end;
$$;
