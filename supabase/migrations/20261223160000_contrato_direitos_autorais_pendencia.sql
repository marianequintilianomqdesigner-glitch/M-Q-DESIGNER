-- ============================================================
-- 20261223160000 — Contrato de Direitos Autorais (CRT-MQ-2026-0001)
--                  integrado às Pendências do Administrador
-- ------------------------------------------------------------
-- Auditoria real (Supabase pszsegfwnmbyemmmutqg): o módulo do
-- contrato ainda NÃO existia (0 tabelas, 0 funções). Esta migração
-- cria a fundação mínima completa e já integra a assinatura
-- pendente ao sistema oficial de pendências:
--   * pendência individual e exclusiva para Mariane (owner) e
--     Weslei (developer ativo) — invisível para outros admins,
--     clientes e anon;
--   * impossível dispensar sem assinar (can_dismiss = false);
--   * "Resolver depois" (24h) individual por parte, sem sair da
--     aba Pendências;
--   * some imediatamente para quem já assinou.
-- Idempotente. Preserva 100% das pendências atuais.
-- ============================================================

-- ── 0. Tabela do contrato + seed + RLS ──
CREATE TABLE IF NOT EXISTS public.copyright_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_code text NOT NULL UNIQUE,
  owner_user_id uuid NOT NULL REFERENCES public.profiles(id),
  developer_user_id uuid NOT NULL REFERENCES public.profiles(id),
  owner_signed_at timestamptz,
  developer_signed_at timestamptz,
  owner_pendency_snoozed_until timestamptz,
  developer_pendency_snoozed_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.copyright_contracts
  ADD COLUMN IF NOT EXISTS owner_pendency_snoozed_until timestamptz,
  ADD COLUMN IF NOT EXISTS developer_pendency_snoozed_until timestamptz;

INSERT INTO public.copyright_contracts
  (contract_code, owner_user_id, developer_user_id)
SELECT 'CRT-MQ-2026-0001',
       '036154ee-d65b-47b4-b6c7-237193cf7089'::uuid,
       '06af441b-2a2d-4fb5-85de-cf23cd59a953'::uuid
 WHERE NOT EXISTS (
   SELECT 1 FROM public.copyright_contracts c
    WHERE c.contract_code = 'CRT-MQ-2026-0001'
 );

ALTER TABLE public.copyright_contracts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS copyright_contracts_select_staff ON public.copyright_contracts;
CREATE POLICY copyright_contracts_select_staff
  ON public.copyright_contracts
  FOR SELECT
  TO authenticated
  USING (public.is_admin_or_owner());

-- ── 1. Proteção das assinaturas (imutabilidade + sem DELETE) ──
CREATE OR REPLACE FUNCTION public.copyright_contracts_protect_signatures()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $protect$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Contrato de Direitos Autorais nao pode ser excluido.'
      USING errcode = '42501';
  END IF;

  IF NEW.contract_code IS DISTINCT FROM OLD.contract_code
     OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
     OR NEW.developer_user_id IS DISTINCT FROM OLD.developer_user_id THEN
    RAISE EXCEPTION 'Campos estruturais do Contrato de Direitos Autorais sao imutaveis.'
      USING errcode = '42501';
  END IF;

  IF OLD.owner_signed_at IS NOT NULL
     AND NEW.owner_signed_at IS DISTINCT FROM OLD.owner_signed_at THEN
    RAISE EXCEPTION 'Assinatura da proprietaria ja registrada e imutavel.'
      USING errcode = '42501';
  END IF;

  IF OLD.developer_signed_at IS NOT NULL
     AND NEW.developer_signed_at IS DISTINCT FROM OLD.developer_signed_at THEN
    RAISE EXCEPTION 'Assinatura do desenvolvedor ja registrada e imutavel.'
      USING errcode = '42501';
  END IF;

  IF OLD.owner_signed_at IS NOT NULL
     AND NEW.owner_pendency_snoozed_until IS DISTINCT FROM OLD.owner_pendency_snoozed_until THEN
    RAISE EXCEPTION 'Adiamento encerrado apos a assinatura da proprietaria.'
      USING errcode = '42501';
  END IF;

  IF OLD.developer_signed_at IS NOT NULL
     AND NEW.developer_pendency_snoozed_until IS DISTINCT FROM OLD.developer_pendency_snoozed_until THEN
    RAISE EXCEPTION 'Adiamento encerrado apos a assinatura do desenvolvedor.'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$protect$;

