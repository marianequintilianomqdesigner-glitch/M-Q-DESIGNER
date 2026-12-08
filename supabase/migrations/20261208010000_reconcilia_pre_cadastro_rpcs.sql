-- ============================================================================
-- M&Q DESIGNER — Reconciliação do pré-cadastro e das RPCs do painel
--
-- Motivo: o banco aplicado em produção ficou com nomes diferentes dos que o
-- código (api/, src/types/database.ts) espera. Resultado observado:
--   • POST /api/admin/services?action=create-appointment respondia 500
--     ("Não foi possível criar o agendamento") porque a RPC
--     admin_create_appointment tinha outra assinatura;
--   • o link de pré-cadastro falhava (coluna claimed_user_id inexistente);
--   • o pré-cadastro não era excluído depois que a cliente concluía o cadastro.
--
-- Esta migration NÃO cria tabelas novas: só alinha nomes, acrescenta colunas
-- que faltavam e recria as funções com a assinatura que o backend já chama.
--
-- Replayável: usa guards de catálogo, CREATE OR REPLACE e IF NOT EXISTS.
-- Depende de: 20261208000000_etapa4_motor_agendamentos.sql
-- ============================================================================

-- 1. NOMES ÚNICOS (fim da duplicação pre_client_id / pre_registered_client_id)
-- ----------------------------------------------------------------------------
do $migration$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'appointments'
      and column_name = 'pre_client_id'
  ) then
    alter table public.appointments
      rename column pre_client_id to pre_registered_client_id;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pre_registration_tokens'
      and column_name = 'pre_client_id'
  ) then
    alter table public.pre_registration_tokens
      rename column pre_client_id to pre_registered_client_id;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pre_registered_clients'
      and column_name = 'converted_profile_id'
  ) then
    alter table public.pre_registered_clients
      rename column converted_profile_id to claimed_user_id;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pre_registered_clients'
      and column_name = 'converted_at'
  ) then
    alter table public.pre_registered_clients
      rename column converted_at to claimed_at;
  end if;
end
$migration$;

-- 2. COLUNAS QUE O CÓDIGO USA E O BANCO AINDA NÃO TINHA ----------------------
alter table public.pre_registered_clients
  add column if not exists updated_at timestamptz not null default now();

alter table public.pre_registration_tokens
  add column if not exists appointment_id uuid
    references public.appointments (id) on delete set null;

alter table public.pre_registration_tokens
  add column if not exists created_by uuid
    references public.profiles (id);

drop trigger if exists pre_registered_clients_set_updated_at
  on public.pre_registered_clients;
create trigger pre_registered_clients_set_updated_at
before update on public.pre_registered_clients
for each row execute function public.set_updated_at();

-- Um único pré-cadastro pendente por WhatsApp (evita duplicação de clientes).
create unique index if not exists pre_registered_clients_pending_phone_uidx
  on public.pre_registered_clients ((regexp_replace(phone, '\D', '', 'g')))
  where claimed_user_id is null;

create index if not exists pre_registration_tokens_client_idx
  on public.pre_registration_tokens (pre_registered_client_id, created_at desc);

-- 3. GRANTS DO PRÉ-CADASTRO (editar/excluir antes da ativação) ----------------
-- Staff já tem políticas de SELECT/INSERT/UPDATE/DELETE em
-- pre_registered_clients; estes GRANTs garantem que as políticas sejam
-- alcançáveis pela sessão autenticada (era a causa do erro de permissão).
grant select, insert, update, delete on table public.pre_registered_clients
  to authenticated;
grant all on table public.pre_registered_clients to service_role;

grant all on table public.pre_registration_tokens to service_role;

