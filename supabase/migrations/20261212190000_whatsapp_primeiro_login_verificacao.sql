-- ============================================================================
-- Confirmação de Código via WhatsApp Business no primeiro login do cliente
-- Plano 100% gratuito (sem cron, sem Edge Function, sem extensão paga)
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ============================================================================
-- 1) CONFIGURAÇÕES EM business_settings E profiles
-- ============================================================================

alter table public.business_settings
  add column if not exists require_whatsapp_first_login boolean not null default true,
  add column if not exists whatsapp_otp_dispatch_mode text not null default 'free_assisted',
  add column if not exists whatsapp_otp_expiry_minutes integer not null default 15;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_otp_dispatch_mode_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_otp_dispatch_mode_check
      check (whatsapp_otp_dispatch_mode in ('free_assisted', 'selfhosted_webhook', 'meta_cloud_api'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_otp_expiry_minutes_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_otp_expiry_minutes_check
      check (whatsapp_otp_expiry_minutes between 5 and 60);
  end if;
end $$;

alter table public.profiles
  add column if not exists whatsapp_verified boolean not null default false,
  add column if not exists whatsapp_verified_at timestamptz,
  add column if not exists first_login_completed_at timestamptz,
  add column if not exists whatsapp_verified_phone text;

-- Administração nunca cai na tela de confirmação do cliente (2FA é por e-mail).
update public.profiles p
   set whatsapp_verified = true,
       whatsapp_verified_at = coalesce(p.whatsapp_verified_at, now()),
       whatsapp_verified_phone = coalesce(p.whatsapp_verified_phone, p.phone)
 where p.role in ('owner', 'admin')
   and p.whatsapp_verified = false;

-- Troca de telefone por cliente exige nova confirmação do novo WhatsApp.
create or replace function public.enforce_whatsapp_reverification_on_phone_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_digits text := regexp_replace(coalesce(new.phone, ''), '\D', '', 'g');
  v_verified_digits text := regexp_replace(coalesce(new.whatsapp_verified_phone, ''), '\D', '', 'g');
begin
  if coalesce(new.role, 'client') <> 'client' then
    return new;
  end if;

  if new.phone is distinct from old.phone
     and v_new_digits <> v_verified_digits then
    new.whatsapp_verified := false;
    new.whatsapp_verified_at := null;
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_enforce_whatsapp_reverification on public.profiles;

create trigger profiles_enforce_whatsapp_reverification
before update of phone on public.profiles
for each row execute function public.enforce_whatsapp_reverification_on_phone_change();

-- ============================================================================
-- 2) TABELA SEGURA DE CÓDIGOS
-- ============================================================================

create table if not exists public.client_whatsapp_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  phone text not null,
  code_hash text not null,
  encrypted_code text,
  dispatch_mode text not null default 'free_assisted'
    constraint client_whatsapp_verifications_dispatch_mode_check
    check (dispatch_mode in ('free_assisted', 'selfhosted_webhook', 'meta_cloud_api')),
  status text not null default 'pending'
    constraint client_whatsapp_verifications_status_check
    check (status in ('pending', 'sent_to_whatsapp', 'verified', 'expired', 'revoked', 'locked')),
  attempts integer not null default 0
    constraint client_whatsapp_verifications_attempts_check check (attempts >= 0),
  max_attempts integer not null default 5
    constraint client_whatsapp_verifications_max_attempts_check check (max_attempts between 1 and 20),
  expires_at timestamptz not null,
  sent_at timestamptz,
  verified_at timestamptz,
  verified_by_admin_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists client_whatsapp_verifications_user_status_idx
  on public.client_whatsapp_verifications (user_id, status, created_at desc);

create index if not exists client_whatsapp_verifications_status_expires_idx
  on public.client_whatsapp_verifications (status, expires_at);

drop trigger if exists client_whatsapp_verifications_set_updated_at on public.client_whatsapp_verifications;

create trigger client_whatsapp_verifications_set_updated_at
before update on public.client_whatsapp_verifications
for each row execute function public.set_updated_at();

-- RLS rigoroso: nenhum acesso direto para anon/authenticated, sem políticas.
-- Somente SECURITY DEFINER e service_role (o Backend Serverless) leem/escrevem.
alter table public.client_whatsapp_verifications enable row level security;

revoke all on table public.client_whatsapp_verifications from anon, authenticated;
revoke all on table public.client_whatsapp_verifications from public;
grant all on table public.client_whatsapp_verifications to service_role;

-- Aviso ao admin quando um pedido novo entra (o código nunca vai para a tabela pública).
create or replace function public.notify_whatsapp_verification_requested()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  select coalesce(nullif(btrim(p.full_name), ''), 'Cliente')
    into v_name
  from public.profiles p
  where p.id = new.user_id;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'admin',
    null,
    'whatsapp_verification_requested',
    'verifications',
    'warning',
    'Nova confirmação de WhatsApp',
    format('%s aguarda confirmação do WhatsApp %s.', coalesce(v_name, 'Cliente'), new.phone),
    coalesce(v_name, 'Cliente') || ' • WhatsApp',
    'whatsapp_verification',
    new.id,
    '/admin/verificacoes',
    jsonb_build_object(
      'verification_id', new.id,
      'user_id', new.user_id,
      'phone', new.phone,
      'dispatch_mode', new.dispatch_mode,
      'expires_at', new.expires_at
    )
  );

  return new;
end;
$$;

drop trigger if exists client_whatsapp_verifications_notify_admin on public.client_whatsapp_verifications;

create trigger client_whatsapp_verifications_notify_admin
after insert on public.client_whatsapp_verifications
for each row execute function public.notify_whatsapp_verification_requested();

-- ============================================================================
-- 3) FUNÇÕES RPC DO CONTRATO
-- ============================================================================

-- 3.0) Auxiliar de defesa em profundidade
create or replace function public.is_client_whatsapp_verified(p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_required boolean := true;
  v_role text;
  v_verified boolean := false;
begin
  if p_user_id is null then
    return false;
  end if;

  select coalesce(bs.require_whatsapp_first_login, true)
    into v_required
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  if coalesce(v_required, true) = false then
    return true;
  end if;

  select p.role, coalesce(p.whatsapp_verified, false)
    into v_role, v_verified
  from public.profiles p
  where p.id = p_user_id;

  if v_role is null then
    return false;
  end if;

  if v_role in ('owner', 'admin') then
    return true;
  end if;

  return coalesce(v_verified, false);
end;
$$;

-- 3.1) Status da confirmação para o usuário logado
create or replace function public.get_my_whatsapp_verification_status()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_required boolean := true;
  v_dispatch text := 'free_assisted';
  v_expiry integer := 15;
  v_studio text := '';
  v_request public.client_whatsapp_verifications%rowtype;
  v_active jsonb := null;
  v_cooldown integer := 0;
  v_phone text := '';
