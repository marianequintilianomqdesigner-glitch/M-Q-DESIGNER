import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '../config/appVersion';
import {
  detectDevicePlatform,
  evaluateInstallTargetClick,
  formatInstallDateTimeBR,
  PWA_INSTALLED_AT_KEY,
  shouldTriggerSilentUpdate,
  type DevicePlatform,
  type InstallTargetPlatform,
} from '../utils/pwa';
import {
  clearCapturedDeferredPrompt,
  getCapturedDeferredPrompt,
  initGlobalPwaListeners,
  persistPwaInstallRecord,
  PWA_STATE_CHANGE_EVENT,
  readLiveStandaloneMode,
  readStoredInstallTimestamp,
} from '../utils/pwaRuntime';

interface NavigatorWithPwa extends Navigator {
  getInstalledRelatedApps?: () => Promise<readonly { readonly platform?: string }[]>;
}

export interface PwaInstallManagerState {
  readonly platform: DevicePlatform;
  readonly isStandalone: boolean;
  readonly isInstalled: boolean;
  readonly installedAt: string | null;
  readonly installedAtFormatted: string;
  readonly installedPlatform: InstallTargetPlatform | null;
  readonly appVersion: string;
  readonly canNativePrompt: boolean;
  readonly mismatchWarning: string | null;
  readonly installFeedback: string | null;
  readonly iosGuideOpen: boolean;
  readonly installedStatusModalOpen: boolean;
  readonly handleInstallClick: (target: InstallTargetPlatform) => Promise<void>;
  readonly confirmManualInstall: () => void;
  readonly dismissMismatch: () => void;
  readonly closeIosGuide: () => void;
  readonly closeInstalledStatusModal: () => void;
}

