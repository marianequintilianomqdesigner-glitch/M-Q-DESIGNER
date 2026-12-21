-- ============================================================================
-- AUDITORIA FINANCEIRA, HISTORICO E AVALIACOES (IDEMPOTENTE)
-- Aplica somente o estritamente necessario. Nenhuma tabela de negocio e
-- apagada e nenhum lancamento financeiro real e removido.
-- ============================================================================
BEGIN;

-- 1. Colunas de controle de exclusao de historico (idempotente) ------------
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS history_deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS history_deleted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS history_deleted_role text,
  ADD COLUMN IF NOT EXISTS history_delete_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND conname = 'appointments_history_deleted_role_check'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_history_deleted_role_check
      CHECK (history_deleted_role IS NULL OR history_deleted_role IN ('admin', 'owner', 'client'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_appointments_history_visible
  ON public.appointments (client_id, status, appointment_date DESC)
  WHERE history_deleted_at IS NULL;

-- 2. Registro fantasma removido: agendamento FUTURO marcado como 'completed'
--    sem pagamento e duplicado de um agendamento ativo do mesmo horario.
--    Snapshot + auditoria sao gravados antes da limpeza.
DO $$
DECLARE
  v_appt public.appointments%rowtype;
BEGIN
  SELECT * INTO v_appt
  FROM public.appointments
  WHERE id = '63e3544c-5639-4786-b8f9-b5a99f33729f'
  FOR UPDATE;

  IF FOUND
     AND v_appt.status = 'completed'
     AND v_appt.scheduled_date > (now() AT TIME ZONE 'America/Porto_Velho')::date
     AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.appointment_id = v_appt.id)
     AND NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.appointment_id = v_appt.id)
     AND NOT EXISTS (SELECT 1 FROM public.cash_transactions c WHERE c.appointment_id = v_appt.id)
  THEN
    INSERT INTO public.system_archives (
      archive_category, source_table, source_record_id, owner_user_id,
      client_display_label, title, subtitle, original_status, archive_reason,
      amount_snapshot, reference_date, payload, archived_by
    ) VALUES (
      'deleted_history_by_admin', 'appointments', v_appt.id, v_appt.client_id,
      COALESCE(NULLIF(btrim(v_appt.client_name_snapshot), ''), 'Cliente'),
      COALESCE(NULLIF(btrim(v_appt.service_snapshot_name), ''), v_appt.service_name, 'Atendimento'),
      to_char(v_appt.scheduled_date, 'DD/MM/YYYY') || ' ' || COALESCE(v_appt.start_time::text, ''),
      v_appt.status,
      'Registro fantasma: data futura marcada como concluida sem pagamento e duplicado de agendamento ativo',
      COALESCE(v_appt.price_snapshot, v_appt.price, 0),
      v_appt.scheduled_date::timestamptz,
      to_jsonb(v_appt),
      NULL
    )
    ON CONFLICT (source_table, source_record_id, archive_category) DO UPDATE
      SET payload = excluded.payload,
          archive_reason = excluded.archive_reason,
          archived_at = now();

    DELETE FROM public.reviews WHERE appointment_id = v_appt.id;
    DELETE FROM public.admin_pendencies WHERE appointment_id = v_appt.id;
    DELETE FROM public.appointment_renewal_requests WHERE appointment_id = v_appt.id;
    DELETE FROM public.maintenance_reminders WHERE appointment_id = v_appt.id;
    DELETE FROM public.appointment_status_history WHERE appointment_id = v_appt.id;
    DELETE FROM public.payment_receipts WHERE appointment_id = v_appt.id;
    DELETE FROM public.payments WHERE appointment_id = v_appt.id;
    DELETE FROM public.cash_transactions WHERE appointment_id = v_appt.id;
    UPDATE public.appointments SET rescheduled_from_id = NULL WHERE rescheduled_from_id = v_appt.id;

    PERFORM public.auto_resolve_related_notifications(
      'appointment', v_appt.id, NULL, 'Registro fantasma removido pela administracao'
    );

    DELETE FROM public.appointments WHERE id = v_appt.id;

    INSERT INTO public.audit_logs (user_id, action, resource, details)
    VALUES (
      NULL, 'ghost_future_completed_removed', 'appointments',
      jsonb_build_object('appointment_id', v_appt.id, 'scheduled_date', v_appt.scheduled_date, 'price', v_appt.price)
    );
  END IF;
