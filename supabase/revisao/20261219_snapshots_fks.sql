-- ============================================================================
-- RASCUNHO LOCAL DE REVISÃO — NÃO APLICADO NO SUPABASE
-- Projeto auditado: pszsegfwnmbyemmmutqg
--
-- Este arquivo fica fora de supabase/migrations para não ser executado
-- automaticamente. Não contém nenhuma das quatro RPCs destrutivas.
-- Não deve ser aplicado sem revisão de backup, branch de teste e contrato das RPCs.
--
-- Objetivos:
--   1. preparar snapshots aditivos sem substituir snapshots já existentes;
--   2. documentar as FKs que ainda bloqueiam ou apagam histórico;
--   3. manter a decisão safe_subset: fidelidade com appointment_id NULL via
--      loyalty_transactions_appointment_id_fkey ON DELETE SET NULL.
-- ============================================================================

-- 1. SNAPSHOTS ADITIVOS -----------------------------------------------------
-- service_snapshot_name, price_snapshot e booking_code já existem em
-- appointments e serão preservados. service_name_snapshot é apenas um campo de
-- contrato a revisar; não substitui nem remove service_snapshot_name.

alter table public.appointments
  add column if not exists client_name_snapshot text,
  add column if not exists client_contact_snapshot text,
  add column if not exists service_name_snapshot text;

alter table public.payments
  add column if not exists client_name_snapshot text,
  add column if not exists client_contact_snapshot text,
  add column if not exists service_name_snapshot text;

-- 2. PREENCHIMENTO IDEMPOTENTE, SOMENTE QUANDO O SNAPSHOT ESTÁ NULO ---------
-- Nenhum valor financeiro é recalculado ou apagado.

update public.appointments a
set service_name_snapshot = coalesce(
  a.service_name_snapshot, a.service_snapshot_name, a.service_name
)
where a.service_name_snapshot is null;

update public.appointments a
set client_name_snapshot = coalesce(
      a.client_name_snapshot, nullif(btrim(p.full_name), '')
    ),
    client_contact_snapshot = coalesce(
      a.client_contact_snapshot,
      nullif(btrim(p.email), ''),
      nullif(btrim(p.phone), '')
    )
from public.profiles p
where p.id = a.client_id
  and (a.client_name_snapshot is null or a.client_contact_snapshot is null);

update public.appointments a
set client_name_snapshot = coalesce(
      a.client_name_snapshot, nullif(btrim(pc.first_name), '')
    ),
    client_contact_snapshot = coalesce(
      a.client_contact_snapshot,
      nullif(btrim(pc.phone), ''),
      nullif(btrim(pc.contact_channel), '')
    )
from public.pre_registered_clients pc
where pc.id = a.pre_registered_client_id
  and (a.client_name_snapshot is null or a.client_contact_snapshot is null);

update public.payments pay
set service_name_snapshot = coalesce(
  pay.service_name_snapshot, a.service_snapshot_name, a.service_name
)
from public.appointments a
where a.id = pay.appointment_id
  and pay.service_name_snapshot is null;

update public.payments pay
set client_name_snapshot = coalesce(
      pay.client_name_snapshot, nullif(btrim(p.full_name), '')
    ),
    client_contact_snapshot = coalesce(
      pay.client_contact_snapshot,
      nullif(btrim(p.email), ''),
      nullif(btrim(p.phone), '')
    )
from public.profiles p
where p.id = pay.client_id
  and (pay.client_name_snapshot is null or pay.client_contact_snapshot is null);

update public.payments pay
set client_name_snapshot = coalesce(
      pay.client_name_snapshot, nullif(btrim(pc.first_name), '')
    ),
    client_contact_snapshot = coalesce(
      pay.client_contact_snapshot,
      nullif(btrim(pc.phone), ''),
      nullif(btrim(pc.contact_channel), '')
    )
