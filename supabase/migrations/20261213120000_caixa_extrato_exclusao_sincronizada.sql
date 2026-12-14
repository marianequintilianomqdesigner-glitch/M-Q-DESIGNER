-- ============================================================================
-- M&Q DESIGNER — Caixa, Extrato Geral e Dashboard com exclusão sincronizada
--
-- Problema corrigido:
--   Ao excluir um item em Caixa > Extrato Geral (Recebidos, Entradas,
--   Saídas/Despesas ou Todos), o valor continuava somando nos totais porque
--   `payments` e `cash_transactions` eram somados sem vínculo (dupla contagem)
--   e o espelho do caixa ficava órfão.
--
-- Contrato (nomes fixos para Backend/Frontend):
--   • cash_transactions.payment_id / cash_transactions.appointment_id
--   • admin_delete_financial_entry(p_entry_type, p_entry_id, p_reason)
--   • admin_get_cash_overview(p_start_date, p_end_date)
--   • get_dashboard_metrics(p_start_date, p_end_date) — regra única, sem duplicar
--   • admin_resolve_service_pendency / admin_settle_deferred_payment — espelho com vínculo
--   • RLS completa para public.is_admin_or_owner() nas tabelas financeiras
--   • Realtime: REPLICA IDENTITY FULL + publication supabase_realtime
--
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- 100% plano gratuito: sem cron, sem Edge Function, sem extensão paga.
-- Depende de:
--   20261208020000_etapa5_crm_financeiro.sql
--   20261209030000_recibos_pagamento.sql
--   20261210010000_arquivos_notificacoes_lgpd.sql
--   20261210120000_salvamento_pendencias_pagamento_outra_data.sql
--   20261210160000_paid_at_so_quando_recebido.sql
-- ============================================================================

-- ============================================================================
-- 1. VÍNCULO REAL ENTRE payments E cash_transactions
-- ============================================================================

alter table public.cash_transactions
  add column if not exists payment_id uuid;

alter table public.cash_transactions
  add column if not exists appointment_id uuid;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'cash_transactions_payment_id_fkey'
      and conrelid = 'public.cash_transactions'::regclass
  ) then
    alter table public.cash_transactions
      add constraint cash_transactions_payment_id_fkey
      foreign key (payment_id) references public.payments (id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'cash_transactions_appointment_id_fkey'
      and conrelid = 'public.cash_transactions'::regclass
  ) then
    alter table public.cash_transactions
      add constraint cash_transactions_appointment_id_fkey
      foreign key (appointment_id) references public.appointments (id)
      on delete set null;
  end if;
end
$migration$;

create index if not exists cash_transactions_payment_idx
  on public.cash_transactions (payment_id);

create index if not exists cash_transactions_date_desc_idx
  on public.cash_transactions (transaction_date desc);

comment on column public.cash_transactions.payment_id is
  'Pagamento de origem quando a linha é espelho de public.payments. Nulo em entrada avulsa.';
comment on column public.cash_transactions.appointment_id is
  'Atendimento vinculado ao lançamento (facilita recálculo e exclusão atômica).';

-- 1.1 BACKFILL: liga entradas antigas de atendimento aos payments reais --------
-- Regra: mesma data (fuso do estúdio) e mesmo valor, uma única linha por
-- pagamento e apenas linhas de 'income' ainda sem vínculo. Idempotente.
with matches as (
  select
    p.id as payment_id,
    p.appointment_id,
    (
      select ct.id
      from public.cash_transactions ct
      where ct.type = 'income'
        and ct.payment_id is null
        and ct.amount = p.amount_paid
        and ct.transaction_date =
            (p.paid_at at time zone 'America/Porto_Velho')::date
      order by ct.created_at, ct.id
      limit 1
    ) as tx_id
  from public.payments p
  where p.paid_at is not null
    and coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and not exists (
      select 1
      from public.cash_transactions mirror
      where mirror.payment_id = p.id
    )
)
update public.cash_transactions ct
   set payment_id = m.payment_id,
       appointment_id = coalesce(ct.appointment_id, m.appointment_id)
  from matches m
 where ct.id = m.tx_id
   and ct.payment_id is null;

