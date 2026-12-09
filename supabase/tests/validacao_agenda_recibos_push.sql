-- ============================================================================
-- Validação da agenda, reagendamento, cancelamento, recibos e push
--
-- Rode o bloco inteiro no SQL Editor do Supabase.
-- Tudo roda em UMA transação e termina em ROLLBACK: nada fica no banco.
-- O UUID é o owner do projeto. Troque se rodar em outro ambiente.
-- Serviço usado: Aplicação de Fibra de Vidro.
-- ============================================================================

begin;

select set_config(
  'request.jwt.claims',
  '{"sub":"036154ee-d65b-47b4-b6c7-237193cf7089","role":"authenticated"}',
  true
);

-- Constraint de status com exatamente os 10 valores.
select conname, pg_get_constraintdef(con.oid) as definicao
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'appointments'
  and con.conname in ('appointments_status_check', 'appointments_booking_origin_check');

do $teste$
declare
  v_owner uuid := '036154ee-d65b-47b4-b6c7-237193cf7089';
  v_service uuid := 'cfea85ec-71f7-40ca-a51c-3ed98b1fea2a';
  v_pre uuid;
  v_apt uuid;
  v_orig_day date;
  v_new_day date;
  v_start time;
  v_end time;
  v_period text;
  v_res jsonb;
  v_cancel jsonb;
  v_payment uuid;
  v_receipt jsonb;
  v_receipt2 jsonb;
  v_push jsonb;
  v_i integer;
