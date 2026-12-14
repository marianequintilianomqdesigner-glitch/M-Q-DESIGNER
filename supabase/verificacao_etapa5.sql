-- ============================================================================
-- M&Q DESIGNER — Verificação da Etapa 5
--
-- Rode no SQL Editor do Supabase (projeto pszsegfwnmbyemmmutqg).
-- As consultas de catálogo são somente leitura. O bloco funcional roda dentro
-- de BEGIN ... ROLLBACK: nada é gravado permanentemente.
-- ============================================================================

-- 1. COLUNAS EXATAS DE business_settings -------------------------------------
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'business_settings'
order by ordinal_position;

-- 2. TABELAS NOVAS -----------------------------------------------------------
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'pre_registered_clients',
    'pre_registration_tokens',
    'appointment_renewal_requests'
  )
order by table_name;

-- 3. RLS ATIVO ---------------------------------------------------------------
select relname as table_name, relrowsecurity as rls_enabled
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in (
    'business_settings',
    'pre_registered_clients',
    'pre_registration_tokens',
    'appointment_renewal_requests',
    'appointments'
  )
order by relname;

-- 4. CONSTRAINTS DO CONTRATO -------------------------------------------------
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conname in (
  'appointments_status_check',
  'appointments_booking_origin_check',
  'appointments_client_identity_check',
  'appointment_renewal_requests_status_check'
)
order by conname;

-- 5. RPCS (SECURITY DEFINER) -------------------------------------------------
select p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (
    'admin_update_business_settings',
    'sync_overdue_appointments',
    'admin_create_appointment',
    'request_suspended_renewal',
    'admin_decide_renewal',
    'client_book_replacing_suspended',
    'claim_pre_registered_account'
  )
order by p.proname;

-- 6. POLÍTICAS ---------------------------------------------------------------
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
  and tablename in (
    'pre_registered_clients',
    'pre_registration_tokens',
    'appointment_renewal_requests',
    'appointments'
  )
order by tablename, policyname;

-- 7. GRANTS CRÍTICOS ---------------------------------------------------------
select
  has_table_privilege('anon', 'public.business_settings', 'SELECT')            as anon_le_settings,
  has_table_privilege('anon', 'public.appointments', 'SELECT')                 as anon_le_agendamentos,
  has_table_privilege('authenticated', 'public.pre_registration_tokens', 'SELECT') as cliente_le_tokens,
  has_function_privilege('authenticated', 'public.claim_pre_registered_account(text,uuid)', 'EXECUTE') as cliente_executa_claim,
  has_function_privilege('service_role', 'public.claim_pre_registered_account(text,uuid)', 'EXECUTE')  as backend_executa_claim,
  has_function_privilege('anon', 'public.admin_create_appointment(uuid,date,time,text,uuid,uuid,text,text)', 'EXECUTE') as anon_cria_agendamento;

-- 8. PENDÊNCIAS DE DADOS (deve retornar 0 em todas) --------------------------
select
  (select count(*) from public.appointments) as agendamentos,
  (select count(*) from public.pre_registered_clients) as pre_cadastros,
  (select count(*) from public.pre_registration_tokens) as tokens,
  (select count(*) from public.appointment_renewal_requests) as renovacoes;

-- ============================================================================
-- 9. TESTE FUNCIONAL TRANSACIONAL (ROLLBACK AO FINAL)
-- ============================================================================
begin;

create temp table _verif_result (label text, payload jsonb) on commit drop;
create temp table _verif_ids (k text primary key, v uuid) on commit drop;

-- Assume a sessão do owner para validar as RPCs de staff.
select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (select id from public.profiles where role = 'owner' order by created_at limit 1)
  )::text,
  true
);

insert into _verif_ids
select 'owner', id from public.profiles where role = 'owner' order by created_at limit 1;

with ins as (
  insert into public.services (name, price, duration_minutes, buffer_minutes, allowed_periods, is_published)
  values ('Serviço de Verificação', 120, 60, 0, array['morning','afternoon','night'], true)
  returning id
)
insert into _verif_ids select 'svc', id from ins;

-- 9.1 Configurações dinâmicas
insert into _verif_result
select 'settings', to_jsonb(public.admin_update_business_settings('+55 (69) 99999-0000', 12, 'wa_me_business'));

-- 9.2 Agendamento manual para novo pré-cadastro + conflito de horário
insert into _verif_result
select 'admin_create_pre', public.admin_create_appointment(
  (select v from _verif_ids where k = 'svc'),
  current_date + 1, '10:00', 'morning', null, null, 'Cliente Teste', '5569999990000'
);

insert into _verif_result
select 'admin_duplicate', public.admin_create_appointment(
  (select v from _verif_ids where k = 'svc'),
  current_date + 1, '10:00', 'morning', null, null, 'Cliente Teste', '5569999990000'
);

insert into _verif_ids
select 'pre', (payload ->> 'pre_client_id')::uuid
from _verif_result where label = 'admin_create_pre';

-- 9.3 Token de uso único + conversão
insert into public.pre_registration_tokens (pre_client_id, token_hash)
values ((select v from _verif_ids where k = 'pre'), 'hash-verificacao-etapa5');

insert into _verif_result
select 'claim', public.claim_pre_registered_account(
  'hash-verificacao-etapa5',
  (select v from _verif_ids where k = 'owner')
);

-- 9.4 Suspensão automática por atraso
with ins as (
  insert into public.appointments (
    client_id, service_id, service_name, price, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status, booking_origin
  ) values (
    (select v from _verif_ids where k = 'owner'),
    (select v from _verif_ids where k = 'svc'),
    'Verificação Suspensão', 100, 60,
    current_date - 1, current_date - 1, '10:00', '11:00', 'morning', 'confirmed', 'standard'
  ) returning id
)
insert into _verif_ids select 'past', id from ins;

insert into _verif_result select 'sync', to_jsonb(public.sync_overdue_appointments());
insert into _verif_result select 'sync_again', to_jsonb(public.sync_overdue_appointments());

-- 9.5 Solicitação de renovação + duplicidade
insert into _verif_result
select 'renewal', public.request_suspended_renewal((select v from _verif_ids where k = 'past'), 'Teste');

insert into _verif_result
select 'renewal_duplicate', public.request_suspended_renewal((select v from _verif_ids where k = 'past'), 'Teste');

insert into _verif_ids
select 'req', (payload ->> 'request_id')::uuid
from _verif_result where label = 'renewal';

-- 9.6 Decisão do admin (reagendamento tardio)
insert into _verif_result
select 'decision', public.admin_decide_renewal(
  (select v from _verif_ids where k = 'req'),
  'reschedule_late', current_date + 2, '14:00', 'afternoon', 'Autorizado'
);

-- 9.7 Cliente faz novo agendamento e substitui o suspenso
with ins as (
  insert into public.appointments (
    client_id, service_id, service_name, price, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status, booking_origin
  ) values (
    (select v from _verif_ids where k = 'owner'),
    (select v from _verif_ids where k = 'svc'),
    'Verificação Substituição', 100, 60,
    current_date - 1, current_date - 1, '12:00', '13:00', 'afternoon', 'confirmed', 'standard'
  ) returning id
)
insert into _verif_ids select 'past2', id from ins;

insert into _verif_result select 'sync2', to_jsonb(public.sync_overdue_appointments());

insert into _verif_result
select 'book_replacing', public.client_book_replacing_suspended(
  (select v from _verif_ids where k = 'svc'),
  current_date + 3, '16:00', 'afternoon',
  (select v from _verif_ids where k = 'past2')
);

select label, payload from _verif_result;

rollback;