-- ============================================================================
-- 2. RLS COMPLETA PARA owner/admin NAS TABELAS FINANCEIRAS
--    (policies permissivas são somadas com OR, então as regras da cliente
--    continuam válidas em payments)
-- ============================================================================

do $policies$
declare
  v_table text;
begin
  foreach v_table in array array[
    'payments', 'cash_transactions', 'payment_receipts', 'admin_pendencies'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', v_table);
    execute format('grant all on table public.%I to service_role', v_table);

    execute format('drop policy if exists %I on public.%I', v_table || '_admin_select', v_table);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_admin_or_owner())',
      v_table || '_admin_select', v_table
    );

    execute format('drop policy if exists %I on public.%I', v_table || '_admin_insert', v_table);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.is_admin_or_owner())',
      v_table || '_admin_insert', v_table
    );

    execute format('drop policy if exists %I on public.%I', v_table || '_admin_update', v_table);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.is_admin_or_owner()) with check (public.is_admin_or_owner())',
      v_table || '_admin_update', v_table
    );

    execute format('drop policy if exists %I on public.%I', v_table || '_admin_delete', v_table);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.is_admin_or_owner())',
      v_table || '_admin_delete', v_table
    );
  end loop;
end
$policies$;

drop policy if exists admin_pendencies_staff_all on public.admin_pendencies;
create policy admin_pendencies_staff_all
on public.admin_pendencies for all
to authenticated
using (public.is_admin_or_owner())
with check (public.is_admin_or_owner());

-- ============================================================================
-- 3. RECIBO: continua imutável, MAS aceita exclusão pela RPC atômica
--    (a RPC liga a flag local por transação antes de apagar)
-- ============================================================================
create or replace function public.payment_receipts_block_changes()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('app.allow_receipt_delete', true), '') in ('on', 'true', '1') then
      return old;
    end if;

    raise exception 'RECEIPT_IMMUTABLE' using errcode = 'P0001',
      message = 'Recibo de pagamento não pode ser apagado.';
  end if;

  if new.receipt_number is distinct from old.receipt_number
     or new.receipt_code is distinct from old.receipt_code
     or new.payment_id is distinct from old.payment_id
     or new.snapshot is distinct from old.snapshot
     or new.issued_at is distinct from old.issued_at then
    raise exception 'RECEIPT_IMMUTABLE' using errcode = 'P0001',
      message = 'Recibo de pagamento não pode ser alterado.';
  end if;

  return new;
end;
$function$;

drop trigger if exists payment_receipts_immutable on public.payment_receipts;
create trigger payment_receipts_immutable
before update or delete on public.payment_receipts
for each row execute function public.payment_receipts_block_changes();

-- ============================================================================
-- 4. RPCs QUE CRIAM PAGAMENTO PASSAM A VINCULAR O ESPELHO DO CAIXA
-- ============================================================================

