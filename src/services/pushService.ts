import { appEnv } from '../config/env';
import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';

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
  | 'verifications';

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
  readonly targeted?: number;
  readonly removed?: number;
  readonly sentAdmin?: number;
  readonly sentClient?: number;
  readonly message?: string;
  readonly error?: string;
}

let cachedRuntimeVapidKey: string | null = null;

function sanitizeVapidKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

export async function resolvePublicVapidKey(): Promise<string | null> {
  const fromBuild = sanitizeVapidKey(appEnv.vapidPublicKey);
  if (fromBuild) {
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
    const data = (await response.json()) as { vapidPublicKey?: string | null };
    const resolved = sanitizeVapidKey(data.vapidPublicKey);
    if (resolved) {
      cachedRuntimeVapidKey = resolved;
    }
    return resolved;
  } catch {
    return null;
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
      await Promise.race([
        client.rpc('remove_push_subscription', {
          p_endpoint: existingSub.endpoint,
        }),
        new Promise((resolve) => window.setTimeout(resolve, 1200)),
      ]);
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
      targeted: data.targeted ?? 0,
      removed: data.removed ?? 0,
      sentAdmin: data.sentAdmin ?? 0,
      sentClient: data.sentClient ?? 0,
      message: data.message,
      error: data.error,
    };
  } catch {
    return {
      ok: false,
      sent: 0,
      error: 'Não foi possível contactar o servidor de notificações.',
    };
  }
}
