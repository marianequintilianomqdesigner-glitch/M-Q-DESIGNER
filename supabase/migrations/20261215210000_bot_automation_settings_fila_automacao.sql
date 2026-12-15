-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Configuracoes do robo Gmail + Push, automacao de agendamentos e LGPD
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayavel: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Nao apaga dados. Zero funcoes pagas, zero GitHub Actions, 100% plano gratuito.
-- Nenhum texto ou rotulo usa o simbolo "&".
--
-- Contrato (nomes fixos para Backend e Frontend):
--   1. public.bot_automation_settings
--      public.admin_get_bot_settings() / public.admin_update_bot_settings(jsonb)
--   2. public.push_subscriptions.audience_role + indices
--      public.upsert_push_subscription(...) / public.get_eligible_push_targets(...)
--   3. public.gmail_push_bot_queue (bot_flow ampliado) + public.gmail_push_bot_logs
--      enqueue_gmail_push_bot_event / claim_gmail_push_bot_batch
--      mark_gmail_push_bot_result / admin_get_gmail_push_bot_status
--   4. public.sync_overdue_appointments() com enfileiramento automatico
--      public.enqueue_gmail_push_bot_appointment_status(uuid, text) (interno)
--      trigger appointments_enqueue_deadline_notice em public.appointments
--      public.admin_get_appointment_reminder_payload(uuid)
--   5. public.pre_registration_tokens.encrypted_token + pre_registered_client_id
--      public.get_or_prepare_preregistration_token(uuid)
--   6. public.admin_login_verifications (2FA admin) + public.client_access_codes
--      (codigos de acesso do cliente bloqueados para anon/authenticated)
--
-- Depende de:
--   20261207000000_infra_base_governanca.sql          (set_updated_at, audit_logs)
--   20261207010000_etapa1_profiles_auth_rls.sql       (profiles, admin_login_verifications)
--   20261208000000_etapa4_motor_agendamentos.sql      (appointments)
--   20261209000000_pre_cadastro_canais_whatsapp_instagram.sql (pre_cadastro)
--   20261209040000_push_subscriptions.sql             (push_subscriptions)
--   20261214200000_push_pwa_gmail_bot_ios.sql         (fila/logs do robo)
-- ============================================================================

-- ============================================================================
-- 1. CONFIGURACOES EDITAVEIS DO ROBO GMAIL E PUSH PWA
-- ============================================================================
create table if not exists public.bot_automation_settings (
  id uuid primary key default gen_random_uuid(),
  bot_enabled boolean not null default true,
  sender_name text not null default 'Mariane Quintiliano - Nail Designer',
  email_signature text not null default 'Atenciosamente, Equipe Mariane Quintiliano - Nail Designer',
  send_access_codes boolean not null default true,
  send_booking_confirmations boolean not null default true,
  send_booking_reminders boolean not null default true,
  reminder_hours_before integer not null default 24
    check (reminder_hours_before between 1 and 72),
  send_late_suspension_alerts boolean not null default true,
  send_deadline_cancellation_alerts boolean not null default true,
  send_direct_message_alerts boolean not null default true,
  send_payment_receipt_alerts boolean not null default true,
  template_reminder_title text not null default 'Lembrete do seu agendamento',
  template_reminder_body text not null default 'Ola, {nome_cliente}! Passando para lembrar do seu atendimento de {nome_servico} no dia {data} as {horario}.',
  template_suspended_title text not null default 'Agendamento suspenso por atraso',
  template_suspended_body text not null default 'Ola, {nome_cliente}! Seu agendamento de {nome_servico} ({data} as {horario}) foi suspenso por ultrapassar a tolerancia de atraso. Acesse o portal para fazer um novo agendamento.',
  template_deadline_cancelled_title text not null default 'Agendamento cancelado por prazo',
  template_deadline_cancelled_body text not null default 'Ola, {nome_cliente}! Seu agendamento de {nome_servico} passou do prazo permitido e foi cancelado conforme as regras do estudio. Acesse o portal para fazer um novo agendamento.',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);

comment on table public.bot_automation_settings is
  'Configuracao unica do robo Gmail + Push PWA (textos, modelos e chaves de envio). Leitura e edicao apenas para owner/admin.';

-- Registro padrao inicial (somente se a tabela estiver vazia).
insert into public.bot_automation_settings (id)
select gen_random_uuid()
where not exists (select 1 from public.bot_automation_settings);

drop trigger if exists bot_automation_settings_set_updated_at on public.bot_automation_settings;
create trigger bot_automation_settings_set_updated_at
  before update on public.bot_automation_settings
  for each row execute function public.set_updated_at();

alter table public.bot_automation_settings enable row level security;

revoke all on table public.bot_automation_settings from anon;
grant select, insert, update, delete on table public.bot_automation_settings to authenticated;
grant all on table public.bot_automation_settings to service_role;

