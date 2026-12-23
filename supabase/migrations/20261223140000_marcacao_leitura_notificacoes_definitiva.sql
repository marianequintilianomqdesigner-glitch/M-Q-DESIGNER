-- ============================================================
-- 20261223140000 — Marcação de leitura de notificações definitiva
-- ------------------------------------------------------------
-- Causa raiz auditada (Supabase real pszsegfwnmbyemmmutqg):
--   1) admin_mark_notifications_read/client_mark_notifications_read
--      retornavam {updated, unread_total} SEM a chave success, mas o
--      frontend (notificationsService) e o handler serverless exigem
--      success === true. O caminho rápido sempre falhava e tudo
--      dependia de fallbacks lentos/inconsistentes.
--   2) A RPC admin marcava apenas a flag compartilhada
--      notification_events.is_read; o estado por usuária vive em
--      notification_user_states. A lista admin (itens e unread_count)
--      lia só a flag, enquanto boot/get_my_notifications leem o
--      estado — fontes divergentes: "sumia" ao sincronizar.
--   3) Cliques em Sino/Página delegavam ao detalhe sem persistir a
--      leitura (staff_get_notification_detail é somente leitura).
-- Correção: contrato único {success, marked_count, notification_id,
-- read_at, unread_count}, gravação nas DUAS fontes (flag + estado
-- por usuária), lista admin ciente do estado, e promoção legítima
-- em register_client_signup_notification limpando estados.
-- Idempotente. Preserva o isolamento Admin x Cliente (PR #29).
-- ============================================================

-- ── 0. Guarda anti-overload: mantém só a assinatura canônica (uuid)
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('admin_mark_notifications_read', 'client_mark_notifications_read')
       AND NOT (p.pronargs = 1 AND p.proargtypes[0] = 'uuid'::regtype::oid)
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;
END $$;

-- ── 1. admin_mark_notifications_read (assinatura única uuid) ──
CREATE OR REPLACE FUNCTION public.admin_mark_notifications_read(p_notification_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $admin_mark$
DECLARE
  v_actor uuid := auth.uid();
  v_ids uuid[] := '{}';
  v_marked integer := 0;
  v_unread integer := 0;
  v_now timestamptz := now();
BEGIN
  IF NOT (public.is_admin_or_owner() OR coalesce(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  IF p_notification_id IS NOT NULL THEN
    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
      FROM public.notification_events n
     WHERE n.id = p_notification_id
        OR (n.related_entity_id = p_notification_id AND NOT coalesce(n.is_read, false));
  ELSE
    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
      FROM public.notification_events n
     WHERE (n.recipient_role IN ('admin', 'all') OR n.recipient_user_id = v_actor)
       AND NOT coalesce(n.is_read, false);
  END IF;

  IF coalesce(array_length(v_ids, 1), 0) > 0 THEN
    UPDATE public.notification_events n
       SET is_read = true,
           read_at = coalesce(n.read_at, v_now)
     WHERE n.id = ANY (v_ids)
       AND NOT coalesce(n.is_read, false);
    GET DIAGNOSTICS v_marked = ROW_COUNT;

    IF v_actor IS NOT NULL THEN
      INSERT INTO public.notification_user_states (user_id, notification_id, is_read, read_at)
      SELECT v_actor, n.id, true, coalesce(n.read_at, v_now)
        FROM public.notification_events n
       WHERE n.id = ANY (v_ids)
      ON CONFLICT (user_id, notification_id) DO UPDATE
         SET is_read = true,
             read_at = coalesce(notification_user_states.read_at, EXCLUDED.read_at);
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_unread
    FROM public.notification_events n
    LEFT JOIN public.notification_user_states st
      ON st.notification_id = n.id AND st.user_id = v_actor
   WHERE (n.recipient_role IN ('admin', 'all') OR n.recipient_user_id = v_actor)
     AND NOT coalesce(st.is_read, n.is_read, false);

  RETURN jsonb_build_object(
    'success', true,
    'marked_count', v_marked,
    'updated', v_marked,
    'notification_id', p_notification_id,
    'read_at', v_now,
    'unread_count', v_unread,
    'unread_total', v_unread
  );
END;
$admin_mark$;

-- ── 2. client_mark_notifications_read (assinatura única uuid) ──
CREATE OR REPLACE FUNCTION public.client_mark_notifications_read(p_notification_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $client_mark$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ids uuid[] := '{}';
  v_marked integer := 0;
  v_unread integer := 0;
BEGIN
  IF v_uid IS NULL AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Sessão expirada.' USING errcode = '42501';
  END IF;

  IF p_notification_id IS NOT NULL THEN
    -- Isolamento: com sessão de cliente, só eventos dela entram.
    IF v_uid IS NOT NULL THEN
      SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
        FROM public.notification_events n
       WHERE n.recipient_user_id = v_uid
         AND (n.id = p_notification_id
                OR (n.related_entity_id = p_notification_id AND NOT coalesce(n.is_read, false)));
    ELSE
      -- service_role (chamada interna confiável): marca o evento alvo.
      SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
        FROM public.notification_events n
       WHERE n.id = p_notification_id
          OR (n.related_entity_id = p_notification_id AND NOT coalesce(n.is_read, false));
    END IF;
  ELSE
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'Sessão expirada.' USING errcode = '42501';
    END IF;
    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
      FROM public.notification_events n
     WHERE n.recipient_user_id = v_uid
       AND public.is_client_allowed_notification_event(n.event_type)
       AND NOT coalesce(n.is_read, false);
  END IF;

  IF coalesce(array_length(v_ids, 1), 0) > 0 THEN
    UPDATE public.notification_events n
       SET is_read = true,
           read_at = coalesce(n.read_at, v_now)
     WHERE n.id = ANY (v_ids)
       AND NOT coalesce(n.is_read, false);
    GET DIAGNOSTICS v_marked = ROW_COUNT;

    IF v_uid IS NOT NULL THEN
      INSERT INTO public.notification_user_states (user_id, notification_id, is_read, read_at)
      SELECT v_uid, n.id, true, coalesce(n.read_at, v_now)
        FROM public.notification_events n
       WHERE n.id = ANY (v_ids)
      ON CONFLICT (user_id, notification_id) DO UPDATE
         SET is_read = true,
             read_at = coalesce(notification_user_states.read_at, EXCLUDED.read_at);
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_unread
    FROM public.notification_events n
    LEFT JOIN public.notification_user_states st
      ON st.notification_id = n.id AND st.user_id = v_uid
   WHERE n.recipient_user_id = v_uid
     AND public.is_client_allowed_notification_event(n.event_type)
     AND NOT coalesce(st.is_read, n.is_read, false);

  RETURN jsonb_build_object(
    'success', true,
    'marked_count', v_marked,
    'updated', v_marked,
    'notification_id', p_notification_id,
    'read_at', v_now,
    'unread_count', v_unread,
    'unread_total', v_unread
  );
END;
$client_mark$;

-- ── 3. mark_notification_read (fallback único, boolean) ───────
CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid DEFAULT NULL, p_mark_all boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $mark_one$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_ids uuid[] := '{}';
  v_visible boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  v_visible := public.is_admin_or_owner();

  IF coalesce(p_mark_all, false) OR p_notification_id IS NULL THEN
    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
      FROM public.notification_events n
     WHERE (n.recipient_user_id = v_uid
              OR (v_visible AND n.recipient_role IN ('admin', 'all')))
       AND NOT coalesce(n.is_read, false);
  ELSE
    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_ids
      FROM public.notification_events n
     WHERE (n.recipient_user_id = v_uid
              OR (v_visible AND n.recipient_role IN ('admin', 'all')))
       AND (n.id = p_notification_id
              OR (n.related_entity_id = p_notification_id AND NOT coalesce(n.is_read, false)));
  END IF;

  IF coalesce(array_length(v_ids, 1), 0) > 0 THEN
    UPDATE public.notification_events n
       SET is_read = true,
           read_at = coalesce(n.read_at, v_now)
     WHERE n.id = ANY (v_ids)
       AND NOT coalesce(n.is_read, false);

    INSERT INTO public.notification_user_states (user_id, notification_id, is_read, read_at)
    SELECT v_uid, n.id, true, coalesce(n.read_at, v_now)
      FROM public.notification_events n
     WHERE n.id = ANY (v_ids)
    ON CONFLICT (user_id, notification_id) DO UPDATE
       SET is_read = true,
           read_at = coalesce(notification_user_states.read_at, EXCLUDED.read_at);
  END IF;

  RETURN true;
END;
$mark_one$;

-- ── 4. admin_list_notifications_fast ciente do estado por usuária ──
CREATE OR REPLACE FUNCTION public.admin_list_notifications_fast(p_limit integer DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $admin_list$
DECLARE
  v_result jsonb;
  v_actor uuid := auth.uid();
BEGIN
  IF NOT public.is_admin_or_owner() AND coalesce(auth.role(), ' ') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  PERFORM public.sync_resolved_notifications_for_user('admin');

  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(item ORDER BY item_created DESC)
        FROM (
          SELECT (to_jsonb(q) || jsonb_build_object(
                    'entity_type', q.related_entity_type,
                    'entity_id', q.related_entity_id,
                    'is_read', coalesce(st.is_read, q.is_read, false),
                    'read_at', coalesce(st.read_at, q.read_at))) AS item,
                 q.created_at AS item_created
            FROM (
              SELECT n.*
                FROM public.notification_events n
               WHERE n.recipient_role IN ('admin', 'all')
                  OR n.recipient_user_id = v_actor
               ORDER BY n.created_at DESC
               LIMIT greatest(1, least(coalesce(p_limit, 40), 200))
            ) q
            LEFT JOIN public.notification_user_states st
              ON st.notification_id = q.id AND st.user_id = v_actor
        ) s
    ), '[]'::jsonb),
    'unread_count', (
      SELECT count(*)::integer
        FROM public.notification_events n
        LEFT JOIN public.notification_user_states st
          ON st.notification_id = n.id AND st.user_id = v_actor
       WHERE (n.recipient_role IN ('admin', 'all') OR n.recipient_user_id = v_actor)
         AND NOT coalesce(st.is_read, n.is_read, false)
    )
  ) INTO v_result;

  RETURN v_result;
END;
$admin_list$;

-- ── 5. Promoção legítima em register_client_signup_notification ──
-- Apenas na promoção real (origin = preregistration_link) os estados
-- de leitura são limpos, tornando o aviso "novo" para a admin.
-- Na rotina normal (mesma chave), NOTHING de leitura é tocado.
CREATE OR REPLACE FUNCTION public.register_client_signup_notification(p_client_id uuid, p_origin text DEFAULT 'normal'::text, p_pre_client_name text DEFAULT NULL::text, p_migrated_appointments_count integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $signup$
DECLARE
  v_client public.profiles%rowtype;
  v_origin text := lower(coalesce(nullif(btrim(p_origin), ''), 'normal'));
  v_event_type text;
  v_title text;
  v_message text;
  v_push_title text;
  v_dedupe_key text;
  v_notification_id uuid;
  v_admin record;
  v_queue_count integer := 0;
  v_count integer := greatest(coalesce(p_migrated_appointments_count, 0), 0);
BEGIN
  IF v_origin NOT IN ('normal', 'preregistration_link') THEN
    RAISE EXCEPTION 'Origem de cadastro invalida.' USING errcode = '22023';
  END IF;
  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'Cliente obrigatorio.' USING errcode = '22023';
  END IF;
  IF auth.uid() IS DISTINCT FROM p_client_id AND NOT public.is_admin_or_owner()
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;
  SELECT * INTO v_client FROM public.profiles p WHERE p.id = p_client_id;
  IF NOT FOUND OR v_client.role <> 'client' THEN
    RETURN jsonb_build_object('notified', false, 'skipped', true);
  END IF;
  v_dedupe_key := 'client_signup:' || p_client_id::text;
  IF v_origin = 'preregistration_link' THEN
    v_event_type := 'client_signup_preregistration';
    v_title := 'Cadastro concluido via link unico';
    v_message := coalesce(nullif(btrim(v_client.full_name), ''), 'Cliente') ||
      ' concluiu o cadastro usando o link unico de pre-cadastro e o pre-cadastro foi excluido automaticamente.' ||
      CASE WHEN v_count > 0 THEN ' Agendamentos migrados: ' || v_count::text || '.' ELSE '' END;
    v_push_title := 'Cadastro concluido via link unico';
  ELSE
    v_event_type := 'client_signup_normal';
    v_title := 'Novo cadastro de cliente';
    v_message := coalesce(nullif(btrim(v_client.full_name), ''), 'Cliente') || ' realizou um novo cadastro na plataforma.';
    v_push_title := 'Novo cadastro de cliente (Cadastro normal)';
  END IF;
  INSERT INTO public.notification_events(recipient_role, event_type, title, message, metadata, category,
    related_entity_type, related_entity_id, origin, deduplication_key, is_read, read_at)
  VALUES ('admin', v_event_type, v_title, v_message,
    jsonb_build_object('client_id', p_client_id, 'origin', v_origin, 'pre_client_name', p_pre_client_name,
      'migrated_appointments_count', v_count, 'pre_client_deleted', v_origin = 'preregistration_link'),
    'general', 'profile', p_client_id, v_origin, v_dedupe_key, false, NULL)
  ON CONFLICT (deduplication_key) WHERE deduplication_key IS NOT NULL
  DO UPDATE SET
    event_type = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN EXCLUDED.event_type ELSE notification_events.event_type END,
    title = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN EXCLUDED.title ELSE notification_events.title END,
    message = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN EXCLUDED.message ELSE notification_events.message END,
    metadata = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN EXCLUDED.metadata ELSE notification_events.metadata END,
    origin = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN EXCLUDED.origin ELSE notification_events.origin END,
    is_read = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN false ELSE notification_events.is_read END,
    read_at = CASE WHEN EXCLUDED.origin = 'preregistration_link' THEN NULL ELSE notification_events.read_at END
  RETURNING id INTO v_notification_id;
  IF v_notification_id IS NULL THEN
    SELECT n.id INTO v_notification_id
      FROM public.notification_events n
     WHERE n.deduplication_key = v_dedupe_key LIMIT 1;
  END IF;
  IF v_origin = 'preregistration_link' THEN
    DELETE FROM public.notification_user_states WHERE notification_id = v_notification_id;
  END IF;
  FOR v_admin IN SELECT p.id, p.email, p.full_name FROM public.profiles p
    WHERE p.role IN ('owner', 'admin') AND coalesce(p.is_active, true)
    ORDER BY (p.role = 'owner') DESC, p.id
  LOOP
    INSERT INTO public.gmail_push_bot_queue AS q(bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category, action_url, payload, dedupe_key)
    VALUES ('direct_message', 'admin_only', v_admin.id, v_admin.email, v_admin.full_name,
      CASE WHEN v_origin = 'preregistration_link' THEN v_title ELSE 'Novo cadastro de cliente (Cadastro normal)' END,
      v_message, v_push_title, v_message, 'client_signup', '/admin',
      jsonb_build_object('client_id', p_client_id, 'origin', v_origin, 'event_type', v_event_type,
        'pre_client_name', p_pre_client_name, 'pre_client_deleted', v_origin = 'preregistration_link',
        'migrated_appointments_count', v_count), v_dedupe_key || ':' || v_admin.id::text)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'processing', 'sent')
    DO UPDATE SET subject = EXCLUDED.subject, email_body_text = EXCLUDED.email_body_text,
      push_title = EXCLUDED.push_title, push_body = EXCLUDED.push_body, payload = EXCLUDED.payload
    WHERE q.status IN ('queued', 'processing');
    GET DIAGNOSTICS v_queue_count = ROW_COUNT;
  END LOOP;
  RETURN jsonb_build_object('notified', true, 'client_id', p_client_id, 'origin', v_origin,
    'event_type', v_event_type, 'notification_id', v_notification_id, 'queue_rows_touched', v_queue_count);
END;
$signup$;

-- ── 6. Reconciliação única (idempotente): flag atrasada vs estado lido ──
UPDATE public.notification_events n
   SET is_read = true,
       read_at = coalesce(n.read_at, st.read_at, now())
  FROM public.notification_user_states st
 WHERE st.notification_id = n.id
   AND st.is_read = true
   AND n.recipient_role IN ('admin', 'all')
   AND NOT coalesce(n.is_read, false);

-- ── 7. Grants mínimos e reload do PostgREST ──
REVOKE ALL ON FUNCTION public.admin_mark_notifications_read(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.client_mark_notifications_read(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_notification_read(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_notifications_read(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_mark_notifications_read(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid, boolean) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