begin
  if v_actor is null then
    raise exception 'É necessário estar autenticado.' using errcode = '42501';
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor;

  if not found then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  select coalesce(bs.require_whatsapp_first_login, true),
         coalesce(bs.whatsapp_otp_dispatch_mode, 'free_assisted'),
         coalesce(bs.whatsapp_otp_expiry_minutes, 15),
         regexp_replace(coalesce(bs.phone_whatsapp, ''), '\D', '', 'g')
    into v_required, v_dispatch, v_expiry, v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_expiry := coalesce(v_expiry, 15);
  v_phone := regexp_replace(coalesce(v_profile.phone, ''), '\D', '', 'g');
  v_required := coalesce(v_required, true);

  update public.client_whatsapp_verifications c
     set status = 'expired'
   where c.user_id = v_actor
     and c.status in ('pending', 'sent_to_whatsapp')
     and c.expires_at < now();

  select * into v_request
  from public.client_whatsapp_verifications c
  where c.user_id = v_actor
    and c.status in ('pending', 'sent_to_whatsapp')
  order by c.created_at desc
  limit 1;

  if found then
    v_cooldown := greatest(
      0,
      ceil(60 - extract(epoch from (now() - v_request.created_at)))::integer
    );

    v_active := jsonb_build_object(
      'id', v_request.id,
      'status', v_request.status,
      'attempts', v_request.attempts,
      'max_attempts', v_request.max_attempts,
      'expires_at', v_request.expires_at,
      'created_at', v_request.created_at,
      'cooldown_seconds_remaining', v_cooldown
    );
  end if;

  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object(
      'role', v_profile.role,
      'requires_verification', false,
      'whatsapp_verified', true,
      'whatsapp_verified_at', v_profile.whatsapp_verified_at,
      'phone', v_phone,
      'studio_whatsapp', v_studio,
      'dispatch_mode', v_dispatch,
      'expiry_minutes', v_expiry,
      'active_request', null
    );
  end if;

  return jsonb_build_object(
    'role', v_profile.role,
    'requires_verification', v_required and not coalesce(v_profile.whatsapp_verified, false),
    'whatsapp_verified', coalesce(v_profile.whatsapp_verified, false),
    'whatsapp_verified_at', v_profile.whatsapp_verified_at,
    'phone', v_phone,
    'studio_whatsapp', v_studio,
    'dispatch_mode', v_dispatch,
    'expiry_minutes', v_expiry,
    'active_request', v_active
  );
end;
$$;

-- 3.2) Cliente corrige o telefone antes de confirmar
create or replace function public.client_update_unverified_phone(p_new_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_digits text := regexp_replace(coalesce(p_new_phone, ''), '\D', '', 'g');
  v_check jsonb;
  v_other_exists boolean := false;
begin
  if v_actor is null then
    raise exception 'É necessário estar autenticado.' using errcode = '42501';
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor
  for update;

  if not found then
    raise exception 'Perfil não encontrado.' using errcode = 'P0001';
  end if;

  if v_profile.role <> 'client' then
    raise exception 'WHATSAPP_VERIFICATION_NOT_APPLICABLE: somente contas de cliente usam esta confirmação.' using errcode = 'P0001';
  end if;

  if coalesce(v_profile.whatsapp_verified, false) then
    raise exception 'WHATSAPP_ALREADY_VERIFIED: o número já foi confirmado. Fale com o estúdio para alterar.' using errcode = 'P0001';
  end if;

  if length(v_digits) < 10 or length(v_digits) > 15 then
    raise exception 'Informe o WhatsApp com DDI e DDD (10 a 15 dígitos).' using errcode = 'P0001';
  end if;

  v_check := public.check_identity_access('signup', null, null, v_digits);

  if not coalesce((v_check ->> 'allowed')::boolean, true) then
    if (v_check ->> 'status') = 'already_exists' then
      select exists (
        select 1
        from public.profiles p
        where p.id <> v_actor
          and p.role = 'client'
          and length(v_digits) >= 10
          and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 11) = right(v_digits, 11)
      ) into v_other_exists;

      if v_other_exists then
        raise exception 'Este WhatsApp já está em uso por outra conta. Entre com ela ou fale com o estúdio.' using errcode = 'P0001';
      end if;
    elsif (v_check ->> 'status') = 'banned' then
      raise exception 'Este WhatsApp está bloqueado por violação da Política de Privacidade (cláusula %).',
        coalesce(v_check ->> 'clause_code', '-')
        using errcode = 'P0001';
    else
      raise exception 'Este WhatsApp não pode ser usado agora (status: %).',
        coalesce(v_check ->> 'status', 'indisponível')
        using errcode = 'P0001';
    end if;
  end if;

  update public.profiles p
     set phone = v_digits,
         whatsapp_verified = false,
         whatsapp_verified_at = null,
         updated_at = now()
   where p.id = v_actor;

  update public.client_whatsapp_verifications c
     set status = 'revoked'
   where c.user_id = v_actor
     and c.status in ('pending', 'sent_to_whatsapp');

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_updated_unverified_phone',
    'profiles',
    jsonb_build_object('phone_tail', right(v_digits, 4))
  );

  return jsonb_build_object('updated', true, 'phone', v_digits);
end;
$$;

-- 3.3) Painel do administrador: pedidos pendentes
create or replace function public.admin_list_pending_whatsapp_verifications(p_search text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := regexp_replace(coalesce(p_search, ''), '\D', '', 'g');
  v_items jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver as confirmações.',
      'items', '[]'::jsonb,
      'pending_count', 0
    );
  end if;

  update public.client_whatsapp_verifications c
     set status = 'expired'
   where c.status in ('pending', 'sent_to_whatsapp')
     and c.expires_at < now();

  select count(*)
    into v_count
  from public.client_whatsapp_verifications c
  join public.profiles p on p.id = c.user_id
  where c.status in ('pending', 'sent_to_whatsapp')
    and (
      v_search is null
      or p.full_name ilike '%' || v_search || '%'
      or p.email ilike '%' || v_search || '%'
      or (v_digits <> '' and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
      or (v_digits <> '' and c.phone like '%' || v_digits || '%')
    );

  select coalesce(jsonb_agg(s.item order by s.created_at desc), '[]'::jsonb)
    into v_items
  from (
    select
      c.created_at,
      jsonb_build_object(
        'id', c.id,
        'user_id', c.user_id,
        'status', c.status,
        'attempts', c.attempts,
        'max_attempts', c.max_attempts,
        'expires_at', c.expires_at,
        'created_at', c.created_at,
        'sent_at', c.sent_at,
        'phone', c.phone,
        'client_full_name', p.full_name,
        'client_email', p.email,
        'client_phone', p.phone,
        'client_created_at', p.created_at
      ) as item
    from public.client_whatsapp_verifications c
    join public.profiles p on p.id = c.user_id
    where c.status in ('pending', 'sent_to_whatsapp')
      and (
        v_search is null
        or p.full_name ilike '%' || v_search || '%'
        or p.email ilike '%' || v_search || '%'
        or (v_digits <> '' and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
        or (v_digits <> '' and c.phone like '%' || v_digits || '%')
      )
  ) s;

  return jsonb_build_object(
    'ok', true,
    'items', v_items,
    'pending_count', v_count
  );
end;
$$;

-- 3.4) Administrador aprova a confirmação
create or replace function public.admin_approve_whatsapp_verification(
  p_verification_id uuid,
  p_note text default 'Confirmado manualmente pelo administrador via WhatsApp Business'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := coalesce(
    nullif(btrim(coalesce(p_note, '')), ''),
    'Confirmado manualmente pelo administrador via WhatsApp Business'
  );
  v_verif public.client_whatsapp_verifications%rowtype;
  v_notification_id uuid;
  v_now timestamptz := now();
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem aprovar confirmações.'
    );
  end if;

  if p_verification_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a confirmação.'
    );
  end if;

  select * into v_verif
  from public.client_whatsapp_verifications c
  where c.id = p_verification_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Confirmação não encontrada.'
    );
  end if;

  if v_verif.status = 'verified' then
    return jsonb_build_object(
      'ok', true, 'approved', true, 'already_verified', true,
      'user_id', v_verif.user_id, 'verification_id', v_verif.id
    );
  end if;

  if v_verif.status in ('revoked', 'expired', 'locked') then
    return jsonb_build_object(
      'ok', false, 'code', 'not_allowed',
      'message', 'Esta confirmação não está mais válida. Gere um novo pedido.'
    );
  end if;

  update public.client_whatsapp_verifications c
     set status = 'verified',
         verified_at = v_now,
         verified_by_admin_id = v_actor
   where c.id = v_verif.id;

  update public.profiles p
     set whatsapp_verified = true,
         whatsapp_verified_at = v_now,
         first_login_completed_at = coalesce(p.first_login_completed_at, v_now),
         whatsapp_verified_phone = v_verif.phone,
         updated_at = v_now
   where p.id = v_verif.user_id;

  update public.client_whatsapp_verifications c
     set status = 'revoked'
   where c.user_id = v_verif.user_id
     and c.id <> v_verif.id
     and c.status in ('pending', 'sent_to_whatsapp');

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'client',
    v_verif.user_id,
    'whatsapp_verification_completed',
    'verifications',
    'success',
    'WhatsApp Business confirmado!',
    'Seu acesso ao portal foi liberado com sucesso.',
    'Acesso liberado',
    'whatsapp_verification',
    v_verif.id,
    '/portal',
    jsonb_build_object(
      'verification_id', v_verif.id,
      'user_id', v_verif.user_id,
      'phone', v_verif.phone,
      'verified_at', v_now
    )
  )
  returning id into v_notification_id;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_approve_whatsapp_verification',
    'client_whatsapp_verifications',
    jsonb_build_object(
      'verification_id', v_verif.id,
      'client_id', v_verif.user_id,
      'phone_tail', right(v_verif.phone, 4),
      'note', v_note
    )
  );

  return jsonb_build_object(
    'ok', true,
    'approved', true,
    'user_id', v_verif.user_id,
    'verification_id', v_verif.id,
    'notification_id', v_notification_id,
    'verified_at', v_now
  );