from public.pre_registered_clients pc
where pc.id = pay.pre_client_id
  and (pay.client_name_snapshot is null or pay.client_contact_snapshot is null);

-- 3. INVENTÁRIO SOMENTE LEITURA DAS FKs ------------------------------------
-- Executar esta consulta antes de qualquer alteração de constraint.

select
  conrelid::regclass::text as child_table,
  conname,
  pg_get_constraintdef(oid) as current_definition,
  case confdeltype
    when 'a' then 'NO ACTION'
    when 'r' then 'RESTRICT'
    when 'c' then 'CASCADE'
    when 'n' then 'SET NULL'
    when 'd' then 'SET DEFAULT'
  end as delete_action
from pg_constraint
where contype = 'f'
  and conname in (
    'appointments_client_id_fkey',
    'appointments_pre_client_id_fkey',
    'loyalty_transactions_appointment_id_fkey',
    'loyalty_transactions_client_id_fkey',
    'payments_appointment_id_fkey',
    'payments_client_id_fkey',
    'payments_pre_client_id_fkey',
    'payment_receipts_appointment_id_fkey',
    'payment_receipts_client_id_fkey',
    'payment_receipts_pre_client_id_fkey',
    'payment_receipts_payment_id_fkey',
    'cash_transactions_appointment_id_fkey',
    'cash_transactions_payment_id_fkey',
    'cash_transactions_created_by_fkey',
    'payment_receipts_issued_by_fkey',
    'appointment_renewal_requests_client_id_fkey',
    'appointment_renewal_requests_appointment_id_fkey',
    'appointment_renewal_requests_new_appointment_id_fkey',
    'admin_pendencies_appointment_id_fkey',
    'admin_pendencies_payment_id_fkey',
    'maintenance_reminders_appointment_id_fkey',
    'reviews_appointment_id_fkey',
    'pre_registration_tokens_appointment_id_fkey',
    'appointments_rescheduled_from_id_fkey',
    'pre_registration_tokens_created_by_fkey',
    'pre_registration_tokens_used_by_user_id_fkey',
    'pre_registered_clients_created_by_fkey',
    'system_archives_owner_user_id_fkey',
    'system_archives_archived_by_fkey'
  )
order by child_table, conname;

-- 4. PONTOS DE REVISÃO — Propositadamente SEM ALTER TABLE -------------------
--
-- · appointments_client_id_fkey atualmente é ON DELETE CASCADE. Trocar para
--   SET NULL exige resolver appointments_client_identity_check e preservar
--   reservas vivas; não fazer isso apenas para desbloquear a exclusão.
-- · loyalty_transactions_client_id_fkey atualmente é ON DELETE CASCADE e
--   client_id é NOT NULL. Não trocar para SET NULL sem uma decisão de modelo.
-- · loyalty_transactions_appointment_id_fkey permanece ON DELETE SET NULL,
--   conforme a decisão safe_subset validada com ROLLBACK.
-- · appointment_renewal_requests_*_fkey e admin_pendencies_appointment_id_fkey
--   precisam ser revisados para não apagar histórico ao excluir agendamento.
-- · cash_transactions_created_by_fkey, payment_receipts_issued_by_fkey,
--   pre_registration_tokens_created_by_fkey,
--   pre_registration_tokens_used_by_user_id_fkey e
--   pre_registered_clients_created_by_fkey são NO ACTION e podem bloquear a
--   exclusão de profiles/pre-cadastros. Revisar para SET NULL somente após
--   confirmar que as colunas são nullable e que o histórico permanecerá.
-- · payments, payment_receipts, cash_transactions e system_archives não devem
--   ser alvo de DELETE nas RPCs revisadas. Seus valores e snapshots devem ser
--   preservados; eventual desvinculamento deve usar SET NULL, não exclusão.
--
-- Nenhuma instrução de DROP CONSTRAINT, DELETE ou RPC destrutiva foi inclusa
-- neste rascunho. A aplicação das FKs fica pendente de nova decisão.
