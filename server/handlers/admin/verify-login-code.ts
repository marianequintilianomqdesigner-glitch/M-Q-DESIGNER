import { isValidEmail } from '../../../src/utils/validators.ts';
import {
  extractRequestIp,
  hashLoginCode,
  signAdminSession,
} from '../../lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  buildAdminSessionCookie,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin.ts';
import { enforceOriginAndCsrf } from '../../../api/_utils/originGuard.ts';
import {
  enforcePersistentRateLimits,
  extractIpFromRequest,
  resetPersistentRateLimit,
} from '../../../api/_utils/rateLimit.ts';

interface VerifyLoginCodeBody {
  email?: string;
  verificationId?: string;
  code?: string;
}

interface AtomicAdmin2faResult {
  ok?: boolean;
  reason?: 'not_found' | 'expired' | 'locked' | 'invalid_code' | string;
  verification_id?: string;
  attempts?: number;
  remaining_attempts?: number;
}

/**
 * Serverless Function: POST /api/admin/verify-login-code
 * Etapa 2 do 2FA administrativo: valida hash SHA-256 de forma atômica no banco
 * (via verify_admin_2fa_code_atomic, sem race condition), aplica rate limit
 * persistente progressivo, registra auditoria e emite token + cookie HttpOnly SameSite=Strict.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  if (!enforceOriginAndCsrf(req, res)) {
    return;
  }

  const body = readJsonBody<VerifyLoginCodeBody>(req);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const verificationId =
    typeof body.verificationId === 'string' ? body.verificationId.trim() : '';
  const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '') : '';

  if (!isValidEmail(email) || !verificationId || code.length !== 6) {
    res.status(400).json({
      error: 'Informe o código numérico de 6 dígitos recebido no seu e-mail.',
    });
    return;
  }

  const clientIp = extractIpFromRequest(req);
  const rateAllowed = await enforcePersistentRateLimits(res, [
    {
      actionName: 'admin_2fa_ip',
      identifier: clientIp,
      maxHits: 10,
      windowSeconds: 900,
      lockSeconds: 900,
      progressive: true,
    },
    {
      actionName: 'admin_2fa_email',
      identifier: email,
      maxHits: 5,
      windowSeconds: 900,
      lockSeconds: 900,
      progressive: true,
    },
  ]);
  if (!rateAllowed) {
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de validação administrativa não configurado no servidor.',
    });
    return;
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, email, is_active')
    .eq('email', email)
    .maybeSingle();

  if (
    profileError ||
    !profile ||
    !profile.is_active ||
    (profile.role !== 'owner' && profile.role !== 'admin')
  ) {
    res.status(403).json({
      error: 'Perfil administrativo inválido ou inativo.',
    });
    return;
  }

  let providedHash: string;
  try {
    providedHash = hashLoginCode(code);
  } catch (err) {
    console.error('[admin/verify-login-code] secret config error:', err);
    res.status(500).json({
      error: 'Configuração de segurança 2FA incompleta no servidor.',
    });
    return;
  }

  const ipAddress = extractRequestIp(req.headers ?? {});

  const { data: atomicRaw, error: atomicError } = await supabaseAdmin.rpc(
    'verify_admin_2fa_code_atomic',
    {
      p_verification_id: verificationId,
      p_user_id: profile.id,
      p_code_hash: providedHash,
    },
  );

  if (atomicError) {
    console.error('[admin/verify-login-code] atomic rpc error:', atomicError);
    res.status(500).json({
      error: 'Erro interno ao validar o código de verificação.',
    });
    return;
  }

  const atomic = (
    Array.isArray(atomicRaw) ? atomicRaw[0] : atomicRaw
  ) as AtomicAdmin2faResult | null;

  if (!atomic || atomic.ok !== true) {
    const reason = atomic?.reason ?? 'invalid_code';
    const remaining = Math.max(0, Number(atomic?.remaining_attempts ?? 0));
    const attempts = Number(atomic?.attempts ?? 0);

    if (reason === 'not_found') {
      res.status(401).json({
        error:
          'Solicitação de verificação não encontrada ou já utilizada. Solicite um novo código.',
      });
      return;
    }

    if (reason === 'expired') {
      res.status(410).json({
        error:
          'Código expirado após 10 minutos. Solicite um novo código de acesso.',
        expired: true,
      });
      return;
    }

    if (reason === 'locked') {
      res.status(429).json({
        error: 'Limite máximo de 3 tentativas excedido. Solicite um novo código.',
        locked: true,
        attemptsRemaining: 0,
      });
      return;
    }

    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'admin_2fa_failed',
      resource: 'admin_login_verifications',
      details: {
        verification_id: verificationId,
        attempts,
      },
      ip_address: ipAddress,
    });

    if (remaining === 0) {
      res.status(429).json({
        error:
          'Código incorreto. Limite de 3 tentativas atingido; solicite um novo código.',
        locked: true,
        attemptsRemaining: 0,
      });
      return;
    }

    res.status(401).json({
      error: `Código incorreto. Você ainda tem ${remaining} ${remaining === 1 ? 'tentativa' : 'tentativas'}.`,
      attemptsRemaining: remaining,
    });
    return;
  }

  let session: ReturnType<typeof signAdminSession>;
  try {
    session = signAdminSession({
      sub: profile.id,
      role: profile.role,
      email: profile.email,
      fullName: profile.full_name,
    });
  } catch (err) {
    console.error('[admin/verify-login-code] session secret missing:', err);
    res.status(500).json({
      error: 'Configuração de sessão administrativa incompleta no servidor.',
    });
    return;
  }

  // Limpa os buckets de lockout somente após 2FA bem-sucedido
  await Promise.all([
    resetPersistentRateLimit('admin_login_ip', clientIp),
    resetPersistentRateLimit('admin_login_email', email),
    resetPersistentRateLimit('admin_2fa_ip', clientIp),
    resetPersistentRateLimit('admin_2fa_email', email),
  ]);

  await supabaseAdmin.from('audit_logs').insert({
    user_id: profile.id,
    action: 'admin_login_verified',
    resource: 'admin_session',
    details: {
      verification_id: atomic.verification_id ?? verificationId,
      role: profile.role,
      expires_at: session.expiresAt,
    },
    ip_address: ipAddress,
  });

  res.setHeader('Set-Cookie', buildAdminSessionCookie(session.token, req.headers));
  res.status(200).json({
    ok: true,
    sessionToken: session.token,
    expiresAt: session.expiresAt,
    admin: {
      id: profile.id,
      role: profile.role,
      email: profile.email,
      fullName: profile.full_name,
    },
  });
}
