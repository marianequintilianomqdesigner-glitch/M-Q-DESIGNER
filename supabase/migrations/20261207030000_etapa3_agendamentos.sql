-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Etapa 3: agendamentos (reserva de horários pelo cliente)
--
-- Projeto: pszsegfwnmbyemmmutqg
-- Replayável: usa IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS.
-- Depende de: 20261207000000 (business_settings), 20261207010000 (profiles),
--            20261207020000 (services).
-- ============================================================================

-- 1. TABELA ------------------------------------------------------------------
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles (id) on delete cascade,
  service_id uuid references public.services (id) on delete set null,
  service_name text not null,
  price numeric(10, 2) not null check (price >= 0),
  duration_minutes integer not null check (duration_minutes > 0),
  scheduled_date date not null,
  start_time time not null,
  end_time time not null,
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'completed', 'cancelled', 'no_show')),
  notes text,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time > start_time)
);

-- Um único atendimento ativo por horário (a proprietária atende sozinha).
create unique index if not exists appointments_active_slot_unique
  on public.appointments (scheduled_date, start_time)
  where status in ('pending', 'confirmed', 'completed');

create index if not exists appointments_client_idx
  on public.appointments (client_id, scheduled_date desc);

create index if not exists appointments_date_status_idx
  on public.appointments (scheduled_date, status);

-- 2. TRIGGER updated_at ------------------------------------------------------
drop trigger if exists appointments_set_updated_at on public.appointments;
create trigger appointments_set_updated_at
before update on public.appointments
for each row execute function public.set_updated_at();

-- 3. RLS ---------------------------------------------------------------------
alter table public.appointments enable row level security;

revoke all on table public.appointments from anon, authenticated;
grant select, insert, update, delete on table public.appointments to authenticated;
grant all on table public.appointments to service_role;

drop policy if exists appointments_select_own on public.appointments;
create policy appointments_select_own
on public.appointments for select
to authenticated
using (client_id = (select auth.uid()));

drop policy if exists appointments_select_staff on public.appointments;
create policy appointments_select_staff
on public.appointments for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists appointments_insert_own on public.appointments;
create policy appointments_insert_own
on public.appointments for insert
to authenticated
with check (client_id = (select auth.uid()) and status = 'pending');

drop policy if exists appointments_insert_staff on public.appointments;
create policy appointments_insert_staff
on public.appointments for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists appointments_update_staff on public.appointments;
create policy appointments_update_staff
on public.appointments for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists appointments_delete_staff on public.appointments;
create policy appointments_delete_staff
on public.appointments for delete
to authenticated
using (public.is_owner_or_admin());
