import { appEnv } from '../config/env';
import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { compareVapidKeys } from '../utils/accessCodeOtp';
import {
  DEFAULT_PUSH_PREFERENCES,
  detectPushDeviceType,
  getDefaultDeviceLabel,
  getOrCreateDeviceFingerprint,
  toCanonicalPushDeviceType,
  urlBase64ToUint8Array,
} from '../utils/pushNotifications';

export type PushNotificationCategory =
  | 'general'
  | 'new_booking'
  | 'cancellations'
  | 'reschedules'
  | 'late_suspensions'
  | 'renewal_requests'
  | 'payments'
  | 'reminders'
  | 'messages'
  | 'accounts'
  | 'verifications'
  | 'access_codes';

export type PushTargetScope = 'admin_only' | 'client_user' | 'both';

export interface DispatchPushParams {
  readonly event_type: string;
  readonly category: PushNotificationCategory;
  readonly target_scope?: PushTargetScope;
  readonly recipient_role?: 'admin' | 'client';
  readonly recipient_user_id?: string | null;
  readonly device_fingerprint?: string | null;
  readonly notification_event_id?: string | null;
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly admin_url?: string;
}

export interface DispatchPushResponse {
  readonly ok: boolean;
  readonly configured?: boolean;
  readonly sent?: number;
  readonly failed?: number;
  readonly targeted?: number;
  readonly removed?: number;
  readonly sentAdmin?: number;
  readonly sentClient?: number;
  readonly message?: string;
  readonly error?: string;
  readonly lastError?: string | null;
}

let cachedRuntimeVapidKey: string | null = null;

function sanitizeVapidKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[\r\n\s]+/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

function encodePushKey(key: ArrayBuffer | null): string {
  if (!key) return '';
  const bytes = new Uint8Array(key);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    nav.standalone === true
  );
}

export function getCachedPublicVapidKey(): string | null {
  return sanitizeVapidKey(appEnv.vapidPublicKey) ?? cachedRuntimeVapidKey;
}

export async function resolvePublicVapidKey(): Promise<string | null> {
  const fromBuild = sanitizeVapidKey(appEnv.vapidPublicKey);
  if (fromBuild) {
    cachedRuntimeVapidKey = fromBuild;
    return fromBuild;
  }
  if (cachedRuntimeVapidKey) {
    return cachedRuntimeVapidKey;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const response = await fetch('/api/client/config', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as {
      vapidPublicKey?: string | null;
      vapid_public_key?: string | null;
    };
    const resolved = sanitizeVapidKey(
      data.vapid_public_key ?? data.vapidPublicKey,
    );
    if (resolved) {
      cachedRuntimeVapidKey = resolved;
    }
    return resolved;
  } catch {
    return null;
  }
}

async function resolveSwRegistrationForPush(
  timeoutMs = 5000,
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
    if (ready?.pushManager) {
      return ready;
    }
    return registered?.pushManager ? registered : existing?.pushManager ? existing : null;
  } catch {
    return null;
  }
}

/**
 * Pré-carrega silenciosamente o Service Worker (`/sw.js`) e a chave pública VAPID
 * ao montar a tela, garantindo que o clique em "Permitir Notificações Agora"
 * invoque `Notification.requestPermission()` sincronamente sem nenhum `await` prévio.
 */
export async function preloadPushRuntime(): Promise<{
  readonly registration: ServiceWorkerRegistration | null;
  readonly vapidPublicKey: string | null;
}> {
  if (typeof window === 'undefined') {
    return { registration: null, vapidPublicKey: null };
  }
  const [registration, vapidPublicKey] = await Promise.all([
    'serviceWorker' in navigator
      ? resolveSwRegistrationForPush(4500).catch(() => null)
      : Promise.resolve(null),
    resolvePublicVapidKey().catch(() => null),
  ]);
  return { registration, vapidPublicKey };
}

