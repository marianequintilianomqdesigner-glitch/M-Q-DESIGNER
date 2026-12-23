import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoDismiss } from './useAutoDismiss';
import { getSupabaseClient } from '../lib/supabase';
import { getRealtimeNotificationsStatus } from '../services/notificationsService';
import {
  dispatchPushNotification,
  ensureBrowserPushSubscription,
  resolvePublicVapidKey,
} from '../services/pushService';
import { toast } from '../utils/toastBus';
import {
  applyCategoryOptionToggle,
  DEFAULT_PUSH_PREFERENCES,
  detectPushDeviceType,
  getDefaultDeviceLabel,
  getOrCreateDeviceFingerprint,
  getPushCategoryOptionsForRole,
  normalizePushPreferences,
  type PushCategoryOption,
  type PushDeviceType,
  type PushPreferencesMap,
} from '../utils/pushNotifications';

export type BrowserNotificationPermission =
  | 'default'
  | 'granted'
  | 'denied'
  | 'unsupported';

interface PreviewPushState {
  readonly isSubscribed: boolean;
  readonly isEnabled: boolean;
  readonly soundEnabled: boolean;
  readonly preferences: PushPreferencesMap;
}

const PREVIEW_PUSH_STORAGE_PREFIX = 'mq_push_preview_state_v1_';

function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    nav.standalone === true
  );
}

