-- ============================================================================
-- M&Q DESIGNER — paid_at significa "dinheiro recebido"
--
-- Problema corrigido:
--   public.payments.paid_at era `not null default now()`. Assim, um pagamento
--   em outra data nascia com paid_at preenchido, o painel somava esse valor
--   como receita e o Caixa mostrava dinheiro que ainda não entrou.
--
-- Regra nova:
--   - paid_at nulo  -> nenhum centavo entrou (pagamento em outra data).
--   - paid_at cheio -> houve entrada de dinheiro nesta data.
--   - Sinal/parcial com valor recebido também tem paid_at.
--   - total_pending passa a usar due_date (data combinada), nunca paid_at.
--
-- Idempotente: pode rodar várias vezes no SQL Editor.
-- Depende de: 20261208020000 (payments, get_dashboard_metrics) e
--             20261210120000 (admin_settle_deferred_payment).
-- ============================================================================

-- 1. COLUNA: paid_at opcional e sem default -----------------------------------
alter table public.payments
  alter column paid_at drop default;

alter table public.payments
  alter column paid_at drop not null;

-- 2. CORRIGE REGISTROS ANTIGOS ------------------------------------------------
-- Sem dinheiro recebido, paid_at deve ser nulo (independente do status).
update public.payments
   set paid_at = null
 where paid_at is not null
   and coalesce(amount_paid, 0) = 0;

-- 3. REGRA DE CONSISTÊNCIA ----------------------------------------------------
alter table public.payments
  drop constraint if exists payments_paid_at_consistency_check;

alter table public.payments
  add constraint payments_paid_at_consistency_check
  check (
    (status <> 'paid' or paid_at is not null)
    and (coalesce(amount_paid, 0) > 0 or paid_at is null)
  );

-- 4. TRIGGER: mantém paid_at coerente em qualquer escrita ---------------------
-- Não reescreve paid_at em updates de due_date/notes, então a data original
-- do recebimento é preservada.
create or replace function public.payments_normalize_paid_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(new.amount_paid, 0) <= 0 then
    new.paid_at := null;
  elsif new.paid_at is null then
    new.paid_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists payments_normalize_paid_at on public.payments;
create trigger payments_normalize_paid_at
  before insert or update of amount_paid, status, paid_at on public.payments
  for each row execute function public.payments_normalize_paid_at();

-- 5. RPC DE LIQUIDAÇÃO: só marca paid_at quando entra dinheiro ----------------
create or replace function public.admin_settle_deferred_payment(
  p_payment_id uuid,
  p_action text default 'pay',
  p_payment_method text default null,
  p_amount_paid numeric default null,
  p_new_due_date date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments%rowtype;
  v_new_paid numeric;
  v_remaining numeric;
  v_receipt jsonb;
  v_appointment public.appointments%rowtype;
  v_client_name text;
  v_client_phone text;
  v_channel text := 'whatsapp';
  v_client_type text;
  v_studio_whatsapp text;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem liquidar pagamentos.');
  end if;

  if p_action not in ('pay', 'reschedule_date') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Ação inválida. Use pay ou reschedule_date.');
  end if;

  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Pagamento não encontrado.');
  end if;

  if v_payment.appointment_id is not null then
    select * into v_appointment from public.appointments where id = v_payment.appointment_id;
  end if;

  if v_payment.client_id is not null then
    select p.full_name, p.phone into v_client_name, v_client_phone
    from public.profiles p where p.id = v_payment.client_id;
    v_client_type := 'registered';
    v_channel := 'whatsapp';
  elsif v_payment.pre_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_client_name, v_client_phone, v_channel
    from public.pre_registered_clients pc where pc.id = v_payment.pre_client_id;
    v_client_type := 'pre_registered';
  end if;

  if p_action = 'pay' then
    if p_payment_method not in ('cash', 'pix', 'card') then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a forma de pagamento: cash, pix ou card.');
    end if;

    v_new_paid := greatest(0, coalesce(p_amount_paid, v_payment.amount_pending));
    v_remaining := greatest(0, v_payment.amount_pending - v_new_paid);

    update public.payments
       set amount_paid = v_payment.amount_paid + v_new_paid,
           amount_pending = v_remaining,
           status = case when v_remaining = 0 then 'paid' else 'pending' end,
           method = p_payment_method,
           due_date = case when v_remaining = 0 then due_date else coalesce(p_new_due_date, due_date) end,
           notes = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), notes),
           -- Só grava data de recebimento se algum valor entrou agora.
           paid_at = case
             when v_new_paid > 0 then now()
             else paid_at
           end
     where id = v_payment.id
    returning * into v_payment;

    if v_new_paid > 0 then
      insert into public.cash_transactions (type, category, description, amount, transaction_date, created_by)
      values (
        'income',
        'Atendimento',
        format('Recebimento • %s', coalesce(v_client_name, 'Cliente')),
        v_new_paid,
        current_date,
        auth.uid()
      );
    end if;

    if v_payment.appointment_id is not null then
      update public.appointments
         set payment_status = case when v_remaining = 0 then 'paid' else 'partial' end,
             payment_due_date = case when v_remaining = 0 then null else coalesce(p_new_due_date, v_payment.due_date) end,
             updated_at = now()
       where id = v_payment.appointment_id;
    end if;

    if v_remaining = 0 then
      update public.admin_pendencies
         set status = 'resolved',
             resolved_at = now(),
             resolved_by = auth.uid(),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    else
      update public.admin_pendencies
         set amount_due = v_remaining,
             due_date = coalesce(p_new_due_date, due_date),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    end if;

    v_receipt := public.issue_payment_receipt(v_payment.id);
  else
    if p_new_due_date is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a nova data para o pagamento.');
    end if;

    update public.payments
       set due_date = p_new_due_date,
           notes = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), notes)
     where id = v_payment.id
    returning * into v_payment;

    if v_payment.appointment_id is not null then
      update public.appointments
         set payment_due_date = p_new_due_date,
             updated_at = now()
       where id = v_payment.appointment_id;
    end if;

    if p_new_due_date >= (now() at time zone 'America/Porto_Velho')::date then
      update public.admin_pendencies
         set status = 'resolved',
             resolved_at = now(),
             resolved_by = auth.uid(),
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    else
      update public.admin_pendencies
         set due_date = p_new_due_date,
             snoozed_until = null,
             updated_at = now()
       where payment_id = v_payment.id
         and status = 'open';
    end if;
  end if;

  select bs.phone_whatsapp into v_studio_whatsapp
  from public.business_settings bs order by bs.updated_at desc limit 1;

  return jsonb_build_object(
    'ok', true,
    'action', p_action,
    'payment_id', v_payment.id,
    'appointment_id', v_payment.appointment_id,
    'status', v_payment.status,
    'payment_type', v_payment.payment_type,
    'method', v_payment.method,
    'amount_paid', v_payment.amount_paid,
    'amount_pending', v_payment.amount_pending,
    'due_date', v_payment.due_date,
    'paid_at', v_payment.paid_at,
    'receipt', v_receipt,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_client_name,
    'client_phone', v_client_phone,
    'service_name', coalesce(nullif(v_appointment.service_snapshot_name, ''), v_appointment.service_name, 'Serviço'),
    'appointment_date', v_appointment.appointment_date,
    'start_time', v_appointment.start_time,
    'studio_whatsapp', v_studio_whatsapp
  );
