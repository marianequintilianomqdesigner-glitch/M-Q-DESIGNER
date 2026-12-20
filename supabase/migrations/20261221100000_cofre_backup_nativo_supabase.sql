-- ============================================================================
-- COFRE NATIVO DE BACKUPS NO SUPABASE (substitui 100% o Google Drive)
-- MISSAO: remocao total do Google Drive de backup + cofre .mqbackup nativo.
-- 100% idempotente. Backup em PDF permanece intacto (modulo complementar).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. LIMPEZA TOTAL DO HISTORICO E COLUNAS DO GOOGLE DRIVE
-- ----------------------------------------------------------------------------

-- Historico antigo: todo o conteudo de system_backup_logs e da era Google Drive.
delete from public.system_backup_logs;

alter table public.system_backup_logs
  drop column if exists drive_file_id,
  drop column if exists drive_web_view_link,
  drop column if exists pre_restore_backup_file_id;

alter table public.system_backup_settings
  drop column if exists drive_folder_name;

-- Reseta erro/status da era Drive (ultima execucao falhou so por causa do Drive).
update public.system_backup_settings
   set last_error = null,
       last_status = null,
       last_run_at = null,
       updated_at = now()
 where id = 1
   and (coalesce(last_error, '') ilike '%drive%' or coalesce(last_error, '') ilike '%google%' or last_status = 'error');

-- ----------------------------------------------------------------------------
-- 2. TABELA DO COFRE: system_backup_snapshots (arquivo .mqbackup no banco)
-- ----------------------------------------------------------------------------

create table if not exists public.system_backup_snapshots (
  id uuid primary key default gen_random_uuid(),
  file_name text not null unique,
  magic text not null default 'MQ_NAIL_DESIGNER_BACKUP_FILE',
  app_id text not null default 'mariane-quintiliano-nail-designer',
  format_version integer not null default 1,
  origin text not null check (origin in ('manual', 'scheduled', 'pre_restore', 'uploaded')),
  created_by uuid references public.profiles(id) on delete set null,
  created_by_email text,
  modules_included jsonb not null default '[]'::jsonb,
  record_counts jsonb not null default '{}'::jsonb,
  total_records integer not null default 0,
  file_size_bytes bigint not null default 0,
  checksum_sha256 text not null,
  hmac_signature text not null,
  backup_envelope jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_system_backup_snapshots_created_at
  on public.system_backup_snapshots (created_at desc);
create index if not exists idx_system_backup_snapshots_origin
  on public.system_backup_snapshots (origin, created_at desc);

-- ----------------------------------------------------------------------------
-- 3. system_backup_settings: storage_provider nativo + retencao 3..60
-- ----------------------------------------------------------------------------

alter table public.system_backup_settings
  add column if not exists storage_provider text not null default 'supabase';

update public.system_backup_settings
   set storage_provider = 'supabase'
 where id = 1;

-- Ajusta o CHECK de retention_count para o intervalo definitivo (3..60).
do $$
declare
  v_con name;
begin
  for v_con in
    select c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'retention_count'
     where c.conrelid = 'public.system_backup_settings'::regclass
       and c.contype = 'c'
       and a.attnum = any (c.conkey)
  loop
    execute format('alter table public.system_backup_settings drop constraint %I', v_con);
  end loop;
  if not exists (
    select 1 from pg_constraint
     where conname = 'system_backup_settings_retention_count_check'
       and conrelid = 'public.system_backup_settings'::regclass
  ) then
    alter table public.system_backup_settings
      add constraint system_backup_settings_retention_count_check
      check (retention_count between 3 and 60);
  end if;
end $$;

insert into public.system_backup_settings (id, enabled)
values (1, false)
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 4. system_backup_logs: colunas nativas (snapshot_id / pre_restore_snapshot_id)
-- ----------------------------------------------------------------------------

alter table public.system_backup_logs
  add column if not exists snapshot_id uuid references public.system_backup_snapshots(id) on delete set null,
  add column if not exists pre_restore_snapshot_id uuid references public.system_backup_snapshots(id) on delete set null;

-- CHECK de origin inclui 'uploaded' (arquivo .mqbackup enviado pelo admin).
do $$
declare
  v_con name;
begin
  for v_con in
    select c.conname
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'origin'
     where c.conrelid = 'public.system_backup_logs'::regclass
       and c.contype = 'c'
       and a.attnum = any (c.conkey)
  loop
    execute format('alter table public.system_backup_logs drop constraint %I', v_con);
  end loop;
  alter table public.system_backup_logs
    add constraint system_backup_logs_origin_check
    check (origin in ('manual', 'scheduled', 'pre_restore', 'uploaded'));
end $$;

create index if not exists idx_system_backup_logs_created_at
  on public.system_backup_logs (created_at desc);

-- ----------------------------------------------------------------------------
-- 5. RLS ESTRITO NAS 3 TABELAS (somente admin/owner + service_role)
-- ----------------------------------------------------------------------------

alter table public.system_backup_snapshots enable row level security;
alter table public.system_backup_logs enable row level security;
alter table public.system_backup_settings enable row level security;

drop policy if exists system_backup_snapshots_admin_all on public.system_backup_snapshots;
create policy system_backup_snapshots_admin_all on public.system_backup_snapshots
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists system_backup_logs_admin_all on public.system_backup_logs;
create policy system_backup_logs_admin_all on public.system_backup_logs
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists system_backup_settings_admin_all on public.system_backup_settings;
create policy system_backup_settings_admin_all on public.system_backup_settings
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

-- ----------------------------------------------------------------------------
-- 6. compute_next_backup_run_at: MANTIDA como ja validada em producao (PT-6).
--    Nao e alterada por esta migracao (mesma assinatura e semantica).
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- 7. RPC admin_get_backup_config_and_logs (com vault_summary nativo)
-- ----------------------------------------------------------------------------

drop function if exists public.admin_get_backup_config_and_logs(integer);

create or replace function public.admin_get_backup_config_and_logs(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not (current_user in ('postgres', 'service_role')
          or public.is_admin_or_owner()
          or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'settings', (select to_jsonb(s) from public.system_backup_settings s where s.id = 1),
    'logs', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.created_at desc)
        from (select * from public.system_backup_logs order by created_at desc
              limit greatest(1, least(coalesce(p_limit, 20), 200)) l
    ), '[]'::jsonb),
    'vault_summary', jsonb_build_object(
      'total_snapshots', (select count(*)::integer from public.system_backup_snapshots),
      'total_size_bytes', (select coalesce(sum(file_size_bytes), 0) from public.system_backup_snapshots),
      'storage_provider', 'supabase'
    ),
    'server_time', now()
  ) into v_result;

  return v_result;
