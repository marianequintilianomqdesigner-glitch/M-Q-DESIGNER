-- ============================================================================
-- PRE-CODIGO LEGIVEL + BLOQUEIO vs BANIMENTO + LOGIN MODERADO + TRAVAS DE
-- IDENTIDADE (pre-cadastro WhatsApp do admin e novos cadastros)
-- 100% idempotente. Preserva assinaturas existentes:
--   admin_set_client_block_status(uuid,text,text,text,timestamptz,boolean)
--   admin_ban_and_erase_client(uuid,text,text)
--   admin_create_pre_registered_client(text,text,text)
--   complete_preregistration_conversion(text,uuid)
--   get_or_prepare_preregistration_token(uuid)
-- Tabela real de notificacoes: public.notification_events
--   (recipient_role = 'admin' ou 'client'; nao existem tabelas separadas
--    admin_notifications/client_notifications neste banco).
-- Causa raiz auditada em producao (2026-12-21): a notificacao falsa
-- "Cliente excluiu a conta e as conversas" nascia no trigger
-- profiles_mark_conversations_on_erase (AFTER UPDATE OF is_active):
-- bloquear grava is_active=false e disparava o fluxo de exclusao de conta,
-- mesmo com account_status='blocked_temporary'. Prova: perfil bloqueado
-- ate 2026-12-28 21:24:50Z e notificacao 'client_account_deleted_messages'
-- criada 1s depois, com 0 conversas desvinculadas no banco.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. FUNCOES PURAS DE NORMALIZACAO E HASH (sem extensao fora do search_path,
--    exceto digest do pgcrypto ja presente em extensions, como hash_identity_value)
-- ----------------------------------------------------------------------------

create or replace function public.normalize_identity_name(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(
    regexp_replace(
      lower(translate(coalesce(p_name, ''),
        'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
        'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')),
      '[^a-z0-9 ]', ' ', 'g'),
    '\s+', ' ', 'g'))
$$;

create or replace function public.normalize_phone_digits(p_phone text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) between 12 and 13
         and left(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 2) = '55'
      then substr(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 3)
    else regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')
  end
$$;

create or replace function public.sha256_hex(p_value text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select case when p_value is null then null
    else encode(extensions.digest(convert_to(p_value, 'UTF8'), 'sha256'), 'hex') end
$$;

revoke all on function public.normalize_identity_name(text) from public, anon;
grant execute on function public.normalize_identity_name(text) to authenticated, service_role;
revoke all on function public.normalize_phone_digits(text) from public, anon;
grant execute on function public.normalize_phone_digits(text) to authenticated, service_role;
revoke all on function public.sha256_hex(text) from public, anon;
grant execute on function public.sha256_hex(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. CODIGO LEGIVEL DE PRE-CADASTRO (PRE-1001 ...)
-- ----------------------------------------------------------------------------

create sequence if not exists public.pre_registered_client_code_seq start 1001;

alter table public.pre_registered_clients
  add column if not exists pre_client_code text;
alter table public.pre_registered_clients
  add column if not exists instagram_handle text;
alter table public.pre_registered_clients
  add column if not exists notes text;

create or replace function public.generate_pre_client_code()
returns text
language sql
volatile
set search_path = public
as $$
  select 'PRE-' || lpad(nextval('public.pre_registered_client_code_seq')::text, 4, '0')
$$;

revoke all on function public.generate_pre_client_code() from public, anon;
grant execute on function public.generate_pre_client_code() to authenticated, service_role;

do $$
declare
  r record;
begin
  for r in
    select id from public.pre_registered_clients
    where pre_client_code is null or btrim(pre_client_code) = ''
    order by created_at asc, id asc
  loop
    update public.pre_registered_clients
       set pre_client_code = public.generate_pre_client_code()
     where id = r.id;
  end loop;
end $$;

alter table public.pre_registered_clients
  alter column pre_client_code set default public.generate_pre_client_code();

create unique index if not exists idx_pre_registered_clients_code
  on public.pre_registered_clients (pre_client_code);

alter table public.pre_registered_clients
  alter column pre_client_code set not null;

create or replace function public.ensure_pre_client_code()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.pre_client_code is null or btrim(new.pre_client_code) = '' then
    new.pre_client_code := public.generate_pre_client_code();
  end if;
  return new;
end;
$$;

revoke all on function public.ensure_pre_client_code() from public, anon, authenticated;

drop trigger if exists pre_registered_clients_ensure_code on public.pre_registered_clients;
create trigger pre_registered_clients_ensure_code
before insert or update on public.pre_registered_clients
for each row execute function public.ensure_pre_client_code();

-- ----------------------------------------------------------------------------
-- 3. identity_restrictions: nome original e hash de nome para banidos
--    Colunas reais existentes: restriction_type, cpf_hash, phone_hash,
--    email_hash, violated_clause_code/title/summary (NOT NULL),
--    admin_note (motivo), created_by, created_at.
-- ----------------------------------------------------------------------------

alter table public.identity_restrictions
  add column if not exists full_name_hash text;
alter table public.identity_restrictions
  add column if not exists original_full_name text;
alter table public.identity_restrictions
  add column if not exists original_phone_masked text;
alter table public.identity_restrictions
  add column if not exists source_client_id uuid;
alter table public.identity_restrictions
  add column if not exists metadata jsonb not null default '{}'::jsonb;

create index if not exists idx_identity_restrictions_phone_hash
  on public.identity_restrictions (phone_hash) where phone_hash is not null;
create index if not exists idx_identity_restrictions_email_hash
  on public.identity_restrictions (email_hash) where email_hash is not null;
create index if not exists idx_identity_restrictions_name_hash
  on public.identity_restrictions (full_name_hash) where full_name_hash is not null;
create index if not exists idx_identity_restrictions_source_client
  on public.identity_restrictions (source_client_id) where source_client_id is not null;

-- Backfill idempotente a partir de system_archives (clientes banidos antes)
do $$
declare
  a record;
  v_name text;
  v_email text;
  v_phone text;
begin
  for a in
    select * from public.system_archives
    where archive_category = 'banned_client_history' and source_table = 'profiles'
  loop
    v_name := nullif(a.payload -> 'profile' ->> 'full_name', '');
    v_email := nullif(a.payload -> 'profile' ->> 'email', '');
    v_phone := nullif(a.payload -> 'profile' ->> 'phone', '');
    if v_name is null then
      continue;
    end if;
    update public.identity_restrictions r
       set full_name_hash = coalesce(r.full_name_hash,
             public.sha256_hex(public.normalize_identity_name(v_name))),
           original_full_name = coalesce(r.original_full_name, v_name),
           source_client_id = coalesce(r.source_client_id, a.source_record_id),
           original_phone_masked = coalesce(r.original_phone_masked,
             case when length(public.normalize_phone_digits(v_phone)) >= 4
               then '(***) ***-' || right(public.normalize_phone_digits(v_phone), 4)
               else null end),
           metadata = coalesce(r.metadata, '{}'::jsonb) || jsonb_build_object(
             'situacao', 'Conta banida definitivamente',
             'status_label', 'Conta banida definitivamente',
             'source_archive_id', a.id)
     where r.restriction_type = 'banned'
       and (r.source_client_id = a.source_record_id
         or (v_email is not null and r.email_hash = public.hash_identity_value('email', v_email))
         or (v_phone is not null and r.phone_hash =
             public.sha256_hex(public.normalize_phone_digits(v_phone))));
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 4. CORRECAO DA CAUSA RAIZ: trigger de conversas ao excluir conta
--    Agia em qualquer is_active=false, inclusive bloqueio e banimento.
--    Agora so age na exclusao real (conta nao bloqueada nem banida),
--    preservando o comportamento de auto-exclusao LGPD da cliente.
-- ----------------------------------------------------------------------------

create or replace function public.mark_conversations_on_client_erase()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_label text;
  v_ids uuid[] := array[]::uuid[];
begin
  -- Bloqueio (temporario/indeterminado) e banimento NAO sao exclusao de conta:
  -- nunca encerram nem desvinculam conversas por este gatilho.
  if coalesce(new.account_status, 'active') in ('blocked', 'blocked_temporary', 'blocked_indefinite', 'banned') then
    return new;
  end if;

  if new.is_active = false and coalesce(old.is_active, true) = true then
    v_label := 'Cliente Excluído #' || upper(substr(replace(new.id::text, '-', ''), 1, 6));

    select coalesce(array_agg(c.id), array[]::uuid[])
    into v_ids
    from public.direct_conversations c
    where c.client_id = new.id;

    if array_length(v_ids, 1) is not null then
      update public.direct_messages m
         set deleted_for_client_at = coalesce(m.deleted_for_client_at, now())
       where m.conversation_id = any (v_ids);

      update public.direct_conversations c
         set client_account_deleted = true,
             client_deleted_at = now(),
             client_id = null,
             client_name_snapshot = v_label,
             updated_at = now()
       where c.id = any (v_ids);
    end if;

    insert into public.notification_events (
      recipient_role, recipient_user_id, event_type, category, severity,
      title, message, summary_short, related_entity_type, related_entity_id, action_url, metadata
    ) values (
      'admin',
      null,
      'client_account_deleted_messages',
      'messages',
      'warning',
      'Cliente excluiu a conta e as conversas',
      format('As conversas com %s foram encerradas. Não é mais possível enviar mensagens.', v_label),
      v_label || ' • conversas encerradas',
      'client',
      new.id,
      '/mensagens',
      jsonb_build_object('client_label', v_label, 'client_id', new.id)
    );
  end if;

  return new;
end;
$function$;

revoke execute on function public.mark_conversations_on_client_erase()
  from public, anon, authenticated;

-- Retroativo: notificacoes falsas geradas por bloqueio viram notificacao
-- correta de bloqueio; conversas desvinculadas por esse erro sao religadas.
do $$
declare
  n record;
  p record;
  v_days integer;
  v_until_br text;
  v_situacao text;
  v_title text;
  v_message text;
  v_event text;
begin
  for n in
    select ne.id, ne.metadata
    from public.notification_events ne
    where ne.event_type = 'client_account_deleted_messages'
  loop
    select * into p
    from public.profiles pr
    where pr.account_status in ('blocked', 'blocked_temporary', 'blocked_indefinite')
      and ('Cliente Excluído #' || upper(substr(replace(pr.id::text, '-', ''), 1, 6)))
          = (n.metadata ->> 'client_label')
    limit 1;
    if not found then
      continue;
    end if;

    if p.blocked_until is not null then
      v_days := greatest(1, ceil(extract(epoch from (p.blocked_until - now())) / 86400.0))::integer;
      v_until_br := to_char(p.blocked_until at time zone 'America/Porto_Velho', 'DD/MM/YYYY as HH24:MI');
      v_situacao := 'Conta bloqueada temporariamente';
      v_title := 'Cliente bloqueado temporariamente';
      v_message := p.full_name || ' foi bloqueado por ' || v_days || ' dia(s) (ate ' || v_until_br || ').'
        || case when nullif(btrim(coalesce(p.moderation_reason, '')), '') is not null
             then ' Motivo: ' || p.moderation_reason || '.' else '' end;
      v_event := 'account_blocked';
    else
      v_days := null;
      v_until_br := null;
      v_situacao := 'Conta bloqueada por tempo indeterminado';
      v_title := 'Cliente bloqueado por tempo indeterminado';
      v_message := p.full_name || ' foi bloqueado por tempo indeterminado.'
        || case when nullif(btrim(coalesce(p.moderation_reason, '')), '') is not null
             then ' Motivo: ' || p.moderation_reason || '.' else '' end;
      v_event := 'account_blocked';
    end if;

    update public.notification_events ne
       set event_type = v_event,
           category = 'accounts',
           severity = 'warning',
           title = v_title,
           message = v_message,
           summary_short = v_situacao,
           related_entity_type = 'client',
           related_entity_id = p.id,
           action_url = '/admin',
           notification_code = null,
           metadata = jsonb_build_object(
             'situacao', v_situacao,
             'status_label', v_situacao,
             'client_id', p.id,
             'client_name', p.full_name,
             'block_type', case when p.blocked_until is not null then 'temporario' else 'indeterminado' end,
             'duration_label', coalesce(v_days::text || ' dia(s)', 'Tempo indeterminado'),
             'blocked_until', p.blocked_until,
             'blocked_until_br', v_until_br,
             'reason', p.moderation_reason,
             'violated_clause', coalesce(p.violated_clause, p.blocked_clause_code),
             'correction_note', 'Notificacao corrigida: bloqueio nao exclui conta nem conversas')
     where ne.id = n.id
       and ne.event_type = 'client_account_deleted_messages';

    -- Religar conversas desvinculadas pelo erro (somente perfil bloqueado).
    update public.direct_conversations c
       set client_id = p.id,
           client_account_deleted = false,
           client_deleted_at = null,
           client_name_snapshot = null,
           updated_at = now()
     where c.client_id is null
       and c.client_account_deleted = true
       and c.client_name_snapshot = ('Cliente Excluído #' || upper(substr(replace(p.id::text, '-', ''), 1, 6)));
  end loop;
end $$;

-- Retroativo: notificacoes abertas de pre-cadastro com codigo legivel,
-- texto exato corrigido e situacao padronizada.
update public.notification_events ne
   set title = 'Novo pre-cadastro criado',
       message = 'Pre-cadastro de ' || pc.first_name
         || ' criado pelo canal ' || lower(pc.contact_channel)
         || '. Pre-cadastro sera excluido automaticamente apos conversao para conta oficial.',
       summary_short = 'Aguardando migracao para conta oficial',
       related_entity_type = 'pre_registered_client',
       related_entity_id = pc.id,
       notification_code = pc.pre_client_code,
       metadata = coalesce(ne.metadata, '{}'::jsonb) || jsonb_build_object(
         'situacao', 'Aguardando migracao para conta oficial',
         'status_label', 'Aguardando migracao para conta oficial',
         'pre_client_code', pc.pre_client_code,
         'notification_code', pc.pre_client_code,
         'pre_client_id', pc.id,
         'client_name', pc.first_name,
         'channel', lower(pc.contact_channel),
         'contact_channel', lower(pc.contact_channel),
         'contact', coalesce(pc.phone, ''))
  from public.pre_registered_clients pc
 where ne.event_type = 'pre_registration_created'
   and coalesce(ne.resolution_status, 'open') <> 'resolved'
   and ne.metadata ->> 'pre_client_id' = pc.id::text
   and pc.pre_client_code is not null;

-- ----------------------------------------------------------------------------
-- 5. admin_create_pre_registered_client (assinatura de 3 parametros preservada)
--    Mesma validacao atual; notificacao corrigida com codigo legivel.
-- ----------------------------------------------------------------------------

create or replace function public.admin_create_pre_registered_client(
  p_first_name text,
  p_contact_channel text default 'whatsapp',
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_contact_channel, 'whatsapp')));
  v_name text := btrim(regexp_replace(coalesce(p_first_name, ''), '\s+', ' ', 'g'));
  v_digits text;
  v_phone text;
  v_row public.pre_registered_clients%rowtype;
