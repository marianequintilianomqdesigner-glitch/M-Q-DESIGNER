-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Consolidação pré-deploy: financeiro (Caixa/Extrato/Dashboard), perfil e login
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS.
-- Não apaga dados. Só consolida estrutura, políticas, grants e RPCs.
--
-- Ordem:
--   0. Helpers de papel
--   1. Colunas e chaves estrangeiras do caixa
--   2. Realtime (REPLICA IDENTITY FULL + publication)
--   3. RPCs financeiras (overview, exclusão atômica, métricas)
--   4. RLS + políticas (financeiro, perfil, documentos legais)
--   5. Grants (menor privilégio: anon não lê financeiro nem perfis)
-- ============================================================================

-- ============================================================================
-- 0. HELPERS DE PAPEL
-- ============================================================================
-- Fonte de verdade única para staff. SECURITY DEFINER evita recursão de RLS
-- em public.profiles. A variante is_owner_or_admin é mantida para compatibilidade.
create or replace function public.is_admin_or_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.role in ('owner', 'admin')
      and coalesce(p.is_active, true) = true
  );
$$;

create or replace function public.is_owner_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin_or_owner();
$$;

revoke execute on function public.is_admin_or_owner() from public, anon;
revoke execute on function public.is_owner_or_admin() from public, anon;
grant execute on function public.is_admin_or_owner() to authenticated, service_role;
grant execute on function public.is_owner_or_admin() to authenticated, service_role;

-- ============================================================================
-- 1. CAIXA: COLUNAS E CHAVES ESTRANGEIRAS
-- ============================================================================
alter table public.cash_transactions
  add column if not exists payment_id uuid;
alter table public.cash_transactions
  add column if not exists appointment_id uuid;

-- payment_id -> payments(id) ON DELETE CASCADE (remover o pagamento remove o espelho).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'cash_transactions_payment_id_fkey'
      and conrelid = 'public.cash_transactions'::regclass
  ) then
    alter table public.cash_transactions
      add constraint cash_transactions_payment_id_fkey
      foreign key (payment_id) references public.payments (id) on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'cash_transactions_appointment_id_fkey'
      and conrelid = 'public.cash_transactions'::regclass
  ) then
    alter table public.cash_transactions
      add constraint cash_transactions_appointment_id_fkey
      foreign key (appointment_id) references public.appointments (id) on delete set null;
  end if;
end;
$$;

create index if not exists cash_transactions_payment_id_idx
  on public.cash_transactions (payment_id);
create index if not exists cash_transactions_appointment_id_idx
  on public.cash_transactions (appointment_id);
create index if not exists cash_transactions_date_idx
  on public.cash_transactions (transaction_date, type);
create index if not exists payments_paid_at_idx
  on public.payments (paid_at);
create index if not exists payments_appointment_id_idx
  on public.payments (appointment_id);

-- ============================================================================
-- 2. REALTIME
-- ============================================================================
alter table public.payments replica identity full;
alter table public.cash_transactions replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'payments'
  ) then
    alter publication supabase_realtime add table public.payments;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'cash_transactions'
  ) then
    alter publication supabase_realtime add table public.cash_transactions;
  end if;
end;
$$;

-- ============================================================================
-- 3. RPCS FINANCEIRAS
-- ============================================================================

-- 3.1 Visão do caixa: pagamentos + entradas avulsas - despesas, sem duplicar.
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
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem ver o caixa.';
  end if;

  if p_start_date is not null and p_end_date is not null and p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- Recebidos de atendimento.
  select coalesce(sum(p.amount_paid), 0)
    into v_received
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p_start_date is null or (p.paid_at at time zone v_tz)::date >= p_start_date)
    and (p_end_date is null or (p.paid_at at time zone v_tz)::date <= p_end_date);

  -- Entradas avulsas: só caixa sem espelho de pagamento.
  select coalesce(sum(c.amount), 0)
    into v_manual
  from public.cash_transactions c
  where c.type = 'income'
    and c.payment_id is null
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- Despesas.
  select coalesce(sum(c.amount), 0)
    into v_expenses
  from public.cash_transactions c
  where c.type = 'expense'
    and (p_start_date is null or c.transaction_date >= p_start_date)
    and (p_end_date is null or c.transaction_date <= p_end_date);

  -- Pendências.
  select coalesce(sum(p.amount_pending), 0)
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and (
      (p_start_date is null and p_end_date is null)
      or coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
         between coalesce(p_start_date, date '0001-01-01')
             and coalesce(p_end_date, date '9999-12-31')
    );

  -- Movimento de hoje.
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
  where c.type = 'expense'
    and c.transaction_date = v_today;

  -- Extrato unificado.
  select coalesce(
           jsonb_agg(s.item order by s.sort_at desc nulls last, s.item ->> 'entry_id'),
           '[]'::jsonb
         )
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
        or coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
           between coalesce(p_start_date, date '0001-01-01')
               and coalesce(p_end_date, date '9999-12-31')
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

