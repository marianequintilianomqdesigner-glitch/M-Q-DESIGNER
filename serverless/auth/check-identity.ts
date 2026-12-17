import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { extractBearerToken } from '../../server/lib/adminAuth.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { enforceOriginAndCsrf } from '../../api/_utils/originGuard.ts';
import {
  enforcePersistentRateLimits,
  extractIpFromRequest,
} from '../../api/_utils/rateLimit.ts';

interface CheckIdentityBody {
  mode?: 'login' | 'signup';
  email?: string | null;
  cpf?: string | null;
  phone?: string | null;
}

/**
 * Serverless Function: POST /api/auth/check-identity
 *
 * Protegida contra enumeração de contas:
 * - Aplica rate limit persistente rígido por IP e validação Origin/CSRF.
 * - Para chamadas não autenticadas, retorna resposta neutra sem revelar se
 *   e-mail, CPF ou telefone já existem, nem expor sufixos de telefone ou
 *   detalhes internos de moderação antes da autenticação.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  if (!enforceOriginAndCsrf(req, res)) {
    return;
  }

  const clientIp = extractIpFromRequest(req);
  const allowed = await enforcePersistentRateLimits(res, [
    {
      actionName: 'auth_check_identity_ip',
      identifier: clientIp,
      maxHits: 15,
      windowSeconds: 900,
      lockSeconds: 900,
      progressive: true,
    },
  ]);
  if (!allowed) {
    return;
  }

  const body = readJsonBody<CheckIdentityBody>(req);
  const mode = body.mode === 'signup' ? 'signup' : 'login';
  const email =
    typeof body.email === 'string' && body.email.trim()
      ? body.email.trim().toLowerCase().slice(0, 180)
      : null;
  const cpf =
    typeof body.cpf === 'string' && body.cpf.trim()
      ? body.cpf.trim().slice(0, 24)
      : null;
  const phone =
    typeof body.phone === 'string' && body.phone.trim()
      ? body.phone.trim().slice(0, 32)
      : null;

  if (!email && !cpf && !phone) {
    res.status(200).json({ allowed: true, status: 'ok' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(200).json({ allowed: true, status: 'ok' });
    return;
  }

  // Verifica se há sessão autenticada válida (ex.: usuária logada checando próprio status)
  const rawAuth = req.headers?.authorization;
  const bearer = extractBearerToken(Array.isArray(rawAuth) ? rawAuth[0] : rawAuth);
  let isAuthenticatedCaller = false;
  if (bearer) {
    const { data: userData, error: userErr } =
      await supabaseAdmin.auth.getUser(bearer);
    if (!userErr && userData?.user?.id) {
      isAuthenticatedCaller = true;
    }
  }

  // Sem autenticação prévia, nunca vaza existência de conta, campos duplicados,
  // telefone mascarado ou detalhes de moderação.
  if (!isAuthenticatedCaller) {
    res.status(200).json({
      allowed: true,
      status: 'ok',
      message:
        'Se os dados informados corresponderem a uma conta ativa, enviaremos as instruções em instantes.',
    });
    return;
  }

  try {
    const { data, error } = await supabaseAdmin.rpc('check_identity_access', {
      p_mode: mode,
      p_email: email,
      p_cpf: cpf,
      p_phone: phone,
    });

    if (error || !data || typeof data !== 'object') {
      console.error(
        '[api/auth/check-identity] Falha ao executar check_identity_access:',
        error?.message ?? 'empty',
      );
      res.status(200).json({ allowed: true, status: 'ok' });
      return;
    }

    const record = data as Record<string, unknown>;
    res.status(200).json({
      allowed: record.allowed !== false,
      status: typeof record.status === 'string' ? record.status : 'ok',
    });
  } catch (err) {
    console.error('[api/auth/check-identity] Erro interno:', err);
    res.status(500).json({
      error: 'Não foi possível verificar o status da conta agora.',
    });
  }
}