end;
$$;

-- 3.5) Administrador ajusta a configuração
create or replace function public.admin_update_whatsapp_verification_settings(
  p_require_whatsapp_first_login boolean,
  p_dispatch_mode text default 'free_assisted',
  p_expiry_minutes integer default 15
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_mode text := lower(btrim(coalesce(p_dispatch_mode, 'free_assisted')));
  v_expiry integer := coalesce(p_expiry_minutes, 15);
  v_row public.business_settings%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem alterar esta configuração.'
    );
  end if;

  if v_mode not in ('free_assisted', 'selfhosted_webhook', 'meta_cloud_api') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_dispatch_mode',
      'message', 'Modo de envio inválido.'
    );
  end if;

  if v_expiry < 5 or v_expiry > 60 then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_expiry',
      'message', 'A validade do código deve ficar entre 5 e 60 minutos.'
    );
  end if;

  update public.business_settings bs
     set require_whatsapp_first_login = coalesce(p_require_whatsapp_first_login, bs.require_whatsapp_first_login),
         whatsapp_otp_dispatch_mode = v_mode,
         whatsapp_otp_expiry_minutes = v_expiry,
         updated_at = now()
   where bs.id = (
     select bs2.id
     from public.business_settings bs2
     order by bs2.updated_at desc
     limit 1
   )
  returning * into v_row;

  if v_row.id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Configuração do estúdio não encontrada.'
    );
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_update_whatsapp_verification_settings',
    'business_settings',
    jsonb_build_object(
      'require_whatsapp_first_login', v_row.require_whatsapp_first_login,
      'dispatch_mode', v_row.whatsapp_otp_dispatch_mode,
      'expiry_minutes', v_row.whatsapp_otp_expiry_minutes
    )
  );

  return jsonb_build_object(
    'ok', true,
    'settings', jsonb_build_object(
      'require_whatsapp_first_login', v_row.require_whatsapp_first_login,
      'whatsapp_otp_dispatch_mode', v_row.whatsapp_otp_dispatch_mode,
      'whatsapp_otp_expiry_minutes', v_row.whatsapp_otp_expiry_minutes,
      'studio_whatsapp', regexp_replace(coalesce(v_row.phone_whatsapp, ''), '\D', '', 'g'),
      'updated_at', v_row.updated_at
    )
  );
end;
$$;
-- ============================================================================
-- 4) INTEGRAÇÃO COM OS FLUXOS EXISTENTES
-- ============================================================================

-- 4.1) Nova categoria de notificação
alter table public.notification_events
  drop constraint if exists notification_events_category_check;

alter table public.notification_events
  add constraint notification_events_category_check
  check (category in (
    'general', 'new_booking', 'cancellations', 'reschedules',
    'late_suspensions', 'renewal_requests', 'payments', 'reminders',
    'messages', 'accounts', 'verifications'
  ));

