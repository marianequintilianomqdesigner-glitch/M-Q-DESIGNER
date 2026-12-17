import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  extractBearerToken,
  extractRequestIp,
  getAppBaseUrl,
  hashClientIp,
} from '../../server/lib/adminAuth.ts';
import { sendTransactionalEmail } from '../../server/lib/mailer.ts';
import { checkRateLimit } from '../../server/lib/rateLimit.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  buildGmailPushBotEmailHtml,
  maskEmailAddress,
  type GmailPushBotFlow,
} from '../bot/gmailPushEmailTemplate.ts';
import { dispatchPushInternal, isVapidConfigured } from '../push/dispatch.ts';

type ClientAccessPurpose = 'first_login' | 'password_reset';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ACCESS_CODE_TTL_MS = 60 * 60 * 1000; // Exatamente 1 hora
export const ACCESS_CODE_TTL_SECONDS = 3600;

function resolveAccessCodeSecret(): string {
  const secret =
    process.env.WHATSAPP_OTP_ENCRYPTION_SECRET?.trim() ||
    process.env.ADMIN_ACCESS_TOKEN_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    '';
  return secret;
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

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ ok: false, error: 'Origem não autorizada.' });
    return;
  }

  const clientIp = extractRequestIp(req.headers ?? {});
  const ipLimit = checkRateLimit({
    key: `client-access-code-ip:${clientIp}`,
    maxRequests: 15,
    windowMs: 10 * 60 * 1000,
  });
  if (!ipLimit.allowed) {
    res.status(429).json({
      ok: false,
      error: `Muitas tentativas de envio de código. Aguarde ${ipLimit.retryAfterSeconds}s.`,
    });
    return;
  }

  const body =
    readJsonBody<{
      email?: string;
      purpose?: string;
      deviceFingerprint?: string;
      device_fingerprint?: string;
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

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de autenticação indisponível no momento.',
    });
    return;
  }

  try {
    // 1. Tenta resolver o usuário diretamente pelo Bearer Token (mais rápido e seguro no 1º login)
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

    if (!authUserId && !EMAIL_PATTERN.test(resolvedEmail)) {
      res.status(400).json({
        ok: false,
        error: 'Informe um endereço de e-mail válido.',
      });
      return;
    }

    const rateKey = authUserId ?? resolvedEmail;
    const accountLimit = checkRateLimit({
      key: `client-access-code-acct:${rateKey}:${purpose}`,
      maxRequests: 6,
      windowMs: 10 * 60 * 1000,
    });
    if (!accountLimit.allowed) {
      res.status(429).json({
        ok: false,
        error: `Aguarde ${accountLimit.retryAfterSeconds}s antes de solicitar um novo código.`,
      });
      return;
    }

    const profileQuery = supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, role, is_active, access_code_verified');

    const { data: profile, error: profileError } = authUserId
      ? await profileQuery.eq('id', authUserId).maybeSingle()
      : await profileQuery.ilike('email', resolvedEmail).maybeSingle();

    if (profileError) {
      res.status(500).json({
        ok: false,
        error: 'Erro ao localizar a conta solicitada.',
      });
      return;
    }

    if (!profile || !profile.is_active) {
      res.status(404).json({
        ok: false,
        error: 'Não encontramos uma conta ativa com este e-mail.',
      });
      return;
    }

    const targetEmail = (profile.email ?? resolvedEmail).trim().toLowerCase();
    if (!EMAIL_PATTERN.test(targetEmail)) {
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

    // Trava de servidor: o código de 1º login só é emitido quando este aparelho
    // já tem inscrição Push ativa gravada em push_subscriptions (HTTP 412 caso contrário).
    if (purpose === 'first_login') {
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
      isVapidConfigured()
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
      res.status(503).json({
        ok: false,
        error:
          mailResult.error ??
          'Não foi possível entregar o código de acesso via Gmail ou Push no momento.',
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
