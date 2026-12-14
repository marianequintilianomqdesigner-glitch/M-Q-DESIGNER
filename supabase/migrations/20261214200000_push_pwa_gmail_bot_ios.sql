-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Push PWA por perfil, robô Gmail + Push e preferência de canal no iOS
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Não apaga dados. 100% plano gratuito: sem extensão, sem cron, sem Edge
-- Function paga. O disparo real fica nas Serverless Functions da Vercel.
--
-- Contrato (nomes fixos para Backend e Frontend):
--   1. push_subscriptions.audience_role + índices
--      upsert_push_subscription(...)        (audience_role derivado de profiles)
--      get_eligible_push_targets(...)       (service_role)
--   2. profiles.ios_preferred_channel / ios_channel_chosen_at
--      set_my_ios_channel_preference(text)
--   3. gmail_push_bot_queue / gmail_push_bot_logs
--      enqueue_gmail_push_bot_event(...)
--      claim_gmail_push_bot_batch(int)
--      mark_gmail_push_bot_result(uuid, text, text)
--      admin_get_gmail_push_bot_status()
--   4. pre_registered_clients / pre_registration_tokens sem alteração
--
-- Depende de:
--   20261207000000_infra_base_governanca.sql      (set_updated_at, audit_logs)
--   20261207010000_etapa1_profiles_auth_rls.sql   (profiles)
--   20261209040000_push_subscriptions.sql         (push_subscriptions)
--   20261209000000_pre_cadastro_canais_whatsapp_instagram.sql
--   20261214010000_consolidacao_financeiro_perfil_rls.sql (is_admin_or_owner)
-- ============================================================================

-- ============================================================================
-- 1. PUSH PWA INTELIGENTE — ISOLAMENTO POR PESSOA E POR PERFIL
-- ============================================================================
alter table public.push_subscriptions
  add column if not exists audience_role text not null default 'client';

alter table public.push_subscriptions
  drop constraint if exists push_subscriptions_audience_role_check;
alter table public.push_subscriptions
  add constraint push_subscriptions_audience_role_check
  check (audience_role in ('client', 'admin'));

-- Corrige inscrições antigas: staff cadastrado antes desta coluna vira 'admin'.
update public.push_subscriptions ps
   set audience_role = 'admin'
  from public.profiles p
 where p.id = ps.user_id
   and p.role in ('owner', 'admin')
   and ps.audience_role is distinct from 'admin';

create index if not exists push_subscriptions_user_audience_idx
  on public.push_subscriptions (user_id, audience_role, is_enabled);

create index if not exists push_subscriptions_audience_idx
  on public.push_subscriptions (audience_role, is_enabled);

comment on column public.push_subscriptions.audience_role is
  'Perfil dono do dispositivo: client ou admin. Derivado de profiles.role na RPC upsert_push_subscription.';

-- ---------------------------------------------------------------------------
-- 1.1 Salvar / atualizar inscrição de push do próprio usuário
-- ---------------------------------------------------------------------------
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
    return jsonb_build_object(
      'ok', false, 'code', 'unauthenticated',
      'message', 'É necessário estar autenticado.'
    );
  end if;

  if v_type not in (
    'android_pwa', 'android_web', 'ios_pwa', 'ios_web',
    'desktop_pwa', 'desktop_web'
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_device_type',
      'message', 'Tipo de dispositivo inválido.'
    );
  end if;

  if v_fingerprint = '' or v_label = ''
     or btrim(coalesce(p_endpoint, '')) = ''
     or btrim(coalesce(p_p256dh, '')) = ''
     or btrim(coalesce(p_auth, '')) = '' then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Dados da inscrição de push incompletos.'
    );
  end if;

  -- O perfil vem da fonte de verdade: profiles. Nunca do pedido do cliente.
  select p.role into v_role
  from public.profiles p
  where p.id = v_actor;

  if v_role in ('owner', 'admin') then
    v_audience_role := 'admin';
  else
    v_audience_role := 'client';
  end if;

  v_prefs := '{
    "new_booking": true,
    "cancellations": true,
    "reschedules": true,
    "late_suspensions": true,
    "renewal_requests": true,
    "payments": true,
    "reminders": true
  }'::jsonb || coalesce(p_preferences, '{}'::jsonb);

  -- O mesmo endpoint pertence a um dispositivo: não deixa duplicar em outra conta.
  -- Evita empurrar push de uma pessoa para o aparelho de outra.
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
    'ok', true,
    'id', v_row.id,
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

revoke execute on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) from public, anon;
grant execute on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) to authenticated, service_role;

comment on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) is
  'Salva a inscrição de push do dispositivo do usuário autenticado, grava audience_role lido de profiles e remove o mesmo endpoint de outras contas.';

