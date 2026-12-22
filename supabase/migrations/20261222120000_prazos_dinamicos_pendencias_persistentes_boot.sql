-- ============================================================
-- Prazos dinâmicos, pendências persistentes e boot sem flash
-- ============================================================
-- Auditoria resumida (Etapa 1):
-- * cancel_appointment_with_deadline_check usava America/Sao_Paulo e, fora do
--   prazo, cancelava mesmo assim como missed_deadline.
-- * sync_and_list_admin_pendencies suspendia os vencidos antes de procurar
--   confirmed vencidos; suspensas por atraso nunca ganhavam pendência.
-- * request_suspended_renewal não criava admin_pendencies nem bot.
-- * client_reschedule_appointment não validava o prazo de cancelamento.
-- * auto_resolve_related_notifications resolvia notificações de pendências
--   abertas ao tocar o agendamento relacionado.
-- * get_fast_boot_context repetia infer_gender_from_name e fixava o fuso.
--
-- Esta migração é aditiva e idempotente. Ela preserva assinaturas legadas,
-- reutiliza business_settings/admin_pendencies/appointment_renewal_requests
-- e passa a usar sempre o relógio oficial do servidor no fuso do estúdio.
-- ============================================================

alter table public.admin_pendencies
  add column if not exists resolution_action text;

alter table public.appointment_renewal_requests
  add column if not exists requested_new_date date,
  add column if not exists requested_new_start_time time without time zone,
  add column if not exists requested_new_end_time time without time zone,
  add column if not exists request_kind text,
  add column if not exists request_reason text,
  add column if not exists policy_snapshot jsonb not null default '{}'::jsonb;

comment on column public.admin_pendencies.resolution_action is
  'Decisão final aplicada na pendência: complete, approve_reschedule, reject_reschedule, cancel_appointment, mark_no_show, dismiss ou ação automática.';
comment on column public.appointment_renewal_requests.requested_new_date is
  'Data desejada pela cliente em solicitação estrita de reagendamento.';
comment on column public.appointment_renewal_requests.requested_new_start_time is
  'Horário inicial desejado pela cliente em solicitação estrita de reagendamento.';
comment on column public.appointment_renewal_requests.requested_new_end_time is
  'Horário final calculado pela duração do serviço na solicitação estrita.';
comment on column public.appointment_renewal_requests.request_kind is
  'Origem da solicitação: missed_time_reschedule, late_reschedule_request ou suspended_renewal.';
comment on column public.appointment_renewal_requests.policy_snapshot is
  'Snapshot jsonb de get_appointment_policy_evaluation no momento da solicitação.';

create index if not exists idx_renewal_requests_pending_requested
  on public.appointment_renewal_requests (status, requested_new_date, requested_new_start_time)
  where status = 'pending';

create index if not exists idx_notification_events_open_unread_boot
  on public.notification_events (recipient_role, recipient_user_id, created_at desc)
  where is_read = false and resolution_status = 'open';

update public.admin_pendencies p
   set resolution_action = nullif(p.metadata ->> 'resolution_action', '')
 where p.resolution_action is null
   and nullif(p.metadata ->> 'resolution_action', '') is not null;

do $$
begin
  alter table public.admin_pendencies
    drop constraint if exists admin_pendencies_pendency_type_check;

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
end;
$$;

-- ------------------------------------------------------------
-- Parte A: políticas centralizadas do estúdio
-- ------------------------------------------------------------
create or replace function public.get_studio_schedule_policies()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_row public.business_settings%rowtype;
  v_tz text;
  v_local_ts timestamp;