-- 4. FUNÇÃO ÚNICA DE VÍNCULO + EXCLUSÃO DO PRÉ-CADASTRO ----------------------
-- Liga os agendamentos ao perfil definitivo e APAGA o pré-cadastro na mesma
-- transação (requisito: pré-cadastro some quando a cliente conclui o cadastro).
create or replace function public.link_pre_registered_to_profile(
  p_pre_client_id uuid,
  p_profile_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
  v_requests integer := 0;
begin
  if p_pre_client_id is null or p_profile_id is null then
    return 0;
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id
    and pc.claimed_user_id is null
  for update;

  if not found then
    return 0;
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_profile_id) then
    return 0;
  end if;

  update public.appointments
     set client_id = p_profile_id,
         pre_registered_client_id = null
   where pre_registered_client_id = p_pre_client_id;
  get diagnostics v_appointments = row_count;

  update public.appointment_renewal_requests
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;
  get diagnostics v_requests = row_count;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'pre_registration_converted',
    'Pré-cadastro convertido',
    format(
      '%s concluiu o cadastro e %s agendamento(s) foram vinculados à conta.',
      v_pre.first_name, v_appointments
    ),
    jsonb_build_object(
      'pre_client_id', p_pre_client_id,
      'profile_id', p_profile_id,
      'appointments', v_appointments,
      'renewal_requests', v_requests
    )
  );

  -- Apaga o pré-cadastro (os tokens caem por ON DELETE CASCADE).
  delete from public.pre_registered_clients where id = p_pre_client_id;

  return v_appointments;
end;
$$;

