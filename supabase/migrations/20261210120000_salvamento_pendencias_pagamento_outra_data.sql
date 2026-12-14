-- ============================================================================
-- M&Q DESIGNER — Salvamento, pré-cadastro automático, pendências e pagamento
-- em outra data
--
-- Etapas:
--   1. Helper de RLS `is_admin_or_owner()` + correção do salvamento de
--      pré-cadastro (telefone vazio, canal Instagram, RLS e RPC).
--   2. Claim apaga o pré-cadastro depois de migrar tudo para o perfil.
--   3. Pendências automáticas (atendimento sem fechamento + pagamento
--      vencido), adiamento de 24h, pagamento em outra data e liquidação.
--
-- IDEMPOTENTE: pode rodar mais de uma vez no SQL Editor.
--
-- Nomes reais do banco usados aqui (diferentes do pedido em 2 pontos):
--   appointments.pre_registered_client_id  (não `pre_client_id`)
--   pre_registration_tokens.pre_registered_client_id
--   claim_pre_registered_account(p_token_hash, p_new_user_id) — nomes que
--   api/pre-registration/complete.ts já envia.
-- ============================================================================

-- ============================================================================
-- 1. SALVAMENTO GLOBAL
-- ============================================================================

-- 1.1 Helper anti-recursão de RLS -------------------------------------------
create or replace function public.is_admin_or_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role in ('owner', 'admin')
      and coalesce(is_active, true) = true
  );
$$;

revoke execute on function public.is_admin_or_owner() from public, anon;
grant execute on function public.is_admin_or_owner() to authenticated, service_role;

comment on function public.is_admin_or_owner() is
  'Verdadeiro quando auth.uid() é owner ou admin ativo. SECURITY DEFINER para não recursar em profiles.';

-- Todas as políticas existentes chamam is_owner_or_admin(). Ela passa a
-- delegar no helper novo, então o banco inteiro ganha a regra sem reescrever
-- 80 políticas uma por uma.
create or replace function public.is_owner_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin_or_owner();
$$;

revoke execute on function public.is_owner_or_admin() from public, anon;
grant execute on function public.is_owner_or_admin() to authenticated, service_role;

-- 1.2 Colunas pedidas em pre_registered_clients ------------------------------
-- O banco guarda claimed_user_id / claimed_at. As colunas novas são geradas,
-- sem duplicar estado e sem risco de divergir.
alter table public.pre_registered_clients
  add column if not exists converted_profile_id uuid
  generated always as (claimed_user_id) stored;

alter table public.pre_registered_clients
  add column if not exists converted_at timestamptz
  generated always as (claimed_at) stored;

-- 1.3 Normalização de telefone e canal --------------------------------------
create or replace function public.pre_registered_clients_normalize()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.first_name := btrim(regexp_replace(coalesce(new.first_name, ''), '\s+', ' ', 'g'));
  new.contact_channel := lower(btrim(coalesce(new.contact_channel, 'whatsapp')));

  if new.contact_channel = 'instagram' then
    -- Instagram não tem telefone. String vazia virava falha na constraint.
    new.phone := null;
  else
    new.phone := nullif(regexp_replace(coalesce(new.phone, ''), '\D', '', 'g'), '');
  end if;

  return new;
end;
$$;

drop trigger if exists pre_registered_clients_normalize on public.pre_registered_clients;
create trigger pre_registered_clients_normalize
  before insert or update on public.pre_registered_clients
  for each row execute function public.pre_registered_clients_normalize();

-- Alinha os registros antigos com a regra nova (só dígitos / vazio = null).
update public.pre_registered_clients
   set phone = null
 where contact_channel = 'instagram'
   and phone is not null;

update public.pre_registered_clients
   set phone = nullif(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), '')
 where contact_channel = 'whatsapp'
   and phone is not null
   and phone <> regexp_replace(phone, '\D', '', 'g');

update public.pre_registered_clients
   set contact_channel = 'whatsapp'
 where contact_channel is null or btrim(contact_channel) = '';

-- 1.4 Constraint limpa ------------------------------------------------------
alter table public.pre_registered_clients
  drop constraint if exists pre_registered_clients_channel_phone_check;

alter table public.pre_registered_clients
  add constraint pre_registered_clients_channel_phone_check
  check (
    (contact_channel = 'whatsapp'
      and phone is not null
      and length(regexp_replace(phone, '\D', '', 'g')) >= 10)
    or (contact_channel = 'instagram' and phone is null)
  );

-- 1.5 RLS de pre_registered_clients ----------------------------------------
drop policy if exists pre_registered_clients_select_staff on public.pre_registered_clients;
drop policy if exists pre_registered_clients_insert_staff on public.pre_registered_clients;
drop policy if exists pre_registered_clients_update_staff on public.pre_registered_clients;
drop policy if exists pre_registered_clients_delete_staff on public.pre_registered_clients;
drop policy if exists pre_registered_clients_staff_all on public.pre_registered_clients;

