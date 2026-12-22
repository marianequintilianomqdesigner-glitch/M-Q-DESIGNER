-- ============================================================================
-- M-Q DESIGNER — Pendencias apos horario final do servico, Robo avancado
-- e otimizacao de performance (boot, RLS, indices)
-- Data: 2026-12-22
-- Regras absolutas preservadas:
--   * Somente completed e cancelamentos explicitos vao para Arquivos.
--   * Pendencia do cliente NUNCA expoe pagamento, valor ou caixa.
--   * SQL 100% idempotente. Assinaturas existentes preservadas.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- A1) Helper puro: timestamp exato de termino do atendimento no fuso do estudio
--     end_time real prevalece; senao start_time + duration_minutes.
-- ----------------------------------------------------------------------------
create or replace function public.get_appointment_end_timestamp_local(
  p_appointment_date date,
  p_start_time time,
  p_end_time time,
  p_duration_minutes integer,
  p_timezone text default 'America/Porto_Velho'
)
returns timestamptz
language sql
stable
as $$
  select case
    when p_appointment_date is null then null
    when p_end_time is not null then
      (p_appointment_date + p_end_time)
        at time zone coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'America/Porto_Velho')
    when p_start_time is not null then
      ((p_appointment_date + p_start_time)
        + make_interval(mins => coalesce(p_duration_minutes, 60)))
        at time zone coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'America/Porto_Velho')
    else null
  end;
$$;

comment on function public.get_appointment_end_timestamp_local(date, time, time, integer, text) is
  'service_end_at exato: appointment_date + end_time real (ou start_time + duration_minutes) interpretado no fuso do estudio.';

-- ----------------------------------------------------------------------------
-- A2) Politicas dinamicas do estudio (contrato identico ao desenhado na
--     migration de prazos dinamicos; leitura unica de business_settings)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- B0) CHECK de bot_flow: estende a lista viva (36) com os fluxos novos do
--     catalogo central do Robo. Sem isto, inserts com fluxo novo violam o
--     CHECK e o enqueue silencioso perde o aviso.
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'gmail_push_bot_queue_bot_flow_check'
       and pg_get_constraintdef(oid) ilike '%admin_pendency_after_service_end%'
  ) then
    alter table public.gmail_push_bot_queue
      drop constraint if exists gmail_push_bot_queue_bot_flow_check;
    alter table public.gmail_push_bot_queue
      add constraint gmail_push_bot_queue_bot_flow_check
      check (bot_flow in (
        'first_login_code', 'admin_login_code', 'password_reset_code',
        'booking_confirmed', 'booking_reminder', 'booking_cancelled',
        'booking_rescheduled', 'booking_suspended_late', 'booking_deadline_cancelled',
        'booking_missed_deadline', 'appointment_reminder', 'renewal_requested',
        'renewal_decided', 'client_reschedule_requested', 'pendency_alert',
        'payment_overdue_reminder', 'direct_message', 'payment_receipt',
        'booking_completed_deferred', 'maintenance_reminder', 'attendance_confirmation_24h',
        'waitlist_slot_opened', 'account_moderation', 'missed_deadline_queue_booked',
        'admin_manual_booking', 'client_reactivation', 'loyalty_point_earned',
        'loyalty_reward_unlocked', 'review_invitation', 'review_received',
        'inventory_low_stock', 'monthly_goal_reached', 'admin_invite_accepted',
        'account_anonymized', 'system_backup_success', 'system_backup_failure',
        'admin_pendency_after_service_end', 'client_pendency_suspended_within_deadline',
        'client_pendency_deadline_expired', 'client_pendency_deleted_by_client',
        'pendency_resolved_by_admin', 'suspended_reschedule_confirmed',
        'suspended_cancel_confirmed', 'client_signup_welcome',
        'pre_registered_client_created', 'pre_registered_converted',
        'account_blocked_temporary', 'account_blocked_indefinite',
        'account_unblocked', 'account_banned', 'admin_invite_created',
        'admin_invite_revoked'
      ));
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- B1) Fila do Robo: colunas de deduplicacao nomeada, papel alvo, canais,
--     proxima tentativa e encerramento. Indices idempotentes.
-- ----------------------------------------------------------------------------
alter table public.gmail_push_bot_queue
  add column if not exists deduplication_key text,
  add column if not exists target_role text,
  add column if not exists channel_push_status text,
  add column if not exists channel_email_status text,
  add column if not exists next_retry_at timestamptz;

update public.gmail_push_bot_queue
   set deduplication_key = dedupe_key
 where deduplication_key is null
   and dedupe_key is not null;

update public.gmail_push_bot_queue
   set next_retry_at = next_attempt_at
 where next_retry_at is null
   and next_attempt_at is not null;

create index if not exists idx_gmail_push_bot_queue_ready
  on public.gmail_push_bot_queue (status, next_attempt_at, created_at asc)
  where status in ('queued', 'processing');

create unique index if not exists idx_gmail_push_bot_queue_deduplication_active
  on public.gmail_push_bot_queue (deduplication_key)
  where deduplication_key is not null
    and status in ('queued', 'processing', 'sent');

