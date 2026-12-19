-- Follow-up for the live archive constraint discovered during rollback-only RPC
-- validation. The first migration's category names are included here as an
-- idempotent assertion to keep deployed and fresh-install schemas in sync.
BEGIN;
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
NOTIFY pgrst, 'reload schema';
COMMIT;