begin
  -- 1. Acha um dia com vaga livre para o serviço.
  for v_i in 1..60 loop
    select start_time, end_time, period into v_start, v_end, v_period
    from public.get_available_slots(current_date + v_i, v_service)
    limit 1;

    if v_start is not null then
      v_orig_day := current_date + v_i;
      exit;
    end if;

    v_start := null;
  end loop;

  if v_start is null then
    raise exception 'TESTE 0 falhou: nenhum horário livre em 60 dias.';
  end if;

  -- 2. Pré-cadastro Instagram + agendamento confirmado + token ativo.
  insert into public.pre_registered_clients (
    first_name, phone, contact_channel, created_by
  ) values (
    'TESTE REAGENDA', null, 'instagram', v_owner
  ) returning id into v_pre;

  insert into public.appointments (
    pre_registered_client_id, service_id, service_name, service_snapshot_name,
    price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period,
    status, booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    v_pre, v_service, 'Aplicação de Fibra de Vidro', 'Aplicação de Fibra de Vidro',
    120, 120, 170,
    v_orig_day, v_orig_day, v_start, v_end, v_period,
    'confirmed', 'admin_for_preregistered', 'TESTE-RES-0001', 15
  ) returning id into v_apt;

  insert into public.pre_registration_tokens (
    pre_registered_client_id, token_hash, status, expires_at
  ) values (
    v_pre, 'teste_reagenda_token_0001', 'active', now() + interval '1 day'
  );

  -- 3. Acha outro dia com vaga livre para reagendar.
  v_start := null;
  for v_i in 1..90 loop
    if current_date + v_i = v_orig_day then
      continue;
    end if;

    select start_time, end_time, period into v_start, v_end, v_period
    from public.get_available_slots(current_date + v_i, v_service)
    limit 1;

    if v_start is not null then
      v_new_day := current_date + v_i;
      exit;
    end if;

    v_start := null;
  end loop;

  if v_start is null then
    raise exception 'TESTE 1 falhou: sem dia livre para reagendar.';
  end if;

  v_res := public.admin_reschedule_appointment(
    v_apt, v_new_day, v_start, v_period, 'Teste de reagendamento'
  );

  if (v_res ->> 'ok')::boolean is true then
    raise exception 'TESTE 1 falhou: retorno com chave ok inesperada.';
  end if;

  if (v_res ->> 'old_appointment_id') is null
     or (v_res ->> 'new_appointment_id') is null then
    raise exception 'TESTE 1 falhou: %', v_res;
  end if;

  if (v_res ->> 'client_type') <> 'pre_registered' then
    raise exception 'TESTE 1 falhou: client_type = %', v_res ->> 'client_type';
  end if;

  if (v_res ->> 'contact_channel') <> 'instagram' then
    raise exception 'TESTE 1 falhou: contact_channel = %', v_res ->> 'contact_channel';
  end if;

  if (v_res ->> 'requires_new_preregistration_token')::boolean is not true then
    raise exception 'TESTE 1 falhou: requires_new_preregistration_token.';
  end if;

  if (select status from public.appointments where id = v_apt) <> 'rescheduled' then
    raise exception 'TESTE 1 falhou: agendamento antigo não ficou rescheduled.';
  end if;

  if (select slot_released from public.appointments where id = v_apt) is not true then
    raise exception 'TESTE 1 falhou: vaga antiga não foi liberada.';
  end if;

  if (select booking_origin from public.appointments
      where id = (v_res ->> 'new_appointment_id')::uuid)
     <> 'admin_rescheduled_preregistered' then
    raise exception 'TESTE 1 falhou: booking_origin do novo agendamento.';
  end if;

  if not exists (
    select 1 from public.pre_registration_tokens
    where pre_registered_client_id = v_pre and status = 'revoked'
  ) then
    raise exception 'TESTE 1 falhou: token ativo não foi revogado.';
  end if;

  -- 4. Cancelamento pelo admin (data futura libera a vaga).
  v_cancel := public.admin_cancel_appointment(
    (v_res ->> 'new_appointment_id')::uuid,
    'cancelled_by_admin',
    'Teste de cancelamento'
  );

  if (v_cancel ->> 'status') <> 'cancelled_by_admin' then
    raise exception 'TESTE 2 falhou: %', v_cancel;
  end if;

  if (v_cancel ->> 'slot_released')::boolean is not true then
    raise exception 'TESTE 2 falhou: slot_released.';
  end if;

  if (select cancelled_at from public.appointments
      where id = (v_res ->> 'new_appointment_id')::uuid) is null then
    raise exception 'TESTE 2 falhou: cancelled_at vazio.';
  end if;

  -- 5. Pagamento de pré-cadastro + recibo imutável.
  insert into public.payments (
    appointment_id, pre_client_id, method, payment_type, status,
    amount_paid, amount_pending, notes
  ) values (
    (v_res ->> 'new_appointment_id')::uuid, v_pre, 'pix', 'full', 'paid',
    120, 0, 'Teste de recibo'
  ) returning id into v_payment;

  v_receipt := public.issue_payment_receipt(v_payment);

  if (v_receipt ->> 'receipt_code') not like 'MQ-%' then
    raise exception 'TESTE 3 falhou: %', v_receipt;
  end if;

  if (v_receipt -> 'snapshot' ->> 'contact_channel') <> 'instagram' then
    raise exception 'TESTE 3 falhou: snapshot.contact_channel.';
  end if;

  if (v_receipt -> 'snapshot' ->> 'client_cpf_masked') is not null then
    raise exception 'TESTE 3 falhou: CPF de pré-cadastro deveria ser nulo.';
  end if;

  v_receipt2 := public.issue_payment_receipt(v_payment);

  if (v_receipt2 ->> 'code') <> 'existing' then
    raise exception 'TESTE 3 falhou: segunda emissão não devolveu o recibo.';
  end if;

  if (v_receipt2 ->> 'receipt_code') <> (v_receipt ->> 'receipt_code') then
    raise exception 'TESTE 3 falhou: código do recibo mudou.';
  end if;

  -- 6. Push: salvar, atualizar preferências e remover.
  v_push := public.upsert_push_subscription(
    'teste-fingerprint', 'desktop_web', 'Chrome no Windows',
    'https://push.exemplo/teste', 'chave-p256dh', 'segredo-auth',
    '{"payments": false}'::jsonb, true, 'Teste'
  );

  if (v_push ->> 'ok')::boolean is not true then
    raise exception 'TESTE 4 falhou: %', v_push;
  end if;

  if (v_push -> 'preferences' ->> 'payments')::boolean is not false then
    raise exception 'TESTE 4 falhou: preferência payments não aplicada.';
  end if;

  if public.remove_push_subscription('https://push.exemplo/teste') is not true then
    raise exception 'TESTE 4 falhou: remoção do dispositivo.';
  end if;

  raise notice 'Todos os testes de agenda, recibo e push passaram.';
end
$teste$;

rollback;
