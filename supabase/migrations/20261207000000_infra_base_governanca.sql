-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Infraestrutura base de governança e auditoria (Supabase Free)
--
-- Projeto: pszsegfwnmbyemmmutqg (us-east-2)
-- Replayável: pode ser executado novamente sem erro (IF NOT EXISTS / OR REPLACE).
-- ============================================================================

-- 1. EXTENSÕES ---------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

-- 2. TABELAS BASE ------------------------------------------------------------
create table if not exists public.business_settings (
  id uuid primary key default gen_random_uuid(),
  studio_name text not null default 'Mariane Quintiliano | Nail Designer',
  phone_whatsapp text,
  cancellation_limit_hours integer not null default 24,
  slot_interval_minutes integer not null default 15,
  morning_start time,
  morning_end time,
  afternoon_start time,
  afternoon_end time,
  night_start time,
  night_end time,
  updated_at timestamptz not null default now()
);

create table if not exists public.terms_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null,
  content text not null,
  is_current boolean not null default false,
  published_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  action text not null,
  resource text not null,
  details jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);

-- 3. HELPERS DE PAPEL (claim/role) -------------------------------------------
-- Lê o papel do usuário no JWT: app_metadata.role (preferencial),
-- user_metadata.role e, por último, o claim nativo "role".
create or replace function public.jwt_role()
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(auth.jwt() -> 'app_metadata' ->> 'role', ''),
    nullif(auth.jwt() -> 'user_metadata' ->> 'role', ''),
    nullif(auth.jwt() ->> 'role', '')
  );
$$;

create or replace function public.is_owner_or_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(public.jwt_role() in ('owner', 'admin'), false);
$$;

-- 4. ROW LEVEL SECURITY ------------------------------------------------------
alter table public.business_settings enable row level security;
alter table public.terms_versions enable row level security;
alter table public.audit_logs enable row level security;

-- 5. POLÍTICAS ---------------------------------------------------------------
drop policy if exists "business_settings_select_public" on public.business_settings;
drop policy if exists "business_settings_insert_owner_admin" on public.business_settings;
drop policy if exists "business_settings_update_owner_admin" on public.business_settings;
drop policy if exists "terms_versions_select_current_public" on public.terms_versions;
drop policy if exists "terms_versions_select_owner_admin" on public.terms_versions;
drop policy if exists "terms_versions_insert_owner_admin" on public.terms_versions;
drop policy if exists "audit_logs_select_owner" on public.audit_logs;
drop policy if exists "audit_logs_insert_system" on public.audit_logs;

-- business_settings: leitura pública; escrita restrita a owner/admin.
create policy "business_settings_select_public"
on public.business_settings for select
to anon, authenticated
using (true);

create policy "business_settings_insert_owner_admin"
on public.business_settings for insert
to authenticated
with check (public.is_owner_or_admin());

create policy "business_settings_update_owner_admin"
on public.business_settings for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

-- terms_versions: público lê apenas a versão vigente; owner/admin veem todas.
create policy "terms_versions_select_current_public"
on public.terms_versions for select
to anon, authenticated
using (is_current = true);

create policy "terms_versions_select_owner_admin"
on public.terms_versions for select
to authenticated
using (public.is_owner_or_admin());

create policy "terms_versions_insert_owner_admin"
on public.terms_versions for insert
to authenticated
with check (public.is_owner_or_admin());

-- audit_logs: escrita apenas pelo sistema (service_role / funções server-side),
-- leitura exclusiva de owner. Não há política de INSERT para anon/authenticated.
create policy "audit_logs_select_owner"
on public.audit_logs for select
to authenticated
using (public.jwt_role() = 'owner');

create policy "audit_logs_insert_system"
on public.audit_logs for insert
to service_role
with check (true);

-- 6. GRANTS ------------------------------------------------------------------
grant select on table public.business_settings to anon, authenticated;
grant insert, update on table public.business_settings to authenticated;

grant select on table public.terms_versions to anon, authenticated;
grant insert on table public.terms_versions to authenticated;

grant select on table public.audit_logs to authenticated;
grant insert on table public.audit_logs to service_role;

-- 7. updated_at AUTOMÁTICO ---------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists business_settings_set_updated_at on public.business_settings;
create trigger business_settings_set_updated_at
before update on public.business_settings
for each row execute function public.set_updated_at();

-- 8. REGISTRO INICIAL (singleton) --------------------------------------------
insert into public.business_settings (
  phone_whatsapp,
  morning_start, morning_end,
  afternoon_start, afternoon_end,
  night_start, night_end
)
select null, time '09:00', time '12:00', time '13:00', time '18:00', time '19:00', time '21:00'
where not exists (select 1 from public.business_settings);