-- 4.2) Detalhe da notificação com os dados da confirmação
create or replace function public.get_notification_detail(p_notification_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
  v_notif public.notification_events%rowtype;
  v_state record;
  v_related jsonb := '{}'::jsonb;
  v_actions jsonb := jsonb_build_array('mark_as_read');
  v_entity text;
  v_payment_id uuid;
  v_verif_id uuid;
  v_client_id uuid;
begin
  if v_actor is null or v_role is null then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'É necessário estar autenticado.'
    );
  end if;

  select * into v_notif
  from public.notification_events n
  where n.id = p_notification_id;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Notificação não encontrada.'
    );
  end if;

  if not (
    (v_is_staff and (v_notif.recipient_role in ('admin', 'all') or v_notif.recipient_user_id = v_actor))
    or (not v_is_staff and (v_notif.recipient_user_id = v_actor or v_notif.recipient_role = 'all'))
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você não tem acesso a esta notificação.'
    );
  end if;

  insert into public.notification_user_states (
    notification_id, user_id, is_read, read_at
  ) values (
    v_notif.id, v_actor, true, now()
  )
  on conflict (notification_id, user_id) do update
    set is_read = true,
        read_at = now()
  returning is_read, read_at, cleared_from_popover, cleared_from_popover_at
  into v_state;

  v_entity := lower(btrim(coalesce(v_notif.related_entity_type, '')));

  if v_entity = 'appointment' and v_notif.related_entity_id is not null then
    select jsonb_build_object(
      'appointment', to_jsonb(a),
      'service', case
        when a.service_id is null then null
        else (select to_jsonb(s) from public.services s where s.id = a.service_id)
      end,
      'client', case
        when a.client_id is null then null
        else (
          select jsonb_build_object(
            'id', p.id,
            'full_name', p.full_name,
            'phone', p.phone,
            'email', p.email,
            'role', p.role
          )
          from public.profiles p
          where p.id = a.client_id
        )
      end,
      'pre_registered_client', case
        when a.pre_registered_client_id is null then null
        else (
          select jsonb_build_object(
            'id', pc.id,
            'first_name', pc.first_name,
            'phone', pc.phone,
            'contact_channel', pc.contact_channel,
            'status', pc.status
          )
          from public.pre_registered_clients pc
          where pc.id = a.pre_registered_client_id
        )
      end,
      'status_history', coalesce((
        select jsonb_agg(to_jsonb(h) order by h.created_at)
        from public.appointment_status_history h
        where h.appointment_id = a.id
      ), '[]'::jsonb),
      'archive', (
        select to_jsonb(ar)
        from public.system_archives ar
        where ar.source_table = 'appointments'
          and ar.source_record_id = a.id
        order by ar.archived_at desc
        limit 1
      ),
      'late_tolerance_minutes', coalesce((
        select coalesce(bs.late_tolerance_minutes, 15)
        from public.business_settings bs
        order by bs.updated_at desc
        limit 1
      ), 15)
    )
    into v_related
    from public.appointments a
    where a.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_appointment');

  elsif v_entity in ('payment', 'receipt') and v_notif.related_entity_id is not null then
    if v_entity = 'receipt' then
      select r.payment_id
      into v_payment_id
      from public.payment_receipts r
      where r.id = v_notif.related_entity_id;
    else
      v_payment_id := v_notif.related_entity_id;
    end if;

    select jsonb_build_object(
      'payment', to_jsonb(pay),
      'receipt', (
        select to_jsonb(r)
        from public.payment_receipts r
        where r.payment_id = pay.id
        order by r.issued_at desc
        limit 1
      ),
      'appointment', case
        when pay.appointment_id is null then null
        else (select to_jsonb(a) from public.appointments a where a.id = pay.appointment_id)
      end,
      'service_name', (
        select coalesce(a.service_snapshot_name, a.service_name)
        from public.appointments a
        where a.id = pay.appointment_id
      )
    )
    into v_related
    from public.payments pay
    where pay.id = v_payment_id;

    v_actions := v_actions || jsonb_build_array('open_payment', 'open_receipt');

  elsif v_entity = 'renewal_request' and v_notif.related_entity_id is not null then
    select jsonb_build_object(
      'renewal_request', to_jsonb(r),
      'appointment', case
        when r.appointment_id is null then null
        else (select to_jsonb(a) from public.appointments a where a.id = r.appointment_id)
      end,
      'new_appointment', case
        when coalesce(to_jsonb(r) ->> 'new_appointment_id', '') = '' then null
        else (
          select to_jsonb(a)
          from public.appointments a
          where a.id = (to_jsonb(r) ->> 'new_appointment_id')::uuid
        )
      end
    )
    into v_related
    from public.appointment_renewal_requests r
    where r.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_renewal_queue');

  elsif v_entity = 'archive' and v_notif.related_entity_id is not null then
    select jsonb_build_object('archive', to_jsonb(ar))
    into v_related
    from public.system_archives ar
    where ar.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_archive');

  elsif v_entity = 'invitation' and v_notif.related_entity_id is not null then
    select jsonb_build_object('invitation', to_jsonb(inv))
    into v_related
    from public.admin_invitations inv
    where inv.id = v_notif.related_entity_id;

    v_actions := v_actions || jsonb_build_array('open_invitations');

  elsif v_notif.event_type in ('whatsapp_verification_requested', 'whatsapp_verification_completed')
        or v_entity = 'whatsapp_verification' then
    v_verif_id := coalesce(
      v_notif.related_entity_id,
      nullif(v_notif.metadata ->> 'verification_id', '')::uuid
    );

    v_client_id := coalesce(
      v_notif.recipient_user_id,
      nullif(v_notif.metadata ->> 'user_id', '')::uuid,
      nullif(v_notif.metadata ->> 'client_id', '')::uuid
    );

    select jsonb_build_object(
      'client_name', p.full_name,
      'client_email', p.email,
      'registered_phone', p.phone,
      'whatsapp_verified', coalesce(p.whatsapp_verified, false),
      'whatsapp_verified_at', p.whatsapp_verified_at,
      'whatsapp_verified_phone', p.whatsapp_verified_phone,
      'first_login_completed_at', p.first_login_completed_at,
      'verification', case
        when c.id is null then null
        else jsonb_build_object(
          'id', c.id,
          'status', c.status,
          'attempts', c.attempts,
          'max_attempts', c.max_attempts,
          'phone', c.phone,
          'expires_at', c.expires_at,
          'created_at', c.created_at,
          'sent_at', c.sent_at,
          'verified_at', c.verified_at,
          'dispatch_mode', c.dispatch_mode
        )
      end
    )
    into v_related
    from public.profiles p
    left join public.client_whatsapp_verifications c
      on c.id = coalesce(v_verif_id, c.id)
    where p.id = v_client_id;

    if v_is_staff then
      v_actions := v_actions || jsonb_build_array('open_whatsapp_verifications');
    end if;

  else
    v_related := jsonb_build_object('metadata', v_notif.metadata);
  end if;

  if v_related is null then
    v_related := jsonb_build_object('metadata', v_notif.metadata);
  end if;

  return jsonb_build_object(
    'ok', true,
    'notification', to_jsonb(v_notif) || jsonb_build_object(
      'is_read', coalesce(v_state.is_read, true),
      'read_at', v_state.read_at,
      'cleared_from_popover', coalesce(v_state.cleared_from_popover, false),
      'cleared_from_popover_at', v_state.cleared_from_popover_at
    ),
    'related_data', v_related,
    'available_actions', v_actions
  );
end;
$$;
-- 4.3) create_appointment: exige WhatsApp confirmado
create or replace function public.create_appointment(
  p_client_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time without time zone,
  p_notes text default null,
  p_booking_origin text default 'standard',
  p_rescheduled_from_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_now timestamp := now() at time zone 'America/Manaus';
  v_end time;
  v_period text;
  v_dow integer;
  v_allowed text[];
  v_origin text := coalesce(nullif(btrim(p_booking_origin), ''), 'standard');
  v_booking_code text;
  v_id uuid;
  v_client_name text;
  v_conflict boolean;
begin
  if p_client_id is null or p_service_id is null
     or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente, serviço, data e horário.'
    );
  end if;

  if v_actor is not null and not public.is_client_whatsapp_verified(v_actor) then
    raise exception 'WHATSAPP_VERIFICATION_REQUIRED: Confirme seu código no WhatsApp Business antes de utilizar esta função.'
      using errcode = 'P0001';
  end if;

  if v_actor is not null and v_actor <> p_client_id
     and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você só pode agendar para a própria conta.'
    );
  end if;

  if v_origin not in ('standard', 'rescheduled', 'missed_deadline_queue') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_origin',
      'message', 'Origem de reserva inválida.'
    );
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  if p_appointment_date < v_now::date then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_date',
      'message', 'Não é possível agendar em uma data passada.'
    );
  end if;

  select *
  into v_service
  from public.services s
  where s.id = p_service_id
    and coalesce(s.is_published, true);

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'service_not_found',
      'message', 'Serviço indisponível ou não encontrado.'
    );
  end if;

  v_end := p_start_time + (greatest(15, v_service.duration_minutes) || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário excede o encerramento do dia.'
    );
  end if;

  if p_appointment_date = v_now::date and p_start_time < v_now::time then
    return jsonb_build_object(
      'ok', false, 'code', 'past_time',
      'message', 'Escolha um horário futuro para hoje.'
    );
  end if;

  v_allowed := v_service.allowed_periods;
  if v_allowed is null or cardinality(v_allowed) = 0 then
    v_allowed := array['morning', 'afternoon', 'night']::text[];
  end if;

  v_dow := extract(dow from p_appointment_date)::integer;

  select ap.period_name
  into v_period
  from public.availability_periods ap
  where ap.day_of_week = v_dow
    and ap.is_active
    and ap.period_name = any (v_allowed)
    and p_start_time >= ap.start_time
    and v_end <= ap.end_time
  order by ap.start_time
  limit 1;

  if v_period is null then
    return jsonb_build_object(
      'ok', false, 'code', 'outside_availability',
      'message', 'Horário fora dos períodos de atendimento configurados.'
    );
  end if;

  if exists (
    select 1
    from public.blocked_times b
    where p_appointment_date between b.start_date and b.end_date
      and (
        b.block_type = 'full_day'
        or (b.block_type = 'period' and b.period_name = v_period)
        or (b.block_type = 'custom_slot'
            and p_start_time < b.end_time and b.start_time < v_end)
      )
  ) then
    return jsonb_build_object(
      'ok', false, 'code', 'blocked',
      'message', 'Este horário está bloqueado na agenda.'
    );
  end if;

  select exists (
    select 1
    from public.appointments a
    left join public.services svc on svc.id = a.service_id
    where a.appointment_date = p_appointment_date
      and a.status in ('pending', 'confirmed', 'completed')
      and p_start_time < (a.end_time + (coalesce(svc.buffer_minutes, 0) || ' minutes')::interval)
      and a.start_time < (v_end + (coalesce(v_service.buffer_minutes, 0) || ' minutes')::interval)
  ) into v_conflict;

  if v_conflict then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Este horário já está reservado. Escolha outro horário disponível.'
    );
  end if;

  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Reserva criada pelo motor de agendamentos', true);

  insert into public.appointments (
    client_id, service_id, service_name, price, duration_minutes,
    scheduled_date, start_time, end_time, status, notes,
    appointment_date, period, booking_origin, rescheduled_from_id,
    booking_code, price_snapshot
  ) values (
    p_client_id, v_service.id, v_service.name, v_service.price,
    greatest(15, v_service.duration_minutes),
    p_appointment_date, p_start_time, v_end, 'confirmed',
    nullif(btrim(coalesce(p_notes, '')), ''),
    p_appointment_date, v_period, v_origin, p_rescheduled_from_id,
    v_booking_code, v_service.price
  )
  returning id into v_id;

  select p.full_name into v_client_name
  from public.profiles p
  where p.id = p_client_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created',
    case
      when v_origin = 'missed_deadline_queue' then 'Nova reserva pela fila de reagendamento'
      else 'Nova reserva confirmada'
    end,
    format(
      '%s reservou %s em %s às %s.',
      coalesce(v_client_name, 'Cliente'),
      v_service.name,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI')
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'client_id', p_client_id,
      'service_id', v_service.id,
      'booking_origin', v_origin,
      'rescheduled_from_id', p_rescheduled_from_id,
      'booking_code', v_booking_code
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_id', p_client_id,
    'service_id', v_service.id,
    'service_name', v_service.name,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'booking_origin', v_origin,
    'rescheduled_from_id', p_rescheduled_from_id,
    'price_snapshot', v_service.price
  );