revoke execute on function public.link_pre_registered_to_profile(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_pre_registered_to_profile(uuid, uuid)
  to service_role;

-- 5. CONCLUIR O CADASTRO (token) ---------------------------------------------
-- Mantém a assinatura que api/pre-registration/complete.ts já envia
-- (p_token_hash, p_new_user_id) e passa a excluir o pré-cadastro.
create or replace function public.claim_pre_registered_account(
  p_token_hash text,
  p_new_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
begin
  if p_token_hash is null or btrim(p_token_hash) = ''
     or p_new_user_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
  into v_token
  from public.pre_registration_tokens t
  where t.token_hash = p_token_hash
  for update;

  if not found
     or v_token.status <> 'active'
     or v_token.used_at is not null
     or v_token.expires_at < now() then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = v_token.pre_registered_client_id
  for update;

  if not found then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_new_user_id) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  v_appointments := public.link_pre_registered_to_profile(v_pre.id, p_new_user_id);

  return jsonb_build_object(
    'ok', true,
    'code', 'converted',
    'pre_client_id', v_pre.id,
    'profile_id', p_new_user_id,
    'migrated_appointments', v_appointments,
    'token_status', 'deleted'
  );
end;
$$;

revoke execute on function public.claim_pre_registered_account(text, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_pre_registered_account(text, uuid)
  to authenticated, service_role;

-- 6. AGENDAMENTO MANUAL DO PAINEL (cliente OU pré-cadastro) -------------------
-- Assinatura que api/admin/services.ts já usa. Substitui a versão antiga de
-- 8 parâmetros (p_period, p_new_pre_first_name, p_new_pre_phone).
drop function if exists public.admin_create_appointment(
  uuid, date, time, text, uuid, uuid, text, text
);

create or replace function public.admin_create_appointment(
  p_client_id uuid default null,
  p_pre_registered_client_id uuid default null,
  p_service_id uuid default null,
  p_service_name text default null,
  p_price numeric default null,
  p_duration_minutes integer default null,
  p_appointment_date date default null,
  p_start_time time default null,
  p_end_time time default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_name text;
  v_service_name text;
  v_price numeric;
  v_duration integer;
  v_end time;
  v_slot jsonb;
  v_period text;
  v_origin text;
  v_booking_code text;
  v_id uuid;
  v_tolerance integer;
  v_studio text;
begin
  if v_actor is not null and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem criar agendamentos pelo painel.'
    );
  end if;

  if p_appointment_date is null or p_start_time is null
     or (p_client_id is null and p_pre_registered_client_id is null) then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a cliente, a data e o horário.'
    );
  end if;

  if p_client_id is not null and p_pre_registered_client_id is not null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente cadastrada OU pré-cadastro, nunca os dois.'
    );
  end if;

  if p_client_id is not null then
    select p.full_name into v_name
    from public.profiles p
    where p.id = p_client_id;
    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'client_not_found',
        'message', 'Cliente não encontrada.'
      );
    end if;
    v_origin := 'admin_for_registered';
  else
    select pc.first_name into v_name
    from public.pre_registered_clients pc
    where pc.id = p_pre_registered_client_id
      and pc.claimed_user_id is null;
    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'pre_client_not_found',
        'message', 'Pré-cadastro não encontrado ou já ativado.'
      );
    end if;
    v_origin := 'admin_for_preregistered';
  end if;

  if p_service_id is not null then
    select * into v_service
    from public.services s
    where s.id = p_service_id;
  end if;

  v_service_name := coalesce(
    nullif(btrim(coalesce(p_service_name, '')), ''),
    v_service.name
  );
  v_price := coalesce(p_price, v_service.price, 0);
  v_duration := greatest(15, coalesce(p_duration_minutes, v_service.duration_minutes, 60));

  if v_service_name is null
     or char_length(v_service_name) < 2
     or char_length(v_service_name) > 140 then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o nome do serviço do agendamento.'
    );
  end if;

  if v_price < 0 or v_price > 99999.99 then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe um valor válido em Reais.'
    );
  end if;

  v_end := coalesce(
    p_end_time,
    p_start_time + (v_duration || ' minutes')::interval
  );

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário de término deve ser maior que o início.'
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtext('mq_appointments:' || p_appointment_date::text)
  );

  v_slot := public.mq_slot_check(
    p_appointment_date, p_start_time, v_end, p_service_id, null
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível agendar em uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(v_slot ->> 'period', public.derive_period(p_start_time));

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp
  into v_tolerance, v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Agendamento manual criado pelo painel', true);

  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name,
    service_snapshot_name, price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status,
    booking_origin, booking_code, late_tolerance_snapshot_minutes, notes
  ) values (
    p_client_id, p_pre_registered_client_id, p_service_id, v_service_name,
    v_service_name, round(v_price, 2), round(v_price, 2), v_duration,
    p_appointment_date, p_appointment_date, p_start_time, v_end, v_period,
    'confirmed', v_origin, v_booking_code, v_tolerance,
    nullif(btrim(coalesce(p_notes, '')), '')
  )
  returning id into v_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created_by_admin',
    case when p_client_id is null then 'Agendamento criado para pré-cadastro'
         else 'Agendamento criado pelo painel' end,
    format(
      '%s foi agendada para %s às %s (%s).',
      coalesce(v_name, 'Cliente'),
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI'),
      v_service_name
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'booking_code', v_booking_code,
      'client_id', p_client_id,
      'pre_registered_client_id', p_pre_registered_client_id,
      'client_type', case when p_client_id is null then 'pre_registered' else 'registered' end,
      'booking_origin', v_origin
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_id', p_client_id,
    'pre_registered_client_id', p_pre_registered_client_id,
    'client_name', v_name,
    'client_type', case when p_client_id is null then 'pre_registered' else 'registered' end,
    'service_id', p_service_id,
    'service_name', v_service_name,
    'price', round(v_price, 2),
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'booking_origin', v_origin,
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Já existe um atendimento ativo neste horário.'
    );
end;
$$;

revoke execute on function public.admin_create_appointment(
  uuid, uuid, uuid, text, numeric, integer, date, time, time, text
) from public, anon;
grant execute on function public.admin_create_appointment(
  uuid, uuid, uuid, text, numeric, integer, date, time, time, text
) to authenticated, service_role;

