-- Correcoes idempotentes de CPF, conversao de pre-cadastro, notificacoes e indices.
-- Schema confirmado em producao: notification_events, pre_registered_client_id,
-- pre_client_id em pagamentos, recibos e pendencias.

CREATE OR REPLACE FUNCTION public.is_valid_cpf(p_cpf text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
DECLARE
  v_clean text;
  v_sum integer;
  v_rem integer;
  v_dv1 integer;
  v_dv2 integer;
  i integer;
BEGIN
  v_clean := regexp_replace(coalesce(p_cpf, ''), '[^0-9]', '', 'g');
  IF length(v_clean) <> 11 THEN
    RETURN false;
  END IF;
  IF v_clean = repeat(substr(v_clean, 1, 1), 11) THEN
    RETURN false;
  END IF;

  v_sum := 0;
  FOR i IN 1..9 LOOP
    v_sum := v_sum + substr(v_clean, i, 1)::integer * (11 - i);
  END LOOP;
  v_rem := v_sum % 11;
  v_dv1 := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;
  IF v_dv1 <> substr(v_clean, 10, 1)::integer THEN
    RETURN false;
  END IF;

  v_sum := 0;
  FOR i IN 1..10 LOOP
    v_sum := v_sum + substr(v_clean, i, 1)::integer * (12 - i);
  END LOOP;
  v_rem := v_sum % 11;
  v_dv2 := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;
  IF v_dv2 <> substr(v_clean, 11, 1)::integer THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;
GRANT EXECUTE ON FUNCTION public.is_valid_cpf(text) TO anon, authenticated, service_role;

-- Usa o formato historico da tabela, limpa CPF antes de validar e não rejeita
-- edicoes de outros campos quando o CPF existente permanece inalterado.
CREATE OR REPLACE FUNCTION public.update_my_account_identity(
  p_cpf text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_full_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_cpf_digits text;
  v_old_cpf_digits text;
  v_phone_digits text;
  v_new_cpf text;
  v_new_phone text;
  v_new_name text;
  v_cpf_changed boolean := false;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'E necessario estar autenticado.' USING errcode = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_actor FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Perfil nao encontrado.' USING errcode = 'P0002';
  END IF;

  IF p_cpf IS NOT NULL THEN
    IF left(upper(btrim(p_cpf)), 4) = 'BAN-'
       AND left(coalesce(v_profile.cpf, ''), 4) = 'BAN-' THEN
      v_cpf_changed := false;
    ELSE
      v_cpf_digits := regexp_replace(coalesce(p_cpf, ''), '[^0-9]', '', 'g');
      v_old_cpf_digits := regexp_replace(coalesce(v_profile.cpf, ''), '[^0-9]', '', 'g');

      IF v_cpf_digits IS NOT DISTINCT FROM v_old_cpf_digits THEN
        v_cpf_changed := false;
      ELSIF v_cpf_digits = '' AND v_profile.role IN ('owner', 'admin') THEN
        v_new_cpf := NULL;
        v_cpf_changed := true;
      ELSE
        IF NOT public.is_valid_cpf(v_cpf_digits) THEN
          RAISE EXCEPTION 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' USING errcode = '22023';
        END IF;

        IF v_profile.cpf ~ '^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$' THEN
          v_new_cpf := substr(v_cpf_digits, 1, 3) || '.' || substr(v_cpf_digits, 4, 3) || '.' || substr(v_cpf_digits, 7, 3) || '-' || substr(v_cpf_digits, 10, 2);
        ELSE
          v_new_cpf := v_cpf_digits;
        END IF;
        v_cpf_changed := true;
      END IF;
    END IF;
  END IF;

  IF v_cpf_changed AND v_new_cpf IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id <> v_actor
      AND left(coalesce(p.cpf, ''), 4) <> 'BAN-'
      AND regexp_replace(coalesce(p.cpf, ''), '[^0-9]', '', 'g') = v_cpf_digits
  ) THEN
    RAISE EXCEPTION 'Este CPF ja esta cadastrado em outra conta.' USING errcode = 'P0001';
  END IF;

  IF p_phone IS NOT NULL THEN
    v_phone_digits := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
    IF v_phone_digits = '' OR length(v_phone_digits) < 10 OR length(v_phone_digits) > 15 THEN
      RAISE EXCEPTION 'Informe um telefone valido com 10 a 15 digitos.' USING errcode = '22023';
    END IF;
    v_new_phone := p_phone;
    IF EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id <> v_actor
        AND right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), 11) = right(v_phone_digits, 11)
    ) THEN
      RAISE EXCEPTION 'Este telefone ja esta cadastrado em outra conta.' USING errcode = 'P0001';
    END IF;
  END IF;

  IF p_full_name IS NOT NULL AND btrim(p_full_name) <> '' THEN
    v_new_name := btrim(p_full_name);
  END IF;

  IF v_profile.role = 'client' AND v_cpf_changed AND v_new_cpf IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.identity_restrictions r
       WHERE r.restriction_type = 'banned'
         AND r.cpf_hash = public.hash_identity_value('cpf', v_cpf_digits)
     ) THEN
    RAISE EXCEPTION 'Este CPF esta bloqueado por restricao de seguranca.' USING errcode = '42501';
  END IF;

  UPDATE public.profiles
  SET cpf = CASE WHEN v_cpf_changed THEN v_new_cpf ELSE cpf END,
      phone = coalesce(v_new_phone, phone),
      full_name = coalesce(v_new_name, full_name),
      updated_at = now()
  WHERE id = v_actor
  RETURNING * INTO v_profile;

  INSERT INTO public.audit_logs(user_id, action, resource, details)
  VALUES (
    v_actor,
    'account_identity_updated',
    'profiles',
    jsonb_build_object(
      'profile_id', v_actor,
      'cpf_updated', v_cpf_changed,
      'phone_updated', v_new_phone IS NOT NULL,
      'full_name_updated', v_new_name IS NOT NULL
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_profile.id,
    'full_name', v_profile.full_name,
    'email', v_profile.email,
    'cpf', v_profile.cpf,
    'phone', v_profile.phone,
    'role', v_profile.role
  );
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Este CPF ou telefone ja esta cadastrado em outra conta.' USING errcode = '23505';
END;
$$;

-- Índices adicionais: os equivalentes já existentes não são recriados.
CREATE INDEX IF NOT EXISTS pre_registered_clients_created_desc_idx
  ON public.pre_registered_clients(created_at DESC);
CREATE INDEX IF NOT EXISTS pre_registration_tokens_pre_client_expiry_idx
  ON public.pre_registration_tokens(pre_registered_client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS profiles_role_status_created_idx
  ON public.profiles(role, account_status, created_at DESC);
CREATE INDEX IF NOT EXISTS appointments_client_status_idx
  ON public.appointments(client_id, status);
CREATE INDEX IF NOT EXISTS appointments_pre_client_status_idx
  ON public.appointments(pre_registered_client_id, status);
CREATE INDEX IF NOT EXISTS gmail_push_bot_queue_status_created_idx
  ON public.gmail_push_bot_queue(status, created_at ASC);
-- notification_events é a central oficial em uso. Campos nullable são aditivos
-- para não reescrever eventos históricos nem exigir migração de dados.
ALTER TABLE public.notification_events
  ADD COLUMN IF NOT EXISTS origin text,
  ADD COLUMN IF NOT EXISTS deduplication_key text,
  ADD COLUMN IF NOT EXISTS read_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS notification_events_deduplication_key_uidx
  ON public.notification_events(deduplication_key)
  WHERE deduplication_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.admin_list_pre_registered_clients_fast()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.is_admin_or_owner()
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  WITH latest_tokens AS (
    SELECT DISTINCT ON (t.pre_registered_client_id)
      t.pre_registered_client_id,
      t.encrypted_token,
      t.expires_at,
      t.used_at
    FROM public.pre_registration_tokens t
    ORDER BY t.pre_registered_client_id, t.created_at DESC, t.id DESC
  ), appointment_counts AS (
    SELECT
      a.pre_registered_client_id,
      count(*) FILTER (
        WHERE a.status IN ('pending', 'confirmed', 'suspended', 'in_progress')
          AND a.deleted_at IS NULL
          AND a.archived_at IS NULL
      )::integer AS active_count,
      count(*)::integer AS total_count
    FROM public.appointments a
    WHERE a.pre_registered_client_id IS NOT NULL
    GROUP BY a.pre_registered_client_id
  ), records AS (
    SELECT
      pc.*,
      coalesce(ac.active_count, 0) AS active_appointments_count,
      coalesce(ac.total_count, 0) AS total_appointments_count,
      lt.encrypted_token AS latest_token,
      lt.expires_at AS latest_token_expires_at,
      lt.used_at AS latest_token_used_at
    FROM public.pre_registered_clients pc
    LEFT JOIN appointment_counts ac ON ac.pre_registered_client_id = pc.id
    LEFT JOIN latest_tokens lt ON lt.pre_registered_client_id = pc.id
  )
  SELECT jsonb_build_object(
    'items', coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC), '[]'::jsonb),
    'total', count(*)::integer,
    'server_time', now()
  )
  INTO v_result
  FROM records r;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_client_signup_notification(
  p_client_id uuid,
  p_origin text DEFAULT 'normal',
  p_pre_client_name text DEFAULT NULL,
  p_migrated_appointments_count integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  IF auth.uid() IS DISTINCT FROM p_client_id
     AND NOT public.is_admin_or_owner()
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
    v_message := coalesce(nullif(btrim(v_client.full_name), ''), 'Cliente') ||
      ' realizou um novo cadastro na plataforma.';
    v_push_title := 'Novo cadastro de cliente (Cadastro normal)';
  END IF;

  INSERT INTO public.notification_events(
    recipient_role, event_type, title, message, metadata, category,
    related_entity_type, related_entity_id, origin, deduplication_key,
    is_read, read_at
  ) VALUES (
    'admin', v_event_type, v_title, v_message,
    jsonb_build_object(
      'client_id', p_client_id,
      'origin', v_origin,
      'pre_client_name', p_pre_client_name,
      'migrated_appointments_count', v_count,
      'pre_client_deleted', v_origin = 'preregistration_link'
    ),
    'general', 'profile', p_client_id, v_origin, v_dedupe_key, false, NULL
  )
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
    WHERE n.deduplication_key = v_dedupe_key
    LIMIT 1;
  END IF;

  -- Uma chave por cliente e administrador evita reenfileirar o mesmo aviso,
  -- permitindo entrega individual ao e-mail e ao Push PWA de cada administrador.
  FOR v_admin IN
    SELECT p.id, p.email, p.full_name
    FROM public.profiles p
    WHERE p.role IN ('owner', 'admin') AND coalesce(p.is_active, true)
    ORDER BY (p.role = 'owner') DESC, p.id
  LOOP
    INSERT INTO public.gmail_push_bot_queue AS q(
      bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
      subject, email_body_text, push_title, push_body, push_category,
      action_url, payload, dedupe_key
    ) VALUES (
      'direct_message', 'admin_only', v_admin.id, v_admin.email, v_admin.full_name,
      CASE WHEN v_origin = 'preregistration_link' THEN v_title ELSE 'Novo cadastro de cliente (Cadastro normal)' END,
      v_message, v_push_title, v_message, 'client_signup', '/admin',
      jsonb_build_object(
        'client_id', p_client_id,
        'origin', v_origin,
        'event_type', v_event_type,
        'pre_client_name', p_pre_client_name,
        'pre_client_deleted', v_origin = 'preregistration_link',
        'migrated_appointments_count', v_count
      ),
      v_dedupe_key || ':' || v_admin.id::text
    )
    ON CONFLICT (dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'processing', 'sent')
    DO UPDATE SET
      subject = EXCLUDED.subject,
      email_body_text = EXCLUDED.email_body_text,
      push_title = EXCLUDED.push_title,
      push_body = EXCLUDED.push_body,
      payload = EXCLUDED.payload
    WHERE q.status IN ('queued', 'processing');
    GET DIAGNOSTICS v_queue_count = ROW_COUNT;
  END LOOP;

  RETURN jsonb_build_object(
    'notified', true,
    'client_id', p_client_id,
    'origin', v_origin,
    'event_type', v_event_type,
    'notification_id', v_notification_id,
    'queue_rows_touched', v_queue_count
  );
END;
$$;

-- O cadastro via Auth já marca app_metadata.signup_origin antes do INSERT do
-- perfil. A falha de notificação nunca bloqueia a criação da conta.
CREATE OR REPLACE FUNCTION public.notify_client_signup_after_profile_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_origin text := 'normal';
  v_user_origin text;
  v_result jsonb;
BEGIN
  IF NEW.role <> 'client' THEN
    RETURN NEW;
  END IF;

  SELECT u.raw_app_meta_data ->> 'signup_origin'
  INTO v_user_origin
  FROM auth.users u
  WHERE u.id = NEW.id;

  IF v_user_origin = 'preregistration_link' THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_result := public.register_client_signup_notification(NEW.id, v_origin, NULL, 0);
  EXCEPTION WHEN OTHERS THEN
    -- Fallback interno para signups iniciados por sessão anon: mantém a
    -- garantia do evento sem permitir que a notificação derrube o cadastro.
    BEGIN
      INSERT INTO public.notification_events(
        recipient_role, event_type, title, message, metadata, category,
        related_entity_type, related_entity_id, origin, deduplication_key
      ) VALUES (
        'admin', 'client_signup_normal', 'Novo cadastro de cliente',
        coalesce(nullif(btrim(NEW.full_name), ''), 'Cliente') || ' realizou um novo cadastro na plataforma.',
        jsonb_build_object('client_id', NEW.id, 'origin', 'normal'),
        'general', 'profile', NEW.id, 'normal', 'client_signup:' || NEW.id::text
      )
      ON CONFLICT (deduplication_key) WHERE deduplication_key IS NOT NULL DO NOTHING;

      INSERT INTO public.gmail_push_bot_queue(
        bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
        subject, email_body_text, push_title, push_body, push_category,
        action_url, payload, dedupe_key
      )
      SELECT
        'direct_message', 'admin_only', p.id, p.email, p.full_name,
        'Novo cadastro de cliente (Cadastro normal)',
        coalesce(nullif(btrim(NEW.full_name), ''), 'Cliente') || ' realizou um novo cadastro na plataforma.',
        'Novo cadastro de cliente (Cadastro normal)',
        coalesce(nullif(btrim(NEW.full_name), ''), 'Cliente') || ' realizou um novo cadastro na plataforma.',
        'client_signup', '/admin', jsonb_build_object('client_id', NEW.id, 'origin', 'normal'),
        'client_signup:' || NEW.id::text || ':' || p.id::text
      FROM public.profiles p
      WHERE p.role IN ('owner', 'admin') AND coalesce(p.is_active, true)
      ON CONFLICT (dedupe_key)
        WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'processing', 'sent')
      DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;

  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS profiles_notify_client_signup ON public.profiles;
