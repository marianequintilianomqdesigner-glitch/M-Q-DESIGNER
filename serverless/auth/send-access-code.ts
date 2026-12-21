import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  extractBearerToken,
  getAppBaseUrl,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import { sendTransactionalEmail } from '../../server/lib/mailer.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  buildGmailPushBotEmailHtml,
  maskEmailAddress,
  type GmailPushBotFlow,
} from '../bot/gmailPushEmailTemplate.ts';
import { dispatchPushInternal, isVapidConfigured } from '../push/dispatch.ts';
import {
  enforceOriginAndCsrf,
  isProductionRuntime,
} from '../../api/_utils/originGuard.ts';
import {
  enforcePersistentRateLimits,
  extractIpFromRequest,
} from '../../api/_utils/rateLimit.ts';
import { shouldUseGmailAccessCodeFallback } from '../../src/utils/accessCodePushPolicy.ts';

type ClientAccessPurpose = 'first_login' | 'password_reset';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ACCESS_CODE_TTL_MS = 60 * 60 * 1000; // Exatamente 1 hora
export const ACCESS_CODE_TTL_SECONDS = 3600;

const NEUTRAL_RESET_MESSAGE =
  'Se os dados informados corresponderem a uma conta ativa, enviaremos as instruções em instantes.';

let ephemeralAccessCodeSecret: string | null = null;

