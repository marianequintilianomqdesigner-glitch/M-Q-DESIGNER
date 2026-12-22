-- ============================================================================
-- M-Q DESIGNER — Contrato completo de pendências (Admin + Cliente) e Robô
-- Data: 2026-12-22
-- Objetivo: fechar o contrato que o frontend já consome mas o banco ainda
-- não expõe, sem reescrever as definições vivas:
--   * get_appointment_policy_evaluation(uuid)
--   * client_cancel_appointment_with_policy(uuid, text)
--   * client_request_reschedule_strict(uuid, date, text, text, text)
--   * admin_resolve_pendency_action(uuid, text, date, text, text, text, numeric, text)
--   * client_snooze_pendency(uuid) + colunas client_snoozed_until/client_snooze_count
--   * client_list_pendencies_fast() estendida (modal_items, snooze da cliente,
--     service_end_at, pendency_id, status_title) — zero dados financeiros.
--   * Tipos de pendência tardios no CHECK (late_cancellation_request,
--     missed_time_reschedule, late_reschedule_request).
--   * Patches cirúrgicos idempotentes (pg_get_functiondef + replace guardado):
--       - sync_and_list_admin_pendencies: suspensão e aviso por Robô também
--         para pré-cadastradas (hoje só client_id NOT NULL).
--       - admin_resolve_service_pendency: resolve também
--         unresolved_past_appointment ao concluir/cancelar/falta.
-- Regras preservadas:
--   * Assinaturas vivas intactas; nenhum DROP de função existente.
--   * Prazo dinâmico do estúdio (business_settings.cancellation_limit_hours),
--     tolerância dinâmica, fuso do estúdio (nunca America/Sao_Paulo).
--   * Portal da cliente continua sem nenhum campo financeiro.
--   * SQL 100% idempotente; patches com âncora ausente apenas registram NOTICE.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Colunas aditivas
-- ----------------------------------------------------------------------------
alter table public.admin_pendencies
  add column if not exists client_snoozed_until timestamptz,
  add column if not exists client_snooze_count integer not null default 0;

alter table public.appointment_renewal_requests
  add column if not exists requested_new_date date,
  add column if not exists requested_new_start_time time without time zone,
  add column if not exists requested_new_end_time time without time zone,
  add column if not exists request_kind text,
  add column if not exists request_reason text,
  add column if not exists policy_snapshot jsonb not null default '{}'::jsonb;

comment on column public.admin_pendencies.client_snoozed_until is
  'Adiamento de 24h pedido pela CLIENTE no portal (distinto do snooze do Admin em snoozed_until).';
comment on column public.admin_pendencies.client_snooze_count is
  'Quantidade de adiamentos de 24h pedidos pela cliente.';

create index if not exists idx_admin_pendencies_client_snooze
  on public.admin_pendencies (client_snoozed_until)
  where client_snoozed_until is not null and status = 'open';

create index if not exists idx_renewal_requests_pending_requested
  on public.appointment_renewal_requests (status, requested_new_date, requested_new_start_time)
  where status = 'pending';

-- ----------------------------------------------------------------------------
-- 2) CHECK de pendency_type: adiciona os três tipos tardios ao contrato vivo
-- ----------------------------------------------------------------------------
do $do$
declare
  v_constraint text;
begin
  select c.conname
    into v_constraint
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public'
     and t.relname = 'admin_pendencies'
     and c.contype = 'c'
     and pg_get_constraintdef(c.oid) ilike '%unresolved_past_appointment%'
     and pg_get_constraintdef(c.oid) ilike '%pendency_type%'
   order by case when c.conname = 'admin_pendencies_pendency_type_check' then 0 else 1 end
   limit 1;

  if v_constraint is null then
    raise notice 'mq150000: CHECK de pendency_type nao localizado; mantido como esta.';
  elsif pg_get_constraintdef((select oid from pg_constraint where conname = v_constraint)) ilike '%late_cancellation_request%' then
    null; -- já estendido
  else
    execute format('alter table public.admin_pendencies drop constraint %I', v_constraint);
    alter table public.admin_pendencies
      add constraint admin_pendencies_pendency_type_check
      check (
        pendency_type in (
          'service_closure',
          'deferred_payment_due',
          'partial_payment_due',
          'unresolved_past_appointment',
          'overdue_deferred_payment',
          'late_renewal_request',
          'client_reschedule_request',
          'rescheduled_appointment_review',
          'late_cancellation_request',
          'missed_time_reschedule',
          'late_reschedule_request'
        )
      );
  end if;
end $do$;

