import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  extractBearerToken,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { hashClientAccessCode } from './send-access-code.ts';
import { enforceOriginAndCsrf } from '../../api/_utils/originGuard.ts';
import {
  enforcePersistentRateLimits,
  extractIpFromRequest,
  resetPersistentRateLimit,
} from '../../api/_utils/rateLimit.ts';

type ClientAccessPurpose = 'first_login' | 'password_reset';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^\d{6}$/;

interface AtomicClientOtpResult {
  ok?: boolean;
  reason?: 'not_found' | 'expired' | 'locked' | 'invalid_code' | string;
  verification_id?: string;
  attempts?: number;
  remaining_attempts?: number;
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

  if (!enforceOriginAndCsrf(req, res)) {
    return;
  }

  const clientIp = extractIpFromRequest(req);
  const ipAllowed = await enforcePersistentRateLimits(res, [
    {
      actionName: 'client_otp_verify_ip',
      identifier: clientIp,
      maxHits: 15,
      windowSeconds: 900,
      lockSeconds: 900,
      progressive: true,
    },
  ]);
  if (!ipAllowed) {
    return;
  }

  const body =
    readJsonBody<{
      email?: string;
      code?: string;
      purpose?: string;
      newPassword?: string;
    }>(req) ?? {};

  const normalizedCode = (body.code ?? '').replace(/\D/g, '').trim();
  const purpose: ClientAccessPurpose =
    body.purpose === 'password_reset' ? 'password_reset' : 'first_login';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!CODE_PATTERN.test(normalizedCode)) {
    res.status(400).json({
      ok: false,
      error: 'Digite o código numérico de 6 dígitos recebido.',
    });
    return;
  }

  if (
    purpose === 'password_reset' &&
    newPassword.trim().length > 0 &&
    newPassword.length < 8
  ) {
    res.status(400).json({
      ok: false,
      error: 'A nova senha deve ter no mínimo 8 caracteres.',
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
    // 1. No 1º login exige estritamente Bearer Token autenticado (sem fallback por e-mail)
    const authHeader = req.headers?.authorization;
    const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const bearer = extractBearerToken(rawHeader);

    let authUserId: string | null = null;
    let normalizedEmail = (body.email ?? '').trim().toLowerCase();

    if (bearer) {
      const { data: userData, error: userErr } =
        await supabaseAdmin.auth.getUser(bearer);
      if (!userErr && userData?.user?.id) {
        authUserId = userData.user.id;
        if (!normalizedEmail && userData.user.email) {
          normalizedEmail = userData.user.email.trim().toLowerCase();
        }
      }
    }

    if (purpose === 'first_login' && !authUserId) {
      res.status(401).json({
        ok: false,
        error: 'Sessão inválida ou ausente. Faça login novamente.',
      });
      return;
    }

    if (purpose === 'password_reset' && !authUserId && !EMAIL_PATTERN.test(normalizedEmail)) {
      res.status(400).json({ ok: false, error: 'Informe um e-mail válido.' });
      return;
    }

    const rateKey = authUserId ?? normalizedEmail;
    const accountAllowed = await enforcePersistentRateLimits(res, [
      {
        actionName: 'client_otp_verify_acct',
        identifier: `${rateKey}:${purpose}`,
        maxHits: 6,
        windowSeconds: 900,
        lockSeconds: 900,
        progressive: true,
      },
    ]);
    if (!accountAllowed) {
      return;
    }

    const profileQuery = supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, is_active, access_code_verified');

    const { data: profile, error: profileError } = authUserId
      ? await profileQuery.eq('id', authUserId).maybeSingle()
      : await profileQuery.ilike('email', normalizedEmail).maybeSingle();

    if (profileError || !profile || !profile.is_active) {
      // Com sessão válida, conta bloqueada ou banida recebe a mensagem
      // respeitosa de moderação em vez do erro genérico de código.
      if (profile && authUserId && !profileError) {
        try {
          const { data: modData, error: modError } = await supabaseAdmin.rpc(
            'check_client_login_moderation_status',
            { p_identifier: profile.id },
          );
          if (!modError && modData && typeof modData === 'object') {
            const mod = modData as Record<string, unknown>;
            if (mod.allowed === false) {
              const respectfulMessage =
                typeof mod.respectful_message === 'string' &&
                mod.respectful_message.trim()
                  ? mod.respectful_message
                  : typeof mod.message === 'string' && mod.message.trim()
                    ? mod.message
                    : 'Sua conta está bloqueada no momento. Entre em contato com o atendimento do estúdio para esclarecimentos.';
              const moderationStatus =
                typeof mod.moderation_status === 'string'
                  ? mod.moderation_status
                  : typeof mod.status === 'string'
                    ? mod.status
                    : 'blocked_indefinite';
              res.status(403).json({
                ok: false,
                code: 'ACCOUNT_MODERATED',
                moderation_status: moderationStatus,
                status: moderationStatus,
                restriction_kind:
                  moderationStatus === 'banned' ? 'banned' : 'blocked',
                reason: typeof mod.reason === 'string' ? mod.reason : null,
                violated_clause:
                  typeof mod.violated_clause === 'string'
                    ? mod.violated_clause
                    : typeof mod.clause_code === 'string'
                      ? mod.clause_code
                      : null,
                clause_code:
                  typeof mod.clause_code === 'string'
                    ? mod.clause_code
                    : typeof mod.violated_clause === 'string'
                      ? mod.violated_clause
                      : null,
                blocked_until:
                  typeof mod.blocked_until === 'string'
                    ? mod.blocked_until
                    : null,
                remaining_days:
                  typeof mod.remaining_days === 'number'
                    ? mod.remaining_days
                    : null,
                respectful_message: respectfulMessage,
                message: respectfulMessage,
                error: respectfulMessage,
              });
              return;
            }
          }
        } catch {
          // Mantém o erro genérico de código expirado abaixo.
        }
      }
      res.status(400).json({
        ok: false,
        error: 'Código inválido ou expirado.',
      });
      return;
    }

    if (purpose === 'first_login' && profile.access_code_verified === true) {
      res.status(200).json({
        ok: true,
        verified: true,
        alreadyVerified: true,
        message: 'Acesso já confirmado! Bem-vinda.',
      });
      return;
    }

    const expectedHash = hashClientAccessCode(profile.id, purpose, normalizedCode);

    // 2. Validação atômica no banco (sem race condition em cliques simultâneos)
    const { data: atomicRaw, error: atomicError } = await supabaseAdmin.rpc(
      'verify_client_access_code_atomic',
      {
        p_user_id: profile.id,
        p_purpose: purpose,
        p_code_hash: expectedHash,
      },
    );

    if (atomicError) {
      console.error('[auth/verify-access-code] atomic rpc error:', atomicError);
      res.status(500).json({
        ok: false,
        error: 'Erro interno ao validar código de acesso.',
      });
      return;
    }

    const atomic = (
      Array.isArray(atomicRaw) ? atomicRaw[0] : atomicRaw
    ) as AtomicClientOtpResult | null;

    if (!atomic || atomic.ok !== true) {
      const reason = atomic?.reason ?? 'invalid_code';
      const remaining = Math.max(0, Number(atomic?.remaining_attempts ?? 0));

      if (reason === 'not_found') {
        res.status(400).json({
          ok: false,
          error:
            'Nenhum código ativo encontrado. Solicite um novo código ou tente entrar novamente com seu login e senha.',
        });
        return;
      }

      if (reason === 'expired') {
        res.status(400).json({
          ok: false,
          expired: true,
          error:
            'Este código expirou após 1 hora. Tente entrar novamente com seu e-mail e senha para receber um novo código.',
        });
        return;
      }

      if (reason === 'locked') {
        res.status(429).json({
          ok: false,
          error:
            'Limite de tentativas excedido para este código. Solicite um novo código.',
        });
        return;
      }

      res.status(remaining === 0 ? 429 : 400).json({
        ok: false,
        error:
          remaining > 0
            ? `Código incorreto. Restam ${remaining} tentativa(s).`
            : 'Código incorreto e limite atingido. Solicite um novo código.',
      });
      return;
    }

    if (purpose === 'first_login') {
      // Garante e-mail confirmado no Supabase Auth para contas antigas
      await supabaseAdmin.auth.admin
        .updateUserById(profile.id, { email_confirm: true })
        .catch(() => undefined);
    }

    let passwordUpdated = false;
    if (purpose === 'password_reset' && newPassword.length >= 8) {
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

    await Promise.all([
      resetPersistentRateLimit('client_otp_verify_ip', clientIp),
      resetPersistentRateLimit('client_otp_verify_acct', `${rateKey}:${purpose}`),
    ]);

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
        : 'Código confirmado com sucesso! Bem-vinda!',
    });
  } catch (err) {
    console.error('[auth/verify-access-code] unexpected error:', err);
    res.status(500).json({
      ok: false,
      error: 'Erro interno ao validar código de acesso.',
    });
  }
}
