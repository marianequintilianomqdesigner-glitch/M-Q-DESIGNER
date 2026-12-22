-- Convites de administradores com RBAC granular (idempotente)
-- Reutiliza a tabela existente public.admin_invitations (sem tabela paralela),
-- adicionando codigo legivel ADM-XXXX, nivel de acesso e permissoes.
-- Etapa 2: colunas em profiles, helpers, 6 RPCs oficiais, boot context
-- estendido e notificacoes admin com campos completos.

-- ============================================================
-- SEÇÃO 1: colunas de permissão em profiles + backfill seguro
-- ============================================================
alter table public.profiles
  add column if not exists admin_access_level text
    check (admin_access_level is null or admin_access_level in ('owner', 'full', 'custom')),
  add column if not exists admin_permissions jsonb not null default '{}'::jsonb;

update public.profiles
   set admin_access_level = 'owner',
       admin_permissions = '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb
 where role = 'owner'
   and (admin_access_level is distinct from 'owner'
        or admin_permissions = '{}'::jsonb);

update public.profiles
   set admin_access_level = 'full',
       admin_permissions = '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb
 where role = 'admin'
   and admin_access_level is null;

-- ============================================================
-- SEÇÃO 2: evolucao idempotente de public.admin_invitations
-- ============================================================
create sequence if not exists public.admin_invite_code_seq start 1001;

alter table public.admin_invitations
  add column if not exists invite_code text,
  add column if not exists access_level text not null default 'custom'
    check (access_level in ('full', 'custom')),
  add column if not exists permissions jsonb not null default '{}'::jsonb,
  add column if not exists accepted_by uuid references public.profiles(id) on delete set null,
  add column if not exists revoked_at timestamptz,
  add column if not exists last_sent_at timestamptz not null default now();

update public.admin_invitations ai
   set invite_code = 'ADM-' || lpad(nextval('public.admin_invite_code_seq')::text, 4, '0'),
       last_sent_at = coalesce(ai.last_sent_at, ai.created_at, now())
 where ai.invite_code is null;

create unique index if not exists idx_admin_invitations_code_unique
  on public.admin_invitations (invite_code) where invite_code is not null;
create index if not exists idx_admin_invitations_email_status
  on public.admin_invitations (lower(email), status);
create index if not exists idx_admin_invitations_token_hash
  on public.admin_invitations (token_hash);
create index if not exists idx_admin_invitations_status_created
  on public.admin_invitations (status, created_at desc);

