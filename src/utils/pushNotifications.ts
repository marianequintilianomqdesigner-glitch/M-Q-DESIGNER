export type PushDeviceType =
  | 'android_pwa'
  | 'android_web'
  | 'ios_pwa'
  | 'ios_web'
  | 'desktop_pwa'
  | 'desktop_web';

export type PushPreferenceKey =
  | 'new_booking'
  | 'cancellations'
  | 'reschedules'
  | 'late_suspensions'
  | 'renewal_requests'
  | 'payments'
  | 'reminders'
  | 'messages'
  | 'accounts'
  | 'verifications';

export interface PushPreferencesMap {
  readonly new_booking: boolean;
  readonly cancellations: boolean;
  readonly reschedules: boolean;
  readonly late_suspensions: boolean;
  readonly renewal_requests: boolean;
  readonly payments: boolean;
  readonly reminders: boolean;
  readonly messages: boolean;
  readonly accounts: boolean;
  readonly verifications: boolean;
}

export interface PushCategoryOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly keys: readonly PushPreferenceKey[];
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferencesMap = {
  new_booking: true,
  cancellations: true,
  reschedules: true,
  late_suspensions: true,
  renewal_requests: true,
  payments: true,
  reminders: true,
  messages: true,
  accounts: true,
  verifications: true,
};

const ADMIN_CATEGORY_OPTIONS: readonly PushCategoryOption[] = [
  {
    id: 'messages',
    label: 'Mensagens diretas',
    description: 'Quando uma cliente enviar uma nova mensagem no chat',
    keys: ['messages'],
  },
  {
    id: 'new_booking',
    label: 'Novos agendamentos',
    description: 'Quando uma cliente confirmar um novo horário',
    keys: ['new_booking'],
  },
  {
    id: 'reschedules',
    label: 'Reagendamentos',
    description: 'Mudanças de data ou horário na agenda',
    keys: ['reschedules'],
  },
  {
    id: 'cancellations',
    label: 'Cancelamentos',
    description: 'Reservas canceladas ou vagas liberadas',
    keys: ['cancellations'],
  },
  {
    id: 'late_renewals',
    label: 'Atrasos e renovações',
    description: 'Suspensões por atraso e pedidos de renovação',
    keys: ['late_suspensions', 'renewal_requests'],
  },
  {
    id: 'payments',
    label: 'Pagamentos e recibos',
    description: 'Registros financeiros, pendências e emissão de recibos',
    keys: ['payments'],
  },
  {
    id: 'accounts',
    label: 'Contas e segurança',
    description: 'Pré-cadastros concluídos, exclusões LGPD e moderação',
    keys: ['accounts'],
  },
  {
    id: 'verifications',
    label: 'Códigos e validações (Gmail + Push)',
    description: 'Alertas de segurança e confirmações automáticas de acesso',
    keys: ['verifications'],
  },
];

const CLIENT_CATEGORY_OPTIONS: readonly PushCategoryOption[] = [
  {
    id: 'messages',
    label: 'Mensagens do estúdio',
    description: 'Quando a equipe enviar uma mensagem ou recibo',
    keys: ['messages'],
  },
  {
    id: 'new_booking',
    label: 'Confirmações de agendamento',
    description: 'Quando seu horário for confirmado no estúdio',
    keys: ['new_booking'],
  },
  {
    id: 'reschedules',
    label: 'Reagendamentos da agenda',
    description: 'Avisos de alteração de data ou horário',
    keys: ['reschedules'],
  },
  {
    id: 'cancellations',
    label: 'Cancelamentos',
    description: 'Atualizações quando um horário for cancelado',
    keys: ['cancellations'],
  },
  {
    id: 'reminders',
    label: 'Lembretes e prazos',
    description: 'Avisos de atendimento próximo e prazos de atraso',
    keys: ['reminders', 'late_suspensions', 'renewal_requests'],
  },
  {
    id: 'payments',
    label: 'Pagamentos e recibos',
    description: 'Quando um recibo oficial de pagamento for emitido',
    keys: ['payments'],
  },
];

export function getPushCategoryOptionsForRole(
  isStaff: boolean,
): readonly PushCategoryOption[] {
  return isStaff ? ADMIN_CATEGORY_OPTIONS : CLIENT_CATEGORY_OPTIONS;
}

export function isCategoryOptionEnabled(
  preferences: PushPreferencesMap,
  option: PushCategoryOption,
): boolean {
  return option.keys.every((key) => preferences[key] !== false);
}

export function applyCategoryOptionToggle(
  preferences: PushPreferencesMap,
  option: PushCategoryOption,
  enabled: boolean,
): PushPreferencesMap {
  const next: Record<PushPreferenceKey, boolean> = { ...preferences };
  for (const key of option.keys) {
    next[key] = enabled;
  }
  return next;
}

