import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ensureBrowserPushSubscription,
  resolvePublicVapidKey,
  silentlySyncDevicePushSubscription,
} from '../services/pushService';
import {
  clearPushDeviceVerified,
  markPushDeviceVerified,
  readPushDeviceCache,
  resolveSyncPushGateStatus,
  type SyncPushGateStatus,
} from '../utils/authPushGatePolicy';
import { readBrowserIosPwaEnvironment } from '../utils/iosPwaDetection';
import { compareVapidKeys } from '../utils/accessCodeOtp';
import { urlBase64ToUint8Array } from '../utils/pushNotifications';
import { toast } from '../utils/toastBus';

export type MandatoryPushStatus = SyncPushGateStatus;

export interface MandatoryPushGateOptions {
  /** Clientes sem Web Push podem receber o código por Gmail. */
  readonly allowGmailFallback?: boolean;
}

export interface MandatoryPushGateState {
  readonly status: MandatoryPushStatus;
  readonly isReady: boolean;
  /** Verdadeiro somente quando o cliente pode usar Gmail por falta de Push ou resgate. */
  readonly isGmailFallback: boolean;
  readonly allowGmailFallback: boolean;
  readonly isChecking: boolean;
  readonly isRequesting: boolean;
  readonly pulseHighlight: boolean;
  readonly isIosSafari: boolean;
  readonly iosGuideOpen: boolean;
  /** Exibido somente logo após ativar Push neste dispositivo, desaparecendo suavemente. */
  readonly showActivatedNotice: boolean;
  readonly activatedNoticeFading: boolean;
  readonly setIosGuideOpen: (open: boolean) => void;
  readonly activatePush: () => Promise<boolean>;
  readonly enableDeniedGmailRescue: () => void;
  readonly refreshStatus: () => Promise<MandatoryPushStatus>;
  readonly guardAction: () => boolean;
}

const BLOCKED_TOAST_MESSAGE =
  'Para continuar neste dispositivo, ative primeiro as notificações do Robô Push PWA e Gmail.';

const ACTIVATED_NOTICE_HOLD_MS = 2300;
const ACTIVATED_NOTICE_FADE_MS = 500;

function readInitialBrowserStatus(): MandatoryPushStatus {
  if (typeof window === 'undefined') {
    return 'checking';
  }
  const iosEnv = readBrowserIosPwaEnvironment();
  const hasNotificationApi = typeof Notification !== 'undefined';
  const permission: NotificationPermission | 'unsupported' = hasNotificationApi
    ? Notification.permission
    : 'unsupported';

  if (permission === 'denied' || permission === 'default') {
    clearPushDeviceVerified();
  }

  return resolveSyncPushGateStatus({
    isIosBrowser: iosEnv.isIosBrowser,
    hasNotificationApi,
    hasServiceWorker:
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    permission,
    deviceCache: permission === 'granted' ? readPushDeviceCache() : null,
  });
}

async function getActiveSwRegistration(
  timeoutMs = 4000,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.pushManager) {
      return existing;
    }
    const registered = await navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => null);
    if (registered?.pushManager) {
      return registered;
    }
    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise<null>((resolve) =>
        window.setTimeout(() => resolve(null), timeoutMs),
      ),
    ]);
    return ready?.pushManager ? ready : null;
  } catch {
    return null;
  }
}