-- ============================================================
-- SEÇÃO 3: helpers normalize_admin_permissions e admin_has_permission
-- ============================================================
create or replace function public.normalize_admin_permissions(p_access_level text, p_permissions jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $function$
declare
  v_level text := lower(btrim(coalesce(p_access_level, '')));
  v_keys constant text[] := array[
    'dashboard', 'appointments', 'pendencies', 'clients', 'services_showcase',
    'finance_cash', 'loyalty_flow', 'notifications', 'reviews', 'backup', 'settings_team'
  ];
  v_key text;
  v_result jsonb := '{}'::jsonb;
  v_any boolean := false;
begin
  if v_level in ('owner', 'full') then
    foreach v_key in array v_keys loop
      v_result := v_result || jsonb_build_object(v_key, true);
    end loop;
    return v_result;
  end if;

  if v_level <> 'custom' then
    raise exception 'Nível de acesso inválido. Escolha acesso total ou personalizado.' using errcode = '22023';
  end if;

  foreach v_key in array v_keys loop
    if coalesce((coalesce(p_permissions, '{}'::jsonb) ->> v_key) = 'true', false) then
      v_result := v_result || jsonb_build_object(v_key, true);
      v_any := true;
    else
      v_result := v_result || jsonb_build_object(v_key, false);
    end if;
  end loop;

  if not v_any then
    raise exception 'Selecione ao menos um modulo de acesso ou escolha Acesso total.' using errcode = '22023';
  end if;

  return v_result;
end;
$function$;

create or replace function public.admin_has_permission(p_module text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_profile public.profiles%rowtype;
begin
  if auth.uid() is null then
    return false;
  end if;

  select * into v_profile
    from public.profiles p
   where p.id = auth.uid()
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found then
    return false;
  end if;

  if v_profile.role = 'owner' then
    return true;
  end if;

  if v_profile.role <> 'admin' then
    return false;
  end if;

  if coalesce(v_profile.admin_access_level, 'full') = 'full' then
    return true;
  end if;

  if v_profile.admin_access_level = 'custom' then
    return coalesce((v_profile.admin_permissions ->> p_module) = 'true', false);
  end if;

  return false;
end;
$function$;

revoke all on function public.normalize_admin_permissions(text, jsonb) from public, anon;
grant execute on function public.normalize_admin_permissions(text, jsonb) to authenticated, service_role;
revoke all on function public.admin_has_permission(text) from public, anon;
grant execute on function public.admin_has_permission(text) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 4: RPC admin_create_team_invite
-- Cria convite pendente (codigo ADM-XXXX + token seguro com hash),
-- revoga duplicados pendentes do mesmo e-mail e valida a regra
-- estrita SOMENTE por e-mail (nunca por nome ou telefone).
-- ============================================================
create or replace function public.admin_create_team_invite(
  p_actor_id uuid,
  p_invited_name text,
  p_invited_email text,
  p_invited_phone text,
  p_access_level text,
  p_permissions jsonb,
  p_expires_in_hours integer default 48
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_name text := btrim(coalesce(p_invited_name, ''));
  v_email text := lower(btrim(coalesce(p_invited_email, '')));
  v_phone_digits text := regexp_replace(coalesce(p_invited_phone, ''), '\D', '', 'g');
  v_level text := lower(btrim(coalesce(p_access_level, 'custom')));
  v_permissions jsonb;
  v_hours integer := greatest(1, least(coalesce(p_expires_in_hours, 48), 168));
  v_token text;
  v_code_num bigint;
  v_code text;
  v_invite public.admin_invitations%rowtype;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessão administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessão administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_actor
    from public.profiles p
   where p.id = v_actor_id
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode criar convites.' using errcode = '42501';
  end if;

  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);

  if not v_can_team then
    raise exception 'Você não possui permissão para gerenciar a equipe.' using errcode = '42501';
  end if;

  if length(v_name) < 3 then
    raise exception 'Informe o nome completo da pessoa convidada.' using errcode = '22023';
  end if;

  if v_name ~ '[<>\n\r]' then
    raise exception 'Nome inválido. Remova caracteres especiais.' using errcode = '22023';
  end if;

  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Informe um e-mail válido para o convite.' using errcode = '22023';
  end if;

  if v_phone_digits <> '' and length(v_phone_digits) not in (10, 11) then
    raise exception 'Telefone inválido. Use DDD mais número (10 ou 11 dígitos).' using errcode = '22023';
  end if;

  -- Regra estrita somente por e-mail (nunca por nome ou telefone)
  if exists (
    select 1 from public.profiles p
     where lower(btrim(coalesce(p.email, ''))) = v_email
       and p.role = 'client'
  ) or exists (
    select 1 from auth.users u
     where lower(btrim(coalesce(u.email, ''))) = v_email
       and exists (
         select 1 from public.profiles p
          where p.id = u.id and p.role = 'client'
       )
  ) then
    raise exception 'Este e-mail já pertence a uma conta de cliente. Convites administrativos exigem um e-mail que ainda não seja cliente.' using errcode = '23505';
  end if;

  if exists (
    select 1 from public.profiles p
     where lower(btrim(coalesce(p.email, ''))) = v_email
       and p.role in ('admin', 'owner')
       and coalesce(p.is_active, true) = true
       and p.account_status = 'active'
  ) then
    raise exception 'Este e-mail já possui acesso administrativo ativo.' using errcode = '23505';
  end if;

  if v_level = 'custom' then
    v_permissions := public.normalize_admin_permissions('custom', p_permissions);
    if v_actor.role = 'admin' and coalesce(v_actor.admin_access_level, 'full') = 'custom' then
      if exists (
        select 1
          from jsonb_object_keys(v_permissions) as k(key)
         where (v_permissions ->> k.key) = 'true'
           and not coalesce((v_actor.admin_permissions ->> k.key) = 'true', false)
      ) then
        raise exception 'Você não pode conceder módulos que não possui.' using errcode = '42501';
      end if;
    end if;
  elsif v_level = 'full' then
    if v_actor.role <> 'owner' then
      raise exception 'Acesso total é reservado à Proprietária.' using errcode = '42501';
    end if;
    v_permissions := public.normalize_admin_permissions('full', null);
  else
    raise exception 'Nível de acesso inválido. Escolha acesso total ou personalizado.' using errcode = '22023';
  end if;

  -- Revoga convites pendentes anteriores do mesmo e-mail
  update public.admin_invitations ai
     set status = 'revoked',
         revoked_at = now()
   where lower(btrim(coalesce(ai.email, ''))) = v_email
     and ai.status = 'pending';

  v_code_num := nextval('public.admin_invite_code_seq');
  v_code := 'ADM-' || lpad(v_code_num::text, 4, '0');
  v_token := 'mqt_' || encode(gen_random_bytes(32), 'hex');

  insert into public.admin_invitations (
    invite_code, full_name, cpf, email, phone, token_hash,
    access_level, permissions, status, expires_at, invited_by, last_sent_at
  ) values (
    v_code, v_name, 'ADM-' || v_code, v_email,
    case when v_phone_digits <> '' then v_phone_digits
         else '000000' || lpad(v_code_num::text, 4, '0') end,
    encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'),
    v_level, v_permissions, 'pending',
    now() + make_interval(hours => v_hours),
    v_actor_id, now()
  )
  returning * into v_invite;

  return jsonb_build_object(
    'id', v_invite.id,
    'invite_code', v_invite.invite_code,
    'token', v_token,
    'invited_name', v_invite.full_name,
    'invited_email', v_invite.email,
    'invited_phone', case when v_phone_digits <> '' then v_invite.phone else null end,
    'access_level', v_invite.access_level,
    'permissions', v_invite.permissions,
    'status', v_invite.status,
    'expires_at', v_invite.expires_at,
    'created_at', v_invite.created_at,
    'last_sent_at', v_invite.last_sent_at
  );
end;
$function$;

revoke all on function public.admin_create_team_invite(uuid, text, text, text, text, jsonb, integer) from public, anon;
grant execute on function public.admin_create_team_invite(uuid, text, text, text, text, jsonb, integer) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 5: RPC admin_list_team_and_invites_fast
-- ============================================================
create or replace function public.admin_list_team_and_invites_fast(p_actor_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_team jsonb;
  v_invites jsonb;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessão administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessão administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_actor
    from public.profiles p
   where p.id = v_actor_id
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode ver a equipe.' using errcode = '42501';
  end if;

  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);

  if not v_can_team then
    raise exception 'Você não possui permissão para gerenciar a equipe.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
    into v_team
    from (
      select p.id, p.full_name, p.email, p.phone, p.role,
             p.admin_access_level, p.admin_permissions,
             p.is_active, p.account_status, p.created_at
        from public.profiles p
       where p.role in ('owner', 'admin')
    ) t;

  select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc), '[]'::jsonb)
    into v_invites
    from (
      select ai.id, ai.invite_code, ai.full_name as invited_name,
             ai.email as invited_email, ai.phone as invited_phone,
             ai.access_level, ai.permissions, ai.status,
             ai.expires_at, ai.created_at, ai.accepted_at,
             ai.revoked_at, ai.last_sent_at, ai.accepted_by, ai.invited_by
        from public.admin_invitations ai
       order by ai.created_at desc
       limit 200
    ) i;

  return jsonb_build_object('team', v_team, 'invites', v_invites);