begin
  select *
    into v_row
    from public.business_settings bs
   order by bs.updated_at desc, bs.id desc
   limit 1;

  v_tz := coalesce(nullif(btrim(v_row.studio_timezone), ''), 'America/Porto_Velho');
  begin
    v_local_ts := now() at time zone v_tz;
  exception when others then
    v_tz := 'America/Porto_Velho';
    v_local_ts := now() at time zone v_tz;
  end;

  return jsonb_build_object(
    'ok', true,
    'settings_id', v_row.id,
    'studio_name', v_row.studio_name,
    'phone_whatsapp', v_row.phone_whatsapp,
    'studio_timezone', v_tz,
    'timezone', v_tz,
    'cancellation_limit_hours', coalesce(v_row.cancellation_limit_hours, 24),
    'cancellation_deadline_hours', coalesce(v_row.cancellation_limit_hours, 24),
    'late_tolerance_minutes', coalesce(v_row.late_tolerance_minutes, 15),
    'delay_tolerance_minutes', coalesce(v_row.late_tolerance_minutes, 15),
    'slot_interval_minutes', coalesce(v_row.slot_interval_minutes, 15),
    'morning_start', v_row.morning_start,
    'morning_end', v_row.morning_end,
    'afternoon_start', v_row.afternoon_start,
    'afternoon_end', v_row.afternoon_end,
    'night_start', v_row.night_start,
    'night_end', v_row.night_end,
    'server_now_local', to_char(v_local_ts, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'server_now', now(),
    'updated_at', v_row.updated_at
  );
end;
$function$;

revoke all on function public.get_studio_schedule_policies() from public;
grant execute on function public.get_studio_schedule_policies() to authenticated, service_role;

-- ------------------------------------------------------------
-- Parte B: avaliação única da política por agendamento
-- ------------------------------------------------------------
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
  v_now timestamptz := now();
  v_appt_ts timestamptz;
  v_deadline_ts timestamptz;
  v_tolerance_end_ts timestamptz;
  v_is_past_tolerance boolean := false;
  v_has_missed_time boolean := false;
  v_within_deadline boolean := false;
  v_can_cancel boolean := false;
  v_can_request_late_cancel boolean := false;
  v_can_reschedule boolean := false;
  v_can_request_missed boolean := false;
  v_message text := '';
  v_local_now timestamp;
begin
  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_hours := coalesce((v_policies ->> 'cancellation_limit_hours')::integer, v_hours);
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, v_tolerance);
  v_local_now := v_now at time zone v_tz;

  if p_appointment_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_parameters',
      'appointment_id', null,
      'appointment_timestamp_local', null,
      'server_now_local', to_char(v_local_now, 'YYYY-MM-DD"T"HH24:MI:SS'),
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours,
      'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance,
      'delay_tolerance_snapshot_minutes', null,
      'is_past_tolerance', false,
      'has_missed_time', false,
      'can_client_cancel_directly', false,
      'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false,
      'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Informe um agendamento válido para avaliar a política.',
      'studio_policies', v_policies
    );
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'appointment_id', p_appointment_id,
      'appointment_timestamp_local', null,
      'server_now_local', to_char(v_local_now, 'YYYY-MM-DD"T"HH24:MI:SS'),
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours,
      'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance,
      'delay_tolerance_snapshot_minutes', null,
      'is_past_tolerance', false,
      'has_missed_time', false,
      'can_client_cancel_directly', false,
      'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false,
      'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Agendamento não encontrado.',
      'studio_policies', v_policies
    );
  end if;

  if v_actor is not null
     and not public.is_admin_or_owner()
     and v_appt.client_id is distinct from v_actor then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'appointment_id', v_appt.id,
      'appointment_timestamp_local', null,
      'server_now_local', to_char(v_local_now, 'YYYY-MM-DD"T"HH24:MI:SS'),
      'minutes_until_appointment', null,
      'cancellation_deadline_hours', v_hours,
      'cancellation_deadline_at', null,
      'is_within_cancellation_deadline', false,
      'delay_tolerance_minutes', v_tolerance,
      'delay_tolerance_snapshot_minutes', v_appt.late_tolerance_snapshot_minutes,
      'is_past_tolerance', false,
      'has_missed_time', false,
      'can_client_cancel_directly', false,
      'can_client_request_late_cancellation', false,
      'can_client_reschedule_directly', false,
      'can_client_request_missed_time_reschedule', false,
      'can_client_request_late_reschedule', false,
      'policy_summary_message', 'Este agendamento não pertence à conta informada.',
      'studio_policies', v_policies
    );
  end if;

  v_appt_ts := (v_appt.appointment_date + v_appt.start_time) at time zone v_tz;
  v_deadline_ts := v_appt_ts - make_interval(hours => v_hours);
  v_tolerance_end_ts := v_appt_ts + make_interval(mins => v_tolerance);
  v_is_past_tolerance := v_now > v_tolerance_end_ts;
  v_has_missed_time :=
    v_appt.status in ('suspended', 'missed_deadline')
    or (v_is_past_tolerance and v_appt.status in ('confirmed', 'suspended'));
  v_within_deadline := v_now <= v_deadline_ts and not v_has_missed_time;

  v_can_cancel := v_appt.status = 'confirmed' and v_within_deadline;
  v_can_request_late_cancel :=
    v_appt.status in ('confirmed', 'suspended') and not v_within_deadline;
  v_can_reschedule := v_appt.status = 'confirmed' and v_within_deadline and not v_has_missed_time;
  v_can_request_missed :=
    v_appt.status in ('confirmed', 'suspended', 'missed_deadline')
    and (v_has_missed_time or not v_within_deadline);

  if v_appt.status in ('completed', 'cancelled_in_time', 'cancelled_by_admin',
                       'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline')
     and v_appt.status <> 'missed_deadline' then
    v_message := 'Este agendamento já foi finalizado e não aceita cancelamento ou reagendamento pela cliente.';
  elsif v_has_missed_time then
    v_message := format(
      'Tempo de atendimento perdido. A tolerância configurada é de %s min, encerrada em %s, e o prazo de cancelamento de %s h expirou em %s. A solicitação ficará pendente de decisão do administrador.',
      v_tolerance,
      to_char(v_tolerance_end_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI'),
      v_hours,
      to_char(v_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI')
    );
  elsif v_within_deadline then
    v_message := format(
      'Cancelamento e reagendamento diretos permitidos até %s. O prazo configurado é de %s h e a tolerância de atraso é de %s min.',
      to_char(v_deadline_ts at time zone v_tz, 'DD/MM/YYYY "às" HH24:MI'),
      v_hours,
      v_tolerance
    );
  else
    v_message := format(
      'Fora do prazo de cancelamento: o limite configurado é de %s h e o prazo expirou em %s. A solicitação ficará pendente de decisão do administrador.',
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
    'appointment_timestamp_local', to_char(v_appt_ts at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'server_now_local', to_char(v_local_now, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'timezone', v_tz,
    'minutes_until_appointment', floor(extract(epoch from (v_appt_ts - v_now)) / 60)::bigint,
    'cancellation_deadline_hours', v_hours,
    'cancellation_deadline_at', to_char(v_deadline_ts at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'is_within_cancellation_deadline', v_within_deadline,
    'delay_tolerance_minutes', v_tolerance,
    'delay_tolerance_snapshot_minutes', v_appt.late_tolerance_snapshot_minutes,
    'tolerance_end_at', to_char(v_tolerance_end_ts at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'),
    'is_past_tolerance', v_is_past_tolerance,
    'has_missed_time', v_has_missed_time,
    'can_client_cancel_directly', v_can_cancel,
    'can_client_request_late_cancellation', v_can_request_late_cancel,
    'can_client_reschedule_directly', v_can_reschedule,
    'can_client_request_missed_time_reschedule', v_can_request_missed,
    'can_client_request_late_reschedule', v_can_request_missed,
    'policy_summary_message', v_message,
    'studio_policies', v_policies
  );
end;
$function$;

revoke all on function public.get_appointment_policy_evaluation(uuid) from public;
grant execute on function public.get_appointment_policy_evaluation(uuid) to authenticated, service_role;

-- ------------------------------------------------------------
-- Parte C: helpers internos de pendência e notificação
-- ------------------------------------------------------------
create or replace function public.resolve_admin_pendency_internal(
  p_pendency_id uuid,
  p_action text,
  p_actor uuid,
  p_notes text default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pend public.admin_pendencies%rowtype;
  v_action text := lower(nullif(btrim(coalesce(p_action, '')), ''));
  v_note text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if p_pendency_id is null or p_actor is null then
    return false;
  end if;

  select * into v_pend
    from public.admin_pendencies
   where id = p_pendency_id
   for update;

  if not found then
    return false;
  end if;

  if v_pend.status = 'open' then
    update public.admin_pendencies
       set status = 'resolved',
           resolved_at = now(),
           resolved_by = p_actor,
           resolution_action = coalesce(v_action, resolution_action),
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'resolution_action', v_action,
             'resolution_note', v_note,
             'resolved_at', now(),
             'resolved_by', p_actor
           ),
           updated_at = now()
     where id = v_pend.id;
  elsif v_pend.status in ('resolved', 'dismissed') then
    -- Delegações legadas podem ter fechado a pendência nesta mesma transação.
    -- Apenas carimba a decisão final sem reabrir nem alterar quem resolveu.
    update public.admin_pendencies
       set resolution_action = coalesce(v_action, resolution_action),
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'resolution_action', coalesce(v_action, metadata ->> 'resolution_action'),
             'resolution_note', coalesce(v_note, metadata ->> 'resolution_note')
           ),
           updated_at = now()
     where id = v_pend.id
       and resolution_action is null;
  else
    return false;
  end if;

  return true;
end;
$function$;

revoke all on function public.resolve_admin_pendency_internal(uuid, text, uuid, text) from public;
revoke all on function public.resolve_admin_pendency_internal(uuid, text, uuid, text) from anon, authenticated;
grant execute on function public.resolve_admin_pendency_internal(uuid, text, uuid, text) to service_role;

create or replace function public.ensure_admin_pendency_notification(p_pendency_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pend public.admin_pendencies%rowtype;
  v_appt public.appointments%rowtype;
  v_category text;
  v_event_type text;
  v_severity text := 'warning';
begin
  if p_pendency_id is null then
    return;
  end if;

  select * into v_pend
    from public.admin_pendencies
   where id = p_pendency_id;

  if not found or v_pend.status <> 'open' then
    return;
  end if;

  if exists (
    select 1
      from public.notification_events n
     where n.metadata ->> 'pendency_id' = v_pend.id::text
       and n.resolution_status = 'open'
  ) then
    return;
  end if;

  if v_pend.appointment_id is not null then
    select * into v_appt
      from public.appointments
     where id = v_pend.appointment_id;
  end if;

  v_category := case v_pend.pendency_type
    when 'late_cancellation_request' then 'cancellations'
    when 'missed_time_reschedule' then 'renewal_requests'
    when 'late_reschedule_request' then 'reschedules'
    when 'late_renewal_request' then 'renewal_requests'
    when 'client_reschedule_request' then 'reschedules'
    when 'unresolved_past_appointment' then 'late_suspensions'
    when 'overdue_deferred_payment' then 'payments'
    when 'deferred_payment_due' then 'payments'
    when 'partial_payment_due' then 'payments'
    else 'general'
  end;

  v_event_type := case v_pend.pendency_type
    when 'late_cancellation_request' then 'late_cancellation_requested'
    when 'missed_time_reschedule' then 'missed_time_reschedule_requested'
    when 'late_reschedule_request' then 'late_reschedule_requested'
    when 'late_renewal_request' then 'renewal_requested'
    when 'client_reschedule_request' then 'client_reschedule_requested'
    when 'unresolved_past_appointment' then 'unresolved_past_appointment'
    else 'admin_pendency_created'
  end;

  if v_pend.pendency_type in ('unresolved_past_appointment', 'late_cancellation_request', 'missed_time_reschedule') then
    v_severity := 'danger';
  end if;

  insert into public.notification_events (
    recipient_role,
    event_type,
    title,
    message,
    category,
    action_url,
    severity,
    related_entity_type,
    related_entity_id,
    metadata,
    deduplication_key
  ) values (
    'admin',
    v_event_type,
    v_pend.title,
    coalesce(nullif(btrim(v_pend.description), ''), v_pend.title),
    v_category,
    '/admin/pendencias',
    v_severity,
    'pendency',
    v_pend.id,
    coalesce(v_pend.metadata, '{}'::jsonb) || jsonb_build_object(
      'pendency_id', v_pend.id,
      'pendency_type', v_pend.pendency_type,
      'appointment_id', v_pend.appointment_id,
      'payment_id', v_pend.payment_id,
      'renewal_request_id', v_pend.renewal_request_id,
      'booking_code', v_appt.booking_code,
      'client_id', coalesce(v_pend.client_id, v_appt.client_id),
      'pre_client_id', coalesce(v_pend.pre_client_id, v_appt.pre_registered_client_id)
    ),
    'pendency:' || v_pend.id::text
  )
  on conflict (deduplication_key) where deduplication_key is not null do nothing;
end;
$function$;

revoke all on function public.ensure_admin_pendency_notification(uuid) from public;
revoke all on function public.ensure_admin_pendency_notification(uuid) from anon, authenticated;
grant execute on function public.ensure_admin_pendency_notification(uuid) to service_role;

create or replace function public.ensure_unresolved_past_appointment_pendency(p_appointment_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_appt public.appointments%rowtype;
  v_policies jsonb;
  v_tz text;
  v_tolerance integer;
  v_eval jsonb;
  v_id uuid;
  v_client_name text;
  v_service_name text;
  v_is_suspended boolean;
begin
  if p_appointment_id is null then
    return null;
  end if;

  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), 'America/Porto_Velho');
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, 15);

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id;

  if not found or v_appt.deleted_at is not null then
    return null;
  end if;

  select p.id into v_id
    from public.admin_pendencies p
   where p.appointment_id = v_appt.id
     and p.pendency_type = 'unresolved_past_appointment'
     and p.status = 'open'
   limit 1;

  if v_id is not null then
    perform public.ensure_admin_pendency_notification(v_id);
    return v_id;
  end if;

  if exists (
    select 1
      from public.admin_pendencies p
     where p.appointment_id = v_appt.id
       and p.pendency_type = 'unresolved_past_appointment'
       and p.status in ('resolved', 'dismissed')
  ) then
    return null;
  end if;

  v_is_suspended := v_appt.status = 'suspended';
  if not v_is_suspended
     and not (
       v_appt.status = 'confirmed'
       and ((v_appt.appointment_date + v_appt.end_time) at time zone v_tz) < now()
     ) then
    return null;
  end if;

  select coalesce(pr.full_name, pc.first_name, 'Cliente')
    into v_client_name
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
   where a.id = v_appt.id;

  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    'Serviço'
  );
  v_eval := public.get_appointment_policy_evaluation(v_appt.id);

  insert into public.admin_pendencies (
    pendency_type,
    appointment_id,
    client_id,
    pre_client_id,
    title,
    description,
    amount_due,
    due_date,
    metadata
  ) values (
    'unresolved_past_appointment',
    v_appt.id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    case when v_is_suspended then 'Atendimento vencido sem decisão' else 'Atendimento passado sem baixa' end,
    coalesce(v_client_name, 'Cliente')
      || ' • '
      || v_service_name
      || ' • '
      || to_char(v_appt.appointment_date, 'DD/MM/YYYY')
      || ' às '
      || to_char(v_appt.start_time, 'HH24:MI')
      || case
           when v_is_suspended then ' • Tempo de atendimento perdido. Tolerância configurada de ' || v_tolerance || ' min.'
           else ''
         end,
    coalesce(v_appt.price_snapshot, v_appt.price, 0),
    v_appt.appointment_date,
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'start_time', v_appt.start_time,
      'end_time', v_appt.end_time,
      'appointment_status', v_appt.status,
      'has_missed_time', v_is_suspended,
      'delay_tolerance_minutes', v_tolerance,
      'policy_evaluation', v_eval
    )
  )
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    select p.id into v_id
      from public.admin_pendencies p
     where p.appointment_id = v_appt.id
       and p.pendency_type = 'unresolved_past_appointment'
       and p.status = 'open'
     limit 1;
  end if;

  if v_id is not null then
    perform public.ensure_admin_pendency_notification(v_id);
  end if;

  return v_id;
end;
$function$;

revoke all on function public.ensure_unresolved_past_appointment_pendency(uuid) from public;
revoke all on function public.ensure_unresolved_past_appointment_pendency(uuid) from anon, authenticated;
grant execute on function public.ensure_unresolved_past_appointment_pendency(uuid) to service_role;

-- ------------------------------------------------------------
-- Parte D: auto-resolução precisa de notificações
-- ------------------------------------------------------------
create or replace function public.auto_resolve_related_notifications(
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_notification_code text default null,
  p_reason text default 'Situacao resolvida automaticamente'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ids uuid[];
  v_admin integer := 0;
  v_client integer := 0;
  v_reason text := coalesce(nullif(btrim(p_reason), ''), 'Situacao resolvida automaticamente');
  v_type text := lower(nullif(btrim(coalesce(p_entity_type, '')), ''));
  v_code text := nullif(btrim(coalesce(p_notification_code, '')), '');
  v_entity_text text := p_entity_id::text;
begin
  if p_entity_id is null and v_code is null then
    return jsonb_build_object('resolved_admin_count', 0, 'resolved_client_count', 0);
  end if;

  select array_agg(n.id),
         count(*) filter (where n.recipient_role in ('admin', 'all', 'owner'))::integer,
         count(*) filter (where n.recipient_role = 'client')::integer
    into v_ids, v_admin, v_client
    from public.notification_events n
   where (n.is_read = false or n.resolution_status <> 'resolved')
     -- Salvaguarda global: nenhuma varredura fecha notificação de pendência aberta.
     and not exists (
       select 1
         from public.admin_pendencies ap
        where ap.status = 'open'
          and (
            ap.id::text = n.metadata ->> 'pendency_id'
            or (n.related_entity_type = 'pendency' and ap.id = n.related_entity_id)
          )
     )
     and (
       (v_code is not null and (
          n.notification_code = v_code
          or n.metadata ->> 'code' = v_code
          or n.metadata ->> 'notification_code' = v_code
       ))
       or (p_entity_id is not null and (
         case
           when v_type = 'pendency' then (
             (n.related_entity_type = 'pendency' and n.related_entity_id = p_entity_id)
             or n.metadata ->> 'pendency_id' = v_entity_text
             or n.deduplication_key = 'pendency:' || v_entity_text
           )
           when v_type = 'appointment' then (
             n.metadata ->> 'pendency_id' is null
             and n.related_entity_type is distinct from 'pendency'
             and coalesce(n.deduplication_key, '') not like 'pendency:%'
             and (
               (n.related_entity_type in ('appointment', 'delay') and n.related_entity_id = p_entity_id)
               or (
                 n.metadata ->> 'appointment_id' = v_entity_text
                 and (n.related_entity_type is null or n.related_entity_type in ('appointment', 'delay'))
               )
             )
           )
           when v_type = 'delay' then (
             n.metadata ->> 'pendency_id' is null
             and (
               (n.related_entity_type = 'delay' and n.related_entity_id = p_entity_id)
               or (n.metadata ->> 'appointment_id' = v_entity_text and n.related_entity_type is null)
             )
           )
           when v_type = 'payment' then (
             n.metadata ->> 'pendency_id' is null
             and n.related_entity_type is distinct from 'pendency'
             and (
               (n.related_entity_type = 'payment' and n.related_entity_id = p_entity_id)
               or n.metadata ->> 'payment_id' = v_entity_text
             )
           )
           when v_type = 'renewal_request' then (
             n.related_entity_id = p_entity_id
             or n.metadata ->> 'renewal_request_id' = v_entity_text
             or n.metadata ->> 'request_id' = v_entity_text
           )
           when v_type = 'review' then (
             n.metadata ->> 'pendency_id' is null
             and (
               (n.related_entity_type = 'review' and n.related_entity_id = p_entity_id)
               or (
                 n.metadata ->> 'appointment_id' = v_entity_text
                 and (
                   n.related_entity_type = 'review'
                   or n.event_type ilike '%review%'
                   or n.event_type ilike '%avali%'
                   or n.notification_code like 'AVAL-%'
                   or coalesce(n.title, '') ilike '%avalia%'
                 )
               )
             )
           )
           when v_type = 'pre_registered_client' then (
             n.metadata ->> 'pendency_id' is null
             and (
               (n.related_entity_type = 'pre_registered_client' and n.related_entity_id = p_entity_id)
               or n.metadata ->> 'pre_client_id' = v_entity_text
               or n.metadata ->> 'pre_registered_client_id' = v_entity_text
             )
           )
           else (
             n.metadata ->> 'pendency_id' is null
             and (
               n.related_entity_id = p_entity_id
               or n.metadata ->> 'appointment_id' = v_entity_text
               or n.metadata ->> 'payment_id' = v_entity_text
               or n.metadata ->> 'renewal_request_id' = v_entity_text
               or n.metadata ->> 'entity_id' = v_entity_text
               or n.metadata ->> 'pre_client_id' = v_entity_text
               or n.metadata ->> 'pre_registered_client_id' = v_entity_text
             )
           )
         end
       ))
     );

  if v_ids is null then
    return jsonb_build_object('resolved_admin_count', 0, 'resolved_client_count', 0);
  end if;

  update public.notification_events n
     set is_read = true,
         read_at = coalesce(n.read_at, now()),
         resolution_status = 'resolved',
         resolved_at = coalesce(n.resolved_at, now()),
         auto_read_reason = v_reason
   where n.id = any (v_ids)
     and (n.is_read = false or n.resolution_status <> 'resolved');

  insert into public.notification_user_states (notification_id, user_id, is_read, read_at)
  select distinct n.id, x.uid, true, now()
    from public.notification_events n
    join unnest(v_ids) v on v = n.id
    cross join lateral (
      select n.recipient_user_id as uid
      union
      select p.id
        from public.profiles p
       where p.role in ('owner', 'admin')
         and n.recipient_role in ('admin', 'all', 'owner')
      union
      select (n.metadata ->> 'client_id')::uuid
       where n.metadata ->> 'client_id' ~* '^[0-9a-f-]{36}$'
      union
      select a.client_id
        from public.appointments a
       where a.id::text = n.metadata ->> 'appointment_id'
      union
      select ap.client_id
        from public.admin_pendencies ap
       where ap.id::text = n.metadata ->> 'pendency_id'
          or (n.related_entity_type = 'pendency' and ap.id = n.related_entity_id)
    ) x(uid)
   where x.uid is not null
   on conflict (notification_id, user_id) do update
     set is_read = true,
         read_at = coalesce(public.notification_user_states.read_at, now());

  return jsonb_build_object(
    'resolved_admin_count', coalesce(v_admin, 0),
    'resolved_client_count', coalesce(v_client, 0)
  );
end;
$function$;

create or replace function public.trg_auto_resolve_pendency_notifications()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  begin
    if tg_op = 'DELETE' then
      perform public.auto_resolve_related_notifications('pendency', old.id, null, 'Pendencia resolvida');
    elsif tg_op = 'UPDATE' and old.status = 'open' and new.status <> 'open' then
      -- Somente a notificação desta pendência. Nunca varrer o agendamento.
      perform public.auto_resolve_related_notifications('pendency', new.id, null, 'Pendencia resolvida');
    end if;
  exception when others then
    null;
  end;
  return coalesce(new, old);
end;
$function$;

-- ------------------------------------------------------------
-- Parte E: relógio oficial do servidor no fuso do estúdio
-- ------------------------------------------------------------
create or replace function public.mq_slot_check(
  p_date date,
  p_start time without time zone,
  p_end time without time zone,
  p_service_id uuid,
  p_exclude_appointment_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_now timestamp;
  v_dow integer;
  v_period text;
  v_allowed text[];
  v_buffer integer := 0;
begin
  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_now := now() at time zone v_tz;

  if p_date is null or p_start is null or p_end is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;
  if p_date < v_now::date then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;
  if p_date = v_now::date and p_start < v_now::time then
    return jsonb_build_object('ok', false, 'code', 'past_time');
  end if;

  if p_service_id is not null then
    select s.allowed_periods, coalesce(s.buffer_minutes, 0)
      into v_allowed, v_buffer
      from public.services s
     where s.id = p_service_id;
  end if;

  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_dow := extract(dow from p_date)::integer;
  select ap.period_name
    into v_period
    from public.availability_periods ap
   where ap.day_of_week = v_dow
     and ap.is_active
     and ap.period_name = any (v_allowed)
     and p_start >= ap.start_time
     and p_end <= ap.end_time
   order by ap.start_time
   limit 1;

  if v_period is null then
    return jsonb_build_object('ok', false, 'code', 'outside_availability');
  end if;

  if exists (
    select 1
      from public.blocked_times b
     where p_date between b.start_date and b.end_date
       and (
         b.block_type = 'full_day'
         or (b.block_type = 'period' and b.period_name = v_period)
         or (b.block_type = 'custom_slot' and p_start < b.end_time and b.start_time < p_end)
       )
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

create or replace function public.sync_overdue_appointments()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_tolerance integer := 15;
  v_row record;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_client_name text;
  v_date_text text;
  v_time_text text;
  v_count integer := 0;
begin
  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, v_tolerance);

  select * into v_settings
    from public.bot_automation_settings
   order by updated_at desc
   limit 1;
  if not found then
    insert into public.bot_automation_settings default values returning * into v_settings;
  end if;
  v_enabled := coalesce(v_settings.bot_enabled, true);

  for v_row in
    select a.id, a.booking_code, a.appointment_date, a.start_time, a.service_id,
           a.service_name, a.service_snapshot_name, a.client_id,
           a.pre_registered_client_id, pr.full_name
      from public.appointments a
      left join public.profiles pr on pr.id = a.client_id
     where a.deleted_at is null
       and a.status = 'confirmed'
       and (((a.appointment_date + a.start_time) at time zone v_tz)
            + make_interval(mins => v_tolerance)) < now()
     for update of a skip locked
  loop
    perform set_config(
      'mq.audit_reason',
      format('Suspenso automaticamente: tolerancia de %s minutos excedida', v_tolerance),
      true
    );

    update public.appointments
       set status = 'suspended',
           suspended_at = now()
     where id = v_row.id;

    insert into public.notification_events (
      recipient_role, event_type, title, message, category, metadata
    ) values (
      'admin',
      'appointment_suspended_late',
      'Agendamento suspenso por atraso',
      format(
        'A reserva %s de %s as %s foi suspensa por atraso acima da tolerancia.',
        coalesce(v_row.booking_code, v_row.id::text),
        to_char(v_row.appointment_date, 'DD/MM/YYYY'),
        to_char(v_row.start_time, 'HH24:MI')
      ),
      'late_suspensions',
      jsonb_build_object(
        'appointment_id', v_row.id,
        'booking_code', v_row.booking_code,
        'client_id', v_row.client_id,
        'pre_client_id', v_row.pre_registered_client_id,
        'late_tolerance_minutes', v_tolerance,
        'suspended_at', now()
      )
    );

    -- A suspensão é uma decisão operacional, mas a pendência só fecha com a
    -- decisão final do administrador sobre o atendimento vencido.
    perform public.ensure_unresolved_past_appointment_pendency(v_row.id);

    if v_enabled then
      v_date_text := to_char(v_row.appointment_date, 'DD/MM/YYYY');
      v_time_text := to_char(v_row.start_time, 'HH24:MI');
      v_client_name := coalesce(nullif(btrim(v_row.full_name), ''), 'Cliente');

      if v_row.client_id is not null and coalesce(v_settings.send_late_suspension_alerts, true) then
        insert into public.gmail_push_bot_queue (
          bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
          subject, email_body_text, push_title, push_body, push_category, action_url,
          payload, dedupe_key
        ) values (
          'booking_suspended_late',
          'client_user',
          v_row.client_id,
          (select nullif(lower(btrim(p.email)), '') from public.profiles p where p.id = v_row.client_id),
          v_client_name,
          coalesce(v_settings.template_suspended_title, 'Agendamento suspenso por atraso'),
          replace(replace(replace(replace(
            coalesce(v_settings.template_suspended_body, ''),
            '{nome_cliente}', v_client_name
          ), '{nome_servico}', coalesce(nullif(v_row.service_snapshot_name, ''), nullif(v_row.service_name, ''), 'Atendimento')), '{data}', v_date_text), '{horario}', v_time_text),
          coalesce(v_settings.template_suspended_title, 'Agendamento suspenso por atraso'),
          replace(replace(replace(replace(
            coalesce(v_settings.template_suspended_body, ''),
            '{nome_cliente}', v_client_name
          ), '{nome_servico}', coalesce(nullif(v_row.service_snapshot_name, ''), nullif(v_row.service_name, ''), 'Atendimento')), '{data}', v_date_text), '{horario}', v_time_text),
          'late_suspensions',
          '/meus-agendamentos',
          jsonb_build_object(
            'appointment_id', v_row.id,
            'booking_code', v_row.booking_code,
            'status', 'suspended'
          ),
          'late_suspended:' || v_row.id || ':client_user'
        )
        on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
      end if;

      insert into public.gmail_push_bot_queue (
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category, action_url,
        payload, dedupe_key
      ) values (
        'booking_suspended_late',
        'admin_only',
        null,
        null,
        'Administracao',
        'Agendamento suspenso por atraso',
        format(
          'A reserva %s de %s as %s (%s) foi suspensa por atraso acima da tolerancia.',
          coalesce(v_row.booking_code, v_row.id::text),
          v_client_name,
          v_time_text,
          v_date_text
        ),
        'Agendamento suspenso por atraso',
        format('%s • %s às %s foi suspenso por atraso.', v_client_name, v_date_text, v_time_text),
        'late_suspensions',
        '/admin/agenda',
        jsonb_build_object(
          'appointment_id', v_row.id,
          'booking_code', v_row.booking_code,
          'client_id', v_row.client_id,
          'client_name', v_client_name,
          'status', 'suspended'
        ),
        'late_suspended:' || v_row.id || ':admin_only'
      )
      on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
    end if;

    v_count := v_count + 1;
  end loop;

  -- Backfill idempotente: suspensas antigas sem pendência passam a existir
  -- como pendências abertas, sem repetir o alerta de suspensão.
  for v_row in
    select a.id
      from public.appointments a
     where a.deleted_at is null
       and a.status = 'suspended'
       and (
         a.suspended_at is not null
         or (((a.appointment_date + a.start_time) at time zone v_tz)
             + make_interval(mins => v_tolerance)) < now()
       )
       and not exists (
         select 1
           from public.admin_pendencies p
          where p.appointment_id = a.id
            and p.pendency_type = 'unresolved_past_appointment'
            and p.status = 'open'
       )
  loop
    perform public.ensure_unresolved_past_appointment_pendency(v_row.id);
  end loop;

  return v_count;
end;
$function$;

-- ------------------------------------------------------------
-- Parte F: sync_and_list_admin_pendencies blindado
-- ------------------------------------------------------------
create or replace function public.sync_and_list_admin_pendencies(
  p_include_snoozed boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_today date;
  v_tolerance integer := 15;
  v_bot_enabled boolean := true;
  v_total_open integer := 0;
  v_visible integer := 0;
  v_has_snoozed boolean := false;
  v_has_queued boolean := false;
  v_raw_counts jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_pend_row record;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver pendencias.'
    );
  end if;

  perform public.sync_overdue_appointments();

  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, v_tolerance);
  v_today := (now() at time zone v_tz)::date;

  select coalesce(
    (select bs.bot_enabled from public.bot_automation_settings bs order by bs.updated_at desc limit 1),
    true
  ) into v_bot_enabled;

  -- Atendimento vencido sem decisão: inclui suspensas por atraso, que o sync
  -- antigo nunca alcançava porque procurava somente confirmed.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select
    'unresolved_past_appointment',
    a.id,
    a.client_id,
    a.pre_registered_client_id,
    case when a.status = 'suspended' then 'Atendimento vencido sem decisão' else 'Atendimento passado sem baixa' end,
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • '
      || to_char(a.appointment_date, 'DD/MM/YYYY')
      || ' às '
      || to_char(a.start_time, 'HH24:MI')
      || case
           when a.status = 'suspended'
             then ' • Tempo de atendimento perdido. Tolerância configurada de ' || v_tolerance || ' min.'
           else ''
         end,
    coalesce(a.price_snapshot, a.price, 0),
    a.appointment_date,
    jsonb_build_object(
      'booking_code', a.booking_code,
      'start_time', a.start_time,
      'end_time', a.end_time,
      'appointment_status', a.status,
      'has_missed_time', a.status = 'suspended',
      'delay_tolerance_minutes', v_tolerance
    )
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
   where a.deleted_at is null
     and (
       (
         a.status = 'suspended'
         and (
           a.suspended_at is not null
           or (((a.appointment_date + a.start_time) at time zone v_tz) + make_interval(mins => v_tolerance)) < now()
         )
       )
       or (
         a.status = 'confirmed'
         and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
       )
     )
     and not exists (
       select 1
         from public.admin_pendencies p
        where p.appointment_id = a.id
          and p.pendency_type = 'unresolved_past_appointment'
          and p.status in ('resolved', 'dismissed')
     )
   on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url,
      payload, dedupe_key
    )
    select
      'pendency_alert',
      'admin_only',
      null,
      null,
      'Administracao',
      'Pendencia: atendimento passado sem baixa',
      coalesce(pr.full_name, pc.first_name, 'Cliente')
        || ' • '
        || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
        || ' • '
        || to_char(a.appointment_date, 'DD/MM/YYYY')
        || ' às '
        || to_char(a.start_time, 'HH24:MI'),
      'Atendimento passado sem baixa',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' precisa de baixa.', 300),
      'reminders',
      '/admin/pendencias',
      jsonb_build_object(
        'appointment_id', a.id,
        'booking_code', a.booking_code,
        'pendency_type', 'unresolved_past_appointment'
      ),
      'pendency_past:' || a.id
      from public.appointments a
      left join public.profiles pr on pr.id = a.client_id
      left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
     where a.deleted_at is null
       and a.status = 'confirmed'
       and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
     on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, payment_id, client_id, pre_client_id, title,
    description, amount_due, due_date, metadata
  )
  select
    'overdue_deferred_payment',
    pay.appointment_id,
    pay.id,
    pay.client_id,
    pay.pre_client_id,
    'Pagamento vencido',
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • venceu em '
      || to_char(pay.due_date, 'DD/MM/YYYY')
      || ' • R$ '
      || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00'),
    coalesce(pay.amount_pending, 0),
    pay.due_date,
    jsonb_build_object(
      'payment_type', pay.payment_type,
      'appointment_id', pay.appointment_id
    )
    from public.payments pay
    left join public.profiles pr on pr.id = pay.client_id
    left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
   where pay.status = 'pending'
     and coalesce(pay.amount_pending, 0) > 0
     and pay.due_date is not null
     and pay.due_date <= v_today
     and not exists (
       select 1
         from public.admin_pendencies p
        where p.payment_id = pay.id
          and p.pendency_type = 'overdue_deferred_payment'
          and p.status in ('resolved', 'dismissed')
     )
   on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url,
      payload, dedupe_key
    )
    select
      'pendency_alert',
      'admin_only',
      null,
      null,
      'Administracao',
      'Pendencia: pagamento vencido',
      coalesce(pr.full_name, pc.first_name, 'Cliente')
        || ' • R$ '
        || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00')
        || ' • venceu em '
        || to_char(pay.due_date, 'DD/MM/YYYY'),
      'Pagamento vencido',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' esta com pagamento vencido.', 300),
      'payments',
      '/admin/pendencias',
      jsonb_build_object(
        'payment_id', pay.id,
        'appointment_id', pay.appointment_id,
        'pendency_type', 'overdue_deferred_payment'
      ),
      'pendency_pay:' || pay.id || ':' || v_today
      from public.payments pay
      left join public.profiles pr on pr.id = pay.client_id
      left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
     where pay.status = 'pending'
       and coalesce(pay.amount_pending, 0) > 0
       and pay.due_date is not null
       and pay.due_date <= v_today
     on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  -- Renovações/solicitações pendentes viram pendência do tipo correto. O sync
  -- não recria o item depois de uma decisão administrativa registrada.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, due_date, metadata
  )
  select
    case
      when rr.requested_new_date is not null and (
        a.status in ('suspended', 'missed_deadline')
        or (((a.appointment_date + a.start_time) at time zone v_tz) + make_interval(mins => v_tolerance)) < now()
      ) then 'missed_time_reschedule'
      when rr.requested_new_date is not null then 'late_reschedule_request'
      when a.status in ('suspended', 'missed_deadline')
        or (((a.appointment_date + a.start_time) at time zone v_tz) + make_interval(mins => v_tolerance)) < now()
        then 'missed_time_reschedule'
      else 'late_renewal_request'
    end,
    rr.appointment_id,
    rr.id,
    coalesce(rr.client_id, a.client_id),
    coalesce(rr.pre_client_id, a.pre_registered_client_id),
    case
      when rr.requested_new_date is not null and (
        a.status in ('suspended', 'missed_deadline')
        or (((a.appointment_date + a.start_time) at time zone v_tz) + make_interval(mins => v_tolerance)) < now()
      ) then 'Reagendamento após perda de tempo'
      when rr.requested_new_date is not null then 'Reagendamento fora do prazo'
      else 'Renovacao solicitada'
    end,
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • '
      || coalesce(to_char(a.appointment_date, 'DD/MM/YYYY'), 'sem data')
      || coalesce(
           ' • solicitado para '
           || to_char(rr.requested_new_date, 'DD/MM/YYYY')
           || ' às '
           || to_char(rr.requested_new_start_time, 'HH24:MI'),
           ''
         )
      || coalesce(' • ' || rr.client_note, ''),
    a.appointment_date,
    jsonb_build_object(
      'booking_code', a.booking_code,
      'client_note', rr.client_note,
      'request_kind', coalesce(rr.request_kind, 'suspended_renewal'),
      'requested_new_date', rr.requested_new_date,
      'requested_new_start_time', rr.requested_new_start_time,
      'requested_new_end_time', rr.requested_new_end_time,
      'delay_tolerance_minutes', v_tolerance
    )
    from public.appointment_renewal_requests rr
    left join public.appointments a on a.id = rr.appointment_id
    left join public.profiles pr on pr.id = coalesce(rr.client_id, a.client_id)
    left join public.pre_registered_clients pc on pc.id = coalesce(rr.pre_client_id, a.pre_registered_client_id)
   where rr.status = 'pending'
     and not exists (
       select 1
         from public.admin_pendencies p
        where p.renewal_request_id = rr.id
          and p.status in ('open', 'resolved', 'dismissed')
     )
   on conflict do nothing;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select
    'client_reschedule_request',
    a.id,
    a.client_id,
    a.pre_registered_client_id,
    'Cliente pediu reagendamento',
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • '
      || to_char(a.appointment_date, 'DD/MM/YYYY')
      || ' às '
      || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0),
    a.appointment_date,
    jsonb_build_object(
      'booking_code', a.booking_code,
      'attendance_status', a.attendance_status
    )
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
   where a.deleted_at is null
     and a.status = 'confirmed'
     and a.attendance_status = 'reschedule_requested'
     and not exists (
       select 1
         from public.admin_pendencies p
        where p.appointment_id = a.id
          and p.pendency_type = 'client_reschedule_request'
          and p.status in ('resolved', 'dismissed')
     )
   on conflict do nothing;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select
    'rescheduled_appointment_review',
    a.id,
    a.client_id,
    a.pre_registered_client_id,
    'Reagendamento para revisao',
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' reagendou '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' de '
      || coalesce(to_char(coalesce(a.previous_appointment_date, prev.appointment_date), 'DD/MM/YYYY'), '--')
      || ' às '
      || coalesce(to_char(coalesce(a.previous_start_time, prev.start_time), 'HH24:MI'), '--')
      || ' para '
      || to_char(a.appointment_date, 'DD/MM/YYYY')
      || ' às '
      || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0),
    a.appointment_date,
    jsonb_build_object(
      'booking_code', a.booking_code,
      'rescheduled_from_id', a.rescheduled_from_id,
      'previous_appointment_date', coalesce(a.previous_appointment_date, prev.appointment_date),
      'previous_start_time', coalesce(a.previous_start_time, prev.start_time),
      'new_appointment_date', a.appointment_date,
      'new_start_time', a.start_time,
      'rescheduled_by_role', coalesce(a.rescheduled_by_role, 'client')
    )
    from public.appointments a
    left join public.appointments prev on prev.id = a.rescheduled_from_id
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
   where a.deleted_at is null
     and a.rescheduled_from_id is not null
     and coalesce(a.rescheduled_by_role, 'client') = 'client'
     and a.status not in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension', 'rescheduled', 'missed_deadline')
     and not exists (
       select 1
         from public.admin_pendencies p
        where p.appointment_id = a.id
          and p.pendency_type = 'rescheduled_appointment_review'
          and p.status in ('open', 'resolved', 'dismissed')
     )
   on conflict do nothing;

  -- Auto-resolução apenas quando a condição real/obsoleta desaparece. Uma
  -- solicitação pendente continua aberta mesmo se o horário original passar.
  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'unresolved_past_appointment'
     and not exists (
       select 1
         from public.appointments a
        where a.id = p.appointment_id
          and a.deleted_at is null
          and (
            (
              a.status = 'suspended'
              and (
                a.suspended_at is not null
                or (((a.appointment_date + a.start_time) at time zone v_tz) + make_interval(mins => v_tolerance)) < now()
              )
            )
            or (
              a.status = 'confirmed'
              and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
            )
          )
     );

  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'overdue_deferred_payment'
     and not exists (
       select 1
         from public.payments pay
        where pay.id = p.payment_id
          and pay.status = 'pending'
          and coalesce(pay.amount_pending, 0) > 0
          and pay.due_date is not null
          and pay.due_date <= v_today
     );

  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type in ('late_renewal_request', 'missed_time_reschedule', 'late_reschedule_request')
     and not exists (
       select 1
         from public.appointment_renewal_requests r
        where r.id = p.renewal_request_id
          and r.status = 'pending'
          and exists (
            select 1
              from public.appointments a
             where a.id = r.appointment_id
               and a.deleted_at is null
               and a.status not in ('completed', 'cancelled_in_time', 'cancelled_by_admin',
                                    'cancelled_after_suspension', 'rescheduled', 'no_show')
          )
     );

  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'late_cancellation_request'
     and not exists (
       select 1
         from public.appointments a
        where a.id = p.appointment_id
          and a.deleted_at is null
          and a.status not in ('completed', 'cancelled_in_time', 'cancelled_by_admin',
                               'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline')
     );

  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'client_reschedule_request'
     and not exists (
       select 1
         from public.appointments a
        where a.id = p.appointment_id
          and a.deleted_at is null
          and a.status = 'confirmed'
          and a.attendance_status = 'reschedule_requested'
     );

  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_action = 'auto_resolved_obsolete',
         metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'resolution_action', 'auto_resolved_obsolete'
         ),
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'rescheduled_appointment_review'
     and not exists (
       select 1
         from public.appointments a
        where a.id = p.appointment_id
          and a.deleted_at is null
          and a.status not in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension')
     );

  -- Garante a notificação aberta vinculada para todo item gerido pelo sync.
  for v_pend_row in
    select p.id
      from public.admin_pendencies p
     where p.status = 'open'
       and p.pendency_type in (
         'unresolved_past_appointment',
         'overdue_deferred_payment',
         'deferred_payment_due',
         'partial_payment_due',
         'late_renewal_request',
         'missed_time_reschedule',
         'late_reschedule_request',
         'late_cancellation_request',
         'client_reschedule_request',
         'rescheduled_appointment_review'
       )
       and not exists (
         select 1
           from public.notification_events n
          where n.metadata ->> 'pendency_id' = p.id::text
            and n.resolution_status = 'open'
       )
  loop
    perform public.ensure_admin_pendency_notification(v_pend_row.id);
  end loop;

  select count(*) into v_total_open
    from public.admin_pendencies
   where status = 'open';

  select count(*) into v_visible
    from public.admin_pendencies p
   where p.status = 'open'
     and (coalesce(p_include_snoozed, false) or p.snoozed_until is null or p.snoozed_until <= now());

  select exists (
    select 1
      from public.admin_pendencies p
     where p.status = 'open'
       and p.snoozed_until > now()
  ) into v_has_snoozed;

  select coalesce(jsonb_object_agg(x.pendency_type, x.cnt), '{}'::jsonb)
    into v_raw_counts
    from (
      select pendency_type, count(*)::int as cnt
        from public.admin_pendencies
       where status = 'open'
       group by pendency_type
    ) x;

  v_counts := jsonb_build_object(
    'unresolved_past_appointment', coalesce((v_raw_counts ->> 'unresolved_past_appointment')::int, 0),
    'overdue_deferred_payment', coalesce((v_raw_counts ->> 'overdue_deferred_payment')::int, 0),
    'late_renewal_request', coalesce((v_raw_counts ->> 'late_renewal_request')::int, 0),
    'missed_time_reschedule', coalesce((v_raw_counts ->> 'missed_time_reschedule')::int, 0),
    'late_reschedule_request', coalesce((v_raw_counts ->> 'late_reschedule_request')::int, 0),
    'late_cancellation_request', coalesce((v_raw_counts ->> 'late_cancellation_request')::int, 0),
    'client_reschedule_request', coalesce((v_raw_counts ->> 'client_reschedule_request')::int, 0),
    'rescheduled_appointment_review', coalesce((v_raw_counts ->> 'rescheduled_appointment_review')::int, 0)
  );

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', x.id,
        'pendency_type', x.pendency_type,
        'title', x.title,
        'description', x.description,
        'status', x.status,
        'appointment_id', x.appointment_id,
        'payment_id', x.payment_id,
        'renewal_request_id', x.renewal_request_id,
        'metadata', x.metadata,
        'resolution_action', x.resolution_action,
        'amount_due', x.amount_due,
        'due_date', x.due_date,
        'payment_due_date', x.payment_due_date,
        'snoozed_until', x.snoozed_until,
        'snooze_count', x.snooze_count,
        'created_at', x.created_at,
        'client_id', x.client_id,
        'pre_client_id', x.pre_client_id,
        'client_name', x.client_name,
        'client_type', x.client_type,
        'client_phone', x.client_phone,
        'channel', x.channel,
        'contact_channel', x.channel,
        'service_name', x.service_name,
        'service_price', x.service_price,
        'price', x.service_price,
        'booking_code', x.booking_code,
        'appointment_date', x.appointment_date,
        'start_time', x.start_time,
        'previous_appointment_date', x.previous_appointment_date,
        'previous_start_time', x.previous_start_time,
        'new_appointment_date', coalesce(nullif(x.metadata ->> 'requested_new_date', ''), x.appointment_date::text),
        'new_start_time', coalesce(nullif(x.metadata ->> 'requested_new_start_time', ''), x.start_time::text),
        'attendance_status', x.attendance_status
      )
      order by x.created_at desc, x.id
    ),
    '[]'::jsonb
  ) into v_items
  from (
    select
      p.*,
      coalesce(pr.full_name, pc.first_name, 'Cliente') as client_name,
      case when p.client_id is not null then 'registered' else 'pre_registered' end as client_type,
      coalesce(pr.phone, pc.phone) as client_phone,
      case
        when p.client_id is not null then 'registered'
        when pc.contact_channel in ('whatsapp', 'instagram') then pc.contact_channel
        else 'whatsapp'
      end as channel,
      coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), nullif(s.name, ''), 'Servico') as service_name,
      coalesce(a.price_snapshot, a.price, pay.amount_pending, p.amount_due, 0) as service_price,
      a.booking_code,
      a.appointment_date,
      a.start_time,
      a.attendance_status,
      coalesce(a.previous_appointment_date, prev.appointment_date) as previous_appointment_date,
      coalesce(a.previous_start_time, prev.start_time) as previous_start_time,
      coalesce(pay.due_date, a.payment_due_date) as payment_due_date
      from public.admin_pendencies p
      left join public.profiles pr on pr.id = p.client_id
      left join public.pre_registered_clients pc on pc.id = p.pre_client_id
      left join public.appointments a on a.id = p.appointment_id
      left join public.appointments prev on prev.id = a.rescheduled_from_id
      left join public.services s on s.id = a.service_id
      left join public.payments pay on pay.id = p.payment_id
     where p.status = 'open'
       and (coalesce(p_include_snoozed, false) or p.snoozed_until is null or p.snoozed_until <= now())
  ) x;

  select exists (
    select 1 from public.gmail_push_bot_queue q where q.status = 'queued'
  ) into v_has_queued;

  return jsonb_build_object(
    'ok', true,
    'timezone', v_tz,
    'generated_at', now(),
    'total_open', v_total_open,
    'visible_now_count', v_visible,
    'has_snoozed', v_has_snoozed,
    'should_open_modal', v_visible > 0,
    'has_queued_bot_events', v_has_queued,
    'counts_by_type', v_counts,
    'items', v_items,
    'studio_policies', v_policies
  );