/**
 * Gerenciador inteligente de instalação PWA (Android, iOS, Windows):
 * - Mantém os 3 ícones (Android, iOS, Windows) sempre visíveis na barra.
 * - Ao clicar no ícone do sistema operacional instalado, abre a tela de status
 *   exibindo "Aplicativo Instalado", data, hora e versão.
 * - Também faz verificação silenciosa de novas versões via `/version.json`.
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
    readLiveStandaloneMode(),
  );
  const [installedAt, setInstalledAt] = useState<string | null>(() => {
    const stored = readStoredInstallTimestamp();
    if (stored) return stored;
    if (readLiveStandaloneMode()) {
      const nowIso = new Date().toISOString();
      persistPwaInstallRecord(nowIso);
      return nowIso;
    }
    return null;
  });
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    return readLiveStandaloneMode() || Boolean(readStoredInstallTimestamp());
  });
  const [installedPlatform, setInstalledPlatform] =
    useState<InstallTargetPlatform | null>(() =>
      platform === 'android' || platform === 'ios' || platform === 'windows'
        ? platform
        : null,
    );
  const [canNativePrompt, setCanNativePrompt] = useState<boolean>(() =>
    Boolean(getCapturedDeferredPrompt()),
  );
  const [mismatchWarning, setMismatchWarning] = useState<string | null>(null);
  const [installFeedback, setInstallFeedback] = useState<string | null>(null);
  const [iosGuideOpen, setIosGuideOpen] = useState<boolean>(false);
  const [installedStatusModalOpen, setInstalledStatusModalOpen] =
    useState<boolean>(false);
  const lastVersionCheckRef = useRef<number>(0);

  const markInstalledNow = useCallback(
    (target?: InstallTargetPlatform, openStatusModal = true) => {
      const existing = readStoredInstallTimestamp();
      const iso = existing ?? new Date().toISOString();
      if (!existing) {
        persistPwaInstallRecord(iso);
      }
      clearCapturedDeferredPrompt();
      setInstalledAt(iso);
      setIsInstalled(true);
      if (target) {
        setInstalledPlatform(target);
      } else if (
        platform === 'android' ||
        platform === 'ios' ||
        platform === 'windows'
      ) {
        setInstalledPlatform(platform);
      }
      setCanNativePrompt(false);
      setMismatchWarning(null);
      setInstallFeedback(null);
      setIosGuideOpen(false);
      if (openStatusModal) {
        setInstalledStatusModalOpen(true);
      }
    },
    [platform],
  );

  // Sincroniza estado com listeners globais (capturados antes do Splash), display-mode e storage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    initGlobalPwaListeners();

    const syncRuntimeState = () => {
      const standalone = readLiveStandaloneMode();
      setIsStandalone(standalone);
      setCanNativePrompt(Boolean(getCapturedDeferredPrompt()));

      const stored = readStoredInstallTimestamp();
      if (standalone) {
        setIsInstalled(true);
        if (!stored) {
          const nowIso = new Date().toISOString();
          persistPwaInstallRecord(nowIso);
          setInstalledAt(nowIso);
        } else {
          setInstalledAt(stored);
        }
      } else if (stored) {
        setIsInstalled(true);
        setInstalledAt(stored);
      }
    };

    syncRuntimeState();

    const handleStorage = (event: StorageEvent) => {
      if (event.key === PWA_INSTALLED_AT_KEY || event.key === null) {
        syncRuntimeState();
      }
    };

    const mqlList = [
      '(display-mode: standalone)',
      '(display-mode: minimal-ui)',
      '(display-mode: fullscreen)',
      '(display-mode: window-controls-overlay)',
    ]
      .map((query) => {
        try {
          return window.matchMedia(query);
        } catch {
          return null;
        }
      })
      .filter((mql): mql is MediaQueryList => Boolean(mql));

    window.addEventListener(PWA_STATE_CHANGE_EVENT, syncRuntimeState);
    window.addEventListener('storage', handleStorage);
    for (const mql of mqlList) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', syncRuntimeState);
      }
    }

    const nav = window.navigator as NavigatorWithPwa;
    if (typeof nav.getInstalledRelatedApps === 'function') {
      void nav
        .getInstalledRelatedApps()
        .then((apps) => {
          if (Array.isArray(apps) && apps.length > 0) {
            markInstalledNow(undefined, false);
          }
        })
        .catch(() => undefined);
    }

    return () => {
      window.removeEventListener(PWA_STATE_CHANGE_EVENT, syncRuntimeState);
      window.removeEventListener('storage', handleStorage);
      for (const mql of mqlList) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', syncRuntimeState);
        }
      }
    };
  }, [markInstalledNow]);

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

      const isDesktopFallbackInstalled =
        (isInstalled || isStandalone) &&
        platform === 'other' &&
        target === 'windows';

      const evaluation = evaluateInstallTargetClick(platform, target);
      if (!evaluation.compatible && !isDesktopFallbackInstalled) {
        setMismatchWarning(evaluation.message);
        return;
      }

      // Se o aplicativo já estiver instalado neste dispositivo, abrir a tela de status instalado
      if (isInstalled || isStandalone) {
        const existing = readStoredInstallTimestamp();
        if (!existing) {
          const nowIso = new Date().toISOString();
          persistPwaInstallRecord(nowIso);
          setInstalledAt(nowIso);
        }
        setInstalledPlatform(target);
        setInstalledStatusModalOpen(true);
        return;
      }

      if (evaluation.compatible && evaluation.action === 'ios_guide') {
        setIosGuideOpen(true);
        return;
      }

      // Android ou Windows: usa o prompt nativo capturado desde o início da página
      const promptEvent = getCapturedDeferredPrompt();
      if (promptEvent) {
        try {
          await promptEvent.prompt();
          const choice = await promptEvent.userChoice;
          if (choice.outcome === 'accepted') {
            markInstalledNow(target, true);
          } else {
            setInstallFeedback(
              'Instalação cancelada. Você pode instalar novamente quando desejar.',
            );
          }
          return;
        } catch {
          // Segue para instrução direta + botão de confirmação abaixo
        }
      }

      if (target === 'android') {
        setInstallFeedback(
          'No Chrome Android, toque no menu (⋮) no canto superior direito e selecione "Instalar aplicativo" ou "Adicionar à tela inicial". Se o aplicativo já estiver instalado neste aparelho, confirme abaixo.',
        );
      } else {
        setInstallFeedback(
          'No Edge ou Chrome no Windows, clique no ícone de instalação na barra de endereços e confirme "Instalar". Se já instalou, confirme abaixo.',
        );
      }
    },
    [isInstalled, isStandalone, markInstalledNow, platform],
  );

  return {
    platform,
    isStandalone,
    isInstalled,
    installedAt,
    installedAtFormatted: formatInstallDateTimeBR(installedAt),
    installedPlatform,
    appVersion: APP_VERSION,
    canNativePrompt,
    mismatchWarning,
    installFeedback,
    iosGuideOpen,
    installedStatusModalOpen,
    handleInstallClick,
    confirmManualInstall: () => markInstalledNow(undefined, true),
    dismissMismatch: () => {
      setMismatchWarning(null);
      setInstallFeedback(null);
    },
    closeIosGuide: () => setIosGuideOpen(false),
    closeInstalledStatusModal: () => setInstalledStatusModalOpen(false),
  };
}