-- ----------------------------------------------------------------------------
-- 3) Avaliação única de política por agendamento (contrato do frontend)
--    Prazo normal: start - cancellation_limit_hours.
--    Suspenso (portal): service_end + cancellation_limit_hours.
-- ----------------------------------------------------------------------------
create or replace function public.get_appointment_policy_evaluation(p_appointment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_hours integer := 24;
  v_tolerance integer := 15;
  v_tol_snapshot integer;
  v_now timestamptz := now();
  v_appt_date date;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_deadline_ts timestamptz;
  v_suspend_deadline_ts timestamptz;
  v_tolerance_end_ts timestamptz;
  v_is_past_tolerance boolean := false;
  v_has_missed_time boolean := false;
  v_within_deadline boolean := false;
  v_suspended_within boolean := false;
  v_finalized boolean := false;
  v_can_cancel boolean := false;
  v_can_request_late_cancel boolean := false;
  v_can_reschedule boolean := false;
  v_can_request_missed boolean := false;
  v_can_request_late_reschedule boolean := false;
  v_message text := '';
begin
  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_hours := coalesce((v_policies ->> 'cancellation_limit_hours')::integer, 24);
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, 15);

  if p_appointment_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters', 'appointment_id', null,
      'status', null, 'timezone', v_tz,
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours, 'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance, 'delay_tolerance_snapshot_minutes', null,
      'tolerance_end_at', null, 'is_past_tolerance', false, 'has_missed_time', false,
      'can_client_cancel_directly', false, 'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false, 'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Informe um agendamento válido para avaliar a política.',
      'studio_policies', v_policies
    );
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found', 'appointment_id', p_appointment_id,
      'status', null, 'timezone', v_tz,
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours, 'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance, 'delay_tolerance_snapshot_minutes', null,
      'tolerance_end_at', null, 'is_past_tolerance', false, 'has_missed_time', false,
      'can_client_cancel_directly', false, 'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false, 'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Agendamento não encontrado.',
      'studio_policies', v_policies
    );
  end if;

  if v_actor is not null
     and not public.is_admin_or_owner()
     and v_appt.client_id is distinct from v_actor then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden', 'appointment_id', v_appt.id,
      'status', v_appt.status, 'timezone', v_tz,
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours, 'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance,
      'delay_tolerance_snapshot_minutes', v_appt.late_tolerance_snapshot_minutes,
      'tolerance_end_at', null, 'is_past_tolerance', false, 'has_missed_time', false,
      'can_client_cancel_directly', false, 'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false, 'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Este agendamento não pertence à conta informada.',
      'studio_policies', v_policies
    );
  end if;

  v_appt_date := coalesce(v_appt.appointment_date, v_appt.scheduled_date);
  v_tol_snapshot := coalesce(v_appt.late_tolerance_snapshot_minutes, v_tolerance);
  v_start_ts := (v_appt_date + v_appt.start_time) at time zone v_tz;
  v_end_ts := public.get_appointment_end_timestamp_local(
    v_appt_date, v_appt.start_time, v_appt.end_time, v_appt.duration_minutes, v_tz);
  v_deadline_ts := v_start_ts - make_interval(hours => v_hours);
  v_tolerance_end_ts := v_start_ts + make_interval(mins => v_tolerance);
  v_suspend_deadline_ts := coalesce(v_appt.suspended_at, v_end_ts) + make_interval(hours => v_hours);

  v_is_past_tolerance := v_now > v_tolerance_end_ts;
  v_has_missed_time :=
    v_appt.status in ('suspended', 'missed_deadline')
    or (v_is_past_tolerance and v_appt.status = 'confirmed');
  v_within_deadline := v_now <= v_deadline_ts and not v_has_missed_time;
  v_suspended_within := v_appt.status = 'suspended' and v_now <= v_suspend_deadline_ts;
  v_finalized := v_appt.status in (
    'completed', 'cancelled_in_time', 'cancelled_by_admin',
    'cancelled_after_suspension', 'rescheduled', 'no_show'
  );

  v_can_cancel := not v_finalized and (
    (v_appt.status = 'confirmed' and v_within_deadline)
    or v_suspended_within
  );
  v_can_request_late_cancel :=
    not v_finalized
    and v_appt.status in ('confirmed', 'suspended')
    and not v_can_cancel;
  v_can_reschedule := v_can_cancel;
  v_can_request_missed :=
    not v_finalized
    and v_appt.status in ('confirmed', 'suspended', 'missed_deadline')
    and (v_has_missed_time or not v_within_deadline);
  v_can_request_late_reschedule :=
    not v_finalized
    and v_appt.status = 'confirmed'
    and not v_within_deadline
    and not v_has_missed_time;

  if v_finalized then
    v_message := 'Este agendamento já foi finalizado e não aceita cancelamento ou reagendamento pela cliente.';
  elsif v_has_missed_time and not v_suspended_within then
    v_message := format(
      'Tempo de atendimento perdido. A tolerância configurada é de %s min, encerrada em %s, e o prazo de cancelamento de %s h expirou em %s. A solicitação ficará pendente de decisão do administrador.',
      v_tolerance,
      to_char(v_tolerance_end_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI'),
      v_hours,
      to_char(v_suspend_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI')
    );
  elsif v_suspended_within then
    v_message := format(
      'Atendimento suspenso: você pode reagendar ou cancelar até %s (prazo de %s h contado do encerramento do atendimento).',
      to_char(v_suspend_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI'),
      v_hours
    );
  elsif v_within_deadline then
    v_message := format(
      'Você está dentro do prazo de cancelamento/reagendamento de %s h configurado pelo estúdio, até %s.',
      v_hours,
      to_char(v_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI')
    );
  else
    v_message := format(
      'Fora do prazo de cancelamento de %s h configurado pelo estúdio (expirou em %s). A solicitação ficará pendente de decisão do administrador.',
      v_hours,
      to_char(v_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI')
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', 'evaluated',
    'appointment_id', v_appt.id,
    'status', v_appt.status,
    'client_id', v_appt.client_id,
    'pre_client_id', v_appt.pre_registered_client_id,
    'booking_code', v_appt.booking_code,
    'appointment_timestamp_local', to_char(v_start_ts at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'server_now_local', to_char(v_now at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'timezone', v_tz,
    'minutes_until_appointment', floor(extract(epoch from (v_start_ts - v_now)) / 60)::bigint,
    'cancellation_deadline_hours', v_hours,
    'cancellation_deadline_at', to_char(
      case when v_appt.status = 'suspended' then v_suspend_deadline_ts else v_deadline_ts end
      at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'is_within_cancellation_deadline', v_within_deadline or v_suspended_within,
    'delay_tolerance_minutes', v_tolerance,
    'delay_tolerance_snapshot_minutes', v_tol_snapshot,
    'tolerance_end_at', to_char(v_tolerance_end_ts at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'is_past_tolerance', v_is_past_tolerance,
    'has_missed_time', v_has_missed_time,
    'can_client_cancel_directly', v_can_cancel,
    'can_client_request_late_cancellation', v_can_request_late_cancel,
    'can_client_reschedule_directly', v_can_reschedule,
    'can_client_request_missed_time_reschedule', v_can_request_missed,
    'can_client_request_late_reschedule', v_can_request_late_reschedule,
    'policy_summary_message', v_message,
    'studio_policies', v_policies
  );
end;
$function$;

revoke all on function public.get_appointment_policy_evaluation(uuid) from public;
grant execute on function public.get_appointment_policy_evaluation(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4) Cancelamento da cliente com política dinâmica
--    Dentro do prazo -> cancela. Fora -> pendência persistente na Admin.
-- ----------------------------------------------------------------------------
create or replace function public.client_cancel_appointment_with_policy(
  p_appointment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_actor uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_appt public.appointments%rowtype;
  v_eval jsonb;
  v_new_status text;
  v_pendency_id uuid;
  v_client_name text;
  v_service_name text;
  v_email text;
begin
  if p_appointment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento.');
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento não encontrado.');
  end if;

  v_actor := v_uid;
  if v_actor is null and auth.role() = 'service_role' then
    v_actor := v_appt.client_id;
  end if;
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'É necessário estar autenticada.');
  end if;
  if v_appt.client_id is distinct from v_actor and not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento não pertence à sua conta.');
  end if;
  if v_appt.client_id is null then
    return jsonb_build_object('ok', false, 'code', 'registered_client_required', 'message', 'Cancelamento disponível apenas para cliente cadastrada.', 'status', v_appt.status);
  end if;

  if v_appt.status not in ('confirmed', 'suspended') then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Esta reserva não pode ser cancelada pela cliente agora.', 'status', v_appt.status);
  end if;

  v_eval := public.get_appointment_policy_evaluation(v_appt.id);
  if not coalesce((v_eval ->> 'ok')::boolean, false) then
    return v_eval;
  end if;

  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''), 'Atendimento');
  select nullif(btrim(p.full_name), ''), nullif(lower(btrim(p.email)), '')
    into v_client_name, v_email
    from public.profiles p where p.id = v_appt.client_id;
  v_client_name := coalesce(v_client_name, 'Cliente');

  -- Dentro do prazo: cancelamento direto
  if coalesce((v_eval ->> 'can_client_cancel_directly')::boolean, false) then
    v_new_status := case when v_appt.status = 'suspended'
                         then 'cancelled_after_suspension'
                         else 'cancelled_in_time' end;

    perform set_config('mq.audit_reason', coalesce(v_reason, 'Cancelado pela cliente dentro do prazo configurado'), true);

    update public.appointments
       set status = v_new_status,
           cancellation_reason = coalesce(v_reason, 'Cancelado pela cliente dentro do prazo do estúdio'),
           cancelled_at = coalesce(cancelled_at, now()),
           cancelled_by = v_actor,
           slot_released = true,
           updated_at = now()
     where id = v_appt.id;

    update public.appointment_renewal_requests
       set status = 'require_new_booking',
           admin_decision_by = v_actor,
           admin_decision_note = v_reason,
           decided_at = now()
     where appointment_id = v_appt.id and status = 'pending';

    update public.admin_pendencies
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = v_actor,
           resolution_action = 'client_cancelled_within_deadline',
           updated_at = now()
     where appointment_id = v_appt.id
       and status = 'open'
       and pendency_type in (
         'unresolved_past_appointment', 'service_closure', 'late_cancellation_request',
         'missed_time_reschedule', 'late_reschedule_request', 'late_renewal_request',
         'client_reschedule_request'
       );

    begin
      perform public.enqueue_bot_notification(
        case when v_appt.status = 'suspended' then 'suspended_cancel_confirmed' else 'booking_cancelled' end,
        'client_user',
        v_appt.client_id,
        v_email,
        v_client_name,
        'Cancelamento confirmado',
        format('%s, seu atendimento de %s (%s) foi cancelado com sucesso.', v_client_name, v_service_name, v_appt.booking_code),
        'Cancelamento confirmado',
        left(format('%s foi cancelado. Você pode escolher um novo horário quando quiser.', v_service_name), 300),
        'cancellations',
        '/meus-agendamentos',
        jsonb_build_object('appointment_id', v_appt.id, 'booking_code', v_appt.booking_code),
        case when v_appt.status = 'suspended'
             then 'suspended_cancel:' || v_appt.id::text
             else 'booking_cancelled:' || v_appt.id::text end
      );
    exception when others then null;
    end;

    return jsonb_build_object(
      'ok', true,
      'code', 'cancelled_within_deadline',
      'mode', 'direct_within_deadline',
      'cancelled', true,
      'appointment_id', v_appt.id,
      'status', v_new_status,
      'pendency_id', null,
      'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
      'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
      'policy_evaluation', v_eval,
      'message', 'Agendamento cancelado dentro do prazo configurado pelo estúdio.'
    );
  end if;

  -- Fora do prazo: pendência persistente para decisão da Admin (não cancela)
  if not coalesce((v_eval ->> 'can_client_request_late_cancellation')::boolean, false) then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Esta reserva não pode receber solicitação de cancelamento agora.',
      'status', v_appt.status, 'policy_evaluation', v_eval
    );
  end if;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  ) values (
    'late_cancellation_request',
    v_appt.id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    'Cancelamento fora do prazo pendente de decisão',
    coalesce(v_eval ->> 'policy_summary_message', 'Cancelamento solicitado fora do prazo configurado.')
      || ' A solicitação da cliente foi: '
      || coalesce(v_reason, 'sem justificativa informada')
      || '. O agendamento permanece '
      || case when v_appt.status = 'suspended' then 'suspenso' else 'confirmado' end
      || ' até a decisão do administrador.',
    0,
    coalesce(v_appt.appointment_date, v_appt.scheduled_date),
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'client_name', v_client_name,
      'service_name', v_service_name,
      'reason', v_reason,
      'mode', 'pending_admin_decision',
      'policy_evaluation', v_eval
    )
  )
  on conflict do nothing
  returning id into v_pendency_id;

  if v_pendency_id is null then
    select p.id into v_pendency_id
      from public.admin_pendencies p
     where p.appointment_id = v_appt.id
       and p.pendency_type = 'late_cancellation_request'
       and p.status = 'open'
     limit 1;
  end if;

  if v_pendency_id is not null then
    begin
      perform public.enqueue_bot_notification(
        'pendency_alert', 'admin_only', null, null, 'Administracao',
        'Cancelamento fora do prazo pendente',
        format('%s solicitou cancelamento fora do prazo para %s em %s às %s. Decisão pendente no painel.',
          v_client_name, v_service_name,
          to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY'),
          to_char(v_appt.start_time, 'HH24:MI')),
        'Cancelamento fora do prazo pendente',
        left(format('%s solicitou cancelamento fora do prazo. Decisão pendente.', v_client_name), 300),
        'cancellations', '/admin/pendencias',
        jsonb_build_object('appointment_id', v_appt.id, 'pendency_id', v_pendency_id, 'pendency_type', 'late_cancellation_request'),
        'late_cancellation_request:' || v_pendency_id::text
      );
    exception when others then null;
    end;
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', 'late_cancellation_pending_admin',
    'mode', 'pending_admin_decision',
    'cancelled', false,
    'appointment_id', v_appt.id,
    'status', v_appt.status,
    'pendency_id', v_pendency_id,
    'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
    'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
    'policy_evaluation', v_eval,
    'message', 'Solicitação de cancelamento fora do prazo enviada para decisão da administração.'
  );
end;
$function$;

revoke all on function public.client_cancel_appointment_with_policy(uuid, text) from public;
grant execute on function public.client_cancel_appointment_with_policy(uuid, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5) Reagendamento estrito da cliente
--    Dentro do prazo -> reagenda direto (reusa client_reschedule_appointment).
--    Perda de tempo / fora do prazo -> renovação + pendência para a Admin.
-- ----------------------------------------------------------------------------
create or replace function public.client_request_reschedule_strict(
  p_appointment_id uuid,
  p_new_date date,
  p_new_start_time text,
  p_new_reason text default null,
  p_client_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_actor uuid;
  v_reason text := nullif(btrim(coalesce(p_new_reason, '')), '');
  v_note text := nullif(btrim(coalesce(p_client_note, '')), '');
  v_time_text text := nullif(btrim(coalesce(p_new_start_time, '')), '');
  v_appt public.appointments%rowtype;
  v_service public.services%rowtype;
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_eval jsonb;
  v_duration integer;
  v_new_time time;
  v_new_end time;
  v_new_ts timestamptz;
  v_slot jsonb;
  v_res jsonb;
  v_new_id uuid;
  v_request_id uuid;
  v_pendency_id uuid;
  v_kind text;
  v_bot_flow text;
  v_client_name text;
  v_email text;
  v_service_name text;
  v_was_suspended boolean := false;
begin
  v_actor := v_uid;
  if v_actor is null and auth.role() = 'service_role' and p_appointment_id is not null then
    select client_id into v_actor from public.appointments where id = p_appointment_id;
  end if;
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'É necessário estar autenticada.');
  end if;
  if p_appointment_id is null or p_new_date is null or v_time_text is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento, a nova data e o novo horário.');
  end if;
  if v_time_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'Informe um horário válido (HH:MM).');
  end if;
  v_new_time := v_time_text::time;

  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento não encontrado.');
  end if;
  if v_appt.client_id is null then
    return jsonb_build_object('ok', false, 'code', 'registered_client_required', 'message', 'Esta solicitação está disponível apenas para cliente cadastrada.', 'status', v_appt.status);
  end if;
  if v_appt.client_id is distinct from v_actor and not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento não pertence à sua conta.');
  end if;
  if v_appt.status not in ('confirmed', 'suspended', 'missed_deadline') then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Este agendamento não pode ser reagendado pela cliente agora.', 'status', v_appt.status);
  end if;
  v_was_suspended := v_appt.status = 'suspended';

  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_new_ts := (p_new_date + v_new_time) at time zone v_tz;
  if v_new_ts <= now() then
    return jsonb_build_object(
      'ok', false,
      'code', case when p_new_date < (now() at time zone v_tz)::date then 'invalid_date' else 'past_time' end,
      'message', 'Escolha uma data e um horário futuros.',
      'requested_date', p_new_date, 'requested_start_time', to_char(v_new_time, 'HH24:MI')
    );
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;
  v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
  v_new_end := v_new_time + make_interval(mins => v_duration);
  if v_new_end <= v_new_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O término excede o encerramento do dia.', 'requested_date', p_new_date, 'requested_start_time', to_char(v_new_time, 'HH24:MI'));
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  v_slot := public.mq_slot_check(p_new_date, v_new_time, v_new_end, v_appt.service_id, v_appt.id);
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
        else coalesce(v_slot ->> 'message', 'Horário indisponível.') end,
      'requested_date', p_new_date, 'requested_start_time', to_char(v_new_time, 'HH24:MI')
    );
  end if;

  v_eval := public.get_appointment_policy_evaluation(v_appt.id);
  if not coalesce((v_eval ->> 'ok')::boolean, false) then
    return v_eval;
  end if;

  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    nullif(btrim(v_service.name), ''), 'Atendimento');
  select nullif(btrim(p.full_name), ''), nullif(lower(btrim(p.email)), '')
    into v_client_name, v_email
    from public.profiles p where p.id = v_appt.client_id;
  v_client_name := coalesce(v_client_name, 'Cliente');

  -- Dentro do prazo: reagendamento direto pela RPC viva (slot, código, Robô)
  if coalesce((v_eval ->> 'can_client_reschedule_directly')::boolean, false) then
    v_res := public.client_reschedule_appointment(v_appt.id, p_new_date, v_new_time, null);
    if not coalesce((v_res ->> 'ok')::boolean, false) then
      return jsonb_build_object(
        'ok', false,
        'code', coalesce(v_res ->> 'code', 'reschedule_failed'),
        'message', coalesce(v_res ->> 'message', 'Não foi possível reagendar agora.'),
        'requested_date', p_new_date, 'requested_start_time', to_char(v_new_time, 'HH24:MI')
      );
    end if;
    v_new_id := (v_res ->> 'new_appointment_id')::uuid;

    if v_was_suspended then
      begin
        perform public.enqueue_bot_notification(
          'suspended_reschedule_confirmed', 'client_user', v_appt.client_id, v_email, v_client_name,
          'Reagendamento confirmado',
          format('%s, seu atendimento foi reagendado para %s às %s.',
            v_client_name, to_char(p_new_date, 'DD/MM/YYYY'), to_char(v_new_time, 'HH24:MI')),
          'Reagendamento confirmado',
          left(format('Novo horário: %s às %s.', to_char(p_new_date, 'DD/MM/YYYY'), to_char(v_new_time, 'HH24:MI')), 300),
          'reschedules', '/meus-agendamentos',
          jsonb_build_object('appointment_id', v_appt.id, 'new_appointment_id', v_new_id),
          'suspended_resched:' || coalesce(v_new_id::text, v_appt.id::text)
        );
      exception when others then null;
      end;
    end if;

    return jsonb_build_object(
      'ok', true,
      'code', 'direct_rescheduled',
      'mode', 'direct_rescheduled',
      'appointment_id', v_appt.id,
      'new_appointment_id', v_new_id,
      'pendency_id', null,
      'pendency_type', null,
      'requested_date', p_new_date,
      'requested_start_time', to_char(v_new_time, 'HH24:MI'),
      'message', coalesce(v_res ->> 'message', 'Reagendamento confirmado com sucesso.')
    );
  end if;

  -- Perda de tempo ou fora do prazo: solicitação persistente para a Admin
  if v_appt.status in ('suspended', 'missed_deadline')
     or coalesce((v_eval ->> 'has_missed_time')::boolean, false) then
    v_kind := 'missed_time_reschedule';
    v_bot_flow := 'renewal_requested';
  else
    v_kind := 'late_reschedule_request';
    v_bot_flow := 'client_reschedule_requested';
  end if;

  select r.id into v_request_id
    from public.appointment_renewal_requests r
   where r.appointment_id = v_appt.id and r.status = 'pending'
   limit 1;

  if v_request_id is null then
    begin
    insert into public.appointment_renewal_requests (
      appointment_id, client_id, pre_client_id, client_note, status,
      requested_new_date, requested_new_start_time, requested_new_end_time,
      request_kind, request_reason, policy_snapshot
    ) values (
      v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id,
      coalesce(v_note, v_reason), 'pending',
      p_new_date, v_new_time, v_new_end,
      v_kind, v_reason, coalesce(v_eval, '{}'::jsonb)
    )
    returning id into v_request_id;
    exception when unique_violation then
      select r.id into v_request_id
        from public.appointment_renewal_requests r
       where r.appointment_id = v_appt.id and r.status = 'pending'
       limit 1;
    end;
  end if;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, amount_due, due_date, metadata
  ) values (
    v_kind,
    v_appt.id,
    v_request_id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    case when v_kind = 'missed_time_reschedule'
         then 'Reagendamento após perda de tempo'
         else 'Reagendamento fora do prazo' end,
    format(
      '%s solicitou reagendamento de %s (%s às %s) para %s às %s. %s',
      v_client_name,
      v_service_name,
      to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY'),
      to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'),
      to_char(v_new_time, 'HH24:MI'),
      coalesce(v_eval ->> 'policy_summary_message', '')
    ) || coalesce(' Justificativa: ' || v_note, '') || coalesce(' Motivo: ' || v_reason, ''),
    0,
    coalesce(v_appt.appointment_date, v_appt.scheduled_date),
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'new_appointment_date', p_new_date,
      'new_start_time', to_char(v_new_time, 'HH24:MI'),
      'new_end_time', to_char(v_new_end, 'HH24:MI'),
      'requested_new_date', p_new_date,
      'requested_new_start_time', to_char(v_new_time, 'HH24:MI'),
      'client_note', v_note,
      'reason', v_reason,
      'request_kind', v_kind,
      'policy_evaluation', v_eval
    )
  )
  on conflict do nothing
  returning id into v_pendency_id;

  if v_pendency_id is null then
    select p.id into v_pendency_id
      from public.admin_pendencies p
     where p.status = 'open'
       and (p.renewal_request_id = v_request_id
            or (p.appointment_id = v_appt.id and p.pendency_type = v_kind))
     order by p.created_at desc
     limit 1;
  end if;

  if v_pendency_id is not null then
    begin
      perform public.enqueue_bot_notification(
        v_bot_flow, 'admin_only', null, null, 'Administracao',
        'Solicitação de reagendamento pendente',
        format('%s solicitou reagendamento de %s para %s às %s. Decisão pendente no painel.',
          v_client_name, v_service_name,
          to_char(p_new_date, 'DD/MM/YYYY'), to_char(v_new_time, 'HH24:MI')),
        'Solicitação de reagendamento pendente',
        left(format('%s aguarda aprovação do novo horário.', v_client_name), 300),
        'reschedules', '/admin/pendencias',
        jsonb_build_object(
          'appointment_id', v_appt.id, 'request_id', v_request_id,
          'pendency_id', v_pendency_id, 'pendency_type', v_kind,
          'new_appointment_date', p_new_date,
          'new_start_time', to_char(v_new_time, 'HH24:MI')
        ),
        v_bot_flow || ':' || coalesce(v_request_id::text, v_pendency_id::text)
      );
    exception when others then null;
    end;
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', v_kind,
    'mode', 'pending_admin_approval',
    'appointment_id', v_appt.id,
    'new_appointment_id', null,
    'request_id', v_request_id,
    'pendency_id', v_pendency_id,
    'pendency_type', v_kind,
    'requested_date', p_new_date,
    'requested_start_time', to_char(v_new_time, 'HH24:MI'),
    'message', format(
      'Solicitação de reagendamento para %s às %s enviada para aprovação da administração.',
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(v_new_time, 'HH24:MI'))
  );
