import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '../config/appVersion';
import {
  detectDevicePlatform,
  evaluateInstallTargetClick,
  formatInstallDateTimeBR,
  PWA_INSTALLED_AT_KEY,
  PWA_INSTALLED_VERSION_KEY,
  shouldTriggerSilentUpdate,
  type DevicePlatform,
  type InstallTargetPlatform,
} from '../utils/pwa';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface NavigatorWithPwa extends Navigator {
  readonly standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<readonly { readonly platform?: string }[]>;
}

function readIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as NavigatorWithPwa;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true
  );
}

function readStoredInstallTimestamp(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(PWA_INSTALLED_AT_KEY);
  } catch {
    return null;
  }
}

function persistInstallRecord(isoTimestamp: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PWA_INSTALLED_AT_KEY, isoTimestamp);
    window.localStorage.setItem(PWA_INSTALLED_VERSION_KEY, APP_VERSION);
  } catch {
    // Storage indisponível (modo privado restrito)
  }
}

export interface PwaInstallManagerState {
  readonly platform: DevicePlatform;
  readonly isStandalone: boolean;
  readonly isInstalled: boolean;
  readonly installedAt: string | null;
  readonly installedAtFormatted: string;
  readonly appVersion: string;
  readonly canNativePrompt: boolean;
  readonly mismatchWarning: string | null;
  readonly installFeedback: string | null;
  readonly iosGuideOpen: boolean;
  readonly handleInstallClick: (target: InstallTargetPlatform) => Promise<void>;
  readonly dismissMismatch: () => void;
  readonly closeIosGuide: () => void;
}

/**
 * Gerenciador inteligente de instalação PWA (Android, iOS, Windows) +
 * verificação silenciosa de novas versões via `/version.json?t=...` e Service Worker.
 */
export function usePwaInstallManager(): PwaInstallManagerState {
  const [platform] = useState<DevicePlatform>(() => {
    if (typeof window === 'undefined') return 'other';
    return detectDevicePlatform(
      window.navigator.userAgent,
      window.navigator.maxTouchPoints ?? 0,
    );
  });

  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    readIsStandalone(),
  );
  const [installedAt, setInstalledAt] = useState<string | null>(() => {
    const stored = readStoredInstallTimestamp();
    if (stored) return stored;
    if (readIsStandalone()) {
      const nowIso = new Date().toISOString();
      persistInstallRecord(nowIso);
      return nowIso;
    }
    return null;
  });
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    return readIsStandalone() || Boolean(readStoredInstallTimestamp());
  });

  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const [canNativePrompt, setCanNativePrompt] = useState<boolean>(false);
  const [mismatchWarning, setMismatchWarning] = useState<string | null>(null);
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);
  const [iosGuideOpen, setIosGuideOpen] = useState<boolean>(false);
  const lastVersionCheckRef = useRef<number>(0);

  // Detecta instalação existente via standalone, appinstalled, beforeinstallprompt e getInstalledRelatedApps
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const standaloneMql = window.matchMedia('(display-mode: standalone)');
    const syncStandalone = () => {
      const standalone = readIsStandalone();
      setIsStandalone(standalone);
      if (standalone) {
        setIsInstalled(true);
        const existing = readStoredInstallTimestamp();
        if (!existing) {
          const nowIso = new Date().toISOString();
          persistInstallRecord(nowIso);
          setInstalledAt(nowIso);
        } else {
          setInstalledAt(existing);
        }
      }
    };

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      deferredPromptRef.current = event as BeforeInstallPromptEvent;
      setCanNativePrompt(true);
    };

    const handleAppInstalled = () => {
      const nowIso = new Date().toISOString();
      persistInstallRecord(nowIso);
      deferredPromptRef.current = null;
      setCanNativePrompt(false);
      setInstalledAt(nowIso);
      setIsInstalled(true);
      setMismatchWarning(null);
      setInstallFeedback(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    if (typeof standaloneMql.addEventListener === 'function') {
      standaloneMql.addEventListener('change', syncStandalone);
    }

    const nav = window.navigator as NavigatorWithPwa;
    if (typeof nav.getInstalledRelatedApps === 'function') {
      void nav
        .getInstalledRelatedApps()
        .then((apps) => {
          if (Array.isArray(apps) && apps.length > 0) {
            setIsInstalled(true);
            const existing = readStoredInstallTimestamp();
            if (!existing) {
              const nowIso = new Date().toISOString();
              persistInstallRecord(nowIso);
              setInstalledAt(nowIso);
            }
          }
        })
        .catch(() => undefined);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (typeof standaloneMql.removeEventListener === 'function') {
        standaloneMql.removeEventListener('change', syncStandalone);
      }
    };
  }, []);

  // Atualização silenciosa e automática ao focar ou retornar à aba (/version.json?t=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const checkRemoteVersionSilently = async () => {
      const now = Date.now();
      if (now - lastVersionCheckRef.current < 30_000) return;
      lastVersionCheckRef.current = now;

      try {
        const response = await fetch(`/version.json?t=${now}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return;
        const data = (await response.json()) as { version?: string };
        if (shouldTriggerSilentUpdate(APP_VERSION, data.version)) {
          if ('serviceWorker' in navigator) {
            const registration = await navigator.serviceWorker
              .getRegistration()
              .catch(() => undefined);
            if (registration) {
              await registration.update().catch(() => undefined);
            }
          }
          window.location.reload();
        }
      } catch {
        // Silencioso em modo offline ou falha temporária de rede
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkRemoteVersionSilently();
      }
    };

    const handleFocus = () => {
      void checkRemoteVersionSilently();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  const handleInstallClick = useCallback(
    async (target: InstallTargetPlatform) => {
      setMismatchWarning(null);
      setInstallFeedback(null);

      const evaluation = evaluateInstallTargetClick(platform, target);
      if (!evaluation.compatible) {
        setMismatchWarning(evaluation.message);
        return;
      }

      if (evaluation.action === 'ios_guide') {
        setIosGuideOpen(true);
        return;
      }

      // Android ou Windows: dispara prompt nativo do navegador quando disponível
      const promptEvent = deferredPromptRef.current;
      if (promptEvent) {
        try {
          await promptEvent.prompt();
          const choice = await promptEvent.userChoice;
          if (choice.outcome === 'accepted') {
            const nowIso = new Date().toISOString();
            persistInstallRecord(nowIso);
            setInstalledAt(nowIso);
            setIsInstalled(true);
            deferredPromptRef.current = null;
            setCanNativePrompt(false);
          } else {
            setInstallFeedback(
              'Instalação cancelada. Você pode instalar novamente quando desejar.',
            );
          }
          return;
        } catch {
          // Segue para instrução direta abaixo
        }
      }

      if (target === 'android') {
        setInstallFeedback(
          'No Chrome Android, toque no menu (⋮) no canto superior direito e selecione "Instalar aplicativo" ou "Adicionar à tela inicial".',
        );
      } else {
        setInstallFeedback(
          'No Edge ou Chrome no Windows, clique no ícone de instalação na barra de endereços e confirme "Instalar".',
        );
      }
    },
    [platform],
  );

  return {
    platform,
    isStandalone,
    isInstalled,
    installedAt,
    installedAtFormatted: formatInstallDateTimeBR(installedAt),
    appVersion: APP_VERSION,
    canNativePrompt,
    mismatchWarning,
    installFeedback,
    iosGuideOpen,
    handleInstallClick,
    dismissMismatch: () => {
      setMismatchWarning(null);
      setInstallFeedback(null);
    },
    closeIosGuide: () => setIosGuideOpen(false),
  };
}