end $$;

revoke all on function public.admin_get_backup_config_and_logs(integer) from public, anon;
grant execute on function public.admin_get_backup_config_and_logs(integer) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. RPC admin_save_backup_schedule (validacao 3..60 + storage_provider)
-- ----------------------------------------------------------------------------

drop function if exists public.admin_save_backup_schedule(boolean, text, text, text, integer, integer, integer, boolean, boolean);

create or replace function public.admin_save_backup_schedule(
  p_enabled boolean,
  p_frequency text,
  p_scheduled_time text,
  p_timezone text,
  p_day_of_week integer,
  p_day_of_month integer,
  p_retention_count integer,
  p_notify_on_success boolean,
  p_notify_on_failure boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_row public.system_backup_settings%rowtype;
begin
  if not (current_user in ('postgres', 'service_role')
          or (v_actor is not null and public.is_admin_or_owner())
          or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if coalesce(p_frequency, '') not in ('daily', 'weekly', 'monthly') then
    raise exception 'invalid_frequency';
  end if;
  if coalesce(p_scheduled_time, '') !~ '^([01]\d|2[0-3]):[0-5]\d$' then
    raise exception 'invalid_time';
  end if;
  if p_day_of_week is not null and (p_day_of_week < 0 or p_day_of_week > 6) then
    raise exception 'invalid_day_of_week';
  end if;
  if p_day_of_month is not null and (p_day_of_month < 1 or p_day_of_month > 28) then
    raise exception 'invalid_day_of_month';
  end if;
  if coalesce(p_retention_count, 0) < 3 or coalesce(p_retention_count, 0) > 60 then
    raise exception 'invalid_retention';
  end if;

  insert into public.system_backup_settings as s (
    id, enabled, frequency, scheduled_time, timezone, day_of_week, day_of_month,
    retention_count, notify_on_success, notify_on_failure, storage_provider,
    next_run_at, updated_by, updated_at
  ) values (
    1, coalesce(p_enabled, false), p_frequency, p_scheduled_time,
    coalesce(nullif(btrim(p_timezone), ''), 'America/Porto_Velho'),
    p_day_of_week, p_day_of_month, p_retention_count,
    coalesce(p_notify_on_success, true), coalesce(p_notify_on_failure, true),
    'supabase',
    public.compute_next_backup_run_at(p_frequency, p_scheduled_time,
      coalesce(nullif(btrim(p_timezone), ''), 'America/Porto_Velho'),
      p_day_of_week, p_day_of_month, now()),
    v_actor, now()
  )
  on conflict (id) do update set
    enabled = excluded.enabled,
    frequency = excluded.frequency,
    scheduled_time = excluded.scheduled_time,
    timezone = excluded.timezone,
    day_of_week = excluded.day_of_week,
    day_of_month = excluded.day_of_month,
    retention_count = excluded.retention_count,
    notify_on_success = excluded.notify_on_success,
    notify_on_failure = excluded.notify_on_failure,
    storage_provider = 'supabase',
    next_run_at = public.compute_next_backup_run_at(
      excluded.frequency, excluded.scheduled_time, excluded.timezone,
      excluded.day_of_week, excluded.day_of_month, now()),
    updated_by = excluded.updated_by,
    updated_at = now()
  returning * into v_row;

  return jsonb_build_object('ok', true, 'settings', to_jsonb(v_row));
end $$;

revoke all on function public.admin_save_backup_schedule(boolean, text, text, text, integer, integer, integer, boolean, boolean) from public, anon;
grant execute on function public.admin_save_backup_schedule(boolean, text, text, text, integer, integer, integer, boolean, boolean) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 9. RPC admin_list_supabase_backups (listagem leve do cofre)
-- ----------------------------------------------------------------------------

create or replace function public.admin_list_supabase_backups(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_items jsonb;
  v_total integer;
begin
  if not (current_user in ('postgres', 'service_role')
          or public.is_admin_or_owner()
          or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  select count(*)::integer into v_total from public.system_backup_snapshots;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'file_name', b.file_name,
    'origin', b.origin,
    'format_version', b.format_version,
    'modules_included', b.modules_included,
    'record_counts', b.record_counts,
    'total_records', b.total_records,
    'file_size_bytes', b.file_size_bytes,
    'checksum_sha256', b.checksum_sha256,
    'created_by_email', b.created_by_email,
    'created_at', b.created_at,
    'recognized', true
  ) order by b.created_at desc), '[]'::jsonb)
  into v_items
  from (select * from public.system_backup_snapshots order by created_at desc
        limit greatest(1, least(coalesce(p_limit, 50), 200))) b;

  return jsonb_build_object('items', v_items, 'total', v_total);
end $$;

revoke all on function public.admin_list_supabase_backups(integer) from public, anon;
grant execute on function public.admin_list_supabase_backups(integer) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 10. RPC admin_delete_supabase_backup (exclusao manual com auditoria)
-- ----------------------------------------------------------------------------

create or replace function public.admin_delete_supabase_backup(p_snapshot_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_name text;
begin
  if not (current_user in ('postgres', 'service_role')
          or (v_actor is not null and public.is_admin_or_owner())
          or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  if p_snapshot_id is null then
    return jsonb_build_object('ok', false, 'error', 'snapshot_id obrigatorio.');
  end if;

  select file_name into v_name from public.system_backup_snapshots where id = p_snapshot_id;
  if v_name is null then
    return jsonb_build_object('ok', false, 'error', 'Snapshot nao encontrado.');
  end if;

  delete from public.system_backup_snapshots where id = p_snapshot_id;

  begin
    insert into public.audit_logs (user_id, action, resource, details)
    values (v_actor, 'backup_delete_snapshot', 'system_backup_snapshots',
            jsonb_build_object('snapshot_id', p_snapshot_id, 'file_name', v_name));
  exception when others then
    null;
  end;

  return jsonb_build_object('ok', true, 'deleted', true, 'file_name', v_name);
end $$;

revoke all on function public.admin_delete_supabase_backup(uuid) from public, anon;
grant execute on function public.admin_delete_supabase_backup(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 11. Garantias finais: export/restauracao continuam oficiais (nao alterados)
--    admin_export_system_backup_snapshot(text[]) e
--    admin_restore_system_backup_selective(jsonb, text[], uuid) permanecem
--    exatamente como validados nos testes PT-2..PT-5 (39 tabelas / 6 modulos,
--    ordem topologica, protecao owner/admin, rollback atomico).
-- ----------------------------------------------------------------------------