-- ---------------------------------------------------------------------------
-- 1.2 Alvos elegíveis de push (somente Backend com Service Role)
-- ---------------------------------------------------------------------------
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
    select ps.id, ps.user_id, ps.audience_role,
           ps.endpoint, ps.p256dh, ps.auth, ps.sound_enabled
    from public.push_subscriptions ps
    join public.profiles p on p.id = ps.user_id
    where ps.audience_role = 'admin'
      and ps.is_enabled = true
      and p.role in ('owner', 'admin')
      and coalesce(p.is_active, true) = true
      and (
        v_category in ('', 'general')
        or ps.preferences is null
        or ps.preferences ->> v_category is distinct from 'false'
      )
    order by ps.last_seen_at desc;
    return;
  end if;

  if v_scope = 'client_user' then
    if p_target_user_id is null then
      return;
    end if;

    return query
    select ps.id, ps.user_id, ps.audience_role,
           ps.endpoint, ps.p256dh, ps.auth, ps.sound_enabled
    from public.push_subscriptions ps
    join public.profiles p on p.id = ps.user_id
    where ps.user_id = p_target_user_id
      and ps.audience_role = 'client'
      and ps.is_enabled = true
      and p.role = 'client'
      and (
        v_category in ('', 'general')
        or ps.preferences is null
        or ps.preferences ->> v_category is distinct from 'false'
      )
    order by ps.last_seen_at desc;
    return;
  end if;

  -- Qualquer outro escopo não retorna ninguém.
  return;
end;
$function$;

revoke all on function public.get_eligible_push_targets(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.get_eligible_push_targets(text, uuid, text)
  to service_role;

comment on function public.get_eligible_push_targets(text, uuid, text) is
  'Retorna somente inscrições elegíveis: admin_only para equipe ativa, client_user para uma cliente específica. Uso exclusivo do Service Role.';

comment on column public.push_subscriptions.preferences is
  'Liga/desliga por categoria. Chave ausente ou diferente de false mantém a categoria ativa.';

-- ============================================================================
-- 2. PREFERÊNCIA DE CANAL NO LOGIN DE DISPOSITIVOS iOS
-- ============================================================================
alter table public.profiles
  add column if not exists ios_preferred_channel text;

alter table public.profiles
  add column if not exists ios_channel_chosen_at timestamptz;

alter table public.profiles
  drop constraint if exists profiles_ios_preferred_channel_check;
alter table public.profiles
  add constraint profiles_ios_preferred_channel_check
  check (
    ios_preferred_channel is null
    or ios_preferred_channel in ('gmail', 'pwa_push')
  );

comment on column public.profiles.ios_preferred_channel is
  'Canal escolhido no login de aparelho iOS: gmail ou pwa_push. NULL = ainda não escolheu.';

comment on column public.profiles.ios_channel_chosen_at is
  'Momento da escolha do canal iOS. NULL = ainda não escolheu.';

create or replace function public.set_my_ios_channel_preference(p_channel text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_channel, '')));
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false, 'code', 'unauthenticated',
      'message', 'É necessário estar autenticado.'
    );
  end if;

  if v_channel not in ('gmail', 'pwa_push') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_channel',
      'message', 'Canal inválido. Use gmail ou pwa_push.'
    );
  end if;

  update public.profiles
     set ios_preferred_channel = v_channel,
         ios_channel_chosen_at = now(),
         updated_at = now()
   where id = v_actor;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Perfil não encontrado.'
    );
  end if;

  return jsonb_build_object(
    'saved', true,
    'ios_preferred_channel', v_channel
  );
end;
$function$;

revoke execute on function public.set_my_ios_channel_preference(text)
  from public, anon;
grant execute on function public.set_my_ios_channel_preference(text)
  to authenticated, service_role;

comment on function public.set_my_ios_channel_preference(text) is
  'Grava a escolha de canal do próprio usuário no login iOS: gmail ou pwa_push.';

-- ============================================================================
-- 3. ROBÔ INTELIGENTE PARA GMAIL E PUSH
-- ============================================================================
create table if not exists public.gmail_push_bot_queue (
  id uuid primary key default gen_random_uuid(),
  bot_flow text not null check (bot_flow in (
    'first_login_code',
    'password_reset_code',
    'booking_confirmed',
    'booking_cancelled',
    'booking_rescheduled',
    'booking_missed_deadline',
    'renewal_requested',
    'renewal_decided',
    'direct_message',
    'payment_receipt',
    'appointment_reminder',
    'account_moderation'
  )),
  target_scope text not null default 'client_user'
    check (target_scope in ('client_user', 'admin_only', 'both')),
  recipient_user_id uuid references public.profiles (id) on delete cascade,
  recipient_email text,
  recipient_name text,
  subject text not null,
  email_body_text text not null,
  email_body_html text,
  push_title text not null,
  push_body text not null,
  push_category text not null default 'general',
  action_url text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'sent', 'failed', 'cancelled')),
  attempts integer not null default 0,
  max_attempts integer not null default 4,
  next_attempt_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

