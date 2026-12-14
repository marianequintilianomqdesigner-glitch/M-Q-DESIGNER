import {
  extractBearerToken,
  getAdminPortalSlug,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { dispatchPushInternal } from '../push/dispatch.ts';
import {
  buildClientOtpTriggerMessage,
  DEFAULT_OFFICIAL_WHATSAPP_LINK,
  DEFAULT_STUDIO_PHONE_WA,
} from '../utils/whatsappBotEngine.ts';
import {
  encryptCode,
  generateSixDigitCode,
  hashCode,
} from '../utils/whatsappOtpCrypto.ts';

type DispatchMode = 'free_assisted' | 'selfhosted_webhook' | 'meta_cloud_api';
type BotMode = 'meta_cloud_free_window' | 'universal_bridge' | 'manual_assisted';
type LinkStrategy = 'official_link_copy' | 'phone_prefill';

const COOLDOWN_SECONDS = 60;
const DEFAULT_EXPIRY_MINUTES = 15;

function digitsOnly(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

function normalizeBrazilWhatsapp(value: string | null | undefined): string {
  const digits = digitsOnly(value);
  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return digits;
  }
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

function formatPhoneDisplay(raw: string): string {
  const digits = digitsOnly(raw);
  const local =
    digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return raw;
}

function normalizeDispatchMode(raw: unknown): DispatchMode {
  if (raw === 'selfhosted_webhook' || raw === 'meta_cloud_api') {
    return raw;
  }
  return 'free_assisted';
}

function normalizeBotMode(raw: unknown): BotMode {
  if (
    raw === 'meta_cloud_free_window' ||
    raw === 'universal_bridge' ||
    raw === 'manual_assisted'
  ) {
    return raw;
  }
  return 'meta_cloud_free_window';
}

function normalizeLinkStrategy(raw: unknown): LinkStrategy {
  return raw === 'phone_prefill' ? 'phone_prefill' : 'official_link_copy';
}

function cleanEnv(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function parseSafeExternalWebhookUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('169.254.')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Serverless Function: POST /api/whatsapp-auth/request-code
 *
 * Gera um código OTP numérico de 6 dígitos seguro (`purpose = 'first_login'`),
 * sempre salva `encrypted_code` criptografado com AES-256-GCM para o Robô de
 * Resposta Automática (ou envio assistido em 1 toque pelo Admin) e retorna
 * o `requestToken` (#COD-XXXX) + link oficial do WhatsApp Business do estúdio.
 *
 * SEGURANÇA:
 * - Valida Bearer Token no Supabase Auth e confirma role = 'client' e account_status = 'active'.
 * - Aplica cooldown anti-spam de 60 segundos.
 * - NUNCA retorna o código de 6 dígitos na resposta ao cliente.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de autenticação indisponível no servidor.',
    });
    return;
  }

  const authHeader = req.headers?.authorization;
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const bearer = extractBearerToken(rawHeader);
  if (!bearer) {
    res.status(401).json({
      ok: false,
      error: 'Sessão expirada. Faça login novamente para solicitar o código.',
    });
    return;
  }

  const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(bearer);
  if (userErr || !userData?.user?.id) {
    res.status(401).json({
      ok: false,
      error: 'Token de autenticação inválido ou expirado.',
    });
    return;
  }

  const userId = userData.user.id;
  const { data: profile, error: profileErr } = await supabaseAdmin
    .from('profiles')
    .select(
      'id, full_name, email, phone, role, is_active, account_status, whatsapp_verified',
    )
    .eq('id', userId)
    .maybeSingle();

  if (profileErr || !profile) {
    res.status(404).json({
      ok: false,
      error: 'Perfil da cliente não encontrado.',
    });
    return;
  }

  const profileRow = profile as Record<string, unknown>;
  if (profileRow.role !== 'client') {
    res.status(403).json({
      ok: false,
      error: 'Esta verificação aplica-se apenas a contas de clientes.',
    });
    return;
  }

  const accountStatus = String(profileRow.account_status ?? 'active');
  if (profileRow.is_active === false || accountStatus !== 'active') {
    res.status(403).json({
      ok: false,
      error: 'Sua conta não está ativa para solicitar códigos de verificação.',
    });
    return;
  }

  if (profileRow.whatsapp_verified === true) {
    res.status(200).json({
      ok: true,
      alreadyVerified: true,
    });
    return;
  }

  const clientPhoneRaw = String(profileRow.phone ?? '').trim();
  const normalizedClientPhone = normalizeBrazilWhatsapp(clientPhoneRaw);
  if (normalizedClientPhone.length < 12) {
    res.status(400).json({
      ok: false,
      error:
        'Cadastre um número de WhatsApp válido com DDD antes de solicitar o código.',
    });
    return;
  }

  // Cooldown anti-spam de 60 segundos baseado no último registro em client_whatsapp_verifications
  const { data: latestRow } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select('id, created_at')
    .eq('user_id', userId)
    .eq('purpose', 'first_login')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestRow && typeof latestRow.created_at === 'string') {
    const elapsedSec = Math.floor(
      (Date.now() - new Date(latestRow.created_at).getTime()) / 1000,
    );
    if (elapsedSec >= 0 && elapsedSec < COOLDOWN_SECONDS) {
      const remaining = COOLDOWN_SECONDS - elapsedSec;
      res.status(429).json({
        ok: false,
        error: `Aguarde ${remaining}s para solicitar um novo código no WhatsApp.`,
        cooldownSecondsRemaining: remaining,
      });
      return;
    }
  }

  // Lê configurações globais de business_settings (incluindo parâmetros do Robô gratuito)
  const { data: settingsRaw } = await supabaseAdmin
    .from('business_settings')
    .select(
      'studio_name, phone_whatsapp, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_enabled, whatsapp_bot_mode, require_whatsapp_first_login, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes',
    )
    .limit(1)
    .maybeSingle();

  const settingsRow = (settingsRaw ?? {}) as Record<string, unknown>;
  const dispatchMode = normalizeDispatchMode(settingsRow.whatsapp_otp_dispatch_mode);
  const botMode = normalizeBotMode(settingsRow.whatsapp_bot_mode);
  const botEnabled = settingsRow.whatsapp_bot_enabled !== false;
  const linkStrategy = normalizeLinkStrategy(settingsRow.whatsapp_link_strategy);
  const officialLink =
    typeof settingsRow.whatsapp_official_link === 'string' &&
    settingsRow.whatsapp_official_link.trim().startsWith('https://')
      ? settingsRow.whatsapp_official_link.trim()
      : DEFAULT_OFFICIAL_WHATSAPP_LINK;

  const rawExpiry = Number(settingsRow.whatsapp_otp_expiry_minutes);
  const expiryMinutes =
    Number.isFinite(rawExpiry) && rawExpiry >= 5 && rawExpiry <= 60
      ? Math.round(rawExpiry)
      : DEFAULT_EXPIRY_MINUTES;
  const studioWhatsapp =
    normalizeBrazilWhatsapp(String(settingsRow.phone_whatsapp ?? '')) ||
    DEFAULT_STUDIO_PHONE_WA;

  // Revoga códigos pendentes anteriores de primeiro login do mesmo usuário
  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'revoked',
      encrypted_code: null,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .eq('purpose', 'first_login')
    .in('status', ['pending', 'sent_to_whatsapp']);

  // Gera código seguro de 6 dígitos e SEMPRE criptografa com AES-256-GCM
  // para resposta automática pelo Robô ou fallback assistido pelo Admin.
  const plainCode = generateSixDigitCode();
  const codeHash = hashCode(plainCode);
  let encryptedCode: string;

  try {
    encryptedCode = encryptCode(plainCode);
  } catch {
    res.status(500).json({
      ok: false,
      error: 'Falha ao proteger o código de verificação no servidor.',
    });
    return;
  }

  const expiresAt = new Date(Date.now() + expiryMinutes * 60_000).toISOString();
  const clientName =
    String(profileRow.full_name ?? '').trim() || 'Cliente';

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .insert({
      user_id: userId,
      phone: normalizedClientPhone,
      purpose: 'first_login',
      code_hash: codeHash,
      encrypted_code: encryptedCode,
      dispatch_mode: dispatchMode,
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
      expires_at: expiresAt,
    })
    .select('id, expires_at, request_token')
    .single();

  if (insertErr || !inserted?.id) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível registrar a solicitação de código no momento.',
    });
    return;
  }

  const insertedRow = inserted as Record<string, unknown>;
  const verificationId = String(insertedRow.id);
  const requestToken =
    typeof insertedRow.request_token === 'string' && insertedRow.request_token.trim()
      ? insertedRow.request_token.trim()
      : `COD-${verificationId.slice(0, 4).toUpperCase()}`;

  const clientTriggerMessage = buildClientOtpTriggerMessage({
    purpose: 'first_login',
    requestToken,
  });

  const whatsappRequestUrl = `https://wa.me/${studioWhatsapp}?text=${encodeURIComponent(clientTriggerMessage)}`;
  const adminActionUrl = `/${getAdminPortalSlug()}/clientes?aba=verificacoes`;
  const formattedClientPhone = formatPhoneDisplay(normalizedClientPhone);

  // Webhook legado selfhosted_webhook (somente se explicitamente ativo E robô desativado)
  if (dispatchMode === 'selfhosted_webhook' && !botEnabled) {
    const rawWebhookUrl = cleanEnv(process.env.WHATSAPP_WEBHOOK_URL);
    const webhookToken = cleanEnv(process.env.WHATSAPP_WEBHOOK_TOKEN);
    const parsedUrl = parseSafeExternalWebhookUrl(rawWebhookUrl);

    if (parsedUrl) {
      const message = [
        `Olá, ${clientName}! ✨`,
        `Segue o seu código de confirmação do WhatsApp para liberar o seu primeiro acesso no portal Mariane Quintiliano — Nail Designer:`,
        `🔐 Código: ${plainCode}`,
        `Digite este código na tela do aplicativo/site (válido por ${expiryMinutes} minutos). Seja muito bem-vinda! 💅`,
      ].join('\n');

      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (webhookToken) {
          headers.Authorization = `Bearer ${webhookToken}`;
        }

        const response = await fetch(parsedUrl.toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            phone: normalizedClientPhone,
            code: plainCode,
            message,
          }),
        });

        if (response.ok) {
          const sentAt = new Date().toISOString();
          await supabaseAdmin
            .from('client_whatsapp_verifications')
            .update({
              status: 'sent_to_whatsapp',
              sent_at: sentAt,
              updated_at: sentAt,
            })
            .eq('id', verificationId);

          res.status(200).json({
            ok: true,
            mode: 'selfhosted_webhook',
            autoSent: true,
            verificationId,
            requestToken,
            officialLink,
            linkStrategy,
            botEnabled,
            botMode,
            clientTriggerMessage,
            whatsappRequestUrl,
            expiresAt,
            expiryMinutes,
            cooldownSeconds: COOLDOWN_SECONDS,
          });
          return;
        }
      } catch {
        // Fallback gracioso para atendimento via WhatsApp Business / Admin
      }
    }
  }

  // Notificação + Push para Admin (sempre disponível como fallback em 1 toque,
  // e principal quando botMode === 'manual_assisted' ou !botEnabled).
  let notificationId: string | null = null;
  const { data: existingNotif } = await supabaseAdmin
    .from('notification_events')
    .select('id')
    .eq('related_entity_type', 'whatsapp_verification')
    .eq('related_entity_id', verificationId)
    .eq('event_type', 'whatsapp_verification_requested')
    .limit(1)
    .maybeSingle();

  const notifTitle = 'Verificação de WhatsApp solicitada';
  const notifMessage = `${clientName} (${formattedClientPhone}) solicitou o código de 6 dígitos (#${requestToken}) para liberar o primeiro acesso.`;

  if (existingNotif?.id) {
    notificationId = String(existingNotif.id);
    await supabaseAdmin
      .from('notification_events')
      .update({
        category: 'verifications',
        title: notifTitle,
        message: notifMessage,
        action_url: adminActionUrl,
        metadata: {
          verification_id: verificationId,
          request_token: requestToken,
          client_id: userId,
          client_name: clientName,
          phone: normalizedClientPhone,
          expires_at: expiresAt,
          expiry_minutes: expiryMinutes,
          bot_enabled: botEnabled,
          bot_mode: botMode,
        },
      })
      .eq('id', notificationId);
  } else {
    const { data: createdNotif } = await supabaseAdmin
      .from('notification_events')
      .insert({
        recipient_role: 'admin',
        event_type: 'whatsapp_verification_requested',
        category: 'verifications',
        title: notifTitle,
        message: notifMessage,
        related_entity_type: 'whatsapp_verification',
        related_entity_id: verificationId,
        action_url: adminActionUrl,
        metadata: {
          verification_id: verificationId,
          request_token: requestToken,
          client_id: userId,
          client_name: clientName,
          phone: normalizedClientPhone,
          expires_at: expiresAt,
          expiry_minutes: expiryMinutes,
          bot_enabled: botEnabled,
          bot_mode: botMode,
        },
      })
      .select('id')
      .maybeSingle();
    if (createdNotif?.id) {
      notificationId = String(createdNotif.id);
    }
  }

  if (!botEnabled || botMode === 'manual_assisted') {
    await dispatchPushInternal(supabaseAdmin, {
      event_type: 'whatsapp_verification_requested',
      category: 'verifications',
      recipient_role: 'admin',
      notification_event_id: notificationId,
      title: notifTitle,
      body: notifMessage,
      url: adminActionUrl,
    }).catch(() => null);
  }

  res.status(200).json({
    ok: true,
    mode: botEnabled && botMode !== 'manual_assisted' ? botMode : 'free_assisted',
    verificationId,
    requestToken,
    officialLink,
    linkStrategy,
    botEnabled,
    botMode,
    clientTriggerMessage,
    whatsappRequestUrl,
    expiresAt,
    expiryMinutes,
    cooldownSeconds: COOLDOWN_SECONDS,
  });
}
