import { supabase } from '../lib/supabase';
import { resolveActiveBearerToken } from '../utils/adminAuthHeaders';
import { openExternalMessengerLink } from '../utils/whatsapp';

export const DEFAULT_OFFICIAL_WHATSAPP_LINK =
  'https://wa.me/message/HAYNZGWGHWPUM1';
export const DEFAULT_STUDIO_WHATSAPP_PHONE = '5569993626777';

export type WhatsappBotMode =
  | 'meta_cloud_free_window'
  | 'universal_bridge'
  | 'manual_assisted';

export type WhatsappLinkStrategy = 'official_link_copy' | 'phone_prefill';

export type WhatsappBotOutboxEventType =
  | 'new_booking'
  | 'cancelled_in_time'
  | 'rescheduled_booking'
  | 'missed_deadline_queue'
  | 'renewal_requested'
  | 'replacing_suspended'
  | 'payment_receipt'
  | 'general_confirmation';

export interface PublicWhatsappConfig {
  readonly studioName: string;
  readonly officialLink: string;
  readonly phoneWhatsapp: string;
  readonly linkStrategy: WhatsappLinkStrategy;
  readonly botMode: WhatsappBotMode;
  readonly botEnabled: boolean;
  readonly requireWhatsappFirstLogin: boolean;
  readonly allowWhatsappPasswordReset: boolean;
  readonly otpExpiryMinutes: number;
}

export interface EnqueueBotReplyResult {
  readonly ok: boolean;
  readonly enqueued: boolean;
  readonly referenceCode: string;
  readonly officialLink: string;
  readonly linkStrategy: WhatsappLinkStrategy;
  readonly studioPhone: string;
  readonly botEnabled: boolean;
  readonly triggerMessage: string;
  readonly targetUrl: string;
}

export interface RequestWhatsappPasswordResetResult {
  readonly ok: boolean;
  readonly requestToken: string;
  readonly officialLink: string;
  readonly linkStrategy: WhatsappLinkStrategy;
  readonly botEnabled: boolean;
  readonly botMode: WhatsappBotMode;
  readonly clientTriggerMessage: string;
  readonly whatsappRequestUrl: string;
  readonly maskedPhone: string | null;
  readonly expiryMinutes: number;
  readonly cooldownSeconds: number;
  readonly error?: string;
}

export interface VerifyWhatsappPasswordResetResult {
  readonly ok: boolean;
  readonly email?: string | null;
  readonly error?: string;
}

export interface WhatsappBotLogEntry {
  readonly id: string;
  readonly direction: string;
  readonly provider: string;
  readonly senderPhoneCanonical: string;
  readonly matchedType: string;
  readonly status: string;
  readonly errorDetail: string | null;
  readonly createdAt: string;
}

export interface WhatsappBotDashboardData {
  readonly monthKey: string;
  readonly monthlyOutboundUsed: number;
  readonly monthlyCap: number;
  readonly remainingFree: number;
  readonly monthlyInbound: number;
  readonly monthlyOtpAutoDelivered: number;
  readonly monthlyOutboxEvents: number;
  readonly monthlySkippedCap: number;
  readonly botMode: WhatsappBotMode;
  readonly botEnabled: boolean;
  readonly officialLink: string;
  readonly linkStrategy: WhatsappLinkStrategy;
  readonly phoneWhatsapp: string;
  readonly otpExpiryMinutes: number;
  readonly requireWhatsappFirstLogin: boolean;
  readonly allowWhatsappPasswordReset: boolean;
  readonly lastLogs: readonly WhatsappBotLogEntry[];
}

export interface SaveAdminWhatsappBotSettingsInput {
  readonly whatsappBotEnabled: boolean;
  readonly whatsappBotMode: WhatsappBotMode;
  readonly whatsappOfficialLink: string;
  readonly whatsappLinkStrategy: WhatsappLinkStrategy;
  readonly phoneWhatsapp: string;
  readonly allowWhatsappPasswordReset: boolean;
  readonly requireWhatsappFirstLogin: boolean;
  readonly expiryMinutes: number;
  readonly whatsappBotMonthlyCap?: number;
}