end;
$function$;

-- ------------------------------------------------------------
-- Parte G: cancelamento com política dinâmica
-- ------------------------------------------------------------
create or replace function public.cancel_appointment_with_policy_for_client(
  p_appointment_id uuid,
  p_client_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := p_client_id;
  v_auth_actor uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_appt public.appointments%rowtype;
  v_eval jsonb;
  v_pendency_id uuid;
  v_removed numeric := 0;
  v_client_name text;
  v_service_name text;
  v_bot_enabled boolean := true;
  r record;
begin
  if p_appointment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento.');
  end if;

  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;

  if v_auth_actor is not null
     and not public.is_admin_or_owner()
     and v_auth_actor is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Esta reserva nao pertence a sua conta.');
  end if;

  perform public.sync_overdue_appointments();

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Reserva nao encontrada.');
  end if;

  if v_appt.client_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'registered_client_required',
      'message', 'Esta solicitacao esta disponivel apenas para cliente cadastrada.',
      'status', v_appt.status
    );
  end if;

  if v_appt.client_id is distinct from v_actor
     and not (v_auth_actor is not null and public.is_admin_or_owner()) then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Esta reserva nao pertence a sua conta.');
  end if;

  if v_auth_actor is not null
     and public.is_admin_or_owner()
     and v_appt.client_id is distinct from v_actor then
    v_actor := v_auth_actor;
  end if;

  if v_appt.status in (
    'completed', 'cancelled_in_time', 'cancelled_by_admin',
    'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline'
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_status',
      'message', 'Esta reserva ja foi finalizada e nao pode ser cancelada pela cliente.',
      'status', v_appt.status
    );
  end if;

  if v_appt.status not in ('confirmed', 'suspended') then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_status',
      'message', 'Somente reservas confirmadas ou suspensas podem receber solicitacao de cancelamento.',
      'status', v_appt.status
    );
  end if;

  v_eval := public.get_appointment_policy_evaluation(v_appt.id);
  if not coalesce((v_eval ->> 'ok')::boolean, false) then
    return v_eval;
  end if;

  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    'Atendimento'
  );
  select nullif(btrim(pr.full_name), '') into v_client_name
    from public.profiles pr
   where pr.id = v_appt.client_id;
  v_client_name := coalesce(v_client_name, 'Cliente');

  v_removed := greatest(
    coalesce(v_appt.price_snapshot, v_appt.price, 0)::numeric - coalesce((
      select sum(coalesce(p.amount_paid, 0))
        from public.payments p
       where p.appointment_id = v_appt.id
         and p.status <> 'refunded'
    ), 0)::numeric,
    0
  );

  if coalesce((v_eval ->> 'can_client_cancel_directly')::boolean, false) then
    perform set_config(
      'mq.audit_reason',
      coalesce(v_reason, 'Cancelado pela cliente dentro do prazo configurado'),
      true
    );

    update public.appointments
       set status = 'cancelled_in_time',
           cancellation_reason = coalesce(v_reason, cancellation_reason, 'Cancelado pela cliente dentro do prazo'),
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
     where appointment_id = v_appt.id
       and status = 'pending';

    for r in
      select p.id
        from public.admin_pendencies p
       where p.status = 'open'
         and (
           p.appointment_id = v_appt.id
           or p.renewal_request_id in (
             select rr.id
               from public.appointment_renewal_requests rr
              where rr.appointment_id = v_appt.id
           )
           or p.payment_id in (
             select pay.id
               from public.payments pay
              where pay.appointment_id = v_appt.id
           )
         )
    loop
      perform public.resolve_admin_pendency_internal(
        r.id,
        'direct_client_cancellation',
        v_actor,
        v_reason
      );
    end loop;

    insert into public.notification_events (
      recipient_role, event_type, title, message, category, action_url,
      related_entity_type, related_entity_id, metadata, deduplication_key
    ) values (
      'admin',
      'appointment_cancelled_in_time',
      'Cancelamento dentro do prazo',
      format(
        'A reserva %s de %s foi cancelada com antecedência, dentro do prazo configurado de %s h.',
        v_appt.booking_code,
        to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
        v_eval ->> 'cancellation_deadline_hours'
      ),
      'cancellations',
      '/admin/agenda',
      'appointment',
      v_appt.id,
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'client_id', v_appt.client_id,
        'booking_code', v_appt.booking_code,
        'cancellation_limit_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
        'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
        'policy_evaluation', v_eval
      ),
      'appointment_cancelled_in_time:' || v_appt.id::text
    )
    on conflict (deduplication_key) where deduplication_key is not null do nothing;

    insert into public.audit_logs (user_id, action, resource, details)
    values (
      v_actor,
      'client_appointment_cancelled_within_deadline',
      'appointments',
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'booking_code', v_appt.booking_code,
        'mode', 'direct_within_deadline',
        'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
        'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
        'removed_forecast_amount', round(v_removed, 2),
        'reason', v_reason
      )
    );

    return jsonb_build_object(
      'ok', true,
      'code', 'cancelled_in_time',
      'mode', 'direct_within_deadline',
      'cancelled', true,
      'appointment_id', v_appt.id,
      'status', 'cancelled_in_time',
      'cancellation_limit_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
      'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
      'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
      'minutes_until_appointment', (v_eval ->> 'minutes_until_appointment')::bigint,
      'hours_before_start', round(coalesce((v_eval ->> 'minutes_until_appointment')::numeric, 0) / 60.0, 2),
      'policy_evaluation', v_eval,
      'policy_summary_message', v_eval ->> 'policy_summary_message',
      'updated_forecast_removed', true,
      'removed_forecast_amount', round(v_removed, 2),
      'slot_released', true,
      'message', 'Reserva cancelada dentro do prazo configurado.'
    );
  end if;

  if not coalesce((v_eval ->> 'can_client_request_late_cancellation')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_status',
      'message', 'Esta reserva nao pode receber solicitacao de cancelamento agora.',
      'status', v_appt.status,
      'policy_evaluation', v_eval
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
    v_appt.appointment_date,
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'client_name', v_client_name,
      'service_name', v_service_name,
      'reason', v_reason,
      'mode', 'pending_admin_decision',
      'forecast_amount', coalesce(v_appt.price_snapshot, v_appt.price, 0),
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
    perform public.ensure_admin_pendency_notification(v_pendency_id);

    insert into public.notification_events (
      recipient_role, recipient_user_id, event_type, title, message, category,
      action_url, related_entity_type, related_entity_id, metadata, deduplication_key
    ) values (
      'client',
      v_appt.client_id,
      'late_cancellation_requested',
      'Cancelamento em análise',
      coalesce(v_eval ->> 'policy_summary_message', 'Sua solicitação foi registrada.')
        || ' O agendamento permanece ativo até a decisão do administrador.',
      'cancellations',
      '/meus-agendamentos',
      'pendency',
      v_pendency_id,
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'pendency_id', v_pendency_id,
        'booking_code', v_appt.booking_code,
        'client_id', v_appt.client_id,
        'mode', 'pending_admin_decision',
        'policy_evaluation', v_eval
      ),
      'late_cancellation_requested_client:' || v_pendency_id::text
    )
    on conflict (deduplication_key) where deduplication_key is not null do nothing;

    select coalesce(bs.bot_enabled, true) into v_bot_enabled
      from public.bot_automation_settings bs
     order by bs.updated_at desc
     limit 1;
    v_bot_enabled := coalesce(v_bot_enabled, true);

    if v_bot_enabled then
      insert into public.gmail_push_bot_queue (
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category, action_url,
        payload, dedupe_key
      ) values (
        'pendency_alert',
        'admin_only',
        null,
        null,
        'Administracao',
        'Cancelamento fora do prazo pendente',
        format(
          '%s solicitou cancelamento fora do prazo para %s em %s às %s. Prazo configurado: %s h. Decisão pendente no painel.',
          v_client_name,
          v_service_name,
          to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
          to_char(v_appt.start_time, 'HH24:MI'),
          v_eval ->> 'cancellation_deadline_hours'
        ),
        'Cancelamento fora do prazo pendente',
        left(format('%s solicitou cancelamento fora do prazo. Decisão pendente.', v_client_name), 300),
        'cancellations',
        '/admin/pendencias',
        jsonb_build_object(
          'appointment_id', v_appt.id,
          'pendency_id', v_pendency_id,
          'booking_code', v_appt.booking_code,
          'pendency_type', 'late_cancellation_request'
        ),
        'late_cancellation_request:' || v_pendency_id::text
      )
      on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
    end if;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_late_cancellation_requested',
    'admin_pendencies',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'pendency_id', v_pendency_id,
      'booking_code', v_appt.booking_code,
      'mode', 'pending_admin_decision',
      'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
      'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', false,
    'code', 'deadline_expired',
    'mode', 'pending_admin_decision',
    'cancelled', false,
    'appointment_id', v_appt.id,
    'status', v_appt.status,
    'pendency_id', v_pendency_id,
    'cancellation_limit_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
    'cancellation_deadline_hours', (v_eval ->> 'cancellation_deadline_hours')::int,
    'cancellation_deadline_at', v_eval ->> 'cancellation_deadline_at',
    'minutes_until_appointment', (v_eval ->> 'minutes_until_appointment')::bigint,
    'hours_before_start', round(coalesce((v_eval ->> 'minutes_until_appointment')::numeric, 0) / 60.0, 2),
    'suggest_queue', false,
    'policy_evaluation', v_eval,
    'policy_summary_message', v_eval ->> 'policy_summary_message',
    'updated_forecast_removed', false,
    'removed_forecast_amount', 0,
    'message', coalesce(
      v_eval ->> 'policy_summary_message',
      'Cancelamento solicitado fora do prazo e pendente de decisão do administrador.'
    )
  );