drop policy if exists bot_automation_settings_admin_select on public.bot_automation_settings;
create policy bot_automation_settings_admin_select
  on public.bot_automation_settings for select
  to authenticated
  using (public.is_admin_or_owner());

drop policy if exists bot_automation_settings_admin_insert on public.bot_automation_settings;
create policy bot_automation_settings_admin_insert
  on public.bot_automation_settings for insert
  to authenticated
  with check (public.is_admin_or_owner());

drop policy if exists bot_automation_settings_admin_update on public.bot_automation_settings;
create policy bot_automation_settings_admin_update
  on public.bot_automation_settings for update
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists bot_automation_settings_admin_delete on public.bot_automation_settings;
create policy bot_automation_settings_admin_delete
  on public.bot_automation_settings for delete
  to authenticated
  using (public.is_admin_or_owner());

-- ---------------------------------------------------------------------------
-- 1.1 Ler configuracao do robo (owner/admin)
-- ---------------------------------------------------------------------------
create or replace function public.admin_get_bot_settings()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row public.bot_automation_settings%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver as configuracoes do robo.'
    );
  end if;

  select * into v_row
  from public.bot_automation_settings
  order by updated_at desc
  limit 1;

  if not found then
    insert into public.bot_automation_settings default values
    returning * into v_row;
  end if;

  return to_jsonb(v_row) || jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.admin_get_bot_settings() from public, anon;
grant execute on function public.admin_get_bot_settings()
  to authenticated, service_role;

comment on function public.admin_get_bot_settings() is
  'Retorna a configuracao completa do robo Gmail + Push. Somente owner/admin.';

-- ---------------------------------------------------------------------------
-- 1.2 Atualizar configuracao do robo (owner/admin) + audit_logs
-- ---------------------------------------------------------------------------
create or replace function public.admin_update_bot_settings(p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_row public.bot_automation_settings%rowtype;
  v_before jsonb;
  v_reminder integer;
  v_after jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem editar as configuracoes do robo.'
    );
  end if;

  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Envie um objeto JSON com as configuracoes.'
    );
  end if;

  select * into v_row
  from public.bot_automation_settings
  order by updated_at desc
  limit 1
  for update;

  if not found then
    insert into public.bot_automation_settings default values
    returning * into v_row;
  end if;

  v_before := to_jsonb(v_row);

  if p_settings ? 'reminder_hours_before' then
    begin
      v_reminder := (p_settings->>'reminder_hours_before')::integer;
    exception when others then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_reminder_hours',
        'message', 'reminder_hours_before deve ser um numero inteiro entre 1 e 72.'
      );
    end;
    if v_reminder is null or v_reminder < 1 or v_reminder > 72 then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_reminder_hours',
        'message', 'reminder_hours_before deve ficar entre 1 e 72 horas.'
      );
    end if;
  end if;

  update public.bot_automation_settings
     set bot_enabled = case when jsonb_typeof(p_settings->'bot_enabled') = 'boolean'
                            then (p_settings->>'bot_enabled')::boolean else bot_enabled end,
         sender_name = case when jsonb_typeof(p_settings->'sender_name') = 'string'
                             and btrim(p_settings->>'sender_name') <> ''
                            then btrim(p_settings->>'sender_name') else sender_name end,
         email_signature = case when jsonb_typeof(p_settings->'email_signature') = 'string'
                                 and btrim(p_settings->>'email_signature') <> ''
                                then btrim(p_settings->>'email_signature') else email_signature end,
         send_access_codes = case when jsonb_typeof(p_settings->'send_access_codes') = 'boolean'
                                  then (p_settings->>'send_access_codes')::boolean else send_access_codes end,
         send_booking_confirmations = case when jsonb_typeof(p_settings->'send_booking_confirmations') = 'boolean'
                                           then (p_settings->>'send_booking_confirmations')::boolean else send_booking_confirmations end,
         send_booking_reminders = case when jsonb_typeof(p_settings->'send_booking_reminders') = 'boolean'
                                       then (p_settings->>'send_booking_reminders')::boolean else send_booking_reminders end,
         reminder_hours_before = coalesce(v_reminder, reminder_hours_before),
         send_late_suspension_alerts = case when jsonb_typeof(p_settings->'send_late_suspension_alerts') = 'boolean'
                                            then (p_settings->>'send_late_suspension_alerts')::boolean else send_late_suspension_alerts end,
         send_deadline_cancellation_alerts = case when jsonb_typeof(p_settings->'send_deadline_cancellation_alerts') = 'boolean'
                                                  then (p_settings->>'send_deadline_cancellation_alerts')::boolean else send_deadline_cancellation_alerts end,
         send_direct_message_alerts = case when jsonb_typeof(p_settings->'send_direct_message_alerts') = 'boolean'
                                           then (p_settings->>'send_direct_message_alerts')::boolean else send_direct_message_alerts end,
         send_payment_receipt_alerts = case when jsonb_typeof(p_settings->'send_payment_receipt_alerts') = 'boolean'
                                            then (p_settings->>'send_payment_receipt_alerts')::boolean else send_payment_receipt_alerts end,
         template_reminder_title = case when jsonb_typeof(p_settings->'template_reminder_title') = 'string'
                                        and btrim(p_settings->>'template_reminder_title') <> ''
                                       then btrim(p_settings->>'template_reminder_title') else template_reminder_title end,
         template_reminder_body = case when jsonb_typeof(p_settings->'template_reminder_body') = 'string'
                                       and btrim(p_settings->>'template_reminder_body') <> ''
                                      then btrim(p_settings->>'template_reminder_body') else template_reminder_body end,
         template_suspended_title = case when jsonb_typeof(p_settings->'template_suspended_title') = 'string'
                                         and btrim(p_settings->>'template_suspended_title') <> ''
                                        then btrim(p_settings->>'template_suspended_title') else template_suspended_title end,
         template_suspended_body = case when jsonb_typeof(p_settings->'template_suspended_body') = 'string'
                                        and btrim(p_settings->>'template_suspended_body') <> ''
                                       then btrim(p_settings->>'template_suspended_body') else template_suspended_body end,
         template_deadline_cancelled_title = case when jsonb_typeof(p_settings->'template_deadline_cancelled_title') = 'string'
                                                  and btrim(p_settings->>'template_deadline_cancelled_title') <> ''
                                                 then btrim(p_settings->>'template_deadline_cancelled_title') else template_deadline_cancelled_title end,
         template_deadline_cancelled_body = case when jsonb_typeof(p_settings->'template_deadline_cancelled_body') = 'string'
                                                 and btrim(p_settings->>'template_deadline_cancelled_body') <> ''
                                                then btrim(p_settings->>'template_deadline_cancelled_body') else template_deadline_cancelled_body end,
         updated_at = now(),
         updated_by = v_actor
   where id = v_row.id
  returning * into v_row;

  v_after := to_jsonb(v_row);

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'bot_settings_updated',
    'bot_automation_settings',
    jsonb_build_object(
      'settings_id', v_row.id,
      'before', v_before,
      'after', v_after
    )
  );

  return v_after || jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.admin_update_bot_settings(jsonb) from public, anon;