create policy pre_registered_clients_staff_all
  on public.pre_registered_clients
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

-- 1.6 RPC de criação avulsa -------------------------------------------------
create or replace function public.admin_create_pre_registered_client(
  p_first_name text,
  p_contact_channel text default 'whatsapp',
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_contact_channel, 'whatsapp')));
  v_name text := btrim(regexp_replace(coalesce(p_first_name, ''), '\s+', ' ', 'g'));
  v_digits text;
  v_phone text;
  v_row public.pre_registered_clients%rowtype;
begin
  if v_actor is not null and not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem criar pré-cadastros.');
  end if;

  if v_channel not in ('whatsapp', 'instagram') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Canal inválido. Use whatsapp ou instagram.');
  end if;

  if v_name = '' or char_length(v_name) > 120 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o primeiro nome da cliente.');
  end if;

  if v_channel = 'whatsapp' then
    v_digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
    if length(v_digits) < 10 or length(v_digits) > 15 then
      return jsonb_build_object('ok', false, 'code', 'invalid_phone',
        'message', 'Informe o WhatsApp com DDD (10 a 15 dígitos).');
    end if;
    v_phone := v_digits;
  else
    v_phone := null;
  end if;

  insert into public.pre_registered_clients (first_name, phone, contact_channel, created_by)
  values (v_name, v_phone, v_channel, v_actor)
  returning * into v_row;

  insert into public.notification_events (recipient_role, event_type, title, message, metadata)
  values ('admin', 'pre_registration_created', 'Pré-cadastro criado',
    format('Pré-cadastro de %s criado pelo canal %s.', v_row.first_name, v_row.contact_channel),
    jsonb_build_object('pre_client_id', v_row.id, 'contact_channel', v_row.contact_channel));

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'first_name', v_row.first_name,
    'phone', v_row.phone,
    'contact_channel', v_row.contact_channel,
    'status', v_row.status,
    'created_by', v_row.created_by,
    'created_at', v_row.created_at,
    'pre_registered_client', to_jsonb(v_row)
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'duplicate_phone',
      'message', 'Já existe um pré-cadastro pendente com este WhatsApp.');
end;
$$;

revoke execute on function public.admin_create_pre_registered_client(text, text, text)
  from public, anon;
grant execute on function public.admin_create_pre_registered_client(text, text, text)
  to authenticated, service_role;

-- 1.7 Políticas que faltavam em tabelas de apoio ----------------------------
-- Triggers já são SECURITY DEFINER, mas estas políticas evitam falha silenciosa
-- em qualquer escrita feita pelo painel com o JWT da cliente logada.
drop policy if exists audit_logs_insert_staff on public.audit_logs;
create policy audit_logs_insert_staff
  on public.audit_logs for insert to authenticated
  with check (public.is_admin_or_owner());

drop policy if exists notification_events_insert_staff on public.notification_events;
create policy notification_events_insert_staff
  on public.notification_events for insert to authenticated
  with check (public.is_admin_or_owner());

drop policy if exists appointment_status_history_insert_staff on public.appointment_status_history;
create policy appointment_status_history_insert_staff
  on public.appointment_status_history for insert to authenticated
  with check (public.is_admin_or_owner());

-- Tabelas operacionais listadas sem nenhuma política recebem FOR ALL.
do $$
declare
  v_tables text[] := array[
    'business_settings', 'terms_versions', 'profiles', 'service_categories',
    'services', 'service_media', 'availability_periods', 'blocked_times',
    'appointments', 'appointment_status_history', 'appointment_renewal_requests',
    'client_notes', 'payments', 'payment_receipts', 'cash_transactions',
    'notification_events', 'notification_user_states', 'push_subscriptions',
    'system_archives', 'audit_logs'
  ];
  v_table text;
begin
  foreach v_table in array v_tables loop
    if to_regclass('public.' || v_table) is null then
      continue;
    end if;
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = v_table
    ) then
      execute format(
        'create policy %I on public.%I for all to authenticated using (public.is_admin_or_owner()) with check (public.is_admin_or_owner())',
        v_table || '_staff_all', v_table
      );
    end if;
  end loop;
end;
$$;

-- 1.8 Permissões ------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select on all tables in schema public to anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- ============================================================================
-- 2. CLAIM APAGA O PRÉ-CADASTRO
-- ============================================================================

-- 2.1 Token sobrevive ao pré-cadastro ---------------------------------------
alter table public.pre_registration_tokens
  alter column pre_registered_client_id drop not null;

alter table public.pre_registration_tokens
  drop constraint if exists pre_registration_tokens_pre_client_id_fkey;

