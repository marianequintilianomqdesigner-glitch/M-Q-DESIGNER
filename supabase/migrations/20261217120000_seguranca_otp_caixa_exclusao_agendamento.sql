-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Segurança persistente (rate limit + OTP/2FA atômicos), bloqueio de enfileiramento
-- por clientes, exclusão física de agendamentos (cadastrado e pré-cadastrado),
-- caixa blindado (COALESCE total + previsão só de confirmados) e cancelamentos.
--
-- IDEMPOTENTE: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Preserva todas as tabelas e RPCs consolidadas do sistema.
-- Zero funções pagas. SECURITY DEFINER com search_path fixo.
-- ============================================================================

-- ============================================================================
-- 1. RATE LIMIT E BLOQUEIO PROGRESSIVO PERSISTENTES
-- ============================================================================

create table if not exists public.security_rate_limits (
  bucket_key text primary key,
  action_name text not null,
  hit_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  consecutive_lockouts integer not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists idx_security_rate_limits_locked_until
  on public.security_rate_limits (locked_until);

create index if not exists idx_security_rate_limits_updated_at
  on public.security_rate_limits (updated_at);

alter table public.security_rate_limits enable row level security;

revoke all on table public.security_rate_limits from public, anon, authenticated;
grant all on table public.security_rate_limits to service_role;

comment on table public.security_rate_limits is
  'Rate limit persistente por bucket (IP hash / e-mail hash / user id). RLS 100% bloqueado para anon e authenticated: somente service_role.';

create or replace function public.check_and_increment_rate_limit(
  p_bucket_key text,
  p_action_name text,
  p_max_hits integer,
  p_window_seconds integer,
  p_lock_seconds integer default 900,
  p_progressive boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_key text := nullif(btrim(coalesce(p_bucket_key, '')), '');
  v_action text := nullif(btrim(coalesce(p_action_name, '')), '');
  v_max_hits integer := greatest(coalesce(p_max_hits, 1), 1);
  v_window integer := greatest(coalesce(p_window_seconds, 60), 1);
  v_lock integer := greatest(coalesce(p_lock_seconds, 900), 1);
  v_now timestamptz := now();
  v_row public.security_rate_limits%rowtype;
  v_new_hits integer;
  v_lock_seconds integer;
  v_locked_until timestamptz;
  v_retry integer;
  v_next_lockouts integer;
begin
  if v_key is null then
    raise exception 'bucket_key obrigatorio.' using errcode = '22023';
  end if;

  if v_action is null then
    raise exception 'action_name obrigatorio.' using errcode = '22023';
  end if;

  insert into public.security_rate_limits (
    bucket_key, action_name, hit_count, window_started_at,
    locked_until, consecutive_lockouts, updated_at
  ) values (
    v_key, v_action, 0, v_now, null, 0, v_now
  )
  on conflict (bucket_key) do nothing;

  select * into v_row
  from public.security_rate_limits
  where bucket_key = v_key
  for update;

  -- Bloqueio ativo: não incrementa nem libera antes do prazo.
  if v_row.locked_until is not null and v_row.locked_until > v_now then
    v_retry := greatest(
      1,
      ceil(extract(epoch from (v_row.locked_until - v_now)))::integer
    );
    return jsonb_build_object(
      'allowed', false,
      'locked', true,
      'retry_after_seconds', v_retry,
      'remaining', 0,
      'hit_count', coalesce(v_row.hit_count, 0),
      'consecutive_lockouts', coalesce(v_row.consecutive_lockouts, 0)
    );
  end if;

  -- Janela expirada: reinicia contador.
  if v_row.window_started_at + make_interval(secs => v_window) <= v_now then
    update public.security_rate_limits
       set action_name = v_action,
           hit_count = 1,
           window_started_at = v_now,
           locked_until = null,
           updated_at = v_now
     where bucket_key = v_key;

    return jsonb_build_object(
      'allowed', true,
      'locked', false,
      'remaining', greatest(v_max_hits - 1, 0),
      'hit_count', 1,
      'consecutive_lockouts', coalesce(v_row.consecutive_lockouts, 0)
    );
  end if;

  -- Janela vigente: incrementa.
  v_new_hits := coalesce(v_row.hit_count, 0) + 1;

  if v_new_hits > v_max_hits then
    v_next_lockouts := coalesce(v_row.consecutive_lockouts, 0) + 1;
    v_lock_seconds := case
      when coalesce(p_progressive, true) then
        greatest(
          1,
          round(
            v_lock::double precision
            * least(
                power(2::double precision, least(coalesce(v_row.consecutive_lockouts, 0), 3)),
                8::double precision
              )
          )::integer
        )
      else v_lock
    end;
    v_locked_until := v_now + make_interval(secs => v_lock_seconds);

    update public.security_rate_limits
       set action_name = v_action,
           hit_count = v_new_hits,
           locked_until = v_locked_until,
           consecutive_lockouts = v_next_lockouts,
           updated_at = v_now
     where bucket_key = v_key;

    return jsonb_build_object(
      'allowed', false,
      'locked', true,
      'retry_after_seconds', v_lock_seconds,
      'remaining', 0,
      'hit_count', v_new_hits,
      'consecutive_lockouts', v_next_lockouts
    );
  end if;

  update public.security_rate_limits
     set action_name = v_action,
         hit_count = v_new_hits,
         locked_until = null,
         updated_at = v_now
   where bucket_key = v_key;

  return jsonb_build_object(
    'allowed', true,
    'locked', false,
    'remaining', greatest(v_max_hits - v_new_hits, 0),
    'hit_count', v_new_hits,
    'consecutive_lockouts', coalesce(v_row.consecutive_lockouts, 0)
  );
end;
$function$;

revoke all on function public.check_and_increment_rate_limit(text, text, integer, integer, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.check_and_increment_rate_limit(text, text, integer, integer, integer, boolean)
  to service_role;

comment on function public.check_and_increment_rate_limit(text, text, integer, integer, integer, boolean) is
  'Incremento atômico de rate limit persistente com lock de linha, janela deslizante e bloqueio progressivo (2x, cap 8x).';

create or replace function public.reset_rate_limit_bucket(p_bucket_key text)
returns void
language plpgsql
security definer
set search_path = public
as $function$
begin
  delete from public.security_rate_limits
  where bucket_key = btrim(coalesce(p_bucket_key, ''));

  return;
end;
$function$;

revoke all on function public.reset_rate_limit_bucket(text)
  from public, anon, authenticated;
grant execute on function public.reset_rate_limit_bucket(text)
  to service_role;

comment on function public.reset_rate_limit_bucket(text) is
  'Limpa o contador e o bloqueio do bucket após login/2FA bem-sucedido.';

-- ============================================================================
-- 2. VALIDAÇÃO ATÔMICA DE OTP (CLIENTE) E 2FA (ADMIN)
-- ============================================================================

alter table public.admin_login_verifications
  add column if not exists max_attempts integer not null default 3;

create or replace function public.verify_client_access_code_atomic(
  p_user_id uuid,
  p_purpose text,
  p_code_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row public.client_access_codes%rowtype;
  v_new_attempts integer;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select *
    into v_row
  from public.client_access_codes
  where user_id = p_user_id
    and purpose = p_purpose
    and verified_at is null
  order by created_at desc
  limit 1
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  if coalesce(v_row.attempts, 0) >= coalesce(v_row.max_attempts, 5) then
    return jsonb_build_object(
      'ok', false,
      'reason', 'locked',
      'remaining_attempts', 0
    );
  end if;

  v_new_attempts := coalesce(v_row.attempts, 0) + 1;

  -- Confere o hash antes de decidir; attempts já foi incrementado nesta transação.
  if v_row.code_hash = p_code_hash then
    update public.client_access_codes
       set attempts = v_new_attempts,
           verified_at = now()
     where id = v_row.id;

    if p_purpose = 'first_login' then
      update public.profiles
         set access_code_verified = true,
             access_code_verified_at = now(),
             updated_at = now()
       where id = p_user_id;
    end if;

    return jsonb_build_object(
      'ok', true,
      'verification_id', v_row.id,
      'attempts', v_new_attempts
    );
  end if;

  update public.client_access_codes
     set attempts = v_new_attempts
   where id = v_row.id;

  return jsonb_build_object(
    'ok', false,
    'reason', case
      when v_new_attempts >= coalesce(v_row.max_attempts, 5) then 'locked'
      else 'invalid_code'
    end,
    'remaining_attempts', greatest(coalesce(v_row.max_attempts, 5) - v_new_attempts, 0),
    'attempts', v_new_attempts
  );
end;
$function$;

revoke all on function public.verify_client_access_code_atomic(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.verify_client_access_code_atomic(uuid, text, text)
  to service_role;

comment on function public.verify_client_access_code_atomic(uuid, text, text) is
  'Valida código de acesso do cliente de forma atômica (FOR UPDATE), incrementa attempts e marca verified_at sem condição de corrida.';

create or replace function public.verify_admin_2fa_code_atomic(
  p_verification_id uuid,
  p_user_id uuid,
  p_code_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_row public.admin_login_verifications%rowtype;
  v_max_attempts integer;
  v_new_attempts integer;
begin
  if p_verification_id is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select *
    into v_row
  from public.admin_login_verifications
  where id = p_verification_id
    and user_id = p_user_id
    and verified_at is null
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  v_max_attempts := greatest(coalesce(v_row.max_attempts, 3), 1);

  if coalesce(v_row.attempts, 0) >= v_max_attempts then
    return jsonb_build_object(
      'ok', false,
      'reason', 'locked',
      'remaining_attempts', 0
    );
  end if;

  v_new_attempts := coalesce(v_row.attempts, 0) + 1;

  if v_row.code_hash = p_code_hash then
    update public.admin_login_verifications
       set attempts = v_new_attempts,
           verified_at = now()
     where id = v_row.id;

    return jsonb_build_object(
      'ok', true,
      'verification_id', v_row.id,
      'attempts', v_new_attempts
    );
  end if;

  update public.admin_login_verifications
     set attempts = v_new_attempts
   where id = v_row.id;

  return jsonb_build_object(
    'ok', false,
    'reason', case
      when v_new_attempts >= v_max_attempts then 'locked'
      else 'invalid_code'
    end,
    'remaining_attempts', greatest(v_max_attempts - v_new_attempts, 0),
    'attempts', v_new_attempts
  );
end;
$function$;

revoke all on function public.verify_admin_2fa_code_atomic(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.verify_admin_2fa_code_atomic(uuid, uuid, text)
  to service_role;

comment on function public.verify_admin_2fa_code_atomic(uuid, uuid, text) is
  'Valida o código 2FA do admin de forma atômica (FOR UPDATE), incrementa attempts e marca verified_at sem condição de corrida.';

-- ============================================================================
-- 3. FILA DO ROBÔ — BLOQUEIO DE SPAM/HTML LIVRE POR CLIENTES
-- ============================================================================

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
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := lower(coalesce(auth.role(), ''));
  v_is_admin boolean := false;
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
  v_html text;
  v_push_title text;
  v_push_body text;
  v_id uuid;
  v_existing uuid;
begin
  v_is_admin := case when v_actor is not null then public.is_admin_or_owner() else false end;

  -- Segurança crítica: chamada autenticada de cliente é sempre bloqueada.
  -- Avisos de ações de clientes entram por RPCs de negócio SECURITY DEFINER
  -- (admin/owner) ou pelo servidor com service_role, sem HTML bruto do navegador.
  if v_actor is not null then
    if not v_is_admin then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
    end if;
  elsif v_role = 'anon' then
    raise exception using
      errcode = '42501',
      message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
  end if;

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

  -- Escopo admin_only e HTML livre ficam restritos a owner/admin ou service_role.
  if not v_is_admin and v_actor is not null then
    if v_scope = 'admin_only' then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
    end if;
    if nullif(btrim(coalesce(p_subject, '')), '') is not null
       or nullif(btrim(coalesce(p_email_body_html, '')), '') is not null then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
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
  -- Nunca aceitar HTML bruto de navegador: somente admin/service_role podem informar HTML.
  v_html := case
    when v_is_admin or v_actor is null then nullif(btrim(coalesce(p_email_body_html, '')), '')
    else null
  end;
  v_push_title := coalesce(nullif(btrim(coalesce(p_push_title, '')), ''), v_subject);
  v_push_body := coalesce(nullif(btrim(coalesce(p_push_body, '')), ''), left(v_text, 300));

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, email_body_html,
    push_title, push_body, push_category, action_url, payload, dedupe_key
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text, v_html,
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

revoke all on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text)
  from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text)
  to authenticated, service_role;

comment on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text) is
  'Enfileira evento na fila Gmail+Push. Bloqueia clientes autenticados com exceção FORBIDDEN e nunca aceita HTML bruto de navegador.';

-- ============================================================================
-- 4. EXCLUSÃO FÍSICA DE AGENDAMENTOS (CADASTRADO E PRÉ-CADASTRADO)
-- ============================================================================

-- A categoria nova 'deleted_appointment' precisa caber no CHECK existente.
alter table public.system_archives
  drop constraint if exists system_archives_archive_category_check;

alter table public.system_archives
  add constraint system_archives_archive_category_check check (
    archive_category in (
      'appointment_completed',
      'appointment_cancelled',
      'appointment_deleted',
      'deleted_appointment',
      'client_account_deleted',
      'payment_record',
      'system_record'
    )
  );

-- RLS completa para owner/admin em appointments (mantém políticas de cliente).
alter table public.appointments enable row level security;
grant select, insert, update, delete on table public.appointments to authenticated;
grant all on table public.appointments to service_role;

drop policy if exists appointments_admin_select on public.appointments;
create policy appointments_admin_select
  on public.appointments for select
  to authenticated
  using (public.is_admin_or_owner());

drop policy if exists appointments_admin_insert on public.appointments;
create policy appointments_admin_insert
  on public.appointments for insert
  to authenticated
  with check (public.is_admin_or_owner());

drop policy if exists appointments_admin_update on public.appointments;
create policy appointments_admin_update
  on public.appointments for update
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists appointments_admin_delete on public.appointments;
create policy appointments_admin_delete
  on public.appointments for delete
  to authenticated
  using (public.is_admin_or_owner());

create or replace function public.admin_delete_appointment(
  p_appointment_id uuid,
  p_reason text default 'Excluído pela administração em Gestão de Agendamentos'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_reason text := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    'Excluído pela administração em Gestão de Agendamentos'
  );
  v_appt public.appointments%rowtype;
  v_client_label text := 'Cliente';
  v_service_label text := 'Atendimento';
  v_is_future boolean := false;
  v_removed numeric := 0;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    raise exception using
      errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem excluir agendamentos.';
  end if;

  if p_appointment_id is null then
    raise exception using errcode = '22023', message = 'Informe o agendamento.';
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'Agendamento não encontrado.';
  end if;

  if v_appt.client_id is not null then
    select coalesce(nullif(btrim(p.full_name), ''), 'Cliente')
      into v_client_label
    from public.profiles p
    where p.id = v_appt.client_id;
  elsif v_appt.pre_registered_client_id is not null then
    select coalesce(nullif(btrim(pc.first_name), ''), 'Cliente')
      into v_client_label
    from public.pre_registered_clients pc
    where pc.id = v_appt.pre_registered_client_id;
  end if;

  v_service_label := coalesce(
    nullif(btrim(v_appt.service_snapshot_name), ''),
    nullif(btrim(v_appt.service_name), ''),
    'Atendimento'
  );
  v_removed := coalesce(v_appt.price_snapshot, v_appt.price, 0);
  v_is_future := coalesce(v_appt.status = 'confirmed', false)
    and ((v_appt.appointment_date + v_appt.start_time) at time zone 'America/Porto_Velho') > now();

  -- Snapshot completo antes de qualquer exclusão.
  insert into public.system_archives (
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, title, subtitle, original_status, archive_reason,
    amount_snapshot, reference_date, payload, archived_by
  ) values (
    'deleted_appointment', 'appointments', v_appt.id, v_appt.client_id,
    v_client_label,
    'Agendamento excluído • ' || v_service_label,
    to_char(v_appt.appointment_date, 'DD/MM/YYYY') || ' às ' || to_char(v_appt.start_time, 'HH24:MI'),
    v_appt.status,
    v_reason,
    v_removed,
    v_appt.appointment_date::timestamptz,
    to_jsonb(v_appt) || jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_appt.client_id,
      'pre_registered_client_id', v_appt.pre_registered_client_id,
      'client_label', v_client_label,
      'service_label', v_service_label,
      'removed_forecast_amount', v_removed,
      'reason', v_reason
    ),
    v_actor
  )
  on conflict on constraint system_archives_unique_record do update
    set owner_user_id = excluded.owner_user_id,
        client_display_label = excluded.client_display_label,
        title = excluded.title,
        subtitle = excluded.subtitle,
        original_status = excluded.original_status,
        archive_reason = excluded.archive_reason,
        amount_snapshot = excluded.amount_snapshot,
        reference_date = excluded.reference_date,
        payload = excluded.payload,
        archived_by = excluded.archived_by,
        archived_at = now();

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_delete_appointment',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'client_id', v_appt.client_id,
      'pre_registered_client_id', v_appt.pre_registered_client_id,
      'client_label', v_client_label,
      'service_label', v_service_label,
      'appointment_date', v_appt.appointment_date,
      'start_time', v_appt.start_time,
      'status', v_appt.status,
      'price_snapshot', v_removed,
      'slot_released', v_is_future,
      'reason', v_reason
    )
  );

  -- Recibos são imutáveis por trigger; libera só nesta transação.
  perform set_config('app.allow_receipt_delete', 'on', true);

  delete from public.payment_receipts r
   where r.appointment_id = p_appointment_id
      or r.payment_id in (
        select p.id from public.payments p where p.appointment_id = p_appointment_id
      );

  delete from public.cash_transactions c
   where c.appointment_id = p_appointment_id
      or c.payment_id in (
        select p.id from public.payments p where p.appointment_id = p_appointment_id
      );

  delete from public.payments p
   where p.appointment_id = p_appointment_id;

  perform set_config('app.allow_receipt_delete', 'off', true);

  delete from public.admin_pendencies
   where appointment_id = p_appointment_id
      or payment_id in (
        select p.id from public.payments p where p.appointment_id = p_appointment_id
      );

  update public.appointment_renewal_requests
     set new_appointment_id = null
   where new_appointment_id = p_appointment_id;

  delete from public.appointment_renewal_requests
   where appointment_id = p_appointment_id;

  delete from public.maintenance_reminders
   where appointment_id = p_appointment_id;

  -- Exclusão física.
  delete from public.appointments
   where id = p_appointment_id;

  -- Vaga futura confirmada: avisa a lista de espera.
  if v_is_future then
    perform public.notify_waitlist_on_slot_release(v_appt.appointment_date, v_appt.period);
  end if;

  return jsonb_build_object(
    'deleted', true,
    'appointment_id', p_appointment_id,
    'removed_forecast_amount', round(v_removed::numeric, 2),
    'updated_cash_overview', public.admin_get_cash_overview(null, null)
  );
end;
$function$;

revoke all on function public.admin_delete_appointment(uuid, text)
  from public, anon;
grant execute on function public.admin_delete_appointment(uuid, text)
  to authenticated, service_role;

comment on function public.admin_delete_appointment(uuid, text) is
  'Exclui fisicamente o agendamento (cliente cadastrado ou pré-cadastrado), arquiva snapshot completo, limpa dependências/caixa e avisa lista de espera.';

-- ============================================================================
-- 5. CAIXA BLINDADO — ZERO NULL, PREVISÃO SÓ DE CONFIRMADOS ATIVOS
-- ============================================================================

create or replace function public.admin_get_cash_overview(
  p_start_date date default null,
  p_end_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_tz text := 'America/Porto_Velho';
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_received numeric := 0;
  v_manual numeric := 0;
  v_expenses numeric := 0;
  v_pending numeric := 0;
  v_today_income numeric := 0;
  v_today_expenses numeric := 0;
  v_forecast_total numeric := 0;
  v_forecast_count integer := 0;
  v_entries jsonb := '[]'::jsonb;
  v_received_entries jsonb := '[]'::jsonb;
  v_manual_entries jsonb := '[]'::jsonb;
  v_expense_entries jsonb := '[]'::jsonb;
  v_pending_entries jsonb := '[]'::jsonb;
  v_forecast_appointments jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem ver o caixa.';
  end if;

  if p_start_date is not null and p_end_date is not null and p_end_date < p_start_date then
    raise exception using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- Recebidos de atendimento.
  select coalesce(sum(coalesce(p.amount_paid, 0)), 0)::numeric
    into v_received
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p_start_date is null or (p.paid_at at time zone v_tz)::date >= p_start_date)
    and (p_end_date is null or (p.paid_at at time zone v_tz)::date <= p_end_date);

  -- Entradas avulsas: só caixa sem espelho de pagamento.
  select coalesce(sum(coalesce(c.amount, 0)), 0)::numeric
    into v_manual
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- Despesas.
  select coalesce(sum(coalesce(c.amount, 0)), 0)::numeric
    into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- Pendências.
  select coalesce(sum(coalesce(p.amount_pending, 0)), 0)::numeric
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and (
      (p_start_date is null and p_end_date is null)
      or coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
         between coalesce(p_start_date, date '0001-01-01')
             and coalesce(p_end_date, date '9999-12-31')
    );

  -- Movimento de hoje.
  select (
    coalesce((
      select sum(coalesce(p.amount_paid, 0))
      from public.payments p
      where (p.paid_at at time zone v_tz)::date = v_today
        and coalesce(p.amount_paid, 0) > 0
        and p.status <> 'refunded'
    ), 0)
    + coalesce((
      select sum(coalesce(c.amount, 0))
      from public.cash_transactions c
      where c.type = 'income'
        and c.payment_id is null
        and c.transaction_date = v_today
    ), 0)
  )::numeric
  into v_today_income;

  select coalesce(sum(coalesce(c.amount, 0)), 0)::numeric
    into v_today_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and c.transaction_date = v_today;

  -- Extrato unificado.
  select coalesce(
           jsonb_agg(s.item order by s.sort_at desc nulls last, s.item ->> 'entry_id'),
           '[]'::jsonb
         )
    into v_entries
  from (
    select
      coalesce(p.paid_at, now()) as sort_at,
      jsonb_build_object(
        'entry_type', 'payment',
        'entry_id', p.id,
        'flow', 'received',
        'amount', round(coalesce(p.amount_paid, 0), 2),
        'date', to_char((p.paid_at at time zone v_tz)::date, 'YYYY-MM-DD'),
        'title', coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Atendimento'),
        'subtitle', coalesce(pr.full_name, pc.first_name, 'Cliente'),
        'category', 'Atendimento',
        'method', p.method,
        'receipt_code', r.receipt_code,
        'client_id', p.client_id,
        'appointment_id', p.appointment_id,
        'can_delete', true
      ) as item
    from public.payments p
    left join public.appointments a on a.id = p.appointment_id
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.payment_receipts r on r.payment_id = p.id
    where coalesce(p.amount_paid, 0) > 0
      and p.status <> 'refunded'
      and (p_start_date is null or (p.paid_at at time zone v_tz)::date >= p_start_date)
      and (p_end_date is null or (p.paid_at at time zone v_tz)::date <= p_end_date)

    union all

    select
      c.created_at as sort_at,
      jsonb_build_object(
        'entry_type', 'cash_transaction',
        'entry_id', c.id,
        'flow', 'manual_income',
        'amount', round(coalesce(c.amount, 0), 2),
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'title', c.description,
        'subtitle', 'Entrada avulsa',
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'client_id', null,
        'appointment_id', c.appointment_id,
        'can_delete', true
      ) as item
    from public.cash_transactions c
    where c.type = 'income'
      and c.payment_id is null
      and (p_start_date is null or c.transaction_date >= p_start_date)
      and (p_end_date is null or c.transaction_date <= p_end_date)

    union all

    select
      c.created_at as sort_at,
      jsonb_build_object(
        'entry_type', 'cash_transaction',
        'entry_id', c.id,
        'flow', 'expense',
        'amount', round(coalesce(c.amount, 0), 2),
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'title', c.description,
        'subtitle', 'Saída / despesa',
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'client_id', null,
        'appointment_id', c.appointment_id,
        'can_delete', true
      ) as item
    from public.cash_transactions c
    where c.type = 'expense'
      and (p_start_date is null or c.transaction_date >= p_start_date)
      and (p_end_date is null or c.transaction_date <= p_end_date)

    union all

    select
      coalesce(p.paid_at, p.due_date::timestamptz, now()) as sort_at,
      jsonb_build_object(
        'entry_type', 'payment',
        'entry_id', p.id,
        'flow', 'pending',
        'amount', round(coalesce(p.amount_pending, 0), 2),
        'date', to_char(coalesce(p.due_date, (p.paid_at at time zone v_tz)::date), 'YYYY-MM-DD'),
        'title', 'Pagamento pendente',
        'subtitle', coalesce(pr.full_name, pc.first_name, 'Cliente'),
        'category', 'Pendente',
        'method', p.method,
        'receipt_code', null,
        'client_id', p.client_id,
        'appointment_id', p.appointment_id,
        'can_delete', true
      ) as item
    from public.payments p
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    where p.status = 'pending'
      and p.amount_pending > 0
      and (
        (p_start_date is null and p_end_date is null)
        or coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
           between coalesce(p_start_date, date '0001-01-01')
               and coalesce(p_end_date, date '9999-12-31')
      )
  ) s;

  -- Arrays separados por fluxo, sempre array (nunca null).
  select coalesce((
           select jsonb_agg(e)
           from jsonb_array_elements(v_entries) e
           where e ->> 'flow' = 'received'
         ), '[]'::jsonb)
    into v_received_entries;

  select coalesce((
           select jsonb_agg(e)
           from jsonb_array_elements(v_entries) e
           where e ->> 'flow' = 'manual_income'
         ), '[]'::jsonb)
    into v_manual_entries;

  select coalesce((
           select jsonb_agg(e)
           from jsonb_array_elements(v_entries) e
           where e ->> 'flow' = 'expense'
         ), '[]'::jsonb)
    into v_expense_entries;

  select coalesce((
           select jsonb_agg(e)
           from jsonb_array_elements(v_entries) e
           where e ->> 'flow' = 'pending'
         ), '[]'::jsonb)
    into v_pending_entries;

  -- PREVISÃO DE RECEBIMENTO: somente agendamentos ATIVOS e CONFIRMADOS
  -- (cadastrado ou pré-cadastrado), descontando pagamento parcial já feito.
  -- Cancelados, reagendados, no_show, suspensos e excluídos ficam de fora.
  select
    coalesce(sum(x.remaining), 0)::numeric(12,2),
    coalesce(count(*), 0)::integer,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'appointment_id', x.id,
          'id', x.id,
          'booking_code', x.booking_code,
          'appointment_date', to_char(x.appointment_date, 'YYYY-MM-DD'),
          'scheduled_date', to_char(x.appointment_date, 'YYYY-MM-DD'),
          'start_time', x.start_time,
          'end_time', x.end_time,
          'period', x.period,
          'client_id', x.client_id,
          'pre_client_id', x.pre_registered_client_id,
          'pre_registered_client_id', x.pre_registered_client_id,
          'client_name', x.client_name,
          'service_name', x.service_name,
          'price', round(x.price, 2),
          'paid_amount', round(x.paid_amount, 2),
          'remaining_amount', round(x.remaining, 2),
          'payment_status', x.payment_status
        ) order by x.appointment_date asc, x.start_time asc
      ),
      '[]'::jsonb
    )
  into v_forecast_total, v_forecast_count, v_forecast_appointments
  from (
    select
      a.id,
      a.booking_code,
      a.appointment_date,
      a.start_time,
      a.end_time,
      a.period,
      a.client_id,
      a.pre_registered_client_id,
      coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(pc.first_name), ''), 'Cliente') as client_name,
      coalesce(
        nullif(btrim(a.service_snapshot_name), ''),
        nullif(btrim(a.service_name), ''),
        'Atendimento'
      ) as service_name,
      coalesce(a.price_snapshot, a.price, 0)::numeric as price,
      coalesce((
        select sum(coalesce(pay.amount_paid, 0))
        from public.payments pay
        where pay.appointment_id = a.id
          and pay.status <> 'refunded'
      ), 0)::numeric as paid_amount,
      greatest(
        coalesce(a.price_snapshot, a.price, 0)::numeric - coalesce((
          select sum(coalesce(pay.amount_paid, 0))
          from public.payments pay
          where pay.appointment_id = a.id
            and pay.status <> 'refunded'
        ), 0)::numeric,
        0
      )::numeric as remaining,
      coalesce(a.payment_status, 'unpaid') as payment_status
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
    where a.status = 'confirmed'
      and a.deleted_at is null
      and coalesce(a.payment_status, 'unpaid') <> 'paid'
      and (p_start_date is null or a.appointment_date >= p_start_date)
      and (p_end_date is null or a.appointment_date <= p_end_date)
  ) x
  where x.remaining > 0;

  return jsonb_build_object(
    'period_start', p_start_date,
    'period_end', p_end_date,
    'summary', jsonb_build_object(
      'total_received_services', round(coalesce(v_received, 0), 2)::numeric(12,2),
      'total_manual_income', round(coalesce(v_manual, 0), 2)::numeric(12,2),
      'total_income', round(coalesce(v_received, 0) + coalesce(v_manual, 0), 2)::numeric(12,2),
      'total_expenses', round(coalesce(v_expenses, 0), 2)::numeric(12,2),
      'net_balance', round(coalesce(v_received, 0) + coalesce(v_manual, 0) - coalesce(v_expenses, 0), 2)::numeric(12,2),
      'total_pending', round(coalesce(v_pending, 0), 2)::numeric(12,2),
      'forecast_appointments_total', round(coalesce(v_forecast_total, 0), 2)::numeric(12,2),
      'expected_from_appointments', round(coalesce(v_forecast_total, 0), 2)::numeric(12,2),
      'forecast_appointments_count', coalesce(v_forecast_count, 0)::integer,
      'today_income', round(coalesce(v_today_income, 0), 2)::numeric(12,2),
      'today_expenses', round(coalesce(v_today_expenses, 0), 2)::numeric(12,2),
      'today_balance', round(coalesce(v_today_income, 0) - coalesce(v_today_expenses, 0), 2)::numeric(12,2)
    ),
    'forecast_appointments_total', round(coalesce(v_forecast_total, 0), 2)::numeric(12,2),
    'expected_from_appointments', round(coalesce(v_forecast_total, 0), 2)::numeric(12,2),
    'forecast_appointments_count', coalesce(v_forecast_count, 0)::integer,
    'received_entries', coalesce(v_received_entries, '[]'::jsonb),
    'manual_income_entries', coalesce(v_manual_entries, '[]'::jsonb),
    'expense_entries', coalesce(v_expense_entries, '[]'::jsonb),
    'pending_entries', coalesce(v_pending_entries, '[]'::jsonb),
    'forecast_appointments', coalesce(v_forecast_appointments, '[]'::jsonb),
    'entries', coalesce(v_entries, '[]'::jsonb)
  );