grant execute on function public.admin_update_bot_settings(jsonb)
  to authenticated, service_role;

comment on function public.admin_update_bot_settings(jsonb) is
  'Atualiza a configuracao do robo Gmail + Push, registra audit_logs e retorna o registro atualizado. Somente owner/admin.';

-- ============================================================================
-- 2. PUSH PWA INTELIGENTE — ISOLAMENTO POR PESSOA E POR PERFIL
-- ============================================================================
-- Ja garantido por 20261214200000_push_pwa_gmail_bot_ios.sql. Reaplicado aqui
-- de forma idempotente para confirmar o contrato completo.

alter table public.push_subscriptions
  add column if not exists audience_role text not null default 'client';

alter table public.push_subscriptions
  drop constraint if exists push_subscriptions_audience_role_check;
alter table public.push_subscriptions
  add constraint push_subscriptions_audience_role_check
  check (audience_role in ('client', 'admin'));

create index if not exists push_subscriptions_user_audience_idx
  on public.push_subscriptions (user_id, audience_role, is_enabled);
create index if not exists push_subscriptions_audience_idx
  on public.push_subscriptions (audience_role, is_enabled);

create or replace function public.upsert_push_subscription(
  p_device_fingerprint text,
  p_device_type text,
  p_device_label text,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_preferences jsonb default null,
  p_sound_enabled boolean default true,
  p_user_agent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_type text := lower(btrim(coalesce(p_device_type, '')));
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_label text := btrim(coalesce(p_device_label, ''));
  v_prefs jsonb;
  v_audience_role text := 'client';
  v_role text;
  v_row public.push_subscriptions%rowtype;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if v_type not in ('android_pwa','android_web','ios_pwa','ios_web','desktop_pwa','desktop_web') then
    return jsonb_build_object('ok', false, 'code', 'invalid_device_type', 'message', 'Tipo de dispositivo invalido.');
  end if;
  if v_fingerprint = '' or v_label = ''
     or btrim(coalesce(p_endpoint, '')) = ''
     or btrim(coalesce(p_p256dh, '')) = ''
     or btrim(coalesce(p_auth, '')) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Dados da inscricao de push incompletos.');
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  if v_role in ('owner', 'admin') then
    v_audience_role := 'admin';
  else
    v_audience_role := 'client';
  end if;

  v_prefs := '{"new_booking": true, "cancellations": true, "reschedules": true, "late_suspensions": true, "renewal_requests": true, "payments": true, "reminders": true}'::jsonb
    || coalesce(p_preferences, '{}'::jsonb);

  -- Impede vazamento de push ao trocar de conta no mesmo aparelho.
  delete from public.push_subscriptions
   where endpoint = btrim(p_endpoint)
     and user_id <> v_actor;

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label,
    endpoint, p256dh, auth, preferences, sound_enabled,
    permission_state, user_agent, is_enabled, audience_role, last_seen_at
  ) values (
    v_actor, v_fingerprint, v_type, v_label,
    btrim(p_endpoint), btrim(p_p256dh), btrim(p_auth), v_prefs,
    coalesce(p_sound_enabled, true), 'granted',
    nullif(btrim(coalesce(p_user_agent, '')), ''), true, v_audience_role, now()
  )
  on conflict (user_id, device_fingerprint) do update
    set device_type = excluded.device_type,
        device_label = excluded.device_label,
        endpoint = excluded.endpoint,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        preferences = excluded.preferences,
        sound_enabled = excluded.sound_enabled,
        permission_state = 'granted',
        user_agent = excluded.user_agent,
        is_enabled = true,
        audience_role = excluded.audience_role,
        last_seen_at = now(),
        updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'ok', true, 'id', v_row.id,
    'device_fingerprint', v_row.device_fingerprint,
    'device_type', v_row.device_type,
    'device_label', v_row.device_label,
    'audience_role', v_row.audience_role,
    'is_enabled', v_row.is_enabled,
    'sound_enabled', v_row.sound_enabled,
    'preferences', v_row.preferences,
    'permission_state', v_row.permission_state,
    'last_seen_at', v_row.last_seen_at
  );
