-- ============================================================================
-- Migracao idempotente:
--   1. Verificacao oculta e rapida de 1o login (codigo com expiracao de 1h)
--   2. Edicao segura de CPF, telefone e nome (admin e cliente)
--   3. Push PWA com isolamento por audiencia + diagnostico e categoria access_codes
--   4. Confirmacao de grants das RPCs do robo Gmail + Push
-- Plano gratuito (Supabase Free + Vercel Hobby), sem GitHub Actions.
-- ============================================================================

-- ============================================================================
-- 1. VERIFICACAO OCULTA E RAPIDA DE 1o LOGIN
-- ============================================================================

alter table public.profiles
  add column if not exists access_code_verified boolean not null default false;

alter table public.profiles
  add column if not exists access_code_verified_at timestamptz;

create index if not exists profiles_access_code_verification_idx
  on public.profiles (id, access_code_verified);

comment on column public.profiles.access_code_verified is
  'Indica se a conta concluiu a verificacao de codigo de acesso do 1o login. Owner/admin ficam sempre como true.';
comment on column public.profiles.access_code_verified_at is
  'Data e hora em que o codigo de acesso foi confirmado.';

-- Contas administrativas existentes ja ficam verificadas (usam o 2FA proprio).
update public.profiles p
   set access_code_verified = true,
       access_code_verified_at = coalesce(p.access_code_verified_at, now()),
       updated_at = now()
 where p.role in ('owner', 'admin')
   and (p.access_code_verified is distinct from true or p.access_code_verified_at is null);

-- Tabela de codigos de acesso (hash SHA-256; nunca texto puro).
create table if not exists public.client_access_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  purpose text not null default 'first_login' check (purpose in ('first_login', 'password_reset')),
  code_hash text not null,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  expires_at timestamptz not null default (now() + interval '1 hour'),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.client_access_codes
  alter column purpose set default 'first_login';

alter table public.client_access_codes
  alter column expires_at set default (now() + interval '1 hour');

create index if not exists client_access_codes_user_purpose_expires_idx
  on public.client_access_codes (user_id, purpose, expires_at desc);

alter table public.client_access_codes enable row level security;

revoke all on table public.client_access_codes from public, anon, authenticated;
grant all on table public.client_access_codes to service_role;

comment on table public.client_access_codes is
  'Codigos de acesso do cliente (first_login, password_reset) com hash SHA-256 e expiracao de 1 hora. RLS bloqueado para anon/authenticated: somente service_role e RPCs seguras.';

-- RPC rapida de status de verificacao do proprio usuario.
create or replace function public.get_my_access_verification_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_verified boolean;
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'unauthenticated',
      'message', 'E necessario estar autenticado.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'message', 'Perfil nao encontrado.'
    );
  end if;

  v_verified := coalesce(v_profile.access_code_verified, false);
  if v_profile.role in ('owner', 'admin') then
    v_verified := true;
  end if;

  return jsonb_build_object(
    'ok', true,
    'role', v_profile.role,
    'access_code_verified', v_verified,
    'access_code_verified_at', v_profile.access_code_verified_at,
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'account_status', v_profile.account_status
  );
end;
$function$;

revoke all on function public.get_my_access_verification_status()
  from public, anon;
grant execute on function public.get_my_access_verification_status()
  to authenticated, service_role;

comment on function public.get_my_access_verification_status() is
  'Consulta leve do proprio perfil: papel, verificacao de codigo de acesso, e-mail, nome e status da conta. Owner/admin sempre retornam access_code_verified=true.';

-- ============================================================================
-- 2. EDICAO SEGURA DE CPF, TELEFONE E NOME (ADMIN E CLIENTE)
-- ============================================================================

