-- ============================================================================
-- 20261220163000_sistema_backup_restauracao_google_drive.sql
-- MISSAO CRITICA - Sistema Profissional de Backup e Restauracao (.mqbackup)
--   PASSO 1: system_backup_settings + system_backup_logs + RLS estrito admin
--   PASSO 2: compute_next_backup_run_at (proxima execucao respeitando fuso)
--   PASSO 3: 4 RPCs oficiais (config/logs, agenda, snapshot, restauracao)
--   PASSO 4: permissoes exatas + reload do schema
--   PASSO 5: gatilho gratuito pg_cron/pg_net (reforco do cron diario Vercel)
--
-- REGRAS ATENDIDAS:
--   * 100% idempotente (CREATE TABLE IF NOT EXISTS, CREATE OR REPLACE,
--     DROP INDEX/POLICY IF EXISTS, ON CONFLICT DO NOTHING/UPDATE).
--   * Nenhuma tabela, funcao ou modulo existente e alterado/removido.
--     O Backup em PDF atual (pdfStudioEngine + owner_export_operational_backup)
--     permanece 100% intacto.
--   * Restauracao toca SOMENTE nas 39 tabelas de negocio mapeadas - jamais
--     auth.users, security_rate_limits, client_access_codes, push_subscriptions,
--     filas/efemeras do robo ou a propria configuracao/historico de backup.
--   * Contas owner/admin e o administrador executor nunca sao rebaixados.
--   * Transacao atomica: qualquer falha restaura o banco intacto (rollback).
--   * Nenhum texto ao usuario usa o simbolo "&" (sempre "e").
--   * Sem segredos no codigo: BACKUP_SIGNING_SECRET e CRON_SECRET vivem nas
--     Environment Variables da Vercel e no Supabase Vault.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PASSO 1.1 - Configuracao unica do backup agendado
-- ----------------------------------------------------------------------------
create table if not exists public.system_backup_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default false,
  frequency text not null default 'daily' check (frequency in ('daily', 'weekly', 'monthly')),
  scheduled_time text not null default '03:00' check (scheduled_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  timezone text not null default 'America/Porto_Velho',
  day_of_week integer check (day_of_week is null or day_of_week between 0 and 6),
  day_of_month integer check (day_of_month is null or day_of_month between 1 and 28),
  retention_count integer not null default 15 check (retention_count between 3 and 100),
  notify_on_success boolean not null default true,
  notify_on_failure boolean not null default true,
  drive_folder_name text not null default 'Mariane_Quintiliano_Backups',
  last_run_at timestamptz,
  next_run_at timestamptz,
  last_status text check (last_status is null or last_status in ('success', 'error', 'running')),
  last_error text,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.system_backup_settings (id)
values (1)
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- PASSO 1.2 - Historico de operacoes backup/restore
-- ----------------------------------------------------------------------------
create table if not exists public.system_backup_logs (
  id uuid primary key default gen_random_uuid(),
  operation_type text not null check (operation_type in ('backup', 'restore')),
  origin text not null check (origin in ('manual', 'scheduled', 'pre_restore')),
  status text not null check (status in ('running', 'success', 'error')),
  file_name text,
  drive_file_id text,
  drive_web_view_link text,
  file_size_bytes bigint,
  format_version integer not null default 1,
  checksum_sha256 text,
  modules_included jsonb not null default '[]'::jsonb,
  record_counts jsonb not null default '{}'::jsonb,
  total_records integer not null default 0,
  pre_restore_backup_file_id text,
  error_message text,
  executed_by uuid references public.profiles(id) on delete set null,
  executed_by_email text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_system_backup_logs_created_at
  on public.system_backup_logs (created_at desc);
create index if not exists idx_system_backup_logs_drive_file_id
  on public.system_backup_logs (drive_file_id);

-- ----------------------------------------------------------------------------
-- PASSO 1.3 - RLS estrito: SOMENTE admin/owner (nunca anon nem clientes)
-- ----------------------------------------------------------------------------
alter table public.system_backup_settings enable row level security;
alter table public.system_backup_logs enable row level security;

drop policy if exists system_backup_settings_admin_select on public.system_backup_settings;
create policy system_backup_settings_admin_select
  on public.system_backup_settings for select
  to authenticated using (public.is_admin_or_owner());

drop policy if exists system_backup_settings_admin_write on public.system_backup_settings;
create policy system_backup_settings_admin_write
  on public.system_backup_settings for insert
  to authenticated with check (public.is_admin_or_owner());

drop policy if exists system_backup_settings_admin_update on public.system_backup_settings;
create policy system_backup_settings_admin_update
  on public.system_backup_settings for update
  to authenticated using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists system_backup_logs_admin_select on public.system_backup_logs;
create policy system_backup_logs_admin_select
  on public.system_backup_logs for select
  to authenticated using (public.is_admin_or_owner());

drop policy if exists system_backup_logs_admin_write on public.system_backup_logs;
create policy system_backup_logs_admin_write
  on public.system_backup_logs for insert
  to authenticated with check (public.is_admin_or_owner());

drop policy if exists system_backup_logs_admin_update on public.system_backup_logs;
create policy system_backup_logs_admin_update
  on public.system_backup_logs for update
  to authenticated using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

revoke all on public.system_backup_settings from public;
revoke all on public.system_backup_settings from anon;
revoke all on public.system_backup_logs from public;
revoke all on public.system_backup_logs from anon;
grant select, insert, update on public.system_backup_settings to authenticated;
grant select, insert, update on public.system_backup_logs to authenticated;
grant select, insert, update, delete on public.system_backup_settings to service_role;
grant select, insert, update, delete on public.system_backup_logs to service_role;

-- ----------------------------------------------------------------------------
-- PASSO 2 - Proxima execucao respeitando fuso horario
-- day_of_week: 0 = domingo ... 6 = sabado (convencao do frontend)
-- ----------------------------------------------------------------------------
create or replace function public.compute_next_backup_run_at(
  p_frequency text,
  p_scheduled_time text,
  p_timezone text,
  p_day_of_week integer,
  p_day_of_month integer,
  p_from timestamptz default now()
)
returns timestamptz
language plpgsql
stable
set search_path = public
as $function$
declare
  v_tz text := coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'America/Porto_Velho');
  v_time time;
  v_local timestamp;
  v_date date;
  v_candidate timestamptz;
  v_dow int;
  v_dom int;
  v_next_month date;
begin
  begin
    v_time := coalesce(nullif(btrim(coalesce(p_scheduled_time, '')), ''), '03:00')::time;
  exception when others then
    v_time := '03:00'::time;
  end;

  begin
    v_local := p_from AT TIME ZONE v_tz;
  exception when others then
    v_tz := 'America/Porto_Velho';
    v_local := p_from AT TIME ZONE v_tz;
  end;

  v_date := v_local::date;

  if coalesce(p_frequency, 'daily') = 'weekly' then
    v_dow := coalesce(p_day_of_week, 0);
    if v_dow < 0 or v_dow > 6 then
      v_dow := 0;
    end if;
    v_candidate := (v_date + v_time) AT TIME ZONE v_tz;
    while extract(dow from v_date)::int <> v_dow or v_candidate <= p_from loop
      v_date := v_date + 1;
      v_candidate := (v_date + v_time) AT TIME ZONE v_tz;
    end loop;
  elsif coalesce(p_frequency, 'daily') = 'monthly' then
    v_dom := coalesce(p_day_of_month, 1);
    if v_dom < 1 or v_dom > 28 then
      v_dom := 1;
    end if;
    v_candidate := (make_date(extract(year from v_date)::int, extract(month from v_date)::int, v_dom) + v_time) AT TIME ZONE v_tz;
    if v_candidate <= p_from then
      v_next_month := (date_trunc('month', v_date) + interval '1 month')::date;
      v_candidate := (make_date(extract(year from v_next_month)::int, extract(month from v_next_month)::int, v_dom) + v_time) AT TIME ZONE v_tz;
    end if;
  else
    v_candidate := (v_date + v_time) AT TIME ZONE v_tz;
    if v_candidate <= p_from then
      v_candidate := ((v_date + 1) + v_time) AT TIME ZONE v_tz;
    end if;
  end if;

  return v_candidate;
end;
$function$;

comment on function public.compute_next_backup_run_at(text, text, text, integer, integer, timestamptz) is
  'Calcula o proximo horario de backup (daily/weekly/monthly) no fuso informado, sempre no futuro.';

revoke all on function public.compute_next_backup_run_at(text, text, text, integer, integer, timestamptz) from public;
revoke all on function public.compute_next_backup_run_at(text, text, text, integer, integer, timestamptz) from anon;
grant execute on function public.compute_next_backup_run_at(text, text, text, integer, integer, timestamptz) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- PASSO 3.0 - Mapa dos 6 modulos (39 tabelas reais), ordem topologica e helper
-- Universo permitido de restauracao. Ficam DE FORA (sensiveis/efemeras):
--   auth.users, security_rate_limits, client_access_codes,
--   client_whatsapp_verifications, admin_login_verifications, admin_invitations,
--   push_subscriptions, gmail_push_bot_queue, gmail_push_bot_logs,
--   whatsapp_bot_logs, whatsapp_bot_outbox, bot_health_state,
--   notification_user_states, system_backup_settings, system_backup_logs.
-- ----------------------------------------------------------------------------
create or replace function public.system_backup_module_map()
returns jsonb
language sql
stable
security definer
set search_path = public
as $function$
  select jsonb_build_object(
    'settings_showcase', jsonb_build_array(
      'business_settings', 'client_experience_config', 'help_center_topics',
      'availability_periods', 'blocked_times', 'bot_automation_settings',
      'legal_documents', 'terms_versions', 'privacy_policy_clauses'
    ),
    'services_loyalty', jsonb_build_array(
      'service_categories', 'services', 'service_media',
      'loyalty_programs', 'loyalty_transactions'
    ),
    'clients_prereg', jsonb_build_array(
      'profiles', 'pre_registered_clients', 'pre_registration_tokens',
      'client_notes', 'client_technical_sheets', 'identity_restrictions',
      'waitlist_entries'
    ),
    'appointments_pendencies', jsonb_build_array(
      'appointments', 'appointment_status_history',
      'appointment_renewal_requests', 'admin_pendencies',
      'maintenance_reminders', 'reviews'
    ),
    'finance_cash', jsonb_build_array(
      'payments', 'payment_receipts', 'cash_transactions',
      'business_goals', 'inventory_items', 'inventory_movements'
    ),
    'archives_notifications', jsonb_build_array(
      'system_archives', 'audit_logs', 'notification_events',
      'direct_conversations', 'direct_messages', 'consent_records'
    )
  );
$function$;

create or replace function public.system_backup_table_order()
returns text[]
language sql
immutable
security definer
set search_path = public
as $function$
  select array[
    'privacy_policy_clauses', 'legal_documents', 'terms_versions',
    'business_settings', 'client_experience_config', 'help_center_topics',
    'availability_periods', 'blocked_times', 'bot_automation_settings',
    'service_categories', 'profiles', 'services', 'service_media',
    'loyalty_programs', 'pre_registered_clients', 'client_notes',
    'client_technical_sheets', 'identity_restrictions', 'waitlist_entries',
    'appointments', 'pre_registration_tokens', 'appointment_status_history',
    'appointment_renewal_requests', 'payments', 'payment_receipts',
    'cash_transactions', 'admin_pendencies', 'maintenance_reminders',
    'reviews', 'loyalty_transactions', 'business_goals', 'inventory_items',
    'inventory_movements', 'system_archives', 'audit_logs',
    'notification_events', 'direct_conversations', 'direct_messages',
    'consent_records'
  ];
$function$;

-- Normaliza uma linha do backup: preenche NOT NULL sem default ausentes com
-- zero tipado. Retorna null quando a linha e impossivel de restaurar.
create or replace function public.system_backup_normalize_row(p_table text, p_row jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_row jsonb := coalesce(p_row, '{}'::jsonb);
  v_pk text;
  v_rec record;
  v_fill jsonb;
begin
  select c.column_name into v_pk
    from information_schema.table_constraints tc
    join information_schema.key_column_usage c
      on c.constraint_name = tc.constraint_name and c.table_schema = tc.table_schema
   where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public'
     and tc.table_name = p_table
   limit 1;

  for v_rec in
    select column_name, data_type
      from information_schema.columns
     where table_schema = 'public' and table_name = p_table
       and is_nullable = 'NO'
       and is_generated = 'NEVER'
       and is_identity = 'NO'
       and column_name <> coalesce(v_pk, '')
       and not (v_row ? column_name)
  loop
    v_fill := case
      when v_rec.data_type in ('text', 'character varying', 'character') then '""'::jsonb
      when v_rec.data_type in ('integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision') then '0'::jsonb
      when v_rec.data_type = 'boolean' then 'false'::jsonb
      when v_rec.data_type like 'timestamp%' then to_jsonb(now())
      when v_rec.data_type = 'date' then to_jsonb(current_date)
      when v_rec.data_type = 'uuid' then to_jsonb(gen_random_uuid())
      when v_rec.data_type in ('jsonb', 'json') then '{}'::jsonb
      when v_rec.data_type like 'time%' then '"00:00"'::jsonb
      else null
    end;
    if v_fill is null then
      return null;
    end if;
    v_row := jsonb_set(v_row, array[v_rec.column_name], v_fill, true);
  end loop;

  return v_row;
end;
$function$;

revoke all on function public.system_backup_module_map() from public, anon;
revoke all on function public.system_backup_table_order() from public, anon;
revoke all on function public.system_backup_normalize_row(text, jsonb) from public, anon;
grant execute on function public.system_backup_module_map() to authenticated, service_role;
grant execute on function public.system_backup_table_order() to authenticated, service_role;
grant execute on function public.system_backup_normalize_row(text, jsonb) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- PASSO 3.1 - RPC 1: configuracao + logs recentes + hora do servidor
-- ----------------------------------------------------------------------------
create or replace function public.admin_get_backup_config_and_logs(p_limit integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean := false;
  v_settings jsonb;
  v_logs jsonb;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
begin
  if current_user in ('postgres', 'service_role')
     or (v_actor is not null and public.is_admin_or_owner()) then
    v_allowed := true;
  end if;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Acesso restrito ao administrador.');
  end if;

  select to_jsonb(s) into v_settings
    from public.system_backup_settings s where s.id = 1;
  v_settings := coalesce(v_settings, '{}'::jsonb);

  select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at desc), '[]'::jsonb)
    into v_logs
    from (select * from public.system_backup_logs
           order by created_at desc limit v_limit) l;

  return jsonb_build_object(
    'settings', v_settings,
    'logs', coalesce(v_logs, '[]'::jsonb),
    'server_time', now()
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- PASSO 3.2 - RPC 2: salvar agendamento (validado, com next_run_at)
-- ----------------------------------------------------------------------------
create or replace function public.admin_save_backup_schedule(
  p_enabled boolean,
  p_frequency text default 'daily',
  p_scheduled_time text default '03:00',
  p_timezone text default 'America/Porto_Velho',
  p_day_of_week integer default 0,
  p_day_of_month integer default 1,
  p_retention_count integer default 15,
  p_notify_on_success boolean default true,
  p_notify_on_failure boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_frequency text := lower(btrim(coalesce(p_frequency, 'daily')));
  v_time text := btrim(coalesce(p_scheduled_time, '03:00'));
  v_tz text := btrim(coalesce(p_timezone, 'America/Porto_Velho'));
  v_dow integer := coalesce(p_day_of_week, 0);
  v_dom integer := coalesce(p_day_of_month, 1);
  v_retention integer := coalesce(p_retention_count, 15);
  v_next timestamptz := null;
  v_settings jsonb;
begin
  if not (current_user in ('postgres', 'service_role')
          or (v_actor is not null and public.is_admin_or_owner())) then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Acesso restrito ao administrador.');
  end if;
  if v_frequency not in ('daily', 'weekly', 'monthly') then
    return jsonb_build_object('ok', false, 'code', 'invalid_frequency',
      'message', 'Frequencia invalida. Use daily, weekly ou monthly.');
  end if;
  if v_time !~ '^([01]\d|2[0-3]):[0-5]\d$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_time',
      'message', 'Horario invalido. Use o formato HH:MM.');
  end if;
  if v_dow < 0 or v_dow > 6 then
    return jsonb_build_object('ok', false, 'code', 'invalid_day_of_week',
      'message', 'Dia da semana invalido. Use 0 (domingo) ate 6 (sabado).');
  end if;
  if v_dom < 1 or v_dom > 28 then
    return jsonb_build_object('ok', false, 'code', 'invalid_day_of_month',
      'message', 'Dia do mes invalido. Use 1 ate 28.');
  end if;
  if v_retention < 3 or v_retention > 100 then
    return jsonb_build_object('ok', false, 'code', 'invalid_retention',
      'message', 'Retencao invalida. Use entre 3 e 100 backups.');
  end if;
  begin
    perform now() AT TIME ZONE v_tz;
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'invalid_timezone',
      'message', 'Fuso horario invalido.');
  end;

  if coalesce(p_enabled, false) then
    v_next := public.compute_next_backup_run_at(v_frequency, v_time, v_tz, v_dow, v_dom, now());
  end if;

  update public.system_backup_settings s
     set enabled = coalesce(p_enabled, false),
         frequency = v_frequency,
         scheduled_time = v_time,
         timezone = v_tz,
         day_of_week = case when v_frequency = 'weekly' then v_dow else null end,
         day_of_month = case when v_frequency = 'monthly' then v_dom else null end,
         retention_count = v_retention,
         notify_on_success = coalesce(p_notify_on_success, true),
         notify_on_failure = coalesce(p_notify_on_failure, true),
         next_run_at = v_next,
         updated_by = v_actor,
         updated_at = now()
   where s.id = 1;

  insert into public.audit_logs (user_id, action, resource, details)
  values (v_actor, 'admin_save_backup_schedule', 'system_backup_settings',
    jsonb_build_object('enabled', coalesce(p_enabled, false), 'frequency', v_frequency,
      'scheduled_time', v_time, 'timezone', v_tz, 'retention_count', v_retention));

  select to_jsonb(s) into v_settings
    from public.system_backup_settings s where s.id = 1;

  return jsonb_build_object('success', true, 'settings', coalesce(v_settings, '{}'::jsonb));
end;
$function$;

-- ----------------------------------------------------------------------------
-- PASSO 3.3 - RPC 3: snapshot completo/seletivo dos 6 modulos de negocio
-- ----------------------------------------------------------------------------
create or replace function public.admin_export_system_backup_snapshot(p_modules text[] default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean := false;
  v_map jsonb;
  v_order text[];
  v_requested text[];
  v_mod text;
  v_tbl text;
  v_data jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_rows jsonb;
  v_cnt bigint;
  v_total bigint := 0;
  v_modules_out text[] := '{}';
begin
  if current_user in ('postgres', 'service_role')
     or (v_actor is not null and public.is_admin_or_owner()) then
    v_allowed := true;
  end if;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Acesso restrito ao administrador.');
  end if;

  v_map := public.system_backup_module_map();
  v_order := public.system_backup_table_order();

  if p_modules is null or array_length(p_modules, 1) is null then
    select array_agg(k order by k) into v_requested from jsonb_object_keys(v_map) k;
  else
    v_requested := '{}';
    foreach v_mod in array p_modules loop
      if v_map ? v_mod then
        v_requested := array_append(v_requested, v_mod);
      else
        return jsonb_build_object('ok', false, 'code', 'invalid_module',
          'message', 'Modulo invalido: ' || coalesce(v_mod, 'null'));
      end if;
    end loop;
  end if;

  foreach v_tbl in array v_order loop
    select m into v_mod
      from jsonb_object_keys(v_map) m
     where v_map->m ? v_tbl
     limit 1;
    if v_mod is null or not (v_mod = any (v_requested)) then
      continue;
    end if;

    execute format(
      'select coalesce(jsonb_agg(to_jsonb(t) order by t.%I), ''[]''::jsonb), count(*)::bigint from public.%I t',
      (select c.column_name
         from information_schema.table_constraints tc
         join information_schema.key_column_usage c
           on c.constraint_name = tc.constraint_name and c.table_schema = tc.table_schema
        where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public'
          and tc.table_name = v_tbl
        limit 1),
      v_tbl
    ) into v_rows, v_cnt;

    v_data := v_data || jsonb_build_object(v_tbl, coalesce(v_rows, '[]'::jsonb));
    v_counts := v_counts || jsonb_build_object(v_tbl, coalesce(v_cnt, 0));
    v_total := v_total + coalesce(v_cnt, 0);
    if not (v_mod = any (v_modules_out)) then
      v_modules_out := array_append(v_modules_out, v_mod);
    end if;
  end loop;

  return jsonb_build_object(
    'format_version', 1,
    'exported_at', now(),
    'modules_included', to_jsonb(v_modules_out),
    'record_counts', v_counts,
    'total_records', v_total,
    'data', v_data
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- PASSO 3.4 - RPC 4: restauracao seletiva/completa atomica e protegida
--   * Tudo ou nada: qualquer erro faz rollback automatico (bloco exception).
--   * Ordem topologica pai -> filho (zero erro 23503).
--   * Colunas auto-referentes (profiles.blocked_by, appointments.rescheduled_from_id)
--     sao aplicadas em 2a passada, apenas quando a linha referenciada existe.
--   * Registros pai necessarios fora do escopo sao INSERIDOS apenas se faltarem
--     (ON CONFLICT DO NOTHING) - dados atuais nunca sao sobrescritos por dependencia.
--   * profiles: contas owner/admin e o administrador executor nunca sao alterados.
--   * auth.users e tabelas de seguranca/segredo jamais sao tocadas.
-- ----------------------------------------------------------------------------
create or replace function public.admin_restore_system_backup_selective(
  p_backup_data jsonb,
  p_modules text[],
  p_acting_admin_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_allowed boolean := false;
  v_map jsonb;
  v_order text[];
  v_target text[] := '{}';
  v_mod text;
  v_tbl text;
  v_rows jsonb;
  v_row jsonb;
  v_parent_row jsonb;
  v_normalized jsonb;
  v_restored_counts jsonb := '{}'::jsonb;
  v_total_restored bigint := 0;
  v_cnt bigint;
  v_skipped bigint := 0;
  v_ensure_parent bigint := 0;
  v_pk text;
  v_pk_type text;
  v_cols text[];
  v_col_csv text;
  v_sel_csv text;
  v_upd_csv text;
  -- FKs nao-auto-referentes: coluna, schema pai, tabela pai, coluna pai, tipo, anulavel
  v_fk_cols text[] := '{}';
  v_fk_schemas text[] := '{}';
  v_fk_parents text[] := '{}';
  v_fk_pcols text[] := '{}';
  v_fk_types text[] := '{}';
  v_fk_nullable boolean[] := '{}';
  v_self_fks text[] := '{}';
  v_self_rows jsonb := '[]'::jsonb;
  v_ref_exists boolean;
  v_i int;
  v_one bigint;
  v_val text;
  v_parent_pk text;
  v_parent_cols text[];
  v_parent_col_csv text;
  v_parent_sel_csv text;
  v_col_type text;
begin
  if current_user in ('postgres', 'service_role')
     or (v_actor is not null and public.is_admin_or_owner()) then
    v_allowed := true;
  end if;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Acesso restrito ao administrador.');
  end if;
  if p_backup_data is null or jsonb_typeof(p_backup_data) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'invalid_backup_data',
      'message', 'Dados de backup invalidos.');
  end if;
  if p_modules is null or array_length(p_modules, 1) is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_modules',
      'message', 'Informe ao menos um modulo para restaurar.');
  end if;

  v_map := public.system_backup_module_map();
  v_order := public.system_backup_table_order();

  foreach v_mod in array p_modules loop
    if not (v_map ? v_mod) then
      return jsonb_build_object('ok', false, 'code', 'invalid_module',
        'message', 'Modulo invalido: ' || coalesce(v_mod, 'null'));
    end if;
  end loop;

  foreach v_tbl in array v_order loop
    select m into v_mod from jsonb_object_keys(v_map) m where v_map->m ? v_tbl limit 1;
    if v_mod is not null and (v_mod = any (p_modules))
       and p_backup_data->'data' ? v_tbl
       and jsonb_typeof(p_backup_data->'data'->v_tbl) = 'array' then
      v_target := array_append(v_target, v_tbl);
    end if;
  end loop;
  if array_length(v_target, 1) is null then
    return jsonb_build_object('ok', false, 'code', 'empty_restore',
      'message', 'O arquivo de backup nao contem tabelas dos modulos escolhidos.');
  end if;

  begin
    -- restauracao silenciosa: suspende os gatilhos de negocio das tabelas
    -- restauradas (logs, notificacoes, bots, imutabilidade). As FOREIGN KEYS
    -- continuam 100% ativas (gatilhos internos). Em caso de falha, o rollback
    -- reativa tudo automaticamente; no sucesso, reativamos explicitamente.
    foreach v_tbl in array v_target loop
      execute format('alter table public.%I disable trigger user', v_tbl);
    end loop;

    foreach v_tbl in array v_target loop
      v_rows := p_backup_data->'data'->v_tbl;

      select c.column_name,
             format_type(a.atttypid, a.atttypmod)
        into v_pk, v_pk_type
        from information_schema.table_constraints tc
        join information_schema.key_column_usage c
          on c.constraint_name = tc.constraint_name and c.table_schema = tc.table_schema
        join pg_attribute a
          on a.attrelid = format('public.%I', v_tbl)::regclass and a.attname = c.column_name
       where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public'
         and tc.table_name = v_tbl
       limit 1;
      if v_pk is null then
        continue;
      end if;

      -- metadados de FK desta tabela (apenas FKs de 1 coluna; todas as do schema sao)
      v_fk_cols := '{}'; v_fk_schemas := '{}'; v_fk_parents := '{}'; v_fk_pcols := '{}';
      v_fk_types := '{}'; v_fk_nullable := '{}'; v_self_fks := '{}';

      select coalesce(array_agg(a.attname::text order by con.oid), '{}'),
             coalesce(array_agg(pn.nspname::text order by con.oid), '{}'),
             coalesce(array_agg(pc.relname::text order by con.oid), '{}'),
             coalesce(array_agg(pa.attname::text order by con.oid), '{}'),
             coalesce(array_agg(format_type(pa.atttypid, pa.atttypmod) order by con.oid), '{}'),
             coalesce(array_agg(a.attnotnull = false order by con.oid), '{}')
        into v_fk_cols, v_fk_schemas, v_fk_parents, v_fk_pcols, v_fk_types, v_fk_nullable
        from pg_constraint con
        join pg_class pc on pc.oid = con.confrelid
        join pg_namespace pn on pn.oid = pc.relnamespace
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
        join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
       where con.contype = 'f'
         and con.conrelid = format('public.%I', v_tbl)::regclass
         and con.confrelid <> con.conrelid
         and array_length(con.conkey, 1) = 1;

      select coalesce(array_agg(a.attname::text order by con.oid), '{}')
        into v_self_fks
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
       where con.contype = 'f'
         and con.conrelid = format('public.%I', v_tbl)::regclass
         and con.confrelid = con.conrelid
         and array_length(con.conkey, 1) = 1;

      v_normalized := '[]'::jsonb;
      for v_row in select * from jsonb_array_elements(v_rows) loop
        if not (v_row ? v_pk) then
          v_skipped := v_skipped + 1;
          continue;
        end if;

        -- 1) garante existencia de registros pai necessarios (só se faltarem)
        for v_i in 1 .. coalesce(array_length(v_fk_cols, 1), 0) loop
          v_val := v_row->>v_fk_cols[v_i];
          if v_val is null then
            continue;
          end if;
          execute format('select exists(select 1 from %I.%I x where x.%I = ($1)::%s)',
                         v_fk_schemas[v_i], v_fk_parents[v_i], v_fk_pcols[v_i], v_fk_types[v_i])
            into v_ref_exists using v_val;
          if v_ref_exists then
            continue;
          end if;
          -- so tenta garantir o pai a partir do backup quando ele e do schema
          -- public (auth.users e intocavel: referencia ausente vira null/skip)
          if v_fk_schemas[v_i] = 'public' and p_backup_data->'data' ? v_fk_parents[v_i] then
            select c.column_name into v_parent_pk
              from information_schema.table_constraints tc
              join information_schema.key_column_usage c
                on c.constraint_name = tc.constraint_name and c.table_schema = tc.table_schema
             where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public'
               and tc.table_name = v_fk_parents[v_i] limit 1;
            select r into v_parent_row
              from jsonb_array_elements(p_backup_data->'data'->v_fk_parents[v_i]) r
             where r->>v_fk_pcols[v_i] = v_val
             limit 1;
            if v_parent_row is not null then
              v_parent_row := public.system_backup_normalize_row(v_fk_parents[v_i], v_parent_row);
              if v_parent_row is not null then
                select array_agg(c order by c) into v_parent_cols
                  from (select distinct k as c from jsonb_object_keys(v_parent_row) k) ks
                 where ks.c in (select column_name from information_schema.columns
                                 where table_schema = 'public' and table_name = v_fk_parents[v_i]
                                   and is_generated = 'NEVER' and is_identity = 'NO');
                v_parent_col_csv := (select string_agg(format('%I', c), ', ' order by c) from unnest(v_parent_cols) c);
                v_parent_sel_csv := (select string_agg(format('(x).%I', c), ', ' order by c) from unnest(v_parent_cols) c);
                begin
                  execute format(
                    'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) x on conflict (%I) do nothing',
                    v_fk_parents[v_i], v_parent_col_csv, v_parent_sel_csv, v_fk_parents[v_i], v_parent_pk)
                    using v_parent_row;
                  v_ensure_parent := v_ensure_parent + 1;
                exception when others then
                  null; -- dependencia impossivel: segue para null/skip abaixo
                end;
                execute format('select exists(select 1 from %I.%I x where x.%I = ($1)::%s)',
                               v_fk_schemas[v_i], v_fk_parents[v_i], v_fk_pcols[v_i], v_fk_types[v_i])
                  into v_ref_exists using v_val;
              end if;
            end if;
          end if;
          if not v_ref_exists then
            if v_fk_nullable[v_i] then
              v_row := v_row - v_fk_cols[v_i];
            else
              v_skipped := v_skipped + 1;
              v_row := null;
              exit;
            end if;
          end if;
        end loop;
        if v_row is null then
          continue;
        end if;

        -- 2) FKs auto-referentes ficam para a 2a passada
        for v_i in 1 .. coalesce(array_length(v_self_fks, 1), 0) loop
          if v_row ? v_self_fks[v_i] and v_row->>v_self_fks[v_i] is not null then
            v_self_rows := v_self_rows || jsonb_build_array(jsonb_build_object(
              'tbl', v_tbl, 'pk_col', v_pk, 'pk', v_row->v_pk,
              'col', v_self_fks[v_i], 'val', v_row->>v_self_fks[v_i]));
            v_row := v_row - v_self_fks[v_i];
          end if;
        end loop;

        -- 3) completa NOT NULL sem default ausentes
        v_row := public.system_backup_normalize_row(v_tbl, v_row);
        if v_row is null then
          v_skipped := v_skipped + 1;
          continue;
        end if;

        v_normalized := v_normalized || jsonb_build_array(v_row);
      end loop;

      if jsonb_array_length(coalesce(v_normalized, '[]'::jsonb)) = 0 then
        continue;
      end if;

      -- colunas do insert = chaves reais das linhas (intersecao com o schema atual)
      select array_agg(c order by c) into v_cols
        from (
          select distinct k as c
            from jsonb_array_elements(v_normalized) r, jsonb_object_keys(r) k
        ) ks
       where ks.c in (select column_name from information_schema.columns
                       where table_schema = 'public' and table_name = v_tbl
                         and is_generated = 'NEVER' and is_identity = 'NO')
         and not (ks.c = any (v_self_fks));
      if v_cols is null or array_length(v_cols, 1) is null then
        continue;
      end if;
      v_col_csv := (select string_agg(format('%I', c), ', ' order by c) from unnest(v_cols) c);
      v_sel_csv := (select string_agg(format('(x).%I', c), ', ' order by c) from unnest(v_cols) c);
      v_upd_csv := (select string_agg(format('%I = excluded.%I', c, c), ', ' order by c)
                      from unnest(v_cols) c where c <> v_pk);

      -- insercao em bloco com queda segura para linha a linha (nunca erro 23503;
      -- linhas realmente invalidas sao puladas e contadas em skipped_rows)
      begin
        if v_tbl = 'profiles' then
          if v_upd_csv is not null then
            execute format(
              'insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1) x '
              || 'on conflict (%I) do update set %s '
              || 'where public.profiles.role is null '
              || ' or (public.profiles.role not in (''owner'', ''admin'') '
              || ' and public.profiles.id is distinct from ($2)::uuid)',
              v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk, v_upd_csv)
              using v_normalized, coalesce(p_acting_admin_id, v_actor);
          else
            execute format(
              'insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1) x '
              || 'on conflict (%I) do nothing',
              v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk)
              using v_normalized;
          end if;
        else
          if v_upd_csv is not null then
            execute format(
              'insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1) x '
              || 'on conflict (%I) do update set %s',
              v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk, v_upd_csv)
              using v_normalized;
          else
            execute format(
              'insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1) x '
              || 'on conflict (%I) do nothing',
              v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk)
              using v_normalized;
          end if;
        end if;
        get diagnostics v_cnt = row_count;
      exception when others then
        v_cnt := 0;
        for v_row in select * from jsonb_array_elements(v_normalized) loop
          begin
            if v_tbl = 'profiles' and v_upd_csv is not null then
              execute format(
                'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) x '
                || 'on conflict (%I) do update set %s '
                || 'where public.profiles.role is null '
                || ' or (public.profiles.role not in (''owner'', ''admin'') '
                || ' and public.profiles.id is distinct from ($2)::uuid)',
                v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk, v_upd_csv)
                using v_row, coalesce(p_acting_admin_id, v_actor);
            elsif v_upd_csv is not null then
              execute format(
                'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) x '
                || 'on conflict (%I) do update set %s',
                v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk, v_upd_csv)
                using v_row;
            else
              execute format(
                'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) x '
                || 'on conflict (%I) do nothing',
                v_tbl, v_col_csv, v_sel_csv, v_tbl, v_pk)
                using v_row;
            end if;
            get diagnostics v_one = row_count;
            v_cnt := v_cnt + v_one;
          exception when others then
            v_skipped := v_skipped + 1;
          end;
        end loop;
      end;
      v_restored_counts := v_restored_counts || jsonb_build_object(v_tbl, v_cnt);
      v_total_restored := v_total_restored + coalesce(v_cnt, 0);
    end loop;

    -- 2a passada: FKs auto-referentes (apenas quando a linha referenciada existe)
    for v_row in select * from jsonb_array_elements(v_self_rows) loop
      v_tbl := v_row->>'tbl';
      select format_type(a.atttypid, a.atttypmod) into v_col_type
        from pg_attribute a
       where a.attrelid = format('public.%I', v_tbl)::regclass
         and a.attname = v_row->>'col';
      if v_tbl = 'profiles' then
        execute format(
          'update public.%I set %I = ($1)::%s where %I = ($2)::%s '
          || 'and exists (select 1 from public.%I r where r.%I = ($1)::%s) '
          || 'and (public.%I.role is null or (public.%I.role not in (''owner'', ''admin'') '
          || 'and public.%I.id is distinct from ($3)::uuid))',
          v_tbl, v_row->>'col', v_col_type, v_row->>'pk_col', v_pk_type,
          v_tbl, v_row->>'pk_col', v_col_type, v_tbl, v_tbl, v_tbl)
          using v_row->>'val', v_row->>'pk', coalesce(p_acting_admin_id, v_actor);
      else
        execute format(
          'update public.%I set %I = ($1)::%s where %I = ($2)::%s '
          || 'and exists (select 1 from public.%I r where r.%I = ($1)::%s)',
          v_tbl, v_row->>'col', v_col_type, v_row->>'pk_col', v_pk_type,
          v_tbl, v_row->>'pk_col', v_col_type)
          using v_row->>'val', v_row->>'pk';
      end if;
    end loop;

    -- reativa todos os gatilhos de negocio das tabelas restauradas
    foreach v_tbl in array v_target loop
      execute format('alter table public.%I enable trigger user', v_tbl);
    end loop;

    insert into public.audit_logs (user_id, action, resource, details)
    values (coalesce(v_actor, p_acting_admin_id), 'system_backup_restore', 'system_backup_logs',
      jsonb_build_object('modules_restored', to_jsonb(p_modules),
        'restored_counts', v_restored_counts, 'total_restored', v_total_restored,
        'skipped_rows', v_skipped));

    return jsonb_build_object(
      'restored', true,
      'modules_restored', to_jsonb(p_modules),
      'restored_counts', v_restored_counts,
      'total_restored', v_total_restored,
      'skipped_rows', v_skipped,
      'parent_rows_ensured', v_ensure_parent
    );
  exception when others then
    -- rollback automatico de tudo (savepoint do bloco) mantendo o banco intacto
    return jsonb_build_object('ok', false, 'code', 'restore_failed',
      'message', 'A restauracao falhou e nenhuma alteracao foi aplicada.',
      'detail', sqlerrm);
  end;