const DEFAULT_PUBLIC_CONFIG: PublicWhatsappConfig = {
  studioName: 'Mariane Quintiliano — Nail Designer',
  officialLink: DEFAULT_OFFICIAL_WHATSAPP_LINK,
  phoneWhatsapp: DEFAULT_STUDIO_WHATSAPP_PHONE,
  linkStrategy: 'official_link_copy',
  botMode: 'meta_cloud_free_window',
  botEnabled: true,
  requireWhatsappFirstLogin: true,
  allowWhatsappPasswordReset: true,
  otpExpiryMinutes: 15,
};

let cachedPublicConfig: {
  data: PublicWhatsappConfig;
  expiresAt: number;
} | null = null;

export function invalidatePublicWhatsappConfigCache(): void {
  cachedPublicConfig = null;
}

export async function fetchPublicWhatsappConfig(): Promise<PublicWhatsappConfig> {
  if (cachedPublicConfig && cachedPublicConfig.expiresAt > Date.now()) {
    return cachedPublicConfig.data;
  }

  if (!supabase) {
    return DEFAULT_PUBLIC_CONFIG;
  }

  try {
    const { data, error } = await (
      supabase as unknown as {
        rpc: (
          fn: string,
        ) => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      }
    ).rpc('get_public_whatsapp_config');

    if (error || !data || typeof data !== 'object') {
      return DEFAULT_PUBLIC_CONFIG;
    }

    const parsed: PublicWhatsappConfig = {
      studioName:
        typeof data.studio_name === 'string' && data.studio_name.trim()
          ? data.studio_name.trim()
          : DEFAULT_PUBLIC_CONFIG.studioName,
      officialLink:
        typeof data.whatsapp_official_link === 'string' &&
        data.whatsapp_official_link.trim().startsWith('https://')
          ? data.whatsapp_official_link.trim()
          : DEFAULT_OFFICIAL_WHATSAPP_LINK,
      phoneWhatsapp:
        typeof data.phone_whatsapp === 'string' && data.phone_whatsapp.trim()
          ? data.phone_whatsapp.replace(/\D/g, '') || DEFAULT_STUDIO_WHATSAPP_PHONE
          : DEFAULT_STUDIO_WHATSAPP_PHONE,
      linkStrategy:
        data.whatsapp_link_strategy === 'phone_prefill'
          ? 'phone_prefill'
          : 'official_link_copy',
      botMode:
        data.whatsapp_bot_mode === 'universal_bridge' ||
        data.whatsapp_bot_mode === 'manual_assisted'
          ? data.whatsapp_bot_mode
          : 'meta_cloud_free_window',
      botEnabled: data.whatsapp_bot_enabled !== false,
      requireWhatsappFirstLogin: data.require_whatsapp_first_login !== false,
      allowWhatsappPasswordReset: data.allow_whatsapp_password_reset !== false,
      otpExpiryMinutes: Math.max(
        5,
        Math.min(60, Number(data.whatsapp_otp_expiry_minutes) || 15),
      ),
    };

    cachedPublicConfig = {
      data: parsed,
      expiresAt: Date.now() + 60_000,
    };
    return parsed;
  } catch {
    return DEFAULT_PUBLIC_CONFIG;
  }
}