DROP TRIGGER IF EXISTS trg_protect_copyright_contract_signatures ON public.copyright_contracts;
CREATE TRIGGER trg_protect_copyright_contract_signatures
  BEFORE UPDATE OR DELETE ON public.copyright_contracts
  FOR EACH ROW
  EXECUTE FUNCTION public.copyright_contracts_protect_signatures();

-- ── 2. Parte do contrato para um usuário ──
CREATE OR REPLACE FUNCTION public.resolve_copyright_contract_party(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $party$
DECLARE
  v_contract record;
  v_profile record;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF p_user_id = v_contract.owner_user_id THEN
    RETURN 'owner';
  END IF;

  IF p_user_id = v_contract.developer_user_id THEN
    SELECT p.is_active, p.account_status, p.role
      INTO v_profile
      FROM public.profiles p
     WHERE p.id = p_user_id;
    IF FOUND
       AND coalesce(v_profile.is_active, false)
       AND v_profile.account_status = 'active'
       AND v_profile.role = 'admin' THEN
      RETURN 'developer';
    END IF;
    RETURN NULL;
  END IF;

  RETURN NULL;
END;
$party$;

-- ── 3. Item de pendência do contrato para quem está logado ──
CREATE OR REPLACE FUNCTION public.get_viewer_copyright_pendency_item()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $viewer_item$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_snoozed_until timestamptz;
  v_client_name text;
  v_reason text;
BEGIN
  IF v_party IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_party = 'owner' THEN
    IF v_contract.owner_signed_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    v_snoozed_until := v_contract.owner_pendency_snoozed_until;
    v_client_name := 'Mariane Quintiliano Malaquias da Silva';
    v_reason := 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) aguarda sua assinatura eletronica oficial. Clique para ir direto para a assinatura.';
  ELSE
    IF v_contract.developer_signed_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    v_snoozed_until := v_contract.developer_pendency_snoozed_until;
    v_client_name := 'Weslei Alves Santos';
    v_reason := 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) aguarda sua assinatura eletronica oficial como Desenvolvedor. Clique para ir direto para a assinatura.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_contract.id,
    'pendency_id', v_contract.id,
    'pendency_type', 'copyright_contract_signature',
    'category', 'copyright_contract',
    'status', 'open',
    'priority', 1000,
    'contract_id', v_contract.id,
    'contract_code', 'CRT-MQ-2026-0001',
    'target_party', v_party,
    'title', 'Assinatura pendente - Contrato de Direitos Autorais',
    'client_name', v_client_name,
    'service_name', 'Contrato de Direitos Autorais do Sistema',
    'reason', v_reason,
    'action_label', 'Ir para assinatura',
    'action_route', 'settings:copyright_contract:sign',
    'can_dismiss', false,
    'snoozed_until', v_snoozed_until,
    'snooze_count', 0,
    'is_snoozed', (v_snoozed_until IS NOT NULL AND v_snoozed_until > now()),
    'should_show_modal', (v_snoozed_until IS NULL OR v_snoozed_until <= now()),
    'created_at', v_contract.created_at,
    'metadata', jsonb_build_object(
      'target_party', v_party,
      'contract_id', v_contract.id,
      'contract_code', 'CRT-MQ-2026-0001',
      'action_route', 'settings:copyright_contract:sign',
      'can_dismiss', false
    )
  );
END;
$viewer_item$;