exception
  when unique_violation then
    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Este horário acabou de ser reservado. Escolha outro horário disponível.'
    );
end;
$function$;
-- 4.4) client_book_replacing_suspended: exige WhatsApp confirmado
create or replace function public.client_book_replacing_suspended(
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time without time zone,
  p_period text,
  p_suspended_appointment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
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
begin
  if v_actor is null then
    raise exception 'FORBIDDEN' using errcode = '42501', message = 'É necessário estar autenticada.';
  end if;

  if not public.is_client_whatsapp_verified(v_actor) then
    raise exception 'WHATSAPP_VERIFICATION_REQUIRED: Confirme seu código no WhatsApp Business antes de utilizar esta função.'
      using errcode = 'P0001';
  end if;

  perform public.sync_overdue_appointments();

  if p_service_id is null or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe serviço, data e horário.');
  end if;

  perform pg_advisory_xact_lock(hashtext('mq_appointments:' || p_appointment_date::text));

  select * into v_service
  from public.services s
  where s.id = p_service_id and coalesce(s.is_published, true);

  if not found then
    return jsonb_build_object('ok', false, 'code', 'service_not_found', 'message', 'Serviço indisponível ou não encontrado.');
  end if;

  v_duration := greatest(15, v_service.duration_minutes);
  v_end := p_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object('ok', false, 'code', 'invalid_time', 'message', 'O horário excede o encerramento do dia.');
  end if;

  v_slot := public.mq_slot_check(p_appointment_date, p_start_time, v_end, p_service_id, null);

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

  v_period := coalesce(nullif(btrim(coalesce(p_period, '')), ''), v_slot ->> 'period');

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp
    into v_tolerance, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config('mq.audit_reason', 'Nova reserva criada pela cliente', true);

  insert into public.appointments (
    client_id, service_id, service_name, service_snapshot_name, price, price_snapshot,
    duration_minutes, scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_actor, v_service.id, v_service.name, v_service.name, v_service.price, v_service.price,
    v_duration, p_appointment_date, p_appointment_date, p_start_time, v_end, v_period,
    'confirmed', 'standard', v_booking_code, v_tolerance
  )
  returning id into v_new_id;

  for v_row in
    select a.id, a.booking_code
    from public.appointments a
    where a.client_id = v_actor
      and a.status = 'suspended'
    order by (a.id = p_suspended_appointment_id) desc, a.suspended_at asc nulls first
    for update
  loop
    perform set_config('mq.audit_reason', 'Cancelado automaticamente após cliente realizar novo agendamento', true);
    update public.appointments set status = 'cancelled_after_suspension' where id = v_row.id;

    update public.appointment_renewal_requests
       set status = 'resolved_by_new_booking',
           new_appointment_id = coalesce(new_appointment_id, v_new_id),
           decided_at = coalesce(decided_at, now())
     where appointment_id = v_row.id
       and status = 'pending';

    get diagnostics v_touched = row_count;
    v_requests := v_requests + v_touched;
    v_replaced := v_replaced + 1;
  end loop;

  insert into public.notification_events (recipient_role, event_type, title, message, metadata)
  values (
    'admin',
    'client_rebooked_replacing_suspended',
    'Cliente fez novo agendamento',
    format(
      'A cliente criou a reserva %s para %s às %s substituindo %s agendamento(s) suspenso(s).',
      v_booking_code,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI'),
      v_replaced
    ),
    jsonb_build_object(
      'new_appointment_id', v_new_id,
      'booking_code', v_booking_code,
      'client_id', v_actor,
      'replaced_suspended_count', v_replaced,
      'resolved_requests', v_requests
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'created',
    'appointment_id', v_new_id,
    'booking_code', v_booking_code,
    'client_id', v_actor,
    'service_name', v_service.name,
    'price', v_service.price,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'status', 'confirmed',
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio_whatsapp,
    'replaced_suspended_count', v_replaced,
    'resolved_renewal_requests', v_requests
  );
end;
$function$;

-- 4.5) send_direct_message: cliente precisa do WhatsApp confirmado
create or replace function public.send_direct_message(
  p_content text,
  p_target_client_id uuid default null,
  p_target_admin_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_content text := btrim(coalesce(p_content, ''));
  v_client_id uuid;
  v_admin_id uuid;
  v_client_found uuid;
  v_client_name text;
  v_client_role text;
  v_client_active boolean;
  v_client_status text;
  v_conversation_id uuid;
  v_message_id uuid;
  v_notification_id uuid;
  v_recipient uuid;
  v_recipient_role text;
  v_sender_role text;
  v_client_label text;
  v_preview text;
  v_action_url text;
begin
  if v_actor is null then
    raise exception 'Entre na sua conta para enviar mensagens.' using errcode = 'P0001';
  end if;

  if v_content = '' or v_content !~ '[A-Za-zÀ-ÿ]' then
    raise exception 'Digite pelo menos uma letra para enviar a mensagem.' using errcode = 'P0001';
  end if;

  if char_length(v_content) > 4000 then
    raise exception 'A mensagem deve ter no máximo 4000 caracteres.' using errcode = 'P0001';
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  if v_role is null then
    raise exception 'Perfil não encontrado.' using errcode = 'P0001';
  end if;

  if v_role in ('owner', 'admin') then
    v_sender_role := 'admin';

    if p_target_client_id is null then
      raise exception 'Escolha a cliente que vai receber a mensagem.' using errcode = 'P0001';
    end if;

    select p.id, p.full_name, p.role, coalesce(p.is_active, true),
           coalesce(p.account_status, 'active')
    into v_client_found, v_client_name, v_client_role, v_client_active, v_client_status
    from public.profiles p
    where p.id = p_target_client_id;

    if v_client_found is null or v_client_role <> 'client' then
      raise exception 'Cliente não encontrada.' using errcode = 'P0001';
    end if;

    if v_client_active = false or v_client_status <> 'active' then
      raise exception 'Este cliente excluiu a conta. Não é mais possível enviar mensagens.' using errcode = 'P0001';
    end if;

    if exists (
      select 1 from public.direct_conversations c
      where c.client_id = p_target_client_id
        and c.admin_id = v_actor
        and c.client_account_deleted = true
    ) then
      raise exception 'Este cliente excluiu a conta. Não é mais possível enviar mensagens.' using errcode = 'P0001';
    end if;

    v_client_id := p_target_client_id;
    v_admin_id := v_actor;
    v_client_label := coalesce(nullif(btrim(v_client_name), ''), 'Cliente');
  else
    v_sender_role := 'client';

    select coalesce(p.account_status, 'active') into v_role
    from public.profiles p where p.id = v_actor;

    if v_role <> 'active' then
      raise exception 'Sua conta não está ativa. Fale com o estúdio pelos canais oficiais.' using errcode = 'P0001';
    end if;

    if not public.is_client_whatsapp_verified(v_actor) then
      raise exception 'WHATSAPP_VERIFICATION_REQUIRED: Confirme seu código no WhatsApp Business antes de utilizar esta função.'
        using errcode = 'P0001';
    end if;

    if p_target_admin_id is not null then
      select p.id into v_admin_id
      from public.profiles p
      where p.id = p_target_admin_id
        and p.role in ('owner', 'admin')
        and coalesce(p.is_active, true) = true;
    else
      select p.id into v_admin_id
      from public.profiles p
      where p.role = 'owner'
        and coalesce(p.is_active, true) = true
      order by p.created_at
      limit 1;

      if v_admin_id is null then
        select p.id into v_admin_id
        from public.profiles p
        where p.role = 'admin'
          and coalesce(p.is_active, true) = true
        order by p.created_at
        limit 1;
      end if;
    end if;

    if v_admin_id is null then
      raise exception 'Nenhum administrador disponível no momento.' using errcode = 'P0001';
    end if;

    v_client_id := v_actor;
    select p.full_name into v_client_label from public.profiles p where p.id = v_actor;
    v_client_label := coalesce(nullif(btrim(v_client_label), ''), 'Cliente');
  end if;

  insert into public.direct_conversations (client_id, admin_id, client_name_snapshot)
  values (v_client_id, v_admin_id, v_client_label)
  on conflict (client_id, admin_id) do update
    set client_name_snapshot = excluded.client_name_snapshot,
        updated_at = now()
  returning id into v_conversation_id;

  insert into public.direct_messages (conversation_id, sender_id, sender_role, content)
  values (v_conversation_id, v_actor, v_sender_role, v_content)
  returning id into v_message_id;

  v_preview := left(v_content, 140);

  update public.direct_conversations
     set last_message_preview = v_preview,
         last_message_at = now(),
         updated_at = now()
   where id = v_conversation_id;

  if v_sender_role = 'admin' then
    v_recipient := v_client_id;
    v_recipient_role := 'client';
    v_action_url := '/mensagens?conversa=' || v_conversation_id;
  else
    v_recipient := v_admin_id;
    v_recipient_role := 'admin';
    v_action_url := '/mensagens?conversa=' || v_conversation_id;
  end if;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    v_recipient_role,
    v_recipient,
    'direct_message_received',
    'messages',
    'info',
    case when v_sender_role = 'admin' then 'Nova mensagem do estúdio' else 'Nova mensagem de cliente' end,
    case when v_sender_role = 'admin'
      then 'Você recebeu uma mensagem do estúdio: ' || v_preview
      else v_client_label || ' enviou: ' || v_preview end,
    case when v_sender_role = 'admin' then 'Mensagem do estúdio' else v_client_label || ' • mensagem' end,
    'conversation',
    v_conversation_id,
    v_action_url,
    jsonb_build_object(
      'conversation_id', v_conversation_id,
      'message_id', v_message_id,
      'sender_role', v_sender_role,
      'client_name', v_client_label
    )
  )
  returning id into v_notification_id;

  return jsonb_build_object(
    'ok', true,
    'conversation_id', v_conversation_id,
    'message_id', v_message_id,
    'notification_id', v_notification_id,
    'sender_role', v_sender_role,
    'content', v_content,
    'created_at', now(),
    'recipient_user_id', v_recipient,
    'recipient_role', v_recipient_role,
    'client_name', v_client_label,
    'push', jsonb_build_object(
      'title', case when v_sender_role = 'admin' then 'Nova mensagem do estúdio' else 'Nova mensagem de cliente' end,
      'body', v_preview,
      'url', v_action_url,
      'category', 'messages',
      'recipient_user_id', v_recipient
    )
  );
end;
$function$;
-- 4.6) Pré-cadastro: cliente convertido começa sem confirmação
create or replace function public.claim_pre_registered_account(p_token_hash text, p_new_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
  v_payments integer := 0;
  v_receipts integer := 0;
  v_requests integer := 0;
  v_pendencies integer := 0;
  v_archives integer := 0;
begin
  if p_token_hash is null or btrim(p_token_hash) = '' or p_new_user_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  select * into v_token
  from public.pre_registration_tokens t
  where t.token_hash = p_token_hash
  for update;

  if not found or v_token.status <> 'active' or v_token.used_at is not null
     or v_token.expires_at < now() or v_token.pre_registered_client_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_new_user_id) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  select * into v_pre
  from public.pre_registered_clients pc
  where pc.id = v_token.pre_registered_client_id
  for update;

  if not found or v_pre.claimed_user_id is not null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  update public.appointments
     set client_id = p_new_user_id, pre_registered_client_id = null, updated_at = now()
   where pre_registered_client_id = v_pre.id;
  get diagnostics v_appointments = row_count;

  update public.payments set client_id = p_new_user_id, pre_client_id = null where pre_client_id = v_pre.id;
  get diagnostics v_payments = row_count;

  update public.payment_receipts set client_id = p_new_user_id, pre_client_id = null where pre_client_id = v_pre.id;
  get diagnostics v_receipts = row_count;

  update public.appointment_renewal_requests set client_id = p_new_user_id, pre_client_id = null where pre_client_id = v_pre.id;
  get diagnostics v_requests = row_count;

  if to_regclass('public.admin_pendencies') is not null then
    update public.admin_pendencies
       set client_id = p_new_user_id, pre_client_id = null, updated_at = now()
     where pre_client_id = v_pre.id;
    get diagnostics v_pendencies = row_count;
  end if;

  update public.system_archives
     set owner_user_id = p_new_user_id
   where is_anonymized = false
     and (payload ->> 'pre_registered_client_id' = v_pre.id::text
       or payload ->> 'pre_client_id' = v_pre.id::text);
  get diagnostics v_archives = row_count;

  update public.pre_registration_tokens
     set status = 'used', used_at = now(), used_by_user_id = p_new_user_id, pre_registered_client_id = null
   where id = v_token.id;

  update public.pre_registration_tokens
     set status = 'revoked', pre_registered_client_id = null
   where pre_registered_client_id = v_pre.id
     and id <> v_token.id
     and status = 'active';

  delete from public.pre_registered_clients where id = v_pre.id;

  update public.profiles p
     set whatsapp_verified = false,
         whatsapp_verified_at = null,
         whatsapp_verified_phone = null,
         first_login_completed_at = null
   where p.id = p_new_user_id
     and p.role = 'client';

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    p_new_user_id,
    'preregistration_converted_and_deleted',
    'pre_registered_clients',
    jsonb_build_object(
      'pre_client_id', v_pre.id,
      'profile_id', p_new_user_id,
      'contact_channel', v_pre.contact_channel,
      'migrated_appointments', v_appointments,
      'migrated_payments', v_payments,
      'migrated_receipts', v_receipts,
      'migrated_renewal_requests', v_requests,
      'migrated_pendencies', v_pendencies,
      'migrated_archives', v_archives
    )
  );

  insert into public.notification_events (recipient_role, event_type, title, message, metadata, category)
  values (
    'admin',
    'pre_registration_converted_and_deleted',
    'Cadastro concluído',
    format('%s concluiu o cadastro e o pré-cadastro foi removido automaticamente.', v_pre.first_name),
    jsonb_build_object(
      'pre_client_id', v_pre.id,
      'profile_id', p_new_user_id,
      'contact_channel', v_pre.contact_channel,
      'migrated_appointments', v_appointments,
      'pre_client_deleted', true
    ),
    'general'
  );

  return jsonb_build_object(
    'success', true,
    'ok', true,
    'code', 'converted',
    'profile_id', p_new_user_id,
    'pre_client_id', v_pre.id,
    'contact_channel', v_pre.contact_channel,
    'migrated_appointments', v_appointments,
    'migrated_payments', v_payments,
    'migrated_receipts', v_receipts,
    'migrated_renewal_requests', v_requests,
    'migrated_pendencies', v_pendencies,
    'migrated_archives', v_archives,
    'pre_client_deleted', true,
    'token_status', 'used'
  );