create or replace function public.update_my_account_identity(
  p_cpf text default null,
  p_phone text default null,
  p_full_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_cpf_digits text;
  v_phone_digits text;
  v_new_cpf text;
  v_new_phone text;
  v_new_name text;
  v_cpf_hash text;
  v_phone_hash text;
begin
  if v_actor is null then
    raise exception 'E necessario estar autenticado.' using errcode = '42501';
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor
  for update;

  if not found then
    raise exception 'Perfil nao encontrado.' using errcode = 'P0002';
  end if;

  -- CPF: somente digitos; valida 11 digitos quando informado.
  if p_cpf is not null then
    v_cpf_digits := nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), '');
    if v_cpf_digits is null or length(v_cpf_digits) <> 11 then
      raise exception 'Informe um CPF valido com 11 digitos.' using errcode = '22023';
    end if;
    v_new_cpf := v_cpf_digits;
  end if;

  -- Telefone: somente digitos; valida de 10 a 15 digitos quando informado.
  if p_phone is not null then
    v_phone_digits := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
    if v_phone_digits is null or length(v_phone_digits) < 10 or length(v_phone_digits) > 15 then
      raise exception 'Informe um telefone valido com 10 a 15 digitos.' using errcode = '22023';
    end if;
    v_new_phone := v_phone_digits;
  end if;

  if p_full_name is not null and btrim(p_full_name) <> '' then
    v_new_name := btrim(p_full_name);
  end if;

  -- Anti-duplicidade: CPF/telefone nao podem pertencer a outro perfil.
  if v_new_cpf is not null then
    if exists (
      select 1
      from public.profiles p
      where p.id <> v_actor
        and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_new_cpf
    ) then
      raise exception 'Este CPF já está cadastrado em outra conta.' using errcode = 'P0001';
    end if;
  end if;

  if v_new_phone is not null then
    if exists (
      select 1
      from public.profiles p
      where p.id <> v_actor
        and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 11) = right(v_new_phone, 11)
    ) then
      raise exception 'Este telefone já está cadastrado em outra conta.' using errcode = 'P0001';
    end if;
  end if;

  -- Anti-fraude: cliente nao pode assumir CPF/telefone de conta banida.
  if v_profile.role = 'client' then
    if v_new_cpf is not null then
      v_cpf_hash := public.hash_identity_value('cpf', v_new_cpf);
      if exists (
        select 1
        from public.identity_restrictions r
        where r.restriction_type = 'banned'
          and r.cpf_hash = v_cpf_hash
      ) then
        raise exception 'Este CPF está bloqueado por restrição de segurança.' using errcode = '42501';
      end if;
    end if;

    if v_new_phone is not null then
      v_phone_hash := public.hash_identity_value('phone', v_new_phone);
      if exists (
        select 1
        from public.identity_restrictions r
        where r.restriction_type = 'banned'
          and r.phone_hash = v_phone_hash
      ) then
        raise exception 'Este telefone está bloqueado por restrição de segurança.' using errcode = '42501';
      end if;
    end if;
  end if;

  update public.profiles p
     set cpf = coalesce(v_new_cpf, p.cpf),
         phone = coalesce(v_new_phone, p.phone),
         full_name = coalesce(v_new_name, p.full_name),
         updated_at = now()
   where p.id = v_actor
   returning * into v_profile;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'account_identity_updated',
    'profiles',
    jsonb_build_object(
      'profile_id', v_actor,
      'cpf_updated', v_new_cpf is not null,
      'phone_updated', v_new_phone is not null,
      'full_name_updated', v_new_name is not null
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_profile.id,
    'full_name', v_profile.full_name,
    'email', v_profile.email,
    'cpf', v_profile.cpf,
    'phone', v_profile.phone,
    'role', v_profile.role
  );
exception
  when unique_violation then
    raise exception 'Este CPF ou telefone já está cadastrado em outra conta.' using errcode = '23505';
end;
$function$;

revoke all on function public.update_my_account_identity(text, text, text)
  from public, anon;
grant execute on function public.update_my_account_identity(text, text, text)
  to authenticated, service_role;

comment on function public.update_my_account_identity(text, text, text) is
  'Atualiza CPF (11 digitos), telefone (10 a 15 digitos) e nome do proprio usuario, com validacao de duplicidade e bloqueio de identidades banidas (LGPD). Funciona para owner, admin e cliente.';

-- ============================================================================
-- 3. PUSH PWA: ISOLAMENTO POR AUDIENCIA + DIAGNOSTICO + ACCESS_CODES
-- ============================================================================

alter table public.push_subscriptions
  add column if not exists audience_role text not null default 'client';

alter table public.push_subscriptions
  add column if not exists last_push_success_at timestamptz;

alter table public.push_subscriptions
  add column if not exists last_push_error text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.push_subscriptions'::regclass
      and conname = 'push_subscriptions_audience_role_check'
  ) then
    alter table public.push_subscriptions
      add constraint push_subscriptions_audience_role_check
      check (audience_role in ('client', 'admin'));
  end if;
end
$$;

alter table public.push_subscriptions
  alter column preferences set default
    '{"access_codes": true, "new_booking": true, "cancellations": true, "reschedules": true, "late_suspensions": true, "renewal_requests": true, "payments": true, "messages": true, "reminders": true, "general": true}'::jsonb;