end;
$function$;

revoke all on function public.admin_list_team_and_invites_fast(uuid) from public, anon;
grant execute on function public.admin_list_team_and_invites_fast(uuid) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 6: RPC admin_update_invite_or_admin_permissions
-- Proprietária blindada: nenhum admin a edita/bloqueia/revoga.
-- Admin nunca altera a si mesmo nem concede o que não possui.
-- ============================================================
create or replace function public.admin_update_invite_or_admin_permissions(
  p_actor_id uuid,
  p_target_type text,
  p_target_id uuid,
  p_access_level text,
  p_permissions jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_type text := lower(btrim(coalesce(p_target_type, '')));
  v_level text := lower(btrim(coalesce(p_access_level, 'custom')));
  v_permissions jsonb;
  v_target_admin public.profiles%rowtype;
  v_target_invite public.admin_invitations%rowtype;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessão administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessão administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_actor
    from public.profiles p
   where p.id = v_actor_id
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode editar permissões.' using errcode = '42501';
  end if;

  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);

  if not v_can_team then
    raise exception 'Você não possui permissão para gerenciar a equipe.' using errcode = '42501';
  end if;

  if p_target_id is null then
    raise exception 'Informe quem terá as permissões atualizadas.' using errcode = '22023';
  end if;

  -- Autoalteracao e blindagem da Proprietaria vem antes de qualquer
  -- outra checagem de concessao (mensagem especifica e prioritaria).
  if v_type = 'admin' and p_target_id = v_actor_id then
    raise exception 'Você não pode alterar suas próprias permissões.' using errcode = '42501';
  end if;

  if v_level = 'custom' then
    v_permissions := public.normalize_admin_permissions('custom', p_permissions);
    if v_actor.role = 'admin' and coalesce(v_actor.admin_access_level, 'full') = 'custom' then
      if exists (
        select 1
          from jsonb_object_keys(v_permissions) as k(key)
         where (v_permissions ->> k.key) = 'true'
           and not coalesce((v_actor.admin_permissions ->> k.key) = 'true', false)
      ) then
        raise exception 'Você não pode conceder módulos que não possui.' using errcode = '42501';
      end if;
    end if;
  elsif v_level = 'full' then
    if v_actor.role <> 'owner' then
      raise exception 'Acesso total é reservado à Proprietária.' using errcode = '42501';
    end if;
    v_permissions := public.normalize_admin_permissions('full', null);
  else
    raise exception 'Nível de acesso inválido. Escolha acesso total ou personalizado.' using errcode = '22023';
  end if;

  if v_type = 'invite' then
    select * into v_target_invite
      from public.admin_invitations ai
     where ai.id = p_target_id;

    if not found then
      raise exception 'Convite não encontrado.' using errcode = 'P0002';
    end if;

    if v_target_invite.status <> 'pending' then
      raise exception 'Somente convites pendentes podem ter permissões editadas.' using errcode = '22023';
    end if;

    update public.admin_invitations ai
       set access_level = v_level, permissions = v_permissions
     where ai.id = p_target_id
     returning * into v_target_invite;

    return jsonb_build_object(
      'target_type', 'invite',
      'id', v_target_invite.id,
      'invite_code', v_target_invite.invite_code,
      'access_level', v_target_invite.access_level,
      'permissions', v_target_invite.permissions,
      'status', v_target_invite.status
    );
  elsif v_type = 'admin' then
    if p_target_id = v_actor_id then
      raise exception 'Você não pode alterar suas próprias permissões.' using errcode = '42501';
    end if;

    select * into v_target_admin
      from public.profiles p
     where p.id = p_target_id;

    if not found then
      raise exception 'Membro da equipe não encontrado.' using errcode = 'P0002';
    end if;

    if v_target_admin.role = 'owner' then
      raise exception 'A Proprietária não pode ser alterada. O acesso dela é sempre total e blindado.' using errcode = '42501';
    end if;

    if v_target_admin.role <> 'admin' then
      raise exception 'Somente administradoras podem receber permissões de equipe.' using errcode = '42501';
    end if;

    update public.profiles p
       set admin_access_level = v_level,
           admin_permissions = v_permissions,
           updated_at = now()
     where p.id = p_target_id
     returning * into v_target_admin;

    return jsonb_build_object(
      'target_type', 'admin',
      'id', v_target_admin.id,
      'email', v_target_admin.email,
      'admin_access_level', v_target_admin.admin_access_level,
      'admin_permissions', v_target_admin.admin_permissions
    );
  else
    raise exception 'Tipo de alvo inválido. Use invite ou admin.' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.admin_update_invite_or_admin_permissions(uuid, text, uuid, text, jsonb) from public, anon;