end;
$function$;

revoke all on function public.cancel_appointment_with_policy_for_client(uuid, uuid, text) from public;
grant execute on function public.cancel_appointment_with_policy_for_client(uuid, uuid, text) to authenticated, service_role;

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
  v_actor uuid := auth.uid();
begin
  if v_actor is null and auth.role() = 'service_role' then
    select a.client_id into v_actor
      from public.appointments a
     where a.id = p_appointment_id;
  end if;

  return public.cancel_appointment_with_policy_for_client(
    p_appointment_id,
    v_actor,
    p_reason
  );
end;
$function$;

revoke all on function public.client_cancel_appointment_with_policy(uuid, text) from public;
grant execute on function public.client_cancel_appointment_with_policy(uuid, text) to authenticated, service_role;

create or replace function public.cancel_appointment_with_deadline_check(
  p_appointment_id uuid,
  p_client_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return public.cancel_appointment_with_policy_for_client(
    p_appointment_id,
    p_client_id,
    p_reason
  );
end;
$function$;

create or replace function public.client_cancel_appointment(
  p_appointment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  return public.client_cancel_appointment_with_policy(
    p_appointment_id,
    p_reason
  );
end;
$function$;

-- ------------------------------------------------------------
-- Parte H: renovação de suspensa sempre com pendência ativa
-- ------------------------------------------------------------
create or replace function public.request_suspended_renewal_for_client(
  p_appointment_id uuid,
  p_client_id uuid,
  p_justification text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := p_client_id;
  v_auth_actor uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_justification, '')), '');
  v_appt public.appointments%rowtype;
  v_eval jsonb;
  v_request_id uuid;
  v_pendency_id uuid;
  v_existing_request uuid;
  v_client_name text;
  v_service_name text;
  v_date_text text;
  v_bot_enabled boolean := true;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;

  if v_auth_actor is not null
     and not public.is_admin_or_owner()
     and v_auth_actor is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;

  perform public.sync_overdue_appointments();

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;

  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;

  if v_appt.status not in ('suspended', 'missed_deadline') then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_suspended',
      'message', 'Somente agendamentos suspensos podem solicitar renovacao.',
      'status', v_appt.status
    );
  end if;

  select r.id into v_existing_request
    from public.appointment_renewal_requests r
   where r.appointment_id = v_appt.id
     and r.status = 'pending'
   limit 1;

  if v_existing_request is not null then
    select p.id into v_pendency_id
      from public.admin_pendencies p
     where p.renewal_request_id = v_existing_request
       and p.status = 'open'
     limit 1;

    return jsonb_build_object(
      'ok', false,
      'code', 'already_requested',
      'message', 'Ja existe uma solicitacao pendente para este agendamento.',
      'request_id', v_existing_request,
      'pendency_id', v_pendency_id,
      'appointment_id', v_appt.id,
      'status', 'pending'
    );
  end if;

  v_eval := public.get_appointment_policy_evaluation(v_appt.id);
  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    'Atendimento'
  );
  select nullif(btrim(pr.full_name), '') into v_client_name
    from public.profiles pr
   where pr.id = v_actor;
  v_client_name := coalesce(v_client_name, 'Cliente');
  v_date_text := to_char(v_appt.appointment_date, 'DD/MM/YYYY')
    || ' as '
    || to_char(v_appt.start_time, 'HH24:MI');

  insert into public.appointment_renewal_requests (
    appointment_id, client_id, pre_client_id, client_note, status,
    request_kind, request_reason, policy_snapshot
  ) values (
    v_appt.id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    v_note,
    'pending',
    'missed_time_reschedule',
    v_note,
    coalesce(v_eval, '{}'::jsonb)
  )
  returning id into v_request_id;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, due_date, metadata
  ) values (
    'missed_time_reschedule',
    v_appt.id,
    v_request_id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    'Renovação após perda de tempo',
    format(
      '%s pediu renovação de %s (%s). %s',
      v_client_name,
      v_service_name,
      v_date_text,
      coalesce(v_eval ->> 'policy_summary_message', '')
    )
      || coalesce(' Justificativa: ' || v_note, ''),
    v_appt.appointment_date,
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'client_note', v_note,
      'request_kind', 'missed_time_reschedule',
      'policy_evaluation', v_eval
    )
  )
  on conflict do nothing
  returning id into v_pendency_id;

  if v_pendency_id is null then
    select p.id into v_pendency_id
      from public.admin_pendencies p
     where p.renewal_request_id = v_request_id
       and p.status = 'open'
     limit 1;
  end if;

  if v_pendency_id is not null then
    perform public.ensure_admin_pendency_notification(v_pendency_id);
  end if;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message, category,
    action_url, related_entity_type, related_entity_id, metadata, deduplication_key
  ) values (
    'client',
    v_appt.client_id,
    'renewal_requested',
    'Renovacao em analise',
    coalesce(v_eval ->> 'policy_summary_message', 'Sua solicitacao foi registrada.')
      || ' A solicitação ficará pendente de decisão do administrador.',
    'renewal_requests',
    '/meus-agendamentos',
    'renewal_request',
    v_request_id,
    jsonb_build_object(
      'request_id', v_request_id,
      'appointment_id', v_appt.id,
      'pendency_id', v_pendency_id,
      'booking_code', v_appt.booking_code,
      'client_id', v_actor,
      'client_note', v_note
    ),
    'renewal_requested_client:' || v_request_id::text
  )
  on conflict (deduplication_key) where deduplication_key is not null do nothing;

  select coalesce(bs.bot_enabled, true) into v_bot_enabled
    from public.bot_automation_settings bs
   order by bs.updated_at desc
   limit 1;
  v_bot_enabled := coalesce(v_bot_enabled, true);

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url,
      payload, dedupe_key
    ) values (
      'renewal_requested',
      'admin_only',
      null,
      null,
      'Administracao',
      'Solicitacao de renovacao',
      format('%s pediu renovacao de %s (%s).', v_client_name, v_service_name, v_date_text),
      'Solicitacao de renovacao',
      left(format('%s pediu renovacao de %s.', v_client_name, v_service_name), 300),
      'renewal_requests',
      '/admin/pendencias',
      jsonb_build_object(
        'request_id', v_request_id,
        'appointment_id', v_appt.id,
        'pendency_id', v_pendency_id,
        'booking_code', v_appt.booking_code,
        'client_id', v_actor,
        'client_note', v_note
      ),
      'renewal_requested:' || v_request_id::text
    )
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', 'requested',
    'mode', 'pending_admin_decision',
    'request_id', v_request_id,
    'pendency_id', v_pendency_id,
    'appointment_id', v_appt.id,
    'status', 'pending',
    'policy_evaluation', v_eval
  );