alter table public.pre_registration_tokens
  add constraint pre_registration_tokens_pre_client_id_fkey
  foreign key (pre_registered_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

-- 2.2 Todas as FKs para o pré-cadastro liberam a exclusão -------------------
alter table public.appointments
  drop constraint if exists appointments_pre_client_id_fkey;
alter table public.appointments
  add constraint appointments_pre_client_id_fkey
  foreign key (pre_registered_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

alter table public.appointment_renewal_requests
  drop constraint if exists appointment_renewal_requests_pre_client_id_fkey;
alter table public.appointment_renewal_requests
  add constraint appointment_renewal_requests_pre_client_id_fkey
  foreign key (pre_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

alter table public.payments
  drop constraint if exists payments_pre_client_id_fkey;
alter table public.payments
  add constraint payments_pre_client_id_fkey
  foreign key (pre_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

alter table public.payment_receipts
  drop constraint if exists payment_receipts_pre_client_id_fkey;
alter table public.payment_receipts
  add constraint payment_receipts_pre_client_id_fkey
  foreign key (pre_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

-- 2.3 Claim único: migra, invalida o link e apaga o pré-cadastro ------------
create or replace function public.claim_pre_registered_account(
  p_token_hash text,
  p_new_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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

  select *
  into v_token
  from public.pre_registration_tokens t
  where t.token_hash = p_token_hash
  for update;

  if not found
     or v_token.status <> 'active'
     or v_token.used_at is not null
     or v_token.expires_at < now()
     or v_token.pre_registered_client_id is null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_new_user_id) then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = v_token.pre_registered_client_id
  for update;

  if not found or v_pre.claimed_user_id is not null then
    raise exception 'TOKEN_INVALID_OR_USED' using errcode = 'P0001';
  end if;

  update public.appointments
     set client_id = p_new_user_id,
         pre_registered_client_id = null,
         updated_at = now()
   where pre_registered_client_id = v_pre.id;
  get diagnostics v_appointments = row_count;

  update public.payments
     set client_id = p_new_user_id,
         pre_client_id = null
   where pre_client_id = v_pre.id;
  get diagnostics v_payments = row_count;

  update public.payment_receipts
     set client_id = p_new_user_id,
         pre_client_id = null
   where pre_client_id = v_pre.id;
  get diagnostics v_receipts = row_count;

  update public.appointment_renewal_requests
     set client_id = p_new_user_id,
         pre_client_id = null
   where pre_client_id = v_pre.id;
  get diagnostics v_requests = row_count;

  if to_regclass('public.admin_pendencies') is not null then
    update public.admin_pendencies
       set client_id = p_new_user_id,
           pre_client_id = null,
           updated_at = now()
     where pre_client_id = v_pre.id;
    get diagnostics v_pendencies = row_count;
  end if;

  update public.system_archives
     set owner_user_id = p_new_user_id
   where is_anonymized = false
     and (
       payload->>'pre_registered_client_id' = v_pre.id::text
       or payload->>'pre_client_id' = v_pre.id::text
     );
  get diagnostics v_archives = row_count;

  -- Token usado e desvinculado: o link nunca mais vale.
  update public.pre_registration_tokens
     set status = 'used',
         used_at = now(),
         used_by_user_id = p_new_user_id,
         pre_registered_client_id = null
   where id = v_token.id;

  update public.pre_registration_tokens
     set status = 'revoked',
         pre_registered_client_id = null
   where pre_registered_client_id = v_pre.id
     and id <> v_token.id
     and status = 'active';

  delete from public.pre_registered_clients where id = v_pre.id;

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
$$;

-- Claim só pelo servidor (service_role). O link é do fluxo público.
revoke execute on function public.claim_pre_registered_account(text, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_pre_registered_account(text, uuid)
  to service_role;

-- A função antiga de vínculo continua existindo para chamadas antigas, mas
-- sem poder apagar sozinha o pré-cadastro (o claim é quem faz isso).
create or replace function public.link_pre_registered_to_profile(
  p_pre_client_id uuid,
  p_profile_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
begin
  if p_pre_client_id is null or p_profile_id is null then
    return 0;
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id
    and pc.claimed_user_id is null
  for update;

  if not found then
    return 0;
  end if;

  update public.appointments
     set client_id = p_profile_id,
         pre_registered_client_id = null,
         updated_at = now()
   where pre_registered_client_id = p_pre_client_id;
  get diagnostics v_appointments = row_count;

  update public.payments
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;

  update public.payment_receipts
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;

  update public.appointment_renewal_requests
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;

  update public.pre_registered_clients
     set status = 'converted',
         claimed_user_id = p_profile_id,
         claimed_at = now()
   where id = p_pre_client_id;

  return v_appointments;
end;
$$;

revoke execute on function public.link_pre_registered_to_profile(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_pre_registered_to_profile(uuid, uuid)
  to service_role;

-- ============================================================================
-- 3. PENDÊNCIAS, CAIXA E PAGAMENTO EM OUTRA DATA
-- ============================================================================

-- 3.1 appointments ----------------------------------------------------------
alter table public.appointments
  add column if not exists payment_status text not null default 'unpaid';

alter table public.appointments
  add column if not exists payment_due_date date;

alter table public.appointments
  drop constraint if exists appointments_payment_status_check;

alter table public.appointments
  add constraint appointments_payment_status_check
  check (payment_status in ('unpaid', 'paid', 'partial', 'deferred', 'refunded', 'not_applicable'));

-- 3.2 payments --------------------------------------------------------------
alter table public.payments
  add column if not exists due_date date;

alter table public.payments
  alter column method drop not null;

alter table public.payments
  drop constraint if exists payments_method_check;
alter table public.payments
  add constraint payments_method_check
  check (method is null or method in ('cash', 'pix', 'card'));

alter table public.payments
  drop constraint if exists payments_payment_type_check;
alter table public.payments
  add constraint payments_payment_type_check
  check (payment_type in ('full', 'partial', 'deposit', 'deferred'));

alter table public.payments
  drop constraint if exists payments_pre_client_id_fkey;
alter table public.payments
  add constraint payments_pre_client_id_fkey
  foreign key (pre_client_id)
  references public.pre_registered_clients(id)
  on delete set null;

-- 3.3 admin_pendencies ------------------------------------------------------
create table if not exists public.admin_pendencies (
  id uuid primary key default gen_random_uuid(),
  pendency_type text not null
    check (pendency_type in ('service_closure', 'deferred_payment_due', 'partial_payment_due')),
  appointment_id uuid references public.appointments(id) on delete cascade,
  payment_id uuid references public.payments(id) on delete cascade,
  client_id uuid references public.profiles(id) on delete set null,
  pre_client_id uuid references public.pre_registered_clients(id) on delete set null,
  title text not null,
  description text not null,
  amount_due numeric(10,2) not null default 0.00,
  due_date date,
  status text not null default 'open' check (status in ('open', 'resolved')),
  snoozed_until timestamptz,
  snooze_count integer not null default 0,
  last_snoozed_by uuid references public.profiles(id) on delete set null,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists uq_open_service_pendency
  on public.admin_pendencies (appointment_id)
  where pendency_type = 'service_closure' and status = 'open';

create unique index if not exists uq_open_payment_pendency
  on public.admin_pendencies (payment_id)
  where pendency_type in ('deferred_payment_due', 'partial_payment_due') and status = 'open';

create index if not exists idx_admin_pendencies_status
  on public.admin_pendencies (status, snoozed_until);

alter table public.admin_pendencies enable row level security;

drop policy if exists admin_pendencies_staff_all on public.admin_pendencies;
create policy admin_pendencies_staff_all
  on public.admin_pendencies
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop trigger if exists admin_pendencies_set_updated_at on public.admin_pendencies;
create trigger admin_pendencies_set_updated_at
  before update on public.admin_pendencies
  for each row execute function public.set_updated_at();

-- 3.4 Sincroniza e devolve as pendências -----------------------------------
create or replace function public.sync_and_get_admin_pendencies()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tz text := 'America/Porto_Velho';
  v_due jsonb := '[]'::jsonb;
  v_all jsonb := '[]'::jsonb;
  v_upcoming jsonb := '[]'::jsonb;
  v_due_count integer := 0;
  v_open_count integer := 0;
  v_total numeric := 0;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem ver pendências.');
  end if;

  -- Passo 1: atendimento cujo horário já passou e ninguém fechou.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, client_id, pre_client_id,
    title, description, amount_due, due_date
  )
  select
    'service_closure',
    a.id,
    a.client_id,
    a.pre_registered_client_id,
    'Fechar atendimento — ' || coalesce(nullif(a.service_snapshot_name, ''), a.service_name, 'Serviço'),
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • ' || to_char(a.appointment_date, 'DD/MM/YYYY')
      || ' às ' || to_char(a.start_time, 'HH24:MI'),
    coalesce(a.price_snapshot, a.price, 0),
    a.appointment_date
  from public.appointments a
  left join public.profiles pr on pr.id = a.client_id
  left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
  where a.deleted_at is null
    and a.status in ('confirmed', 'in_progress', 'suspended')
    and ((a.appointment_date + a.end_time) at time zone v_tz) < now()
  on conflict do nothing;

  -- Passo 2: pagamento marcado para outra data que já venceu.
  insert into public.admin_pendencies (
    pendency_type, appointment_id, payment_id, client_id, pre_client_id,
    title, description, amount_due, due_date
  )
  select
    case when pay.payment_type = 'partial' then 'partial_payment_due' else 'deferred_payment_due' end,
    pay.appointment_id,
    pay.id,
    pay.client_id,
    pay.pre_client_id,
    case when pay.payment_type = 'partial'
      then 'Receber saldo restante'
      else 'Receber pagamento em outra data'
    end,
    coalesce(pr.full_name, pc.first_name, 'Cliente')
      || ' • venceu em ' || to_char(pay.due_date, 'DD/MM/YYYY')
      || ' • R$ ' || to_char(coalesce(pay.amount_pending, 0), 'FM999999990D00'),
    coalesce(pay.amount_pending, 0),
    pay.due_date
  from public.payments pay
  left join public.profiles pr on pr.id = pay.client_id
  left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
  where pay.status = 'pending'
    and coalesce(pay.amount_pending, 0) > 0
    and pay.due_date is not null
    and pay.due_date < (now() at time zone v_tz)::date
  on conflict do nothing;

  with base as (
    select
      p.id,
      p.pendency_type,
      p.title,
      p.description,
      p.amount_due,
      p.due_date,
      p.snoozed_until,
      p.snooze_count,
      p.appointment_id,
      p.payment_id,
      coalesce(pr.full_name, pc.first_name, 'Cliente não identificado') as client_name,
      case
        when p.client_id is not null then 'registered'
        when p.pre_client_id is not null then 'pre_registered'
        else 'unknown'
      end as client_type,
      case
        when p.pre_client_id is not null then coalesce(pc.contact_channel, 'whatsapp')
        else 'whatsapp'
      end as contact_channel,
      coalesce(pr.phone, pc.phone) as client_phone,
      coalesce(nullif(a.service_snapshot_name, ''), a.service_name, 'Serviço') as service_name,
      coalesce(sc.name, 'Sem categoria') as service_category,
      coalesce(a.appointment_date, pay.due_date) as appointment_date,
      a.start_time,
      (p.snoozed_until is null or p.snoozed_until <= now()) as is_ready
    from public.admin_pendencies p
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.appointments a on a.id = p.appointment_id
    left join public.services s on s.id = a.service_id
    left join public.service_categories sc on sc.id = s.category_id
    left join public.payments pay on pay.id = p.payment_id
    where p.status = 'open'
  )
  select
    coalesce(count(*) filter (where is_ready), 0),
    coalesce(count(*), 0),
    coalesce(sum(amount_due), 0)
  into v_due_count, v_open_count, v_total
  from base;

  with base as (
    select
      p.id,
      p.pendency_type,
      p.title,
      p.description,
      p.amount_due,
      p.due_date,
      p.snoozed_until,
      p.snooze_count,
      p.appointment_id,
      p.payment_id,
      coalesce(pr.full_name, pc.first_name, 'Cliente não identificado') as client_name,
      case
        when p.client_id is not null then 'registered'
        when p.pre_client_id is not null then 'pre_registered'
        else 'unknown'
      end as client_type,
      case
        when p.pre_client_id is not null then coalesce(pc.contact_channel, 'whatsapp')
        else 'whatsapp'
      end as contact_channel,
      coalesce(pr.phone, pc.phone) as client_phone,
      coalesce(nullif(a.service_snapshot_name, ''), a.service_name, 'Serviço') as service_name,
      coalesce(sc.name, 'Sem categoria') as service_category,
      coalesce(a.appointment_date, pay.due_date) as appointment_date,
      a.start_time,
      (p.snoozed_until is null or p.snoozed_until <= now()) as is_ready
    from public.admin_pendencies p
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.appointments a on a.id = p.appointment_id
    left join public.services s on s.id = a.service_id
    left join public.service_categories sc on sc.id = s.category_id
    left join public.payments pay on pay.id = p.payment_id
    where p.status = 'open'
  )
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'pendency_type', pendency_type,
          'title', title,
          'description', description,
          'amount_due', amount_due,
          'due_date', due_date,
          'snoozed_until', snoozed_until,
          'snooze_count', snooze_count,
          'appointment_id', appointment_id,
          'payment_id', payment_id,
          'client_name', client_name,
          'client_type', client_type,
          'contact_channel', contact_channel,
          'client_phone', client_phone,
          'service_name', service_name,
          'service_category', service_category,
          'appointment_date', appointment_date,
          'start_time', start_time
        ) order by due_date nulls last, id
      ) filter (where is_ready),
      '[]'::jsonb
    ),
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'pendency_type', pendency_type,
          'title', title,
          'description', description,
          'amount_due', amount_due,
          'due_date', due_date,
          'snoozed_until', snoozed_until,
          'snooze_count', snooze_count,
          'appointment_id', appointment_id,
          'payment_id', payment_id,
          'client_name', client_name,
          'client_type', client_type,
          'contact_channel', contact_channel,
          'client_phone', client_phone,
          'service_name', service_name,
          'service_category', service_category,
          'appointment_date', appointment_date,
          'start_time', start_time
        ) order by due_date nulls last, id
      ),
      '[]'::jsonb
    )
  into v_due, v_all
  from base;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'payment_id', pay.id,
        'appointment_id', pay.appointment_id,
        'client_name', coalesce(pr.full_name, pc.first_name, 'Cliente não identificado'),
        'client_type', case when pay.client_id is not null then 'registered' else 'pre_registered' end,
        'contact_channel', case when pay.pre_client_id is not null then coalesce(pc.contact_channel, 'whatsapp') else 'whatsapp' end,
        'client_phone', coalesce(pr.phone, pc.phone),
        'service_name', coalesce(nullif(a.service_snapshot_name, ''), a.service_name, 'Serviço'),
        'amount_pending', pay.amount_pending,
        'due_date', pay.due_date,
        'payment_type', pay.payment_type
      ) order by pay.due_date
    ),
    '[]'::jsonb
  )
  into v_upcoming
  from public.payments pay
  left join public.profiles pr on pr.id = pay.client_id
  left join public.pre_registered_clients pc on pc.id = pay.pre_client_id
  left join public.appointments a on a.id = pay.appointment_id
  where pay.status = 'pending'
    and coalesce(pay.amount_pending, 0) > 0
    and pay.due_date is not null
    and pay.due_date >= (now() at time zone v_tz)::date;

  return jsonb_build_object(
    'ok', true,
    'timezone', v_tz,
    'generated_at', now(),
    'due_alerts', v_due,
    'all_open_pendencies', v_all,
    'upcoming_deferred_payments', v_upcoming,
    'totals', jsonb_build_object(
      'due_alerts_count', v_due_count,
      'total_open_count', v_open_count,
      'total_pending_amount', v_total
    )
  );