-- ----------------------------------------------------------------------------
-- B2) Enfileiramento seguro do Robo: nunca trava nem atrasa salvamentos.
--     Deduplicacao atomica por dedupe_key/deduplication_key.
-- ----------------------------------------------------------------------------
create or replace function public.enqueue_bot_notification(
  p_bot_flow text,
  p_target_scope text,
  p_recipient_user_id uuid,
  p_recipient_email text,
  p_recipient_name text,
  p_subject text,
  p_email_body_text text,
  p_push_title text,
  p_push_body text,
  p_push_category text,
  p_action_url text,
  p_payload jsonb,
  p_dedupe_key text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, push_title, push_body, push_category, action_url,
    payload, dedupe_key, deduplication_key, target_role,
    channel_push_status, channel_email_status, next_retry_at, next_attempt_at
  ) values (
    p_bot_flow,
    coalesce(nullif(btrim(coalesce(p_target_scope, '')), ''), 'client_user'),
    p_recipient_user_id,
    nullif(lower(btrim(coalesce(p_recipient_email, ''))), ''),
    nullif(btrim(coalesce(p_recipient_name, '')), ''),
    nullif(btrim(coalesce(p_subject, '')), ''),
    coalesce(p_email_body_text, ''),
    nullif(btrim(coalesce(p_push_title, '')), ''),
    coalesce(p_push_body, ''),
    coalesce(nullif(btrim(coalesce(p_push_category, '')), ''), 'general'),
    nullif(btrim(coalesce(p_action_url, '')), ''),
    coalesce(p_payload, '{}'::jsonb),
    nullif(btrim(coalesce(p_dedupe_key, '')), ''),
    nullif(btrim(coalesce(p_dedupe_key, '')), ''),
    case
      when p_target_scope = 'admin_only' then 'admin'
      when p_target_scope = 'client_user' then 'client'
      else null
    end,
    'queued',
    'queued',
    now(),
    now()
  )
  on conflict (dedupe_key)
    where dedupe_key is not null
      and status in ('queued', 'processing', 'sent')
  do nothing
  returning id into v_id;

  return v_id;
exception when others then
  return null;
end;
$function$;

-- ----------------------------------------------------------------------------
-- B3) Acao de resolucao registrada na pendencia (exclusao pelo cliente etc.)
-- ----------------------------------------------------------------------------
alter table public.admin_pendencies
  add column if not exists resolution_action text;

