import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { decryptCode } from './whatsappOtpCrypto.ts';

export const DEFAULT_OFFICIAL_WHATSAPP_LINK =
  'https://wa.me/message/HAYNZGWGHWPUM1';
export const DEFAULT_STUDIO_PHONE_WA = '5569993626777';
export const DEFAULT_APP_BASE_URL = 'https://marianequintiliano.vercel.app';

export type WhatsappBotProvider = 'meta_cloud_free_window' | 'universal_bridge';

export type WhatsappBotResolvedAction =
  | 'send_otp'
  | 'send_outbox'
  | 'send_client_status'
  | 'send_welcome_menu'
  | 'none';

export interface ProcessInboundWhatsappInput {
  readonly senderPhone: string;
  readonly inboundText: string;
  readonly waMessageId?: string | null;
  readonly provider: WhatsappBotProvider;
}

export interface BotResolvedNextAppointment {
  readonly booking_code?: string | null;
  readonly service_name?: string | null;
  readonly scheduled_date?: string | null;
  readonly start_time?: string | null;
  readonly status?: string | null;
}

interface RawBotResolveResult {
  readonly duplicate?: boolean;
  readonly should_reply?: boolean;
  readonly reason?: string;
  readonly action?: string;
  readonly verification_id?: string | null;
  readonly purpose?: string | null;
  readonly request_token?: string | null;
  readonly encrypted_code?: string | null;
  readonly expiry_minutes?: number | null;
  readonly client_name?: string | null;
  readonly outbox_id?: string | null;
  readonly event_type?: string | null;
  readonly reference_code?: string | null;
  readonly reply_text?: string | null;
  readonly next_appointment?: BotResolvedNextAppointment | null;
  readonly pre_registration_name?: string | null;
}

export interface ProcessInboundWhatsappResult {
  readonly ok: boolean;
  readonly duplicate: boolean;
  readonly shouldReply: boolean;
  readonly reason: string | null;
  readonly action: WhatsappBotResolvedAction;
  readonly replyText: string | null;
  readonly senderPhoneCanonical: string;
  readonly matchedType: string;
  readonly verificationId: string | null;
  readonly outboxId: string | null;
  readonly waInboundMessageId: string | null;
  readonly provider: WhatsappBotProvider;
}

export interface ParsedBridgeInbound {
  readonly format: 'autoresponder_wa' | 'evolution_api' | 'generic';
  readonly senderPhone: string;
  readonly inboundText: string;
  readonly waMessageId: string | null;
  readonly ignore: boolean;
}

/**
 * Espelho exato da função SQL `public.br_phone_canonical_key(text)`.
 * Garante correspondência canônica entre números com/sem DDI 55 e com/sem 9º dígito.
 */
export function brPhoneCanonicalKey(rawPhone: string | null | undefined): string {
  const digits = String(rawPhone ?? '').replace(/\D/g, '');
  if (!digits) return '';

  let normalized = digits;
  if ((normalized.length === 10 || normalized.length === 11) && !normalized.startsWith('55')) {
    normalized = `55${normalized}`;
  }

  // Formato BR antigo sem o 9º dígito em celulares: 55 + DDD(2) + [6-9] + 7 dígitos = 12 dígitos
  if (
    normalized.length === 12 &&
    normalized.startsWith('55') &&
    /^[6-9]$/.test(normalized[4] ?? '')
  ) {
    normalized = `${normalized.slice(0, 4)}9${normalized.slice(4)}`;
  }

  return normalized;
}

export function extractFirstName(fullName: string | null | undefined): string {
  const cleaned = String(fullName ?? '').trim();
  if (!cleaned) return 'Cliente';
  return cleaned.split(/\s+/)[0] ?? 'Cliente';
}

