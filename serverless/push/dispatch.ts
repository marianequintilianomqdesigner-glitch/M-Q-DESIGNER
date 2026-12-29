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
import { getSupabaseAdmin } from '../../api/_utils/supabaseAdmin.ts';
import {
  cleanVapidKey,
  isVapidConfigured,
  resolveVapidConfig,
} from '../../api/_utils/webPush.ts';
import { reportBotChannelOutcome } from '../../api/_utils/botHealth.ts';
import { enforceOriginAndCsrf } from '../../api/_utils/originGuard.ts';
import { enforcePersistentRateLimits } from '../../api/_utils/rateLimit.ts';

export { cleanVapidKey, isVapidConfigured, resolveVapidConfig };

const webpush =
  (webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule;

export type PushCategory =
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

interface DispatchPushBody {
  event_type?: string;
  category?: string;
  target_scope?: PushTargetScope;
  recipient_role?: 'admin' | 'client';
  recipient_user_id?: string | null;
  device_fingerprint?: string | null;
  notification_event_id?: string | null;
  title?: string;
  body?: string;
  url?: string;
  admin_url?: string;
}

interface EligiblePushTargetRow {
  subscription_id: string;
  user_id: string;
  audience_role: 'client' | 'admin';
  endpoint: string;
  p256dh: string;
  auth: string;
  sound_enabled: boolean;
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
  'messages',
  'accounts',
  'verifications',
  'access_codes',
];

function sanitizeActionUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed) return '/';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 240);
  }
  if (trimmed.startsWith('#')) {
    return `/${trimmed.slice(0, 120)}`;
  }
  return '/';
}

interface VerifiedCaller {
  readonly userId: string;
  readonly isStaff: boolean;
}

export async function verifyPushCaller(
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

export interface DispatchPushInternalParams {
  readonly event_type: string;
  readonly category: PushCategory;
  readonly target_scope?: PushTargetScope;
  readonly recipient_role?: 'admin' | 'client';
  readonly recipient_user_id?: string | null;
  readonly device_fingerprint?: string | null;
  readonly notification_event_id?: string | null;
  readonly title: string;
  readonly body: string;
  readonly url?: string | null;
  readonly admin_url?: string | null;
  readonly payload_type?: string | null;
  readonly otp_code?: string | null;
  readonly target_user_id?: string | null;
  readonly skipHealthReport?: boolean;
}

export interface DispatchPushInternalResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly targeted: number;
  readonly sent: number;
  readonly failed: number;
  readonly removed: number;
  readonly sentAdmin?: number;
  readonly sentClient?: number;
  readonly message?: string;
  readonly error?: string;
  readonly lastError?: string | null;
}

async function queryEligibleTargetsByScope(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  scope: 'admin_only' | 'client_user',
  targetUserId: string | null,
  category: PushCategory,
  deviceFingerprint: string | null,
): Promise<{ ok: true; rows: EligiblePushTargetRow[] } | { ok: false; error: string }> {
  const { data, error } = await supabaseAdmin.rpc('get_eligible_push_targets', {
    p_target_scope: scope,
    p_target_user_id: scope === 'client_user' ? targetUserId : null,
    p_category: deviceFingerprint ? 'general' : category,
  });

  if (error) {
    return {
      ok: false,
      error: 'Não foi possível consultar os dispositivos elegíveis no servidor.',
    };
  }

  let rows = (Array.isArray(data) ? data : []) as EligiblePushTargetRow[];

  // Se um device_fingerprint específico foi solicitado (ex.: botão de teste neste aparelho),
  // filtra exclusivamente entre os alvos já validados pela RPC de isolamento por perfil.
  if (deviceFingerprint && rows.length > 0) {
    const ids = rows.map((r) => r.subscription_id);
    const { data: fpRows } = await supabaseAdmin
      .from('push_subscriptions')
      .select('id')
      .in('id', ids)
      .eq('device_fingerprint', deviceFingerprint);
    const allowedIds = new Set(
      (fpRows ?? []).map((r) => String((r as { id: string }).id)),
    );
    rows = rows.filter((r) => allowedIds.has(r.subscription_id));
  }

  return { ok: true, rows };
}

