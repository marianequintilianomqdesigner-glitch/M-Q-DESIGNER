-- ============================================================================
-- M&Q DESIGNER — Verificação rápida do gatilho gratuito da fila Gmail + Push
-- Migração: 20261215120000_gatilho_gratuito_fila_gmail_push_bot.sql
-- Rodar no SQL Editor do Supabase (somente leitura).
-- ============================================================================

-- 1. Extensões instaladas (esperado: pg_cron em pg_catalog e pg_net em extensions)
select e.extname, n.nspname as schema
from pg_extension e
join pg_namespace n on n.oid = e.extnamespace
where e.extname in ('pg_cron', 'pg_net')
order by e.extname;

-- 2. Job agendado (esperado: active = true, schedule = '* * * * *')
select jobid, jobname, schedule, command, active
from cron.job
where jobname = 'gmail-push-bot-process-queue';

-- 3. Últimas execuções do job
select d.runid, d.status, d.return_message, d.start_time, d.end_time
from cron.job_run_details d
join cron.job j on j.jobid = d.jobid
where j.jobname = 'gmail-push-bot-process-queue'
order by d.start_time desc
limit 10;

-- 4. Últimos envios HTTP do pg_net (esperado: status_code 200 em dias com fila)
select id, status_code, timed_out, error_msg,
       left(content, 300) as resposta, created
from net._http_response
order by created desc
limit 10;

-- 5. Segredos cadastrados no Vault (somente nomes; valores nunca aparecem)
select name, created_at, updated_at
from vault.secrets
where name in ('gmail_push_bot_base_url', 'gmail_push_bot_cron_secret')
order by name;

-- 6. RPC do gatilho: security definer e grants (esperado: anon/authenticated = false)
select p.proname,
       p.prosecdef as security_definer,
       p.proconfig as configuracoes,
       has_function_privilege('anon', p.oid, 'execute') as anon_executa,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executa,
       has_function_privilege('service_role', p.oid, 'execute') as service_role_executa
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'gatilho_gmail_push_bot_fila';

-- 7. Fila por status
select status, count(*) as eventos
from public.gmail_push_bot_queue
group by status
order by status;