end;
$function$;

revoke all on function public.upsert_push_subscription(text, text, text, text, text, text, jsonb, boolean, text)
  from public, anon;
grant execute on function public.upsert_push_subscription(text, text, text, text, text, text, jsonb, boolean, text)
  to authenticated, service_role;

create or replace function public.get_eligible_push_targets(
  p_target_scope text,
  p_target_user_id uuid default null,
  p_category text default 'general'
)
returns table (
  subscription_id uuid,
  user_id uuid,
  audience_role text,
  endpoint text,
  p256dh text,
  auth text,
  sound_enabled boolean
)
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_scope text := lower(btrim(coalesce(p_target_scope, '')));
  v_category text := lower(btrim(coalesce(p_category, 'general')));
begin
  if v_scope = 'admin_only' then
    return query
    select ps.id, ps.user_id, ps.audience_role, ps.endpoint, ps.p256dh, ps.auth, ps.sound_enabled
    from public.push_subscriptions ps
    join public.profiles p on p.id = ps.user_id
    where ps.audience_role = 'admin'
      and ps.is_enabled = true
      and p.role in ('owner', 'admin')
      and coalesce(p.is_active, true) = true
      and (v_category in ('', 'general') or ps.preferences is null or ps.preferences ->> v_category is distinct from 'false')
    order by ps.last_seen_at desc;
    return;
  end if;

  if v_scope = 'client_user' then
    if p_target_user_id is null then
      return;
    end if;
    return query
    select ps.id, ps.user_id, ps.audience_role, ps.endpoint, ps.p256dh, ps.auth, ps.sound_enabled
    from public.push_subscriptions ps
    join public.profiles p on p.id = ps.user_id
    where ps.user_id = p_target_user_id
      and ps.audience_role = 'client'
      and ps.is_enabled = true
      and p.role = 'client'
      and (v_category in ('', 'general') or ps.preferences is null or ps.preferences ->> v_category is distinct from 'false')
    order by ps.last_seen_at desc;
    return;
  end if;

  return;
end;
$function$;

revoke all on function public.get_eligible_push_targets(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.get_eligible_push_targets(text, uuid, text)
  to service_role;

-- ============================================================================
-- 3. FILA E LOGS DO ROBO GMAIL E PUSH PWA
-- ============================================================================
alter table public.gmail_push_bot_queue
  drop constraint if exists gmail_push_bot_queue_bot_flow_check;
alter table public.gmail_push_bot_queue
  add constraint gmail_push_bot_queue_bot_flow_check
  check (bot_flow in (
    'first_login_code',
    'admin_login_code',
    'password_reset_code',
    'booking_confirmed',
    'booking_reminder',
    'booking_cancelled',
    'booking_rescheduled',
    'booking_suspended_late',
    'booking_deadline_cancelled',
    'booking_missed_deadline',
    'appointment_reminder',
    'renewal_requested',
    'renewal_decided',
    'direct_message',
    'payment_receipt',
    'account_moderation'
  ));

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
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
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
  v_subject text;
  v_text text;
  v_push_title text;
  v_push_body text;
  v_id uuid;
begin
  if v_flow not in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled',
    'booking_rescheduled', 'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided', 'direct_message',
    'payment_receipt', 'account_moderation'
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
    push_title, push_body, push_category, action_url, payload
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text, nullif(btrim(coalesce(p_email_body_html, '')), ''),
    v_push_title, v_push_body, lower(btrim(coalesce(p_push_category, 'general'))),
    nullif(btrim(coalesce(p_action_url, '')), ''), coalesce(p_payload, '{}'::jsonb)
  ) returning id into v_id;

  return jsonb_build_object(
    'ok', true, 'queue_id', v_id, 'bot_flow', v_flow,
    'target_scope', v_scope, 'recipient_user_id', v_user, 'status', 'queued'
  );