function extractWebPushErrorDetail(err: unknown): {
  readonly statusCode: number;
  readonly detail: string;
} {
  if (!err || typeof err !== 'object') {
    return { statusCode: 0, detail: 'Erro desconhecido no serviço de Push.' };
  }
  const obj = err as {
    statusCode?: unknown;
    body?: unknown;
    message?: unknown;
  };
  const statusCode = Number(obj.statusCode ?? 0) || 0;
  const rawBody = typeof obj.body === 'string' ? obj.body.trim() : '';
  const rawMsg = typeof obj.message === 'string' ? obj.message.trim() : '';
  const combined = [
    statusCode > 0 ? `HTTP ${statusCode}` : '',
    rawBody || rawMsg,
  ]
    .filter(Boolean)
    .join(' — ');
  return {
    statusCode,
    detail: (combined || 'Falha no envio Web Push VAPID.').slice(0, 320),
  };
}

/**
 * Helper server-side reutilizável para disparo isolado de Web Push VAPID.
 * Utiliza exclusivamente a RPC `get_eligible_push_targets` no Supabase para
 * garantir isolamento estrito entre contas e perfis (`client_user` vs `admin_only`).
 */
export async function dispatchPushInternal(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  params: DispatchPushInternalParams,
): Promise<DispatchPushInternalResult> {
  const eventType = params.event_type.trim().slice(0, 80) || 'general_notification';
  const category: PushCategory = ALLOWED_CATEGORIES.includes(params.category)
    ? params.category
    : 'general';

  const resolvedScope: PushTargetScope =
    params.target_scope === 'admin_only' ||
    params.target_scope === 'client_user' ||
    params.target_scope === 'both'
      ? params.target_scope
      : params.recipient_role === 'admin'
        ? 'admin_only'
        : 'client_user';

  const rawRecipientUserId =
    typeof params.recipient_user_id === 'string' &&
    UUID_PATTERN.test(params.recipient_user_id.trim())
      ? params.recipient_user_id.trim()
      : null;

  const deviceFingerprint =
    typeof params.device_fingerprint === 'string' &&
    params.device_fingerprint.trim().length > 0
      ? params.device_fingerprint.trim().slice(0, 128)
      : null;

  const notificationEventId =
    typeof params.notification_event_id === 'string' &&
    UUID_PATTERN.test(params.notification_event_id.trim())
      ? params.notification_event_id.trim()
      : null;

  const title =
    params.title.trim().slice(0, 120) || 'Mariane Quintiliano — Nail Designer';
  const messageBody =
    params.body.trim().slice(0, 320) ||
    'Você recebeu uma atualização na sua agenda.';

  const explicitUrl =
    typeof params.url === 'string' && params.url.trim().length > 0
      ? sanitizeActionUrl(params.url)
      : null;
  const explicitAdminUrl =
    typeof params.admin_url === 'string' && params.admin_url.trim().length > 0
      ? sanitizeActionUrl(params.admin_url)
      : null;

  const adminDefaultUrl = notificationEventId
    ? `/${getAdminPortalSlug()}/notificacoes/${notificationEventId}`
    : `/${getAdminPortalSlug()}/notificacoes`;
  const clientDefaultUrl = notificationEventId
    ? `/notificacoes/${notificationEventId}`
    : '/notificacoes';

  const vapid = resolveVapidConfig();
  if (!vapid) {
    return {
      ok: true,
      configured: false,
      targeted: 0,
      sent: 0,
      failed: 0,
      removed: 0,
      sentAdmin: 0,
      sentClient: 0,
      message:
        'Chaves VAPID não configuradas no servidor. Notificações em tempo real no app continuam ativas.',
    };
  }

  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch (err) {
    const detail = extractWebPushErrorDetail(err).detail;
    console.error('[push/dispatch] setVapidDetails failed:', detail);
    if (!params.skipHealthReport) {
      await reportBotChannelOutcome({
        channel: 'push_pwa',
        success: false,
        errorMessage: `Configuração VAPID inválida: ${detail}`,
      });
    }
    return {
      ok: false,
      configured: false,
      targeted: 0,
      sent: 0,
      failed: 0,
      removed: 0,
      error: `Configuração VAPID inválida no servidor: ${detail}`,
      lastError: detail,
    };
  }

  const scopesToDispatch: readonly ('admin_only' | 'client_user')[] =
    resolvedScope === 'both'
      ? ['admin_only', 'client_user']
      : [resolvedScope];

  const targets: Array<{
    row: EligiblePushTargetRow;
    actionUrl: string;
  }> = [];
  const seenEndpoints = new Set<string>();

  for (const scope of scopesToDispatch) {
    if (scope === 'client_user' && !rawRecipientUserId) {
      continue;
    }

    const resTargets = await queryEligibleTargetsByScope(
      supabaseAdmin,
      scope,
      rawRecipientUserId,
      category,
      deviceFingerprint,
    );

    if (!resTargets.ok) {
      return {
        ok: false,
        configured: true,
        targeted: 0,
        sent: 0,
        failed: 0,
        removed: 0,
        error: resTargets.error,
      };
    }

    const actionUrlForScope =
      scope === 'admin_only'
        ? explicitAdminUrl && explicitAdminUrl !== '/'
          ? explicitAdminUrl
          : explicitUrl && explicitUrl.startsWith(`/${getAdminPortalSlug()}`)
            ? explicitUrl
            : adminDefaultUrl
        : explicitUrl && explicitUrl !== '/' && !explicitUrl.startsWith(`/${getAdminPortalSlug()}`)
          ? explicitUrl
          : clientDefaultUrl;

    for (const row of resTargets.rows) {
      if (seenEndpoints.has(row.endpoint)) continue;
      seenEndpoints.add(row.endpoint);
      targets.push({ row, actionUrl: actionUrlForScope });
    }
  }

  if (targets.length === 0) {
    return {
      ok: true,
      configured: true,
      targeted: 0,
      sent: 0,
      failed: 0,
      removed: 0,
      sentAdmin: 0,
      sentClient: 0,
    };
  }

  let sentCount = 0;
  let sentAdmin = 0;
  let sentClient = 0;
  let failedCount = 0;
  let lastError: string | null = null;
  const succeededIds: string[] = [];
  const failedRecords: Array<{ id: string; detail: string }> = [];
  const staleIds: string[] = [];

  await Promise.allSettled(
    targets.map(async ({ row, actionUrl }) => {
      const pushTag =
        params.payload_type === 'access_code_otp'
          ? `mq-access-otp-${row.user_id}`
          : `mq-${row.audience_role}-${category}-${Date.now()}`;
      const payload = JSON.stringify({
        type: params.payload_type ?? 'notification',
        otpCode: params.otp_code ?? null,
        targetUserId: params.target_user_id ?? row.user_id,
        title,
        body: messageBody,
        url: actionUrl,
        action_url: actionUrl,
        notification_id: notificationEventId,
        category,
        event_type: eventType,
        audience_role: row.audience_role,
        sound_enabled: Boolean(row.sound_enabled),
        icon: '/mq-logo-192-v4.png',
        badge: '/mq-favicon-64-v4.png',
        tag: pushTag,
        timestamp: Date.now(),
        data: {
          title,
          body: messageBody,
          url: actionUrl,
          tag: pushTag,
          icon: '/mq-logo-192-v4.png',
          badge: '/mq-favicon-64-v4.png',
          category,
          event_type: eventType,
          audience_role: row.audience_role,
          notification_id: notificationEventId,
        },
      });

      try {
        await webpush.sendNotification(
          {
            endpoint: row.endpoint,
            keys: {
              p256dh: row.p256dh,
              auth: row.auth,
            },
          },
          payload,
          { TTL: 86400, urgency: 'high' },
        );
        sentCount += 1;
        succeededIds.push(row.subscription_id);
        if (row.audience_role === 'admin') {
          sentAdmin += 1;
        } else {
          sentClient += 1;
        }
      } catch (err) {
        failedCount += 1;
        const { statusCode, detail } = extractWebPushErrorDetail(err);
        lastError = detail;
        console.error('[push/dispatch] delivery failed:', {
          subscriptionId: row.subscription_id,
          statusCode,
          detail,
        });
        if (statusCode === 404 || statusCode === 410) {
          staleIds.push(row.subscription_id);
        } else {
          failedRecords.push({ id: row.subscription_id, detail });
        }
      }
    }),
  );

  const nowIso = new Date().toISOString();
  if (succeededIds.length > 0) {
    try {
      await supabaseAdmin
        .from('push_subscriptions')
        .update({ last_push_success_at: nowIso, last_push_error: null })
        .in('id', succeededIds);
    } catch {
      // Compatibilidade silenciosa caso colunas de diagnóstico ainda não existam
    }
  }

  if (failedRecords.length > 0) {
    await Promise.allSettled(
      failedRecords.map(async (item) => {
        try {
          await supabaseAdmin
            .from('push_subscriptions')
            .update({ last_push_error: item.detail })
            .eq('id', item.id);
        } catch {
          // Compatibilidade silenciosa
        }
      }),
    );
  }

  if (staleIds.length > 0) {
    await supabaseAdmin
      .from('push_subscriptions')
      .delete()
      .in('id', staleIds);
  }

  if (notificationEventId && sentCount > 0) {
    await supabaseAdmin
      .from('notification_events')
      .update({ push_dispatched_at: nowIso })
      .eq('id', notificationEventId);
  }

  // Reporta saúde do canal Web Push PWA para monitoramento da proprietária
  // (ignora falhas exclusivas 404/410 de dispositivos antigos já limpos)
  if (!params.skipHealthReport && targets.length > 0) {
    if (sentCount > 0) {
      await reportBotChannelOutcome({
        channel: 'push_pwa',
        success: true,
      });
    } else if (failedRecords.length > 0) {
      await reportBotChannelOutcome({
        channel: 'push_pwa',
        success: false,
        errorMessage:
          lastError ?? 'Falha ao entregar notificação Web Push VAPID.',
      });
    }
  }

  return {
    ok: true,
    configured: true,
    targeted: targets.length,
    sent: sentCount,
    failed: failedCount,
    removed: staleIds.length,
    sentAdmin,
    sentClient,
    lastError,
  };
}