-- Nova categoria de snapshot exigida pela exclusao de pendencia expirada
do $$
begin
  if exists (
       select 1
         from pg_constraint
        where conname = 'system_archives_archive_category_check'
     )
     and not exists (
       select 1
         from pg_constraint
        where conname = 'system_archives_archive_category_check'
          and pg_get_constraintdef(oid) ilike '%expired_pendency_deleted_by_client%'
     ) then
    alter table public.system_archives
      drop constraint system_archives_archive_category_check;
    alter table public.system_archives
      add constraint system_archives_archive_category_check
      check (archive_category in (
        'appointment_completed', 'appointment_cancelled', 'appointment_deleted',
        'deleted_appointment', 'completed_appointment', 'cancelled_appointment',
        'client_account_deleted', 'payment_record', 'system_record',
        'deleted_pre_registered_client', 'deleted_pre_registered_appointment',
        'banned_client_history', 'banned_client_appointment',
        'converted_pre_registered_client', 'deleted_history_by_admin',
        'admin_invites', 'expired_pendency_deleted_by_client'
      ));
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- A3) Sync do Admin por HORARIO FINAL do servico (patch cirurgico, idempotente)
--     * Suspensao automatica de cadastrado confirmado apos o termino real.
--     * Pendencia para TODOS os nao finalizados apos o termino (inclui
--       suspensos pelo atraso, reagendados aguardando decisao etc.).
--     * Aviso ao cliente dentro/fora do prazo dinamico, sem dados de pagamento.
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'sync_and_list_admin_pendencies';

  if v_def is null then
    raise exception 'sync_and_list_admin_pendencies nao encontrada';
  end if;

  -- A3.0 variavel de horas do prazo dinamico
  if position('v_hours integer:=24;' in v_def) > 0 then
    null; -- ja aplicado
  elsif position('v_has_queued boolean:=false;' in v_def) > 0 then
    v_def := replace(v_def,
      'v_has_queued boolean:=false;',
      'v_has_queued boolean:=false; v_hours integer:=24;');
  else
    raise exception 'Fragmento A3.0 nao encontrado em sync_and_list_admin_pendencies';
  end if;

  -- A3.1 bloco novo antes da criacao da pendencia de atendimento passado
  if position('MQ_PEND_SUSP_BY_END' in v_def) = 0 then
    v_def := replace(v_def,
      $frag$  insert into public.admin_pendencies (pendency_type,appointment_id,client_id,pre_client_id,title,description,amount_due,due_date,metadata)
  select 'unresolved_past_appointment'$frag$,
      $frag$  -- MQ_PEND_SUSP_BY_END: fuso real, prazo dinamico, suspensao por termino e aviso ao cliente
  select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho') into v_tz from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');
  select coalesce(bs.cancellation_limit_hours, 24) into v_hours from public.business_settings bs order by bs.updated_at desc limit 1;
  v_hours := coalesce(v_hours, 24);

  update public.appointments a
     set status = 'suspended',
         suspended_at = coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
   where a.deleted_at is null
     and a.history_deleted_at is null
     and a.client_id is not null
     and a.status = 'confirmed'
     and ((a.appointment_date + a.end_time) at time zone v_tz) < now();

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (bot_flow,target_scope,recipient_user_id,recipient_email,recipient_name,subject,email_body_text,push_title,push_body,push_category,action_url,payload,dedupe_key,deduplication_key,target_role,channel_push_status,channel_email_status,next_retry_at)
    select case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)
                then 'client_pendency_suspended_within_deadline'
                else 'client_pendency_deadline_expired' end,
           'client_user', a.client_id, nullif(lower(btrim(coalesce(pr.email, ''))), ''), coalesce(nullif(btrim(pr.full_name), ''), 'Cliente'),
           case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)
                then 'Atendimento suspenso apos o horario marcado'
                else 'Prazo encerrado para este atendimento' end,
           case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)
                then coalesce(nullif(btrim(pr.full_name), ''), 'Cliente') || ' • ' || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Atendimento') || ' de ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI') || ' ate ' || to_char(a.end_time, 'HH24:MI') || ' — voce pode reagendar ou cancelar dentro do prazo de ' || v_hours || ' hora(s) contado do encerramento do atendimento.'
                else coalesce(nullif(btrim(pr.full_name), ''), 'Cliente') || ' • ' || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Atendimento') || ' de ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI') || ' ate ' || to_char(a.end_time, 'HH24:MI') || ' — o prazo de ' || v_hours || ' hora(s) foi encerrado. Exclua esta pendencia no seu portal e solicite um novo agendamento.' end,
           case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)
                then 'Atendimento suspenso apos o horario marcado'
                else 'Prazo encerrado para este atendimento' end,
           left(case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)
                then 'Voce pode reagendar ou cancelar em ate ' || v_hours || ' hora(s) do encerramento.'
                else 'Prazo encerrado. Exclua a pendencia e solicite um novo agendamento.' end, 300),
           'reminders', '/cliente/pendencias',
           jsonb_build_object('appointment_id', a.id, 'booking_code', a.booking_code, 'service_name', coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Atendimento'), 'appointment_date', a.appointment_date, 'start_time', a.start_time, 'end_time', a.end_time, 'deadline_hours', v_hours, 'is_deadline_expired', now() > coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours)),
           'client_pend:' || a.id || ':' || case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours) then 'within' else 'expired' end,
           'client_pend:' || a.id || ':' || case when now() <= coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz) + make_interval(hours => v_hours) then 'within' else 'expired' end,
           'client', 'queued', 'queued', now()
      from public.appointments a
      join public.profiles pr on pr.id = a.client_id
     where a.deleted_at is null
       and a.history_deleted_at is null
       and a.client_id is not null
       and a.status = 'suspended'
       and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued','processing','sent') do nothing;
  end if;

  insert into public.admin_pendencies (pendency_type,appointment_id,client_id,pre_client_id,title,description,amount_due,due_date,metadata)
  select 'unresolved_past_appointment'$frag$);
  end if;

  -- A3.2 criacao da pendencia: todos os nao finalizados apos o termino
  if position($frag$where a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now() on conflict do nothing;$frag$ in v_def) > 0 then
    v_def := replace(v_def,
      $frag$where a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now() on conflict do nothing;$frag$,
      $frag$where a.deleted_at is null and a.history_deleted_at is null and not public.is_appointment_finalized_for_archive(a.status) and ((a.appointment_date+a.end_time) at time zone v_tz)<now() on conflict do nothing;$frag$);
  elsif position('not public.is_appointment_finalized_for_archive(a.status) and ((a.appointment_date+a.end_time) at time zone v_tz)<now() on conflict do nothing' in v_def) = 0 then
    raise exception 'Fragmento A3.2 nao encontrado em sync_and_list_admin_pendencies';
  end if;

  -- A3.3 robo do admin: fluxo novo e mesma ampliacao de escopo
  if position('admin_pendency_after_service_end' in v_def) = 0 then
    v_def := replace(v_def,
      $frag$select 'pendency_alert','admin_only',null,null,'Administracao','Pendencia: atendimento passado sem baixa'$frag$,
      $frag$select 'admin_pendency_after_service_end','admin_only',null,null,'Administracao','Pendencia: atendimento encerrado sem baixa'$frag$);
  end if;

  if position($frag$where a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now()
    on conflict (dedupe_key)$frag$ in v_def) > 0 then
    v_def := replace(v_def,
      $frag$where a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now()
    on conflict (dedupe_key)$frag$,
      $frag$where a.deleted_at is null and a.history_deleted_at is null and not public.is_appointment_finalized_for_archive(a.status) and ((a.appointment_date+a.end_time) at time zone v_tz)<now()
    on conflict (dedupe_key)$frag$);
  elsif position('admin_pendency_after_service_end' in v_def) = 0 then
    raise exception 'Fragmento A3.3 nao encontrado em sync_and_list_admin_pendencies';
  end if;

  -- A3.4 auto-resolucao: mantem a pendencia enquanto nao finalizado apos o termino
  if position($frag$and a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now());$frag$ in v_def) > 0 then
    v_def := replace(v_def,
      $frag$and a.deleted_at is null and a.status='confirmed' and ((a.appointment_date+a.end_time) at time zone v_tz)<now());$frag$,
      $frag$and a.deleted_at is null and a.history_deleted_at is null and not public.is_appointment_finalized_for_archive(a.status) and ((a.appointment_date+a.end_time) at time zone v_tz)<now());$frag$);
  elsif position($frag$not public.is_appointment_finalized_for_archive(a.status) and ((a.appointment_date+a.end_time) at time zone v_tz)<now());$frag$ in v_def) = 0 then
    raise exception 'Fragmento A3.4 nao encontrado em sync_and_list_admin_pendencies';
  end if;

  execute v_def;
