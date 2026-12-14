-- ============================================================================
-- VERIFICAÇÃO — Consolidação financeiro / perfil / login (pré-deploy Vercel)
-- Projeto: pszsegfwnmbyemmmutqg
--
-- Somente leitura. Rode cada bloco separado no SQL Editor.
-- Esperado: todas as colunas "ok".
-- ============================================================================

-- 1. COLUNAS E CHAVES DO CAIXA ----------------------------------------------
select
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cash_transactions'
      and column_name = 'payment_id' and data_type = 'uuid'
  ) as cash_payment_id_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'cash_transactions'
      and column_name = 'appointment_id' and data_type = 'uuid'
  ) as cash_appointment_id_ok,
  (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'cash_transactions_payment_id_fkey') as fk_payment,
  (select pg_get_constraintdef(oid) from pg_constraint
    where conname = 'cash_transactions_appointment_id_fkey') as fk_appointment;

-- 2. REALTIME ---------------------------------------------------------------
select
  c.relname,
  c.relreplident as replica_identity,   -- 'f' = FULL
  exists (
    select 1 from pg_publication_tables p
    where p.pubname = 'supabase_realtime'
      and p.schemaname = 'public' and p.tablename = c.relname
  ) as na_publication
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('payments', 'cash_transactions')
order by 1;

-- 3. FUNÇÕES: SECURITY DEFINER + search_path + grants ----------------------
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  p.prosecdef as security_definer,
  p.provolatile as volatility,          -- 's' = stable, 'v' = volatile
  p.proconfig::text as config,          -- deve conter search_path=public
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as exec_authenticated,
  has_function_privilege('anon', p.oid, 'EXECUTE') as exec_anon
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'is_admin_or_owner',
    'admin_get_cash_overview',
    'admin_delete_financial_entry',
    'get_dashboard_metrics',
    'check_identity_access',
    'get_my_whatsapp_verification_status'
  )
order by 1;

-- 4. POLÍTICAS RLS ----------------------------------------------------------
select tablename, cmd, policyname, roles::text
from pg_policies
where schemaname = 'public'
  and tablename in (
    'payments', 'cash_transactions', 'payment_receipts',
    'admin_pendencies', 'profiles', 'legal_documents', 'privacy_policy_clauses'
  )
order by tablename, cmd, policyname;

select tablename, count(*) as total_politicas
from pg_policies
where schemaname = 'public'
  and tablename in (
    'payments', 'cash_transactions', 'payment_receipts',
    'admin_pendencies', 'profiles', 'legal_documents', 'privacy_policy_clauses'
  )
group by 1
order by 1;

-- 5. GRANTS / MENOR PRIVILÉGIO ---------------------------------------------
select t.tbl, r.role,
  has_table_privilege(r.role, 'public.' || t.tbl, 'SELECT') as pode_select,
  has_table_privilege(r.role, 'public.' || t.tbl, 'INSERT') as pode_insert,
  has_table_privilege(r.role, 'public.' || t.tbl, 'UPDATE') as pode_update,
  has_table_privilege(r.role, 'public.' || t.tbl, 'DELETE') as pode_delete
from unnest(array[
  'payments', 'cash_transactions', 'payment_receipts',
  'admin_pendencies', 'profiles', 'legal_documents', 'privacy_policy_clauses'
]) t(tbl)
cross join unnest(array['anon', 'authenticated', 'service_role']) r(role)
order by 1, 2;

-- 6. PERFIL: colunas exigidas ----------------------------------------------
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
  and column_name in (
    'full_name', 'email', 'cpf', 'phone', 'role', 'is_active',
    'account_status', 'whatsapp_verified', 'whatsapp_verified_at'
  )
order by column_name;

-- 7. DOCUMENTOS LEGAIS ------------------------------------------------------
select doc_type, version, is_current, published_at
from public.legal_documents
order by doc_type;

select count(*) as clausulas, count(*) filter (where is_active) as clausulas_ativas
from public.privacy_policy_clauses;

-- ============================================================================
-- 8. TESTE FUNCIONAL (não grava nada: termina em ROLLBACK)
-- ============================================================================
begin;

select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (select id from public.profiles where role = 'owner' limit 1),
    'role', 'authenticated'
  )::text,
  true
);

do $$
declare
  v_income uuid;
  v_expense uuid;
  v_before jsonb;
  v_after jsonb;
  v_window jsonb;
  v_dash jsonb;
  v_del jsonb;
