-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Etapa 1: perfis de usuário, consentimento, convites de admin e segurança
--
-- Projeto: pszsegfwnmbyemmmutqg (us-east-2)
-- Replayável: usa IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS.
-- Depende da migration 20261207000000_infra_base_governanca.sql
--   (public.business_settings, public.terms_versions, public.set_updated_at,
--    public.jwt_role).
--
-- Observação: o editor SQL do painel executa apenas a PRIMEIRA instrução de um
-- script multilinha. Para aplicar manualmente, rode cada bloco `;` separado ou
-- use `supabase db push` / psql com o arquivo completo.
-- ============================================================================

-- 1. TABELAS -----------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'client' check (role in ('client', 'admin', 'owner')),
  full_name text not null,
  cpf text not null unique,
  phone text not null unique,
  email text not null unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete cascade,
  terms_version_id uuid references public.terms_versions (id),
  consent_given boolean not null default true,
  ip_hash text,
  consented_at timestamptz not null default now()
);

create table if not exists public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  cpf text not null,
  email text not null,
  phone text not null,
  token_hash text not null unique,
  invited_by uuid references public.profiles (id),
  expires_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'expired', 'revoked')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

create table if not exists public.admin_login_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete cascade,
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

-- Índices de apoio às consultas de autenticação/segurança.
create index if not exists profiles_role_idx on public.profiles (role);
create index if not exists consent_records_user_id_idx on public.consent_records (user_id);
create index if not exists admin_invitations_email_idx on public.admin_invitations (lower(email));
create index if not exists admin_invitations_status_idx on public.admin_invitations (status);
create index if not exists admin_login_verifications_user_id_idx
  on public.admin_login_verifications (user_id, created_at desc);

-- 2. FUNÇÕES DE SEGURANÇA ----------------------------------------------------

-- Papel do usuário autenticado, lido da fonte de verdade (public.profiles).
-- SECURITY DEFINER para consultar profiles sem recursão de RLS.
create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles p
  where p.id = (select auth.uid())
    and p.is_active
  limit 1;
$$;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_profile_role() = 'owner', false);
$$;

-- Substitui a versão baseada em claims do JWT: agora o papel vem de profiles,
-- o que torna a promoção via seed imediatamente efetiva em todas as políticas.
create or replace function public.is_owner_or_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_profile_role() in ('owner', 'admin'), false);
$$;

-- Cria o perfil automaticamente no cadastro (auth.users -> public.profiles).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_email text;
  v_full_name text;
  v_cpf text;
  v_phone text;
begin
  v_email := coalesce(nullif(btrim(new.email), ''), new.id::text || '@pendente.local');
  v_full_name := coalesce(nullif(btrim(meta ->> 'full_name'), ''), split_part(v_email, '@', 1));
  -- Campos obrigatórios sem preenchimento recebem um marcador único e visível,
  -- que deve ser atualizado no primeiro acesso (evita bloquear o cadastro).
  v_cpf := coalesce(nullif(btrim(meta ->> 'cpf'), ''), 'PENDENTE-' || new.id::text);
  v_phone := coalesce(nullif(btrim(meta ->> 'phone'), ''), 'PENDENTE-' || new.id::text);

  insert into public.profiles (id, role, full_name, cpf, phone, email)
  values (new.id, 'client', v_full_name, v_cpf, v_phone, v_email)
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Impede que o próprio usuário altere id ou role. Só backend (service_role /
-- postgres) pode mudar o papel. Função SEM security definer para que
-- current_user reflita o papel real da sessão.
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'O identificador do perfil não pode ser alterado.'
      using errcode = '42501';
  end if;

  if new.role is distinct from old.role
     and current_user not in ('postgres', 'supabase_admin', 'supabase_auth_admin', 'service_role')
  then
    raise exception 'Somente o backend pode alterar o papel (role) do usuário.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- 3. TRIGGERS ----------------------------------------------------------------

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