-- 7. RENOVAÇÃO / SUSPENSÃO — nomes de parâmetros que o código envia ----------
-- p_request_id -> p_renewal_request_id (api/admin/services.ts)
create or replace function public.admin_decide_renewal(
  p_renewal_request_id uuid,
  p_decision text,
  p_new_date date default null,
  p_new_start_time time default null,
  p_new_period text default null,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_decision text := nullif(btrim(coalesce(p_decision, '')), '');
  v_req public.appointment_renewal_requests%rowtype;
  v_appt public.appointments%rowtype;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_tolerance integer;
  v_studio_whatsapp text;
  v_booking_code text;
  v_new_id uuid;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
  v_service_name text;
begin
  if v_actor is null or not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem decidir solicitações.';
  end if;

  if v_decision is null or v_decision not in ('reschedule_late', 'require_new_booking') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_decision',
      'message', 'Decisão inválida. Use reschedule_late ou require_new_booking.'
    );
  end if;

  select * into v_req
  from public.appointment_renewal_requests r
  where r.id = p_renewal_request_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Solicitação não encontrada.');
  end if;

  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'not_pending',
      'message', 'Esta solicitação já foi decidida.', 'status', v_req.status);
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = v_req.appointment_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'appointment_not_found',
      'message', 'Agendamento da solicitação não encontrado.');
  end if;

  if v_decision = 'require_new_booking' then
    update public.appointment_renewal_requests
       set status = 'require_new_booking',
           admin_decision_by = v_actor,
           admin_decision_note = v_note,
           decided_at = now()
     where id = v_req.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'client', 'renewal_require_new_booking', 'Novo agendamento necessário',
      'A renovação do seu horário não foi autorizada. Faça um novo agendamento pelo site.',
      jsonb_build_object(
        'request_id', v_req.id,
        'appointment_id', v_appt.id,
        'client_id', v_req.client_id,
        'pre_client_id', v_req.pre_client_id,
        'admin_note', v_note
      )
    );

    return jsonb_build_object(
      'ok', true, 'code', 'require_new_booking', 'request_id', v_req.id,
      'appointment_id', v_appt.id, 'status', 'require_new_booking'
    );
  end if;

  if p_new_date is null or p_new_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a nova data e o novo horário para o reagendamento tardio.');
  end if;

  v_duration := greatest(15, v_appt.duration_minutes);
  v_end := p_new_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_new_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));

  v_slot := public.mq_slot_check(p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id);

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false, 'code', v_slot ->> 'code',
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

  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), v_slot ->> 'period');
  v_service_name := coalesce(v_appt.service_snapshot_name, v_appt.service_name, 'Serviço');

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp
  into v_tolerance, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reagendamento tardio autorizado pelo painel', true);

  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name,
    service_snapshot_name, price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status,
    booking_origin, rescheduled_from_id, booking_code,
    late_tolerance_snapshot_minutes
  ) values (
    v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id,
    v_service_name, v_service_name, v_appt.price_snapshot, v_appt.price_snapshot,
    v_duration, p_new_date, p_new_date, p_new_start_time, v_end, v_period,
    'confirmed', 'late_reschedule_by_admin', v_appt.id, v_booking_code,
    v_tolerance
  )
  returning id into v_new_id;

  perform set_config('mq.audit_reason', 'Reagendado após suspensão (autorizado pelo admin)', true);
  update public.appointments set status = 'rescheduled' where id = v_appt.id;

  update public.appointment_renewal_requests
     set status = 'approved_late_reschedule',
         admin_decision_by = v_actor,
         admin_decision_note = v_note,
         new_appointment_id = v_new_id,
         decided_at = now()
   where id = v_req.id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'client', 'renewal_approved_late_reschedule', 'Seu horário foi renovado',
    format('Sua renovação foi aprovada para %s às %s.',
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI')),
    jsonb_build_object(
      'request_id', v_req.id,
      'previous_appointment_id', v_appt.id,
      'new_appointment_id', v_new_id,
      'booking_code', v_booking_code,
      'client_id', v_appt.client_id,
      'pre_client_id', v_appt.pre_registered_client_id,
      'studio_whatsapp', v_studio_whatsapp,
      'admin_note', v_note
    )
  );

  return jsonb_build_object(
    'ok', true, 'code', 'approved_late_reschedule', 'request_id', v_req.id,
    'appointment_id', v_new_id, 'previous_appointment_id', v_appt.id,
    'booking_code', v_booking_code, 'appointment_date', p_new_date,
    'start_time', p_new_start_time, 'end_time', v_end, 'period', v_period,
    'late_tolerance_minutes', v_tolerance, 'studio_whatsapp', v_studio_whatsapp,
    'status', 'approved_late_reschedule'
  );
end;
$function$;