create index if not exists gmail_push_bot_queue_pending_idx
  on public.gmail_push_bot_queue (status, next_attempt_at asc, created_at asc);

create index if not exists gmail_push_bot_queue_recipient_idx
  on public.gmail_push_bot_queue (recipient_user_id, created_at desc);

comment on table public.gmail_push_bot_queue is
  'Fila única do robô Gmail + Push. O Backend pega lotes com claim_gmail_push_bot_batch e devolve o resultado com mark_gmail_push_bot_result.';

create table if not exists public.gmail_push_bot_logs (
  id uuid primary key default gen_random_uuid(),
  queue_id uuid references public.gmail_push_bot_queue (id) on delete set null,
  bot_flow text not null,
  channel text not null check (channel in ('gmail', 'push', 'bot_engine')),
  target_scope text not null,
  recipient_label text,
  status text not null check (status in ('sent', 'skipped', 'failed')),
  detail text,
  created_at timestamptz not null default now()
);

create index if not exists gmail_push_bot_logs_created_idx
  on public.gmail_push_bot_logs (created_at desc);

create index if not exists gmail_push_bot_logs_queue_idx
  on public.gmail_push_bot_logs (queue_id);

comment on table public.gmail_push_bot_logs is
  'Trilha de execução por canal. Só owner e admin leem. Retenção curta para LGPD: guardar o mínimo.';

alter table public.gmail_push_bot_queue enable row level security;
alter table public.gmail_push_bot_logs enable row level security;

revoke all on table public.gmail_push_bot_queue from public, anon, authenticated;
revoke all on table public.gmail_push_bot_logs from public, anon, authenticated;
grant all on table public.gmail_push_bot_queue to service_role;
grant all on table public.gmail_push_bot_logs to service_role;

drop policy if exists gmail_push_bot_logs_select_admin on public.gmail_push_bot_logs;
create policy gmail_push_bot_logs_select_admin
  on public.gmail_push_bot_logs for select to authenticated
  using (public.is_admin_or_owner());

drop policy if exists gmail_push_bot_queue_select_admin on public.gmail_push_bot_queue;
create policy gmail_push_bot_queue_select_admin
  on public.gmail_push_bot_queue for select to authenticated
  using (public.is_admin_or_owner());

-- ---------------------------------------------------------------------------
-- 3.1 Enfileirar um evento
-- ---------------------------------------------------------------------------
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
    'first_login_code', 'password_reset_code', 'booking_confirmed',
    'booking_cancelled', 'booking_rescheduled', 'booking_missed_deadline',
    'renewal_requested', 'renewal_decided', 'direct_message',
    'payment_receipt', 'appointment_reminder', 'account_moderation'
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_bot_flow',
      'message', 'Fluxo do robô inválido.'
    );
  end if;

  if v_scope not in ('client_user', 'admin_only', 'both') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_target_scope',
      'message', 'Escopo de destino inválido.'
    );
  end if;

  -- Chamada autenticada só pode enfileirar para si mesma. Staff e Service Role
  -- (auth.uid() nulo) podem enfileirar para qualquer pessoa.
  if v_actor is not null then
    if not public.is_admin_or_owner() then
      if v_scope <> 'client_user' or v_user is null or v_user <> v_actor then
        return jsonb_build_object(
          'ok', false, 'code', 'forbidden',
          'message', 'Sem permissão para enfileirar este evento.'
        );
      end if;
    end if;
  end if;

  if v_user is not null then
    select * into v_profile
    from public.profiles p
    where p.id = v_user;

    if found then
      v_email := coalesce(v_email, nullif(lower(btrim(coalesce(v_profile.email, ''))), ''));
      v_name := coalesce(v_name, nullif(btrim(coalesce(v_profile.full_name, '')), ''));
    end if;
  end if;

  v_subject := coalesce(
    nullif(btrim(coalesce(p_subject, '')), ''),
    'Mariane Quintiliano — Nail Designer'
  );
  v_text := coalesce(
    nullif(btrim(coalesce(p_email_body_text, '')), ''),
    'Você recebeu uma atualização na sua conta.'
  );
  v_push_title := coalesce(
    nullif(btrim(coalesce(p_push_title, '')), ''),
    v_subject
  );
  v_push_body := coalesce(
    nullif(btrim(coalesce(p_push_body, '')), ''),
    left(v_text, 300)
  );

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, email_body_html,
    push_title, push_body, push_category, action_url, payload
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text,
    nullif(btrim(coalesce(p_email_body_html, '')), ''),
    v_push_title, v_push_body,
    lower(btrim(coalesce(p_push_category, 'general'))),
    nullif(btrim(coalesce(p_action_url, '')), ''),
    coalesce(p_payload, '{}'::jsonb)
  )
  returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'queue_id', v_id,
    'bot_flow', v_flow,
    'target_scope', v_scope,
    'recipient_user_id', v_user,
    'status', 'queued'
  );