end;
$function$;

revoke all on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb)
  to authenticated, service_role;

create or replace function public.claim_gmail_push_bot_batch(p_limit integer default 10)
returns setof public.gmail_push_bot_queue
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 50));
begin
  return query
  with picked as (
    select q.id
    from public.gmail_push_bot_queue q
    where q.status = 'queued'
      and q.next_attempt_at <= now()
      and q.attempts < q.max_attempts
    order by q.next_attempt_at asc, q.created_at asc
    limit v_limit
    for update skip locked
  )
  update public.gmail_push_bot_queue q
     set status = 'processing',
         attempts = q.attempts + 1,
         processed_at = now(),
         last_error = null
    from picked
   where q.id = picked.id
  returning q.*;
end;
$function$;

revoke all on function public.claim_gmail_push_bot_batch(integer)
  from public, anon, authenticated;
grant execute on function public.claim_gmail_push_bot_batch(integer)
  to service_role;

create or replace function public.mark_gmail_push_bot_result(
  p_queue_id uuid,
  p_status text,
  p_last_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_row public.gmail_push_bot_queue%rowtype;
  v_error text := nullif(btrim(coalesce(p_last_error, '')), '');
begin
  if p_queue_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o evento da fila.');
  end if;
  if v_status not in ('sent', 'failed', 'cancelled') then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Status invalido. Use sent, failed ou cancelled.');
  end if;

  select * into v_row from public.gmail_push_bot_queue q where q.id = p_queue_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Evento da fila nao encontrado.');
  end if;

  if v_status = 'failed' and v_row.attempts < v_row.max_attempts then
    update public.gmail_push_bot_queue
       set status = 'queued',
           last_error = left(coalesce(v_error, 'Falha no envio.'), 500),
           next_attempt_at = now() + make_interval(mins => least(60, greatest(1, v_row.attempts * 2)))
     where id = p_queue_id
    returning * into v_row;
  else
    update public.gmail_push_bot_queue
       set status = v_status,
           last_error = left(v_error, 500),
           processed_at = now()
     where id = p_queue_id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'ok', true, 'queue_id', v_row.id, 'status', v_row.status,
    'attempts', v_row.attempts, 'next_attempt_at', v_row.next_attempt_at
  );
end;
$function$;

revoke all on function public.mark_gmail_push_bot_result(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.mark_gmail_push_bot_result(uuid, text, text)
  to service_role;

-- admin_get_gmail_push_bot_status() permanece como esta em producao
-- (SECURITY DEFINER, valida is_admin_or_owner(), executavel por authenticated).

-- ============================================================================
-- 4. AUTOMACAO INTELIGENTE DE AGENDAMENTOS
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 4.1 Helper interno: enfileira aviso de status para cliente cadastrado
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_gmail_push_bot_appointment_status(
  p_appointment_id uuid,
  p_flow text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_appt public.appointments%rowtype;
  v_settings public.bot_automation_settings%rowtype;
  v_profile public.profiles%rowtype;
  v_service_name text;
  v_client_name text;
  v_date text;
  v_time text;
  v_title text;
  v_body text;
  v_push_category text;
  v_action_url text := '/meus-agendamentos';
  v_id uuid;
begin
  if p_appointment_id is null or p_flow not in ('booking_suspended_late', 'booking_deadline_cancelled') then
    return null;
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id;
  if not found or v_appt.client_id is null then
    return null;
  end if;

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then
    insert into public.bot_automation_settings default values returning * into v_settings;
  end if;

  if coalesce(v_settings.bot_enabled, true) = false then
    return null;
  end if;

  if p_flow = 'booking_suspended_late' then
    if coalesce(v_settings.send_late_suspension_alerts, true) = false then
      return null;
    end if;
    v_title := v_settings.template_suspended_title;
    v_body := v_settings.template_suspended_body;
    v_push_category := 'late_suspensions';
  else
    if coalesce(v_settings.send_deadline_cancellation_alerts, true) = false then
      return null;
    end if;
    v_title := v_settings.template_deadline_cancelled_title;
    v_body := v_settings.template_deadline_cancelled_body;
    v_push_category := 'cancellations';
  end if;

  select * into v_profile from public.profiles p where p.id = v_appt.client_id;
  v_client_name := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');

  select nullif(btrim(s.name), '') into v_service_name
  from public.services s where s.id = v_appt.service_id;
  v_service_name := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    v_service_name,
    'Atendimento'
  );

  v_date := to_char(coalesce(v_appt.appointment_date, v_appt.scheduled_date), 'DD/MM/YYYY');
  v_time := to_char(v_appt.start_time, 'HH24:MI');

  v_title := replace(replace(replace(replace(coalesce(v_title, ''),
    '{nome_cliente}', v_client_name), '{nome_servico}', v_service_name), '{data}', v_date), '{horario}', v_time);
  v_body := replace(replace(replace(replace(coalesce(v_body, ''),
    '{nome_cliente}', v_client_name), '{nome_servico}', v_service_name), '{data}', v_date), '{horario}', v_time);

  -- Nao repete o mesmo aviso para o mesmo agendamento.
  select q.id into v_id
  from public.gmail_push_bot_queue q
  where q.bot_flow = p_flow
    and q.recipient_user_id = v_appt.client_id
    and q.payload->>'appointment_id' = v_appt.id::text
    and q.status in ('queued', 'processing', 'sent')
  order by q.created_at desc
  limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, push_title, push_body, push_category, action_url, payload
  ) values (
    p_flow, 'client_user', v_appt.client_id,
    nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
    v_client_name,
    v_title,
    v_body || E'\n\n' || coalesce(v_settings.email_signature, ''),
    v_title,
    left(v_body, 300),
    v_push_category,
    v_action_url,
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'status', v_appt.status
    )
  ) returning id into v_id;

  return v_id;