end;
$function$;

revoke execute on function public.admin_get_cash_overview(date, date) from public, anon;
grant execute on function public.admin_get_cash_overview(date, date) to authenticated, service_role;

comment on function public.admin_get_cash_overview(date, date) is
  'Resumo e extrato do caixa com COALESCE total (zero null) e previsão de recebimento somente de agendamentos confirmados ativos e não pagos.';

create or replace function public.admin_get_monthly_closing(
  p_year integer,
  p_month integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_tz text := 'America/Porto_Velho';
  v_start date;
  v_end date;
  v_services_income numeric := 0;
  v_manual_income numeric := 0;
  v_expenses numeric := 0;
  v_pending numeric := 0;
  v_completed_count integer := 0;
  v_studio_name text;
  v_pix numeric := 0;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_pix_count integer := 0;
  v_cash_count integer := 0;
  v_card_count integer := 0;
  v_expenses_by_category jsonb := '[]'::jsonb;
  v_ledger jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem gerar o fechamento mensal.';
  end if;

  if p_year is null or p_month is null
     or p_year < 2000 or p_year > 2100
     or p_month < 1 or p_month > 12 then
    raise exception using errcode = '22023',
      message = 'Informe ano (2000 a 2100) e mes (1 a 12) validos.';
  end if;

  v_start := make_date(p_year, p_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  select coalesce(nullif(btrim(bs.studio_name), ''), 'Mariane Quintiliano - Nail Designer')
    into v_studio_name
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;
  v_studio_name := coalesce(v_studio_name, 'Mariane Quintiliano - Nail Designer');

  -- Mesma regra de admin_get_cash_overview: pagamentos pagos + caixa sem payment_id.
  select coalesce(sum(coalesce(p.amount_paid, 0)), 0)::numeric
    into v_services_income
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between v_start and v_end;

  select coalesce(sum(coalesce(c.amount, 0)), 0)::numeric
    into v_manual_income
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and c.transaction_date between v_start and v_end;

  select coalesce(sum(coalesce(c.amount, 0)), 0)::numeric
    into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and c.transaction_date between v_start and v_end;

  select coalesce(sum(coalesce(p.amount_pending, 0)), 0)::numeric
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and coalesce(p.due_date, (p.paid_at at time zone v_tz)::date) between v_start and v_end;

  select coalesce(count(*), 0)::integer
    into v_completed_count
  from public.appointments a
  where a.status = 'completed'
    and a.deleted_at is null
    and coalesce(a.appointment_date, a.scheduled_date) between v_start and v_end;

  select
    coalesce(sum(case when p.method = 'pix' then coalesce(p.amount_paid, 0) else 0 end), 0)::numeric,
    coalesce(sum(case when p.method = 'cash' then coalesce(p.amount_paid, 0) else 0 end), 0)::numeric,
    coalesce(sum(case when p.method = 'card' then coalesce(p.amount_paid, 0) else 0 end), 0)::numeric,
    coalesce(count(*) filter (where p.method = 'pix'), 0)::integer,
    coalesce(count(*) filter (where p.method = 'cash'), 0)::integer,
    coalesce(count(*) filter (where p.method = 'card'), 0)::integer
  into v_pix, v_cash, v_card, v_pix_count, v_cash_count, v_card_count
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between v_start and v_end;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'category', x.category,
               'total', round(coalesce(x.total, 0), 2),
               'count', coalesce(x.count, 0)
             ) order by x.total desc, x.category
           ),
           '[]'::jsonb
         )
    into v_expenses_by_category
  from (
    select
      coalesce(nullif(btrim(c.category), ''), 'Sem categoria') as category,
      coalesce(sum(coalesce(c.amount, 0)), 0) as total,
      coalesce(count(*), 0) as count
    from public.cash_transactions c
    where c.type = 'expense'
      and c.transaction_date between v_start and v_end
    group by 1
  ) x;

  select coalesce(
           jsonb_agg(s.row_json order by s.sort_date asc, s.sort_at asc, s.entry_id asc),
           '[]'::jsonb
         )
    into v_ledger
  from (
    select
      (p.paid_at at time zone v_tz)::date as sort_date,
      coalesce(p.paid_at, now()) as sort_at,
      p.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'service_payment',
        'flow', 'income',
        'entry_id', p.id,
        'date', to_char((p.paid_at at time zone v_tz)::date, 'YYYY-MM-DD'),
        'description', coalesce(
          nullif(btrim(a.service_snapshot_name), ''),
          nullif(btrim(a.service_name), ''),
          'Atendimento'
        ),
        'client_name', coalesce(nullif(btrim(pr.full_name), ''), nullif(btrim(pc.first_name), ''), 'Cliente'),
        'category', 'Atendimento',
        'method', p.method,
        'receipt_code', r.receipt_code,
        'appointment_id', p.appointment_id,
        'payment_id', p.id,
        'amount', round(coalesce(p.amount_paid, 0), 2)
      ) as row_json
    from public.payments p
    left join public.appointments a on a.id = p.appointment_id
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.payment_receipts r on r.payment_id = p.id
    where coalesce(p.amount_paid, 0) > 0
      and p.status <> 'refunded'
      and (p.paid_at at time zone v_tz)::date between v_start and v_end

    union all

    select
      c.transaction_date as sort_date,
      c.created_at as sort_at,
      c.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'manual_income',
        'flow', 'income',
        'entry_id', c.id,
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'description', c.description,
        'client_name', null,
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'appointment_id', c.appointment_id,
        'payment_id', null,
        'amount', round(coalesce(c.amount, 0), 2)
      ) as row_json
    from public.cash_transactions c
    where c.type = 'income'
      and c.payment_id is null
      and c.transaction_date between v_start and v_end

    union all

    select
      c.transaction_date as sort_date,
      c.created_at as sort_at,
      c.id::text as entry_id,
      jsonb_build_object(
        'row_type', 'expense',
        'flow', 'expense',
        'entry_id', c.id,
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'description', c.description,
        'client_name', null,
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'appointment_id', c.appointment_id,
        'payment_id', null,
        'amount', round(-coalesce(c.amount, 0), 2)
      ) as row_json
    from public.cash_transactions c
    where c.type = 'expense'
      and c.transaction_date between v_start and v_end
  ) s;

  return jsonb_build_object(
    'ok', true,
    'period_label', to_char(v_start, 'MM/YYYY'),
    'period_start', v_start,
    'period_end', v_end,
    'studio_name', v_studio_name,
    'generated_at', now(),
    'totals', jsonb_build_object(
      'total_income', round(coalesce(v_services_income, 0) + coalesce(v_manual_income, 0), 2)::numeric(12,2),
      'total_services_income', round(coalesce(v_services_income, 0), 2)::numeric(12,2),
      'total_manual_income', round(coalesce(v_manual_income, 0), 2)::numeric(12,2),
      'total_expenses', round(coalesce(v_expenses, 0), 2)::numeric(12,2),
      'net_profit', round(coalesce(v_services_income, 0) + coalesce(v_manual_income, 0) - coalesce(v_expenses, 0), 2)::numeric(12,2),
      'total_pending', round(coalesce(v_pending, 0), 2)::numeric(12,2),
      'appointments_completed_count', coalesce(v_completed_count, 0)::integer
    ),
    'by_payment_method', jsonb_build_array(
      jsonb_build_object('method', 'pix', 'label', 'Pix', 'total', round(coalesce(v_pix, 0), 2), 'count', coalesce(v_pix_count, 0)),
      jsonb_build_object('method', 'cash', 'label', 'Dinheiro', 'total', round(coalesce(v_cash, 0), 2), 'count', coalesce(v_cash_count, 0)),
      jsonb_build_object('method', 'card', 'label', 'Cartao', 'total', round(coalesce(v_card, 0), 2), 'count', coalesce(v_card_count, 0))
    ),
    'expenses_by_category', coalesce(v_expenses_by_category, '[]'::jsonb),
    'ledger_rows', coalesce(v_ledger, '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.admin_get_monthly_closing(integer, integer)
  from public, anon;
grant execute on function public.admin_get_monthly_closing(integer, integer)
  to authenticated, service_role;

comment on function public.admin_get_monthly_closing(integer, integer) is
  'Fechamento mensal contabil com COALESCE rigoroso em todos os numeros e arrays.';

-- ============================================================================
-- 6. CANCELAMENTOS — FECHAM PENDÊNCIAS E AVISAM O CAIXA
-- ============================================================================

create or replace function public.admin_cancel_appointment(
  p_appointment_id uuid,
  p_cancel_type text default 'cancelled_by_admin',
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_type text := lower(btrim(coalesce(p_cancel_type, 'cancelled_by_admin')));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before boolean;
  v_client_type text;
  v_channel text;
  v_name text;
  v_phone text;
  v_studio text;
  v_removed numeric := 0;
begin
  if v_actor is null or not public.is_admin_or_owner() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem cancelar pelo painel.'
    );
  end if;

  if v_type not in ('cancelled_by_admin', 'no_show') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Tipo de cancelamento inválido. Use cancelled_by_admin ou no_show.'
    );
  end if;

  select * into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Agendamento não encontrado.'
    );
  end if;

  if v_appt.status in ('completed', 'cancelled_by_admin', 'cancelled_in_time') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Este agendamento não pode mais ser cancelado.',
      'status', v_appt.status
    );
  end if;

  v_before := (
    (v_appt.appointment_date + v_appt.start_time)
      at time zone 'America/Porto_Velho'
  ) > now();

  v_removed := greatest(
    coalesce(v_appt.price_snapshot, v_appt.price, 0)::numeric - coalesce((
      select sum(coalesce(p.amount_paid, 0))
      from public.payments p
      where p.appointment_id = v_appt.id
        and p.status <> 'refunded'
    ), 0)::numeric,
    0
  );

  update public.appointments
     set status = v_type,
         cancelled_at = now(),
         cancelled_by = v_actor,
         cancellation_reason = v_reason,
         slot_released = v_before,
         updated_at = now()
   where id = v_appt.id;

  update public.appointment_renewal_requests
     set status = 'require_new_booking',
         admin_decision_by = v_actor,
         admin_decision_note = v_reason,
         decided_at = now()
   where appointment_id = v_appt.id
     and status = 'pending';

  -- Fecha pendências abertas do agendamento e dos pagamentos vinculados.
  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = v_actor,
         updated_at = now()
   where status = 'open'
     and (
       appointment_id = v_appt.id
       or payment_id in (select p.id from public.payments p where p.appointment_id = v_appt.id)
     );

  if v_appt.pre_registered_client_id is not null then
    v_client_type := 'pre_registered';
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_name, v_phone, v_channel
    from public.pre_registered_clients pc
    where pc.id = v_appt.pre_registered_client_id;
  else
    v_client_type := 'registered';
    select p.full_name, p.phone
    into v_name, v_phone
    from public.profiles p
    where p.id = v_appt.client_id;
    v_channel := 'whatsapp';
  end if;

  select bs.phone_whatsapp into v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  insert into public.appointment_status_history (
    appointment_id, old_status, new_status, changed_by, reason
  ) values (
    v_appt.id, v_appt.status, v_type, v_actor,
    coalesce(v_reason, 'Cancelado pelo painel')
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'admin_cancel_appointment',
    'appointments',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'old_status', v_appt.status,
      'new_status', v_type,
      'slot_released', v_before,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'removed_forecast_amount', round(v_removed, 2),
      'reason', v_reason
    )
  );

  insert into public.notification_events (
    recipient_role, recipient_user_id, event_type, title, message,
    category, action_url, metadata
  ) values (
    'client',
    v_appt.client_id,
    'appointment_cancelled_by_admin',
    case when v_type = 'no_show' then 'Falta registrada' else 'Agendamento cancelado' end,
    format(
      '%s: %s em %s às %s (%s).',
      case when v_type = 'no_show' then 'Falta registrada para' else 'Cancelamento de' end,
      coalesce(v_name, 'a cliente'),
      to_char(v_appt.appointment_date, 'DD/MM/YYYY'),
      to_char(v_appt.start_time, 'HH24:MI'),
      coalesce(v_appt.service_snapshot_name, v_appt.service_name)
    ),
    'cancellations',
    '/portal/agendamentos',
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'booking_code', v_appt.booking_code,
      'status', v_type,
      'slot_released', v_before,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'pre_client_id', v_appt.pre_registered_client_id,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
    'appointment_id', v_appt.id,
    'booking_code', v_appt.booking_code,
    'status', v_type,
    'slot_released', v_before,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_name,
    'client_phone', v_phone,
    'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    'appointment_date', v_appt.appointment_date,
    'start_time', v_appt.start_time,
    'studio_whatsapp', v_studio,
    'updated_forecast_removed', true,
    'removed_forecast_amount', round(v_removed, 2)
  );
