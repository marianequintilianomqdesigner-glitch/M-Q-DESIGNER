import {
  extractBearerToken,
  extractRequestIp,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface RecordConsentBody {
  termsVersionId?: string | null;
  consentGiven?: boolean;
}

/**
 * Serverless Function: POST /api/client/record-consent
 * Registra o aceite LGPD em consent_records com ip_hash calculado no servidor
 * para o titular autenticado via JWT do Supabase Auth.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res);

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const accessToken = extractBearerToken(req.headers?.authorization);
  if (!accessToken) {
    res.status(401).json({
      error: 'Sessão do titular não identificada para registro de consentimento.',
    });
    return;
  }

  const body = readJsonBody<RecordConsentBody>(req);
  if (body.consentGiven !== true) {
    res.status(400).json({
      error: 'O aceite explícito dos termos LGPD é obrigatório.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de registro LGPD indisponível no servidor.',
    });
    return;
  }

  const { data: userData, error: userError } =
    await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !userData.user) {
    res.status(401).json({
      error: 'Token de autenticação inválido ou expirado.',
    });
    return;
  }

  let resolvedTermsVersionId =
    typeof body.termsVersionId === 'string' && body.termsVersionId.trim().length > 0
      ? body.termsVersionId.trim()
      : null;

  if (!resolvedTermsVersionId) {
    const { data: currentTerm } = await supabaseAdmin
      .from('terms_versions')
      .select('id')
      .eq('is_current', true)
      .order('published_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    resolvedTermsVersionId = currentTerm?.id ?? null;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));

  const { data: record, error: insertError } = await supabaseAdmin
    .from('consent_records')
    .insert({
      user_id: userData.user.id,
      terms_version_id: resolvedTermsVersionId,
      consent_given: true,
      ip_hash: ipHash,
    })
    .select('id, consented_at, terms_version_id')
    .single();

  if (insertError || !record) {
    res.status(500).json({
      error: 'Não foi possível persistir o registro de consentimento LGPD.',
    });
    return;
  }

  res.status(201).json({
    ok: true,
    consentId: record.id,
    consentedAt: record.consented_at,
    termsVersionId: record.terms_version_id,
  });
}