async function evaluateAndCacheBrowserPushStatus(): Promise<MandatoryPushStatus> {
  if (typeof window === 'undefined') {
    return 'checking';
  }

  const iosEnv = readBrowserIosPwaEnvironment();
  if (iosEnv.isIosBrowser) {
    return 'ios_safari_required';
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

  const registration = await getActiveSwRegistration(1600);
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
        ensureBrowserPushSubscription(vapidKey).catch(() => null),
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 3500),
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

export function useMandatoryPushGate({
  allowGmailFallback = false,
}: MandatoryPushGateOptions = {}): MandatoryPushGateState {
  const [status, setStatus] = useState<MandatoryPushStatus>(() =>
    readInitialBrowserStatus(),
  );
  const [isRequesting, setIsRequesting] = useState(false);
  const [pulseHighlight, setPulseHighlight] = useState(false);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const [deniedGmailRescue, setDeniedGmailRescue] = useState(false);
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

    // Só executa a checagem assíncrona inicial uma única vez quando o navegador já está
    // com permissão 'granted' mas o aparelho ainda não foi marcado como verificado.
    if (statusRef.current === 'checking') {
      void evaluateAndCacheBrowserPushStatus().then((next) => {
        if (!active) return;
        setStatus(next);
      });
    }

    // Só revalida ao voltar para a aba se ainda NÃO estiver ativo (ex.: usuária foi nos ajustes liberar).
    // Uma vez verificado neste dispositivo, NUNCA fica re-verificando ao trocar de aba ou tela.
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

    const iosEnv = readBrowserIosPwaEnvironment();
    if (iosEnv.isIosBrowser) {
      setStatus('ios_safari_required');
      setIosGuideOpen(true);
      return false;
    }

    if (
      typeof window === 'undefined' ||
      typeof Notification === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setStatus('unsupported');
      toast.warning(
        'Este navegador não suporta Push PWA. Abra o aplicativo no Chrome, Edge ou Safari instalado na Tela de Início.',
      );
      return false;
    }

    setIsRequesting(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'denied') {
        clearPushDeviceVerified();
        setStatus('denied');
        toast.warning(
          'Permissão bloqueada no navegador. Libere as notificações nas configurações do site e tente novamente.',
        );
        return false;
      }

      if (permission !== 'granted') {
        clearPushDeviceVerified();
        setStatus('prompt');
        toast.info(
          'Autorize o envio de notificações no aviso do navegador para liberar o acesso.',
        );
        return false;
      }

      let subscriptionEndpoint: string | null = null;
      const vapidKey = await resolvePublicVapidKey();
      if (vapidKey) {
        const subscription = await Promise.race<PushSubscription | null>([
          ensureBrowserPushSubscription(vapidKey).catch(() => null),
          new Promise<null>((resolve) =>
            window.setTimeout(() => resolve(null), 5000),
          ),
        ]);
        if (!subscription?.endpoint) {
          setStatus('needs_subscription');
          toast.warning(
            'Não foi possível concluir a assinatura Push agora. Recarregue o aplicativo e toque em Ativar Notificações novamente.',
          );
          return false;
        }
        subscriptionEndpoint = subscription.endpoint;
      }

      // Persiste a validação única para este dispositivo
      markPushDeviceVerified(subscriptionEndpoint);

      // Vincula ao banco em segundo plano sem travar a UI
      void silentlySyncDevicePushSubscription().catch(() => false);

      setStatus('ready');
      setPulseHighlight(false);
      triggerActivatedNotice();
      toast.success(
        'Notificações Push ativadas! Acesso liberado neste dispositivo.',
      );
      return true;
    } catch {
      const fallbackStatus = await evaluateAndCacheBrowserPushStatus();
      setStatus(fallbackStatus);
      toast.error(
        'Não foi possível ativar as notificações Push neste momento. Tente novamente.',
      );
      return false;
    } finally {
      setIsRequesting(false);
    }
  }, [isRequesting, triggerActivatedNotice]);

  const enableDeniedGmailRescue = useCallback(() => {
    if (!allowGmailFallback) return;
    setDeniedGmailRescue(true);
    setPulseHighlight(false);
    toast.info(
      'Modo Gmail liberado! Você pode confirmar seu código de acesso agora mesmo pelo Gmail.',
    );
  }, [allowGmailFallback]);

  const guardAction = useCallback((): boolean => {
    if (
      allowGmailFallback &&
      (statusRef.current === 'unsupported' ||
        statusRef.current === 'ios_safari_required' ||
        (statusRef.current === 'denied' && deniedGmailRescue))
    ) {
      return true;
    }
    if (statusRef.current === 'ready') {
      // Verificação rápida em memória caso a permissão tenha sido revogada manualmente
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
  }, [allowGmailFallback, deniedGmailRescue, triggerPulse]);

  const isGmailFallback =
    allowGmailFallback &&
    (status === 'unsupported' ||
      status === 'ios_safari_required' ||
      (status === 'denied' && deniedGmailRescue));

  return {
    status,
    isReady: status === 'ready',
    isGmailFallback,
    allowGmailFallback,
    isChecking: status === 'checking',
    isRequesting,
    pulseHighlight,
    isIosSafari: status === 'ios_safari_required',
    iosGuideOpen,
    showActivatedNotice,
    activatedNoticeFading,
    setIosGuideOpen,
    activatePush,
    enableDeniedGmailRescue,
    refreshStatus,
    guardAction,
  };
}