end;
$function$;

revoke all on function public.client_request_reschedule_strict(uuid, date, text, text, text) from public;
grant execute on function public.client_request_reschedule_strict(uuid, date, text, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6) Decisão unificada da Admin sobre pendência (atômica)
-- ----------------------------------------------------------------------------
create or replace function public.admin_resolve_pendency_action(
  p_pendency_id uuid,
  p_action text,
  p_new_date date default null,
  p_new_start_time text default null,
  p_reason text default null,
  p_payment_method text default null,
  p_amount_paid numeric default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_raw text := lower(nullif(btrim(coalesce(p_action, '')), ''));
  v_action text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_pend public.admin_pendencies%rowtype;
  v_appt public.appointments%rowtype;
  v_service public.services%rowtype;
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_tolerance integer := 15;
  v_target_date date;
  v_target_time time;
  v_target_end time;
  v_duration integer;
  v_slot jsonb;
  v_period text;
  v_new_id uuid;
  v_payment_id uuid;
  v_delegate jsonb;
  v_remaining integer;
  v_client_name text;
  v_email text;
  v_finalized boolean := false;
  v_has_appt boolean := false;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Acesso restrito à administração.');
  end if;
  if p_pendency_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe a pendência.');
  end if;

  v_action := case
    when v_raw in ('complete', 'completed') then 'complete'
    when v_raw in ('approve_reschedule', 'approve', 'reschedule_late', 'approved_late_reschedule') then 'approve_reschedule'
    when v_raw in ('reject_reschedule', 'reject', 'require_new_booking') then 'reject_reschedule'
    when v_raw in ('cancel_appointment', 'cancel', 'cancelled_by_admin') then 'cancel_appointment'
    when v_raw in ('mark_no_show', 'no_show', 'mark_noshow') then 'mark_no_show'
    when v_raw in ('dismiss', 'dismissed', 'ack', 'acknowledge') then 'dismiss'
    else null
  end;
  if v_action is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_action', 'message', 'Decisão inválida. Use complete, approve_reschedule, reject_reschedule, cancel_appointment, mark_no_show ou dismiss.');
  end if;

  select * into v_pend from public.admin_pendencies p where p.id = p_pendency_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Pendência não encontrada.');
  end if;
  if v_pend.status <> 'open' then
    return jsonb_build_object('ok', false, 'code', 'already_resolved', 'message', 'Esta pendência já foi encerrada.', 'pendency_id', v_pend.id);
  end if;

  if v_pend.appointment_id is not null then
    select * into v_appt from public.appointments a where a.id = v_pend.appointment_id for update;
    if found then
      v_has_appt := true;
      v_finalized := v_appt.status in (
        'completed', 'cancelled_in_time', 'cancelled_by_admin',
        'cancelled_after_suspension', 'rescheduled', 'no_show'
      );
      if v_appt.client_id is not null then
        select nullif(btrim(p.full_name), ''), nullif(lower(btrim(p.email)), '')
          into v_client_name, v_email
          from public.profiles p where p.id = v_appt.client_id;
      end if;
    end if;
  end if;
  v_client_name := coalesce(v_client_name, 'Cliente');

  -- Helper inline de aviso à cliente (nunca trava a decisão)
  -- (executado ao final de cada ramo via PERFORM abaixo)

  if v_action = 'dismiss' then
    update public.admin_pendencies
       set status = 'dismissed', resolved_at = now(), resolved_by = v_actor,
           resolution_action = 'dismiss', updated_at = now()
     where id = v_pend.id;

  elsif v_action = 'cancel_appointment' then
    if v_has_appt and not v_finalized then
      perform set_config('mq.audit_reason', coalesce(v_reason, 'Cancelamento decidido pela administração'), true);
      update public.appointments
         set status = 'cancelled_by_admin',
             cancellation_reason = coalesce(v_reason, 'Cancelado pela administração'),
             cancelled_at = coalesce(cancelled_at, now()),
             cancelled_by = v_actor,
             slot_released = true,
             updated_at = now()
       where id = v_appt.id and status in ('pending', 'confirmed', 'in_progress', 'suspended', 'missed_deadline');
    end if;
    if v_pend.renewal_request_id is not null then
      update public.appointment_renewal_requests
         set status = 'require_new_booking', admin_decision_by = v_actor,
             admin_decision_note = coalesce(v_notes, v_reason), decided_at = now()
       where id = v_pend.renewal_request_id and status = 'pending';
    end if;

  elsif v_action = 'mark_no_show' then
    if v_has_appt and not v_finalized then
      perform set_config('mq.audit_reason', coalesce(v_reason, 'Falta registrada pela administração'), true);
      update public.appointments
         set status = 'no_show', updated_at = now()
       where id = v_appt.id and status in ('confirmed', 'in_progress', 'suspended', 'missed_deadline');
    end if;
    if v_pend.renewal_request_id is not null then
      update public.appointment_renewal_requests
         set status = 'require_new_booking', admin_decision_by = v_actor,
             admin_decision_note = coalesce(v_notes, v_reason), decided_at = now()
       where id = v_pend.renewal_request_id and status = 'pending';
    end if;

  elsif v_action = 'reject_reschedule' then
    if v_pend.renewal_request_id is not null then
      update public.appointment_renewal_requests
         set status = 'require_new_booking', admin_decision_by = v_actor,
             admin_decision_note = coalesce(v_notes, v_reason, 'Solicitação recusada pela administração'),
             decided_at = now()
       where id = v_pend.renewal_request_id and status = 'pending';
    elsif v_has_appt then
      update public.appointment_renewal_requests
         set status = 'require_new_booking', admin_decision_by = v_actor,
             admin_decision_note = coalesce(v_notes, v_reason, 'Solicitação recusada pela administração'),
             decided_at = now()
       where appointment_id = v_appt.id and status = 'pending';
    end if;

  elsif v_action = 'approve_reschedule' then
    if v_pend.pendency_type = 'late_cancellation_request' then
      return jsonb_build_object('ok', false, 'code', 'invalid_for_type', 'message', 'Solicitação de cancelamento não pode ser aprovada como reagendamento.', 'pendency_id', v_pend.id);
    end if;
    if not v_has_appt then
      return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento vinculado não encontrado.', 'pendency_id', v_pend.id);
    end if;
    if v_finalized then
      return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Agendamento já finalizado não pode ser reagendado.', 'pendency_id', v_pend.id, 'appointment_id', v_appt.id);
    end if;

    v_target_date := coalesce(
      p_new_date,
      nullif(v_pend.metadata ->> 'new_appointment_date', '')::date,
      nullif(v_pend.metadata ->> 'requested_new_date', '')::date
    );
    v_target_time := coalesce(
      nullif(btrim(coalesce(p_new_start_time, '')), '')::time,
      nullif(v_pend.metadata ->> 'new_start_time', '')::time,
      nullif(v_pend.metadata ->> 'requested_new_start_time', '')::time
    );
    if v_target_date is null or v_target_time is null then
      return jsonb_build_object('ok', false, 'code', 'missing_target_slot', 'message', 'Informe a nova data e horário para aprovar o reagendamento.', 'pendency_id', v_pend.id, 'appointment_id', v_appt.id);
    end if;

    v_policies := public.get_studio_schedule_policies();
    v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
    v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, 15);
    if (v_target_date + v_target_time) at time zone v_tz <= now() then
      return jsonb_build_object('ok', false, 'code', 'past_time', 'message', 'Escolha um horário futuro para aprovar o reagendamento.', 'pendency_id', v_pend.id, 'appointment_id', v_appt.id);
    end if;

    if v_appt.service_id is not null then
      select * into v_service from public.services s where s.id = v_appt.service_id;
    end if;
    v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
    v_target_end := v_target_time + make_interval(mins => v_duration);
    if v_target_end <= v_target_time then
      return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O término excede o encerramento do dia.', 'pendency_id', v_pend.id, 'appointment_id', v_appt.id);
    end if;

    perform pg_advisory_xact_lock(hashtext('mq_appointments:' || v_target_date::text));
    v_slot := public.mq_slot_check(v_target_date, v_target_time, v_target_end, v_appt.service_id, v_appt.id);
    if not coalesce((v_slot ->> 'ok')::boolean, false) then
      return jsonb_build_object(
        'ok', false, 'code', coalesce(v_slot ->> 'code', 'slot_taken'),
        'message', coalesce(v_slot ->> 'message', 'Horário indisponível para aprovação.'),
        'pendency_id', v_pend.id, 'appointment_id', v_appt.id
      );
    end if;
    v_period := coalesce(nullif(v_slot ->> 'period', ''), public.derive_period(v_target_time));

    perform set_config('mq.audit_reason', coalesce(v_reason, 'Reagendamento aprovado pela administração'), true);

    insert into public.appointments (
      client_id, pre_registered_client_id, service_id, service_name, service_snapshot_name,
      price, price_snapshot, duration_minutes, scheduled_date, appointment_date,
      start_time, end_time, period, status, booking_origin, rescheduled_from_id,
      previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role,
      booking_code, late_tolerance_snapshot_minutes, notes
    ) values (
      v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id,
      coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), nullif(btrim(v_service.name), ''), 'Atendimento'),
      coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), nullif(btrim(v_service.name), ''), 'Atendimento'),
      coalesce(v_appt.price_snapshot, v_appt.price, 0),
      coalesce(v_appt.price_snapshot, v_appt.price, 0),
      v_duration,
      v_target_date, v_target_date, v_target_time, v_target_end, v_period,
      'confirmed', 'rescheduled', v_appt.id,
      coalesce(v_appt.appointment_date, v_appt.scheduled_date), v_appt.start_time,
      now(), 'admin',
      public.generate_booking_code(), v_tolerance,
      coalesce(v_notes, v_appt.notes)
    )
    returning id into v_new_id;

    update public.appointments
       set status = 'rescheduled', slot_released = true, updated_at = now()
     where id = v_appt.id;

    if v_pend.renewal_request_id is not null then
      update public.appointment_renewal_requests
         set status = 'approved_late_reschedule', admin_decision_by = v_actor,
             admin_decision_note = coalesce(v_notes, v_reason, 'Reagendamento aprovado pela administração'),
             new_appointment_id = v_new_id, decided_at = now()
       where id = v_pend.renewal_request_id and status = 'pending';
    end if;

    begin
      perform public.enqueue_bot_notification(
        case when v_appt.status = 'suspended' then 'suspended_reschedule_confirmed' else 'booking_rescheduled' end,
        'client_user', v_appt.client_id, v_email, v_client_name,
        case when v_appt.status = 'suspended' then 'Reagendamento confirmado' else 'Horário reagendado' end,
        format('%s, seu atendimento foi reagendado para %s às %s.',
          v_client_name, to_char(v_target_date, 'DD/MM/YYYY'), to_char(v_target_time, 'HH24:MI')),
        case when v_appt.status = 'suspended' then 'Reagendamento confirmado' else 'Horário reagendado' end,
        left(format('Novo horário: %s às %s.', to_char(v_target_date, 'DD/MM/YYYY'), to_char(v_target_time, 'HH24:MI')), 300),
        'reschedules', '/meus-agendamentos',
        jsonb_build_object('appointment_id', v_appt.id, 'new_appointment_id', v_new_id),
        'admin_approve_resched:' || v_new_id::text
      );
    exception when others then null;
    end;

  elsif v_action = 'complete' then
    if v_pend.appointment_id is not null and v_has_appt and not v_finalized then
      v_delegate := public.admin_resolve_service_pendency(
        v_appt.id,
        'completed',
        case
          when coalesce(p_amount_paid, 0) > 0 then 'pay_now'
          when lower(coalesce(p_payment_method, '')) = 'deferred' then 'pay_later'
          else 'none'
        end,
        case when lower(coalesce(p_payment_method, '')) = 'deferred' then null else nullif(btrim(coalesce(p_payment_method, '')), '') end,
        'full',
        p_amount_paid,
        null,
        coalesce(v_notes, v_reason)
      );
      if not coalesce((v_delegate ->> 'ok')::boolean, false) then
        return jsonb_build_object(
          'ok', false,
          'code', coalesce(v_delegate ->> 'code', 'complete_failed'),
          'message', coalesce(v_delegate ->> 'message', 'Não foi possível concluir o atendimento.'),
          'pendency_id', v_pend.id, 'appointment_id', v_appt.id
        );
      end if;
      v_payment_id := nullif(v_delegate ->> 'payment_id', '')::uuid;
    end if;
  end if;

  -- Resolve a pendência decidida (lidas acima as devidas baixas do agendamento)
  if v_action <> 'dismiss' then
    update public.admin_pendencies
       set status = 'resolved', resolved_at = now(), resolved_by = v_actor,
           resolution_action = v_action, updated_at = now()
     where id = v_pend.id;

    -- Baixa irmã: decisões finais encerram as demais pendências do atendimento
    if v_action in ('complete', 'cancel_appointment', 'mark_no_show', 'approve_reschedule')
       and v_pend.appointment_id is not null then
      update public.admin_pendencies
         set status = 'resolved', resolved_at = now(), resolved_by = v_actor,
             resolution_action = v_action, updated_at = now()
       where appointment_id = v_pend.appointment_id
         and id <> v_pend.id
         and status = 'open'
         and pendency_type in (
           'unresolved_past_appointment', 'service_closure', 'late_cancellation_request',
           'missed_time_reschedule', 'late_reschedule_request', 'late_renewal_request'
         );
    end if;

    -- Aviso à cliente sobre a decisão (fluxo genérico do catálogo do Robô)
    if v_appt.client_id is not null and v_action in ('cancel_appointment', 'reject_reschedule') then
      begin
        perform public.enqueue_bot_notification(
          'pendency_resolved_by_admin', 'client_user', v_appt.client_id, v_email, v_client_name,
          'Atualização sobre sua pendência',
          format('%s, a pendência do seu atendimento (%s) foi decidida pela administração. %s',
            v_client_name,
            coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento'),
            coalesce(v_reason, '')),
          'Atualização sobre sua pendência',
          left(coalesce(v_reason, 'A pendência foi encerrada pela administração.'), 300),
          'reminders', '/cliente/pendencias',
          jsonb_build_object('appointment_id', v_pend.appointment_id, 'pendency_id', v_pend.id, 'action', v_action),
          'pendency_action:' || v_pend.id::text || ':' || v_action
        );
      exception when others then null;
      end;
    end if;
  end if;

  select count(*) into v_remaining
    from public.admin_pendencies p
   where p.status = 'open';

  return jsonb_build_object(
    'ok', true,
    'code', v_action,
    'message', coalesce(v_reason, 'Decisão registrada com sucesso.'),
    'pendency_id', v_pend.id,
    'appointment_id', v_pend.appointment_id,
    'new_appointment_id', v_new_id,
    'payment_id', v_payment_id,
    'remaining_open_count', v_remaining,
    'updated_cash_overview', null
  );
