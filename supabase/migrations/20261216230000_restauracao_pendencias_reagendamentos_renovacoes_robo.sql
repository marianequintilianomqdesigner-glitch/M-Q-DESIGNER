-- ============================================================================
-- M&Q DESIGNER — Restauracao de Pendencias, Reagendamentos e Renovacoes
-- conectados ao Robo Gmail + Push PWA (gmail_push_bot_queue + push_subscriptions).
-- Idempotente. Nao apaga dados reais. Zero funcoes pagas.
-- ============================================================================

-- PARTE A.1 — FILA DO ROBO
alter table public.gmail_push_bot_queue
  add column if not exists dedupe_key text;

create unique index if not exists idx_gmail_push_bot_queue_dedupe_active
  on public.gmail_push_bot_queue (dedupe_key)
  where dedupe_key is not null and status in ('queued', 'processing', 'sent');

alter table public.gmail_push_bot_queue
  drop constraint if exists gmail_push_bot_queue_bot_flow_check;
alter table public.gmail_push_bot_queue
  add constraint gmail_push_bot_queue_bot_flow_check
  check (bot_flow in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled', 'booking_rescheduled',
    'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided',
    'client_reschedule_requested', 'pendency_alert',
    'payment_overdue_reminder', 'payment_receipt', 'booking_completed_deferred',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened',
    'direct_message', 'account_moderation'
  ));

drop function if exists public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb);

create or replace function public.enqueue_gmail_push_bot_event(
  p_bot_flow text,
  p_target_scope text default 'client_user',
  p_recipient_user_id uuid default null,
  p_recipient_email text default null,
  p_recipient_name text default null,
  p_subject text default null,
  p_email_body_text text default null,
  p_email_body_html text default null,
  p_push_title text default null,
  p_push_body text default null,
  p_push_category text default 'general',
  p_action_url text default null,
  p_payload jsonb default '{}'::jsonb,
  p_dedupe_key text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_flow text := lower(btrim(coalesce(p_bot_flow, '')));
  v_scope text := lower(btrim(coalesce(p_target_scope, 'client_user')));
  v_user uuid := p_recipient_user_id;
  v_email text := nullif(lower(btrim(coalesce(p_recipient_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_profile public.profiles%rowtype;
  v_settings public.bot_automation_settings%rowtype;
  v_dedupe text := nullif(btrim(coalesce(p_dedupe_key, '')), '');
  v_subject text;
  v_text text;
  v_push_title text;
  v_push_body text;
  v_id uuid;
  v_existing uuid;
begin
  if v_flow not in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled', 'booking_rescheduled',
    'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided',
    'client_reschedule_requested', 'pendency_alert',
    'payment_overdue_reminder', 'payment_receipt', 'booking_completed_deferred',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened',
    'direct_message', 'account_moderation'
  ) then
    return jsonb_build_object('ok', false, 'code', 'invalid_bot_flow', 'message', 'Fluxo do robo invalido.');
  end if;

  if v_scope not in ('client_user', 'admin_only', 'both') then
    return jsonb_build_object('ok', false, 'code', 'invalid_target_scope', 'message', 'Escopo de destino invalido.');
  end if;

  if v_actor is not null then
    if not public.is_admin_or_owner() then
      if v_scope <> 'client_user' or v_user is null or v_user <> v_actor then
        return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Sem permissao para enfileirar este evento.');
      end if;
    end if;
  end if;

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then
    insert into public.bot_automation_settings default values returning * into v_settings;
  end if;
  if coalesce(v_settings.bot_enabled, true) = false then
    return jsonb_build_object('ok', true, 'queued', false, 'skipped', true, 'code', 'bot_disabled', 'message', 'Automacao desativada nas configuracoes.');
  end if;

  if v_user is not null then
    select * into v_profile from public.profiles p where p.id = v_user;
    if found then
      v_email := coalesce(v_email, nullif(lower(btrim(coalesce(v_profile.email, ''))), ''));
      v_name := coalesce(v_name, nullif(btrim(coalesce(v_profile.full_name, '')), ''));
    end if;
  end if;

  v_subject := coalesce(nullif(btrim(coalesce(p_subject, '')), ''), 'Mariane Quintiliano - Nail Designer');
  v_text := coalesce(nullif(btrim(coalesce(p_email_body_text, '')), ''), 'Voce recebeu uma atualizacao na sua conta.');
  v_push_title := coalesce(nullif(btrim(coalesce(p_push_title, '')), ''), v_subject);
  v_push_body := coalesce(nullif(btrim(coalesce(p_push_body, '')), ''), left(v_text, 300));

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, email_body_html,
    push_title, push_body, push_category, action_url, payload, dedupe_key
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text, nullif(btrim(coalesce(p_email_body_html, '')), ''),
    v_push_title, v_push_body, lower(btrim(coalesce(p_push_category, 'general'))),
    nullif(btrim(coalesce(p_action_url, '')), ''), coalesce(p_payload, '{}'::jsonb), v_dedupe
  )
  on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent')
  do nothing
  returning id into v_id;

  if v_id is null and v_dedupe is not null then
    select q.id into v_existing
      from public.gmail_push_bot_queue q
     where q.dedupe_key = v_dedupe
       and q.status in ('queued', 'processing', 'sent')
     order by q.created_at desc
     limit 1;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'queued', false, 'deduplicated', true,
        'queue_id', v_existing, 'bot_flow', v_flow, 'target_scope', v_scope,
        'recipient_user_id', v_user, 'status', 'duplicate');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true, 'queued', true, 'queue_id', v_id, 'bot_flow', v_flow,
    'target_scope', v_scope, 'recipient_user_id', v_user, 'status', 'queued'
  );
end;
$function$;

revoke all on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text) from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text) to authenticated, service_role;

-- PARTE A.1 — SYNC DE ATRASO (fuso Porto Velho) + ALERTAS CLIENTE E ADMIN
create or replace function public.sync_overdue_appointments()
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tolerance integer;
  v_row record;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_client_name text;
  v_date_text text;
  v_time_text text;
  v_count integer := 0;
begin
  select coalesce(bs.late_tolerance_minutes, 15) into v_tolerance
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then
    insert into public.bot_automation_settings default values returning * into v_settings;
  end if;
  v_enabled := coalesce(v_settings.bot_enabled, true);

  for v_row in
    select a.id, a.booking_code, a.appointment_date, a.start_time, a.start_time,
           a.service_id, a.service_name, a.service_snapshot_name,
           a.client_id, a.pre_registered_client_id, pr.full_name
      from public.appointments a
      left join public.profiles pr on pr.id = a.client_id
     where a.deleted_at is null
       and a.status = 'confirmed'
       and (((a.appointment_date + a.start_time) at time zone 'America/Porto_Velho') + make_interval(mins => v_tolerance)) < now()
     for update of a skip locked
  loop
    perform set_config('mq.audit_reason', format('Suspenso automaticamente: tolerancia de %s minutos excedida', v_tolerance), true);
    update public.appointments set status = 'suspended', suspended_at = now() where id = v_row.id;

    insert into public.notification_events (recipient_role, event_type, title, message, category, metadata)
    values ('admin', 'appointment_suspended_late', 'Agendamento suspenso por atraso',
      format('A reserva %s de %s as %s foi suspensa por atraso acima da tolerancia.',
        coalesce(v_row.booking_code, v_row.id::text), to_char(v_row.appointment_date, 'DD/MM/YYYY'), to_char(v_row.start_time, 'HH24:MI')),
      'late_suspensions',
      jsonb_build_object('appointment_id', v_row.id, 'booking_code', v_row.booking_code,
        'client_id', v_row.client_id, 'pre_client_id', v_row.pre_registered_client_id,
        'late_tolerance_minutes', v_tolerance, 'suspended_at', now()));

    if v_enabled then
      v_date_text := to_char(v_row.appointment_date, 'DD/MM/YYYY');
      v_time_text := to_char(v_row.start_time, 'HH24:MI');
      v_client_name := coalesce(nullif(btrim(v_row.full_name), ''), 'Cliente');

      if v_row.client_id is not null and coalesce(v_settings.send_late_suspension_alerts, true) then
        insert into public.gmail_push_bot_queue (
          bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
          subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
        ) values (
          'booking_suspended_late', 'client_user', v_row.client_id,
          (select nullif(lower(btrim(p.email)), '') from public.profiles p where p.id = v_row.client_id),
          v_client_name,
          coalesce(v_settings.template_suspended_title, 'Agendamento suspenso por atraso'),
          replace(replace(replace(replace(coalesce(v_settings.template_suspended_body, ''),
            '{nome_cliente}', v_client_name),
            '{nome_servico}', coalesce(nullif(v_row.service_snapshot_name, ''), nullif(v_row.service_name, ''), 'Atendimento')),
            '{data}', v_date_text), '{horario}', v_time_text),
          coalesce(v_settings.template_suspended_title, 'Agendamento suspenso por atraso'),
          replace(replace(replace(replace(coalesce(v_settings.template_suspended_body, ''),
            '{nome_cliente}', v_client_name),
            '{nome_servico}', coalesce(nullif(v_row.service_snapshot_name, ''), nullif(v_row.service_name, ''), 'Atendimento')),
            '{data}', v_date_text), '{horario}', v_time_text),
          'late_suspensions', '/meus-agendamentos',
          jsonb_build_object('appointment_id', v_row.id, 'booking_code', v_row.booking_code, 'status', 'suspended'),
          'late_suspended:' || v_row.id || ':client_user'
        )
        on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
      end if;

      insert into public.gmail_push_bot_queue (
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
      ) values (
        'booking_suspended_late', 'admin_only', null, null, 'Administracao',
        'Agendamento suspenso por atraso',
        format('A reserva %s de %s as %s (%s) foi suspensa por atraso acima da tolerancia.',
          coalesce(v_row.booking_code, v_row.id::text), v_client_name, v_time_text, v_date_text),
        'Agendamento suspenso por atraso',
        format('%s • %s às %s foi suspenso por atraso.', v_client_name, v_date_text, v_time_text),
        'late_suspensions', '/admin/agenda',
        jsonb_build_object('appointment_id', v_row.id, 'booking_code', v_row.booking_code,
          'client_id', v_row.client_id, 'client_name', v_client_name, 'status', 'suspended'),
        'late_suspended:' || v_row.id || ':admin_only'
      )
      on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
    end if;

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;