end $$;

-- ----------------------------------------------------------------------------
-- A4) Cliente: listar pendencias do portal (ZERO dados de pagamento/caixa)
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
  v_count integer := 0;
  v_row record;
begin
  if v_uid is null then
    raise exception 'Sessao expirada. Faca login novamente.' using errcode = '42501';
  end if;

  v_policies := public.get_studio_schedule_policies();
  v_hours := coalesce((v_policies ->> 'cancellation_limit_hours')::integer, 24);
  v_tz := coalesce(nullif(btrim(v_policies ->> 'timezone'), ''), 'America/Porto_Velho');

  -- Sincronizacao rapida somente dos agendamentos do proprio cliente
  update public.appointments a
     set status = 'suspended',
         suspended_at = coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
   where a.client_id = v_uid
     and a.deleted_at is null
     and a.history_deleted_at is null
     and a.status = 'confirmed'
     and public.get_appointment_end_timestamp_local(a.appointment_date, a.start_time, a.end_time, a.duration_minutes, v_tz) < now();

  -- Pendencia espelho no Admin, se ainda nao existir (nunca trava o portal)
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

  select coalesce(jsonb_agg(to_jsonb(x) order by x.appointment_date, x.start_time), '[]'::jsonb),
         count(*)
    into v_items, v_count
    from (
      select
        base.appointment_id,
        base.service_id,
        base.service_name,
        base.appointment_date,
        base.start_time,
        base.end_time,
        base.period,
        base.status,
        base.suspended_at,
        base.deadline_hours,
        base.deadline_at,
        base.is_deadline_expired,
        base.remaining_seconds,
        case when base.is_deadline_expired then '["delete"]'::jsonb
             else '["reschedule", "cancel"]'::jsonb end as allowed_actions,
        case when base.is_deadline_expired
             then 'Prazo de ' || base.deadline_hours || ' hora(s) encerrado. Exclua esta pendencia e solicite um novo agendamento.'
             else 'Agendamento suspenso apos o horario marcado. Voce pode reagendar ou cancelar dentro do prazo de ' || base.deadline_hours || ' hora(s).' end as status_message,
        base.has_pending_reschedule_request
      from (
        select
          a.id as appointment_id,
          a.service_id,
          coalesce(nullif(btrim(a.service_snapshot_name), ''), nullif(a.service_name, ''), 'Atendimento') as service_name,
          a.appointment_date,
          to_char(a.start_time, 'HH24:MI') as start_time,
          to_char(a.end_time, 'HH24:MI') as end_time,
          a.period,
          a.status,
          a.suspended_at,
          v_hours as deadline_hours,
          (coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
            + make_interval(hours => v_hours)) as deadline_at,
          (now() > coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
            + make_interval(hours => v_hours)) as is_deadline_expired,
          greatest(0, extract(epoch from (
            coalesce(a.suspended_at, (a.appointment_date + a.end_time) at time zone v_tz)
            + make_interval(hours => v_hours) - now()))::integer) as remaining_seconds,
          coalesce(a.attendance_status = 'reschedule_requested', false) as has_pending_reschedule_request
        from public.appointments a
        where a.client_id = v_uid
          and a.deleted_at is null
          and a.history_deleted_at is null
          and not public.is_appointment_finalized_for_archive(a.status)
          and (a.status = 'suspended' or a.attendance_status = 'reschedule_requested')
      ) base
    ) x;

  return jsonb_build_object(
    'items', v_items,
    'open_count', v_count,
    'deadline_hours', v_hours,
    'server_time', now()
  );
end;
$function$;

comment on function public.client_list_pendencies_fast() is
  'Portal do cliente: pendencias apos horario final, com prazo dinamico do estudio. Nunca retorna valores, pagamentos ou dados de caixa.';