function resolveAccessCodeSecret(): string {
  const secret =
    process.env.TOKEN_ENCRYPTION_SECRET?.trim() ||
    process.env.ADMIN_LOGIN_CODE_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    '';
  if (secret) {
    return secret;
  }
  if (isProductionRuntime()) {
    throw new Error('ACCESS_CODE_SECRET_MISSING');
  }
  if (!ephemeralAccessCodeSecret) {
    ephemeralAccessCodeSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralAccessCodeSecret;
}

export function hashClientAccessCode(
  userId: string,
  purpose: ClientAccessPurpose,
  code: string,
): string {
  const secret = resolveAccessCodeSecret();
  return crypto
    .createHash('sha256')
    .update(`mq_client_otp:${secret}:${userId}:${purpose}:${code}`)
    .digest('hex');
}

export default async function sendClientAccessCodeHandler(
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
      actionName: 'client_otp_send_ip',
      identifier: clientIp,
      maxHits: 12,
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
      purpose?: string;
      deviceFingerprint?: string;
      device_fingerprint?: string;
      browserSupportsPush?: boolean;
      pushSupported?: boolean;
      isIosBrowser?: boolean;
    }>(req) ?? {};

  const purpose: ClientAccessPurpose =
    body.purpose === 'password_reset' ? 'password_reset' : 'first_login';
  const rawDeviceFingerprint =
    typeof body.deviceFingerprint === 'string' && body.deviceFingerprint.trim()
      ? body.deviceFingerprint
      : typeof body.device_fingerprint === 'string'
        ? body.device_fingerprint
        : '';
  const deviceFingerprint = rawDeviceFingerprint.trim().slice(0, 128);
  const requestUserAgent = Array.isArray(req.headers?.['user-agent'])
    ? req.headers['user-agent'][0]
    : req.headers?.['user-agent'];
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de autenticação indisponível no momento.',
    });
    return;
  }

  try {
    // 1. No 1º login, exige estritamente Bearer Token autenticado (sem fallback por e-mail)
    const authHeader = req.headers?.authorization;
    const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const bearer = extractBearerToken(rawHeader);

    let authUserId: string | null = null;
    let resolvedEmail = (body.email ?? '').trim().toLowerCase();

    if (bearer) {
      const { data: userData, error: userErr } =
        await supabaseAdmin.auth.getUser(bearer);
      if (!userErr && userData?.user?.id) {
        authUserId = userData.user.id;
        if (!resolvedEmail && userData.user.email) {
          resolvedEmail = userData.user.email.trim().toLowerCase();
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

    if (purpose === 'password_reset' && !authUserId && !EMAIL_PATTERN.test(resolvedEmail)) {
      res.status(400).json({
        ok: false,
        error: 'Informe um endereço de e-mail válido.',
      });
      return;
    }

    const rateKey = authUserId ?? resolvedEmail;
    const accountAllowed = await enforcePersistentRateLimits(res, [
      {
        actionName: 'client_otp_send_acct',
        identifier: `${rateKey}:${purpose}`,
        maxHits: 5,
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
      .select('id, email, full_name, role, is_active, access_code_verified');

    const { data: profileData, error: profileError } = authUserId
      ? await profileQuery.eq('id', authUserId).maybeSingle()
      : await profileQuery.ilike('email', resolvedEmail).maybeSingle();
    let profile = profileData;

    if (profileError) {
      res.status(500).json({
        ok: false,
        error: 'Erro ao localizar a conta solicitada.',
      });
      return;
    }

    // Moderação de login: com sessão válida, bloqueado temporário/indeterminado
    // ou banido nunca recebe código. Bloqueio vencido é liberado no banco pela
    // própria RPC e o perfil é relido já reativado. Sem sessão (redefinição por
    // e-mail), a resposta continua neutra contra enumeração.
    if (profile && authUserId) {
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
          if (!profile.is_active) {
            const { data: freshProfile } = await supabaseAdmin
              .from('profiles')
              .select('id, email, full_name, role, is_active, access_code_verified')
              .eq('id', profile.id)
              .maybeSingle();
            if (freshProfile) {
              profile = freshProfile;
            }
          }
        }
      } catch {
        // Falha temporária da checagem mantém o fluxo atual de conta inativa.
      }
    }

    if (!profile || !profile.is_active) {
      if (purpose === 'password_reset') {
        res.status(200).json({
          ok: true,
          emailSent: true,
          pushSent: 0,
          expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
          message: NEUTRAL_RESET_MESSAGE,
        });
        return;
      }
      res.status(403).json({
        ok: false,
        error: 'Conta inativa ou não autorizada.',
      });
      return;
    }

    // Política de entrega de código: consulta RPC oficial `get_client_code_delivery_policy`
    // com fallback seguro para `shouldUseGmailAccessCodeFallback`. Nunca bloqueia com 412
    // clientes em navegadores sem Web Push (como Safari iOS ou quando `browserSupportsPush === false`).
    const effectivePushSupported =
      typeof body.browserSupportsPush === 'boolean'
        ? body.browserSupportsPush
        : body.pushSupported;

    let gmailFallback =
      purpose === 'first_login' &&
      shouldUseGmailAccessCodeFallback({
        role: profile.role,
        pushSupported: effectivePushSupported,
        isIosBrowser: body.isIosBrowser,
        userAgent: requestUserAgent,
      });

    if (purpose === 'first_login' && profile.role === 'client') {
      try {
        const { data: policyData, error: policyErr } = await supabaseAdmin.rpc(
          'get_client_code_delivery_policy',
          {
            p_user_id: profile.id,
            p_device_fingerprint: deviceFingerprint || null,
            p_browser_supports_push:
              typeof effectivePushSupported === 'boolean'
                ? effectivePushSupported
                : !body.isIosBrowser,
          },
        );
        if (!policyErr && policyData && typeof policyData === 'object') {
          const policy = policyData as Record<string, unknown>;
          if (
            policy.allow_gmail_only === true ||
            policy.require_push === false ||
            policy.delivery_mode === 'gmail_only' ||
            policy.can_send_gmail_immediately === true
          ) {
            gmailFallback = true;
          }
        }
      } catch {
        // mantém decisão local segura de `shouldUseGmailAccessCodeFallback`
      }
    }

    const targetEmail = (profile.email ?? resolvedEmail).trim().toLowerCase();
    if (!EMAIL_PATTERN.test(targetEmail)) {
      if (purpose === 'password_reset') {
        res.status(200).json({
          ok: true,
          emailSent: true,
          pushSent: 0,
          expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
          message: NEUTRAL_RESET_MESSAGE,
        });
        return;
      }
      res.status(400).json({
        ok: false,
        error: 'Sua conta não possui um e-mail válido cadastrado.',
      });
      return;
    }

    // Se já confirmada no 1º login, evita disparo desnecessário
    if (purpose === 'first_login' && profile.access_code_verified === true) {
      res.status(200).json({
        ok: true,
        alreadyVerified: true,
        emailSent: false,
        pushSent: 0,
        expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
        maskedEmail: maskEmailAddress(targetEmail),
        message: 'Seu acesso já está confirmado.',
      });
      return;
    }

    // Trava de servidor: quando Push existe, o aparelho precisa ter inscrição
    // ativa. Dispositivos sem Web Push usam Gmail, mas ainda exigem Bearer + OTP.
    if (purpose === 'first_login' && !gmailFallback) {
      if (!deviceFingerprint) {
        res.status(412).json({
          ok: false,
          code: 'PUSH_NOT_ENABLED_ON_DEVICE',
          devicePushReady: false,
          error:
            'Ative as notificações do Robô Push PWA neste dispositivo antes de seguir para a confirmação do código.',
        });
        return;
      }

      const { data: pushReadyData, error: pushReadyError } =
        await supabaseAdmin.rpc('server_check_user_device_push_ready', {
          p_user_id: profile.id,
          p_device_fingerprint: deviceFingerprint,
        });

      if (pushReadyError) {
        console.error(
          '[auth/send-access-code] push readiness check error:',
          pushReadyError,
        );
        res.status(503).json({
          ok: false,
          code: 'push_check_failed',
          devicePushReady: false,
          error:
            'Não foi possível validar o Push deste aparelho agora. Tente novamente.',
        });
        return;
      }

      if (pushReadyData !== true) {
        res.status(412).json({
          ok: false,
          code: 'PUSH_NOT_ENABLED_ON_DEVICE',
          devicePushReady: false,
          error:
            'Ative as notificações do Robô Push PWA neste dispositivo antes de seguir para a confirmação do código.',
        });
        return;
      }
    }

    // Carrega nome do remetente e assinatura do Robô Gmail e Push PWA
    let senderName: string | null = null;
    let emailSignature: string | null = null;
    try {
      const { data: botCfg } = await supabaseAdmin
        .from('bot_automation_settings')
        .select('sender_name, email_signature')
        .limit(1)
        .maybeSingle();
      if (
        botCfg &&
        typeof botCfg.sender_name === 'string' &&
        botCfg.sender_name.trim()
      ) {
        senderName = botCfg.sender_name.trim();
      }
      if (
        botCfg &&
        typeof botCfg.email_signature === 'string' &&
        botCfg.email_signature.trim()
      ) {
        emailSignature = botCfg.email_signature.trim();
      }
    } catch {
      // usa valores padrão
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashClientAccessCode(profile.id, purpose, code);
    const expiresAt = new Date(Date.now() + ACCESS_CODE_TTL_MS).toISOString();

    // Expira códigos anteriores não verificados para este usuário e finalidade
    await supabaseAdmin
      .from('client_access_codes')
      .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq('user_id', profile.id)
      .eq('purpose', purpose)
      .is('verified_at', null);

    const { error: insertError } = await supabaseAdmin
      .from('client_access_codes')
      .insert({
        user_id: profile.id,
        purpose,
        code_hash: codeHash,
        attempts: 0,
        max_attempts: 5,
        expires_at: expiresAt,
      });

    if (insertError) {
      console.error('[auth/send-access-code] insert error:', insertError);
      res.status(500).json({
        ok: false,
        error: 'Não foi possível gerar o código de acesso no momento.',
      });
      return;
    }

    const botFlow: GmailPushBotFlow =
      purpose === 'password_reset' ? 'password_reset_code' : 'first_login_code';
    const subject =
      purpose === 'password_reset'
        ? `Código para redefinir sua senha: ${code}`
        : `Seu código de acesso: ${code}`;
    const bodyText =
      purpose === 'password_reset'
        ? 'Recebemos uma solicitação para redefinir a senha da sua conta.\nUse o código de 6 dígitos abaixo dentro de 1 hora. Se você não solicitou, ignore este e-mail com segurança.'
        : 'Use o código de 6 dígitos abaixo ou clique no botão dourado para confirmar e entrar automaticamente no seu portal.\nEste código expira em exatamente 1 hora — se expirar, basta entrar novamente com seu e-mail e senha para receber um novo código.';

    const actionPath =
      purpose === 'first_login'
        ? `/confirmar-acesso?code=${code}&auto=1`
        : '/#esqueci-senha';

    const baseUrl = getAppBaseUrl(
      req.headers?.host,
      req.headers?.['x-forwarded-proto'],
      req.headers?.origin,
    );
    const html = buildGmailPushBotEmailHtml({
      botFlow,
      recipientName: profile.full_name,
      subject,
      bodyText,
      actionUrl: actionPath,
      ctaLabel:
        purpose === 'first_login'
          ? 'Confirmar e Entrar Automaticamente'
          : 'Redefinir Minha Senha',
      baseUrl,
      highlightCode: code,
      signature: emailSignature,
    });

    // Dispara Push PWA (prioridade máxima, categoria access_codes) e Gmail SMTP em paralelo
    const [mailResult, pushRes] = await Promise.all([
      sendTransactionalEmail({
        to: targetEmail,
        subject,
        html,
        text: `${bodyText}\n\nCódigo: ${code}\nVálido por 1 hora.\nConfirmar automaticamente: ${baseUrl}${actionPath}`,
        senderName,
      }),
      !gmailFallback && isVapidConfigured()
        ? dispatchPushInternal(supabaseAdmin, {
            event_type: botFlow,
            category: 'access_codes',
            target_scope: 'client_user',
            recipient_user_id: profile.id,
            title:
              purpose === 'password_reset'
                ? `Código de redefinição: ${code}`
                : `Seu código de acesso: ${code}`,
            body:
              purpose === 'password_reset'
                ? `Use o código ${code} para redefinir sua senha (válido por 1 hora).`
                : 'Toque ou aguarde — estamos confirmando seu acesso automaticamente (válido por 1 hora).',
            url: actionPath,
            payload_type: 'access_code_otp',
            otp_code: code,
            target_user_id: profile.id,
          })
        : Promise.resolve({
            ok: true,
            configured: false,
            targeted: 0,
            sent: 0,
            failed: 0,
            removed: 0,
          }),
    ]);

    const pushSent = pushRes.sent ?? 0;

    await supabaseAdmin.from('gmail_push_bot_logs').insert({
      bot_flow: botFlow,
      channel: mailResult.ok ? 'gmail' : pushSent > 0 ? 'push' : 'bot_engine',
      target_scope: 'client_user',
      recipient_label: `${profile.full_name || 'Cliente'} (${maskEmailAddress(targetEmail)})`,
      status: mailResult.ok || pushSent > 0 ? 'sent' : 'failed',
      detail: mailResult.ok
        ? `Código OTP (1h) enviado por Gmail SMTP${pushSent > 0 ? ` e ${pushSent} Push PWA` : ''}.`
        : pushSent > 0
          ? `Código OTP (1h) entregue via ${pushSent} Push PWA (Gmail indisponível: ${mailResult.error ?? 'sem SMTP'}).`
          : mailResult.error ?? 'Falha no envio do código por Gmail SMTP e Push.',
    });

    const ipHash = hashClientIp(clientIp);
    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'client_access_code_sent',
      resource: 'client_access_codes',
      details: {
        purpose,
        ttl_seconds: ACCESS_CODE_TTL_SECONDS,
        email_sent: mailResult.ok,
        push_sent: pushSent,
      },
      ip_address: ipHash,
    });

    if (!mailResult.ok && pushSent === 0) {
      if (purpose === 'password_reset') {
        res.status(200).json({
          ok: true,
          emailSent: true,
          pushSent: 0,
          expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
          message: NEUTRAL_RESET_MESSAGE,
        });
        return;
      }
      res.status(503).json({
        ok: false,
        error:
          mailResult.error ??
          'Não foi possível entregar o código de acesso via Gmail ou Push no momento.',
      });
      return;
    }

    if (purpose === 'password_reset') {
      res.status(200).json({
        ok: true,
        emailSent: true,
        pushSent: 0,
        expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
        expiresAt,
        message: NEUTRAL_RESET_MESSAGE,
      });
      return;
    }

    res.status(200).json({
      ok: true,
      emailSent: mailResult.ok,
      pushSent,
      expiresInSeconds: ACCESS_CODE_TTL_SECONDS,
      expiresAt,
      maskedEmail: maskEmailAddress(targetEmail),
      message:
        mailResult.ok && pushSent > 0
          ? 'Código de 6 dígitos enviado por Push neste aplicativo e para o seu Gmail (válido por 1 hora).'
          : mailResult.ok
            ? 'Código de 6 dígitos enviado para o seu Gmail (válido por 1 hora).'
            : 'Código de 6 dígitos enviado por notificação Push no seu dispositivo (válido por 1 hora).',
    });
  } catch (err) {
    console.error('[auth/send-access-code] unexpected error:', err);
    res.status(500).json({
      ok: false,
      error: 'Erro interno ao enviar código de acesso.',
    });
  }
}