-- PARTE A.2 — ESTRUTURA DE PENDENCIAS
alter table public.admin_pendencies
  add column if not exists renewal_request_id uuid;
alter table public.admin_pendencies
  add column if not exists metadata jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint c
     where c.conname = 'admin_pendencies_renewal_request_id_fkey'
       and c.conrelid = 'public.admin_pendencies'::regclass
  ) then
    alter table public.admin_pendencies
      add constraint admin_pendencies_renewal_request_id_fkey
      foreign key (renewal_request_id) references public.appointment_renewal_requests(id) on delete cascade;
  end if;
end $$;

alter table public.admin_pendencies
  drop constraint if exists admin_pendencies_pendency_type_check;
alter table public.admin_pendencies
  add constraint admin_pendencies_pendency_type_check
  check (pendency_type in (
    'service_closure', 'deferred_payment_due', 'partial_payment_due',
    'unresolved_past_appointment', 'overdue_deferred_payment', 'late_renewal_request',
    'client_reschedule_request', 'rescheduled_appointment_review'
  ));

alter table public.admin_pendencies
  drop constraint if exists admin_pendencies_status_check;
alter table public.admin_pendencies
  add constraint admin_pendencies_status_check
  check (status in ('open', 'resolved', 'dismissed'));

create unique index if not exists uq_open_pendency_type_appointment
  on public.admin_pendencies (pendency_type, appointment_id)
  where status = 'open' and appointment_id is not null;
create unique index if not exists uq_open_pendency_type_payment
  on public.admin_pendencies (pendency_type, payment_id)
  where status = 'open' and payment_id is not null;
create unique index if not exists uq_open_pendency_type_renewal
  on public.admin_pendencies (pendency_type, renewal_request_id)
  where status = 'open' and renewal_request_id is not null;
create index if not exists idx_admin_pendencies_open_created
  on public.admin_pendencies (status, created_at desc);

alter table public.admin_pendencies enable row level security;
drop policy if exists admin_pendencies_staff_select on public.admin_pendencies;
create policy admin_pendencies_staff_select on public.admin_pendencies
  for select to authenticated using (public.is_admin_or_owner());
drop policy if exists admin_pendencies_staff_insert on public.admin_pendencies;
create policy admin_pendencies_staff_insert on public.admin_pendencies
  for insert to authenticated with check (public.is_admin_or_owner());
drop policy if exists admin_pendencies_staff_update on public.admin_pendencies;
create policy admin_pendencies_staff_update on public.admin_pendencies
  for update to authenticated using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
drop policy if exists admin_pendencies_staff_delete on public.admin_pendencies;
create policy admin_pendencies_staff_delete on public.admin_pendencies
  for delete to authenticated using (public.is_admin_or_owner());

-- PARTE A.3 — COLUNAS DE REAGENDAMENTO
alter table public.appointments add column if not exists rescheduled_from_id uuid;
alter table public.appointments add column if not exists previous_appointment_date date;
alter table public.appointments add column if not exists previous_start_time time;
alter table public.appointments add column if not exists rescheduled_at timestamptz;
alter table public.appointments add column if not exists rescheduled_by_role text;
alter table public.appointments add column if not exists attendance_status text not null default 'pending';

-- RLS de appointment_renewal_requests (cliente le/cria os proprios; admin le/decide todos)
alter table public.appointment_renewal_requests enable row level security;
drop policy if exists appointment_renewal_requests_select_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_select_staff on public.appointment_renewal_requests
  for select to authenticated using (public.is_admin_or_owner());
drop policy if exists appointment_renewal_requests_update_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_update_staff on public.appointment_renewal_requests
  for update to authenticated using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
drop policy if exists appointment_renewal_requests_delete_staff on public.appointment_renewal_requests;
create policy appointment_renewal_requests_delete_staff on public.appointment_renewal_requests
  for delete to authenticated using (public.is_admin_or_owner());
drop policy if exists appointment_renewal_requests_select_own on public.appointment_renewal_requests;
create policy appointment_renewal_requests_select_own on public.appointment_renewal_requests
  for select to authenticated using (
    client_id = (select auth.uid())
    or exists (select 1 from public.appointments a where a.id = appointment_id and a.client_id = (select auth.uid()))
  );
drop policy if exists appointment_renewal_requests_insert_own on public.appointment_renewal_requests;
create policy appointment_renewal_requests_insert_own on public.appointment_renewal_requests
  for insert to authenticated with check (
    status = 'pending'
    and (
      client_id = (select auth.uid())
      or exists (select 1 from public.appointments a where a.id = appointment_id and a.client_id = (select auth.uid()))
    )
  );