end;
$function$;

revoke all on function public.enqueue_gmail_push_bot_appointment_status(uuid, text)
  from public, anon, authenticated;
grant execute on function public.enqueue_gmail_push_bot_appointment_status(uuid, text)
  to service_role;

comment on function public.enqueue_gmail_push_bot_appointment_status(uuid, text) is
  'Helper interno: enfileira booking_suspended_late ou booking_deadline_cancelled para cliente cadastrado usando os textos de bot_automation_settings.';

-- ---------------------------------------------------------------------------
-- 4.2 sync_overdue_appointments: suspensao por atraso enfileira o aviso
-- ---------------------------------------------------------------------------
create or replace function public.sync_overdue_appointments()
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tolerance integer;
  v_row record;
  v_count integer := 0;
begin
  select coalesce(bs.late_tolerance_minutes, 15) into v_tolerance
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_tolerance := coalesce(v_tolerance, 15);

  for v_row in
    select a.id, a.booking_code, a.appointment_date, a.start_time, a.client_id, a.pre_registered_client_id
    from public.appointments a
    where a.status = 'confirmed'
      and (((a.appointment_date + a.start_time) at time zone 'America/Manaus') + make_interval(mins => v_tolerance)) < now()
    for update skip locked
  loop
    perform set_config('mq.audit_reason', format('Suspenso automaticamente: tolerancia de %s minutos excedida', v_tolerance), true);

    update public.appointments
       set status = 'suspended',
           suspended_at = now()
     where id = v_row.id;

    insert into public.notification_events (recipient_role, event_type, title, message, metadata)
    values ('admin', 'appointment_suspended_late', 'Agendamento suspenso por atraso',
      format('A reserva %s de %s as %s foi suspensa por atraso acima da tolerancia.',
        coalesce(v_row.booking_code, v_row.id::text),
        to_char(v_row.appointment_date, 'DD/MM/YYYY'),
        to_char(v_row.start_time, 'HH24:MI')),
      jsonb_build_object(
        'appointment_id', v_row.id, 'booking_code', v_row.booking_code,
        'client_id', v_row.client_id, 'pre_client_id', v_row.pre_registered_client_id,
        'late_tolerance_minutes', v_tolerance, 'suspended_at', now()));

    if v_row.client_id is not null then
      begin
        perform public.enqueue_gmail_push_bot_appointment_status(v_row.id, 'booking_suspended_late');
      exception when others then
        raise warning 'Falha ao enfileirar aviso de suspensao para %: %', v_row.id, sqlerrm;
      end;
    end if;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 4.3 Cancelamento por prazo / apos suspensao: trigger em appointments
-- ---------------------------------------------------------------------------
create or replace function public.trg_appointments_enqueue_deadline_notice()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if new.client_id is null then
    return new;
  end if;
  if old.status is not distinct from new.status then
    return new;
  end if;

  if new.status in ('missed_deadline', 'cancelled_after_suspension') then
    begin
      perform public.enqueue_gmail_push_bot_appointment_status(new.id, 'booking_deadline_cancelled');
    exception when others then
      raise warning 'Falha ao enfileirar aviso de cancelamento por prazo para %: %', new.id, sqlerrm;
    end;
  end if;

  return new;