export function resolvePushSubscriptionDeviceType(
  userAgent: string,
  standalone: boolean,
): string {
  const ua = (userAgent || '').toLowerCase();
  if (!standalone) {
    const isSafariBrowser =
      /safari/.test(ua) &&
      !/chrome|crios|chromium|edg|edga|edgios|opr|opera|firefox|fxios/.test(ua);
    if (isSafariBrowser) {
      return 'safari_browser';
    }
    const isChromeBrowser =
      (/chrome|crios|chromium/.test(ua) && !/edg|opr|opera/.test(ua));
    if (isChromeBrowser) {
      return 'chrome_browser';
    }
  }
  return toCanonicalPushDeviceType(userAgent);
}

/**
 * Garante uma PushSubscription válida no navegador para a chave pública VAPID atual.
 * Registra `/sw.js` automaticamente quando ainda não houver Service Worker ativo
 * e trata automaticamente conflitos de chave (`InvalidStateError`) recriando a inscrição.
 */
export async function ensureBrowserPushSubscription(
  vapidPublicKey: string,
  timeoutMs = 5000,
): Promise<PushSubscription | null> {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return null;
  }

  const expectedKey = urlBase64ToUint8Array(vapidPublicKey);
  const registration = await resolveSwRegistrationForPush(timeoutMs);
  if (!registration?.pushManager) {
    return null;
  }
  let subscription = await registration.pushManager
    .getSubscription()
    .catch(() => null);

  if (subscription) {
    const existingAppServerKey = subscription.options?.applicationServerKey;
    if (
      existingAppServerKey &&
      !compareVapidKeys(existingAppServerKey, expectedKey)
    ) {
      await subscription.unsubscribe().catch(() => undefined);
      subscription = null;
    }
  }

  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
    } catch (err) {
      const errorName = err instanceof Error ? err.name : '';
      const errorMessage = err instanceof Error ? err.message : '';
      if (
        errorName === 'InvalidStateError' ||
        /different\s+applicationServerKey|already\s+subscribed/i.test(errorMessage)
      ) {
        const staleSub = await registration.pushManager
          .getSubscription()
          .catch(() => null);
        if (staleSub) {
          await staleSub.unsubscribe().catch(() => undefined);
        }
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey,
        });
      } else {
        throw err;
      }
    }
  }

  return subscription;
}

export interface DevicePushReadyCheck {
  readonly ok: boolean;
  readonly ready: boolean;
  readonly pushRegistered: boolean;
  readonly deviceFingerprint: string;
  readonly error?: string;
}

/**
 * Chama a RPC `verify_device_push_ready` com o `device_fingerprint` deste aparelho
 * antes de liberar o código de 1º login. Em erro ou resposta inválida, retorna
 * `pushRegistered: false` (fail-closed).
 */
export async function verifyDevicePushReady(
  deviceFingerprint?: string,
  endpoint?: string | null,
): Promise<DevicePushReadyCheck> {
  const fingerprint = (deviceFingerprint ?? getOrCreateDeviceFingerprint()).trim();
  const blocked: DevicePushReadyCheck = {
    ok: false,
    ready: false,
    pushRegistered: false,
    deviceFingerprint: fingerprint,
  };
  const client = getSupabaseClient();
  if (!client || !fingerprint) {
    return { ...blocked, error: 'Não foi possível validar o Push neste aparelho.' };
  }

  try {
    const rpcPayload: {
      p_device_fingerprint: string;
      p_endpoint?: string | null;
    } = {
      p_device_fingerprint: fingerprint,
    };
    if (endpoint && endpoint.trim().length > 0) {
      rpcPayload.p_endpoint = endpoint.trim();
    }
    const { data, error } = await client.rpc(
      'verify_device_push_ready',
      rpcPayload,
    );
    if (error || !data || typeof data !== 'object') {
      return {
        ...blocked,
        error: 'Não foi possível validar o Push neste aparelho.',
      };
    }

    const payload = data as {
      ok?: boolean;
      ready?: boolean;
      push_registered?: boolean;
      device_fingerprint?: string | null;
      message?: string;
    };
    if (payload.ok !== true) {
      return {
        ...blocked,
        error: payload.message ?? 'Não foi possível validar o Push neste aparelho.',
      };
    }

    return {
      ok: true,
      ready: payload.ready === true,
      pushRegistered: payload.push_registered === true,
      deviceFingerprint: (payload.device_fingerprint ?? fingerprint).trim(),
    };
  } catch {
    return {
      ...blocked,
      error: 'Falha de conexão ao validar o Push neste aparelho.',
    };
  }
}

