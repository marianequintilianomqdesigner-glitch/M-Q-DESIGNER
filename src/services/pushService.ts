import { appEnv } from '../config/env';
import { getSupabaseClient } from '../lib/supabase';

export type PushNotificationCategory =
  | 'general'
  | 'new_booking'
  | 'cancellations'
  | 'reschedules'
  | 'late_suspensions'
  | 'renewal_requests'
  | 'payments'
  | 'reminders';

export interface DispatchPushParams {
  readonly event_type: string;
  readonly category: PushNotificationCategory;
  readonly recipient_role: 'admin' | 'client';
  readonly recipient_user_id?: string | null;
  readonly device_fingerprint?: string | null;
  readonly notification_event_id?: string | null;
  readonly title: string;
  readonly body: string;
  readonly url?: string;
}

export interface DispatchPushResponse {
  readonly ok: boolean;
  readonly configured?: boolean;
  readonly sent?: number;
  readonly targeted?: number;
  readonly removed?: number;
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

async function resolveAuthHeader(
  sessionToken?: string | null,
): Promise<string | null> {
  if (sessionToken) {
    return `Bearer ${sessionToken}`;
  }
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data } = await client.auth.getSession();
    return data.session?.access_token
      ? `Bearer ${data.session.access_token}`
      : null;
  } catch {
    return null;
  }
}

/**
 * Dispara notificação Web Push VAPID real via `/api/push/dispatch`.
 * Em modo preview local sem Supabase, retorna resultado simulado sem erro.
 */
export async function dispatchPushNotification(
  params: DispatchPushParams,
  sessionToken?: string | null,
): Promise<DispatchPushResponse> {
  const client = getSupabaseClient();
  if (!client && !sessionToken) {
    return {
      ok: true,
      configured: false,
      sent: 0,
      message: 'Modo prévia local: notificação simulada no dispositivo.',
    };
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const authHeader = await resolveAuthHeader(sessionToken);
    if (authHeader) {
      headers.Authorization = authHeader;
    }

    const response = await fetch('/api/push/dispatch', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(params),
    });

    const data = (await response.json().catch(() => ({}))) as DispatchPushResponse;
    return {
      ok: response.ok && Boolean(data.ok),
      configured: data.configured,
      sent: data.sent ?? 0,
      targeted: data.targeted ?? 0,
      removed: data.removed ?? 0,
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