-- ----------------------------------------------------------------------------
-- A5) Cliente: excluir pendencia expirada (apos o prazo dinamico)
-- ----------------------------------------------------------------------------
create or replace function public.client_delete_expired_pendency(p_appointment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_policies jsonb;
  v_hours integer := 24;
  v_tz text := 'America/Porto_Velho';
  v_service_end timestamptz;
  v_deadline timestamptz;
  v_client_name text;
  v_service_name text;
begin
  if v_uid is null then
    raise exception 'Sessao expirada. Faca login novamente.' using errcode = '42501';
  end if;

  select *
    into v_appt
    from public.appointments a
   where a.id = p_appointment_id
     and a.client_id = v_uid
     and a.history_deleted_at is null
   for update;

  if not found then
    return jsonb_build_object(
      'deleted', false, 'code', 'not_found',
      'message', 'Agendamento nao encontrado.'
    );
  end if;

  v_policies := public.get_studio_schedule_policies();
  v_hours := coalesce((v_policies ->> 'cancellation_limit_hours')::integer, 24);
  v_tz := coalesce(nullif(btrim(v_policies ->> 'timezone'), ''), 'America/Porto_Velho');

  v_service_end := public.get_appointment_end_timestamp_local(
    v_appt.appointment_date, v_appt.start_time, v_appt.end_time, v_appt.duration_minutes, v_tz);
  v_deadline := coalesce(v_appt.suspended_at, v_service_end) + make_interval(hours => v_hours);

  if v_appt.status <> 'suspended' and not (v_service_end < now()) then
    return jsonb_build_object(
      'deleted', false, 'code', 'not_pendency',
      'message', 'Este agendamento nao esta em pendencia no momento.'
    );
  end if;

  if now() <= v_deadline then
    return jsonb_build_object(
      'deleted', false, 'code', 'within_deadline',
      'message', 'Voce ainda esta dentro do prazo. Use Reagendar ou Cancelar.',
      'deadline_at', v_deadline
    );
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), 'Cliente')
    into v_client_name
    from public.profiles p
   where p.id = v_uid;
  v_service_name := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento');

  -- Snapshot escrito em Arquivos (categoria propria, sem apagar historico)
  insert into public.system_archives (
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, amount_snapshot, reference_date, payload, archived_by
  ) values (
    'expired_pendency_deleted_by_client',
    'appointments',
    v_appt.id,
    v_uid,
    coalesce(v_client_name, 'Cliente'),
    false,
    'Pendencia Expirada Excluida — ' || v_service_name,
    'Codigo ' || coalesce(v_appt.booking_code, substr(v_appt.id::text, 1, 8))
      || ' • ' || coalesce(to_char(v_appt.appointment_date, 'DD/MM/YYYY'), 'Sem data')
      || ' as ' || coalesce(to_char(v_appt.start_time, 'HH24:MI'), '--:--'),
    v_appt.status,
    'Cliente excluiu pendencia apos o prazo de ' || v_hours || ' hora(s) encerrado',
    v_appt.price_snapshot,
    coalesce(v_service_end, now()),
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'appointment_date', v_appt.appointment_date,
      'start_time', v_appt.start_time,
      'end_time', v_appt.end_time,
      'service_name', v_service_name,
      'deadline_hours', v_hours,
      'deadline_at', v_deadline,
      'service_end_at', v_service_end
    ),
    v_uid
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_uid,
    'client_delete_expired_pendency',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'deadline_hours', v_hours,
      'deadline_at', v_deadline
    )
  );

  -- Encerra pendencias vinculadas no Admin
  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_uid,
         resolution_action = 'deleted_by_client_after_deadline',
         updated_at = now()
   where appointment_id = v_appt.id
     and status = 'open';

  -- Desvincula a pendencia ja encerrada para o DELETE nao cascata-la
  update public.admin_pendencies
     set appointment_id = null
   where appointment_id = v_appt.id;

  -- Auto-resolve notificacoes abertas (nunca trava a exclusao)
  begin
    perform public.auto_resolve_related_notifications(
      'appointment', v_appt.id, null, 'Pendencia expirada excluida pela cliente');
  exception when others then
    null;
  end;

  -- Remove apenas dependencias pendentes nao pagas; receita paga real fica intacta
  delete from public.appointment_renewal_requests
   where appointment_id = v_appt.id
     and status = 'pending';

  delete from public.payments
   where appointment_id = v_appt.id
     and status in ('pending', 'unpaid')
     and coalesce(amount_paid, 0) = 0;

  delete from public.appointment_status_history
   where appointment_id = v_appt.id;

  begin
    delete from public.appointments
     where id = v_appt.id;
  exception when foreign_key_violation then
    update public.appointments
       set deleted_at = now(),
           cancellation_reason = 'Pendencia expirada excluida pela cliente'
     where id = v_appt.id;
  end;

  -- Avisa o Admin pelo Robo (assincrono, deduplicado, nunca trava a resposta)
  begin
    perform public.enqueue_bot_notification(
      'client_pendency_deleted_by_client',
      'admin_only',
      null,
      null,
      'Administracao',
      'Pendencia expirada excluida pela cliente',
      (v_client_name) || ' excluiu o atendimento ' || coalesce(v_appt.booking_code, '') || ' apos o prazo encerrado. A pendencia foi encerrada.',
      'Pendencia expirada excluida',
      left((v_client_name) || ' excluiu uma pendencia expirada.', 300),
      'reminders',
      '/admin/pendencias',
      jsonb_build_object('appointment_id', v_appt.id, 'booking_code', v_appt.booking_code, 'pendency_type', 'unresolved_past_appointment'),
      'client_pend_deleted:' || v_appt.id::text
    );
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'deleted', true,
    'appointment_id', p_appointment_id,
    'message', 'Pendencia excluida com sucesso. Voce ja pode solicitar um novo agendamento.'
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- A6) Cancelamento e reagendamento da cliente aceitam suspenso DENTRO do prazo
--     dinamico e bloqueiam apos o prazo (orientando Excluir).
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  -- Cancelamento com checagem de prazo
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'cancel_appointment_with_deadline_check';

  if v_def is null then
    raise exception 'cancel_appointment_with_deadline_check nao encontrada';
  end if;

  if position('deadline_expired' in v_def) = 0 then
    v_old := $frag$  if v_appt.status not in ('pending', 'confirmed') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Somente reservas pendentes ou confirmadas podem ser canceladas.',
      'status', v_appt.status
    );
  end if;

  select coalesce(cancellation_limit_hours, 24)
  into v_limit
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_limit := coalesce(v_limit, 24);
  v_scheduled := (v_appt.appointment_date + v_appt.start_time) at time zone 'America/Sao_Paulo';$frag$;

    v_new := $frag$  if v_appt.status not in ('pending', 'confirmed', 'suspended') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Somente reservas pendentes, confirmadas ou suspensas dentro do prazo podem ser canceladas.',
      'status', v_appt.status
    );
  end if;

  select coalesce(cancellation_limit_hours, 24)
  into v_limit
  from public.business_settings
  order by updated_at desc
  limit 1;

  v_limit := coalesce(v_limit, 24);
  v_scheduled := (v_appt.appointment_date + v_appt.start_time) at time zone 'America/Sao_Paulo';

  if v_appt.status = 'suspended'
     and now() > coalesce(v_appt.suspended_at, (v_appt.appointment_date + v_appt.end_time) at time zone 'America/Porto_Velho') + make_interval(hours => v_limit) then
    return jsonb_build_object(
      'ok', false, 'code', 'deadline_expired',
      'message', 'Prazo encerrado. Exclua esta pendencia e solicite um novo agendamento.',
      'status', v_appt.status
    );
  end if;$frag$;

    if position(v_old in v_def) = 0 then
      raise exception 'Fragmento A6.1 nao encontrado em cancel_appointment_with_deadline_check';
    end if;
    v_def := replace(v_def, v_old, v_new);
    execute v_def;
  end if;

  -- Reagendamento pela cliente
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'client_reschedule_appointment';

  if v_def is null then
    raise exception 'client_reschedule_appointment nao encontrada';
  end if;

  if position('deadline_expired' in v_def) = 0 then
    v_old := $frag$if v_appt.status<>'confirmed' then return jsonb_build_object('ok',false,'code','invalid_status','message','Somente agendamentos confirmados podem ser reagendados pela cliente.','status',v_appt.status); end if;$frag$;
    v_new := $frag$if v_appt.status not in ('confirmed','suspended') then return jsonb_build_object('ok',false,'code','invalid_status','message','Somente agendamentos confirmados ou suspensos dentro do prazo podem ser reagendados pela cliente.','status',v_appt.status); end if;
  if v_appt.status='suspended' and now() > coalesce(v_appt.suspended_at,(v_appt.appointment_date+v_appt.end_time) at time zone 'America/Porto_Velho') + make_interval(hours=>coalesce((select bs.cancellation_limit_hours from public.business_settings bs order by bs.updated_at desc limit 1),24)) then return jsonb_build_object('ok',false,'code','deadline_expired','message','Prazo encerrado. Exclua esta pendencia e solicite um novo agendamento.','status',v_appt.status); end if;$frag$;

    if position(v_old in v_def) = 0 then
      raise exception 'Fragmento A6.2 nao encontrado em client_reschedule_appointment';
    end if;
    v_def := replace(v_def, v_old, v_new);
    execute v_def;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- C1) Autorizacao rapida: uma leitura de auth.uid() por chamada