end;
$function$;

revoke all on function public.request_suspended_renewal_for_client(uuid, uuid, text) from public;
grant execute on function public.request_suspended_renewal_for_client(uuid, uuid, text) to authenticated, service_role;

create or replace function public.request_suspended_renewal(
  p_appointment_id uuid,
  p_justification text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null and auth.role() = 'service_role' then
    select a.client_id into v_actor
      from public.appointments a
     where a.id = p_appointment_id;
  end if;

  return public.request_suspended_renewal_for_client(
    p_appointment_id,
    v_actor,
    p_justification
  );
end;
$function$;

create or replace function public.client_request_renewal(
  p_appointment_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null and auth.role() = 'service_role' then
    select a.client_id into v_actor
      from public.appointments a
     where a.id = p_appointment_id;
  end if;

  return public.request_suspended_renewal_for_client(
    p_appointment_id,
    v_actor,
    p_note
  );
end;
$function$;

-- ------------------------------------------------------------
-- Parte I: reagendamento estrito do cliente
-- ------------------------------------------------------------
create or replace function public.client_request_reschedule_strict_for_client(
  p_appointment_id uuid,
  p_client_id uuid,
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
  v_actor uuid := p_client_id;
  v_auth_actor uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_new_reason, '')), '');
  v_note text := nullif(btrim(coalesce(p_client_note, '')), '');
  v_time_text text := nullif(btrim(coalesce(p_new_start_time, '')), '');
  v_appt public.appointments%rowtype;
  v_service public.services%rowtype;
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_tolerance integer := 15;
  v_eval jsonb;
  v_duration integer;
  v_new_time time;
  v_new_end time;
  v_new_ts timestamptz;
  v_slot jsonb;
  v_period text;
  v_booking_code text;
  v_new_id uuid;
  v_request_id uuid;
  v_pendency_id uuid;
  v_request_kind text;
  v_pendency_type text;
  v_event_type text;
  v_bot_flow text;
  v_client_name text;
  v_service_name text;
  v_bot_enabled boolean := true;
  v_cycle_row record;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;

  if v_auth_actor is not null
     and not public.is_admin_or_owner()
     and v_auth_actor is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;

  if p_appointment_id is null or p_new_date is null or v_time_text is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento, a nova data e o novo horario.');
  end if;

  if v_time_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'Informe um horario valido no formato HH24:MI.');
  end if;

  v_new_time := v_time_text::time;
  perform public.sync_overdue_appointments();

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;

  if v_appt.client_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'registered_client_required',
      'message', 'Esta solicitacao esta disponivel apenas para cliente cadastrada.',
      'status', v_appt.status
    );
  end if;

  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;

  if v_appt.status not in ('confirmed', 'suspended', 'missed_deadline') then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_status',
      'message', 'Este agendamento nao pode ser reagendado pela cliente agora.',
      'status', v_appt.status
    );
  end if;

  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_tolerance := coalesce((v_policies ->> 'late_tolerance_minutes')::integer, v_tolerance);
  v_new_ts := (p_new_date + v_new_time) at time zone v_tz;

  if v_new_ts <= now() then
    return jsonb_build_object(
      'ok', false,
      'code', case when p_new_date < (now() at time zone v_tz)::date then 'invalid_date' else 'past_time' end,
      'message', 'Escolha uma data e um horario futuros no fuso do estudio.',
      'requested_new_date', p_new_date,
      'requested_new_start_time', v_new_time
    );
  end if;

  if v_appt.service_id is not null then
    select * into v_service
      from public.services s
     where s.id = v_appt.service_id;
  end if;

  v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
  v_new_end := v_new_time + make_interval(mins => v_duration);
  if v_new_end <= v_new_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horario de termino excede o encerramento do dia.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  v_slot := public.mq_slot_check(p_new_date, v_new_time, v_new_end, v_appt.service_id, v_appt.id);

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Nao e possivel reagendar para uma data passada.'
        when 'past_time' then 'Escolha um horario futuro para hoje.'
        when 'outside_availability' then 'Horario fora dos periodos de atendimento.'
        when 'blocked' then 'Este horario esta bloqueado na agenda.'
        when 'slot_taken' then 'Ja existe um atendimento ativo neste horario.'
        else 'Horario indisponivel.'
      end,
      'requested_new_date', p_new_date,
      'requested_new_start_time', v_new_time,
      'requested_new_end_time', v_new_end
    );
  end if;

  v_period := coalesce(nullif(v_slot ->> 'period', ''), public.derive_period(v_new_time));
  v_eval := public.get_appointment_policy_evaluation(v_appt.id);
  if not coalesce((v_eval ->> 'ok')::boolean, false) then
    return v_eval;
  end if;

  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    nullif(btrim(v_service.name), ''),
    'Atendimento'
  );
  select nullif(btrim(pr.full_name), '') into v_client_name
    from public.profiles pr
   where pr.id = v_actor;
  v_client_name := coalesce(v_client_name, 'Cliente');

  if coalesce((v_eval ->> 'can_client_reschedule_directly')::boolean, false) then
    v_booking_code := public.generate_booking_code();
    perform set_config('mq.audit_reason', 'Reagendado pela cliente dentro do prazo configurado', true);

    insert into public.appointments (
      client_id, pre_registered_client_id, service_id, service_name, service_snapshot_name,
      price, price_snapshot, duration_minutes, scheduled_date, appointment_date,
      start_time, end_time, period, status, booking_origin, rescheduled_from_id,
      previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role,
      booking_code, late_tolerance_snapshot_minutes, notes
    ) values (
      v_appt.client_id,
      v_appt.pre_registered_client_id,
      v_appt.service_id,
      v_service_name,
      v_service_name,
      coalesce(v_appt.price_snapshot, v_appt.price, 0),
      coalesce(v_appt.price_snapshot, v_appt.price, 0),
      v_duration,
      p_new_date,
      p_new_date,
      v_new_time,
      v_new_end,
      v_period,
      'confirmed',
      'rescheduled',
      v_appt.id,
      v_appt.appointment_date,
      v_appt.start_time,
      now(),
      'client',
      v_booking_code,
      v_tolerance,
      coalesce(v_note, v_reason, v_appt.notes)
    )
    returning id into v_new_id;

    update public.appointments
       set status = 'rescheduled',
           slot_released = true,
           cancellation_reason = coalesce(
             v_reason,
             'Reagendado pela cliente no prazo para '
             || to_char(p_new_date, 'DD/MM/YYYY')
             || ' às '
             || to_char(v_new_time, 'HH24:MI')
           ),
           updated_at = now()
     where id = v_appt.id;

    update public.appointment_renewal_requests
       set status = 'approved_late_reschedule',
           admin_decision_by = v_actor,
           admin_decision_note = coalesce(v_reason, 'Reagendamento direto no prazo'),
           new_appointment_id = v_new_id,
           decided_at = now()
     where appointment_id = v_appt.id
       and status = 'pending'
    returning id into v_request_id;

    for v_cycle_row in
      select p.id
        from public.admin_pendencies p
       where p.status = 'open'
         and p.appointment_id = v_appt.id
         and p.pendency_type in (
           'unresolved_past_appointment',
           'late_renewal_request',
           'missed_time_reschedule',
           'late_reschedule_request',
           'late_cancellation_request',
           'client_reschedule_request'
         )
    loop
      perform public.resolve_admin_pendency_internal(
        v_cycle_row.id,
        'superseded_by_direct_reschedule',
        v_actor,
        v_reason
      );
    end loop;

    if v_request_id is not null then
      for v_cycle_row in
        select p.id
          from public.admin_pendencies p
         where p.status = 'open'
           and p.renewal_request_id = v_request_id
    loop
        perform public.resolve_admin_pendency_internal(
          v_cycle_row.id,
          'superseded_by_direct_reschedule',
          v_actor,
          v_reason
        );
      end loop;
    end if;

    insert into public.appointment_status_history (
      appointment_id, old_status, new_status, changed_by, reason
    ) values (
      v_new_id,
      null,
      'confirmed',
      v_actor,
      coalesce(v_reason, 'Novo horario criado por reagendamento direto no prazo')
    );

    insert into public.audit_logs (user_id, action, resource, details)
    values (
      v_actor,
      'client_appointment_rescheduled_within_deadline',
      'appointments',
      jsonb_build_object(
        'previous_appointment_id', v_appt.id,
        'new_appointment_id', v_new_id,
        'old_date', v_appt.appointment_date,
        'old_start_time', v_appt.start_time,
        'new_date', p_new_date,
        'new_start_time', v_new_time,
        'mode', 'direct_within_deadline',
        'policy_evaluation', v_eval
      )
    );

    insert into public.notification_events (
      recipient_role, event_type, title, message, category, action_url,
      related_entity_type, related_entity_id, metadata, deduplication_key
    ) values (
      'admin',
      'appointment_rescheduled',
      'Reagendamento realizado no prazo',
      format(
        '%s reagendado de %s às %s para %s às %s (%s).',
        v_service_name,
        to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
        to_char(v_appt.start_time, 'HH24:MI'),
        to_char(p_new_date, 'DD/MM/YYYY'),
        to_char(v_new_time, 'HH24:MI'),
        v_booking_code
      ),
      'reschedules',
      '/admin/agenda',
      'appointment',
      v_new_id,
      jsonb_build_object(
        'previous_appointment_id', v_appt.id,
        'new_appointment_id', v_new_id,
        'old_booking_code', v_appt.booking_code,
        'new_booking_code', v_booking_code,
        'old_date', v_appt.appointment_date,
        'old_start_time', v_appt.start_time,
        'new_date', p_new_date,
        'new_start_time', v_new_time,
        'policy_evaluation', v_eval
      ),
      'appointment_rescheduled:' || v_new_id::text
    )
    on conflict (deduplication_key) where deduplication_key is not null do nothing;

    insert into public.admin_pendencies (
      pendency_type, appointment_id, client_id, pre_client_id, title, description,
      amount_due, due_date, metadata
    ) values (
      'rescheduled_appointment_review',
      v_new_id,
      v_appt.client_id,
      v_appt.pre_registered_client_id,
      'Reagendamento para revisao',
      format(
        '%s reagendou %s de %s às %s para %s às %s.',
        v_client_name,
        v_service_name,
        to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
        to_char(v_appt.start_time, 'HH24:MI'),
        to_char(p_new_date, 'DD/MM/YYYY'),
        to_char(v_new_time, 'HH24:MI')
      ),
      coalesce(v_appt.price_snapshot, v_appt.price, 0),
      p_new_date,
      jsonb_build_object(
        'booking_code', v_booking_code,
        'rescheduled_from_id', v_appt.id,
        'previous_appointment_date', v_appt.appointment_date,
        'previous_start_time', v_appt.start_time,
        'new_appointment_date', p_new_date,
        'new_start_time', v_new_time,
        'rescheduled_by_role', 'client'
      )
    )
    on conflict do nothing
    returning id into v_pendency_id;

    if v_pendency_id is not null then
      perform public.ensure_admin_pendency_notification(v_pendency_id);
    end if;

    select coalesce(bs.bot_enabled, true) into v_bot_enabled
      from public.bot_automation_settings bs
     order by bs.updated_at desc
     limit 1;
    v_bot_enabled := coalesce(v_bot_enabled, true);

    if v_bot_enabled then
      insert into public.gmail_push_bot_queue (
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category, action_url,
        payload, dedupe_key
      ) values (
        'booking_rescheduled',
        'client_user',
        v_appt.client_id,
        (select nullif(lower(btrim(pr.email)), '') from public.profiles pr where pr.id = v_appt.client_id),
        v_client_name,
        'Seu horario foi reagendado',
        format(
          'Ola, %s! Seu atendimento de %s foi reagendado de %s às %s para %s às %s.',
          v_client_name,
          v_service_name,
          to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
          to_char(v_appt.start_time, 'HH24:MI'),
          to_char(p_new_date, 'DD/MM/YYYY'),
          to_char(v_new_time, 'HH24:MI')
        ),
        'Seu horario foi reagendado',
        left(format('Seu atendimento foi reagendado para %s às %s.', to_char(p_new_date, 'DD/MM/YYYY'), to_char(v_new_time, 'HH24:MI')), 300),
        'reschedules',
        '/meus-agendamentos',
        jsonb_build_object(
          'old_appointment_id', v_appt.id,
          'new_appointment_id', v_new_id,
          'previous_appointment_date', v_appt.appointment_date,
          'previous_start_time', v_appt.start_time,
          'new_appointment_date', p_new_date,
          'new_start_time', v_new_time
        ),
        'booking_rescheduled:' || v_new_id::text || ':client_user'
      )
      on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
    end if;

    return jsonb_build_object(
      'ok', true,
      'code', 'rescheduled',
      'mode', 'direct_within_deadline',
      'direct', true,
      'appointment_id', v_new_id,
      'new_appointment_id', v_new_id,
      'previous_appointment_id', v_appt.id,
      'old_appointment_id', v_appt.id,
      'booking_code', v_booking_code,
      'new_booking_code', v_booking_code,
      'old_date', v_appt.appointment_date,
      'old_start_time', v_appt.start_time,
      'new_date', p_new_date,
      'requested_new_date', p_new_date,
      'new_start_time', v_new_time,
      'requested_new_start_time', v_new_time,
      'new_end_time', v_new_end,
      'requested_new_end_time', v_new_end,
      'period', v_period,
      'status', 'confirmed',
      'old_status', 'rescheduled',
      'slot_released', true,
      'request_id', v_request_id,
      'review_pendency_id', v_pendency_id,
      'policy_evaluation', v_eval,
      'policy_summary_message', v_eval ->> 'policy_summary_message',
      'message', 'Reagendamento realizado dentro do prazo configurado.'
    );
  end if;

  if not coalesce((v_eval ->> 'can_client_request_missed_time_reschedule')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_status',
      'message', 'Este agendamento nao pode ser reagendado pela cliente agora.',
      'status', v_appt.status,
      'policy_evaluation', v_eval
    );
  end if;

  if v_appt.status in ('suspended', 'missed_deadline')
     or coalesce((v_eval ->> 'has_missed_time')::boolean, false) then
    v_request_kind := 'missed_time_reschedule';
    v_pendency_type := 'missed_time_reschedule';
    v_event_type := 'missed_time_reschedule_requested';
    v_bot_flow := 'renewal_requested';
  else
    v_request_kind := 'late_reschedule_request';
    v_pendency_type := 'late_reschedule_request';
    v_event_type := 'late_reschedule_requested';
    v_bot_flow := 'client_reschedule_requested';
  end if;

  select r.id into v_request_id
    from public.appointment_renewal_requests r
   where r.appointment_id = v_appt.id
     and r.status = 'pending'
   for update;

  if v_request_id is null then
    insert into public.appointment_renewal_requests (
      appointment_id, client_id, pre_client_id, client_note, status,
      requested_new_date, requested_new_start_time, requested_new_end_time,
      request_kind, request_reason, policy_snapshot
    ) values (
      v_appt.id,
      v_appt.client_id,
      v_appt.pre_registered_client_id,
      coalesce(v_note, v_reason),
      'pending',
      p_new_date,
      v_new_time,
      v_new_end,
      v_request_kind,
      v_reason,
      v_eval
    )
    returning id into v_request_id;
  else
    update public.appointment_renewal_requests
       set client_note = coalesce(nullif(v_note, ''), client_note),
           requested_new_date = p_new_date,
           requested_new_start_time = v_new_time,
           requested_new_end_time = v_new_end,
           request_kind = v_request_kind,
           request_reason = coalesce(v_reason, request_reason),
           policy_snapshot = v_eval
     where id = v_request_id;
  end if;

  for v_cycle_row in
    select p.id
      from public.admin_pendencies p
     where p.status = 'open'
       and p.renewal_request_id = v_request_id
       and p.pendency_type in ('late_renewal_request', 'missed_time_reschedule', 'late_reschedule_request')
       and p.pendency_type <> v_pendency_type
  loop
    perform public.resolve_admin_pendency_internal(
      v_cycle_row.id,
      'superseded_by_strict_request',
      v_actor,
      v_reason
    );
  end loop;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, amount_due, due_date, metadata
  ) values (
    v_pendency_type,
    v_appt.id,
    v_request_id,
    v_appt.client_id,
    v_appt.pre_registered_client_id,
    case when v_pendency_type = 'missed_time_reschedule'
      then 'Reagendamento após perda de tempo'
      else 'Reagendamento fora do prazo'
    end,
    coalesce(v_eval ->> 'policy_summary_message', 'Solicitacao de reagendamento registrada.')
      || format(
        ' Novo horário solicitado: %s às %s.',
        to_char(p_new_date, 'DD/MM/YYYY'),
        to_char(v_new_time, 'HH24:MI')
      )
      || coalesce(' Motivo: ' || v_reason, '')
      || coalesce(' Observação: ' || v_note, '')
      || ' O agendamento original permanece '
      || case when v_appt.status = 'suspended' then 'suspenso' else 'confirmado' end
      || ' até a decisão do administrador.',
    coalesce(v_appt.price_snapshot, v_appt.price, 0),
    v_appt.appointment_date,
    jsonb_build_object(
      'booking_code', v_appt.booking_code,
      'client_name', v_client_name,
      'service_name', v_service_name,
      'reason', v_reason,
      'client_note', v_note,
      'request_kind', v_request_kind,
      'requested_new_date', p_new_date,
      'requested_new_start_time', v_new_time,
      'requested_new_end_time', v_new_end,
      'mode', 'pending_admin_decision',
      'policy_evaluation', v_eval
    )
  )
  on conflict do nothing
  returning id into v_pendency_id;

  if v_pendency_id is null then
    select p.id into v_pendency_id
      from public.admin_pendencies p
     where p.renewal_request_id = v_request_id
       and p.pendency_type = v_pendency_type
       and p.status = 'open'
     limit 1;
  end if;

  if v_pendency_id is not null then
    perform public.ensure_admin_pendency_notification(v_pendency_id);
  end if;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message, category,
    action_url, related_entity_type, related_entity_id, metadata, deduplication_key
  ) values (
    'client',
    v_appt.client_id,
    v_event_type,
    case when v_pendency_type = 'missed_time_reschedule' then 'Reagendamento em análise' else 'Reagendamento fora do prazo em análise' end,
    coalesce(v_eval ->> 'policy_summary_message', 'Sua solicitação foi registrada.')
      || format(
        ' Novo horário solicitado: %s às %s. O agendamento original permanece %s até a decisão do administrador.',
        to_char(p_new_date, 'DD/MM/YYYY'),
        to_char(v_new_time, 'HH24:MI'),
        case when v_appt.status = 'suspended' then 'suspenso' else 'confirmado' end
      ),
    'reschedules',
    '/meus-agendamentos',
    'renewal_request',
    v_request_id,
    jsonb_build_object(
      'request_id', v_request_id,
      'appointment_id', v_appt.id,
      'pendency_id', v_pendency_id,
      'booking_code', v_appt.booking_code,
      'client_id', v_actor,
      'requested_new_date', p_new_date,
      'requested_new_start_time', v_new_time,
      'requested_new_end_time', v_new_end,
      'reason', v_reason,
      'client_note', v_note,
      'policy_evaluation', v_eval
    ),
    v_event_type || '_client:' || v_request_id::text
  )
  on conflict (deduplication_key) where deduplication_key is not null do nothing;

  select coalesce(bs.bot_enabled, true) into v_bot_enabled
    from public.bot_automation_settings bs
   order by bs.updated_at desc
   limit 1;
  v_bot_enabled := coalesce(v_bot_enabled, true);

  if v_bot_enabled and v_pendency_id is not null then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url,
      payload, dedupe_key
    ) values (
      v_bot_flow,
      'admin_only',
      null,
      null,
      'Administracao',
      case when v_pendency_type = 'missed_time_reschedule' then 'Reagendamento após perda de tempo' else 'Reagendamento fora do prazo' end,
      format(
        '%s solicitou reagendamento para %s às %s. Horário original: %s às %s. Decisão pendente no painel.',
        v_client_name,
        to_char(p_new_date, 'DD/MM/YYYY'),
        to_char(v_new_time, 'HH24:MI'),
        to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
        to_char(v_appt.start_time, 'HH24:MI')
      ),
      'Reagendamento pendente de decisão',
      left(format('%s solicitou um novo horário. Decisão pendente.', v_client_name), 300),
      'reschedules',
      '/admin/pendencias',
      jsonb_build_object(
        'request_id', v_request_id,
        'appointment_id', v_appt.id,
        'pendency_id', v_pendency_id,
        'booking_code', v_appt.booking_code,
        'requested_new_date', p_new_date,
        'requested_new_start_time', v_new_time
      ),
      v_pendency_type || ':' || v_pendency_id::text
    )
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_reschedule_requested_strict',
    'appointment_renewal_requests',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'request_id', v_request_id,
      'pendency_id', v_pendency_id,
      'requested_new_date', p_new_date,
      'requested_new_start_time', v_new_time,
      'requested_new_end_time', v_new_end,
      'request_kind', v_request_kind,
      'mode', 'pending_admin_decision',
      'policy_evaluation', v_eval
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', v_pendency_type || '_requested',
    'mode', 'pending_admin_decision',
    'direct', false,
    'appointment_id', v_appt.id,
    'previous_appointment_id', v_appt.id,
    'status', v_appt.status,
    'request_id', v_request_id,
    'pendency_id', v_pendency_id,
    'request_kind', v_request_kind,
    'pendency_type', v_pendency_type,
    'requested_new_date', p_new_date,
    'new_date', p_new_date,
    'requested_new_start_time', v_new_time,
    'new_start_time', v_new_time,
    'requested_new_end_time', v_new_end,
    'new_end_time', v_new_end,
    'period', v_period,
    'policy_evaluation', v_eval,
    'policy_summary_message', v_eval ->> 'policy_summary_message',
    'message', coalesce(
      v_eval ->> 'policy_summary_message',
      'Solicitacao de reagendamento pendente de decisão do administrador.'
    )
  );
