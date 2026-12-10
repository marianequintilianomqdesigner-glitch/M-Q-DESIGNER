import * as webpushModule from 'web-push';
import {
  extractBearerToken,
  getAdminPortalSlug,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule;

type PushCategory =
  | 'general'
  | 'new_booking'
  | 'cancellations'
  | 'reschedules'
  | 'late_suspensions'
  | 'renewal_requests'
  | 'payments'
  | 'reminders';

interface DispatchPushBody {
  event_type?: string;
  category?: string;
  recipient_role?: 'admin' | 'client';
  recipient_user_id?: string | null;
  device_fingerprint?: string | null;
  notification_event_id?: string | null;
  title?: string;
  body?: string;
  url?: string;
}

interface PushSubscriptionRow {
  id: string;
  user_id: string;
  device_fingerprint: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  is_enabled: boolean;
  sound_enabled: boolean;
  preferences: Record<string, unknown> | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_CATEGORIES: readonly PushCategory[] = [
  'general',
  'new_booking',
  'cancellations',
  'reschedules',
  'late_suspensions',
  'renewal_requests',
  'payments',
  'reminders',
];

function sanitizeActionUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed) return '/';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 200);
  }
  if (trimmed.startsWith('#')) {
    return `/${trimmed.slice(0, 120)}`;
  }
  return '/';
}

function isSameOriginMutation(req: ApiRequest): boolean {
  const originHeader = req.headers?.origin;
  const hostHeader = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function cleanEnv(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']+|["']+$/g, '').trim();
}

function resolveVapidConfig(): {
  readonly subject: string;
  readonly publicKey: string;
  readonly privateKey: string;
} | null {
  const publicKey = cleanEnv(
    process.env.VAPID_PUBLIC_KEY ??
      process.env.VITE_VAPID_PUBLIC_KEY ??
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ??
      process.env.PUBLIC_VAPID_KEY ??
      process.env.WEB_PUSH_PUBLIC_KEY,
  );
  const privateKey = cleanEnv(
    process.env.VAPID_PRIVATE_KEY ?? process.env.WEB_PUSH_PRIVATE_KEY,
  );
  const rawSubject = cleanEnv(process.env.VAPID_SUBJECT);
  const subject =
    rawSubject ||
    (cleanEnv(process.env.GMAIL_SMTP_USER)
      ? `mailto:${cleanEnv(process.env.GMAIL_SMTP_USER)}`
      : 'mailto:contato@mqdesigner.com.br');

  if (!publicKey || !privateKey) {
    return null;
  }
  return { subject, publicKey, privateKey };
}

function isCategoryEnabledForDevice(
  preferences: Record<string, unknown> | null,
  category: PushCategory,
): boolean {
  if (category === 'general') return true;
  if (!preferences || typeof preferences !== 'object') return true;
  const val = preferences[category];
  if (val === false || val === 'false') return false;
  return true;
}

interface VerifiedCaller {
  readonly userId: string;
  readonly isStaff: boolean;
}

async function verifyCaller(
  req: ApiRequest,
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
): Promise<VerifiedCaller | null> {
  // 1. Tenta Bearer Token do Supabase Auth primeiro
  const authHeader = req.headers?.authorization;
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const bearer = extractBearerToken(rawHeader);

  if (bearer) {
    const { data, error } = await supabaseAdmin.auth.getUser(bearer);
    if (!error && data?.user?.id) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', data.user.id)
        .maybeSingle();
      const role = profile?.role;
      return {
        userId: data.user.id,
        isStaff: role === 'owner' || role === 'admin',
      };
    }
  }

  // 2. Fallback seguro para sessão administrativa HttpOnly do portal admin
  const adminCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (adminCheck.ok) {
    return {
      userId: adminCheck.context.profile.id,
      isStaff: true,
    };
  }

  return null;
}