-- ── 4. Leitura oficial do contrato (somente as duas partes) ──
CREATE OR REPLACE FUNCTION public.admin_get_copyright_contract()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $get_contract$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
BEGIN
  IF v_party IS NULL THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'party', v_party,
    'contract_id', v_contract.id,
    'contract_code', v_contract.contract_code,
    'owner_user_id', v_contract.owner_user_id,
    'developer_user_id', v_contract.developer_user_id,
    'owner_signed_at', v_contract.owner_signed_at,
    'developer_signed_at', v_contract.developer_signed_at,
    'owner_pendency_snoozed_until', v_contract.owner_pendency_snoozed_until,
    'developer_pendency_snoozed_until', v_contract.developer_pendency_snoozed_until,
    'viewer_pending', (
      (v_party = 'owner' AND v_contract.owner_signed_at IS NULL)
      OR (v_party = 'developer' AND v_contract.developer_signed_at IS NULL)
    ),
    'created_at', v_contract.created_at,
    'updated_at', v_contract.updated_at
  );
END;
$get_contract$;

-- ── 5. Assinatura oficial da parte logada ──
CREATE OR REPLACE FUNCTION public.admin_sign_copyright_contract(p_contract_code text DEFAULT 'CRT-MQ-2026-0001')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $sign_contract$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_code text := coalesce(nullif(btrim(p_contract_code), ''), 'CRT-MQ-2026-0001');
  v_contract record;
BEGIN
  IF v_party IS NULL THEN
    RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = v_code
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002';
  END IF;

  IF v_party = 'owner' THEN
    IF auth.uid() IS DISTINCT FROM v_contract.owner_user_id THEN
      RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
    END IF;
    UPDATE public.copyright_contracts c
       SET owner_signed_at = coalesce(c.owner_signed_at, now()),
           owner_pendency_snoozed_until = NULL,
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  ELSE
    IF auth.uid() IS DISTINCT FROM v_contract.developer_user_id THEN
      RAISE EXCEPTION 'Acesso negado.' USING errcode = '42501';
    END IF;
    UPDATE public.copyright_contracts c
       SET developer_signed_at = coalesce(c.developer_signed_at, now()),
           developer_pendency_snoozed_until = NULL,
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'signed', true,
    'party', v_party,
    'contract_id', v_contract.id,
    'contract_code', v_contract.contract_code,
    'owner_signed_at', v_contract.owner_signed_at,
    'developer_signed_at', v_contract.developer_signed_at,
    'signed_at', CASE WHEN v_party = 'owner'
                      THEN v_contract.owner_signed_at
                      ELSE v_contract.developer_signed_at END
  );
END;
$sign_contract$;

-- ── 6. Snooze individual de 24h (contrato) + pendências normais ──
CREATE OR REPLACE FUNCTION public.admin_snooze_pendencies_24h(p_pendency_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $snooze24$
DECLARE
  v_count integer := 0;
  v_until timestamptz := now() + interval '24 hours';
  v_party text;
  v_contract_id uuid;
  v_touched integer := 0;
  v_copy boolean := false;
BEGIN
  IF NOT public.is_admin_or_owner() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem adiar pendencias.');
  END IF;

  UPDATE public.admin_pendencies
     SET snoozed_until = v_until,
         snooze_count = snooze_count + 1,
         last_snoozed_by = auth.uid(),
         updated_at = now()
   WHERE status = 'open'
     AND (p_pendency_ids IS NULL OR id = ANY (p_pendency_ids))
     AND (p_pendency_ids IS NOT NULL OR snoozed_until IS NULL OR snoozed_until <= now());
  GET DIAGNOSTICS v_count = ROW_COUNT;

  v_party := public.resolve_copyright_contract_party(auth.uid());
  IF v_party IS NOT NULL THEN
    SELECT c.id INTO v_contract_id
      FROM public.copyright_contracts c
     WHERE c.contract_code = 'CRT-MQ-2026-0001'
     LIMIT 1;

    IF v_contract_id IS NOT NULL
       AND (p_pendency_ids IS NULL OR v_contract_id = ANY (p_pendency_ids)) THEN
      IF v_party = 'owner' THEN
        UPDATE public.copyright_contracts c
           SET owner_pendency_snoozed_until = v_until,
               updated_at = now()
         WHERE c.id = v_contract_id
           AND c.owner_signed_at IS NULL;
        GET DIAGNOSTICS v_touched = ROW_COUNT;
      ELSE
        UPDATE public.copyright_contracts c
           SET developer_pendency_snoozed_until = v_until,
               updated_at = now()
         WHERE c.id = v_contract_id
           AND c.developer_signed_at IS NULL;
        GET DIAGNOSTICS v_touched = ROW_COUNT;
      END IF;
      v_copy := (v_touched > 0);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'snoozed_count', v_count,
    'snoozed_until', v_until,
    'copyright_snoozed', v_copy
  );
