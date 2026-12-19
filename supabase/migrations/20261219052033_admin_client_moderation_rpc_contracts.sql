-- Admin RPC contracts for pre-registration deletion and client moderation.
-- Audited against the live Supabase catalog on 2026-12-19.
-- All changes are idempotent. Monetary values and completed appointment rows are
-- preserved; account bans anonymize profiles instead of deleting them.

BEGIN;

-- 1) Add only the moderation and written-snapshot fields required by the RPCs.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS moderation_reason text,
  ADD COLUMN IF NOT EXISTS violated_clause text;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS client_name_snapshot text,
  ADD COLUMN IF NOT EXISTS client_contact_snapshot text;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS client_name_snapshot text,
  ADD COLUMN IF NOT EXISTS service_name_snapshot text;

-- Existing deployments use blocked_temporary/blocked_indefinite in the access
-- checks. Keep those values (rather than introducing the unrecognized raw value
-- 'blocked') and add only the missing terminal state 'banned'.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'profiles_account_status_check'
      AND pg_get_constraintdef(oid) LIKE '%banned%'
  ) THEN
    ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_account_status_check;
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_account_status_check
      CHECK (account_status IN ('active', 'blocked_temporary', 'blocked_indefinite', 'banned'));
  END IF;

  -- Terminal historical appointments may have their identity FK nulled after a
  -- durable snapshot is written. Live appointments must still identify a client.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND conname = 'appointments_client_identity_check'
      AND pg_get_constraintdef(oid) LIKE '%archived_at%'
  ) THEN
    ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_client_identity_check;
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_client_identity_check CHECK (
        client_id IS NOT NULL
        OR pre_registered_client_id IS NOT NULL
        OR deleted_at IS NOT NULL
        OR archived_at IS NOT NULL
        OR status IN (
          'completed', 'cancelled_in_time', 'cancelled_by_admin',
          'rescheduled', 'missed_deadline', 'cancelled_after_suspension', 'no_show'
        )
      );
  END IF;
END;
$migration$;

-- Extend the existing archive-category check without changing its established
-- categories; the RPCs add four explicit snapshot types.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.system_archives'::regclass
      AND conname = 'system_archives_archive_category_check'
      AND pg_get_constraintdef(oid) LIKE '%banned_client_history%'
      AND pg_get_constraintdef(oid) LIKE '%deleted_pre_registered_client%'
  ) THEN
    ALTER TABLE public.system_archives DROP CONSTRAINT IF EXISTS system_archives_archive_category_check;
    ALTER TABLE public.system_archives
      ADD CONSTRAINT system_archives_archive_category_check CHECK (archive_category IN (
        'appointment_completed', 'appointment_cancelled', 'appointment_deleted',
        'deleted_appointment', 'completed_appointment', 'cancelled_appointment',
        'client_account_deleted', 'payment_record', 'system_record',
        'deleted_pre_registered_client', 'deleted_pre_registered_appointment',
        'banned_client_history', 'banned_client_appointment'
      ));
  END IF;
END;
$migration$;

ALTER TABLE public.appointments ALTER COLUMN client_id DROP NOT NULL;

-- Backfill only missing display snapshots. Never overwrite recorded history.
UPDATE public.appointments a
SET client_name_snapshot = COALESCE(a.client_name_snapshot, NULLIF(BTRIM(p.full_name), '')),
    client_contact_snapshot = COALESCE(
      a.client_contact_snapshot, NULLIF(BTRIM(p.email), ''), NULLIF(BTRIM(p.phone), '')
    )
FROM public.profiles p
WHERE p.id = a.client_id
  AND (a.client_name_snapshot IS NULL OR a.client_contact_snapshot IS NULL);

UPDATE public.appointments a
SET client_name_snapshot = COALESCE(a.client_name_snapshot, NULLIF(BTRIM(pc.first_name), '')),
    client_contact_snapshot = COALESCE(
      a.client_contact_snapshot, NULLIF(BTRIM(pc.phone), ''), NULLIF(BTRIM(pc.contact_channel), '')
    )
FROM public.pre_registered_clients pc
WHERE pc.id = a.pre_registered_client_id
  AND (a.client_name_snapshot IS NULL OR a.client_contact_snapshot IS NULL);

UPDATE public.payments pay
SET client_name_snapshot = COALESCE(pay.client_name_snapshot, NULLIF(BTRIM(p.full_name), ''))
FROM public.profiles p
WHERE p.id = pay.client_id AND pay.client_name_snapshot IS NULL;

UPDATE public.payments pay
SET client_name_snapshot = COALESCE(pay.client_name_snapshot, NULLIF(BTRIM(pc.first_name), ''))
FROM public.pre_registered_clients pc
WHERE pc.id = pay.pre_client_id AND pay.client_name_snapshot IS NULL;