begin
  if v_actor is not null and not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem criar pré-cadastros.');
  end if;
  if v_channel not in ('whatsapp', 'instagram') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Canal inválido. Use whatsapp ou instagram.');
  end if;
  if v_name = '' or char_length(v_name) > 120 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o primeiro nome da cliente.');
  end if;
  if v_channel = 'whatsapp' then
    v_digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
    if length(v_digits) < 10 or length(v_digits) > 15 then
      return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Informe o WhatsApp com DDD (10 a 15 dígitos).');
    end if;
    v_phone := v_digits;
  else
    v_phone := null;
  end if;

  insert into public.pre_registered_clients (first_name, phone, contact_channel, created_by)
  values (v_name, v_phone, v_channel, v_actor)
  returning * into v_row;

  insert into public.notification_events (
    recipient_role, event_type, title, message, summary_short,
    related_entity_type, related_entity_id, notification_code, category, severity, metadata
  ) values (
    'admin',
    'pre_registration_created',
    'Novo pre-cadastro criado',
    'Pre-cadastro de ' || v_row.first_name || ' criado pelo canal ' || lower(v_row.contact_channel)
      || '. Pre-cadastro sera excluido automaticamente apos conversao para conta oficial.',
    'Aguardando migracao para conta oficial',
    'pre_registered_client',
    v_row.id,
    v_row.pre_client_code,
    'general',
    'info',
    jsonb_build_object(
      'situacao', 'Aguardando migracao para conta oficial',
      'status_label', 'Aguardando migracao para conta oficial',
      'pre_client_code', v_row.pre_client_code,
      'notification_code', v_row.pre_client_code,
      'pre_client_id', v_row.id,
      'client_name', v_row.first_name,
      'channel', lower(v_row.contact_channel),
      'contact_channel', lower(v_row.contact_channel),
      'contact', coalesce(v_row.phone, '')
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'pre_client_code', v_row.pre_client_code,
    'first_name', v_row.first_name,
    'phone', v_row.phone,
    'contact_channel', v_row.contact_channel,
    'status', v_row.status,
    'created_by', v_row.created_by,
    'created_at', v_row.created_at,
    'pre_registered_client', to_jsonb(v_row)
  );
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'duplicate_phone', 'message', 'Já existe um pré-cadastro pendente com este WhatsApp.');
end;
$function$;

