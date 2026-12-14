-- ============================================================================
-- Testes da migração 20261210120000
--
-- Rode no SQL Editor. Tudo termina em ROLLBACK: nada fica salvo.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- TESTE 1 — Salvar pré-cadastro WhatsApp e Instagram
-- Esperado: WhatsApp grava só dígitos; Instagram grava phone NULL mesmo com
-- string vazia ou telefone informado.
-- ----------------------------------------------------------------------------
begin;

select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (select id::text from public.profiles where role = 'owner' order by created_at limit 1),
    'role', 'authenticated'
  ),
  true
);

select public.admin_create_pre_registered_client(
  'TESTE WhatsApp', 'whatsapp', '(92) 99999-0000'
) as whatsapp;

select public.admin_create_pre_registered_client(
  'TESTE Instagram', 'instagram', '(92) 98888-7777'
) as instagram;

-- Insert direto com string vazia (era o erro 23514)
insert into public.pre_registered_clients (first_name, phone, contact_channel)
values ('TESTE Instagram Vazio', '', 'instagram')
returning first_name, phone, contact_channel;

select first_name, phone, contact_channel
from public.pre_registered_clients
where first_name like 'TESTE %';

rollback;

-- ----------------------------------------------------------------------------
-- TESTE 2 — Claim apaga o pré-cadastro e invalida o link
-- Esperado: pre_client_deleted = true, agendamento no perfil, token used sem
-- vínculo com o pré-cadastro.
-- ----------------------------------------------------------------------------
begin;

select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (select id::text from public.profiles where role = 'owner' order by created_at limit 1),
    'role', 'authenticated'
  ),
  true
);

-- Troque os ids abaixo por um perfil de cliente e um serviço reais do estúdio.
create temp table tmp_test as
select
  (select id from public.profiles where role = 'client' order by created_at limit 1) as client_profile_id,
  (select id from public.services order by created_at limit 1) as service_id,
  (select id from public.profiles where role = 'owner' order by created_at limit 1) as owner_id;

insert into public.pre_registered_clients (first_name, phone, contact_channel)
values ('TESTE Claim', '92977776666', 'whatsapp')
returning id;

insert into public.pre_registration_tokens (pre_registered_client_id, token_hash, status, expires_at, created_by)
select id, 'teste-claim-hash', 'active', now() + interval '7 days', (select owner_id from tmp_test)
from public.pre_registered_clients where first_name = 'TESTE Claim';

insert into public.appointments (
  client_id, pre_registered_client_id, service_id, service_name, price,
  duration_minutes, scheduled_date, start_time, end_time, appointment_date,
  period, booking_code, price_snapshot, status)
select null, pc.id, t.service_id, 'Serviço de teste', 80, 60,
       current_date + 7, '10:00', '11:00', current_date + 7, 'morning',
       'MQ-TEST-CLAIM', 80, 'confirmed'
from public.pre_registered_clients pc, tmp_test t
where pc.first_name = 'TESTE Claim';

select public.claim_pre_registered_account(
  'teste-claim-hash', (select client_profile_id from tmp_test)
) as claim;

select
  (select count(*) from public.pre_registered_clients where first_name = 'TESTE Claim') as pre_restante,
  (select status from public.pre_registration_tokens where token_hash = 'teste-claim-hash') as token_status,
  (select pre_registered_client_id is null from public.pre_registration_tokens where token_hash = 'teste-claim-hash') as token_sem_pre,
  (select client_id from public.appointments where booking_code = 'MQ-TEST-CLAIM') as agendamento_no_cliente;

rollback;

-- ----------------------------------------------------------------------------
-- TESTE 3 — Pendência automática, adiamento de 24h, pagamento em outra data
-- e liquidação com caixa + recibo
-- Esperado: pendência criada; depois do snooze some dos alertas e continua em
-- all_open_pendencies; resolve com pay_later gera pagamento deferred; settle
-- com pix quita, lança no caixa e emite recibo.
-- ----------------------------------------------------------------------------
begin;

select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', (select id::text from public.profiles where role = 'owner' order by created_at limit 1),
    'role', 'authenticated'
  ),
  true
);

create temp table tmp_test as
select
  (select id from public.profiles where role = 'client' order by created_at limit 1) as client_profile_id,
  (select id from public.services order by created_at limit 1) as service_id;

insert into public.appointments (
  client_id, service_id, service_name, price, duration_minutes, scheduled_date,
  start_time, end_time, appointment_date, period, booking_code, price_snapshot, status)
select t.client_profile_id, t.service_id, 'Serviço de teste', 80, 60,
       current_date - 1, '10:00', '11:00', current_date - 1, 'morning',
       'MQ-TEST-PEND', 80, 'confirmed'
from tmp_test t
returning id;

-- Cria a pendência de fechamento
select jsonb_pretty(public.sync_and_get_admin_pendencies()) as sincronizacao;

-- Adia 24h
select public.admin_snooze_pendency(
  (select id from public.admin_pendencies where appointment_id =
    (select id from public.appointments where booking_code = 'MQ-TEST-PEND')
   and pendency_type = 'service_closure' and status = 'open'),
  24
) as snooze;

-- Dá baixa como pago em outra data (3 dias à frente)
select public.admin_resolve_service_pendency(
  (select id from public.appointments where booking_code = 'MQ-TEST-PEND'),
  'completed', 'pay_later', null, 'full', null,
  current_date + 3, 'Teste de pagamento em outra data'
) as fechamento;

-- Pagamento em outra data não pode ter data de recebimento
select
  (select paid_at from public.payments where appointment_id =
    (select id from public.appointments where booking_code = 'MQ-TEST-PEND')) as paid_at_em_outra_data,
  (select count(*) from public.cash_transactions
    where created_at > now() - interval '1 minute') as lancamentos_de_caixa;

-- Liquida com pix
select public.admin_settle_deferred_payment(
  (select id from public.payments where appointment_id =
    (select id from public.appointments where booking_code = 'MQ-TEST-PEND')),
  'pay', 'pix', null, null, 'Teste de liquidação'
) as liquidacao;

-- Não sobrou pendência aberta e o atendimento ficou pago
select
  (select count(*) from public.admin_pendencies where status = 'open'
    and appointment_id = (select id from public.appointments where booking_code = 'MQ-TEST-PEND')) as pendencias_abertas,
  (select payment_status from public.appointments where booking_code = 'MQ-TEST-PEND') as payment_status,
  (select status from public.payments where appointment_id =
    (select id from public.appointments where booking_code = 'MQ-TEST-PEND')) as pagamento_status,
  (select count(*) from public.payment_receipts where payment_id =
    (select id from public.payments where appointment_id =
      (select id from public.appointments where booking_code = 'MQ-TEST-PEND'))) as recibos,
  (select paid_at is not null from public.payments where appointment_id =
    (select id from public.appointments where booking_code = 'MQ-TEST-PEND')) as paid_at_apos_liquidar;

rollback;