export function buildClientActionTriggerMessage(
  eventType: WhatsappBotOutboxEventType,
  referenceCode: string,
): string {
  const cleanCode = referenceCode.trim().replace(/^#/, '');
  const tag = cleanCode ? ` (#${cleanCode})` : '';

  switch (eventType) {
    case 'new_booking':
      return `Olá, Mariane! Confirmo meu agendamento${tag} e gostaria de receber meu comprovante automático.`;
    case 'cancelled_in_time':
      return `Olá, Mariane! Registrei o cancelamento dentro do prazo${tag} e solicito o comprovante automático.`;
    case 'rescheduled_booking':
      return `Olá, Mariane! Confirmo meu reagendamento${tag} e gostaria de receber o novo comprovante automático.`;
    case 'missed_deadline_queue':
      return `Olá, Mariane! Fiz uma nova reserva pela fila após perda de prazo${tag} e solicito o comprovante automático.`;
    case 'renewal_requested':
      return `Olá, Mariane! Enviei uma solicitação de renovação de horário suspenso${tag} pelo aplicativo.`;
    case 'replacing_suspended':
      return `Olá, Mariane! Realizei um novo agendamento substituindo meu horário suspenso${tag} e solicito o comprovante.`;
    case 'payment_receipt':
      return `Olá, Mariane! Gostaria de receber o comprovante do meu atendimento${tag}.`;
    default:
      return `Olá, Mariane! Confirmo minha solicitação${tag} pelo aplicativo.`;
  }
}

export function resolveOfficialWhatsappDestination(params: {
  readonly officialLink?: string | null;
  readonly studioPhone?: string | null;
  readonly linkStrategy?: WhatsappLinkStrategy;
  readonly triggerMessage: string;
}): string {
  const official =
    params.officialLink && params.officialLink.trim().startsWith('https://')
      ? params.officialLink.trim()
      : DEFAULT_OFFICIAL_WHATSAPP_LINK;

  if (params.linkStrategy === 'phone_prefill') {
    const digits = (params.studioPhone ?? DEFAULT_STUDIO_WHATSAPP_PHONE).replace(
      /\D/g,
      '',
    );
    const normalized =
      digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
    if (normalized.length >= 12) {
      return `https://wa.me/${normalized}?text=${encodeURIComponent(params.triggerMessage)}`;
    }
  }

  return official;
}

export async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback silencioso quando o navegador bloqueia clipboard fora de gesto direto
  }
  return false;
}

export async function openStudioWhatsappOfficial(params: {
  readonly officialLink?: string | null;
  readonly studioPhone?: string | null;
  readonly linkStrategy?: WhatsappLinkStrategy;
  readonly triggerMessage: string;
}): Promise<{ readonly copied: boolean; readonly targetUrl: string }> {
  const strategy = params.linkStrategy ?? 'official_link_copy';
  const copied = await copyTextSafely(params.triggerMessage);
  const targetUrl = resolveOfficialWhatsappDestination({
    officialLink: params.officialLink,
    studioPhone: params.studioPhone,
    linkStrategy: strategy,
    triggerMessage: params.triggerMessage,
  });
  openExternalMessengerLink(targetUrl);
  return { copied, targetUrl };
}

/**
 * Enfileira o comprovante/mensagem oficial da plataforma na tabela `whatsapp_bot_outbox`
 * via RPC `enqueue_whatsapp_bot_reply` logo após a ação da cliente ser persistida.
 */
export async function enqueueWhatsappBotReply(params: {
  readonly eventType: WhatsappBotOutboxEventType;
  readonly referenceCode?: string | null;
  readonly replyText: string;
  readonly relatedEntityId?: string | null;
}): Promise<EnqueueBotReplyResult> {
  const config = await fetchPublicWhatsappConfig();
  const cleanCode =
    (params.referenceCode ?? '').trim() || `MQ-${Date.now().toString().slice(-4)}`;
  const triggerMessage = buildClientActionTriggerMessage(
    params.eventType,
    cleanCode,
  );
  const defaultTargetUrl = resolveOfficialWhatsappDestination({
    officialLink: config.officialLink,
    studioPhone: config.phoneWhatsapp,
    linkStrategy: config.linkStrategy,
    triggerMessage,
  });

  if (!supabase) {
    return {
      ok: true,
      enqueued: true,
      referenceCode: cleanCode,
      officialLink: config.officialLink,
      linkStrategy: config.linkStrategy,
      studioPhone: config.phoneWhatsapp,
      botEnabled: config.botEnabled,
      triggerMessage,
      targetUrl: defaultTargetUrl,
    };
  }

  try {
    const { data, error } = await (
      supabase as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      }
    ).rpc('enqueue_whatsapp_bot_reply', {
      p_event_type: params.eventType,
      p_reference_code: cleanCode,
      p_reply_text: params.replyText,
      p_related_entity_id: params.relatedEntityId ?? null,
    });

    if (error || !data) {
      return {
        ok: false,
        enqueued: false,
        referenceCode: cleanCode,
        officialLink: config.officialLink,
        linkStrategy: config.linkStrategy,
        studioPhone: config.phoneWhatsapp,
        botEnabled: config.botEnabled,
        triggerMessage,
        targetUrl: defaultTargetUrl,
      };
    }

    const officialLink =
      typeof data.official_link === 'string' &&
      data.official_link.trim().startsWith('https://')
        ? data.official_link.trim()
        : config.officialLink;
    const botEnabled =
      typeof data.bot_enabled === 'boolean'
        ? data.bot_enabled
        : config.botEnabled;
    const targetUrl = resolveOfficialWhatsappDestination({
      officialLink,
      studioPhone: config.phoneWhatsapp,
      linkStrategy: config.linkStrategy,
      triggerMessage,
    });

    return {
      ok: data.ok !== false,
      enqueued: data.enqueued !== false,
      referenceCode:
        typeof data.reference_code === 'string' && data.reference_code.trim()
          ? data.reference_code.trim()
          : cleanCode,
      officialLink,
      linkStrategy: config.linkStrategy,
      studioPhone: config.phoneWhatsapp,
      botEnabled,
      triggerMessage,
      targetUrl,
    };
  } catch {
    return {
      ok: false,
      enqueued: false,
      referenceCode: cleanCode,
      officialLink: config.officialLink,
      linkStrategy: config.linkStrategy,
      studioPhone: config.phoneWhatsapp,
      botEnabled: config.botEnabled,
      triggerMessage,
      targetUrl: defaultTargetUrl,
    };
  }
}