function withPushTestReason(result: DispatchPushInternalResult) {
  const reason = !result.configured
    ? 'vapid_not_configured'
    : result.sent > 0
      ? 'push_delivered'
      : result.targeted === 0
        ? 'no_eligible_push_subscription'
        : result.failed > 0
          ? 'push_delivery_failed'
          : 'unknown';
  return { ...result, reason };
}

/**
 * Serverless Function: POST /api/push/dispatch
 *
 * Envio 100% gratuito via Web Push VAPID (`web-push`) com isolamento estrito
 * por pessoa e por perfil (`audience_role`: `'client'` vs `'admin'`) via RPC
 * `get_eligible_push_targets`.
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

  if (!enforceOriginAndCsrf(req, res)) {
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

  const caller = await verifyPushCaller(req, supabaseAdmin);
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

  const isSelfTestRoute =
    typeof req.url === 'string' && req.url.includes('push_test_self');
  const eventType =
    typeof body.event_type === 'string' && body.event_type.trim()
      ? body.event_type.trim().slice(0, 80)
      : isSelfTestRoute
        ? 'device_push_test'
        : 'general_notification';

  const rawCategory =
    typeof body.category === 'string' ? body.category.trim().toLowerCase() : 'general';
  const category: PushCategory = ALLOWED_CATEGORIES.includes(
    rawCategory as PushCategory,
  )
    ? (rawCategory as PushCategory)
    : 'general';

  const resolvedScope: PushTargetScope =
    body.target_scope === 'admin_only' ||
    body.target_scope === 'client_user' ||
    body.target_scope === 'both'
      ? body.target_scope
      : body.recipient_role === 'admin'
        ? 'admin_only'
        : 'client_user';

  const rawRecipientUserId =
    typeof body.recipient_user_id === 'string' &&
    UUID_PATTERN.test(body.recipient_user_id.trim())
      ? body.recipient_user_id.trim()
      : null;

  // RBAC estrito: clientes NUNCA podem disparar push livre, nem mirar admin_only,
  // nem escolher texto/URL livres. A única exceção permitida para cliente é o
  // autoteste do próprio aparelho (`event_type === 'device_push_test'`) com conteúdo fixo no servidor.
  if (!caller.isStaff) {
    const isSelfDeviceTest =
      eventType === 'device_push_test' &&
      resolvedScope === 'client_user' &&
      (rawRecipientUserId === null || rawRecipientUserId === caller.userId);

    if (!isSelfDeviceTest) {
      res.status(403).json({
        ok: false,
        error:
          'Acesso restrito. Apenas administradoras podem disparar notificações customizadas.',
      });
      return;
    }

    const selfTestAllowed = await enforcePersistentRateLimits(res, [
      {
        actionName: 'client_push_self_test',
        identifier: caller.userId,
        maxHits: 5,
        windowSeconds: 300,
        lockSeconds: 300,
        progressive: false,
      },
    ]);
    if (!selfTestAllowed) {
      return;
    }

    const selfResult = await dispatchPushInternal(supabaseAdmin, {
      event_type: 'device_push_test',
      category: 'general',
      target_scope: 'client_user',
      recipient_user_id: caller.userId,
      device_fingerprint: body.device_fingerprint ?? null,
      notification_event_id: null,
      title: 'Mariane Quintiliano — Notificação de teste',
      body: 'As notificações Push PWA deste aparelho estão ativas e funcionando corretamente.',
      url: '/notificacoes',
      admin_url: null,
    });

    if (!selfResult.ok) {
      res.status(500).json({
        ok: false,
        error: selfResult.error ?? 'Falha ao testar notificação Web Push.',
      });
      return;
    }

    res.status(200).json(withPushTestReason(selfResult));
    return;
  }

  const effectiveRecipientUserId =
    resolvedScope === 'admin_only' ? null : rawRecipientUserId;

  const result = await dispatchPushInternal(supabaseAdmin, {
    event_type: eventType,
    category,
    target_scope: resolvedScope,
    recipient_user_id: effectiveRecipientUserId,
    device_fingerprint: body.device_fingerprint ?? null,
    notification_event_id: body.notification_event_id ?? null,
    title:
      typeof body.title === 'string' && body.title.trim().length > 0
        ? body.title
        : 'Mariane Quintiliano — Nail Designer',
    body:
      typeof body.body === 'string' && body.body.trim().length > 0
        ? body.body
        : 'Você recebeu uma atualização na sua agenda.',
    url: typeof body.url === 'string' ? body.url : null,
    admin_url: typeof body.admin_url === 'string' ? body.admin_url : null,
  });

  if (!result.ok) {
    res.status(500).json({
      ok: false,
      error: result.error ?? 'Falha ao disparar notificação Web Push.',
    });
    return;
  }

  res.status(200).json(
    eventType === 'device_push_test' ? withPushTestReason(result) : result,
  );
}