-- PARTE A.2 — RPCs DE PENDENCIAS
create or replace function public.admin_snooze_pendencies_24h(p_pendency_ids uuid[] default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_count integer := 0;
  v_until timestamptz := now() + interval '24 hours';
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem adiar pendencias.');
  end if;

  update public.admin_pendencies
     set snoozed_until = v_until,
         snooze_count = snooze_count + 1,
         last_snoozed_by = auth.uid(),
         updated_at = now()
   where status = 'open'
     and (p_pendency_ids is null or id = any(p_pendency_ids))
     and (p_pendency_ids is not null or snoozed_until is null or snoozed_until <= now());
  get diagnostics v_count = row_count;

  return jsonb_build_object('ok', true, 'snoozed_count', v_count, 'snoozed_until', v_until);
end;
$function$;

create or replace function public.admin_dismiss_or_ack_pendency(p_pendency_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem encerrar pendencias.');
  end if;
  if p_pendency_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe a pendencia.');
  end if;

  update public.admin_pendencies
     set status = 'dismissed',
         resolved_at = now(),
         resolved_by = auth.uid(),
         updated_at = now()
   where id = p_pendency_id
     and status = 'open';
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Pendencia nao encontrada ou ja encerrada.');
  end if;
  return jsonb_build_object('ok', true, 'pendency_id', p_pendency_id, 'status', 'dismissed');
end;
$function$;

create or replace function public.admin_send_overdue_payment_reminder(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_pay public.payments%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_profile public.profiles%rowtype;
  v_client_name text;
  v_res jsonb;
  v_queued boolean := false;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem enviar cobrancas.');
  end if;
  if p_payment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o pagamento.');
  end if;

  select * into v_pay from public.payments p where p.id = p_payment_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Pagamento nao encontrado.');
  end if;

  if v_pay.client_id is not null then
    select * into v_profile from public.profiles p where p.id = v_pay.client_id;
    v_client_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');
    v_res := public.enqueue_gmail_push_bot_event(
      'payment_overdue_reminder', 'client_user', v_pay.client_id, null, v_client_name,
      'Pagamento pendente',
      format('Ola, %s! Seu pagamento de R$ %s esta vencido desde %s. Regularize pelo portal.',
        v_client_name, to_char(coalesce(v_pay.amount_pending, 0), 'FM999999990D00'),
        to_char(coalesce(v_pay.due_date, current_date), 'DD/MM/YYYY')),
      null,
      'Pagamento pendente',
      format('Regularize seu pagamento de R$ %s.', to_char(coalesce(v_pay.amount_pending, 0), 'FM999999990D00')),
      'payments', '/meus-pagamentos',
      jsonb_build_object('payment_id', v_pay.id, 'appointment_id', v_pay.appointment_id,
        'amount_pending', v_pay.amount_pending, 'due_date', v_pay.due_date),
      'payment_overdue_reminder:' || v_pay.id || ':' || current_date
    );
    v_queued := coalesce((v_res ->> 'ok')::boolean, false) and not coalesce((v_res ->> 'skipped')::boolean, false);
    return jsonb_build_object('ok', true, 'channel', 'gmail_push_bot', 'queued', v_queued,
      'queue_id', v_res ->> 'queue_id', 'bot_flow', 'payment_overdue_reminder',
      'target_scope', 'client_user', 'payment_id', v_pay.id);
  elsif v_pay.pre_client_id is not null then
    select * into v_pre from public.pre_registered_clients pc where pc.id = v_pay.pre_client_id;
    return jsonb_build_object('ok', true, 'channel', coalesce(v_pre.contact_channel, 'whatsapp'),
      'client_name', coalesce(v_pre.first_name, 'Cliente'), 'client_phone', v_pre.phone,
      'amount_pending', v_pay.amount_pending, 'due_date', v_pay.due_date,
      'payment_id', v_pay.id, 'pre_client_id', v_pay.pre_client_id);
  end if;
  return jsonb_build_object('ok', false, 'code', 'no_recipient', 'message', 'Pagamento sem cliente vinculado.');
end;
$function$;

create or replace function public.sync_and_list_admin_pendencies(p_include_snoozed boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_tz text := 'America/Porto_Velho';
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_bot_enabled boolean := true;
  v_total_open integer := 0;
  v_visible integer := 0;
  v_has_snoozed boolean := false;
  v_has_queued boolean := false;
  v_raw_counts jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem ver pendencias.');
  end if;

  perform public.sync_overdue_appointments();

  select coalesce((select bs.bot_enabled from public.bot_automation_settings bs order by bs.updated_at desc limit 1), true)
    into v_bot_enabled;

  -- 1. Atendimento passado ainda confirmado.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'unresolved_past_appointment', a.id, a.client_id, a.pre_registered_client_id,
    'Atendimento passado sem baixa',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'start_time', a.start_time, 'end_time', a.end_time)
  from public.appointments a
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.status = 'confirmed'
    and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
  on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    )
    select 'pendency_alert', 'admin_only', null, null, 'Administracao',
      'Pendencia: atendimento passado sem baixa',
      coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
        || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
        || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
      'Atendimento passado sem baixa',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' precisa de baixa.', 300),
      'reminders', '/admin/pendencias',
      jsonb_build_object('appointment_id', a.id, 'booking_code', a.booking_code, 'pendency_type', 'unresolved_past_appointment'),
      'pendency_past:' || a.id
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
    where a.deleted_at is null and a.status = 'confirmed'
      and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  -- 2. Pagamento adiado/parcial vencido.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, payment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'overdue_deferred_payment', pay.appointment_id, pay.id, pay.client_id, pay.pre_client_id,
    'Pagamento vencido',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • venceu em '
      || to_char(pay.due_date, 'DD/MM/YYYY') || ' • R$ '
      || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00'),
    coalesce(pay.amount_pending, 0), pay.due_date,
    jsonb_build_object('payment_type', pay.payment_type, 'appointment_id', pay.appointment_id)
  from public.payments pay
  left join public.profiles pr on pr.id = pay.client_id
  left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
  where pay.status = 'pending'
    and coalesce(pay.amount_pending, 0) > 0
    and pay.due_date is not null
    and pay.due_date <= v_today
  on conflict do nothing;

  if v_bot_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    )
    select 'pendency_alert', 'admin_only', null, null, 'Administracao',
      'Pendencia: pagamento vencido',
      coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • R$ '
        || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00') || ' • venceu em '
        || to_char(pay.due_date, 'DD/MM/YYYY'),
      'Pagamento vencido',
      left(coalesce(pr.full_name, pc.first_name, 'Cliente') || ' esta com pagamento vencido.', 300),
      'payments', '/admin/pendencias',
      jsonb_build_object('payment_id', pay.id, 'appointment_id', pay.appointment_id, 'pendency_type', 'overdue_deferred_payment'),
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

  -- 3. Pedido de renovacao pendente.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, due_date, metadata
  )
  select 'late_renewal_request', r.appointment_id, r.id,
    coalesce(r.client_id, a.client_id), coalesce(r.pre_client_id, a.pre_registered_client_id),
    'Renovacao solicitada',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || coalesce(to_char(a.appointment_date, 'DD/MM/YYYY'), 'sem data'),
    a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'client_note', r.client_note)
  from public.appointment_renewal_requests r
  left join public.appointments a on a.id = r.appointment_id
  left join public.profiles pr on pr.id = coalesce(r.client_id, a.client_id)
  left join public.pre_registered_clients pc on pc.id = coalesce(r.pre_client_id, a.pre_registered_client_id)
  where r.status = 'pending'
  on conflict do nothing;

  -- 4. Cliente pediu reagendamento pelo lembrete de 24h.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'client_reschedule_request', a.id, a.client_id, a.pre_registered_client_id,
    'Cliente pediu reagendamento',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
    jsonb_build_object('booking_code', a.booking_code, 'attendance_status', a.attendance_status)
  from public.appointments a
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.status = 'confirmed'
    and a.attendance_status = 'reschedule_requested'
  on conflict do nothing;

  -- 5. Reagendamento feito pelo cliente aguardando ciencia do admin.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  )
  select 'rescheduled_appointment_review', a.id, a.client_id, a.pre_registered_client_id,
    'Reagendamento para revisao',
    coalesce(pr.full_name, pc.first_name, 'Cliente') || ' reagendou '
      || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico')
      || ' de ' || coalesce(to_char(coalesce(a.previous_appointment_date, prev.appointment_date), 'DD/MM/YYYY'), '--')
      || ' as ' || coalesce(to_char(coalesce(a.previous_start_time, prev.start_time), 'HH24:MI'), '--')
      || ' para ' || to_char(a.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0), a.appointment_date,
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
      select 1 from public.admin_pendencies p
       where p.appointment_id = a.id
         and p.pendency_type = 'rescheduled_appointment_review'
         and p.status in ('open', 'resolved', 'dismissed')
    )
  on conflict do nothing;

  -- Fecha automaticamente as pendencias resolvidas.
  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status = 'open' and p.pendency_type = 'unresolved_past_appointment'
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id and a.deleted_at is null and a.status = 'confirmed'
          and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status = 'open' and p.pendency_type = 'overdue_deferred_payment'
     and not exists (
       select 1 from public.payments pay
        where pay.id = p.payment_id and pay.status = 'pending'
          and coalesce(pay.amount_pending, 0) > 0
          and pay.due_date is not null and pay.due_date <= v_today
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status = 'open' and p.pendency_type = 'late_renewal_request'
     and not exists (
       select 1 from public.appointment_renewal_requests r
        where r.id = p.renewal_request_id and r.status = 'pending'
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status = 'open' and p.pendency_type = 'client_reschedule_request'
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id and a.deleted_at is null and a.status = 'confirmed'
          and a.attendance_status = 'reschedule_requested'
     );

  update public.admin_pendencies p
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where p.status = 'open' and p.pendency_type = 'rescheduled_appointment_review'
     and not exists (
       select 1 from public.appointments a
        where a.id = p.appointment_id and a.deleted_at is null
          and a.status not in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension')
     );

  select count(*) into v_total_open from public.admin_pendencies where status = 'open';
  select count(*) into v_visible
    from public.admin_pendencies p
   where p.status = 'open'
     and (coalesce(p_include_snoozed, false) or p.snoozed_until is null or p.snoozed_until <= now());
  select exists(select 1 from public.admin_pendencies p where p.status = 'open' and p.snoozed_until > now())
    into v_has_snoozed;

  select coalesce(jsonb_object_agg(x.pendency_type, x.cnt), '{}'::jsonb) into v_raw_counts
    from (select pendency_type, count(*)::int as cnt from public.admin_pendencies where status = 'open' group by pendency_type) x;
  v_counts := jsonb_build_object(
    'unresolved_past_appointment', coalesce((v_raw_counts ->> 'unresolved_past_appointment')::int, 0),
    'overdue_deferred_payment', coalesce((v_raw_counts ->> 'overdue_deferred_payment')::int, 0),
    'late_renewal_request', coalesce((v_raw_counts ->> 'late_renewal_request')::int, 0),
    'client_reschedule_request', coalesce((v_raw_counts ->> 'client_reschedule_request')::int, 0),
    'rescheduled_appointment_review', coalesce((v_raw_counts ->> 'rescheduled_appointment_review')::int, 0)
  );

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'pendency_type', x.pendency_type, 'title', x.title, 'description', x.description,
      'status', x.status, 'appointment_id', x.appointment_id, 'payment_id', x.payment_id,
      'renewal_request_id', x.renewal_request_id, 'metadata', x.metadata,
      'amount_due', x.amount_due, 'due_date', x.due_date, 'payment_due_date', x.payment_due_date,
      'snoozed_until', x.snoozed_until, 'snooze_count', x.snooze_count, 'created_at', x.created_at,
      'client_id', x.client_id, 'pre_client_id', x.pre_client_id, 'client_name', x.client_name,
      'client_type', x.client_type, 'client_phone', x.client_phone, 'channel', x.channel,
      'contact_channel', x.channel, 'service_name', x.service_name, 'service_price', x.service_price,
      'price', x.service_price, 'booking_code', x.booking_code, 'appointment_date', x.appointment_date,
      'start_time', x.start_time, 'previous_appointment_date', x.previous_appointment_date,
      'previous_start_time', x.previous_start_time, 'new_appointment_date', x.appointment_date,
      'new_start_time', x.start_time, 'attendance_status', x.attendance_status
    ) order by x.created_at desc, x.id), '[]'::jsonb)
    into v_items
    from (
      select p.*,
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
        a.booking_code, a.appointment_date, a.start_time, a.attendance_status,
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

  select exists(select 1 from public.gmail_push_bot_queue q where q.status = 'queued')
    into v_has_queued;

  return jsonb_build_object(
    'ok', true, 'timezone', v_tz, 'generated_at', now(),
    'total_open', v_total_open, 'visible_now_count', v_visible,
    'has_snoozed', v_has_snoozed, 'should_open_modal', (v_visible > 0),
    'has_queued_bot_events', v_has_queued, 'counts_by_type', v_counts, 'items', v_items
  );
end;
$function$;

revoke all on function public.admin_snooze_pendencies_24h(uuid[]) from public, anon;
revoke all on function public.admin_dismiss_or_ack_pendency(uuid) from public, anon;
revoke all on function public.admin_send_overdue_payment_reminder(uuid) from public, anon;
revoke all on function public.sync_and_list_admin_pendencies(boolean) from public, anon;
grant execute on function public.admin_snooze_pendencies_24h(uuid[]) to authenticated, service_role;
grant execute on function public.admin_dismiss_or_ack_pendency(uuid) to authenticated, service_role;
grant execute on function public.admin_send_overdue_payment_reminder(uuid) to authenticated, service_role;
grant execute on function public.sync_and_list_admin_pendencies(boolean) to authenticated, service_role;

-- PARTE A.3 — RPC 1: CLIENTE REAGENDA
create or replace function public.client_reschedule_appointment(
  p_appointment_id uuid,
  p_new_date date,
  p_new_start_time time,
  p_new_period text
) returns jsonb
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
  v_booking_code text;
  v_new_id uuid;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_name text;
  v_email text;
  v_service_name text;
  v_old_date text;
  v_old_time text;
  v_new_date_text text;
  v_body text;
  v_payload jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if p_appointment_id is null or p_new_date is null or p_new_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe agendamento, nova data e novo horario.');
  end if;
  if nullif(btrim(coalesce(p_new_period, '')), '') is not null
     and p_new_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Periodo invalido.');
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;
  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;
  if v_appt.status <> 'confirmed' then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Somente agendamentos confirmados podem ser reagendados pela cliente.', 'status', v_appt.status);
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;
  v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
  v_end := p_new_start_time + make_interval(mins => v_duration);
  if v_end <= p_new_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horario excede o encerramento do dia.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  v_slot := public.mq_slot_check(p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id);
  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', v_slot ->> 'code', 'message', case v_slot ->> 'code'
      when 'invalid_date' then 'Nao e possivel reagendar para uma data passada.'
      when 'past_time' then 'Escolha um horario futuro para hoje.'
      when 'outside_availability' then 'Horario fora dos periodos de atendimento.'
      when 'blocked' then 'Este horario esta bloqueado na agenda.'
      when 'slot_taken' then 'Ja existe um atendimento ativo neste horario.'
      else 'Horario indisponivel.' end);
  end if;
  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), nullif(v_slot ->> 'period', ''), public.derive_period(p_new_start_time));

  select coalesce(bs.late_tolerance_minutes, 15) into v_tolerance
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();
  v_service_name := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), nullif(btrim(v_service.name), ''), 'Atendimento');

  perform set_config('mq.audit_reason', 'Reagendamento solicitado pela cliente', true);
  update public.appointments
     set status = 'rescheduled', slot_released = true, updated_at = now()
   where id = v_appt.id;

  update public.admin_pendencies
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where appointment_id = v_appt.id and status = 'open';

  perform set_config('mq.audit_reason', 'Novo horario criado pela cliente', true);
  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date, start_time,
    end_time, period, status, booking_origin, rescheduled_from_id,
    previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role,
    booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id, v_service_name, v_service_name,
    v_appt.price_snapshot, v_appt.price_snapshot, v_duration, p_new_date, p_new_date, p_new_start_time,
    v_end, v_period, 'confirmed', 'rescheduled', v_appt.id,
    v_appt.appointment_date, v_appt.start_time, now(), 'client',
    v_booking_code, v_tolerance
  ) returning id into v_new_id;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  ) values (
    'rescheduled_appointment_review', v_new_id, v_actor, v_appt.pre_registered_client_id,
    'Reagendamento para revisao',
    format('Cliente reagendou %s de %s as %s para %s as %s.',
      v_service_name, to_char(v_appt.appointment_date, 'DD/MM/YYYY'), to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI')),
    coalesce(v_appt.price_snapshot, v_appt.price, 0), p_new_date,
    jsonb_build_object('booking_code', v_booking_code, 'rescheduled_from_id', v_appt.id,
      'previous_appointment_date', v_appt.appointment_date, 'previous_start_time', v_appt.start_time,
      'new_appointment_date', p_new_date, 'new_start_time', p_new_start_time, 'rescheduled_by_role', 'client')
  ) on conflict do nothing;

  insert into public.notification_events (
    recipient_role, event_type, title, message, category, action_url, metadata
  ) values (
    'admin', 'client_rescheduled_appointment', 'Cliente reagendou um atendimento',
    format('Cliente reagendou %s de %s as %s para %s as %s.', v_service_name,
      to_char(v_appt.appointment_date, 'DD/MM/YYYY'), to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI')),
    'reschedules', '/admin/agenda',
    jsonb_build_object('old_appointment_id', v_appt.id, 'new_appointment_id', v_new_id,
      'old_booking_code', v_appt.booking_code, 'new_booking_code', v_booking_code, 'client_id', v_actor)
  );

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  v_enabled := coalesce(v_settings.bot_enabled, true);
  if v_enabled then
    select nullif(btrim(p.full_name), ''), nullif(lower(btrim(p.email)), '')
      into v_name, v_email from public.profiles p where p.id = v_actor;
    v_name := coalesce(v_name, 'Cliente');
    v_old_date := to_char(v_appt.appointment_date, 'DD/MM/YYYY');
    v_old_time := to_char(v_appt.start_time, 'HH24:MI');
    v_new_date_text := to_char(p_new_date, 'DD/MM/YYYY');
    v_body := format('Ola, %s! Seu atendimento de %s foi reagendado. Antes: %s as %s -> Novo horario: %s as %s.',
      v_name, v_service_name, v_old_date, v_old_time, v_new_date_text, to_char(p_new_start_time, 'HH24:MI'));
    v_payload := jsonb_build_object('old_appointment_id', v_appt.id, 'new_appointment_id', v_new_id,
      'previous_appointment_date', v_appt.appointment_date, 'previous_start_time', v_appt.start_time,
      'new_appointment_date', p_new_date, 'new_start_time', p_new_start_time, 'client_id', v_actor);
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    ) values (
      'booking_rescheduled', 'both', v_actor, v_email, v_name,
      'Horario reagendado', v_body, 'Horario reagendado', left(v_body, 300),
      'reschedules', '/meus-agendamentos', v_payload, 'booking_rescheduled:' || v_new_id || ':both'
    ) on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  return jsonb_build_object('ok', true, 'code', 'rescheduled', 'old_appointment_id', v_appt.id,
    'new_appointment_id', v_new_id, 'new_booking_code', v_booking_code,
    'previous_appointment_date', v_appt.appointment_date, 'previous_start_time', v_appt.start_time,
    'new_date', p_new_date, 'new_start_time', p_new_start_time, 'new_end_time', v_end,
    'new_period', v_period, 'status', 'confirmed');
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'slot_taken', 'message', 'Ja existe um atendimento ativo neste horario.');
end;
$function$;