end;
$function$;

drop trigger if exists appointments_enqueue_deadline_notice on public.appointments;
create trigger appointments_enqueue_deadline_notice
  after update of status on public.appointments
  for each row
  execute function public.trg_appointments_enqueue_deadline_notice();

-- ---------------------------------------------------------------------------
-- 4.4 Payload de lembrete do agendamento (owner/admin), com client_email
-- ---------------------------------------------------------------------------
create or replace function public.admin_get_appointment_reminder_payload(p_appointment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_settings public.business_settings%rowtype;
  v_service public.services%rowtype;
  v_client public.profiles%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_client_type text;
  v_name text;
  v_email text := null;
  v_phone text;
  v_channel text := 'whatsapp';
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem preparar lembretes.');
  end if;

  if p_appointment_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o agendamento.');
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
    and a.deleted_at is null;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Agendamento nao encontrado.');
  end if;

  if v_appt.service_id is not null then
    select * into v_service from public.services s where s.id = v_appt.service_id;
  end if;

  select * into v_settings
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  if v_appt.client_id is not null then
    v_client_type := 'registered';
    select * into v_client from public.profiles p where p.id = v_appt.client_id;
    v_name := coalesce(nullif(btrim(v_client.full_name), ''), 'Cliente');
    v_email := nullif(lower(btrim(coalesce(v_client.email, ''))), '');
    v_phone := regexp_replace(coalesce(v_client.phone, ''), '[^0-9]', '', 'g');
    v_channel := 'whatsapp';
  elsif v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select * into v_pre from public.pre_registered_clients pc where pc.id = v_appt.pre_registered_client_id;
    v_name := coalesce(nullif(btrim(v_pre.first_name), ''), 'Cliente');
    v_phone := regexp_replace(coalesce(v_pre.phone, ''), '[^0-9]', '', 'g');
    v_channel := coalesce(v_pre.contact_channel, 'whatsapp');
  else
    return jsonb_build_object('ok', false, 'code', 'missing_client', 'message', 'O agendamento nao tem cliente vinculado.');
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'appointment_reminder_prepared',
    'appointments',
    jsonb_build_object('appointment_id', v_appt.id, 'client_type', v_client_type, 'contact_channel', v_channel)
  );

  return jsonb_build_object(
    'ok', true,
    'appointment_id', v_appt.id,
    'booking_code', v_appt.booking_code,
    'status', v_appt.status,
    'client_type', v_client_type,
    'client_id', v_appt.client_id,
    'pre_client_id', v_appt.pre_registered_client_id,
    'contact_channel', v_channel,
    'client_name', v_name,
    'client_email', v_email,
    'client_phone', v_phone,
    'service_name', coalesce(
      nullif(btrim(v_appt.service_snapshot_name), ''),
      nullif(btrim(v_appt.service_name), ''),
      nullif(btrim(v_service.name), ''),
      'Atendimento'
    ),
    'duration_minutes', v_appt.duration_minutes,
    'appointment_date', coalesce(v_appt.appointment_date, v_appt.scheduled_date),
    'start_time', v_appt.start_time,
    'end_time', v_appt.end_time,
    'period', v_appt.period,
    'price', coalesce(v_appt.price_snapshot, v_appt.price),
    'late_tolerance_minutes', coalesce(v_appt.late_tolerance_snapshot_minutes, v_settings.late_tolerance_minutes, 15),
    'cancellation_limit_hours', coalesce(v_settings.cancellation_limit_hours, 24),
    'settings', jsonb_build_object(
      'studio_name', coalesce(nullif(btrim(v_settings.studio_name), ''), 'Mariane Quintiliano | Nail Designer'),
      'phone_whatsapp', coalesce(nullif(btrim(v_settings.phone_whatsapp), ''), '5569993626777'),
      'whatsapp_official_link', coalesce(nullif(btrim(v_settings.whatsapp_official_link), ''), 'https://wa.me/message/HAYNZGWGHWPUM1'),
      'late_tolerance_minutes', coalesce(v_settings.late_tolerance_minutes, 15),
      'cancellation_limit_hours', coalesce(v_settings.cancellation_limit_hours, 24)
    )
  );
end;
$function$;

revoke all on function public.admin_get_appointment_reminder_payload(uuid)
  from public, anon;
grant execute on function public.admin_get_appointment_reminder_payload(uuid)
  to authenticated, service_role;

-- ============================================================================
-- 5. LINK UNICO REUTILIZAVEL DE PRE-CADASTRO (WHATSAPP E INSTAGRAM)
-- ============================================================================
-- pre_registration_tokens.encrypted_token e pre_registered_client_id ja
-- existem. A funcao nao exige phone preenchido: funciona para WhatsApp
-- (phone preenchido) e Instagram (phone IS NULL).