-- 4.1 Fechar atendimento ------------------------------------------------------
create or replace function public.admin_resolve_service_pendency(
  p_appointment_id uuid,
  p_final_status text,
  p_payment_mode text default 'none',
  p_payment_method text default null,
  p_payment_type text default 'full',
  p_amount_paid numeric default null,
  p_due_date date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_appt public.appointments%rowtype;
  v_price numeric;
  v_paid numeric := 0;
  v_pending numeric := 0;
  v_payment_id uuid;
  v_receipt jsonb;
  v_client_name text;
  v_client_phone text;
  v_channel text := 'whatsapp';
  v_client_type text;
  v_category text;
  v_studio_whatsapp text;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem fechar atendimentos.');
  end if;

  if p_final_status not in ('completed', 'no_show', 'cancelled_by_admin') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Status final inválido. Use completed, no_show ou cancelled_by_admin.');
  end if;

  if p_payment_mode not in ('pay_now', 'pay_later', 'none') then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Modo de pagamento inválido. Use pay_now, pay_later ou none.');
  end if;

  select * into v_appt from public.appointments where id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'message', 'Atendimento não encontrado.');
  end if;

  v_price := coalesce(v_appt.price_snapshot, v_appt.price, 0);
  v_client_type := case when v_appt.pre_registered_client_id is not null then 'pre_registered' else 'registered' end;

  if v_appt.client_id is not null then
    select p.full_name, p.phone into v_client_name, v_client_phone
    from public.profiles p where p.id = v_appt.client_id;
    v_channel := 'whatsapp';
  elsif v_appt.pre_registered_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_client_name, v_client_phone, v_channel
    from public.pre_registered_clients pc where pc.id = v_appt.pre_registered_client_id;
  end if;

  select coalesce(sc.name, 'Sem categoria') into v_category
  from public.services s
  left join public.service_categories sc on sc.id = s.category_id
  where s.id = v_appt.service_id;

  if p_final_status in ('no_show', 'cancelled_by_admin') then
    update public.appointments
       set status = p_final_status,
           payment_status = 'not_applicable',
           cancellation_reason = coalesce(nullif(btrim(coalesce(p_notes, '')), ''), cancellation_reason),
           updated_at = now()
     where id = v_appt.id;
  elsif p_payment_mode = 'pay_now' then
    if p_payment_method not in ('cash', 'pix', 'card') then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a forma de pagamento: cash, pix ou card.');
    end if;

    v_paid := least(v_price, greatest(0, coalesce(p_amount_paid, v_price)));
    v_pending := greatest(0, v_price - v_paid);

    insert into public.payments (
      appointment_id, client_id, pre_client_id, method, payment_type,
      status, amount_paid, amount_pending, notes, due_date
    ) values (
      v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, p_payment_method,
      case when v_pending = 0 then 'full' else 'partial' end,
      case when v_pending = 0 then 'paid' else 'pending' end,
      v_paid, v_pending, p_notes,
      case when v_pending > 0 then p_due_date else null end
    ) returning id into v_payment_id;

    if v_paid > 0 then
      insert into public.cash_transactions (
        type, category, description, amount, transaction_date, created_by,
        payment_id, appointment_id
      ) values (
        'income',
        'Atendimento',
        format('%s • %s', coalesce(nullif(v_appt.service_snapshot_name, ''), v_appt.service_name, 'Serviço'), coalesce(v_client_name, 'Cliente')),
        v_paid,
        (now() at time zone 'America/Porto_Velho')::date,
        auth.uid(),
        v_payment_id,
        v_appt.id
      );
    end if;

    v_receipt := public.issue_payment_receipt(v_payment_id);

    update public.appointments
       set status = 'completed',
           payment_status = case when v_pending = 0 then 'paid' else 'partial' end,
           payment_due_date = case when v_pending > 0 then p_due_date else null end,
           updated_at = now()
     where id = v_appt.id;
  elsif p_payment_mode = 'pay_later' then
    if p_due_date is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
        'message', 'Informe a data combinada para o pagamento.');
    end if;

    insert into public.payments (
      appointment_id, client_id, pre_client_id, method, payment_type,
      status, amount_paid, amount_pending, notes, due_date
    ) values (
      v_appt.id, v_appt.client_id, v_appt.pre_registered_client_id, null, 'deferred',
      'pending', 0, v_price, p_notes, p_due_date
    ) returning id into v_payment_id;

    update public.appointments
       set status = 'completed',
           payment_status = 'deferred',
           payment_due_date = p_due_date,
           updated_at = now()
     where id = v_appt.id;

    if p_due_date < (now() at time zone 'America/Porto_Velho')::date then
      insert into public.admin_pendencies (
        pendency_type, appointment_id, payment_id, client_id, pre_client_id,
        title, description, amount_due, due_date
      ) values (
        'deferred_payment_due', v_appt.id, v_payment_id,
        v_appt.client_id, v_appt.pre_registered_client_id,
        'Receber pagamento em outra data',
        format('%s • venceu em %s', coalesce(v_client_name, 'Cliente'), to_char(p_due_date, 'DD/MM/YYYY')),
        v_price, p_due_date
      )
      on conflict do nothing;
    end if;
  else
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters',
      'message', 'Atendimento concluído exige pay_now ou pay_later.');
  end if;

  update public.admin_pendencies
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         updated_at = now()
   where appointment_id = v_appt.id
     and pendency_type = 'service_closure'
     and status = 'open';

  select bs.phone_whatsapp into v_studio_whatsapp
  from public.business_settings bs order by bs.updated_at desc limit 1;

  return jsonb_build_object(
    'ok', true,
    'appointment_id', v_appt.id,
    'status', p_final_status,
    'payment_status', case
      when p_final_status = 'completed' and p_payment_mode = 'pay_now'
        then case when v_pending = 0 then 'paid' else 'partial' end
      when p_final_status = 'completed' and p_payment_mode = 'pay_later' then 'deferred'
      else 'not_applicable'
    end,
    'payment_id', v_payment_id,
    'receipt', v_receipt,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_client_name,
    'client_phone', v_client_phone,
    'service_name', coalesce(nullif(v_appt.service_snapshot_name, ''), v_appt.service_name, 'Serviço'),
    'service_category', v_category,
    'appointment_date', v_appt.appointment_date,
    'start_time', v_appt.start_time,
    'amount_paid', v_paid,
    'amount_pending', case when p_payment_mode = 'pay_later' then v_price else v_pending end,
    'due_date', p_due_date,
    'studio_whatsapp', v_studio_whatsapp
  );