END;
$snooze24$;

-- ── 7. Integração em sync_and_list_admin_pendencies (cirúrgica) ──
DO $$
DECLARE
  v_def text;
  v_guard text := 'if not public.is_admin_or_owner() then return jsonb_build_object(''ok'',false,''code'',''forbidden'',''message'',''Apenas owner ou admin podem ver pendencias.''); end if;';
  v_declare_anchor text := 'v_items jsonb:=''[]''::jsonb;';
  v_declare_new text := 'v_items jsonb:=''[]''::jsonb; v_copy_item jsonb; v_copy_party text; v_modal_items jsonb:=''[]''::jsonb;';
  v_dev_block text := chr(10)
    || '  v_copy_party := public.resolve_copyright_contract_party(v_actor);' || chr(10)
    || '  if v_copy_party = ''developer'' and not public.admin_has_permission(''pendencies'') then' || chr(10)
    || '    v_copy_item := public.get_viewer_copyright_pendency_item();' || chr(10)
    || '    return jsonb_build_object(''ok'',true,''timezone'',''America/Porto_Velho'',''generated_at'',now(),' || chr(10)
    || '      ''total_open'',(case when v_copy_item is null then 0 else 1 end),' || chr(10)
    || '      ''visible_now_count'',(case when v_copy_item is not null and coalesce((v_copy_item->>''should_show_modal'')::boolean,false) then 1 else 0 end),' || chr(10)
    || '      ''has_snoozed'',coalesce((v_copy_item->>''is_snoozed'')::boolean,false),' || chr(10)
    || '      ''should_open_modal'',(v_copy_item is not null and coalesce((v_copy_item->>''should_show_modal'')::boolean,false)),' || chr(10)
    || '      ''has_queued_bot_events'',false,' || chr(10)
    || '      ''counts_by_type'',jsonb_build_object(''copyright_contract_signature'',(case when v_copy_item is null then 0 else 1 end)),' || chr(10)
    || '      ''items'',(case when v_copy_item is null then ''[]''::jsonb else jsonb_build_array(v_copy_item) end),' || chr(10)
    || '      ''modal_items'',(case when v_copy_item is not null and coalesce((v_copy_item->>''should_show_modal'')::boolean,false) then jsonb_build_array(v_copy_item) else ''[]''::jsonb end),' || chr(10)
    || '      ''has_copyright_contract_pendency'',(v_copy_item is not null),' || chr(10)
    || '      ''copyright_contract_pendency'',v_copy_item,' || chr(10)
    || '      ''copyright_contract_count'',(case when v_copy_item is null then 0 else 1 end));' || chr(10)
    || '  end if;';
  v_return_anchor text := 'select exists(select 1 from public.gmail_push_bot_queue q where q.status=''queued'') into v_has_queued;';
  v_pre_return text := chr(10)
    || '  v_copy_item := public.get_viewer_copyright_pendency_item();' || chr(10)
    || '  if v_copy_item is not null then' || chr(10)
    || '    v_items := jsonb_build_array(v_copy_item) || v_items;' || chr(10)
    || '    v_total_open := v_total_open + 1;' || chr(10)
    || '    if coalesce((v_copy_item->>''should_show_modal'')::boolean,false) then' || chr(10)
    || '      v_visible := v_visible + 1;' || chr(10)
    || '      v_modal_items := jsonb_build_array(v_copy_item);' || chr(10)
    || '    end if;' || chr(10)
    || '    if coalesce((v_copy_item->>''is_snoozed'')::boolean,false) then v_has_snoozed := true; end if;' || chr(10)
    || '  end if;' || chr(10) || '  ';
  v_tail_anchor text := '''counts_by_type'',v_counts,''items'',v_items);';
  v_tail_new text := '''counts_by_type'',v_counts,''items'',v_items,''modal_items'',v_modal_items,''has_copyright_contract_pendency'',(v_copy_item is not null),''copyright_contract_pendency'',v_copy_item,''copyright_contract_count'',(case when v_copy_item is null then 0 else 1 end));';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'sync_and_list_admin_pendencies'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'sync_and_list_admin_pendencies nao encontrada.';
  END IF;

  IF v_def NOT ILIKE '%get_viewer_copyright_pendency_item%' THEN
    IF position(v_declare_anchor in v_def) = 0
       OR position(v_guard in v_def) = 0
       OR position(v_return_anchor in v_def) = 0
       OR position(v_tail_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora de integracao nao encontrada em sync_and_list_admin_pendencies.';
    END IF;
    v_def := replace(v_def, v_declare_anchor, v_declare_new);
    v_def := replace(v_def, v_guard, v_guard || v_dev_block);
    v_def := replace(v_def, v_return_anchor, v_return_anchor || v_pre_return);
    v_def := replace(v_def, v_tail_anchor, v_tail_new);
    EXECUTE v_def;
  END IF;
END $$;

-- ── 8. Integração em get_fast_boot_context (cirúrgica) ──
DO $$
DECLARE
  v_def text;
  v_decl_anchor text := 'v_pend_count integer := 0;';
  v_decl_new text := 'v_pend_count integer := 0; v_modal_pend_count integer := 0; v_copy_item jsonb;';
  v_block_anchor text := 'end if; return jsonb_build_object(''ok'', true, ''authenticated''';
  v_block text := 'end if;'
    || ' if v_is_staff then v_copy_item := public.get_viewer_copyright_pendency_item();'
    || ' if v_copy_item is not null then v_pend_count := v_pend_count + 1;'
    || ' if coalesce((v_copy_item->>''should_show_modal'')::boolean,false) then v_modal_pend_count := v_modal_pend_count + 1; end if;'
    || ' end if; end if;'
    || ' return jsonb_build_object(''ok'', true, ''authenticated''';
  v_tail_anchor text := '''unread_notifications_count'', v_unread, ''open_pendencies_count'', v_pend_count,';
  v_tail_new text := '''unread_notifications_count'', v_unread, ''open_pendencies_count'', v_pend_count, ''modal_pendencies_count'', v_modal_pend_count, ''has_pending_copyright_signature'', (v_copy_item is not null),';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_fast_boot_context'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'get_fast_boot_context nao encontrada.';
  END IF;

  IF v_def NOT ILIKE '%v_copy_item%' THEN
    IF position(v_decl_anchor in v_def) = 0
       OR position(v_block_anchor in v_def) = 0
       OR position(v_tail_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora de integracao nao encontrada em get_fast_boot_context.';
    END IF;
    v_def := replace(v_def, v_decl_anchor, v_decl_new);
    v_def := replace(v_def, v_block_anchor, v_block);
    v_def := replace(v_def, v_tail_anchor, v_tail_new);
    EXECUTE v_def;
  END IF;
END $$;

-- ── 9. Permissões exatas e reload do schema cache ──
REVOKE ALL ON FUNCTION public.resolve_copyright_contract_party(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_viewer_copyright_pendency_item() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_copyright_contract() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_sign_copyright_contract(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_copyright_contract_party(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_viewer_copyright_pendency_item() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_get_copyright_contract() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_sign_copyright_contract(text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
