-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Gatilho gratuito da fila gmail_push_bot_queue (plano gratuito, sem cron pago)
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Não apaga dados. Não contém segredo no código.
--
-- Como funciona:
--   1. pg_cron roda a cada minuto e chama public.gatilho_gmail_push_bot_fila().
--   2. A função só chama a Vercel quando existe evento em
--      gmail_push_bot_queue com status 'queued', next_attempt_at <= now() e
--      attempts < max_attempts. Fila vazia não gera tráfego.
--   3. pg_net faz POST em {base_url}/api/push/process-queue com o cabeçalho
--      x-gmail-push-bot-cron-secret. A URL e o segredo são lidos do Supabase
--      Vault (gmail_push_bot_base_url e gmail_push_bot_cron_secret).
--   4. A Serverless Function valida o segredo contra
--      GMAIL_PUSH_BOT_CRON_SECRET (variável de ambiente da Vercel) e processa
--      o lote com claim_gmail_push_bot_batch.
--
-- Segredos (rodar uma vez no SQL Editor, nunca versionar):
--   select vault.create_secret('https://m-q-designer.vercel.app',
--                              'gmail_push_bot_base_url');
--   select vault.create_secret('<SEGREDO_LONGO_ALEATORIO>',
--                              'gmail_push_bot_cron_secret');
-- E cadastrar o mesmo segredo na Vercel como GMAIL_PUSH_BOT_CRON_SECRET.
--
-- Extensões usadas: pg_cron e pg_net (disponíveis no plano gratuito).
-- ============================================================================

create schema if not exists extensions;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

-- ---------------------------------------------------------------------------
-- 1. Função do gatilho: uma chamada HTTP assíncrona por vez que há fila
-- ---------------------------------------------------------------------------
create or replace function public.gatilho_gmail_push_bot_fila(
  p_limit integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 20));
  v_due integer := 0;
  v_base_url text;
  v_secret text;
  v_request_id bigint;
begin
  select count(*)
    into v_due
  from public.gmail_push_bot_queue q
  where q.status = 'queued'
    and q.next_attempt_at <= now()
    and q.attempts < q.max_attempts;

  if v_due = 0 then
    return jsonb_build_object(
      'ok', true, 'dispatched', false, 'reason', 'queue_empty'
    );
  end if;

  select s.decrypted_secret
    into v_base_url
  from vault.decrypted_secrets s
  where s.name = 'gmail_push_bot_base_url'
  limit 1;

  select s.decrypted_secret
    into v_secret
  from vault.decrypted_secrets s
  where s.name = 'gmail_push_bot_cron_secret'
  limit 1;

  if coalesce(btrim(v_base_url), '') = ''
     or coalesce(btrim(v_secret), '') = '' then
    return jsonb_build_object(
      'ok', false, 'dispatched', false, 'reason', 'vault_secrets_missing'
    );
  end if;

  select net.http_post(
    url := rtrim(btrim(v_base_url), '/') || '/api/push/process-queue',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-gmail-push-bot-cron-secret', btrim(v_secret)
    ),
    body := jsonb_build_object('limit', v_limit),
    timeout_milliseconds := 55000
  )
  into v_request_id;

  return jsonb_build_object(
    'ok', true,
    'dispatched', true,
    'request_id', v_request_id,
    'pending_due', v_due,
    'limit', v_limit
  );
end;
$function$;

revoke all on function public.gatilho_gmail_push_bot_fila(integer)
  from public, anon, authenticated;
grant execute on function public.gatilho_gmail_push_bot_fila(integer)
  to service_role;

comment on function public.gatilho_gmail_push_bot_fila(integer) is
  'Gatilho gratuito da fila Gmail + Push: chama POST /api/push/process-queue via pg_net quando há evento vencido. URL e segredo ficam no Vault.';

-- ---------------------------------------------------------------------------
-- 2. Agendamento no pg_cron: a cada minuto (replayável)
-- ---------------------------------------------------------------------------
do $schedule$
declare
  v_job_id bigint;
begin
  select j.jobid
    into v_job_id
  from cron.job j
  where j.jobname = 'gmail-push-bot-process-queue'
  limit 1;

  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'gmail-push-bot-process-queue',
    '* * * * *',
    'select public.gatilho_gmail_push_bot_fila(10);'
  );
end;
$schedule$;

-- ---------------------------------------------------------------------------
-- 3. Sem alteração no contrato existente
-- ---------------------------------------------------------------------------
-- gmail_push_bot_queue, gmail_push_bot_logs e as RPCs
-- (enqueue_gmail_push_bot_event, claim_gmail_push_bot_batch,
-- mark_gmail_push_bot_result, admin_get_gmail_push_bot_status,
-- get_eligible_push_targets) continuam com os mesmos nomes e colunas.
