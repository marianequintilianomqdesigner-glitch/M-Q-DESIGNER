import { getSupabaseClient } from '../lib/supabase';
import type { PaymentMethod, PaymentStatus, PaymentType } from '../types/database';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import type { StudioDirectPortalMessagePayload } from '../utils/clientAccountClassification';
import { getLocalIsoDate } from '../utils/scheduling';
import {
  emitNotificationsSync,
  loadNotifications,
  markNotificationRead,
  type NotificationItem,
} from './notificationsService';
import { dispatchPushNotification } from './pushService';

export interface ClientPortalMessageRecord {
  readonly id: string;
  readonly clientId: string | null;
  readonly kind:
    | 'receipt_thank_you'
    | 'deferred_thank_you'
    | 'booking_confirmation'
    | 'general_thank_you';
  readonly title: string;
  readonly message: string;
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly scheduledDate: string | null;
  readonly startTime: string | null;
  readonly bookingCode: string | null;
  readonly appointmentId: string | null;
  readonly paymentId: string | null;
  readonly receiptCode: string | null;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly totalServiceValue: number;
  readonly paymentMethod: PaymentMethod | null;
  readonly paymentType: PaymentType | null;
  readonly paymentStatus: PaymentStatus | null;
  readonly dueDate: string | null;
  readonly notes: string | null;
  readonly paidAt: string | null;
  readonly senderName: string;
  readonly isRead: boolean;
  readonly createdAt: string;
}

const PREVIEW_STORAGE_KEY = 'mq_preview_client_portal_messages_v1';
const CLIENT_MESSAGES_UPDATED_EVENT = 'mq:client-messages-updated';

export function emitClientMessagesUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLIENT_MESSAGES_UPDATED_EVENT));
  }
}