export async function requestWhatsappPasswordReset(
  identifier: string,
): Promise<RequestWhatsappPasswordResetResult> {
  if (!supabase) {
    const token = 'COD-4821';
    const trigger = `Olá, Mariane! Solicito meu código para redefinir minha senha (#${token}).`;
    return {
      ok: true,
      requestToken: token,
      officialLink: DEFAULT_OFFICIAL_WHATSAPP_LINK,
      linkStrategy: 'official_link_copy',
      botEnabled: true,
      botMode: 'meta_cloud_free_window',
      clientTriggerMessage: trigger,
      whatsappRequestUrl: `https://wa.me/${DEFAULT_STUDIO_WHATSAPP_PHONE}?text=${encodeURIComponent(trigger)}`,
      maskedPhone: '(**) *****-6777',
      expiryMinutes: 15,
      cooldownSeconds: 60,
    };
  }

  const response = await fetch('/api/whatsapp-auth/request-password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: identifier.trim() }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  if (!response.ok || data.ok !== true) {
    return {
      ok: false,
      requestToken: '',
      officialLink: DEFAULT_OFFICIAL_WHATSAPP_LINK,
      linkStrategy: 'official_link_copy',
      botEnabled: true,
      botMode: 'meta_cloud_free_window',
      clientTriggerMessage: '',
      whatsappRequestUrl: '',
      maskedPhone: null,
      expiryMinutes: 15,
      cooldownSeconds: Number(data.cooldownSecondsRemaining ?? 0),
      error:
        typeof data.error === 'string'
          ? data.error
          : 'Não foi possível solicitar o código de redefinição agora.',
    };
  }

  return {
    ok: true,
    requestToken: String(data.requestToken ?? 'COD-0000'),
    officialLink:
      typeof data.officialLink === 'string' &&
      data.officialLink.startsWith('https://')
        ? data.officialLink
        : DEFAULT_OFFICIAL_WHATSAPP_LINK,
    linkStrategy:
      data.linkStrategy === 'phone_prefill'
        ? 'phone_prefill'
        : 'official_link_copy',
    botEnabled: data.botEnabled !== false,
    botMode:
      data.botMode === 'universal_bridge' || data.botMode === 'manual_assisted'
        ? data.botMode
        : 'meta_cloud_free_window',
    clientTriggerMessage: String(data.clientTriggerMessage ?? ''),
    whatsappRequestUrl: String(data.whatsappRequestUrl ?? ''),
    maskedPhone:
      typeof data.maskedPhone === 'string' ? data.maskedPhone : null,
    expiryMinutes: Number(data.expiryMinutes ?? 15),
    cooldownSeconds: Number(data.cooldownSeconds ?? 60),
  };
}