UPDATE public.payments pay
SET service_name_snapshot = COALESCE(
  pay.service_name_snapshot, NULLIF(BTRIM(a.service_snapshot_name), ''), NULLIF(BTRIM(a.service_name), '')
)
FROM public.appointments a
WHERE a.id = pay.appointment_id AND pay.service_name_snapshot IS NULL;

-- Align only the audited FK actions that could otherwise erase history or block
-- these workflows. All other audited target FKs already have the desired action.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND conname = 'appointments_client_id_fkey'
      AND confdeltype <> 'n'
  ) THEN
    ALTER TABLE public.appointments DROP CONSTRAINT appointments_client_id_fkey;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND conname = 'appointments_client_id_fkey'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_client_id_fkey
      FOREIGN KEY (client_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cash_transactions'::regclass
      AND conname = 'cash_transactions_created_by_fkey'
      AND confdeltype <> 'n'
  ) THEN
    ALTER TABLE public.cash_transactions DROP CONSTRAINT cash_transactions_created_by_fkey;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cash_transactions'::regclass
      AND conname = 'cash_transactions_created_by_fkey'
  ) THEN
    ALTER TABLE public.cash_transactions
      ADD CONSTRAINT cash_transactions_created_by_fkey
      FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pre_registration_tokens'::regclass
      AND conname = 'pre_registration_tokens_pre_client_id_fkey'
      AND confdeltype <> 'c'
  ) THEN
    ALTER TABLE public.pre_registration_tokens
      DROP CONSTRAINT pre_registration_tokens_pre_client_id_fkey;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pre_registration_tokens'::regclass
      AND conname = 'pre_registration_tokens_pre_client_id_fkey'
  ) THEN
    ALTER TABLE public.pre_registration_tokens
      ADD CONSTRAINT pre_registration_tokens_pre_client_id_fkey
      FOREIGN KEY (pre_registered_client_id)
      REFERENCES public.pre_registered_clients(id) ON DELETE CASCADE;
  END IF;
END;
$migration$;

-- 2) Remove the private dispatcher first so re-applying this migration cannot
-- retain a cached PL/pgSQL dependency on RPC identities that are being replaced.
DROP FUNCTION IF EXISTS public.mq_admin_rpc_with_actor(uuid, text, jsonb);

-- Remove every previous signature for the three public RPC names. The identity
-- argument types are assembled from pg_proc, not guessed from names.
DO $cleanup$
DECLARE
  f record;
  v_types text;
BEGIN
  FOR f IN
    SELECT p.oid, p.proname
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'admin_delete_pre_registered_client',
        'admin_set_client_block_status',
        'admin_ban_and_erase_client'
      )
  LOOP
    SELECT string_agg(format_type(a.arg_type, NULL), ', ' ORDER BY a.ordinality)
      INTO v_types
    FROM unnest((SELECT p2.proargtypes::oid[] FROM pg_proc p2 WHERE p2.oid = f.oid))
      WITH ORDINALITY AS a(arg_type, ordinality);
    EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s)', f.proname, COALESCE(v_types, ''));
  END LOOP;
END;
$cleanup$;