end;
$function$;

-- 4.7) Auto-exclusão (LGPD): nada residual de verificação
create or replace function public.archive_and_erase_client_account(
  p_client_id uuid,
  p_reason text default 'Solicitação do próprio cliente (LGPD)'
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_reason text := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    'Solicitação do próprio cliente (LGPD)'
  );
  v_profile public.profiles%rowtype;
  v_anon_code text;
  v_label text;
  v_total integer := 0;
  v_completed integer := 0;
  v_cancelled integer := 0;
  v_no_show integer := 0;
  v_payments_count integer := 0;
  v_financial numeric := 0;
  v_history jsonb := '[]'::jsonb;
  v_payload jsonb;
  v_archive_id uuid;
  v_previous integer := 0;
begin
  if p_client_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe a conta do cliente.'
    );
  end if;

  if v_actor is not null and v_actor <> p_client_id then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Só a própria cliente pode excluir a conta.'
    );
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = p_client_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Conta não encontrada.'
    );
  end if;

  if v_profile.role = 'owner' then
    return jsonb_build_object(
      'ok', false, 'code', 'owner_protected',
      'message', 'A conta da proprietária não pode ser excluída.'
    );
  end if;

  v_anon_code := upper(substr(replace(p_client_id::text, '-', ''), 1, 6));
  v_label := 'Cliente Excluído #' || v_anon_code;

  select
    count(*),
    count(*) filter (where a.status = 'completed'),
    count(*) filter (
      where a.status in (
        'cancelled_in_time',
        'cancelled_by_admin',
        'cancelled_after_suspension',
        'missed_deadline',
        'rescheduled'
      )
    ),
    count(*) filter (where a.status = 'no_show')
  into v_total, v_completed, v_cancelled, v_no_show
  from public.appointments a
  where a.client_id = p_client_id;

  select count(*), coalesce(sum(pay.amount_paid), 0)
  into v_payments_count, v_financial
  from public.payments pay
  where pay.client_id = p_client_id
    and pay.status = 'paid';

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'service_name', coalesce(a.service_snapshot_name, a.service_name),
        'appointment_date', a.appointment_date,
        'start_time', a.start_time,
        'status', a.status,
        'price', a.price_snapshot,
        'amount_paid', coalesce((
          select sum(pay.amount_paid)
          from public.payments pay
          where pay.appointment_id = a.id
            and pay.status = 'paid'
        ), 0),
        'booking_code', a.booking_code,
        'receipt_code', (
          select rec.receipt_code
          from public.payment_receipts rec
          where rec.appointment_id = a.id
          order by rec.issued_at desc
          limit 1
        )
      )
      order by a.appointment_date, a.start_time
    ),
    '[]'::jsonb
  )
  into v_history
  from public.appointments a
  where a.client_id = p_client_id;

  v_payload := jsonb_build_object(
    'is_anonymized', true,
    'anon_code', v_anon_code,
    'reason', v_reason,
    'account_created_at', v_profile.created_at,
    'account_closed_at', now(),
    'totals', jsonb_build_object(
      'appointments_total', v_total,
      'appointments_completed', v_completed,
      'appointments_cancelled', v_cancelled,
      'appointments_no_show', v_no_show,
      'payments_count', v_payments_count,
      'financial_total_paid', round(v_financial, 2)
    ),
    'services_history', v_history
  );

  insert into public.system_archives (
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, amount_snapshot, reference_date, payload, archived_by
  ) values (
    'client_account_deleted',
    'profiles',
    p_client_id,
    null,
    v_label,
    true,
    'Conta de Cliente Excluída — ' || v_label,
    format(
      '%s agendamento(s) • %s pagamento(s) • encerrada em %s',
      v_total,
      v_payments_count,
      to_char(now() at time zone 'America/Manaus', 'DD/MM/YYYY')
    ),
    v_profile.role,
    v_reason,
    round(v_financial, 2),
    now(),
    v_payload,
    v_actor
  )
  on conflict on constraint system_archives_unique_record do update
    set owner_user_id = null,
        client_display_label = excluded.client_display_label,
        is_anonymized = true,
        title = excluded.title,
        subtitle = excluded.subtitle,
        archive_reason = excluded.archive_reason,
        amount_snapshot = excluded.amount_snapshot,
        reference_date = excluded.reference_date,
        payload = excluded.payload,
        archived_by = excluded.archived_by,
        archived_at = now()
  returning id into v_archive_id;

  update public.system_archives ar
     set owner_user_id = null,
         is_anonymized = true,
         client_display_label = v_label,
         payload = (
           (ar.payload - 'client_phone' - 'client_email' - 'client_cpf' - 'client_id')
           || jsonb_build_object(
             'client_name', v_label,
             'is_anonymized', true
           )
         )
   where ar.owner_user_id = p_client_id
     and ar.id <> v_archive_id;

  get diagnostics v_previous = row_count;

  update public.profiles
     set full_name = v_label,
         cpf = 'EXCL-' || upper(substr(replace(p_client_id::text, '-', ''), 1, 12)),
         phone = 'EXCL-' || upper(substr(replace(p_client_id::text, '-', ''), 1, 12)),
         email = 'excluido-' || substr(replace(p_client_id::text, '-', ''), 1, 12) || '@anonimo.invalid',
         whatsapp_verified = false,
         whatsapp_verified_at = null,
         whatsapp_verified_phone = null,
         is_active = false
   where id = p_client_id;

  delete from public.client_notes where client_id = p_client_id;
  delete from public.push_subscriptions where user_id = p_client_id;
  delete from public.client_whatsapp_verifications where user_id = p_client_id;

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, related_entity_id,
    action_url, metadata
  ) values (
    'admin',
    null,
    'account_deleted_archived',
    'general',
    'warning',
    'Conta de cliente excluída e arquivada',
    format(
      'A conta %s foi excluída pela cliente. O dossiê anonimizado foi guardado com %s agendamento(s).',
      v_label,
      v_total
    ),
    v_label || ' • ' || v_total || ' agendamento(s)',
    'archive',
    v_archive_id,
    '/admin/arquivos',
    jsonb_build_object(
      'archive_id', v_archive_id,
      'anon_code', v_anon_code,
      'reason', v_reason,
      'appointments_total', v_total,
      'appointments_archived', v_previous,
      'financial_total_paid', round(v_financial, 2)
    )
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'client_account_archived_and_erased',
    'profiles',
    jsonb_build_object(
      'archive_id', v_archive_id,
      'anon_code', v_anon_code,
      'appointments_total', v_total,
      'archives_anonymized', v_previous,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'archived_id', v_archive_id,
    'anon_code', v_anon_code,
    'appointments_archived', v_total,
    'archives_anonymized', v_previous,
    'financial_total_paid', round(v_financial, 2),
    'label', v_label
  );
end;
$function$;
-- 4.8) Banimento: apaga também as verificações
create or replace function public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_violated_clause_code text,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_clause public.privacy_policy_clauses%rowtype;
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem banir contas.');
  end if;

  select * into v_profile from public.profiles p where p.id = p_client_id for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Cliente não encontrada.');
  end if;

  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object('ok', false, 'code', 'not_allowed',
      'message', 'Não é possível banir uma conta de administrador.');
  end if;

  select * into v_clause
  from public.privacy_policy_clauses c
  where c.clause_code = p_violated_clause_code;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_clause',
      'message', 'Escolha a cláusula violada da Política de Privacidade.');
  end if;

  insert into public.identity_restrictions (
    restriction_type, cpf_hash, phone_hash, email_hash,
    violated_clause_code, violated_clause_title, violated_clause_summary,
    admin_note, created_by
  ) values (
    'banned',
    public.hash_identity_value('cpf', v_profile.cpf),
    public.hash_identity_value('phone', v_profile.phone),
    public.hash_identity_value('email', v_profile.email),
    v_clause.clause_code,
    v_clause.title,
    v_clause.summary,
    v_note,
    v_actor
  );

  delete from public.direct_messages m
   where m.conversation_id in (
     select c.id from public.direct_conversations c where c.client_id = p_client_id
   );

  delete from public.direct_conversations c where c.client_id = p_client_id;

  delete from public.client_whatsapp_verifications c where c.user_id = p_client_id;
  delete from public.push_subscriptions where user_id = p_client_id;
  delete from public.notification_user_states where user_id = p_client_id;
  delete from public.notification_events where recipient_user_id = p_client_id;
  delete from public.client_notes where client_id = p_client_id;
  delete from public.consent_records where user_id = p_client_id;
  delete from public.appointment_renewal_requests where client_id = p_client_id;
  delete from public.admin_pendencies where client_id = p_client_id;

  execute 'alter table public.payment_receipts disable trigger payment_receipts_immutable';
  begin
    delete from public.payment_receipts where client_id = p_client_id;
  exception when others then
    execute 'alter table public.payment_receipts enable trigger payment_receipts_immutable';
    raise;
  end;
  execute 'alter table public.payment_receipts enable trigger payment_receipts_immutable';

  delete from public.payments where client_id = p_client_id;
  delete from public.appointments where client_id = p_client_id;
  delete from public.system_archives where owner_user_id = p_client_id;
  delete from public.profiles where id = p_client_id;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_ban_and_erase_client',
    'profiles',
    jsonb_build_object(
      'restriction_type', 'banned',
      'clause_code', v_clause.clause_code,
      'hashes_recorded', true,
      'note', v_note
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, category, severity,
    title, message, summary_short, related_entity_type, action_url, metadata
  ) values (
    'admin',
    null,
    'client_account_banned',
    'accounts',
    'danger',
    'Cliente banido e dados excluídos',
    format('Um cliente foi banido por violar a cláusula %s. Todos os dados foram excluídos; restam apenas hashes de proteção.',
      v_clause.clause_code),
    'Banimento • ' || v_clause.clause_code,
    'identity_restriction',
    '/admin/moderacao',
    jsonb_build_object('clause_code', v_clause.clause_code)
  );

  return jsonb_build_object(
    'banned_and_erased', true,
    'clause_code', v_clause.clause_code,
    'clause_title', v_clause.title
  );
