import { formatDateBR, formatTimeShort, STUDIO_TIMEZONE } from './scheduling.ts';
import { buildWhatsappUrl } from './whatsapp.ts';

export const DIRECT_MESSAGE_MAX_LENGTH = 2000;

/**
 * Trava obrigatória de validação de texto: exige ao menos 1 letra (incluindo acentos pt-BR).
 * Espelha exatamente a constraint CHECK do banco (`content ~ '[A-Za-zÀ-ÿ]'`).
 */
export function hasAtLeastOneLetter(text: string): boolean {
  return /[A-Za-zÀ-ÿ]/.test((text ?? '').trim());
}

export function validateDirectMessageContent(text: string): {
  readonly valid: boolean;
  readonly normalized: string;
  readonly reason?: string;
} {
  const normalized = (text ?? '').trim();
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      reason: 'Digite uma mensagem antes de enviar.',
    };
  }
  if (!hasAtLeastOneLetter(normalized)) {
    return {
      valid: false,
      normalized,
      reason: 'A mensagem precisa conter ao menos uma letra.',
    };
  }
  if (normalized.length > DIRECT_MESSAGE_MAX_LENGTH) {
    return {
      valid: false,
      normalized: normalized.slice(0, DIRECT_MESSAGE_MAX_LENGTH),
      reason: `A mensagem pode ter no máximo ${DIRECT_MESSAGE_MAX_LENGTH} caracteres.`,
    };
  }
  return { valid: true, normalized };
}

export interface PreRegistrationLinkMessageInput {
  readonly firstName: string;
  readonly linkUrl: string;
  readonly preClientCode?: string | null;
  readonly lastAppointment?: {
    readonly serviceName?: string | null;
    readonly scheduledDate?: string | null;
    readonly startTime?: string | null;
  } | null;
}

/**
 * Monta mensagem cordial pronta para envio individual (WhatsApp ou Instagram Direct)
 * acompanhada do link exclusivo de conclusão de cadastro da cliente pré-cadastrada.
 */
export function buildPreRegistrationInviteMessage(
  input: PreRegistrationLinkMessageInput,
): string {
  const name = input.firstName.trim() || 'Cliente';
  const lines: string[] = [
    `Olá, ${name}! Aqui é do estúdio Mariane Quintiliano — Nail Designer.`,
  ];

  const apt = input.lastAppointment;
  if (apt?.scheduledDate) {
    const formattedDate = formatDateBR(apt.scheduledDate);
    const formattedTime = apt.startTime ? ` às ${formatTimeShort(apt.startTime)}` : '';
    const serviceLabel = apt.serviceName ? ` (${apt.serviceName})` : '';
    lines.push(
      `Seu atendimento${serviceLabel} está registrado para ${formattedDate}${formattedTime}.`,
    );
  }

  lines.push(
    'Para concluir seu cadastro e acompanhar seus horários, recibos e mensagens no portal, acesse seu link exclusivo:',
  );
  lines.push(input.linkUrl);
  lines.push('Qualquer dúvida, estou à disposição!');

  const cleanCode = input.preClientCode?.trim();
  if (cleanCode) {
    lines.push(`Código de referência: ${cleanCode}`);
  }

  return lines.join('\n\n');
}

export function buildPreRegistrationWhatsappHref(
  phone: string | null | undefined,
  message: string,
): string | null {
  if (!phone) return null;
  return buildWhatsappUrl(phone, message);
}

/**
 * Resolve o melhor destino de Instagram Direct Inbox conforme a plataforma:
 * - Android: intent://direct-inbox com fallback seguro para web.
 * - iOS: instagram://direct-inbox.
 * - Desktop: https://www.instagram.com/direct/inbox/.
 */
export function resolveInstagramDirectInboxUrl(userAgent?: string): string {
  const ua = (
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();

  if (/android/.test(ua)) {
    return 'intent://direct-inbox#Intent;package=com.instagram.android;scheme=instagram;S.browser_fallback_url=https%3A%2F%2Fwww.instagram.com%2Fdirect%2Finbox%2F;end';
  }
  if (/iphone|ipad|ipod/.test(ua)) {
    return 'instagram://direct-inbox';
  }
  return 'https://www.instagram.com/direct/inbox/';
}

export async function copyTextWithGuaranteedFallback(
  text: string,
): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback abaixo
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.focus();
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function formatMessageBubbleTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  try {
    const now = new Date();
    const date = new Date(ts);
    const fmtDay = new Intl.DateTimeFormat('en-CA', {
      timeZone: STUDIO_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const sameDay = fmtDay.format(now) === fmtDay.format(date);
    const fmtTime = new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
    if (sameDay) return fmtTime;
    const fmtShortDate = new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
    }).format(date);
    return `${fmtShortDate} ${fmtTime}`;
  } catch {
    return '';
  }
}
