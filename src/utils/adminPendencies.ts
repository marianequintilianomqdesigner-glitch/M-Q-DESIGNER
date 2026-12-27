import {
  getLocalIsoDate,
  type PreRegistrationContactChannel,
} from './scheduling.js';
import type { PaymentMethod } from '../types/database.js';
import {
  resolveAppointmentTimeRange,
  sanitizePendencyMessageTimeRange,
} from './appointmentTimeRange.js';

export type AdminPendencyType =
  | 'unresolved_past_appointment'
  | 'overdue_deferred_payment'
  | 'late_renewal_request'
  | 'missed_time_reschedule'
  | 'late_reschedule_request'
  | 'late_cancellation_request'
  | 'client_reschedule_request'
  | 'rescheduled_appointment_review'
  | 'service_closure'
  | 'deferred_payment_due'
  | 'partial_payment_due'
  | 'copyright_contract_signature';

export type AdminPendencyStatus =
  | 'open'
  | 'snoozed'
  | 'resolved'
  | 'dismissed'
  | 'cancelled';

export interface AdminPendenciesCountsByType {
  readonly unresolved_past_appointment: number;
  readonly overdue_deferred_payment: number;
  readonly late_renewal_request: number;
  readonly missed_time_reschedule: number;
  readonly late_reschedule_request: number;
  readonly late_cancellation_request: number;
  readonly client_reschedule_request: number;
  readonly rescheduled_appointment_review: number;
}

export interface AdminPendencyRecord {
  readonly id: string;
  readonly pendencyType: AdminPendencyType;
  readonly status: AdminPendencyStatus;
  readonly title?: string;
  readonly description?: string;
  readonly appointmentId: string;
  readonly paymentId: string | null;
  readonly renewalRequestId?: string | null;
  readonly clientId: string | null;
  readonly preRegisteredClientId: string | null;
  readonly isPreRegistered: boolean;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly contactChannel: PreRegistrationContactChannel;
  readonly serviceName: string;
  readonly serviceCategory: string;
  readonly scheduledDate: string; // YYYY-MM-DD
  readonly startTime: string | null; // HH:MM marcado no agendamento
  readonly endTime: string | null; // HH:MM real (nunca fallback fixo)
  readonly durationMinutes?: number | null;
  readonly timeRangeLabel?: string;
  readonly previousAppointmentDate?: string | null;
  readonly previousStartTime?: string | null;
  readonly newAppointmentDate?: string | null;
  readonly newStartTime?: string | null;
  readonly rescheduledByRole?: string | null;
  readonly attendanceStatus?: string | null;
  readonly bookingCode: string;
  readonly totalPrice: number;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null; // YYYY-MM-DD
  readonly snoozedUntil: string | null; // ISO timestamp
  readonly snoozeCount?: number;
  readonly isSnoozed?: boolean;
  readonly shouldShowModal?: boolean;
  readonly notes: string;
  readonly reason?: string;
  readonly category?: string | null;
  readonly contractId?: string | null;
  readonly contractCode?: string | null;
  readonly targetParty?: 'owner' | 'developer' | null;
  readonly actionLabel?: string | null;
  readonly actionRoute?: string | null;
  readonly canDismiss?: boolean;
  readonly metadata?: Record<string, unknown> | null;
  readonly createdAt: string;
}