end;
$function$;

revoke all on function public.admin_resolve_pendency_action(uuid, text, date, text, text, text, numeric, text) from public;
grant execute on function public.admin_resolve_pendency_action(uuid, text, date, text, text, text, numeric, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7) Snooze da CLIENTE: "Resolver depois" por 24h sem sair da lista
-- ----------------------------------------------------------------------------
create or replace function public.client_snooze_pendency(p_appointment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_until timestamptz := now() + interval '24 hours';
  v_count integer := 0;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'É necessário estar autenticada.');
  end if;
  if p_appointment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento.');
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id and a.client_id = v_uid
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento não encontrado.');
  end if;
  if v_appt.status <> 'suspended' then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Somente pendências suspensas podem ser adiadas.', 'status', v_appt.status);
  end if;

  -- Garante a pendência espelho aberta (o sync do Admin também a cria)
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, title, description,
    amount_due, due_date, metadata
  ) values (
    'unresolved_past_appointment', v_appt.id, v_appt.client_id,
    'Atendimento passado sem baixa',
    coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento')
      || ' • ' || to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY')
      || ' às ' || to_char(v_appt.start_time, 'HH24:MI'),
    0,
    coalesce(v_appt.appointment_date, v_appt.scheduled_date),
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'start_time', to_char(v_appt.start_time, 'HH24:MI'),
      'end_time', to_char(v_appt.end_time, 'HH24:MI')
    )
  )
  on conflict do nothing;

  update public.admin_pendencies
     set client_snoozed_until = v_until,
         client_snooze_count = coalesce(client_snooze_count, 0) + 1,
         updated_at = now()
   where appointment_id = v_appt.id
     and pendency_type = 'unresolved_past_appointment'
     and status = 'open'
  returning client_snooze_count into v_count;

  return jsonb_build_object(
    'ok', true,
    'code', 'client_snoozed_24h',
    'appointment_id', v_appt.id,
    'client_snoozed_until', v_until,
    'client_snooze_count', coalesce(v_count, 0),
    'message', 'Aviso adiado por 24 horas. A pendência continua na sua lista.'
  );
