import { getLocalIsoDate, type PreRegistrationContactChannel } from './scheduling.js';
import type { PaymentMethod } from '../types/database.js';

export type AdminPendencyType =
  | 'service_closure'
  | 'deferred_payment_due'
  | 'partial_payment_due';

export type AdminPendencyStatus = 'open' | 'snoozed' | 'resolved' | 'cancelled';

export interface AdminPendencyRecord {
  readonly id: string;
  readonly pendencyType: AdminPendencyType;
  readonly status: AdminPendencyStatus;
  readonly appointmentId: string;
  readonly paymentId: string | null;
  readonly clientId: string | null;
  readonly preRegisteredClientId: string | null;
  readonly isPreRegistered: boolean;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly contactChannel: PreRegistrationContactChannel;
  readonly serviceName: string;
  readonly serviceCategory: string;
  readonly scheduledDate: string; // YYYY-MM-DD
  readonly startTime: string; // HH:MM
  readonly endTime: string; // HH:MM
  readonly bookingCode: string;
  readonly totalPrice: number;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null; // YYYY-MM-DD
  readonly snoozedUntil: string | null; // ISO timestamp
  readonly notes: string;
  readonly createdAt: string;
}

export interface AdminPendenciesSummary {
  readonly dueAlerts: AdminPendencyRecord[];
  readonly allPendencies: AdminPendencyRecord[];
  readonly totalPendingAmount: number;
  readonly overdueCount: number;
  readonly serviceClosureCount: number;
  readonly deferredCount: number;
}

export interface ResolveServicePendencyInput {
  readonly pendencyId: string;
  readonly appointmentId: string;
  readonly finalStatus: 'completed' | 'no_show' | 'cancelled_by_admin';
  readonly paymentMode: 'pay_now' | 'pay_later' | 'none';
  readonly paymentMethod?: PaymentMethod;
  readonly paymentType?: 'full' | 'partial';
  readonly amountPaid?: number;
  readonly dueDate?: string | null;
  readonly notes?: string | null;
}

export interface SettleDeferredPaymentInput {
  readonly pendencyId: string;
  readonly appointmentId: string;
  readonly paymentId?: string | null;
  readonly action: 'pay' | 'reschedule_date';
  readonly paymentMethod?: PaymentMethod;
  readonly paymentType?: 'full' | 'partial';
  readonly amountPaid?: number;
  readonly newDueDate?: string | null;
  readonly notes?: string | null;
}

export function isPendencySnoozedNow(
  pendency: Pick<AdminPendencyRecord, 'snoozedUntil'>,
  nowMs = Date.now(),
): boolean {
  if (!pendency.snoozedUntil) return false;
  const untilMs = Date.parse(pendency.snoozedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function isDeferredPaymentOverdue(
  pendency: Pick<AdminPendencyRecord, 'pendencyType' | 'dueDate'>,
  todayIso = getLocalIsoDate(new Date()),
): boolean {
  if (
    pendency.pendencyType !== 'deferred_payment_due' &&
    pendency.pendencyType !== 'partial_payment_due'
  ) {
    return false;
  }
  if (!pendency.dueDate) return false;
  return pendency.dueDate <= todayIso;
}

/**
 * Determina se a pendência deve aparecer automaticamente no popup ao entrar no Admin.
 * - `service_closure`: aparece imediatamente (horário do atendimento já passou).
 * - `deferred_payment_due` / `partial_payment_due`: aparece quando a data combinada chegou ou venceu (`dueDate <= hoje`).
 * - Qualquer pendência adiada via "Resolver depois" (`snoozedUntil > agora`) fica oculta no popup por 24h,
 *   mas continua visível em Caixa > Pendências e A Receber.
 */
export function isPendencyAlertDueNow(
  pendency: AdminPendencyRecord,
  options: { readonly nowMs?: number; readonly todayIso?: string } = {},
): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const todayIso = options.todayIso ?? getLocalIsoDate(new Date(nowMs));
  if (pendency.status === 'resolved' || pendency.status === 'cancelled') {
    return false;
  }
  if (isPendencySnoozedNow(pendency, nowMs)) {
    return false;
  }
  if (pendency.pendencyType === 'service_closure') {
    return true;
  }
  return isDeferredPaymentOverdue(pendency, todayIso);
}

export function summarizeAdminPendencies(
  list: readonly AdminPendencyRecord[],
  options: { readonly nowMs?: number; readonly todayIso?: string } = {},
): AdminPendenciesSummary {
  const nowMs = options.nowMs ?? Date.now();
  const todayIso = options.todayIso ?? getLocalIsoDate(new Date(nowMs));

  const openItems = list.filter(
    (item) => item.status !== 'resolved' && item.status !== 'cancelled',
  );

  const dueAlerts = openItems.filter((item) =>
    isPendencyAlertDueNow(item, { nowMs, todayIso }),
  );

  const totalPendingAmount = Number(
    openItems
      .reduce((acc, item) => acc + Math.max(0, Number(item.amountPending) || 0), 0)
      .toFixed(2),
  );

  const serviceClosureCount = openItems.filter(
    (item) => item.pendencyType === 'service_closure',
  ).length;

  const deferredItems = openItems.filter(
    (item) =>
      item.pendencyType === 'deferred_payment_due' ||
      item.pendencyType === 'partial_payment_due',
  );

  const overdueCount = deferredItems.filter((item) =>
    isDeferredPaymentOverdue(item, todayIso),
  ).length;

  return {
    dueAlerts,
    allPendencies: openItems,
    totalPendingAmount,
    overdueCount,
    serviceClosureCount,
    deferredCount: deferredItems.length,
  };
}

/**
 * Formata o selo oficial exibido na Agenda e no Portal do Cliente para agendamentos
 * com pagamento combinado em outra data até serem quitados.
 */
export function formatDeferredPaymentBadge(
  dueDateIso: string | null | undefined,
): string | null {
  if (!dueDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dueDateIso.trim())) {
    return null;
  }
  const [y, m, d] = dueDateIso.trim().split('-');
  return `Aguardando Pagamento (Data: ${d}/${m}/${y})`;
}