export interface AdminPendenciesSummary {
  readonly dueAlerts: AdminPendencyRecord[];
  readonly modalItems?: AdminPendencyRecord[];
  readonly allPendencies: AdminPendencyRecord[];
  readonly totalPendingAmount: number;
  readonly overdueCount: number;
  readonly serviceClosureCount: number;
  readonly deferredCount: number;
  readonly totalOpen?: number;
  readonly visibleNowCount?: number;
  readonly hasSnoozed?: boolean;
  readonly shouldOpenModal?: boolean;
  readonly hasQueuedBotEvents?: boolean;
  readonly countsByType?: AdminPendenciesCountsByType;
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

export function isPastAppointmentPendency(type: AdminPendencyType): boolean {
  return type === 'unresolved_past_appointment' || type === 'service_closure';
}

export function isOverduePaymentPendency(type: AdminPendencyType): boolean {
  return (
    type === 'overdue_deferred_payment' ||
    type === 'deferred_payment_due' ||
    type === 'partial_payment_due'
  );
}

export function isLateRenewalPendency(type: AdminPendencyType): boolean {
  return type === 'late_renewal_request';
}

export function isMissedTimeReschedulePendency(type: AdminPendencyType): boolean {
  return type === 'missed_time_reschedule';
}

export function isLateReschedulePendency(type: AdminPendencyType): boolean {
  return type === 'late_reschedule_request';
}

export function isLateCancellationPendency(type: AdminPendencyType): boolean {
  return type === 'late_cancellation_request';
}

/**
 * Pendências decididas pela mesma caixa de aprovação/rejeição de renovação:
 * renovação clássica, perda de tempo e reagendamento fora do prazo.
 */
export function isRenewalDecisionPendency(type: AdminPendencyType): boolean {
  return (
    isLateRenewalPendency(type) ||
    isMissedTimeReschedulePendency(type) ||
    isLateReschedulePendency(type)
  );
}

export function isClientReschedulePendency(type: AdminPendencyType): boolean {
  return type === 'client_reschedule_request';
}

export function isRescheduledReviewPendency(type: AdminPendencyType): boolean {
  return type === 'rescheduled_appointment_review';
}

export function isCopyrightContractPendency(type: AdminPendencyType): boolean {
  return type === 'copyright_contract_signature';
}

export function isPendencyClosed(
  pendency: Pick<AdminPendencyRecord, 'status'>,
): boolean {
  return (
    pendency.status === 'resolved' ||
    pendency.status === 'dismissed' ||
    pendency.status === 'cancelled'
  );
}

export function isPendencySnoozedNow(
  pendency: Pick<AdminPendencyRecord, 'snoozedUntil'> & {
    readonly isSnoozed?: boolean;
  },
  nowMs = Date.now(),
): boolean {
  if (pendency.snoozedUntil) {
    const untilMs = Date.parse(pendency.snoozedUntil);
    return Number.isFinite(untilMs) && untilMs > nowMs;
  }
  return pendency.isSnoozed === true;
}

export function isDeferredPaymentOverdue(
  pendency: Pick<AdminPendencyRecord, 'pendencyType' | 'dueDate'>,
  todayIso = getLocalIsoDate(new Date()),
): boolean {
  if (!isOverduePaymentPendency(pendency.pendencyType)) {
    return false;
  }
  if (!pendency.dueDate) {
    return pendency.pendencyType === 'overdue_deferred_payment';
  }
  return pendency.dueDate <= todayIso;
}

/**
 * Determina se a pendência deve aparecer automaticamente no popup ao entrar no Admin.
 * - `unresolved_past_appointment` / `service_closure`, `late_renewal_request`,
 *   `client_reschedule_request`, `rescheduled_appointment_review`: aparecem imediatamente.
 * - `overdue_deferred_payment` / `deferred_payment_due` / `partial_payment_due`:
 *   aparecem quando a data combinada chegou ou venceu (`dueDate <= hoje`).
 * - Qualquer pendência adiada via "Resolver depois (24h)" (`snoozedUntil > agora`)
 *   fica oculta no popup automático por 24h, mas permanece acessível pelo selo/badge.
 */
export function isPendencyAlertDueNow(
  pendency: AdminPendencyRecord,
  options: { readonly nowMs?: number; readonly todayIso?: string } = {},
): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const todayIso = options.todayIso ?? getLocalIsoDate(new Date(nowMs));
  if (isPendencyClosed(pendency)) {
    return false;
  }
  if (isPendencySnoozedNow(pendency, nowMs)) {
    return false;
  }
  if (isOverduePaymentPendency(pendency.pendencyType)) {
    return isDeferredPaymentOverdue(pendency, todayIso);
  }
  return true;
}