end;
$function$;

revoke all on function public.client_snooze_pendency(uuid) from public;
grant execute on function public.client_snooze_pendency(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8) Lista do portal estendida: modal_items + snooze da cliente.
--    Mesma sincronização/leitura da versão viva; apenas campos aditivos.
--    Nenhum campo financeiro (preço, pagamento, caixa) é selecionado.
-- ----------------------------------------------------------------------------
create or replace function public.client_list_pendencies_fast()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_policies jsonb;
  v_hours integer := 24;
  v_tz text := 'America/Porto_Velho';
  v_items jsonb := '[]'::jsonb;
  v_modal_items jsonb := '[]'::jsonb;
  v_count integer := 0;
  v_modal_count integer := 0;
  v_row record;
begin
  if v_uid is null then
    raise exception 'Sessao expirada. Faca login novamente.' using errcode = '42501';
  end if;

  v_policies := public.get_studio_schedule_policies();
  v_hours := coalesce((v_policies ->> 'cancellation_limit_hours')::integer, 24);
  v_tz := coalesce(nullif(btrim(v_policies ->> 'timezone'), ''), 'America/Porto_Velho');

  -- Sincronização rápida somente dos agendamentos do próprio cliente
  update public.appointments a
     set status = 'suspended',
         suspended_at = coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
   where a.client_id = v_uid
     and a.deleted_at is null
     and a.history_deleted_at is null
     and a.status = 'confirmed'
     and public.get_appointment_end_timestamp_local(a.appointment_date, a.start_time, a.end_time, a.duration_minutes, v_tz) < now();

  -- Pendência espelho no Admin, se ainda não existir (nunca trava o portal)
  begin
    insert into public.admin_pendencies (pendency_type, appointment_id, client_id, title, description, amount_due, due_date, metadata)
    select 'unresolved_past_appointment', a.id, a.client_id,
           'Atendimento passado sem baixa',
           coalesce(nullif(btrim(pr.full_name), ''), 'Cliente') || ' • ' || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico') || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
           0, a.appointment_date,
           jsonb_build_object('booking_code', a.booking_code, 'start_time', a.start_time, 'end_time', a.end_time)
      from public.appointments a
      left join public.profiles pr on pr.id = a.client_id
     where a.client_id = v_uid
       and a.deleted_at is null
       and a.history_deleted_at is null
       and a.status = 'suspended'
       and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    on conflict do nothing;
  exception when others then
    null;
  end;

  -- Aviso ao cliente por agendamento, dentro ou fora do prazo (sem dados financeiros)
  begin
    for v_row in
      select a.id,
             (now() > coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
               + make_interval(hours => v_hours)) as expired
        from public.appointments a
       where a.client_id = v_uid
         and a.deleted_at is null
         and a.history_deleted_at is null
         and a.status = 'suspended'
         and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    loop
      perform public.enqueue_bot_notification(
        case when v_row.expired then 'client_pendency_deadline_expired'
             else 'client_pendency_suspended_within_deadline' end,
        'client_user',
        v_uid,
        (select nullif(lower(btrim(p.email)), '') from public.profiles p where p.id = v_uid),
        (select coalesce(nullif(btrim(p.full_name), ''), 'Cliente') from public.profiles p where p.id = v_uid),
        case when v_row.expired then 'Prazo encerrado para este atendimento'
             else 'Atendimento suspenso apos o horario marcado' end,
        case when v_row.expired
             then 'Seu prazo de ' || v_hours || ' hora(s) foi encerrado. Exclua esta pendencia no seu portal e solicite um novo agendamento.'
             else 'Seu atendimento encerrou e ficou suspenso. Voce pode reagendar ou cancelar dentro do prazo de ' || v_hours || ' hora(s).' end,
        case when v_row.expired then 'Prazo encerrado para este atendimento'
             else 'Atendimento suspenso apos o horario marcado' end,
        case when v_row.expired
             then 'Prazo encerrado. Exclua a pendencia e solicite um novo agendamento.'
             else 'Voce pode reagendar ou cancelar em ate ' || v_hours || ' hora(s) do encerramento.' end,
        'reminders',
        '/cliente/pendencias',
        jsonb_build_object('appointment_id', v_row.id, 'deadline_hours', v_hours, 'is_deadline_expired', v_row.expired),
        'client_pend:' || v_row.id::text || ':' || case when v_row.expired then 'expired' else 'within' end
      );
    end loop;
  exception when others then
    null;
  end;

  select
    coalesce(jsonb_agg(to_jsonb(x) order by x.appointment_date, x.start_time), '[]'::jsonb),
    coalesce(jsonb_agg(to_jsonb(x) order by x.appointment_date, x.start_time) filter (where x.should_show_modal), '[]'::jsonb),
    count(*),
    count(*) filter (where x.should_show_modal)
  into v_items, v_modal_items, v_count, v_modal_count
  from (
    select
      base.appointment_id,
      base.pendency_id,
      base.service_id,
      base.service_name,
      base.appointment_date,
      base.start_time,
      base.end_time,
      base.period,
      base.status,
      base.suspended_at,
      base.service_end_at,
      base.deadline_hours,
      base.deadline_at,
      base.is_deadline_expired,
      base.remaining_seconds,
      case when base.is_deadline_expired then '["delete"]'::jsonb
           else '["reschedule", "cancel"]'::jsonb end as allowed_actions,
      case when base.is_deadline_expired then 'Prazo Encerrado' else 'Agendamento Suspenso' end as status_title,
      case when base.is_deadline_expired
           then 'Prazo de ' || base.deadline_hours || ' hora(s) encerrado. Exclua esta pendencia e solicite um novo agendamento.'
           else 'Agendamento suspenso apos o horario marcado. Voce pode reagendar ou cancelar dentro do prazo de ' || base.deadline_hours || ' hora(s).' end as status_message,
      base.has_pending_reschedule_request,
      base.client_snoozed_until,
      base.client_snooze_count,
      (base.client_snoozed_until is null or base.client_snoozed_until <= now()) as should_show_modal
    from (
      select
        a.id as appointment_id,
        p.id as pendency_id,
        a.service_id,
        coalesce(nullif(btrim(a.service_snapshot_name), ''), nullif(a.service_name, ''), 'Atendimento') as service_name,
        a.appointment_date,
        to_char(a.start_time, 'HH24:MI') as start_time,
        to_char(a.end_time, 'HH24:MI') as end_time,
        a.period,
        a.status,
        a.suspended_at,
        public.get_appointment_end_timestamp_local(a.appointment_date, a.start_time, a.end_time, a.duration_minutes, v_tz) as service_end_at,
        v_hours as deadline_hours,
        (coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
          + make_interval(hours => v_hours)) as deadline_at,
        (now() > coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
          + make_interval(hours => v_hours)) as is_deadline_expired,
        greatest(0, extract(epoch from (
          coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
          + make_interval(hours => v_hours) - now()))::integer) as remaining_seconds,
        coalesce(a.attendance_status = 'reschedule_requested', false) as has_pending_reschedule_request,
        p.client_snoozed_until,
        coalesce(p.client_snooze_count, 0) as client_snooze_count
      from public.appointments a
      left join public.admin_pendencies p
        on p.appointment_id = a.id
       and p.pendency_type = 'unresolved_past_appointment'
       and p.status = 'open'
      where a.client_id = v_uid
        and a.deleted_at is null
        and a.history_deleted_at is null
        and not public.is_appointment_finalized_for_archive(a.status)
        and (a.status = 'suspended' or a.attendance_status = 'reschedule_requested')
    ) base
  ) x;

  return jsonb_build_object(
    'items', v_items,
    'modal_items', v_modal_items,
    'open_count', v_count,
    'modal_count', v_modal_count,
    'deadline_hours', v_hours,
    'server_time', now()
  );
