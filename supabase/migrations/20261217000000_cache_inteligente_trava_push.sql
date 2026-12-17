-- ============================================================================
-- MQ DESIGNER — Cache inteligente por versao de dados e trava real de Push
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayavel: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Nao apaga dados reais. 100% plano gratuito (Supabase Free + Vercel Hobby).
-- Sem extensao paga, sem cron, sem GitHub Actions.
--
-- Contrato (nomes fixos para Backend e Frontend):
--   1. get_app_data_versions() -> jsonb
--   2. push_subscriptions: device_type novo, verified_at, indice composto
--      upsert_push_subscription(...)
--      verify_device_push_ready(p_device_fingerprint, p_endpoint)
--      server_check_user_device_push_ready(p_user_id, p_device_fingerprint)
--      get_my_access_verification_status(p_device_fingerprint)
--   3. Realtime: REPLICA IDENTITY FULL e publication supabase_realtime
--
-- Depende de:
--   20261207000000_infra_base_governanca.sql
--   20261209040000_push_subscriptions.sql
--   20261214200000_push_pwa_gmail_bot_ios.sql
--   20261215210000_bot_automation_settings_fila_automacao.sql
--   20261216000000_verificacao_1login_identidade_push_diagnostico.sql
--   20261216230000_restauracao_pendencias_reagendamentos_renovacoes_robo.sql
-- ============================================================================

-- ============================================================================
-- 1. PUSH_SUBSCRIPTIONS — VALIDACAO REAL DO DISPOSITIVO
-- ============================================================================

alter table public.push_subscriptions
  add column if not exists verified_at timestamptz not null default now();

alter table public.push_subscriptions
  alter column verified_at set default now();

alter table public.push_subscriptions
  alter column verified_at set not null;

alter table public.push_subscriptions
  drop constraint if exists push_subscriptions_device_type_check;

-- Normaliza device_type legado antes de recriar a constraint.
update public.push_subscriptions ps
   set device_type = case
     when ps.device_type in ('mobile_android', 'android_pwa', 'android_web') then 'mobile_android'
     when ps.device_type in ('mobile_ios', 'ios_pwa', 'ios_web') then 'mobile_ios'
     when ps.device_type in ('desktop', 'desktop_pwa', 'desktop_web') then 'desktop'
     when ps.device_type = 'tablet' then 'tablet'
     else 'unknown'
   end
 where ps.device_type not in ('mobile_android', 'mobile_ios', 'desktop', 'tablet', 'unknown');

alter table public.push_subscriptions
  alter column device_type set default 'desktop';

alter table public.push_subscriptions
  add constraint push_subscriptions_device_type_check
  check (device_type in ('mobile_android', 'mobile_ios', 'desktop', 'tablet', 'unknown'));

alter table public.push_subscriptions
  drop constraint if exists push_subscriptions_audience_role_check;

alter table public.push_subscriptions
  add constraint push_subscriptions_audience_role_check
  check (audience_role in ('client', 'admin'));

create index if not exists push_subscriptions_user_device_enabled_idx
  on public.push_subscriptions (user_id, device_fingerprint, is_enabled);

comment on column public.push_subscriptions.verified_at is
  'Momento em que o dispositivo confirmou uma inscricao Push ativa no banco. Atualizado por upsert_push_subscription.';