CREATE TRIGGER profiles_notify_client_signup
AFTER INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.notify_client_signup_after_profile_insert();

CREATE OR REPLACE FUNCTION public.complete_preregistration_conversion(
  p_token text,
  p_client_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_client_id uuid := coalesce(p_client_id, auth.uid());
  v_token public.pre_registration_tokens%rowtype;
  v_pre public.pre_registered_clients%rowtype;
  v_profile public.profiles%rowtype;
  v_migrated_appointments_count integer := 0;
  v_migrated_payments_count integer := 0;
  v_migrated_receipts_count integer := 0;
  v_migrated_pendencies_count integer := 0;
  v_migrated_renewals_count integer := 0;
  v_notification jsonb;
  v_existing jsonb;
BEGIN
  IF v_client_id IS NULL THEN
    RAISE EXCEPTION 'Cliente obrigatorio.' USING errcode = '42501';
  END IF;
  IF auth.uid() IS DISTINCT FROM v_client_id
     AND NOT public.is_admin_or_owner()
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;
  IF p_token IS NULL OR btrim(p_token) = '' THEN
    RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_profile FROM public.profiles p WHERE p.id = v_client_id;
  IF NOT FOUND OR v_profile.role <> 'client' THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_token
  FROM public.pre_registration_tokens t
  WHERE t.token_hash = p_token
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT l.details INTO v_existing
    FROM public.audit_logs l
    WHERE l.action = 'preregistration_converted_and_deleted'
      AND l.details ->> 'token_hash' = p_token
      AND l.details ->> 'profile_id' = v_client_id::text
    ORDER BY l.created_at DESC
    LIMIT 1;
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object(
        'converted', true,
        'already_converted', true,
        'pre_client_deleted', true,
        'client_id', v_client_id,
        'pre_client_id', v_existing ->> 'pre_client_id',
        'migrated_appointments_count', coalesce((v_existing ->> 'migrated_appointments_count')::integer, 0),
        'notification_created', true,
        'success', true,
        'ok', true,
        'code', 'converted',
        'profile_id', v_client_id,
        'migrated_appointments', coalesce((v_existing ->> 'migrated_appointments_count')::integer, 0)
      );
    END IF;
    RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode = 'P0001';
  END IF;

  IF v_token.status = 'used' AND v_token.used_by_user_id = v_client_id THEN
    RETURN jsonb_build_object(
      'converted', true, 'already_converted', true, 'pre_client_deleted', true,
      'client_id', v_client_id, 'pre_client_id', v_token.pre_registered_client_id,
      'migrated_appointments_count', 0, 'notification_created', true,
      'success', true, 'ok', true, 'code', 'converted', 'profile_id', v_client_id,
      'migrated_appointments', 0
    );
  END IF;

  IF v_token.status <> 'active'
     OR v_token.used_at IS NOT NULL
     OR v_token.expires_at <= now()
     OR v_token.pre_registered_client_id IS NULL THEN
    RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_pre
  FROM public.pre_registered_clients pc
  WHERE pc.id = v_token.pre_registered_client_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOKEN_INVALID_OR_USED' USING errcode = 'P0001';
  END IF;

  UPDATE public.appointments a
  SET client_id = v_client_id,
      pre_registered_client_id = NULL,
      client_name_snapshot = coalesce(a.client_name_snapshot, v_pre.first_name),
      client_contact_snapshot = coalesce(a.client_contact_snapshot, v_pre.phone),
      updated_at = now()
  WHERE a.pre_registered_client_id = v_pre.id;
  GET DIAGNOSTICS v_migrated_appointments_count = ROW_COUNT;

  UPDATE public.payments p
  SET client_id = v_client_id, pre_client_id = NULL
  WHERE p.pre_client_id = v_pre.id;
  GET DIAGNOSTICS v_migrated_payments_count = ROW_COUNT;

  UPDATE public.payment_receipts r
  SET client_id = v_client_id, pre_client_id = NULL
  WHERE r.pre_client_id = v_pre.id;
  GET DIAGNOSTICS v_migrated_receipts_count = ROW_COUNT;

  UPDATE public.admin_pendencies p
  SET client_id = v_client_id, pre_client_id = NULL, updated_at = now()
  WHERE p.pre_client_id = v_pre.id;
  GET DIAGNOSTICS v_migrated_pendencies_count = ROW_COUNT;

  UPDATE public.appointment_renewal_requests r
  SET client_id = v_client_id, pre_client_id = NULL
  WHERE r.pre_client_id = v_pre.id;
  GET DIAGNOSTICS v_migrated_renewals_count = ROW_COUNT;

  INSERT INTO public.system_archives(
    archive_category, source_table, source_record_id, owner_user_id,
    client_display_label, is_anonymized, title, subtitle, original_status,
    archive_reason, reference_date, payload, archived_by
  ) VALUES (
    'converted_pre_registered_client', 'pre_registered_clients', v_pre.id,
    v_client_id, v_pre.first_name, false,
    'Pre-cadastro convertido', 'Conversao via link unico', v_pre.status,
    'Cadastro concluido via link unico', now(),
    jsonb_build_object(
      'pre_client_id', v_pre.id,
      'first_name', v_pre.first_name,
      'phone', v_pre.phone,
      'contact_channel', v_pre.contact_channel,
      'created_at', v_pre.created_at,
      'converted_profile_id', v_client_id,
      'token_id', v_token.id,
      'migrated_appointments_count', v_migrated_appointments_count,
      'migrated_payments_count', v_migrated_payments_count,
      'migrated_receipts_count', v_migrated_receipts_count,
      'migrated_pendencies_count', v_migrated_pendencies_count,
      'migrated_renewals_count', v_migrated_renewals_count,
      'conversion_snapshot', true
    ),
    v_client_id
  )
  ON CONFLICT (source_table, source_record_id, archive_category) DO NOTHING;

  INSERT INTO public.audit_logs(user_id, action, resource, details)
  VALUES (
    v_client_id,
    'preregistration_converted_and_deleted',
    'pre_registered_clients',
    jsonb_build_object(
      'pre_client_id', v_pre.id,
      'profile_id', v_client_id,
      'token_hash', p_token,
      'contact_channel', v_pre.contact_channel,
      'pre_client_name', v_pre.first_name,
      'migrated_appointments_count', v_migrated_appointments_count,
      'migrated_payments_count', v_migrated_payments_count,
      'migrated_receipts_count', v_migrated_receipts_count,
      'migrated_pendencies_count', v_migrated_pendencies_count,
      'migrated_renewals_count', v_migrated_renewals_count,
      'pre_client_deleted', true
    )
  );

  DELETE FROM public.pre_registration_tokens t
  WHERE t.pre_registered_client_id = v_pre.id;
  DELETE FROM public.pre_registered_clients pc WHERE pc.id = v_pre.id;

  UPDATE public.profiles
  SET whatsapp_verified = false,
      whatsapp_verified_at = NULL,
      whatsapp_verified_phone = NULL,
      first_login_completed_at = NULL
  WHERE id = v_client_id AND role = 'client';

  v_notification := public.register_client_signup_notification(
    v_client_id, 'preregistration_link', v_pre.first_name,
    v_migrated_appointments_count
  );

  RETURN jsonb_build_object(
    'converted', true,
    'pre_client_deleted', true,
    'client_id', v_client_id,
    'pre_client_id', v_pre.id,
    'pre_client_name', v_pre.first_name,
    'migrated_appointments_count', v_migrated_appointments_count,
    'notification_created', coalesce((v_notification ->> 'notified')::boolean, false),
    'success', true,
    'ok', true,
    'code', 'converted',
    'profile_id', v_client_id,
    'contact_channel', v_pre.contact_channel,
    'migrated_appointments', v_migrated_appointments_count,
    'migrated_payments', v_migrated_payments_count,
    'migrated_receipts', v_migrated_receipts_count,
    'migrated_pendencies', v_migrated_pendencies_count,
    'migrated_renewal_requests', v_migrated_renewals_count,
    'notification', v_notification
  );
END;
$$;

-- Compatibilidade da RPC antiga usada por clientes já implantados.
CREATE OR REPLACE FUNCTION public.claim_pre_registered_account(
  p_token_hash text,
  p_new_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN public.complete_preregistration_conversion(p_token_hash, p_new_user_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_notifications_fast(p_limit integer DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT public.is_admin_or_owner()
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC)
      FROM (
        SELECT n.*
        FROM public.notification_events n
        WHERE n.recipient_role IN ('admin', 'all')
           OR n.recipient_user_id = auth.uid()
        ORDER BY n.created_at DESC
        LIMIT greatest(1, least(coalesce(p_limit, 40), 200))
      ) q
    ), '[]'::jsonb),
    'unread_count', (
      SELECT count(*)::integer
      FROM public.notification_events n
      WHERE NOT n.is_read
        AND (n.recipient_role IN ('admin', 'all') OR n.recipient_user_id = auth.uid())
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_mark_notifications_read(p_notification_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT public.is_admin_or_owner()
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  IF p_notification_id IS NULL THEN
    UPDATE public.notification_events
    SET is_read = true, read_at = coalesce(read_at, now())
    WHERE NOT is_read AND recipient_role IN ('admin', 'all');
  ELSE
    UPDATE public.notification_events
    SET is_read = true, read_at = coalesce(read_at, now())
    WHERE id = p_notification_id AND recipient_role IN ('admin', 'all');
  END IF;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'updated', v_count,
    'notification_id', p_notification_id,
    'marked_all', p_notification_id IS NULL
  );
END;
$$;

-- Grants explícitos e recarga de schema cache PostgREST.
REVOKE ALL ON FUNCTION public.admin_list_pre_registered_clients_fast() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_pre_registered_clients_fast() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.register_client_signup_notification(uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_client_signup_notification(uuid, text, text, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.complete_preregistration_conversion(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_preregistration_conversion(text, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_pre_registered_account(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_pre_registered_account(text, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_list_notifications_fast(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_notifications_fast(integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_mark_notifications_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_notifications_read(uuid) TO authenticated, service_role;

ANALYZE public.profiles;
ANALYZE public.pre_registered_clients;
ANALYZE public.pre_registration_tokens;
ANALYZE public.appointments;
ANALYZE public.payments;
ANALYZE public.admin_pendencies;
ANALYZE public.gmail_push_bot_queue;
ANALYZE public.notification_events;

NOTIFY pgrst, 'reload schema';
