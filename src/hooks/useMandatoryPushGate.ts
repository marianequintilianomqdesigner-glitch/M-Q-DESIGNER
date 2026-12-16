import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ensureBrowserPushSubscription,
  resolvePublicVapidKey,
  silentlySyncDevicePushSubscription,
} from '../services/pushService';
import { readBrowserIosPwaEnvironment } from '../utils/iosPwaDetection';
import { toast } from '../utils/toastBus';

export type MandatoryPushStatus =
  | 'checking'
  | 'ready'
  | 'prompt'
  | 'needs_subscription'
  | 'denied'
  | 'ios_safari_required'
  | 'unsupported';

export interface MandatoryPushGateState {
  readonly status: MandatoryPushStatus;
  readonly isReady: boolean;
  readonly isChecking: boolean;
  readonly isRequesting: boolean;
  readonly pulseHighlight: boolean;
  readonly isIosSafari: boolean;
  readonly iosGuideOpen: boolean;
  readonly setIosGuideOpen: (open: boolean) => void;
  readonly activatePush: () => Promise<boolean>;
  readonly refreshStatus: () => Promise<MandatoryPushStatus>;
  readonly guardAction: () => boolean;
}

const BLOCKED_TOAST_MESSAGE =
  'Ative as notificações Push deste dispositivo para liberar o acesso.';

async function getActiveSwRegistration(
  timeoutMs = 2000,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.pushManager) {
      return existing;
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

async function evaluateBrowserPushStatus(): Promise<MandatoryPushStatus> {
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
    return 'denied';
  }

  if (permission !== 'granted') {
    return 'prompt';
  }

  const registration = await getActiveSwRegistration(1800);
  if (registration?.pushManager) {
    const existingSub = await registration.pushManager
      .getSubscription()
      .catch(() => null);
    if (existingSub?.endpoint) {
      return 'ready';
    }

    const vapidKey = await resolvePublicVapidKey();
    if (vapidKey) {
      const createdSub = await Promise.race<PushSubscription | null>([
        ensureBrowserPushSubscription(vapidKey).catch(() => null),
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 3500),
        ),
      ]);
      if (createdSub?.endpoint) {
        return 'ready';
      }
      return 'needs_subscription';
    }

    // Em desenvolvimento local sem VAPID configurado, permissão concedida libera o fluxo
    if (import.meta.env.DEV) {
      return 'ready';
    }
    return 'needs_subscription';
  }

  if (import.meta.env.DEV) {
    return 'ready';
  }
  return 'needs_subscription';
}

export function useMandatoryPushGate(): MandatoryPushGateState {
  const [status, setStatus] = useState<MandatoryPushStatus>('checking');
  const [isRequesting, setIsRequesting] = useState(false);
  const [pulseHighlight, setPulseHighlight] = useState(false);
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const pulseTimerRef = useRef<number | null>(null);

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
    const next = await evaluateBrowserPushStatus();
    setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    let active = true;
    void evaluateBrowserPushStatus().then((next) => {
      if (active) setStatus(next);
    });

    const handleVisibilityOrFocus = () => {
      void evaluateBrowserPushStatus().then((next) => {
        if (active) setStatus(next);
      });
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    let permissionStatus: PermissionStatus | null = null;
    if (navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((perm) => {
          if (!active) return;
          permissionStatus = perm;
          perm.onchange = handleVisibilityOrFocus;
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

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
        setStatus('denied');
        toast.warning(
          'Permissão bloqueada no navegador. Libere as notificações nas configurações do site e tente novamente.',
        );
        return false;
      }

      if (permission !== 'granted') {
        setStatus('prompt');
        toast.info(
          'Autorize o envio de notificações no aviso do navegador para liberar o acesso.',
        );
        return false;
      }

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
      }

      // Se já houver sessão ativa, vincula imediatamente ao banco
      await silentlySyncDevicePushSubscription().catch(() => false);

      const finalStatus = await evaluateBrowserPushStatus();
      setStatus(finalStatus);

      if (finalStatus === 'ready') {
        setPulseHighlight(false);
        toast.success(
          'Notificações Push ativadas! Acesso liberado neste dispositivo.',
        );
        return true;
      }

      toast.warning(
        'Permissão concedida, mas o serviço de notificações ainda está iniciando. Toque novamente em instantes.',
      );
      return false;
    } catch {
      const fallbackStatus = await evaluateBrowserPushStatus();
      setStatus(fallbackStatus);
      toast.error(
        'Não foi possível ativar as notificações Push neste momento. Tente novamente.',
      );
      return false;
    } finally {
      setIsRequesting(false);
    }
  }, [isRequesting]);

  const guardAction = useCallback((): boolean => {
    if (status === 'ready') {
      return true;
    }
    triggerPulse();
    toast.warning(BLOCKED_TOAST_MESSAGE);
    return false;
  }, [status, triggerPulse]);

  return {
    status,
    isReady: status === 'ready',
    isChecking: status === 'checking',
    isRequesting,
    pulseHighlight,
    isIosSafari: status === 'ios_safari_required',
    iosGuideOpen,
    setIosGuideOpen,
    activatePush,
    refreshStatus,
    guardAction,
  };
}