END $$;

-- 3. Sincronizacao Caixa x Pagamentos --------------------------------------
--    Todo pagamento 'paid' com valor recebido precisa de UMA entrada no caixa.
CREATE OR REPLACE FUNCTION public.trg_sync_cash_from_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_desc text;
  v_date date;
BEGIN
  IF NEW.status = 'paid' AND COALESCE(NEW.amount_paid, 0) > 0 THEN
    SELECT COALESCE(NULLIF(btrim(a.service_snapshot_name), ''), NULLIF(btrim(a.service_name), ''), NULLIF(btrim(NEW.service_name_snapshot), ''), 'Atendimento')
           || ' - ' || COALESCE(NULLIF(btrim(a.client_name_snapshot), ''), NULLIF(btrim(NEW.client_name_snapshot), ''), 'Cliente')
      INTO v_desc
      FROM public.appointments a
     WHERE a.id = NEW.appointment_id;

    v_desc := COALESCE(v_desc, COALESCE(NULLIF(btrim(NEW.service_name_snapshot), ''), 'Atendimento'));
    v_date := COALESCE(NEW.paid_at::date, NEW.due_date, CURRENT_DATE);

    IF EXISTS (SELECT 1 FROM public.cash_transactions c WHERE c.payment_id = NEW.id) THEN
      UPDATE public.cash_transactions
         SET amount = NEW.amount_paid,
             transaction_date = v_date
       WHERE payment_id = NEW.id;
    ELSE
      INSERT INTO public.cash_transactions (type, category, description, amount, transaction_date, created_by, payment_id, appointment_id)
      VALUES ('income', 'Atendimento', v_desc, NEW.amount_paid, v_date, NULL, NEW.id, NEW.appointment_id);
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS payments_sync_cash ON public.payments;
CREATE TRIGGER payments_sync_cash
  AFTER INSERT OR UPDATE OF status, amount_paid, paid_at ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.trg_sync_cash_from_payment();

-- 4. Backfill idempotente dos recebimentos reais que faltam no caixa --------
INSERT INTO public.cash_transactions (type, category, description, amount, transaction_date, created_by, payment_id, appointment_id)
SELECT 'income',
       'Atendimento',
       COALESCE(NULLIF(btrim(a.service_snapshot_name), ''), NULLIF(btrim(a.service_name), ''), NULLIF(btrim(p.service_name_snapshot), ''), 'Atendimento')
         || ' - ' || COALESCE(NULLIF(btrim(a.client_name_snapshot), ''), NULLIF(btrim(p.client_name_snapshot), ''), 'Cliente'),
       p.amount_paid,
       COALESCE(p.paid_at::date, p.due_date, CURRENT_DATE),
       NULL,
       p.id,
       p.appointment_id
FROM public.payments p
LEFT JOIN public.appointments a ON a.id = p.appointment_id
WHERE p.status = 'paid'
  AND COALESCE(p.amount_paid, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM public.cash_transactions c WHERE c.payment_id = p.id);

-- 5. Valores identicos entre agenda, pagamentos e caixa (centavo a centavo) -
--    O valor efetivamente recebido passa a ser o valor do atendimento.
UPDATE public.appointments a
   SET price = p.total_recebido,
       price_snapshot = p.total_recebido,
       updated_at = now()
  FROM (
    SELECT appointment_id, ROUND(SUM(COALESCE(amount_paid, 0)), 2) AS total_recebido
      FROM public.payments
     WHERE status = 'paid' AND appointment_id IS NOT NULL
     GROUP BY appointment_id
  ) p
 WHERE a.id = p.appointment_id
   AND p.total_recebido > 0
   AND a.status = 'completed'
   AND (a.price IS DISTINCT FROM p.total_recebido OR a.price_snapshot IS DISTINCT FROM p.total_recebido);

