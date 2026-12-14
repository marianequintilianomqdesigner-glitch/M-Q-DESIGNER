export type WhatsappOtpDispatchMode =
  | 'free_assisted'
  | 'selfhosted_webhook'
  | 'meta_cloud_api';

export type WhatsappVerificationStatus =
  | 'pending'
  | 'sent_to_whatsapp'
  | 'verified'
  | 'expired'
  | 'revoked'
  | 'locked';

export interface ActiveVerificationRequest {
  readonly id: string;
  readonly status: WhatsappVerificationStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly cooldownSecondsRemaining: number;
}

export interface ClientWhatsappVerificationStatus {
  readonly role: string;
  readonly requiresVerification: boolean;
  readonly whatsappVerified: boolean;
  readonly whatsappVerifiedAt: string | null;
  readonly phone: string;
  readonly studioWhatsapp: string;
  readonly dispatchMode: WhatsappOtpDispatchMode;
  readonly expiryMinutes: number;
  readonly activeRequest: ActiveVerificationRequest | null;
}

export interface PendingWhatsappVerificationItem {
  readonly id: string;
  readonly userId: string;
  readonly status: WhatsappVerificationStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly sentAt: string | null;
  readonly phone: string;
  readonly clientFullName: string;
  readonly clientEmail: string;
  readonly clientPhone: string;
  readonly clientCreatedAt: string;
}

export interface WhatsappVerificationSettings {
  readonly requireWhatsappFirstLogin: boolean;
  readonly dispatchMode: WhatsappOtpDispatchMode;
  readonly expiryMinutes: number;
  readonly studioWhatsapp: string;
  readonly updatedAt: string | null;
}

export const OTP_LENGTH = 6;
export const EMPTY_OTP_DIGITS: readonly string[] = ['', '', '', '', '', ''];

/**
 * Aplica a entrada do usuário (digitação simples ou colagem de múltiplos dígitos)
 * nas 6 caixas do código OTP e retorna o novo vetor + índice de foco sugerido.
 */
export function applyOtpInputAt(
  current: readonly string[],
  index: number,
  rawValue: string,
): { readonly digits: string[]; readonly nextFocusIndex: number } {
  const safeCurrent = Array.from({ length: OTP_LENGTH }, (_, i) =>
    (current[i] ?? '').replace(/\D/g, '').slice(0, 1),
  );
  const clampedIndex = Math.max(0, Math.min(OTP_LENGTH - 1, index));
  const cleanDigits = rawValue.replace(/\D/g, '');

  if (!cleanDigits) {
    safeCurrent[clampedIndex] = '';
    return { digits: safeCurrent, nextFocusIndex: clampedIndex };
  }

  // Se o usuário colou 6 dígitos completos, preenche desde o início
  if (cleanDigits.length >= OTP_LENGTH) {
    const filled = cleanDigits.slice(0, OTP_LENGTH).split('');
    return { digits: filled, nextFocusIndex: OTP_LENGTH - 1 };
  }

  let cursor = clampedIndex;
  for (const ch of cleanDigits) {
    if (cursor >= OTP_LENGTH) break;
    safeCurrent[cursor] = ch;
    cursor += 1;
  }

  return {
    digits: safeCurrent,
    nextFocusIndex: Math.min(OTP_LENGTH - 1, cursor),
  };
}

/**
 * Trata a tecla Backspace na caixa `index`:
 * - Se a caixa atual tem dígito, apaga-o mantendo o foco.
 * - Se está vazia e `index > 0`, volta para a caixa anterior e limpa-a.
 */
export function applyOtpBackspaceAt(
  current: readonly string[],
  index: number,
): { readonly digits: string[]; readonly nextFocusIndex: number } {
  const safeCurrent = Array.from({ length: OTP_LENGTH }, (_, i) =>
    (current[i] ?? '').replace(/\D/g, '').slice(0, 1),
  );
  const clampedIndex = Math.max(0, Math.min(OTP_LENGTH - 1, index));

  if (safeCurrent[clampedIndex]) {
    safeCurrent[clampedIndex] = '';
    return { digits: safeCurrent, nextFocusIndex: clampedIndex };
  }

  if (clampedIndex > 0) {
    safeCurrent[clampedIndex - 1] = '';
    return { digits: safeCurrent, nextFocusIndex: clampedIndex - 1 };
  }

  return { digits: safeCurrent, nextFocusIndex: 0 };
}

export function joinOtpDigits(digits: readonly string[]): string {
  return digits
    .slice(0, OTP_LENGTH)
    .map((d) => d.replace(/\D/g, '').slice(0, 1))
    .join('');
}

export function isOtpComplete(digits: readonly string[]): boolean {
  return /^\d{6}$/.test(joinOtpDigits(digits));
}

export function formatPhoneDisplayBR(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return 'Número não informado';
  const local =
    digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return raw?.trim() || 'Número não informado';
}

export function formatPhoneMaskInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 11);
  if (digits.length === 0) return '';
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

export function formatCooldownLabel(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  if (safe <= 0) return 'Reenviar código';
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins > 0) {
    return `Reenviar em ${mins}:${String(secs).padStart(2, '0')}`;
  }
  return `Reenviar em ${secs}s`;
}

export function computeRemainingExpiryLabel(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now(),
): { readonly expired: boolean; readonly label: string; readonly remainingSeconds: number } {
  if (!expiresAtIso) {
    return { expired: true, label: 'Expirado', remainingSeconds: 0 };
  }
  const targetMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(targetMs)) {
    return { expired: true, label: 'Expirado', remainingSeconds: 0 };
  }
  const remainingSeconds = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (remainingSeconds <= 0) {
    return { expired: true, label: 'Expirado', remainingSeconds: 0 };
  }
  const mins = Math.floor(remainingSeconds / 60);
  const secs = remainingSeconds % 60;
  if (mins >= 1) {
    return {
      expired: false,
      label: `Expira em ${mins}m ${String(secs).padStart(2, '0')}s`,
      remainingSeconds,
    };
  }
  return {
    expired: false,
    label: `Expira em ${secs}s`,
    remainingSeconds,
  };
}

export function getDispatchModeLabel(mode: WhatsappOtpDispatchMode): string {
  if (mode === 'selfhosted_webhook') {
    return 'Envio Automático via Webhook Próprio';
  }
  if (mode === 'meta_cloud_api') {
    return 'WhatsApp Cloud API';
  }
  return 'WhatsApp Business Gratuito (Envio em 1 toque pelo Admin)';
}

export function getVerificationStatusLabel(
  status: WhatsappVerificationStatus,
): string {
  switch (status) {
    case 'sent_to_whatsapp':
      return 'Código enviado';
    case 'verified':
      return 'WhatsApp verificado';
    case 'expired':
      return 'Código expirado';
    case 'locked':
      return 'Tentativas esgotadas';
    case 'revoked':
      return 'Substituído';
    case 'pending':
    default:
      return 'Aguardando envio';
  }
}

export function sanitizePostVerificationRedirect(
  rawPath: string | null | undefined,
): string {
  if (!rawPath) return '/agendar';
  const trimmed = rawPath.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/confirmar-whatsapp')
  ) {
    return '/agendar';
  }
  return trimmed;
}