-- ---------------------------------------------------------------------------
-- 1.1 upsert_push_subscription: aceita device_type novo e legado, grava
--     verified_at e devolve o contrato registered / subscription_id.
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
  v_raw_type text := lower(btrim(coalesce(p_device_type, '')));
  v_type text;
  v_fingerprint text := btrim(coalesce(p_device_fingerprint, ''));
  v_label text := btrim(coalesce(p_device_label, ''));
  v_endpoint text := btrim(coalesce(p_endpoint, ''));
  v_prefs jsonb;
  v_audience_role text := 'client';
  v_role text;
  v_row public.push_subscriptions%rowtype;
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false, 'registered', false, 'code', 'unauthenticated',
      'message', 'E necessario estar autenticado.'
    );
  end if;

  v_type := case
    when v_raw_type in ('mobile_android', 'android_pwa', 'android_web') then 'mobile_android'
    when v_raw_type in ('mobile_ios', 'ios_pwa', 'ios_web') then 'mobile_ios'
    when v_raw_type in ('desktop', 'desktop_pwa', 'desktop_web') then 'desktop'
    when v_raw_type = 'tablet' then 'tablet'
    when v_raw_type = 'unknown' then 'unknown'
    else null
  end;

  if v_type is null then
    return jsonb_build_object(
      'ok', false, 'registered', false, 'code', 'invalid_device_type',
      'message', 'Tipo de dispositivo invalido.'
    );
  end if;

  if v_fingerprint = '' or v_endpoint = ''
     or btrim(coalesce(p_p256dh, '')) = ''
     or btrim(coalesce(p_auth, '')) = '' then
    return jsonb_build_object(
      'ok', false, 'registered', false, 'code', 'invalid_parameters',
      'message', 'Dados da inscricao de push incompletos.'
    );
  end if;

  if v_label = '' then
    v_label := case v_type
      when 'mobile_android' then 'Celular Android'
      when 'mobile_ios' then 'Celular iPhone'
      when 'tablet' then 'Tablet'
      when 'desktop' then 'Computador'
      else 'Dispositivo'
    end;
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
    "access_codes": true,
    "new_booking": true,
    "cancellations": true,
    "reschedules": true,
    "late_suspensions": true,
    "renewal_requests": true,
    "payments": true,
    "messages": true,
    "reminders": true,
    "general": true
  }'::jsonb || coalesce(p_preferences, '{}'::jsonb);

  -- O mesmo endpoint pertence a um dispositivo: remove de outra conta e de
  -- outra fingerprint para evitar vazamento entre contas e conflito de unique.
  delete from public.push_subscriptions ps
   where btrim(ps.endpoint) = v_endpoint
     and (ps.user_id <> v_actor or ps.device_fingerprint <> v_fingerprint);

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label,
    endpoint, p256dh, auth, preferences, sound_enabled,
    permission_state, user_agent, is_enabled, audience_role,
    verified_at, last_seen_at
  ) values (
    v_actor, v_fingerprint, v_type, v_label,
    v_endpoint, btrim(p_p256dh), btrim(p_auth), v_prefs,
    coalesce(p_sound_enabled, true), 'granted',
    nullif(btrim(coalesce(p_user_agent, '')), ''), true, v_audience_role,
    now(), now()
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
        verified_at = now(),
        last_seen_at = now(),
        updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'registered', true,
    'id', v_row.id,
    'subscription_id', v_row.id,
    'device_fingerprint', v_row.device_fingerprint,
    'device_type', v_row.device_type,
    'device_label', v_row.device_label,
    'audience_role', v_row.audience_role,
    'is_enabled', v_row.is_enabled,
    'verified_at', v_row.verified_at,
    'sound_enabled', v_row.sound_enabled,
    'preferences', v_row.preferences,
    'permission_state', v_row.permission_state,
    'last_seen_at', v_row.last_seen_at
  );
end;
$function$;

revoke all on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) from public, anon;
grant execute on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) to authenticated, service_role;

comment on function public.upsert_push_subscription(
  text, text, text, text, text, text, jsonb, boolean, text
) is
  'Salva ou atualiza a inscricao de push do dispositivo do usuario autenticado. Deriva audience_role de profiles, remove o mesmo endpoint de outra conta, grava verified_at e retorna registered, subscription_id, audience_role e device_fingerprint.';

