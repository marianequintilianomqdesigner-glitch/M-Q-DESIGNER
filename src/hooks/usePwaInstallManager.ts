import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '../config/appVersion';
import {
  detectDevicePlatform,
  evaluateInstallTargetClick,
  formatInstallDateTimeBR,
  PWA_INSTALL_SOURCE_KEY,
  PWA_INSTALLED_AT_KEY,
  resolveEffectivePwaInstallState,
  shouldTriggerSilentUpdate,
  type DevicePlatform,
  type InstallTargetPlatform,
  type PwaInstallSource,
} from '../utils/pwa';
import {
  clearCapturedDeferredPrompt,
  clearPersistedPwaInstallRecord,
  getCapturedDeferredPrompt,
  initGlobalPwaListeners,
  persistPwaInstallRecord,
  PWA_STATE_CHANGE_EVENT,
  queryInstalledRelatedAppsCount,
  readLiveStandaloneMode,
  readStoredInstallSource,
  readStoredInstallTimestamp,
} from '../utils/pwaRuntime';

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
  readonly resetInstallStateAndReinstall: (
    target?: InstallTargetPlatform,
  ) => Promise<void>;
  readonly reloadToPromptInstall: () => void;
  readonly confirmManualInstall: () => void;
  readonly dismissMismatch: () => void;
  readonly closeIosGuide: () => void;
  readonly closeInstalledStatusModal: () => void;
}

/**
 * Gerenciador inteligente de instalação PWA (Android, iOS, Windows):
 * - Mantém os 3 ícones (Android, iOS, Windows) sempre visíveis na barra.
 * - Detecta automaticamente quando o app foi desinstalado via `beforeinstallprompt`
 *   e `navigator.getInstalledRelatedApps()` (no carregamento e ao retornar à aba).
 * - Permite reinstalação imediata caso o usuário tenha desinstalado o app.
 * - Faz verificação silenciosa de novas versões via `/version.json`.
 */