/**
 * Sincroniza silenciosamente a inscrição Web Push deste dispositivo na conta logada
 * sempre que `Notification.permission === 'granted'`, com timeout não bloqueante.
 */
export async function silentlySyncDevicePushSubscription(
  timeoutMs = 2000,
): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return false;
  }

  const client = getSupabaseClient();
  if (!client) return false;

  const syncTask = (async (): Promise<boolean> => {
    try {
      const { data: sessionData } = await client.auth.getSession();
      if (!sessionData.session) return false;

      const vapidKey = await resolvePublicVapidKey();
      if (!vapidKey) return false;

      const subscription = await ensureBrowserPushSubscription(
        vapidKey,
        Math.max(2000, timeoutMs),
      ).catch(() => null);
      if (!subscription) return false;

      const endpoint = subscription.endpoint;
      const p256dh = encodePushKey(subscription.getKey('p256dh'));
      const auth = encodePushKey(subscription.getKey('auth'));
      if (!endpoint || !p256dh || !auth) return false;

      const deviceFingerprint = getOrCreateDeviceFingerprint();
      const standalone = isStandaloneMode();
      const detectedType = detectPushDeviceType(navigator.userAgent, standalone);
      const deviceTypeForRpc = resolvePushSubscriptionDeviceType(
        navigator.userAgent,
        standalone,
      );
      const deviceLabel = getDefaultDeviceLabel(detectedType);

      // Isolamento absoluto de Push por aparelho: desvincula qualquer conta anterior
      // (ex.: Admin -> Cliente no mesmo celular/navegador) antes de enriquecer metadados
      const { error: isolatedBindError } = await client.rpc(
        'bind_push_subscription_isolated',
        {
          p_endpoint: endpoint,
          p_p256dh: p256dh,
          p_auth: auth,
          p_user_agent: navigator.userAgent || null,
        },
      );

      const { error } = await client.rpc('upsert_push_subscription', {
        p_device_fingerprint: deviceFingerprint,
        p_device_type: deviceTypeForRpc,
        p_device_label: deviceLabel,
        p_endpoint: endpoint,
        p_p256dh: p256dh,
        p_auth: auth,
        p_preferences: { ...DEFAULT_PUSH_PREFERENCES },
        p_sound_enabled: true,
        p_user_agent: navigator.userAgent || null,
      });

      if (error) {
        // Fallback para canonicalDeviceType se algum ambiente ainda restringir o enum antigo
        const fallbackType = toCanonicalPushDeviceType(navigator.userAgent);
        if (fallbackType !== deviceTypeForRpc) {
          const { error: retryErr } = await client.rpc('upsert_push_subscription', {
            p_device_fingerprint: deviceFingerprint,
            p_device_type: fallbackType,
            p_device_label: deviceLabel,
            p_endpoint: endpoint,
            p_p256dh: p256dh,
            p_auth: auth,
            p_preferences: { ...DEFAULT_PUSH_PREFERENCES },
            p_sound_enabled: true,
            p_user_agent: navigator.userAgent || null,
          });
          if (retryErr && isolatedBindError) return false;
        } else if (isolatedBindError) {
          return false;
        }
      }

      const verifyCheck = await verifyDevicePushReady(deviceFingerprint, endpoint);
      return verifyCheck.ok && verifyCheck.pushRegistered;
    } catch {
      return false;
    }
  })();

  return Promise.race<boolean>([
    syncTask,
    new Promise<boolean>((resolve) =>
      window.setTimeout(() => resolve(false), timeoutMs),
    ),
  ]);
}