end;
$function$;

-- ============================================================================
-- 5) PERMISSÕES
-- ============================================================================

revoke all on function public.get_my_whatsapp_verification_status() from anon, public;
revoke all on function public.client_update_unverified_phone(text) from anon, public;
revoke all on function public.admin_list_pending_whatsapp_verifications(text) from anon, public;
revoke all on function public.admin_approve_whatsapp_verification(uuid, text) from anon, public;
revoke all on function public.admin_update_whatsapp_verification_settings(boolean, text, integer) from anon, public;
revoke all on function public.is_client_whatsapp_verified(uuid) from anon, public;

grant execute on function public.get_my_whatsapp_verification_status() to authenticated;
grant execute on function public.client_update_unverified_phone(text) to authenticated;
grant execute on function public.admin_list_pending_whatsapp_verifications(text) to authenticated;
grant execute on function public.admin_approve_whatsapp_verification(uuid, text) to authenticated;
grant execute on function public.admin_update_whatsapp_verification_settings(boolean, text, integer) to authenticated;
grant execute on function public.is_client_whatsapp_verified(uuid) to authenticated;

grant execute on function public.get_my_whatsapp_verification_status() to service_role;
grant execute on function public.client_update_unverified_phone(text) to service_role;
grant execute on function public.admin_list_pending_whatsapp_verifications(text) to service_role;
grant execute on function public.admin_approve_whatsapp_verification(uuid, text) to service_role;
grant execute on function public.admin_update_whatsapp_verification_settings(boolean, text, integer) to service_role;

