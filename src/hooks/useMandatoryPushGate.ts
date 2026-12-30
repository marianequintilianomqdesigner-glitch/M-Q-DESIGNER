import { useCallback, useEffect, useRef, useState } from 'react';
import {
  preloadPushPrerequisites,
  requestAndBindRealPushSubscription,
} from '../services/pushNotificationService';
import {
  ensureBrowserPushSubscription,
  resolvePublicVapidKey,
} from '../services/pushService';
import {
  clearPushDeviceVerified,
  markPushDeviceVerified,
  readPushDeviceCache,
  resolveSyncPushGateStatus,
  type SyncPushGateStatus,
} from '../utils/authPushGatePolicy';
import {
  readBrowserDevicePwaEnvironment,
  type DevicePwaEnvironment,
} from '../utils/devicePwaDetection';
import { compareVapidKeys } from '../utils/accessCodeOtp';
import { urlBase64ToUint8Array } from '../utils/pushNotifications';
import { toast } from '../utils/toastBus';

export type MandatoryPushStatus = SyncPushGateStatus;

export interface MandatoryPushGateState {
  readonly status: MandatoryPushStatus;
  readonly isReady: boolean;
  readonly isChecking: boolean;
  readonly isRequesting: boolean;
  readonly pulseHighlight: boolean;
  readonly isIosSafari: boolean;
  readonly isInAppBrowser: boolean;
  readonly inAppBrowserName: string | null;
  readonly deviceEnv: DevicePwaEnvironment;
  readonly lastError: string | null;
  readonly iosGuideOpen: boolean;
  /** Exibido somente logo após ativar Push neste dispositivo, desaparecendo suavemente. */
  readonly showActivatedNotice: boolean;
  readonly activatedNoticeFading: boolean;
  readonly setIosGuideOpen: (open: boolean) => void;
  readonly clearError: () => void;
  readonly activatePush: () => Promise<boolean>;
  readonly refreshStatus: () => Promise<MandatoryPushStatus>;
  readonly guardAction: () => boolean;
}

const BLOCKED_TOAST_MESSAGE =
  'Para continuar neste dispositivo, ative primeiro as notificações Push PWA.';

const ACTIVATED_NOTICE_HOLD_MS = 2300;
const ACTIVATED_NOTICE_FADE_MS = 500;

function readInitialBrowserStatus(): MandatoryPushStatus {
  if (typeof window === 'undefined') {
    return 'checking';
  }
  const deviceEnv = readBrowserDevicePwaEnvironment();
  const hasNotificationApi = typeof Notification !== 'undefined';
  const permission: NotificationPermission | 'unsupported' = hasNotificationApi
    ? Notification.permission
    : 'unsupported';

  if (permission === 'denied' || permission === 'default') {
    clearPushDeviceVerified();
  }

  return resolveSyncPushGateStatus({
    isIosBrowser: deviceEnv.isIOSBrowser,
    isInAppBrowser: deviceEnv.isInAppBrowser,
    hasNotificationApi,
    hasServiceWorker:
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    permission,
    deviceCache: permission === 'granted' ? readPushDeviceCache() : null,
  });
}

async function getActiveSwRegistration(
  timeoutMs = 4500,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker
      .getRegistration('/')
      .catch(() => navigator.serviceWorker.getRegistration().catch(() => undefined));
    if (existing?.active && existing.pushManager) {
      return existing;
    }
    const registered = await navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => null);
    if (registered?.active && registered.pushManager) {
      return registered;
    }
    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), timeoutMs),
      ),
    ]);
    return ready?.pushManager
      ? ready
      : registered?.pushManager
        ? registered
        : existing?.pushManager
          ? existing
          : null;
  } catch {
    return null;
  }
}

async function evaluateAndCacheBrowserPushStatus(): Promise<MandatoryPushStatus> {
  if (typeof window === 'undefined') {
    return 'checking';
  }

  const deviceEnv = readBrowserDevicePwaEnvironment();
  if (deviceEnv.isIOSBrowser) {
    return 'ios_safari_required';
  }

  if (deviceEnv.isInAppBrowser) {
    return 'in_app_browser';
  }

  if (
    typeof Notification === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return 'unsupported';
  }

  const permission = Notification.permission;
  if (permission === 'denied') {
    clearPushDeviceVerified();
    return 'denied';
  }

  if (permission !== 'granted') {
    clearPushDeviceVerified();
    return 'prompt';
  }

  // Já validado uma vez neste aparelho e permissão continua concedida: não revalida toda hora!
  const cached = readPushDeviceCache();
  if (cached?.verified) {
    return 'ready';
  }

  const registration = await getActiveSwRegistration(2200);
  if (registration?.pushManager) {
    const vapidKey = await resolvePublicVapidKey();
    const existingSub = await registration.pushManager
      .getSubscription()
      .catch(() => null);

    if (existingSub?.endpoint) {
      let vapidMatches = true;
      if (vapidKey && existingSub.options?.applicationServerKey) {
        try {
          const expectedBytes = urlBase64ToUint8Array(vapidKey);
          vapidMatches = compareVapidKeys(
            existingSub.options.applicationServerKey,
            expectedBytes,
          );
        } catch {
          vapidMatches = false;
        }
      }

      if (vapidMatches) {
        markPushDeviceVerified(existingSub.endpoint);
        return 'ready';
      }
    }

    if (vapidKey) {
      const createdSub = await Promise.race<PushSubscription | null>([
        ensureBrowserPushSubscription(vapidKey, 4500).catch(() => null),
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 5000),
        ),
      ]);
      if (createdSub?.endpoint) {
        markPushDeviceVerified(createdSub.endpoint);
        return 'ready';
      }
      return 'needs_subscription';
    }

    if (import.meta.env.DEV) {
      markPushDeviceVerified('dev-local');
      return 'ready';
    }
    return 'needs_subscription';
  }

  if (import.meta.env.DEV) {
    markPushDeviceVerified('dev-local');
    return 'ready';
  }
  return 'needs_subscription';
}

