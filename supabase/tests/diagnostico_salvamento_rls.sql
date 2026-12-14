-- ============================================================================
-- Diagnóstico imediato: constraints, políticas RLS, triggers e permissões
--
-- Só lê. Rode no SQL Editor do Supabase.
-- ============================================================================

-- 1. RLS ligada em todas as tabelas? (nenhuma linha = tudo ligado)
select c.relname as tabela, c.relrowsecurity as rls_ligada
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind = 'r'
  and c.relrowsecurity = false;

-- 2. Políticas por tabela
select tablename as tabela, policyname as politica, cmd as comando,
       roles::text as papeis, qual as using, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- 3. Tabelas operacionais sem NENHUMA política (deve voltar vazio)
with esperadas(tabela) as (
  values ('business_settings'), ('terms_versions'), ('profiles'),
         ('service_categories'), ('services'), ('service_media'),
         ('availability_periods'), ('blocked_times'), ('appointments'),
         ('appointment_status_history'), ('appointment_renewal_requests'),
         ('client_notes'), ('payments'), ('payment_receipts'),
         ('cash_transactions'), ('notification_events'),
         ('notification_user_states'), ('push_subscriptions'),
         ('system_archives'), ('audit_logs'), ('admin_pendencies')
)
select e.tabela
from esperadas e
left join pg_policies p
  on p.schemaname = 'public' and p.tablename = e.tabela
where p.policyname is null;

-- 4. Constraints de checagem e unicidade
select conrelid::regclass::text as tabela, conname as constraint,
       pg_get_constraintdef(oid) as definicao
from pg_constraint
where connamespace = 'public'::regnamespace
  and contype in ('c', 'u')
order by tabela, conname;

-- 5. Chaves estrangeiras que apontam para o pré-cadastro
select conrelid::regclass::text as tabela, conname as constraint,
       pg_get_constraintdef(oid) as definicao
from pg_constraint
where contype = 'f'
  and confrelid = 'public.pre_registered_clients'::regclass;

-- 6. Triggers ativos
select tgrelid::regclass::text as tabela, tgname as trigger,
       p.proname as funcao, p.prosecdef as security_definer,
       array_to_string(p.proconfig, ', ') as configuracao
from pg_trigger tg
join pg_proc p on p.oid = tg.tgfoid
where not tg.tgisinternal
  and tg.tgrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)
order by tabela, trigger;

-- 7. Funções que escrevem em outras tabelas precisam ser SECURITY DEFINER
select p.proname as funcao, p.prosecdef as security_definer,
       array_to_string(p.proconfig, ', ') as configuracao
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'trg_auto_archive_appointment',
    'log_appointment_status_change',
    'admin_create_pre_registered_client',
    'claim_pre_registered_account',
    'sync_and_get_admin_pendencies',
    'admin_snooze_pendency',
    'admin_resolve_service_pendency',
    'admin_settle_deferred_payment',
    'is_admin_or_owner'
  )
order by p.proname;

-- 8. Permissão de execução das RPCs novas
select p.proname as funcao, pg_get_function_identity_arguments(p.oid) as argumentos,
       coalesce(array_to_string(p.proacl, ' | '), '(padrão: só o dono)') as permissoes
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'admin_create_pre_registered_client',
    'claim_pre_registered_account',
    'sync_and_get_admin_pendencies',
    'admin_snooze_pendency',
    'admin_resolve_service_pendency',
    'admin_settle_deferred_payment'
  )
order by p.proname;