-- p_client_note -> p_justification (api/client/[action].ts)
create or replace function public.request_suspended_renewal(
  p_appointment_id uuid,
  p_justification text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_request_id uuid;
  v_pending uuid;
begin
  if v_actor is null then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'É necessário estar autenticada.';
  end if;

  perform public.sync_overdue_appointments();

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.');
  end if;

  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Este agendamento não pertence à sua conta.');
  end if;

  if v_appt.status <> 'suspended' then
    return jsonb_build_object('ok', false, 'code', 'not_suspended',
      'message', 'Somente agendamentos suspensos podem ser renovados.',
      'status', v_appt.status);
  end if;

  select r.id into v_pending
  from public.appointment_renewal_requests r
  where r.appointment_id = v_appt.id
    and r.status = 'pending'
  limit 1;

  if v_pending is not null then
    return jsonb_build_object('ok', false, 'code', 'already_requested',
      'message', 'Já existe uma solicitação pendente para este agendamento.',
      'request_id', v_pending);
  end if;

  insert into public.appointment_renewal_requests (
    appointment_id, client_id, pre_client_id, client_note, status
  ) values (
    v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id,
    nullif(btrim(coalesce(p_justification, '')), ''), 'pending'
  )
  returning id into v_request_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin', 'renewal_requested', 'Solicitação de renovação',
    format('A cliente pediu renovação do agendamento %s.',
      coalesce(v_appt.booking_code, v_appt.id::text)),
    jsonb_build_object(
      'request_id', v_request_id,
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_appt.client_id,
      'client_note', nullif(btrim(coalesce(p_justification, '')), '')
    )
  );

  return jsonb_build_object(
    'ok', true, 'code', 'requested', 'request_id', v_request_id,
    'appointment_id', v_appt.id, 'status', 'pending'
  );
end;
$function$;

-- 8. SUSPENSÃO AUTOMÁTICA — acompanha a nova coluna --------------------------
create or replace function public.sync_overdue_appointments()
returns integer
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_tolerance integer;
  v_row record;
  v_count integer := 0;
begin
  select coalesce(bs.late_tolerance_minutes, 15)
  into v_tolerance
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  for v_row in
    select a.id, a.booking_code, a.appointment_date, a.start_time,
           a.client_id, a.pre_registered_client_id
    from public.appointments a
    where a.status = 'confirmed'
      and (((a.appointment_date + a.start_time) at time zone 'America/Sao_Paulo')
        + make_interval(mins => v_tolerance)) < now()
    for update skip locked
  loop
    perform set_config(
      'mq.audit_reason',
      format('Suspenso automaticamente: tolerância de %s minutos excedida', v_tolerance),
      true
    );

    update public.appointments
       set status = 'suspended', suspended_at = now()
     where id = v_row.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin', 'appointment_suspended_late', 'Agendamento suspenso por atraso',
      format('A reserva %s de %s às %s foi suspensa por atraso acima da tolerância.',
        coalesce(v_row.booking_code, v_row.id::text),
        to_char(v_row.appointment_date, 'DD/MM/YYYY'),
        to_char(v_row.start_time, 'HH24:MI')),
      jsonb_build_object(
        'appointment_id', v_row.id,
        'booking_code', v_row.booking_code,
        'client_id', v_row.client_id,
        'pre_client_id', v_row.pre_registered_client_id,
        'late_tolerance_minutes', v_tolerance,
        'suspended_at', now()
      )
    );

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

-- 9. CONFIGURAÇÕES DO ESTÚDIO — assinatura completa do painel ----------------
drop function if exists public.admin_update_business_settings(text, integer, text);

create or replace function public.admin_update_business_settings(
  p_phone_whatsapp text default null,
  p_late_tolerance_minutes integer default null,
  p_whatsapp_mode text default 'wa_me_business',
  p_studio_name text default null,
  p_cancellation_limit_hours integer default null,
  p_slot_interval_minutes integer default null,
  p_morning_start time default null,
  p_morning_end time default null,
  p_afternoon_start time default null,
  p_afternoon_end time default null,
  p_night_start time default null,
  p_night_end time default null
)
returns public.business_settings
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_digits text;
  v_mode text := coalesce(nullif(btrim(p_whatsapp_mode), ''), 'wa_me_business');
  v_row public.business_settings%rowtype;
  v_old jsonb;
