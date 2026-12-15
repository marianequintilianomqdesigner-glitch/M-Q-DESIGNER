import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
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
    maxRequests: 12,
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
    }>(req) ?? {};

  const normalizedEmail = (body.email ?? '').trim().toLowerCase();
  const purpose: ClientAccessPurpose =
    body.purpose === 'password_reset' ? 'password_reset' : 'first_login';

  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    res.status(400).json({
      ok: false,
      error: 'Informe um endereço de e-mail válido.',
    });
    return;
  }

  const emailLimit = checkRateLimit({
    key: `client-access-code-email:${normalizedEmail}:${purpose}`,
    maxRequests: 5,
    windowMs: 10 * 60 * 1000,
  });
  if (!emailLimit.allowed) {
    res.status(429).json({
      ok: false,
      error: `Aguarde ${emailLimit.retryAfterSeconds}s antes de solicitar um novo código.`,
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de autenticação indisponível no momento.',
    });
    return;
  }

  try {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, email, full_name, role, is_active')
      .ilike('email', normalizedEmail)
      .maybeSingle();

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

    // Carrega nome do remetente e assinatura do Robô Gmail e Push PWA
    let senderName: string | null = null;
    let emailSignature: string | null = null;
    try {
      const { data: botCfg } = await supabaseAdmin
        .from('bot_automation_settings')
        .select('sender_name, email_signature')
        .limit(1)
        .maybeSingle();
      if (botCfg && typeof botCfg.sender_name === 'string' && botCfg.sender_name.trim()) {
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
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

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
        ? `Recebemos uma solicitação para redefinir a senha da sua conta.\nUse o código de 6 dígitos abaixo dentro de 10 minutos. Se você não solicitou, ignore este e-mail com segurança.`
        : `Use o código de 6 dígitos abaixo para confirmar seu acesso ao portal.\nEste código expira automaticamente em 10 minutos e é de uso exclusivo da sua conta.`;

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
      actionUrl: '/',
      baseUrl,
      highlightCode: code,
      signature: emailSignature,
    });

    const mailResult = await sendTransactionalEmail({
      to: normalizedEmail,
      subject,
      html,
      text: `${bodyText}\n\nCódigo: ${code}\nVálido por 10 minutos.`,
      senderName,
    });

    let pushSent = 0;
    if (isVapidConfigured()) {
      const pushRes = await dispatchPushInternal(supabaseAdmin, {
        event_type: botFlow,
        category: 'verifications',
        target_scope: 'client_user',
        recipient_user_id: profile.id,
        title:
          purpose === 'password_reset'
            ? 'Código de Redefinição de Senha'
            : 'Seu Código de Acesso',
        body: `Código de segurança: ${code} (válido por 10 minutos).`,
        url: '/',
      });
      pushSent = pushRes.sent;
    }

    await supabaseAdmin.from('gmail_push_bot_logs').insert({
      bot_flow: botFlow,
      channel: mailResult.ok ? 'gmail' : 'bot_engine',
      target_scope: 'client_user',
      recipient_label: `${profile.full_name || 'Cliente'} (${maskEmailAddress(normalizedEmail)})`,
      status: mailResult.ok || pushSent > 0 ? 'sent' : 'failed',
      detail: mailResult.ok
        ? `Código OTP enviado por Gmail SMTP${pushSent > 0 ? ` e ${pushSent} Push PWA` : ''}.`
        : mailResult.error ?? 'Falha no envio do código por Gmail SMTP.',
    });

    const ipHash = hashClientIp(clientIp);
    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'client_access_code_sent',
      resource: 'client_access_codes',
      details: {
        purpose,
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
          'Não foi possível entregar o código de acesso via Gmail SMTP no momento.',
      });
      return;
    }

    res.status(200).json({
      ok: true,
      emailSent: mailResult.ok,
      pushSent,
      expiresInSeconds: 600,
      message: mailResult.ok
        ? 'Código de 6 dígitos enviado para o seu e-mail cadastrado.'
        : 'Código de 6 dígitos enviado por notificação Push no seu dispositivo.',
    });
  } catch (err) {
    console.error('[auth/send-access-code] unexpected error:', err);
    res.status(500).json({
      ok: false,
      error: 'Erro interno ao enviar código de acesso.',
    });
  }
}