export function formatIsoDatePtBr(isoDate: string | null | undefined): string {
  const raw = String(isoDate ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return raw || 'data a confirmar';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatTimeShort(timeRaw: string | null | undefined): string {
  const raw = String(timeRaw ?? '').trim();
  if (!raw) return '--:--';
  return raw.slice(0, 5);
}

export function resolveAppBaseUrl(): string {
  const raw = (
    process.env.APP_BASE_URL ??
    process.env.VITE_APP_BASE_URL ??
    DEFAULT_APP_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
  return raw || DEFAULT_APP_BASE_URL;
}

export function buildClientOtpTriggerMessage(params: {
  readonly purpose: 'first_login' | 'password_reset';
  readonly requestToken: string;
}): string {
  const token = params.requestToken.trim().toUpperCase();
  if (params.purpose === 'password_reset') {
    return `Olá, Mariane! Solicito meu código para redefinir minha senha (#${token}).`;
  }
  return `Olá, Mariane! Solicito meu código de confirmação do WhatsApp (#${token}).`;
}

export function formatOtpReplyMessage(params: {
  readonly purpose: string | null | undefined;
  readonly clientName: string | null | undefined;
  readonly code: string;
  readonly expiryMinutes?: number | null;
}): string {
  const firstName = extractFirstName(params.clientName);
  const minutes =
    typeof params.expiryMinutes === 'number' && params.expiryMinutes > 0
      ? Math.round(params.expiryMinutes)
      : 15;

  if (params.purpose === 'password_reset') {
    return [
      '✨ *Mariane Quintiliano — Nail Designer*',
      '',
      `Olá, *${firstName}*! 🔑`,
      'Seu código para *redefinir sua senha* é:',
      '',
      `🔐 *${params.code}*`,
      '',
      'Digite este código no aplicativo junto com sua nova senha.',
      `⏱️ Válido por ${minutes} minutos. Se você não solicitou, ignore esta mensagem.`,
    ].join('\n');
  }

  return [
    '✨ *Mariane Quintiliano — Nail Designer*',
    '',
    `Olá, *${firstName}*! 💅`,
    'Seu código de confirmação do WhatsApp é:',
    '',
    `🔐 *${params.code}*`,
    '',
    'Digite este código na tela do aplicativo para liberar sua conta.',
    `⏱️ Válido por ${minutes} minutos. Não compartilhe este código com terceiros.`,
  ].join('\n');
}

export function formatClientStatusReplyMessage(params: {
  readonly clientName: string | null | undefined;
  readonly nextAppointment?: BotResolvedNextAppointment | null;
  readonly appBaseUrl?: string;
}): string {
  const firstName = extractFirstName(params.clientName);
  const portalUrl = (params.appBaseUrl || resolveAppBaseUrl()).replace(/\/+$/, '');
  const apt = params.nextAppointment;

  if (apt && (apt.scheduled_date || apt.service_name)) {
    const lines = [
      '✨ *Mariane Quintiliano — Nail Designer*',
      '',
      `Olá, *${firstName}*! Que bom falar com você 💅`,
      '',
      '📅 *Seu próximo agendamento ativo:*',
      `• Serviço: *${apt.service_name || 'Atendimento agendado'}*`,
      `• Data: *${formatIsoDatePtBr(apt.scheduled_date)}* às *${formatTimeShort(apt.start_time)}*`,
    ];
    if (apt.booking_code) {
      lines.push(`• Código: *${apt.booking_code}*`);
    }
    lines.push(
      '',
      `Acesse seu portal para acompanhar, reagendar ou fazer novas reservas: ${portalUrl}`,
      'Se precisar falar com a Mariane, pode responder aqui mesmo! 💛',
    );
    return lines.join('\n');
  }

  return [
    '✨ *Mariane Quintiliano — Nail Designer*',
    '',
    `Olá, *${firstName}*! Seja muito bem-vinda 💅`,
    'No momento você não possui nenhum agendamento ativo.',
    '',
    `Reserve seu horário pelo nosso aplicativo: ${portalUrl}`,
    'Se tiver qualquer dúvida, pode deixar sua mensagem aqui que responderemos assim que possível! 💛',
  ].join('\n');
}

export function formatWelcomeMenuReplyMessage(params: {
  readonly preRegistrationName?: string | null;
  readonly appBaseUrl?: string;
}): string {
  const portalUrl = (params.appBaseUrl || resolveAppBaseUrl()).replace(/\/+$/, '');
  const greeting = params.preRegistrationName?.trim()
    ? `Olá, *${extractFirstName(params.preRegistrationName)}*! 💅`
    : 'Olá! Seja muito bem-vinda! 💅';

  return [
    '✨ *Mariane Quintiliano — Nail Designer*',
    '',
    greeting,
    'Ficamos felizes com seu contato!',
    '',
    `🌐 Confira nossos serviços, valores e faça seu cadastro ou agendamento online: ${portalUrl}`,
    '',
    'Se já solicitou um código no aplicativo, envie a mensagem com a referência (ex.: *#COD-1234*) que responderemos na hora! 💛',
  ].join('\n');
}

/**
 * Comparação em tempo constante resistente a diferenças de tamanho.
 */
export function safeSecretCompare(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Valida a assinatura HMAC-SHA256 `X-Hub-Signature-256` enviada pela Meta Cloud API.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | string[] | undefined,
  appSecret: string,
): boolean {
  const header = Array.isArray(signatureHeader)
    ? signatureHeader[0]
    : signatureHeader;
  if (!header || !appSecret) return false;

  const trimmed = header.trim();
  if (!trimmed.startsWith('sha256=')) return false;

  const receivedHex = trimmed.slice('sha256='.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(receivedHex)) return false;

  const payloadBuf = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(rawBody, 'utf8');
  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(payloadBuf)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(receivedHex, 'hex'),
    Buffer.from(expectedHex, 'hex'),
  );
}

/**
 * Interpreta payloads recebidos pela Ponte Universal:
 * 1) AutoResponder WA (Android): `{ query: { sender, message, isGroup } }`
 * 2) Evolution API: `{ data: { key: { remoteJid, fromMe, id }, message: { conversation | extendedTextMessage.text } } }`
 * 3) Genérico: `{ senderPhone, messageText, waMessageId }`
 */
export function parseBridgeInboundPayload(body: unknown): ParsedBridgeInbound | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const record = body as Record<string, unknown>;

  // 1) AutoResponder WA (Android)
  if (record.query && typeof record.query === 'object' && !Array.isArray(record.query)) {
    const query = record.query as Record<string, unknown>;
    const isGroup = Boolean(query.isGroup);
    const sender = typeof query.sender === 'string' ? query.sender.trim() : '';
    const message = typeof query.message === 'string' ? query.message.trim() : '';
    if (!sender || !message) return null;
    const syntheticId =
      typeof query.ruleId === 'string' || typeof query.ruleId === 'number'
        ? `arwa:${String(query.ruleId)}:${brPhoneCanonicalKey(sender)}:${Math.floor(Date.now() / 3000)}`
        : null;
    return {
      format: 'autoresponder_wa',
      senderPhone: sender,
      inboundText: message,
      waMessageId: syntheticId,
      ignore: isGroup,
    };
  }

  // 2) Evolution API
  if (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
    const data = record.data as Record<string, unknown>;
    const key =
      data.key && typeof data.key === 'object' && !Array.isArray(data.key)
        ? (data.key as Record<string, unknown>)
        : null;
    const messageObj =
      data.message &&
      typeof data.message === 'object' &&
      !Array.isArray(data.message)
        ? (data.message as Record<string, unknown>)
        : null;

    if (key) {
      const fromMe = Boolean(key.fromMe);
      const remoteJid = typeof key.remoteJid === 'string' ? key.remoteJid : '';
      const isGroup = remoteJid.endsWith('@g.us');
      const senderDigits = remoteJid.split('@')[0]?.replace(/\D/g, '') ?? '';
      const extendedText =
        messageObj?.extendedTextMessage &&
        typeof messageObj.extendedTextMessage === 'object'
          ? (messageObj.extendedTextMessage as Record<string, unknown>).text
          : null;
      const text =
        typeof messageObj?.conversation === 'string'
          ? messageObj.conversation.trim()
          : typeof extendedText === 'string'
            ? extendedText.trim()
            : '';

      if (!senderDigits || !text) {
        return {
          format: 'evolution_api',
          senderPhone: senderDigits,
          inboundText: text,
          waMessageId: typeof key.id === 'string' ? key.id : null,
          ignore: true,
        };
      }

      return {
        format: 'evolution_api',
        senderPhone: senderDigits,
        inboundText: text,
        waMessageId: typeof key.id === 'string' ? key.id : null,
        ignore: fromMe || isGroup,
      };
    }
  }

  // 3) Genérico
  const senderPhone =
    typeof record.senderPhone === 'string'
      ? record.senderPhone.trim()
      : typeof record.sender === 'string'
        ? record.sender.trim()
        : typeof record.from === 'string'
          ? record.from.trim()
          : '';
  const inboundText =
    typeof record.messageText === 'string'
      ? record.messageText.trim()
      : typeof record.message === 'string'
        ? record.message.trim()
        : typeof record.text === 'string'
          ? record.text.trim()
          : '';
  const waMessageId =
    typeof record.waMessageId === 'string' && record.waMessageId.trim()
      ? record.waMessageId.trim()
      : typeof record.messageId === 'string' && record.messageId.trim()
        ? record.messageId.trim()
        : null;

  if (!senderPhone || !inboundText) return null;

  return {
    format: 'generic',
    senderPhone,
    inboundText,
    waMessageId,
    ignore: false,
  };
}

/**
 * Motor central do Robô de Resposta Automática:
 * - Chama `bot_resolve_inbound_context` no Supabase via `service_role`.
 * - Descriptografa o OTP de 6 dígitos em memória somente no servidor quando `action = 'send_otp'`.
 * - Monta a resposta exata conforme `action` (`send_otp`, `send_outbox`, `send_client_status`, `send_welcome_menu`).
 */
export async function processInboundWhatsappMessage(
  input: ProcessInboundWhatsappInput,
  clientOverride?: SupabaseClient,
): Promise<ProcessInboundWhatsappResult> {
  const senderPhoneCanonical = brPhoneCanonicalKey(input.senderPhone);
  const waInboundMessageId = input.waMessageId?.trim() || null;

  if (!senderPhoneCanonical) {
    return {
      ok: false,
      duplicate: false,
      shouldReply: false,
      reason: 'invalid_sender_phone',
      action: 'none',
      replyText: null,
      senderPhoneCanonical: '',
      matchedType: 'invalid',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  const supabaseAdmin = (clientOverride ?? getSupabaseAdmin()) as SupabaseClient | null;
  if (!supabaseAdmin) {
    return {
      ok: false,
      duplicate: false,
      shouldReply: false,
      reason: 'supabase_admin_unconfigured',
      action: 'none',
      replyText: null,
      senderPhoneCanonical,
      matchedType: 'error',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  const { data: rpcRaw, error: rpcError } = await supabaseAdmin.rpc(
    'bot_resolve_inbound_context',
    {
      p_sender_phone: input.senderPhone,
      p_inbound_text: input.inboundText,
      p_wa_message_id: waInboundMessageId,
      p_provider: input.provider,
    },
  );

  if (rpcError || !rpcRaw || typeof rpcRaw !== 'object') {
    return {
      ok: false,
      duplicate: false,
      shouldReply: false,
      reason: rpcError?.message ?? 'rpc_failed',
      action: 'none',
      replyText: null,
      senderPhoneCanonical,
      matchedType: 'error',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  const resolved = rpcRaw as RawBotResolveResult;

  if (resolved.duplicate === true) {
    return {
      ok: true,
      duplicate: true,
      shouldReply: false,
      reason: 'duplicate',
      action: 'none',
      replyText: null,
      senderPhoneCanonical,
      matchedType: 'duplicate',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  if (resolved.should_reply === false) {
    return {
      ok: true,
      duplicate: false,
      shouldReply: false,
      reason: resolved.reason ?? 'suppressed',
      action: 'none',
      replyText: null,
      senderPhoneCanonical,
      matchedType: resolved.reason ?? 'suppressed',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  const action = (resolved.action ?? 'none') as WhatsappBotResolvedAction;
  const appBaseUrl = resolveAppBaseUrl();

  if (action === 'send_otp') {
    const encrypted = resolved.encrypted_code ?? '';
    const decryptedCode = encrypted ? decryptCode(encrypted) : null;
    if (!decryptedCode) {
      return {
        ok: false,
        duplicate: false,
        shouldReply: false,
        reason: 'otp_decrypt_failed',
        action: 'send_otp',
        replyText: null,
        senderPhoneCanonical,
        matchedType: `otp_${resolved.purpose ?? 'first_login'}`,
        verificationId: resolved.verification_id ?? null,
        outboxId: null,
        waInboundMessageId,
        provider: input.provider,
      };
    }

    const replyText = formatOtpReplyMessage({
      purpose: resolved.purpose,
      clientName: resolved.client_name,
      code: decryptedCode,
      expiryMinutes: resolved.expiry_minutes,
    });

    return {
      ok: true,
      duplicate: false,
      shouldReply: true,
      reason: null,
      action: 'send_otp',
      replyText,
      senderPhoneCanonical,
      matchedType: `otp_${resolved.purpose ?? 'first_login'}`,
      verificationId: resolved.verification_id ?? null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  if (action === 'send_outbox') {
    const replyText = (resolved.reply_text ?? '').trim();
    if (!replyText) {
      return {
        ok: false,
        duplicate: false,
        shouldReply: false,
        reason: 'empty_outbox_reply',
        action: 'send_outbox',
        replyText: null,
        senderPhoneCanonical,
        matchedType: `outbox_${resolved.event_type ?? 'event'}`,
        verificationId: null,
        outboxId: resolved.outbox_id ?? null,
        waInboundMessageId,
        provider: input.provider,
      };
    }

    return {
      ok: true,
      duplicate: false,
      shouldReply: true,
      reason: null,
      action: 'send_outbox',
      replyText,
      senderPhoneCanonical,
      matchedType: `outbox_${resolved.event_type ?? 'event'}`,
      verificationId: null,
      outboxId: resolved.outbox_id ?? null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  if (action === 'send_client_status') {
    const replyText = formatClientStatusReplyMessage({
      clientName: resolved.client_name,
      nextAppointment: resolved.next_appointment ?? null,
      appBaseUrl,
    });

    return {
      ok: true,
      duplicate: false,
      shouldReply: true,
      reason: null,
      action: 'send_client_status',
      replyText,
      senderPhoneCanonical,
      matchedType: 'client_status',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  if (action === 'send_welcome_menu') {
    const replyText = formatWelcomeMenuReplyMessage({
      preRegistrationName: resolved.pre_registration_name,
      appBaseUrl,
    });

    return {
      ok: true,
      duplicate: false,
      shouldReply: true,
      reason: null,
      action: 'send_welcome_menu',
      replyText,
      senderPhoneCanonical,
      matchedType: 'welcome_menu',
      verificationId: null,
      outboxId: null,
      waInboundMessageId,
      provider: input.provider,
    };
  }

  return {
    ok: true,
    duplicate: false,
    shouldReply: false,
    reason: 'unknown_action',
    action: 'none',
    replyText: null,
    senderPhoneCanonical,
    matchedType: 'none',
    verificationId: null,
    outboxId: null,
    waInboundMessageId,
    provider: input.provider,
  };
}

/**
 * Atualiza `client_whatsapp_verifications` / `whatsapp_bot_outbox` e grava
 * o log `'outbound'` em `whatsapp_bot_logs` para contabilizar com precisão
 * a trava mensal de custo zero (950 respostas/mês).
 */
export async function finalizeBotOutboundDelivery(params: {
  readonly result: ProcessInboundWhatsappResult;
  readonly delivered: boolean;
  readonly outboundWaMessageId?: string | null;
  readonly errorDetail?: string | null;
  readonly clientOverride?: SupabaseClient;
}): Promise<void> {
  const supabaseAdmin = (params.clientOverride ?? getSupabaseAdmin()) as SupabaseClient | null;
  if (!supabaseAdmin) return;

  const { result, delivered, outboundWaMessageId, errorDetail } = params;
  const nowIso = new Date().toISOString();

  if (delivered && result.action === 'send_otp' && result.verificationId) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'sent_to_whatsapp',
        sent_at: nowIso,
        auto_replied_at: nowIso,
        wa_inbound_message_id: result.waInboundMessageId,
        wa_outbound_message_id: outboundWaMessageId ?? null,
      })
      .eq('id', result.verificationId);
  }

  if (delivered && result.action === 'send_outbox' && result.outboxId) {
    await supabaseAdmin
      .from('whatsapp_bot_outbox')
      .update({
        status: 'sent',
        sent_at: nowIso,
        wa_inbound_message_id: result.waInboundMessageId,
        wa_outbound_message_id: outboundWaMessageId ?? null,
      })
      .eq('id', result.outboxId);
  }

  // Usa outboundWaMessageId (quando retornado pela Meta) ou null para nunca
  // colidir com o índice único `wa_message_id` do log inbound.
  await supabaseAdmin.from('whatsapp_bot_logs').insert({
    direction: 'outbound',
    provider: result.provider,
    wa_message_id: outboundWaMessageId?.trim() || null,
    sender_phone_canonical: result.senderPhoneCanonical || 'unknown',
    matched_type: result.matchedType,
    status: delivered ? 'sent' : 'failed',
    error_detail: delivered ? null : (errorDetail ?? 'delivery_failed').slice(0, 500),
  });
}