export function usePwaInstallManager(): PwaInstallManagerState {
  const [platform] = useState<DevicePlatform>(() => {
    if (typeof window === 'undefined') return 'other';
    return detectDevicePlatform(
      window.navigator.userAgent,
      window.navigator.maxTouchPoints ?? 0,
    );
  });

  const relatedAppsCountRef = useRef<number | null>(null);

  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    readLiveStandaloneMode(),
  );
  const [installedAt, setInstalledAt] = useState<string | null>(() => {
    const standalone = readLiveStandaloneMode();
    const hasDeferred = Boolean(getCapturedDeferredPrompt());
    const stored = readStoredInstallTimestamp();
    const resolution = resolveEffectivePwaInstallState({
      isStandalone: standalone,
      hasDeferredPrompt: hasDeferred,
      hasStoredInstall: Boolean(stored),
      storedSource: readStoredInstallSource(),
      relatedAppsCount: null,
    });
    if (resolution.shouldClearStored) {
      clearPersistedPwaInstallRecord(false);
      return null;
    }
    if (standalone && !stored) {
      const nowIso = new Date().toISOString();
      persistPwaInstallRecord(nowIso, 'standalone');
      return nowIso;
    }
    return resolution.isInstalled ? stored : null;
  });

  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    const standalone = readLiveStandaloneMode();
    const hasDeferred = Boolean(getCapturedDeferredPrompt());
    const stored = readStoredInstallTimestamp();
    return resolveEffectivePwaInstallState({
      isStandalone: standalone,
      hasDeferredPrompt: hasDeferred,
      hasStoredInstall: Boolean(stored),
      storedSource: readStoredInstallSource(),
      relatedAppsCount: null,
    }).isInstalled;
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
    (
      target?: InstallTargetPlatform,
      openStatusModal = true,
      source: PwaInstallSource = 'native',
    ) => {
      const existing = readStoredInstallTimestamp();
      const iso = existing ?? new Date().toISOString();
      persistPwaInstallRecord(iso, source);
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

  const syncRuntimeState = useCallback(() => {
    const standalone = readLiveStandaloneMode();
    const hasDeferred = Boolean(getCapturedDeferredPrompt());
    const stored = readStoredInstallTimestamp();
    const storedSource = readStoredInstallSource();

    setIsStandalone(standalone);
    setCanNativePrompt(hasDeferred);

    const resolution = resolveEffectivePwaInstallState({
      isStandalone: standalone,
      hasDeferredPrompt: hasDeferred,
      hasStoredInstall: Boolean(stored),
      storedSource,
      relatedAppsCount: relatedAppsCountRef.current,
    });

    if (resolution.shouldClearStored) {
      clearPersistedPwaInstallRecord(false);
      setIsInstalled(false);
      setInstalledAt(null);
      setInstalledStatusModalOpen(false);
      return;
    }

    if (resolution.isInstalled) {
      setIsInstalled(true);
      if (!stored) {
        const nowIso = new Date().toISOString();
        const inferredSource: PwaInstallSource = standalone
          ? 'standalone'
          : 'related_apps';
        persistPwaInstallRecord(nowIso, inferredSource);
        setInstalledAt(nowIso);
      } else {
        setInstalledAt(stored);
      }
    } else {
      setIsInstalled(false);
      setInstalledAt(null);
      setInstalledStatusModalOpen(false);
    }
  }, []);

  const verifyInstalledRelatedApps = useCallback(async () => {
    const count = await queryInstalledRelatedAppsCount();
    if (count === null) return;
    relatedAppsCountRef.current = count;
    syncRuntimeState();
  }, [syncRuntimeState]);

  // Sincroniza estado com listeners globais (capturados antes do Splash), display-mode, storage e relatedApps
  useEffect(() => {
    if (typeof window === 'undefined') return;
    initGlobalPwaListeners();

    syncRuntimeState();
    void verifyInstalledRelatedApps();

    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === PWA_INSTALLED_AT_KEY ||
        event.key === PWA_INSTALL_SOURCE_KEY ||
        event.key === null
      ) {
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

    const handleVisibilityOrFocus = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      syncRuntimeState();
      void verifyInstalledRelatedApps();
    };

    window.addEventListener(PWA_STATE_CHANGE_EVENT, syncRuntimeState);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    for (const mql of mqlList) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', syncRuntimeState);
      }
    }

    return () => {
      window.removeEventListener(PWA_STATE_CHANGE_EVENT, syncRuntimeState);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      for (const mql of mqlList) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', syncRuntimeState);
        }
      }
    };
  }, [syncRuntimeState, verifyInstalledRelatedApps]);

  // Atualização silenciosa e automática ao iniciar, focar ou retornar à aba (/version.json?t=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const checkRemoteVersionSilently = async (forceCheck = false) => {
      const now = Date.now();
      if (!forceCheck && now - lastVersionCheckRef.current < 30_000) return;
      lastVersionCheckRef.current = now;

      try {
        const response = await fetch(`/version.json?t=${now}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return;
        const data = (await response.json()) as { version?: string };
        const remoteVersion = typeof data.version === 'string' ? data.version.trim() : '';
        if (shouldTriggerSilentUpdate(APP_VERSION, remoteVersion)) {
          // Evita recarregamentos em sequência: só tenta de novo após alguns segundos
          // se o bundle antigo ainda estiver rodando.
          const attemptKey = 'mq_pwa_update_attempt_v2';
          const retryIntervalMs = 15_000;
          try {
            const rawAttempt = window.sessionStorage.getItem(attemptKey);
            if (rawAttempt) {
              const attempt = JSON.parse(rawAttempt) as {
                from?: string;
                to?: string;
                at?: number;
              };
              if (
                attempt.from === APP_VERSION &&
                attempt.to === remoteVersion &&
                typeof attempt.at === 'number' &&
                now - attempt.at < retryIntervalMs
              ) {
                return;
              }
            }
            window.sessionStorage.setItem(
              attemptKey,
              JSON.stringify({
                from: APP_VERSION,
                to: remoteVersion,
                at: now,
              }),
            );
          } catch {
            // Segue com a atualização mesmo se sessionStorage estiver restrito
          }

          if ('caches' in window) {
            const cacheNames = await window.caches
              .keys()
              .catch(() => [] as string[]);
            await Promise.all(
              cacheNames
                .filter(
                  (name) =>
                    !name.includes('google-fonts') &&
                    !name.includes('gstatic-fonts'),
                )
                .map((name) => window.caches.delete(name).catch(() => false)),
            );
          }
          if ('serviceWorker' in navigator) {
            // Remove Service Workers antigos para garantir que o HTML novo venha da rede.
            try {
              const registrations = await navigator.serviceWorker
                .getRegistrations()
                .catch(() => [] as readonly ServiceWorkerRegistration[]);
              await Promise.all(
                registrations.map((registration) =>
                  registration.unregister().catch(() => false),
                ),
              );
            } catch {
              // Segue com o recarregamento mesmo sem acesso ao Service Worker
            }
          }
          window.location.reload();
        }
      } catch {
        // Silencioso em modo offline ou falha temporária de rede
      }
    };

    // Verifica imediatamente ao abrir o app/PWA para eliminar bundle antigo em cache
    void checkRemoteVersionSilently(true);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkRemoteVersionSilently(false);
      }
    };

    const handleFocus = () => {
      void checkRemoteVersionSilently(false);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  const triggerInstallFlow = useCallback(
    async (target: InstallTargetPlatform) => {
      if (target === 'ios') {
        setIosGuideOpen(true);
        return;
      }

      const promptEvent = getCapturedDeferredPrompt();
      if (promptEvent) {
        try {
          await promptEvent.prompt();
          const choice = await promptEvent.userChoice;
          if (choice.outcome === 'accepted') {
            markInstalledNow(target, true, 'native');
          } else {
            clearCapturedDeferredPrompt();
            setCanNativePrompt(false);
            setInstallFeedback(
              'Instalação cancelada. Você pode instalar novamente quando desejar.',
            );
          }
          return;
        } catch {
          clearCapturedDeferredPrompt();
          setCanNativePrompt(false);
        }
      }

      if (target === 'android') {
        setInstallFeedback(
          'Se você acabou de desinstalar o aplicativo, toque em "Recarregar e instalar" abaixo ou abra o menu (⋮) do Chrome Android e selecione "Instalar aplicativo".',
        );
      } else {
        setInstallFeedback(
          'Se você acabou de desinstalar o aplicativo, clique em "Recarregar e instalar" abaixo ou use o ícone de instalação na barra de endereços do Chrome/Edge.',
        );
      }
    },
    [markInstalledNow],
  );

  const handleInstallClick = useCallback(
    async (target: InstallTargetPlatform) => {
      setMismatchWarning(null);
      setInstallFeedback(null);

      const promptEvent = getCapturedDeferredPrompt();
      const liveStandalone = readLiveStandaloneMode();

      const isDesktopFallbackInstalled =
        (isInstalled || liveStandalone) &&
        !promptEvent &&
        platform === 'other' &&
        target === 'windows';

      const evaluation = evaluateInstallTargetClick(platform, target);
      if (!evaluation.compatible && !isDesktopFallbackInstalled) {
        setMismatchWarning(evaluation.message);
        return;
      }

      // Se o navegador já ofereceu `beforeinstallprompt` fora do modo standalone,
      // o aplicativo NÃO está instalado: limpa qualquer registro antigo e instala direto!
      if (!liveStandalone && promptEvent) {
        clearPersistedPwaInstallRecord(false);
        setIsInstalled(false);
        setInstalledAt(null);
        await triggerInstallFlow(target);
        return;
      }

      // Se o aplicativo realmente estiver instalado neste dispositivo, abrir a tela de status
      if (liveStandalone || isInstalled) {
        const existing = readStoredInstallTimestamp();
        if (!existing) {
          const nowIso = new Date().toISOString();
          persistPwaInstallRecord(
            nowIso,
            liveStandalone ? 'standalone' : 'native',
          );
          setInstalledAt(nowIso);
        }
        setInstalledPlatform(target);
        setInstalledStatusModalOpen(true);
        return;
      }

      await triggerInstallFlow(target);
    },
    [isInstalled, platform, triggerInstallFlow],
  );

  const resetInstallStateAndReinstall = useCallback(
    async (target?: InstallTargetPlatform) => {
      clearPersistedPwaInstallRecord(true);
      setIsInstalled(false);
      setInstalledAt(null);
      setInstalledStatusModalOpen(false);
      setMismatchWarning(null);
      setInstallFeedback(null);

      const resolvedTarget: InstallTargetPlatform =
        target ??
        installedPlatform ??
        (platform === 'android' || platform === 'ios' || platform === 'windows'
          ? platform
          : 'windows');

      await triggerInstallFlow(resolvedTarget);
    },
    [installedPlatform, platform, triggerInstallFlow],
  );

  const reloadToPromptInstall = useCallback(() => {
    clearPersistedPwaInstallRecord(false);
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }, []);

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
    resetInstallStateAndReinstall,
    reloadToPromptInstall,
    confirmManualInstall: () => markInstalledNow(undefined, true, 'manual'),
    dismissMismatch: () => {
      setMismatchWarning(null);
      setInstallFeedback(null);
    },
    closeIosGuide: () => setIosGuideOpen(false),
    closeInstalledStatusModal: () => setInstalledStatusModalOpen(false),
  };
}
