-- Contrato de Direitos Autorais CRT-MQ-2026-0001: conclusao cirurgica da
-- assinatura grafica/criptografica do Desenvolvedor (Cenario B, 2026-12-30).
-- Diagnostico em producao: developer_signed_at preenchido (27/12/2026) mas
-- developer_signature_data_url / hash / ip / user_agent / nome estao NULL,
-- sem evento em audit_logs. A assinatura da proprietaria esta completa e
-- permanece 100% intacta e imutavel.
-- 100% idempotente. Nenhum DELETE e permitido em contrato assinado.

-- ============================================================
-- 1) Trigger de protecao: imutabilidade fill-once por campo.
--    Campo ja preenchido nunca muda; campo NULL pode ser
--    preenchido uma unica vez (conclusao). O selo final pode ser
--    recalculado uma unica vez quando um hash de parte que estava
--    NULL e preenchido (re-selo da conclusao).
-- ============================================================
CREATE OR REPLACE FUNCTION public.copyright_contracts_protect_signatures()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.owner_signed_at IS NOT NULL OR OLD.developer_signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Contrato de Direitos Autorais ja assinado nao pode ser excluido.' USING errcode = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.contract_code IS DISTINCT FROM OLD.contract_code THEN
    RAISE EXCEPTION 'Codigo do Contrato de Direitos Autorais e imutavel.' USING errcode = '42501';
  END IF;
  IF OLD.owner_user_id IS NOT NULL AND NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'Vinculo da proprietaria ja definido e imutavel.' USING errcode = '42501';
  END IF;
  IF OLD.developer_user_id IS NOT NULL AND NEW.developer_user_id IS DISTINCT FROM OLD.developer_user_id THEN
    RAISE EXCEPTION 'Vinculo do desenvolvedor ja definido e imutavel.' USING errcode = '42501';
  END IF;

  -- Proprietaria: fill-once por campo (preenchido = imutavel para sempre)
  IF OLD.owner_signed_at IS NOT NULL AND NEW.owner_signed_at IS DISTINCT FROM OLD.owner_signed_at THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signed_by_user_id IS NOT NULL AND NEW.owner_signed_by_user_id IS DISTINCT FROM OLD.owner_signed_by_user_id THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_data_url IS NOT NULL AND NEW.owner_signature_data_url IS DISTINCT FROM OLD.owner_signature_data_url THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_name IS NOT NULL AND NEW.owner_signature_name IS DISTINCT FROM OLD.owner_signature_name THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_cpf IS NOT NULL AND NEW.owner_signature_cpf IS DISTINCT FROM OLD.owner_signature_cpf THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_ip IS NOT NULL AND NEW.owner_signature_ip IS DISTINCT FROM OLD.owner_signature_ip THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_user_agent IS NOT NULL AND NEW.owner_signature_user_agent IS DISTINCT FROM OLD.owner_signature_user_agent THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.owner_signature_hash_sha256 IS NOT NULL AND NEW.owner_signature_hash_sha256 IS DISTINCT FROM OLD.owner_signature_hash_sha256 THEN RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;

  -- Desenvolvedor: fill-once por campo (preenchido = imutavel para sempre)
  IF OLD.developer_signed_at IS NOT NULL AND NEW.developer_signed_at IS DISTINCT FROM OLD.developer_signed_at THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signed_by_user_id IS NOT NULL AND NEW.developer_signed_by_user_id IS DISTINCT FROM OLD.developer_signed_by_user_id THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_data_url IS NOT NULL AND NEW.developer_signature_data_url IS DISTINCT FROM OLD.developer_signature_data_url THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_name IS NOT NULL AND NEW.developer_signature_name IS DISTINCT FROM OLD.developer_signature_name THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_cpf IS NOT NULL AND NEW.developer_signature_cpf IS DISTINCT FROM OLD.developer_signature_cpf THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_ip IS NOT NULL AND NEW.developer_signature_ip IS DISTINCT FROM OLD.developer_signature_ip THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_user_agent IS NOT NULL AND NEW.developer_signature_user_agent IS DISTINCT FROM OLD.developer_signature_user_agent THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;
  IF OLD.developer_signature_hash_sha256 IS NOT NULL AND NEW.developer_signature_hash_sha256 IS DISTINCT FROM OLD.developer_signature_hash_sha256 THEN RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.' USING errcode = '42501'; END IF;

  IF OLD.owner_signed_at IS NOT NULL AND NEW.owner_pendency_snoozed_until IS DISTINCT FROM OLD.owner_pendency_snoozed_until THEN
    RAISE EXCEPTION 'Adiamento encerrado apos a assinatura da proprietaria.' USING errcode = '42501';
  END IF;
  IF OLD.developer_signed_at IS NOT NULL AND NEW.developer_pendency_snoozed_until IS DISTINCT FROM OLD.developer_pendency_snoozed_until THEN
    RAISE EXCEPTION 'Adiamento encerrado apos a assinatura do desenvolvedor.' USING errcode = '42501';
  END IF;
  IF (OLD.owner_signed_at IS NOT NULL OR OLD.developer_signed_at IS NOT NULL) AND (NEW.contract_title IS DISTINCT FROM OLD.contract_title OR NEW.contract_clauses IS DISTINCT FROM OLD.contract_clauses OR NEW.canonical_text_hash_sha256 IS DISTINCT FROM OLD.canonical_text_hash_sha256) THEN
    RAISE EXCEPTION 'Texto do contrato selado apos o inicio das assinaturas.' USING errcode = '42501';
  END IF;
  IF OLD.status = 'fully_signed' THEN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.fully_signed_at IS DISTINCT FROM OLD.fully_signed_at OR NEW.contract_title IS DISTINCT FROM OLD.contract_title OR NEW.contract_clauses IS DISTINCT FROM OLD.contract_clauses OR NEW.canonical_text_hash_sha256 IS DISTINCT FROM OLD.canonical_text_hash_sha256 OR NEW.amount_brl IS DISTINCT FROM OLD.amount_brl THEN
      RAISE EXCEPTION 'Este contrato ja foi assinado por ambas as partes e encontra-se selado de forma definitiva.' USING errcode = '42501';
    END IF;
    -- Re-selo unico: permitido apenas quando um hash de parte que estava
    -- NULL e preenchido nesta mesma alteracao (conclusao da assinatura).
    IF NEW.final_document_hash_sha256 IS DISTINCT FROM OLD.final_document_hash_sha256
       AND NOT ((OLD.owner_signature_hash_sha256 IS NULL AND NEW.owner_signature_hash_sha256 IS NOT NULL)
             OR (OLD.developer_signature_hash_sha256 IS NULL AND NEW.developer_signature_hash_sha256 IS NOT NULL)) THEN
      RAISE EXCEPTION 'Este contrato ja foi assinado por ambas as partes e encontra-se selado de forma definitiva.' USING errcode = '42501';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