-- ----------------------------------------------------------------------------
create or replace function public.is_admin_or_owner()
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return false;
  end if;
  return exists (
    select 1
      from public.profiles p
     where p.id = v_uid
       and p.role in ('owner', 'admin')
       and coalesce(p.is_active, true) = true
  );
end;
$function$;

create or replace function public.admin_has_permission(p_module text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.profiles%rowtype;
begin
  if v_uid is null then
    return false;
  end if;

  select *
    into v_profile
    from public.profiles p
   where p.id = v_uid
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found then
    return false;
  end if;

  if v_profile.role = 'owner' then
    return true;
  end if;

  if v_profile.role <> 'admin' then
    return false;
  end if;

  if coalesce(v_profile.admin_access_level, 'full') = 'full' then
    return true;
  end if;

  if v_profile.admin_access_level = 'custom' then
    return coalesce((v_profile.admin_permissions ->> p_module) = 'true', false);
  end if;

  return false;
end;
$function$;

-- ----------------------------------------------------------------------------
-- C2) RLS rapida: envolve chamadas de autorizacao em SELECT (initPlan,
--     avaliadas uma unica vez por consulta) mantendo as mesmas regras.
-- ----------------------------------------------------------------------------
do $$
declare
  r record;
  v_qual text;
  v_check text;
  v_using text := '';
  v_withcheck text := '';
  v_roles text;
  v_expr text;
  v_before text;