end;
$function$;

comment on function public.client_list_pendencies_fast() is
  'Portal do cliente: pendencias apos horario final, com prazo dinamico do estudio, modal_items e snooze de 24h da cliente. Nunca retorna valores, pagamentos ou dados de caixa.';

revoke all on function public.client_list_pendencies_fast() from public;
grant execute on function public.client_list_pendencies_fast() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9) Patch cirúrgico: sync do Admin inclui PRÉ-CADASTRADAS na suspensão
--    automática e no aviso por Robô (hoje restrito a client_id NOT NULL).
--    Âncora ausente -> NOTICE e função viva permanece intacta.
-- ----------------------------------------------------------------------------
do $do$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'sync_and_list_admin_pendencies';

  if v_def is null then
    raise notice 'mq150000: sync_and_list_admin_pendencies nao encontrada; patch ignorado.';
  elsif position('pcr.email' in v_def) > 0 then
    null; -- já aplicado
  elsif position('MQ_PEND_SUSP_BY_END' in v_def) = 0
     or position($frag$     and a.client_id is not null
     and a.status = 'confirmed'$frag$ in v_def) = 0
     or position($frag$'client_user', a.client_id, nullif(lower(btrim(coalesce(pr.email, ''))), ''), coalesce(nullif(btrim(pr.full_name), ''), 'Cliente'),$frag$ in v_def) = 0
     or position($frag$      from public.appointments a
      join public.profiles pr on pr.id = a.client_id
     where a.deleted_at is null
       and a.history_deleted_at is null
       and a.client_id is not null
       and a.status = 'suspended'$frag$ in v_def) = 0 then
    raise notice 'mq150000: fragmento do bloco MQ_PEND_SUSP_BY_END nao localizado; patch de pre-cadastradas ignorado.';
  else
    v_def := replace(v_def,
      $frag$     and a.client_id is not null
     and a.status = 'confirmed'$frag$,
      $frag$     and (a.client_id is not null or a.pre_registered_client_id is not null)
     and a.status = 'confirmed'$frag$);
    v_def := replace(v_def,
      $frag$'client_user', a.client_id, nullif(lower(btrim(coalesce(pr.email, ''))), ''), coalesce(nullif(btrim(pr.full_name), ''), 'Cliente'),$frag$,
      $frag$'client_user', a.client_id, nullif(lower(btrim(coalesce(pr.email, pcr.email, ''))), ''), coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(pcr.first_name), ''), 'Cliente'),$frag$);
    v_def := replace(v_def,
      $frag$coalesce(nullif(btrim(pr.full_name), ''), 'Cliente') || ' • '$frag$,
      $frag$coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(pcr.first_name), ''), 'Cliente') || ' • '$frag$);
    v_def := replace(v_def,
      $frag$      from public.appointments a
      join public.profiles pr on pr.id = a.client_id
     where a.deleted_at is null
       and a.history_deleted_at is null
       and a.client_id is not null
       and a.status = 'suspended'$frag$,
      $frag$      from public.appointments a
      left join public.profiles pr on pr.id = a.client_id
      left join public.pre_registered_clients pcr on pcr.id = a.pre_registered_client_id
     where a.deleted_at is null
       and a.history_deleted_at is null
       and (a.client_id is not null or a.pre_registered_client_id is not null)
       and a.status = 'suspended'$frag$);
    begin
      execute v_def;
    exception when others then
      raise notice 'mq150000: patch de pre-cadastradas nao aplicado (%). Funcao viva preservada.', sqlerrm;
    end;
  end if;