export type CanonicalPushDeviceType =
  | 'mobile_android'
  | 'mobile_ios'
  | 'desktop'
  | 'tablet';

export function toCanonicalPushDeviceType(
  userAgent: string,
): CanonicalPushDeviceType {
  const ua = (userAgent || '').toLowerCase();
  const isIpad =
    /ipad/.test(ua) || (/macintosh/.test(ua) && /mobile/.test(ua));
  const isAndroidTablet = /android/.test(ua) && !/mobile/.test(ua);
  const isGenericTablet = /tablet|playbook|silk/.test(ua);
  if (isIpad || isAndroidTablet || isGenericTablet) {
    return 'tablet';
  }
  if (/iphone|ipod/.test(ua)) {
    return 'mobile_ios';
  }
  if (/android/.test(ua)) {
    return 'mobile_android';
  }
  return 'desktop';
}

export function detectPushDeviceType(
  userAgent: string,
  isStandalone: boolean,
): PushDeviceType {
  const ua = (userAgent || '').toLowerCase();
  const isIos =
    /iphone|ipad|ipod/.test(ua) ||
    (/macintosh/.test(ua) && /mobile/.test(ua));
  if (isIos) {
    return isStandalone ? 'ios_pwa' : 'ios_web';
  }
  const isAndroid = /android/.test(ua);
  if (isAndroid) {
    return isStandalone ? 'android_pwa' : 'android_web';
  }
  return isStandalone ? 'desktop_pwa' : 'desktop_web';
}

export function getDefaultDeviceLabel(deviceType: PushDeviceType): string {
  switch (deviceType) {
    case 'android_pwa':
      return 'Android (App Instalado)';
    case 'android_web':
      return 'Android (Navegador)';
    case 'ios_pwa':
      return 'iPhone / iPad (App Instalado)';
    case 'ios_web':
      return 'iPhone / iPad (Safari)';
    case 'desktop_pwa':
      return 'Computador (App Instalado)';
    case 'desktop_web':
    default:
      return 'Computador (Navegador)';
  }
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const cleaned = (base64String || '').trim();
  if (!cleaned || !/^[A-Za-z0-9\-_=]+$/.test(cleaned)) {
    throw new Error('Chave pública VAPID ausente ou inválida.');
  }
  const padding = '='.repeat((4 - (cleaned.length % 4)) % 4);
  const base64 = (cleaned + padding).replace(/-/g, '+').replace(/_/g, '/');

  let rawData: string;
  if (typeof atob === 'function') {
    rawData = atob(base64);
  } else {
    const maybeBuffer = (
      globalThis as unknown as {
        Buffer?: {
          from(input: string, encoding: string): { toString(enc: string): string };
        };
      }
    ).Buffer;
    if (!maybeBuffer) {
      throw new Error('Decodificador Base64 indisponível neste ambiente.');
    }
    rawData = maybeBuffer.from(base64, 'base64').toString('binary');
  }

  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function normalizePushPreferences(raw: unknown): PushPreferencesMap {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PUSH_PREFERENCES };
  }
  const src = raw as Record<string, unknown>;
  const readBool = (key: PushPreferenceKey, fallbackKey?: string): boolean => {
    const val = src[key] ?? (fallbackKey ? src[fallbackKey] : undefined);
    if (val === false || val === 'false') return false;
    return true;
  };

  return {
    new_booking: readBool('new_booking', 'new_bookings'),
    cancellations: readBool('cancellations'),
    reschedules: readBool('reschedules'),
    late_suspensions: readBool('late_suspensions', 'late_renewals'),
    renewal_requests: readBool('renewal_requests', 'late_renewals'),
    payments: readBool('payments'),
    reminders: readBool('reminders'),
    messages: readBool('messages'),
    accounts: readBool('accounts'),
    verifications: readBool('verifications'),
  };
}

export const DEVICE_FINGERPRINT_STORAGE_KEY = 'mq_push_device_fingerprint';

interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getOrCreateDeviceFingerprint(
  storage?: MinimalStorage | null,
): string {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  try {
    const existing = targetStorage?.getItem(DEVICE_FINGERPRINT_STORAGE_KEY);
    if (existing && existing.trim().length >= 8) {
      return existing.trim();
    }
  } catch {
    // Fallback para geração efêmera caso storage esteja bloqueado
  }

  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `mqdev-${crypto.randomUUID()}`
      : `mqdev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  try {
    targetStorage?.setItem(DEVICE_FINGERPRINT_STORAGE_KEY, generated);
  } catch {
    // Ignora falha de escrita em modo privado restrito
  }

  return generated;
}