-- PARTE A.3 — RPC 2: RESPOSTA AO LEMBRETE DE 24H (CONFIRMAR / PEDIR REAGENDAMENTO)
create or replace function public.client_respond_attendance_confirmation(p_appointment_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_appt public.appointments%rowtype;
  v_profile public.profiles%rowtype;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_service_name text;
  v_date_text text;
  v_time_text text;
  v_title text;
  v_message text;
  v_pendency_id uuid;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if v_action not in ('confirm', 'request_reschedule') then
    return jsonb_build_object('ok', false, 'code', 'invalid_action', 'message', 'Acao invalida. Use confirm ou request_reschedule.');
  end if;
  select * into v_appt from public.appointments a
   where a.id = p_appointment_id and a.client_id = v_actor and a.deleted_at is null for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado para esta cliente.');
  end if;
  if v_appt.status <> 'confirmed' then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Somente agendamentos confirmados aceitam resposta de presenca.');
  end if;

  select * into v_profile from public.profiles p where p.id = v_actor;
  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then insert into public.bot_automation_settings default values returning * into v_settings; end if;
  v_enabled := coalesce(v_settings.bot_enabled, true);
  v_service_name := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento');
  v_date_text := to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY');
  v_time_text := to_char(v_appt.start_time, 'HH24:MI');

  if v_action = 'confirm' then
    update public.appointments
       set attendance_status = 'confirmed_by_client', attendance_confirmed_at = now(), updated_at = now()
     where id = v_appt.id;

    insert into public.appointment_status_history (appointment_id, old_status, new_status, changed_by, reason)
    values (v_appt.id, v_appt.status, v_appt.status, v_actor, 'Presenca confirmada pela cliente no lembrete de 24h');

    v_title := 'Presenca confirmada pela cliente';
    v_message := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente')
      || ' confirmou presenca no atendimento de ' || v_service_name
      || ' em ' || v_date_text || ' as ' || v_time_text || '.';
    insert into public.notification_events (recipient_role, event_type, title, message, category, metadata)
    values ('admin', 'attendance_confirmed_by_client', v_title, v_message, 'reminders',
      jsonb_build_object('appointment_id', v_appt.id, 'booking_code', v_appt.booking_code,
        'client_id', v_actor, 'attendance_status', 'confirmed_by_client', 'confirmed_at', now()));

    if v_enabled then
      insert into public.gmail_push_bot_queue (
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
      ) values (
        'appointment_reminder', 'admin_only', null, null, 'Administracao', v_title, v_message,
        v_title, left(v_message, 300), 'reminders', '/meus-agendamentos',
        jsonb_build_object('event_type', 'attendance_confirmed_by_client', 'appointment_id', v_appt.id,
          'booking_code', v_appt.booking_code, 'client_id', v_actor, 'attendance_status', 'confirmed_by_client'),
        'attendance_confirmed:' || v_appt.id
      ) on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
    end if;
    return jsonb_build_object('ok', true, 'appointment_id', v_appt.id,
      'attendance_status', 'confirmed_by_client', 'attendance_confirmed_at', now(), 'redirect_to_reschedule', false);
  end if;

  update public.appointments
     set attendance_status = 'reschedule_requested', updated_at = now()
   where id = v_appt.id;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id, title, description,
    amount_due, due_date, metadata
  ) values (
    'client_reschedule_request', v_appt.id, v_actor, v_appt.pre_registered_client_id,
    'Cliente pediu reagendamento',
    coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente') || ' pediu reagendamento para '
      || v_service_name || ' em ' || v_date_text || ' as ' || v_time_text || '.',
    coalesce(v_appt.price_snapshot, v_appt.price, 0), v_appt.appointment_date,
    jsonb_build_object('booking_code', v_appt.booking_code, 'attendance_status', 'reschedule_requested')
  ) on conflict do nothing
  returning id into v_pendency_id;

  v_title := 'Cliente pediu reagendamento';
  v_message := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente')
    || ' pediu reagendamento para o atendimento de ' || v_service_name
    || ' em ' || v_date_text || ' as ' || v_time_text || '.';
  insert into public.notification_events (recipient_role, event_type, title, message, category, action_url, metadata)
  values ('admin', 'attendance_reschedule_requested_by_client', v_title, v_message, 'reschedules', '/admin/agenda',
    jsonb_build_object('appointment_id', v_appt.id, 'booking_code', v_appt.booking_code,
      'client_id', v_actor, 'attendance_status', 'reschedule_requested'));

  if v_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    ) values (
      'client_reschedule_requested', 'admin_only', null, null, 'Administracao', v_title, v_message,
      v_title, left(v_message, 300), 'reschedules', '/admin/agenda',
      jsonb_build_object('event_type', 'attendance_reschedule_requested_by_client', 'appointment_id', v_appt.id,
        'booking_code', v_appt.booking_code, 'client_id', v_actor, 'attendance_status', 'reschedule_requested'),
      'client_reschedule_requested:' || v_appt.id
    ) on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  return jsonb_build_object('ok', true, 'appointment_id', v_appt.id,
    'attendance_status', 'reschedule_requested', 'redirect_to_reschedule', true,
    'pendency_id', v_pendency_id);
