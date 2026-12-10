import { bootstrapSupabaseClient } from '../lib/supabase';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';

/**
 * Camada única das RPCs de notificação do contrato:
 *   • get_my_notifications        (cliente autenticada e equipe)
 *   • clear_quick_notifications_panel
 *   • mark_notification_read
 *   • get_notification_detail
 *
 * Cliente: chama a RPC direto no Supabase (auth.uid() real).
 * Equipe:  chama `/api/admin/services`, que usa as pontes staff_* com Service Role,
 *          porque o painel usa sessão 2FA própria e não tem JWT do Supabase.
 */

export type NotificationScope = 'popover' | 'full';
export type NotificationFilter = 'all' | 'unread' | 'read';

export interface NotificationActor {
  readonly isStaff: boolean;
  readonly sessionToken?: string | null;
}

export interface NotificationItem {
  readonly id: string;
  readonly recipientRole: string;
  readonly recipientUserId: string | null;
  readonly eventType: string;
  readonly category: string;
  readonly severity: string;
  readonly title: string;
  readonly message: string;
  readonly summaryShort: string | null;
  readonly relatedEntityType: string | null;
  readonly relatedEntityId: string | null;
  readonly actionUrl: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly isRead: boolean;
  readonly readAt: string | null;
  readonly clearedFromPopover: boolean;
  readonly createdAt: string;
}

export interface NotificationListResult {
  readonly ok: boolean;
  readonly items: NotificationItem[];
  readonly total: number;
  readonly unreadCount: number;
  readonly unreadPopoverCount: number;
  readonly totalUnreadCount: number;
}

export interface NotificationDetailResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly notification?: NotificationItem;
  readonly relatedData?: Record<string, unknown>;
  readonly availableActions?: string[];
}

