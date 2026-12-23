import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { matchesNotificationCategoryOption } from '../utils/archivesNotifications';
import { isClientAllowedNotification } from '../utils/sessionIsolation';

export { isClientAllowedNotification };

/**
 * Camada única das RPCs de notificação do contrato:
 *   • client_list_notifications_fast / get_my_notifications (cliente autenticada)
 *   • admin_list_notifications_fast / /api/admin/services   (equipe/admin)
 *   • clear_quick_notifications_panel
 *   • client_mark_notifications_read / admin_mark_notifications_read
 *   • get_notification_detail
 *
 * Isolamento absoluto: Cliente NUNCA chama RPCs administrativas nem recebe
 * eventos administrativos (defesa em profundidade via isClientAllowedNotification).
 */

export type NotificationScope = 'popover' | 'full';
export type NotificationFilter = 'all' | 'unread' | 'read';

export interface NotificationActor {
  readonly isStaff: boolean;
  readonly userId?: string | null;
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
  readonly notificationCode?: string | null;
  readonly resolutionStatus?: string | null;
  readonly resolvedAt?: string | null;
  readonly autoReadReason?: string | null;
}

export function isNotificationAutoResolved(
  item: Pick<NotificationItem, 'resolutionStatus'> | null | undefined,
): boolean {
  if (!item?.resolutionStatus) return false;
  return item.resolutionStatus.trim().toLowerCase() === 'resolved';
}

export function isNotificationEffectivelyUnread(
  item: Pick<NotificationItem, 'isRead' | 'resolutionStatus'> | null | undefined,
): boolean {
  if (!item) return false;
  if (isNotificationAutoResolved(item)) return false;
  return !item.isRead;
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

// Barramento leve para sincronizar badge da Sidebar, Topbar e telas em tempo real
type NotificationsSyncListener = () => void;
const syncListeners = new Set<NotificationsSyncListener>();

export function subscribeNotificationsSync(
  listener: NotificationsSyncListener,
): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

export function emitNotificationsSync(): void {
  for (const listener of syncListeners) {
    try {
      listener();
    } catch {
      // ignora erro isolado de ouvinte
    }
  }
}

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
  const resolutionStatus = toStringOrNull(
    row.resolution_status ?? row.resolutionStatus ?? metadata.resolution_status,
  );
  const resolvedAt = toStringOrNull(
    row.resolved_at ?? row.resolvedAt ?? metadata.resolved_at,
  );
  const autoReadReason = toStringOrNull(
    row.auto_read_reason ?? row.autoReadReason ?? metadata.auto_read_reason,
  );
  const notificationCode = toStringOrNull(
    row.notification_code ?? row.notificationCode ?? metadata.notification_code,
  );
  const isResolved =
    resolutionStatus !== null &&
    resolutionStatus.trim().toLowerCase() === 'resolved';

  return {
    id: String(row.id ?? ''),
    recipientRole:
      typeof row.recipient_role === 'string'
        ? row.recipient_role
        : typeof row.recipientRole === 'string'
          ? row.recipientRole
          : 'client',
    recipientUserId: toStringOrNull(row.recipient_user_id ?? row.recipientUserId),
    eventType:
      typeof row.event_type === 'string'
        ? row.event_type
        : typeof row.eventType === 'string'
          ? row.eventType
          : 'general',
    category: typeof row.category === 'string' ? row.category : 'general',
    severity: typeof row.severity === 'string' ? row.severity : 'info',
    title: typeof row.title === 'string' ? row.title : 'Atualização',
    message: typeof row.message === 'string' ? row.message : '',
    summaryShort: toStringOrNull(row.summary_short ?? row.summaryShort),
    relatedEntityType: toStringOrNull(
      row.entity_type ?? row.related_entity_type ?? row.relatedEntityType,
    ),
    relatedEntityId: toStringOrNull(
      row.entity_id ?? row.related_entity_id ?? row.relatedEntityId,
    ),
    actionUrl: toStringOrNull(row.action_url ?? row.actionUrl),
    metadata: Object.keys(metadata).length > 0 ? metadata : null,
    isRead: Boolean(row.is_read ?? row.isRead) || isResolved,
    readAt: toStringOrNull(row.read_at ?? row.readAt) ?? resolvedAt,
    clearedFromPopover: Boolean(
      row.cleared_from_popover ?? row.clearedFromPopover,
    ),
    createdAt:
      typeof row.created_at === 'string'
        ? row.created_at
        : typeof row.createdAt === 'string'
          ? row.createdAt
          : new Date().toISOString(),
    notificationCode,
    resolutionStatus,
    resolvedAt,
    autoReadReason,
  };
}

export function mapNotificationList(payload: unknown): NotificationListResult {
  const data = asRecord(payload);
  const rawList = Array.isArray(data.items)
    ? data.items
    : Array.isArray(data.notifications)
      ? data.notifications
      : Array.isArray(payload)
        ? payload
        : [];
  const items = rawList.map(toNotificationItem);
  const asNumber = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

  const unreadFallback = items.filter(isNotificationEffectivelyUnread).length;
  const unreadPopoverFallback = items.filter(
    (i) => isNotificationEffectivelyUnread(i) && !i.clearedFromPopover,
  ).length;

  const hasAutoResolvedMismatch = items.some((i) => isNotificationAutoResolved(i));
  const rawUnread = asNumber(
    data.unreadCount ?? data.unread_count,
    unreadFallback,
  );
  const unreadCount = hasAutoResolvedMismatch
    ? Math.min(rawUnread, unreadFallback)
    : rawUnread;
  const rawUnreadPopover = asNumber(
    data.unreadPopoverCount ?? data.unread_popover_count,
    unreadPopoverFallback,
  );
  const unreadPopoverCount = hasAutoResolvedMismatch
    ? Math.min(rawUnreadPopover, unreadPopoverFallback)
    : rawUnreadPopover;
  const rawTotalUnread = asNumber(
    data.totalUnreadCount ?? data.total_unread_count,
    unreadCount,
  );
  const totalUnreadCount = hasAutoResolvedMismatch
    ? Math.min(rawTotalUnread, unreadFallback)
    : rawTotalUnread;

  return {
    ok:
      data.ok !== false &&
      (data.ok === true ||
        Array.isArray(data.items) ||
        Array.isArray(data.notifications) ||
        Array.isArray(payload)),
    items,
    total: asNumber(data.total, items.length),
    unreadCount,
    unreadPopoverCount,
    totalUnreadCount,
  };
}