grant execute on function public.admin_update_invite_or_admin_permissions(uuid, text, uuid, text, jsonb) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 7: RPC admin_revoke_team_invite
-- ============================================================
create or replace function public.admin_revoke_team_invite(
  p_actor_id uuid,
  p_invite_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_target public.admin_invitations%rowtype;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessão administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessão administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_actor
    from public.profiles p
   where p.id = v_actor_id
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode revogar convites.' using errcode = '42501';
  end if;

  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);

  if not v_can_team then
    raise exception 'Você não possui permissão para gerenciar a equipe.' using errcode = '42501';
  end if;

  select * into v_target
    from public.admin_invitations ai
   where ai.id = p_invite_id;

  if not found then
    raise exception 'Convite não encontrado.' using errcode = 'P0002';
  end if;

  if v_target.status = 'accepted' then
    raise exception 'Este convite já foi aceito e não pode ser revogado.' using errcode = '22023';
  end if;

  if v_target.status = 'revoked' then
    raise exception 'Este convite já está revogado.' using errcode = '22023';
  end if;

  update public.admin_invitations ai
     set status = 'revoked', revoked_at = now()
   where ai.id = p_invite_id
   returning * into v_target;

  return jsonb_build_object(
    'id', v_target.id,
    'invite_code', v_target.invite_code,
    'status', v_target.status,
    'revoked_at', v_target.revoked_at
  );