begin
  for r in
    select p.schemaname, p.tablename, p.policyname, p.permissive, p.roles, p.cmd, p.qual, p.with_check
      from pg_policies p
     where p.schemaname = 'public'
       and p.tablename in (
         'profiles', 'appointments', 'admin_pendencies', 'services',
         'payments', 'cash_transactions', 'pre_registered_clients',
         'reviews', 'gmail_push_bot_queue', 'push_subscriptions',
         'notification_events', 'notification_user_states'
       )
  loop
    v_before := coalesce(r.qual, '') || '|' || coalesce(r.with_check, '');
    v_qual := r.qual;
    v_check := r.with_check;

    if v_qual is not null then
      v_expr := v_qual;
      v_expr := regexp_replace(v_expr, '\(\s*SELECT\s+auth\.uid\(\)\s+AS\s+uid\s*\)', '@@UID@@', 'g');
      v_expr := replace(v_expr, 'is_admin_or_owner()', '(SELECT public.is_admin_or_owner())');
      v_expr := replace(v_expr, 'is_owner_or_admin()', '(SELECT public.is_owner_or_admin())');
      v_expr := regexp_replace(v_expr, 'auth\.uid\(\)', '(SELECT auth.uid())', 'g');
      v_expr := replace(v_expr, '@@UID@@', '(SELECT auth.uid() AS uid)');
      v_qual := v_expr;
    end if;

    if v_check is not null then
      v_expr := v_check;
      v_expr := regexp_replace(v_expr, '\(\s*SELECT\s+auth\.uid\(\)\s+AS\s+uid\s*\)', '@@UID@@', 'g');
      v_expr := replace(v_expr, 'is_admin_or_owner()', '(SELECT public.is_admin_or_owner())');
      v_expr := replace(v_expr, 'is_owner_or_admin()', '(SELECT public.is_owner_or_admin())');
      v_expr := regexp_replace(v_expr, 'auth\.uid\(\)', '(SELECT auth.uid())', 'g');
      v_expr := replace(v_expr, '@@UID@@', '(SELECT auth.uid() AS uid)');
      v_check := v_expr;
    end if;

    if v_qual is distinct from r.qual or v_check is distinct from r.with_check then
      v_using := '';
      v_withcheck := '';

      if r.cmd in ('SELECT', 'UPDATE', 'DELETE', 'ALL') and v_qual is not null then
        v_using := format(' using (%s)', v_qual);
      end if;

      if r.cmd in ('INSERT', 'UPDATE', 'ALL') and v_check is not null then
        v_withcheck := format(' with check (%s)', v_check);
      end if;

      select string_agg(quote_ident(role_name), ', ')
        into v_roles
        from unnest(r.roles) as role_name;

      begin
        execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
        execute format(
          'create policy %I on %I.%I as %s for %s to %s%s%s',
          r.policyname, r.schemaname, r.tablename,
          lower(r.permissive), lower(r.cmd), coalesce(v_roles, 'public'),
          v_using, v_withcheck
        );
      exception when others then
        raise notice 'RLS nao otimizada: %.% (%)', r.schemaname, r.tablename, r.policyname;
      end;
    end if;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- C3) Indices compostos faltantes (idempotentes)
-- ----------------------------------------------------------------------------
create index if not exists idx_appointments_status_date_hist
  on public.appointments (status, appointment_date)
  where history_deleted_at is null;

create index if not exists idx_payments_appointment_status
  on public.payments (appointment_id, status);

create index if not exists idx_reviews_client_created
  on public.reviews (client_id, created_at desc);

create index if not exists idx_cash_transactions_created_desc
  on public.cash_transactions (created_at desc);

