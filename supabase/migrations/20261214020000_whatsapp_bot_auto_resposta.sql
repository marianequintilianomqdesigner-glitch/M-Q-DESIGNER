-- ============================================================================
-- ROBÔ DE RESPOSTA AUTOMÁTICA NO WHATSAPP BUSINESS (100% GRATUITO)
-- Mariane Quintiliano | Nail Designer
--
-- Regra do robô: a cliente SEMPRE manda a 1ª mensagem no WhatsApp (janela de
-- serviço de 24h da Meta Cloud API). O robô só responde dentro dessa janela,
-- com no máximo 950 mensagens de saída no mês (limite gratuito 1.000 - folga).
--
-- Cobre:
--   • código de 6 dígitos no 1º login (first_login);
--   • código de 6 dígitos em Esqueci a Senha (password_reset);
--   • respostas automáticas de todas as ações do portal (novo agendamento,
--     cancelamento no prazo, reagendamento, perda de prazo/fila, renovação por
--     atraso, substituição de suspenso, recibo de pagamento, confirmação geral);
--   • consulta rápida do próximo agendamento e menu de boas-vindas.
--
-- Link oficial conectado: https://wa.me/message/HAYNZGWGHWPUM1
--
-- 100% plano gratuito: sem cron, sem Edge Function, sem extensão paga.
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
--
-- Depende de:
--   20261207000000_infra_base_governanca.sql      (business_settings, set_updated_at)
--   20261207010000_etapa1_profiles_auth_rls.sql   (profiles, RLS, grants)
--   20261208000000_etapa4_motor_agendamentos.sql  (appointments, booking_code)
--   20261208010000_etapa5_precadastro_suspensao.sql (pre_registered_clients)
--   20261212190000_whatsapp_primeiro_login_verificacao.sql
--   20261214010000_consolidacao_financeiro_perfil_rls.sql (is_admin_or_owner)
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ============================================================================
-- 1. CONFIGURAÇÕES DO ROBÔ E LINK OFICIAL EM public.business_settings
-- ============================================================================

alter table public.business_settings
  add column if not exists whatsapp_official_link text not null
    default 'https://wa.me/message/HAYNZGWGHWPUM1',
  add column if not exists whatsapp_link_strategy text not null
    default 'official_link_copy',
  add column if not exists whatsapp_bot_mode text not null
    default 'meta_cloud_free_window',
  add column if not exists whatsapp_bot_enabled boolean not null default true,
  add column if not exists whatsapp_bot_monthly_cap integer not null default 950,
  add column if not exists require_whatsapp_first_login boolean not null default true,
  add column if not exists allow_whatsapp_password_reset boolean not null default true,
  add column if not exists whatsapp_otp_expiry_minutes integer not null default 15;

