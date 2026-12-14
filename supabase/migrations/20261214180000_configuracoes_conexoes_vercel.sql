-- ============================================================================
-- CONFIGURAÇÕES ÚNICAS + CONEXÕES VERCEL (100% PLANO GRATUITO)
-- Mariane Quintiliano | Nail Designer
--
-- Fonte única: public.business_settings
-- Robô: whatsapp_bot_outbox / whatsapp_bot_logs / bot_resolve_inbound_context
-- Link individual de pré-cadastro reutilizável: pre_registration_tokens.encrypted_token
--
-- Idempotente: add column if not exists / create or replace / do $$ guardas.
-- Depende de:
--   20261207000000_infra_base_governanca.sql
--   20261208010000_etapa5_precadastro_suspensao.sql
--   20261209000000_pre_cadastro_canais_whatsapp_instagram.sql
--   20261212190000_whatsapp_primeiro_login_verificacao.sql
--   20261214010000_consolidacao_financeiro_perfil_rls.sql
--   20261214020000_whatsapp_bot_auto_resposta.sql
-- ============================================================================

-- ============================================================================
-- 1. public.business_settings — colunas exatas + registro ativo
-- ============================================================================

-- Colunas herdadas das migrações anteriores: redeclaradas só para manter este
-- arquivo idêntico ao banco de produção (nenhuma delas muda valor ou regra).
alter table public.business_settings
  add column if not exists slot_interval_minutes integer default 15,
  add column if not exists whatsapp_mode text not null default 'wa_me_business',
  add column if not exists whatsapp_api_enabled boolean not null default false,
  add column if not exists whatsapp_otp_dispatch_mode text not null default 'free_assisted';

alter table public.business_settings
  add column if not exists studio_name text not null default 'Mariane Quintiliano | Nail Designer',
  add column if not exists phone_whatsapp text default '5569993626777',
  add column if not exists whatsapp_official_link text not null default 'https://wa.me/message/HAYNZGWGHWPUM1',
  add column if not exists whatsapp_link_strategy text not null default 'official_link_copy',
  add column if not exists whatsapp_bot_enabled boolean not null default true,
  add column if not exists whatsapp_bot_mode text not null default 'meta_cloud_free_window',
  add column if not exists whatsapp_bot_monthly_cap integer not null default 950,
  add column if not exists require_whatsapp_first_login boolean not null default true,
  add column if not exists allow_whatsapp_password_reset boolean not null default true,
  add column if not exists whatsapp_otp_expiry_minutes integer not null default 15,
  add column if not exists instagram_handle text default '@marianequintiliano',
  add column if not exists late_tolerance_minutes integer not null default 15,
  add column if not exists cancellation_limit_hours integer not null default 24,
  add column if not exists morning_start time,
  add column if not exists morning_end time,
  add column if not exists afternoon_start time,
  add column if not exists afternoon_end time,
  add column if not exists night_start time,
  add column if not exists night_end time,
  add column if not exists updated_at timestamptz not null default now();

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

  -- Constraints herdadas, já presentes em produção.
  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_whatsapp_mode_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_mode_check
      check (whatsapp_mode in ('wa_me_business', 'cloud_api'));
  end if;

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
    where conname = 'business_settings_whatsapp_official_link_not_blank_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_whatsapp_official_link_not_blank_check
      check (char_length(btrim(whatsapp_official_link)) > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'business_settings_late_tolerance_check'
      and conrelid = 'public.business_settings'::regclass
  ) then
    alter table public.business_settings
      add constraint business_settings_late_tolerance_check
      check (late_tolerance_minutes between 0 and 180);
  end if;
end $$;

-- Registro único: cria se faltar, corrige telefone vazio e reconecta o link oficial.
insert into public.business_settings (studio_name, phone_whatsapp, whatsapp_official_link)
select 'Mariane Quintiliano | Nail Designer', '5569993626777', 'https://wa.me/message/HAYNZGWGHWPUM1'
where not exists (select 1 from public.business_settings);

update public.business_settings bs
   set phone_whatsapp = coalesce(nullif(btrim(bs.phone_whatsapp), ''), '5569993626777'),
       whatsapp_official_link = coalesce(
         nullif(btrim(bs.whatsapp_official_link), ''),
         'https://wa.me/message/HAYNZGWGHWPUM1'
       ),
       updated_at = now()
 where bs.phone_whatsapp is null
    or btrim(bs.phone_whatsapp) = ''
    or bs.whatsapp_official_link is null
    or btrim(bs.whatsapp_official_link) = '';

alter table public.business_settings
  alter column phone_whatsapp set default '5569993626777',
  alter column phone_whatsapp set not null;