end;
$function$;

revoke all on function public.admin_revoke_team_invite(uuid, uuid) from public, anon;
grant execute on function public.admin_revoke_team_invite(uuid, uuid) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 8: RPC admin_set_team_member_status (ativa/desativa admin)
-- ============================================================
create or replace function public.admin_set_team_member_status(
  p_actor_id uuid,
  p_member_id uuid,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_target public.profiles%rowtype;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessão administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessão administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_actor
    from public.profiles p
   where p.id = v_actor_id
     and coalesce(p.is_active, true) = true
     and p.account_status = 'active';

  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode ativar ou desativar membros.' using errcode = '42501';
  end if;

  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);

  if not v_can_team then
    raise exception 'Você não possui permissão para gerenciar a equipe.' using errcode = '42501';
  end if;

  if p_member_id is null then
    raise exception 'Informe o membro da equipe.' using errcode = '22023';
  end if;

  if p_member_id = v_actor_id then
    raise exception 'Você não pode desativar a si mesma.' using errcode = '42501';
  end if;

  select * into v_target
    from public.profiles p
   where p.id = p_member_id;

  if not found then
    raise exception 'Membro da equipe não encontrado.' using errcode = 'P0002';
  end if;

  if v_target.role = 'owner' then
    raise exception 'A Proprietária não pode ser desativada. O acesso dela é sempre total e blindado.' using errcode = '42501';
  end if;

  if v_target.role <> 'admin' then
    raise exception 'Somente administradoras podem ser ativadas ou desativadas por aqui.' using errcode = '42501';
  end if;

  update public.profiles p
     set is_active = coalesce(p_active, false),
         account_status = case when coalesce(p_active, false) then 'active' else 'blocked_indefinite' end,
         updated_at = now()
   where p.id = p_member_id
   returning * into v_target;

  return jsonb_build_object(
    'id', v_target.id,
    'email', v_target.email,
    'role', v_target.role,
    'is_active', v_target.is_active,
    'account_status', v_target.account_status,
    'admin_access_level', v_target.admin_access_level,
    'admin_permissions', v_target.admin_permissions
  );
end;
$function$;

revoke all on function public.admin_set_team_member_status(uuid, uuid, boolean) from public, anon;
grant execute on function public.admin_set_team_member_status(uuid, uuid, boolean) to authenticated, service_role;

-- ============================================================
-- SEÇÃO 9: RPC pública public_validate_admin_invite_token
-- Busca por hash SHA-256 do token exato; nunca devolve o hash.
-- Expira preguiçosamente convites pendentes vencidos.
-- ============================================================
create or replace function public.public_validate_admin_invite_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_token text := btrim(coalesce(p_token, ''));
  v_hash text;
  v_invite public.admin_invitations%rowtype;
begin
  if v_token = '' then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;

  v_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select * into v_invite
    from public.admin_invitations ai
   where ai.token_hash = v_hash
   limit 1;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;

  if v_invite.status = 'accepted' then
    return jsonb_build_object('valid', false, 'reason', 'already_accepted');
  end if;

  if v_invite.status = 'revoked' then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;

  if v_invite.status = 'expired' or v_invite.expires_at <= now() then
    if v_invite.status <> 'expired' then
      update public.admin_invitations ai
         set status = 'expired'
       where ai.id = v_invite.id;
    end if;
    return jsonb_build_object(
      'valid', false,
      'reason', 'expired',
      'invite', jsonb_build_object(
        'id', v_invite.id,
        'invite_code', v_invite.invite_code,
        'invited_name', v_invite.full_name,
        'invited_email', v_invite.email,
        'expires_at', v_invite.expires_at
      )
    );
  end if;

  if v_invite.status <> 'pending' then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;

  return jsonb_build_object(
    'valid', true,
    'invite', jsonb_build_object(
      'id', v_invite.id,
      'invite_code', v_invite.invite_code,
      'invited_name', v_invite.full_name,
      'invited_email', v_invite.email,
      'invited_phone', v_invite.phone,
      'access_level', v_invite.access_level,
      'permissions', v_invite.permissions,
      'status', v_invite.status,
      'expires_at', v_invite.expires_at,
      'created_at', v_invite.created_at
    )
  );