-- ----------------------------------------------------------------------------
-- C4) Boot em 1 chamada: politicas do estudio e contador de pendencias
--     (patch cirurgico em get_fast_boot_context, assinatura preservada)
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'get_fast_boot_context';

  if v_def is null then
    raise exception 'get_fast_boot_context nao encontrada';
  end if;

  if position('v_pend_count' in v_def) > 0 then
    null; -- ja aplicado
  elsif position('v_unread integer := 0;' in v_def) > 0 then
    v_def := replace(v_def,
      'v_unread integer := 0;',
      'v_unread integer := 0; v_pend_count integer := 0; v_tz text := ''America/Porto_Velho''; v_policies jsonb := ''{}''::jsonb;');
  else
    raise exception 'Fragmento C4.1 nao encontrado em get_fast_boot_context';
  end if;

  if position('studio_policies' in v_def) = 0 then
    if position($frag$return jsonb_build_object('ok', true,$frag$ in v_def) = 0 then
      raise exception 'Fragmento C4.2 nao encontrado em get_fast_boot_context';
    end if;

    v_def := replace(v_def,
      $frag$return jsonb_build_object('ok', true,$frag$,
      $frag$select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho') into v_tz from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');
  begin
    v_policies := public.get_studio_schedule_policies();
  exception when others then
    v_policies := '{}'::jsonb;
  end;
  if v_is_staff then
    select count(*) into v_pend_count from public.admin_pendencies p where p.status = 'open';
  elsif v_actor is not null then
    select count(*) into v_pend_count from public.appointments a where a.client_id = v_actor and a.status = 'suspended' and a.deleted_at is null and a.history_deleted_at is null;
  end if;
  return jsonb_build_object('ok', true,$frag$);

    if position($frag$'unread_notifications_count', v_unread, 'timezone', 'America/Porto_Velho',$frag$ in v_def) = 0 then
      raise exception 'Fragmento C4.3 nao encontrado em get_fast_boot_context';
    end if;

    v_def := replace(v_def,
      $frag$'unread_notifications_count', v_unread, 'timezone', 'America/Porto_Velho',$frag$,
      $frag$'unread_notifications_count', v_unread, 'open_pendencies_count', v_pend_count, 'studio_policies', v_policies, 'timezone', v_tz,$frag$);
  end if;

  execute v_def;
end $$;

-- ----------------------------------------------------------------------------
-- C5) Robo: backoff exponencial no retry e estados por canal na fila
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'mark_gmail_push_bot_result';

  if v_def is null then
    raise exception 'mark_gmail_push_bot_result nao encontrada';
  end if;

  if position('(1 << v_row.attempts)' in v_def) > 0 then
    null; -- ja aplicado (backoff exponencial inteiro)
  elsif position('least(60, greatest(1, v_row.attempts * 2))' in v_def) > 0 then
    v_def := replace(v_def,
      'least(60, greatest(1, v_row.attempts * 2))',
      'least(60, greatest(1, (1 << v_row.attempts)))');
  else
    raise exception 'Fragmento C5.1 nao encontrado em mark_gmail_push_bot_result';
  end if;

  if position('channel_push_status' in v_def) = 0 then
    v_def := replace(v_def,
      $frag$update public.gmail_push_bot_queue set status = v_status, last_error = left(v_error, 500), processed_at = now()$frag$,
      $frag$update public.gmail_push_bot_queue set status = v_status, channel_push_status = case when v_status = 'sent' then 'sent' else 'failed' end, channel_email_status = case when v_status = 'sent' then 'sent' else 'failed' end, last_error = left(v_error, 500), processed_at = now()$frag$);
  end if;

  execute v_def;
end $$;

-- ----------------------------------------------------------------------------
-- C6) Estatisticas atualizadas para planos rapidos
-- ----------------------------------------------------------------------------
analyze public.appointments;
analyze public.admin_pendencies;
analyze public.profiles;
analyze public.payments;
analyze public.cash_transactions;
analyze public.gmail_push_bot_queue;
analyze public.reviews;
analyze public.pre_registered_clients;
analyze public.notification_events;
analyze public.services;

-- ----------------------------------------------------------------------------
-- D) Grants exatos e recarregamento do schema cache
-- ----------------------------------------------------------------------------
revoke all on function public.get_appointment_end_timestamp_local(date, time, time, integer, text) from public;
grant execute on function public.get_appointment_end_timestamp_local(date, time, time, integer, text) to authenticated, service_role;

revoke all on function public.get_studio_schedule_policies() from public;
grant execute on function public.get_studio_schedule_policies() to authenticated, service_role;

revoke all on function public.enqueue_bot_notification(text, text, uuid, text, text, text, text, text, text, text, text, jsonb, text) from public;
grant execute on function public.enqueue_bot_notification(text, text, uuid, text, text, text, text, text, text, text, text, jsonb, text) to service_role;

revoke all on function public.client_list_pendencies_fast() from public, anon;
grant execute on function public.client_list_pendencies_fast() to authenticated, service_role;

revoke all on function public.client_delete_expired_pendency(uuid) from public, anon;
grant execute on function public.client_delete_expired_pendency(uuid) to authenticated, service_role;

grant execute on function public.is_appointment_finalized_for_archive(text) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- E) Verificacao final (somente leitura)
-- ----------------------------------------------------------------------------
select
  (select count(*) from public.appointments a
    where a.status = 'confirmed'
      and a.client_id is not null
      and a.deleted_at is null
      and a.history_deleted_at is null
      and ((a.appointment_date + a.end_time) at time zone 'America/Porto_Velho') < now()) as registered_confirmed_past_end_pending_suspension,
  (select count(*) from public.appointments a
    where a.status = 'suspended'
      and a.deleted_at is null
      and a.history_deleted_at is null
      and ((a.appointment_date + a.end_time) at time zone 'America/Porto_Velho') < now()) as suspended_past_end_total,
  (select count(*) from public.admin_pendencies p where p.status = 'open') as open_pendencies_total;