-- ============================================================
-- 2) admin_sign_copyright_contract: caminho de conclusao cirurgica.
--    Parte que ja assinou (signed_at) mas esta incompleta (sem imagem
--    grafica ou sem SHA-256) pode preencher UMA vez os campos que
--    faltam, preservando o signed_at original, gravando hash real no
--    servidor, IP real recebido do backend e recalculando o selo final
--    com os dois hashes reais. Parte completa continua bloqueada.
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_sign_copyright_contract(
  p_signature_data_url text,
  p_accepted_terms boolean DEFAULT true,
  p_signer_ip text DEFAULT NULL::text,
  p_signer_user_agent text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_now timestamptz := now();
  v_signer_name text;
  v_signer_cpf text;
  v_sig_hash text;
  v_final_hash text;
  v_owner_complete boolean;
  v_developer_complete boolean;
  v_needs_completion boolean := false;
  v_effective_data_url text;
  v_owner_hash_after text;
  v_developer_hash_after text;
  v_prev_final_hash text;
  v_preserved_signed_at timestamptz;
BEGIN
  IF v_party IS NULL THEN RAISE EXCEPTION 'Acesso restrito as partes signatarias deste contrato.' USING errcode = '42501'; END IF;
  IF NOT coalesce(p_accepted_terms, false) THEN RAISE EXCEPTION 'E necessario aceitar os termos do contrato para assinar.' USING errcode = '22023'; END IF;
  IF p_signature_data_url IS NULL OR p_signature_data_url NOT LIKE 'data:image/png;base64,%' OR length(p_signature_data_url) < 500 OR length(p_signature_data_url) > 250000 THEN
    RAISE EXCEPTION 'Assinatura invalida. Redesene a assinatura e tente novamente.' USING errcode = '22023';
  END IF;
  SELECT * INTO v_contract FROM public.copyright_contracts c WHERE c.contract_code = 'CRT-MQ-2026-0001' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002'; END IF;

  v_owner_complete := v_contract.owner_signed_at IS NOT NULL AND v_contract.owner_signature_data_url IS NOT NULL AND v_contract.owner_signature_hash_sha256 IS NOT NULL;
  v_developer_complete := v_contract.developer_signed_at IS NOT NULL AND v_contract.developer_signature_data_url IS NOT NULL AND v_contract.developer_signature_hash_sha256 IS NOT NULL;

  IF v_party = 'owner' AND v_owner_complete THEN RAISE EXCEPTION 'Voce ja assinou este contrato. A assinatura e unica e definitiva.' USING errcode = '42501'; END IF;
  IF v_party = 'developer' AND v_developer_complete THEN RAISE EXCEPTION 'Voce ja assinou este contrato. A assinatura e unica e definitiva.' USING errcode = '42501'; END IF;

  v_needs_completion :=
    (v_party = 'owner' AND v_contract.owner_signed_at IS NOT NULL AND NOT v_owner_complete)
    OR (v_party = 'developer' AND v_contract.developer_signed_at IS NOT NULL AND NOT v_developer_complete);

  IF v_contract.status = 'fully_signed' AND NOT v_needs_completion THEN
    RAISE EXCEPTION 'Este contrato ja foi assinado por ambas as partes e nao permite novas assinaturas.' USING errcode = '42501';
  END IF;

  IF v_party = 'owner' THEN
    v_signer_name := v_contract.owner_full_name;
    v_signer_cpf := v_contract.owner_cpf;
    v_effective_data_url := coalesce(v_contract.owner_signature_data_url, p_signature_data_url);
  ELSE
    v_signer_name := v_contract.developer_full_name;
    v_signer_cpf := v_contract.developer_cpf;
    v_effective_data_url := coalesce(v_contract.developer_signature_data_url, p_signature_data_url);
  END IF;

  v_sig_hash := public.sha256_hex(v_contract.canonical_text_hash_sha256 || '|' || v_party || '|' || v_signer_cpf || '|' || v_now::text || '|' || left(v_effective_data_url, 256));
  v_prev_final_hash := v_contract.final_document_hash_sha256;

  IF NOT v_needs_completion THEN
    IF v_party = 'owner' THEN
      UPDATE public.copyright_contracts c SET owner_signed_at = v_now, owner_signed_by_user_id = auth.uid(), owner_signature_data_url = p_signature_data_url, owner_signature_name = v_signer_name, owner_signature_cpf = v_signer_cpf, owner_signature_ip = nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''), owner_signature_user_agent = nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''), owner_signature_hash_sha256 = v_sig_hash, owner_pendency_snoozed_until = NULL, owner_user_id = coalesce(c.owner_user_id, auth.uid()), updated_at = now()
       WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    ELSE
      UPDATE public.copyright_contracts c SET developer_signed_at = v_now, developer_signed_by_user_id = auth.uid(), developer_signature_data_url = p_signature_data_url, developer_signature_name = v_signer_name, developer_signature_cpf = v_signer_cpf, developer_signature_ip = nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''), developer_signature_user_agent = nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''), developer_signature_hash_sha256 = v_sig_hash, developer_pendency_snoozed_until = NULL, developer_user_id = coalesce(c.developer_user_id, auth.uid()), updated_at = now()
       WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    END IF;
    IF v_contract.owner_signed_at IS NOT NULL AND v_contract.developer_signed_at IS NOT NULL THEN
      v_final_hash := public.sha256_hex(v_contract.canonical_text_hash_sha256 || '|' || coalesce(v_contract.owner_signature_hash_sha256, '') || '|' || coalesce(v_contract.developer_signature_hash_sha256, '') || '|' || v_now::text);
      UPDATE public.copyright_contracts c SET status = 'fully_signed', fully_signed_at = v_now, final_document_hash_sha256 = v_final_hash, updated_at = now() WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    ELSE
      UPDATE public.copyright_contracts c SET status = 'partially_signed', updated_at = now() WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    END IF;
  ELSE
    -- Conclusao: preserva o signed_at original; preenche somente o que falta.
    v_preserved_signed_at := CASE WHEN v_party = 'owner' THEN v_contract.owner_signed_at ELSE v_contract.developer_signed_at END;
    v_owner_hash_after := CASE WHEN v_party = 'owner' THEN v_sig_hash ELSE v_contract.owner_signature_hash_sha256 END;
    v_developer_hash_after := CASE WHEN v_party = 'developer' THEN v_sig_hash ELSE v_contract.developer_signature_hash_sha256 END;
    IF v_contract.owner_signed_at IS NOT NULL AND v_contract.developer_signed_at IS NOT NULL AND v_owner_hash_after IS NOT NULL AND v_developer_hash_after IS NOT NULL THEN
      v_final_hash := public.sha256_hex(v_contract.canonical_text_hash_sha256 || '|' || v_owner_hash_after || '|' || v_developer_hash_after || '|' || coalesce(v_contract.fully_signed_at, v_now)::text);
    END IF;
    IF v_party = 'owner' THEN
      UPDATE public.copyright_contracts c SET
        owner_signed_by_user_id = coalesce(c.owner_signed_by_user_id, auth.uid()),
        owner_signature_data_url = v_effective_data_url,
        owner_signature_name = coalesce(c.owner_signature_name, v_signer_name),
        owner_signature_cpf = coalesce(c.owner_signature_cpf, v_signer_cpf),
        owner_signature_ip = coalesce(nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''), c.owner_signature_ip),
        owner_signature_user_agent = coalesce(nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''), c.owner_signature_user_agent),
        owner_signature_hash_sha256 = v_sig_hash,
        status = CASE WHEN v_final_hash IS NOT NULL THEN 'fully_signed' ELSE c.status END,
        fully_signed_at = CASE WHEN v_final_hash IS NOT NULL THEN coalesce(c.fully_signed_at, v_now) ELSE c.fully_signed_at END,
        final_document_hash_sha256 = CASE WHEN v_final_hash IS NOT NULL THEN v_final_hash ELSE c.final_document_hash_sha256 END,
        updated_at = now()
       WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    ELSE
      UPDATE public.copyright_contracts c SET
        developer_signed_by_user_id = coalesce(c.developer_signed_by_user_id, auth.uid()),
        developer_signature_data_url = v_effective_data_url,
        developer_signature_name = coalesce(c.developer_signature_name, v_signer_name),
        developer_signature_cpf = coalesce(c.developer_signature_cpf, v_signer_cpf),
        developer_signature_ip = coalesce(nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''), c.developer_signature_ip),
        developer_signature_user_agent = coalesce(nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''), c.developer_signature_user_agent),
        developer_signature_hash_sha256 = v_sig_hash,
        status = CASE WHEN v_final_hash IS NOT NULL THEN 'fully_signed' ELSE c.status END,
        fully_signed_at = CASE WHEN v_final_hash IS NOT NULL THEN coalesce(c.fully_signed_at, v_now) ELSE c.fully_signed_at END,
        final_document_hash_sha256 = CASE WHEN v_final_hash IS NOT NULL THEN v_final_hash ELSE c.final_document_hash_sha256 END,
        updated_at = now()
       WHERE c.id = v_contract.id RETURNING * INTO v_contract;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, resource, details)
  VALUES (auth.uid(),
    CASE WHEN v_needs_completion THEN 'copyright_contract_signature_completed' ELSE 'copyright_contract_signed' END,
    'copyright_contracts',
    jsonb_build_object(
      'contract_code', v_contract.contract_code,
      'party', v_party,
      'status', v_contract.status,
      'completion', v_needs_completion,
      'preserved_signed_at', v_preserved_signed_at,
      'previous_final_document_hash_sha256', v_prev_final_hash,
      'signature_hash_sha256', v_sig_hash,
      'final_document_hash_sha256', v_contract.final_document_hash_sha256,
      'signer_ip', nullif(left(btrim(coalesce(p_signer_ip, '')), 64), '')
    ));

  RETURN (SELECT public.admin_get_copyright_contract() || jsonb_build_object(
    'ok', true,
    'signed', true,
    'signed_just_now', true,
    'signature_completed', v_needs_completion,
    'party', v_party,
    'signed_at', CASE WHEN v_party = 'owner' THEN v_contract.owner_signed_at ELSE v_contract.developer_signed_at END,
    'signature_hash_sha256', v_sig_hash,
    'final_document_hash_sha256', v_contract.final_document_hash_sha256
  ));