revoke all on function public.admin_create_pre_registered_client(text, text, text) from public, anon;
grant execute on function public.admin_create_pre_registered_client(text, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. get_or_prepare_preregistration_token: expoe sempre pre_client_code
-- ----------------------------------------------------------------------------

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
  select * into v_pre from public.pre_registered_clients pc where pc.id = p_pre_client_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  update public.pre_registration_tokens t set status = 'expired'
   where t.pre_registered_client_id = p_pre_client_id and t.status = 'active' and t.used_at is null and t.expires_at <= now();
  select * into v_token from public.pre_registration_tokens t
   where t.pre_registered_client_id = p_pre_client_id and t.status = 'active' and t.used_at is null and t.expires_at > now() and t.encrypted_token is not null
   order by t.expires_at desc limit 1;
  v_found := found;
  select jsonb_build_object('id', a.id, 'booking_code', a.booking_code, 'service_name', coalesce(a.service_snapshot_name, a.service_name), 'appointment_date', coalesce(a.appointment_date, a.scheduled_date), 'start_time', a.start_time, 'end_time', a.end_time, 'period', a.period, 'status', a.status, 'price', coalesce(a.price_snapshot, a.price), 'late_tolerance_minutes', coalesce(a.late_tolerance_snapshot_minutes, 15))
  into v_appointment from public.appointments a
  where a.pre_registered_client_id = p_pre_client_id and a.status in ('pending', 'confirmed', 'suspended')
  order by coalesce(a.appointment_date, a.scheduled_date), a.start_time limit 1;
  select jsonb_build_object('late_tolerance_minutes', coalesce(bs.late_tolerance_minutes, 15), 'phone_whatsapp', coalesce(nullif(btrim(bs.phone_whatsapp), ''), '5569993626777'), 'whatsapp_official_link', coalesce(nullif(btrim(bs.whatsapp_official_link), ''), 'https://wa.me/message/HAYNZGWGHWPUM1'), 'studio_name', coalesce(nullif(btrim(bs.studio_name), ''), 'Mariane Quintiliano - Nail Designer'))
  into v_settings from public.business_settings bs order by bs.updated_at desc limit 1;
  return jsonb_build_object('ok', true, 'has_existing_token', v_found, 'token_id', case when v_found then v_token.id else null end, 'encrypted_token', case when v_found then v_token.encrypted_token else null end, 'expires_at', case when v_found then v_token.expires_at else null end, 'pre_client_code', v_pre.pre_client_code, 'pre_client', jsonb_build_object('id', v_pre.id, 'pre_client_code', v_pre.pre_client_code, 'first_name', v_pre.first_name, 'phone', v_pre.phone, 'contact_channel', v_pre.contact_channel, 'status', v_pre.status, 'claimed_user_id', v_pre.claimed_user_id), 'appointment', v_appointment, 'settings', coalesce(v_settings, '{}'::jsonb));
end;
$function$;

revoke all on function public.get_or_prepare_preregistration_token(uuid) from public, anon;
grant execute on function public.get_or_prepare_preregistration_token(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. complete_preregistration_conversion (assinatura preservada)
--    Guarda o codigo legivel no snapshot/auditoria, auto-resolve apenas a
--    notificacao antiga de criacao e marca o codigo na notificacao de
--    conversao concluida (metadata, sem notification_code para nao ser
--    auto-resolvida por consultas futuras pelo codigo).
-- ----------------------------------------------------------------------------

create or replace function public.complete_preregistration_conversion(p_token text, p_client_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_client_id uuid := coalesce(p_client_id, auth.uid());
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_profile public.profiles%rowtype;
  v_migrated_appointments_count integer := 0;
  v_migrated_payments_count integer := 0;
  v_migrated_receipts_count integer := 0;
  v_migrated_pendencies_count integer := 0;
  v_migrated_renewals_count integer := 0;
  v_notification jsonb;
  v_existing jsonb;
  v_pre_client_code text;
begin
  if v_client_id is null then raise exception 'Cliente obrigatorio.' using errcode = '42501'; end if;
  if auth.uid() is distinct from v_client_id and not public.is_admin_or_owner()
     and coalesce(auth.role(), '') <> 'service_role' then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if p_token is null or btrim(p_token) = '' then raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001'; end if;
  select * into v_profile from public.profiles p where p.id = v_client_id;
  if not found or v_profile.role <> 'client' then raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001'; end if;
  select * into v_token from public.pre_registration_tokens t where t.token_hash = p_token for update;
  if not found then
    select l.details into v_existing from public.audit_logs l
    where l.action = 'preregistration_converted_and_deleted' and l.details ->> 'token_hash' = p_token
      and l.details ->> 'profile_id' = v_client_id::text order by l.created_at desc limit 1;
    if v_existing is not null then
      return jsonb_build_object('converted', true, 'already_converted', true, 'pre_client_deleted', true,
        'client_id', v_client_id, 'pre_client_id', v_existing ->> 'pre_client_id',
        'pre_client_code', nullif(v_existing ->> 'pre_client_code', ''),
        'migrated_appointments_count', coalesce((v_existing ->> 'migrated_appointments_count')::integer, 0),
        'notification_created', true, 'success', true, 'ok', true, 'code', 'converted',
        'profile_id', v_client_id, 'migrated_appointments', coalesce((v_existing ->> 'migrated_appointments_count')::integer, 0));
    end if;
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;
  if v_token.status = 'used' and v_token.used_by_user_id = v_client_id then
    return jsonb_build_object('converted', true, 'already_converted', true, 'pre_client_deleted', true,
      'client_id', v_client_id, 'pre_client_id', v_token.pre_registered_client_id,
      'pre_client_code', null,
      'migrated_appointments_count', 0, 'notification_created', true,
      'success', true, 'ok', true, 'code', 'converted', 'profile_id', v_client_id, 'migrated_appointments', 0);
  end if;
  if v_token.status <> 'active' or v_token.used_at is not null or v_token.expires_at <= now()
     or v_token.pre_registered_client_id is null then raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001'; end if;
  select * into v_pre from public.pre_registered_clients pc where pc.id = v_token.pre_registered_client_id for update;
  if not found then raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001'; end if;
  v_pre_client_code := v_pre.pre_client_code;

  update public.appointments a set client_id = v_client_id, pre_registered_client_id = null,
    client_name_snapshot = coalesce(a.client_name_snapshot, v_pre.first_name),
    client_contact_snapshot = coalesce(a.client_contact_snapshot, v_pre.phone), updated_at = now()
    where a.pre_registered_client_id = v_pre.id;
  get diagnostics v_migrated_appointments_count = row_count;
  update public.payments p set client_id = v_client_id, pre_client_id = null where p.pre_client_id = v_pre.id;
  get diagnostics v_migrated_payments_count = row_count;
  update public.payment_receipts r set client_id = v_client_id, pre_client_id = null where r.pre_client_id = v_pre.id;
  get diagnostics v_migrated_receipts_count = row_count;
  update public.admin_pendencies p set client_id = v_client_id, pre_client_id = null, updated_at = now() where p.pre_client_id = v_pre.id;
  get diagnostics v_migrated_pendencies_count = row_count;
  update public.appointment_renewal_requests r set client_id = v_client_id, pre_client_id = null where r.pre_client_id = v_pre.id;
  get diagnostics v_migrated_renewals_count = row_count;

  insert into public.system_archives(archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status, archive_reason,
    reference_date, payload, archived_by)
  values ('converted_pre_registered_client', 'pre_registered_clients', v_pre.id, v_client_id,
    v_pre.first_name, false, 'Pre-cadastro convertido', 'Conversao via link unico', v_pre.status,
    'Cadastro concluido via link unico', now(),
    jsonb_build_object('pre_client_id', v_pre.id, 'pre_client_code', v_pre_client_code, 'first_name', v_pre.first_name, 'phone', v_pre.phone,
      'contact_channel', v_pre.contact_channel, 'created_at', v_pre.created_at, 'converted_profile_id', v_client_id,
      'token_id', v_token.id, 'migrated_appointments_count', v_migrated_appointments_count,
      'migrated_payments_count', v_migrated_payments_count, 'migrated_receipts_count', v_migrated_receipts_count,
      'migrated_pendencies_count', v_migrated_pendencies_count, 'migrated_renewals_count', v_migrated_renewals_count,
      'conversion_snapshot', true), v_client_id)
  on conflict (source_table, source_record_id, archive_category) do nothing;

  insert into public.audit_logs(user_id, action, resource, details)
  values (v_client_id, 'preregistration_converted_and_deleted', 'pre_registered_clients',
    jsonb_build_object('pre_client_id', v_pre.id, 'pre_client_code', v_pre_client_code, 'profile_id', v_client_id, 'token_hash', p_token,
      'contact_channel', v_pre.contact_channel, 'pre_client_name', v_pre.first_name,
      'migrated_appointments_count', v_migrated_appointments_count, 'migrated_payments_count', v_migrated_payments_count,
      'migrated_receipts_count', v_migrated_receipts_count, 'migrated_pendencies_count', v_migrated_pendencies_count,
      'migrated_renewals_count', v_migrated_renewals_count, 'pre_client_deleted', true));

  delete from public.pre_registration_tokens t where t.pre_registered_client_id = v_pre.id;
  delete from public.pre_registered_clients pc where pc.id = v_pre.id;
  update public.profiles set whatsapp_verified = false, whatsapp_verified_at = null,
    whatsapp_verified_phone = null, first_login_completed_at = null
    where id = v_client_id and role = 'client';

  v_notification := public.register_client_signup_notification(v_client_id, 'preregistration_link', v_pre.first_name,
    v_migrated_appointments_count);

  -- Auto-resolve SOMENTE a notificacao antiga de criacao do pre-cadastro.
  perform public.auto_resolve_related_notifications(
    'pre_registered_client', v_pre.id, v_pre_client_code,
    'Migrado para conta oficial e pre-cadastro excluido automaticamente');

  -- Marca o codigo legivel na nova notificacao de conversao (apos a
  -- auto-resolucao, para a notificacao de conversao permanecer aberta).
  if nullif(v_notification ->> 'notification_id', '') is not null then
    update public.notification_events n
       set metadata = coalesce(n.metadata, '{}'::jsonb) || jsonb_build_object(
             'situacao', 'Pre-cadastro migrado para conta oficial',
             'status_label', 'Pre-cadastro migrado para conta oficial',
             'pre_client_code', v_pre_client_code,
             'pre_client_id', v_pre.id)
     where n.id = (v_notification ->> 'notification_id')::uuid;
  end if;

  return jsonb_build_object('converted', true, 'pre_client_deleted', true, 'client_id', v_client_id,
    'pre_client_id', v_pre.id, 'pre_client_code', v_pre_client_code, 'pre_client_name', v_pre.first_name,
    'migrated_appointments_count', v_migrated_appointments_count,
    'notification_created', coalesce((v_notification ->> 'notified')::boolean, false),
    'success', true, 'ok', true, 'code', 'converted', 'profile_id', v_client_id,
    'contact_channel', v_pre.contact_channel, 'migrated_appointments', v_migrated_appointments_count,
    'migrated_payments', v_migrated_payments_count, 'migrated_receipts', v_migrated_receipts_count,
    'migrated_pendencies', v_migrated_pendencies_count, 'migrated_renewal_requests', v_migrated_renewals_count,
    'notification', v_notification);
end;
$function$;

revoke all on function public.complete_preregistration_conversion(text, uuid) from public, anon;
grant execute on function public.complete_preregistration_conversion(text, uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. admin_set_client_block_status (assinatura de 6 parametros preservada)
--    Bloqueio NUNCA gera texto de exclusao de conta ou de conversas:
--    o gatilho de exclusao foi blindado e aqui nascem apenas notificacoes
--    profissionais de bloqueio temporario, indeterminado e desbloqueio.
-- ----------------------------------------------------------------------------

create or replace function public.admin_set_client_block_status(
  p_client_id uuid,
  p_action text,
  p_reason text default null,
  p_violated_clause text default null,
  p_blocked_until timestamptz default null,
  p_cancel_future_appointments boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_profile public.profiles%rowtype;
  v_status text;
  v_until timestamptz;
  v_cancelled integer := 0;
  v_appt public.appointments%rowtype;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_clause text := upper(nullif(btrim(coalesce(p_violated_clause, '')), ''));
  v_cash jsonb;
  v_notice jsonb;
  v_days integer;
  v_until_br text;
  v_situacao text;
  v_block_type text;
  v_duration_label text;
  v_admin_title text;
  v_admin_message text;
  v_client_subject text;
  v_client_body text;
  v_client_push_body text;
  v_admin_notif_id uuid;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  v_action := case v_action
    when 'blocked' then 'block_indefinite'
    when 'active' then 'unblock'
    when 'temporary' then 'block_temporary'
    when 'indefinite' then 'block_indefinite'
    else v_action
  end;

  select * into v_profile from public.profiles p where p.id = p_client_id for update;
  if not found then raise exception 'Cliente nao encontrada.' using errcode = 'P0002'; end if;
  if v_profile.role <> 'client' then raise exception 'Somente clientes podem ser bloqueados.' using errcode = '42501'; end if;
  if v_profile.account_status = 'banned' and v_action = 'unblock' then
    raise exception 'Conta banida nao pode ser desbloqueada por esta RPC.' using errcode = '42501';
  end if;

  if v_action = 'unblock' then
    update public.profiles set account_status = 'active', is_active = true,
      blocked_until = null, moderation_reason = null, violated_clause = null,
      blocked_clause_code = null, blocked_reason_note = null, blocked_at = null,
      blocked_by = null, updated_at = now()
    where id = p_client_id;
    v_status := 'active';
    v_situacao := 'Conta ativa e desbloqueada';
    v_block_type := 'desbloqueio';
    v_duration_label := null;
    v_until := null;
    v_until_br := null;

    -- Auto-resolve notificacoes abertas anteriores de bloqueio DESTA cliente
    -- antes de inserir a notificacao de desbloqueio.
    perform public.auto_resolve_related_notifications(
      'client', p_client_id, null, 'Conta desbloqueada e reativada');

    v_admin_title := 'Cliente desbloqueado';
    v_admin_message := v_profile.full_name || ' teve o acesso desbloqueado e reativado.';
    insert into public.notification_events (
      recipient_role, event_type, title, message, summary_short,
      related_entity_type, related_entity_id, category, severity, action_url, metadata
    ) values (
      'admin', 'account_unblocked', v_admin_title, v_admin_message, v_situacao,
      'client', p_client_id, 'accounts', 'success', '/admin',
      jsonb_build_object(
        'situacao', v_situacao,
        'status_label', v_situacao,
        'client_id', p_client_id,
        'client_name', v_profile.full_name,
        'block_type', v_block_type,
        'duration_label', 'Acesso reativado',
        'action', 'unblock')
    ) returning id into v_admin_notif_id;

    v_notice := public.enqueue_gmail_push_bot_event(
      'account_moderation', 'client_user', p_client_id, v_profile.email, v_profile.full_name,
      'Sua conta foi desbloqueada',
      'Ola. Informamos que a sua conta foi desbloqueada e reativada pela administracao. Voce ja pode entrar novamente na plataforma.',
      null,
      'Conta desbloqueada',
      'Seu acesso foi restaurado. Voce ja pode entrar novamente.',
      'accounts', '/conta',
      jsonb_build_object('action', 'unblock', 'client_id', p_client_id,
        'situacao', v_situacao, 'status_label', v_situacao, 'client_name', v_profile.full_name),
      'account_moderation:unblock:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
    );

  elsif v_action in ('block_temporary', 'block_indefinite') then
    if v_action = 'block_temporary' then
      v_status := 'blocked_temporary';
      v_block_type := 'temporario';
      v_until := coalesce(p_blocked_until, now() + interval '7 days');
      if v_until <= now() then raise exception 'A data de desbloqueio deve ser futura.' using errcode = '22023'; end if;
      v_days := greatest(1, ceil(extract(epoch from (v_until - now())) / 86400.0))::integer;
      v_until_br := to_char(v_until at time zone 'America/Porto_Velho', 'DD/MM/YYYY as HH24:MI');
      v_duration_label := v_days || ' dia(s)';
      v_situacao := 'Conta bloqueada temporariamente';
      v_admin_title := 'Cliente bloqueado temporariamente';
      v_admin_message := v_profile.full_name || ' foi bloqueado por ' || v_days
        || ' dia(s) (ate ' || v_until_br || ').'
        || case when v_reason is not null then ' Motivo: ' || v_reason || '.' else '' end;
      v_client_subject := 'Sua conta foi bloqueada temporariamente';
      v_client_body := 'Ola. Informamos que a sua conta foi bloqueada temporariamente por '
        || v_days || ' dia(s), ate ' || v_until_br || '.'
        || case when v_reason is not null then ' Motivo: ' || v_reason || '.' else '' end
        || case when v_clause is not null then ' Clausula: ' || v_clause || '.' else '' end
        || ' O acesso sera liberado automaticamente ao final desse periodo. Agradecemos a sua compreensao.';
      v_client_push_body := 'Sua conta foi bloqueada por ' || v_days || ' dia(s), ate ' || v_until_br || '.';
    else
      v_status := 'blocked_indefinite';
      v_block_type := 'indeterminado';
      v_until := null;
      v_days := null;
      v_until_br := null;
      v_duration_label := 'Tempo indeterminado';
      v_situacao := 'Conta bloqueada por tempo indeterminado';
      v_admin_title := 'Cliente bloqueado por tempo indeterminado';
      v_admin_message := v_profile.full_name || ' foi bloqueado por tempo indeterminado.'
        || case when v_reason is not null then ' Motivo: ' || v_reason || '.' else '' end;
      v_client_subject := 'Sua conta foi bloqueada por tempo indeterminado';
      v_client_body := 'Ola. Informamos que a sua conta foi bloqueada por tempo indeterminado.'
        || case when v_reason is not null then ' Motivo: ' || v_reason || '.' else '' end
        || case when v_clause is not null then ' Clausula: ' || v_clause || '.' else '' end
        || ' Se desejar esclarecimentos, entre em contato com o atendimento do estudio. Agradecemos a sua compreensao.';
      v_client_push_body := 'Sua conta foi bloqueada por tempo indeterminado.';
    end if;

    update public.profiles set account_status = v_status, is_active = false,
      blocked_until = v_until, moderation_reason = v_reason,
      violated_clause = v_clause, blocked_clause_code = v_clause,
      blocked_reason_note = v_reason, blocked_at = now(), blocked_by = v_actor,
      updated_at = now()
    where id = p_client_id;

    if coalesce(p_cancel_future_appointments, true) then
      for v_appt in
        select a.* from public.appointments a
        where a.client_id = p_client_id and a.status in ('confirmed', 'suspended')
          and a.deleted_at is null and a.archived_at is null
        order by a.id for update
      loop
        update public.appointments set status = 'cancelled_by_admin',
          cancellation_reason = coalesce(v_reason, 'Agendamento cancelado apos moderacao administrativa'),
          cancelled_at = now(), cancelled_by = v_actor, slot_released = true,
          updated_at = now()
        where id = v_appt.id;
        update public.admin_pendencies set status = 'resolved', resolved_at = now(),
          resolved_by = v_actor, updated_at = now()
        where appointment_id = v_appt.id and status not in ('resolved', 'closed');
        perform public.notify_waitlist_on_slot_release(v_appt.appointment_date, v_appt.period);
        v_cancelled := v_cancelled + 1;
      end loop;
    end if;

    insert into public.notification_events (
      recipient_role, event_type, title, message, summary_short,
      related_entity_type, related_entity_id, category, severity, action_url, metadata
    ) values (
      'admin',
      'account_blocked',
      v_admin_title,
      v_admin_message,
      v_situacao,
      'client',
      p_client_id,
      'accounts',
      'warning',
      '/admin',
      jsonb_build_object(
        'situacao', v_situacao,
        'status_label', v_situacao,
        'client_id', p_client_id,
        'client_name', v_profile.full_name,
        'block_type', v_block_type,
        'duration_label', v_duration_label,
        'blocked_until', v_until,
        'blocked_until_br', v_until_br,
        'reason', v_reason,
        'violated_clause', v_clause,
        'cancelled_future_count', v_cancelled)
    ) returning id into v_admin_notif_id;

    v_notice := public.enqueue_gmail_push_bot_event(
      'account_moderation', 'client_user', p_client_id, v_profile.email, v_profile.full_name,
      v_client_subject,
      v_client_body, null,
      case when v_status = 'blocked_temporary' then 'Conta bloqueada temporariamente' else 'Conta bloqueada' end,
      v_client_push_body,
      'accounts', '/conta',
      jsonb_build_object(
        'action', v_action,
        'situacao', v_situacao,
        'status_label', v_situacao,
        'client_id', p_client_id,
        'client_name', v_profile.full_name,
        'block_type', v_block_type,
        'duration_label', v_duration_label,
        'blocked_until', v_until,
        'blocked_until_br', v_until_br,
        'reason', v_reason,
        'violated_clause', v_clause,
        'cancelled_future_count', v_cancelled),
      'account_moderation:block:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
    );
  else
    raise exception 'Acao de bloqueio invalida.' using errcode = '22023';
  end if;

  insert into public.audit_logs(user_id, action, resource, details)
  values (v_actor, 'admin_set_client_block_status', 'profiles',
    jsonb_build_object('client_id', p_client_id, 'action', v_action, 'account_status', v_status,
      'situacao', v_situacao, 'status_label', v_situacao,
      'blocked_until', v_until, 'blocked_until_br', v_until_br,
      'duration_label', v_duration_label,
      'reason', v_reason, 'violated_clause', v_clause,
      'cancelled_future_count', v_cancelled,
      'admin_notification_id', v_admin_notif_id,
      'notice_queued', coalesce((v_notice->>'queued')::boolean, false)));

  v_cash := public.admin_get_cash_overview(null, null);
  return jsonb_build_object('success', true, 'ok', true, 'client_id', p_client_id,
    'account_status', v_status, 'situacao', v_situacao, 'status_label', v_situacao,
    'block_type', v_block_type, 'duration_label', v_duration_label,
    'blocked_until', v_until, 'blocked_until_br', v_until_br,
    'reason', v_reason, 'violated_clause', v_clause,
    'admin_notification_id', v_admin_notif_id,
    'cancelled_future_count', v_cancelled, 'cancelled_future_appointments_count', v_cancelled,
    'updated_cash_overview', v_cash);
end;
$function$;

revoke all on function public.admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean) from public, anon;
grant execute on function public.admin_set_client_block_status(uuid, text, text, text, timestamptz, boolean) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. admin_ban_and_erase_client (assinatura de 3 parametros preservada)
--    Grava hashes de nome/telefone/email/CPF e o nome original ANTES de
--    ofuscar o perfil; notificacao de BANIMENTO distinta de bloqueio.
-- ----------------------------------------------------------------------------

create or replace function public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_reason text default 'Banimento administrativo',
  p_violated_clause text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_clause_code text := upper(nullif(btrim(coalesce(p_violated_clause, '')), ''));
  v_clause public.privacy_policy_clauses%rowtype;
  v_reason text := coalesce(nullif(left(btrim(coalesce(p_reason, '')), 500), ''), 'Banimento administrativo');
  v_label text;
  v_cancelled integer := 0;
  v_appt public.appointments%rowtype;
  v_access jsonb;
  v_notice jsonb;
  v_cash jsonb;
  v_email_hash text;
  v_cpf_hash text;
  v_phone_hash text;
  v_name_hash text;
  v_phone_norm text;
  v_phone_hash_norm text;
  v_phone_masked text;
  v_admin_notif_id uuid;
begin
  if not public.is_admin_or_owner() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select * into v_profile from public.profiles p where p.id = p_client_id for update;
  if not found then raise exception 'Cliente nao encontrada.' using errcode = 'P0002'; end if;
  if v_profile.role <> 'client' then raise exception 'Somente contas cliente podem ser banidas.' using errcode = '42501'; end if;

  if v_profile.account_status = 'banned' then
    v_access := public.mq_revoke_client_access(p_client_id);
    v_cash := public.admin_get_cash_overview(null, null);
    return jsonb_build_object('ok', true, 'banned', true, 'client_id', p_client_id,
      'situacao', 'Conta banida definitivamente', 'status_label', 'Conta banida definitivamente',
      'client_email_for_notice', v_profile.email, 'cancelled_future_count', 0,
      'updated_cash_overview', v_cash, 'auth_revoked', true, 'auth_deleted', false,
      'physical_delete', false, 'already_banned', true);
  end if;

  v_clause_code := coalesce(v_clause_code, 'CL-08');
  select * into v_clause from public.privacy_policy_clauses c
  where c.clause_code = v_clause_code and c.is_active = true;
  if not found then raise exception 'Clausula de violacao invalida ou inativa.' using errcode = '22023'; end if;

  v_label := coalesce(nullif(btrim(v_profile.full_name), ''), 'Cliente');
  v_email_hash := public.hash_identity_value('email', v_profile.email);
  v_cpf_hash := public.hash_identity_value('cpf', v_profile.cpf);
  v_phone_hash := public.hash_identity_value('phone', v_profile.phone);
  v_name_hash := public.sha256_hex(public.normalize_identity_name(v_profile.full_name));
  v_phone_norm := public.normalize_phone_digits(v_profile.phone);
  v_phone_hash_norm := case when nullif(v_phone_norm, '') is null then null
    else public.sha256_hex(v_phone_norm) end;
  v_phone_masked := case when length(v_phone_norm) >= 4
    then '(***) ***-' || right(v_phone_norm, 4) else null end;

  if not exists (
    select 1 from public.identity_restrictions r
    where r.restriction_type = 'banned'
      and ((r.email_hash is not distinct from v_email_hash
            and r.cpf_hash is not distinct from v_cpf_hash
            and r.phone_hash is not distinct from v_phone_hash)
        or r.source_client_id = p_client_id
        or (v_name_hash is not null and r.full_name_hash = v_name_hash
            and v_phone_hash_norm is not null and r.phone_hash = v_phone_hash_norm))
  ) then
    insert into public.identity_restrictions(
      restriction_type, cpf_hash, phone_hash, email_hash,
      full_name_hash, original_full_name, original_phone_masked, source_client_id, metadata,
      violated_clause_code, violated_clause_title, violated_clause_summary,
      admin_note, created_by
    ) values (
      'banned', v_cpf_hash, coalesce(v_phone_hash_norm, v_phone_hash), v_email_hash,
      v_name_hash, v_label, v_phone_masked, p_client_id,
      jsonb_build_object(
        'situacao', 'Conta banida definitivamente',
        'status_label', 'Conta banida definitivamente',
        'reason', v_reason,
        'violated_clause', v_clause.clause_code,
        'full_name_hash', v_name_hash,
        'phone_hash_normalized', v_phone_hash_norm,
        'phone_hash_raw_digits', v_phone_hash),
      v_clause.clause_code, v_clause.title, v_clause.summary, v_reason, v_actor
    ) on conflict do nothing;
  end if;

  insert into public.system_archives(
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, payload, archived_by
  ) values (
    'banned_client_history', 'profiles', p_client_id, p_client_id,
    v_label, false, 'Historico de cliente banida', v_profile.email, v_profile.account_status,
    v_reason,
    jsonb_build_object(
      'profile', to_jsonb(v_profile),
      'appointments', coalesce((select jsonb_agg(to_jsonb(a) order by a.appointment_date, a.start_time)
        from public.appointments a where a.client_id = p_client_id), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(to_jsonb(pay) order by pay.paid_at nulls last)
        from public.payments pay where pay.client_id = p_client_id), '[]'::jsonb),
      'payment_receipts', coalesce((select jsonb_agg(to_jsonb(r) order by r.issued_at)
        from public.payment_receipts r where r.client_id = p_client_id), '[]'::jsonb),
      'cash_transactions', coalesce((select jsonb_agg(to_jsonb(c) order by c.transaction_date, c.created_at)
        from public.cash_transactions c where c.appointment_id in
          (select a.id from public.appointments a where a.client_id = p_client_id)), '[]'::jsonb),
      'reason', v_reason, 'violated_clause', v_clause.clause_code
    ), v_actor
  ) on conflict do nothing;

  for v_appt in
    select a.* from public.appointments a
    where a.client_id = p_client_id
      and a.status in ('confirmed', 'suspended')
      and a.deleted_at is null and a.archived_at is null
    order by a.id for update
  loop
    insert into public.system_archives(
      archive_category, source_table, source_record_id, owner_user_id,
      client_display_label, is_anonymized, title, subtitle, original_status,
      archive_reason, amount_snapshot, reference_date, payload, archived_by
    ) values (
      'banned_client_appointment', 'appointments', v_appt.id, p_client_id,
      v_label, false, coalesce(v_appt.service_snapshot_name, v_appt.service_name),
      v_appt.booking_code, v_appt.status, v_reason, v_appt.price_snapshot,
      (v_appt.appointment_date + v_appt.start_time) at time zone 'America/Porto_Velho',
      jsonb_build_object('appointment', to_jsonb(v_appt), 'client_name', v_label,
        'client_contact', coalesce(v_profile.email, v_profile.phone), 'reason', v_reason), v_actor
    ) on conflict do nothing;

    update public.appointments set status = 'cancelled_by_admin',
      client_name_snapshot = coalesce(client_name_snapshot, v_label),
      client_contact_snapshot = coalesce(client_contact_snapshot, v_profile.phone, v_profile.email),
      client_id = null, cancellation_reason = v_reason, cancelled_at = now(),
      cancelled_by = v_actor, slot_released = true, updated_at = now()
    where id = v_appt.id;
    update public.admin_pendencies set status = 'resolved', resolved_at = now(),
      resolved_by = v_actor, updated_at = now()
    where appointment_id = v_appt.id and status not in ('resolved', 'closed');
    perform public.notify_waitlist_on_slot_release(v_appt.appointment_date, v_appt.period);
    v_cancelled := v_cancelled + 1;
  end loop;

  update public.appointments a set
    client_name_snapshot = coalesce(a.client_name_snapshot, v_label),
    client_contact_snapshot = coalesce(a.client_contact_snapshot, v_profile.phone, v_profile.email),
    client_id = null
  where a.client_id = p_client_id;

  update public.payments pay set
    client_name_snapshot = coalesce(pay.client_name_snapshot, v_label),
    service_name_snapshot = coalesce(pay.service_name_snapshot,
      (select nullif(btrim(a.service_snapshot_name), '') from public.appointments a where a.id = pay.appointment_id),
      (select nullif(btrim(a.service_name), '') from public.appointments a where a.id = pay.appointment_id)),
    client_id = null
  where pay.client_id = p_client_id;

  delete from public.push_subscriptions where user_id = p_client_id;
  delete from public.client_access_codes where user_id = p_client_id;
  delete from public.waitlist_entries where client_id = p_client_id;
  delete from public.maintenance_reminders where client_id = p_client_id;
  delete from public.loyalty_transactions where client_id = p_client_id;
  delete from public.admin_pendencies where client_id = p_client_id;
  delete from public.appointment_renewal_requests where client_id = p_client_id;
  delete from public.client_notes where client_id = p_client_id;
  delete from public.client_technical_sheets where client_id = p_client_id;

  v_notice := public.enqueue_gmail_push_bot_event(
    'account_moderation', 'client_user', p_client_id, v_profile.email, v_label,
    'Sua conta foi banida',
    'Ola. Informamos que a sua conta foi banida definitivamente da plataforma.'
      || ' Motivo: ' || v_reason || '. Clausula: ' || v_clause.clause_code || '.'
      || ' O acesso nao esta mais disponivel. Caso acredite que houve algum equivoco, entre em contato com o atendimento do estudio.',
    null, 'Conta banida',
    'Sua conta foi banida definitivamente da plataforma.',
    'accounts', '/conta',
    jsonb_build_object('action', 'banned', 'situacao', 'Conta banida definitivamente',
      'status_label', 'Conta banida definitivamente', 'reason', v_reason,
      'violated_clause', v_clause.clause_code, 'client_id', p_client_id),
    'account_moderation:ban:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
  );

  insert into public.notification_events (
    recipient_role, event_type, title, message, summary_short,
    related_entity_type, related_entity_id, category, severity, action_url, metadata
  ) values (
    'admin', 'account_banned', 'Cliente banido definitivamente',
    v_label || ' foi banido definitivamente da plataforma. Motivo: ' || v_reason
      || '. Clausula: ' || v_clause.clause_code || '.',
    'Conta banida definitivamente',
    'client', p_client_id, 'accounts', 'danger', '/admin',
    jsonb_build_object(
      'situacao', 'Conta banida definitivamente',
      'status_label', 'Conta banida definitivamente',
      'client_id', p_client_id,
      'client_name', v_label,
      'block_type', 'banimento',
      'duration_label', 'Definitivo',
      'reason', v_reason,
      'violated_clause', v_clause.clause_code,
      'cancelled_future_count', v_cancelled,
      'action', 'banned')
  ) returning id into v_admin_notif_id;

  update public.profiles set
    account_status = 'banned', is_active = false,
    full_name = 'Cliente Banida (' || left(p_client_id::text, 8) || ')',
    cpf = 'BAN-' || left(replace(p_client_id::text, '-', ''), 11),
    phone = 'BAN-' || left(replace(p_client_id::text, '-', ''), 11),
    email = 'banned+' || p_client_id::text || '@archived.local',
    moderation_reason = v_reason, violated_clause = v_clause.clause_code,
    blocked_until = null, blocked_clause_code = v_clause.clause_code,
    blocked_reason_note = v_reason, blocked_at = now(), blocked_by = v_actor,
    whatsapp_verified = false, whatsapp_verified_at = null,
    whatsapp_verified_phone = null, access_code_verified = false, updated_at = now()
  where id = p_client_id;

  v_access := public.mq_revoke_client_access(p_client_id);
  insert into public.audit_logs(user_id, action, resource, details)
  values (v_actor, 'admin_ban_and_erase_client', 'profiles', jsonb_build_object(
    'client_id', p_client_id, 'restriction_type', 'banned',
    'situacao', 'Conta banida definitivamente', 'status_label', 'Conta banida definitivamente',
    'reason', v_reason, 'violated_clause', v_clause.clause_code,
    'hashes_recorded', true, 'full_name_hash_recorded', v_name_hash is not null,
    'original_name_preserved_in_restriction', true,
    'admin_notification_id', v_admin_notif_id,
    'history_preserved', true, 'auth_revoked', true, 'auth_deleted', false,
    'cancelled_future_count', v_cancelled));

  v_cash := public.admin_get_cash_overview(null, null);
  return jsonb_build_object('ok', true, 'banned', true, 'client_id', p_client_id,
    'situacao', 'Conta banida definitivamente', 'status_label', 'Conta banida definitivamente',
    'client_email_for_notice', v_profile.email, 'cancelled_future_count', v_cancelled,
    'updated_cash_overview', v_cash, 'auth_revoked', true, 'auth_deleted', false,
    'auth_user_preserved', true, 'financial_records_preserved', true,
    'physical_delete', false, 'account_status', 'banned', 'violated_clause', v_clause.clause_code,
    'admin_notification_id', v_admin_notif_id);
end;
$function$;

revoke all on function public.admin_ban_and_erase_client(uuid, text, text) from public, anon;
grant execute on function public.admin_ban_and_erase_client(uuid, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 10. RPC 1: check_client_login_moderation_status (login de bloqueado/banido)
--     Nunca retorna nome, telefone, CPF, email ou id do perfil.
-- ----------------------------------------------------------------------------

create or replace function public.check_client_login_moderation_status(p_identifier text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_raw text := btrim(coalesce(p_identifier, ''));
  v_uid uuid := auth.uid();
  v_digits text := nullif(regexp_replace(coalesce(p_identifier, ''), '\D', '', 'g'), '');
  v_norm_phone text := public.normalize_phone_digits(p_identifier);
  v_profile public.profiles%rowtype;
  v_days integer;
  v_reason text;
  v_clause text;
  v_msg text;
  v_mod_status text;
  v_email_hash text;
  v_cpf_hash text;
  v_phone_candidates text[];
  v_rest public.identity_restrictions%rowtype;
begin
  -- Auto-desbloqueio silencioso de bloqueios temporarios ja vencidos.
  update public.profiles p
     set account_status = 'active', is_active = true,
         blocked_until = null, moderation_reason = null, violated_clause = null,
         blocked_clause_code = null, blocked_reason_note = null,
         blocked_at = null, blocked_by = null, updated_at = now()
   where p.account_status in ('blocked', 'blocked_temporary')
     and p.blocked_until is not null and p.blocked_until <= now();

  select * into v_profile
  from public.profiles p
  where p.role = 'client'
    and (
      (v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and p.id = v_raw::uuid)
      or (v_raw = '' and v_uid is not null and p.id = v_uid)
      or (v_raw <> '' and nullif(btrim(coalesce(p.email, '')), '') is not null
          and lower(btrim(p.email)) = lower(v_raw))
      or (length(coalesce(v_norm_phone, '')) >= 10
          and coalesce(p.phone, '') not like 'BAN-%'
          and public.normalize_phone_digits(p.phone) = v_norm_phone)
      or (v_digits is not null and length(v_digits) = 11
          and coalesce(p.cpf, '') not like 'BAN-%'
          and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_digits)
    )
  order by case when v_uid is not null and p.id = v_uid then 0
                when v_raw <> '' and lower(btrim(p.email)) = lower(v_raw) then 1
                else 2 end, p.created_at asc
  limit 1;

  if found then
    if v_profile.account_status in ('blocked', 'blocked_temporary', 'blocked_indefinite') then
      v_reason := coalesce(nullif(btrim(coalesce(v_profile.moderation_reason, '')), ''),
        'Violacao das politicas de uso da plataforma');
      v_clause := coalesce(nullif(btrim(coalesce(v_profile.violated_clause, '')), ''),
        nullif(btrim(coalesce(v_profile.blocked_clause_code, '')), ''));
      if v_profile.blocked_until is not null then
        v_mod_status := 'blocked_temporary';
        v_days := greatest(1, ceil(extract(epoch from (v_profile.blocked_until - now())) / 86400.0))::integer;
        v_msg := 'Ola. Sua conta esta bloqueada temporariamente por ' || v_days
          || ' dia(s), ate ' || to_char(v_profile.blocked_until at time zone 'America/Porto_Velho', 'DD/MM/YYYY as HH24:MI') || '.'
          || ' Motivo: ' || v_reason || '.'
          || case when v_clause is not null then ' Clausula: ' || v_clause || '.' else '' end
          || ' Assim que o periodo terminar, o acesso sera liberado automaticamente. Agradecemos a sua compreensao.';
      else
        v_mod_status := 'blocked_indefinite';
        v_days := null;
        v_msg := 'Ola. Sua conta esta bloqueada por tempo indeterminado.'
          || ' Motivo: ' || v_reason || '.'
          || case when v_clause is not null then ' Clausula: ' || v_clause || '.' else '' end
          || ' Caso deseje esclarecimentos, entre em contato com o atendimento do estudio. Agradecemos a sua compreensao.';
      end if;
      return jsonb_build_object(
        'allowed', false,
        'moderation_status', v_mod_status,
        'status', v_mod_status,
        'reason', v_reason,
        'violated_clause', v_clause,
        'clause_code', v_clause,
        'blocked_until', v_profile.blocked_until,
        'remaining_days', v_days,
        'respectful_message', v_msg,
        'message', v_msg);
    end if;

    if v_profile.account_status = 'banned' then
      v_reason := coalesce(nullif(btrim(coalesce(v_profile.moderation_reason, '')), ''),
        'Banimento administrativo');
      v_clause := coalesce(nullif(btrim(coalesce(v_profile.violated_clause, '')), ''),
        nullif(btrim(coalesce(v_profile.blocked_clause_code, '')), ''));
      v_msg := 'Ola. Infelizmente sua conta foi banida da plataforma e o acesso nao esta mais disponivel. Caso acredite que houve algum equivoco, entre em contato com o atendimento do estudio.'
        || ' Motivo: ' || v_reason || '.'
        || case when v_clause is not null then ' Clausula: ' || v_clause || '.' else '' end;
      return jsonb_build_object(
        'allowed', false,
        'moderation_status', 'banned',
        'status', 'banned',
        'reason', v_reason,
        'violated_clause', v_clause,
        'clause_code', v_clause,
        'blocked_until', null,
        'remaining_days', null,
        'respectful_message', v_msg,
        'message', v_msg);
    end if;

    return jsonb_build_object('allowed', true, 'moderation_status', 'active', 'status', 'ok');
  end if;

  -- Sem perfil correspondente: verificar restricoes permanentes por hash.
  v_email_hash := case when position('@' in v_raw) > 0
    then public.hash_identity_value('email', v_raw) else null end;
  v_cpf_hash := case when v_digits is not null and length(v_digits) = 11
    then public.hash_identity_value('cpf', v_digits) else null end;
  v_phone_candidates := array_remove(array[
    case when length(coalesce(v_norm_phone, '')) >= 10 then public.sha256_hex(v_norm_phone) end,
    case when v_digits is not null and length(v_digits) >= 10 then public.sha256_hex(v_digits) end,
    case when length(coalesce(v_norm_phone, '')) between 10 and 11 then public.sha256_hex('55' || v_norm_phone) end
  ], null);

  select * into v_rest
  from public.identity_restrictions r
  where r.restriction_type = 'banned'
    and (
      (v_email_hash is not null and r.email_hash = v_email_hash)
      or (v_cpf_hash is not null and r.cpf_hash = v_cpf_hash)
      or (cardinality(v_phone_candidates) > 0 and r.phone_hash = any (v_phone_candidates))
      or (cardinality(v_phone_candidates) > 0 and (r.metadata ->> 'phone_hash_raw_digits') = any (v_phone_candidates))
    )
  limit 1;

  if found then
    v_reason := coalesce(nullif(btrim(coalesce(v_rest.admin_note, '')), ''), 'Banimento administrativo');
    v_clause := v_rest.violated_clause_code;
    v_msg := 'Ola. Infelizmente sua conta foi banida da plataforma e o acesso nao esta mais disponivel. Caso acredite que houve algum equivoco, entre em contato com o atendimento do estudio.';
    return jsonb_build_object(
      'allowed', false,
      'moderation_status', 'banned',
      'status', 'banned',
      'reason', v_reason,
      'violated_clause', v_clause,
      'clause_code', v_clause,
      'blocked_until', null,
      'remaining_days', null,
      'respectful_message', v_msg,
      'message', v_msg);
  end if;

  return jsonb_build_object('allowed', true, 'moderation_status', 'active', 'status', 'ok');
end;
$function$;

revoke all on function public.check_client_login_moderation_status(text) from public;
grant execute on function public.check_client_login_moderation_status(text) to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 11. RPC 2: validate_signup_identity_restrictions + trava em trigger
--     Bloqueado vigente OU banido nao consegue novo cadastro com mesmo
--     nome normalizado, telefone, email ou CPF. Sem vazar dados de terceiros.
-- ----------------------------------------------------------------------------

create or replace function public.validate_signup_identity_restrictions(
  p_full_name text,
  p_phone text,
  p_email text,
  p_cpf text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_name_norm text := public.normalize_identity_name(p_full_name);
  v_phone_norm text := public.normalize_phone_digits(p_phone);
  v_phone_digits text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  v_email_norm text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_cpf_digits text := nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), '');
  v_found_id uuid;
  v_blocked_until timestamptz;
  v_blocked_status text;
  v_reason text;
  v_clause text;
  v_match_name boolean := false;
  v_match_phone boolean := false;
  v_match_email boolean := false;
  v_match_cpf boolean := false;
  v_matches text[] := array[]::text[];
  v_days integer;
  v_mod_status text;
  v_msg text;
  v_name_hash text;
  v_email_hash text;
  v_cpf_hash text;
  v_phone_candidates text[];
  v_rest public.identity_restrictions%rowtype;
begin
  update public.profiles p
     set account_status = 'active', is_active = true,
         blocked_until = null, moderation_reason = null, violated_clause = null,
         blocked_clause_code = null, blocked_reason_note = null,
         blocked_at = null, blocked_by = null, updated_at = now()
   where p.account_status in ('blocked', 'blocked_temporary')
     and p.blocked_until is not null and p.blocked_until <= now();

  -- 1) Conta BLOQUEADA vigente: nenhum campo pode ser reutilizado.
  select p.id, p.account_status, p.blocked_until,
         coalesce(nullif(btrim(coalesce(p.moderation_reason, '')), ''), 'Violacao das politicas de uso da plataforma'),
         coalesce(nullif(btrim(coalesce(p.violated_clause, '')), ''), nullif(btrim(coalesce(p.blocked_clause_code, '')), '')),
         (v_name_norm <> '' and public.normalize_identity_name(p.full_name) = v_name_norm),
         (length(coalesce(v_phone_norm, '')) >= 10 and coalesce(p.phone, '') not like 'BAN-%'
          and public.normalize_phone_digits(p.phone) = v_phone_norm),
         (v_email_norm is not null and lower(btrim(coalesce(p.email, ''))) = v_email_norm),
         (v_cpf_digits is not null and length(v_cpf_digits) = 11 and coalesce(p.cpf, '') not like 'BAN-%'
          and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_cpf_digits)
    into v_found_id, v_blocked_status, v_blocked_until, v_reason, v_clause,
         v_match_name, v_match_phone, v_match_email, v_match_cpf
    from public.profiles p
   where p.role = 'client'
     and p.account_status in ('blocked', 'blocked_temporary', 'blocked_indefinite')
     and (p.blocked_until is null or p.blocked_until > now())
     and (
       (v_name_norm <> '' and public.normalize_identity_name(p.full_name) = v_name_norm)
       or (length(coalesce(v_phone_norm, '')) >= 10 and coalesce(p.phone, '') not like 'BAN-%'
           and public.normalize_phone_digits(p.phone) = v_phone_norm)
       or (v_email_norm is not null and lower(btrim(coalesce(p.email, ''))) = v_email_norm)
       or (v_cpf_digits is not null and length(v_cpf_digits) = 11 and coalesce(p.cpf, '') not like 'BAN-%'
           and regexp_replace(coalesce(p.cpf, ''), '\D', '', 'g') = v_cpf_digits)
     )
   order by p.created_at asc
   limit 1;

  if v_found_id is not null then
    if v_match_name then v_matches := array_append(v_matches, 'full_name'); end if;
    if v_match_phone then v_matches := array_append(v_matches, 'phone'); end if;
    if v_match_email then v_matches := array_append(v_matches, 'email'); end if;
    if v_match_cpf then v_matches := array_append(v_matches, 'cpf'); end if;
    if v_blocked_until is not null then
      v_mod_status := 'blocked_temporary';
      v_days := greatest(1, ceil(extract(epoch from (v_blocked_until - now())) / 86400.0))::integer;
      v_msg := 'Nao foi possivel concluir o cadastro porque os dados informados estao vinculados a uma conta atualmente bloqueada. Aguarde o fim do periodo de bloqueio ou entre em contato com o estudio.';
    else
      v_mod_status := 'blocked_indefinite';
      v_days := null;
      v_msg := 'Nao foi possivel concluir o cadastro porque os dados informados estao vinculados a uma conta bloqueada por tempo indeterminado. Entre em contato com o estudio para esclarecimentos.';
    end if;
    return jsonb_build_object(
      'allowed', false,
      'restriction_kind', 'blocked',
      'moderation_status', v_mod_status,
      'status', v_mod_status,
      'matched_fields', to_jsonb(v_matches),
      'blocked_until', v_blocked_until,
      'remaining_days', v_days,
      'reason', v_reason,
      'violated_clause', v_clause,
      'clause_code', v_clause,
      'respectful_message', v_msg,
      'message', v_msg);
  end if;

  -- 2) Conta BANIDA: hashes permanentes de nome, telefone, email e CPF.
  v_name_hash := case when v_name_norm <> '' then public.sha256_hex(v_name_norm) end;
  v_email_hash := case when v_email_norm is not null then public.hash_identity_value('email', v_email_norm) end;
  v_cpf_hash := case when v_cpf_digits is not null and length(v_cpf_digits) = 11
    then public.hash_identity_value('cpf', v_cpf_digits) end;
  v_phone_candidates := array_remove(array[
    case when length(coalesce(v_phone_norm, '')) >= 10 then public.sha256_hex(v_phone_norm) end,
    case when v_phone_digits is not null and length(v_phone_digits) >= 10 then public.sha256_hex(v_phone_digits) end,
    case when length(coalesce(v_phone_norm, '')) between 10 and 11 then public.sha256_hex('55' || v_phone_norm) end
  ], null);

  select * into v_rest
  from public.identity_restrictions r
  where r.restriction_type = 'banned'
    and (
      (v_name_hash is not null and r.full_name_hash = v_name_hash)
      or (v_email_hash is not null and r.email_hash = v_email_hash)
      or (v_cpf_hash is not null and r.cpf_hash = v_cpf_hash)
      or (cardinality(v_phone_candidates) > 0 and r.phone_hash = any (v_phone_candidates))
      or (cardinality(v_phone_candidates) > 0 and (r.metadata ->> 'phone_hash_raw_digits') = any (v_phone_candidates))
    )
  order by r.created_at asc
  limit 1;

  if found then
    if v_name_hash is not null and v_rest.full_name_hash = v_name_hash then v_matches := array_append(v_matches, 'full_name'); end if;
    if cardinality(v_phone_candidates) > 0 and (v_rest.phone_hash = any (v_phone_candidates) or (v_rest.metadata ->> 'phone_hash_raw_digits') = any (v_phone_candidates)) then v_matches := array_append(v_matches, 'phone'); end if;
    if v_email_hash is not null and v_rest.email_hash = v_email_hash then v_matches := array_append(v_matches, 'email'); end if;
    if v_cpf_hash is not null and v_rest.cpf_hash = v_cpf_hash then v_matches := array_append(v_matches, 'cpf'); end if;
    v_msg := 'Nao foi possivel concluir o cadastro porque os dados informados possuem restricao permanente na plataforma.';
    return jsonb_build_object(
      'allowed', false,
      'restriction_kind', 'banned',
      'moderation_status', 'banned',
      'status', 'banned',
      'matched_fields', to_jsonb(v_matches),
      'blocked_until', null,
      'remaining_days', null,
      'reason', coalesce(nullif(btrim(coalesce(v_rest.admin_note, '')), ''), 'Banimento administrativo'),
      'violated_clause', v_rest.violated_clause_code,
      'clause_code', v_rest.violated_clause_code,
      'respectful_message', v_msg,
      'message', v_msg);
  end if;

  return jsonb_build_object('allowed', true, 'restriction_kind', 'none', 'moderation_status', 'active', 'status', 'ok');
end;
$function$;

revoke all on function public.validate_signup_identity_restrictions(text, text, text, text) from public;
grant execute on function public.validate_signup_identity_restrictions(text, text, text, text) to anon, authenticated, service_role;

-- Trava no banco para INSERT de perfil cliente (blindagens: perfis de
-- equipe, banidos ofuscados e fluxos server-side ja validados/restauracao).
create or replace function public.guard_profile_insert_identity_restrictions()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_res jsonb;
begin
  if coalesce(new.role, 'client') <> 'client' then return new; end if;
  if coalesce(new.account_status, 'active') = 'banned' then return new; end if;
  if coalesce(auth.role(), ' ') = 'service_role' then return new; end if;
  if coalesce(new.full_name, '') ilike 'Cliente Banida%' then return new; end if;
  if coalesce(new.email, '') ilike '%@archived.local' then return new; end if;
  if coalesce(new.cpf, '') ilike 'BAN-%' then return new; end if;

  v_res := public.validate_signup_identity_restrictions(new.full_name, new.phone, new.email, new.cpf);
  if coalesce((v_res ->> 'allowed')::boolean, true) = false then
    raise exception '%', coalesce(v_res ->> 'respectful_message',
      'Nao foi possivel concluir o cadastro com os dados informados.') using errcode = '42501';
  end if;
  return new;
end;
$function$;

revoke all on function public.guard_profile_insert_identity_restrictions() from public, anon, authenticated;

drop trigger if exists profiles_guard_blocked_banned_insert on public.profiles;
create trigger profiles_guard_blocked_banned_insert
before insert on public.profiles
for each row execute function public.guard_profile_insert_identity_restrictions();

-- ----------------------------------------------------------------------------
-- 12. RPC 3 (admin): admin_check_preregistration_phone_restriction
--     Bloqueado: rigido, sem override. Banido: exige confirmacao explicita.
--     service_role (backend Vercel ja autenticado como admin) tambem pode,
--     seguindo o padrao de admin_list_pre_registered_clients_fast.
-- ----------------------------------------------------------------------------

create or replace function public.admin_check_preregistration_phone_restriction(p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_norm_phone text := public.normalize_phone_digits(p_phone);
  v_digits text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
  v_profile public.profiles%rowtype;
  v_days integer;
  v_phone_candidates text[];
  v_rest public.identity_restrictions%rowtype;
  v_archive_name text;
begin
  if not public.is_admin_or_owner() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if length(coalesce(v_norm_phone, '')) < 10 then
    return jsonb_build_object('restricted', false, 'restriction_kind', 'none', 'can_override', true);
  end if;

  update public.profiles p
     set account_status = 'active', is_active = true,
         blocked_until = null, moderation_reason = null, violated_clause = null,
         blocked_clause_code = null, blocked_reason_note = null,
         blocked_at = null, blocked_by = null, updated_at = now()
   where p.account_status in ('blocked', 'blocked_temporary')
     and p.blocked_until is not null and p.blocked_until <= now();

  select * into v_profile
  from public.profiles p
  where p.role = 'client'
    and p.account_status in ('blocked', 'blocked_temporary', 'blocked_indefinite')
    and (p.blocked_until is null or p.blocked_until > now())
    and coalesce(p.phone, '') not like 'BAN-%'
    and public.normalize_phone_digits(p.phone) = v_norm_phone
  order by p.created_at asc
  limit 1;

  if found then
    v_days := case when v_profile.blocked_until is not null
      then greatest(1, ceil(extract(epoch from (v_profile.blocked_until - now())) / 86400.0))::integer
      else null end;
    return jsonb_build_object(
      'restricted', true,
      'restriction_kind', 'blocked',
      'can_override', false,
      'client_id', v_profile.id,
      'client_name', v_profile.full_name,
      'block_type', case when v_profile.blocked_until is not null then 'temporary' else 'indefinite' end,
      'blocked_until', v_profile.blocked_until,
      'remaining_days', v_days,
      'reason', v_profile.moderation_reason,
      'violated_clause', coalesce(v_profile.violated_clause, v_profile.blocked_clause_code),
      'situacao', case when v_profile.blocked_until is not null
        then 'Conta bloqueada temporariamente' else 'Conta bloqueada por tempo indeterminado' end,
      'message', 'O numero de telefone informado esta vinculado a uma conta bloqueada.');
  end if;

  v_phone_candidates := array_remove(array[
    public.sha256_hex(v_norm_phone),
    case when v_digits is not null and length(v_digits) >= 10 then public.sha256_hex(v_digits) end,
    case when length(v_norm_phone) between 10 and 11 then public.sha256_hex('55' || v_norm_phone) end
  ], null);

  select * into v_rest
  from public.identity_restrictions r
  where r.restriction_type = 'banned'
    and (r.phone_hash = any (v_phone_candidates)
         or (r.metadata ->> 'phone_hash_raw_digits') = any (v_phone_candidates))
  order by r.created_at asc
  limit 1;

  if found then
    v_archive_name := null;
    if v_rest.source_client_id is not null then
      select a.payload -> 'profile' ->> 'full_name' into v_archive_name
      from public.system_archives a
      where a.archive_category = 'banned_client_history'
        and a.source_table = 'profiles'
        and a.source_record_id = v_rest.source_client_id
      limit 1;
    end if;
    return jsonb_build_object(
      'restricted', true,
      'restriction_kind', 'banned',
      'can_override', true,
      'client_id', v_rest.source_client_id,
      'client_name', coalesce(nullif(btrim(coalesce(v_rest.original_full_name, '')), ''),
        nullif(btrim(coalesce(v_archive_name, '')), ''), 'Cliente banido'),
      'reason', v_rest.admin_note,
      'violated_clause', v_rest.violated_clause_code,
      'situacao', 'Conta banida definitivamente',
      'message', 'O numero de telefone informado esta vinculado a uma conta banida.',
      'warning_prompt', 'Deseja realmente criar o pre-cadastro?');
  end if;

  return jsonb_build_object('restricted', false, 'restriction_kind', 'none', 'can_override', true);
end;
$function$;

revoke all on function public.admin_check_preregistration_phone_restriction(text) from public, anon;
grant execute on function public.admin_check_preregistration_phone_restriction(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 13. RPC 4 (admin): admin_create_pre_registered_client_safe
--     Trava real no servidor: bloqueado nunca cria; banido so com override
--     explicito do administrador (registrado em audit_logs).
-- ----------------------------------------------------------------------------

create or replace function public.admin_create_pre_registered_client_safe(
  p_full_name text,
  p_channel text,
  p_phone text default null,
  p_instagram_handle text default null,
  p_notes text default null,
  p_allow_banned_phone_override boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_channel, 'whatsapp')));
  v_name text := btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_digits text;
  v_phone text;
  v_check jsonb := jsonb_build_object('restricted', false, 'restriction_kind', 'none', 'can_override', true);
  v_row public.pre_registered_clients%rowtype;
begin
  if not public.is_admin_or_owner() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if v_channel not in ('whatsapp', 'instagram') then
    return jsonb_build_object('created', false, 'ok', false, 'code', 'invalid_parameters',
      'message', 'Canal invalido. Use whatsapp ou instagram.');
  end if;
  if v_name = '' or char_length(v_name) > 120 then
    return jsonb_build_object('created', false, 'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o nome da cliente.');
  end if;

  if v_channel = 'whatsapp' then
    v_digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
    if length(v_digits) < 10 or length(v_digits) > 15 then
      return jsonb_build_object('created', false, 'ok', false, 'code', 'invalid_phone',
        'message', 'Informe o WhatsApp com DDD (10 a 15 digitos).');
    end if;
    v_phone := v_digits;

    v_check := public.admin_check_preregistration_phone_restriction(v_phone);

    if v_check ->> 'restriction_kind' = 'blocked' then
      return jsonb_build_object('created', false, 'ok', false, 'code', 'phone_blocked',
        'restriction', v_check, 'message', v_check ->> 'message');
    end if;

    if v_check ->> 'restriction_kind' = 'banned' and not coalesce(p_allow_banned_phone_override, false) then
      return jsonb_build_object('created', false, 'ok', false, 'code', 'phone_banned_requires_confirmation',
        'restriction', v_check, 'message', v_check ->> 'message');
    end if;

    if v_check ->> 'restriction_kind' = 'banned' and coalesce(p_allow_banned_phone_override, false) then
      insert into public.audit_logs(user_id, action, resource, details)
      values (v_actor, 'admin_preregistration_banned_phone_override', 'pre_registered_clients',
        jsonb_build_object(
          'situacao', 'Pre-cadastro de telefone banido criado apos confirmacao explicita do administrador',
          'client_id', v_check ->> 'client_id',
          'client_name', v_check ->> 'client_name',
          'phone_last4', right(v_digits, 4),
          'channel', v_channel));
    end if;
  else
    v_phone := null;
  end if;

  insert into public.pre_registered_clients (
    first_name, phone, contact_channel, created_by, instagram_handle, notes
  ) values (
    v_name, v_phone, v_channel, v_actor,
    nullif(btrim(coalesce(p_instagram_handle, '')), ''),
    nullif(btrim(coalesce(p_notes, '')), '')
  ) returning * into v_row;

  insert into public.notification_events (
    recipient_role, event_type, title, message, summary_short,
    related_entity_type, related_entity_id, notification_code, category, severity, metadata
  ) values (
    'admin',
    'pre_registration_created',
    'Novo pre-cadastro criado',
    'Pre-cadastro de ' || v_row.first_name || ' criado pelo canal ' || lower(v_row.contact_channel)
      || '. Pre-cadastro sera excluido automaticamente apos conversao para conta oficial.',
    'Aguardando migracao para conta oficial',
    'pre_registered_client',
    v_row.id,
    v_row.pre_client_code,
    'general',
    'info',
    jsonb_build_object(
      'situacao', 'Aguardando migracao para conta oficial',
      'status_label', 'Aguardando migracao para conta oficial',
      'pre_client_code', v_row.pre_client_code,
      'notification_code', v_row.pre_client_code,
      'pre_client_id', v_row.id,
      'client_name', v_row.first_name,
      'channel', lower(v_row.contact_channel),
      'contact_channel', lower(v_row.contact_channel),
      'contact', coalesce(v_row.phone, v_row.instagram_handle, ''))
  );

  return jsonb_build_object(
    'created', true,
    'ok', true,
    'id', v_row.id,
    'pre_client_code', v_row.pre_client_code,
    'restriction', v_check,
    'pre_client', to_jsonb(v_row));
exception when unique_violation then
  return jsonb_build_object('created', false, 'ok', false, 'code', 'duplicate_phone',
    'message', 'Ja existe um pre-cadastro pendente com este WhatsApp.');
end;
$function$;

revoke all on function public.admin_create_pre_registered_client_safe(text, text, text, text, text, boolean) from public, anon;
grant execute on function public.admin_create_pre_registered_client_safe(text, text, text, text, text, boolean) to authenticated, service_role;

comment on function public.check_client_login_moderation_status(text) is
  'Login moderado: auto-desbloqueia temporario vencido; bloqueado/banido retorna status respeitoso sem PII (allowed, moderation_status, reason, violated_clause, blocked_until, remaining_days, respectful_message).';
comment on function public.validate_signup_identity_restrictions(text, text, text, text) is
  'Signup: bloqueado vigente (nome/telefone/email/CPF) ou banido (hashes) impede novo cadastro; desbloqueio libera automaticamente.';
comment on function public.admin_check_preregistration_phone_restriction(text) is
  'Admin WhatsApp pre-cadastro: blocked=can_override false; banned=can_override true com warning_prompt; livre=none.';
comment on function public.admin_create_pre_registered_client_safe(text, text, text, text, text, boolean) is
  'Criacao segura de pre-cadastro com trava no servidor e codigo legivel PRE-XXXX.';

notify pgrst, 'reload schema';
