import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getAdminPortalSlug } from '../../server/lib/adminAuth.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { dispatchPushInternal } from '../push/dispatch.ts';
import {
  brPhoneCanonicalKey,
  buildClientOtpTriggerMessage,
  DEFAULT_OFFICIAL_WHATSAPP_LINK,
  DEFAULT_STUDIO_PHONE_WA,
} from '../utils/whatsappBotEngine.ts';
import {
  encryptCode,
  generateSixDigitCode,
  hashCode,
} from '../utils/whatsappOtpCrypto.ts';

const COOLDOWN_SECONDS = 60;
const DEFAULT_EXPIRY_MINUTES = 15;

interface RequestPasswordResetBody {
  readonly identifier?: unknown;
}

function maskPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return '(**) *****-****';
  return `(**) *****-${digits.slice(-4)}`;
}

function normalizeStudioPhone(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return DEFAULT_STUDIO_PHONE_WA;
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return digits;
  }
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

/**
 * POST /api/whatsapp-auth/request-password-reset
 *
 * Permite à cliente recuperar a senha usando o WhatsApp Business gratuito:
 * - Localiza conta ativa (`role = 'client'`) por e-mail ou telefone/WhatsApp.
 * - Salva OTP de 6 dígitos (`purpose = 'password_reset'`) criptografado (AES-256-GCM).
 * - Retorna `requestToken` (#COD-XXXX), `officialLink`, `linkStrategy` e `clientTriggerMessage`.
 * - NUNCA retorna o código de 6 dígitos no JSON!
 */
