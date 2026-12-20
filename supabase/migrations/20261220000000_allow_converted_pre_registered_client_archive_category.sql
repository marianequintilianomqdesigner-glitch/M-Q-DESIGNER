-- The live archive CHECK did not yet allow the conversion snapshot category.
-- Preserve every previously valid archive category and add only this one value.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.system_archives'::regclass
      AND conname = 'system_archives_archive_category_check'
      AND pg_get_constraintdef(oid) LIKE '%converted_pre_registered_client%'
  ) THEN
    ALTER TABLE public.system_archives
      DROP CONSTRAINT IF EXISTS system_archives_archive_category_check;
    ALTER TABLE public.system_archives
      ADD CONSTRAINT system_archives_archive_category_check CHECK (archive_category IN (
        'appointment_completed', 'appointment_cancelled', 'appointment_deleted',
        'deleted_appointment', 'completed_appointment', 'cancelled_appointment',
        'client_account_deleted', 'payment_record', 'system_record',
        'deleted_pre_registered_client', 'deleted_pre_registered_appointment',
        'banned_client_history', 'banned_client_appointment',
        'converted_pre_registered_client'
      ));
  END IF;
END;
$migration$;
NOTIFY pgrst, 'reload schema';