end;
$function$;

-- PARTE A.3 — RPC 3: CLIENTE PEDE RENOVACAO
create or replace function public.client_request_renewal(p_appointment_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_request_id uuid;
  v_pending uuid;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_name text;
  v_service text;
  v_date_text text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  perform public.sync_overdue_appointments();
  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;
  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este agendamento nao pertence a sua conta.');
  end if;
  if v_appt.status not in ('suspended', 'missed_deadline') then
    return jsonb_build_object('ok', false, 'code', 'not_suspended', 'message', 'Somente agendamentos suspensos podem ser renovados.', 'status', v_appt.status);
  end if;
  select r.id into v_pending from public.appointment_renewal_requests r
   where r.appointment_id = v_appt.id and r.status = 'pending' limit 1;
  if v_pending is not null then
    return jsonb_build_object('ok', false, 'code', 'already_requested', 'message', 'Ja existe uma solicitacao pendente para este agendamento.', 'request_id', v_pending);
  end if;

  insert into public.appointment_renewal_requests (appointment_id, client_id, pre_client_id, client_note, status)
  values (v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, v_note, 'pending')
  returning id into v_request_id;

  insert into public.admin_pendencies (
    pendency_type, appointment_id, renewal_request_id, client_id, pre_client_id,
    title, description, due_date, metadata
  ) values (
    'late_renewal_request', v_appt.id, v_request_id, v_appt.client_id, v_appt.pre_registered_client_id,
    'Renovacao solicitada',
    coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento')
      || ' • ' || to_char(v_appt.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(v_appt.start_time, 'HH24:MI')
      || coalesce(' • ' || v_note, ''),
    v_appt.appointment_date,
    jsonb_build_object('booking_code', v_appt.booking_code, 'client_note', v_note)
  ) on conflict do nothing;

  select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = v_actor;
  v_name := coalesce(v_name, 'Cliente');
  v_service := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento');
  v_date_text := to_char(v_appt.appointment_date, 'DD/MM/YYYY') || ' as ' || to_char(v_appt.start_time, 'HH24:MI');

  insert into public.notification_events (recipient_role, event_type, title, message, category, action_url, metadata)
  values ('admin', 'renewal_requested', 'Solicitacao de renovacao',
    format('%s pediu renovacao de %s (%s).', v_name, v_service, v_date_text),
    'renewal_requests', '/admin/pendencias',
    jsonb_build_object('request_id', v_request_id, 'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code, 'client_id', v_actor, 'client_note', v_note));

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then insert into public.bot_automation_settings default values returning * into v_settings; end if;
  v_enabled := coalesce(v_settings.bot_enabled, true);
  if v_enabled then
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    ) values (
      'renewal_requested', 'admin_only', null, null, 'Administracao',
      'Solicitacao de renovacao',
      format('%s pediu renovacao de %s (%s).', v_name, v_service, v_date_text),
      'Solicitacao de renovacao',
      left(format('%s pediu renovacao de %s.', v_name, v_service), 300),
      'renewal_requests', '/admin/pendencias',
      jsonb_build_object('request_id', v_request_id, 'appointment_id', v_appt.id,
        'booking_code', v_appt.booking_code, 'client_id', v_actor, 'client_note', v_note),
      'renewal_requested:' || v_request_id
    ) on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  return jsonb_build_object('ok', true, 'code', 'requested', 'request_id', v_request_id,
    'appointment_id', v_appt.id, 'status', 'pending');
end;
$function$;

-- PARTE A.3 — RPC 4: ADMIN DECIDE RENOVACAO
create or replace function public.admin_decide_renewal_request(
  p_renewal_request_id uuid,
  p_decision text,
  p_new_date date default null,
  p_new_start_time time default null,
  p_new_period text default null,
  p_admin_note text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_req public.appointment_renewal_requests%rowtype;
  v_appt public.appointments%rowtype;
  v_service public.services%rowtype;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_tolerance integer;
  v_booking_code text;
  v_new_id uuid;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
  v_service_name text;
  v_client_name text;
  v_queue jsonb := '{}'::jsonb;
  v_msg text;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem decidir solicitacoes.');
  end if;
  if v_decision = 'reschedule_late' then
    v_decision := 'approve_reschedule';
  end if;
  if v_decision not in ('approve_reschedule', 'require_new_booking') then
    return jsonb_build_object('ok', false, 'code', 'invalid_decision', 'message', 'Decisao invalida. Use approve_reschedule ou require_new_booking.');
  end if;

  select * into v_req from public.appointment_renewal_requests r where r.id = p_renewal_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Solicitacao nao encontrada.');
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'not_pending', 'message', 'Esta solicitacao ja foi decidida.', 'status', v_req.status);
  end if;
  select * into v_appt from public.appointments a where a.id = v_req.appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'appointment_not_found', 'message', 'Agendamento da solicitacao nao encontrado.');
  end if;

  v_service_name := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento');
  if v_req.client_id is not null then
    select nullif(btrim(p.full_name), '') into v_client_name from public.profiles p where p.id = v_req.client_id;
  else
    select nullif(btrim(pc.first_name), '') into v_client_name from public.pre_registered_clients pc where pc.id = v_req.pre_client_id;
  end if;
  v_client_name := coalesce(v_client_name, 'Cliente');

  if v_decision = 'require_new_booking' then
    update public.appointment_renewal_requests
       set status = 'require_new_booking', admin_decision_by = v_actor,
           admin_decision_note = v_note, decided_at = now()
     where id = v_req.id;
    update public.admin_pendencies
       set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
     where status = 'open' and renewal_request_id = v_req.id;

    v_msg := 'A renovacao do seu horario nao foi autorizada. Faca um novo agendamento pelo site.';
    insert into public.notification_events (recipient_role, recipient_user_id, event_type, title, message, category, action_url, metadata)
    values ('client', v_req.client_id, 'renewal_require_new_booking', 'Novo agendamento necessario', v_msg,
      'renewal_requests', '/agendar',
      jsonb_build_object('request_id', v_req.id, 'appointment_id', v_appt.id,
        'client_id', v_req.client_id, 'pre_client_id', v_req.pre_client_id, 'admin_note', v_note));

    if v_req.client_id is not null then
      v_queue := public.enqueue_gmail_push_bot_event(
        'renewal_decided', 'client_user', v_req.client_id, null, v_client_name,
        'Novo agendamento necessario',
        format('Ola, %s! %s', v_client_name, v_msg), null,
        'Novo agendamento necessario', v_msg, 'renewal_requests', '/agendar',
        jsonb_build_object('request_id', v_req.id, 'appointment_id', v_appt.id, 'decision', 'require_new_booking'),
        'renewal_decided:' || v_req.id
      );
    end if;
    return jsonb_build_object('ok', true, 'code', 'require_new_booking', 'decision', 'require_new_booking',
      'request_id', v_req.id, 'appointment_id', v_appt.id, 'status', 'require_new_booking', 'bot_queue', v_queue);
  end if;

  if p_new_date is null or p_new_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe a nova data e o novo horario para o reagendamento.');
  end if;
  if nullif(btrim(coalesce(p_new_period, '')), '') is not null
     and p_new_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Periodo invalido.');
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;
  v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
  v_end := p_new_start_time + make_interval(mins => v_duration);
  if v_end <= p_new_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horario excede o encerramento do dia.');
  end if;
  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  v_slot := public.mq_slot_check(p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id);
  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', v_slot ->> 'code', 'message', case v_slot ->> 'code'
      when 'invalid_date' then 'Nao e possivel reagendar para uma data passada.'
      when 'past_time' then 'Escolha um horario futuro para hoje.'
      when 'outside_availability' then 'Horario fora dos periodos de atendimento.'
      when 'blocked' then 'Este horario esta bloqueado na agenda.'
      when 'slot_taken' then 'Ja existe um atendimento ativo neste horario.'
      else 'Horario indisponivel.' end);
  end if;
  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), nullif(v_slot ->> 'period', ''), public.derive_period(p_new_start_time));

  select coalesce(bs.late_tolerance_minutes, 15) into v_tolerance
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reagendamento tardio autorizado pelo painel', true);
  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date, start_time,
    end_time, period, status, booking_origin, rescheduled_from_id,
    previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role,
    booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id, v_service_name, v_service_name,
    v_appt.price_snapshot, v_appt.price_snapshot, v_duration, p_new_date, p_new_date, p_new_start_time,
    v_end, v_period, 'confirmed', 'late_reschedule_by_admin', v_appt.id,
    v_appt.appointment_date, v_appt.start_time, now(), 'admin',
    v_booking_code, v_tolerance
  ) returning id into v_new_id;

  perform set_config('mq.audit_reason', 'Reagendado apos renovacao autorizada pelo admin', true);
  update public.appointments set status = 'rescheduled', updated_at = now() where id = v_appt.id;

  update public.appointment_renewal_requests
     set status = 'approved_late_reschedule', admin_decision_by = v_actor,
         admin_decision_note = v_note, new_appointment_id = v_new_id, decided_at = now()
   where id = v_req.id;
  update public.admin_pendencies
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where status = 'open' and (renewal_request_id = v_req.id or appointment_id = v_appt.id);

  v_msg := format('Sua renovacao foi aprovada para %s as %s.',
    to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI'));
  insert into public.notification_events (recipient_role, recipient_user_id, event_type, title, message, category, action_url, metadata)
  values ('client', v_req.client_id, 'renewal_approved_late_reschedule', 'Seu horario foi renovado', v_msg,
    'renewal_requests', '/meus-agendamentos',
    jsonb_build_object('request_id', v_req.id, 'previous_appointment_id', v_appt.id,
      'new_appointment_id', v_new_id, 'booking_code', v_booking_code,
      'client_id', v_appt.client_id, 'pre_client_id', v_appt.pre_registered_client_id,
      'appointment_date', p_new_date, 'start_time', p_new_start_time, 'admin_note', v_note));

  if v_req.client_id is not null then
    v_queue := public.enqueue_gmail_push_bot_event(
      'renewal_decided', 'client_user', v_req.client_id, null, v_client_name,
      'Seu horario foi renovado',
      format('Ola, %s! %s', v_client_name, v_msg), null,
      'Seu horario foi renovado', v_msg, 'renewal_requests', '/meus-agendamentos',
      jsonb_build_object('request_id', v_req.id, 'previous_appointment_id', v_appt.id,
        'new_appointment_id', v_new_id, 'booking_code', v_booking_code, 'decision', 'approve_reschedule'),
      'renewal_decided:' || v_req.id
    );
  end if;

  return jsonb_build_object('ok', true, 'code', 'approved_late_reschedule', 'decision', 'approve_reschedule',
    'request_id', v_req.id, 'appointment_id', v_new_id, 'previous_appointment_id', v_appt.id,
    'booking_code', v_booking_code, 'appointment_date', p_new_date, 'start_time', p_new_start_time,
    'end_time', v_end, 'period', v_period, 'status', 'approved_late_reschedule', 'bot_queue', v_queue);
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'slot_taken', 'message', 'Ja existe um atendimento ativo neste horario.');
end;
$function$;