-- ============================================================================
-- 6) QUERIES DE VALIDAÇÃO (rodar à parte, não aplicam mudanças)
-- ============================================================================
--
-- (1) Status de cliente não verificado vs. admin (com claims de teste):
--     select set_config('request.jwt.claims',
--       json_build_object('sub','<uuid-do-cliente>','role','authenticated')::text, true);
--     select public.get_my_whatsapp_verification_status();
--     -- esperado: role 'client', requires_verification true, whatsapp_verified false
--
--     select set_config('request.jwt.claims',
--       json_build_object('sub','036154ee-d65b-47b4-b6c7-237193cf7089','role','authenticated')::text, true);
--     select public.get_my_whatsapp_verification_status();
--     -- esperado: role 'owner'/'admin', requires_verification false, whatsapp_verified true
--
-- (2) Bloqueio da criação de agendamento antes da verificação:
--     select public.create_appointment(
--       '<uuid-do-cliente>', '<uuid-do-servico>', current_date + 1, '10:00', null, 'standard', null);
--     -- esperado: exceção
--     -- WHATSAPP_VERIFICATION_REQUIRED: Confirme seu código no WhatsApp Business
--     -- antes de utilizar esta função.
--
--     select public.send_direct_message('Oi, tudo bem?', null, null);
--     -- esperado (cliente não verificado): mesma exceção
--
-- (3) Liberação imediata após a aprovação:
--     select public.admin_approve_whatsapp_verification('<uuid-da-verificacao>');
--     -- esperado: { "ok": true, "approved": true, "user_id": "..." }
--     select public.get_my_whatsapp_verification_status();
--     -- esperado: requires_verification false, whatsapp_verified true,
--     --           active_request null
--     select public.create_appointment(...);
--     -- esperado: { "ok": true, "code": "created", ... }
--
-- Conferência de segurança:
--     set role authenticated;
--     select * from public.client_whatsapp_verifications;
--     -- esperado: erro de permissão (permission denied)