-- ---------------------------------------------------------------------------
-- 1.2 verify_device_push_ready: valida aparelho e canais para o proprio usuario
-- ---------------------------------------------------------------------------
create or replace function public.verify_device_push_ready(
  p_device_fingerprint text,
  p_endpoint text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_fp text := btrim(coalesce(p_device_fingerprint, ''));
  v_ep text := nullif(btrim(coalesce(p_endpoint, '')), '');
  v_audience_role text := 'client';
  v_push_registered boolean := false;
  v_device_fingerprint text := v_fp;
  v_email_configured boolean := false;
  v_bot_enabled boolean := true;
  v_gmail_ready boolean := false;
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false, 'ready', false, 'push_registered', false,
      'gmail_ready', false, 'code', 'unauthenticated',
      'message', 'E necessario estar autenticado.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor;

  if v_profile.role in ('owner', 'admin') then
    v_audience_role := 'admin';
  else
    v_audience_role := 'client';
  end if;

  if v_fp <> '' or v_ep is not null then
    select ps.device_fingerprint into v_device_fingerprint
    from public.push_subscriptions ps
    where ps.user_id = v_actor
      and ps.is_enabled = true
      and ps.audience_role = v_audience_role
      and (
        (v_fp <> '' and ps.device_fingerprint = v_fp)
        or (v_ep is not null and ps.endpoint = v_ep)
      )
    order by ps.verified_at desc nulls last, ps.last_seen_at desc
    limit 1;

    v_push_registered := found;
    if not v_push_registered or v_device_fingerprint is null then
      v_device_fingerprint := v_fp;
    end if;
  end if;

  select coalesce(
    (select bs.bot_enabled
       from public.bot_automation_settings bs
      order by bs.updated_at desc
      limit 1),
    true
  ) into v_bot_enabled;

  v_email_configured := nullif(btrim(coalesce(v_profile.email, '')), '') is not null;
  v_gmail_ready := coalesce(v_bot_enabled, true) and v_email_configured;

  return jsonb_build_object(
    'ok', true,
    'ready', v_push_registered and v_gmail_ready,
    'push_registered', v_push_registered,
    'gmail_ready', v_gmail_ready,
    'audience_role', v_audience_role,
    'device_fingerprint', v_device_fingerprint,
    'bot_enabled', coalesce(v_bot_enabled, true),
    'email_configured', v_email_configured
  );
end;
$function$;

revoke all on function public.verify_device_push_ready(text, text)
  from public, anon;
grant execute on function public.verify_device_push_ready(text, text)
  to authenticated, service_role;

comment on function public.verify_device_push_ready(text, text) is
  'Verifica se o dispositivo do usuario autenticado tem Push ativo com audience_role correto, se o robo Gmail e Push esta ligado e se o perfil tem e-mail. Retorna ready, push_registered, gmail_ready, audience_role e device_fingerprint.';

-- ---------------------------------------------------------------------------
-- 1.3 server_check_user_device_push_ready: trava de servidor (Service Role)
-- ---------------------------------------------------------------------------
create or replace function public.server_check_user_device_push_ready(
  p_user_id uuid,
  p_device_fingerprint text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_fp text := btrim(coalesce(p_device_fingerprint, ''));
  v_role text;
  v_audience_role text := 'client';
begin
  if p_user_id is null or v_fp = '' then
    return false;
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = p_user_id;

  if v_role in ('owner', 'admin') then
    v_audience_role := 'admin';
  end if;

  return exists (
    select 1
    from public.push_subscriptions ps
    where ps.user_id = p_user_id
      and ps.device_fingerprint = v_fp
      and ps.is_enabled = true
      and ps.audience_role = v_audience_role
  );
end;
$function$;

revoke all on function public.server_check_user_device_push_ready(uuid, text)
  from public, anon, authenticated;
grant execute on function public.server_check_user_device_push_ready(uuid, text)
  to service_role;

comment on function public.server_check_user_device_push_ready(uuid, text) is
  'Checagem exclusiva do servidor (Service Role) usada por POST /api/auth/send-access-code para bloquear a emissao do codigo de 1o login quando o aparelho nao tem Push ativo gravado no banco.';

-- ============================================================================
-- 2. VERIFICACAO DE 1o LOGIN COM TRAVA DE DISPOSITIVO PUSH
-- ============================================================================

-- Remove a versao sem parametro para evitar ambiguidade com o parametro default.
drop function if exists public.get_my_access_verification_status();

create or replace function public.get_my_access_verification_status(
  p_device_fingerprint text default null
)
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
  v_audience_role text := 'client';
  v_fp text := btrim(coalesce(p_device_fingerprint, ''));
  v_device_push_registered boolean := false;
  v_fp_found text;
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
    v_audience_role := 'admin';
  end if;

  if v_fp <> '' then
    select ps.device_fingerprint into v_fp_found
    from public.push_subscriptions ps
    where ps.user_id = v_actor
      and ps.device_fingerprint = v_fp
      and ps.is_enabled = true
      and ps.audience_role = v_audience_role
    limit 1;

    v_device_push_registered := found;
  end if;

  return jsonb_build_object(
    'ok', true,
    'role', v_profile.role,
    'access_code_verified', v_verified,
    'access_code_verified_at', v_profile.access_code_verified_at,
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'account_status', v_profile.account_status,
    'device_push_registered', v_device_push_registered,
    'can_proceed_to_code_confirmation', v_device_push_registered,
    'device_fingerprint', nullif(v_fp, '')
  );
end;
$function$;

revoke all on function public.get_my_access_verification_status(text)
  from public, anon;
grant execute on function public.get_my_access_verification_status(text)
  to authenticated, service_role;

comment on function public.get_my_access_verification_status(text) is
  'Consulta leve do proprio perfil: papel, verificacao de codigo de acesso, e-mail, nome, status da conta, device_push_registered e can_proceed_to_code_confirmation. Mantem compatibilidade quando chamada sem parametro.';

-- ============================================================================
-- 3. CACHE INTELIGENTE — ASSINATURA DE VERSAO POR DOMINIO
-- ============================================================================

create or replace function public.get_app_data_versions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_is_admin boolean := false;
  v_result jsonb;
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

  v_is_admin := coalesce(v_profile.role in ('owner', 'admin'), false);

  if v_is_admin then
    select jsonb_build_object(
      'ok', true,
      'role', coalesce(v_profile.role, 'admin'),
      'generated_at', now(),
      'appointments', jsonb_build_object(
        'updated_at', (select max(a.updated_at) from public.appointments a),
        'count', (select count(*) from public.appointments a)
      ),
      'pendencies', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.admin_pendencies p),
        'count', (select count(*) from public.admin_pendencies p)
      ),
      'clients', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.profiles p where p.role = 'client'),
        'count', (select count(*) from public.profiles p where p.role = 'client')
      ),
      'services', jsonb_build_object(
        'updated_at', (select max(s.updated_at) from public.services s),
        'count', (select count(*) from public.services s)
      ),
      'cash', jsonb_build_object(
        'payments_updated_at', (select max(p.paid_at) from public.payments p),
        'payments_count', (select count(*) from public.payments p),
        'transactions_updated_at', (select max(c.created_at) from public.cash_transactions c),
        'transactions_count', (select count(*) from public.cash_transactions c)
      ),
      'inventory', jsonb_build_object(
        'updated_at', null,
        'count', 0,
        'note', 'Sem tabela de estoque no schema atual. Dominio estavel.'
      ),
      'messages', jsonb_build_object(
        'conversations_updated_at', (select max(dc.updated_at) from public.direct_conversations dc),
        'conversations_count', (select count(*) from public.direct_conversations dc),
        'messages_updated_at', (select max(dm.created_at) from public.direct_messages dm),
        'messages_count', (select count(*) from public.direct_messages dm)
      ),
      'notifications', jsonb_build_object(
        'updated_at', (select max(ne.created_at) from public.notification_events ne),
        'count', (select count(*) from public.notification_events ne)
      ),
      'bot_health', jsonb_build_object(
        'updated_at', (
          select max(greatest(
            bh.updated_at,
            coalesce(bh.last_success_at, bh.updated_at),
            coalesce(bh.last_failure_at, bh.updated_at)
          ))
          from public.bot_health_state bh
        ),
        'states_count', (select count(*) from public.bot_health_state bh),
        'queue_updated_at', (select max(q.created_at) from public.gmail_push_bot_queue q),
        'queue_count', (select count(*) from public.gmail_push_bot_queue q)
      ),
      'settings', jsonb_build_object(
        'business_updated_at', (select max(bs.updated_at) from public.business_settings bs),
        'business_count', (select count(*) from public.business_settings bs),
        'bot_updated_at', (select max(bas.updated_at) from public.bot_automation_settings bas),
        'bot_count', (select count(*) from public.bot_automation_settings bas)
      )
    ) into v_result;
  else
    select jsonb_build_object(
      'ok', true,
      'role', coalesce(v_profile.role, 'client'),
      'generated_at', now(),
      'my_appointments', jsonb_build_object(
        'updated_at', (select max(a.updated_at) from public.appointments a where a.client_id = v_actor),
        'count', (select count(*) from public.appointments a where a.client_id = v_actor)
      ),
      'my_payments', jsonb_build_object(
        'updated_at', (select max(p.paid_at) from public.payments p where p.client_id = v_actor),
        'count', (select count(*) from public.payments p where p.client_id = v_actor)
      ),
      'my_messages', jsonb_build_object(
        'updated_at', (
          select max(dm.created_at)
          from public.direct_messages dm
          join public.direct_conversations dc on dc.id = dm.conversation_id
          where dc.client_id = v_actor
        ),
        'count', (
          select count(*)
          from public.direct_messages dm
          join public.direct_conversations dc on dc.id = dm.conversation_id
          where dc.client_id = v_actor
        )
      ),
      'my_notifications', jsonb_build_object(
        'updated_at', (
          select max(ne.created_at)
          from public.notification_events ne
          where ne.recipient_user_id = v_actor
             or (ne.recipient_role = 'client' and ne.recipient_user_id is null)
        ),
        'count', (
          select count(*)
          from public.notification_events ne
          where ne.recipient_user_id = v_actor
             or (ne.recipient_role = 'client' and ne.recipient_user_id is null)
        )
      ),
      'services', jsonb_build_object(
        'updated_at', (select max(s.updated_at) from public.services s where s.is_published = true),
        'count', (select count(*) from public.services s where s.is_published = true)
      ),
      'waitlist', jsonb_build_object(
        'updated_at', (select max(w.created_at) from public.waitlist_entries w where w.client_id = v_actor),
        'count', (select count(*) from public.waitlist_entries w where w.client_id = v_actor)
      ),
      'profile', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.profiles p where p.id = v_actor),
        'count', (select count(*) from public.profiles p where p.id = v_actor)
      )
    ) into v_result;
  end if;

  return v_result;
