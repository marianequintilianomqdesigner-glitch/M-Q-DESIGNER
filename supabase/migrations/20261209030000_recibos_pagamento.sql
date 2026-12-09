-- ============================================================================
-- M&Q DESIGNER — Recibos de pagamento imutáveis
--
-- Contrato desta migração:
--   • public.payment_receipt_seq
--   • public.payment_receipts
--   • public.issue_payment_receipt(p_payment_id uuid) returns jsonb
--   • payments.pre_client_id (client_id já é nullable)
--   • claim_pre_registered_account migra payments e payment_receipts
--
-- Idempotente: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de: 20261208020000_etapa5_crm_financeiro.sql
--             20261209010000_claim_arquiva_pre_cadastro.sql
-- ============================================================================

-- ============================================================================
-- 1. PAGAMENTOS DE PRÉ-CADASTRO
-- ============================================================================
alter table public.payments
  add column if not exists pre_client_id uuid;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'payments_pre_client_id_fkey'
      and conrelid = 'public.payments'::regclass
  ) then
    alter table public.payments
      add constraint payments_pre_client_id_fkey
      foreign key (pre_client_id) references public.pre_registered_clients (id)
      on delete set null;
  end if;
end
$migration$;

create index if not exists payments_pre_client_idx
  on public.payments (pre_client_id, paid_at desc)
  where pre_client_id is not null;

-- ============================================================================
-- 2. SEQUÊNCIA E TABELA DE RECIBOS
-- ============================================================================
create sequence if not exists public.payment_receipt_seq start 1001;

create table if not exists public.payment_receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_number bigint not null unique
    default nextval('public.payment_receipt_seq'),
  receipt_code text not null unique,
  payment_id uuid not null unique
    references public.payments (id) on delete cascade,
  appointment_id uuid
    references public.appointments (id) on delete set null,
  client_id uuid
    references public.profiles (id) on delete set null,
  pre_client_id uuid
    references public.pre_registered_clients (id) on delete set null,
  issued_by uuid
    references public.profiles (id),
  snapshot jsonb not null,
  issued_at timestamptz not null default now()
);

create index if not exists payment_receipts_client_idx
  on public.payment_receipts (client_id, issued_at desc)
  where client_id is not null;

create index if not exists payment_receipts_pre_client_idx
  on public.payment_receipts (pre_client_id, issued_at desc)
  where pre_client_id is not null;

create index if not exists payment_receipts_appointment_idx
  on public.payment_receipts (appointment_id)
  where appointment_id is not null;

-- Recibo é imutável: só a migração de identidade (client_id/pre_client_id)
-- é permitida quando o pré-cadastro conclui o cadastro.
create or replace function public.payment_receipts_block_changes()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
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
-- 3. RPC DE EMISSÃO
-- ============================================================================
create or replace function public.issue_payment_receipt(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_payment public.payments%rowtype;
  v_appt public.appointments%rowtype;
  v_receipt public.payment_receipts%rowtype;
  v_client_name text;
  v_client_cpf text;
  v_client_phone text;
  v_channel text := 'whatsapp';
  v_cpf_digits text;
  v_cpf_masked text;
  v_studio_name text;
  v_studio_whatsapp text;
  v_total numeric;
  v_number bigint;
  v_code text;
  v_snapshot jsonb;
begin
  if p_payment_id is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o pagamento.'
    );
  end if;

  select * into v_payment
  from public.payments p
  where p.id = p_payment_id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'not_found',
      'message', 'Pagamento não encontrado.'
    );
  end if;

  -- Service Role (auth.uid() nulo) também pode emitir.
  if v_actor is not null
     and not public.is_owner_or_admin()
     and v_payment.client_id is distinct from v_actor then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Você só pode emitir o recibo dos seus próprios pagamentos.'
    );
  end if;

  -- Recibo já emitido é imutável: devolve o mesmo.
  select * into v_receipt
  from public.payment_receipts r
  where r.payment_id = p_payment_id;

  if found then
    return jsonb_build_object(
      'ok', true,
      'code', 'existing',
      'receipt_id', v_receipt.id,
      'receipt_number', v_receipt.receipt_number,
      'receipt_code', v_receipt.receipt_code,
      'payment_id', v_receipt.payment_id,
      'appointment_id', v_receipt.appointment_id,
      'client_id', v_receipt.client_id,
      'pre_client_id', v_receipt.pre_client_id,
      'issued_at', v_receipt.issued_at,
      'snapshot', v_receipt.snapshot
    );
  end if;

  if v_payment.appointment_id is not null then
    select * into v_appt
    from public.appointments a
    where a.id = v_payment.appointment_id;
  end if;

  if v_payment.client_id is not null then
    select p.full_name, p.cpf, p.phone
    into v_client_name, v_client_cpf, v_client_phone
    from public.profiles p
    where p.id = v_payment.client_id;
    v_channel := 'whatsapp';
  elsif v_payment.pre_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_client_name, v_client_phone, v_channel
    from public.pre_registered_clients pc
    where pc.id = v_payment.pre_client_id;
  end if;

  select bs.studio_name, bs.phone_whatsapp
  into v_studio_name, v_studio_whatsapp
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_cpf_digits := regexp_replace(coalesce(v_client_cpf, ''), '\D', '', 'g');
  v_cpf_masked := case
    when length(v_cpf_digits) = 11
      then '***.' || substr(v_cpf_digits, 4, 3) || '.' || substr(v_cpf_digits, 7, 3) || '-**'
    else null
  end;

  v_total := coalesce(
    v_appt.price_snapshot,
    v_appt.price,
    v_payment.amount_paid + v_payment.amount_pending
  );

  v_snapshot := jsonb_build_object(
    'studio_name', v_studio_name,
    'studio_whatsapp', v_studio_whatsapp,
    'client_name', v_client_name,
    'client_cpf_masked', v_cpf_masked,
    'client_phone', v_client_phone,
    'contact_channel', v_channel,
    'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name),
    'appointment_date', case when v_appt.id is not null
      then to_char(v_appt.appointment_date, 'DD/MM/YYYY') end,
    'appointment_time', case when v_appt.id is not null
      then to_char(v_appt.start_time, 'HH24:MI') end,
    'payment_method', v_payment.method,
    'payment_type', v_payment.payment_type,
    'payment_status', v_payment.status,
    'amount_paid', v_payment.amount_paid,
    'amount_pending', v_payment.amount_pending,
    'total_service_value', v_total,
    'notes', v_payment.notes,
    'paid_at', v_payment.paid_at
  );

  v_number := nextval('public.payment_receipt_seq');
  v_code := 'MQ-'
    || to_char(now() at time zone 'America/Sao_Paulo', 'YYYY')
    || '-'
    || lpad(v_number::text, 6, '0');

  insert into public.payment_receipts (
    receipt_number, receipt_code, payment_id, appointment_id,
    client_id, pre_client_id, issued_by, snapshot
  ) values (
    v_number, v_code, v_payment.id, v_payment.appointment_id,
    v_payment.client_id, v_payment.pre_client_id, v_actor, v_snapshot
  )
  returning * into v_receipt;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'payment_receipt_issued',
    'payment_receipts',
    jsonb_build_object(
      'receipt_id', v_receipt.id,
      'receipt_code', v_receipt.receipt_code,
      'payment_id', v_payment.id,
      'appointment_id', v_payment.appointment_id,
      'client_id', v_payment.client_id,
      'pre_client_id', v_payment.pre_client_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'code', 'issued',
    'receipt_id', v_receipt.id,
    'receipt_number', v_receipt.receipt_number,
    'receipt_code', v_receipt.receipt_code,
    'payment_id', v_receipt.payment_id,
    'appointment_id', v_receipt.appointment_id,
    'client_id', v_receipt.client_id,
    'pre_client_id', v_receipt.pre_client_id,
    'issued_at', v_receipt.issued_at,
    'snapshot', v_receipt.snapshot
  );
