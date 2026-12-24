-- ============================================================
-- 20261223150000 — Exclusão automática definitiva de bloqueios
--                  de agenda vencidos (e desbloqueio vencido)
-- ------------------------------------------------------------
-- Auditoria real (Supabase pszsegfwnmbyemmmutqg):
--   * Tabela real: public.blocked_times
--     (id, block_type, start_date NOT NULL, end_date NOT NULL,
--      period_name, start_time, end_time, reason, created_by).
--     Sem is_recurring/block_date: toda linha é datada. Regras
--     semanais vivem em availability_periods e NUNCA são tocadas.
--   * Zero FKs apontando para blocked_times (DELETE sem trava 23503).
--   * Policies: SELECT staff + ALL write staff (is_owner_or_admin()).
--   * Dados em 2026-12-24 (America/Porto_Velho): 2 vencidos
--     (end_date 2026-12-21) e 1 vigente (2026-12-25 full_day).
-- Regra: end_date < hoje no fuso oficial do estúdio -> DELETE.
-- Idempotente. Não altera nada do que já está pronto.
-- ============================================================

-- ── 0. Índices rápidos de detecção/exclusão ──
CREATE INDEX IF NOT EXISTS idx_blocked_times_end_date
  ON public.blocked_times (end_date);
CREATE INDEX IF NOT EXISTS idx_blocked_times_start_end
  ON public.blocked_times (start_date, end_date);

-- ── 1. Função oficial de limpeza ──
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'cleanup_expired_schedule_blocks'
       AND p.pronargs <> 0
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_schedule_blocks()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $cleanup$
DECLARE
  v_tz text := 'America/Porto_Velho';
  v_today_local date;
  v_deleted_ids jsonb := '[]'::jsonb;
  v_deleted_count integer := 0;
  v_unblocked_count integer := 0;
  v_client record;
  v_notif_ids uuid[];
BEGIN
  BEGIN
    v_tz := coalesce(
      nullif(btrim(public.get_studio_schedule_policies() ->> 'studio_timezone'), ''),
      'America/Porto_Velho'
    );
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Porto_Velho';
  END;
  v_today_local := (now() AT TIME ZONE v_tz)::date;

  -- 1) Bloqueios de agenda datados já encerrados: excluir.
  IF EXISTS (
    SELECT 1 FROM public.blocked_times b WHERE b.end_date < v_today_local
  ) THEN
    WITH deleted AS (
      DELETE FROM public.blocked_times b
       WHERE b.end_date < v_today_local
      RETURNING b.id, b.block_type, b.start_date, b.end_date
    )
    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.start_date), '[]'::jsonb),
           count(*)::integer
      INTO v_deleted_ids, v_deleted_count
      FROM deleted d;

    IF v_deleted_count > 0 THEN
      INSERT INTO public.audit_logs (user_id, action, resource, details)
      VALUES (
        NULL,
        'cleanup_expired_schedule_blocks',
        'blocked_times',
        jsonb_build_object(
          'deleted_count', v_deleted_count,
          'deleted_blocks', v_deleted_ids,
          'studio_today', v_today_local,
          'timezone', v_tz,
          'reason', 'exclusao automatica por encerramento de data'
        )
      );
    END IF;
  END IF;

  -- 2) Salvaguarda: bloqueio temporário vencido de cliente.
  FOR v_client IN
    UPDATE public.profiles p
       SET account_status = 'active',
           is_active = true,
           blocked_until = NULL,
           moderation_reason = NULL,
           violated_clause = NULL,
           blocked_clause_code = NULL,
           blocked_reason_note = NULL,
           updated_at = now()
     WHERE p.role = 'client'
       -- Valor real do dominio: 'blocked_temporary' (nunca 'blocked').
       AND p.account_status = 'blocked_temporary'
       AND p.blocked_until IS NOT NULL
       AND p.blocked_until <= now()
    RETURNING p.id
  LOOP
    v_unblocked_count := v_unblocked_count + 1;

    BEGIN
      PERFORM public.sync_resolved_notifications_for_user(v_client.id::text);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    SELECT coalesce(array_agg(n.id), '{}'::uuid[]) INTO v_notif_ids
      FROM public.notification_events n
     WHERE (n.recipient_user_id = v_client.id OR n.related_entity_id = v_client.id)
       AND n.event_type IN ('account_blocked', 'account_unblocked',
                            'account_deleted_archived', 'client_account_deleted_messages')
       AND NOT coalesce(n.is_read, false);

    IF coalesce(array_length(v_notif_ids, 1), 0) > 0 THEN
      UPDATE public.notification_events n
         SET is_read = true,
             read_at = coalesce(n.read_at, now())
       WHERE n.id = ANY (v_notif_ids);

      INSERT INTO public.notification_user_states (user_id, notification_id, is_read, read_at)
      SELECT v_client.id, n.id, true, coalesce(n.read_at, now())
        FROM public.notification_events n
       WHERE n.id = ANY (v_notif_ids)
      ON CONFLICT (user_id, notification_id) DO UPDATE
         SET is_read = true,
             read_at = coalesce(notification_user_states.read_at, EXCLUDED.read_at);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'cleaned', true,
    'deleted_schedule_blocks_count', v_deleted_count,
    'deleted_block_ids', v_deleted_ids,
    'auto_unblocked_clients_count', v_unblocked_count,
    'studio_today', v_today_local,
    'cleaned_at', now()
  );
END;
$cleanup$;

-- ── 2. RPC oficial de listagem rápida (somente vigentes) ──
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'admin_list_schedule_blocks_fast'
       AND p.pronargs <> 0
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.admin_list_schedule_blocks_fast()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $list_blocks$
DECLARE
  v_cleanup jsonb;
  v_today date;
  v_blocks jsonb := '[]'::jsonb;
