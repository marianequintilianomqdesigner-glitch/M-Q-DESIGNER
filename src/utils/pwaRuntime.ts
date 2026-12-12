import { APP_VERSION } from '../config/appVersion';
import {
  PWA_INSTALL_SOURCE_KEY,
  PWA_INSTALLED_AT_KEY,
  PWA_INSTALLED_VERSION_KEY,
  type PwaInstallSource,
} from './pwa';

export interface DeferredInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface NavigatorWithPwa extends Navigator {
  readonly standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<readonly { readonly platform?: string }[]>;
}

export const PWA_STATE_CHANGE_EVENT = 'mq:pwa-install-state-changed';

let capturedDeferredPrompt: DeferredInstallPromptEvent | null = null;
let listenersInitialized = false;

export interface StandaloneSignals {
  readonly displayModeStandalone: boolean;
  readonly displayModeMinimalUi: boolean;
  readonly displayModeFullscreen: boolean;
  readonly displayModeWco: boolean;
  readonly navigatorStandalone: boolean;
  readonly referrer: string;
  readonly search: string;
}

/**
 * Avalia de forma pura se o aplicativo foi aberto no modo instalado (PWA),
 * cobrindo Android Chrome WebAPK, Samsung Internet, Edge, iOS Safari e Windows PWA.
 */
export function detectStandaloneDisplayMode(signals: StandaloneSignals): boolean {
  if (
    signals.displayModeStandalone ||
    signals.displayModeMinimalUi ||
    signals.displayModeFullscreen ||
    signals.displayModeWco ||
    signals.navigatorStandalone
  ) {
    return true;
  }

  if (signals.referrer.toLowerCase().startsWith('android-app://')) {
    return true;
  }

  if (signals.search) {
    try {
      const params = new URLSearchParams(signals.search);
      const source = params.get('source')?.toLowerCase();
      if (source === 'pwa' || params.get('pwa') === '1') {
        return true;
      }
    } catch {
      // Query inválida ignorada
    }
  }

  return false;
}

export function readLiveStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as NavigatorWithPwa;
  const matches = (query: string) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };

  return detectStandaloneDisplayMode({
    displayModeStandalone: matches('(display-mode: standalone)'),
    displayModeMinimalUi: matches('(display-mode: minimal-ui)'),
    displayModeFullscreen: matches('(display-mode: fullscreen)'),
    displayModeWco: matches('(display-mode: window-controls-overlay)'),
    navigatorStandalone: nav.standalone === true,
    referrer: typeof document !== 'undefined' ? document.referrer ?? '' : '',
    search: window.location?.search ?? '',
  });
}

export function readStoredInstallTimestamp(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(PWA_INSTALLED_AT_KEY);
  } catch {
    return null;
  }
}

export function readStoredInstallSource(): PwaInstallSource | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PWA_INSTALL_SOURCE_KEY);
    if (
      raw === 'native' ||
      raw === 'standalone' ||
      raw === 'manual' ||
      raw === 'related_apps'
    ) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function persistPwaInstallRecord(
  isoTimestamp: string,
  source: PwaInstallSource = 'native',
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PWA_INSTALLED_AT_KEY, isoTimestamp);
    window.localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
    window.localStorage.setItem(PWA_INSTALL_SOURCE_KEY, source);
  } catch {
    // Modo privado restrito
  }
  window.dispatchEvent(new CustomEvent(PWA_STATE_CHANGE_EVENT));
}

export function clearPersistedPwaInstallRecord(emitEvent = true): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PWA_INSTALLED_AT_KEY);
    window.localStorage.removeItem(PWA_INSTALLED_VERSION_KEY);
    window.localStorage.removeItem(PWA_INSTALL_SOURCE_KEY);
  } catch {
    // Modo privado restrito
  }
  if (emitEvent) {
    window.dispatchEvent(new CustomEvent(PWA_STATE_CHANGE_EVENT));
  }
}

export async function queryInstalledRelatedAppsCount(): Promise<number | null> {
  if (typeof window === 'undefined') return null;
  const nav = window.navigator as NavigatorWithPwa;
  if (typeof nav.getInstalledRelatedApps !== 'function') {
    return null;
  }
  try {
    const apps = await nav.getInstalledRelatedApps();
    if (!Array.isArray(apps)) return null;
    return apps.length;
  } catch {
    return null;
  }
}

export function getCapturedDeferredPrompt(): DeferredInstallPromptEvent | null {
  return capturedDeferredPrompt;
}

export function clearCapturedDeferredPrompt(): void {
  capturedDeferredPrompt = null;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PWA_STATE_CHANGE_EVENT));
  }
}

/**
 * Inicializa listeners globais o mais cedo possível (antes da tela de abertura / Splash),
 * impedindo que o evento `beforeinstallprompt` disparado no carregamento inicial seja perdido
 * e limpando registros obsoletos caso o usuário tenha desinstalado o aplicativo.
 */
export function initGlobalPwaListeners(): void {
  if (typeof window === 'undefined' || listenersInitialized) return;
  listenersInitialized = true;

  // Se abriu a partir do ícone instalado (standalone ou ?source=pwa), registra timestamp automaticamente
  if (readLiveStandaloneMode() && !readStoredInstallTimestamp()) {
    persistPwaInstallRecord(new Date().toISOString(), 'standalone');
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    capturedDeferredPrompt = event as DeferredInstallPromptEvent;
    // Se o navegador disparou `beforeinstallprompt` fora do modo standalone,
    // o aplicativo NÃO está instalado (ou acabou de ser desinstalado).
    if (!readLiveStandaloneMode() && readStoredInstallTimestamp()) {
      clearPersistedPwaInstallRecord(false);
    }
    window.dispatchEvent(new CustomEvent(PWA_STATE_CHANGE_EVENT));
  });

  window.addEventListener('appinstalled', () => {
    capturedDeferredPrompt = null;
    persistPwaInstallRecord(new Date().toISOString(), 'native');
  });
}