end;
$$;

revoke execute on function public.admin_resolve_service_pendency(uuid, text, text, text, text, numeric, date, text) from public, anon;
grant execute on function public.admin_resolve_service_pendency(uuid, text, text, text, text, numeric, date, text) to authenticated, service_role;

-- 4.2 Liquidar pagamento em outra data / parcial ------------------------------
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
      insert into public.cash_transactions (
        type, category, description, amount, transaction_date, created_by,
        payment_id, appointment_id
      )
      values (
        'income',
        'Atendimento',
        format('Recebimento • %s', coalesce(v_client_name, 'Cliente')),
        v_new_paid,
        (now() at time zone 'America/Porto_Velho')::date,
        auth.uid(),
        v_payment.id,
        v_payment.appointment_id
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

-- ============================================================================
-- 5. FONTE ÚNICA DE VERDADE: admin_get_cash_overview
-- ============================================================================
create or replace function public.admin_get_cash_overview(
  p_start_date date default null,
  p_end_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text := 'America/Porto_Velho';
  v_today date := (now() at time zone 'America/Porto_Velho')::date;
  v_received numeric := 0;
  v_manual numeric := 0;
  v_expenses numeric := 0;
  v_pending numeric := 0;
  v_today_income numeric := 0;
  v_today_expenses numeric := 0;
  v_entries jsonb := '[]'::jsonb;
begin
  if not public.is_admin_or_owner() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem ver o caixa.';
  end if;

  if p_start_date is not null and p_end_date is not null and p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- 5.1 Recebidos de atendimento (payments) -----------------------------------
  select coalesce(sum(p.amount_paid), 0)
    into v_received
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p_start_date is null or (p.paid_at at time zone v_tz)::date >= p_start_date)
    and (p_end_date is null or (p.paid_at at time zone v_tz)::date <= p_end_date);

  -- 5.2 Entradas avulsas (cash_transactions sem espelho de payment) -----------
  select coalesce(sum(c.amount), 0)
    into v_manual
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- 5.3 Saídas / despesas -----------------------------------------------------
  select coalesce(sum(c.amount), 0)
    into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- 5.4 Pendências (pagamentos em outra data e parciais) ----------------------
  select coalesce(sum(p.amount_pending), 0)
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and (
      (p_start_date is null and p_end_date is null)
      or (
        coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
          between coalesce(p_start_date, date '0001-01-01')
                  and coalesce(p_end_date, date '9999-12-31')
      )
    );

  -- 5.5 Movimento de hoje -----------------------------------------------------
  select
    coalesce((
      select sum(p.amount_paid)
      from public.payments p
      where (p.paid_at at time zone v_tz)::date = v_today
        and coalesce(p.amount_paid, 0) > 0
        and p.status <> 'refunded'
    ), 0)
    + coalesce((
      select sum(c.amount)
      from public.cash_transactions c
      where c.type = 'income'
        and c.payment_id is null
        and c.transaction_date = v_today
    ), 0)
  into v_today_income;

  select coalesce(sum(c.amount), 0)
    into v_today_expenses
  from public.cash_transactions c
  where c.type = 'expense' and c.transaction_date = v_today;

  -- 5.6 Extrato unificado -----------------------------------------------------
  select coalesce(jsonb_agg(s.item order by s.sort_at desc nulls last, s.item ->> 'entry_id'), '[]'::jsonb)
    into v_entries
  from (
    select
      coalesce(p.paid_at, now()) as sort_at,
      jsonb_build_object(
        'entry_type', 'payment',
        'entry_id', p.id,
        'flow', 'received',
        'amount', round(p.amount_paid, 2),
        'date', to_char((p.paid_at at time zone v_tz)::date, 'YYYY-MM-DD'),
        'title', coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Atendimento'),
        'subtitle', coalesce(pr.full_name, pc.first_name, 'Cliente'),
        'category', 'Atendimento',
        'method', p.method,
        'receipt_code', r.receipt_code,
        'client_id', p.client_id,
        'appointment_id', p.appointment_id,
        'can_delete', true
      ) as item
    from public.payments p
    left join public.appointments a on a.id = p.appointment_id
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    left join public.payment_receipts r on r.payment_id = p.id
    where coalesce(p.amount_paid, 0) > 0
      and p.status <> 'refunded'
      and (p_start_date is null or (p.paid_at at time zone v_tz)::date >= p_start_date)
      and (p_end_date is null or (p.paid_at at time zone v_tz)::date <= p_end_date)

    union all

    select
      c.created_at as sort_at,
      jsonb_build_object(
        'entry_type', 'cash_transaction',
        'entry_id', c.id,
        'flow', 'manual_income',
        'amount', round(c.amount, 2),
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'title', c.description,
        'subtitle', 'Entrada avulsa',
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'client_id', null,
        'appointment_id', c.appointment_id,
        'can_delete', true
      ) as item
    from public.cash_transactions c
    where c.type = 'income'
      and c.payment_id is null
      and (p_start_date is null or c.transaction_date >= p_start_date)
      and (p_end_date is null or c.transaction_date <= p_end_date)

    union all

    select
      c.created_at as sort_at,
      jsonb_build_object(
        'entry_type', 'cash_transaction',
        'entry_id', c.id,
        'flow', 'expense',
        'amount', round(c.amount, 2),
        'date', to_char(c.transaction_date, 'YYYY-MM-DD'),
        'title', c.description,
        'subtitle', 'Saída / despesa',
        'category', c.category,
        'method', null,
        'receipt_code', null,
        'client_id', null,
        'appointment_id', c.appointment_id,
        'can_delete', true
      ) as item
    from public.cash_transactions c
    where c.type = 'expense'
      and (p_start_date is null or c.transaction_date >= p_start_date)
      and (p_end_date is null or c.transaction_date <= p_end_date)

    union all

    select
      coalesce(p.paid_at, p.due_date::timestamptz, now()) as sort_at,
      jsonb_build_object(
        'entry_type', 'payment',
        'entry_id', p.id,
        'flow', 'pending',
        'amount', round(p.amount_pending, 2),
        'date', to_char(coalesce(p.due_date, (p.paid_at at time zone v_tz)::date), 'YYYY-MM-DD'),
        'title', 'Pagamento pendente',
        'subtitle', coalesce(pr.full_name, pc.first_name, 'Cliente'),
        'category', 'Pendente',
        'method', p.method,
        'receipt_code', null,
        'client_id', p.client_id,
        'appointment_id', p.appointment_id,
        'can_delete', true
      ) as item
    from public.payments p
    left join public.profiles pr on pr.id = p.client_id
    left join public.pre_registered_clients pc on pc.id = p.pre_client_id
    where p.status = 'pending'
      and p.amount_pending > 0
      and (
        (p_start_date is null and p_end_date is null)
        or (
          coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
            between coalesce(p_start_date, date '0001-01-01')
                    and coalesce(p_end_date, date '9999-12-31')
        )
      )
  ) s;

  return jsonb_build_object(
    'period_start', p_start_date,
    'period_end', p_end_date,
    'summary', jsonb_build_object(
      'total_received_services', round(v_received, 2),
      'total_manual_income', round(v_manual, 2),
      'total_income', round(v_received + v_manual, 2),
      'total_expenses', round(v_expenses, 2),
      'net_balance', round(v_received + v_manual - v_expenses, 2),
      'total_pending', round(v_pending, 2),
      'today_income', round(v_today_income, 2),
      'today_expenses', round(v_today_expenses, 2),
      'today_balance', round(v_today_income - v_today_expenses, 2)
    ),
    'received_entries', v_entries,
    'entries', v_entries
  );
end;
$$;

revoke execute on function public.admin_get_cash_overview(date, date) from public, anon;
grant execute on function public.admin_get_cash_overview(date, date) to authenticated, service_role;

-- ============================================================================
-- 6. EXCLUSÃO ATÔMICA COM SINCRONIZAÇÃO TOTAL
-- ============================================================================
create or replace function public.admin_delete_financial_entry(
  p_entry_type text,
  p_entry_id uuid,
  p_reason text default 'Excluído pelo administrador no Extrato Geral'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := lower(btrim(coalesce(p_entry_type, '')));
  v_id uuid := p_entry_id;
  v_reason text := coalesce(
    nullif(btrim(coalesce(p_reason, '')), ''),
    'Excluído pelo administrador no Extrato Geral'
  );
  v_payment public.payments%rowtype;
  v_tx public.cash_transactions%rowtype;
  v_appt public.appointments%rowtype;
  v_client_label text := 'Cliente';
  v_service_label text := 'Atendimento';
  v_removed numeric := 0;
  v_paid_total numeric := 0;
  v_price numeric := 0;
  v_new_status text;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Apenas owner ou admin podem excluir lançamentos financeiros.' using errcode = '42501';
  end if;

  if v_type not in ('payment', 'cash_transaction') then
    raise exception 'Tipo de lançamento inválido. Use payment ou cash_transaction.' using errcode = '22023';
  end if;

  if p_entry_id is null then
    raise exception 'Informe o lançamento que será excluído.' using errcode = '22023';
  end if;

  -- ---------------------------------------------------------------------------
  -- CASO B — Lançamento do caixa (entrada avulsa ou despesa)
  -- ---------------------------------------------------------------------------
  if v_type = 'cash_transaction' then
    select * into v_tx
    from public.cash_transactions
    where id = v_id
    for update;

    if not found then
      raise exception 'Lançamento do caixa não encontrado.' using errcode = 'P0001';
    end if;

    if v_tx.payment_id is not null then
      -- Espelho de pagamento: usa a mesma rotina atômica do Caso A.
      v_id := v_tx.payment_id;
      v_type := 'payment';
    else
      v_removed := v_tx.amount;

      insert into public.system_archives (
        archive_category, source_table, source_record_id, owner_user_id,
        client_display_label, title, subtitle, original_status, archive_reason,
        amount_snapshot, reference_date, payload, archived_by
      ) values (
        'payment_record', 'cash_transactions', v_tx.id, null,
        'Caixa do estúdio',
        case when v_tx.type = 'expense' then 'Despesa' else 'Entrada avulsa' end
          || ' • ' || v_tx.category,
        v_tx.description,
        'deleted_from_cash',
        v_reason,
        v_tx.amount,
        v_tx.transaction_date::timestamptz,
        jsonb_build_object(
          'type', v_tx.type,
          'category', v_tx.category,
          'description', v_tx.description,
          'amount', v_tx.amount,
          'transaction_date', v_tx.transaction_date,
          'payment_id', v_tx.payment_id,
          'appointment_id', v_tx.appointment_id,
          'created_by', v_tx.created_by,
          'created_at', v_tx.created_at,
          'reason', v_reason
        ),
        auth.uid()
      )
      on conflict (source_table, source_record_id, archive_category) do update
        set payload = excluded.payload,
            archive_reason = excluded.archive_reason,
            amount_snapshot = excluded.amount_snapshot,
            archived_by = excluded.archived_by,
            archived_at = now();

      insert into public.audit_logs (user_id, action, resource, details)
      values (
        auth.uid(),
        'admin_deleted_cash_transaction',
        'cash_transactions',
        jsonb_build_object(
          'entry_id', v_tx.id,
          'type', v_tx.type,
          'category', v_tx.category,
          'description', v_tx.description,
          'amount', v_tx.amount,
          'transaction_date', v_tx.transaction_date,
          'reason', v_reason
        )
      );

      delete from public.cash_transactions where id = v_tx.id;

      return jsonb_build_object(
        'deleted', true,
        'entry_type', 'cash_transaction',
        'entry_id', v_tx.id,
        'removed_amount', round(v_removed, 2),
        'updated_overview', public.admin_get_cash_overview(null, null)
      );
    end if;
  end if;

  -- ---------------------------------------------------------------------------
  -- CASO A — Pagamento (aba Recebidos)
  -- ---------------------------------------------------------------------------
  select * into v_payment
  from public.payments
  where id = v_id
  for update;

  if not found then
    raise exception 'Lançamento de pagamento não encontrado.' using errcode = 'P0001';
  end if;

  if v_payment.appointment_id is not null then
    select * into v_appt
    from public.appointments
    where id = v_payment.appointment_id;
  end if;

  if v_payment.client_id is not null then
    select coalesce(nullif(btrim(p.full_name), ''), 'Cliente')
      into v_client_label
    from public.profiles p
    where p.id = v_payment.client_id;
  elsif v_payment.pre_client_id is not null then
    select coalesce(nullif(btrim(pc.first_name), ''), 'Cliente')
      into v_client_label
    from public.pre_registered_clients pc
    where pc.id = v_payment.pre_client_id;
  end if;

  v_service_label := coalesce(
    nullif(v_appt.service_snapshot_name, ''),
    nullif(v_appt.service_name, ''),
    'Atendimento'
  );
  v_removed := coalesce(v_payment.amount_paid, 0);

  insert into public.system_archives (
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, title, subtitle, original_status, archive_reason,
    amount_snapshot, reference_date, payload, archived_by
  ) values (
    'payment_record', 'payments', v_payment.id, v_payment.client_id,
    coalesce(v_client_label, 'Cliente'),
    'Pagamento • ' || v_service_label,
    to_char(coalesce(v_payment.paid_at, now()) at time zone 'America/Porto_Velho', 'DD/MM/YYYY HH24:MI')
      || ' • ' || coalesce(v_payment.method, 'sem forma'),
    'deleted_from_cash',
    v_reason,
    v_removed,
    coalesce(v_payment.paid_at, now()),
    jsonb_build_object(
      'payment_id', v_payment.id,
      'appointment_id', v_payment.appointment_id,
      'client_id', v_payment.client_id,
      'pre_client_id', v_payment.pre_client_id,
      'client_label', v_client_label,
      'service_label', v_service_label,
      'method', v_payment.method,
      'payment_type', v_payment.payment_type,
      'status', v_payment.status,
      'amount_paid', v_payment.amount_paid,
      'amount_pending', v_payment.amount_pending,
      'paid_at', v_payment.paid_at,
      'due_date', v_payment.due_date,
      'notes', v_payment.notes,
      'reason', v_reason
    ),
    auth.uid()
  )
  on conflict (source_table, source_record_id, archive_category) do update
    set payload = excluded.payload,
        archive_reason = excluded.archive_reason,
        amount_snapshot = excluded.amount_snapshot,
        archived_by = excluded.archived_by,
        archived_at = now();

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    auth.uid(),
    'admin_deleted_payment',
    'payments',
    jsonb_build_object(
      'payment_id', v_payment.id,
      'appointment_id', v_payment.appointment_id,
      'client_id', v_payment.client_id,
      'client_label', v_client_label,
      'service_label', v_service_label,
      'method', v_payment.method,
      'status', v_payment.status,
      'amount_paid', v_payment.amount_paid,
      'amount_pending', v_payment.amount_pending,
      'paid_at', v_payment.paid_at,
      'reason', v_reason
    )
  );

  -- Libera a exclusão do recibo apenas nesta transação.
  perform set_config('app.allow_receipt_delete', 'on', true);

  -- 1) Espelhos vinculados.
  delete from public.cash_transactions where payment_id = v_payment.id;

  -- 2) Fallback para espelho legado sem payment_id (no máximo 1 linha).
  if v_payment.appointment_id is not null then
    delete from public.cash_transactions
     where id = (
       select ct.id
       from public.cash_transactions ct
       where ct.type = 'income'
         and ct.payment_id is null
         and ct.amount = v_payment.amount_paid
         and ct.transaction_date =
             (coalesce(v_payment.paid_at, now()) at time zone 'America/Porto_Velho')::date
       order by ct.created_at, ct.id
       limit 1
     );
  end if;

  -- 3) Recibos e pendências do pagamento.
  delete from public.payment_receipts where payment_id = v_payment.id;
  delete from public.admin_pendencies where payment_id = v_payment.id;

  -- 4) O pagamento.
  delete from public.payments where id = v_payment.id;

  perform set_config('app.allow_receipt_delete', 'off', true);

  -- 5) Recalcula o agendamento vinculado.
  if v_payment.appointment_id is not null then
    select coalesce(sum(p.amount_paid), 0)
      into v_paid_total
    from public.payments p
    where p.appointment_id = v_payment.appointment_id
      and p.status <> 'refunded';

    v_price := coalesce(v_appt.price_snapshot, v_appt.price, 0);

    if v_paid_total <= 0 then
      v_new_status := 'unpaid';
      update public.appointments
         set payment_status = 'unpaid',
             payment_due_date = null,
             updated_at = now()
       where id = v_payment.appointment_id;
    elsif v_paid_total < v_price then
      v_new_status := 'partial';
      update public.appointments
         set payment_status = 'partial',
             updated_at = now()
       where id = v_payment.appointment_id;
    else
      v_new_status := 'paid';
      update public.appointments
         set payment_status = 'paid',
             updated_at = now()
       where id = v_payment.appointment_id;
    end if;
  end if;

  return jsonb_build_object(
    'deleted', true,
    'entry_type', 'payment',
    'entry_id', v_payment.id,
    'removed_amount', round(v_removed, 2),
    'appointment_id', v_payment.appointment_id,
    'appointment_payment_status', v_new_status,
    'updated_overview', public.admin_get_cash_overview(null, null)
  );
