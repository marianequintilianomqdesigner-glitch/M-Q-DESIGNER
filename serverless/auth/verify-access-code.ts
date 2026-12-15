import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { extractRequestIp, hashClientIp } from '../../server/lib/adminAuth.ts';
import { checkRateLimit } from '../../server/lib/rateLimit.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { hashClientAccessCode } from './send-access-code.ts';

type ClientAccessPurpose = 'first_login' | 'password_reset';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^\d{6}$/;

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function verifyClientAccessCodeHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ ok: false, error: 'Origem não autorizada.' });
    return;
  }

  const clientIp = extractRequestIp(req.headers ?? {});
  const ipLimit = checkRateLimit({
    key: `client-verify-code-ip:${clientIp}`,
    maxRequests: 25,
    windowMs: 10 * 60 * 1000,
  });
  if (!ipLimit.allowed) {
    res.status(429).json({
      ok: false,
      error: `Muitas tentativas de verificação. Aguarde ${ipLimit.retryAfterSeconds}s.`,
    });
    return;
  }

  const body =
    readJsonBody<{
      email?: string;
      code?: string;
      purpose?: string;
      newPassword?: string;
    }>(req) ?? {};

  const normalizedEmail = (body.email ?? '').trim().toLowerCase();
  const normalizedCode = (body.code ?? '').replace(/\D/g, '').trim();
  const purpose: ClientAccessPurpose =
    body.purpose === 'password_reset' ? 'password_reset' : 'first_login';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    res.status(400).json({ ok: false, error: 'Informe um e-mail válido.' });
    return;
  }

  if (!CODE_PATTERN.test(normalizedCode)) {
    res.status(400).json({
      ok: false,
      error: 'Digite o código numérico de 6 dígitos recebido.',
    });
    return;
  }

  if (purpose === 'password_reset' && newPassword.trim().length > 0 && newPassword.length < 6) {
    res.status(400).json({
      ok: false,
      error: 'A nova senha deve ter no mínimo 6 caracteres.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de validação indisponível no momento.',
    });
    return;
  }

  try {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, is_active')
      .ilike('email', normalizedEmail)
      .maybeSingle();

    if (profileError || !profile || !profile.is_active) {
      res.status(400).json({
        ok: false,
        error: 'Código inválido ou expirado.',
      });
      return;
    }

    const { data: codeRow, error: codeError } = await supabaseAdmin
      .from('client_access_codes')
      .select('id, code_hash, attempts, max_attempts, expires_at, verified_at')
      .eq('user_id', profile.id)
      .eq('purpose', purpose)
      .is('verified_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (codeError || !codeRow) {
      res.status(400).json({
        ok: false,
        error: 'Nenhum código ativo encontrado. Solicite um novo código.',
      });
      return;
    }

    const nowMs = Date.now();
    const expiresMs = new Date(codeRow.expires_at).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs < nowMs) {
      res.status(400).json({
        ok: false,
        error: 'Este código expirou. Solicite um novo código de 6 dígitos.',
      });
      return;
    }

    const currentAttempts = Number(codeRow.attempts ?? 0);
    const maxAttempts = Number(codeRow.max_attempts ?? 5);
    if (currentAttempts >= maxAttempts) {
      res.status(429).json({
        ok: false,
        error: 'Limite de tentativas excedido para este código. Solicite um novo.',
      });
      return;
    }

    const expectedHash = hashClientAccessCode(profile.id, purpose, normalizedCode);
    const isMatch = timingSafeHexEqual(expectedHash, String(codeRow.code_hash ?? ''));

    if (!isMatch) {
      const nextAttempts = currentAttempts + 1;
      await supabaseAdmin
        .from('client_access_codes')
        .update({ attempts: nextAttempts })
        .eq('id', codeRow.id);

      const remaining = Math.max(0, maxAttempts - nextAttempts);
      res.status(400).json({
        ok: false,
        error:
          remaining > 0
            ? `Código incorreto. Restam ${remaining} tentativa(s).`
            : 'Código incorreto e limite atingido. Solicite um novo código.',
      });
      return;
    }

    const verifiedAtIso = new Date().toISOString();
    await supabaseAdmin
      .from('client_access_codes')
      .update({ verified_at: verifiedAtIso })
      .eq('id', codeRow.id);

    let passwordUpdated = false;
    if (purpose === 'password_reset' && newPassword.length >= 6) {
      const { error: resetErr } = await supabaseAdmin.auth.admin.updateUserById(
        profile.id,
        { password: newPassword },
      );
      if (resetErr) {
        console.error('[auth/verify-access-code] password update error:', resetErr);
        res.status(500).json({
          ok: false,
          error: 'Código validado, mas não foi possível atualizar sua senha agora.',
        });
        return;
      }
      passwordUpdated = true;
    }

    const ipHash = hashClientIp(clientIp);
    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'client_access_code_verified',
      resource: 'client_access_codes',
      details: {
        purpose,
        password_updated: passwordUpdated,
      },
      ip_address: ipHash,
    });

    res.status(200).json({
      ok: true,
      verified: true,
      passwordUpdated,
      message: passwordUpdated
        ? 'Senha redefinida com sucesso. Você já pode entrar com a nova senha.'
        : 'Código confirmado com sucesso.',
    });
  } catch (err) {
    console.error('[auth/verify-access-code] unexpected error:', err);
    res.status(500).json({
      ok: false,
      error: 'Erro interno ao validar código de acesso.',
    });
  }
}