end;
$function$;

revoke execute on function public.issue_payment_receipt(uuid) from public, anon;
grant execute on function public.issue_payment_receipt(uuid)
  to authenticated, service_role;

comment on function public.issue_payment_receipt(uuid) is
  'Emite (ou devolve) o recibo imutável de um pagamento, com CPF mascarado e snapshot completo.';

-- ============================================================================
-- 4. GRANTS E RLS
-- ============================================================================
grant usage on sequence public.payment_receipt_seq
  to authenticated, service_role;

grant select, insert on table public.payment_receipts to authenticated;
grant all on table public.payment_receipts to service_role;

alter table public.payment_receipts enable row level security;

drop policy if exists payment_receipts_select_staff on public.payment_receipts;
create policy payment_receipts_select_staff
  on public.payment_receipts for select to authenticated
  using (public.is_owner_or_admin());

drop policy if exists payment_receipts_select_own on public.payment_receipts;
create policy payment_receipts_select_own
  on public.payment_receipts for select to authenticated
  using (client_id = (select auth.uid()));

drop policy if exists payment_receipts_insert_staff on public.payment_receipts;
create policy payment_receipts_insert_staff
  on public.payment_receipts for insert to authenticated
  with check (public.is_owner_or_admin());

-- ============================================================================
-- 5. CLAIM MIGRA PAGAMENTOS E RECIBOS PARA O PERFIL
-- ============================================================================
create or replace function public.link_pre_registered_to_profile(
  p_pre_client_id uuid,
  p_profile_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pre public.pre_registered_clients%rowtype;
  v_appointments integer := 0;
  v_requests integer := 0;
begin
  if p_pre_client_id is null or p_profile_id is null then
    return 0;
  end if;

  select *
  into v_pre
  from public.pre_registered_clients pc
  where pc.id = p_pre_client_id
    and pc.claimed_user_id is null
    and pc.status = 'pending'
  for update;

  if not found then
    return 0;
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_profile_id) then
    return 0;
  end if;

  update public.appointments
     set client_id = p_profile_id,
         pre_registered_client_id = null
   where pre_registered_client_id = p_pre_client_id;
  get diagnostics v_appointments = row_count;

  update public.appointment_renewal_requests
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;
  get diagnostics v_requests = row_count;

  update public.payments
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;

  update public.payment_receipts
     set client_id = p_profile_id,
         pre_client_id = null
   where pre_client_id = p_pre_client_id;

  update public.pre_registered_clients
     set status = 'converted',
         claimed_user_id = p_profile_id,
         claimed_at = now()
   where id = p_pre_client_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'pre_registration_converted',
    'Pré-cadastro convertido',
    format(
      '%s concluiu o cadastro e %s agendamento(s) foram vinculados à conta.',
      v_pre.first_name, v_appointments
    ),
    jsonb_build_object(
      'pre_client_id', p_pre_client_id,
      'profile_id', p_profile_id,
      'contact_channel', v_pre.contact_channel,
      'appointments', v_appointments,
      'renewal_requests', v_requests
    )
  );

  return v_appointments;
end;
$$;

revoke execute on function public.link_pre_registered_to_profile(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.link_pre_registered_to_profile(uuid, uuid)
  to service_role;