end;
$$;

revoke execute on function public.admin_delete_financial_entry(text, uuid, text) from public, anon;
grant execute on function public.admin_delete_financial_entry(text, uuid, text) to authenticated, service_role;

-- ============================================================================
-- 7. DASHBOARD COM A MESMA REGRA (sem somar payments duas vezes)
-- ============================================================================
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
  v_tz text := 'America/Porto_Velho';
  v_services numeric := 0;
  v_manual numeric := 0;
  v_expenses numeric := 0;
  v_pending numeric := 0;
  v_payments_count integer := 0;
  v_completed integer := 0;
begin
  if not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem ver as métricas do painel.';
  end if;

  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- Recebido de atendimento: dinheiro que entrou em payments.
  select
    coalesce(sum(p.amount_paid), 0),
    count(*)
  into v_services, v_payments_count
  from public.payments p
  where p.paid_at is not null
    and coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between p_start_date and p_end_date;

  -- Entradas avulsas: cash_transactions que NÃO são espelho de payment.
  select coalesce(sum(c.amount), 0)
  into v_manual
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and c.transaction_date between p_start_date and p_end_date;

  -- Despesas.
  select coalesce(sum(c.amount), 0)
  into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and c.transaction_date between p_start_date and p_end_date;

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

  return jsonb_build_object(
    'period_start', p_start_date,
    'period_end', p_end_date,
    'total_revenue', round(v_services + v_manual, 2),
    'completed_appointments', v_completed,
    'payments_count', v_payments_count,
    'total_pending', round(v_pending, 2),
    'cash_income', round(v_manual, 2),
    'cash_expense', round(v_expenses, 2),
    'cash_balance', round(v_services + v_manual - v_expenses, 2),
    'total_received_services', round(v_services, 2),
    'total_manual_income', round(v_manual, 2),
    'total_income', round(v_services + v_manual, 2),
    'total_expenses', round(v_expenses, 2),
    'net_balance', round(v_services + v_manual - v_expenses, 2)
  );
end;
$$;

revoke execute on function public.get_dashboard_metrics(date, date) from public, anon;
grant execute on function public.get_dashboard_metrics(date, date) to authenticated, service_role;

-- ============================================================================
-- 8. REALTIME (sincronização instantânea entre abas e dispositivos)
-- ============================================================================
alter table public.payments replica identity full;
alter table public.cash_transactions replica identity full;

do $realtime$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'payments'
  ) then
    execute 'alter publication supabase_realtime add table public.payments';
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'cash_transactions'
  ) then
    execute 'alter publication supabase_realtime add table public.cash_transactions';
  end if;
end
$realtime$;

-- ============================================================================
-- Fim
-- ============================================================================
