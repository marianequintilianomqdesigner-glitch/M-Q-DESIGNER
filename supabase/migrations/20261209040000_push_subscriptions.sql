-- ============================================================================
-- M&Q DESIGNER — Notificações por dispositivo (Web Push VAPID)
--
-- Contrato desta migração:
--   • public.push_subscriptions
--   • notification_events.recipient_user_id / category / action_url / push_dispatched_at
--   • upsert_push_subscription(...)
--   • update_device_notification_settings(...)
--   • remove_push_subscription(...)
--
-- O envio real fica no Backend Serverless (/api/push/dispatch), que lê os
-- endpoints com Service Role. Nada aqui usa serviço pago.
--
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de: 20261207010000_etapa1_profiles_auth_rls.sql
--             20261208020000_etapa5_crm_financeiro.sql
-- ============================================================================

-- ============================================================================
-- 1. TABELA DE DISPOSITIVOS
-- ============================================================================
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_fingerprint text not null,
  device_type text not null check (
    device_type in (
      'android_pwa', 'android_web', 'ios_pwa', 'ios_web',
      'desktop_pwa', 'desktop_web'
    )
  ),
  device_label text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  is_enabled boolean not null default true,
  sound_enabled boolean not null default true,
  preferences jsonb not null default '{
    "new_booking": true,
    "cancellations": true,
    "reschedules": true,
    "late_suspensions": true,
    "renewal_requests": true,
    "payments": true,
    "reminders": true
  }'::jsonb,
  permission_state text not null default 'granted'
    check (permission_state in ('granted', 'denied', 'default')),
  user_agent text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, device_fingerprint)
);

create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id, is_enabled);

create index if not exists push_subscriptions_enabled_idx
  on public.push_subscriptions (is_enabled, last_seen_at desc)
  where is_enabled;

drop trigger if exists push_subscriptions_set_updated_at on public.push_subscriptions;
create trigger push_subscriptions_set_updated_at
before update on public.push_subscriptions
for each row execute function public.set_updated_at();

-- ============================================================================
-- 2. NOTIFICAÇÕES POR USUÁRIO E CATEGORIA
-- ============================================================================
alter table public.notification_events
  add column if not exists recipient_user_id uuid;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'notification_events_recipient_user_id_fkey'
      and conrelid = 'public.notification_events'::regclass
  ) then
    alter table public.notification_events
      add constraint notification_events_recipient_user_id_fkey
      foreign key (recipient_user_id) references public.profiles (id)
      on delete cascade;
  end if;
end
$migration$;

alter table public.notification_events
  add column if not exists category text not null default 'general';

alter table public.notification_events
  add column if not exists action_url text;

alter table public.notification_events
  add column if not exists push_dispatched_at timestamptz;

alter table public.notification_events
  drop constraint if exists notification_events_category_check;

alter table public.notification_events
  add constraint notification_events_category_check check (
    category in (
      'general',
      'new_booking',
      'cancellations',
      'reschedules',
      'late_suspensions',
      'renewal_requests',
      'payments',
      'reminders'
    )
  );

create index if not exists notification_events_recipient_user_idx
  on public.notification_events (recipient_user_id, created_at desc)
  where recipient_user_id is not null;

create index if not exists notification_events_push_pending_idx
  on public.notification_events (created_at)
  where push_dispatched_at is null;

-- ============================================================================
-- 3. RPCs DE DISPOSITIVO
-- ============================================================================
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
  delete from public.push_subscriptions
   where endpoint = btrim(p_endpoint)
     and user_id <> v_actor;

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label,
    endpoint, p256dh, auth, preferences, sound_enabled,
    permission_state, user_agent, is_enabled, last_seen_at
  ) values (
    v_actor, v_fingerprint, v_type, v_label,
    btrim(p_endpoint), btrim(p_p256dh), btrim(p_auth), v_prefs,
    coalesce(p_sound_enabled, true), 'granted',
    nullif(btrim(coalesce(p_user_agent, '')), ''), true, now()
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
        last_seen_at = now(),
        updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'device_fingerprint', v_row.device_fingerprint,
    'device_type', v_row.device_type,
    'device_label', v_row.device_label,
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

create or replace function public.update_device_notification_settings(
  p_device_fingerprint text,
  p_is_enabled boolean,
  p_sound_enabled boolean,
  p_preferences jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_row public.push_subscriptions%rowtype;
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false, 'code', 'unauthenticated',
      'message', 'É necessário estar autenticado.'
    );
  end if;

  update public.push_subscriptions
     set is_enabled = coalesce(p_is_enabled, is_enabled),
         sound_enabled = coalesce(p_sound_enabled, sound_enabled),
         preferences = preferences || coalesce(p_preferences, '{}'::jsonb),
         last_seen_at = now(),
         updated_at = now()
   where user_id = v_actor
     and device_fingerprint = btrim(coalesce(p_device_fingerprint, ''))
  returning * into v_row;

  if v_row.id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Dispositivo não encontrado.'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'device_fingerprint', v_row.device_fingerprint,
    'is_enabled', v_row.is_enabled,
    'sound_enabled', v_row.sound_enabled,
    'preferences', v_row.preferences,
    'permission_state', v_row.permission_state,
    'last_seen_at', v_row.last_seen_at
  );
end;
$function$;

revoke execute on function public.update_device_notification_settings(
  text, boolean, boolean, jsonb
) from public, anon;
grant execute on function public.update_device_notification_settings(
  text, boolean, boolean, jsonb
) to authenticated, service_role;

create or replace function public.remove_push_subscription(p_endpoint text)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_deleted integer := 0;
begin
  if v_actor is null or btrim(coalesce(p_endpoint, '')) = '' then
    return false;
  end if;

  delete from public.push_subscriptions
   where endpoint = btrim(p_endpoint)
     and user_id = v_actor;

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$function$;

revoke execute on function public.remove_push_subscription(text)
  from public, anon;
grant execute on function public.remove_push_subscription(text)
  to authenticated, service_role;

comment on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) is
  'Salva ou atualiza a inscrição de push do dispositivo do usuário autenticado.';

comment on function public.update_device_notification_settings(
  text, boolean, boolean, jsonb
) is
  'Atualiza liga/desliga, som e preferências de um dispositivo do usuário autenticado.';

comment on function public.remove_push_subscription(text) is
  'Remove a inscrição de push do usuário autenticado.';

-- ============================================================================
-- 4. GRANTS E RLS
-- ============================================================================
grant select, insert, update, delete on table public.push_subscriptions
  to authenticated;
grant all on table public.push_subscriptions to service_role;

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_select_own on public.push_subscriptions;
create policy push_subscriptions_select_own
  on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists push_subscriptions_insert_own on public.push_subscriptions;
create policy push_subscriptions_insert_own
  on public.push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists push_subscriptions_update_own on public.push_subscriptions;
create policy push_subscriptions_update_own
  on public.push_subscriptions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists push_subscriptions_delete_own on public.push_subscriptions;
create policy push_subscriptions_delete_own
  on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));
