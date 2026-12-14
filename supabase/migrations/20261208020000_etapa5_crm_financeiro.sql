-- ============================================================================
-- M&Q DESIGNER — Etapa 5: CRM, pagamentos manuais e caixa do estúdio
--
-- Cria SOMENTE o que ainda não existe no banco (auditado em 08/12/2026:
-- não havia tabela de pagamentos, caixa ou anotações de cliente).
-- Nada aqui duplica appointments, profiles, pre_registered_clients,
-- notification_events ou audit_logs.
--
-- Replayável: CREATE TABLE IF NOT EXISTS, DROP POLICY IF EXISTS e
-- CREATE OR REPLACE FUNCTION.
-- Depende de: 20261207010000 (profiles, is_owner_or_admin).
-- ============================================================================

-- 1. TABELAS -----------------------------------------------------------------
create table if not exists public.client_notes (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.profiles (id) on delete cascade,
  author_id uuid references public.profiles (id),
  note_text text not null,
  is_pinned boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid references public.appointments (id) on delete set null,
  client_id uuid references public.profiles (id) on delete set null,
  method text not null check (method in ('cash', 'pix', 'card')),
  payment_type text not null check (payment_type in ('full', 'partial', 'deposit')),
  status text not null default 'paid' check (status in ('paid', 'pending', 'refunded')),
  amount_paid numeric(10, 2) not null check (amount_paid >= 0),
  amount_pending numeric(10, 2) not null default 0.00 check (amount_pending >= 0),
  notes text,
  paid_at timestamptz not null default now()
);

create table if not exists public.cash_transactions (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('income', 'expense')),
  category text not null,
  description text not null,
  amount numeric(10, 2) not null check (amount > 0),
  transaction_date date not null default current_date,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);

-- 2. ÍNDICES DE APOIO --------------------------------------------------------
create index if not exists client_notes_client_idx
  on public.client_notes (client_id, created_at desc);

create index if not exists client_notes_pinned_idx
  on public.client_notes (client_id, created_at desc)
  where is_pinned;

create index if not exists payments_client_idx
  on public.payments (client_id, paid_at desc);

create index if not exists payments_paid_at_idx
  on public.payments (status, paid_at desc);

create index if not exists payments_appointment_idx
  on public.payments (appointment_id);

create index if not exists cash_transactions_date_idx
  on public.cash_transactions (transaction_date desc, type);

-- 3. RLS ---------------------------------------------------------------------
alter table public.client_notes enable row level security;
alter table public.payments enable row level security;
alter table public.cash_transactions enable row level security;

revoke all on table public.client_notes from anon, authenticated;
revoke all on table public.payments from anon, authenticated;
revoke all on table public.cash_transactions from anon, authenticated;

-- client_notes: nenhum acesso para 'client'. Só owner/admin.
grant select, insert, update, delete on table public.client_notes to authenticated;
grant all on table public.client_notes to service_role;

-- payments: a cliente só LÊ o próprio extrato (status 'paid'); escrita só staff.
grant select, insert, update, delete on table public.payments to authenticated;
grant all on table public.payments to service_role;

-- cash_transactions: caixa geral é exclusivo de owner/admin.
grant select, insert, update, delete on table public.cash_transactions to authenticated;
grant all on table public.cash_transactions to service_role;

drop policy if exists client_notes_select_staff on public.client_notes;
create policy client_notes_select_staff
on public.client_notes for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists client_notes_insert_staff on public.client_notes;
create policy client_notes_insert_staff
on public.client_notes for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists client_notes_update_staff on public.client_notes;
create policy client_notes_update_staff
on public.client_notes for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists client_notes_delete_staff on public.client_notes;
create policy client_notes_delete_staff
on public.client_notes for delete
to authenticated
using (public.is_owner_or_admin());

drop policy if exists payments_select_own on public.payments;
create policy payments_select_own
on public.payments for select
to authenticated
using (client_id = (select auth.uid()) and status = 'paid');

drop policy if exists payments_select_staff on public.payments;
create policy payments_select_staff
on public.payments for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists payments_insert_staff on public.payments;
create policy payments_insert_staff
on public.payments for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists payments_update_staff on public.payments;
create policy payments_update_staff
on public.payments for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists payments_delete_staff on public.payments;
create policy payments_delete_staff
on public.payments for delete
to authenticated
using (public.is_owner_or_admin());

drop policy if exists cash_transactions_select_staff on public.cash_transactions;
create policy cash_transactions_select_staff
on public.cash_transactions for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists cash_transactions_insert_staff on public.cash_transactions;
create policy cash_transactions_insert_staff
on public.cash_transactions for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists cash_transactions_update_staff on public.cash_transactions;
create policy cash_transactions_update_staff
on public.cash_transactions for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists cash_transactions_delete_staff on public.cash_transactions;
create policy cash_transactions_delete_staff
on public.cash_transactions for delete
to authenticated
using (public.is_owner_or_admin());

-- 4. RPC DO PAINEL -----------------------------------------------------------
-- Consolida, em uma leitura só, o que o dashboard precisa. O valor é
-- jsonb para o frontend consumir direto (sem join e sem N chamadas).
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
begin
  if not public.is_owner_or_admin() then
    raise exception 'FORBIDDEN' using errcode = '42501',
      message = 'Apenas owner ou admin podem ver as métricas do painel.';
  end if;

  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'INVALID_PERIOD' using errcode = '22023',
      message = 'Informe um período válido (data inicial menor ou igual à final).';
  end if;

  select
    coalesce(sum(p.amount_paid), 0),
    count(*)
  into v_revenue, v_payments_count
  from public.payments p
  where p.status = 'paid'
    and (p.paid_at at time zone 'America/Sao_Paulo')::date
        between p_start_date and p_end_date;

  select coalesce(sum(p.amount_pending), 0)
  into v_pending
  from public.payments p
  where p.status = 'pending'
    and (p.paid_at at time zone 'America/Sao_Paulo')::date
        between p_start_date and p_end_date;

  select count(*)
  into v_completed
  from public.appointments a
  where a.status in ('completed', 'confirmed')
    and a.appointment_date between p_start_date and p_end_date
    and (((a.appointment_date + a.end_time) at time zone 'America/Sao_Paulo') <= now());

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

revoke execute on function public.get_dashboard_metrics(date, date)
  from public, anon;
grant execute on function public.get_dashboard_metrics(date, date)
  to authenticated, service_role;
