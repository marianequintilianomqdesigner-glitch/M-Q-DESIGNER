-- ============================================================
-- 20261223170000 — Módulo completo "Direitos Autorais"
--                  (expansão sem duplicidade da fundação PR #33)
-- ------------------------------------------------------------
-- A tabela e as funções base já existem (PR #33). Esta migração:
--   * adiciona as colunas oficiais (partes, valores, cláusulas,
--     hashes, status e trilha completa de assinatura) reutilizando
--     owner_user_id/developer_user_id como vínculos canônicos;
--   * grava as 11 cláusulas oficiais e o hash canônico SHA-256;
--   * reconhece a parte por papel, CPF limpo, e-mail protegido,
--     nome normalizado e vínculo do contrato (sempre conta ativa);
--   * substitui a assinatura simples pela assinatura rica
--     (text, boolean, text, text) com IP e navegador, selo final
--     SHA-256 e trava de download até fully_signed;
--   * expõe can_view_copyright_contract no boot.
-- Idempotente. Preserva pendências, snooze individual e RLS.
-- ============================================================

-- ── 0. Colunas oficiais novas (IF NOT EXISTS) ──
ALTER TABLE public.copyright_contracts
  ADD COLUMN IF NOT EXISTS contract_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS contract_date date NOT NULL DEFAULT DATE '2026-12-26',
  ADD COLUMN IF NOT EXISTS forum_city text NOT NULL DEFAULT 'Ariquemes/RO',
  ADD COLUMN IF NOT EXISTS developer_full_name text NOT NULL DEFAULT 'Weslei Alves Santos',
  ADD COLUMN IF NOT EXISTS developer_cpf text NOT NULL DEFAULT '059.862.851-74',
  ADD COLUMN IF NOT EXISTS developer_marital_status text NOT NULL DEFAULT 'Casado',
  ADD COLUMN IF NOT EXISTS developer_address text NOT NULL DEFAULT 'Rua Cujubim, n° 2184, Bairro Apoio Social, Ariquemes/RO',
  ADD COLUMN IF NOT EXISTS owner_full_name text NOT NULL DEFAULT 'Mariane Quintiliano Malaquias da Silva',
  ADD COLUMN IF NOT EXISTS owner_cpf text NOT NULL DEFAULT '052.084.822-58',
  ADD COLUMN IF NOT EXISTS owner_address text NOT NULL DEFAULT 'Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO',
  ADD COLUMN IF NOT EXISTS owner_protected_email text NOT NULL DEFAULT 'marianequintilianomqdesigner@gmail.com',
  ADD COLUMN IF NOT EXISTS amount_brl numeric(10,2) NOT NULL DEFAULT 750.00,
  ADD COLUMN IF NOT EXISTS payment_terms text NOT NULL DEFAULT 'Pago a vista',
  ADD COLUMN IF NOT EXISTS support_months integer NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS support_starts_on date NOT NULL DEFAULT DATE '2026-12-26',
  ADD COLUMN IF NOT EXISTS support_ends_on date NOT NULL DEFAULT DATE '2028-12-26',
  ADD COLUMN IF NOT EXISTS contract_title text,
  ADD COLUMN IF NOT EXISTS contract_clauses jsonb,
  ADD COLUMN IF NOT EXISTS canonical_text_hash_sha256 text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending_signatures',
  ADD COLUMN IF NOT EXISTS owner_signed_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS owner_signature_data_url text,
  ADD COLUMN IF NOT EXISTS owner_signature_name text,
  ADD COLUMN IF NOT EXISTS owner_signature_cpf text,
  ADD COLUMN IF NOT EXISTS owner_signature_ip text,
  ADD COLUMN IF NOT EXISTS owner_signature_user_agent text,
  ADD COLUMN IF NOT EXISTS owner_signature_hash_sha256 text,
  ADD COLUMN IF NOT EXISTS developer_signed_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS developer_signature_data_url text,
  ADD COLUMN IF NOT EXISTS developer_signature_name text,
  ADD COLUMN IF NOT EXISTS developer_signature_cpf text,
  ADD COLUMN IF NOT EXISTS developer_signature_ip text,
  ADD COLUMN IF NOT EXISTS developer_signature_user_agent text,
  ADD COLUMN IF NOT EXISTS developer_signature_hash_sha256 text,
  ADD COLUMN IF NOT EXISTS fully_signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS final_document_hash_sha256 text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'copyright_contracts_status_check'
       AND conrelid = 'public.copyright_contracts'::regclass
  ) THEN
    ALTER TABLE public.copyright_contracts
      ADD CONSTRAINT copyright_contracts_status_check
      CHECK (status IN ('pending_signatures', 'partially_signed', 'fully_signed'));
  END IF;
END $$;

-- ── 1. Texto oficial consolidado (11 cláusulas) + hash canônico ──
UPDATE public.copyright_contracts c
   SET contract_title = 'CONTRATO PARTICULAR DE CESSAO DE DIREITOS PATRIMONIAIS DE SOFTWARE, LICENCA DE REAPROVEITAMENTO TECNICO E SUPORTE TECNICO',
       contract_clauses = jsonb_build_array(
         jsonb_build_object('number', 'PRIMEIRA', 'title', 'DA QUALIFICACAO DAS PARTES', 'body',
           'Pelo presente instrumento particular, de um lado, como CEDENTE e DESENVOLVEDOR, Weslei Alves Santos, brasileiro, casado, portador do CPF numero 059.862.851-74, residente e domiciliado na Rua Cujubim, numero 2184, Bairro Apoio Social, Ariquemes/RO; e, de outro lado, como CESSIONARIA e PROPRIETARIA, Mariane Quintiliano Malaquias da Silva, brasileira, portadora do CPF numero 052.084.822-58, residente e domiciliada na Rua Rio Grande do Norte, Setor 05, Bairro Setor 05, Ariquemes/RO, titular do e-mail oficial marianequintilianomqdesigner@gmail.com. As partes têm entre si justas, certas e contratadas as clausulas seguintes.'),
         jsonb_build_object('number', 'SEGUNDA', 'title', 'DO OBJETO E ESCOPO DO SISTEMA', 'body',
           'O CEDENTE cede a CESSIONARIA os direitos patrimoniais de uso, exploracao comercial e propriedade da instancia personalizada da plataforma web, PWA, mobile e desktop denominada Mariane Quintiliano - Nail Designer, incluindo seu codigo-fonte entregue, bases configuradas, identidade visual aplicada e conteudos do estudio, nos termos da Lei numero 9.609/1998 (Lei de Software) e da Lei numero 9.610/1998 (Lei de Direitos Autorais).'),
         jsonb_build_object('number', 'TERCEIRA', 'title', 'DO PRECO, FORMA DE PAGAMENTO E QUITACAO', 'body',
           'Pela cessao ora formalizada, a CESSIONARIA pagou ao CEDENTE o valor total de R$ 750,00 (setecentos e cinquenta reais), a vista, conferindo plena, rasa e irrevogavel quitacao mediante a efetiva compensacao e confirmacao do pagamento, nada mais havendo a reclamar quanto ao preco do objeto deste contrato.'),
         jsonb_build_object('number', 'QUARTA', 'title', 'DA PROPRIEDADE INTELECTUAL EXCLUSIVA DA MARCA E PROIBICOES AO DESENVOLVEDOR', 'body',
           'A titularidade exclusiva sobre o nome Mariane Quintiliano - Nail Designer, o nome Mariane Quintiliano, a marca nominal, a logomarca oficial do sistema, a identidade visual nominativa, o e-mail oficial marianequintilianomqdesigner@gmail.com e toda a base de dados do estudio pertence integralmente a CESSIONARIA. Fica expressamente PROIBIDO ao DESENVOLVEDOR utilizar o referido nome, a logomarca ou o e-mail oficial em qualquer outro trabalho, projeto, produto ou apresentacao comercial, bem como utilizar quaisquer dados cadastrais, financeiros ou pessoais de clientes do estudio fora do escopo desta cessao.'),
         jsonb_build_object('number', 'QUINTA', 'title', 'DA AUTORIZACAO EXPRESSA DE REAPROVEITAMENTO DA ESTRUTURA, CORES E FIGMA PELO DESENVOLVEDOR', 'body',
           'A CESSIONARIA concede autorizacao expressa e irrevogavel para que o DESENVOLVEDOR utilize livremente a estrutura tecnica do sistema, a arquitetura de software, os modulos-base, o codigo de reutilizacao generica, a paleta de cores e o projeto ou prototipo desenvolvido no Figma como base para outros trabalhos, clientes ou projetos comerciais futuros, desde que respeitadas integralmente as proibicoes da Clausula Quarta quanto ao nome, a logomarca e o e-mail oficial da PROPRIETARIA.'),
         jsonb_build_object('number', 'SEXTA', 'title', 'DO SUPORTE TECNICO POR 24 MESES E CONDICOES APOS O PRAZO', 'body',
           'O DESENVOLVEDOR prestara suporte tecnico a CESSIONARIA pelo prazo de 24 (vinte e quatro) meses, contados de 26 de dezembro de 2026 ate 26 de dezembro de 2028, abrangendo manutencao corretiva e orientacao operacional do sistema entregue. Apos o encerramento desse periodo, a partir de 27 de dezembro de 2028, ficara a exclusivo criterio do DESENVOLVEDOR decidir se passara a cobrar ou nao pelos servicos de suporte tecnico ou por novas evolucoes, mediante orcamento e concordancia previa entre as partes.'),
         jsonb_build_object('number', 'SETIMA', 'title', 'DA INFRAESTRUTURA, HOSPEDAGEM E SERVICOS DE TERCEIROS', 'body',
           'O sistema opera atualmente em planos gratuitos de terceiros, notadamente Supabase e Vercel. Eventuais mudancas de politicas desses fornecedores, contratacao futura de planos pagos, dominios proprios ou migracaes de infraestrutura ficam sob responsabilidade e decisao da PROPRIETARIA, nao gerando obrigacao adicional automatica ao DESENVOLVEDOR alem do suporte previsto na Clausula Sexta.'),
         jsonb_build_object('number', 'OITAVA', 'title', 'DA CONFIDENCIALIDADE, PRIVACIDADE, LGPD E CONTROLE DE ACESSO ADMINISTRATIVO', 'body',
           'As partes obrigam-se a conformidade integral com a Lei numero 13.709/2018 (Lei Geral de Protecao de Dados Pessoais - LGPD), mantendo sigilo absoluto sobre dados de clientes, agenda, caixa e operacao do estudio. A PROPRIETARIA detem autonomia plena para gerenciar, conceder ou desativar o acesso administrativo do DESENVOLVEDOR a qualquer momento apos a entrega e a assinatura; desativada a conta administrativa, o acesso ao portal e encerrado de imediato, recomendando-se ao DESENVOLVEDOR guardar sua copia assinada em PDF.'),
         jsonb_build_object('number', 'NONA', 'title', 'DA VALIDADE JURIDICA DA ASSINATURA ELETRONICA E INTEGRIDADE', 'body',
           'As partes reconhecem a validade juridica e a forca probante da assinatura eletronica aposta neste portal, nos termos do artigo 10, paragrafo 2, da Medida Provisoria numero 2.200-2/2001 e da Lei numero 14.063/2020, com registro imutavel de identidade autenticada, CPF da parte signataria, traco de assinatura digital, data e hora oficial no fuso de Rondonia, endereco IP, navegador e hash criptografico SHA-256 do documento e de cada assinatura.'),
         jsonb_build_object('number', 'DECIMA', 'title', 'DA IRREVOGABILIDADE, VINCULACAO E DISPOSICOES GERAIS', 'body',
           'Nos termos do Codigo Civil Brasileiro (Lei numero 10.406/2002), este contrato tem carater irrevogavel e irretratavel, obrigando as partes, seus herdeiros e sucessores ao fiel cumprimento de todas as clausulas. Eventual nulidade parcial de qualquer dispositivo nao invalida as demais clausulas, que permanecem em pleno vigor.'),
         jsonb_build_object('number', 'DECIMA PRIMEIRA', 'title', 'DO FORO', 'body',
           'Para dirimir quaisquer duvidas ou controversias oriundas deste contrato, as partes elegem o Foro da Comarca de Ariquemes, Estado de Rondonia, renunciando expressamente a qualquer outro, por mais privilegiado que seja.')
       ),
       status = CASE
         WHEN c.owner_signed_at IS NOT NULL AND c.developer_signed_at IS NOT NULL THEN 'fully_signed'
         WHEN c.owner_signed_at IS NOT NULL OR c.developer_signed_at IS NOT NULL THEN 'partially_signed'
         ELSE 'pending_signatures' END,
       fully_signed_at = CASE
         WHEN c.owner_signed_at IS NOT NULL AND c.developer_signed_at IS NOT NULL
         THEN coalesce(c.fully_signed_at, greatest(c.owner_signed_at, c.developer_signed_at))
         ELSE c.fully_signed_at END
 WHERE c.contract_code = 'CRT-MQ-2026-0001'
   AND c.canonical_text_hash_sha256 IS NULL;

UPDATE public.copyright_contracts c
   SET canonical_text_hash_sha256 = public.sha256_hex(c.contract_title || '|' || c.contract_clauses::text)
 WHERE c.contract_code = 'CRT-MQ-2026-0001'
   AND c.canonical_text_hash_sha256 IS NULL
   AND c.contract_title IS NOT NULL
   AND c.contract_clauses IS NOT NULL;

-- ── 2. Trigger de imutabilidade absoluta (estendida) ──
CREATE OR REPLACE FUNCTION public.copyright_contracts_protect_signatures()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $protect$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.owner_signed_at IS NOT NULL OR OLD.developer_signed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Contrato de Direitos Autorais ja assinado nao pode ser excluido.'
        USING errcode = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.contract_code IS DISTINCT FROM OLD.contract_code THEN
    RAISE EXCEPTION 'Codigo do Contrato de Direitos Autorais e imutavel.'
      USING errcode = '42501';
  END IF;

  IF OLD.owner_user_id IS NOT NULL
     AND NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'Vinculo da proprietaria ja definido e imutavel.'
      USING errcode = '42501';
  END IF;

  IF OLD.developer_user_id IS NOT NULL
     AND NEW.developer_user_id IS DISTINCT FROM OLD.developer_user_id THEN
    RAISE EXCEPTION 'Vinculo do desenvolvedor ja definido e imutavel.'
      USING errcode = '42501';
  END IF;

  IF OLD.owner_signed_at IS NOT NULL
     AND (NEW.owner_signed_at IS DISTINCT FROM OLD.owner_signed_at
       OR NEW.owner_signed_by_user_id IS DISTINCT FROM OLD.owner_signed_by_user_id
       OR NEW.owner_signature_data_url IS DISTINCT FROM OLD.owner_signature_data_url
       OR NEW.owner_signature_name IS DISTINCT FROM OLD.owner_signature_name
       OR NEW.owner_signature_cpf IS DISTINCT FROM OLD.owner_signature_cpf
       OR NEW.owner_signature_ip IS DISTINCT FROM OLD.owner_signature_ip
       OR NEW.owner_signature_user_agent IS DISTINCT FROM OLD.owner_signature_user_agent
       OR NEW.owner_signature_hash_sha256 IS DISTINCT FROM OLD.owner_signature_hash_sha256) THEN
    RAISE EXCEPTION 'A assinatura da proprietaria ja foi registrada e nao pode ser alterada.'
      USING errcode = '42501';
  END IF;

  IF OLD.developer_signed_at IS NOT NULL
     AND (NEW.developer_signed_at IS DISTINCT FROM OLD.developer_signed_at
       OR NEW.developer_signed_by_user_id IS DISTINCT FROM OLD.developer_signed_by_user_id
       OR NEW.developer_signature_data_url IS DISTINCT FROM OLD.developer_signature_data_url
       OR NEW.developer_signature_name IS DISTINCT FROM OLD.developer_signature_name
       OR NEW.developer_signature_cpf IS DISTINCT FROM OLD.developer_signature_cpf
       OR NEW.developer_signature_ip IS DISTINCT FROM OLD.developer_signature_ip
       OR NEW.developer_signature_user_agent IS DISTINCT FROM OLD.developer_signature_user_agent
       OR NEW.developer_signature_hash_sha256 IS DISTINCT FROM OLD.developer_signature_hash_sha256) THEN
    RAISE EXCEPTION 'A assinatura do desenvolvedor ja foi registrada e nao pode ser alterada.'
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
      USING errcode = '42501';
  END IF;

  IF (OLD.owner_signed_at IS NOT NULL OR OLD.developer_signed_at IS NOT NULL)
     AND (NEW.contract_title IS DISTINCT FROM OLD.contract_title
       OR NEW.contract_clauses IS DISTINCT FROM OLD.contract_clauses
       OR NEW.canonical_text_hash_sha256 IS DISTINCT FROM OLD.canonical_text_hash_sha256) THEN
    RAISE EXCEPTION 'Texto do contrato selado apos o inicio das assinaturas.'
      USING errcode = '42501';
  END IF;

  IF OLD.status = 'fully_signed'
     AND (NEW.status IS DISTINCT FROM OLD.status
       OR NEW.owner_signed_at IS DISTINCT FROM OLD.owner_signed_at
       OR NEW.developer_signed_at IS DISTINCT FROM OLD.developer_signed_at
       OR NEW.fully_signed_at IS DISTINCT FROM OLD.fully_signed_at
       OR NEW.final_document_hash_sha256 IS DISTINCT FROM OLD.final_document_hash_sha256
       OR NEW.contract_title IS DISTINCT FROM OLD.contract_title
       OR NEW.contract_clauses IS DISTINCT FROM OLD.contract_clauses
       OR NEW.canonical_text_hash_sha256 IS DISTINCT FROM OLD.canonical_text_hash_sha256
       OR NEW.amount_brl IS DISTINCT FROM OLD.amount_brl) THEN
    RAISE EXCEPTION 'Este contrato ja foi assinado por ambas as partes e encontra-se selado de forma definitiva.'
      USING errcode = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$protect$;

-- ── 3. Reconhecimento canônico da parte signatária ──
CREATE OR REPLACE FUNCTION public.resolve_copyright_contract_party(p_user_id uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $party$
DECLARE
  v_uid uuid := coalesce(p_user_id, auth.uid());
  v_profile record;
  v_contract record;
  v_clean_cpf text;
  v_name_norm text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT p.role, p.is_active, p.account_status, p.email, p.cpf, p.full_name
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF NOT FOUND
     OR NOT coalesce(v_profile.is_active, false)
     OR v_profile.account_status <> 'active'
     OR v_profile.role NOT IN ('owner', 'admin') THEN
    RETURN NULL;
  END IF;

  SELECT c.owner_user_id, c.developer_user_id
    INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_clean_cpf := regexp_replace(coalesce(v_profile.cpf, ''), '\D', '', 'g');
  v_name_norm := public.normalize_identity_name(v_profile.full_name);

  IF v_uid = v_contract.owner_user_id
     OR v_profile.role = 'owner'
     OR v_clean_cpf = '05208482258'
     OR lower(btrim(coalesce(v_profile.email, ''))) = 'marianequintilianomqdesigner@gmail.com' THEN
    RETURN 'owner';
  END IF;

  IF v_uid = v_contract.developer_user_id
     OR v_clean_cpf = '05986285174'
     OR v_name_norm = 'weslei alves santos' THEN
    RETURN 'developer';
  END IF;

  RETURN NULL;
END;
$party$;

-- ── 4. Leitura oficial (payload híbrido compatível) ──
CREATE OR REPLACE FUNCTION public.admin_get_copyright_contract()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $get_contract$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_viewer_signed boolean;
  v_other_signed boolean;
BEGIN
  IF v_party IS NULL THEN
    RAISE EXCEPTION 'Acesso restrito as partes signatarias deste contrato.'
      USING errcode = '42501';
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002';
  END IF;

  v_viewer_signed := (v_party = 'owner' AND v_contract.owner_signed_at IS NOT NULL)
                  OR (v_party = 'developer' AND v_contract.developer_signed_at IS NOT NULL);
  v_other_signed := (v_party = 'owner' AND v_contract.developer_signed_at IS NOT NULL)
                 OR (v_party = 'developer' AND v_contract.owner_signed_at IS NOT NULL);

  RETURN jsonb_build_object(
    'ok', true,
    'authorized', true,
    'party', v_party,
    'viewer_party', v_party,
    'can_sign_now', (v_contract.status <> 'fully_signed' AND NOT v_viewer_signed),
    'viewer_already_signed', v_viewer_signed,
    'other_party_signed', v_other_signed,
    'can_download_pdf', (v_contract.status = 'fully_signed'),
    'status', v_contract.status,
    'contract_id', v_contract.id,
    'contract_code', v_contract.contract_code,
    'owner_user_id', v_contract.owner_user_id,
    'developer_user_id', v_contract.developer_user_id,
    'owner_full_name', v_contract.owner_full_name,
    'developer_full_name', v_contract.developer_full_name,
    'owner_signed_at', v_contract.owner_signed_at,
    'developer_signed_at', v_contract.developer_signed_at,
    'owner_signature_data_url', v_contract.owner_signature_data_url,
    'developer_signature_data_url', v_contract.developer_signature_data_url,
    'owner_pendency_snoozed_until', v_contract.owner_pendency_snoozed_until,
    'developer_pendency_snoozed_until', v_contract.developer_pendency_snoozed_until,
    'viewer_pending', NOT v_viewer_signed,
    'created_at', v_contract.created_at,
    'updated_at', v_contract.updated_at,
    'contract', (
      to_jsonb(v_contract)
      - 'owner_signature_data_url'
      - 'developer_signature_data_url'
    )
  );
END;
$get_contract$;

-- ── 5. Assinatura rica (substitui a simples do PR #33) ──
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'admin_sign_copyright_contract'
       AND p.pronargs <> 4
  LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.admin_sign_copyright_contract(
  p_signature_data_url text,
  p_accepted_terms boolean DEFAULT true,
  p_signer_ip text DEFAULT NULL,
  p_signer_user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $sign_contract$
DECLARE
  v_party text := public.resolve_copyright_contract_party(auth.uid());
  v_contract record;
  v_now timestamptz := now();
  v_signer_name text;
  v_signer_cpf text;
  v_sig_hash text;
  v_final_hash text;
BEGIN
  IF v_party IS NULL THEN
    RAISE EXCEPTION 'Acesso restrito as partes signatarias deste contrato.'
      USING errcode = '42501';
  END IF;

  IF NOT coalesce(p_accepted_terms, false) THEN
    RAISE EXCEPTION 'E necessario aceitar os termos do contrato para assinar.'
      USING errcode = '22023';
  END IF;

  IF p_signature_data_url IS NULL
     OR p_signature_data_url NOT LIKE 'data:image/png;base64,%'
     OR length(p_signature_data_url) < 500
     OR length(p_signature_data_url) > 250000 THEN
    RAISE EXCEPTION 'Assinatura invalida. Redesene a assinatura e tente novamente.'
      USING errcode = '22023';
  END IF;

  SELECT * INTO v_contract
    FROM public.copyright_contracts c
   WHERE c.contract_code = 'CRT-MQ-2026-0001'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contrato nao encontrado.' USING errcode = 'P0002';
  END IF;

  IF v_contract.status = 'fully_signed' THEN
    RAISE EXCEPTION 'Este contrato ja foi assinado por ambas as partes e nao permite novas assinaturas.'
      USING errcode = '42501';
  END IF;

  IF v_party = 'owner' AND v_contract.owner_signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Voce ja assinou este contrato. A assinatura e unica e definitiva.'
      USING errcode = '42501';
  END IF;
  IF v_party = 'developer' AND v_contract.developer_signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Voce ja assinou este contrato. A assinatura e unica e definitiva.'
      USING errcode = '42501';
  END IF;

  IF v_party = 'owner' THEN
    v_signer_name := v_contract.owner_full_name;
    v_signer_cpf := v_contract.owner_cpf;
  ELSE
    v_signer_name := v_contract.developer_full_name;
    v_signer_cpf := v_contract.developer_cpf;
  END IF;

  v_sig_hash := public.sha256_hex(
    v_contract.canonical_text_hash_sha256 || '|' || v_party || '|' ||
    v_signer_cpf || '|' || v_now::text || '|' || left(p_signature_data_url, 256)
  );

  IF v_party = 'owner' THEN
    UPDATE public.copyright_contracts c
       SET owner_signed_at = v_now,
           owner_signed_by_user_id = auth.uid(),
           owner_signature_data_url = p_signature_data_url,
           owner_signature_name = v_signer_name,
           owner_signature_cpf = v_signer_cpf,
           owner_signature_ip = nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''),
           owner_signature_user_agent = nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''),
           owner_signature_hash_sha256 = v_sig_hash,
           owner_pendency_snoozed_until = NULL,
           owner_user_id = coalesce(c.owner_user_id, auth.uid()),
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  ELSE
    UPDATE public.copyright_contracts c
       SET developer_signed_at = v_now,
           developer_signed_by_user_id = auth.uid(),
           developer_signature_data_url = p_signature_data_url,
           developer_signature_name = v_signer_name,
           developer_signature_cpf = v_signer_cpf,
           developer_signature_ip = nullif(left(btrim(coalesce(p_signer_ip, '')), 64), ''),
           developer_signature_user_agent = nullif(left(btrim(coalesce(p_signer_user_agent, '')), 256), ''),
           developer_signature_hash_sha256 = v_sig_hash,
           developer_pendency_snoozed_until = NULL,
           developer_user_id = coalesce(c.developer_user_id, auth.uid()),
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  END IF;

  IF v_contract.owner_signed_at IS NOT NULL AND v_contract.developer_signed_at IS NOT NULL THEN
    v_final_hash := public.sha256_hex(
      v_contract.canonical_text_hash_sha256 || '|' ||
      coalesce(v_contract.owner_signature_hash_sha256, '') || '|' ||
      coalesce(v_contract.developer_signature_hash_sha256, '') || '|' ||
      v_now::text
    );
    UPDATE public.copyright_contracts c
       SET status = 'fully_signed',
           fully_signed_at = v_now,
           final_document_hash_sha256 = v_final_hash,
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  ELSE
    UPDATE public.copyright_contracts c
       SET status = 'partially_signed',
           updated_at = now()
     WHERE c.id = v_contract.id
    RETURNING * INTO v_contract;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, resource, details)
  VALUES (
    auth.uid(),
    'copyright_contract_signed',
    'copyright_contracts',
    jsonb_build_object(
      'contract_code', v_contract.contract_code,
      'party', v_party,
      'status', v_contract.status,
      'signature_hash_sha256', v_sig_hash,
      'final_document_hash_sha256', v_contract.final_document_hash_sha256,
      'signer_ip', nullif(left(btrim(coalesce(p_signer_ip, '')), 64), '')
    )
  );

  RETURN (
    SELECT public.admin_get_copyright_contract()
           || jsonb_build_object(
                'ok', true,
                'signed', true,
                'signed_just_now', true,
                'party', v_party,
                'signed_at', v_now,
                'signature_hash_sha256', v_sig_hash,
                'final_document_hash_sha256', v_contract.final_document_hash_sha256
              )
  );
END;
$sign_contract$;

-- ── 6. Boot: visibilidade da aba Direitos Autorais ──
DO $$
DECLARE
  v_def text;
  v_decl_anchor text := 'v_copy_item jsonb;';
  v_decl_new text := 'v_copy_item jsonb; v_copy_party_boot text; v_can_view_copyright boolean := false;';
  v_block_anchor text := 'if v_is_staff then v_copy_item := public.get_viewer_copyright_pendency_item();';
  v_block_new text := 'if v_is_staff then v_copy_party_boot := public.resolve_copyright_contract_party(auth.uid()); v_can_view_copyright := (v_copy_party_boot is not null); v_copy_item := public.get_viewer_copyright_pendency_item();';
  v_tail_anchor text := '''has_pending_copyright_signature'', (v_copy_item is not null),';
  v_tail_new text := '''has_pending_copyright_signature'', (v_copy_item is not null), ''can_view_copyright_contract'', v_can_view_copyright, ''copyright_contract_party'', v_copy_party_boot,';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_fast_boot_context'
   ORDER BY p.oid LIMIT 1;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'get_fast_boot_context nao encontrada.';
  END IF;

  IF v_def NOT ILIKE '%can_view_copyright_contract%' THEN
    IF position(v_decl_anchor in v_def) = 0
       OR position(v_block_anchor in v_def) = 0
       OR position(v_tail_anchor in v_def) = 0 THEN
      RAISE EXCEPTION 'Ancora de integracao nao encontrada em get_fast_boot_context.';
    END IF;
    v_def := replace(v_def, v_decl_anchor, v_decl_new);
    v_def := replace(v_def, v_block_anchor, v_block_new);
    v_def := replace(v_def, v_tail_anchor, v_tail_new);
    EXECUTE v_def;
  END IF;
END $$;

-- ── 7. Permissões exatas e reload do schema cache ──
REVOKE ALL ON FUNCTION public.resolve_copyright_contract_party(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_copyright_contract() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_sign_copyright_contract(text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_copyright_contract_party(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_get_copyright_contract() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_sign_copyright_contract(text, boolean, text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