revoke all on function public.client_reschedule_appointment(uuid, date, time, text) from public, anon;
revoke all on function public.client_respond_attendance_confirmation(uuid, text) from public, anon;
revoke all on function public.client_request_renewal(uuid, text) from public, anon;
revoke all on function public.admin_decide_renewal_request(uuid, text, date, time, text, text) from public, anon;
grant execute on function public.client_reschedule_appointment(uuid, date, time, text) to authenticated, service_role;
grant execute on function public.client_respond_attendance_confirmation(uuid, text) to authenticated, service_role;
grant execute on function public.client_request_renewal(uuid, text) to authenticated, service_role;
grant execute on function public.admin_decide_renewal_request(uuid, text, date, time, text, text) to authenticated, service_role;

-- PARTE A.3 — RPC 5: ADMIN REAGENDA
create or replace function public.admin_reschedule_appointment(
  p_appointment_id uuid,
  p_new_date date,
  p_new_start_time time,
  p_new_period text,
  p_reason text default null
) returns jsonb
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
  v_body text;
  v_service_name text;
  v_queue jsonb := '{}'::jsonb;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem reagendar pelo painel.');
  end if;
  if p_appointment_id is null or p_new_date is null or p_new_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento, a nova data e o novo horario.');
  end if;
  if nullif(btrim(coalesce(p_new_period, '')), '') is not null
     and p_new_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Periodo invalido. Use morning, afternoon ou night.');
  end if;
  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;
  if v_appt.status = 'completed' then
    return jsonb_build_object('ok', false, 'code', 'already_completed', 'message', 'Agendamento concluido nao pode ser reagendado.');
  end if;
  if v_appt.status in ('cancelled_by_admin', 'cancelled_in_time', 'cancelled_after_suspension') then
    return jsonb_build_object('ok', false, 'code', 'cancelled', 'message', 'Agendamento cancelado nao pode ser reagendado.');
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;
  v_duration := greatest(15, coalesce(v_service.duration_minutes, v_appt.duration_minutes, 60));
  v_end := p_new_start_time + make_interval(mins => v_duration);
  if v_end <= p_new_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horario de termino deve ser maior que o inicio.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  v_slot := public.mq_slot_check(p_new_date, p_new_start_time, v_end, v_appt.service_id, v_appt.id);
  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', v_slot ->> 'code', 'message', case v_slot ->> 'code'
      when 'invalid_date' then 'Nao e possivel reagendar para uma data passada.'
      when 'past_time' then 'Escolha um horario futuro para hoje.'
      when 'outside_availability' then 'Horario fora dos periodos de atendimento.'
      when 'blocked' then 'Este horario esta bloqueado na agenda.'
      when 'slot_taken' then 'Ja existe um atendimento ativo neste horario.'
      else 'Horario indisponivel.' end);
  end if;
  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), nullif(v_slot ->> 'period', ''), public.derive_period(p_new_start_time));

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp into v_tolerance, v_studio
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  if v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select nullif(btrim(pc.first_name), ''), pc.phone, coalesce(pc.contact_channel, 'whatsapp')
      into v_name, v_phone, v_channel
      from public.pre_registered_clients pc where pc.id = v_appt.pre_registered_client_id;
    v_origin := 'admin_rescheduled_preregistered';
  else
    v_client_type := 'registered';
    select nullif(btrim(p.full_name), ''), p.phone into v_name, v_phone
      from public.profiles p where p.id = v_appt.client_id;
    v_channel := 'registered';
    v_origin := 'rescheduled';
  end if;
  v_name := coalesce(v_name, 'Cliente');
  v_service_name := coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), nullif(btrim(v_service.name), ''), 'Atendimento');

  perform set_config('mq.audit_reason', 'Reagendado pelo painel', true);
  update public.appointments
     set status = 'rescheduled', slot_released = true, updated_at = now()
   where id = v_appt.id;

  update public.admin_pendencies
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where appointment_id = v_appt.id and status = 'open';

  v_booking_code := public.generate_booking_code();
  perform set_config('mq.audit_reason', 'Novo horario criado pelo painel', true);
  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes, scheduled_date, appointment_date, start_time,
    end_time, period, status, booking_origin, rescheduled_from_id,
    previous_appointment_date, previous_start_time, rescheduled_at, rescheduled_by_role,
    booking_code, late_tolerance_snapshot_minutes, notes
  ) values (
    v_appt.client_id, v_appt.pre_registered_client_id, v_appt.service_id, v_service_name, v_service_name,
    v_appt.price_snapshot, v_appt.price_snapshot, v_duration, p_new_date, p_new_date, p_new_start_time,
    v_end, v_period, 'confirmed', v_origin, v_appt.id,
    v_appt.appointment_date, v_appt.start_time, now(), 'admin',
    v_booking_code, v_tolerance, v_reason
  ) returning id into v_new_id;

  if v_appt.pre_registered_client_id is not null then
    update public.pre_registration_tokens set status = 'revoked'
     where pre_registered_client_id = v_appt.pre_registered_client_id and status = 'active';
  end if;

  insert into public.appointment_status_history (appointment_id, old_status, new_status, changed_by, reason)
  values (v_new_id, null, 'confirmed', v_actor, coalesce(v_reason, 'Novo horario criado pelo painel'));

  insert into public.audit_logs (user_id, action, resource, details)
  values (v_actor, 'admin_reschedule_appointment', 'appointments', jsonb_build_object(
    'old_appointment_id', v_appt.id, 'new_appointment_id', v_new_id,
    'old_date', v_appt.appointment_date, 'old_start_time', v_appt.start_time,
    'new_date', p_new_date, 'new_start_time', p_new_start_time,
    'client_type', v_client_type, 'contact_channel', v_channel, 'reason', v_reason));

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message, category, action_url, metadata
  ) values (
    'client', v_appt.client_id, 'appointment_rescheduled_by_admin', 'Seu horario foi reagendado',
    format('Seu atendimento de %s foi reagendado de %s as %s para %s as %s.',
      v_service_name, to_char(v_appt.appointment_date, 'DD/MM/YYYY'), to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI')),
    'reschedules', '/meus-agendamentos', jsonb_build_object(
      'old_appointment_id', v_appt.id, 'new_appointment_id', v_new_id,
      'old_booking_code', v_appt.booking_code, 'new_booking_code', v_booking_code,
      'client_type', v_client_type, 'contact_channel', v_channel,
      'pre_client_id', v_appt.pre_registered_client_id, 'reason', v_reason));

  if v_appt.client_id is not null then
    v_body := format('Ola, %s! Seu atendimento de %s foi reagendado. Antes: %s as %s -> Novo horario: %s as %s.',
      v_name, v_service_name, to_char(v_appt.appointment_date, 'DD/MM/YYYY'), to_char(v_appt.start_time, 'HH24:MI'),
      to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI'));
    v_queue := public.enqueue_gmail_push_bot_event(
      'booking_rescheduled', 'client_user', v_appt.client_id, null, v_name,
      'Seu horario foi reagendado', v_body, null, 'Seu horario foi reagendado', left(v_body, 300),
      'reschedules', '/meus-agendamentos',
      jsonb_build_object('old_appointment_id', v_appt.id, 'new_appointment_id', v_new_id,
        'previous_appointment_date', v_appt.appointment_date, 'previous_start_time', v_appt.start_time,
        'new_appointment_date', p_new_date, 'new_start_time', p_new_start_time),
      'booking_rescheduled:' || v_new_id || ':client_user'
    );
  end if;

  return jsonb_build_object(
    'ok', true, 'old_appointment_id', v_appt.id, 'old_date', v_appt.appointment_date,
    'old_start_time', v_appt.start_time, 'old_booking_code', v_appt.booking_code,
    'new_appointment_id', v_new_id, 'new_booking_code', v_booking_code,
    'new_date', p_new_date, 'new_start_time', p_new_start_time,
    'new_end_time', v_end, 'new_period', v_period, 'service_name', v_service_name,
    'price', v_appt.price_snapshot, 'client_type', v_client_type,
    'contact_channel', v_channel, 'client_id', v_appt.client_id,
    'pre_client_id', v_appt.pre_registered_client_id, 'client_name', v_name,
    'client_phone', v_phone, 'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio, 'bot_queue', v_queue,
    'requires_new_preregistration_link', (v_appt.pre_registered_client_id is not null),
    'requires_new_preregistration_token', (v_appt.pre_registered_client_id is not null));
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'slot_taken', 'message', 'Ja existe um atendimento ativo neste horario.');
end;
$function$;

-- PARTE A.3 — RPC 6: CLIENTE FAZ NOVA RESERVA SUBSTITUINDO SUSPENSO
create or replace function public.client_book_replacing_suspended(
  p_suspended_appointment_id uuid,
  p_service_id uuid,
  p_new_date date,
  p_new_start_time time,
  p_new_period text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_tolerance integer;
  v_studio_whatsapp text;
  v_duration integer;
  v_end time;
  v_period text;
  v_slot jsonb;
  v_booking_code text;
  v_new_id uuid;
  v_row record;
  v_replaced integer := 0;
  v_requests integer := 0;
  v_touched integer;
  v_settings public.bot_automation_settings%rowtype;
  v_enabled boolean := true;
  v_profile public.profiles%rowtype;
  v_name text;
  v_body text;
begin
  if v_actor is null then
    raise exception 'FORBIDDEN' using errcode = '42501', message = 'E necessario estar autenticado.';
  end if;
  if not public.is_client_whatsapp_verified(v_actor) then
    raise exception 'WHATSAPP_VERIFICATION_REQUIRED: Confirme seu codigo no WhatsApp Business antes de utilizar esta funcao.'
      using errcode = 'P0001';
  end if;
  perform public.sync_overdue_appointments();

  if p_service_id is null or p_new_date is null or p_new_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe servico, data e horario.');
  end if;
  if nullif(btrim(coalesce(p_new_period, '')), '') is not null
     and p_new_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Periodo invalido.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_new_date::text));
  select * into v_service from public.services s where s.id = p_service_id and coalesce(s.is_published, true);
  if not found then
    return jsonb_build_object('ok', false, 'code', 'service_not_found', 'message', 'Servico indisponivel ou nao encontrado.');
  end if;
  v_duration := greatest(15, v_service.duration_minutes);
  v_end := p_new_start_time + make_interval(mins => v_duration);
  if v_end <= p_new_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horario excede o encerramento do dia.');
  end if;
  v_slot := public.mq_slot_check(p_new_date, p_new_start_time, v_end, p_service_id, null);
  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', v_slot ->> 'code', 'message', case v_slot ->> 'code'
      when 'invalid_date' then 'Nao e possivel agendar em uma data passada.'
      when 'past_time' then 'Escolha um horario futuro para hoje.'
      when 'outside_availability' then 'Horario fora dos periodos de atendimento.'
      when 'blocked' then 'Este horario esta bloqueado na agenda.'
      when 'slot_taken' then 'Ja existe um atendimento ativo neste horario.'
      else 'Horario indisponivel.' end);
  end if;
  v_period := coalesce(nullif(btrim(coalesce(p_new_period, '')), ''), nullif(v_slot ->> 'period', ''), public.derive_period(p_new_start_time));

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp into v_tolerance, v_studio_whatsapp
    from public.business_settings bs order by bs.updated_at desc limit 1;
  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Nova reserva criada pela cliente', true);
  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name, price, price_snapshot,
    duration_minutes, scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_actor, v_service.id, v_service.name, v_service.name, v_service.price, v_service.price,
    v_duration, p_new_date, p_new_date, p_new_start_time, v_end, v_period,
    'confirmed', 'standard', v_booking_code, v_tolerance
  ) returning id into v_new_id;

  for v_row in
    select a.id, a.booking_code
      from public.appointments a
     where a.client_id = v_actor and a.status = 'suspended' and a.deleted_at is null
     order by (a.id = p_suspended_appointment_id) desc, a.suspended_at asc nulls first
     for update
  loop
    perform set_config('mq.audit_reason', 'Cancelado automaticamente apos cliente realizar novo agendamento', true);
    update public.appointments set status = 'cancelled_after_suspension', updated_at = now() where id = v_row.id;

    update public.admin_pendencies
       set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
     where appointment_id = v_row.id and status = 'open';

    update public.appointment_renewal_requests
       set status = 'resolved_by_new_booking',
           new_appointment_id = coalesce(new_appointment_id, v_new_id),
           decided_at = coalesce(decided_at, now())
     where appointment_id = v_row.id and status = 'pending';
    get diagnostics v_touched = row_count;
    v_requests := v_requests + v_touched;
    v_replaced := v_replaced + 1;
  end loop;

  insert into public.notification_events (recipient_role, event_type, title, message, category, action_url, metadata)
  values ('admin', 'client_rebooked_replacing_suspended', 'Cliente fez novo agendamento',
    format('A cliente criou a reserva %s para %s as %s substituindo %s agendamento(s) suspenso(s).',
      v_booking_code, to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI'), v_replaced),
    'new_booking', '/admin/agenda',
    jsonb_build_object('new_appointment_id', v_new_id, 'booking_code', v_booking_code,
      'client_id', v_actor, 'replaced_suspended_count', v_replaced, 'resolved_requests', v_requests));

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then insert into public.bot_automation_settings default values returning * into v_settings; end if;
  v_enabled := coalesce(v_settings.bot_enabled, true);
  if v_enabled then
    select * into v_profile from public.profiles p where p.id = v_actor;
    v_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');
    v_body := format('Ola, %s! Seu agendamento de %s foi confirmado para %s as %s. Codigo: %s.',
      v_name, v_service.name, to_char(p_new_date, 'DD/MM/YYYY'), to_char(p_new_start_time, 'HH24:MI'), v_booking_code);
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key
    ) values (
      'booking_confirmed', 'both', v_actor, nullif(lower(btrim(v_profile.email)), ''), v_name,
      'Agendamento confirmado', v_body, 'Agendamento confirmado', left(v_body, 300),
      'new_booking', '/meus-agendamentos',
      jsonb_build_object('appointment_id', v_new_id, 'booking_code', v_booking_code,
        'service_id', v_service.id, 'appointment_date', p_new_date, 'start_time', p_new_start_time,
        'client_id', v_actor, 'replaced_suspended_count', v_replaced),
      'booking_confirmed:' || v_new_id
    ) on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing;
  end if;

  return jsonb_build_object(
    'ok', true, 'code', 'created', 'appointment_id', v_new_id, 'booking_code', v_booking_code,
    'client_id', v_actor, 'service_name', v_service.name, 'price', v_service.price,
    'appointment_date', p_new_date, 'start_time', p_new_start_time, 'end_time', v_end,
    'period', v_period, 'status', 'confirmed', 'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio_whatsapp, 'replaced_suspended_count', v_replaced,
    'resolved_renewal_requests', v_requests);