-- Private access-revocation helpers. These never delete auth.users or financial
-- rows. The direct auth schema columns were verified in the live audit.
CREATE OR REPLACE FUNCTION public.mq_revoke_client_sessions(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $function$
DECLARE
  v_sessions integer := 0;
  v_refresh_tokens integer := 0;
BEGIN
  UPDATE auth.sessions
     SET not_after = now(), updated_at = now()
   WHERE user_id = p_client_id
     AND (not_after IS NULL OR not_after > now());
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  UPDATE auth.refresh_tokens
     SET revoked = true, updated_at = now()
   WHERE user_id = p_client_id::text
     AND COALESCE(revoked, false) = false;
  GET DIAGNOSTICS v_refresh_tokens = ROW_COUNT;

  RETURN jsonb_build_object(
    'sessions_revoked', v_sessions,
    'refresh_tokens_revoked', v_refresh_tokens
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.mq_revoke_client_access(p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $function$
DECLARE
  v_access jsonb;
BEGIN
  UPDATE auth.users
     SET banned_until = now() + interval '100 years', updated_at = now()
   WHERE id = p_client_id
     AND (banned_until IS NULL OR banned_until <= now());
  v_access := public.mq_revoke_client_sessions(p_client_id);
  RETURN jsonb_build_object(
    'auth_revoked', true,
    'auth_user_preserved', true,
    'sessions_revoked', COALESCE((v_access ->> 'sessions_revoked')::integer, 0),
    'refresh_tokens_revoked', COALESCE((v_access ->> 'refresh_tokens_revoked')::integer, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.mq_revoke_client_sessions(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mq_revoke_client_access(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3) Exact public RPC signature for pre-registered client deletion.
CREATE OR REPLACE FUNCTION public.admin_delete_pre_registered_client(
  p_pre_client_id uuid,
  p_reason text DEFAULT 'Pre-cadastro excluido pela administracao',
  p_cancel_future_appointments boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_pre public.pre_registered_clients%ROWTYPE;
  v_pre_name text;
  v_pre_contact text;
  v_active_count integer := 0;
  v_appt public.appointments%ROWTYPE;
  v_deleted_count integer := 0;
  v_reason text := COALESCE(NULLIF(LEFT(BTRIM(p_reason), 500), ''), 'Pre-cadastro excluido pela administracao');
  v_cash jsonb;
BEGIN
  IF NOT public.is_admin_or_owner() THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pre
  FROM public.pre_registered_clients pc
  WHERE pc.id = p_pre_client_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cliente pre-cadastrado nao encontrado.' USING ERRCODE = 'P0002';
  END IF;

  v_pre_name := COALESCE(NULLIF(BTRIM(v_pre.first_name), ''), 'Cliente pre-cadastrado');
  v_pre_contact := COALESCE(NULLIF(BTRIM(v_pre.phone), ''), NULLIF(BTRIM(v_pre.contact_channel), ''));

  SELECT COUNT(*)::integer INTO v_active_count
  FROM public.appointments a
  WHERE a.pre_registered_client_id = p_pre_client_id
    AND a.status IN ('confirmed', 'suspended')
    AND a.deleted_at IS NULL AND a.archived_at IS NULL;

  -- Written record of the requested deletion, including deferred attempts.
  INSERT INTO public.system_archives (
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, payload, archived_by
  ) VALUES (
    'deleted_pre_registered_client', 'pre_registered_clients', p_pre_client_id, NULL,
    v_pre_name, false, 'Pre-cadastro excluido', v_pre_contact, v_pre.status,
    v_reason,
    jsonb_build_object('pre_registered_client', to_jsonb(v_pre), 'active_appointments_count', v_active_count),
    v_actor
  ) ON CONFLICT DO NOTHING;

  IF v_active_count > 0 AND COALESCE(p_cancel_future_appointments, true) = false THEN
    INSERT INTO public.audit_logs(user_id, action, resource, details)
    VALUES (v_actor, 'admin_delete_pre_registered_client_deferred', 'pre_registered_clients',
      jsonb_build_object('pre_client_id', p_pre_client_id, 'reason', v_reason,
        'active_appointments_count', v_active_count, 'deleted', false));
    RETURN jsonb_build_object(
      'deleted', false,
      'has_active_appointments', true,
      'active_appointments_count', v_active_count,
      'pre_client_id', p_pre_client_id
    );
  END IF;

  -- Terminal appointments are no longer live bookings: unlink them only after
  -- writing readable snapshots. Completed payments/receipts remain untouched.
  UPDATE public.appointments a
     SET client_name_snapshot = COALESCE(a.client_name_snapshot, v_pre_name),
         client_contact_snapshot = COALESCE(a.client_contact_snapshot, v_pre_contact),
         pre_registered_client_id = NULL
   WHERE a.pre_registered_client_id = p_pre_client_id
     AND (a.status NOT IN ('confirmed', 'suspended')
       OR a.deleted_at IS NOT NULL OR a.archived_at IS NOT NULL);

  UPDATE public.payments pay
     SET client_name_snapshot = COALESCE(pay.client_name_snapshot, v_pre_name),
         pre_client_id = NULL
   WHERE pay.pre_client_id = p_pre_client_id;

  IF v_active_count > 0 AND COALESCE(p_cancel_future_appointments, true) THEN
    FOR v_appt IN
      SELECT a.* FROM public.appointments a
      WHERE a.pre_registered_client_id = p_pre_client_id
        AND a.status IN ('confirmed', 'suspended')
        AND a.deleted_at IS NULL AND a.archived_at IS NULL
      ORDER BY a.id
      FOR UPDATE
    LOOP
      INSERT INTO public.system_archives (
        archive_category, source_table, source_record_id, owner_user_id,
        client_display_label, is_anonymized, title, subtitle, original_status,
        archive_reason, amount_snapshot, reference_date, payload, archived_by
      ) VALUES (
        'deleted_pre_registered_appointment', 'appointments', v_appt.id, NULL,
        v_pre_name, false, COALESCE(v_appt.service_snapshot_name, v_appt.service_name),
        v_appt.booking_code, v_appt.status, v_reason, v_appt.price_snapshot,
        (v_appt.appointment_date + v_appt.start_time) AT TIME ZONE 'America/Porto_Velho',
        jsonb_build_object('appointment', to_jsonb(v_appt), 'client_name', v_pre_name,
          'client_contact', v_pre_contact, 'reason', v_reason), v_actor
      ) ON CONFLICT DO NOTHING;

      DELETE FROM public.admin_pendencies WHERE appointment_id = v_appt.id;
      DELETE FROM public.appointment_renewal_requests
       WHERE appointment_id = v_appt.id OR new_appointment_id = v_appt.id;
      DELETE FROM public.maintenance_reminders WHERE appointment_id = v_appt.id;
      DELETE FROM public.appointment_status_history WHERE appointment_id = v_appt.id;

      UPDATE public.appointments
         SET rescheduled_from_id = NULL
       WHERE rescheduled_from_id = v_appt.id;

      -- Remove only genuinely unpaid/no-receipt/no-cash ledger rows. If a
      -- receipt or cash transaction unexpectedly exists, preserve the payment
      -- and unlink it instead of cascading deletion of financial history.
      DELETE FROM public.payments pay
       WHERE pay.appointment_id = v_appt.id
         AND pay.status = 'pending'
         AND COALESCE(pay.amount_paid, 0) = 0
         AND NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.payment_id = pay.id)
         AND NOT EXISTS (SELECT 1 FROM public.cash_transactions c WHERE c.payment_id = pay.id);

      UPDATE public.payments pay
         SET appointment_id = NULL,
             pre_client_id = NULL,
             client_name_snapshot = COALESCE(pay.client_name_snapshot, v_pre_name),
             service_name_snapshot = COALESCE(pay.service_name_snapshot,
               NULLIF(BTRIM(v_appt.service_snapshot_name), ''), NULLIF(BTRIM(v_appt.service_name), ''))
       WHERE pay.appointment_id = v_appt.id;

      DELETE FROM public.appointments WHERE id = v_appt.id;
      PERFORM public.notify_waitlist_on_slot_release(v_appt.appointment_date, v_appt.period);
      v_deleted_count := v_deleted_count + 1;
    END LOOP;
  END IF;

  DELETE FROM public.pre_registration_tokens WHERE pre_registered_client_id = p_pre_client_id;
  DELETE FROM public.admin_pendencies WHERE pre_client_id = p_pre_client_id;
  DELETE FROM public.pre_registered_clients WHERE id = p_pre_client_id;

  INSERT INTO public.audit_logs(user_id, action, resource, details)
  VALUES (v_actor, 'admin_delete_pre_registered_client', 'pre_registered_clients',
    jsonb_build_object('pre_client_id', p_pre_client_id, 'pre_client_name', v_pre_name,
      'reason', v_reason, 'deleted', true, 'removed_active_appointments', v_deleted_count));

  v_cash := public.admin_get_cash_overview(NULL, NULL);
  RETURN jsonb_build_object(
    'ok', true, 'deleted', true, 'pre_client_id', p_pre_client_id,
    'removed_active_appointments', v_deleted_count,
    'cancelled_future_appointments_count', v_deleted_count,
    'physical_delete', true,
    'updated_cash_overview', v_cash
  );
END;
$function$;

-- 4) Exact public RPC signature for block/unblock. Existing status spellings
-- are intentionally retained because identity/login gates rely on them.
CREATE OR REPLACE FUNCTION public.admin_set_client_block_status(
  p_client_id uuid,
  p_action text,
  p_reason text DEFAULT NULL,
  p_violated_clause text DEFAULT NULL,
  p_blocked_until timestamptz DEFAULT NULL,
  p_cancel_future_appointments boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_action text := LOWER(BTRIM(COALESCE(p_action, '')));
  v_profile public.profiles%ROWTYPE;
  v_status text;
  v_until timestamptz;
  v_cancelled integer := 0;
  v_appt public.appointments%ROWTYPE;
  v_reason text := NULLIF(LEFT(BTRIM(COALESCE(p_reason, '')), 500), '');
  v_clause text := UPPER(NULLIF(BTRIM(COALESCE(p_violated_clause, '')), ''));
  v_cash jsonb;
  v_notice jsonb;
BEGIN
  IF NOT public.is_admin_or_owner() THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;

  v_action := CASE v_action
    WHEN 'blocked' THEN 'block_indefinite'
    WHEN 'active' THEN 'unblock'
    WHEN 'temporary' THEN 'block_temporary'
    WHEN 'indefinite' THEN 'block_indefinite'
    ELSE v_action
  END;

  SELECT * INTO v_profile FROM public.profiles p WHERE p.id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente nao encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF v_profile.role <> 'client' THEN RAISE EXCEPTION 'Somente clientes podem ser bloqueados.' USING ERRCODE = '42501'; END IF;
  IF v_profile.account_status = 'banned' AND v_action = 'unblock' THEN
    RAISE EXCEPTION 'Conta banida nao pode ser desbloqueada por esta RPC.' USING ERRCODE = '42501';
  END IF;

  IF v_action = 'unblock' THEN
    UPDATE public.profiles SET account_status = 'active', is_active = true,
      blocked_until = NULL, moderation_reason = NULL, violated_clause = NULL,
      blocked_clause_code = NULL, blocked_reason_note = NULL, blocked_at = NULL,
      blocked_by = NULL, updated_at = now()
    WHERE id = p_client_id;
    v_status := 'active';

    v_notice := public.enqueue_gmail_push_bot_event(
      'account_moderation', 'client_user', p_client_id, v_profile.email, v_profile.full_name,
      'Sua conta foi liberada',
      'O bloqueio da sua conta foi removido pela administracao.', NULL,
      'Conta liberada', 'Seu acesso foi restaurado. Voce ja pode entrar novamente.',
      'accounts', '/conta', jsonb_build_object('action','unblock','client_id',p_client_id),
      'account_moderation:unblock:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
    );
  ELSIF v_action IN ('block_temporary', 'block_indefinite') THEN
    IF v_action = 'block_temporary' THEN
      v_status := 'blocked_temporary';
      v_until := COALESCE(p_blocked_until, now() + interval '7 days');
      IF v_until <= now() THEN RAISE EXCEPTION 'A data de desbloqueio deve ser futura.' USING ERRCODE = '22023'; END IF;
    ELSE
      v_status := 'blocked_indefinite';
      v_until := NULL;
    END IF;

    UPDATE public.profiles SET account_status = v_status, is_active = false,
      blocked_until = v_until, moderation_reason = v_reason,
      violated_clause = v_clause, blocked_clause_code = v_clause,
      blocked_reason_note = v_reason, blocked_at = now(), blocked_by = v_actor,
      updated_at = now()
    WHERE id = p_client_id;

    IF COALESCE(p_cancel_future_appointments, true) THEN
      FOR v_appt IN
        SELECT a.* FROM public.appointments a
        WHERE a.client_id = p_client_id AND a.status IN ('confirmed', 'suspended')
          AND a.deleted_at IS NULL AND a.archived_at IS NULL
        ORDER BY a.id FOR UPDATE
      LOOP
        UPDATE public.appointments SET status = 'cancelled_by_admin',
          cancellation_reason = COALESCE(v_reason, 'Agendamento cancelado apos moderacao administrativa'),
          cancelled_at = now(), cancelled_by = v_actor, slot_released = true,
          updated_at = now()
        WHERE id = v_appt.id;
        UPDATE public.admin_pendencies SET status = 'resolved', resolved_at = now(),
          resolved_by = v_actor, updated_at = now()
        WHERE appointment_id = v_appt.id AND status NOT IN ('resolved', 'closed');
        PERFORM public.notify_waitlist_on_slot_release(v_appt.appointment_date, v_appt.period);
        v_cancelled := v_cancelled + 1;
      END LOOP;
    END IF;

    v_notice := public.enqueue_gmail_push_bot_event(
      'account_moderation', 'client_user', p_client_id, v_profile.email, v_profile.full_name,
      CASE WHEN v_status = 'blocked_temporary' THEN 'Sua conta foi bloqueada temporariamente' ELSE 'Sua conta foi bloqueada' END,
      COALESCE(v_reason, 'Sua conta foi bloqueada pela administracao.'), NULL,
      'Conta bloqueada',
      CASE WHEN v_status = 'blocked_temporary' THEN 'Bloqueio ate ' || v_until::text ELSE 'Bloqueio por tempo indeterminado' END,
      'accounts', '/conta', jsonb_build_object('action',v_action,'blocked_until',v_until,
        'reason',v_reason,'violated_clause',v_clause),
      'account_moderation:block:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
    );
  ELSE
    RAISE EXCEPTION 'Acao de bloqueio invalida.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.audit_logs(user_id, action, resource, details)
  VALUES (v_actor, 'admin_set_client_block_status', 'profiles',
    jsonb_build_object('client_id',p_client_id,'action',v_action,'account_status',v_status,
      'blocked_until',v_until,'reason',v_reason,'violated_clause',v_clause,
      'cancelled_future_count',v_cancelled,'notice_queued',COALESCE((v_notice->>'queued')::boolean,false)));

  v_cash := public.admin_get_cash_overview(NULL, NULL);
  RETURN jsonb_build_object('success',true,'ok',true,'client_id',p_client_id,
    'account_status',v_status,'blocked_until',v_until,
    'cancelled_future_count',v_cancelled,'cancelled_future_appointments_count',v_cancelled,
    'updated_cash_overview',v_cash);
END;
$function$;

-- 5) Exact public RPC signature for preserving ban/anonymization.
CREATE OR REPLACE FUNCTION public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_reason text DEFAULT 'Banimento administrativo',
  p_violated_clause text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_clause_code text := UPPER(NULLIF(BTRIM(COALESCE(p_violated_clause, '')), ''));
  v_clause public.privacy_policy_clauses%ROWTYPE;
  v_reason text := COALESCE(NULLIF(LEFT(BTRIM(COALESCE(p_reason, '')), 500), ''), 'Banimento administrativo');
  v_label text;
  v_cancelled integer := 0;
  v_appt public.appointments%ROWTYPE;
  v_access jsonb;
  v_notice jsonb;
  v_cash jsonb;
  v_email_hash text;
  v_cpf_hash text;
  v_phone_hash text;
BEGIN
  IF NOT public.is_admin_or_owner() THEN RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_profile FROM public.profiles p WHERE p.id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cliente nao encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF v_profile.role <> 'client' THEN RAISE EXCEPTION 'Somente contas cliente podem ser banidas.' USING ERRCODE = '42501'; END IF;

  IF v_profile.account_status = 'banned' THEN
    v_access := public.mq_revoke_client_access(p_client_id);
    v_cash := public.admin_get_cash_overview(NULL, NULL);
    RETURN jsonb_build_object('ok',true,'banned',true,'client_id',p_client_id,
      'client_email_for_notice',v_profile.email,'cancelled_future_count',0,
      'updated_cash_overview',v_cash,'auth_revoked',true,'auth_deleted',false,
      'physical_delete',false,'already_banned',true);
  END IF;

  v_clause_code := COALESCE(v_clause_code, 'CL-08');
  SELECT * INTO v_clause FROM public.privacy_policy_clauses c
  WHERE c.clause_code = v_clause_code AND c.is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Clausula de violacao invalida ou inativa.' USING ERRCODE = '22023'; END IF;

  v_email_hash := public.hash_identity_value('email', v_profile.email);
  v_cpf_hash := public.hash_identity_value('cpf', v_profile.cpf);
  v_phone_hash := public.hash_identity_value('phone', v_profile.phone);

  -- Idempotent semantic dedupe because this live table has only its UUID PK.
  IF NOT EXISTS (
    SELECT 1 FROM public.identity_restrictions r
    WHERE r.restriction_type = 'banned'
      AND r.email_hash IS NOT DISTINCT FROM v_email_hash
      AND r.cpf_hash IS NOT DISTINCT FROM v_cpf_hash
      AND r.phone_hash IS NOT DISTINCT FROM v_phone_hash
  ) THEN
    INSERT INTO public.identity_restrictions(
      restriction_type, cpf_hash, phone_hash, email_hash,
      violated_clause_code, violated_clause_title, violated_clause_summary,
      admin_note, created_by
    ) VALUES (
      'banned', v_cpf_hash, v_phone_hash, v_email_hash,
      v_clause.clause_code, v_clause.title, v_clause.summary, v_reason, v_actor
    ) ON CONFLICT DO NOTHING;
  END IF;

  v_label := COALESCE(NULLIF(BTRIM(v_profile.full_name), ''), 'Cliente');

  -- Complete written snapshot before unlinking, anonymizing or deleting auxiliaries.
  INSERT INTO public.system_archives(
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, payload, archived_by
  ) VALUES (
    'banned_client_history', 'profiles', p_client_id, p_client_id,
    v_label, false, 'Historico de cliente banida', v_profile.email, v_profile.account_status,
    v_reason,
    jsonb_build_object(
      'profile', to_jsonb(v_profile),
      'appointments', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.appointment_date,a.start_time)
        FROM public.appointments a WHERE a.client_id=p_client_id), '[]'::jsonb),
      'payments', COALESCE((SELECT jsonb_agg(to_jsonb(pay) ORDER BY pay.paid_at NULLS LAST)
        FROM public.payments pay WHERE pay.client_id=p_client_id), '[]'::jsonb),
      'payment_receipts', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.issued_at)
        FROM public.payment_receipts r WHERE r.client_id=p_client_id), '[]'::jsonb),
      'cash_transactions', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.transaction_date,c.created_at)
        FROM public.cash_transactions c WHERE c.appointment_id IN
          (SELECT a.id FROM public.appointments a WHERE a.client_id=p_client_id)), '[]'::jsonb),
      'reason', v_reason, 'violated_clause', v_clause.clause_code
    ), v_actor
  ) ON CONFLICT DO NOTHING;

  -- Cancel currently active appointments only. Their archive is written before
  -- unlinking; terminal/completed/archived appointment rows remain in place.
  FOR v_appt IN
    SELECT a.* FROM public.appointments a
    WHERE a.client_id = p_client_id
      AND a.status IN ('confirmed','suspended')
      AND a.deleted_at IS NULL AND a.archived_at IS NULL
    ORDER BY a.id FOR UPDATE
  LOOP
    INSERT INTO public.system_archives(
      archive_category, source_table, source_record_id, owner_user_id,
      client_display_label, is_anonymized, title, subtitle, original_status,
      archive_reason, amount_snapshot, reference_date, payload, archived_by
    ) VALUES (
      'banned_client_appointment', 'appointments', v_appt.id, p_client_id,
      v_label, false, COALESCE(v_appt.service_snapshot_name,v_appt.service_name),
      v_appt.booking_code, v_appt.status, v_reason, v_appt.price_snapshot,
      (v_appt.appointment_date + v_appt.start_time) AT TIME ZONE 'America/Porto_Velho',
      jsonb_build_object('appointment',to_jsonb(v_appt),'client_name',v_label,
        'client_contact',COALESCE(v_profile.email,v_profile.phone),'reason',v_reason),v_actor
    ) ON CONFLICT DO NOTHING;

    UPDATE public.appointments SET status='cancelled_by_admin',
      client_name_snapshot=COALESCE(client_name_snapshot,v_label),
      client_contact_snapshot=COALESCE(client_contact_snapshot,v_profile.phone,v_profile.email),
      client_id=NULL, cancellation_reason=v_reason, cancelled_at=now(),
      cancelled_by=v_actor, slot_released=true, updated_at=now()
    WHERE id=v_appt.id;
    UPDATE public.admin_pendencies SET status='resolved',resolved_at=now(),
      resolved_by=v_actor,updated_at=now()
    WHERE appointment_id=v_appt.id AND status NOT IN ('resolved','closed');
    PERFORM public.notify_waitlist_on_slot_release(v_appt.appointment_date,v_appt.period);
    v_cancelled := v_cancelled + 1;
  END LOOP;

  -- Preserve completed, canceled and archived appointment rows, payment amounts,
  -- receipts and cash totals; only detach their profile FK after snapshotting.
  UPDATE public.appointments a SET
    client_name_snapshot=COALESCE(a.client_name_snapshot,v_label),
    client_contact_snapshot=COALESCE(a.client_contact_snapshot,v_profile.phone,v_profile.email),
    client_id=NULL
  WHERE a.client_id=p_client_id;

  UPDATE public.payments pay SET
    client_name_snapshot=COALESCE(pay.client_name_snapshot,v_label),
    service_name_snapshot=COALESCE(pay.service_name_snapshot,
      (SELECT NULLIF(BTRIM(a.service_snapshot_name),'') FROM public.appointments a WHERE a.id=pay.appointment_id),
      (SELECT NULLIF(BTRIM(a.service_name),'') FROM public.appointments a WHERE a.id=pay.appointment_id)),
    client_id=NULL
  WHERE pay.client_id=p_client_id;

  -- Discardable account-bound auxiliaries only. No payment, receipt, cash,
  -- appointment-history, archive, message or profile row is physically deleted.
  DELETE FROM public.push_subscriptions WHERE user_id=p_client_id;
  DELETE FROM public.client_access_codes WHERE user_id=p_client_id;
  DELETE FROM public.waitlist_entries WHERE client_id=p_client_id;
  DELETE FROM public.maintenance_reminders WHERE client_id=p_client_id;
  DELETE FROM public.loyalty_transactions WHERE client_id=p_client_id;
  DELETE FROM public.admin_pendencies WHERE client_id=p_client_id;
  DELETE FROM public.appointment_renewal_requests WHERE client_id=p_client_id;
  DELETE FROM public.client_notes WHERE client_id=p_client_id;
  DELETE FROM public.client_technical_sheets WHERE client_id=p_client_id;

  -- Send before the profile's contact fields are anonymized. The queue captures
  -- the original email and the client_user scope; no push subscription is kept.
  v_notice := public.enqueue_gmail_push_bot_event(
    'account_moderation','client_user',p_client_id,v_profile.email,v_label,
    'Sua conta foi banida',v_reason,NULL,'Conta banida',
    'Sua conta foi encerrada por decisao administrativa. Consulte seu e-mail para mais informacoes.',
    'accounts','/conta',jsonb_build_object('action','banned','reason',v_reason,
      'violated_clause',v_clause.clause_code),
    'account_moderation:ban:' || p_client_id::text || ':' || floor(extract(epoch from clock_timestamp()))::text
  );

  UPDATE public.profiles SET
    account_status='banned', is_active=false,
    full_name='Cliente Banida (' || LEFT(p_client_id::text,8) || ')',
    cpf='BAN-' || LEFT(REPLACE(p_client_id::text,'-',''),11),
    phone='BAN-' || LEFT(REPLACE(p_client_id::text,'-',''),11),
    email='banned+' || p_client_id::text || '@archived.local',
    moderation_reason=v_reason, violated_clause=v_clause.clause_code,
    blocked_until=NULL, blocked_clause_code=v_clause.clause_code,
    blocked_reason_note=v_reason, blocked_at=now(), blocked_by=v_actor,
    whatsapp_verified=false, whatsapp_verified_at=NULL,
    whatsapp_verified_phone=NULL, access_code_verified=false, updated_at=now()
  WHERE id=p_client_id;

  v_access := public.mq_revoke_client_access(p_client_id);
  INSERT INTO public.audit_logs(user_id,action,resource,details)
  VALUES(v_actor,'admin_ban_and_erase_client','profiles',jsonb_build_object(
    'client_id',p_client_id,'restriction_type','banned','reason',v_reason,
    'violated_clause',v_clause.clause_code,'hashes_recorded',true,
    'history_preserved',true,'auth_revoked',true,'auth_deleted',false,
    'cancelled_future_count',v_cancelled));

  v_cash := public.admin_get_cash_overview(NULL,NULL);
  RETURN jsonb_build_object('ok',true,'banned',true,'client_id',p_client_id,
    'client_email_for_notice',v_profile.email,'cancelled_future_count',v_cancelled,
    'updated_cash_overview',v_cash,'auth_revoked',true,'auth_deleted',false,
    'auth_user_preserved',true,'financial_records_preserved',true,
    'physical_delete',false,'account_status','banned','violated_clause',v_clause.clause_code);
