import { isValidEmail } from '../../src/utils/validators.ts';
import {
  extractRequestIp,
  hashLoginCode,
  signAdminSession,
  timingSafeEqualHex,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  buildAdminSessionCookie,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface VerifyLoginCodeBody {
  email?: string;
  verificationId?: string;
  code?: string;
}

const MAX_ATTEMPTS = 3;

/**
 * Serverless Function: POST /api/admin/verify-login-code
 * Etapa 2 do 2FA administrativo: valida hash SHA-256, impõe limite de 3 tentativas
 * e expiração de 10 minutos, registra auditoria e emite token + cookie HttpOnly de sessão.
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

  const { data: verification, error: verifError } = await supabaseAdmin
    .from('admin_login_verifications')
    .select('id, user_id, code_hash, attempts, expires_at, verified_at')
    .eq('id', verificationId)
    .eq('user_id', profile.id)
    .maybeSingle();

  if (verifError || !verification) {
    res.status(401).json({
      error: 'Solicitação de verificação não encontrada. Solicite um novo código.',
    });
    return;
  }

  if (verification.verified_at) {
    res.status(401).json({
      error: 'Este código já foi utilizado. Inicie um novo acesso.',
    });
    return;
  }

  const now = new Date();
  if (now.getTime() >= new Date(verification.expires_at).getTime()) {
    res.status(410).json({
      error: 'Código expirado após 10 minutos. Solicite um novo código de acesso.',
      expired: true,
    });
    return;
  }

  if (verification.attempts >= MAX_ATTEMPTS) {
    res.status(429).json({
      error: 'Limite máximo de 3 tentativas excedido. Solicite um novo código.',
      locked: true,
      attemptsRemaining: 0,
    });
    return;
  }

  const providedHash = hashLoginCode(code);
  const isMatch = timingSafeEqualHex(providedHash, verification.code_hash);
  const ipAddress = extractRequestIp(req.headers ?? {});

  if (!isMatch) {
    const nextAttempts = verification.attempts + 1;
    await supabaseAdmin
      .from('admin_login_verifications')
      .update({ attempts: nextAttempts })
      .eq('id', verification.id);

    const remaining = Math.max(0, MAX_ATTEMPTS - nextAttempts);

    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'admin_2fa_failed',
      resource: 'admin_login_verifications',
      details: {
        verification_id: verification.id,
        attempts: nextAttempts,
      },
      ip_address: ipAddress,
    });

    if (remaining === 0) {
      res.status(429).json({
        error: 'Código incorreto. Limite de 3 tentativas atingido; solicite um novo código.',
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

  await supabaseAdmin
    .from('admin_login_verifications')
    .update({ verified_at: now.toISOString() })
    .eq('id', verification.id);

  const session = signAdminSession({
    sub: profile.id,
    role: profile.role,
    email: profile.email,
    fullName: profile.full_name,
  });

  await supabaseAdmin.from('audit_logs').insert({
    user_id: profile.id,
    action: 'admin_login_verified',
    resource: 'admin_session',
    details: {
      verification_id: verification.id,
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