/**
 * Serverless Function: POST /api/push/dispatch
 *
 * Envio 100% gratuito via Web Push VAPID (`web-push`):
 * - Exige usuário autenticado (Bearer Token Supabase Auth ou sessão admin válida).
 * - Filtra exclusivamente dispositivos com `is_enabled = true` e categoria habilitada.
 * - Remove automaticamente inscrições expiradas/revogadas (HTTP 404 ou 410).
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de banco de dados indisponível no servidor.',
    });
    return;
  }

  const caller = await verifyCaller(req, supabaseAdmin);
  if (!caller) {
    res.status(401).json({
      ok: false,
      error: 'Autenticação obrigatória para disparar notificações.',
    });
    return;
  }

  const body = readJsonBody<DispatchPushBody>(req);
  if (!body) {
    res.status(400).json({ ok: false, error: 'Payload JSON inválido.' });
    return;
  }

  const eventType =
    typeof body.event_type === 'string' && body.event_type.trim()
      ? body.event_type.trim().slice(0, 80)
      : 'general_notification';

  const rawCategory =
    typeof body.category === 'string' ? body.category.trim().toLowerCase() : 'general';
  const category: PushCategory = ALLOWED_CATEGORIES.includes(
    rawCategory as PushCategory,
  )
    ? (rawCategory as PushCategory)
    : 'general';

  const recipientRole: 'admin' | 'client' =
    body.recipient_role === 'admin' ? 'admin' : 'client';

  const rawRecipientUserId =
    typeof body.recipient_user_id === 'string' &&
    UUID_PATTERN.test(body.recipient_user_id.trim())
      ? body.recipient_user_id.trim()
      : null;

  const deviceFingerprint =
    typeof body.device_fingerprint === 'string' &&
    body.device_fingerprint.trim().length > 0
      ? body.device_fingerprint.trim().slice(0, 128)
      : null;

  const notificationEventId =
    typeof body.notification_event_id === 'string' &&
    UUID_PATTERN.test(body.notification_event_id.trim())
      ? body.notification_event_id.trim()
      : null;

  const title =
    typeof body.title === 'string' && body.title.trim().length > 0
      ? body.title.trim().slice(0, 120)
      : 'Mariane Quintiliano — Nail Designer';

  const messageBody =
    typeof body.body === 'string' && body.body.trim().length > 0
      ? body.body.trim().slice(0, 320)
      : 'Você recebeu uma atualização na sua agenda.';

  const explicitUrl =
    typeof body.url === 'string' && body.url.trim().length > 0
      ? sanitizeActionUrl(body.url)
      : null;

  const defaultDetailUrl = notificationEventId
    ? recipientRole === 'admin'
      ? `/${getAdminPortalSlug()}/notificacoes/${notificationEventId}`
      : `/notificacoes/${notificationEventId}`
    : recipientRole === 'admin'
      ? `/${getAdminPortalSlug()}/notificacoes`
      : '/notificacoes';

  const actionUrl =
    explicitUrl && explicitUrl !== '/' ? explicitUrl : defaultDetailUrl;

  // RBAC: cliente comum só pode disparar para equipe ('admin') ou para si mesmo (teste)
  if (
    !caller.isStaff &&
    recipientRole === 'client' &&
    rawRecipientUserId !== caller.userId
  ) {
    res.status(403).json({
      ok: false,
      error: 'Sem permissão para enviar notificações para outro usuário.',
    });
    return;
  }

  const vapid = resolveVapidConfig();
  if (!vapid) {
    res.status(200).json({
      ok: true,
      configured: false,
      sent: 0,
      removed: 0,
      skipped: 0,
      message:
        'Chaves VAPID não configuradas no servidor. Notificações em tempo real no app continuam ativas.',
    });
    return;
  }

  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    res.status(500).json({
      ok: false,
      error: 'Configuração VAPID inválida no servidor.',
    });
    return;
  }

  // Resolve os usuários destinatários
  let targetUserIds: string[] = [];
  if (rawRecipientUserId) {
    targetUserIds = [rawRecipientUserId];
  } else if (recipientRole === 'admin') {
    const { data: staffRows } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .in('role', ['owner', 'admin']);
    targetUserIds = (staffRows ?? [])
      .map((r) => (typeof r.id === 'string' ? r.id : ''))
      .filter(Boolean);
  } else {
    targetUserIds = [caller.userId];
  }

  if (targetUserIds.length === 0) {
    res.status(200).json({ ok: true, configured: true, sent: 0, removed: 0 });
    return;
  }

  let subQuery = supabaseAdmin
    .from('push_subscriptions')
    .select(
      'id, user_id, device_fingerprint, endpoint, p256dh, auth, is_enabled, sound_enabled, preferences',
    )
    .in('user_id', targetUserIds)
    .eq('is_enabled', true);

  if (deviceFingerprint) {
    subQuery = subQuery.eq('device_fingerprint', deviceFingerprint);
  }

  const { data: subscriptions, error: subErr } = await subQuery;

  if (subErr) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível consultar os dispositivos inscritos.',
    });
    return;
  }

  const rows = (subscriptions ?? []) as PushSubscriptionRow[];
  const eligible = rows.filter((sub) =>
    deviceFingerprint
      ? true
      : isCategoryEnabledForDevice(sub.preferences, category),
  );

  let sentCount = 0;
  let failedCount = 0;
  const staleIds: string[] = [];

  await Promise.all(
    eligible.map(async (sub) => {
      const payload = JSON.stringify({
        title,
        body: messageBody,
        url: actionUrl,
        action_url: actionUrl,
        notification_id: notificationEventId,
        category,
        event_type: eventType,
        sound_enabled: Boolean(sub.sound_enabled),
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: `mq-${category}-${Date.now()}`,
      });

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
          { TTL: 60 * 60 },
        );
        sentCount += 1;
      } catch (err) {
        failedCount += 1;
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          staleIds.push(sub.id);
        }
      }
    }),
  );

  // Limpeza automática de dispositivos com inscrição expirada/revogada (404/410)
  if (staleIds.length > 0) {
    await supabaseAdmin
      .from('push_subscriptions')
      .delete()
      .in('id', staleIds);
  }

  if (notificationEventId && sentCount > 0) {
    await supabaseAdmin
      .from('notification_events')
      .update({ push_dispatched_at: new Date().toISOString() })
      .eq('id', notificationEventId);
  }

  res.status(200).json({
    ok: true,
    configured: true,
    targeted: eligible.length,
    sent: sentCount,
    failed: failedCount,
    removed: staleIds.length,
  });
}