end;
$function$;

revoke execute on function public.admin_cancel_appointment(uuid, text, text)
  from public, anon;
grant execute on function public.admin_cancel_appointment(uuid, text, text)
  to authenticated, service_role;

comment on function public.admin_cancel_appointment(uuid, text, text) is
  'Cancela ou registra falta pelo painel, fecha pendências abertas, remove o valor da previsão do caixa e sinaliza updated_forecast_removed.';

-- Mantém a RPC usada pelo frontend/backend, agora com pendências fechadas.
create or replace function public.cancel_appointment_with_deadline_check(
  p_appointment_id uuid,
  p_client_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_appt public.appointments%rowtype;
  v_limit integer;
  v_scheduled timestamptz;
  v_actor uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_removed numeric := 0;
begin
  select *
  into v_appt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Reserva não encontrada.'
    );
  end if;

  if v_appt.client_id is distinct from p_client_id
     and (v_actor is null or not public.is_admin_or_owner()) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Esta reserva não pertence à conta informada.'
    );
  end if;

  if v_appt.status in ('cancelled', 'cancelled_in_time', 'cancelled_by_admin', 'rescheduled', 'missed_deadline') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_status',
      'message', 'Esta reserva já foi cancelada ou reagendada.',
      'status', v_appt.status
    );
  end if;

  if v_appt.status not in ('pending', 'confirmed') then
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
  v_scheduled := (v_appt.appointment_date + v_appt.start_time) at time zone 'America/Sao_Paulo';

  v_removed := greatest(
    coalesce(v_appt.price_snapshot, v_appt.price, 0)::numeric - coalesce((
      select sum(coalesce(p.amount_paid, 0))
      from public.payments p
      where p.appointment_id = v_appt.id
        and p.status <> 'refunded'
    ), 0)::numeric,
    0
  );

  if v_scheduled - now() >= make_interval(hours => v_limit) then
    perform set_config(
      'mq.audit_reason',
      coalesce(v_reason, 'Cancelamento dentro do prazo'),
      true
    );

    update public.appointments
       set status = 'cancelled_in_time',
           cancellation_reason = coalesce(v_reason, cancellation_reason, 'Cancelado dentro do prazo'),
           cancelled_at = coalesce(cancelled_at, now()),
           cancelled_by = coalesce(cancelled_by, v_actor),
           slot_released = true,
           updated_at = now()
     where id = v_appt.id;

    update public.admin_pendencies
       set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
     where status = 'open'
       and (
         appointment_id = v_appt.id
         or payment_id in (select p.id from public.payments p where p.appointment_id = v_appt.id)
       );

    update public.appointment_renewal_requests
       set status = 'require_new_booking', admin_decision_by = v_actor,
           admin_decision_note = v_reason, decided_at = now()
     where appointment_id = v_appt.id
       and status = 'pending';

    insert into public.notification_events (
      recipient_role, event_type, title, message, metadata
    ) values (
      'admin',
      'appointment_cancelled_in_time',
      'Cancelamento dentro do prazo',
      format(
        'A reserva %s de %s foi cancelada com antecedência.',
        v_appt.booking_code,
        to_char(v_appt.appointment_date, 'DD/MM/YYYY')
      ),
      jsonb_build_object(
        'appointment_id', v_appt.id,
        'client_id', v_appt.client_id,
        'booking_code', v_appt.booking_code,
        'cancellation_limit_hours', v_limit
      )
    );

    return jsonb_build_object(
      'ok', true,
      'code', 'cancelled_in_time',
      'appointment_id', v_appt.id,
      'status', 'cancelled_in_time',
      'cancellation_limit_hours', v_limit,
      'hours_before_start', round(extract(epoch from (v_scheduled - now())) / 3600.0, 2),
      'updated_forecast_removed', true,
      'removed_forecast_amount', round(v_removed, 2),
      'message', 'Reserva cancelada dentro do prazo, sem perda para a cliente.'
    );
  end if;

  -- Prazo expirado: registra a perda do prazo para habilitar a fila.
  perform set_config(
    'mq.audit_reason',
    coalesce(v_reason, 'Cancelamento solicitado após o prazo limite'),
    true
  );

  update public.appointments
     set status = 'missed_deadline',
         cancellation_reason = coalesce(
           v_reason,
           cancellation_reason,
           format('Cancelamento após o prazo limite de %s horas', v_limit)
         ),
         cancelled_at = coalesce(cancelled_at, now()),
         cancelled_by = coalesce(cancelled_by, v_actor),
         slot_released = true,
         updated_at = now()
   where id = v_appt.id;

  update public.admin_pendencies
     set status = 'resolved', resolved_at = now(), resolved_by = v_actor, updated_at = now()
   where status = 'open'
     and (
       appointment_id = v_appt.id
       or payment_id in (select p.id from public.payments p where p.appointment_id = v_appt.id)
     );

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_missed_deadline',
    'Cancelamento fora do prazo',
    format(
      'A reserva %s de %s foi cancelada fora do prazo limite.',
      v_appt.booking_code,
      to_char(v_appt.appointment_date, 'DD/MM/YYYY')
    ),
    jsonb_build_object(
      'appointment_id', v_appt.id,
      'client_id', v_appt.client_id,
      'booking_code', v_appt.booking_code,
      'cancellation_limit_hours', v_limit,
      'suggested_action', 'book_from_missed_deadline_queue'
    )
  );

  return jsonb_build_object(
    'ok', false,
    'code', 'deadline_expired',
    'appointment_id', v_appt.id,
    'status', 'missed_deadline',
    'cancellation_limit_hours', v_limit,
    'hours_before_start', round(extract(epoch from (v_scheduled - now())) / 3600.0, 2),
    'suggest_queue', true,
    'updated_forecast_removed', true,
    'removed_forecast_amount', round(v_removed, 2),
    'message', format(
      'O prazo de cancelamento (%s horas de antecedência) já expirou. A reserva foi registrada como perdida; você pode reagendar pela fila de prazo perdido.',
      v_limit
    )
  );
end;
$function$;

revoke execute on function public.cancel_appointment_with_deadline_check(uuid, uuid, text)
  from public, anon;
grant execute on function public.cancel_appointment_with_deadline_check(uuid, uuid, text)
  to authenticated, service_role;

-- Alias canônico solicitado para o cliente autenticado.
create or replace function public.client_cancel_appointment(
  p_appointment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_res jsonb;
begin
  if v_actor is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'forbidden',
      'updated_forecast_removed', false,
      'message', 'É necessário estar autenticado.'
    );
  end if;

  v_res := public.cancel_appointment_with_deadline_check(p_appointment_id, v_actor, p_reason);

  return coalesce(v_res, '{}'::jsonb) || jsonb_build_object(
    'updated_forecast_removed', true
  );
end;
$function$;

revoke execute on function public.client_cancel_appointment(uuid, text)
  from public, anon;
grant execute on function public.client_cancel_appointment(uuid, text)
  to authenticated, service_role;

comment on function public.client_cancel_appointment(uuid, text) is
  'Cancelamento pelo cliente autenticado com verificação de prazo, fechamento de pendências e retorno updated_forecast_removed=true.';

-- ============================================================================
-- FIM — MIGRAÇÃO IDEMPOTENTE
-- ============================================================================