/**
 * Ativação em 1 toque (antes ou depois do login) para deixar o aparelho pronto
 * para receber o código de 6 dígitos via Push PWA imediatamente ao entrar.
 */
export async function enableBrowserPushOneTap(): Promise<{
  readonly ok: boolean;
  readonly permission: NotificationPermission | 'unsupported';
  readonly message: string;
}> {
  if (
    typeof window === 'undefined' ||
    typeof Notification === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return {
      ok: false,
      permission: 'unsupported',
      message:
        'Este navegador não suporta Push PWA. Abra o app no Chrome, Edge ou Safari instalado na Tela de Início.',
    };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        ok: false,
        permission,
        message:
          'Permissão de notificações não concedida. Libere as notificações nas configurações do site e tente novamente.',
      };
    }

    const vapidKey = await resolvePublicVapidKey();
    if (vapidKey) {
      await ensureBrowserPushSubscription(vapidKey).catch(() => null);
    }

    // Se já houver sessão ativa, já vincula no banco imediatamente
    await silentlySyncDevicePushSubscription().catch(() => false);

    return {
      ok: true,
      permission: 'granted',
      message:
        'Notificações Push ativadas! Seu código chegará direto neste aparelho ao entrar.',
    };
  } catch {
    return {
      ok: false,
      permission: Notification.permission,
      message:
        'Não foi possível ativar o Push agora. Tente novamente.',
    };
  }
}

/**
 * Desvincula a inscrição Web Push do dispositivo atual da conta antes do logout
 * ou troca de usuário, garantindo isolamento absoluto entre contas e perfis.
 */
export async function unlinkCurrentDevicePushSubscription(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  try {
    const swRegistration = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1200)),
    ]);

    if (!swRegistration?.pushManager) {
      return;
    }

    const existingSub = await swRegistration.pushManager.getSubscription();
    if (!existingSub?.endpoint) {
      return;
    }

    const client = getSupabaseClient();
    if (client) {
      const unbindAttempt = await Promise.race([
        client.rpc('unbind_push_subscription_on_logout', {
          p_endpoint: existingSub.endpoint,
        }),
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 1200),
        ),
      ]);
      if (!unbindAttempt || unbindAttempt.error) {
        await Promise.race([
          client.rpc('remove_push_subscription', {
            p_endpoint: existingSub.endpoint,
          }),
          new Promise((resolve) => window.setTimeout(resolve, 1200)),
        ]).catch(() => undefined);
      }
    }

    await existingSub.unsubscribe().catch(() => undefined);
  } catch {
    // Nunca bloqueia o logout caso o navegador restrinja Service Worker
  }
}

/**
 * Dispara notificação Web Push VAPID isolada por conta e perfil via `/api/push/dispatch`.
 * Em modo preview local sem Supabase, retorna resultado simulado sem erro.
 */
export async function dispatchPushNotification(
  params: DispatchPushParams,
  sessionToken?: string | null,
): Promise<DispatchPushResponse> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    return {
      ok: true,
      configured: false,
      sent: 0,
      message: 'Modo prévia local: notificação simulada no dispositivo.',
    };
  }

  const resolvedScope: PushTargetScope =
    params.target_scope ??
    (params.recipient_role === 'admin' ? 'admin_only' : 'client_user');

  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);

    const response = await fetch('/api/push/dispatch', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        ...params,
        target_scope: resolvedScope,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as DispatchPushResponse;
    return {
      ok: response.ok && Boolean(data.ok),
      configured: data.configured,
      sent: data.sent ?? 0,
      failed: data.failed ?? 0,
      targeted: data.targeted ?? 0,
      removed: data.removed ?? 0,
      sentAdmin: data.sentAdmin ?? 0,
      sentClient: data.sentClient ?? 0,
      message: data.message,
      error: data.error,
      lastError: data.lastError ?? null,
    };
  } catch {
    return {
      ok: false,
      sent: 0,
      error: 'Não foi possível contactar o servidor de notificações.',
    };
  }
}