export function summarizeAdminPendencies(
  list: readonly AdminPendencyRecord[],
  options: {
    readonly nowMs?: number;
    readonly todayIso?: string;
    readonly modalItemsOverride?: readonly AdminPendencyRecord[];
    readonly totalOpenOverride?: number;
    readonly openCountOverride?: number;
    readonly visibleNowCountOverride?: number;
    readonly modalCountOverride?: number;
    readonly hasSnoozedOverride?: boolean;
    readonly shouldOpenModalOverride?: boolean;
    readonly hasQueuedBotEvents?: boolean;
    readonly countsByTypeOverride?: Partial<AdminPendenciesCountsByType>;
  } = {},
): AdminPendenciesSummary {
  const nowMs = options.nowMs ?? Date.now();
  const todayIso = options.todayIso ?? getLocalIsoDate(new Date(nowMs));

  const openItems = list.filter((item) => !isPendencyClosed(item));

  const dueAlerts = openItems.filter((item) => {
    if (typeof item.shouldShowModal === 'boolean') {
      return !isPendencyClosed(item) && item.shouldShowModal && !isPendencySnoozedNow(item, nowMs);
    }
    return isPendencyAlertDueNow(item, { nowMs, todayIso });
  });

  const modalItems = options.modalItemsOverride
    ? options.modalItemsOverride.filter(
        (item) => !isPendencyClosed(item) && !isPendencySnoozedNow(item, nowMs),
      )
    : dueAlerts;

  const totalPendingAmount = Number(
    openItems
      .reduce((acc, item) => acc + Math.max(0, Number(item.amountPending) || 0), 0)
      .toFixed(2),
  );

  const serviceClosureCount = openItems.filter((item) =>
    isPastAppointmentPendency(item.pendencyType),
  ).length;

  const deferredItems = openItems.filter((item) =>
    isOverduePaymentPendency(item.pendencyType),
  );

  const overdueCount = deferredItems.filter((item) =>
    isDeferredPaymentOverdue(item, todayIso),
  ).length;

  const computedCounts: AdminPendenciesCountsByType = {
    unresolved_past_appointment: serviceClosureCount,
    overdue_deferred_payment: overdueCount,
    late_renewal_request: openItems.filter((item) =>
      isLateRenewalPendency(item.pendencyType),
    ).length,
    missed_time_reschedule: openItems.filter((item) =>
      isMissedTimeReschedulePendency(item.pendencyType),
    ).length,
    late_reschedule_request: openItems.filter((item) =>
      isLateReschedulePendency(item.pendencyType),
    ).length,
    late_cancellation_request: openItems.filter((item) =>
      isLateCancellationPendency(item.pendencyType),
    ).length,
    client_reschedule_request: openItems.filter((item) =>
      isClientReschedulePendency(item.pendencyType),
    ).length,
    rescheduled_appointment_review: openItems.filter((item) =>
      isRescheduledReviewPendency(item.pendencyType),
    ).length,
  };

  const countsByType: AdminPendenciesCountsByType = {
    unresolved_past_appointment:
      options.countsByTypeOverride?.unresolved_past_appointment ??
      computedCounts.unresolved_past_appointment,
    overdue_deferred_payment:
      options.countsByTypeOverride?.overdue_deferred_payment ??
      computedCounts.overdue_deferred_payment,
    late_renewal_request:
      options.countsByTypeOverride?.late_renewal_request ??
      computedCounts.late_renewal_request,
    missed_time_reschedule:
      options.countsByTypeOverride?.missed_time_reschedule ??
      computedCounts.missed_time_reschedule,
    late_reschedule_request:
      options.countsByTypeOverride?.late_reschedule_request ??
      computedCounts.late_reschedule_request,
    late_cancellation_request:
      options.countsByTypeOverride?.late_cancellation_request ??
      computedCounts.late_cancellation_request,
    client_reschedule_request:
      options.countsByTypeOverride?.client_reschedule_request ??
      computedCounts.client_reschedule_request,
    rescheduled_appointment_review:
      options.countsByTypeOverride?.rescheduled_appointment_review ??
      computedCounts.rescheduled_appointment_review,
  };

  const totalOpen =
    options.totalOpenOverride ?? options.openCountOverride ?? openItems.length;
  const visibleNowCount =
    options.visibleNowCountOverride ??
    options.modalCountOverride ??
    modalItems.length;
  const hasSnoozed =
    options.hasSnoozedOverride ??
    openItems.some((item) => isPendencySnoozedNow(item, nowMs));
  const shouldOpenModal =
    options.shouldOpenModalOverride ??
    (modalItems.length > 0 || visibleNowCount > 0);

  return {
    dueAlerts: modalItems,
    modalItems,
    allPendencies: openItems,
    totalPendingAmount,
    overdueCount,
    serviceClosureCount,
    deferredCount: deferredItems.length,
    totalOpen,
    visibleNowCount,
    hasSnoozed,
    shouldOpenModal,
    hasQueuedBotEvents: Boolean(options.hasQueuedBotEvents),
    countsByType,
  };
}

export interface ActivePendenciesBannerData {
  readonly visible: boolean;
  readonly totalOpenCount: number;
  readonly overdueAppointmentsCount: number;
  readonly missedTimeOrLateRescheduleCount: number;
  readonly lateCancellationCount: number;
  readonly overduePaymentsCount: number;
  readonly copyrightContractCount: number;
  readonly summaryChips: readonly string[];
}

