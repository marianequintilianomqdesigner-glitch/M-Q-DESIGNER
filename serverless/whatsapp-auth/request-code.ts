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
  encryptCode,
  generateSixDigitCode,
  hashCode,
} from '../utils/whatsappOtpCrypto.ts';

type DispatchMode = 'free_assisted' | 'selfhosted_webhook' | 'meta_cloud_api';

const COOLDOWN_SECONDS = 60;
const DEFAULT_EXPIRY_MINUTES = 15;
const DEFAULT_STUDIO_WHATSAPP = '5569993626777';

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
 * Gera um código OTP numérico de 6 dígitos seguro para verificação de WhatsApp
 * no primeiro login da cliente e executa o disparo híbrido conforme
 * `business_settings.whatsapp_otp_dispatch_mode`.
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

  // Lê configurações globais de business_settings
  const { data: settingsRaw } = await supabaseAdmin
    .from('business_settings')
    .select(
      'studio_name, phone_whatsapp, require_whatsapp_first_login, whatsapp_otp_dispatch_mode, whatsapp_otp_expiry_minutes',
    )
    .limit(1)
    .maybeSingle();

  const settingsRow = (settingsRaw ?? {}) as Record<string, unknown>;
  const dispatchMode = normalizeDispatchMode(settingsRow.whatsapp_otp_dispatch_mode);
  const rawExpiry = Number(settingsRow.whatsapp_otp_expiry_minutes);
  const expiryMinutes =
    Number.isFinite(rawExpiry) && rawExpiry >= 5 && rawExpiry <= 60
      ? Math.round(rawExpiry)
      : DEFAULT_EXPIRY_MINUTES;
  const studioWhatsapp =
    normalizeBrazilWhatsapp(String(settingsRow.phone_whatsapp ?? '')) ||
    DEFAULT_STUDIO_WHATSAPP;

  // Revoga códigos pendentes anteriores do mesmo usuário
  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'revoked',
      encrypted_code: null,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .in('status', ['pending', 'sent_to_whatsapp']);

  // Gera código seguro de 6 dígitos (nunca retornado ao cliente!)
  const plainCode = generateSixDigitCode();
  const codeHash = hashCode(plainCode);
  let encryptedCode: string | null = null;

  if (dispatchMode === 'free_assisted') {
    try {
      encryptedCode = encryptCode(plainCode);
    } catch {
      res.status(500).json({
        ok: false,
        error: 'Falha ao proteger o código de verificação no servidor.',
      });
      return;
    }
  }

  const expiresAt = new Date(Date.now() + expiryMinutes * 60_000).toISOString();
  const clientName =
    String(profileRow.full_name ?? '').trim() || 'Cliente';

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .insert({
      user_id: userId,
      phone: normalizedClientPhone,
      code_hash: codeHash,
      encrypted_code: encryptedCode,
      dispatch_mode: dispatchMode,
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
      expires_at: expiresAt,
    })
    .select('id, expires_at')
    .single();

  if (insertErr || !inserted?.id) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível registrar a solicitação de código no momento.',
    });
    return;
  }

  const verificationId = String(inserted.id);
  const adminActionUrl = `/${getAdminPortalSlug()}/clientes?aba=verificacoes`;
  const formattedClientPhone = formatPhoneDisplay(normalizedClientPhone);

  // MODO 1: free_assisted (100% gratuito via App WhatsApp Business + Push real para Admin)
  if (dispatchMode === 'free_assisted') {
    // Reutiliza a notificação criada pelo trigger do banco (atualizando action_url oficial)
    // ou insere caso não exista, evitando duplicidade.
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
    const notifMessage = `${clientName} (${formattedClientPhone}) solicitou o código de 6 dígitos para liberar o primeiro acesso.`;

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
            client_id: userId,
            client_name: clientName,
            phone: normalizedClientPhone,
            expires_at: expiresAt,
            expiry_minutes: expiryMinutes,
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
            client_id: userId,
            client_name: clientName,
            phone: normalizedClientPhone,
            expires_at: expiresAt,
            expiry_minutes: expiryMinutes,
          },
        })
        .select('id')
        .maybeSingle();
      if (createdNotif?.id) {
        notificationId = String(createdNotif.id);
      }
    }

    // Dispara Web Push real para todos os dispositivos ativos dos administradores
    await dispatchPushInternal(supabaseAdmin, {
      event_type: 'whatsapp_verification_requested',
      category: 'verifications',
      recipient_role: 'admin',
      notification_event_id: notificationId,
      title: notifTitle,
      body: notifMessage,
      url: adminActionUrl,
    }).catch(() => null);

    const requestText = [
      `Olá, Mariane! ✨`,
      `Acabei de me cadastrar no portal Mariane Quintiliano — Nail Designer e solicitei meu código de confirmação de primeiro acesso.`,
      `Nome: ${clientName}`,
      `WhatsApp: ${formattedClientPhone}`,
      `Pode me enviar o código de 6 dígitos por aqui?`,
    ].join('\n');

    const whatsappRequestUrl = `https://wa.me/${studioWhatsapp}?text=${encodeURIComponent(requestText)}`;

    res.status(200).json({
      ok: true,
      mode: 'free_assisted',
      verificationId,
      expiresAt,
      expiryMinutes,
      cooldownSeconds: COOLDOWN_SECONDS,
      whatsappRequestUrl,
    });
    return;
  }

  // MODO 2: selfhosted_webhook (Evolution API / Baileys / Webhook próprio gratuito)
  if (dispatchMode === 'selfhosted_webhook') {
    const rawWebhookUrl = cleanEnv(process.env.WHATSAPP_WEBHOOK_URL);
    const webhookToken = cleanEnv(process.env.WHATSAPP_WEBHOOK_TOKEN);
    const parsedUrl = parseSafeExternalWebhookUrl(rawWebhookUrl);

    if (!parsedUrl) {
      await supabaseAdmin
        .from('client_whatsapp_verifications')
        .update({ status: 'revoked', updated_at: new Date().toISOString() })
        .eq('id', verificationId);
      res.status(503).json({
        ok: false,
        error:
          'O envio automático via Webhook ainda não está configurado no servidor. Avise o estúdio.',
      });
      return;
    }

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

      if (!response.ok) {
        throw new Error(`Webhook respondeu com status ${response.status}`);
      }
    } catch {
      await supabaseAdmin
        .from('client_whatsapp_verifications')
        .update({ status: 'revoked', updated_at: new Date().toISOString() })
        .eq('id', verificationId);
      res.status(502).json({
        ok: false,
        error:
          'Não foi possível enviar o código automaticamente pelo WhatsApp agora. Tente novamente em instantes.',
      });
      return;
    }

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
      expiresAt,
      expiryMinutes,
      cooldownSeconds: COOLDOWN_SECONDS,
    });
    return;
  }

  // MODO 3: meta_cloud_api (Opcional futuro via Graph API oficial)
  const cloudToken = cleanEnv(process.env.WHATSAPP_CLOUD_API_TOKEN);
  const phoneNumberId = cleanEnv(
    process.env.WHATSAPP_PHONE_NUMBER_ID ??
      process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID,
  );
  const templateName =
    cleanEnv(process.env.WHATSAPP_OTP_TEMPLATE_NAME) || 'mq_whatsapp_auth_code';

  if (!cloudToken || !phoneNumberId) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({ status: 'revoked', updated_at: new Date().toISOString() })
      .eq('id', verificationId);
    res.status(503).json({
      ok: false,
      error:
        'As credenciais da WhatsApp Cloud API não estão configuradas no servidor.',
    });
    return;
  }

  try {
    const graphRes = await fetch(
      `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cloudToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: normalizedClientPhone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'pt_BR' },
            components: [
              {
                type: 'body',
                parameters: [{ type: 'text', text: plainCode }],
              },
              {
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [{ type: 'text', text: plainCode }],
              },
            ],
          },
        }),
      },
    );

    if (!graphRes.ok) {
      throw new Error(`Meta Graph API respondeu ${graphRes.status}`);
    }
  } catch {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({ status: 'revoked', updated_at: new Date().toISOString() })
      .eq('id', verificationId);
    res.status(502).json({
      ok: false,
      error:
        'Não foi possível enviar o código pela WhatsApp Cloud API. Tente novamente em instantes.',
    });
    return;
  }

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
    mode: 'meta_cloud_api',
    autoSent: true,
    verificationId,
    expiresAt,
    expiryMinutes,
    cooldownSeconds: COOLDOWN_SECONDS,
  });
}