end;
$$;

revoke execute on function public.sync_and_get_admin_pendencies() from public, anon;
grant execute on function public.sync_and_get_admin_pendencies() to authenticated, service_role;

-- 3.5 Adiar 24 horas --------------------------------------------------------
create or replace function public.admin_snooze_pendency(
  p_pendency_id uuid,
  p_hours integer default 24
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_until timestamptz;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem adiar pendências.');
  end if;

  update public.admin_pendencies
     set snoozed_until = now() + make_interval(hours => greatest(1, coalesce(p_hours, 24))),
         snooze_count = snooze_count + 1,
         last_snoozed_by = auth.uid(),
         updated_at = now()
   where id = p_pendency_id
     and status = 'open'
  returning snoozed_until into v_until;

  if v_until is null then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Pendência não encontrada ou já resolvida.');
  end if;

  return jsonb_build_object('ok', true, 'id', p_pendency_id, 'snoozed_until', v_until);
end;
$$;

revoke execute on function public.admin_snooze_pendency(uuid, integer) from public, anon;
grant execute on function public.admin_snooze_pendency(uuid, integer) to authenticated, service_role;

-- 3.6 Fechar atendimento (com caixa, pagamento em outra data e recibo) ------
create or replace function public.admin_resolve_service_pendency(
  p_appointment_id uuid,
  p_final_status text,
  p_payment_mode text default 'none',
  p_payment_method text default null,
  p_payment_type text default 'full',
  p_amount_paid numeric default null,
  p_due_date date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_appt public.appointments%rowtype;
  v_price numeric;
  v_paid numeric := 0;
  v_pending numeric := 0;
  v_payment_id uuid;
  v_receipt jsonb;
  v_client_name text;
  v_client_phone text;
  v_channel text := 'whatsapp';
  v_client_type text;
  v_category text;
  v_studio_whatsapp text;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem fechar atendimentos.');
  end if;

  if p_final_status not in ('completed', 'no_show', 'cancelled_by_admin') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Status final inválido. Use completed, no_show ou cancelled_by_admin.');
  end if;

  if p_payment_mode not in ('pay_now', 'pay_later', 'none') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Modo de pagamento inválido. Use pay_now, pay_later ou none.');
  end if;

  select * into v_appt from public.appointments where id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Atendimento não encontrado.');
  end if;

  v_price := coalesce(v_appt.price_snapshot, v_appt.price, 0);
  v_client_type := case when v_appt.pre_registered_client_id is not null then 'pre_registered' else 'registered' end;

  if v_appt.client_id is not null then
    select p.full_name, p.phone into v_client_name, v_client_phone
    from public.profiles p where p.id = v_appt.client_id;
    v_channel := 'whatsapp';
  elsif v_appt.pre_registered_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_client_name, v_client_phone, v_channel
    from public.pre_registered_clients pc where pc.id = v_appt.pre_registered_client_id;
  end if;

  select coalesce(sc.name, 'Sem categoria') into v_category
  from public.services s
  left join public.service_categories sc on sc.id = s.category_id
  where s.id = v_appt.service_id;

  if p_final_status in ('no_show', 'cancelled_by_admin') then
    update public.appointments
       set status = p_final_status,
           payment_status = 'not_applicable',
           cancellation_reason = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), cancellation_reason),
           updated_at = now()
     where id = v_appt.id;
  elsif p_payment_mode = 'pay_now' then
    if p_payment_method not in ('cash', 'pix', 'card') then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a forma de pagamento: cash, pix ou card.');
    end if;

    v_paid := least(v_price, greatest(0, coalesce(p_amount_paid, v_price)));
    v_pending := greatest(0, v_price - v_paid);

    insert into public.payments (
      appointment_id, client_id, pre_client_id, method, payment_type,
      status, amount_paid, amount_pending, notes, due_date
    ) values (
      v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, p_payment_method,
      case when v_pending = 0 then 'full' else 'partial' end,
      case when v_pending = 0 then 'paid' else 'pending' end,
      v_paid, v_pending, p_notes,
      case when v_pending > 0 then p_due_date else null end
    ) returning id into v_payment_id;

    if v_paid > 0 then
      insert into public.cash_transactions (type, category, description, amount, transaction_date, created_by)
      values (
        'income',
        'Atendimento',
        format('%s • %s', coalesce(nullif(v_appt.service_snapshot_name, ''), v_appt.service_name, 'Serviço'), coalesce(v_client_name, 'Cliente')),
        v_paid,
        current_date,
        auth.uid()
      );
    end if;

    v_receipt := public.issue_payment_receipt(v_payment_id);

    update public.appointments
       set status = 'completed',
           payment_status = case when v_pending = 0 then 'paid' else 'partial' end,
           payment_due_date = case when v_pending > 0 then p_due_date else null end,
           updated_at = now()
     where id = v_appt.id;
  elsif p_payment_mode = 'pay_later' then
    if p_due_date is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a data combinada para o pagamento.');
    end if;

    insert into public.payments (
      appointment_id, client_id, pre_client_id, method, payment_type,
      status, amount_paid, amount_pending, notes, due_date
    ) values (
      v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, null, 'deferred',
      'pending', 0, v_price, p_notes, p_due_date
    ) returning id into v_payment_id;

    update public.appointments
       set status = 'completed',
           payment_status = 'deferred',
           payment_due_date = p_due_date,
           updated_at = now()
     where id = v_appt.id;

    if p_due_date < (now() at time zone 'America/Porto_Velho')::date then
      insert into public.admin_pendencies (
        pendency_type, appointment_id, payment_id, client_id, pre_client_id,
        title, description, amount_due, due_date
      ) values (
        'deferred_payment_due', v_appt.id, v_payment_id,
        v_appt.client_id, v_appt.pre_registered_client_id,
        'Receber pagamento em outra data',
        format('%s • venceu em %s', coalesce(v_client_name, 'Cliente'), to_char(p_due_date, 'DD/MM/YYYY')),
        v_price, p_due_date
      )
      on conflict do nothing;
    end if;
  else
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Atendimento concluído exige pay_now ou pay_later.');
  end if;

  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         updated_at = now()
   where appointment_id = v_appt.id
     and pendency_type = 'service_closure'
     and status = 'open';

  select bs.phone_whatsapp into v_studio_whatsapp
  from public.business_settings bs order by bs.updated_at desc limit 1;

  return jsonb_build_object(
    'ok', true,
    'appointment_id', v_appt.id,
    'status', p_final_status,
    'payment_status', case
      when p_final_status = 'completed' and p_payment_mode = 'pay_now'
        then case when v_pending = 0 then 'paid' else 'partial' end
      when p_final_status = 'completed' and p_payment_mode = 'pay_later' then 'deferred'
      else 'not_applicable'
    end,
    'payment_id', v_payment_id,
    'receipt', v_receipt,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_client_name,
    'client_phone', v_client_phone,
    'service_name', coalesce(nullif(v_appt.service_snapshot_name, ''), v_appt.service_name, 'Serviço'),
    'service_category', v_category,
    'appointment_date', v_appt.appointment_date,
    'start_time', v_appt.start_time,
    'amount_paid', v_paid,
    'amount_pending', case when p_payment_mode = 'pay_later' then v_price else v_pending end,
    'due_date', p_due_date,
    'studio_whatsapp', v_studio_whatsapp
  );