-- Preenche chaves novas sem sobrescrever preferencias ja escolhidas pelo usuario.
update public.push_subscriptions ps
   set preferences = '{"access_codes": true, "new_booking": true, "cancellations": true, "reschedules": true, "late_suspensions": true, "renewal_requests": true, "payments": true, "messages": true, "reminders": true, "general": true}'::jsonb
                     || coalesce(ps.preferences, '{}'::jsonb),
       updated_at = now()
 where ps.preferences is distinct from (
   '{"access_codes": true, "new_booking": true, "cancellations": true, "reschedules": true, "late_suspensions": true, "renewal_requests": true, "payments": true, "messages": true, "reminders": true, "general": true}'::jsonb
   || coalesce(ps.preferences, '{}'::jsonb)
 );

comment on column public.push_subscriptions.last_push_success_at is
  'Ultimo envio de push aceito pelo servico de push para este dispositivo.';
comment on column public.push_subscriptions.last_push_error is
  'Ultimo erro de entrega de push para este dispositivo, se houver.';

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
  v_endpoint text := btrim(coalesce(p_endpoint, ''));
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
  if v_fingerprint = '' or v_label = '' or v_endpoint = '' or btrim(coalesce(p_p256dh, '')) = '' or btrim(coalesce(p_auth, '')) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Dados da inscricao de push incompletos.');
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  if v_role in ('owner', 'admin') then
    v_audience_role := 'admin';
  else
    v_audience_role := 'client';
  end if;

  v_prefs := '{"access_codes": true, "new_booking": true, "cancellations": true, "reschedules": true, "late_suspensions": true, "renewal_requests": true, "payments": true, "messages": true, "reminders": true, "general": true}'::jsonb
             || coalesce(p_preferences, '{}'::jsonb);

  -- Remove o mesmo endpoint de qualquer outra conta/dispositivo (evita vazamento entre contas).
  delete from public.push_subscriptions ps
   where btrim(ps.endpoint) = v_endpoint
     and (ps.user_id <> v_actor or ps.device_fingerprint <> v_fingerprint);

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label,
    endpoint, p256dh, auth, preferences, sound_enabled,
    permission_state, user_agent, is_enabled, audience_role, last_seen_at
  ) values (
    v_actor, v_fingerprint, v_type, v_label,
    v_endpoint, btrim(p_p256dh), btrim(p_auth), v_prefs,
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
      and (
        v_category in ('', 'general', 'access_codes')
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
    select ps.id, ps.user_id, ps.audience_role, ps.endpoint, ps.p256dh, ps.auth, ps.sound_enabled
    from public.push_subscriptions ps
    join public.profiles p on p.id = ps.user_id
    where ps.user_id = p_target_user_id
      and ps.audience_role = 'client'
      and ps.is_enabled = true
      and p.role = 'client'
      and (
        v_category in ('', 'general', 'access_codes')
        or ps.preferences is null
        or ps.preferences ->> v_category is distinct from 'false'
      )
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

comment on function public.get_eligible_push_targets(text, uuid, text) is
  'Retorna dispositivos elegiveis por audiencia (admin_only ou client_user). A categoria access_codes ignora preferencias secundarias e entrega a qualquer dispositivo ativo do destinatario.';

-- ============================================================================
-- 4. GRANTS DAS RPCS DO ROBO GMAIL + PUSH (CONFIRMACAO IDEMPOTENTE)
-- ============================================================================

revoke all on function public.enqueue_gmail_push_bot_event(
  text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(
  text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) to authenticated, service_role;

revoke all on function public.admin_get_bot_settings() from public, anon;
grant execute on function public.admin_get_bot_settings() to authenticated, service_role;

revoke all on function public.admin_update_bot_settings(jsonb) from public, anon;
grant execute on function public.admin_update_bot_settings(jsonb) to authenticated, service_role;

revoke all on function public.admin_get_gmail_push_bot_status() from public, anon;
grant execute on function public.admin_get_gmail_push_bot_status() to authenticated, service_role;

-- Fila e logs: somente Backend (service_role) manipula lotes e resultados.
revoke all on function public.claim_gmail_push_bot_batch(integer) from public, anon, authenticated;
grant execute on function public.claim_gmail_push_bot_batch(integer) to service_role;

revoke all on function public.mark_gmail_push_bot_result(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_gmail_push_bot_result(uuid, text, text) to service_role;