END;
$function$;

-- ============================================================
-- 3) admin_get_copyright_contract: campos completos das duas
--    partes no topo + aliases canonicos + flags de conclusao.
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_get_copyright_contract()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_viewer_signed boolean;
  v_other_signed boolean;
  v_owner_needs boolean;
  v_developer_needs boolean;
  v_viewer_needs boolean;
  v_can_sign boolean;
BEGIN
  IF v_party IS NULL THEN RAISE EXCEPTION 'Acesso restrito as partes signatarias deste contrato.' USING errcode = '42501'; END IF;
  SELECT * INTO v_contract FROM public.copyright_contracts c WHERE c.contract_code = 'CRT-MQ-2026-0001' LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002'; END IF;
  v_viewer_signed := (v_party = 'owner' AND v_contract.owner_signed_at IS NOT NULL) OR (v_party = 'developer' AND v_contract.developer_signed_at IS NOT NULL);
  v_other_signed := (v_party = 'owner' AND v_contract.developer_signed_at IS NOT NULL) OR (v_party = 'developer' AND v_contract.owner_signed_at IS NOT NULL);
  v_owner_needs := v_contract.owner_signed_at IS NOT NULL AND (v_contract.owner_signature_data_url IS NULL OR v_contract.owner_signature_hash_sha256 IS NULL);
  v_developer_needs := v_contract.developer_signed_at IS NOT NULL AND (v_contract.developer_signature_data_url IS NULL OR v_contract.developer_signature_hash_sha256 IS NULL);
  v_viewer_needs := CASE WHEN v_party = 'owner' THEN v_owner_needs ELSE v_developer_needs END;
  v_can_sign := v_viewer_needs OR (v_contract.status <> 'fully_signed' AND NOT v_viewer_signed);
  RETURN jsonb_build_object(
    'ok', true, 'authorized', true,
    'party', v_party, 'viewer_party', v_party,
    'can_sign_now', v_can_sign,
    'viewer_already_signed', v_viewer_signed,
    'other_party_signed', v_other_signed,
    'can_download_pdf', (v_contract.status = 'fully_signed'),
    'status', v_contract.status,
    'contract_id', v_contract.id, 'contract_code', v_contract.contract_code,
    'owner_user_id', v_contract.owner_user_id, 'developer_user_id', v_contract.developer_user_id,
    'owner_full_name', v_contract.owner_full_name, 'developer_full_name', v_contract.developer_full_name,
    'owner_signed_at', v_contract.owner_signed_at, 'developer_signed_at', v_contract.developer_signed_at,
    'owner_signature_data_url', v_contract.owner_signature_data_url,
    'developer_signature_data_url', v_contract.developer_signature_data_url,
    'owner_signature_sha256', v_contract.owner_signature_hash_sha256,
    'developer_signature_sha256', v_contract.developer_signature_hash_sha256,
    'owner_signature_ip', v_contract.owner_signature_ip,
    'developer_signature_ip', v_contract.developer_signature_ip,
    'owner_signed_ip', v_contract.owner_signature_ip,
    'developer_signed_ip', v_contract.developer_signature_ip,
    'owner_signature_user_agent', v_contract.owner_signature_user_agent,
    'developer_signature_user_agent', v_contract.developer_signature_user_agent,
    'canonical_text_sha256', v_contract.canonical_text_hash_sha256,
    'sealed_document_sha256', v_contract.final_document_hash_sha256,
    'final_document_hash_sha256', v_contract.final_document_hash_sha256,
    'sealed_at', v_contract.fully_signed_at,
    'fully_signed_at', v_contract.fully_signed_at,
    'owner_needs_signature_completion', v_owner_needs,
    'developer_needs_signature_completion', v_developer_needs,
    'owner_pendency_snoozed_until', v_contract.owner_pendency_snoozed_until,
    'developer_pendency_snoozed_until', v_contract.developer_pendency_snoozed_until,
    'viewer_pending', v_can_sign,
    'created_at', v_contract.created_at, 'updated_at', v_contract.updated_at,
    'contract', (to_jsonb(v_contract) - 'owner_signature_data_url' - 'developer_signature_data_url')
  );