/**
 * Normaliza uma linha vinda da tabela `admin_pendencies` ou das RPCs
 * `sync_and_get_admin_pendencies` (`due_alerts`, `all_open_pendencies`,
 * `upcoming_deferred_payments`).
 */
export function normalizePendencyRow(
  raw: Record<string, unknown>,
): AdminPendencyRecord {
  const rawType = String(
    raw.pendency_type ??
      raw.pendencyType ??
      (raw.payment_type === 'partial'
        ? 'partial_payment_due'
        : raw.payment_type === 'deferred'
          ? 'deferred_payment_due'
          : raw.type ?? 'service_closure'),
  );
  const pendencyType: AdminPendencyType =
    rawType === 'deferred_payment_due' || rawType === 'partial_payment_due'
      ? rawType
      : 'service_closure';

  const snoozedUntil =
    typeof (raw.snoozed_until ?? raw.snoozedUntil) === 'string' &&
    String(raw.snoozed_until ?? raw.snoozedUntil).trim().length > 0
      ? String(raw.snoozed_until ?? raw.snoozedUntil)
      : null;

  const rawStatus = String(raw.status ?? 'open');
  const status: AdminPendencyStatus =
    rawStatus === 'resolved' || rawStatus === 'cancelled'
      ? rawStatus
      : rawStatus === 'snoozed' ||
          (snoozedUntil && Date.parse(snoozedUntil) > Date.now())
        ? 'snoozed'
        : 'open';

  const rawChannel = String(
    raw.contact_channel ?? raw.contactChannel ?? 'whatsapp',
  );
  const contactChannel: PreRegistrationContactChannel =
    rawChannel === 'instagram' ? 'instagram' : 'whatsapp';

  const rawAmountDue = raw.amount_due ?? raw.amountDue;
  const rawPending = raw.amount_pending ?? raw.amountPending ?? rawAmountDue;
  const totalPrice =
    Number(
      raw.total_price ??
        raw.totalPrice ??
        raw.price ??
        rawAmountDue ??
        rawPending ??
        0,
    ) || 0;
  const amountPaid = Number(raw.amount_paid ?? raw.amountPaid ?? 0) || 0;
  const amountPending =
    rawPending !== undefined && rawPending !== null
      ? Math.max(0, Number(rawPending) || 0)
      : Math.max(0, Number((totalPrice - amountPaid).toFixed(2)));

  const preId =
    typeof (
      raw.pre_client_id ??
      raw.pre_registered_client_id ??
      raw.preRegisteredClientId
    ) === 'string'
      ? String(
          raw.pre_client_id ??
            raw.pre_registered_client_id ??
            raw.preRegisteredClientId,
        )
      : null;
  const clientId =
    typeof (raw.client_id ?? raw.clientId) === 'string'
      ? String(raw.client_id ?? raw.clientId)
      : null;

  const clientType = String(raw.client_type ?? raw.clientType ?? '');
  const isPreRegistered = Boolean(
    raw.is_pre_registered ??
      raw.isPreRegistered ??
      (clientType === 'pre_registered' || (!clientId && preId)),
  );

  const paymentId =
    typeof (raw.payment_id ?? raw.paymentId) === 'string'
      ? String(raw.payment_id ?? raw.paymentId)
      : null;
  const appointmentId = String(raw.appointment_id ?? raw.appointmentId ?? '');
  const id = String(
    raw.id ?? raw.pendency_id ?? (paymentId ? `upcoming-${paymentId}` : appointmentId),
  );

  return {
    id,
    pendencyType,
    status,
    appointmentId,
    paymentId,
    clientId,
    preRegisteredClientId: preId,
    isPreRegistered,
    clientName: String(raw.client_name ?? raw.clientName ?? 'Cliente').trim(),
    clientPhone: String(raw.client_phone ?? raw.clientPhone ?? '').trim(),
    contactChannel,
    serviceName: String(raw.service_name ?? raw.serviceName ?? 'Atendimento').trim(),
    serviceCategory: String(
      raw.service_category ?? raw.serviceCategory ?? raw.category_name ?? '',
    ).trim(),
    scheduledDate: String(
      raw.appointment_date ??
        raw.scheduled_date ??
        raw.scheduledDate ??
        raw.due_date ??
        getLocalIsoDate(new Date()),
    ).slice(0, 10),
    startTime: String(raw.start_time ?? raw.startTime ?? '09:00').slice(0, 5),
    endTime: String(raw.end_time ?? raw.endTime ?? '10:00').slice(0, 5),
    bookingCode: String(raw.booking_code ?? raw.bookingCode ?? ''),
    totalPrice,
    amountPaid,
    amountPending,
    dueDate:
      typeof (raw.due_date ?? raw.dueDate) === 'string' &&
      String(raw.due_date ?? raw.dueDate).trim().length >= 10
        ? String(raw.due_date ?? raw.dueDate).trim().slice(0, 10)
        : null,
    snoozedUntil,
    notes: String(raw.notes ?? raw.description ?? ''),
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
  };
}