end;
$function$;

revoke all on function public.get_app_data_versions()
  from public, anon;
grant execute on function public.get_app_data_versions()
  to authenticated, service_role;

comment on function public.get_app_data_versions() is
  'Assinatura leve de versao por dominio (MAX de data de atualizacao e COUNT). Admin recebe todos os dominios; cliente recebe somente os proprios dados filtrados por auth.uid().';

-- ============================================================================
-- 4. REALTIME — REPLICA IDENTITY FULL E PUBLICATION
-- ============================================================================

do $realtime$
declare
  v_table text;
  v_tables text[] := array[
    'appointments',
    'payments',
    'cash_transactions',
    'admin_pendencies',
    'appointment_renewal_requests',
    'services',
    'profiles',
    'pre_registered_clients',
    'direct_messages',
    'direct_conversations',
    'notification_events',
    'waitlist_entries',
    'bot_health_state',
    'gmail_push_bot_queue'
  ];
begin
  foreach v_table in array v_tables loop
    if exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = v_table
        and c.relkind = 'r'
    ) then
      execute format(
        'alter table public.%I replica identity full',
        v_table
      );

      if not exists (
        select 1
        from pg_publication_tables pt
        where pt.pubname = 'supabase_realtime'
          and pt.schemaname = 'public'
          and pt.tablename = v_table
      ) then
        execute format(
          'alter publication supabase_realtime add table public.%I',
          v_table
        );
      end if;
    end if;
  end loop;
end
$realtime$;

-- ============================================================================
-- 5. CONFIRMACAO DE GRANTS
-- ============================================================================

revoke all on function public.get_app_data_versions()
  from public, anon;
grant execute on function public.get_app_data_versions()
  to authenticated, service_role;

revoke all on function public.verify_device_push_ready(text, text)
  from public, anon;
grant execute on function public.verify_device_push_ready(text, text)
  to authenticated, service_role;

revoke all on function public.get_my_access_verification_status(text)
  from public, anon;
grant execute on function public.get_my_access_verification_status(text)
  to authenticated, service_role;

revoke all on function public.server_check_user_device_push_ready(uuid, text)
  from public, anon, authenticated;
grant execute on function public.server_check_user_device_push_ready(uuid, text)
  to service_role;