export function subscribeClientMessagesUpdated(
  listener: () => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(CLIENT_MESSAGES_UPDATED_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(CLIENT_MESSAGES_UPDATED_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

function createDefaultPreviewMessages(): ClientPortalMessageRecord[] {
  const todayIso = getLocalIsoDate();
  return [
    {
      id: 'portal-msg-seed-1',
      clientId: 'preview-client-id',
      kind: 'receipt_thank_you',
      title: 'Agradecimento e Recibo Oficial — Alongamento em Fibra de Vidro',
      message:
        'Olá, Camila! Muito obrigada pela confiança em cuidar das suas unhas comigo hoje no serviço de Alongamento em Fibra de Vidro.\n\nPara manter o brilho e a durabilidade por ainda mais tempo, evite contato prolongado com produtos químicos sem luvas e mantenha suas cutículas sempre hidratadas.\n\nSegue o seu recibo oficial diretamente no seu portal. Será um prazer te receber novamente na próxima manutenção!\n\nCom carinho,\nMariane Quintiliano — Nail Designer',
      serviceName: 'Alongamento em Fibra de Vidro',
      serviceCategory: 'Alongamento',
      scheduledDate: todayIso,
      startTime: '09:30',
      bookingCode: 'MQ-261210-CF01',
      appointmentId: 'apt-preview-1',
      paymentId: 'pay-preview-1',
      receiptCode: 'MQ-2026-000101',
      amountPaid: 220,
      amountPending: 0,
      totalServiceValue: 220,
      paymentMethod: 'pix',
      paymentType: 'full',
      paymentStatus: 'paid',
      dueDate: null,
      notes: 'Pagamento integral via Pix confirmado.',
      paidAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
      senderName: 'Mariane Quintiliano',
      isRead: false,
      createdAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    },
    {
      id: 'portal-msg-seed-2',
      clientId: 'preview-client-id',
      kind: 'booking_confirmation',
      title: 'Confirmação de Horário — Manutenção de Blindagem Premium',
      message:
        'Olá, Camila! Seu atendimento de Manutenção de Blindagem Premium está confirmado no estúdio. Qualquer dúvida ou ajuste, pode nos chamar no WhatsApp ou Instagram oficial.',
      serviceName: 'Manutenção de Blindagem Premium',
      serviceCategory: 'Manutenção',
      scheduledDate: todayIso,
      startTime: '14:30',
      bookingCode: 'MQ-261210-CF03',
      appointmentId: 'apt-preview-2',
      paymentId: null,
      receiptCode: null,
      amountPaid: 0,
      amountPending: 0,
      totalServiceValue: 160,
      paymentMethod: null,
      paymentType: null,
      paymentStatus: null,
      dueDate: null,
      notes: 'Tolerância de atraso: 15 minutos.',
      paidAt: null,
      senderName: 'Mariane Quintiliano',
      isRead: true,
      createdAt: new Date(Date.now() - 26 * 60 * 60_000).toISOString(),
    },
  ];
}

function readPreviewMessages(): ClientPortalMessageRecord[] {
  if (typeof window === 'undefined') return createDefaultPreviewMessages();
  try {
    const raw = window.localStorage.getItem(PREVIEW_STORAGE_KEY);
    if (!raw) {
      const seeded = createDefaultPreviewMessages();
      window.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as ClientPortalMessageRecord[];
    }
  } catch {
    // fallback seguro
  }
  return createDefaultPreviewMessages();
}

function writePreviewMessages(items: readonly ClientPortalMessageRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignora quota de storage
  }
  emitClientMessagesUpdated();
  emitNotificationsSync();
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asPaymentMethod(value: unknown): PaymentMethod | null {
  return value === 'pix' || value === 'cash' || value === 'card' ? value : null;
}

function asPaymentType(value: unknown): PaymentType | null {
  return value === 'full' ||
    value === 'deposit' ||
    value === 'partial' ||
    value === 'deferred'
    ? value
    : null;
}

function asPaymentStatus(value: unknown): PaymentStatus | null {
  return value === 'paid' || value === 'pending' || value === 'refunded'
    ? value
    : null;
}

function mapNotificationToPortalMessage(
  item: NotificationItem,
): ClientPortalMessageRecord | null {
  const isDirectMessage = item.eventType === 'studio_direct_message';
  const isReceiptEvent =
    item.eventType === 'receipt_issued' || item.eventType === 'payment_recorded';
  if (!isDirectMessage && !isReceiptEvent) {
    return null;
  }

  const meta = item.metadata ?? {};
  const rawKind = asString(meta.kind);
  const kind: ClientPortalMessageRecord['kind'] =
    rawKind === 'deferred_thank_you' ||
    rawKind === 'booking_confirmation' ||
    rawKind === 'general_thank_you' ||
    rawKind === 'receipt_thank_you'
      ? rawKind
      : isReceiptEvent
        ? 'receipt_thank_you'
        : 'general_thank_you';

  const amountPaid = asNumber(meta.amount_paid ?? meta.amountPaid, 0);
  const amountPending = asNumber(meta.amount_pending ?? meta.amountPending, 0);
  const totalServiceValue = asNumber(
    meta.total_service_value ?? meta.totalServiceValue ?? meta.price,
    amountPaid + amountPending,
  );

  const paymentId =
    asNullableString(meta.payment_id ?? meta.paymentId) ??
    (item.relatedEntityType === 'payment' ? item.relatedEntityId : null);

  return {
    id: item.id,
    clientId: item.recipientUserId,
    kind,
    title: item.title,
    message: item.message,
    serviceName: asString(meta.service_name ?? meta.serviceName, 'Atendimento do Estúdio'),
    serviceCategory: asNullableString(meta.service_category ?? meta.serviceCategory),
    scheduledDate: asNullableString(meta.scheduled_date ?? meta.scheduledDate),
    startTime: asNullableString(meta.start_time ?? meta.startTime),
    bookingCode: asNullableString(meta.booking_code ?? meta.bookingCode),
    appointmentId:
      asNullableString(meta.appointment_id ?? meta.appointmentId) ??
      (item.relatedEntityType === 'appointment' ? item.relatedEntityId : null),
    paymentId,
    receiptCode: asNullableString(meta.receipt_code ?? meta.receiptCode),
    amountPaid,
    amountPending,
    totalServiceValue,
    paymentMethod: asPaymentMethod(meta.payment_method ?? meta.paymentMethod ?? meta.method),
    paymentType: asPaymentType(meta.payment_type ?? meta.paymentType),
    paymentStatus: asPaymentStatus(meta.payment_status ?? meta.paymentStatus),
    dueDate: asNullableString(meta.due_date ?? meta.dueDate),
    notes: asNullableString(meta.notes),
    paidAt: asNullableString(meta.paid_at ?? meta.paidAt),
    senderName: asString(meta.sender_name ?? meta.senderName, 'Mariane Quintiliano'),
    isRead: item.isRead,
    createdAt: item.createdAt,
  };
}

/**
 * Envia mensagem direta do estúdio (agradecimento, detalhes do serviço, valores, horários
 * e recibo oficial) para a área "Mensagens e Recibos" do Portal da Cliente Cadastrada.
 */
export async function sendStudioDirectMessageToClient(
  payload: StudioDirectPortalMessagePayload,
  sessionToken?: string | null,
): Promise<{ readonly ok: boolean; readonly id: string; readonly createdAt: string }> {
  if (!payload.clientId || !payload.clientId.trim()) {
    throw new Error(
      'Esta cliente ainda está em pré-cadastro. Envie via WhatsApp ou Instagram com o link de conclusão.',
    );
  }

  if (!getSupabaseClient() && import.meta.env.DEV) {
    const nowIso = new Date().toISOString();
    const id = `portal-msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nextItem: ClientPortalMessageRecord = {
      id,
      clientId: payload.clientId,
      kind: payload.kind,
      title: payload.title,
      message: payload.message,
      serviceName: payload.serviceName,
      serviceCategory: payload.serviceCategory ?? null,
      scheduledDate: payload.scheduledDate ?? null,
      startTime: payload.startTime ?? null,
      bookingCode: payload.bookingCode ?? null,
      appointmentId: payload.appointmentId ?? null,
      paymentId: payload.paymentId ?? null,
      receiptCode: payload.receiptCode ?? null,
      amountPaid: payload.amountPaid ?? 0,
      amountPending: payload.amountPending ?? 0,
      totalServiceValue:
        payload.totalServiceValue ??
        (payload.amountPaid ?? 0) + (payload.amountPending ?? 0),
      paymentMethod: payload.paymentMethod ?? null,
      paymentType: payload.paymentType ?? null,
      paymentStatus: payload.paymentStatus ?? null,
      dueDate: payload.dueDate ?? null,
      notes: payload.notes ?? null,
      paidAt: payload.paidAt ?? null,
      senderName: 'Mariane Quintiliano',
      isRead: false,
      createdAt: nowIso,
    };
    const existing = readPreviewMessages();
    writePreviewMessages([nextItem, ...existing]);
    return { ok: true, id, createdAt: nowIso };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken ?? null, true);
  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'send-client-portal-message',
      ...payload,
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    id?: string;
    createdAt?: string;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível enviar a mensagem para o portal da cliente.',
      ),
    );
  }

  // Disparo silencioso de Push Notification para alertar a cliente em tempo real
  void dispatchPushNotification(
    {
      event_type: 'studio_direct_message',
      recipient_role: 'client',
      recipient_user_id: payload.clientId,
      category: payload.paymentId ? 'payments' : 'general',
      title: payload.title,
      body: payload.message.slice(0, 180),
      url: '/#mensagens',
    },
    sessionToken ?? null,
  );

  emitClientMessagesUpdated();
  return {
    ok: true,
    id: data.id ?? `msg-${Date.now()}`,
    createdAt: data.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Carrega todas as mensagens, agradecimentos e recibos enviados pelo estúdio
 * para a cliente autenticada.
 */
export async function loadClientDirectMessages(): Promise<{
  readonly items: ClientPortalMessageRecord[];
  readonly unreadCount: number;
}> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const items = readPreviewMessages().sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    return {
      items,
      unreadCount: items.filter((item) => !item.isRead).length,
    };
  }

  const res = await loadNotifications(
    { isStaff: false },
    { scope: 'full', filter: 'all', category: 'all', limit: 100 },
  );

  const mapped = res.items
    .map(mapNotificationToPortalMessage)
    .filter((entry): entry is ClientPortalMessageRecord => entry !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    items: mapped,
    unreadCount: mapped.filter((item) => !item.isRead).length,
  };
}

export async function markClientDirectMessageRead(
  messageId: string,
): Promise<boolean> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const items = readPreviewMessages();
    const updated = items.map((item) =>
      item.id === messageId ? { ...item, isRead: true } : item,
    );
    writePreviewMessages(updated);
    return true;
  }

  const ok = await markNotificationRead({ isStaff: false }, { id: messageId });
  emitClientMessagesUpdated();
  return ok;
}

export async function markAllClientDirectMessagesRead(
  unreadIds: readonly string[],
): Promise<boolean> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const items = readPreviewMessages().map((item) => ({ ...item, isRead: true }));
    writePreviewMessages(items);
    return true;
  }

  if (unreadIds.length === 0) return true;
  await Promise.allSettled(
    unreadIds.map((id) => markNotificationRead({ isStaff: false }, { id })),
  );
  emitClientMessagesUpdated();
  return true;
}