end;
$function$;

revoke all on function public.admin_reschedule_appointment(uuid, date, time, text, text) from public, anon;
revoke all on function public.client_book_replacing_suspended(uuid, uuid, date, time, text) from public, anon;
grant execute on function public.admin_reschedule_appointment(uuid, date, time, text, text) to authenticated, service_role;
grant execute on function public.client_book_replacing_suspended(uuid, uuid, date, time, text) to authenticated, service_role;

-- PARTE A.3 — CONCLUSAO RIGIDA: FECHA PENDENCIA E ENFILEIRA RECIBO/ADIADO
create or replace function public.admin_complete_appointment_strict(
  p_appointment_id uuid,
  p_payment_method text,
  p_amount_paid numeric default null,
  p_actual_completion_date date default null,
  p_confirm_early_completion boolean default false,
  p_payment_due_date date default null,
  p_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_now_local timestamp := (now() at time zone 'America/Porto_Velho');
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_scheduled timestamp;
  v_early boolean := false;
  v_actual_date date;
  v_total numeric;
  v_paid numeric := 0;
  v_pending numeric := 0;
  v_payment_type text;
  v_payment_status text;
  v_paid_at timestamptz;
  v_payment_id uuid;
  v_receipt jsonb;
  v_client_name text;
  v_appt_payment_status text;
  v_bot_flow text;
  v_bot_msg text;
  v_bot_res jsonb := '{}'::jsonb;
begin
  if not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN: Apenas owner ou admin podem concluir atendimentos.' using errcode = 'P0001';
  end if;
  if p_appointment_id is null then
    raise exception 'INVALID_PARAMETERS: Informe o agendamento.' using errcode = 'P0001';
  end if;
  if p_payment_method is null or p_payment_method not in ('pix', 'cash', 'card', 'deferred', 'mixed') then
    raise exception 'PAYMENT_METHOD_REQUIRED: Nao e possivel concluir o atendimento sem informar a forma de pagamento valida (pix, cash, card, deferred ou mixed).' using errcode = 'P0001';
  end if;
  if p_payment_method = 'deferred' and p_payment_due_date is null then
    raise exception 'PAYMENT_DUE_DATE_REQUIRED: Informe a data de vencimento para pagamento adiado.' using errcode = 'P0001';
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id for update;
  if not found then
    raise exception 'NOT_FOUND: Agendamento nao encontrado.' using errcode = 'P0001';
  end if;

  v_scheduled := v_appt.appointment_date + v_appt.start_time;
  v_early := v_now_local < v_scheduled;
  if v_early then
    if coalesce(p_confirm_early_completion, false) is not true or p_actual_completion_date is null then
      raise exception 'EARLY_COMPLETION_DATE_REQUIRED: Este atendimento esta agendado para um periodo futuro. Informe e confirme a data real de conclusao antes de finalizar.' using errcode = 'P0001';
    end if;
    v_actual_date := p_actual_completion_date;
  else
    v_actual_date := coalesce(p_actual_completion_date, v_today);
  end if;
  if v_actual_date > v_today then
    raise exception 'INVALID_PARAMETERS: A data real de conclusao nao pode ser futura.' using errcode = 'P0001';
  end if;

  v_total := greatest(0, coalesce(v_appt.price_snapshot, v_appt.price, 0));
  if p_payment_method = 'deferred' then
    v_paid := 0; v_pending := v_total; v_payment_type := 'deferred';
    v_payment_status := 'pending'; v_paid_at := null; v_appt_payment_status := 'deferred';
  else
    v_paid := greatest(0, least(v_total, coalesce(p_amount_paid, v_total)));
    v_pending := greatest(0, v_total - v_paid);
    if v_paid > 0 and v_pending = 0 then
      v_payment_type := 'full'; v_payment_status := 'paid';
      v_paid_at := case when v_actual_date = v_today then now() else (v_actual_date + time '12:00') at time zone 'America/Porto_Velho' end;
      v_appt_payment_status := 'paid';
    elsif v_paid > 0 then
      v_payment_type := 'partial'; v_payment_status := 'pending';
      v_paid_at := case when v_actual_date = v_today then now() else (v_actual_date + time '12:00') at time zone 'America/Porto_Velho' end;
      v_appt_payment_status := 'partial';
    else
      v_payment_type := 'full'; v_payment_status := 'pending'; v_paid_at := null; v_appt_payment_status := 'unpaid';
    end if;
  end if;

  insert into public.payments (
    appointment_id, client_id, pre_client_id, method, payment_type, status,
    amount_paid, amount_pending, notes, paid_at, due_date
  ) values (
    v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, p_payment_method,
    v_payment_type, v_payment_status, v_paid, v_pending,
    nullif(btrim(coalesce(p_notes, '')), ''), v_paid_at,
    case when p_payment_method = 'deferred' then p_payment_due_date
         when v_pending > 0 then coalesce(p_payment_due_date, v_appt.payment_due_date) else null end
  ) returning id into v_payment_id;

  if v_paid > 0 then
    if v_appt.client_id is not null then
      select p.full_name into v_client_name from public.profiles p where p.id = v_appt.client_id;
    elsif v_appt.pre_registered_client_id is not null then
      select pc.first_name into v_client_name from public.pre_registered_clients pc where pc.id = v_appt.pre_registered_client_id;
    end if;
    insert into public.cash_transactions (
      type, category, description, amount, transaction_date, created_by, payment_id, appointment_id
    ) values (
      'income', 'Atendimento', format('Recebimento • %s', coalesce(v_client_name, 'Cliente')),
      v_paid, v_actual_date, v_actor, v_payment_id, v_appt.id
    );
  end if;

  if v_payment_status = 'paid' and v_paid > 0 then
    v_receipt := public.issue_payment_receipt(v_payment_id);
  end if;

  perform set_config('mq.audit_reason', case when v_early
    then 'Conclusao antecipada confirmada pela administracao'
    else 'Conclusao de atendimento pelo fluxo oficial' end, true);
  update public.appointments
     set status = 'completed', completed_at = now(), actual_completion_date = v_actual_date,
         completed_early = v_early, completion_payment_method = p_payment_method,
         early_completion_note = case when v_early and nullif(btrim(coalesce(p_notes, '')), '') is not null
           then left(btrim(p_notes), 500) else early_completion_note end,
         payment_status = v_appt_payment_status,
         payment_due_date = case when p_payment_method = 'deferred' then p_payment_due_date
           when v_pending > 0 then coalesce(p_payment_due_date, payment_due_date) else null end,
         updated_at = now()
   where id = v_appt.id;

  update public.admin_pendencies
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where appointment_id = v_appt.id and pendency_type = 'unresolved_past_appointment' and status = 'open';

  insert into public.audit_logs (user_id, action, resource, details)
  values (v_actor, 'appointment_completed_strict', 'appointments', jsonb_build_object(
    'appointment_id', v_appt.id, 'payment_id', v_payment_id, 'payment_method', p_payment_method,
    'payment_status', v_payment_status, 'amount_paid', v_paid, 'amount_pending', v_pending,
    'actual_completion_date', v_actual_date, 'completed_early', v_early));

  if v_appt.client_id is not null then
    if v_payment_status = 'paid' then
      v_bot_flow := 'payment_receipt';
      v_bot_msg := format('Pagamento confirmado para %s. Valor pago: R$ %s.',
        coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento'),
        to_char(v_paid, 'FM999999990D00'));
    else
      v_bot_flow := 'booking_completed_deferred';
      v_bot_msg := format('Atendimento de %s concluido. Pagamento de R$ %s ficou para outra data%s.',
        coalesce(nullif(btrim(v_appt.service_snapshot_name), ''), nullif(btrim(v_appt.service_name), ''), 'Atendimento'),
        to_char(greatest(v_pending, 0), 'FM999999990D00'),
        case when coalesce(p_payment_due_date, v_appt.payment_due_date) is not null
          then ' (vencimento ' || to_char(coalesce(p_payment_due_date, v_appt.payment_due_date), 'DD/MM/YYYY') || ')' else '' end);
    end if;
    v_bot_res := public.enqueue_gmail_push_bot_event(
      v_bot_flow, 'client_user', v_appt.client_id, null, null,
      case when v_bot_flow = 'payment_receipt' then 'Pagamento confirmado' else 'Atendimento concluido' end,
      v_bot_msg, null,
      case when v_bot_flow = 'payment_receipt' then 'Pagamento confirmado' else 'Atendimento concluido' end,
      left(v_bot_msg, 300),
      case when v_bot_flow = 'payment_receipt' then 'payments' else 'reminders' end,
      case when v_bot_flow = 'payment_receipt' then '/meus-pagamentos' else '/meus-agendamentos' end,
      jsonb_build_object('appointment_id', v_appt.id, 'payment_id', v_payment_id,
        'payment_status', v_payment_status, 'amount_paid', v_paid, 'amount_pending', v_pending,
        'due_date', coalesce(p_payment_due_date, v_appt.payment_due_date),
        'receipt_code', v_receipt ->> 'receipt_code'),
      v_bot_flow || ':' || v_payment_id
    );
  end if;

  return jsonb_build_object(
    'completed', true, 'appointment_id', v_appt.id, 'payment_id', v_payment_id,
    'actual_completion_date', v_actual_date, 'completed_early', v_early,
    'completion_payment_method', p_payment_method, 'payment_status', v_payment_status,
    'payment_type', v_payment_type, 'amount_paid', v_paid, 'amount_pending', v_pending,
    'receipt', v_receipt, 'bot_queue', v_bot_res
  );
end;
$function$;

revoke all on function public.admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text) from public, anon;
grant execute on function public.admin_complete_appointment_strict(uuid, text, numeric, date, boolean, date, text) to authenticated, service_role;

-- PARTE A.4 — REALTIME E PERMISSOES FINAIS
alter table public.appointments replica identity full;
alter table public.admin_pendencies replica identity full;
alter table public.appointment_renewal_requests replica identity full;
alter table public.payments replica identity full;
alter table public.notification_events replica identity full;
alter table public.gmail_push_bot_queue replica identity full;

do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array['appointments', 'admin_pendencies', 'appointment_renewal_requests', 'payments', 'notification_events', 'gmail_push_bot_queue'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_tbl);
    end if;
  end loop;
end $$;

grant execute on function public.sync_overdue_appointments() to authenticated, service_role;
grant execute on function public.get_eligible_push_targets(text, uuid, text) to service_role;