-- 3.2 Exclusão atômica de lançamento (pagamento ou caixa).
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
  v_target_appt uuid;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Apenas owner ou admin podem excluir lançamentos financeiros.'
      using errcode = '42501';
  end if;

  if v_type not in ('payment', 'cash_transaction') then
    raise exception 'Tipo de lançamento inválido. Use payment ou cash_transaction.'
      using errcode = '22023';
  end if;

  if p_entry_id is null then
    raise exception 'Informe o lançamento que será excluído.' using errcode = '22023';
  end if;

  -- CASO B — lançamento do caixa.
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

  -- CASO A — pagamento (aba Recebidos).
  select * into v_payment
  from public.payments
  where id = v_id
  for update;

  if not found then
    raise exception 'Lançamento de pagamento não encontrado.' using errcode = 'P0001';
  end if;

  v_target_appt := v_payment.appointment_id;

  if v_target_appt is not null then
    select * into v_appt
    from public.appointments
    where id = v_target_appt;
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
    to_char(
      coalesce(v_payment.paid_at, now()) at time zone 'America/Porto_Velho',
      'DD/MM/YYYY HH24:MI'
    ) || ' • ' || coalesce(v_payment.method, 'sem forma'),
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

  -- 1) Espelhos vinculados pelo payment_id.
  delete from public.cash_transactions where payment_id = v_payment.id;

  -- 2) Fallback para espelho legado sem payment_id.
  --    Só aceita linha do MESMO agendamento (ou sem agendamento), mesmo valor
  --    e mesma data. Nunca apaga entrada avulsa de outro atendimento.
  if v_target_appt is not null then
    delete from public.cash_transactions
     where id = (
       select ct.id
       from public.cash_transactions ct
       where ct.type = 'income'
         and ct.payment_id is null
         and (ct.appointment_id = v_target_appt or ct.appointment_id is null)
         and ct.amount = coalesce(v_payment.amount_paid, 0)
         and ct.transaction_date =
             (coalesce(v_payment.paid_at, now()) at time zone 'America/Porto_Velho')::date
       order by
         case when ct.appointment_id = v_target_appt then 0 else 1 end,
         ct.created_at,
         ct.id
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
  if v_target_appt is not null then
    select coalesce(sum(p.amount_paid), 0)
      into v_paid_total
    from public.payments p
    where p.appointment_id = v_target_appt
      and p.status <> 'refunded';

    v_price := coalesce(v_appt.price_snapshot, v_appt.price, 0);

    if v_paid_total <= 0 then
      v_new_status := 'unpaid';
      update public.appointments
         set payment_status = 'unpaid',
             payment_due_date = null,
             updated_at = now()
       where id = v_target_appt;
    elsif v_paid_total < v_price then
      v_new_status := 'partial';
      update public.appointments
         set payment_status = 'partial',
             updated_at = now()
       where id = v_target_appt;
    else
      v_new_status := 'paid';
      update public.appointments
         set payment_status = 'paid',
             updated_at = now()
       where id = v_target_appt;
    end if;
  end if;

  return jsonb_build_object(
    'deleted', true,
    'entry_type', 'payment',
    'entry_id', v_payment.id,
    'removed_amount', round(v_removed, 2),
    'appointment_id', v_target_appt,
    'appointment_payment_status', v_new_status,
    'updated_overview', public.admin_get_cash_overview(null, null)
  );
end;
$$;

-- 3.3 Métricas do painel: mesma regra do caixa, sem duplicidade.
create or replace function public.get_dashboard_metrics(
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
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
  if not public.is_admin_or_owner() then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin podem ver as métricas do painel.';
  end if;

  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  -- Recebido de atendimento.
  select coalesce(sum(p.amount_paid), 0), count(*)
    into v_services, v_payments_count
  from public.payments p
  where coalesce(p.amount_paid, 0) > 0
    and p.status <> 'refunded'
    and (p.paid_at at time zone v_tz)::date between p_start_date and p_end_date;

  -- Entradas avulsas: só caixa sem espelho de pagamento.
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

  -- Pendências: mesma expressão de data do caixa.
  select coalesce(sum(p.amount_pending), 0)
    into v_pending
  from public.payments p
  where p.status = 'pending'
    and p.amount_pending > 0
    and coalesce(p.due_date, (p.paid_at at time zone v_tz)::date)
        between p_start_date and p_end_date;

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

revoke execute on function public.admin_get_cash_overview(date, date) from public, anon;
revoke execute on function public.admin_delete_financial_entry(text, uuid, text) from public, anon;
revoke execute on function public.get_dashboard_metrics(date, date) from public, anon;
grant execute on function public.admin_get_cash_overview(date, date) to authenticated, service_role;
grant execute on function public.admin_delete_financial_entry(text, uuid, text) to authenticated, service_role;
grant execute on function public.get_dashboard_metrics(date, date) to authenticated, service_role;

-- ============================================================================
-- 4. RLS + POLÍTICAS
-- ============================================================================
alter table public.payments enable row level security;
alter table public.cash_transactions enable row level security;
alter table public.payment_receipts enable row level security;
alter table public.admin_pendencies enable row level security;
alter table public.profiles enable row level security;
alter table public.legal_documents enable row level security;
alter table public.privacy_policy_clauses enable row level security;

-- Remove políticas antigas (duplicadas) antes de recriar o conjunto único.
drop policy if exists payments_select_staff on public.payments;
drop policy if exists payments_insert_staff on public.payments;
drop policy if exists payments_update_staff on public.payments;
drop policy if exists payments_delete_staff on public.payments;
drop policy if exists payments_admin_select on public.payments;
drop policy if exists payments_admin_insert on public.payments;
drop policy if exists payments_admin_update on public.payments;
drop policy if exists payments_admin_delete on public.payments;
drop policy if exists payments_select_own on public.payments;

drop policy if exists cash_transactions_select_staff on public.cash_transactions;
drop policy if exists cash_transactions_insert_staff on public.cash_transactions;
drop policy if exists cash_transactions_update_staff on public.cash_transactions;
drop policy if exists cash_transactions_delete_staff on public.cash_transactions;
drop policy if exists cash_transactions_admin_select on public.cash_transactions;
drop policy if exists cash_transactions_admin_insert on public.cash_transactions;
drop policy if exists cash_transactions_admin_update on public.cash_transactions;
drop policy if exists cash_transactions_admin_delete on public.cash_transactions;

drop policy if exists payment_receipts_select_staff on public.payment_receipts;
drop policy if exists payment_receipts_insert_staff on public.payment_receipts;
drop policy if exists payment_receipts_select_own on public.payment_receipts;
drop policy if exists payment_receipts_admin_select on public.payment_receipts;
drop policy if exists payment_receipts_admin_insert on public.payment_receipts;
drop policy if exists payment_receipts_admin_update on public.payment_receipts;
drop policy if exists payment_receipts_admin_delete on public.payment_receipts;

drop policy if exists admin_pendencies_staff_all on public.admin_pendencies;
drop policy if exists admin_pendencies_admin_select on public.admin_pendencies;
drop policy if exists admin_pendencies_admin_insert on public.admin_pendencies;
drop policy if exists admin_pendencies_admin_update on public.admin_pendencies;
drop policy if exists admin_pendencies_admin_delete on public.admin_pendencies;

drop policy if exists profiles_select_owner_admin on public.profiles;

-- 4.1 payments: staff gerencia; cliente vê só os próprios pagos.
create policy payments_staff_select on public.payments
for select to authenticated using (public.is_admin_or_owner());
create policy payments_staff_insert on public.payments
for insert to authenticated with check (public.is_admin_or_owner());
create policy payments_staff_update on public.payments
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy payments_staff_delete on public.payments
for delete to authenticated using (public.is_admin_or_owner());
create policy payments_self_select on public.payments
for select to authenticated
using (client_id = (select auth.uid()) and status = 'paid');

-- 4.2 cash_transactions: exclusivo do staff.
create policy cash_transactions_staff_select on public.cash_transactions
for select to authenticated using (public.is_admin_or_owner());
create policy cash_transactions_staff_insert on public.cash_transactions
for insert to authenticated with check (public.is_admin_or_owner());
create policy cash_transactions_staff_update on public.cash_transactions
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy cash_transactions_staff_delete on public.cash_transactions
for delete to authenticated using (public.is_admin_or_owner());

-- 4.3 payment_receipts: staff gerencia; cliente vê só os próprios.
create policy payment_receipts_staff_select on public.payment_receipts
for select to authenticated using (public.is_admin_or_owner());
create policy payment_receipts_staff_insert on public.payment_receipts
for insert to authenticated with check (public.is_admin_or_owner());
create policy payment_receipts_staff_update on public.payment_receipts
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy payment_receipts_staff_delete on public.payment_receipts
for delete to authenticated using (public.is_admin_or_owner());
create policy payment_receipts_self_select on public.payment_receipts
for select to authenticated using (client_id = (select auth.uid()));

-- 4.4 admin_pendencies: exclusivo do staff.
create policy admin_pendencies_staff_select on public.admin_pendencies
for select to authenticated using (public.is_admin_or_owner());
create policy admin_pendencies_staff_insert on public.admin_pendencies
for insert to authenticated with check (public.is_admin_or_owner());
create policy admin_pendencies_staff_update on public.admin_pendencies
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy admin_pendencies_staff_delete on public.admin_pendencies
for delete to authenticated using (public.is_admin_or_owner());

-- 4.5 profiles: leitura do próprio registro + gestão completa do staff.
-- (as políticas do próprio usuário já existem e são mantidas)
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
for select to authenticated using ((select auth.uid()) = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
for update to authenticated
using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy profiles_staff_select on public.profiles
for select to authenticated using (public.is_admin_or_owner());
create policy profiles_staff_insert on public.profiles
for insert to authenticated with check (public.is_admin_or_owner());
create policy profiles_staff_update on public.profiles
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy profiles_staff_delete on public.profiles
for delete to authenticated using (public.is_admin_or_owner());

-- 4.6 documentos legais: leitura pública do vigente + gestão do staff.
drop policy if exists legal_documents_manage_owner_admin on public.legal_documents;
drop policy if exists legal_documents_select_current_public on public.legal_documents;
create policy legal_documents_select_current_public on public.legal_documents
for select to anon, authenticated using (is_current = true);
create policy legal_documents_staff_select on public.legal_documents
for select to authenticated using (public.is_admin_or_owner());
create policy legal_documents_staff_insert on public.legal_documents
for insert to authenticated with check (public.is_admin_or_owner());
create policy legal_documents_staff_update on public.legal_documents
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy legal_documents_staff_delete on public.legal_documents
for delete to authenticated using (public.is_admin_or_owner());

drop policy if exists privacy_policy_clauses_manage_owner_admin on public.privacy_policy_clauses;
drop policy if exists privacy_policy_clauses_select_active_public on public.privacy_policy_clauses;
create policy privacy_policy_clauses_select_active_public on public.privacy_policy_clauses
for select to anon, authenticated using (is_active = true);
create policy privacy_policy_clauses_staff_select on public.privacy_policy_clauses
for select to authenticated using (public.is_admin_or_owner());
create policy privacy_policy_clauses_staff_insert on public.privacy_policy_clauses
for insert to authenticated with check (public.is_admin_or_owner());
create policy privacy_policy_clauses_staff_update on public.privacy_policy_clauses
for update to authenticated
using (public.is_admin_or_owner()) with check (public.is_admin_or_owner());
create policy privacy_policy_clauses_staff_delete on public.privacy_policy_clauses
for delete to authenticated using (public.is_admin_or_owner());

-- ============================================================================
-- 5. GRANTS (menor privilégio)
-- ============================================================================
-- anon não tem nada em financeiro nem em perfis.
revoke all on table public.payments from anon;
revoke all on table public.cash_transactions from anon;
revoke all on table public.payment_receipts from anon;
revoke all on table public.admin_pendencies from anon;
revoke all on table public.profiles from anon;

grant select, insert, update, delete on table public.payments to authenticated;
grant select, insert, update, delete on table public.cash_transactions to authenticated;
grant select, insert, update, delete on table public.payment_receipts to authenticated;
grant select, insert, update, delete on table public.admin_pendencies to authenticated;
grant select, insert, update, delete on table public.profiles to authenticated;

grant all on table public.payments to service_role;
grant all on table public.cash_transactions to service_role;
grant all on table public.payment_receipts to service_role;
grant all on table public.admin_pendencies to service_role;
grant all on table public.profiles to service_role;

-- Documentos legais: anon lê, staff gerencia.
grant select on table public.legal_documents to anon, authenticated;
grant insert, update, delete on table public.legal_documents to authenticated;
grant all on table public.legal_documents to service_role;

grant select on table public.privacy_policy_clauses to anon, authenticated;
grant insert, update, delete on table public.privacy_policy_clauses to authenticated;
grant all on table public.privacy_policy_clauses to service_role;

-- Perfil/WhatsApp/identidade: RPCs e tabela.
revoke execute on function public.check_identity_access(text, text, text, text) from public;
grant execute on function public.check_identity_access(text, text, text, text) to anon, authenticated, service_role;

revoke execute on function public.get_my_whatsapp_verification_status() from public, anon;
grant execute on function public.get_my_whatsapp_verification_status() to authenticated, service_role;

-- ============================================================================
-- 6. PROTEÇÃO DAS COLUNAS SENSÍVEIS DO PERFIL
-- ============================================================================
-- O cliente autenticado edita o próprio perfil: full_name, phone e email.
-- Estas colunas ficam bloqueadas para quem não é staff nem backend:
--   role, is_active, account_status, cpf, blocked_*, first_login_completed_at,
--   whatsapp_verified_phone e a confirmação do WhatsApp.
-- whatsapp_verified / whatsapp_verified_at só podem CAIR (false / null), o que
-- permite a reverificação automática quando o telefone muda.
-- SECURITY INVOKER de propósito: se fosse DEFINER, current_user viraria o dono
-- da função e o bloqueio nunca valeria. O staff continua livre (RPCs e painel).
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_backend boolean;
begin
  if new.id is distinct from old.id then
    raise exception 'O identificador do perfil não pode ser alterado.'
      using errcode = '42501';
  end if;

  v_backend := current_user in (
    'postgres', 'supabase_admin', 'supabase_auth_admin',
    'service_role', 'supabase_storage_admin'
  );

  -- Backend e staff mudam qualquer coluna.
  if v_backend or public.is_admin_or_owner() then
    return new;
  end if;

  if new.role is distinct from old.role then
    raise exception 'Somente o backend pode alterar o papel (role) do usuário.'
      using errcode = '42501';
  end if;

  if new.is_active is distinct from old.is_active
     or new.account_status is distinct from old.account_status
     or new.cpf is distinct from old.cpf
     or new.blocked_until is distinct from old.blocked_until
     or new.blocked_clause_code is distinct from old.blocked_clause_code
     or new.blocked_reason_note is distinct from old.blocked_reason_note
     or new.blocked_at is distinct from old.blocked_at
     or new.blocked_by is distinct from old.blocked_by
     or new.first_login_completed_at is distinct from old.first_login_completed_at
     or new.whatsapp_verified_phone is distinct from old.whatsapp_verified_phone
  then
    raise exception 'Estes dados da conta só podem ser alterados pelo estúdio.'
      using errcode = '42501';
  end if;

  -- Confirmação de WhatsApp: o cliente nunca liga; só desliga (reverificação).
  if new.whatsapp_verified is distinct from old.whatsapp_verified
     or new.whatsapp_verified_at is distinct from old.whatsapp_verified_at then
    if coalesce(new.whatsapp_verified, false) = true
       or new.whatsapp_verified_at is not null then
      raise exception 'Somente o estúdio pode confirmar o WhatsApp da conta.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function public.protect_profile_privileges() from public, anon, authenticated;
