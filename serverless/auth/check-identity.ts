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
  fullName?: string | null;
  full_name?: string | null;
  identifier?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * Serverless Function: POST /api/auth/check-identity
 *
 * Protegida contra enumeração de contas:
 * - Aplica rate limit persistente rígido por IP e validação Origin/CSRF.
 * - Modo login: consulta `check_client_login_moderation_status` (que também
 *   auto-desbloqueia bloqueio temporário vencido). Conta bloqueada ou banida
 *   retorna HTTP 403 com código ACCOUNT_MODERATED, mensagem respeitosa e
 *   sem nenhum dado pessoal (sem nome, telefone, CPF ou e-mail).
 * - Modo signup: consulta `validate_signup_identity_restrictions`. Dados
 *   vinculados a conta bloqueada vigente ou banida retornam HTTP 403 com
 *   código IDENTITY_RESTRICTED. Existência de conta ativa continua neutra
 *   para chamadas sem autenticação (anti-enumeração preservada).
 * - Para chamadas autenticadas, mantém a checagem legada
 *   `check_identity_access` apenas para o caso de conta já existente.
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
  const fullName =
    typeof body.fullName === 'string' && body.fullName.trim()
      ? body.fullName.trim().slice(0, 160)
      : typeof body.full_name === 'string' && body.full_name.trim()
        ? body.full_name.trim().slice(0, 160)
        : null;
  const identifier =
    typeof body.identifier === 'string' && body.identifier.trim()
      ? body.identifier.trim().slice(0, 180)
      : null;

  if (!email && !cpf && !phone && !identifier) {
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
  let authUserId: string | null = null;
  if (bearer) {
    const { data: userData, error: userErr } =
      await supabaseAdmin.auth.getUser(bearer);
    if (!userErr && userData?.user?.id) {
      authUserId = userData.user.id;
    }
  }

  try {
    if (mode === 'login') {
      const loginIdentifier = authUserId ?? email ?? phone ?? cpf ?? identifier ?? '';
      const { data, error } = await supabaseAdmin.rpc(
        'check_client_login_moderation_status',
        { p_identifier: loginIdentifier },
      );
      if (!error && data && typeof data === 'object') {
        const record = asRecord(data);
        const moderationStatus =
          asString(record.moderation_status) ?? asString(record.status) ?? 'active';
        const respectfulMessage =
          asString(record.respectful_message) ??
          asString(record.message) ??
          'Sua conta possui uma restrição ativa. Entre em contato com o atendimento do estúdio.';
        if (record.allowed === false) {
          res.status(403).json({
            allowed: false,
            code: 'ACCOUNT_MODERATED',
            moderation_status: moderationStatus,
            status: moderationStatus,
            restriction_kind:
              moderationStatus === 'banned' ? 'banned' : 'blocked',
            reason: asString(record.reason),
            violated_clause:
              asString(record.violated_clause) ?? asString(record.clause_code),
            clause_code:
              asString(record.clause_code) ??
              asString(record.violated_clause),
            blocked_until: asString(record.blocked_until),
            remaining_days:
              typeof record.remaining_days === 'number'
                ? record.remaining_days
                : null,
            respectful_message: respectfulMessage,
            message: respectfulMessage,
            error: respectfulMessage,
          });
          return;
        }
        res.status(200).json({
          allowed: true,
          status: 'ok',
          moderation_status: 'active',
        });
        return;
      }
      if (error) {
        console.error(
          '[api/auth/check-identity] Falha ao executar check_client_login_moderation_status:',
          error.message,
        );
      }
      // Falha da RPC nova cai para resposta neutra (fail-open preservado).
      res.status(200).json({ allowed: true, status: 'ok' });
      return;
    }

    // Modo signup: trava primeiro bloqueado vigente e banido por hashes.
    const { data: validateData, error: validateError } =
      await supabaseAdmin.rpc('validate_signup_identity_restrictions', {
        p_full_name: fullName ?? '',
        p_phone: phone,
        p_email: email,
        p_cpf: cpf,
      });
    if (!validateError && validateData && typeof validateData === 'object') {
      const validation = asRecord(validateData);
      if (validation.allowed === false) {
        const moderationStatus =
          asString(validation.moderation_status) ??
          asString(validation.status) ??
          'blocked';
        const respectfulMessage =
          asString(validation.respectful_message) ??
          asString(validation.message) ??
          'Não foi possível concluir o cadastro com os dados informados.';
        res.status(403).json({
          allowed: false,
          code: 'IDENTITY_RESTRICTED',
          restriction_kind:
            asString(validation.restriction_kind) ??
            (moderationStatus === 'banned' ? 'banned' : 'blocked'),
          moderation_status: moderationStatus,
          status: moderationStatus,
          matched_fields: Array.isArray(validation.matched_fields)
            ? validation.matched_fields
            : [],
          blocked_until: asString(validation.blocked_until),
          remaining_days:
            typeof validation.remaining_days === 'number'
              ? validation.remaining_days
              : null,
          reason: asString(validation.reason),
          violated_clause:
            asString(validation.violated_clause) ??
            asString(validation.clause_code),
          clause_code:
            asString(validation.clause_code) ??
            asString(validation.violated_clause),
          respectful_message: respectfulMessage,
          message: respectfulMessage,
          error: respectfulMessage,
          restriction: validation,
        });
        return;
      }
    } else if (validateError) {
      console.error(
        '[api/auth/check-identity] Falha ao executar validate_signup_identity_restrictions:',
        validateError.message,
      );
    }

    // Sem autenticação prévia, nunca vaza existência de conta ativa.
    if (!authUserId) {
      res.status(200).json({
        allowed: true,
        status: 'ok',
        restriction_kind: 'none',
        moderation_status: 'active',
        message:
          'Se os dados informados corresponderem a uma conta ativa, enviaremos as instruções em instantes.',
      });
      return;
    }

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

    const record = asRecord(data);
    res.status(200).json({
      allowed: record.allowed !== false,
      status: typeof record.status === 'string' ? record.status : 'ok',
      restriction_kind: 'none',
      moderation_status:
        typeof record.status === 'string' ? record.status : 'active',
    });
  } catch (err) {
    console.error('[api/auth/check-identity] Erro interno:', err);
    res.status(500).json({
      error: 'Não foi possível verificar o status da conta agora.',
    });
  }
}
