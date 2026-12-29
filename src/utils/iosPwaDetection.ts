import { getSupabaseClient } from '../lib/supabase';

export type IosPreferredChannel = 'gmail' | 'pwa_push';

export const IOS_CHANNEL_PREF_STORAGE_KEY = 'mq_ios_channel_preference';
export const IOS_CHANNEL_SYNCED_STORAGE_KEY = 'mq_ios_channel_synced_user';

export interface IosDetectionSignals {
  readonly userAgent: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
  readonly standaloneMediaMatch?: boolean;
  readonly navigatorStandalone?: boolean;
  readonly search?: string;
}

export interface IosPwaEnvironment {
  readonly isIos: boolean;
  readonly isStandalone: boolean;
  readonly isIosBrowser: boolean;
  readonly isIosStandalone: boolean;
  readonly isPreviewOverride: boolean;
}

/**
 * Detecta de forma pura e determinística se o dispositivo é iOS (iPhone/iPad/iPod),
 * se está rodando instalado na Tela de Início (standalone) ou no navegador Safari.
 * Suporta `?previewIos=1` (e opcional `&previewStandalone=1`) para pré-visualização.
 */
export function detectIosPwaEnvironment(
  signals: IosDetectionSignals,
): IosPwaEnvironment {
  const search = (signals.search ?? '').toLowerCase();
  const previewIos =
    search.includes('previewios=1') || search.includes('previewios=true');
  const previewStandalone =
    search.includes('previewstandalone=1') ||
    search.includes('previewstandalone=true');

  const ua = (signals.userAgent || '').toLowerCase();
  const platform = (signals.platform || '').toLowerCase();
  const maxTouchPoints = Number(signals.maxTouchPoints ?? 0);

  const isClassicIos = /iphone|ipad|ipod/.test(ua);
  const isModernIpad =
    (/macintosh/.test(ua) || platform === 'macintel') && maxTouchPoints > 1;

  const isIos = previewIos || isClassicIos || isModernIpad;
  const isStandalone = previewIos
    ? previewStandalone
    : Boolean(signals.standaloneMediaMatch || signals.navigatorStandalone);

  return {
    isIos,
    isStandalone,
    isIosBrowser: isIos && !isStandalone,
    isIosStandalone: isIos && isStandalone,
    isPreviewOverride: previewIos,
  };
}

export function readBrowserIosPwaEnvironment(): IosPwaEnvironment {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isIos: false,
      isStandalone: false,
      isIosBrowser: false,
      isIosStandalone: false,
      isPreviewOverride: false,
    };
  }

  const standaloneMediaMatch =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(display-mode: standalone)').matches
      : false;

  const nav = navigator as Navigator & { standalone?: boolean };

  return detectIosPwaEnvironment({
    userAgent: navigator.userAgent ?? '',
    platform: navigator.platform ?? '',
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standaloneMediaMatch,
    navigatorStandalone: Boolean(nav.standalone),
    search: window.location.search ?? '',
  });
}

export function readStoredIosChannelPreference(): IosPreferredChannel | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(IOS_CHANNEL_PREF_STORAGE_KEY);
    if (val === 'gmail' || val === 'pwa_push') {
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeStoredIosChannelPreference(
  channel: IosPreferredChannel,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(IOS_CHANNEL_PREF_STORAGE_KEY, channel);
  } catch {
    // Ignora storage bloqueado em aba privada restrita
  }
}

/**
 * Persiste a preferência de canal iOS localmente e, quando houver sessão autenticada
 * no Supabase, sincroniza com `profiles.ios_preferred_channel` via RPC oficial.
 */
export async function saveIosChannelPreference(
  channel: IosPreferredChannel,
  userId?: string | null,
): Promise<{ ok: boolean; synced: boolean }> {
  writeStoredIosChannelPreference(channel);

  const client = getSupabaseClient();
  if (!client) {
    return { ok: true, synced: false };
  }

  try {
    const { data: sessionData } = await client.auth.getSession();
    const activeUserId = userId ?? sessionData.session?.user?.id ?? null;
    if (!activeUserId) {
      return { ok: true, synced: false };
    }

    const { data, error } = await client.rpc('set_my_ios_channel_preference', {
      p_channel: channel,
    });

    if (!error && data && (data as { saved?: boolean }).saved) {
      try {
        window.localStorage.setItem(
          IOS_CHANNEL_SYNCED_STORAGE_KEY,
          `${activeUserId}:${channel}`,
        );
      } catch {
        // noop
      }
      return { ok: true, synced: true };
    }
    return { ok: true, synced: false };
  } catch {
    return { ok: true, synced: false };
  }
}

/**
 * Sincroniza uma escolha feita na tela de login assim que o perfil do usuário
 * é hidratado após autenticação.
 */
export async function syncPendingIosChannelPreference(
  userId: string,
  profileCurrentChannel?: 'gmail' | 'pwa_push' | null,
): Promise<void> {
  if (typeof window === 'undefined' || !userId) return;
  const env = readBrowserIosPwaEnvironment();

  // Se o usuário abriu como PWA instalado no iPhone, promove automaticamente para 'pwa_push'.
  // Preferência legada 'gmail' é ignorada: o canal de notificação é sempre Push PWA.
  const storedChannel = readStoredIosChannelPreference();
  const desiredChannel: IosPreferredChannel | null = env.isIosStandalone
    ? 'pwa_push'
    : storedChannel === 'gmail'
      ? null
      : storedChannel;

  if (!desiredChannel) return;
  if (profileCurrentChannel === desiredChannel) return;

  try {
    const marker = window.localStorage.getItem(IOS_CHANNEL_SYNCED_STORAGE_KEY);
    if (marker === `${userId}:${desiredChannel}`) return;
  } catch {
    // noop
  }

  await saveIosChannelPreference(desiredChannel, userId);
}