export async function verifyWhatsappPasswordReset(params: {
  readonly identifier: string;
  readonly code: string;
  readonly newPassword: string;
}): Promise<VerifyWhatsappPasswordResetResult> {
  if (!supabase) {
    return {
      ok: true,
      email: params.identifier.includes('@') ? params.identifier.trim() : null,
    };
  }

  const response = await fetch('/api/whatsapp-auth/verify-password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: params.identifier.trim(),
      code: params.code.replace(/\D/g, ''),
      newPassword: params.newPassword,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  if (!response.ok || data.ok !== true) {
    return {
      ok: false,
      error:
        typeof data.error === 'string'
          ? data.error
          : 'Código inválido ou expirado.',
    };
  }

  return {
    ok: true,
    email: typeof data.email === 'string' ? data.email : null,
  };
}

async function resolveAdminAuthHeader(): Promise<string | null> {
  const token = await resolveActiveBearerToken(null);
  return token ? `Bearer ${token}` : null;
}

let previewBotDashboard: WhatsappBotDashboardData = {
  monthKey: new Date().toISOString().slice(0, 7),
  monthlyOutboundUsed: 18,
  monthlyCap: 950,
  remainingFree: 932,
  monthlyInbound: 21,
  monthlyOtpAutoDelivered: 9,
  monthlyOutboxEvents: 9,
  monthlySkippedCap: 0,
  botMode: 'meta_cloud_free_window',
  botEnabled: true,
  officialLink: DEFAULT_OFFICIAL_WHATSAPP_LINK,
  linkStrategy: 'official_link_copy',
  phoneWhatsapp: DEFAULT_STUDIO_WHATSAPP_PHONE,
  otpExpiryMinutes: 15,
  requireWhatsappFirstLogin: true,
  allowWhatsappPasswordReset: true,
  lastLogs: [
    {
      id: 'preview-log-1',
      direction: 'outbound',
      provider: 'meta_cloud_free_window',
      senderPhoneCanonical: '5569991112222',
      matchedType: 'otp_first_login',
      status: 'sent',
      errorDetail: null,
      createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
    {
      id: 'preview-log-2',
      direction: 'outbound',
      provider: 'meta_cloud_free_window',
      senderPhoneCanonical: '5569994445555',
      matchedType: 'outbox_new_booking',
      status: 'sent',
      errorDetail: null,
      createdAt: new Date(Date.now() - 48 * 60_000).toISOString(),
    },
  ],
};

function mapRawDashboard(raw: Record<string, unknown>): WhatsappBotDashboardData {
  const cap = Math.min(1000, Math.max(100, Number(raw.monthly_cap ?? 950)));
  const used = Math.max(0, Number(raw.monthly_outbound_used ?? 0));
  const rawLogs = Array.isArray(raw.last_logs) ? raw.last_logs : [];

  return {
    monthKey: String(raw.month_key ?? new Date().toISOString().slice(0, 7)),
    monthlyOutboundUsed: used,
    monthlyCap: cap,
    remainingFree: Math.max(0, Number(raw.remaining_free ?? cap - used)),
    monthlyInbound: Math.max(0, Number(raw.monthly_inbound ?? 0)),
    monthlyOtpAutoDelivered: Math.max(
      0,
      Number(raw.monthly_otp_auto_delivered ?? 0),
    ),
    monthlyOutboxEvents: Math.max(0, Number(raw.monthly_outbox_events ?? 0)),
    monthlySkippedCap: Math.max(0, Number(raw.monthly_skipped_cap ?? 0)),
    botMode:
      raw.whatsapp_bot_mode === 'universal_bridge' ||
      raw.whatsapp_bot_mode === 'manual_assisted'
        ? raw.whatsapp_bot_mode
        : 'meta_cloud_free_window',
    botEnabled: raw.whatsapp_bot_enabled !== false,
    officialLink:
      typeof raw.whatsapp_official_link === 'string' &&
      raw.whatsapp_official_link.startsWith('https://')
        ? raw.whatsapp_official_link
        : DEFAULT_OFFICIAL_WHATSAPP_LINK,
    linkStrategy:
      raw.whatsapp_link_strategy === 'phone_prefill'
        ? 'phone_prefill'
        : 'official_link_copy',
    phoneWhatsapp: String(raw.phone_whatsapp ?? DEFAULT_STUDIO_WHATSAPP_PHONE),
    otpExpiryMinutes: Math.max(
      5,
      Math.min(60, Number(raw.whatsapp_otp_expiry_minutes ?? 15)),
    ),
    requireWhatsappFirstLogin: raw.require_whatsapp_first_login !== false,
    allowWhatsappPasswordReset: raw.allow_whatsapp_password_reset !== false,
    lastLogs: rawLogs.map((item) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      return {
        id: String(rec.id ?? ''),
        direction: String(rec.direction ?? 'outbound'),
        provider: String(rec.provider ?? 'meta_cloud_free_window'),
        senderPhoneCanonical: String(rec.sender_phone_canonical ?? ''),
        matchedType: String(rec.matched_type ?? ''),
        status: String(rec.status ?? ''),
        errorDetail:
          typeof rec.error_detail === 'string' ? rec.error_detail : null,
        createdAt: String(rec.created_at ?? ''),
      };
    }),
  };
}

export async function fetchAdminWhatsappBotDashboard(): Promise<WhatsappBotDashboardData> {
  if (!supabase) {
    return previewBotDashboard;
  }

  const authHeader = await resolveAdminAuthHeader();
  if (authHeader) {
    try {
      const response = await fetch(
        '/api/admin/whatsapp-verifications/manage?resource=bot-dashboard',
        {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Authorization: authHeader },
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        dashboard?: Record<string, unknown>;
      };
      if (response.ok && data.ok && data.dashboard) {
        return mapRawDashboard(data.dashboard);
      }
    } catch {
      // Fallback para RPC autenticada
    }
  }

  try {
    const { data, error } = await (
      supabase as unknown as {
        rpc: (
          fn: string,
        ) => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      }
    ).rpc('admin_get_whatsapp_bot_dashboard');
    if (!error && data) {
      return mapRawDashboard(data);
    }
  } catch {
    // fallback seguro
  }

  return previewBotDashboard;
}

export async function saveAdminWhatsappBotSettings(
  input: SaveAdminWhatsappBotSettingsInput,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  invalidatePublicWhatsappConfigCache();

  if (!supabase) {
    previewBotDashboard = {
      ...previewBotDashboard,
      botEnabled: input.whatsappBotEnabled,
      botMode: input.whatsappBotMode,
      officialLink: input.whatsappOfficialLink || DEFAULT_OFFICIAL_WHATSAPP_LINK,
      linkStrategy: input.whatsappLinkStrategy,
      phoneWhatsapp: input.phoneWhatsapp || DEFAULT_STUDIO_WHATSAPP_PHONE,
      allowWhatsappPasswordReset: input.allowWhatsappPasswordReset,
      requireWhatsappFirstLogin: input.requireWhatsappFirstLogin,
      otpExpiryMinutes: input.expiryMinutes,
      monthlyCap: input.whatsappBotMonthlyCap ?? previewBotDashboard.monthlyCap,
    };
    return { ok: true };
  }

  const authHeader = await resolveAdminAuthHeader();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authHeader) {
    headers.Authorization = authHeader;
  }

  const response = await fetch('/api/admin/whatsapp-verifications/manage', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'update-settings',
      whatsappBotEnabled: input.whatsappBotEnabled,
      whatsappBotMode: input.whatsappBotMode,
      whatsappOfficialLink: input.whatsappOfficialLink,
      whatsappLinkStrategy: input.whatsappLinkStrategy,
      phoneWhatsapp: input.phoneWhatsapp,
      allowWhatsappPasswordReset: input.allowWhatsappPasswordReset,
      requireWhatsappFirstLogin: input.requireWhatsappFirstLogin,
      expiryMinutes: input.expiryMinutes,
      whatsappBotMonthlyCap: input.whatsappBotMonthlyCap ?? 950,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  };

  if (!response.ok || !data.ok) {
    return {
      ok: false,
      error:
        data.error ??
        'Não foi possível salvar as configurações do WhatsApp Business.',
    };
  }

  return { ok: true };
}