END;
$function$;

-- ============================================================
-- 4) Pendencia do contrato: continua pendente para a parte que
--    precisa concluir a assinatura grafica/criptografica e some
--    imediatamente apos a conclusao.
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_viewer_copyright_pendency_item()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_snoozed_until timestamptz;
  v_client_name text;
  v_reason text;
  v_needs_completion boolean := false;
BEGIN
  IF v_party IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_contract FROM public.copyright_contracts c WHERE c.contract_code = 'CRT-MQ-2026-0001' LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_party = 'owner' THEN
    v_needs_completion := v_contract.owner_signed_at IS NOT NULL AND (v_contract.owner_signature_data_url IS NULL OR v_contract.owner_signature_hash_sha256 IS NULL);
    IF v_contract.owner_signed_at IS NOT NULL AND NOT v_needs_completion THEN RETURN NULL; END IF;
    v_snoozed_until := v_contract.owner_pendency_snoozed_until;
    v_client_name := 'Mariane Quintiliano Malaquias da Silva';
    v_reason := CASE WHEN v_needs_completion
      THEN 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) ja foi registrado em seu nome, mas a assinatura grafica e o selo SHA-256 ficaram incompletos. Conclua sua assinatura grafica para selar o documento.'
      ELSE 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) aguarda sua assinatura eletronica oficial. Clique para ir direto para a assinatura.' END;
  ELSE
    v_needs_completion := v_contract.developer_signed_at IS NOT NULL AND (v_contract.developer_signature_data_url IS NULL OR v_contract.developer_signature_hash_sha256 IS NULL);
    IF v_contract.developer_signed_at IS NOT NULL AND NOT v_needs_completion THEN RETURN NULL; END IF;
    v_snoozed_until := v_contract.developer_pendency_snoozed_until;
    v_client_name := 'Weslei Alves Santos';
    v_reason := CASE WHEN v_needs_completion
      THEN 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) ja foi registrado em seu nome como Desenvolvedor, mas a assinatura grafica e o selo SHA-256 ficaram incompletos. Conclua sua assinatura grafica para selar o documento.'
      ELSE 'O Contrato de Direitos Autorais (CRT-MQ-2026-0001) aguarda sua assinatura eletronica oficial como Desenvolvedor. Clique para ir direto para a assinatura.' END;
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
    'needs_signature_completion', v_needs_completion,
    'signature_completion', v_needs_completion,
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
      'can_dismiss', false,
      'needs_signature_completion', v_needs_completion,
      'signature_completion', v_needs_completion
    )
  );
END;
$function$;

NOTIFY pgrst, 'reload schema';