-- ============================================================================
-- 1.1) RPC: salvar a configuração completa do WhatsApp (admin/owner)
-- ============================================================================

create or replace function public.admin_save_whatsapp_full_config(
  p_phone_whatsapp text,
  p_whatsapp_official_link text,
  p_whatsapp_link_strategy text,
  p_whatsapp_bot_enabled boolean,
  p_whatsapp_bot_mode text,
  p_require_whatsapp_first_login boolean,
  p_allow_whatsapp_password_reset boolean,
  p_whatsapp_otp_expiry_minutes integer,
  p_instagram_handle text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_phone text := regexp_replace(coalesce(p_phone_whatsapp, ''), '[^0-9]', '', 'g');
  v_link text := btrim(coalesce(p_whatsapp_official_link, ''));
  v_strategy text := lower(btrim(coalesce(p_whatsapp_link_strategy, 'official_link_copy')));
  v_mode text := lower(btrim(coalesce(p_whatsapp_bot_mode, 'meta_cloud_free_window')));
  v_expiry integer := coalesce(p_whatsapp_otp_expiry_minutes, 15);
  v_instagram text := nullif(btrim(coalesce(p_instagram_handle, '')), '');
  v_row public.business_settings%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem salvar a configuração do WhatsApp.'
    );
  end if;

  if char_length(v_phone) < 10 or char_length(v_phone) > 15 then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_phone',
      'message', 'Informe o WhatsApp com DDI e DDD (10 a 15 dígitos).'
    );
  end if;

  if v_link = '' then
    v_link := 'https://wa.me/message/HAYNZGWGHWPUM1';
  end if;

  if v_strategy not in ('official_link_copy', 'phone_prefill') then
    v_strategy := 'official_link_copy';
  end if;

  if v_mode not in ('meta_cloud_free_window', 'universal_bridge', 'manual_assisted') then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_mode',
      'message', 'Modo do robô inválido.'
    );
  end if;

  if v_expiry < 5 or v_expiry > 60 then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_expiry',
      'message', 'A validade do código deve ficar entre 5 e 60 minutos.'
    );
  end if;

  update public.business_settings bs
     set phone_whatsapp = v_phone,
         whatsapp_official_link = v_link,
         whatsapp_link_strategy = v_strategy,
         whatsapp_bot_enabled = coalesce(p_whatsapp_bot_enabled, bs.whatsapp_bot_enabled, true),
         whatsapp_bot_mode = v_mode,
         require_whatsapp_first_login = coalesce(
           p_require_whatsapp_first_login,
           bs.require_whatsapp_first_login,
           true
         ),
         allow_whatsapp_password_reset = coalesce(
           p_allow_whatsapp_password_reset,
           bs.allow_whatsapp_password_reset,
           true
         ),
         whatsapp_otp_expiry_minutes = v_expiry,
         instagram_handle = coalesce(v_instagram, bs.instagram_handle),
         updated_at = now()
   where bs.id = (
     select bs2.id
     from public.business_settings bs2
     order by bs2.updated_at desc
     limit 1
   )
  returning * into v_row;

  if v_row.id is null then
    insert into public.business_settings (
      studio_name, phone_whatsapp, whatsapp_official_link, whatsapp_link_strategy,
      whatsapp_bot_enabled, whatsapp_bot_mode, require_whatsapp_first_login,
      allow_whatsapp_password_reset, whatsapp_otp_expiry_minutes, instagram_handle
    ) values (
      'Mariane Quintiliano | Nail Designer', v_phone, v_link, v_strategy,
      coalesce(p_whatsapp_bot_enabled, true), v_mode,
      coalesce(p_require_whatsapp_first_login, true),
      coalesce(p_allow_whatsapp_password_reset, true), v_expiry, v_instagram
    )
    returning * into v_row;
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_save_whatsapp_full_config',
    'business_settings',
    jsonb_build_object(
      'phone_whatsapp', v_row.phone_whatsapp,
      'whatsapp_link_strategy', v_row.whatsapp_link_strategy,
      'whatsapp_bot_enabled', v_row.whatsapp_bot_enabled,
      'whatsapp_bot_mode', v_row.whatsapp_bot_mode,
      'require_whatsapp_first_login', v_row.require_whatsapp_first_login,
      'allow_whatsapp_password_reset', v_row.allow_whatsapp_password_reset,
      'whatsapp_otp_expiry_minutes', v_row.whatsapp_otp_expiry_minutes
    )
  );

  return jsonb_build_object(
    'ok', true,
    'settings', jsonb_build_object(
      'id', v_row.id,
      'studio_name', v_row.studio_name,
      'phone_whatsapp', v_row.phone_whatsapp,
      'whatsapp_official_link', v_row.whatsapp_official_link,
      'whatsapp_link_strategy', v_row.whatsapp_link_strategy,
      'whatsapp_bot_enabled', v_row.whatsapp_bot_enabled,
      'whatsapp_bot_mode', v_row.whatsapp_bot_mode,
      'whatsapp_bot_monthly_cap', v_row.whatsapp_bot_monthly_cap,
      'require_whatsapp_first_login', v_row.require_whatsapp_first_login,
      'allow_whatsapp_password_reset', v_row.allow_whatsapp_password_reset,
      'whatsapp_otp_expiry_minutes', v_row.whatsapp_otp_expiry_minutes,
      'instagram_handle', v_row.instagram_handle,
      'late_tolerance_minutes', v_row.late_tolerance_minutes,
      'cancellation_limit_hours', v_row.cancellation_limit_hours,
      'updated_at', v_row.updated_at
    )
  );