end;
$function$;

revoke all on function public.public_validate_admin_invite_token(text) from public;
grant execute on function public.public_validate_admin_invite_token(text) to anon, authenticated, service_role;

-- ============================================================
-- SEÇÃO 10: get_fast_boot_context estendido com RBAC
-- (mesmo formato atual + admin_access_level/admin_permissions
--  no objeto profile; owner sempre total e blindado)
-- ============================================================
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile jsonb := null;
  v_role text;
  v_is_staff boolean := false;
  v_exp jsonb := '{}'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_unread integer := 0;
  v_full_permissions jsonb := '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb;
begin
  if v_actor is not null then
    select jsonb_build_object(
             'id', p.id,
             'role', p.role,
             'full_name', p.full_name,
             'email', p.email,
             'cpf', p.cpf,
             'phone', p.phone,
             'access_code_verified', p.access_code_verified,
             'account_status', p.account_status,
             'is_active', p.is_active,
             'blocked_until', p.blocked_until,
             'blocked_clause_code', p.blocked_clause_code,
             'ios_preferred_channel', p.ios_preferred_channel,
             'admin_access_level', case
               when p.role = 'owner' then 'owner'
               when p.role = 'admin' then coalesce(p.admin_access_level, 'full')
               else null end,
             'admin_permissions', case
               when p.role = 'owner' then v_full_permissions
               when p.role = 'admin' and coalesce(p.admin_access_level, 'full') = 'full' then v_full_permissions
               when p.role = 'admin' then coalesce(p.admin_permissions, '{}'::jsonb)
               else '{}'::jsonb end
           ), p.role
      into v_profile, v_role
      from public.profiles p
     where p.id = v_actor
     limit 1;

    v_is_staff := coalesce(v_role in ('owner','admin'), false);
  end if;

  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);

  if v_actor is not null and v_role is not null then
    select count(*)
      into v_unread
      from public.notification_events n
      left join public.notification_user_states st
        on st.notification_id = n.id and st.user_id = v_actor
     where (case when v_is_staff
                 then (n.recipient_role in ('admin','all') or n.recipient_user_id = v_actor)
                 else (n.recipient_user_id = v_actor or n.recipient_role = 'all')
            end)
       and coalesce(st.is_read, false) = false;
  end if;

  return jsonb_build_object(
    'ok', true,
    'authenticated', (v_actor is not null),
    'role', v_role,
    'is_staff', v_is_staff,
    'profile', v_profile,
    'experience_config', v_exp,
    'contact_links', jsonb_build_object(
      'studio_name', v_contact->>'studio_name',
      'whatsapp_official_link', v_contact->>'whatsapp_official_link',
      'instagram_official_url', v_contact->>'instagram_official_url',
      'phone_whatsapp', v_contact->>'phone_whatsapp'
    ),
    'unread_notifications_count', v_unread,
    'timezone', 'America/Porto_Velho',
    'server_time', now(),
    'server_clock', public.get_server_clock_context()
  );
end;
$function$;

-- ============================================================
-- SEÇÃO 11: admin_list_notifications_fast com campos completos
-- Mesma logica atual + aliases entity_type/entity_id explicitos
-- (related_entity_type/related_entity_id) em todos os itens.
-- ============================================================
create or replace function public.admin_list_notifications_fast(p_limit integer default 40)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare v_result jsonb;
begin
  if not public.is_admin_or_owner() and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  perform public.sync_resolved_notifications_for_user('admin');

  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(item order by item_created desc) from (
      select (to_jsonb(q) || jsonb_build_object(
        'entity_type', q.related_entity_type,
        'entity_id', q.related_entity_id
      )) as item,
      q.created_at as item_created
      from (
        select n.* from public.notification_events n
        where n.recipient_role in ('admin', 'all') or n.recipient_user_id = auth.uid()
        order by n.created_at desc limit greatest(1, least(coalesce(p_limit, 40), 200))
      ) q
    ) s), '[]'::jsonb),
    'unread_count', (select count(*)::integer from public.notification_events n
      where not n.is_read and (n.recipient_role in ('admin', 'all') or n.recipient_user_id = auth.uid()))
  ) into v_result;
  return v_result;
end;
$function$;

notify pgrst, 'reload schema';
