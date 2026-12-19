-- Synthetic, transaction-scoped validation for the moderation RPC migration.
-- Run only after the migration. Every created Auth/profile/appointment/payment
-- row is rolled back at the end; no customer or real financial record is used.
BEGIN;

DO $test$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_pre uuid := gen_random_uuid();
  v_block uuid := gen_random_uuid();
  v_ban uuid := gen_random_uuid();
  v_pre_active uuid := gen_random_uuid();
  v_pre_completed uuid := gen_random_uuid();
  v_block_completed uuid := gen_random_uuid();
  v_ban_active uuid := gen_random_uuid();
  v_ban_completed uuid := gen_random_uuid();
  v_payment_pre uuid;
  v_payment_ban uuid;
  v_result jsonb;
  v_email text;
  v_suffix text := replace(gen_random_uuid()::text, '-', '');
  v_phone text := '69' || left(regexp_replace(v_suffix, '[^0-9]', '', 'g'), 10);
BEGIN
  INSERT INTO auth.users(id,email,created_at,updated_at) VALUES
    (v_admin,'arena-rpc-admin-'||v_suffix||'@example.invalid',now(),now()),
    (v_block,'arena-rpc-block-'||v_suffix||'@example.invalid',now(),now()),
    (v_ban,'arena-rpc-ban-'||v_suffix||'@example.invalid',now(),now());

  INSERT INTO public.profiles(id,role,full_name,email,cpf,phone,is_active,account_status,whatsapp_verified,access_code_verified)
  VALUES
    (v_admin,'owner','Arena RPC Test Admin','arena-rpc-admin-'||v_suffix||'@example.invalid','A'||left(v_suffix,10),'A'||left(v_suffix,10),true,'active',false,true),
    (v_block,'client','Arena RPC Block Test','arena-rpc-block-'||v_suffix||'@example.invalid','B'||left(v_suffix,10),'B'||left(v_suffix,10),true,'active',false,true),
    (v_ban,'client','Arena RPC Ban Test','arena-rpc-ban-'||v_suffix||'@example.invalid','C'||left(v_suffix,10),'C'||left(v_suffix,10),true,'active',true,true)
  ON CONFLICT(id) DO UPDATE SET role=excluded.role,full_name=excluded.full_name,
    email=excluded.email,cpf=excluded.cpf,phone=excluded.phone,is_active=excluded.is_active,
    account_status=excluded.account_status,whatsapp_verified=excluded.whatsapp_verified,
    access_code_verified=excluded.access_code_verified;

  INSERT INTO public.pre_registered_clients(id,first_name,phone,contact_channel,status,created_by)
  VALUES(v_pre,'Arena Pre Test',v_phone,'whatsapp','pending',v_admin);

  INSERT INTO public.appointments(
    id,client_id,pre_registered_client_id,service_name,service_snapshot_name,
    price,price_snapshot,duration_minutes,scheduled_date,appointment_date,
    start_time,end_time,period,status,booking_origin,booking_code,
    late_tolerance_snapshot_minutes
  ) VALUES
    (v_pre_active,NULL,v_pre,'Synthetic Service','Synthetic Service',50,50,30,
      current_date+365,time '10:00', time '10:00',time '10:30','morning','confirmed',
      'admin_for_preregistered','ARENA-PRE-ACTIVE-'||left(v_suffix,8),15),
    (v_pre_completed,NULL,v_pre,'Synthetic Service','Synthetic Service',50,50,30,
      current_date-5,current_date-5,time '11:00',time '11:30','morning','completed',
      'admin_for_preregistered','ARENA-PRE-COMPLETED-'||left(v_suffix,8),15);

  INSERT INTO public.payments(appointment_id,pre_client_id,method,payment_type,status,amount_paid,amount_pending,paid_at)
  VALUES(v_pre_completed,v_pre,'pix','full','paid',50,0,now()) RETURNING id INTO v_payment_pre;

  INSERT INTO public.appointments(
    id,client_id,pre_registered_client_id,service_name,service_snapshot_name,
    price,price_snapshot,duration_minutes,scheduled_date,appointment_date,
    start_time,end_time,period,status,booking_origin,booking_code,
    late_tolerance_snapshot_minutes
  ) VALUES
    (v_block_completed,v_block,NULL,'Synthetic Service','Synthetic Service',60,60,30,
      current_date-4,current_date-4,time '12:00',time '12:30','afternoon','completed',
      'standard','ARENA-BLOCK-COMPLETED-'||left(v_suffix,8),15),
    (v_ban_active,v_ban,NULL,'Synthetic Service','Synthetic Service',70,70,30,
      current_date+366,current_date+366,time '13:00',time '13:30','afternoon','confirmed',
      'standard','ARENA-BAN-ACTIVE-'||left(v_suffix,8),15),
    (v_ban_completed,v_ban,NULL,'Synthetic Service','Synthetic Service',80,80,30,
      current_date-3,current_date-3,time '14:00',time '14:30','afternoon','completed',
      'standard','ARENA-BAN-COMPLETED-'||left(v_suffix,8),15);

  INSERT INTO public.payments(appointment_id,client_id,method,payment_type,status,amount_paid,amount_pending,paid_at)
  VALUES(v_ban_completed,v_ban,'pix','full','paid',80,0,now()) RETURNING id INTO v_payment_ban;

  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_admin,'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);

  -- Named arguments exercise PostgREST-facing parameter names and exact arity.
  v_result := public.admin_delete_pre_registered_client(
    p_pre_client_id => v_pre,
    p_reason => 'synthetic validation',
    p_cancel_future_appointments => true
  );
  IF COALESCE((v_result->>'deleted')::boolean,false) IS NOT TRUE
     OR COALESCE((v_result->>'removed_active_appointments')::integer,0) <> 1 THEN
    RAISE EXCEPTION 'pre-registration RPC result mismatch: %',v_result;
  END IF;
  IF EXISTS(SELECT 1 FROM public.appointments WHERE id=v_pre_active) THEN
    RAISE EXCEPTION 'active pre-registration appointment was not removed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.appointments WHERE id=v_pre_completed
      AND pre_registered_client_id IS NULL
      AND client_name_snapshot='Arena Pre Test') THEN
    RAISE EXCEPTION 'completed pre-registration appointment snapshot/link failed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.payments WHERE id=v_payment_pre
      AND pre_client_id IS NULL AND amount_paid=50 AND client_name_snapshot='Arena Pre Test') THEN
    RAISE EXCEPTION 'paid pre-registration payment was not preserved and snapshotted';
  END IF;
  IF EXISTS(SELECT 1 FROM public.pre_registered_clients WHERE id=v_pre) THEN
    RAISE EXCEPTION 'pre-registration row was not deleted';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.system_archives
      WHERE archive_category='deleted_pre_registered_client'
        AND source_table='pre_registered_clients' AND source_record_id=v_pre) THEN
    RAISE EXCEPTION 'pre-registration written archive missing';
  END IF;

  v_result := public.admin_set_client_block_status(
    p_client_id => v_block,
    p_action => 'block_temporary',
    p_reason => 'synthetic validation',
    p_violated_clause => 'CL-03',
    p_blocked_until => now()+interval '7 days',
    p_cancel_future_appointments => true
  );
  IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE
     OR v_result->>'account_status' <> 'blocked_temporary' THEN
    RAISE EXCEPTION 'block RPC result mismatch: %',v_result;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.appointments WHERE id=v_block_completed AND status='completed') THEN
    RAISE EXCEPTION 'completed appointment was changed by block';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_block AND is_active=false
      AND account_status='blocked_temporary') THEN
    RAISE EXCEPTION 'blocked profile state mismatch';
  END IF;

  v_result := public.admin_set_client_block_status(
    p_client_id => v_block,
    p_action => 'active',
    p_reason => 'synthetic unblock',
    p_violated_clause => NULL,
    p_blocked_until => NULL,
    p_cancel_future_appointments => false
  );
  IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE
     OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_block AND is_active=true AND account_status='active') THEN
    RAISE EXCEPTION 'unblock alias failed: %',v_result;
  END IF;

  SELECT email INTO v_email FROM public.profiles WHERE id=v_ban;
  v_result := public.admin_ban_and_erase_client(
    p_client_id => v_ban,
    p_reason => 'synthetic validation',
    p_violated_clause => 'CL-05'
  );
  IF COALESCE((v_result->>'banned')::boolean,false) IS NOT TRUE
     OR v_result->>'client_email_for_notice' IS DISTINCT FROM v_email THEN
    RAISE EXCEPTION 'ban RPC result mismatch: %',v_result;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_ban AND role='client'
      AND account_status='banned' AND is_active=false
      AND full_name='Cliente Banida ('||left(v_ban::text,8)||')') THEN
    RAISE EXCEPTION 'banned profile anonymization failed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.appointments WHERE id=v_ban_active
      AND status='cancelled_by_admin' AND client_id IS NULL
      AND client_name_snapshot='Arena RPC Ban Test') THEN
    RAISE EXCEPTION 'active appointment cancellation/snapshot failed';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.appointments WHERE id=v_ban_completed
      AND status='completed' AND client_id IS NULL
      AND client_name_snapshot='Arena RPC Ban Test') THEN
    RAISE EXCEPTION 'completed appointment history was not preserved';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.payments WHERE id=v_payment_ban
      AND client_id IS NULL AND amount_paid=80 AND client_name_snapshot='Arena RPC Ban Test') THEN
    RAISE EXCEPTION 'paid ban payment history was not preserved';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=v_ban AND banned_until>now()) THEN
    RAISE EXCEPTION 'Supabase Auth user was not revoked/preserved';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.system_archives
      WHERE archive_category='banned_client_history'
        AND source_table='profiles' AND source_record_id=v_ban) THEN
    RAISE EXCEPTION 'banned-client written archive missing';
  END IF;

  RAISE NOTICE 'Synthetic moderation RPC checks passed; all rows will be rolled back.';
END;
$test$;

ROLLBACK;