end;
$$;

revoke all on function public.admin_save_whatsapp_full_config(text, text, text, boolean, text, boolean, boolean, integer, text) from public, anon;
grant execute on function public.admin_save_whatsapp_full_config(text, text, text, boolean, text, boolean, boolean, integer, text) to authenticated, service_role;

-- ============================================================================
-- 1.2) RPC pública: leitura sem dado sensível (portal + robô)
-- ============================================================================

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
    'studio_name', coalesce(nullif(btrim(v_row.studio_name), ''), 'Mariane Quintiliano | Nail Designer'),
    'whatsapp_official_link', coalesce(
      nullif(btrim(v_row.whatsapp_official_link), ''),
      'https://wa.me/message/HAYNZGWGHWPUM1'
    ),
    'phone_whatsapp', coalesce(
      nullif(regexp_replace(coalesce(v_row.phone_whatsapp, ''), '[^0-9]', '', 'g'), ''),
      '5569993626777'
    ),
    'whatsapp_link_strategy', coalesce(v_row.whatsapp_link_strategy, 'official_link_copy'),
    'whatsapp_bot_mode', coalesce(v_row.whatsapp_bot_mode, 'meta_cloud_free_window'),
    'whatsapp_bot_enabled', coalesce(v_row.whatsapp_bot_enabled, true),
    'instagram_handle', coalesce(v_row.instagram_handle, '@marianequintiliano'),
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
-- 2. LINK INDIVIDUAL DE PRÉ-CADASTRO REUTILIZÁVEL
-- ----------------------------------------------------------------------------
-- O token bruto nunca fica em texto puro: token_hash (SHA-256) valida o link e
-- encrypted_token (AES-256-GCM no Backend) permite reenviar o MESMO link
-- enquanto ele estiver ativo, não usado e não expirado.
-- ============================================================================

alter table public.pre_registration_tokens
  add column if not exists encrypted_token text;

alter table public.pre_registration_tokens
  add column if not exists last_shared_at timestamptz;

create index if not exists pre_registration_tokens_active_pre_client_idx
  on public.pre_registration_tokens (pre_registered_client_id, expires_at desc)
  where status = 'active' and used_at is null;

revoke all on table public.pre_registration_tokens from anon, authenticated;
grant all on table public.pre_registration_tokens to service_role;

