export const MQ_OTP_BROADCAST_CHANNEL = 'mq-otp-channel';
const PENDING_OTP_STORAGE_KEY = 'mq_pending_access_code_v1';
const SIX_DIGIT_OTP_PATTERN = /^\d{6}$/;

export interface ExtractedOtpFromQuery {
  readonly code: string;
  readonly auto: boolean;
}

export function normalizeSixDigitOtp(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/\D/g, '').trim();
  return SIX_DIGIT_OTP_PATTERN.test(digits) ? digits : null;
}

export function extractOtpFromSearch(
  search: string,
): ExtractedOtpFromQuery | null {
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const code = normalizeSixDigitOtp(params.get('code'));
    if (!code) return null;
    const autoParam = (params.get('auto') ?? '').trim().toLowerCase();
    const auto = autoParam === '1' || autoParam === 'true' || autoParam === '';
    return { code, auto };
  } catch {
    return null;
  }
}

export function extractOtpFromUrlString(urlStr: string): string | null {
  try {
    const parsed = new URL(urlStr, 'https://local.invalid');
    return normalizeSixDigitOtp(parsed.searchParams.get('code'));
  } catch {
    return null;
  }
}

export function extractOtpFromBroadcastPayload(
  payload: unknown,
  currentUserId?: string | null,
): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  if (type !== 'access_code_otp' && type !== 'MQ_OPEN_NOTIFICATION_URL') {
    return null;
  }

  // Isolamento por conta: se o payload informar targetUserId e conhecermos o usuário logado, exige match exato
  const targetUserId =
    typeof record.targetUserId === 'string' ? record.targetUserId.trim() : '';
  if (targetUserId && currentUserId && targetUserId !== currentUserId) {
    return null;
  }

  const directCode = normalizeSixDigitOtp(record.otpCode ?? record.code);
  if (directCode) return directCode;

  if (typeof record.url === 'string') {
    return extractOtpFromUrlString(record.url);
  }
  return null;
}

export function savePendingAccessCode(code: string): void {
  const clean = normalizeSixDigitOtp(code);
  if (!clean || typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      PENDING_OTP_STORAGE_KEY,
      JSON.stringify({ code: clean, savedAt: Date.now() }),
    );
  } catch {
    // Silencioso caso sessionStorage esteja indisponível
  }
}

export function peekPendingAccessCode(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_OTP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: unknown; savedAt?: unknown };
    const savedAt = Number(parsed.savedAt ?? 0);
    // Respeita a validade máxima de 1 hora
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > 60 * 60 * 1000) {
      window.sessionStorage.removeItem(PENDING_OTP_STORAGE_KEY);
      return null;
    }
    return normalizeSixDigitOtp(parsed.code);
  } catch {
    return null;
  }
}

export function clearPendingAccessCode(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_OTP_STORAGE_KEY);
  } catch {
    // Silencioso
  }
}

/**
 * Compara byte-a-byte a chave VAPID salva na PushSubscription do navegador
 * com a chave pública VAPID vigente no ambiente, evitando entregas falhas
 * por assinaturas antigas após rotação de chaves.
 */
export function compareVapidKeys(
  existingKey: ArrayBuffer | null | undefined,
  expectedKey: Uint8Array,
): boolean {
  if (!existingKey || existingKey.byteLength !== expectedKey.byteLength) {
    return false;
  }
  const existingBytes = new Uint8Array(existingKey);
  for (let i = 0; i < expectedKey.byteLength; i += 1) {
    if (existingBytes[i] !== expectedKey[i]) {
      return false;
    }
  }
  return true;
}