end;
$function$;

revoke all on function public.client_request_reschedule_strict_for_client(uuid, uuid, date, text, text, text) from public;
grant execute on function public.client_request_reschedule_strict_for_client(uuid, uuid, date, text, text, text) to authenticated, service_role;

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
  v_actor uuid := auth.uid();
begin
  if v_actor is null and auth.role() = 'service_role' then
    select a.client_id into v_actor
      from public.appointments a
     where a.id = p_appointment_id;
  end if;

  return public.client_request_reschedule_strict_for_client(
    p_appointment_id,
    v_actor,
    p_new_date,
    p_new_start_time,
    p_new_reason,
    p_client_note
  );
end;
$function$;

revoke all on function public.client_request_reschedule_strict(uuid, date, text, text, text) from public;
grant execute on function public.client_request_reschedule_strict(uuid, date, text, text, text) to authenticated, service_role;

create or replace function public.client_reschedule_appointment(
  p_appointment_id uuid,
  p_new_date date,
  p_new_start_time time without time zone,
  p_new_period text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null and auth.role() = 'service_role' then
    select a.client_id into v_actor
      from public.appointments a
     where a.id = p_appointment_id;
  end if;

  return public.client_request_reschedule_strict_for_client(
    p_appointment_id,
    v_actor,
    p_new_date,
    p_new_start_time::text,
    null,
    null
  );
end;
$function$;

-- ------------------------------------------------------------
-- Parte J: decisão unificada e atômica de pendência
-- ------------------------------------------------------------
create or replace function public.admin_decide_renewal(
  p_renewal_request_id uuid,
  p_decision text,
  p_new_date date default null,
  p_new_start_time time without time zone default null,
  p_new_period text default null,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- A duplicata legada passa a usar exatamente o fluxo canônico, que resolve
  -- a pendência vinculada e notifica a cliente com bot.
  return public.admin_decide_renewal_request(
    p_renewal_request_id,
    p_decision,
    p_new_date,
    p_new_start_time,
    p_new_period,
    p_admin_note
  );
end;
$function$;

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
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_today date;
  v_raw_action text := lower(nullif(btrim(coalesce(p_action, '')), ''));
  v_action text;
  v_pend public.admin_pendencies%rowtype;
  v_appt public.appointments%rowtype;
  v_renewal public.appointment_renewal_requests%rowtype;
  v_has_renewal boolean := false;
  v_captured_ids uuid[];
  v_result jsonb;
  v_new_id uuid;
  v_payment_id uuid;
  v_receipt jsonb;
  v_overview jsonb := '{}'::jsonb;
  v_remaining integer := 0;
  v_current_status text;
  v_current_payment_status text;
  v_time_text text;
  v_new_time time;
  v_price numeric := 0;
  v_already_paid numeric := 0;
  v_paid_now numeric := 0;
  v_remaining_amount numeric := 0;
  v_method text := lower(nullif(btrim(coalesce(p_payment_method, '')), ''));
  v_due_date date;
  v_client_name text;
  v_service_name text;
  v_pay public.payments%rowtype;
  v_is_deferred boolean := false;
begin
  v_action := case
    when v_raw_action in ('complete', 'completed') then 'complete'
    when v_raw_action in ('approve_reschedule', 'approve', 'reschedule_late', 'approved_late_reschedule') then 'approve_reschedule'
    when v_raw_action in ('reject_reschedule', 'reject', 'require_new_booking') then 'reject_reschedule'
    when v_raw_action in ('cancel_appointment', 'cancel', 'cancelled_by_admin') then 'cancel_appointment'
    when v_raw_action in ('mark_no_show', 'no_show', 'mark_noshow') then 'mark_no_show'
    when v_raw_action in ('dismiss', 'dismissed', 'ack', 'acknowledge') then 'dismiss'
    else null
  end;

  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_today := (now() at time zone v_tz)::date;

  if v_actor is null or not public.is_admin_or_owner() then
    select count(*) into v_remaining
      from public.admin_pendencies
     where status = 'open';

    begin
      v_overview := public.admin_get_cash_overview(v_today, v_today);
    exception when others then
      v_overview := jsonb_build_object('ok', false, 'code', 'cash_overview_unavailable');
    end;

    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem decidir pendencias.',
      'pendency_id', p_pendency_id,
      'remaining_open_count', v_remaining,
      'updated_cash_overview', coalesce(v_overview, '{}'::jsonb)
    );
  end if;

  select * into v_pend
    from public.admin_pendencies p
   where p.id = p_pendency_id
   for update;

  if not found then
    select count(*) into v_remaining
      from public.admin_pendencies
     where status = 'open';

    begin
      v_overview := public.admin_get_cash_overview(v_today, v_today);
    exception when others then
      v_overview := jsonb_build_object('ok', false, 'code', 'cash_overview_unavailable');
    end;

    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'message', 'Pendencia nao encontrada.',
      'pendency_id', p_pendency_id,
      'remaining_open_count', v_remaining,
      'updated_cash_overview', coalesce(v_overview, '{}'::jsonb)
    );
  end if;

  if v_pend.appointment_id is not null then
    select * into v_appt
      from public.appointments a
     where a.id = v_pend.appointment_id
     for update;
  end if;

  if v_pend.renewal_request_id is not null then
    select * into v_renewal
      from public.appointment_renewal_requests r
     where r.id = v_pend.renewal_request_id
     for update;
    v_has_renewal := found;
  end if;

  if not v_has_renewal and v_pend.appointment_id is not null then
    select * into v_renewal
      from public.appointment_renewal_requests r
     where r.appointment_id = v_pend.appointment_id
       and r.status = 'pending'
     order by r.created_at desc
     for update
     limit 1;
    v_has_renewal := found;
  end if;

  select array_agg(p.id) into v_captured_ids
    from public.admin_pendencies p
   where p.status = 'open'
     and (
       p.id = v_pend.id
       or (v_pend.appointment_id is not null and p.appointment_id = v_pend.appointment_id)
       or (v_has_renewal and p.renewal_request_id = v_renewal.id)
     );

  if v_pend.status <> 'open' then
    v_result := jsonb_build_object(
      'ok', false,
      'code', 'already_resolved',
      'message', 'Esta pendencia ja foi decidida.',
      'status', v_pend.status
    );
  elsif v_action is null then
    v_result := jsonb_build_object(
      'ok', false,
      'code', 'invalid_action',
      'message', 'Decisao invalida. Use complete, approve_reschedule, reject_reschedule, cancel_appointment, mark_no_show ou dismiss.'
    );
  elsif v_action = 'dismiss' then
    perform public.resolve_admin_pendency_internal(
      v_pend.id,
      'dismiss',
      v_actor,
      coalesce(p_reason, p_notes)
    );
    v_result := jsonb_build_object(
      'ok', true,
      'code', 'dismissed',
      'message', 'Pendencia dispensada pelo administrador.'
    );
  elsif v_action = 'approve_reschedule' then
    if v_pend.pendency_type = 'late_cancellation_request' then
      v_result := jsonb_build_object(
        'ok', false,
        'code', 'invalid_action_for_pendency',
        'message', 'Solicitacao de cancelamento nao pode ser aprovada como reagendamento.'
      );
    elsif v_pend.appointment_id is null then
      v_result := jsonb_build_object(
        'ok', false,
        'code', 'missing_appointment',
        'message', 'Pendencia sem agendamento vinculado.'
      );
    elsif v_appt.status in (
      'completed', 'cancelled_in_time', 'cancelled_by_admin',
      'cancelled_after_suspension', 'rescheduled', 'no_show'
    ) then
      v_result := jsonb_build_object(
        'ok', false,
        'code', 'invalid_status',
        'message', 'Este agendamento ja foi finalizado.',
        'status', v_appt.status
      );
    else
      v_new_time := null;
      v_time_text := nullif(btrim(coalesce(p_new_start_time, '')), '');

      if v_time_text is null and v_has_renewal and v_renewal.requested_new_start_time is not null then
        v_time_text := v_renewal.requested_new_start_time::text;
      end if;
      if v_time_text is null then
        v_time_text := coalesce(
          nullif(btrim(v_pend.metadata ->> 'requested_new_start_time'), ''),
          nullif(btrim(v_pend.metadata ->> 'new_start_time'), ''),
          nullif(btrim(v_pend.metadata ->> 'new_time'), '')
        );
      end if;
      if v_time_text is not null and v_time_text ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?$' then
        v_new_time := v_time_text::time;
      end if;

      if coalesce(p_new_date, case when v_has_renewal then v_renewal.requested_new_date end, nullif(v_pend.metadata ->> 'requested_new_date', '')::date, nullif(v_pend.metadata ->> 'new_date', '')::date) is null
         or v_new_time is null then
        v_result := jsonb_build_object(
          'ok', false,
          'code', 'invalid_parameters',
          'message', 'Informe a nova data e o novo horario para aprovar o reagendamento.'
        );
      elsif v_has_renewal then
        v_result := public.admin_decide_renewal_request(
          v_renewal.id,
          'approve_reschedule',
          coalesce(p_new_date, v_renewal.requested_new_date, nullif(v_pend.metadata ->> 'requested_new_date', '')::date, nullif(v_pend.metadata ->> 'new_date', '')::date),
          v_new_time,
          null,
          coalesce(p_reason, p_notes)
        );
        if coalesce((v_result ->> 'ok')::boolean, false) then
          v_new_id := coalesce(
            nullif(v_result ->> 'new_appointment_id', '')::uuid,
            nullif(v_result ->> 'appointment_id', '')::uuid
          );
          update public.admin_pendencies
             set resolution_action = 'approve_reschedule',
                 metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                   'resolution_action', 'approve_reschedule',
                   'resolution_note', coalesce(p_reason, p_notes)
                 ),
                 updated_at = now()
           where id = any (coalesce(v_captured_ids, array[]::uuid[]))
             and status <> 'open'
             and resolution_action is null;
        end if;
      else
        v_result := public.admin_reschedule_appointment(
          v_appt.id,
          coalesce(p_new_date, nullif(v_pend.metadata ->> 'requested_new_date', '')::date, nullif(v_pend.metadata ->> 'new_date', '')::date),
          v_new_time,
          null,
          coalesce(p_reason, p_notes)
        );
        if coalesce((v_result ->> 'ok')::boolean, false) then
          v_new_id := nullif(v_result ->> 'new_appointment_id', '')::uuid;
          update public.admin_pendencies
             set resolution_action = 'approve_reschedule',
                 metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                   'resolution_action', 'approve_reschedule',
                   'resolution_note', coalesce(p_reason, p_notes)
                 ),
                 updated_at = now()
           where id = any (coalesce(v_captured_ids, array[]::uuid[]))
             and status <> 'open'
             and resolution_action is null;
        end if;
      end if;
    end if;
  elsif v_action = 'reject_reschedule' then
    if v_pend.pendency_type = 'late_cancellation_request' then
      v_result := jsonb_build_object(
        'ok', false,
        'code', 'invalid_action_for_pendency',
        'message', 'Solicitacao de cancelamento deve ser cancelada ou dispensada, nao rejeitada como reagendamento.'
      );
    elsif v_has_renewal then
      v_result := public.admin_decide_renewal_request(
        v_renewal.id,
        'require_new_booking',
        null,
        null,
        null,
        coalesce(p_reason, p_notes)
      );
      if coalesce((v_result ->> 'ok')::boolean, false) then
        update public.admin_pendencies
           set resolution_action = 'reject_reschedule',
               metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                 'resolution_action', 'reject_reschedule',
                 'resolution_note', coalesce(p_reason, p_notes)
               ),
               updated_at = now()
         where id = any (coalesce(v_captured_ids, array[]::uuid[]))
           and status <> 'open'
           and resolution_action is null;
      end if;
    else
      if v_appt.id is not null and v_appt.client_id is not null then
        insert into public.notification_events (
          recipient_role, recipient_user_id, event_type, title, message, category,
          action_url, metadata, deduplication_key
        ) values (
          'client',
          v_appt.client_id,
          'reschedule_rejected',
          'Reagendamento nao aprovado',
          'Sua solicitacao de reagendamento nao foi aprovada pelo administrador. Entre em contato com o estudio para escolher outro horario.',
          'reschedules',
          '/meus-agendamentos',
          jsonb_build_object(
            'appointment_id', v_appt.id,
            'booking_code', v_appt.booking_code,
            'client_id', v_appt.client_id,
            'admin_note', coalesce(p_reason, p_notes)
          ),
          'reschedule_rejected:' || v_pend.id::text
        )
        on conflict (deduplication_key) where deduplication_key is not null do nothing;
      end if;

      perform public.resolve_admin_pendency_internal(
        v_pend.id,
        'reject_reschedule',
        v_actor,
        coalesce(p_reason, p_notes)
      );
      v_result := jsonb_build_object(
        'ok', true,
        'code', 'reschedule_rejected',
        'message', 'Solicitacao de reagendamento rejeitada.'
      );
    end if;
  elsif v_action = 'cancel_appointment' then
    if v_pend.appointment_id is null then
      v_result := jsonb_build_object('ok', false, 'code', 'missing_appointment', 'message', 'Pendencia sem agendamento vinculado.');
    elsif v_appt.status in ('completed', 'cancelled_in_time', 'cancelled_by_admin', 'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline') then
      v_result := jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Este agendamento ja foi finalizado.', 'status', v_appt.status);
    else
      v_result := public.admin_cancel_appointment(
        v_appt.id,
        'cancelled_by_admin',
        coalesce(p_reason, p_notes)
      );
      if coalesce((v_result ->> 'ok')::boolean, false) then
        update public.admin_pendencies
           set resolution_action = 'cancel_appointment',
               metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                 'resolution_action', 'cancel_appointment',
                 'resolution_note', coalesce(p_reason, p_notes)
               ),
               updated_at = now()
         where id = any (coalesce(v_captured_ids, array[]::uuid[]))
           and status <> 'open'
           and resolution_action is null;
      end if;
    end if;
  elsif v_action = 'mark_no_show' then
    if v_pend.appointment_id is null then
      v_result := jsonb_build_object('ok', false, 'code', 'missing_appointment', 'message', 'Pendencia sem agendamento vinculado.');
    elsif v_appt.status in ('completed', 'cancelled_in_time', 'cancelled_by_admin', 'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline') then
      v_result := jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Este agendamento ja foi finalizado.', 'status', v_appt.status);
    elsif v_appt.status = 'confirmed'
          and (((v_appt.appointment_date + v_appt.start_time) at time zone v_tz) > now()) then
      v_result := jsonb_build_object('ok', false, 'code', 'invalid_timing', 'message', 'Falta so pode ser registrada apos o horario do atendimento.');
    else
      v_result := public.admin_cancel_appointment(
        v_appt.id,
        'no_show',
        coalesce(p_reason, p_notes)
      );
      if coalesce((v_result ->> 'ok')::boolean, false) then
        update public.admin_pendencies
           set resolution_action = 'mark_no_show',
               metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                 'resolution_action', 'mark_no_show',
                 'resolution_note', coalesce(p_reason, p_notes)
               ),
               updated_at = now()
         where id = any (coalesce(v_captured_ids, array[]::uuid[]))
           and status <> 'open'
           and resolution_action is null;
      end if;
    end if;
  elsif v_action = 'complete' then
    if v_pend.appointment_id is null and v_pend.payment_id is not null then
      select * into v_pay
        from public.payments pay
       where pay.id = v_pend.payment_id;

      if found and (v_pay.status = 'paid' or v_pay.status = 'refunded' or coalesce(v_pay.amount_pending, 0) <= 0) then
        perform public.resolve_admin_pendency_internal(v_pend.id, 'complete', v_actor, coalesce(p_reason, p_notes));
        v_payment_id := v_pay.id;
        v_result := jsonb_build_object('ok', true, 'code', 'completed', 'message', 'Pagamento ja finalizado e pendencia encerrada.');
      else
        v_result := jsonb_build_object(
          'ok', false,
          'code', 'invalid_parameters',
          'message', 'Use o fluxo de recebimento da pendencia financeira para concluir este pagamento.'
        );
      end if;
    elsif v_pend.appointment_id is null then
      v_result := jsonb_build_object('ok', false, 'code', 'missing_appointment', 'message', 'Pendencia sem agendamento vinculado.');
    elsif v_appt.status in ('cancelled_in_time', 'cancelled_by_admin', 'cancelled_after_suspension', 'rescheduled', 'no_show', 'missed_deadline') then
      v_result := jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Este agendamento nao pode ser concluido.', 'status', v_appt.status);
    else
      v_price := coalesce(v_appt.price_snapshot, v_appt.price, 0)::numeric;
      select coalesce(sum(coalesce(pay.amount_paid, 0)), 0) into v_already_paid
        from public.payments pay
       where pay.appointment_id = v_appt.id
         and pay.status <> 'refunded';

      v_service_name := coalesce(
        nullif(btrim(v_appt.service_snapshot_name), ''),
        nullif(btrim(v_appt.service_name), ''),
        'Atendimento'
      );
      if v_appt.client_id is not null then
        select nullif(btrim(pr.full_name), '') into v_client_name
          from public.profiles pr
         where pr.id = v_appt.client_id;
      elsif v_appt.pre_registered_client_id is not null then
        select nullif(btrim(pc.first_name), '') into v_client_name
          from public.pre_registered_clients pc
         where pc.id = v_appt.pre_registered_client_id;
      end if;
      v_client_name := coalesce(v_client_name, 'Cliente');

      if v_appt.status = 'completed' or (v_price > 0 and v_already_paid >= v_price) then
        update public.appointments
           set status = 'completed',
               payment_status = case when v_price <= 0 or v_already_paid >= v_price then 'paid' else payment_status end,
               updated_at = now()
         where id = v_appt.id;

        select pay.id into v_payment_id
          from public.payments pay
         where pay.appointment_id = v_appt.id
           and pay.status = 'paid'
         order by pay.paid_at desc nulls last, pay.created_at desc
         limit 1;

        perform public.resolve_admin_pendency_internal(v_pend.id, 'complete', v_actor, coalesce(p_reason, p_notes));
        v_result := jsonb_build_object(
          'ok', true,
          'code', 'completed',
          'payment_status', 'paid',
          'message', 'Atendimento concluido e pendencia encerrada.'
        );
      else
        v_due_date := coalesce(p_new_date, v_today);
        v_is_deferred := v_method = 'deferred';

        if v_method is null and p_amount_paid is null then
          v_result := jsonb_build_object(
            'ok', false,
            'code', 'invalid_parameters',
            'message', 'Informe a forma de pagamento e o valor recebido, ou use deferred para combinar o pagamento em outra data.'
          );
        elsif v_method is not null and v_method not in ('cash', 'pix', 'card', 'mixed', 'deferred') then
          v_result := jsonb_build_object(
            'ok', false,
            'code', 'invalid_parameters',
            'message', 'Forma de pagamento invalida. Use cash, pix, card, mixed ou deferred.'
          );
        elsif p_amount_paid is not null and p_amount_paid < 0 then
          v_result := jsonb_build_object(
            'ok', false,
            'code', 'invalid_parameters',
            'message', 'Valor pago nao pode ser negativo.'
          );
        else
          if v_is_deferred then
            v_paid_now := 0;
            v_remaining_amount := greatest(v_price - v_already_paid, 0);

            insert into public.payments (
              appointment_id, client_id, pre_client_id, method, payment_type,
              status, amount_paid, amount_pending, notes, due_date
            ) values (
              v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, 'deferred',
              'deferred', 'pending', 0, v_remaining_amount,
              coalesce(p_notes, p_reason), v_due_date
            )
            returning id into v_payment_id;

            update public.appointments
               set status = 'completed',
                   completed_at = coalesce(completed_at, now()),
                   completion_payment_method = 'deferred',
                   payment_status = 'deferred',
                   payment_due_date = v_due_date,
                   updated_at = now()
             where id = v_appt.id;

            if v_due_date < v_today then
              insert into public.admin_pendencies (
                pendency_type, appointment_id, payment_id, client_id, pre_client_id,
                title, description, amount_due, due_date
              ) values (
                'deferred_payment_due',
                v_appt.id,
                v_payment_id,
                v_appt.client_id,
                v_appt.pre_registered_client_id,
                'Receber pagamento em outra data',
                format('%s • venceu em %s', v_client_name, to_char(v_due_date, 'DD/MM/YYYY')),
                v_remaining_amount,
                v_due_date
              )
              on conflict do nothing;
            end if;
          else
            v_method := coalesce(nullif(v_method, ''), 'pix');
            v_paid_now := least(
              greatest(v_price - v_already_paid, 0),
              coalesce(p_amount_paid, greatest(v_price - v_already_paid, 0))
            );
            v_remaining_amount := greatest(v_price - v_already_paid - v_paid_now, 0);

            insert into public.payments (
              appointment_id, client_id, pre_client_id, method, payment_type,
              status, amount_paid, amount_pending, notes, due_date
            ) values (
              v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, v_method,
              case when v_remaining_amount = 0 then 'full' else 'partial' end,
              case when v_remaining_amount = 0 then 'paid' else 'pending' end,
              v_paid_now,
              v_remaining_amount,
              coalesce(p_notes, p_reason),
              case when v_remaining_amount > 0 then v_due_date else null end
            )
            returning id into v_payment_id;

            if v_paid_now > 0 then
              insert into public.cash_transactions (
                type, category, description, amount, transaction_date, created_by,
                payment_id, appointment_id
              ) values (
                'income',
                'Atendimento',
                format('%s • %s', v_service_name, v_client_name),
                v_paid_now,
                v_today,
                v_actor,
                v_payment_id,
                v_appt.id
              );

              begin
                v_receipt := public.issue_payment_receipt(v_payment_id);
              exception when others then
                v_receipt := null;
              end;
            end if;

            update public.appointments
               set status = 'completed',
                   completed_at = coalesce(completed_at, now()),
                   completion_payment_method = v_method,
                   payment_status = case
                     when v_remaining_amount = 0 then 'paid'
                     when v_paid_now > 0 or v_already_paid > 0 then 'partial'
                     else 'deferred'
                   end,
                   payment_due_date = case when v_remaining_amount > 0 then v_due_date else null end,
                   updated_at = now()
             where id = v_appt.id;
          end if;

          perform public.resolve_admin_pendency_internal(
            v_pend.id,
            'complete',
            v_actor,
            coalesce(p_reason, p_notes)
          );

          update public.admin_pendencies
             set resolution_action = 'complete',
                 metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                   'resolution_action', 'complete',
                   'resolution_note', coalesce(p_reason, p_notes)
                 ),
                 updated_at = now()
           where id = any (coalesce(v_captured_ids, array[]::uuid[]))
             and status <> 'open'
             and resolution_action is null;

          v_result := jsonb_build_object(
            'ok', true,
            'code', 'completed',
            'payment_id', v_payment_id,
            'receipt', v_receipt,
            'payment_status', case
              when v_is_deferred then 'deferred'
              when v_remaining_amount = 0 then 'paid'
              when v_paid_now > 0 or v_already_paid > 0 then 'partial'
              else 'deferred'
            end,
            'amount_paid', round(v_paid_now, 2),
            'amount_pending', round(v_remaining_amount, 2),
            'due_date', case when v_remaining_amount > 0 then v_due_date else null end,
            'message', 'Atendimento concluido e pendencia encerrada.'
          );
        end if;
      end if;
    end if;
  else
    v_result := jsonb_build_object('ok', false, 'code', 'invalid_action', 'message', 'Decisao invalida.');
  end if;

  if v_pend.appointment_id is not null then
    select a.status, a.payment_status
      into v_current_status, v_current_payment_status
      from public.appointments a
     where a.id = v_pend.appointment_id;
  end if;

  select count(*) into v_remaining
    from public.admin_pendencies
   where status = 'open';

  begin
    v_overview := public.admin_get_cash_overview(v_today, v_today);
  exception when others then
    v_overview := jsonb_build_object('ok', false, 'code', 'cash_overview_unavailable');
  end;

  return coalesce(v_result, jsonb_build_object('ok', false, 'code', 'invalid_action'))
    || jsonb_build_object(
      'pendency_id', v_pend.id,
      'action', v_action,
      'resolution_action', v_action,
      'appointment_id', coalesce(v_new_id, v_pend.appointment_id),
      'previous_appointment_id', v_pend.appointment_id,
      'new_appointment_id', v_new_id,
      'renewal_request_id', case when v_has_renewal then v_renewal.id else v_pend.renewal_request_id end,
      'payment_id', coalesce(v_payment_id, nullif(coalesce(v_result ->> 'payment_id', ''), '')::uuid),
      'status', coalesce(v_result -> 'status', to_jsonb(v_current_status)),
      'appointment_status', v_current_status,
      'payment_status', coalesce(nullif(coalesce(v_result ->> 'payment_status', ''), ''), v_current_payment_status),
      'remaining_open_count', v_remaining,
      'updated_cash_overview', coalesce(v_overview, '{}'::jsonb)
    );