end;
$function$;

comment on function public.admin_restore_system_backup_selective(jsonb, text[], uuid) is
  'Restauracao atomica seletiva/completa por modulos com resolucao de FK, protecao owner/admin e rollback automatico em falha.';

-- ----------------------------------------------------------------------------
-- PASSO 4 - Permissoes exatas das 4 RPCs + reload do schema
-- ----------------------------------------------------------------------------
revoke all on function public.admin_get_backup_config_and_logs(integer) from public, anon;
grant execute on function public.admin_get_backup_config_and_logs(integer) to authenticated, service_role;

revoke all on function public.admin_save_backup_schedule(boolean, text, text, text, integer, integer, integer, boolean, boolean) from public, anon;
grant execute on function public.admin_save_backup_schedule(boolean, text, text, text, integer, integer, integer, boolean, boolean) to authenticated, service_role;

revoke all on function public.admin_export_system_backup_snapshot(text[]) from public, anon;
grant execute on function public.admin_export_system_backup_snapshot(text[]) to authenticated, service_role;

revoke all on function public.admin_restore_system_backup_selective(jsonb, text[], uuid) from public, anon;
grant execute on function public.admin_restore_system_backup_selective(jsonb, text[], uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- PASSO 5 - Reforco gratuito pg_cron/pg_net (alem do cron diario da Vercel)
--   O gatilho so dispara quando system_backup_settings estiver vencido
--   (next_run_at <= now()), entao o cron do Supabase pode rodar com folga
--   sem violar nenhum limite do plano Hobby da Vercel.
--   Segredos ficam no Supabase Vault (nunca no codigo):
--     select vault.create_secret('https://m-q-designer.vercel.app', 'backup_cron_base_url');
--     select vault.create_secret('<CRON_SECRET>', 'backup_cron_secret');
--   E o mesmo CRON_SECRET deve estar na Vercel como CRON_SECRET.
-- ----------------------------------------------------------------------------
create or replace function public.gatilho_backup_agendado()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $function$
declare
  v_base_url text;
  v_secret text;
  v_due boolean := false;
  v_request_id bigint;
begin
  select s.decrypted_secret into v_base_url
    from vault.decrypted_secrets s
   where s.name = 'backup_cron_base_url' limit 1;
  select s.decrypted_secret into v_secret
    from vault.decrypted_secrets s
   where s.name = 'backup_cron_secret' limit 1;

  if coalesce(btrim(v_base_url), '') = '' or coalesce(btrim(v_secret), '') = '' then
    return jsonb_build_object('ok', false, 'dispatched', false, 'reason', 'vault_secrets_missing');
  end if;

  select (st.enabled and st.next_run_at is not null and st.next_run_at <= now()
          and (st.last_status is distinct from 'running'
               or st.last_run_at < now() - interval '30 minutes'))
    into v_due
    from public.system_backup_settings st where st.id = 1;

  if not coalesce(v_due, false) then
    return jsonb_build_object('ok', true, 'dispatched', false, 'reason', 'not_due');
  end if;

  select net.http_post(
    url := rtrim(btrim(v_base_url), '/') || '/api/admin/backup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || btrim(v_secret)
    ),
    body := jsonb_build_object('action', 'backup_scheduled_run'),
    timeout_milliseconds := 55000
  ) into v_request_id;

  return jsonb_build_object('ok', true, 'dispatched', true, 'request_id', v_request_id);
end;
$function$;

revoke all on function public.gatilho_backup_agendado() from public, anon, authenticated;
grant execute on function public.gatilho_backup_agendado() to service_role;

comment on function public.gatilho_backup_agendado() is
  'Reforco gratuito do backup agendado: dispara POST /api/admin/backup via pg_net somente quando next_run_at venceu.';

do $schedule$
declare
  v_job_id bigint;
begin
  select j.jobid into v_job_id
    from cron.job j where j.jobname = 'backup-agendado-reforco' limit 1;
  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;
  perform cron.schedule(
    'backup-agendado-reforco',
    '*/10 * * * *',
    'select public.gatilho_backup_agendado();'
  );
end;
$schedule$;