END;
$function$;

-- 6) Server-only actor bridge: Vercel's authenticated admin session is checked
-- by requireAdminRole; the bridge revalidates that actor and supplies its claims
-- only for the duration of the selected RPC. The browser cannot execute it.
CREATE OR REPLACE FUNCTION public.mq_admin_rpc_with_actor(
  p_actor_id uuid,
  p_operation text,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $function$
DECLARE
  v_old_claims text := current_setting('request.jwt.claims', true);
  v_old_sub text := current_setting('request.jwt.claim.sub', true);
  v_old_role text := current_setting('request.jwt.claim.role', true);
  v_payload jsonb := COALESCE(p_payload,'{}'::jsonb);
  v_result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN jsonb_build_object('ok',false,'code','forbidden','error','Somente o backend administrativo pode usar esta ponte.');
  END IF;
  IF p_actor_id IS NULL OR NOT EXISTS(
    SELECT 1 FROM public.profiles p WHERE p.id=p_actor_id
      AND p.role IN ('owner','admin') AND COALESCE(p.is_active,true)=true
  ) THEN
    RETURN jsonb_build_object('ok',false,'code','forbidden','error','Ator administrativo invalido.');
  END IF;

  PERFORM set_config('request.jwt.claims',json_build_object('sub',p_actor_id,'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',p_actor_id::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);

  IF p_operation='delete_pre_registered_client' THEN
    v_result := public.admin_delete_pre_registered_client(
      NULLIF(v_payload->>'pre_client_id','')::uuid,
      v_payload->>'reason',
      COALESCE((v_payload->>'cancel_future_appointments')::boolean,true));
  ELSIF p_operation='set_block_status' THEN
    v_result := public.admin_set_client_block_status(
      NULLIF(v_payload->>'client_id','')::uuid,v_payload->>'action',
      v_payload->>'reason',v_payload->>'violated_clause',
      NULLIF(v_payload->>'blocked_until','')::timestamptz,
      COALESCE((v_payload->>'cancel_future_appointments')::boolean,true));
  ELSIF p_operation='ban_client' THEN
    v_result := public.admin_ban_and_erase_client(
      NULLIF(v_payload->>'client_id','')::uuid,v_payload->>'reason',v_payload->>'violated_clause');
  ELSE
    v_result := jsonb_build_object('ok',false,'code','invalid_operation','error','Operacao administrativa desconhecida.');
  END IF;

  PERFORM set_config('request.jwt.claims',COALESCE(v_old_claims,''),true);
  PERFORM set_config('request.jwt.claim.sub',COALESCE(v_old_sub,''),true);
  PERFORM set_config('request.jwt.claim.role',COALESCE(v_old_role,''),true);
  RETURN v_result;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims',COALESCE(v_old_claims,''),true);
  PERFORM set_config('request.jwt.claim.sub',COALESCE(v_old_sub,''),true);
  PERFORM set_config('request.jwt.claim.role',COALESCE(v_old_role,''),true);
  RAISE;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_delete_pre_registered_client(uuid,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_pre_registered_client(uuid,text,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_set_client_block_status(uuid,text,text,text,timestamptz,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_client_block_status(uuid,text,text,text,timestamptz,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_ban_and_erase_client(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_ban_and_erase_client(uuid,text,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.mq_admin_rpc_with_actor(uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mq_admin_rpc_with_actor(uuid,text,jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