export function mapNotificationDetail(payload: unknown): NotificationDetailResult {
  const data = asRecord(payload);
  const related = asRecord(data.related_data ?? data.relatedData);
  const notification = data.notification
    ? toNotificationItem(data.notification)
    : undefined;
  const rawActions = data.available_actions ?? data.availableActions;

  return {
    ok: data.ok === true,
    code: typeof data.code === 'string' ? data.code : undefined,
    message: typeof data.message === 'string' ? data.message : undefined,
    notification,
    relatedData: Object.keys(related).length > 0 ? related : undefined,
    availableActions: Array.isArray(rawActions)
      ? rawActions.filter((item): item is string => typeof item === 'string')
      : undefined,
  };
}

// ============================================================================
// Store determinístico para preview local (quando Supabase não está configurado)
// ============================================================================

interface PreviewNotificationEntry {
  item: NotificationItem;
  relatedData: Record<string, unknown>;
  availableActions: string[];
}

const PREVIEW_STAFF_NOTIFICATIONS: PreviewNotificationEntry[] = [
  {
    item: {
      id: 'notif-admin-verif-1',
      recipientRole: 'admin',
      recipientUserId: null,
      eventType: 'whatsapp_verification_requested',
      category: 'verifications',
      severity: 'info',
      title: 'Verificação de WhatsApp solicitada',
      message:
        'Larissa Mendonça ((69) 99333-4455) solicitou o código de 6 dígitos para liberar o primeiro acesso.',
      summaryShort: 'Larissa Mendonça · (69) 99333-4455 · Aguardando envio',
      relatedEntityType: 'whatsapp_verification',
      relatedEntityId: 'wv-preview-1',
      actionUrl: '/gestao-mq-privado/clientes?aba=verificacoes',
      metadata: {
        verification_id: 'wv-preview-1',
        client_name: 'Larissa Mendonça',
        phone: '5569993334455',
        expiry_minutes: 15,
        expires_at: new Date(Date.now() + 13 * 60_000).toISOString(),
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    },
    relatedData: {
      client_name: 'Larissa Mendonça',
      client_email: 'larissa.m@email.com',
      registered_phone: '(69) 99333-4455',
      whatsapp_verified: false,
      verification: {
        id: 'wv-preview-1',
        status: 'pending',
        attempts: 0,
        max_attempts: 5,
        phone: '5569993334455',
        expires_at: new Date(Date.now() + 13 * 60_000).toISOString(),
        created_at: new Date(Date.now() - 2 * 60_000).toISOString(),
        dispatch_mode: 'free_assisted',
      },
    },
    availableActions: ['open_whatsapp_verifications'],
  },
  {
    item: {
      id: 'notif-admin-1',
      recipientRole: 'owner',
      recipientUserId: null,
      eventType: 'new_booking',
      category: 'bookings',
      severity: 'success',
      title: 'Novo agendamento confirmado',
      message:
        'Larissa Mendonça reservou Manutenção de Fibra e Nail Art para 12/12/2026 às 19:00 (#MQ-8419).',
      summaryShort: 'Larissa Mendonça · 12/12 às 19:00 · R$ 165,00',
      relatedEntityType: 'appointment',
      relatedEntityId: 'apt-8419',
      actionUrl: '/gestao-mq-privado/notificacoes/notif-admin-1',
      metadata: {
        booking_code: 'MQ-8419',
        client_name: 'Larissa Mendonça',
        service_name: 'Manutenção de Fibra e Nail Art',
        scheduled_date: '2026-12-12',
        start_time: '19:00',
        end_time: '20:30',
        period: 'night',
        price: 165,
        status: 'confirmed',
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
    relatedData: {
      appointment: {
        booking_code: 'MQ-8419',
        service_name: 'Manutenção de Fibra e Nail Art',
        scheduled_date: '2026-12-12',
        start_time: '19:00',
        end_time: '20:30',
        period: 'night',
        price: 165,
        status: 'confirmed',
      },
      client: {
        full_name: 'Larissa Mendonça',
        phone: '(92) 99123-4455',
      },
      late_tolerance_minutes: 15,
    },
    availableActions: ['open_appointment', 'contact_whatsapp'],
  },
  {
    item: {
      id: 'notif-admin-2',
      recipientRole: 'owner',
      recipientUserId: null,
      eventType: 'payment_recorded',
      category: 'payments',
      severity: 'success',
      title: 'Pagamento registrado e recibo emitido',
      message:
        'Beatriz Oliveira enviou sinal de R$ 50,00 via Pix para Blindagem em Gel (saldo pendente R$ 100,00).',
      summaryShort: 'Pix R$ 50,00 · Beatriz Oliveira · Recibo #REC-002',
      relatedEntityType: 'payment',
      relatedEntityId: 'pay-002',
      actionUrl: '/gestao-mq-privado/notificacoes/notif-admin-2',
      metadata: {
        client_name: 'Beatriz Oliveira',
        service_name: 'Blindagem em Gel',
        method: 'pix',
        payment_type: 'deposit',
        amount_paid: 50,
        amount_pending: 100,
        receipt_code: 'REC-20261209-002',
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 48 * 60_000).toISOString(),
    },
    relatedData: {
      payment: {
        method: 'pix',
        payment_type: 'deposit',
        amount_paid: 50,
        amount_pending: 100,
        status: 'paid',
      },
      receipt: {
        receipt_code: 'REC-20261209-002',
      },
      appointment: {
        booking_code: 'MQ-261209-BO02',
        service_name: 'Blindagem em Gel',
        scheduled_date: '2026-12-09',
        start_time: '14:00',
        client_name: 'Beatriz Oliveira',
      },
      service_name: 'Blindagem em Gel',
    },
    availableActions: ['open_payment', 'open_receipt', 'open_appointment'],
  },
  {
    item: {
      id: 'notif-admin-3',
      recipientRole: 'owner',
      recipientUserId: null,
      eventType: 'rescheduled_booking',
      category: 'reschedules',
      severity: 'info',
      title: 'Reagendamento confirmado no prazo',
      message:
        'Camila Ferreira alterou o atendimento de Manutenção de Blindagem Premium de 09/12 às 15:00 para 12/12 às 10:00.',
      summaryShort: '09/12 15:00 → 12/12 10:00 · Camila Ferreira',
      relatedEntityType: 'appointment',
      relatedEntityId: 'apt-resched-3',
      actionUrl: '/gestao-mq-privado/notificacoes/notif-admin-3',
      metadata: {
        client_name: 'Camila Ferreira',
        service_name: 'Manutenção de Blindagem Premium',
        old_date: '2026-12-09',
        old_start_time: '15:00',
        new_date: '2026-12-12',
        new_start_time: '10:00',
        new_booking_code: 'MQ-261212-CF03',
        channel: 'whatsapp',
      },
      isRead: true,
      readAt: new Date(Date.now() - 95 * 60_000).toISOString(),
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 120 * 60_000).toISOString(),
    },
    relatedData: {
      appointment: {
        booking_code: 'MQ-261212-CF03',
        service_name: 'Manutenção de Blindagem Premium',
        scheduled_date: '2026-12-12',
        start_time: '10:00',
        end_time: '11:30',
        status: 'confirmed',
      },
      client: {
        full_name: 'Camila Ferreira',
        phone: '(92) 99111-2222',
      },
    },
    availableActions: ['open_appointment', 'contact_whatsapp'],
  },
  {
    item: {
      id: 'notif-admin-4',
      recipientRole: 'owner',
      recipientUserId: null,
      eventType: 'renewal_requested',
      category: 'renewals',
      severity: 'warning',
      title: 'Solicitação de renovação após atraso',
      message:
        'Juliana Castro solicitou avaliação para remarcar o atendimento suspenso por atraso acima de 15 minutos.',
      summaryShort: 'Aguardando decisão da proprietária · Juliana Castro',
      relatedEntityType: 'renewal_request',
      relatedEntityId: 'ren-004',
      actionUrl: '/gestao-mq-privado/notificacoes/notif-admin-4',
      metadata: {
        client_name: 'Juliana Castro',
        service_name: 'Alongamento em Gel Moldado',
        scheduled_date: '2026-12-09',
        start_time: '11:00',
        late_tolerance_minutes: 15,
        justification: 'Fiquei presa no trânsito na ponte, consigo chegar em 20 minutos.',
        status: 'pending',
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 180 * 60_000).toISOString(),
    },
    relatedData: {
      renewal_request: {
        justification:
          'Fiquei presa no trânsito na ponte, consigo chegar em 20 minutos.',
        status: 'pending',
        admin_note: '',
      },
      appointment: {
        booking_code: 'MQ-261209-JC04',
        service_name: 'Alongamento em Gel Moldado',
        scheduled_date: '2026-12-09',
        start_time: '11:00',
        status: 'suspended',
      },
      late_tolerance_minutes: 15,
    },
    availableActions: ['open_renewal_queue', 'open_appointment'],
  },
  {
    item: {
      id: 'notif-admin-5',
      recipientRole: 'owner',
      recipientUserId: null,
      eventType: 'account_deleted_archived',
      category: 'archives',
      severity: 'info',
      title: 'Conta de cliente excluída e anonimizada (LGPD)',
      message:
        'A titular solicitou a exclusão definitiva dos dados pessoais. O histórico de 3 atendimentos foi preservado de forma anônima em Arquivos.',
      summaryShort: 'Cliente Excluído #A9F21C · Dossiê LGPD disponível',
      relatedEntityType: 'archive',
      relatedEntityId: 'arc-lgpd-04',
      actionUrl: '/gestao-mq-privado/notificacoes/notif-admin-5',
      metadata: {
        anonymized_label: 'Cliente Excluído #A9F21C',
        total_appointments: 3,
        total_financial: 495,
        archive_reason: 'Solicitação do próprio cliente (LGPD)',
      },
      isRead: true,
      readAt: new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
      clearedFromPopover: true,
      createdAt: new Date(Date.now() - 30 * 60 * 60_000).toISOString(),
    },
    relatedData: {
      archive: {
        id: 'arc-lgpd-04',
        archive_category: 'client_account_deleted',
        client_display_label: 'Cliente Excluído #A9F21C',
        archive_reason: 'Solicitação do próprio cliente (LGPD)',
        amount_snapshot: 495,
      },
    },
    availableActions: ['open_archive'],
  },
];

const PREVIEW_CLIENT_NOTIFICATIONS: PreviewNotificationEntry[] = [
  {
    item: {
      id: 'notif-client-1',
      recipientRole: 'client',
      recipientUserId: 'preview-client-id',
      eventType: 'new_booking',
      category: 'bookings',
      severity: 'success',
      title: 'Seu agendamento está confirmado',
      message:
        'Manutenção de Blindagem Premium confirmada para 12/12/2026 às 10:00 no estúdio Mariane Quintiliano.',
      summaryShort: '12/12 às 10:00 · Manutenção de Blindagem Premium',
      relatedEntityType: 'appointment',
      relatedEntityId: 'apt-client-1',
      actionUrl: '/notificacoes/notif-client-1',
      metadata: {
        booking_code: 'MQ-261212-CF03',
        service_name: 'Manutenção de Blindagem Premium',
        scheduled_date: '2026-12-12',
        start_time: '10:00',
        end_time: '11:30',
        period: 'morning',
        price: 160,
        status: 'confirmed',
        late_tolerance_minutes: 15,
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 25 * 60_000).toISOString(),
    },
    relatedData: {
      appointment: {
        booking_code: 'MQ-261212-CF03',
        service_name: 'Manutenção de Blindagem Premium',
        scheduled_date: '2026-12-12',
        start_time: '10:00',
        end_time: '11:30',
        period: 'morning',
        price: 160,
        status: 'confirmed',
      },
      late_tolerance_minutes: 15,
    },
    availableActions: ['open_appointment'],
  },
  {
    item: {
      id: 'notif-client-2',
      recipientRole: 'client',
      recipientUserId: 'preview-client-id',
      eventType: 'receipt_issued',
      category: 'payments',
      severity: 'success',
      title: 'Recibo digital disponível',
      message:
        'Seu pagamento integral de R$ 220,00 via Pix para Alongamento em Fibra de Vidro foi confirmado e o recibo já pode ser baixado.',
      summaryShort: 'Pix R$ 220,00 · Recibo #REC-20261209-001',
      relatedEntityType: 'receipt',
      relatedEntityId: 'rec-001',
      actionUrl: '/notificacoes/notif-client-2',
      metadata: {
        service_name: 'Alongamento em Fibra de Vidro',
        method: 'pix',
        payment_type: 'full',
        amount_paid: 220,
        amount_pending: 0,
        receipt_code: 'REC-20261209-001',
      },
      isRead: false,
      readAt: null,
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
    },
    relatedData: {
      payment: {
        method: 'pix',
        payment_type: 'full',
        amount_paid: 220,
        amount_pending: 0,
      },
      receipt: {
        receipt_code: 'REC-20261209-001',
      },
      appointment: {
        booking_code: 'MQ-261209-CF01',
        service_name: 'Alongamento em Fibra de Vidro',
        scheduled_date: '2026-12-09',
        start_time: '09:30',
        client_name: 'Camila Ferreira',
      },
      service_name: 'Alongamento em Fibra de Vidro',
    },
    availableActions: ['open_receipt', 'open_appointment'],
  },
  {
    item: {
      id: 'notif-client-3',
      recipientRole: 'client',
      recipientUserId: 'preview-client-id',
      eventType: 'cancelled_in_time',
      category: 'cancellations',
      severity: 'warning',
      title: 'Cancelamento no prazo registrado',
      message:
        'Seu agendamento de Blindagem Natural em Gel (06/12 às 16:00) foi cancelado dentro do prazo e salvo em Meus Arquivos.',
      summaryShort: '06/12 às 16:00 · Arquivado em Meus Arquivos',
      relatedEntityType: 'appointment',
      relatedEntityId: 'apt-preview-2',
      actionUrl: '/notificacoes/notif-client-3',
      metadata: {
        booking_code: 'MQ-261206-CF09',
        service_name: 'Blindagem Natural em Gel',
        scheduled_date: '2026-12-06',
        start_time: '16:00',
        cancelled_by: 'Cliente',
        cancellation_reason: 'Imprevisto familiar informado com 28h de antecedência',
        slot_released: true,
      },
      isRead: true,
      readAt: new Date(Date.now() - 26 * 60 * 60_000).toISOString(),
      clearedFromPopover: false,
      createdAt: new Date(Date.now() - 36 * 60 * 60_000).toISOString(),
    },
    relatedData: {
      appointment: {
        booking_code: 'MQ-261206-CF09',
        service_name: 'Blindagem Natural em Gel',
        scheduled_date: '2026-12-06',
        start_time: '16:00',
        status: 'cancelled_in_time',
        cancellation_reason: 'Imprevisto familiar informado com 28h de antecedência',
      },
      archive: {
        id: 'arc-cancelled-02',
      },
    },
    availableActions: ['open_archive'],
  },
];

function getPreviewPool(isStaff: boolean): PreviewNotificationEntry[] {
  return isStaff ? PREVIEW_STAFF_NOTIFICATIONS : PREVIEW_CLIENT_NOTIFICATIONS;
}

function queryPreviewNotifications(
  actor: NotificationActor,
  query: NotificationQuery,
): NotificationListResult {
  const pool = getPreviewPool(actor.isStaff);
  const scope = query.scope ?? 'full';
  const filter = query.filter ?? 'all';
  const category = query.category ?? 'all';
  const searchLower = (query.search ?? '').trim().toLowerCase();

  const totalUnreadCount = pool.filter((e) => !e.item.isRead).length;
  const unreadPopoverCount = pool.filter(
    (e) => !e.item.isRead && !e.item.clearedFromPopover,
  ).length;

  const filtered = pool
    .map((e) => e.item)
    .filter((item) => {
      if (scope === 'popover' && item.clearedFromPopover) return false;
      if (filter === 'unread' && item.isRead) return false;
      if (filter === 'read' && !item.isRead) return false;
      if (
        category !== 'all' &&
        !matchesNotificationCategoryOption(item, category, actor.isStaff)
      ) {
        return false;
      }
      if (searchLower) {
        const hay = `${item.title} ${item.message} ${item.summaryShort ?? ''}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });

  return {
    ok: true,
    items: filtered,
    total: filtered.length,
    unreadCount: filtered.filter((i) => !i.isRead).length,
    unreadPopoverCount,
    totalUnreadCount,
  };
}

async function staffHeaders(
  sessionToken: string | null,
  json: boolean,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, json);
}

/** Lista as notificações de quem está logado (popover ou tela completa). */
export async function loadNotifications(
  actor: NotificationActor,
  query: NotificationQuery = {},
): Promise<NotificationListResult> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    return queryPreviewNotifications(actor, query);
  }

  const scope = query.scope ?? 'full';
  const filter = query.filter ?? 'all';
  const category = query.category ?? 'all';
  // Quando o filtro de categoria agrupa múltiplos tipos no frontend (ex: 'changes'),
  // busca 'all' no servidor e filtra com precisão sem perder registros.
  const serverCategory =
    category === 'all' ||
    ['bookings', 'cancellations', 'reschedules', 'payments', 'inventory', 'archives'].includes(
      category,
    )
      ? category
      : 'all';

  if (actor.isStaff) {
    const requestedLimit = query.limit ?? (scope === 'popover' ? 15 : 40);
    const requestedOffset = query.offset ?? 0;

    // Quando o admin está autenticado com JWT Supabase direto (sem token 2FA legado),
    // consulta a RPC rápida admin_list_notifications_fast diretamente sem hop extra.
    if (!actor.sessionToken) {
      try {
        const directClient = getSupabaseClient();
        if (directClient) {
          const { data: fastData, error: fastError } = await directClient.rpc(
            'admin_list_notifications_fast',
            { p_limit: Math.max(40, requestedLimit + requestedOffset) },
          );
          if (!fastError && fastData && typeof fastData === 'object') {
            const mapped = mapNotificationList(fastData);
            const searchLower = (query.search ?? '').trim().toLowerCase();
            const filtered = mapped.items.filter((item) => {
              if (scope === 'popover' && item.clearedFromPopover) return false;
              if (filter === 'unread' && !isNotificationEffectivelyUnread(item)) {
                return false;
              }
              if (filter === 'read' && isNotificationEffectivelyUnread(item)) {
                return false;
              }
              if (
                category !== 'all' &&
                !matchesNotificationCategoryOption(item, category, true)
              ) {
                return false;
              }
              if (searchLower) {
                const hay =
                  `${item.title} ${item.message} ${item.summaryShort ?? ''} ${item.notificationCode ?? ''}`.toLowerCase();
                if (!hay.includes(searchLower)) return false;
              }
              return true;
            });
            const sliced = filtered.slice(
              requestedOffset,
              requestedOffset + requestedLimit,
            );
            return {
              ok: true,
              items: sliced,
              total: filtered.length,
              unreadCount: filtered.filter(isNotificationEffectivelyUnread).length,
              unreadPopoverCount: mapped.items.filter(
                (item) =>
                  isNotificationEffectivelyUnread(item) &&
                  !item.clearedFromPopover,
              ).length,
              totalUnreadCount: mapped.items.filter(
                isNotificationEffectivelyUnread,
              ).length,
            };
          }
        }
      } catch {
        // Fallback transparente para /api/admin/services
      }
    }

    const params = new URLSearchParams({
      resource: 'notifications',
      scope,
      filter,
      category: serverCategory,
      limit: String(requestedLimit),
      offset: String(requestedOffset),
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
    const mapped = mapNotificationList(data);
    if (category !== 'all' && serverCategory === 'all') {
      const items = mapped.items.filter((item) =>
        matchesNotificationCategoryOption(item, category, true),
      );
      return { ...mapped, items, total: items.length };
    }
    return mapped;
  }

  const client = await bootstrapSupabaseClient();
  if (!client) {
    return import.meta.env.DEV
      ? queryPreviewNotifications(actor, query)
      : EMPTY_NOTIFICATION_LIST;
  }

  const requestedLimit = query.limit ?? (scope === 'popover' ? 15 : 40);
  const requestedOffset = query.offset ?? 0;

  // Preferência pela RPC rápida client_list_notifications_fast (com suporte a auto-resolução e notification_code)
  try {
    const { data: fastClientData, error: fastClientError } = await client.rpc(
      'client_list_notifications_fast',
      { p_limit: Math.max(40, requestedLimit + requestedOffset) },
    );
    if (!fastClientError && fastClientData !== null && fastClientData !== undefined) {
      const mapped = mapNotificationList(fastClientData);
      // Defesa em profundidade: bloqueia 100% qualquer evento administrativo ou de outro destinatário
      const safeClientItems = mapped.items.filter((item) =>
        isClientAllowedNotification(item, actor.userId ?? null),
      );
      const searchLower = (query.search ?? '').trim().toLowerCase();
      const filtered = safeClientItems.filter((item) => {
        if (scope === 'popover' && item.clearedFromPopover) return false;
        if (filter === 'unread' && !isNotificationEffectivelyUnread(item)) {
          return false;
        }
        if (filter === 'read' && isNotificationEffectivelyUnread(item)) {
          return false;
        }
        if (
          category !== 'all' &&
          !matchesNotificationCategoryOption(item, category, false)
        ) {
          return false;
        }
        if (searchLower) {
          const hay =
            `${item.title} ${item.message} ${item.summaryShort ?? ''} ${item.notificationCode ?? ''}`.toLowerCase();
          if (!hay.includes(searchLower)) return false;
        }
        return true;
      });
      const sliced = filtered.slice(
        requestedOffset,
        requestedOffset + requestedLimit,
      );
      const totalUnread = safeClientItems.filter(
        isNotificationEffectivelyUnread,
      ).length;
      return {
        ok: true,
        items: sliced,
        total: filtered.length,
        unreadCount: filtered.filter(isNotificationEffectivelyUnread).length,
        unreadPopoverCount: safeClientItems.filter(
          (item) =>
            isNotificationEffectivelyUnread(item) && !item.clearedFromPopover,
        ).length,
        totalUnreadCount: totalUnread,
      };
    }
  } catch {
    // Fallback transparente para get_my_notifications
  }

  const { data, error } = await client.rpc('get_my_notifications', {
    p_scope: scope,
    p_filter: filter,
    p_category: serverCategory,
    p_search: query.search ?? null,
    p_limit: query.limit ?? (scope === 'popover' ? 15 : 80),
    p_offset: query.offset ?? 0,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar as notificações.');
  }

  const mapped = mapNotificationList(data);
  const safeClientItems = mapped.items.filter((item) =>
    isClientAllowedNotification(item, actor.userId ?? null),
  );
  const finalItems =
    category !== 'all' && serverCategory === 'all'
      ? safeClientItems.filter((item) =>
          matchesNotificationCategoryOption(item, category, false),
        )
      : safeClientItems;

  return {
    ok: mapped.ok,
    items: finalItems,
    total: finalItems.length,
    unreadCount: finalItems.filter(isNotificationEffectivelyUnread).length,
    unreadPopoverCount: safeClientItems.filter(
      (item) =>
        isNotificationEffectivelyUnread(item) && !item.clearedFromPopover,
    ).length,
    totalUnreadCount: safeClientItems.filter(isNotificationEffectivelyUnread)
      .length,
  };
}

/**
 * Limpa o popup do sininho. A notificação continua na tela completa
 * (a RPC só grava cleared_from_popover para este usuário).
 */
export async function clearNotificationsPanel(
  actor: NotificationActor,
): Promise<number> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const pool = getPreviewPool(actor.isStaff);
    let cleared = 0;
    for (const entry of pool) {
      if (!entry.item.clearedFromPopover) {
        entry.item = { ...entry.item, clearedFromPopover: true };
        cleared += 1;
      }
    }
    emitNotificationsSync();
    return cleared;
  }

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
    emitNotificationsSync();
    return typeof data?.cleared === 'number' ? data.cleared : 0;
  }

  const client = await bootstrapSupabaseClient();
  if (!client) return 0;

  const { data, error } = await client.rpc('clear_quick_notifications_panel');
  if (error) {
    throw new Error(error.message || 'Não foi possível limpar o painel.');
  }
  emitNotificationsSync();
  return typeof data === 'number' ? data : 0;
}

export interface MarkNotificationReadResult {
  readonly success: boolean;
  readonly markedCount: number;
  readonly notificationId: string | null;
  readonly readAt: string;
  readonly unreadCount: number | null;
}

export class NotificationReadError extends Error {
  readonly code: string;

  constructor(message: string, code = 'UNKNOWN_ERROR') {
    super(message);
    this.name = 'NotificationReadError';
    this.code = code;
  }
}

function parseMarkReadPayload(
  raw: unknown,
  fallbackNotificationId: string | null,
): MarkNotificationReadResult | null {
  const nowIso = new Date().toISOString();
  if (raw === true) {
    return {
      success: true,
      markedCount: 1,
      notificationId: fallbackNotificationId,
      readAt: nowIso,
      unreadCount: null,
    };
  }
  const payload = asRecord(raw);
  const ok =
    payload.success === true ||
    payload.ok === true ||
    typeof payload.marked_count === 'number' ||
    typeof payload.updated === 'number';
  if (!ok) return null;

  const markedCount =
    typeof payload.marked_count === 'number'
      ? payload.marked_count
      : typeof payload.updated === 'number'
        ? payload.updated
        : 0;
  const unreadCount =
    typeof payload.unread_count === 'number'
      ? Math.max(0, payload.unread_count)
      : typeof payload.unread_total === 'number'
        ? Math.max(0, payload.unread_total)
        : null;
  const readAt =
    typeof payload.read_at === 'string' && payload.read_at.trim()
      ? payload.read_at.trim()
      : nowIso;
  const notificationId =
    typeof payload.notification_id === 'string' && payload.notification_id.trim()
      ? payload.notification_id.trim()
      : fallbackNotificationId;

  return {
    success: true,
    markedCount,
    notificationId,
    readAt,
    unreadCount,
  };
}

/**
 * Marca uma notificação como visualizada/lida (ou todas, com `markAll: true`),
 * retornando o contrato canônico `{ success, markedCount, notificationId, readAt, unreadCount }`.
 * - Admin/Proprietária: `admin_mark_notifications_read({ p_notification_id })` (ou PATCH `/api/admin/services` quando via cookie 2FA).
 * - Cliente: estritamente `client_mark_notifications_read({ p_notification_id })` (NUNCA chama RPC admin).
 * - Passa sempre `null` ou UUID válido em `p_notification_id` (nunca `undefined`).
 * - Em falha real de rede/banco, loga `code` + `message` e lança `NotificationReadError` (nunca finge sucesso).
 */
export async function markNotificationReadDetailed(
  actor: NotificationActor,
  options: { readonly id?: string | null; readonly markAll?: boolean } = {},
): Promise<MarkNotificationReadResult> {
  const markAll = options.markAll === true;
  const trimmedId =
    typeof options.id === 'string' && options.id.trim().length > 0
      ? options.id.trim()
      : null;

  if (!markAll && !trimmedId) {
    throw new NotificationReadError(
      'Identificador da notificação ausente para marcar como visualizada.',
      'INVALID_NOTIFICATION_ID',
    );
  }

  const targetNotificationId: string | null = markAll ? null : trimmedId;
  const nowIso = new Date().toISOString();

  if (!getSupabaseClient() && import.meta.env.DEV) {
    const pool = getPreviewPool(actor.isStaff);
    let markedCount = 0;
    for (const entry of pool) {
      if (markAll || entry.item.id === targetNotificationId) {
        if (!entry.item.isRead) {
          markedCount += 1;
        }
        entry.item = {
          ...entry.item,
          isRead: true,
          readAt: entry.item.readAt ?? nowIso,
        };
      }
    }
    const unreadCount = pool.filter((entry) =>
      isNotificationEffectivelyUnread(entry.item),
    ).length;
    emitNotificationsSync();
    return {
      success: true,
      markedCount,
      notificationId: targetNotificationId,
      readAt: nowIso,
      unreadCount,
    };
  }

  if (actor.isStaff) {
    // 1) Tenta primeiro a RPC canônica direta se existir sessão Supabase ativa no navegador
    const directClient = getSupabaseClient() ?? (await bootstrapSupabaseClient());
    let hasBrowserSupabaseSession = false;
    if (directClient) {
      try {
        const { data: sessionData } = await directClient.auth.getSession();
        hasBrowserSupabaseSession = Boolean(sessionData.session?.access_token);
      } catch {
        hasBrowserSupabaseSession = false;
      }
    }

    if (directClient && hasBrowserSupabaseSession) {
      const { data: fastReadData, error: fastReadErr } =
        await directClient.rpc('admin_mark_notifications_read', {
          p_notification_id: targetNotificationId,
        });

      const parsed = !fastReadErr
        ? parseMarkReadPayload(fastReadData, targetNotificationId)
        : null;
      if (parsed) {
        emitNotificationsSync();
        return parsed;
      }

      if (fastReadErr) {
        console.error(
          '[notificationsService] Falha na RPC admin_mark_notifications_read:',
          {
            code: fastReadErr.code ?? 'RPC_ERROR',
            message: fastReadErr.message,
            notificationId: targetNotificationId,
          },
        );
        // Se não há token/cookie 2FA alternativo, propaga o erro real sem mascarar
        if (!actor.sessionToken) {
          throw new NotificationReadError(
            fastReadErr.message || 'Não foi possível marcar a notificação como visualizada.',
            fastReadErr.code ?? 'RPC_ERROR',
          );
        }
      }
    }

    // 2) Caminho administrativo autenticado via cookie HttpOnly / Bearer token (Portal 2FA)
    const response = await fetch('/api/admin/services', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, true),
      body: JSON.stringify(
        markAll
          ? { action: 'mark-all-notifications-read' }
          : { action: 'mark-notification-read', id: targetNotificationId },
      ),
    });
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    const parsedApi = response.ok
      ? parseMarkReadPayload(data, targetNotificationId)
      : null;
    if (!response.ok || !parsedApi) {
      const errorMsg = extractApiErrorMessage(
        data,
        'Não foi possível marcar a notificação como visualizada.',
      );
      const errorCode = `HTTP_${response.status}`;
      console.error(
        '[notificationsService] Falha ao marcar notificação admin via /api/admin/services:',
        {
          code: errorCode,
          message: errorMsg,
          notificationId: targetNotificationId,
        },
      );
      throw new NotificationReadError(errorMsg, errorCode);
    }
    emitNotificationsSync();
    return parsedApi;
  }

  // FLUXO EXCLUSIVO DA CLIENTE — NUNCA chama admin_mark_notifications_read
  const client = await bootstrapSupabaseClient();
  if (!client) {
    throw new NotificationReadError(
      'Conexão com o banco indisponível no momento.',
      'NO_SUPABASE_CLIENT',
    );
  }

  const { data: fastReadData, error: fastReadErr } = await client.rpc(
    'client_mark_notifications_read',
    { p_notification_id: targetNotificationId },
  );

  const parsedClient = !fastReadErr
    ? parseMarkReadPayload(fastReadData, targetNotificationId)
    : null;
  if (parsedClient) {
    emitNotificationsSync();
    return parsedClient;
  }

  // Fallback legado apenas se a função não existir no schema remoto (PGRST202 / 42883)
  const missingRpc =
    fastReadErr?.code === 'PGRST202' || fastReadErr?.code === '42883';
  if (missingRpc) {
    const { data: legacyData, error: legacyErr } = await client.rpc(
      'mark_notification_read',
      {
        p_notification_id: targetNotificationId,
        p_mark_all: markAll,
      },
    );
    if (!legacyErr && legacyData === true) {
      emitNotificationsSync();
      return {
        success: true,
        markedCount: 1,
        notificationId: targetNotificationId,
        readAt: nowIso,
        unreadCount: null,
      };
    }
    const errCode = legacyErr?.code ?? 'LEGACY_RPC_ERROR';
    const errMsg =
      legacyErr?.message ||
      'Não foi possível marcar a notificação como visualizada.';
    console.error('[notificationsService] Falha na RPC mark_notification_read:', {
      code: errCode,
      message: errMsg,
      notificationId: targetNotificationId,
    });
    throw new NotificationReadError(errMsg, errCode);
  }

  const errCode = fastReadErr?.code ?? 'CLIENT_RPC_ERROR';
  const errMsg =
    fastReadErr?.message ||
    'Não foi possível marcar a notificação como visualizada.';
  console.error(
    '[notificationsService] Falha na RPC client_mark_notifications_read:',
    {
      code: errCode,
      message: errMsg,
      notificationId: targetNotificationId,
    },
  );
  throw new NotificationReadError(errMsg, errCode);
}

/** Marca uma notificação como lida (ou todas, com `markAll`). */
export async function markNotificationRead(
  actor: NotificationActor,
  options: { readonly id?: string | null; readonly markAll?: boolean } = {},
): Promise<boolean> {
  const result = await markNotificationReadDetailed(actor, options);
  return result.success;
}

/** Detalhe rico: agendamento, serviço, cliente, histórico, arquivo e ações. */
export async function loadNotificationDetail(
  actor: NotificationActor,
  notificationId: string,
): Promise<NotificationDetailResult> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const pool = getPreviewPool(actor.isStaff);
    const entry = pool.find((item) => item.item.id === notificationId);
    if (!entry) {
      return {
        ok: false,
        code: 'not_found',
        message: 'Notificação não encontrada.',
      };
    }
    if (!entry.item.isRead) {
      entry.item = {
        ...entry.item,
        isRead: true,
        readAt: new Date().toISOString(),
      };
      emitNotificationsSync();
    }
    return {
      ok: true,
      notification: entry.item,
      relatedData: entry.relatedData,
      availableActions: entry.availableActions,
    };
  }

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
    emitNotificationsSync();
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
  emitNotificationsSync();
  return mapNotificationDetail(data);
}

let realtimeNotificationsConnected = false;

export function getRealtimeNotificationsStatus(): 'connected' | 'local' {
  return realtimeNotificationsConnected ? 'connected' : 'local';
}

/**
 * Canal unificado Supabase Realtime para `notification_events` e `notification_user_states`
 * com debounce de 300ms, evitando rajadas de requisições e disparando toast flutuante
 * ao receber novas notificações em tempo real.
 */
export function subscribeNotificationsRealtime(params: {
  readonly userId: string;
  readonly isStaff: boolean;
  readonly onIncomingToast?: (payload: {
    readonly title: string;
    readonly body: string;
  }) => void;
}): () => void {
  const client = getSupabaseClient();
  if (!client || !params.userId) {
    realtimeNotificationsConnected = false;
    return () => undefined;
  }

  let debounceTimer: number | null = null;
  const scheduleSync = () => {
    if (typeof window === 'undefined') return;
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
    }
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      emitNotificationsSync();
    }, 300);
  };

  const topic = `mq-notif-realtime-${params.isStaff ? 'staff' : 'client'}-${params.userId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const notificationEventsInsertFilter = params.isStaff
    ? {
        event: 'INSERT' as const,
        schema: 'public',
        table: 'notification_events',
      }
    : {
        event: 'INSERT' as const,
        schema: 'public',
        table: 'notification_events',
        filter: `recipient_user_id=eq.${params.userId}`,
      };
  const notificationEventsUpdateFilter = params.isStaff
    ? {
        event: 'UPDATE' as const,
        schema: 'public',
        table: 'notification_events',
      }
    : {
        event: 'UPDATE' as const,
        schema: 'public',
        table: 'notification_events',
        filter: `recipient_user_id=eq.${params.userId}`,
      };

  let channel: ReturnType<typeof client.channel> | null = null;
  try {
    channel = client
      .channel(topic)
      .on(
        'postgres_changes',
        notificationEventsInsertFilter,
        (payload) => {
          const row = (payload.new ?? {}) as Record<string, unknown>;
          const targetRole = String(row.recipient_role ?? '').toLowerCase();
          const recipientUserId = row.recipient_user_id
            ? String(row.recipient_user_id)
            : null;

          const isRelevant = params.isStaff
            ? targetRole === 'admin' ||
              targetRole === 'owner' ||
              targetRole === 'all' ||
              recipientUserId === params.userId
            : isClientAllowedNotification(row, params.userId);

          if (!isRelevant) return;
          scheduleSync();
          const title =
            typeof row.title === 'string' && row.title.trim()
              ? row.title.trim()
              : 'Nova notificação';
          const body =
            typeof row.message === 'string' && row.message.trim()
              ? row.message.trim()
              : '';
          params.onIncomingToast?.({ title, body });
        },
      )
      .on(
        'postgres_changes',
        notificationEventsUpdateFilter,
        () => {
          // Auto-resoluções e marcações de leitura no banco atualizam o contador silenciosamente
          scheduleSync();
        },
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notification_user_states',
          filter: `user_id=eq.${params.userId}`,
        },
        () => {
          scheduleSync();
        },
      )
      .subscribe((status) => {
        realtimeNotificationsConnected = status === 'SUBSCRIBED';
      });
  } catch (realtimeErr) {
    console.warn(
      '[notificationsService] Falha não bloqueante ao assinar canal Realtime:',
      realtimeErr,
    );
    realtimeNotificationsConnected = false;
    channel = null;
  }

  return () => {
    if (debounceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    realtimeNotificationsConnected = false;
    if (channel) {
      try {
        void client.removeChannel(channel);
      } catch {
        // ignora falha de limpeza
      }
    }
  };
}