export interface NotificationQuery {
  readonly scope?: NotificationScope;
  readonly filter?: NotificationFilter;
  readonly category?: string;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export const EMPTY_NOTIFICATION_LIST: NotificationListResult = {
  ok: false,
  items: [],
  total: 0,
  unreadCount: 0,
  unreadPopoverCount: 0,
  totalUnreadCount: 0,
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function toNotificationItem(raw: unknown): NotificationItem {
  const row = asRecord(raw);
  const metadata = asRecord(row.metadata);
  return {
    id: String(row.id ?? ''),
    recipientRole:
      typeof row.recipient_role === 'string' ? row.recipient_role : 'client',
    recipientUserId: toStringOrNull(row.recipient_user_id),
    eventType: typeof row.event_type === 'string' ? row.event_type : 'event',
    category: typeof row.category === 'string' ? row.category : 'general',
    severity: typeof row.severity === 'string' ? row.severity : 'info',
    title: typeof row.title === 'string' ? row.title : 'Atualização',
    message: typeof row.message === 'string' ? row.message : '',
    summaryShort: toStringOrNull(row.summary_short),
    relatedEntityType: toStringOrNull(row.related_entity_type),
    relatedEntityId: toStringOrNull(row.related_entity_id),
    actionUrl: toStringOrNull(row.action_url),
    metadata: Object.keys(metadata).length > 0 ? metadata : null,
    isRead: Boolean(row.is_read),
    readAt: toStringOrNull(row.read_at),
    clearedFromPopover: Boolean(row.cleared_from_popover),
    createdAt:
      typeof row.created_at === 'string'
        ? row.created_at
        : new Date().toISOString(),
  };
}

export function mapNotificationList(payload: unknown): NotificationListResult {
  const data = asRecord(payload);
  const items = Array.isArray(data.items)
    ? data.items.map(toNotificationItem)
    : [];
  const asNumber = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

  return {
    ok: data.ok === true,
    items,
    total: asNumber(data.total, items.length),
    unreadCount: asNumber(data.unread_count, items.filter((i) => !i.isRead).length),
    unreadPopoverCount: asNumber(
      data.unread_popover_count,
      items.filter((i) => !i.isRead && !i.clearedFromPopover).length,
    ),
    totalUnreadCount: asNumber(data.total_unread_count, 0),
  };
}

export function mapNotificationDetail(payload: unknown): NotificationDetailResult {
  const data = asRecord(payload);
  const related = asRecord(data.related_data);
  const notification = data.notification
    ? toNotificationItem(data.notification)
    : undefined;

  return {
    ok: data.ok === true,
    code: typeof data.code === 'string' ? data.code : undefined,
    message: typeof data.message === 'string' ? data.message : undefined,
    notification,
    relatedData: Object.keys(related).length > 0 ? related : undefined,
    availableActions: Array.isArray(data.available_actions)
      ? data.available_actions.filter(
          (item): item is string => typeof item === 'string',
        )
      : undefined,
  };
}

async function staffHeaders(
  sessionToken: string | null,
  json: boolean,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (sessionToken && sessionToken.trim().length > 0) {
    headers.Authorization = `Bearer ${sessionToken.trim()}`;
  }
  return headers;
}

/** Lista as notificações de quem está logado (popover ou tela completa). */
export async function loadNotifications(
  actor: NotificationActor,
  query: NotificationQuery = {},
): Promise<NotificationListResult> {
  const scope = query.scope ?? 'full';
  const filter = query.filter ?? 'all';
  const category = query.category ?? 'all';

  if (actor.isStaff) {
    const params = new URLSearchParams({
      resource: 'notifications',
      scope,
      filter,
      category,
      limit: String(query.limit ?? (scope === 'popover' ? 15 : 50)),
      offset: String(query.offset ?? 0),
    });
    if (query.search) params.set('search', query.search);

    const response = await fetch(`/api/admin/services?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, false),
    });
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      throw new Error(
        extractApiErrorMessage(data, 'Não foi possível carregar as notificações.'),
      );
    }
    return mapNotificationList(data);
  }

  const client = await bootstrapSupabaseClient();
  if (!client) return EMPTY_NOTIFICATION_LIST;

  const { data, error } = await client.rpc('get_my_notifications', {
    p_scope: scope,
    p_filter: filter,
    p_category: category,
    p_search: query.search ?? null,
    p_limit: query.limit ?? (scope === 'popover' ? 15 : 50),
    p_offset: query.offset ?? 0,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar as notificações.');
  }

  return mapNotificationList(data);
}

/**
 * Limpa o popup do sininho. A notificação continua na tela completa
 * (a RPC só grava cleared_from_popover para este usuário).
 */
export async function clearNotificationsPanel(
  actor: NotificationActor,
): Promise<number> {
  if (actor.isStaff) {
    const response = await fetch('/api/admin/services', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, true),
      body: JSON.stringify({ action: 'clear-notifications-panel' }),
    });
    const data = await readApiJsonSafe<{ cleared?: number; error?: unknown }>(
      response,
    );
    if (!response.ok) {
      throw new Error(
        extractApiErrorMessage(data, 'Não foi possível limpar o painel.'),
      );
    }
    return typeof data?.cleared === 'number' ? data.cleared : 0;
  }

  const client = await bootstrapSupabaseClient();
  if (!client) return 0;

  const { data, error } = await client.rpc('clear_quick_notifications_panel');
  if (error) {
    throw new Error(error.message || 'Não foi possível limpar o painel.');
  }
  return typeof data === 'number' ? data : 0;
}

/** Marca uma notificação como lida (ou todas, com `markAll`). */
export async function markNotificationRead(
  actor: NotificationActor,
  options: { readonly id?: string | null; readonly markAll?: boolean } = {},
): Promise<boolean> {
  const markAll = options.markAll === true;

  if (actor.isStaff) {
    const response = await fetch('/api/admin/services', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, true),
      body: JSON.stringify(
        markAll
          ? { action: 'mark-all-notifications-read' }
          : { action: 'mark-notification-read', id: options.id },
      ),
    });
    const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(
      response,
    );
    if (!response.ok || !data?.ok) {
      throw new Error(
        extractApiErrorMessage(data, 'Não foi possível marcar como lida.'),
      );
    }
    return true;
  }

  const client = await bootstrapSupabaseClient();
  if (!client) return false;

  const { data, error } = await client.rpc('mark_notification_read', {
    p_notification_id: markAll ? null : (options.id ?? null),
    p_mark_all: markAll,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível marcar como lida.');
  }
  return data === true;
}

/** Detalhe rico: agendamento, serviço, cliente, histórico, arquivo e ações. */
export async function loadNotificationDetail(
  actor: NotificationActor,
  notificationId: string,
): Promise<NotificationDetailResult> {
  if (actor.isStaff) {
    const params = new URLSearchParams({
      resource: 'notification-detail',
      id: notificationId,
    });
    const response = await fetch(`/api/admin/services?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, false),
    });
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      throw new Error(
        extractApiErrorMessage(data, 'Não foi possível abrir o detalhe.'),
      );
    }
    return mapNotificationDetail(data);
  }

  const client = await bootstrapSupabaseClient();
  if (!client) {
    return { ok: false, code: 'no_client', message: 'Supabase indisponível.' };
  }

  const { data, error } = await client.rpc('get_notification_detail', {
    p_notification_id: notificationId,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível abrir o detalhe.');
  }
  return mapNotificationDetail(data);
}