end;
$function$;

revoke all on function public.admin_resolve_pendency_action(uuid, text, date, text, text, text, numeric, text) from public;
grant execute on function public.admin_resolve_pendency_action(uuid, text, date, text, text, text, numeric, text) to authenticated, service_role;

-- ------------------------------------------------------------
-- Parte K: boot context rápido, determinístico e compatível
-- ------------------------------------------------------------
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile_row record;
  v_profile jsonb := null;
  v_role text;
  v_is_staff boolean := false;
  v_exp jsonb := '{}'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_unread integer := 0;
  v_open_pendencies integer := 0;
  v_visible_pendencies integer := 0;
  v_has_snoozed boolean := false;
  v_counts jsonb := '{}'::jsonb;
  v_policies jsonb;
  v_tz text := 'America/Porto_Velho';
  v_now timestamptz := now();
  v_local_now timestamp;
  v_local_date date;
  v_hour integer;
  v_shift text;
  v_greeting text;
  v_session_valid boolean := false;
  v_full_permissions jsonb := '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb;
begin
  v_policies := public.get_studio_schedule_policies();
  v_tz := coalesce(nullif(btrim(v_policies ->> 'studio_timezone'), ''), v_tz);
  v_local_now := v_now at time zone v_tz;
  v_local_date := v_local_now::date;
  v_hour := extract(hour from v_local_now)::integer;

  if v_hour >= 5 and v_hour < 12 then
    v_shift := 'morning';
    v_greeting := 'Bom dia';
  elsif v_hour >= 12 and v_hour < 18 then
    v_shift := 'afternoon';
    v_greeting := 'Boa tarde';
  else
    v_shift := 'night';
    v_greeting := 'Boa noite';
  end if;

  if v_actor is not null then
    with profile_base as (
      select
        p.*,
        coalesce(
          nullif(upper(btrim(p.gender)), ''),
          public.infer_gender_from_name(p.full_name)
        ) as computed_gender
        from public.profiles p
       where p.id = v_actor
       limit 1
    )
    select * into v_profile_row
      from profile_base;

    if found then
      v_role := v_profile_row.role;
      v_is_staff := coalesce(v_profile_row.role in ('owner', 'admin'), false);
      v_session_valid :=
        coalesce(v_profile_row.is_active, true)
        and coalesce(v_profile_row.account_status, 'active') not in ('banned', 'blocked_indefinite')
        and not (
          coalesce(v_profile_row.account_status, 'active') = 'blocked_temporary'
          and v_profile_row.blocked_until is not null
          and v_profile_row.blocked_until > v_now
        );

      v_profile := jsonb_build_object(
        'id', v_profile_row.id,
        'role', v_profile_row.role,
        'full_name', v_profile_row.full_name,
        'email', v_profile_row.email,
        'cpf', v_profile_row.cpf,
        'phone', v_profile_row.phone,
        'access_code_verified', v_profile_row.access_code_verified,
        'account_status', v_profile_row.account_status,
        'is_active', v_profile_row.is_active,
        'blocked_until', v_profile_row.blocked_until,
        'blocked_clause_code', v_profile_row.blocked_clause_code,
        'ios_preferred_channel', v_profile_row.ios_preferred_channel,
        'gender', v_profile_row.gender,
        'resolved_gender', v_profile_row.computed_gender,
        'role_label', case
          when v_profile_row.role = 'owner' then
            case when v_profile_row.computed_gender = 'F' then 'Proprietaria' else 'Proprietario' end
          when v_profile_row.role = 'admin' then
            case when v_profile_row.computed_gender = 'F' then 'Administradora' else 'Administrador' end
          else null
        end,
        'admin_access_level', case
          when v_profile_row.role = 'owner' then 'owner'
          when v_profile_row.role = 'admin' then coalesce(v_profile_row.admin_access_level, 'full')
          else null
        end,
        'admin_permissions', case
          when v_profile_row.role = 'owner' then v_full_permissions
          when v_profile_row.role = 'admin' and coalesce(v_profile_row.admin_access_level, 'full') = 'full' then v_full_permissions
          when v_profile_row.role = 'admin' then coalesce(v_profile_row.admin_permissions, '{}'::jsonb)
          else '{}'::jsonb
        end,
        'session_valid', v_session_valid,
        'open_pendencies_count', 0
      );
    end if;
  end if;

  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);

  if v_actor is not null and v_role is not null then
    select count(*) into v_unread
      from public.notification_events n
      left join public.notification_user_states st
        on st.notification_id = n.id
       and st.user_id = v_actor
     where (
        case
          when v_is_staff then
            n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor
          else
            n.recipient_user_id = v_actor or n.recipient_role = 'all'
        end
      )
       and coalesce(st.is_read, false) = false
       and n.resolution_status = 'open';
  end if;

  if v_is_staff then
    with open_pendencies as (
      select pendency_type, snoozed_until
        from public.admin_pendencies
       where status = 'open'
    ), grouped as (
      select pendency_type, count(*)::integer as cnt
        from open_pendencies
       group by pendency_type
    )
    select
      (select count(*)::integer from open_pendencies),
      (select count(*)::integer
         from open_pendencies
        where snoozed_until is null or snoozed_until <= v_now),
      coalesce((select bool_or(snoozed_until > v_now) from open_pendencies), false),
      coalesce((select jsonb_object_agg(pendency_type, cnt) from grouped), '{}'::jsonb)
      into v_open_pendencies, v_visible_pendencies, v_has_snoozed, v_counts;

    if v_profile is not null then
      v_profile := v_profile || jsonb_build_object(
        'open_pendencies_count', v_open_pendencies
      );
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'authenticated', v_actor is not null,
    'session_valid', v_session_valid,
    'role', v_role,
    'account_status', v_profile_row.account_status,
    'admin_access_level', v_profile -> 'admin_access_level',
    'admin_permissions', case
      when v_profile -> 'admin_permissions' = 'null'::jsonb then '{}'::jsonb
      else coalesce(v_profile -> 'admin_permissions', '{}'::jsonb)
    end,
    'resolved_gender', v_profile ->> 'resolved_gender',
    'role_label', v_profile ->> 'role_label',
    'is_staff', v_is_staff,
    'profile', v_profile,
    'experience_config', v_exp,
    'contact_links', jsonb_build_object(
      'studio_name', v_contact ->> 'studio_name',
      'whatsapp_official_link', v_contact ->> 'whatsapp_official_link',
      'instagram_official_url', v_contact ->> 'instagram_official_url',
      'phone_whatsapp', v_contact ->> 'phone_whatsapp'
    ),
    'unread_notifications_count', v_unread,
    'open_pendencies_count', case when v_is_staff then v_open_pendencies else 0 end,
    'pendencies_summary', case
      when v_is_staff then jsonb_build_object(
        'open_count', v_open_pendencies,
        'visible_now_count', v_visible_pendencies,
        'has_snoozed', v_has_snoozed,
        'should_open_modal', v_visible_pendencies > 0,
        'counts_by_type', v_counts
      )
      else jsonb_build_object(
        'open_count', 0,
        'visible_now_count', 0,
        'has_snoozed', false,
        'should_open_modal', false,
        'counts_by_type', '{}'::jsonb
      )
    end,
    'studio_policies', v_policies,
    'schedule_policies', v_policies,
    'timezone', v_tz,
    'server_time', v_now,
    'server_clock', jsonb_build_object(
      'server_now_iso', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'server_epoch_ms', floor(extract(epoch from v_now) * 1000)::bigint,
      'timezone_iana', v_tz,
      'shift', v_shift,
      'greeting', v_greeting
    ),
    'local_date', v_local_date
  );