create or replace function public.get_or_prepare_preregistration_token(p_pre_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_pre public.pre_registered_clients%rowtype;
  v_token public.pre_registration_tokens%rowtype;
  v_found boolean := false;
  v_appointment jsonb := null;
  v_settings jsonb;
begin
  if p_pre_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters');
  end if;

  select * into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  update public.pre_registration_tokens t
     set status = 'expired'
   where t.pre_registered_client_id = p_pre_client_id
     and t.status = 'active'
     and t.used_at is null
     and t.expires_at <= now();

  select * into v_token
  from public.pre_registration_tokens t
  where t.pre_registered_client_id = p_pre_client_id
    and t.status = 'active'
    and t.used_at is null
    and t.expires_at > now()
    and t.encrypted_token is not null
  order by t.expires_at desc
  limit 1;

  v_found := found;

  select jsonb_build_object(
    'id', a.id,
    'booking_code', a.booking_code,
    'service_name', coalesce(a.service_snapshot_name, a.service_name),
    'appointment_date', coalesce(a.appointment_date, a.scheduled_date),
    'start_time', a.start_time,
    'end_time', a.end_time,
    'period', a.period,
    'status', a.status,
    'price', coalesce(a.price_snapshot, a.price),
    'late_tolerance_minutes', coalesce(a.late_tolerance_snapshot_minutes, 15)
  )
  into v_appointment
  from public.appointments a
  where a.pre_registered_client_id = p_pre_client_id
    and a.status in ('pending', 'confirmed', 'suspended')
  order by coalesce(a.appointment_date, a.scheduled_date), a.start_time
  limit 1;

  select jsonb_build_object(
    'late_tolerance_minutes', coalesce(bs.late_tolerance_minutes, 15),
    'phone_whatsapp', coalesce(nullif(btrim(bs.phone_whatsapp), ''), '5569993626777'),
    'whatsapp_official_link', coalesce(nullif(btrim(bs.whatsapp_official_link), ''), 'https://wa.me/message/HAYNZGWGHWPUM1'),
    'studio_name', coalesce(nullif(btrim(bs.studio_name), ''), 'Mariane Quintiliano - Nail Designer')
  )
  into v_settings
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  return jsonb_build_object(
    'ok', true,
    'has_existing_token', v_found,
    'token_id', case when v_found then v_token.id else null end,
    'encrypted_token', case when v_found then v_token.encrypted_token else null end,
    'expires_at', case when v_found then v_token.expires_at else null end,
    'pre_client', jsonb_build_object(
      'id', v_pre.id,
      'first_name', v_pre.first_name,
      'phone', v_pre.phone,
      'contact_channel', v_pre.contact_channel,
      'status', v_pre.status,
      'claimed_user_id', v_pre.claimed_user_id
    ),
    'appointment', v_appointment,
    'settings', coalesce(v_settings, '{}'::jsonb)
  );
end;
$function$;

revoke all on function public.get_or_prepare_preregistration_token(uuid)
  from public, anon, authenticated;
grant execute on function public.get_or_prepare_preregistration_token(uuid)
  to service_role;

comment on function public.get_or_prepare_preregistration_token(uuid) is
  'Busca pre_registered_clients + agendamento ativo + business_settings. Reaproveita o mesmo link (encrypted_token) enquanto o token estiver active e valido. Funciona com phone preenchido (WhatsApp) e phone IS NULL (Instagram).';

-- ============================================================================
-- 6. CODIGOS DE ACESSO (CLIENTE E ADMIN)
-- ============================================================================
-- public.admin_login_verifications (2FA do Admin) ja existe em producao.
-- public.client_access_codes: codigos de acesso do cliente, bloqueado para
-- anon/authenticated (somente service_role no Backend).
create table if not exists public.client_access_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  purpose text not null check (purpose in ('first_login', 'password_reset')),
  code_hash text not null,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists client_access_codes_user_purpose_idx
  on public.client_access_codes (user_id, purpose, created_at desc);

alter table public.client_access_codes enable row level security;
revoke all on table public.client_access_codes from anon, authenticated;
grant all on table public.client_access_codes to service_role;

comment on table public.client_access_codes is
  'Codigos de acesso do cliente (first_login, password_reset) enviados por Gmail SMTP e Push PWA. RLS sem politicas para anon/authenticated: uso exclusivo do Backend com service_role.';

-- ============================================================================
-- 7. CONFIRMACAO DE GRANTS DAS RPCS DE ADMIN
-- ============================================================================
revoke all on function public.admin_get_gmail_push_bot_status() from public, anon;
grant execute on function public.admin_get_gmail_push_bot_status()
  to authenticated, service_role;
