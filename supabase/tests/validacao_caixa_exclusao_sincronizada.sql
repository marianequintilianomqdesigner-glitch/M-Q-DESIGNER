-- ============================================================================
-- Validação da exclusão financeira sincronizada (Caixa > Extrato Geral)
--
-- Rode este arquivo INTEIRO no SQL Editor DEPOIS da migração
-- 20261213120000_caixa_extrato_exclusao_sincronizada.sql.
--
-- Tudo acontece em um bloco DO que termina com RAISE EXCEPTION:
-- os dados de teste são revertidos e o resultado aparece em "RESULTADO".
-- Nenhum pagamento real é apagado.
-- ============================================================================

do $validation$
declare
  v_owner uuid;
  v_client uuid;
  v_appt uuid;
  v_pay uuid;
  v_tx uuid;
  v_tx_mirror uuid;
  v_expense_id uuid;
  v_overview_before jsonb;
  v_overview_after jsonb;
  v_deleted jsonb;
  v_status text;
  v_email text;
  v_income_before numeric;
  v_income_after numeric;
  v_expense_before numeric;
  v_expense_after numeric;
  v_count integer;
  v_checks text[] := array[]::text[];
begin
  select p.id into v_owner
  from public.profiles p
  where p.role in ('owner', 'admin')
    and coalesce(p.is_active, true)
  order by case when p.role = 'owner' then 0 else 1 end
  limit 1;

  if v_owner is null then
    raise exception 'RESULTADO: nenhum owner/admin ativo encontrado para o teste.';
  end if;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_owner, 'role', 'authenticated')::text,
    true
  );

  -- Cliente de teste (profiles.id referencia auth.users.id) -------------------
  v_client := gen_random_uuid();
  v_email := 'teste.exclusao.' || floor(random() * 1e9)::bigint || '@example.com';

  insert into auth.users (id, email, email_confirmed_at, created_at, updated_at)
  values (v_client, v_email, now(), now(), now());

  insert into public.profiles (id, role, full_name, cpf, phone, email, is_active)
  values (
    v_client,
    'client',
    'Teste Exclusao Caixa',
    lpad((floor(random() * 1e11))::bigint::text, 11, '0'),
    '69999990000',
    v_email,
    true
  )
  on conflict (id) do update
    set role = 'client',
        full_name = excluded.full_name,
        cpf = excluded.cpf,
        phone = excluded.phone,
        email = excluded.email,
        is_active = true;

  -- Atendimento de teste -----------------------------------------------------
  insert into public.appointments (
    client_id, service_name, price, duration_minutes, scheduled_date,
    start_time, end_time, appointment_date, period, booking_code,
    price_snapshot, payment_status, status
  ) values (
    v_client, 'Serviço Teste Caixa', 100.00, 60, current_date,
    '10:00', '11:00', current_date, 'morning',
    'TST' || lpad((floor(random() * 1e6))::bigint::text, 6, '0'),
    100.00, 'paid', 'completed'
  )
  returning id into v_appt;

  -- Pagamento de teste -------------------------------------------------------
  insert into public.payments (
    appointment_id, client_id, method, payment_type, status,
    amount_paid, amount_pending, paid_at
  ) values (
    v_appt, v_client, 'pix', 'full', 'paid', 100.00, 0.00, now()
  )
  returning id into v_pay;

  -- Espelho do caixa com vínculo real ---------------------------------------
  insert into public.cash_transactions (
    type, category, description, amount, transaction_date, created_by,
    payment_id, appointment_id
  ) values (
    'income', 'Atendimento', 'Espelho de teste', 100.00,
    (now() at time zone 'America/Porto_Velho')::date, v_owner, v_pay, v_appt
  )
  returning id into v_tx_mirror;

  -- Recibo de teste ----------------------------------------------------------
  insert into public.payment_receipts (
    payment_id, appointment_id, client_id, receipt_code, snapshot
  ) values (
    v_pay, v_appt, v_client,
    'TST-' || lpad((floor(random() * 1e9))::bigint::text, 9, '0'),
    jsonb_build_object('test', true)
  );

  -- Despesa de teste ---------------------------------------------------------
  insert into public.cash_transactions (
    type, category, description, amount, transaction_date, created_by
  ) values (
    'expense', 'Insumos', 'Despesa de teste', 30.00,
    (now() at time zone 'America/Porto_Velho')::date, v_owner
  )
  returning id into v_expense_id;

  -- Estado inicial -----------------------------------------------------------
  v_overview_before := public.admin_get_cash_overview(null, null);
  v_income_before := (v_overview_before -> 'summary' ->> 'total_income')::numeric;
  v_expense_before := (v_overview_before -> 'summary' ->> 'total_expenses')::numeric;

  -- Caso A: excluir em "Recebidos" (payment) ---------------------------------
  v_deleted := public.admin_delete_financial_entry(
    'payment', v_pay, 'Teste automático com rollback'
  );

  select count(*) into v_count from public.payments where id = v_pay;
  if v_count = 0 then
    v_checks := array_append(v_checks, 'A1 payment apagado OK');
  else
    v_checks := array_append(v_checks, 'A1 FALHOU: payment ainda existe');
  end if;

  select count(*) into v_count
  from public.cash_transactions
  where payment_id = v_pay or id = v_tx_mirror;
  if v_count = 0 then
    v_checks := array_append(v_checks, 'A2 espelho do caixa apagado OK');
  else
    v_checks := array_append(v_checks, 'A2 FALHOU: espelho ainda existe');
  end if;

  select count(*) into v_count from public.payment_receipts where payment_id = v_pay;
  if v_count = 0 then
    v_checks := array_append(v_checks, 'A3 recibo apagado OK');
  else
    v_checks := array_append(v_checks, 'A3 FALHOU: recibo ainda existe');
  end if;

  select payment_status into v_status from public.appointments where id = v_appt;
  if v_status = 'unpaid' then
    v_checks := array_append(v_checks, 'A4 appointment unpaid OK');
  else
    v_checks := array_append(v_checks, 'A4 FALHOU: status ' || coalesce(v_status, 'nulo'));
  end if;

  v_overview_after := v_deleted -> 'updated_overview';
  v_income_after := (v_overview_after -> 'summary' ->> 'total_income')::numeric;
  if round(v_income_before - v_income_after, 2) = 100.00 then
    v_checks := array_append(v_checks, 'A5 total_income caiu 100 OK');
  else
    v_checks := array_append(v_checks,
      'A5 FALHOU: variacao ' || round(v_income_before - v_income_after, 2));
  end if;

  if (v_deleted ->> 'removed_amount')::numeric = 100.00 then
    v_checks := array_append(v_checks, 'A6 removed_amount OK');
  else
    v_checks := array_append(v_checks, 'A6 FALHOU: removed_amount ' || (v_deleted ->> 'removed_amount'));
  end if;

  -- Caso B: excluir despesa (cash_transaction sem payment) --------------------
  v_deleted := public.admin_delete_financial_entry(
    'cash_transaction', v_expense_id, 'Teste despesa com rollback'
  );

  select count(*) into v_count
  from public.cash_transactions where id = v_expense_id;
  if v_count = 0 then
    v_checks := array_append(v_checks, 'B1 despesa apagada OK');
  else
    v_checks := array_append(v_checks, 'B1 FALHOU: despesa ainda existe');
  end if;

  v_overview_after := v_deleted -> 'updated_overview';
  v_expense_after := (v_overview_after -> 'summary' ->> 'total_expenses')::numeric;
  if round(v_expense_before - v_expense_after, 2) = 30.00 then
    v_checks := array_append(v_checks, 'B2 total_expenses caiu 30 OK');
  else
    v_checks := array_append(v_checks,
      'B2 FALHOU: variacao ' || round(v_expense_before - v_expense_after, 2));
  end if;

  -- Caso C: excluir pelo espelho do caixa redireciona para o payment ---------
  insert into public.payments (
    appointment_id, client_id, method, payment_type, status,
    amount_paid, amount_pending, paid_at
  ) values (
    v_appt, v_client, 'cash', 'full', 'paid', 50.00, 0.00, now()
  )
  returning id into v_pay;

  insert into public.cash_transactions (
    type, category, description, amount, transaction_date, created_by,
    payment_id, appointment_id
  ) values (
    'income', 'Atendimento', 'Espelho redirecionado', 50.00,
    (now() at time zone 'America/Porto_Velho')::date, v_owner, v_pay, v_appt
  )
  returning id into v_tx;

  v_deleted := public.admin_delete_financial_entry(
    'cash_transaction', v_tx, 'Teste redirecionamento com rollback'
  );

  select count(*) into v_count from public.payments where id = v_pay;
  if v_count = 0 and (v_deleted ->> 'entry_type') = 'payment' then
    v_checks := array_append(v_checks, 'C1 espelho redirecionou para payment OK');
  else
    v_checks := array_append(v_checks, 'C1 FALHOU: payment fantasma');
  end if;

  -- Contagem de duplicidade: nenhum pagamento pode aparecer duas vezes ------
  select count(*) into v_count
  from public.cash_transactions ct
  where ct.payment_id is not null;
  v_checks := array_append(v_checks, 'D1 espelhos vinculados agora: ' || v_count);

  raise exception 'RESULTADO %', array_to_string(v_checks, ' | ');
end;
$validation$;
