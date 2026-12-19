-- ============================================================================
-- validacao_relogio_central_ajuda.sql
-- Bateria de testes reais da missao Relogio do Servidor + Central de Ajuda
-- (ETAPA 3.1). Executar apos a migracao
-- 20261219160000_relogio_servidor_central_ajuda.sql.
-- Todas as consultas sao somente leitura (a excecao do teste de fidelidade,
-- que roda em transacao com ROLLBACK e nao altera dados reais).
-- ============================================================================

-- 1) Relogio do servidor: 5 chaves, zero null, turno coerente
select public.get_server_clock_context() as clock;
select (select count(*) from jsonb_each_text(public.get_server_clock_context()) e where e.value is null) as clock_null_values;

-- 2) Tela de Login: 6 topicos na ordem + contact_links
select (public.get_help_center_topics('login')->>'scope') as scope,
       jsonb_array_length(public.get_help_center_topics('login')->'topics') as topics,
       (select array_agg(t->>'slug' order by (t->>'sort_order')::int)
          from jsonb_array_elements(public.get_help_center_topics('login')->'topics') t) as slugs,
       public.get_help_center_topics('login')->'contact_links' as contact_links;

-- 3) get_fast_boot_context(): preserva 10 chaves antigas e adiciona server_clock
select (select array_agg(k order by k) from jsonb_object_keys(public.get_fast_boot_context()) k) as fast_boot_keys;

-- 4) Impersonacao de administrador (owner) via JWT claims
select set_config('request.jwt.claim.sub', '036154ee-d65b-47b4-b6c7-237193cf7089', true);
select (public.get_help_center_topics('auto')->>'scope') as admin_scope,
       jsonb_array_length(public.get_help_center_topics('auto')->'topics') as admin_topics,
       (public.get_help_center_topics('client')->>'scope') as admin_req_client_scope,
       (select array_agg(k order by k) from jsonb_object_keys(public.get_app_data_versions()) k) as versions_keys;

-- 5) Impersonacao de cliente via JWT claims (fidelidade desautorizada = 7 topicos)
select set_config('request.jwt.claim.sub', '66ab281a-6a99-4702-8a2d-f233c96b8581', true);
select (public.get_help_center_topics('auto')->>'scope') as client_scope,
       jsonb_array_length(public.get_help_center_topics('auto')->'topics') as client_topics_loyalty_off,
       (public.get_help_center_topics('admin')->>'scope') as client_req_admin_scope;

-- 6) Fidelidade autorizada libera o 8o topico (TRANSACAO COM ROLLBACK - seguro)
begin;
update public.client_experience_config
   set loyalty_config = jsonb_set(loyalty_config, '{is_authorized_for_clients}', 'true'::jsonb)
 where singleton_key = 'default';
select set_config('request.jwt.claim.sub', '66ab281a-6a99-4702-8a2d-f233c96b8581', true);
select (public.get_help_center_topics('client')->>'scope') as scope,
       jsonb_array_length(public.get_help_center_topics('client')->'topics') as topics_loyalty_on;
rollback;

-- 7) Auditoria defensiva: zero "&" nos textos e contagem por perfil
select (select count(*) from public.help_center_topics h
         where h.title like '%&%' or h.summary like '%&%' or h.steps::text like '%&%') as ampersand_rows,
       (select count(*) filter (where audience = 'login') from public.help_center_topics) as login_count,
       (select count(*) filter (where audience = 'client') from public.help_center_topics) as client_count,
       (select count(*) filter (where audience = 'admin') from public.help_center_topics) as admin_count;

-- 8) RLS ativo e policies somente admin/owner
select relrowsecurity as rls_enabled from pg_class where oid = 'public.help_center_topics'::regclass;
select polname, pg_get_expr(polqual, polrelid) as using_expr, pg_get_expr(polwithcheck, polrelid) as with_check
  from pg_policy where polrelid = 'public.help_center_topics'::regclass order by polname;

-- 9) Fuso interno presente (nunca exibir na tela)
select studio_timezone from public.business_settings limit 1;