end;
$function$;

revoke execute on function public.enqueue_gmail_push_bot_event(
  text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(
  text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) to authenticated, service_role;

comment on function public.enqueue_gmail_push_bot_event(
  text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) is
  'Coloca um evento na fila do robô Gmail + Push. Cliente comum só enfileira para si; staff e Service Role enfileiram para qualquer destino.';

-- ---------------------------------------------------------------------------
-- 3.2 Pegar lote para processar (somente Service Role)
-- ---------------------------------------------------------------------------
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

comment on function public.claim_gmail_push_bot_batch(integer) is
  'Pega até p_limit eventos pendentes, marca como processing e soma attempts. Uso exclusivo do Service Role.';

-- ---------------------------------------------------------------------------
-- 3.3 Devolver o resultado (somente Service Role)
-- ---------------------------------------------------------------------------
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
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o evento da fila.'
    );
  end if;

  if v_status not in ('sent', 'failed', 'cancelled') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Status inválido. Use sent, failed ou cancelled.'
    );
  end if;

  select * into v_row
  from public.gmail_push_bot_queue q
  where q.id = p_queue_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Evento da fila não encontrado.'
    );
  end if;

  if v_status = 'failed' and v_row.attempts < v_row.max_attempts then
    -- Volta para a fila com espera crescente, sem cron e sem custo.
    update public.gmail_push_bot_queue
       set status = 'queued',
           last_error = left(coalesce(v_error, 'Falha no envio.'), 500),
           next_attempt_at = now() + make_interval(
             mins => least(60, greatest(1, v_row.attempts * 2))
           )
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
    'ok', true,
    'queue_id', v_row.id,
    'status', v_row.status,
    'attempts', v_row.attempts,
    'next_attempt_at', v_row.next_attempt_at
  );
end;
$function$;

revoke all on function public.mark_gmail_push_bot_result(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.mark_gmail_push_bot_result(uuid, text, text)
  to service_role;

comment on function public.mark_gmail_push_bot_result(uuid, text, text) is
  'Grava o resultado do envio. Falha com tentativas sobrando volta para a fila com espera crescente.';

-- ---------------------------------------------------------------------------
-- 3.4 Painel do robô (owner e admin)
-- ---------------------------------------------------------------------------
create or replace function public.admin_get_gmail_push_bot_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_counts jsonb;
  v_last_logs jsonb := '[]'::jsonb;
  v_next_attempt timestamptz;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver o robô.'
    );
  end if;

  select jsonb_build_object(
           'queued', count(*) filter (where q.status = 'queued'),
           'processing', count(*) filter (where q.status = 'processing'),
           'sent', count(*) filter (where q.status = 'sent'),
           'failed', count(*) filter (where q.status = 'failed'),
           'cancelled', count(*) filter (where q.status = 'cancelled'),
           'total', count(*)
         ),
         min(q.next_attempt_at) filter (where q.status = 'queued')
  into v_counts, v_next_attempt
  from public.gmail_push_bot_queue q;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
  into v_last_logs
  from (
    select l.id, l.queue_id, l.bot_flow, l.channel, l.target_scope,
           l.recipient_label, l.status, l.detail, l.created_at
    from public.gmail_push_bot_logs l
    order by l.created_at desc
    limit 20
  ) x;

  return jsonb_build_object(
    'ok', true,
    'counts', coalesce(v_counts, '{}'::jsonb),
    'next_attempt_at', v_next_attempt,
    'last_logs', v_last_logs
  );
end;
$function$;

revoke execute on function public.admin_get_gmail_push_bot_status()
  from public, anon;
grant execute on function public.admin_get_gmail_push_bot_status()
  to authenticated, service_role;

comment on function public.admin_get_gmail_push_bot_status() is
  'Contadores da fila e os 20 últimos logs do robô Gmail + Push. Só owner e admin.';

-- ============================================================================
-- 4. PRÉ-CADASTRO — SEM ALTERAÇÃO
-- ============================================================================
-- pre_registered_clients (nome, telefone, contact_channel whatsapp|instagram)
-- e pre_registration_tokens (token_hash, encrypted_token, last_shared_at)
-- continuam como estão. Esta migração não toca nessas tabelas.
