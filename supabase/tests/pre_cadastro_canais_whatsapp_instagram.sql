-- ============================================================================
-- Testes do pré-cadastro com dois canais (WhatsApp / Instagram)
--
-- Rode o bloco inteiro no SQL Editor do Supabase. Tudo acontece dentro de uma
-- transação e termina em ROLLBACK: nenhum dado de teste fica no banco.
--
-- O UUID abaixo é o owner do projeto. Troque se rodar em outro ambiente.
-- ============================================================================

begin;

-- Sessão autenticada como owner para as RPCs de painel.
select set_config(
  'request.jwt.claims',
  '{"sub":"036154ee-d65b-47b4-b6c7-237193cf7089","role":"authenticated"}',
  true
);

-- ----------------------------------------------------------------------------
-- TESTE 1 — Pré-cadastro avulso via Instagram: só o primeiro nome.
-- Esperado: phone = null, contact_channel = instagram, status = pending.
-- ----------------------------------------------------------------------------
select public.admin_create_pre_registered_client(
  'TESTE Instagram',
  'instagram',
  '(69) 99999-0000'   -- deve ser ignorado
) as teste_1_instagram;

-- ----------------------------------------------------------------------------
-- TESTE 2 — Mesmo primeiro nome, outro Instagram: precisa ser aceito
-- (não existe regra de telefone único para Instagram).
-- Esperado: ok, dois registros distintos.
-- ----------------------------------------------------------------------------
select public.admin_create_pre_registered_client(
  'TESTE Instagram',
  'instagram'
) as teste_2_instagram_repetido;

-- ----------------------------------------------------------------------------
-- TESTE 3 — WhatsApp sem telefone: precisa falhar.
-- Esperado: {"ok": false, "code": "invalid_phone", ...}
-- ----------------------------------------------------------------------------
select public.admin_create_pre_registered_client(
  'TESTE Sem Telefone',
  'whatsapp',
  null
) as teste_3_whatsapp_sem_telefone;

-- ----------------------------------------------------------------------------
-- TESTE 4 — WhatsApp com 9 dígitos: precisa falhar.
-- Esperado: {"ok": false, "code": "invalid_phone", ...}
-- ----------------------------------------------------------------------------
select public.admin_create_pre_registered_client(
  'TESTE Telefone Curto',
  'whatsapp',
  '99385-0185'
) as teste_4_whatsapp_curto;

-- ----------------------------------------------------------------------------
-- TESTE 5 — Agendamento manual criando pré-cadastro Instagram na hora.
-- Esperado: client_type = pre_registered, contact_channel = instagram,
--           client_phone = null, booking_origin = admin_for_preregistered.
-- ----------------------------------------------------------------------------
select public.admin_create_appointment(
  p_service_id => (select id from public.services order by name limit 1),
  p_appointment_date => current_date + 21,
  p_start_time => time '09:00',
  p_period => 'morning',
  p_new_pre_first_name => 'TESTE Agenda Insta',
  p_new_pre_phone => '(69) 98888-7777',
  p_new_pre_contact_channel => 'instagram'
) as teste_5_agendamento_instagram;

-- ----------------------------------------------------------------------------
-- TESTE 6 — Agendamento manual por WhatsApp sem telefone: precisa falhar.
-- Esperado: {"ok": false, "code": "invalid_phone", ...}
-- ----------------------------------------------------------------------------
select public.admin_create_appointment(
  p_service_id => (select id from public.services order by name limit 1),
  p_appointment_date => current_date + 22,
  p_start_time => time '09:00',
  p_period => 'morning',
  p_new_pre_first_name => 'TESTE Agenda Zap',
  p_new_pre_contact_channel => 'whatsapp'
) as teste_6_agendamento_whatsapp_sem_telefone;

-- ----------------------------------------------------------------------------
-- TESTE 7 — Conclusão do cadastro (claim) de um pré-cadastro Instagram.
-- Esperado: migrated_appointments >= 1, pré-cadastro com status = 'converted'
--           (linha preservada) e token com status = 'used'.
-- ----------------------------------------------------------------------------
insert into public.pre_registration_tokens (
  pre_registered_client_id, token_hash, status, expires_at
)
select id, 'teste_hash_instagram_0001', 'active', now() + interval '1 day'
from public.pre_registered_clients
where first_name = 'TESTE Agenda Insta'
order by created_at desc
limit 1;

select public.claim_pre_registered_account(
  'teste_hash_instagram_0001',
  'ed930331-ac91-45eb-9e2d-855e00d27832'   -- profile de teste (cliente)
) as teste_7_claim;

-- Estado depois do claim.
select
  (select status from public.pre_registered_clients
    where first_name = 'TESTE Agenda Insta'
    order by created_at desc limit 1) as status_do_pre_cadastro,
  (select status from public.pre_registration_tokens
    where token_hash = 'teste_hash_instagram_0001') as status_do_token;

-- ----------------------------------------------------------------------------
-- TESTE 8 — Asserções finais (falham com exceção se algo estiver errado).
-- ----------------------------------------------------------------------------
do $teste$
declare
  v_quantidade integer;
  v_telefone text;
  v_agendamentos integer;
begin
  -- TESTE 1: Instagram salvou telefone?
  select count(*), max(phone)
  into v_quantidade, v_telefone
  from public.pre_registered_clients
  where first_name = 'TESTE Instagram'
    and contact_channel = 'instagram';

  if v_quantidade < 1 then
    raise exception 'TESTE 1 falhou: pré-cadastro Instagram não foi criado.';
  end if;

  if v_telefone is not null then
    raise exception 'TESTE 1 falhou: Instagram gravou telefone (%).', v_telefone;
  end if;

  -- TESTE 2: nome repetido no Instagram.
  if v_quantidade < 2 then
    raise exception 'TESTE 2 falhou: Instagram não aceitou nomes repetidos.';
  end if;

  -- TESTE 5: agendamento criado a partir de pré-cadastro Instagram.
  select count(*)
  into v_agendamentos
  from public.notification_events n
  where n.event_type = 'appointment_created_by_admin'
    and n.metadata ->> 'contact_channel' = 'instagram'
    and n.metadata ->> 'pre_client_id' is not null;

  if v_agendamentos < 1 then
    raise exception 'TESTE 5 falhou: agendamento Instagram não foi criado.';
  end if;

  -- TESTE 7: pré-cadastro arquivado como converted e token marcado como used.
  if not exists (
    select 1 from public.pre_registered_clients
    where first_name = 'TESTE Agenda Insta'
      and status = 'converted'
      and claimed_user_id is not null
  ) then
    raise exception 'TESTE 7 falhou: pré-cadastro não ficou como converted.';
  end if;

  if not exists (
    select 1 from public.pre_registration_tokens
    where token_hash = 'teste_hash_instagram_0001'
      and status = 'used'
      and used_at is not null
  ) then
    raise exception 'TESTE 7 falhou: token não ficou como used.';
  end if;

  raise notice 'Todos os testes de canal passaram (rollback no fim).';
end
$teste$;

rollback;