/**
 * Monta os contadores e selos do Banner Persistente de Pendências Ativas do Admin.
 * Regra de persistência: visível enquanto `totalOpenCount > 0` e oculto automaticamente
 * quando `totalOpenCount === 0`.
 */
export function buildActivePendenciesBannerData(
  summary: AdminPendenciesSummary | null | undefined,
  fallbackOpenCount = 0,
): ActivePendenciesBannerData {
  const totalOpenCount = Math.max(
    0,
    summary
      ? Math.max(summary.totalOpen ?? 0, summary.allPendencies.length)
      : fallbackOpenCount,
  );

  if (totalOpenCount <= 0) {
    return {
      visible: false,
      totalOpenCount: 0,
      overdueAppointmentsCount: 0,
      missedTimeOrLateRescheduleCount: 0,
      lateCancellationCount: 0,
      overduePaymentsCount: 0,
      copyrightContractCount: 0,
      summaryChips: [],
    };
  }

  const counts = summary?.countsByType;
  const copyrightContractCount = (summary?.allPendencies ?? []).filter((item) =>
    isCopyrightContractPendency(item.pendencyType),
  ).length;
  const overdueAppointmentsCount =
    counts?.unresolved_past_appointment ?? summary?.serviceClosureCount ?? 0;
  const missedTimeOrLateRescheduleCount =
    (counts?.missed_time_reschedule ?? 0) +
    (counts?.late_reschedule_request ?? 0) +
    (counts?.late_renewal_request ?? 0) +
    (counts?.client_reschedule_request ?? 0);
  const lateCancellationCount = counts?.late_cancellation_request ?? 0;
  const overduePaymentsCount =
    counts?.overdue_deferred_payment ?? summary?.overdueCount ?? 0;

  const summaryChips: string[] = [];
  if (copyrightContractCount > 0) {
    summaryChips.push('1 assinatura obrigatória de contrato');
  }
  if (overdueAppointmentsCount > 0) {
    summaryChips.push(
      overdueAppointmentsCount === 1
        ? '1 atendimento vencido'
        : `${overdueAppointmentsCount} atendimentos vencidos`,
    );
  }
  if (missedTimeOrLateRescheduleCount > 0) {
    summaryChips.push(
      missedTimeOrLateRescheduleCount === 1
        ? '1 reagendamento pendente'
        : `${missedTimeOrLateRescheduleCount} reagendamentos pendentes`,
    );
  }
  if (lateCancellationCount > 0) {
    summaryChips.push(
      lateCancellationCount === 1
        ? '1 cancelamento fora do prazo'
        : `${lateCancellationCount} cancelamentos fora do prazo`,
    );
  }
  if (overduePaymentsCount > 0) {
    summaryChips.push(
      overduePaymentsCount === 1
        ? '1 pagamento vencido'
        : `${overduePaymentsCount} pagamentos vencidos`,
    );
  }

  return {
    visible: true,
    totalOpenCount,
    overdueAppointmentsCount,
    missedTimeOrLateRescheduleCount,
    lateCancellationCount,
    overduePaymentsCount,
    copyrightContractCount,
    summaryChips,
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

const VALID_PENDENCY_TYPES: ReadonlySet<AdminPendencyType> = new Set([
  'unresolved_past_appointment',
  'overdue_deferred_payment',
  'late_renewal_request',
  'missed_time_reschedule',
  'late_reschedule_request',
  'late_cancellation_request',
  'client_reschedule_request',
  'rescheduled_appointment_review',
  'service_closure',
  'deferred_payment_due',
  'partial_payment_due',
  'copyright_contract_signature',
]);

/**
 * Normaliza uma linha vinda da tabela `admin_pendencies` ou das RPCs
 * `sync_and_list_admin_pendencies` / `sync_and_get_admin_pendencies`.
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
  const pendencyType: AdminPendencyType = VALID_PENDENCY_TYPES.has(
    rawType as AdminPendencyType,
  )
    ? (rawType as AdminPendencyType)
    : 'service_closure';

  const snoozedUntil =
    typeof (raw.snoozed_until ?? raw.snoozedUntil) === 'string' &&
    String(raw.snoozed_until ?? raw.snoozedUntil).trim().length > 0
      ? String(raw.snoozed_until ?? raw.snoozedUntil)
      : null;

  const rawStatus = String(raw.status ?? 'open');
  const status: AdminPendencyStatus =
    rawStatus === 'resolved' ||
    rawStatus === 'dismissed' ||
    rawStatus === 'cancelled'
      ? rawStatus
      : rawStatus === 'snoozed' ||
          (snoozedUntil && Date.parse(snoozedUntil) > Date.now())
        ? 'snoozed'
        : 'open';

  const rawChannel = String(
    raw.contact_channel ?? raw.contactChannel ?? raw.channel ?? 'whatsapp',
  ).toLowerCase();
  const contactChannel: PreRegistrationContactChannel =
    rawChannel === 'instagram' ? 'instagram' : 'whatsapp';

  const metadata =
    raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? (raw.metadata as Record<string, unknown>)
      : null;

  const rawAmountDue = raw.amount_due ?? raw.amountDue;
  const rawPending = raw.amount_pending ?? raw.amountPending ?? rawAmountDue;
  const totalPrice =
    Number(
      raw.total_price ??
        raw.totalPrice ??
        raw.service_price ??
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
      (clientType === 'pre_registered' ||
        clientType === 'preregistered' ||
        (!clientId && preId)),
  );

  const paymentId =
    typeof (raw.payment_id ?? raw.paymentId) === 'string'
      ? String(raw.payment_id ?? raw.paymentId)
      : null;
  const renewalRequestId =
    typeof (raw.renewal_request_id ?? raw.renewalRequestId) === 'string'
      ? String(raw.renewal_request_id ?? raw.renewalRequestId)
      : typeof metadata?.renewal_request_id === 'string'
        ? String(metadata.renewal_request_id)
        : null;
  const appointmentId = String(raw.appointment_id ?? raw.appointmentId ?? '');
  const id = String(
    raw.id ?? raw.pendency_id ?? (paymentId ? `upcoming-${paymentId}` : appointmentId),
  );

  const rawDueDate = raw.due_date ?? raw.dueDate ?? raw.payment_due_date;
  const dueDate =
    typeof rawDueDate === 'string' && rawDueDate.trim().length >= 10
      ? rawDueDate.trim().slice(0, 10)
      : null;

  const rawPrevDate =
    raw.previous_appointment_date ??
    raw.previousAppointmentDate ??
    metadata?.previous_appointment_date ??
    metadata?.old_date;
  const previousAppointmentDate =
    typeof rawPrevDate === 'string' && rawPrevDate.trim().length >= 10
      ? rawPrevDate.trim().slice(0, 10)
      : null;

  const rawPrevTime =
    raw.previous_start_time ??
    raw.previousStartTime ??
    metadata?.previous_start_time ??
    metadata?.old_start_time;
  const previousStartTime =
    typeof rawPrevTime === 'string' && rawPrevTime.trim().length >= 4
      ? rawPrevTime.trim().slice(0, 5)
      : null;

  const rawNewDate =
    raw.new_appointment_date ??
    raw.newAppointmentDate ??
    metadata?.new_appointment_date ??
    metadata?.new_date ??
    metadata?.requested_new_date;
  const newAppointmentDate =
    typeof rawNewDate === 'string' && rawNewDate.trim().length >= 10
      ? rawNewDate.trim().slice(0, 10)
      : null;

  const rawNewTime =
    raw.new_start_time ??
    raw.newStartTime ??
    metadata?.new_start_time ??
    metadata?.new_time ??
    metadata?.requested_new_start_time;
  const newStartTime =
    typeof rawNewTime === 'string' && rawNewTime.trim().length >= 4
      ? rawNewTime.trim().slice(0, 5)
      : null;

  const asOptStr = (value: unknown): string | null =>
    typeof value === 'string' && value.trim().length > 0 ? value : null;
  const durationMinutes =
    Number(raw.duration_minutes ?? raw.durationMinutes ?? 0) || null;
  const resolvedRange =
    pendencyType === 'copyright_contract_signature'
      ? null
      : resolveAppointmentTimeRange({
          start_time: asOptStr(
            raw.start_time ?? raw.startTime ?? rawNewTime ?? metadata?.start_time,
          ),
          end_time: asOptStr(raw.end_time ?? raw.endTime ?? metadata?.end_time),
          duration_minutes: durationMinutes,
          service_end_at: asOptStr(
            raw.service_end_at ?? raw.serviceEndAt ?? metadata?.service_end_at,
          ),
          time_range_label: asOptStr(
            raw.time_range_label ?? raw.timeRangeLabel,
          ),
        });
  const startTime = resolvedRange?.startTime ?? null;
  const endTime = resolvedRange?.endTime ?? null;
  const timeRangeLabel = resolvedRange?.label || undefined;

  const rawNotesText = String(raw.notes ?? raw.reason ?? raw.description ?? '');
  const sanitizedNotes =
    resolvedRange && rawNotesText
      ? sanitizePendencyMessageTimeRange(rawNotesText, resolvedRange)
      : rawNotesText;

  return {
    id,
    pendencyType,
    status,
    title: typeof raw.title === 'string' ? raw.title.trim() : undefined,
    description:
      typeof raw.description === 'string' ? raw.description.trim() : undefined,
    appointmentId,
    paymentId,
    renewalRequestId,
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
        rawNewDate ??
        rawDueDate ??
        getLocalIsoDate(new Date()),
    ).slice(0, 10),
    startTime,
    endTime,
    durationMinutes,
    timeRangeLabel,
    previousAppointmentDate,
    previousStartTime,
    newAppointmentDate,
    newStartTime,
    rescheduledByRole:
      typeof (raw.rescheduled_by_role ?? raw.rescheduledByRole ?? metadata?.rescheduled_by_role) === 'string'
        ? String(raw.rescheduled_by_role ?? raw.rescheduledByRole ?? metadata?.rescheduled_by_role)
        : null,
    attendanceStatus:
      typeof (raw.attendance_status ?? raw.attendanceStatus) === 'string'
        ? String(raw.attendance_status ?? raw.attendanceStatus)
        : null,
    bookingCode: String(raw.booking_code ?? raw.bookingCode ?? ''),
    totalPrice,
    amountPaid,
    amountPending,
    dueDate,
    snoozedUntil,
    snoozeCount: Number(raw.snooze_count ?? raw.snoozeCount ?? 0) || 0,
    isSnoozed:
      typeof (raw.is_snoozed ?? raw.isSnoozed) === 'boolean'
        ? Boolean(raw.is_snoozed ?? raw.isSnoozed)
        : Boolean(snoozedUntil && Date.parse(snoozedUntil) > Date.now()),
    shouldShowModal:
      typeof (raw.should_show_modal ?? raw.shouldShowModal) === 'boolean'
        ? Boolean(raw.should_show_modal ?? raw.shouldShowModal)
        : undefined,
    notes: sanitizedNotes,
    reason:
      typeof raw.reason === 'string' && raw.reason.trim().length > 0
        ? resolvedRange
          ? sanitizePendencyMessageTimeRange(raw.reason.trim(), resolvedRange)
          : raw.reason.trim()
        : typeof raw.description === 'string' && raw.description.trim().length > 0
          ? resolvedRange
            ? sanitizePendencyMessageTimeRange(
                raw.description.trim(),
                resolvedRange,
              )
            : raw.description.trim()
          : undefined,
    category:
      typeof raw.category === 'string' && raw.category.trim().length > 0
        ? raw.category.trim()
        : null,
    contractId:
      typeof (raw.contract_id ?? raw.contractId ?? metadata?.contract_id) === 'string'
        ? String(raw.contract_id ?? raw.contractId ?? metadata?.contract_id)
        : null,
    contractCode:
      typeof (raw.contract_code ?? raw.contractCode ?? metadata?.contract_code) ===
      'string'
        ? String(raw.contract_code ?? raw.contractCode ?? metadata?.contract_code)
        : null,
    targetParty: (() => {
      const party = String(
        raw.target_party ?? raw.targetParty ?? metadata?.target_party ?? '',
      )
        .trim()
        .toLowerCase();
      return party === 'owner' || party === 'developer' ? party : null;
    })(),
    actionLabel:
      typeof (raw.action_label ?? raw.actionLabel) === 'string'
        ? String(raw.action_label ?? raw.actionLabel).trim()
        : null,
    actionRoute:
      typeof (raw.action_route ?? raw.actionRoute ?? metadata?.action_route) ===
      'string'
        ? String(raw.action_route ?? raw.actionRoute ?? metadata?.action_route).trim()
        : null,
    canDismiss:
      typeof (raw.can_dismiss ?? raw.canDismiss ?? metadata?.can_dismiss) ===
      'boolean'
        ? Boolean(raw.can_dismiss ?? raw.canDismiss ?? metadata?.can_dismiss)
        : pendencyType !== 'copyright_contract_signature',
    metadata,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
  };
}