drop trigger if exists profiles_protect_privileges on public.profiles;
create trigger profiles_protect_privileges
before update on public.profiles
for each row execute function public.protect_profile_privileges();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

-- 4. ROW LEVEL SECURITY ------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.consent_records enable row level security;
alter table public.admin_invitations enable row level security;
alter table public.admin_login_verifications enable row level security;

-- 5. GRANTS (menor privilégio) ----------------------------------------------
-- Nasce sem acesso para anon. `authenticated` recebe apenas o necessário e,
-- em profiles, o UPDATE é por coluna: role/is_active ficam inalcançáveis.

revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (full_name, phone, email) on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

revoke all on table public.consent_records from anon, authenticated;
grant select, insert on table public.consent_records to authenticated;
grant all on table public.consent_records to service_role;

revoke all on table public.admin_invitations from anon, authenticated;
grant select, insert, update on table public.admin_invitations to authenticated;
grant all on table public.admin_invitations to service_role;

-- Verificações de login por código: exclusivamente backend.
revoke all on table public.admin_login_verifications from anon, authenticated;
grant all on table public.admin_login_verifications to service_role;

revoke execute on function public.current_profile_role() from public, anon;
revoke execute on function public.is_owner() from public, anon;
revoke execute on function public.is_owner_or_admin() from public, anon;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.protect_profile_privileges() from public, anon, authenticated;
grant execute on function public.current_profile_role() to authenticated, service_role;
grant execute on function public.is_owner() to authenticated, service_role;
grant execute on function public.is_owner_or_admin() to authenticated, service_role;

-- 6. POLÍTICAS ---------------------------------------------------------------

-- profiles: cada usuário vê e edita apenas o próprio registro.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
on public.profiles for select
to authenticated
using ((select auth.uid()) = id);

drop policy if exists profiles_select_owner_admin on public.profiles;
create policy profiles_select_owner_admin
on public.profiles for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
on public.profiles for update
to authenticated
using ((select auth.uid()) = id)
with check ((select auth.uid()) = id);

-- consent_records: dono lê e registra o próprio consentimento; staff lê tudo.
drop policy if exists consent_records_select_own on public.consent_records;
create policy consent_records_select_own
on public.consent_records for select
to authenticated
using (user_id = (select auth.uid()));

drop policy if exists consent_records_select_owner_admin on public.consent_records;
create policy consent_records_select_owner_admin
on public.consent_records for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists consent_records_insert_own on public.consent_records;
create policy consent_records_insert_own
on public.consent_records for insert
to authenticated
with check (user_id = (select auth.uid()));

-- admin_invitations: somente owner insere, lê e revoga (UPDATE de status).
drop policy if exists admin_invitations_select_owner on public.admin_invitations;
create policy admin_invitations_select_owner
on public.admin_invitations for select
to authenticated
using (public.is_owner());

drop policy if exists admin_invitations_insert_owner on public.admin_invitations;
create policy admin_invitations_insert_owner
on public.admin_invitations for insert
to authenticated
with check (public.is_owner());

drop policy if exists admin_invitations_update_owner on public.admin_invitations;
create policy admin_invitations_update_owner
on public.admin_invitations for update
to authenticated
using (public.is_owner())
with check (public.is_owner());

-- admin_login_verifications: RLS ativo e SEM políticas para anon/authenticated.
-- Apenas service_role (que ignora RLS) acessa a tabela.

-- 7. ALINHAMENTO DAS POLÍTICAS DA ETAPA 0 ------------------------------------
-- audit_logs ainda lia o papel do claim do JWT. Como agora a fonte de verdade
-- é public.profiles, a leitura de auditoria passa a usar public.is_owner().
drop policy if exists audit_logs_select_owner on public.audit_logs;
create policy audit_logs_select_owner
on public.audit_logs for select
to authenticated
using (public.is_owner());

-- 8. SEED SEGURO -------------------------------------------------------------
-- A promoção da proprietária é feita pelo script separado e idempotente:
--   supabase/seeds/promote_owner.sql
-- (não é executado automaticamente por esta migration)