begin
  v_before := public.admin_get_cash_overview(null, null);

  insert into public.cash_transactions
    (type, category, description, amount, transaction_date, created_by)
  values
    ('income', 'Teste', 'Entrada de verificação', 100, current_date, auth.uid())
  returning id into v_income;

  insert into public.cash_transactions
    (type, category, description, amount, transaction_date, created_by)
  values
    ('expense', 'Teste', 'Despesa de verificação', 30, current_date, auth.uid())
  returning id into v_expense;

  v_del := public.admin_delete_financial_entry('cash_transaction', v_income);
  v_after := public.admin_get_cash_overview(null, null);
  v_window := public.admin_get_cash_overview(current_date, current_date);
  v_dash := public.get_dashboard_metrics(current_date, current_date);

  if (v_after->'summary'->>'total_manual_income')::numeric
     <> (v_before->'summary'->>'total_manual_income')::numeric then
    raise exception 'FALHOU: entrada avulsa não voltou ao valor original';
  end if;

  if (v_after->'summary'->>'total_expenses')::numeric
     - (v_before->'summary'->>'total_expenses')::numeric <> 30 then
    raise exception 'FALHOU: despesa de teste não somou 30';
  end if;

  if (v_del->>'deleted')::boolean is not true
     or (v_del->>'removed_amount')::numeric <> 100 then
    raise exception 'FALHOU: retorno da exclusão incorreto';
  end if;

  if (v_dash->>'net_balance')::numeric
       <> (v_window->'summary'->>'net_balance')::numeric
     or (v_dash->>'total_expenses')::numeric
       <> (v_window->'summary'->>'total_expenses')::numeric
     or (v_dash->>'total_received_services')::numeric
       <> (v_window->'summary'->>'total_received_services')::numeric then
    raise exception 'FALHOU: dashboard diferente do caixa no mesmo período';
  end if;

  perform public.admin_delete_financial_entry('cash_transaction', v_expense);

  raise notice 'OK: caixa, extrato, exclusão atômica e métricas consistentes';
end;
$$;

rollback;

-- ============================================================================
-- 9. TESTE: cliente NÃO altera colunas sensíveis do próprio perfil
--    (termina em ROLLBACK: nada é gravado)
-- ============================================================================
begin;
-- Lê os ids antes de trocar o papel: como cliente, o RLS esconde os outros perfis.
drop table if exists _ids;
create temp table _ids on commit drop as
select (select id from public.profiles where role = 'client' order by created_at limit 1) as client_id,
       (select id from public.profiles where role = 'owner' limit 1) as owner_id;
grant select on _ids to authenticated;
-- Simula o PostgREST: o cliente real chega como role authenticated.
set local role authenticated;

do $$
declare
  v_client uuid;
  v_owner uuid;
  v_blocked_verified boolean := false;
  v_blocked_status boolean := false;
  v_blocked_active boolean := false;
  v_ok_name boolean := false;
  v_ok_staff boolean := false;
  v_ok_phone boolean := false;
begin
  select client_id, owner_id into v_client, v_owner from _ids;
  if v_client is null then
    raise notice 'SEM CLIENTE: teste de perfil não executado';
    return;
  end if;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_client, 'role', 'authenticated')::text, true);

  -- Cada tentativa tem seu próprio bloco: o erro não derruba o teste.
  begin
    update public.profiles set whatsapp_verified = true, whatsapp_verified_at = now()
    where id = v_client;
  exception when insufficient_privilege then v_blocked_verified := true;
  end;

  begin
    update public.profiles set account_status = 'blocked_temporary' where id = v_client;
  exception when insufficient_privilege then v_blocked_status := true;
  end;

  begin
    update public.profiles set is_active = false where id = v_client;
  exception when insufficient_privilege then v_blocked_active := true;
  end;

  -- Nome do próprio perfil continua liberado.
  begin
    update public.profiles set full_name = 'Teste Verificação' where id = v_client;
    v_ok_name := true;
  exception when others then v_ok_name := false;
  end;

  -- Staff continua podendo gerenciar.
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  begin
    update public.profiles
       set whatsapp_verified = true, whatsapp_verified_at = now(),
           account_status = 'active', is_active = true
     where id = v_client;
    v_ok_staff := true;
  exception when others then v_ok_staff := false;
  end;

  -- Telefone do próprio cliente continua liberado e derruba a confirmação.
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_client, 'role', 'authenticated')::text, true);
  begin
    update public.profiles
       set phone = '6999' || lpad((floor(random() * 100000000))::int::text, 8, '0')
     where id = v_client;
    select not coalesce(whatsapp_verified, false)
      into v_ok_phone
    from public.profiles where id = v_client;
  exception when others then v_ok_phone := false;
  end;

  if not v_blocked_verified or not v_blocked_status or not v_blocked_active then
    raise exception 'FALHOU: cliente ainda altera colunas sensíveis (verified=%, status=%, active=%)',
      v_blocked_verified, v_blocked_status, v_blocked_active;
  end if;
  if not v_ok_name then
    raise exception 'FALHOU: cliente não consegue editar o próprio nome';
  end if;
  if not v_ok_staff then
    raise exception 'FALHOU: staff não consegue gerenciar o perfil';
  end if;
  if not v_ok_phone then
    raise exception 'FALHOU: cliente não troca o telefone ou a verificação não caiu';
  end if;

  raise notice 'OK: cliente bloqueado em whatsapp_verified/account_status/is_active; nome, telefone e staff liberados';
end;
$$;

rollback;