-- CHECKs nomeados, criados só quando faltam (idempotente e sem duplicidade).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_link_strategy_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_link_strategy_check
      check (whatsapp_link_strategy in ('official_link_copy', 'phone_prefill'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_bot_mode_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_bot_mode_check
      check (whatsapp_bot_mode in ('meta_cloud_free_window', 'universal_bridge', 'manual_assisted'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_bot_monthly_cap_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_bot_monthly_cap_check
      check (whatsapp_bot_monthly_cap between 100 and 1000);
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

  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_official_link_not_blank_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_official_link_not_blank_check
      check (char_length(btrim(whatsapp_official_link)) > 0);
  end if;
end $$;

-- Registro ativo: link oficial conectado e WhatsApp real do estúdio.
update public.business_settings bs
   set whatsapp_official_link = 'https://wa.me/message/HAYNZGWGHWPUM1',
       phone_whatsapp = coalesce(nullif(btrim(bs.phone_whatsapp), ''), '5569993626777'),
       updated_at = now()
 where bs.id = (
   select bs2.id
   from public.business_settings bs2
   order by bs2.updated_at desc
   limit 1
 );

-- 1.1) Leitura pública para o portal e para o robô (sem dado sensível).
create or replace function public.get_public_whatsapp_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row public.business_settings%rowtype;
begin
  select * into v_row
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'studio_name', 'Mariane Quintiliano | Nail Designer',
      'whatsapp_official_link', 'https://wa.me/message/HAYNZGWGHWPUM1',
      'phone_whatsapp', '5569993626777',
      'whatsapp_link_strategy', 'official_link_copy',
      'whatsapp_bot_mode', 'meta_cloud_free_window',
      'whatsapp_bot_enabled', true,
      'instagram_handle', '@marianequintiliano',
      'late_tolerance_minutes', 15,
      'cancellation_limit_hours', 24,
      'require_whatsapp_first_login', true,
      'allow_whatsapp_password_reset', true,
      'whatsapp_otp_expiry_minutes', 15
    );
  end if;

  return jsonb_build_object(
    'studio_name', coalesce(v_row.studio_name, 'Mariane Quintiliano | Nail Designer'),
    'whatsapp_official_link', coalesce(nullif(btrim(v_row.whatsapp_official_link), ''), 'https://wa.me/message/HAYNZGWGHWPUM1'),
    'phone_whatsapp', regexp_replace(coalesce(v_row.phone_whatsapp, ''), '[^0-9]', '', 'g'),
    'whatsapp_link_strategy', coalesce(v_row.whatsapp_link_strategy, 'official_link_copy'),
    'whatsapp_bot_mode', coalesce(v_row.whatsapp_bot_mode, 'meta_cloud_free_window'),
    'whatsapp_bot_enabled', coalesce(v_row.whatsapp_bot_enabled, true),
    'instagram_handle', v_row.instagram_handle,
    'late_tolerance_minutes', coalesce(v_row.late_tolerance_minutes, 15),
    'cancellation_limit_hours', coalesce(v_row.cancellation_limit_hours, 24),
    'require_whatsapp_first_login', coalesce(v_row.require_whatsapp_first_login, true),
    'allow_whatsapp_password_reset', coalesce(v_row.allow_whatsapp_password_reset, true),
    'whatsapp_otp_expiry_minutes', coalesce(v_row.whatsapp_otp_expiry_minutes, 15)
  );
end;
$$;

revoke all on function public.get_public_whatsapp_config() from public;
grant execute on function public.get_public_whatsapp_config() to anon, authenticated, service_role;

-- ============================================================================
-- 2. NORMALIZAÇÃO DE TELEFONE BRASILEIRO (8 E 9 DÍGITOS)
-- ----------------------------------------------------------------------------
-- A Meta costuma mandar 556993626777 (12 dígitos) mesmo quando a cliente
-- cadastrou 5569993626777 (13 dígitos). A chave canônica tem SEMPRE 12 dígitos
-- (55 + DDD + 8 dígitos, sem o nono dígito) para o casamento ser exato.
-- ============================================================================

create or replace function public.br_phone_canonical_key(p_phone text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  v_digits text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
begin
  if v_digits = '' then
    return '';
  end if;

  -- 55 + DDD + 9 + 8 dígitos  ->  55 + DDD + 8 dígitos
  if char_length(v_digits) = 13 and left(v_digits, 2) = '55' then
    return '55' || substr(v_digits, 3, 2) || substr(v_digits, 6, 8);
  end if;

  -- DDD + 9 + 8 dígitos (sem 55)  ->  55 + DDD + 8 dígitos
  if char_length(v_digits) = 11 then
    return '55' || substr(v_digits, 1, 2) || substr(v_digits, 4, 8);
  end if;

  -- DDD + 8 dígitos (fixo antigo, sem 55)  ->  55 + DDD + 8 dígitos
  if char_length(v_digits) = 10 then
    return '55' || v_digits;
  end if;

  return v_digits;
end;
$$;

revoke all on function public.br_phone_canonical_key(text) from public;
grant execute on function public.br_phone_canonical_key(text) to anon, authenticated, service_role;

-- Busca instantânea do robô pelo número que chegou no webhook.
create index if not exists profiles_phone_canonical_key_idx
  on public.profiles (public.br_phone_canonical_key(phone));

create index if not exists pre_registered_clients_phone_canonical_key_idx
  on public.pre_registered_clients (public.br_phone_canonical_key(phone));

-- ============================================================================
-- 3. client_whatsapp_verifications: 1º LOGIN + ESQUECI A SENHA
-- ============================================================================

alter table public.client_whatsapp_verifications
  add column if not exists purpose text not null default 'first_login',
  add column if not exists phone_canonical text,
  add column if not exists request_token text,
  add column if not exists auto_replied_at timestamptz,
  add column if not exists wa_inbound_message_id text,
  add column if not exists wa_outbound_message_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'client_whatsapp_verifications_purpose_check'
      and conrelid = 'public.client_whatsapp_verifications'::regclass
  ) then
    alter table public.client_whatsapp_verifications
      add constraint client_whatsapp_verifications_purpose_check
      check (purpose in ('first_login', 'password_reset'));
  end if;
end $$;

create unique index if not exists client_whatsapp_verifications_request_token_key
  on public.client_whatsapp_verifications (request_token)
  where request_token is not null;

create index if not exists client_whatsapp_verifications_canonical_status_idx
  on public.client_whatsapp_verifications (phone_canonical, status, expires_at desc);

-- Backfill dos registros antigos e preenchimento automático em toda escrita.
update public.client_whatsapp_verifications c
   set phone_canonical = public.br_phone_canonical_key(c.phone)
 where c.phone_canonical is distinct from public.br_phone_canonical_key(c.phone);

create or replace function public.set_whatsapp_verification_canonical()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_token text;
  v_try integer := 0;
begin
  new.phone_canonical := public.br_phone_canonical_key(new.phone);

  -- Código público curto de rastreio (o código de 6 dígitos continua secreto
  -- em code_hash + encrypted_code).
  if new.request_token is null or btrim(new.request_token) = '' then
    loop
      v_try := v_try + 1;
      v_token := 'COD-' || lpad((floor(random() * 10000))::integer::text, 4, '0');

      exit when not exists (
        select 1
        from public.client_whatsapp_verifications c
        where c.request_token = v_token
      ) or v_try >= 20;
    end loop;

    new.request_token := v_token;
  else
    new.request_token := upper(btrim(new.request_token));
  end if;

  return new;
end;
$$;

drop trigger if exists client_whatsapp_verifications_set_canonical on public.client_whatsapp_verifications;
create trigger client_whatsapp_verifications_set_canonical
before insert or update on public.client_whatsapp_verifications
for each row execute function public.set_whatsapp_verification_canonical();

-- RLS continua 100% bloqueado para anon/authenticated (somente service_role e
-- RPCs SECURITY DEFINER; code_hash/encrypted_code nunca são expostos).
alter table public.client_whatsapp_verifications enable row level security;

revoke all on table public.client_whatsapp_verifications from anon, authenticated;
revoke all on table public.client_whatsapp_verifications from public;
grant all on table public.client_whatsapp_verifications to service_role;

-- ============================================================================
-- 4. FILA DE RESPOSTAS DA PLATAFORMA (whatsapp_bot_outbox)
-- ============================================================================

create table if not exists public.whatsapp_bot_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete cascade,
  phone text not null,
  phone_canonical text not null,
  event_type text not null
    constraint whatsapp_bot_outbox_event_type_check
    check (event_type in (
      'new_booking',
      'cancelled_in_time',
      'rescheduled_booking',
      'missed_deadline_queue',
      'renewal_requested',
      'replacing_suspended',
      'payment_receipt',
      'general_confirmation'
    )),
  reference_code text not null,
  related_entity_id uuid,
  reply_text text not null,
  status text not null default 'waiting_client_message'
    constraint whatsapp_bot_outbox_status_check
    check (status in ('waiting_client_message', 'sent', 'expired', 'cancelled')),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  sent_at timestamptz,
  wa_inbound_message_id text,
  wa_outbound_message_id text,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_bot_outbox_phone_status_idx
  on public.whatsapp_bot_outbox (phone_canonical, status, created_at desc);

create index if not exists whatsapp_bot_outbox_reference_idx
  on public.whatsapp_bot_outbox (reference_code);

create index if not exists whatsapp_bot_outbox_expires_idx
  on public.whatsapp_bot_outbox (expires_at)
  where status = 'waiting_client_message';

alter table public.whatsapp_bot_outbox enable row level security;

revoke all on table public.whatsapp_bot_outbox from anon;
revoke all on table public.whatsapp_bot_outbox from public;
grant select on table public.whatsapp_bot_outbox to authenticated;
grant all on table public.whatsapp_bot_outbox to service_role;

drop policy if exists whatsapp_bot_outbox_select_own on public.whatsapp_bot_outbox;
create policy whatsapp_bot_outbox_select_own
on public.whatsapp_bot_outbox for select
to authenticated
using (user_id = (select auth.uid()));

-- ============================================================================
-- 5. COTA GRATUITA E AUDITORIA (whatsapp_bot_logs)
-- ============================================================================

create table if not exists public.whatsapp_bot_logs (
  id uuid primary key default gen_random_uuid(),
  month_key text not null default to_char(now() at time zone 'America/Porto_Velho', 'YYYY-MM'),
  direction text not null
    constraint whatsapp_bot_logs_direction_check
    check (direction in ('inbound', 'outbound')),
  provider text not null
    constraint whatsapp_bot_logs_provider_check
    check (provider in ('meta_cloud_free_window', 'universal_bridge')),
  wa_message_id text unique,
  sender_phone_canonical text not null,
  matched_type text,
  status text not null default 'processed'
    constraint whatsapp_bot_logs_status_check
    check (status in ('processed', 'sent', 'skipped_cap', 'failed')),
  error_detail text,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_bot_logs_month_idx
  on public.whatsapp_bot_logs (month_key, direction, provider, status);

create index if not exists whatsapp_bot_logs_canonical_idx
  on public.whatsapp_bot_logs (sender_phone_canonical, created_at desc);

alter table public.whatsapp_bot_logs enable row level security;

revoke all on table public.whatsapp_bot_logs from anon;
revoke all on table public.whatsapp_bot_logs from public;
grant select on table public.whatsapp_bot_logs to authenticated;
grant all on table public.whatsapp_bot_logs to service_role;

drop policy if exists whatsapp_bot_logs_select_staff on public.whatsapp_bot_logs;
create policy whatsapp_bot_logs_select_staff
on public.whatsapp_bot_logs for select
to authenticated
using (public.is_admin_or_owner());

-- ============================================================================
-- 6.1) RPC: enfileirar a resposta automática (portal do cliente)
-- ============================================================================

create or replace function public.enqueue_whatsapp_bot_reply(
  p_event_type text,
  p_reference_code text,
  p_reply_text text,
  p_related_entity_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_event text := lower(btrim(coalesce(p_event_type, '')));
  v_reference text := btrim(coalesce(p_reference_code, ''));
  v_reply text := btrim(coalesce(p_reply_text, ''));
  v_profile public.profiles%rowtype;
  v_settings public.business_settings%rowtype;
  v_phone text;
  v_canon text;
  v_enabled boolean := true;
  v_link text := 'https://wa.me/message/HAYNZGWGHWPUM1';
  v_outbox_id uuid;
begin
  if v_actor is null then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'É necessário estar autenticada.';
  end if;

  if v_event not in (
    'new_booking', 'cancelled_in_time', 'rescheduled_booking',
    'missed_deadline_queue', 'renewal_requested', 'replacing_suspended',
    'payment_receipt', 'general_confirmation'
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_event_type',
      'message', 'Tipo de evento inválido para o robô de WhatsApp.',
      'outbox_id', null
    );
  end if;

  if v_reference = '' then
    raise exception 'WHATSAPP_BOT_REFERENCE_REQUIRED' using errcode = 'P0001',
      message = 'Informe o código de referência da resposta.';
  end if;

  if v_reply = '' then
    raise exception 'WHATSAPP_BOT_REPLY_REQUIRED' using errcode = 'P0001',
      message = 'A mensagem da resposta está vazia.';
  end if;

  if char_length(v_reply) > 2000 then
    raise exception 'WHATSAPP_BOT_REPLY_TOO_LONG' using errcode = 'P0001',
      message = 'A mensagem deve ter no máximo 2000 caracteres.';
  end if;

  select * into v_profile
  from public.profiles p
  where p.id = v_actor;

  if not found then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001',
      message = 'Perfil não encontrado.';
  end if;

  if v_profile.role <> 'client' then
    raise exception 'WHATSAPP_BOT_CLIENT_ONLY' using errcode = 'P0001',
      message = 'Somente contas de cliente usam esta fila de respostas.';
  end if;

  select * into v_settings
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_enabled := coalesce(v_settings.whatsapp_bot_enabled, true);
  v_link := coalesce(nullif(btrim(v_settings.whatsapp_official_link), ''), v_link);

  if not v_enabled then
    return jsonb_build_object(
      'ok', true,
      'enqueued', false,
      'outbox_id', null,
      'reference_code', v_reference,
      'official_link', v_link,
      'bot_enabled', false
    );
  end if;

  v_phone := regexp_replace(coalesce(v_profile.phone, ''), '[^0-9]', '', 'g');
  v_canon := public.br_phone_canonical_key(v_phone);

  if v_canon = '' then
    return jsonb_build_object(
      'ok', false,
      'code', 'phone_missing',
      'message', 'A conta não tem WhatsApp cadastrado.',
      'outbox_id', null,
      'official_link', v_link,
      'bot_enabled', true
    );
  end if;

  -- Uma ação repetida não deve empilhar respostas antigas da mesma origem.
  if p_related_entity_id is not null then
    update public.whatsapp_bot_outbox o
       set status = 'cancelled'
     where o.user_id = v_actor
       and o.event_type = v_event
       and o.related_entity_id = p_related_entity_id
       and o.status = 'waiting_client_message';
  end if;

  insert into public.whatsapp_bot_outbox (
    user_id, phone, phone_canonical, event_type, reference_code,
    related_entity_id, reply_text, status, expires_at
  ) values (
    v_actor, v_phone, v_canon, v_event, v_reference,
    p_related_entity_id, v_reply, 'waiting_client_message', now() + interval '24 hours'
  )
  returning id into v_outbox_id;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'enqueue_whatsapp_bot_reply',
    'whatsapp_bot_outbox',
    jsonb_build_object(
      'outbox_id', v_outbox_id,
      'event_type', v_event,
      'reference_code', v_reference,
      'related_entity_id', p_related_entity_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'enqueued', true,
    'outbox_id', v_outbox_id,
    'reference_code', v_reference,
    'official_link', v_link,
    'bot_enabled', true
  );
end;
$$;

revoke all on function public.enqueue_whatsapp_bot_reply(text, text, text, uuid) from public, anon;
grant execute on function public.enqueue_whatsapp_bot_reply(text, text, text, uuid) to authenticated, service_role;

-- ============================================================================
-- 6.2) RPC: resolver a 1ª mensagem da cliente (webhook da Vercel)
-- ----------------------------------------------------------------------------
-- EXCLUSIVO de service_role. Ordem de prioridade:
--   1. código de 6 dígitos pendente (1º login / esqueci a senha);
--   2. resposta pendente da plataforma (outbox);
--   3. cliente cadastrada pedindo informação (próximo agendamento);
--   4. número não cadastrado (menu de boas-vindas).
-- ============================================================================

create or replace function public.bot_resolve_inbound_context(
  p_sender_phone text,
  p_inbound_text text,
  p_wa_message_id text default null,
  p_provider text default 'meta_cloud_free_window'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_provider text := lower(btrim(coalesce(p_provider, 'meta_cloud_free_window')));
  v_message_id text := nullif(btrim(coalesce(p_wa_message_id, '')), '');
  v_text text := btrim(coalesce(p_inbound_text, ''));
  v_canon text := public.br_phone_canonical_key(p_sender_phone);
  v_month text := to_char(now() at time zone 'America/Porto_Velho', 'YYYY-MM');
  v_settings public.business_settings%rowtype;
  v_studio text := 'Mariane Quintiliano | Nail Designer';
  v_link text := 'https://wa.me/message/HAYNZGWGHWPUM1';
  v_cap integer := 950;
  v_used integer := 0;
  v_client_id uuid;
  v_client_name text;
  v_first_name text;
  v_verif public.client_whatsapp_verifications%rowtype;
  v_outbox public.whatsapp_bot_outbox%rowtype;
  v_pending integer := 0;
  v_next jsonb;
  v_response jsonb;
  v_matched text;
  v_pre_name text;
  v_expiry_minutes integer := 15;
begin
  if v_provider not in ('meta_cloud_free_window', 'universal_bridge') then
    v_provider := 'meta_cloud_free_window';
  end if;

  if v_canon = '' then
    return jsonb_build_object('should_reply', false, 'reason', 'invalid_phone');
  end if;

  -- Idempotência: a Meta reenvia o mesmo webhook. Nunca responder duas vezes.
  if v_message_id is not null and exists (
    select 1 from public.whatsapp_bot_logs l where l.wa_message_id = v_message_id
  ) then
    return jsonb_build_object('duplicate', true, 'should_reply', false);
  end if;

  select * into v_settings
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_studio := coalesce(nullif(btrim(v_settings.studio_name), ''), v_studio);
  v_link := coalesce(nullif(btrim(v_settings.whatsapp_official_link), ''), v_link);
  v_cap := coalesce(v_settings.whatsapp_bot_monthly_cap, 950);
  v_expiry_minutes := coalesce(v_settings.whatsapp_otp_expiry_minutes, 15);

  -- Trava de custo zero: conta só o que a Meta cobraria (janela de 24h).
  select count(*)
    into v_used
  from public.whatsapp_bot_logs l
  where l.month_key = v_month
    and l.direction = 'outbound'
    and l.provider = 'meta_cloud_free_window'
    and l.status = 'sent';

  if v_provider = 'meta_cloud_free_window' and v_used >= v_cap then
    insert into public.whatsapp_bot_logs (
      month_key, direction, provider, wa_message_id,
      sender_phone_canonical, matched_type, status, error_detail
    ) values (
      v_month, 'inbound', v_provider, v_message_id,
      v_canon, 'monthly_cap_reached', 'skipped_cap',
      format('Cota gratuita atingida: %s de %s mensagens em %s.', v_used, v_cap, v_month)
    )
    on conflict (wa_message_id) do nothing;

    return jsonb_build_object(
      'should_reply', false,
      'reason', 'monthly_cap_reached',
      'monthly_used', v_used,
      'monthly_cap', v_cap
    );
  end if;

  -- Expira sozinho o que venceu (sem cron).
  update public.client_whatsapp_verifications c
     set status = 'expired'
   where c.phone_canonical = v_canon
     and c.status in ('pending', 'sent_to_whatsapp')
     and c.expires_at <= now();

  update public.whatsapp_bot_outbox o
     set status = 'expired'
   where o.phone_canonical = v_canon
     and o.status = 'waiting_client_message'
     and o.expires_at <= now();

  select p.id, p.full_name
    into v_client_id, v_client_name
  from public.profiles p
  where public.br_phone_canonical_key(p.phone) = v_canon
    and p.role = 'client'
  order by p.created_at
  limit 1;

  v_first_name := split_part(coalesce(nullif(btrim(v_client_name), ''), 'Cliente'), ' ', 1);

  -- PRIORIDADE 1: código de 6 dígitos pendente.
  select * into v_verif
  from public.client_whatsapp_verifications c
  where c.phone_canonical = v_canon
    and c.status in ('pending', 'sent_to_whatsapp')
    and c.expires_at > now()
  order by
    (c.request_token is not null and v_text ilike '%' || c.request_token || '%') desc,
    c.created_at desc
  limit 1;

  if found then
    update public.client_whatsapp_verifications c
       set status = 'sent_to_whatsapp',
           sent_at = coalesce(c.sent_at, now()),
           auto_replied_at = now(),
           wa_inbound_message_id = coalesce(v_message_id, c.wa_inbound_message_id)
     where c.id = v_verif.id;

    v_matched := case when v_verif.purpose = 'password_reset'
                      then 'password_reset_otp' else 'first_login_otp' end;

    v_response := jsonb_build_object(
      'should_reply', true,
      'action', 'send_otp',
      'verification_id', v_verif.id,
      'purpose', v_verif.purpose,
      'encrypted_code', v_verif.encrypted_code,
      'request_token', v_verif.request_token,
      'client_name', v_first_name,
      'expiry_minutes', greatest(
        1,
        ceil(extract(epoch from (v_verif.expires_at - now())) / 60)::integer
      ),
      'expires_at', v_verif.expires_at,
      'provider', v_provider,
      'official_link', v_link,
      'monthly_used', v_used,
      'monthly_cap', v_cap
    );

    insert into public.whatsapp_bot_logs (
      month_key, direction, provider, wa_message_id,
      sender_phone_canonical, matched_type, status
    ) values (
      v_month, 'inbound', v_provider, v_message_id,
      v_canon, v_matched, 'processed'
    )
    on conflict (wa_message_id) do nothing;

    return v_response;
  end if;

  -- PRIORIDADE 2: resposta oficial pendente da plataforma.
  select * into v_outbox
  from public.whatsapp_bot_outbox o
  where o.phone_canonical = v_canon
    and o.status = 'waiting_client_message'
    and o.expires_at > now()
  order by
    (v_text ilike '%' || o.reference_code || '%') desc,
    (o.wa_inbound_message_id is null) desc,
    o.created_at desc
  limit 1;

  if found then
    select count(*)
      into v_pending
    from public.whatsapp_bot_outbox o
    where o.phone_canonical = v_canon
      and o.status = 'waiting_client_message'
      and o.expires_at > now();

    update public.whatsapp_bot_outbox o
       set wa_inbound_message_id = coalesce(v_message_id, o.wa_inbound_message_id)
     where o.id = v_outbox.id;

    v_response := jsonb_build_object(
      'should_reply', true,
      'action', 'send_outbox',
      'outbox_id', v_outbox.id,
      'event_type', v_outbox.event_type,
      'reference_code', v_outbox.reference_code,
      'reply_text', v_outbox.reply_text,
      'client_name', v_first_name,
      'pending_count', v_pending,
      'provider', v_provider,
      'official_link', v_link,
      'monthly_used', v_used,
      'monthly_cap', v_cap
    );

    insert into public.whatsapp_bot_logs (
      month_key, direction, provider, wa_message_id,
      sender_phone_canonical, matched_type, status
    ) values (
      v_month, 'inbound', v_provider, v_message_id,
      v_canon, 'outbox_event', 'processed'
    )
    on conflict (wa_message_id) do nothing;

    return v_response;
  end if;

  -- PRIORIDADE 3: cliente cadastrada pedindo informação rápida.
  if v_client_id is not null then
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
    into v_next
    from public.appointments a
    where a.client_id = v_client_id
      and a.status in ('confirmed', 'suspended')
      and coalesce(a.appointment_date, a.scheduled_date)
          >= (now() at time zone 'America/Porto_Velho')::date
    order by coalesce(a.appointment_date, a.scheduled_date), a.start_time
    limit 1;

    v_response := jsonb_build_object(
      'should_reply', true,
      'action', 'send_client_status',
      'client_name', v_first_name,
      'next_appointment', v_next,
      'studio_name', v_studio,
      'official_link', v_link,
      'late_tolerance_minutes', coalesce(v_settings.late_tolerance_minutes, 15),
      'cancellation_limit_hours', coalesce(v_settings.cancellation_limit_hours, 24),
      'provider', v_provider,
      'monthly_used', v_used,
      'monthly_cap', v_cap
    );

    insert into public.whatsapp_bot_logs (
      month_key, direction, provider, wa_message_id,
      sender_phone_canonical, matched_type, status
    ) values (
      v_month, 'inbound', v_provider, v_message_id,
      v_canon, 'next_appointment_menu', 'processed'
    )
    on conflict (wa_message_id) do nothing;

    return v_response;
  end if;

  -- PRIORIDADE 4: número ainda não cadastrado.
  v_pre_name := null;

  select nullif(btrim(pc.first_name), '')
    into v_pre_name
  from public.pre_registered_clients pc
  where pc.status = 'pending'
    and public.br_phone_canonical_key(pc.phone) = v_canon
  order by pc.created_at desc
  limit 1;

  v_response := jsonb_build_object(
    'should_reply', true,
    'action', 'send_welcome_menu',
    'studio_name', v_studio,
    'is_preregistered', (v_pre_name is not null),
    'first_name', coalesce(v_pre_name, 'Cliente'),
    'official_link', v_link,
    'require_whatsapp_first_login', coalesce(v_settings.require_whatsapp_first_login, true),
    'allow_whatsapp_password_reset', coalesce(v_settings.allow_whatsapp_password_reset, true),
    'otp_expiry_minutes', v_expiry_minutes,
    'provider', v_provider,
    'monthly_used', v_used,
    'monthly_cap', v_cap
  );

  insert into public.whatsapp_bot_logs (
    month_key, direction, provider, wa_message_id,
    sender_phone_canonical, matched_type, status
  ) values (
    v_month, 'inbound', v_provider, v_message_id,
    v_canon, 'unregistered_welcome', 'processed'
  )
  on conflict (wa_message_id) do nothing;

  return v_response;
end;
$$;

-- Somente o backend (service_role) fala com esta função.
revoke all on function public.bot_resolve_inbound_context(text, text, text, text) from public, anon, authenticated;
grant execute on function public.bot_resolve_inbound_context(text, text, text, text) to service_role;

-- ============================================================================
-- 6.3) RPC: painel do robô no admin
-- ============================================================================

create or replace function public.admin_get_whatsapp_bot_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month text := to_char(now() at time zone 'America/Porto_Velho', 'YYYY-MM');
  v_settings public.business_settings%rowtype;
  v_used integer := 0;
  v_cap integer := 950;
  v_otp_sent integer := 0;
  v_inbound integer := 0;
  v_events integer := 0;
  v_skipped integer := 0;
  v_logs jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver o painel do robô.'
    );
  end if;

  select * into v_settings
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_cap := coalesce(v_settings.whatsapp_bot_monthly_cap, 950);

  select
    count(*) filter (where l.direction = 'outbound' and l.provider = 'meta_cloud_free_window' and l.status = 'sent'),
    count(*) filter (where l.direction = 'inbound'),
    count(*) filter (where l.matched_type in ('first_login_otp', 'password_reset_otp')),
    count(*) filter (where l.matched_type = 'outbox_event'),
    count(*) filter (where l.status = 'skipped_cap')
  into v_used, v_inbound, v_otp_sent, v_events, v_skipped
  from public.whatsapp_bot_logs l
  where l.month_key = v_month;

  select coalesce(jsonb_agg(s.item order by s.created_at desc), '[]'::jsonb)
    into v_logs
  from (
    select
      l.created_at,
      jsonb_build_object(
        'id', l.id,
        'month_key', l.month_key,
        'direction', l.direction,
        'provider', l.provider,
        'wa_message_id', l.wa_message_id,
        'sender_phone_canonical', l.sender_phone_canonical,
        'matched_type', l.matched_type,
        'status', l.status,
        'error_detail', l.error_detail,
        'created_at', l.created_at
      ) as item
    from public.whatsapp_bot_logs l
    order by l.created_at desc
    limit 20
  ) s;

  return jsonb_build_object(
    'ok', true,
    'month_key', v_month,
    'monthly_outbound_used', v_used,
    'monthly_cap', v_cap,
    'remaining_free', greatest(v_cap - v_used, 0),
    'monthly_inbound', v_inbound,
    'monthly_otp_auto_delivered', v_otp_sent,
    'monthly_outbox_events', v_events,
    'monthly_skipped_cap', v_skipped,
    'whatsapp_bot_mode', coalesce(v_settings.whatsapp_bot_mode, 'meta_cloud_free_window'),
    'whatsapp_bot_enabled', coalesce(v_settings.whatsapp_bot_enabled, true),
    'whatsapp_official_link', coalesce(nullif(btrim(v_settings.whatsapp_official_link), ''), 'https://wa.me/message/HAYNZGWGHWPUM1'),
    'whatsapp_link_strategy', coalesce(v_settings.whatsapp_link_strategy, 'official_link_copy'),
    'whatsapp_otp_expiry_minutes', coalesce(v_settings.whatsapp_otp_expiry_minutes, 15),
    'require_whatsapp_first_login', coalesce(v_settings.require_whatsapp_first_login, true),
    'allow_whatsapp_password_reset', coalesce(v_settings.allow_whatsapp_password_reset, true),
    'last_logs', v_logs
  );
end;
$$;

revoke all on function public.admin_get_whatsapp_bot_dashboard() from public, anon;
grant execute on function public.admin_get_whatsapp_bot_dashboard() to authenticated, service_role;

-- ============================================================================
-- 7. GRANTS DO CONTRATO
-- ============================================================================

do $$
begin
  if to_regprocedure('public.admin_list_pending_whatsapp_verifications(text)') is not null then
    revoke all on function public.admin_list_pending_whatsapp_verifications(text) from public, anon;
    grant execute on function public.admin_list_pending_whatsapp_verifications(text) to authenticated, service_role;
  end if;
end $$;

revoke all on function public.set_whatsapp_verification_canonical() from public, anon, authenticated;

-- ============================================================================
-- FIM
-- ============================================================================