end;
$function$;

-- ------------------------------------------------------------
-- Parte L: grants explícitos e reload do PostgREST
-- ------------------------------------------------------------
revoke all on function public.get_fast_boot_context() from public;
grant execute on function public.get_fast_boot_context() to authenticated, service_role;

revoke all on function public.sync_and_list_admin_pendencies(boolean) from public;
grant execute on function public.sync_and_list_admin_pendencies(boolean) to authenticated, service_role;

revoke all on function public.sync_overdue_appointments() from public;
revoke all on function public.sync_overdue_appointments() from anon, authenticated;
grant execute on function public.sync_overdue_appointments() to service_role;

revoke all on function public.auto_resolve_related_notifications(text, uuid, text, text) from public;
revoke all on function public.auto_resolve_related_notifications(text, uuid, text, text) from anon, authenticated;
grant execute on function public.auto_resolve_related_notifications(text, uuid, text, text) to service_role;

revoke all on function public.mq_slot_check(date, time without time zone, time without time zone, uuid, uuid) from public;
grant execute on function public.mq_slot_check(date, time without time zone, time without time zone, uuid, uuid) to authenticated, service_role;

revoke all on function public.admin_decide_renewal(uuid, text, date, time without time zone, text, text) from public;
grant execute on function public.admin_decide_renewal(uuid, text, date, time without time zone, text, text) to authenticated, service_role;

revoke all on function public.admin_decide_renewal_request(uuid, text, date, time without time zone, text, text) from public;
grant execute on function public.admin_decide_renewal_request(uuid, text, date, time without time zone, text, text) to authenticated, service_role;

revoke all on function public.cancel_appointment_with_deadline_check(uuid, uuid, text) from public;
grant execute on function public.cancel_appointment_with_deadline_check(uuid, uuid, text) to authenticated, service_role;

revoke all on function public.client_cancel_appointment(uuid, text) from public;
grant execute on function public.client_cancel_appointment(uuid, text) to authenticated, service_role;

revoke all on function public.request_suspended_renewal(uuid, text) from public;
grant execute on function public.request_suspended_renewal(uuid, text) to authenticated, service_role;

revoke all on function public.client_request_renewal(uuid, text) from public;
grant execute on function public.client_request_renewal(uuid, text) to authenticated, service_role;

revoke all on function public.client_reschedule_appointment(uuid, date, time without time zone, text) from public;
grant execute on function public.client_reschedule_appointment(uuid, date, time without time zone, text) to authenticated, service_role;

revoke all on function public.trg_auto_resolve_pendency_notifications() from public;

-- Backfill operacional idempotente das suspensas já vencidas no banco real.
select public.sync_overdue_appointments() as synced_overdue_appointments;

notify pgrst, 'reload schema';








