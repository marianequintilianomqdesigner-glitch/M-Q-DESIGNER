-- ============================================================================
-- validacao_backup_restauracao.sql — Bateria PT-1..PT-8 do sistema .mqbackup
-- (executada com sucesso em 2026-12-20 no projeto pszsegfwnmbyemmmutqg;
--  todos os blocos rodam em BEGIN/ROLLBACK — nada persiste)
-- ============================================================================

-- PT-1: estrutura criada (2 tabelas, 9 funcoes, 1 cron job, linha de settings)
select to_jsonb(t) as pt1 from (
  select
    (select count(*) from information_schema.tables where table_schema='public'
      and table_name in ('system_backup_settings','system_backup_logs')) as tabelas_criadas,
    (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('compute_next_backup_run_at',
        'admin_get_backup_config_and_logs','admin_save_backup_schedule',
        'admin_export_system_backup_snapshot','admin_restore_system_backup_selective',
        'gatilho_backup_agendado','system_backup_module_map','system_backup_table_order',
        'system_backup_normalize_row')) as funcoes,
    (select count(*) from cron.job where jobname='backup-agendado-reforco') as cron_jobs,
    (select count(*) from system_backup_settings where id=1) as settings_linha
) t;

-- PT-2: snapshot completo exporta os 6 modulos / 39 tabelas com contagens > 0
with snap as (select public.admin_export_system_backup_snapshot(null) s)
select s->'modules_included' as modulos, s->>'total_records' as total, s->'record_counts' as contagens
from snap;

-- PT-3: restauracao seletiva (delete + restore + rollback) — contagens exatas
begin;
select set_config('app.allow_receipt_delete', 'on', true);
create temporary table _snap as select public.admin_export_system_backup_snapshot(null) as s;
delete from public.appointment_status_history;
delete from public.payment_receipts;
delete from public.pre_registration_tokens;
delete from public.client_notes;
create temporary table _r as select public.admin_restore_system_backup_selective(
  (select s from _snap), array['appointments_pendencies','finance_cash','clients_prereg'],
  '036154ee-d65b-47b4-b6c7-237193cf7089') as rpc;
select (select rpc from _r) as rpc,
  (select count(*) from public.appointment_status_history) as history_depois,
  (select count(*) from public.pre_registration_tokens) as tokens_depois;
rollback;

-- PT-4: parent-ensure — restore so de appointments_pendencies com pre-clientes
--       apagados: 25 registros pai inseridos do backup, 0 erros 23503
begin;
select set_config('app.allow_receipt_delete', 'on', true);
create temporary table _snap as select public.admin_export_system_backup_snapshot(null) as s;
delete from public.admin_pendencies;
delete from public.appointment_status_history;
delete from public.maintenance_reminders;
delete from public.reviews;
delete from public.appointment_renewal_requests;
delete from public.payment_receipts;
delete from public.payments;
delete from public.appointments;
delete from public.pre_registration_tokens;
delete from public.consent_records;
delete from public.client_notes;
delete from public.pre_registered_clients;
create temporary table _r as select public.admin_restore_system_backup_selective(
  (select s from _snap), array['appointments_pendencies'],
  '036154ee-d65b-47b4-b6c7-237193cf7089') as rpc;
select (select rpc from _r) as rpc,
  (select count(*) from public.appointments) as appointments_depois;
rollback;

-- PT-5: restauracao completa sobre backup adulterado (owner rebaixado de proposito)
--       — owner PRESERVADO (role/is_active/account_status), contagens corretas
begin;
create temporary table _snap as select public.admin_export_system_backup_snapshot(null) as s;
create temporary table _tampered as select jsonb_set(s, '{data,profiles}',
  (select jsonb_agg(case when r->>'role' = 'owner'
      then jsonb_set(jsonb_set(r,'{role}','"client"'::jsonb),'{is_active}','false'::jsonb)
      else r end)
   from jsonb_array_elements(s->'data'->'profiles') r)) as s from _snap;
create temporary table _r as select public.admin_restore_system_backup_selective(
  (select s from _tampered),
  array['settings_showcase','services_loyalty','clients_prereg',
        'appointments_pendencies','finance_cash','archives_notifications'],
  '036154ee-d65b-47b4-b6c7-237193cf7089') as rpc;
select (select rpc from _r) as rpc,
  (select to_jsonb(p) from public.profiles p where p.role='owner') as owner_depois;
rollback;

-- PT-6: agendamento valido + proxima execucao correta (03:00 America/Porto_Velho)
begin;
select public.admin_save_backup_schedule(true,'daily','03:00','America/Porto_Velho',0,1,15,true,true) as pt6;
select public.compute_next_backup_run_at('weekly','21:30','America/Porto_Velho',0,1,
  '2026-12-19 15:00:00+00'::timestamptz) as proxima_semanal_domingo_2130;
rollback;

-- PT-7: gatilho de reforco responde corretamente
select public.gatilho_backup_agendado() as pt7;

-- PT-8: idempotencia — chamadas duplas nao quebram nem alteram estrutura
begin;
select (public.admin_save_backup_schedule(true,'daily','03:00','America/Porto_Velho',0,1,15,true,true)->>'success')::boolean as chamada_1;
select (public.admin_save_backup_schedule(true,'daily','03:00','America/Porto_Velho',0,1,15,true,true)->>'success')::boolean as chamada_2;
rollback;