end;
$$;

revoke execute on function public.admin_resolve_service_pendency(uuid, text, text, text, text, numeric, date, text) from public, anon;
grant execute on function public.admin_resolve_service_pendency(uuid, text, text, text, text, numeric, date, text) to authenticated, service_role;

-- 3.7 Liquidação do pagamento em outra data ---------------------------------
create or replace function public.admin_settle_deferred_payment(
  p_payment_id uuid,
  p_action text default 'pay',
  p_payment_method text default null,
  p_amount_paid numeric default null,
  p_new_due_date date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments%rowtype;
  v_new_paid numeric;
  v_remaining numeric;
  v_receipt jsonb;
  v_appointment public.appointments%rowtype;
  v_client_name text;
  v_client_phone text;
  v_channel text := 'whatsapp';
  v_client_type text;
  v_studio_whatsapp text;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem liquidar pagamentos.');
  end if;

  if p_action not in ('pay', 'reschedule_date') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Ação inválida. Use pay ou reschedule_date.');
  end if;

  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Pagamento não encontrado.');
  end if;

  if v_payment.appointment_id is not null then
    select * into v_appointment from public.appointments where id = v_payment.appointment_id;
  end if;

  if v_payment.client_id is not null then
    select p.full_name, p.phone into v_client_name, v_client_phone
    from public.profiles p where p.id = v_payment.client_id;
    v_client_type := 'registered';
    v_channel := 'whatsapp';
  elsif v_payment.pre_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_client_name, v_client_phone, v_channel
    from public.pre_registered_clients pc where pc.id = v_payment.pre_client_id;
    v_client_type := 'pre_registered';
  end if;

  if p_action = 'pay' then
    if p_payment_method not in ('cash', 'pix', 'card') then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a forma de pagamento: cash, pix ou card.');
    end if;

    v_new_paid := greatest(0, coalesce(p_amount_paid, v_payment.amount_pending));
    v_remaining := greatest(0, v_payment.amount_pending - v_new_paid);

    update public.payments
       set amount_paid = v_payment.amount_paid + v_new_paid,
           amount_pending = v_remaining,
           status = case when v_remaining = 0 then 'paid' else 'pending' end,
           method = p_payment_method,
           due_date = case when v_remaining = 0 then due_date else coalesce(p_new_due_date, due_date) end,
           notes = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), notes),
           paid_at = now()
     where id = v_payment.id
    returning * into v_payment;

    if v_new_paid > 0 then
      insert into public.cash_transactions (type, category, description, amount, transaction_date, created_by)
      values (
        'income',
        'Atendimento',
        format('Recebimento • %s', coalesce(v_client_name, 'Cliente')),
        v_new_paid,
        current_date,
        auth.uid()
      );
    end if;

    if v_payment.appointment_id is not null then
      update public.appointments
         set payment_status = case when v_remaining = 0 then 'paid' else 'partial' end,
             payment_due_date = case when v_remaining = 0 then null else coalesce(p_new_due_date, v_payment.due_date) end,
             updated_at = now()
       where id = v_payment.appointment_id;
    end if;

    if v_remaining = 0 then
      update public.admin_pendencies
         set status = 'resolved',
             resolved_at = now(),
             resolved_by = auth.uid(),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    else
      update public.admin_pendencies
         set amount_due = v_remaining,
             due_date = coalesce(p_new_due_date, due_date),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    end if;

    v_receipt := public.issue_payment_receipt(v_payment.id);
  else
    if p_new_due_date is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a nova data para o pagamento.');
    end if;

    update public.payments
       set due_date = p_new_due_date,
           notes = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), notes)
     where id = v_payment.id
    returning * into v_payment;

    if v_payment.appointment_id is not null then
      update public.appointments
         set payment_due_date = p_new_due_date,
             updated_at = now()
       where id = v_payment.appointment_id;
    end if;

    if p_new_due_date >= (now() at time zone 'America/Porto_Velho')::date then
      update public.admin_pendencies
         set status = 'resolved',
             resolved_at = now(),
             resolved_by = auth.uid(),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    else
      update public.admin_pendencies
         set due_date = p_new_due_date,
             snoozed_until = null,
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    end if;
  end if;

  select bs.phone_whatsapp into v_studio_whatsapp
  from public.business_settings bs order by bs.updated_at desc limit 1;

  return jsonb_build_object(
    'ok', true,
    'action', p_action,
    'payment_id', v_payment.id,
    'appointment_id', v_payment.appointment_id,
    'status', v_payment.status,
    'payment_type', v_payment.payment_type,
    'method', v_payment.method,
    'amount_paid', v_payment.amount_paid,
    'amount_pending', v_payment.amount_pending,
    'due_date', v_payment.due_date,
    'receipt', v_receipt,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_client_name,
    'client_phone', v_client_phone,
    'service_name', coalesce(nullif(v_appointment.service_snapshot_name, ''), v_appointment.service_name, 'Serviço'),
    'appointment_date', v_appointment.appointment_date,
    'start_time', v_appointment.start_time,
    'studio_whatsapp', v_studio_whatsapp
  );
end;
$$;

revoke execute on function public.admin_settle_deferred_payment(uuid, text, text, numeric, date, text) from public, anon;
grant execute on function public.admin_settle_deferred_payment(uuid, text, text, numeric, date, text) to authenticated, service_role;

-- 3.8 Triggers que escrevem em outras tabelas: permissão garantida ----------
alter function public.log_appointment_status_change() set search_path = public;

-- ============================================================================
-- Fim
-- ============================================================================