BEGIN
  IF NOT (public.is_admin_or_owner() OR public.admin_has_permission('appointments')) THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  v_cleanup := public.cleanup_expired_schedule_blocks();
  v_today := (v_cleanup ->> 'studio_today')::date;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'block_type', b.block_type,
           'start_date', b.start_date,
           'end_date', b.end_date,
           'period_name', b.period_name,
           'start_time', CASE WHEN b.start_time IS NOT NULL THEN to_char(b.start_time, 'HH24:MI') END,
           'end_time', CASE WHEN b.end_time IS NOT NULL THEN to_char(b.end_time, 'HH24:MI') END,
           'reason', b.reason,
           'created_by', b.created_by
         ) ORDER BY b.start_date ASC, b.start_time ASC NULLS LAST, b.id ASC), '[]'::jsonb)
    INTO v_blocks
    FROM public.blocked_times b
   WHERE b.end_date >= v_today;

  RETURN jsonb_build_object(
    'ok', true,
    'studio_today', v_today,
    'server_time', now(),
    'deleted_expired_count', coalesce((v_cleanup ->> 'deleted_schedule_blocks_count')::integer, 0),
    'blocks', v_blocks,
    'blocked_times', v_blocks
  );
END;
$list_blocks$;

-- ── 3. Trava: impedir bloqueio datado para data já encerrada ──
CREATE OR REPLACE FUNCTION public.blocked_times_guard_not_past()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $guard$
DECLARE
  v_tz text := 'America/Porto_Velho';
  v_today date;
BEGIN
  BEGIN
    v_tz := coalesce(
      nullif(btrim(public.get_studio_schedule_policies() ->> 'studio_timezone'), ''),
      'America/Porto_Velho'
    );
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'America/Porto_Velho';
  END;
  v_today := (now() AT TIME ZONE v_tz)::date;

  IF coalesce(NEW.end_date, NEW.start_date) < v_today THEN
    RAISE EXCEPTION 'Nao e possivel bloquear uma data que ja foi encerrada.'
      USING errcode = '22023';
  END IF;

  RETURN NEW;
END;
$guard$;

DROP TRIGGER IF EXISTS trg_blocked_times_prevent_past_block ON public.blocked_times;
CREATE TRIGGER trg_blocked_times_prevent_past_block
  BEFORE INSERT OR UPDATE OF start_date, end_date ON public.blocked_times
  FOR EACH ROW
  EXECUTE FUNCTION public.blocked_times_guard_not_past();

-- ── 4. Integração em tempo real (ultraleve, IF EXISTS) ──
-- 4a. admin_get_agenda_grid(date, date): limpa antes de montar a grade.
DO $$
DECLARE
  v_def text;
  v_anchor text := 'if p_start_date is null or p_end_date is null or p_end_date < p_start_date then';
  v_block text := 'if exists (select 1 from public.blocked_times b where b.end_date < v_today) then' || chr(10)
               || '    perform public.cleanup_expired_schedule_blocks();' || chr(10)
               || '  end if;' || chr(10) || chr(10) || '  ';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'admin_get_agenda_grid'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'admin_get_agenda_grid nao encontrada para integracao.';
  END IF;

  IF v_def NOT ILIKE '%cleanup_expired_schedule_blocks%' THEN
    IF position(v_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora da integracao nao encontrada em admin_get_agenda_grid.';
    END IF;
    EXECUTE replace(v_def, v_anchor, v_block || v_anchor);
  END IF;
END $$;

-- 4b. get_day_schedule_slots_detailed(date, uuid): limpa antes de ler.
DO $$
DECLARE
  v_def text;
  v_anchor text := 'if p_date is null then';
  v_block text := 'if exists (select 1 from public.blocked_times b where b.end_date < v_today) then' || chr(10)
               || '    perform public.cleanup_expired_schedule_blocks();' || chr(10)
               || '  end if;' || chr(10) || chr(10) || '  ';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_day_schedule_slots_detailed'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'get_day_schedule_slots_detailed nao encontrada para integracao.';
  END IF;

  IF v_def NOT ILIKE '%cleanup_expired_schedule_blocks%' THEN
    IF position(v_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora da integracao nao encontrada em get_day_schedule_slots_detailed.';
    END IF;
    EXECUTE replace(v_def, v_anchor, v_block || v_anchor);
  END IF;
END $$;

-- 4c. get_fast_boot_context(): apenas staff e apenas se houver vencido.
DO $$
DECLARE
  v_def text;
  v_anchor text := 'if v_is_staff then select count(*) into v_pend_count from public.admin_pendencies p where p.status = ''open''';
  v_block text := 'if v_is_staff and exists (select 1 from public.blocked_times b where b.end_date < (now() at time zone v_tz)::date) then perform public.cleanup_expired_schedule_blocks(); end if; ';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_fast_boot_context'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'get_fast_boot_context nao encontrada para integracao.';
  END IF;

  IF v_def NOT ILIKE '%cleanup_expired_schedule_blocks%' THEN
    IF position(v_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora da integracao nao encontrada em get_fast_boot_context.';
    END IF;
    EXECUTE replace(v_def, v_anchor, v_block || v_anchor);
  END IF;
END $$;

-- ── 5. Permissões exatas e reload do schema cache ──
REVOKE ALL ON FUNCTION public.cleanup_expired_schedule_blocks() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_schedule_blocks_fast() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_schedule_blocks() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_schedule_blocks_fast() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- ── 6. Limpeza retroativa imediata ──
SELECT public.cleanup_expired_schedule_blocks() AS retroativa;