-- 6. RPC oficial unica de avaliacao do cliente ------------------------------
-- As duas sobrecargas antigas causavam o erro 42725
-- (function public.client_submit_review is not unique) no PostgREST.
DROP FUNCTION IF EXISTS public.client_submit_review(uuid, integer, text, boolean);
DROP FUNCTION IF EXISTS public.client_submit_review(uuid, integer, text);

CREATE OR REPLACE FUNCTION public.client_submit_review(
  p_appointment_id uuid,
  p_rating integer,
  p_comment text DEFAULT NULL,
  p_is_public boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_review public.reviews%rowtype;
  v_name text;
  v_queue_id uuid;
  v_queue jsonb;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_bot_enabled boolean;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe uma nota de 1 a 5.');
  end if;

  select * into v_appt from public.appointments where id = p_appointment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Atendimento nao encontrado.');
  end if;
  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este atendimento nao pertence a sua conta.');
  end if;
  if v_appt.status <> 'completed' or v_appt.deleted_at is not null or v_appt.history_deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Somente atendimentos concluidos podem ser avaliados.');
  end if;

  insert into public.reviews (appointment_id, client_id, service_id, rating, comment, is_published, is_public)
  values (p_appointment_id, v_actor, v_appt.service_id, p_rating, v_comment, true, coalesce(p_is_public, true))
  on conflict (appointment_id) do update
    set rating = excluded.rating,
        comment = excluded.comment,
        client_id = excluded.client_id,
        service_id = excluded.service_id,
        is_public = coalesce(p_is_public, public.reviews.is_public, true),
        updated_at = now()
  returning * into v_review;

  select coalesce(bot_enabled, true) into v_bot_enabled from public.bot_automation_settings order by updated_at desc limit 1;
  if coalesce(v_bot_enabled, true) then
    select coalesce(nullif(btrim(full_name), ''), 'Cliente') into v_name from public.profiles where id = v_actor;
    v_name := coalesce(v_name, 'Cliente');
    insert into public.gmail_push_bot_queue (
      bot_flow, target_scope, recipient_name, subject, email_body_text,
      push_title, push_body, push_category, action_url, payload, dedupe_key
    ) values (
      'review_received', 'admin_only', 'Administracao', 'Nova avaliacao recebida',
      format('%s avaliou o atendimento com %s/5 estrelas.%s', v_name, p_rating,
        case when v_comment is not null then ' Comentario: ' || left(v_comment, 300) else '' end),
      'Nova avaliacao recebida',
      format('%s enviou uma avaliacao de %s/5 estrelas.', v_name, p_rating),
      'reviews', '/admin/avaliacoes',
      jsonb_build_object('review_id', v_review.id, 'appointment_id', p_appointment_id, 'client_id', v_actor, 'rating', p_rating,
        'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name)),
      'review_received:' || p_appointment_id::text
    )
    on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent') do nothing
    returning id into v_queue_id;
    v_queue := jsonb_build_object('ok', true, 'queued', v_queue_id is not null, 'queue_id', v_queue_id);
  else
    v_queue := jsonb_build_object('ok', true, 'queued', false, 'skipped', true, 'code', 'bot_disabled');
  end if;

  return jsonb_build_object(
    'ok', true,
    'review', jsonb_build_object(
      'id', v_review.id,
      'appointment_id', v_review.appointment_id,
      'client_id', v_review.client_id,
      'service_id', v_review.service_id,
      'rating', v_review.rating,
      'comment', v_review.comment,
      'is_public', v_review.is_public,
      'created_at', v_review.created_at
    ),
    'bot_event', v_queue
  );
end $$;

-- 7. Permissoes explicitas (cliente nunca precisa de papel administrativo) --
REVOKE ALL ON FUNCTION public.client_submit_review(uuid, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_submit_review(uuid, integer, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.client_delete_own_history_item(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_delete_own_history_item(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.client_list_own_history_fast(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_list_own_history_fast(integer) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_delete_client_history_item(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_client_history_item(uuid, boolean, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_list_client_history_fast(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_client_history_fast(uuid, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.public_list_service_reviews_fast(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_list_service_reviews_fast(uuid, integer) TO anon, authenticated;

COMMIT;