begin
  if v_actor is null or not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem atualizar as configurações.';
  end if;

  v_digits := regexp_replace(coalesce(p_phone_whatsapp, ''), '\D', '', 'g');

  if char_length(v_digits) > 0
     and (char_length(v_digits) < 10 or char_length(v_digits) > 15) then
    raise exception 'INVALID_WHATSAPP' using errcode = '22023',
      message = 'Informe o WhatsApp com DDI e DDD (10 a 15 dígitos).';
  end if;

  if p_late_tolerance_minutes is not null
     and (p_late_tolerance_minutes < 0 or p_late_tolerance_minutes > 180) then
    raise exception 'INVALID_LATE_TOLERANCE' using errcode = '22023',
      message = 'A tolerância de atraso deve estar entre 0 e 180 minutos.';
  end if;

  if v_mode not in ('wa_me_business', 'cloud_api') then
    raise exception 'INVALID_WHATSAPP_MODE' using errcode = '22023',
      message = 'Modo de WhatsApp inválido.';
  end if;

  select to_jsonb(bs) into v_old
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  update public.business_settings bs
     set phone_whatsapp = case when char_length(v_digits) > 0 then v_digits else bs.phone_whatsapp end,
         late_tolerance_minutes = coalesce(p_late_tolerance_minutes, bs.late_tolerance_minutes),
         whatsapp_mode = v_mode,
         whatsapp_api_enabled = (v_mode = 'cloud_api'),
         studio_name = coalesce(nullif(btrim(coalesce(p_studio_name, '')), ''), bs.studio_name),
         cancellation_limit_hours = coalesce(p_cancellation_limit_hours, bs.cancellation_limit_hours),
         slot_interval_minutes = coalesce(p_slot_interval_minutes, bs.slot_interval_minutes),
         morning_start = coalesce(p_morning_start, bs.morning_start),
         morning_end = coalesce(p_morning_end, bs.morning_end),
         afternoon_start = coalesce(p_afternoon_start, bs.afternoon_start),
         afternoon_end = coalesce(p_afternoon_end, bs.afternoon_end),
         night_start = coalesce(p_night_start, bs.night_start),
         night_end = coalesce(p_night_end, bs.night_end),
         updated_at = now()
   where bs.id = (
     select bs2.id from public.business_settings bs2
     order by bs2.updated_at desc limit 1
   )
   returning * into v_row;

  if v_row.id is null then
    insert into public.business_settings (
      studio_name, phone_whatsapp, late_tolerance_minutes, whatsapp_mode,
      whatsapp_api_enabled, cancellation_limit_hours, slot_interval_minutes,
      morning_start, morning_end, afternoon_start, afternoon_end,
      night_start, night_end
    ) values (
      coalesce(nullif(btrim(coalesce(p_studio_name, '')), ''), 'Mariane Quintiliano | Nail Designer'),
      nullif(v_digits, ''),
      coalesce(p_late_tolerance_minutes, 15),
      v_mode,
      (v_mode = 'cloud_api'),
      coalesce(p_cancellation_limit_hours, 24),
      coalesce(p_slot_interval_minutes, 15),
      p_morning_start, p_morning_end,
      p_afternoon_start, p_afternoon_end,
      p_night_start, p_night_end
    )
    returning * into v_row;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor, 'admin_update_business_settings', 'business_settings',
    jsonb_build_object(
      'setting_id', v_row.id,
      'phone_whatsapp', v_row.phone_whatsapp,
      'late_tolerance_minutes', v_row.late_tolerance_minutes,
      'whatsapp_mode', v_row.whatsapp_mode,
      'whatsapp_api_enabled', v_row.whatsapp_api_enabled,
      'previous', v_old
    )
  );

  return v_row;
end;
$function$;

revoke execute on function public.admin_update_business_settings(
  text, integer, text, text, integer, integer, time, time, time, time, time, time
) from public, anon;
grant execute on function public.admin_update_business_settings(
  text, integer, text, text, integer, integer, time, time, time, time, time, time
) to authenticated, service_role;