function readBrowserPermission(): BrowserNotificationPermission {
  if (typeof window === 'undefined') return 'unsupported';
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

function encodeSubscriptionKey(key: ArrayBuffer | null): string {
  if (!key) return '';
  const bytes = new Uint8Array(key);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function readPreviewState(userId: string): PreviewPushState {
  if (typeof window === 'undefined') {
    return {
      isSubscribed: false,
      isEnabled: false,
      soundEnabled: true,
      preferences: { ...DEFAULT_PUSH_PREFERENCES },
    };
  }
  try {
    const raw = window.localStorage.getItem(
      `${PREVIEW_PUSH_STORAGE_PREFIX}${userId}`,
    );
    if (!raw) {
      return {
        isSubscribed: false,
        isEnabled: false,
        soundEnabled: true,
        preferences: { ...DEFAULT_PUSH_PREFERENCES },
      };
    }
    const parsed = JSON.parse(raw) as Partial<PreviewPushState>;
    return {
      isSubscribed: Boolean(parsed.isSubscribed),
      isEnabled: Boolean(parsed.isEnabled),
      soundEnabled: parsed.soundEnabled !== false,
      preferences: normalizePushPreferences(parsed.preferences),
    };
  } catch {
    return {
      isSubscribed: false,
      isEnabled: false,
      soundEnabled: true,
      preferences: { ...DEFAULT_PUSH_PREFERENCES },
    };
  }
}

function writePreviewState(userId: string, next: PreviewPushState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${PREVIEW_PUSH_STORAGE_PREFIX}${userId}`,
      JSON.stringify(next),
    );
  } catch {
    // Silencioso caso storage esteja bloqueado
  }
}

export interface UsePushNotificationsParams {
  readonly userId: string;
  readonly isStaff: boolean;
  readonly adminSessionToken?: string | null;
}

export type ServiceWorkerDiagnosticStatus =
  | 'active'
  | 'registering'
  | 'unavailable';

export type VapidDiagnosticStatus = 'configured' | 'local_only' | 'checking';

export interface UsePushNotificationsResult {
  readonly deviceFingerprint: string;
  readonly deviceType: PushDeviceType;
  readonly deviceLabel: string;
  readonly permission: BrowserNotificationPermission;
  readonly supportsWebPush: boolean;
  readonly isIosSafariPromptRequired: boolean;
  readonly isPreviewMode: boolean;
  readonly swStatus: ServiceWorkerDiagnosticStatus;
  readonly vapidStatus: VapidDiagnosticStatus;
  readonly realtimeStatus: 'connected' | 'local';
  readonly isSubscribed: boolean;
  readonly isEnabled: boolean;
  readonly soundEnabled: boolean;
  readonly preferences: PushPreferencesMap;
  readonly categoryOptions: readonly PushCategoryOption[];
  readonly loading: boolean;
  readonly busy: boolean;
  readonly feedback: string | null;
  readonly error: string | null;
  readonly clearMessages: () => void;
  readonly enableOnThisDevice: () => Promise<void>;
  readonly toggleEnabled: (next: boolean) => Promise<void>;
  readonly toggleSound: (next: boolean) => Promise<void>;
  readonly toggleCategory: (
    option: PushCategoryOption,
    next: boolean,
  ) => Promise<void>;
  readonly disableAndRemove: () => Promise<void>;
  readonly sendTestNotification: () => Promise<void>;
}

/**
 * Hook de gerenciamento de notificações Web Push reais por dispositivo.
 * - NUNCA chama Notification.requestPermission() automaticamente ao montar.
 * - Persiste inscrição e preferências por device_fingerprint no Supabase via RPCs oficiais.
 * - Suporta modo prévia local sem Supabase para testes de fluxo completos.
 */
export function usePushNotifications({
  userId,
  isStaff,
  adminSessionToken = null,
}: UsePushNotificationsParams): UsePushNotificationsResult {
  const deviceFingerprint = useMemo(() => getOrCreateDeviceFingerprint(), []);
  const deviceType = useMemo(
    () =>
      detectPushDeviceType(
        typeof navigator !== 'undefined' ? navigator.userAgent : '',
        isStandaloneDisplayMode(),
      ),
    [],
  );
  const deviceLabel = useMemo(
    () => getDefaultDeviceLabel(deviceType),
    [deviceType],
  );
  const categoryOptions = useMemo(
    () => getPushCategoryOptionsForRole(isStaff),
    [isStaff],
  );

  const supportsWebPush =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined';

  const isIosSafariPromptRequired = deviceType === 'ios_web';
  const isPreviewMode = !getSupabaseClient();

  const [permission, setPermission] = useState<BrowserNotificationPermission>(
    () => (isPreviewMode ? 'default' : readBrowserPermission()),
  );
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [isEnabled, setIsEnabled] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [preferences, setPreferences] = useState<PushPreferencesMap>({
    ...DEFAULT_PUSH_PREFERENCES,
  });
  const [activeEndpoint, setActiveEndpoint] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [swStatus, setSwStatus] = useState<ServiceWorkerDiagnosticStatus>(() =>
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? 'registering'
      : 'unavailable',
  );
  const [vapidStatus, setVapidStatus] =
    useState<VapidDiagnosticStatus>('checking');
  const [realtimeStatus, setRealtimeStatus] = useState<'connected' | 'local'>(
    () => getRealtimeNotificationsStatus(),
  );

  useAutoDismiss(feedback, () => setFeedback(null));
  useAutoDismiss(error, () => setError(null), 6000);

  // Diagnóstico leve do Service Worker, chave pública VAPID e canal Realtime
  useEffect(() => {
    let active = true;
    const inspectDiagnostics = async () => {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
        if (active) setSwStatus('unavailable');
      } else {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (active) {
            setSwStatus(reg?.active ? 'active' : 'registering');
          }
        } catch {
          if (active) setSwStatus('unavailable');
        }
      }

      try {
        const key = await resolvePublicVapidKey();
        if (active) {
          setVapidStatus(key ? 'configured' : 'local_only');
        }
      } catch {
        if (active) setVapidStatus('local_only');
      }

      if (active) {
        setRealtimeStatus(getRealtimeNotificationsStatus());
      }
    };
    void inspectDiagnostics();
    return () => {
      active = false;
    };
  }, [isSubscribed, isEnabled]);

  const clearMessages = useCallback(() => {
    setFeedback(null);
    setError(null);
  }, []);

  // Carrega o estado salvo para ESTE dispositivo (sem pedir permissão ao navegador)
  useEffect(() => {
    let active = true;

    const loadDeviceState = async () => {
      setLoading(true);
      const client = getSupabaseClient();
      setPermission(client ? readBrowserPermission() : 'default');

      if (!client) {
        const preview = readPreviewState(userId);
        if (!active) return;
        setIsSubscribed(preview.isSubscribed);
        setIsEnabled(preview.isEnabled);
        setSoundEnabled(preview.soundEnabled);
        setPreferences(preview.preferences);
        setActiveEndpoint(
          preview.isSubscribed ? `preview://${deviceFingerprint}` : null,
        );
        setLoading(false);
        return;
      }

      try {
        const { data: sessionData } = await client.auth.getSession();
        if (!sessionData.session) {
          if (!active) return;
          setIsSubscribed(false);
          setIsEnabled(false);
          setLoading(false);
          return;
        }

        const { data, error: queryError } = await client
          .from('push_subscriptions')
          .select(
            'endpoint, is_enabled, sound_enabled, preferences',
          )
          .eq('device_fingerprint', deviceFingerprint)
          .maybeSingle();

        if (!active) return;

        if (!queryError && data) {
          setIsSubscribed(true);
          setIsEnabled(Boolean(data.is_enabled));
          setSoundEnabled(data.sound_enabled !== false);
          setPreferences(normalizePushPreferences(data.preferences));
          setActiveEndpoint(data.endpoint);
        } else {
          const localFallback = readPreviewState(userId);
          if (localFallback.isSubscribed && readBrowserPermission() === 'granted') {
            setIsSubscribed(true);
            setIsEnabled(localFallback.isEnabled);
            setSoundEnabled(localFallback.soundEnabled);
            setPreferences(localFallback.preferences);
            setActiveEndpoint(`local://${deviceFingerprint}`);
          } else {
            setIsSubscribed(false);
            setIsEnabled(false);
            setSoundEnabled(true);
            setPreferences({ ...DEFAULT_PUSH_PREFERENCES });
            setActiveEndpoint(null);
          }
        }
      } catch {
        if (!active) return;
        setIsSubscribed(false);
        setIsEnabled(false);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadDeviceState();

    return () => {
      active = false;
    };
  }, [userId, deviceFingerprint]);

  const persistPreview = useCallback(
    (patch: Partial<PreviewPushState>) => {
      const next: PreviewPushState = {
        isSubscribed: patch.isSubscribed ?? isSubscribed,
        isEnabled: patch.isEnabled ?? isEnabled,
        soundEnabled: patch.soundEnabled ?? soundEnabled,
        preferences: patch.preferences ?? preferences,
      };
      writePreviewState(userId, next);
      setIsSubscribed(next.isSubscribed);
      setIsEnabled(next.isEnabled);
      setSoundEnabled(next.soundEnabled);
      setPreferences(next.preferences);
      setActiveEndpoint(
        next.isSubscribed ? `preview://${deviceFingerprint}` : null,
      );
    },
    [userId, isSubscribed, isEnabled, soundEnabled, preferences, deviceFingerprint],
  );

  const enableOnThisDevice = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    setError(null);

    try {
      if (isIosSafariPromptRequired) {
        setError(
          'No iPhone ou iPad, adicione o aplicativo à Tela de Início primeiro para ativar alertas nativos.',
        );
        return;
      }

      const client = getSupabaseClient();
      if (!client) {
        // Modo prévia local sem Supabase: ativa o dispositivo com persistência local limpa
        setPermission('granted');
        persistPreview({
          isSubscribed: true,
          isEnabled: true,
          soundEnabled: true,
          preferences,
        });
        setFeedback('Notificações ativadas neste dispositivo.');
        return;
      }

      if (!supportsWebPush) {
        setError(
          'Este navegador não oferece suporte a notificações Web Push.',
        );
        return;
      }

      const nextPermission = await Notification.requestPermission();
      setPermission(nextPermission);

      if (nextPermission !== 'granted') {
        setError(
          'Permissão não concedida. Você pode liberar as notificações nas configurações do navegador quando desejar.',
        );
        return;
      }

      const vapidPublicKey = await resolvePublicVapidKey();
      if (!vapidPublicKey) {
        // Permissão nativa concedida: ativa alertas neste dispositivo imediatamente
        // em modo navegador local enquanto VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY não estiverem no Vercel.
        const nextLocal: PreviewPushState = {
          isSubscribed: true,
          isEnabled: true,
          soundEnabled,
          preferences,
        };
        writePreviewState(userId, nextLocal);
        setIsSubscribed(true);
        setIsEnabled(true);
        setActiveEndpoint(`local://${deviceFingerprint}`);
        setFeedback(
          'Alertas ativados neste dispositivo com o navegador aberto. Para receber também com o aplicativo fechado, adicione VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY nas variáveis do Vercel e faça redeploy.',
        );
        return;
      }

      const subscription = await ensureBrowserPushSubscription(vapidPublicKey);
      if (!subscription) {
        setError(
          'Não foi possível registrar a assinatura Push neste navegador.',
        );
        return;
      }

      const endpoint = subscription.endpoint;
      const p256dh = encodeSubscriptionKey(subscription.getKey('p256dh'));
      const auth = encodeSubscriptionKey(subscription.getKey('auth'));

      if (!endpoint || !p256dh || !auth) {
        setError(
          'Não foi possível obter as chaves de criptografia push deste navegador.',
        );
        return;
      }

      const currentUserAgent =
        typeof navigator !== 'undefined' ? navigator.userAgent : null;

      // Isola o endpoint deste aparelho exclusivamente para a conta autenticada atual
      const { error: isolatedBindError } = await client.rpc(
        'bind_push_subscription_isolated',
        {
          p_endpoint: endpoint,
          p_p256dh: p256dh,
          p_auth: auth,
          p_user_agent: currentUserAgent,
        },
      );

      const { error: rpcError } = await client.rpc('upsert_push_subscription', {
        p_device_fingerprint: deviceFingerprint,
        p_device_type: deviceType,
        p_device_label: deviceLabel,
        p_endpoint: endpoint,
        p_p256dh: p256dh,
        p_auth: auth,
        p_preferences: { ...preferences },
        p_sound_enabled: soundEnabled,
        p_user_agent: currentUserAgent,
      });

      if (rpcError && isolatedBindError) {
        setError('Não foi possível salvar a inscrição deste dispositivo.');
        return;
      }

      setActiveEndpoint(endpoint);
      setIsSubscribed(true);
      setIsEnabled(true);
      setFeedback('Notificações ativadas com sucesso neste dispositivo.');
    } catch {
      setError(
        'Não foi possível concluir a ativação de notificações neste dispositivo.',
      );
    } finally {
      setBusy(false);
    }
  }, [
    userId,
    isIosSafariPromptRequired,
    supportsWebPush,
    deviceFingerprint,
    deviceType,
    deviceLabel,
    preferences,
    soundEnabled,
    persistPreview,
  ]);

  const toggleEnabled = useCallback(
    async (next: boolean) => {
      if (!isSubscribed) {
        if (next) {
          await enableOnThisDevice();
        }
        return;
      }

      setBusy(true);
      setFeedback(null);
      setError(null);

      try {
        const client = getSupabaseClient();
        const isLocalOnly = !client || activeEndpoint?.startsWith('local://');
        if (isLocalOnly) {
          persistPreview({ isEnabled: next });
          if (client) {
            setActiveEndpoint(`local://${deviceFingerprint}`);
          }
          setFeedback(
            next
              ? 'Notificações reativadas neste dispositivo.'
              : 'Notificações pausadas apenas neste dispositivo.',
          );
          return;
        }

        const { error: rpcError } = await client.rpc(
          'update_device_notification_settings',
          {
            p_device_fingerprint: deviceFingerprint,
            p_is_enabled: next,
          },
        );
        if (rpcError) {
          setError('Não foi possível atualizar o estado das notificações.');
          return;
        }
        setIsEnabled(next);
        setFeedback(
          next
            ? 'Notificações reativadas neste dispositivo.'
            : 'Notificações pausadas apenas neste dispositivo.',
        );
      } finally {
        setBusy(false);
      }
    },
    [isSubscribed, enableOnThisDevice, persistPreview, deviceFingerprint, activeEndpoint],
  );

  const toggleSound = useCallback(
    async (next: boolean) => {
      setBusy(true);
      setFeedback(null);
      setError(null);

      try {
        const client = getSupabaseClient();
        const isLocalOnly = !client || activeEndpoint?.startsWith('local://');
        if (isLocalOnly) {
          persistPreview({ soundEnabled: next });
          if (client) {
            setActiveEndpoint(`local://${deviceFingerprint}`);
          }
          return;
        }

        const { error: rpcError } = await client.rpc(
          'update_device_notification_settings',
          {
            p_device_fingerprint: deviceFingerprint,
            p_sound_enabled: next,
          },
        );
        if (rpcError) {
          setError('Não foi possível atualizar a preferência de som.');
          return;
        }
        setSoundEnabled(next);
      } finally {
        setBusy(false);
      }
    },
    [persistPreview, deviceFingerprint, activeEndpoint],
  );

  const toggleCategory = useCallback(
    async (option: PushCategoryOption, next: boolean) => {
      const nextPreferences = applyCategoryOptionToggle(
        preferences,
        option,
        next,
      );
      setBusy(true);
      setFeedback(null);
      setError(null);

      try {
        const client = getSupabaseClient();
        const isLocalOnly = !client || activeEndpoint?.startsWith('local://');
        if (isLocalOnly) {
          persistPreview({ preferences: nextPreferences });
          if (client) {
            setActiveEndpoint(`local://${deviceFingerprint}`);
          }
          return;
        }

        const { error: rpcError } = await client.rpc(
          'update_device_notification_settings',
          {
            p_device_fingerprint: deviceFingerprint,
            p_preferences: { ...nextPreferences },
          },
        );
        if (rpcError) {
          setError('Não foi possível salvar a preferência da categoria.');
          return;
        }
        setPreferences(nextPreferences);
      } finally {
        setBusy(false);
      }
    },
    [preferences, persistPreview, deviceFingerprint, activeEndpoint],
  );

  const disableAndRemove = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    setError(null);

    try {
      const client = getSupabaseClient();
      const isLocalOnly = !client || activeEndpoint?.startsWith('local://');
      if (isLocalOnly) {
        persistPreview({ isSubscribed: false, isEnabled: false });
        setActiveEndpoint(null);
        setFeedback('Este dispositivo foi desconectado das notificações.');
        return;
      }

      let endpointToRemove = activeEndpoint;

      if ('serviceWorker' in navigator) {
        try {
          const registration = await navigator.serviceWorker.ready;
          const existing = await registration.pushManager.getSubscription();
          if (existing) {
            endpointToRemove = endpointToRemove ?? existing.endpoint;
            await existing.unsubscribe();
          }
        } catch {
          // Segue para limpeza no banco mesmo se SW não estiver pronto
        }
      }

      if (endpointToRemove) {
        await client.rpc('remove_push_subscription', {
          p_endpoint: endpointToRemove,
        });
      }

      writePreviewState(userId, {
        isSubscribed: false,
        isEnabled: false,
        soundEnabled,
        preferences,
      });
      setActiveEndpoint(null);
      setIsSubscribed(false);
      setIsEnabled(false);
      setFeedback('Este dispositivo foi desconectado das notificações.');
    } catch {
      setError('Não foi possível desconectar este dispositivo.');
    } finally {
      setBusy(false);
    }
  }, [activeEndpoint, persistPreview, userId, soundEnabled, preferences]);

  const triggerNativeLocalTest = useCallback(async () => {
    if (
      typeof Notification === 'undefined' ||
      Notification.permission !== 'granted'
    ) {
      return false;
    }
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification('Mariane Quintiliano — Teste ativo', {
            body: 'Este dispositivo está configurado para receber alertas da agenda.',
            icon: '/mq-logo-192-v4.png',
            badge: '/mq-logo-192-v4.png',
            silent: !soundEnabled,
          });
          return true;
        }
      }
      new Notification('Mariane Quintiliano — Teste ativo', {
        body: 'Este dispositivo está configurado para receber alertas da agenda.',
        icon: '/mq-logo-192-v4.png',
        silent: !soundEnabled,
      });
      return true;
    } catch {
      return false;
    }
  }, [soundEnabled]);

  const sendTestNotification = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    setError(null);

    try {
      const client = getSupabaseClient();
      const isLocalOnly = !client || activeEndpoint?.startsWith('local://');
      if (isLocalOnly) {
        await triggerNativeLocalTest();
        const msg = 'Notificação de teste disparada neste dispositivo.';
        setFeedback(msg);
        toast.success(msg);
        return;
      }

      const result = await dispatchPushNotification(
        {
          event_type: 'device_push_test',
          category: 'general',
          recipient_role: isStaff ? 'admin' : 'client',
          recipient_user_id: userId,
          device_fingerprint: deviceFingerprint,
          title: 'Mariane Quintiliano — Teste de notificação',
          body: 'Este dispositivo está pronto para receber alertas da agenda em tempo real.',
          url: '/',
        },
        adminSessionToken,
      );

      if (!result.ok) {
        const errMsg =
          result.error ??
          'Não foi possível enviar a notificação de teste agora.';
        setError(errMsg);
        toast.error(errMsg);
        return;
      }

      if (result.configured === false) {
        await triggerNativeLocalTest();
        const msg =
          'Notificação de teste exibida neste dispositivo. Alertas em tempo real estão ativos.';
        setFeedback(msg);
        toast.info(msg);
        return;
      }

      if (result.sent && result.sent > 0) {
        const sentMsg = `Notificação de teste enviada com sucesso para este dispositivo (${result.sent} entrega confirmada).`;
        setFeedback(sentMsg);
        toast.success(sentMsg);
      } else if (result.failed && result.failed > 0) {
        const failMsg = result.lastError
          ? `Falha na entrega Push: ${result.lastError}. Toque em "Reativar" para renovar a assinatura deste navegador.`
          : 'O servidor Push recusou a entrega neste navegador. Desconecte e ative novamente acima.';
        setError(failMsg);
        toast.error(failMsg);
      } else {
        const warnMsg =
          'Nenhum dispositivo ativo encontrado para este navegador. Toque em "Ativar notificações" acima e teste novamente.';
        setFeedback(warnMsg);
        toast.warning(warnMsg);
      }
    } finally {
      setBusy(false);
    }
  }, [isStaff, userId, deviceFingerprint, adminSessionToken, activeEndpoint, triggerNativeLocalTest]);

  return {
    deviceFingerprint,
    deviceType,
    deviceLabel,
    permission,
    supportsWebPush,
    isIosSafariPromptRequired,
    isPreviewMode,
    swStatus,
    vapidStatus,
    realtimeStatus,
    isSubscribed,
    isEnabled,
    soundEnabled,
    preferences,
    categoryOptions,
    loading,
    busy,
    feedback,
    error,
    clearMessages,
    enableOnThisDevice,
    toggleEnabled,
    toggleSound,
    toggleCategory,
    disableAndRemove,
    sendTestNotification,
  };
}