-- 2.1) Prepara o reenvio: devolve o token ativo (se existir) ou os dados para
--      o Backend gerar um novo. EXCLUSIVO de service_role.
create or replace function public.get_or_prepare_preregistration_token(
  p_pre_client_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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

  -- Vence sozinho o que já expirou (sem cron).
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
    'whatsapp_official_link', coalesce(
      nullif(btrim(bs.whatsapp_official_link), ''),
      'https://wa.me/message/HAYNZGWGHWPUM1'
    ),
    'studio_name', coalesce(nullif(btrim(bs.studio_name), ''), 'Mariane Quintiliano | Nail Designer')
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
$$;

revoke all on function public.get_or_prepare_preregistration_token(uuid)
  from public, anon, authenticated;
grant execute on function public.get_or_prepare_preregistration_token(uuid) to service_role;

-- ============================================================================
-- 3. RPC: payload do lembrete de agendamento (cadastrado e pré-cadastrado)
-- ============================================================================

create or replace function public.admin_get_appointment_reminder_payload(
  p_appointment_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_settings public.business_settings%rowtype;
  v_service public.services%rowtype;
  v_client public.profiles%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_client_type text;
  v_name text;
  v_phone text;
  v_channel text := 'whatsapp';
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'message', 'Apenas owner ou admin podem preparar lembretes.'
    );
  end if;

  if p_appointment_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'invalid_parameters',
      'message', 'Informe o agendamento.'
    );
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
    and a.deleted_at is null;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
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
    v_phone := regexp_replace(coalesce(v_client.phone, ''), '[^0-9]', '', 'g');
    v_channel := 'whatsapp';
  elsif v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select * into v_pre
    from public.pre_registered_clients pc
    where pc.id = v_appt.pre_registered_client_id;

    v_name := coalesce(nullif(btrim(v_pre.first_name), ''), 'Cliente');
    v_phone := regexp_replace(coalesce(v_pre.phone, ''), '[^0-9]', '', 'g');
    v_channel := coalesce(v_pre.contact_channel, 'whatsapp');
  else
    return jsonb_build_object(
      'ok', false,
      'code', 'missing_client',
      'message', 'O agendamento não tem cliente vinculado.'
    );
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'appointment_reminder_prepared',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'client_type', v_client_type,
      'contact_channel', v_channel
    )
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
    'late_tolerance_minutes', coalesce(
      v_appt.late_tolerance_snapshot_minutes,
      v_settings.late_tolerance_minutes,
      15
    ),
    'cancellation_limit_hours', coalesce(v_settings.cancellation_limit_hours, 24),
    'settings', jsonb_build_object(
      'studio_name', coalesce(nullif(btrim(v_settings.studio_name), ''), 'Mariane Quintiliano | Nail Designer'),
      'phone_whatsapp', coalesce(nullif(btrim(v_settings.phone_whatsapp), ''), '5569993626777'),
      'whatsapp_official_link', coalesce(
        nullif(btrim(v_settings.whatsapp_official_link), ''),
        'https://wa.me/message/HAYNZGWGHWPUM1'
      ),
      'late_tolerance_minutes', coalesce(v_settings.late_tolerance_minutes, 15),
      'cancellation_limit_hours', coalesce(v_settings.cancellation_limit_hours, 24)
    )
  );
end;
$$;

revoke all on function public.admin_get_appointment_reminder_payload(uuid) from public, anon;
grant execute on function public.admin_get_appointment_reminder_payload(uuid) to authenticated, service_role;

-- ============================================================================
-- 4. PAINEL DO ROBÔ: config completa + recent_logs (compatível com o painel)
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
    limit 25
  ) s;

  return jsonb_build_object(
    'ok', true,
    'month_key', v_month,
    'config', jsonb_build_object(
      'phone_whatsapp', coalesce(nullif(btrim(v_settings.phone_whatsapp), ''), '5569993626777'),
      'whatsapp_official_link', coalesce(
        nullif(btrim(v_settings.whatsapp_official_link), ''),
        'https://wa.me/message/HAYNZGWGHWPUM1'
      ),
      'whatsapp_link_strategy', coalesce(v_settings.whatsapp_link_strategy, 'official_link_copy'),
      'whatsapp_bot_enabled', coalesce(v_settings.whatsapp_bot_enabled, true),
      'whatsapp_bot_mode', coalesce(v_settings.whatsapp_bot_mode, 'meta_cloud_free_window'),
      'monthly_used', v_used,
      'monthly_cap', v_cap,
      'remaining_free', greatest(v_cap - v_used, 0),
      'otp_sent_month', v_otp_sent,
      'outbox_sent_month', v_events,
      'require_whatsapp_first_login', coalesce(v_settings.require_whatsapp_first_login, true),
      'allow_whatsapp_password_reset', coalesce(v_settings.allow_whatsapp_password_reset, true),
      'whatsapp_otp_expiry_minutes', coalesce(v_settings.whatsapp_otp_expiry_minutes, 15),
      'instagram_handle', v_settings.instagram_handle
    ),
    'recent_logs', v_logs,
    -- Chaves legadas mantidas para o painel atual e para integrações antigas.
    'monthly_outbound_used', v_used,
    'monthly_cap', v_cap,
    'remaining_free', greatest(v_cap - v_used, 0),
    'monthly_inbound', v_inbound,
    'monthly_otp_auto_delivered', v_otp_sent,
    'monthly_outbox_events', v_events,
    'monthly_skipped_cap', v_skipped,
    'whatsapp_bot_mode', coalesce(v_settings.whatsapp_bot_mode, 'meta_cloud_free_window'),
    'whatsapp_bot_enabled', coalesce(v_settings.whatsapp_bot_enabled, true),
    'whatsapp_official_link', coalesce(
      nullif(btrim(v_settings.whatsapp_official_link), ''),
      'https://wa.me/message/HAYNZGWGHWPUM1'
    ),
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
-- 5. GRANTS DO CONTRATO
-- ============================================================================

grant execute on function public.enqueue_whatsapp_bot_reply(text, text, text, uuid)
  to authenticated, service_role;

-- FIM
