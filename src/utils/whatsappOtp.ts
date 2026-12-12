import { isValidEmail, isValidPhone, stripDigits } from './validators.ts';
import {
  buildWhatsappUrl,
  formatWhatsappBrazilianDisplay,
  normalizeWhatsappPhone,
  resolveStudioWhatsappPhone,
  STUDIO_OFFICIAL_WHATSAPP_DISPLAY,
} from './whatsapp.ts';

export const WHATSAPP_OTP_LENGTH = 6;
export const WHATSAPP_OTP_TTL_MINUTES = 10;

export type ClientOtpIdentifier =
  | {
      readonly ok: true;
      readonly kind: 'email';
      readonly normalized: string;
    }
  | {
      readonly ok: true;
      readonly kind: 'phone';
      readonly digits: string;
      readonly localDigits: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/**
 * Identifica se a cliente informou um e-mail ou telefone/WhatsApp cadastrado.
 */
export function parseClientOtpIdentifier(raw: string): ClientOtpIdentifier {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'Informe o e-mail ou o número de WhatsApp cadastrado na sua conta.',
    };
  }

  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    if (!isValidEmail(email)) {
      return {
        ok: false,
        reason: 'Informe um e-mail válido ou o número de WhatsApp com DDD.',
      };
    }
    return { ok: true, kind: 'email', normalized: email };
  }

  const digits = stripDigits(trimmed);
  if (!isValidPhone(digits)) {
    return {
      ok: false,
      reason:
        'Informe um e-mail válido ou um WhatsApp com DDD (ex.: (69) 99999-8888).',
    };
  }

  const normalizedIntl = normalizeWhatsappPhone(digits);
  const localDigits =
    normalizedIntl.startsWith('55') && normalizedIntl.length >= 12
      ? normalizedIntl.slice(2)
      : digits;

  return {
    ok: true,
    kind: 'phone',
    digits: normalizedIntl || digits,
    localDigits,
  };
}

/**
 * Mascara um e-mail para exibição segura em mensagens públicas (ex.: m***a@gmail.com).
 */
export function maskEmailForWhatsapp(email: string): string {
  const normalized = email.trim().toLowerCase();
  const [local, domain] = normalized.split('@');
  if (!local || !domain) return 'conta cadastrada';
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

/**
 * Extrai apenas o primeiro nome para saudação amigável sem expor nome completo antes da autenticação.
 */
export function extractSafeFirstName(fullName: string | null | undefined): string {
  const clean = (fullName ?? '').trim();
  if (!clean) return 'Cliente';
  const first = clean.split(/\s+/)[0] ?? 'Cliente';
  return first.slice(0, 32);
}

/**
 * Mensagem pronta que a CLIENTE envia para o WhatsApp Business do estúdio
 * solicitando o envio do seu código de confirmação de login.
 * (Nunca inclui o código OTP em si — o código só é liberado no painel do estúdio ou Cloud API.)
 */
export function buildClientRequestWhatsappLoginCodeMessage(params: {
  readonly clientFirstName?: string | null;
  readonly maskedEmail?: string | null;
  readonly requestRef: string;
}): string {
  const firstName = extractSafeFirstName(params.clientFirstName);
  const emailHint = params.maskedEmail
    ? `\n• Conta: ${params.maskedEmail}`
    : '';

  return [
    'Olá, Mariane! ✨',
    '',
    'Solicitei meu *código de confirmação de login* na plataforma *Mariane Quintiliano — Nail Designer*.',
    `• Cliente: ${firstName}${emailHint}`,
    `• Referência: *${params.requestRef}*`,
    '',
    'Pode me enviar o código de 6 dígitos por aqui no WhatsApp Business para liberar meu acesso?',
  ].join('\n');
}

/**
 * Monta o link `https://wa.me/...` apontando para o WhatsApp Business oficial do estúdio.
 */
export function buildClientRequestWhatsappLoginCodeUrl(params: {
  readonly studioPhone?: string | null;
  readonly clientFirstName?: string | null;
  readonly maskedEmail?: string | null;
  readonly requestRef: string;
}): {
  readonly studioPhoneDigits: string;
  readonly studioPhoneDisplay: string;
  readonly message: string;
  readonly url: string;
} {
  const studioPhoneDigits = resolveStudioWhatsappPhone(params.studioPhone);
  const studioPhoneDisplay =
    formatWhatsappBrazilianDisplay(studioPhoneDigits) ||
    STUDIO_OFFICIAL_WHATSAPP_DISPLAY;
  const message = buildClientRequestWhatsappLoginCodeMessage({
    clientFirstName: params.clientFirstName,
    maskedEmail: params.maskedEmail,
    requestRef: params.requestRef,
  });
  const url = buildWhatsappUrl(studioPhoneDigits, message) ?? '';

  return {
    studioPhoneDigits,
    studioPhoneDisplay,
    message,
    url,
  };
}

/**
 * Mensagem oficial enviada pelo WhatsApp Business do estúdio (ou Cloud API)
 * para a CLIENTE contendo o código de confirmação de login de 6 dígitos.
 */
export function buildAdminSendWhatsappLoginCodeMessage(params: {
  readonly clientName?: string | null;
  readonly code: string;
  readonly expiresInMinutes?: number;
  readonly requestRef?: string | null;
}): string {
  const firstName = extractSafeFirstName(params.clientName);
  const ttl = params.expiresInMinutes ?? WHATSAPP_OTP_TTL_MINUTES;
  const refLine = params.requestRef
    ? `\nReferência: ${params.requestRef}`
    : '';

  return [
    `Olá, ${firstName}! ✨`,
    '',
    'Aqui está o seu *código de confirmação de login* na plataforma *Mariane Quintiliano — Nail Designer*:',
    '',
    `🔐 *${params.code}*`,
    '',
    `Digite esse código no aplicativo para confirmar seu acesso. Ele é válido por *${ttl} minutos* e de uso único.${refLine}`,
    '',
    'Se você não solicitou este acesso, desconsidere esta mensagem.',
  ].join('\n');
}

/**
 * Monta o link `https://wa.me/{telefoneCliente}?text=...` para a administradora
 * enviar o código de login à cliente em 1 toque pelo WhatsApp Business.
 */
export function buildAdminSendWhatsappLoginCodeUrl(params: {
  readonly clientPhone: string | null | undefined;
  readonly clientName?: string | null;
  readonly code: string;
  readonly expiresInMinutes?: number;
  readonly requestRef?: string | null;
}): {
  readonly phoneDigits: string;
  readonly message: string;
  readonly url: string | null;
} {
  const phoneDigits = normalizeWhatsappPhone(params.clientPhone);
  const message = buildAdminSendWhatsappLoginCodeMessage({
    clientName: params.clientName,
    code: params.code,
    expiresInMinutes: params.expiresInMinutes,
    requestRef: params.requestRef,
  });
  const url = phoneDigits ? buildWhatsappUrl(phoneDigits, message) : null;

  return {
    phoneDigits,
    message,
    url,
  };
}