export function useMandatoryPushGate(): MandatoryPushGateState {
  const [deviceEnv] = useState<DevicePwaEnvironment>(() =>
    readBrowserDevicePwaEnvironment(),
  );
  const [status, setStatus] = useState<MandatoryPushStatus>(() =>
    readInitialBrowserStatus(),
  );
  const [isRequesting, setIsRequesting] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [pulseHighlight, setPulseHighlight] = useState(false);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const [showActivatedNotice, setShowActivatedNotice] = useState(false);
  const [activatedNoticeFading, setActivatedNoticeFading] = useState(false);

  const pulseTimerRef = useRef<number | null>(null);
  const noticeHoldTimerRef = useRef<number | null>(null);
  const noticeHideTimerRef = useRef<number | null>(null);
  const statusRef = useRef<MandatoryPushStatus>(status);
  statusRef.current = status;

  const clearNoticeTimers = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (noticeHoldTimerRef.current !== null) {
      window.clearTimeout(noticeHoldTimerRef.current);
      noticeHoldTimerRef.current = null;
    }
    if (noticeHideTimerRef.current !== null) {
      window.clearTimeout(noticeHideTimerRef.current);
      noticeHideTimerRef.current = null;
    }
  }, []);

  const triggerActivatedNotice = useCallback(() => {
    clearNoticeTimers();
    setShowActivatedNotice(true);
    setActivatedNoticeFading(false);
    if (typeof window !== 'undefined') {
      noticeHoldTimerRef.current = window.setTimeout(() => {
        setActivatedNoticeFading(true);
        noticeHoldTimerRef.current = null;
      }, ACTIVATED_NOTICE_HOLD_MS);
      noticeHideTimerRef.current = window.setTimeout(() => {
        setShowActivatedNotice(false);
        setActivatedNoticeFading(false);
        noticeHideTimerRef.current = null;
      }, ACTIVATED_NOTICE_HOLD_MS + ACTIVATED_NOTICE_FADE_MS);
    }
  }, [clearNoticeTimers]);

  const triggerPulse = useCallback(() => {
    setPulseHighlight(true);
    if (pulseTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(pulseTimerRef.current);
    }
    if (typeof window !== 'undefined') {
      pulseTimerRef.current = window.setTimeout(() => {
        setPulseHighlight(false);
        pulseTimerRef.current = null;
      }, 2500);
    }
  }, []);

  const refreshStatus = useCallback(async (): Promise<MandatoryPushStatus> => {
    setLastError(null);
    const previous = statusRef.current;
    const next = await evaluateAndCacheBrowserPushStatus();
    setStatus(next);
    if (previous !== 'ready' && next === 'ready') {
      setPulseHighlight(false);
      triggerActivatedNotice();
    }
    return next;
  }, [triggerActivatedNotice]);

  useEffect(() => {
    let active = true;

    // Pré-carrega silenciosamente o Service Worker e a chave VAPID ao montar,
    // evitando qualquer `await` antes de `Notification.requestPermission()` no clique.
    if (
      statusRef.current !== 'ios_safari_required' &&
      statusRef.current !== 'in_app_browser' &&
      statusRef.current !== 'unsupported'
    ) {
      void preloadPushPrerequisites();
    }

    // Só executa a checagem assíncrona inicial uma única vez quando o navegador já está
    // com permissão 'granted' mas o aparelho ainda não foi marcado como verificado.
    if (statusRef.current === 'checking') {
      void evaluateAndCacheBrowserPushStatus().then((next) => {
        if (!active) return;
        setStatus(next);
      });
    }

    // Só revalida ao voltar para a aba se ainda NÃO estiver ativo (ex.: usuária foi nos ajustes liberar).
    const handleReturnFromSettings = () => {
      if (document.visibilityState === 'hidden') return;
      if (statusRef.current === 'ready') {
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission !== 'granted'
        ) {
          clearPushDeviceVerified();
          setStatus(readInitialBrowserStatus());
        }
        return;
      }
      if (
        statusRef.current === 'denied' ||
        statusRef.current === 'prompt' ||
        statusRef.current === 'needs_subscription'
      ) {
        void evaluateAndCacheBrowserPushStatus().then((next) => {
          if (!active) return;
          setStatus(next);
          if (next === 'ready') {
            setLastError(null);
            setPulseHighlight(false);
            triggerActivatedNotice();
          }
        });
      }
    };

    window.addEventListener('focus', handleReturnFromSettings);
    document.addEventListener('visibilitychange', handleReturnFromSettings);

    let permissionStatus: PermissionStatus | null = null;
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((perm) => {
          if (!active) return;
          permissionStatus = perm;
          perm.onchange = () => {
            if (!active) return;
            if (perm.state !== 'granted') {
              clearPushDeviceVerified();
              setStatus(readInitialBrowserStatus());
              return;
            }
            const previous = statusRef.current;
            void evaluateAndCacheBrowserPushStatus().then((next) => {
              if (!active) return;
              setStatus(next);
              if (previous !== 'ready' && next === 'ready') {
                setLastError(null);
                setPulseHighlight(false);
                triggerActivatedNotice();
              }
            });
          };
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
      window.removeEventListener('focus', handleReturnFromSettings);
      document.removeEventListener('visibilitychange', handleReturnFromSettings);
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      clearNoticeTimers();
    };
  }, [clearNoticeTimers, triggerActivatedNotice]);

  const activatePush = useCallback(async (): Promise<boolean> => {
    if (isRequesting) return false;
    setLastError(null);

    // Invoca imediatamente requestAndBindRealPushSubscription() sem NENHUM `await`
    // prévio para garantir que `Notification.requestPermission()` dispare dentro do
    // gesto síncrono do usuário no Android Chrome e iOS Safari PWA.
    const activationPromise = requestAndBindRealPushSubscription();
    setIsRequesting(true);

    try {
      const result = await activationPromise;

      if (result.ok) {
        setLastError(null);
        setStatus('ready');
        setPulseHighlight(false);
        triggerActivatedNotice();
        toast.success(
          'Notificações Push ativadas! Acesso liberado neste aparelho.',
        );
        return true;
      }

      if (result.status === 'ios_install_required') {
        setStatus('ios_safari_required');
        setIosGuideOpen(true);
        return false;
      }

      if (result.status === 'in_app_browser') {
        setStatus('in_app_browser');
        setLastError(result.message);
        toast.warning(result.message);
        return false;
      }

      if (result.status === 'unsupported') {
        setStatus('unsupported');
        setLastError(result.message);
        toast.warning(result.message);
        return false;
      }

      if (result.status === 'denied') {
        setStatus('denied');
        setLastError(result.message);
        toast.warning(result.message);
        return false;
      }

      if (result.status === 'dismissed') {
        setStatus('prompt');
        setLastError(result.message);
        toast.info(result.message);
        return false;
      }

      // subscription_failed: exibe o motivo real visivelmente para o usuário
      const visibleError = result.errorDetail
        ? `${result.message} (${result.errorDetail})`
        : result.message;
      setStatus('needs_subscription');
      setLastError(visibleError);
      toast.error(result.message);
      return false;
    } catch (err) {
      const fallbackStatus = await evaluateAndCacheBrowserPushStatus();
      setStatus(fallbackStatus);
      const detail =
        err instanceof Error && err.message
          ? err.message
          : 'Erro inesperado ao ativar notificações Push.';
      setLastError(detail);
      toast.error(
        'Não foi possível ativar as notificações Push neste momento. Tente novamente.',
      );
      return false;
    } finally {
      setIsRequesting(false);
    }
  }, [isRequesting, triggerActivatedNotice]);

  const guardAction = useCallback((): boolean => {
    if (statusRef.current === 'ready') {
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission !== 'granted'
      ) {
        clearPushDeviceVerified();
        setStatus(readInitialBrowserStatus());
        triggerPulse();
        toast.warning(BLOCKED_TOAST_MESSAGE);
        return false;
      }
      return true;
    }
    triggerPulse();
    toast.warning(BLOCKED_TOAST_MESSAGE);
    return false;
  }, [triggerPulse]);

  return {
    status,
    isReady: status === 'ready',
    isChecking: status === 'checking',
    isRequesting,
    pulseHighlight,
    isIosSafari: status === 'ios_safari_required',
    isInAppBrowser: status === 'in_app_browser',
    inAppBrowserName: deviceEnv.inAppBrowserName,
    deviceEnv,
    lastError,
    iosGuideOpen,
    showActivatedNotice,
    activatedNoticeFading,
    setIosGuideOpen,
    clearError: () => setLastError(null),
    activatePush,
    refreshStatus,
    guardAction,
  };
}
