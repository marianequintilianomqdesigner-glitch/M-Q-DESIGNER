-- ============================================================================
-- M&Q DESIGNER — Verificação rápida da migração 20261214200000
-- Rodar no SQL Editor do Supabase (somente leitura).
-- ============================================================================

-- 1. Colunas do contrato
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'push_subscriptions' and column_name = 'audience_role')
    or (table_name = 'profiles' and column_name in ('ios_preferred_channel', 'ios_channel_chosen_at'))
    or table_name in ('gmail_push_bot_queue', 'gmail_push_bot_logs')
  )
order by table_name, ordinal_position;

-- 2. Índices
select tablename, indexname
from pg_indexes
where schemaname = 'public'
  and (
    indexname in (
      'push_subscriptions_user_audience_idx',
      'push_subscriptions_audience_idx',
      'gmail_push_bot_queue_pending_idx',
      'gmail_push_bot_queue_recipient_idx',
      'gmail_push_bot_logs_created_idx',
      'gmail_push_bot_logs_queue_idx'
    )
  )
order by indexname;

-- 3. RPCs: security definer, search_path e grants
select p.proname,
       pg_get_function_identity_arguments(p.oid) as argumentos,
       p.prosecdef as security_definer,
       p.proconfig as configuracoes,
       p.provolatile as volatilidade
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'upsert_push_subscription',
    'get_eligible_push_targets',
    'set_my_ios_channel_preference',
    'enqueue_gmail_push_bot_event',
    'claim_gmail_push_bot_batch',
    'mark_gmail_push_bot_result',
    'admin_get_gmail_push_bot_status'
  )
order by p.proname;

-- 4. Grants efetivos (esperado: anon = false em tudo; authenticated só nas RPCs de app)
select f.proname,
       has_function_privilege('anon', f.oid, 'execute') as anon_executa,
       has_function_privilege('authenticated', f.oid, 'execute') as authenticated_executa,
       has_function_privilege('service_role', f.oid, 'execute') as service_role_executa
from pg_proc f
join pg_namespace n on n.oid = f.pronamespace
where n.nspname = 'public'
  and f.proname in (
    'upsert_push_subscription',
    'get_eligible_push_targets',
    'set_my_ios_channel_preference',
    'enqueue_gmail_push_bot_event',
    'claim_gmail_push_bot_batch',
    'mark_gmail_push_bot_result',
    'admin_get_gmail_push_bot_status'
  )
order by f.proname;

-- 5. RLS e políticas das tabelas do robô
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('gmail_push_bot_queue', 'gmail_push_bot_logs');

select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in ('gmail_push_bot_queue', 'gmail_push_bot_logs')
order by tablename, policyname;

-- 6. Isolamento por perfil: contagem por audience_role
select audience_role, is_enabled, count(*) as inscricoes
from public.push_subscriptions
group by audience_role, is_enabled
order by audience_role, is_enabled;

-- 7. Pré-cadastro intacto (WhatsApp e Instagram)
select contact_channel, status, count(*) as registros
from public.pre_registered_clients
group by contact_channel, status
order by contact_channel, status;

select status, count(*) as tokens,
       count(encrypted_token) as tokens_com_link_criptografado
from public.pre_registration_tokens
group by status
order by status;

-- 8. Fila do robô no estado inicial
select status, count(*) as eventos
from public.gmail_push_bot_queue
group by status
order by status;