export default async function handler(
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
    res.status(403).json({ ok: false, error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de recuperação indisponível no servidor.',
    });
    return;
  }

  const body = readJsonBody<RequestPasswordResetBody>(req);
  const identifier =
    typeof body.identifier === 'string' ? body.identifier.trim() : '';

  if (identifier.length < 4 || identifier.length > 160) {
    res.status(400).json({
      ok: false,
      error: 'Informe seu e-mail ou número de WhatsApp cadastrado.',
    });
    return;
  }

  const { data: settingsRaw } = await supabaseAdmin
    .from('business_settings')
    .select(
      'phone_whatsapp, whatsapp_official_link, whatsapp_link_strategy, whatsapp_bot_enabled, whatsapp_bot_mode, allow_whatsapp_password_reset, whatsapp_otp_expiry_minutes',
    )
    .limit(1)
    .maybeSingle();

  const settingsRow = (settingsRaw ?? {}) as Record<string, unknown>;
  if (settingsRow.allow_whatsapp_password_reset === false) {
    res.status(403).json({
      ok: false,
      error:
        'A recuperação de senha pelo WhatsApp está temporariamente desativada. Use a opção por e-mail.',
    });
    return;
  }

  const botEnabled = settingsRow.whatsapp_bot_enabled !== false;
  const botMode =
    settingsRow.whatsapp_bot_mode === 'universal_bridge' ||
    settingsRow.whatsapp_bot_mode === 'manual_assisted'
      ? settingsRow.whatsapp_bot_mode
      : 'meta_cloud_free_window';
  const linkStrategy =
    settingsRow.whatsapp_link_strategy === 'phone_prefill'
      ? 'phone_prefill'
      : 'official_link_copy';
  const officialLink =
    typeof settingsRow.whatsapp_official_link === 'string' &&
    settingsRow.whatsapp_official_link.trim().startsWith('https://')
      ? settingsRow.whatsapp_official_link.trim()
      : DEFAULT_OFFICIAL_WHATSAPP_LINK;
  const studioWhatsapp = normalizeStudioPhone(
    typeof settingsRow.phone_whatsapp === 'string'
      ? settingsRow.phone_whatsapp
      : null,
  );
  const rawExpiry = Number(settingsRow.whatsapp_otp_expiry_minutes);
  const expiryMinutes =
    Number.isFinite(rawExpiry) && rawExpiry >= 5 && rawExpiry <= 60
      ? Math.round(rawExpiry)
      : DEFAULT_EXPIRY_MINUTES;

  // Localiza perfil ativo da cliente por e-mail ou chave canônica do WhatsApp
  const isEmail = identifier.includes('@');
  let matchedProfile: Record<string, unknown> | null = null;

  if (isEmail) {
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, email, phone, role, is_active, account_status')
      .ilike('email', identifier.toLowerCase())
      .eq('role', 'client')
      .limit(1)
      .maybeSingle();
    matchedProfile = (data as Record<string, unknown> | null) ?? null;
  } else {
    const targetCanonical = brPhoneCanonicalKey(identifier);
    if (targetCanonical.length < 12) {
      res.status(400).json({
        ok: false,
        error: 'Informe um número de WhatsApp válido com DDD ou seu e-mail.',
      });
      return;
    }

    const last4 = targetCanonical.slice(-4);
    const { data: candidates } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, email, phone, role, is_active, account_status')
      .eq('role', 'client')
      .ilike('phone', `%${last4}%`)
      .limit(50);

    for (const row of candidates ?? []) {
      const rec = row as Record<string, unknown>;
      if (brPhoneCanonicalKey(String(rec.phone ?? '')) === targetCanonical) {
        matchedProfile = rec;
        break;
      }
    }
  }

  if (!matchedProfile) {
    res.status(404).json({
      ok: false,
      error:
        'Não encontramos uma conta de cliente ativa com esse e-mail ou WhatsApp.',
    });
    return;
  }

  if (
    matchedProfile.is_active === false ||
    String(matchedProfile.account_status ?? 'active') !== 'active'
  ) {
    res.status(403).json({
      ok: false,
      error:
        'Esta conta está temporariamente indisponível para recuperação automática. Fale com o estúdio.',
    });
    return;
  }

  const userId = String(matchedProfile.id);
  const clientName = String(matchedProfile.full_name ?? 'Cliente').trim() || 'Cliente';
  const clientPhoneRaw = String(matchedProfile.phone ?? '').trim();
  const normalizedClientPhone = brPhoneCanonicalKey(clientPhoneRaw);

  if (normalizedClientPhone.length < 12) {
    res.status(400).json({
      ok: false,
      error:
        'Sua conta não possui um WhatsApp válido cadastrado. Use a recuperação por e-mail.',
    });
    return;
  }

  // Cooldown anti-spam de 60 segundos
  const { data: latestRow } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select('id, created_at')
    .eq('user_id', userId)
    .eq('purpose', 'password_reset')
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
        error: `Aguarde ${remaining}s para solicitar um novo código de redefinição.`,
        cooldownSecondsRemaining: remaining,
      });
      return;
    }
  }

  // Revoga códigos anteriores de redefinição de senha deste usuário
  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'revoked',
      encrypted_code: null,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .eq('purpose', 'password_reset')
    .in('status', ['pending', 'sent_to_whatsapp']);

  const plainCode = generateSixDigitCode();
  const codeHash = hashCode(plainCode);
  let encryptedCode: string;

  try {
    encryptedCode = encryptCode(plainCode);
  } catch {
    res.status(500).json({
      ok: false,
      error: 'Falha ao proteger o código de redefinição no servidor.',
    });
    return;
  }

  const expiresAt = new Date(Date.now() + expiryMinutes * 60_000).toISOString();

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .insert({
      user_id: userId,
      phone: normalizedClientPhone,
      purpose: 'password_reset',
      code_hash: codeHash,
      encrypted_code: encryptedCode,
      dispatch_mode: 'free_assisted',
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
      error: 'Não foi possível gerar o código de redefinição agora.',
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
    purpose: 'password_reset',
    requestToken,
  });
  const whatsappRequestUrl = `https://wa.me/${studioWhatsapp}?text=${encodeURIComponent(clientTriggerMessage)}`;

  if (!botEnabled || botMode === 'manual_assisted') {
    const adminActionUrl = `/${getAdminPortalSlug()}/clientes?aba=verificacoes`;
    const notifTitle = 'Redefinição de senha via WhatsApp';
    const notifMessage = `${clientName} solicitou código para redefinir a senha (#${requestToken}).`;

    await dispatchPushInternal(supabaseAdmin, {
      event_type: 'whatsapp_verification_requested',
      category: 'verifications',
      recipient_role: 'admin',
      notification_event_id: null,
      title: notifTitle,
      body: notifMessage,
      url: adminActionUrl,
    }).catch(() => null);
  }

  res.status(200).json({
    ok: true,
    verificationId,
    requestToken,
    officialLink,
    linkStrategy,
    botEnabled,
    botMode,
    clientTriggerMessage,
    whatsappRequestUrl,
    maskedPhone: maskPhone(normalizedClientPhone),
    expiresAt,
    expiryMinutes,
    cooldownSeconds: COOLDOWN_SECONDS,
  });
}
