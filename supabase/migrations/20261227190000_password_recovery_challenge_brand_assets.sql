-- =============================================================================
-- Redefinição de senha do cliente com paridade ao administrador, bucket público
-- da logo de e-mail e trilha de desafios de recuperação.
-- 100% idempotente. Não altera nenhuma tabela ou função de módulos validados.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PASSO 1 - Bucket público brand-assets para a logo oficial dos e-mails
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'brand-assets',
  'brand-assets',
  true,
  2097152,
  ARRAY['image/png', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Leitura pública (Gmail, Outlook e Apple Mail carregam a logo com HTTP 200,
-- sem depender de nenhuma proteção de URL de preview).
DROP POLICY IF EXISTS brand_assets_public_read ON storage.objects;
CREATE POLICY brand_assets_public_read
  ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'brand-assets');

-- Escrita exclusiva da equipe administrativa (service_role ignora RLS).
DROP POLICY IF EXISTS brand_assets_admin_insert ON storage.objects;
CREATE POLICY brand_assets_admin_insert
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'brand-assets' AND public.is_admin_or_owner());

DROP POLICY IF EXISTS brand_assets_admin_update ON storage.objects;
CREATE POLICY brand_assets_admin_update
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'brand-assets' AND public.is_admin_or_owner())
  WITH CHECK (bucket_id = 'brand-assets' AND public.is_admin_or_owner());

DROP POLICY IF EXISTS brand_assets_admin_delete ON storage.objects;
CREATE POLICY brand_assets_admin_delete
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'brand-assets' AND public.is_admin_or_owner());

-- -----------------------------------------------------------------------------
-- PASSO 2 - Trilha de desafios de recuperação de senha (cliente e administrador)
-- O motor de verificação (perguntas de titularidade, bloqueio após 3 erros e
-- rate limit persistente) permanece o já validado em /api/client; esta tabela
-- registra cada solicitação de recuperação, o tipo de desafio aplicável ao
-- perfil e o encerramento após a troca de senha concluída.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.password_recovery_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  user_role text NOT NULL CHECK (user_role IN ('client', 'admin', 'owner')),
  recovery_token_hash text NOT NULL,
  challenge_type text NOT NULL CHECK (challenge_type IN ('security_questions', 'identity_fallback')),
  verified boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  reset_authorization_token_hash text UNIQUE,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '20 minutes'),
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pwd_recovery_challenges_user
  ON public.password_recovery_challenges (user_id, created_at DESC);

ALTER TABLE public.password_recovery_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_recovery_challenges FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.password_recovery_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.password_recovery_challenges TO service_role;

NOTIFY pgrst, 'reload schema';