end $do$;

-- ----------------------------------------------------------------------------
-- 10) Patch cirúrgico: admin_resolve_service_pendency também resolve
--     unresolved_past_appointment (hoje só service_closure). Âncora ausente
--     -> NOTICE e função viva permanece intacta.
-- ----------------------------------------------------------------------------
do $do$
declare
  v_def text;
  v_anchor text := $frag$  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         updated_at = now()
   where appointment_id = v_appt.id
     and pendency_type = 'service_closure'
     and status = 'open';$frag$;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'admin_resolve_service_pendency';

  if v_def is null then
    raise notice 'mq150000: admin_resolve_service_pendency nao encontrada; patch ignorado.';
  elsif position('unresolved_past_appointment' in v_def) > 0
        and position($frag$resolution_action = 'admin_service_resolved'$frag$ in v_def) > 0 then
    null; -- já aplicado
  elsif position(v_anchor in v_def) = 0 then
    raise notice 'mq150000: ancora final de admin_resolve_service_pendency nao localizada; patch ignorado.';
  else
    v_def := replace(v_def, v_anchor, v_anchor || $frag$

  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         resolution_action = 'admin_service_resolved',
         updated_at = now()
   where appointment_id = v_appt.id
     and pendency_type = 'unresolved_past_appointment'
     and status = 'open';$frag$);
    begin
      execute v_def;
    exception when others then
      raise notice 'mq150000: patch de unresolved_past_appendency nao aplicado (%). Funcao viva preservada.', sqlerrm;
    end;
  end if;
end $do$;