end;
$$;

revoke execute on function public.admin_settle_deferred_payment(uuid, text, text, numeric, date, text) from public, anon;
grant execute on function public.admin_settle_deferred_payment(uuid, text, text, numeric, date, text) to authenticated, service_role;

-- 6. MÉTRICAS DO PAINEL: receita e pendência sem se misturar ------------------
create or replace function public.get_dashboard_metrics(
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_revenue numeric := 0;
  v_pending numeric := 0;
  v_payments_count integer := 0;
  v_completed integer := 0;
  v_cash_income numeric := 0;
  v_cash_expense numeric := 0;
  v_tz text := 'America/Porto_Velho';
begin
  if not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem ver as métricas do painel.';
  end if;

  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- Receita: só dinheiro que entrou (paid_at preenchido).
  select
    coalesce(sum(p.amount_paid), 0),
    count(*)
  into v_revenue, v_payments_count
  from public.payments p
  where p.paid_at is not null
    and p.status in ('paid', 'pending')
    and (p.paid_at at time zone v_tz)::date between p_start_date and p_end_date;

  -- Pendência: valor combinado, pela data de vencimento.
  select coalesce(sum(p.amount_pending), 0)
  into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and p.due_date is not null
    and p.due_date between p_start_date and p_end_date;

  select count(*)
  into v_completed
  from public.appointments a
  where a.status in ('completed', 'confirmed')
    and a.appointment_date between p_start_date and p_end_date
    and (((a.appointment_date + a.end_time) at time zone v_tz) <= now());

  select
    coalesce(sum(case when c.type = 'income' then c.amount else 0 end), 0),
    coalesce(sum(case when c.type = 'expense' then c.amount else 0 end), 0)
  into v_cash_income, v_cash_expense
  from public.cash_transactions c
  where c.transaction_date between p_start_date and p_end_date;

  return jsonb_build_object(
    'period_start', p_start_date,
    'period_end', p_end_date,
    'total_revenue', round(v_revenue, 2),
    'completed_appointments', v_completed,
    'payments_count', v_payments_count,
    'total_pending', round(v_pending, 2),
    'cash_income', round(v_cash_income, 2),
    'cash_expense', round(v_cash_expense, 2),
    'cash_balance', round(v_cash_income - v_cash_expense, 2)
  );
end;
$$;

revoke execute on function public.get_dashboard_metrics(date, date) from public, anon;
grant execute on function public.get_dashboard_metrics(date, date) to authenticated, service_role;

-- 7. CONFERÊNCIA --------------------------------------------------------------
comment on column public.payments.paid_at is
  'Data/hora em que o dinheiro entrou. Nulo enquanto nada foi recebido (pagamento em outra data).';
comment on column public.payments.due_date is
  'Data combinada para receber o restante. Base das pendências de pagamento.';

-- ============================================================================
-- Fim
-- ============================================================================
