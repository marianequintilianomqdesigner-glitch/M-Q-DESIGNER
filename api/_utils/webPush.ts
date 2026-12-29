import * as webpushModule from 'web-push';
import { getSupabaseAdmin } from './supabaseAdmin.ts';

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule;

function cleanEnv(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
}

export function cleanVapidKey(raw: string | undefined): string {
  return cleanEnv(raw).replace(/\s+/g, '');
}

export function resolveVapidConfig(): {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
} | null {
  const publicKey = cleanVapidKey(
    process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY,
  );
  const privateKey = cleanVapidKey(process.env.VAPID_PRIVATE_KEY);
  const rawSubject = cleanEnv(process.env.VAPID_SUBJECT);
  const fallbackEmail = cleanEnv(process.env.GMAIL_SMTP_USER);
  const subject =
    rawSubject &&
    (rawSubject.startsWith('mailto:') || rawSubject.startsWith('https://'))
      ? rawSubject
      : fallbackEmail
        ? `mailto:${fallbackEmail}`
        : 'mailto:contato@marianequintiliano.com';

  if (!publicKey || !privateKey) {
    return null;
  }
  return { publicKey, privateKey, subject };
}

export function isVapidConfigured(): boolean {
  return resolveVapidConfig() !== null;
}

export interface OwnerPushAlertInput {
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly tag?: string;
}

/**
 * Envia Web Push de alta prioridade EXCLUSIVAMENTE para a Proprietária (`role = 'owner'`).
 * Usado pelo monitor de saúde do Robô quando o Gmail SMTP ou a fila atingem 3 falhas seguidas.
 * Não dispara `record_bot_channel_outcome` para evitar recursão infinita.
 */
export async function sendDirectOwnerPushAlert(
  input: OwnerPushAlertInput,
): Promise<{ readonly sent: number; readonly attempted: number }> {
  const vapid = resolveVapidConfig();
  const admin = getSupabaseAdmin();
  if (!vapid || !admin) {
    return { sent: 0, attempted: 0 };
  }

  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return { sent: 0, attempted: 0 };
  }

  const { data: owners, error: ownersErr } = await admin
    .from('profiles')
    .select('id')
    .eq('role', 'owner')
    .eq('is_active', true)
    .limit(5);

  if (ownersErr || !owners || owners.length === 0) {
    return { sent: 0, attempted: 0 };
  }

  const ownerIds = owners
    .map((o) => (typeof o.id === 'string' ? o.id : ''))
    .filter(Boolean);
  if (ownerIds.length === 0) {
    return { sent: 0, attempted: 0 };
  }

  const { data: subs, error: subsErr } = await admin
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .in('user_id', ownerIds)
    .eq('is_enabled', true)
    .limit(20);

  if (subsErr || !subs || subs.length === 0) {
    return { sent: 0, attempted: 0 };
  }

  const payload = JSON.stringify({
    title: input.title,
    body: input.body,
    url: input.url ?? '/',
    tag: input.tag ?? 'mq-bot-health-alert',
    requireInteraction: true,
    urgency: 'high',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: {
      title: input.title,
      body: input.body,
      url: input.url ?? '/',
      tag: input.tag ?? 'mq-bot-health-alert',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
    },
  });

  let sent = 0;
  for (const sub of subs) {
    if (!sub.endpoint || !sub.p256dh || !sub.auth) continue;
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        payload,
        { TTL: 86400, urgency: 'high' },
      );
      sent += 1;
    } catch (err) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: unknown }).statusCode ?? 0)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        await admin
          .from('push_subscriptions')
          .update({ is_enabled: false })
          .eq('id', sub.id);
      }
    }
  }

  return { sent, attempted: subs.length };
}
