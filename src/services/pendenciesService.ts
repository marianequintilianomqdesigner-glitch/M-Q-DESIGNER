import { apiFetch } from '../lib/apiFetch';
import {
  normalizeSupabasePayload,
  notifyAdminSessionExpired,
  SafeSupabaseCallError,
  safeSupabaseRpc,
} from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { invalidateSmartCache } from '../store/smartDataCache';
import { emitNotificationsSync } from './notificationsService';
import type { PaymentMethod, PaymentStatus } from '../types/database';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import {
  isOverduePaymentPendency,
  normalizePendencyRow,
  summarizeAdminPendencies,
  type AdminPendenciesCountsByType,
  type AdminPendenciesSummary,
  type AdminPendencyRecord,
} from '../utils/adminPendencies';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { roundMoney } from '../utils/crmFinance';
import { invalidateQueryCache } from '../utils/queryCache';
import { triggerFinancialRefresh } from '../hooks/useFinancialSync';
import {
  computeSettlementForExistingPendingPayments,
  computeStalePendencyIds,
  OPEN_OR_SNOOZED_STATUSES,
  PAST_APPOINTMENT_PENDENCY_TYPES,
  PAYMENT_PENDENCY_TYPES,
  type AppointmentStateSnapshot,
  type PaymentStateSnapshot,
  type PendencyRowSnapshot,
  type RenewalRequestStateSnapshot,
} from '../utils/pendencyReconciliation';
import {
  getLocalIsoDate,
  getManausDateParts,
  getManausMinutesNow,
  minutesToTimeHHMM,
  type PreRegistrationContactChannel,
} from '../utils/scheduling';
import { triggerBotWorker } from './gmailPushBotService';
import { APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS } from '../utils/appointmentArchiveRules';
import {
  COPYRIGHT_CONTRACT_CODE,
  COPYRIGHT_CONTRACT_SIGNED_EVENT,
  sortPendenciesWithCopyrightFirst,
} from '../utils/copyrightContract';

export interface PaymentReceiptRecord {
  readonly id: string;
  readonly receiptNumber: string;
  readonly paymentId: string;
  readonly appointmentId: string | null;
  readonly clientId: string | null;
  readonly studioName: string;
  readonly studioPhone: string;
  readonly clientName: string;
  readonly clientCpfMasked: string | null;
  readonly clientPhone: string | null;
  readonly clientContactChannel: PreRegistrationContactChannel;
  readonly serviceName: string;
  readonly appointmentDate: string | null;
  readonly appointmentTime: string | null;
  readonly paymentMethod: PaymentMethod;
  readonly paymentType: 'full' | 'partial';
  readonly paymentStatus: PaymentStatus;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly totalAmount: number;
  readonly notes: string;
  readonly paidAt: string;
  readonly issuedAt: string;
}

export const ADMIN_PENDENCIES_UPDATED_EVENT = 'mq:admin-pendencies-updated';

export function emitPendenciesUpdated(): void {
  invalidateSmartCache(
    ['notifications', 'admin_notifications', 'pendencies'],
    { backgroundRefresh: true },
  );
  emitNotificationsSync();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ADMIN_PENDENCIES_UPDATED_EVENT));
  }
}

export function subscribePendenciesUpdated(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = () => handler();
  window.addEventListener(ADMIN_PENDENCIES_UPDATED_EVENT, listener);
  return () =>
    window.removeEventListener(ADMIN_PENDENCIES_UPDATED_EVENT, listener);
}

export interface ResolveServicePendencyInput {
  readonly pendencyId: string;
  readonly appointmentId: string;
  readonly finalStatus: 'completed' | 'no_show' | 'cancelled_by_admin';
  readonly paymentMode?: 'pay_now' | 'pay_later';
  readonly paymentMethod?: PaymentMethod | null;
  readonly paymentType?: 'full' | 'partial';
  readonly amountPaid?: number;
  readonly dueDate?: string | null;
  readonly notes?: string | null;
}

export interface ResolveServicePendencyResult {
  readonly ok: true;
  readonly appointmentId: string;
  readonly status: 'completed' | 'no_show' | 'cancelled_by_admin';
  readonly paymentStatus: string;
  readonly paymentId: string | null;
  readonly receipt: PaymentReceiptRecord | null;
  readonly clientType: 'registered' | 'pre_registered';
  readonly contactChannel: PreRegistrationContactChannel;
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly studioWhatsapp: string | null;
}

export interface SettleDeferredPaymentInput {
  readonly pendencyId: string;
  readonly paymentId: string;
  readonly action: 'pay' | 'reschedule_date';
  readonly paymentMethod?: PaymentMethod | null;
  readonly amountPaid?: number;
  readonly newDueDate?: string | null;
  readonly notes?: string | null;
}

export interface SettleDeferredPaymentResult {
  readonly ok: true;
  readonly action: 'pay' | 'reschedule_date';
  readonly paymentId: string;
  readonly appointmentId: string | null;
  readonly status: 'paid' | 'pending';
  readonly paymentType: string;
  readonly method: PaymentMethod | null;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly paidAt: string | null;
  readonly receipt: PaymentReceiptRecord | null;
  readonly clientType: 'registered' | 'pre_registered';
  readonly contactChannel: PreRegistrationContactChannel;
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly studioWhatsapp: string | null;
}

// ---------- Store determinístico de preview local (DEV sem Supabase) ----------

function offsetIsoDate(deltaDays: number): string {
  const parts = getManausDateParts(new Date());
  const shifted = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays, 12, 0, 0),
  );
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

let previewPendenciesInitialized = false;
let previewPendenciesStore: AdminPendencyRecord[] = [];
let previewCopyrightSigned = false;
let previewCopyrightSnoozedUntil: string | null = null;
let previewCopyrightListenerBound = false;

function bindPreviewCopyrightListener(): void {
  if (previewCopyrightListenerBound || typeof window === 'undefined') return;
  previewCopyrightListenerBound = true;
  window.addEventListener(COPYRIGHT_CONTRACT_SIGNED_EVENT, () => {
    previewCopyrightSigned = true;
    previewCopyrightSnoozedUntil = null;
  });
}

function isPreviewCopyrightFlagEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('previewCopyright') === '1';
  } catch {
    return false;
  }
}

function buildPreviewCopyrightPendency(): AdminPendencyRecord {
  const snoozed = Boolean(
    previewCopyrightSnoozedUntil &&
      Date.parse(previewCopyrightSnoozedUntil) > Date.now(),
  );
  return {
    id: 'preview-pend-copyright-contract-0001',
    pendencyType: 'copyright_contract_signature',
    status: snoozed ? 'snoozed' : 'open',
    title: 'Assinatura pendente - Contrato de Direitos Autorais',
    description:
      'Seu Contrato de Direitos Autorais do sistema (CRT-MQ-2026-0001) ainda aguarda sua assinatura eletrônica obrigatória.',
    reason:
      'Seu Contrato de Direitos Autorais do sistema (CRT-MQ-2026-0001) ainda aguarda sua assinatura eletrônica obrigatória.',
    category: 'copyright_contract',
    contractId: 'preview-copyright-contract-0001',
    contractCode: COPYRIGHT_CONTRACT_CODE,
    targetParty: 'owner',
    actionLabel: 'Ir para assinatura',
    actionRoute: 'settings:copyright_contract:sign',
    canDismiss: false,
    shouldShowModal: !snoozed,
    isSnoozed: snoozed,
    appointmentId: '',
    paymentId: null,
    renewalRequestId: null,
    clientId: null,
    preRegisteredClientId: null,
    isPreRegistered: false,
    clientName: 'Mariane Quintiliano Malaquias da Silva',
    clientPhone: '',
    contactChannel: 'whatsapp',
    serviceName: 'Contrato de Direitos Autorais',
    serviceCategory: 'Jurídico',
    scheduledDate: '',
    startTime: null,
    endTime: null,
    bookingCode: COPYRIGHT_CONTRACT_CODE,
    totalPrice: 0,
    amountPaid: 0,
    amountPending: 0,
    dueDate: null,
    snoozedUntil: previewCopyrightSnoozedUntil,
    notes:
      'Seu Contrato de Direitos Autorais do sistema (CRT-MQ-2026-0001) ainda aguarda sua assinatura eletrônica obrigatória.',
    createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  };
}

function ensurePreviewPendencies(): AdminPendencyRecord[] {
  bindPreviewCopyrightListener();
  if (previewPendenciesInitialized) return previewPendenciesStore;
  const todayIso = getLocalIsoDate(new Date());
  const yesterdayIso = offsetIsoDate(-1);
  const inThreeDaysIso = offsetIsoDate(3);

  previewPendenciesStore = [
    {
      id: 'preview-pend-past-1',
      pendencyType: 'unresolved_past_appointment',
      status: 'open',
      title: 'Atendimento passado sem conclusão',
      description:
        'O horário deste atendimento já encerrou. Conclua com pagamento, reagende ou registre falta.',
      appointmentId: 'preview-apt-2',
      paymentId: null,
      renewalRequestId: null,
      clientId: 'preview-client-1',
      preRegisteredClientId: null,
      isPreRegistered: false,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      contactChannel: 'whatsapp',
      serviceName: 'Alongamento em Gel Moldado',
      serviceCategory: 'Manicure',
      scheduledDate: todayIso,
      startTime: '09:00',
      endTime: '11:00',
      bookingCode: 'MQ-261210-SRV01',
      totalPrice: 180,
      amountPaid: 0,
      amountPending: 180,
      dueDate: todayIso,
      snoozedUntil: null,
      notes:
        'O horário deste atendimento já encerrou. Confirme se foi concluído e lance o pagamento.',
      createdAt: new Date(Date.now() - 45 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-pend-overdue-reg',
      pendencyType: 'overdue_deferred_payment',
      status: 'open',
      title: 'Pagamento combinado vencido',
      description: 'Data combinada atingida. Quite no caixa ou envie lembrete via Gmail e Push.',
      appointmentId: 'preview-apt-6',
      paymentId: 'preview-pay-deferred-reg',
      renewalRequestId: null,
      clientId: 'preview-client-2',
      preRegisteredClientId: null,
      isPreRegistered: false,
      clientName: 'Beatriz Oliveira',
      clientPhone: '(69) 99122-3344',
      contactChannel: 'whatsapp',
      serviceName: 'Spa dos Pés e Esmaltação em Gel',
      serviceCategory: 'Pedicure',
      scheduledDate: yesterdayIso,
      startTime: '15:00',
      endTime: '16:00',
      bookingCode: 'MQ-261209-PED03',
      totalPrice: 95,
      amountPaid: 0,
      amountPending: 95,
      dueDate: todayIso,
      snoozedUntil: null,
      notes: 'Combinado pagamento para hoje via Pix.',
      createdAt: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-pend-deferred-ig',
      pendencyType: 'overdue_deferred_payment',
      status: 'open',
      title: 'Pagamento combinado (Pré-cadastro)',
      description: 'Cliente pré-cadastrada pelo Instagram com valor combinado para hoje.',
      appointmentId: 'preview-apt-5',
      paymentId: 'preview-pay-deferred-1',
      renewalRequestId: null,
      clientId: null,
      preRegisteredClientId: 'preview-pre-2',
      isPreRegistered: true,
      clientName: 'Larissa',
      clientPhone: '',
      contactChannel: 'instagram',
      serviceName: 'Box Braids Longas com Acabamento',
      serviceCategory: 'Tranças',
      scheduledDate: yesterdayIso,
      startTime: '14:00',
      endTime: '18:00',
      bookingCode: 'MQ-261209-TR02',
      totalPrice: 320,
      amountPaid: 0,
      amountPending: 320,
      dueDate: todayIso,
      snoozedUntil: null,
      notes: 'Combinado pagamento via Pix no dia seguinte ao atendimento.',
      createdAt: new Date(Date.now() - 18 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-pend-renewal-1',
      pendencyType: 'late_renewal_request',
      status: 'open',
      title: 'Solicitação de renovação após atraso',
      description:
        'A cliente teve o horário suspenso por atraso e pediu aprovação para encaixe em novo horário.',
      appointmentId: 'preview-apt-4',
      paymentId: null,
      renewalRequestId: 'preview-ren-1',
      clientId: 'preview-client-1',
      preRegisteredClientId: null,
      isPreRegistered: false,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      contactChannel: 'whatsapp',
      serviceName: 'Manutenção de Gel com Blindagem',
      serviceCategory: 'Manicure',
      scheduledDate: todayIso,
      startTime: '09:00',
      endTime: '10:30',
      bookingCode: 'MQ-261208-SUSP001',
      totalPrice: 130,
      amountPaid: 0,
      amountPending: 0,
      dueDate: null,
      snoozedUntil: null,
      notes: 'Imprevisto no trânsito; gostaria de encaixe ainda esta semana.',
      createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-pend-resched-req-1',
      pendencyType: 'client_reschedule_request',
      status: 'open',
      title: 'Cliente pediu reagendamento',
      description:
        'A cliente respondeu à confirmação de presença 24h informando que precisa remarcar o horário.',
      appointmentId: 'preview-apt-2',
      paymentId: null,
      renewalRequestId: null,
      clientId: 'preview-client-1',
      preRegisteredClientId: null,
      isPreRegistered: false,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      contactChannel: 'whatsapp',
      serviceName: 'Spa dos Pés e Esmaltação em Gel',
      serviceCategory: 'Pedicure',
      scheduledDate: todayIso,
      startTime: '16:00',
      endTime: '17:00',
      attendanceStatus: 'reschedule_requested',
      bookingCode: 'MQ-261208-PRZ98765',
      totalPrice: 95,
      amountPaid: 0,
      amountPending: 0,
      dueDate: null,
      snoozedUntil: null,
      notes: 'Solicitado via confirmação de presença 24h.',
      createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-pend-resched-review-1',
      pendencyType: 'rescheduled_appointment_review',
      status: 'open',
      title: 'Agendamento reagendado para conferência',
      description: 'Revise a alteração de horário na agenda e marque como ciente.',
      appointmentId: 'preview-apt-1',
      paymentId: null,
      renewalRequestId: null,
      clientId: 'preview-client-1',
      preRegisteredClientId: null,
      isPreRegistered: false,
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      contactChannel: 'whatsapp',
      serviceName: 'Alongamento em Gel Moldado',
      serviceCategory: 'Manicure',
      scheduledDate: inThreeDaysIso,
      startTime: '10:00',
      endTime: '12:00',
      previousAppointmentDate: yesterdayIso,
      previousStartTime: '14:00',
      newAppointmentDate: inThreeDaysIso,
      newStartTime: '10:00',
      bookingCode: 'MQ-261211-A1B2C3D4',
      totalPrice: 180,
      amountPaid: 0,
      amountPending: 0,
      dueDate: null,
      snoozedUntil: null,
      notes: 'Reagendado pela cliente dentro do prazo.',
      createdAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
    },
  ];
  previewPendenciesInitialized = true;
  return previewPendenciesStore;
}

export function markPreviewPendencyResolved(pendencyId: string): void {
  if (!previewPendenciesInitialized) return;
  previewPendenciesStore = previewPendenciesStore.map((item) =>
    item.id === pendencyId ? { ...item, status: 'resolved' } : item,
  );
  emitPendenciesUpdated();
}

export function markPreviewPendencyResolvedByAppointment(
  appointmentId: string,
  options: {
    readonly resolvePaymentPendencies?: boolean;
    readonly resolvePastPendencies?: boolean;
    readonly paymentId?: string | null;
  } = {},
): void {
  if (!previewPendenciesInitialized) return;
  const resolvePast = options.resolvePastPendencies ?? true;
  const resolvePay = options.resolvePaymentPendencies ?? false;
  let changed = false;
  previewPendenciesStore = previewPendenciesStore.map((item) => {
    if (item.status === 'resolved' || item.status === 'dismissed' || item.status === 'cancelled') {
      return item;
    }
    const matchesPayment = Boolean(options.paymentId && item.paymentId === options.paymentId);
    const matchesApt = item.appointmentId === appointmentId;
    if (!matchesApt && !matchesPayment) return item;

    const isPast =
      item.pendencyType === 'unresolved_past_appointment' ||
      item.pendencyType === 'service_closure';
    const isPay = isOverduePaymentPendency(item.pendencyType);

    if (matchesPayment || (matchesApt && ((isPast && resolvePast) || (isPay && resolvePay)))) {
      changed = true;
      return { ...item, status: 'resolved', amountPending: isPay ? 0 : item.amountPending };
    }
    return item;
  });
  if (changed) {
    emitPendenciesUpdated();
  }
}

/**
 * Reconcilia no banco (via JWT do admin) quaisquer pendências legadas/modernas
 * e `snoozed` após conclusão de atendimento, quitação ou lançamento no Caixa.
 * Garante funcionamento imediato mesmo antes da execução da migration SQL.
 */
export async function reconcileResolvedPendenciesInDb(params: {
  readonly appointmentId?: string | null;
  readonly paymentId?: string | null;
  readonly pendencyId?: string | null;
  readonly settlePastPendencies?: boolean;
  readonly settlePaymentPendencies?: boolean;
  readonly amountPaidNow?: number;
  readonly excludePaymentId?: string | null;
}): Promise<void> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) return;
  const { data: sess } = await client.auth.getSession();
  if (!sess.session?.access_token) return;

  const nowIso = new Date().toISOString();
  const actorId = sess.session.user?.id ?? null;

  try {
    // 1. Se um novo pagamento foi pago agora para um agendamento, quita/abate
    // registros antigos `pending` no mesmo agendamento para não sobrar pendência fantasma.
    if (
      params.appointmentId &&
      params.settlePaymentPendencies &&
      typeof params.amountPaidNow === 'number' &&
      params.amountPaidNow > 0
    ) {
      const { data: priorPending } = await client
        .from('payments')
        .select('id, appointment_id, status, amount_paid, amount_pending, due_date')
        .eq('appointment_id', params.appointmentId)
        .eq('status', 'pending')
        .gt('amount_pending', 0);

      const snapshots: PaymentStateSnapshot[] = (
        (priorPending ?? []) as Record<string, unknown>[]
      ).map((row) => ({
        id: String(row.id ?? ''),
        appointment_id:
          typeof row.appointment_id === 'string'
            ? row.appointment_id
            : params.appointmentId ?? null,
        status: String(row.status ?? 'pending'),
        amount_paid: Number(row.amount_paid ?? 0),
        amount_pending: Number(row.amount_pending ?? 0),
        due_date:
          typeof row.due_date === 'string' ? row.due_date.slice(0, 10) : null,
      }));

      const patches = computeSettlementForExistingPendingPayments({
        existingPendingPayments: snapshots,
        newAmountPaid: params.amountPaidNow,
        newPaymentIsFullSettlement: true,
        excludePaymentId: params.excludePaymentId ?? null,
      });

      for (const patch of patches) {
        await client
          .from('payments')
          .update({
            status: patch.status,
            payment_type: patch.payment_type,
            amount_pending: patch.amount_pending,
            due_date: patch.due_date,
          } as never)
          .eq('id', patch.id);
      }
    }

    const basePatch: Record<string, unknown> = {
      status: 'resolved',
      resolved_at: nowIso,
      updated_at: nowIso,
    };
    if (actorId) {
      basePatch.resolved_by = actorId;
    }

    if (params.pendencyId) {
      await client
        .from('admin_pendencies')
        .update(basePatch as never)
        .eq('id', params.pendencyId)
        .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
    }

    if (params.paymentId && params.settlePaymentPendencies) {
      await client
        .from('admin_pendencies')
        .update({ ...basePatch, amount_due: 0 } as never)
        .eq('payment_id', params.paymentId)
        .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
    }

    if (params.appointmentId && (params.settlePastPendencies ?? true)) {
      await client
        .from('admin_pendencies')
        .update(basePatch as never)
        .eq('appointment_id', params.appointmentId)
        .in('pendency_type', [...PAST_APPOINTMENT_PENDENCY_TYPES])
        .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
    }

    if (params.appointmentId && params.settlePaymentPendencies) {
      await client
        .from('admin_pendencies')
        .update({ ...basePatch, amount_due: 0 } as never)
        .eq('appointment_id', params.appointmentId)
        .in('pendency_type', [...PAYMENT_PENDENCY_TYPES])
        .in('status', [...OPEN_OR_SNOOZED_STATUSES]);
    }
  } catch {
    // Reconciliação defensiva não bloqueante
  }
}

export function getPreviewDeferredDueDatesByAppointment(): ReadonlyMap<
  string,
  { readonly dueDate: string; readonly amountPending: number }
> {
  const map = new Map<
    string,
    { readonly dueDate: string; readonly amountPending: number }
  >();
  for (const item of ensurePreviewPendencies()) {
    if (
      item.status !== 'resolved' &&
      item.status !== 'dismissed' &&
      item.status !== 'cancelled' &&
      item.appointmentId &&
      isOverduePaymentPendency(item.pendencyType) &&
      item.dueDate &&
      item.amountPending > 0
    ) {
      map.set(item.appointmentId, {
        dueDate: item.dueDate,
        amountPending: item.amountPending,
      });
    }
  }
  return map;
}

function isPreviewMode(sessionToken?: string | null): boolean {
  return Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken;
}

function invalidateAllRelatedCaches(): void {
  invalidateQueryCache('finance:');
  invalidateQueryCache('appointments:');
  invalidateQueryCache('pendencies:');
  invalidateSmartCache(
    [
      ...APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
      'agenda_grid',
      'cash_overview',
      'admin_notifications',
      'admin:dashboard',
      'admin:agenda',
      'admin:cash',
      'admin:pendencies',
      'admin:crm',
      'finance:crm',
      'client:appointments',
    ],
    { backgroundRefresh: true },
  );
}

export function parseRpcPendenciesSummary(
  rawInput: Record<string, unknown> | readonly Record<string, unknown>[],
  now: Date = new Date(),
): AdminPendenciesSummary {
  const raw: Record<string, unknown> = Array.isArray(rawInput)
    ? { items: rawInput }
    : (rawInput as Record<string, unknown>);

  const rawItems = Array.isArray(raw.items)
    ? (raw.items as Record<string, unknown>[])
    : Array.isArray(raw.all_open_pendencies)
      ? (raw.all_open_pendencies as Record<string, unknown>[])
      : Array.isArray(raw.due_alerts)
        ? (raw.due_alerts as Record<string, unknown>[])
        : [];
  const rawModalItems = Array.isArray(raw.modal_items)
    ? (raw.modal_items as Record<string, unknown>[])
    : null;
  const upcomingRaw = Array.isArray(raw.upcoming_deferred_payments)
    ? (raw.upcoming_deferred_payments as Record<string, unknown>[])
    : [];

  const normalizedOpen = sortPendenciesWithCopyrightFirst(
    rawItems.map((row) => normalizePendencyRow(row)),
  );
  const normalizedModalOverride = rawModalItems
    ? sortPendenciesWithCopyrightFirst(
        rawModalItems.map((row) => normalizePendencyRow(row)),
      )
    : undefined;

  const seenPaymentIds = new Set(
    normalizedOpen.map((item) => item.paymentId).filter(Boolean),
  );
  const seenIds = new Set(normalizedOpen.map((item) => item.id));

  const normalizedUpcoming = upcomingRaw
    .map((row) =>
      normalizePendencyRow({
        ...row,
        id:
          typeof row.id === 'string' && row.id
            ? row.id
            : `upcoming-${String(row.payment_id ?? '')}`,
        pendency_type:
          row.pendency_type === 'partial_payment_due' ||
          row.payment_type === 'partial'
            ? 'partial_payment_due'
            : 'deferred_payment_due',
        status: 'open',
        is_upcoming: true,
      }),
    )
    .filter((item) => {
      if (item.paymentId && seenPaymentIds.has(item.paymentId)) return false;
      if (seenIds.has(item.id)) return false;
      return true;
    });

  const rawCounts =
    raw.counts_by_type && typeof raw.counts_by_type === 'object'
      ? (raw.counts_by_type as Record<string, unknown>)
      : null;

  const countsByTypeOverride: Partial<AdminPendenciesCountsByType> | undefined =
    rawCounts
      ? {
          unresolved_past_appointment: Number(
            rawCounts.unresolved_past_appointment ?? 0,
          ),
          overdue_deferred_payment: Number(
            rawCounts.overdue_deferred_payment ?? 0,
          ),
          late_renewal_request: Number(rawCounts.late_renewal_request ?? 0),
          missed_time_reschedule: Number(rawCounts.missed_time_reschedule ?? 0),
          late_reschedule_request: Number(rawCounts.late_reschedule_request ?? 0),
          late_cancellation_request: Number(
            rawCounts.late_cancellation_request ?? 0,
          ),
          client_reschedule_request: Number(
            rawCounts.client_reschedule_request ?? 0,
          ),
          rescheduled_appointment_review: Number(
            rawCounts.rescheduled_appointment_review ?? 0,
          ),
        }
      : undefined;

  const openCountOverride =
    typeof raw.open_count === 'number'
      ? raw.open_count
      : typeof raw.total_open === 'number'
        ? raw.total_open
        : undefined;
  const modalCountOverride =
    typeof raw.modal_count === 'number'
      ? raw.modal_count
      : typeof raw.visible_now_count === 'number'
        ? raw.visible_now_count
        : undefined;

  const studioParts = getManausDateParts(now);
  const studioTodayIso = `${studioParts.year}-${String(studioParts.month).padStart(2, '0')}-${String(studioParts.day).padStart(2, '0')}`;

  return summarizeAdminPendencies([...normalizedOpen, ...normalizedUpcoming], {
    nowMs: now.getTime(),
    todayIso: studioTodayIso,
    modalItemsOverride: normalizedModalOverride,
    totalOpenOverride: openCountOverride,
    openCountOverride,
    visibleNowCountOverride: modalCountOverride,
    modalCountOverride,
    hasSnoozedOverride:
      typeof raw.has_snoozed === 'boolean' ? raw.has_snoozed : undefined,
    shouldOpenModalOverride:
      typeof raw.should_open_modal === 'boolean'
        ? raw.should_open_modal
        : normalizedModalOverride
          ? normalizedModalOverride.length > 0
          : undefined,
    hasQueuedBotEvents: Boolean(raw.has_queued_bot_events),
    countsByTypeOverride,
  });
}

export async function syncAndGetAdminPendencies(
  sessionToken?: string | null,
  options: { readonly includeSnoozed?: boolean } = {},
): Promise<AdminPendenciesSummary> {
  const includeSnoozed = options.includeSnoozed ?? true;
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    const baseList = ensurePreviewPendencies();
    const withCopyright =
      isPreviewCopyrightFlagEnabled() && !previewCopyrightSigned
        ? sortPendenciesWithCopyrightFirst([
            buildPreviewCopyrightPendency(),
            ...baseList,
          ])
        : baseList;
    return summarizeAdminPendencies(withCopyright, {
      nowMs: Date.now(),
    });
  }

  // 1. Tenta a RPC completa restaurada `sync_and_list_admin_pendencies` via JWT
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      try {
        const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
          'sync_and_list_admin_pendencies',
          { p_include_snoozed: includeSnoozed },
          { requireSession: true, emitSessionExpiredOnFail: false },
        );
        if (rpcData && typeof rpcData === 'object') {
          let parsed = parseRpcPendenciesSummary(rpcData, new Date());

          // Reconciliação defensiva: se a RPC antiga no banco ainda não auto-encerrou
          // pendências legadas (`service_closure`, `deferred_payment_due`, `partial_payment_due`)
          // ou itens `snoozed` já quitados/concluídos, verifica o estado real e encerra agora.
          if (parsed.allPendencies.length > 0) {
            try {
              const aptIds = Array.from(
                new Set(
                  parsed.allPendencies
                    .map((item) => item.appointmentId)
                    .filter((id): id is string => Boolean(id)),
                ),
              );
              const payIds = Array.from(
                new Set(
                  parsed.allPendencies
                    .map((item) => item.paymentId)
                    .filter((id): id is string => Boolean(id)),
                ),
              );
              const renewalIds = Array.from(
                new Set(
                  parsed.allPendencies
                    .map((item) => item.renewalRequestId)
                    .filter((id): id is string => Boolean(id)),
                ),
              );

              const [aptsRes, paysRes, aptPaysRes, renRes] = await Promise.all([
                aptIds.length > 0
                  ? client
                      .from('appointments')
                      .select(
                        'id, status, scheduled_date, start_time, end_time, payment_status, attendance_status, deleted_at',
                      )
                      .in('id', aptIds)
                  : Promise.resolve({ data: [] as Record<string, unknown>[] }),
                payIds.length > 0
                  ? client
                      .from('payments')
                      .select(
                        'id, appointment_id, status, amount_paid, amount_pending, due_date',
                      )
                      .in('id', payIds)
                  : Promise.resolve({ data: [] as Record<string, unknown>[] }),
                aptIds.length > 0
                  ? client
                      .from('payments')
                      .select(
                        'id, appointment_id, status, amount_paid, amount_pending, due_date',
                      )
                      .in('appointment_id', aptIds)
                      .eq('status', 'pending')
                      .gt('amount_pending', 0)
                  : Promise.resolve({ data: [] as Record<string, unknown>[] }),
                renewalIds.length > 0
                  ? client
                      .from('appointment_renewal_requests')
                      .select('id, status')
                      .in('id', renewalIds)
                  : Promise.resolve({ data: [] as Record<string, unknown>[] }),
              ]);

              const aptMap = new Map<string, AppointmentStateSnapshot>();
              for (const row of ((aptsRes.data ?? []) as Record<string, unknown>[])) {
                const id = String(row.id ?? '');
                if (!id) continue;
                aptMap.set(id, {
                  id,
                  status: String(row.status ?? ''),
                  scheduled_date:
                    typeof row.scheduled_date === 'string'
                      ? row.scheduled_date.slice(0, 10)
                      : null,
                  start_time:
                    typeof row.start_time === 'string'
                      ? row.start_time.slice(0, 5)
                      : null,
                  end_time:
                    typeof row.end_time === 'string'
                      ? row.end_time.slice(0, 5)
                      : null,
                  payment_status:
                    typeof row.payment_status === 'string'
                      ? row.payment_status
                      : null,
                  attendance_status:
                    typeof row.attendance_status === 'string'
                      ? row.attendance_status
                      : null,
                  deleted_at:
                    typeof row.deleted_at === 'string' ? row.deleted_at : null,
                });
              }

              const payMap = new Map<string, PaymentStateSnapshot>();
              const pendingByAptMap = new Map<string, PaymentStateSnapshot[]>();
              for (const row of [
                ...((paysRes.data ?? []) as Record<string, unknown>[]),
                ...((aptPaysRes.data ?? []) as Record<string, unknown>[]),
              ]) {
                const id = String(row.id ?? '');
                if (!id) continue;
                const snap: PaymentStateSnapshot = {
                  id,
                  appointment_id:
                    typeof row.appointment_id === 'string'
                      ? row.appointment_id
                      : null,
                  status: String(row.status ?? ''),
                  amount_paid: Number(row.amount_paid ?? 0),
                  amount_pending: Number(row.amount_pending ?? 0),
                  due_date:
                    typeof row.due_date === 'string'
                      ? row.due_date.slice(0, 10)
                      : null,
                };
                payMap.set(id, snap);
                if (snap.appointment_id && snap.status === 'pending' && snap.amount_pending > 0) {
                  const list = pendingByAptMap.get(snap.appointment_id) ?? [];
                  if (!list.some((existing) => existing.id === snap.id)) {
                    list.push(snap);
                    pendingByAptMap.set(snap.appointment_id, list);
                  }
                }
              }

              const renMap =
                renewalIds.length > 0
                  ? new Map<string, RenewalRequestStateSnapshot>(
                      ((renRes.data ?? []) as Record<string, unknown>[]).map((r) => [
                        String(r.id ?? ''),
                        { id: String(r.id ?? ''), status: String(r.status ?? '') },
                      ]),
                    )
                  : undefined;

              const now = new Date();
              const studioParts = getManausDateParts(now);
              const todayIso = `${studioParts.year}-${String(studioParts.month).padStart(2, '0')}-${String(studioParts.day).padStart(2, '0')}`;
              const nowTimeHHMM = minutesToTimeHHMM(getManausMinutesNow(now));

              const staleIds = computeStalePendencyIds({
                pendencies: parsed.allPendencies
                  .filter(
                    (p) =>
                      !p.id.startsWith('upcoming-') &&
                      p.pendencyType !== 'copyright_contract_signature',
                  )
                  .map(
                    (p): PendencyRowSnapshot => ({
                      id: p.id,
                      pendency_type: p.pendencyType,
                      status: p.status,
                      appointment_id: p.appointmentId || null,
                      payment_id: p.paymentId ?? null,
                      renewal_request_id: p.renewalRequestId ?? null,
                      due_date: p.dueDate ?? null,
                    }),
                  ),
                appointmentsById: aptMap,
                paymentsById: payMap,
                pendingPaymentsByAppointmentId: pendingByAptMap,
                renewalsById: renMap,
                todayIso,
                nowTimeHHMM,
              });

              if (staleIds.length > 0) {
                const nowIso = now.toISOString();
                const { data: sessData } = await client.auth
                  .getSession()
                  .catch(() => ({ data: { session: null } }));
                await client
                  .from('admin_pendencies')
                  .update({
                    status: 'resolved',
                    resolved_at: nowIso,
                    resolved_by: sessData.session?.user?.id ?? null,
                    updated_at: nowIso,
                  } as never)
                  .in('id', staleIds)
                  .in('status', [...OPEN_OR_SNOOZED_STATUSES]);

                const staleSet = new Set(staleIds);
                const remaining = parsed.allPendencies.filter(
                  (item) => !staleSet.has(item.id),
                );
                const remainingModal = (parsed.modalItems ?? parsed.dueAlerts).filter(
                  (item) => !staleSet.has(item.id),
                );
                parsed = summarizeAdminPendencies(remaining, {
                  nowMs: now.getTime(),
                  todayIso,
                  modalItemsOverride: remainingModal,
                  hasQueuedBotEvents: parsed.hasQueuedBotEvents,
                });
              }
            } catch {
              // Se a verificação auxiliar falhar, mantém o resumo retornado pela RPC
            }
          }

          if (parsed.hasQueuedBotEvents) {
            triggerBotWorker(sessionToken ?? null, 15);
          }
          return parsed;
        }
      } catch (err) {
        if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
          throw err;
        }
        // Fallback legado para `sync_and_get_admin_pendencies`
        try {
          const legacyData = await safeSupabaseRpc<Record<string, unknown>>(
            'sync_and_get_admin_pendencies',
            {},
            { requireSession: true, emitSessionExpiredOnFail: false },
          );
          if (legacyData && typeof legacyData === 'object') {
            return parseRpcPendenciesSummary(legacyData, new Date());
          }
        } catch (legacyErr) {
          if (legacyErr instanceof SafeSupabaseCallError && legacyErr.sessionExpired) {
            throw legacyErr;
          }
        }
      }
    }
  }

  // 2. Fallback autenticado via endpoint /api/admin/finance?resource=pendencies
  const headers = await buildAuthenticatedHeaders(sessionToken, false);
  const response = await apiFetch('/api/admin/finance?resource=pendencies', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    dueAlerts?: AdminPendencyRecord[];
    allPendencies?: AdminPendencyRecord[];
    upcomingDeferredPayments?: AdminPendencyRecord[];
    totalPendingAmount?: number;
    overdueCount?: number;
    serviceClosureCount?: number;
    deferredCount?: number;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível carregar pendências.'),
    );
  }

  const normalizedAll = (data.allPendencies ?? []).map((row) =>
    normalizePendencyRow(row as unknown as Record<string, unknown>),
  );
  return summarizeAdminPendencies(normalizedAll, { nowMs: Date.now() });
}

export async function snoozeAdminPendencies24h(
  pendencyIds?: readonly string[] | null,
  sessionToken?: string | null,
): Promise<{
  readonly ok: true;
  readonly snoozedCount: number;
  readonly snoozedUntil: string;
}> {
  const fallbackUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const idSet = pendencyIds && pendencyIds.length > 0 ? new Set(pendencyIds) : null;

  if (isPreviewMode(sessionToken)) {
    let count = 0;
    if (
      isPreviewCopyrightFlagEnabled() &&
      !previewCopyrightSigned &&
      (!idSet || idSet.has('preview-pend-copyright-contract-0001'))
    ) {
      previewCopyrightSnoozedUntil = fallbackUntil;
      count += 1;
    }
    previewPendenciesStore = ensurePreviewPendencies().map((item) => {
      if (
        item.status === 'resolved' ||
        item.status === 'dismissed' ||
        item.status === 'cancelled'
      ) {
        return item;
      }
      if (idSet && !idSet.has(item.id)) return item;
      count += 1;
      return {
        ...item,
        status: 'snoozed',
        snoozedUntil: fallbackUntil,
        snoozeCount: (item.snoozeCount ?? 0) + 1,
      };
    });
    emitPendenciesUpdated();
    return { ok: true, snoozedCount: count, snoozedUntil: fallbackUntil };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      try {
        const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
          'admin_snooze_pendencies_24h',
          {
            p_pendency_ids:
              pendencyIds && pendencyIds.length > 0 ? [...pendencyIds] : null,
          },
          { requireSession: true, emitSessionExpiredOnFail: false },
        );
        if (rpcData && typeof rpcData === 'object') {
          emitPendenciesUpdated();
          return {
            ok: true,
            snoozedCount: Number(rpcData.snoozed_count ?? 0),
            snoozedUntil:
              typeof rpcData.snoozed_until === 'string'
                ? rpcData.snoozed_until
                : fallbackUntil,
          };
        }
      } catch (err) {
        if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
          throw err;
        }
      }
    }
  }

  // Fallback individual via endpoint existente
  if (pendencyIds && pendencyIds.length > 0) {
    await Promise.all(
      pendencyIds.map((id) => snoozeAdminPendency(id, 24, sessionToken)),
    );
    return {
      ok: true,
      snoozedCount: pendencyIds.length,
      snoozedUntil: fallbackUntil,
    };
  }

  emitPendenciesUpdated();
  return { ok: true, snoozedCount: 0, snoozedUntil: fallbackUntil };
}

export async function dismissOrAckPendency(
  pendencyId: string,
  sessionToken?: string | null,
): Promise<{ readonly ok: true; readonly pendencyId: string }> {
  if (isPreviewMode(sessionToken)) {
    previewPendenciesStore = ensurePreviewPendencies().map((item) =>
      item.id === pendencyId ? { ...item, status: 'dismissed' } : item,
    );
    emitPendenciesUpdated();
    return { ok: true, pendencyId };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
        'admin_dismiss_or_ack_pendency',
        { p_pendency_id: pendencyId },
        { requireSession: true, emitSessionExpiredOnFail: true },
      );
      if (rpcData && typeof rpcData === 'object' && rpcData.ok === false) {
        throw new Error(
          typeof rpcData.message === 'string'
            ? rpcData.message
            : 'Não foi possível confirmar ciência desta pendência.',
        );
      }
      invalidateAllRelatedCaches();
      emitPendenciesUpdated();
      return { ok: true, pendencyId };
    }
  }

  // Fallback seguro: adia por 24h se RPC direta não disponível via cookie
  await snoozeAdminPendency(pendencyId, 24, sessionToken);
  return { ok: true, pendencyId };
}

export interface ResolvePendencyActionResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly pendencyId?: string;
  readonly appointmentId?: string | null;
  readonly newAppointmentId?: string | null;
  readonly paymentId?: string | null;
  readonly remainingOpenCount?: number;
  readonly updatedCashOverview?: Record<string, unknown> | null;
}

/**
 * Decisão unificada e atômica de pendência (cancelamento tardio, renovação,
 * perda de tempo, reagendamento tardio, conclusão, falta ou ciência).
 * O backend resolve a pendência, carimba `resolution_action`, atualiza o
 * agendamento/caixa e devolve a contagem restante + overview atualizado.
 */
export async function resolveAdminPendencyAction(
  input: {
    readonly pendencyId: string;
    readonly action:
      | 'complete'
      | 'approve_reschedule'
      | 'reject_reschedule'
      | 'cancel_appointment'
      | 'mark_no_show'
      | 'dismiss';
    readonly newDate?: string | null;
    readonly newStartTime?: string | null;
    readonly reason?: string | null;
    readonly paymentMethod?: PaymentMethod | 'deferred' | null;
    readonly amountPaid?: number | null;
    readonly notes?: string | null;
  },
  sessionToken?: string | null,
): Promise<ResolvePendencyActionResult> {
  if (isPreviewMode(sessionToken)) {
    previewPendenciesStore = ensurePreviewPendencies().map((item) =>
      item.id === input.pendencyId ? { ...item, status: 'resolved' } : item,
    );
    invalidateAllRelatedCaches();
    emitPendenciesUpdated();
    triggerFinancialRefresh();
    const remainingOpenCount = previewPendenciesStore.filter(
      (item) =>
        item.status !== 'resolved' &&
        item.status !== 'dismissed' &&
        item.status !== 'cancelled',
    ).length;
    return {
      ok: true,
      pendencyId: input.pendencyId,
      remainingOpenCount,
      updatedCashOverview: null,
    };
  }

  const data = await safeSupabaseRpc<Record<string, unknown>>(
    'admin_resolve_pendency_action',
    {
      p_pendency_id: input.pendencyId,
      p_action: input.action,
      p_new_date: input.newDate ?? null,
      p_new_start_time: input.newStartTime ?? null,
      p_reason: input.reason ?? null,
      p_payment_method: input.paymentMethod ?? null,
      p_amount_paid: input.amountPaid ?? null,
      p_notes: input.notes ?? null,
    },
    { requireSession: true, emitSessionExpiredOnFail: true },
  );

  if (data && typeof data === 'object' && data.ok === false) {
    throw new Error(
      typeof data.message === 'string' && data.message.trim()
        ? data.message.trim()
        : 'Não foi possível concluir a ação nesta pendência.',
    );
  }

  invalidateAllRelatedCaches();
  emitPendenciesUpdated();
  triggerFinancialRefresh();
  void Promise.resolve(triggerBotWorker(sessionToken ?? null, 15)).catch(
    () => undefined,
  );

  const updatedCashOverview =
    data?.updated_cash_overview &&
    typeof data.updated_cash_overview === 'object' &&
    !Array.isArray(data.updated_cash_overview)
      ? (data.updated_cash_overview as Record<string, unknown>)
      : null;

  return {
    ok: Boolean(data?.ok ?? true),
    code: typeof data?.code === 'string' ? data.code : undefined,
    message: typeof data?.message === 'string' ? data.message : undefined,
    pendencyId:
      typeof data?.pendency_id === 'string' ? data.pendency_id : input.pendencyId,
    appointmentId:
      typeof data?.appointment_id === 'string' ? data.appointment_id : null,
    newAppointmentId:
      typeof data?.new_appointment_id === 'string'
        ? data.new_appointment_id
        : null,
    paymentId: typeof data?.payment_id === 'string' ? data.payment_id : null,
    remainingOpenCount:
      typeof data?.remaining_open_count === 'number'
        ? data.remaining_open_count
        : undefined,
    updatedCashOverview,
  };
}

export interface SendOverduePaymentReminderResult {
  readonly ok: true;
  readonly channel: 'gmail_push_bot' | 'whatsapp' | 'instagram';
  readonly queued: boolean;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly amountPending: number;
  readonly dueDate: string | null;
  readonly paymentId: string;
  readonly preClientId: string | null;
}

export async function sendOverduePaymentReminder(
  paymentId: string,
  fallbackPendency?: AdminPendencyRecord | null,
  sessionToken?: string | null,
): Promise<SendOverduePaymentReminderResult> {
  if (isPreviewMode(sessionToken)) {
    const target =
      fallbackPendency ??
      ensurePreviewPendencies().find((item) => item.paymentId === paymentId) ??
      null;
    const channel: 'gmail_push_bot' | 'whatsapp' | 'instagram' =
      target?.isPreRegistered
        ? target.contactChannel === 'instagram'
          ? 'instagram'
          : 'whatsapp'
        : 'gmail_push_bot';
    return {
      ok: true,
      channel,
      queued: channel === 'gmail_push_bot',
      clientName: target?.clientName ?? 'Cliente',
      clientPhone: target?.clientPhone ?? '',
      amountPending: target?.amountPending ?? 0,
      dueDate: target?.dueDate ?? null,
      paymentId,
      preClientId: target?.preRegisteredClientId ?? null,
    };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível.');
  }

  const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
    'admin_send_overdue_payment_reminder',
    { p_payment_id: paymentId },
    { requireSession: true, emitSessionExpiredOnFail: true },
  );

  if (!rpcData || typeof rpcData !== 'object' || rpcData.ok === false) {
    throw new Error(
      typeof rpcData?.message === 'string'
        ? rpcData.message
        : 'Não foi possível enviar o lembrete de pagamento.',
    );
  }

  const rawChannel = String(rpcData.channel ?? 'gmail_push_bot').toLowerCase();
  const channel: 'gmail_push_bot' | 'whatsapp' | 'instagram' =
    rawChannel === 'instagram'
      ? 'instagram'
      : rawChannel === 'whatsapp'
        ? 'whatsapp'
        : 'gmail_push_bot';

  if (channel === 'gmail_push_bot') {
    triggerBotWorker(sessionToken ?? null, 15);
  }

  return {
    ok: true,
    channel,
    queued: Boolean(rpcData.queued ?? channel === 'gmail_push_bot'),
    clientName: String(
      rpcData.client_name ?? fallbackPendency?.clientName ?? 'Cliente',
    ),
    clientPhone: String(
      rpcData.client_phone ?? fallbackPendency?.clientPhone ?? '',
    ),
    amountPending: Number(
      rpcData.amount_pending ?? fallbackPendency?.amountPending ?? 0,
    ),
    dueDate:
      typeof rpcData.due_date === 'string'
        ? rpcData.due_date
        : fallbackPendency?.dueDate ?? null,
    paymentId: String(rpcData.payment_id ?? paymentId),
    preClientId:
      typeof rpcData.pre_client_id === 'string'
        ? rpcData.pre_client_id
        : fallbackPendency?.preRegisteredClientId ?? null,
  };
}

export async function snoozeAdminPendency(
  pendencyId: string,
  hours = 24,
  sessionToken?: string | null,
): Promise<{ readonly ok: true; readonly snoozedUntil: string }> {
  const snoozedUntil = new Date(
    Date.now() + Math.max(1, hours) * 60 * 60 * 1000,
  ).toISOString();

  if (isPreviewMode(sessionToken)) {
    previewPendenciesStore = ensurePreviewPendencies().map((item) =>
      item.id === pendencyId
        ? {
            ...item,
            status: 'snoozed',
            snoozedUntil,
          }
        : item,
    );
    emitPendenciesUpdated();
    return { ok: true, snoozedUntil };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      try {
        const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
          'admin_snooze_pendency',
          { p_pendency_id: pendencyId, p_hours: hours },
          { requireSession: true, emitSessionExpiredOnFail: false },
        );
        if (rpcData && typeof rpcData === 'object') {
          emitPendenciesUpdated();
          return {
            ok: true,
            snoozedUntil:
              typeof rpcData.snoozed_until === 'string'
                ? rpcData.snoozed_until
                : snoozedUntil,
          };
        }
      } catch (err) {
        if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
          throw err;
        }
      }
    }
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'snooze-pendency',
      pendencyId,
      hours,
    }),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    snoozedUntil?: string;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível adiar esta pendência.'),
    );
  }

  emitPendenciesUpdated();
  return { ok: true, snoozedUntil: data.snoozedUntil ?? snoozedUntil };
}

function buildReceiptFromOutcome(
  rawReceipt: unknown,
  fallback: {
    readonly paymentId: string;
    readonly appointmentId: string | null;
    readonly clientName: string;
    readonly clientPhone: string | null;
    readonly contactChannel: PreRegistrationContactChannel;
    readonly serviceName: string;
    readonly appointmentDate: string | null;
    readonly startTime: string | null;
    readonly paymentMethod: PaymentMethod;
    readonly paymentType: 'full' | 'partial';
    readonly amountPaid: number;
    readonly amountPending: number;
    readonly notes: string;
  },
): PaymentReceiptRecord {
  const nowIso = new Date().toISOString();
  const raw =
    rawReceipt && typeof rawReceipt === 'object'
      ? (rawReceipt as Record<string, unknown>)
      : null;

  return {
    id:
      typeof raw?.id === 'string' && raw.id
        ? raw.id
        : `rcpt-${fallback.paymentId}`,
    receiptNumber:
      typeof (raw?.receipt_number ?? raw?.receiptNumber) === 'string'
        ? String(raw?.receipt_number ?? raw?.receiptNumber)
        : `MQ-${nowIso.slice(2, 10).replace(/-/g, '')}-${fallback.paymentId.slice(-4).toUpperCase()}`,
    paymentId: fallback.paymentId,
    appointmentId: fallback.appointmentId,
    clientId: typeof raw?.client_id === 'string' ? raw.client_id : null,
    studioName:
      typeof (raw?.studio_name ?? raw?.studioName) === 'string'
        ? String(raw?.studio_name ?? raw?.studioName)
        : 'Mariane Quintiliano | Nail Designer',
    studioPhone:
      typeof (raw?.studio_phone ?? raw?.studioPhone) === 'string'
        ? String(raw?.studio_phone ?? raw?.studioPhone)
        : '(69) 99362-6777',
    clientName: fallback.clientName,
    clientCpfMasked:
      typeof (raw?.client_cpf_masked ?? raw?.clientCpfMasked) === 'string'
        ? String(raw?.client_cpf_masked ?? raw?.clientCpfMasked)
        : null,
    clientPhone: fallback.clientPhone,
    clientContactChannel: fallback.contactChannel,
    serviceName: fallback.serviceName,
    appointmentDate: fallback.appointmentDate,
    appointmentTime: fallback.startTime,
    paymentMethod: fallback.paymentMethod,
    paymentType: fallback.paymentType,
    paymentStatus: fallback.amountPending > 0 ? 'pending' : 'paid',
    amountPaid: fallback.amountPaid,
    amountPending: fallback.amountPending,
    totalAmount: roundMoney(fallback.amountPaid + fallback.amountPending),
    notes: fallback.notes,
    paidAt: typeof raw?.paid_at === 'string' ? raw.paid_at : nowIso,
    issuedAt: typeof raw?.issued_at === 'string' ? raw.issued_at : nowIso,
  };
}

export async function resolveServicePendency(
  input: ResolveServicePendencyInput,
  sessionToken?: string | null,
): Promise<ResolveServicePendencyResult> {
  if (isPreviewMode(sessionToken)) {
    const store = ensurePreviewPendencies();
    const target = store.find(
      (p) => p.id === input.pendencyId || p.appointmentId === input.appointmentId,
    );
    if (!target) {
      throw new Error('Pendência de atendimento não encontrada.');
    }

    const total = roundMoney(target.totalPrice || target.amountPending);
    const todayIso = getLocalIsoDate(new Date());
    const targetClientType = target.isPreRegistered
      ? 'pre_registered'
      : 'registered';
    const targetPhone = target.clientPhone || null;

    if (input.finalStatus !== 'completed') {
      previewPendenciesStore = store.filter((p) => p.id !== target.id);
      invalidateAllRelatedCaches();
      emitPendenciesUpdated();
      return {
        ok: true,
        appointmentId: input.appointmentId,
        status: input.finalStatus,
        paymentStatus: 'not_applicable',
        paymentId: null,
        receipt: null,
        clientType: targetClientType,
        contactChannel: target.contactChannel,
        clientName: target.clientName,
        clientPhone: targetPhone,
        serviceName: target.serviceName,
        serviceCategory: target.serviceCategory || null,
        appointmentDate: target.scheduledDate,
        startTime: target.startTime,
        amountPaid: 0,
        amountPending: 0,
        dueDate: null,
        studioWhatsapp: '5569993626777',
      };
    }

    if (input.paymentMode === 'pay_later') {
      const dueDate = input.dueDate ?? todayIso;
      const newPayId = `preview-pay-deferred-${Date.now()}`;
      const newPendency: AdminPendencyRecord = {
        ...target,
        id: `preview-pend-def-${Date.now()}`,
        pendencyType: 'deferred_payment_due',
        status: 'open',
        paymentId: newPayId,
        notes: input.notes?.trim() || `Pagamento combinado para ${dueDate}.`,
        amountPending: total,
        amountPaid: 0,
        dueDate,
        snoozedUntil: null,
      };
      previewPendenciesStore = [
        newPendency,
        ...store.filter((p) => p.id !== target.id),
      ];
      invalidateAllRelatedCaches();
      emitPendenciesUpdated();
      return {
        ok: true,
        appointmentId: input.appointmentId,
        status: 'completed',
        paymentStatus: 'deferred',
        paymentId: newPayId,
        receipt: null,
        clientType: targetClientType,
        contactChannel: target.contactChannel,
        clientName: target.clientName,
        clientPhone: targetPhone,
        serviceName: target.serviceName,
        serviceCategory: target.serviceCategory || null,
        appointmentDate: target.scheduledDate,
        startTime: target.startTime,
        amountPaid: 0,
        amountPending: total,
        dueDate,
        studioWhatsapp: '5569993626777',
      };
    }

    const method: PaymentMethod = input.paymentMethod ?? 'pix';
    const paymentType = input.paymentType === 'partial' ? 'partial' : 'full';
    const paid =
      paymentType === 'partial'
        ? roundMoney(Math.max(0.01, Math.min(total - 0.01, input.amountPaid ?? total / 2)))
        : total;
    const remaining = roundMoney(Math.max(0, total - paid));
    const payId = `preview-pay-${Date.now()}`;
    const remainingList = store.filter((p) => p.id !== target.id);

    if (remaining > 0 && input.dueDate) {
      remainingList.unshift({
        ...target,
        id: `preview-pend-part-${Date.now()}`,
        pendencyType: 'partial_payment_due',
        status: 'open',
        paymentId: payId,
        notes:
          input.notes?.trim() || `Saldo restante combinado para ${input.dueDate}.`,
        amountPending: remaining,
        amountPaid: paid,
        dueDate: input.dueDate,
        snoozedUntil: null,
      });
    }
    previewPendenciesStore = remainingList;
    invalidateAllRelatedCaches();
    emitPendenciesUpdated();

    const receipt = buildReceiptFromOutcome(null, {
      paymentId: payId,
      appointmentId: input.appointmentId,
      clientName: target.clientName,
      clientPhone: targetPhone,
      contactChannel: target.contactChannel,
      serviceName: target.serviceName,
      appointmentDate: target.scheduledDate,
      startTime: target.startTime,
      paymentMethod: method,
      paymentType,
      amountPaid: paid,
      amountPending: remaining,
      notes: input.notes?.trim() ?? '',
    });

    return {
      ok: true,
      appointmentId: input.appointmentId,
      status: 'completed',
      paymentStatus: remaining > 0 ? 'partial' : 'paid',
      paymentId: payId,
      receipt,
      clientType: targetClientType,
      contactChannel: target.contactChannel,
      clientName: target.clientName,
      clientPhone: targetPhone,
      serviceName: target.serviceName,
      serviceCategory: target.serviceCategory || null,
      appointmentDate: target.scheduledDate,
      startTime: target.startTime,
      amountPaid: paid,
      amountPending: remaining,
      dueDate: remaining > 0 ? (input.dueDate ?? null) : null,
      studioWhatsapp: '5569993626777',
    };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      try {
        const d = await safeSupabaseRpc<Record<string, unknown>>(
          'admin_resolve_service_pendency',
          normalizeSupabasePayload({
            p_appointment_id: input.appointmentId,
            p_final_status: input.finalStatus,
            p_payment_mode: input.paymentMode ?? 'pay_now',
            p_payment_method: input.paymentMethod ?? null,
            p_payment_type: input.paymentType ?? 'full',
            p_amount_paid: input.amountPaid ?? null,
            p_due_date: input.dueDate ?? null,
            p_notes: input.notes ?? null,
          }),
          { requireSession: true, emitSessionExpiredOnFail: false },
        );

        if (d && typeof d === 'object') {
          const amountPendingAfter = roundMoney(Number(d.amount_pending ?? 0));
          const amountPaidAfter = roundMoney(Number(d.amount_paid ?? 0));
          await reconcileResolvedPendenciesInDb({
            pendencyId: input.pendencyId,
            appointmentId: input.appointmentId,
            settlePastPendencies: true,
            settlePaymentPendencies:
              input.finalStatus !== 'completed' ||
              (input.paymentMode !== 'pay_later' && amountPendingAfter === 0),
            amountPaidNow:
              input.finalStatus === 'completed' && input.paymentMode !== 'pay_later'
                ? amountPaidAfter
                : 0,
            excludePaymentId: typeof d.payment_id === 'string' ? d.payment_id : null,
          });
          invalidateAllRelatedCaches();
          triggerFinancialRefresh();
          emitPendenciesUpdated();
          const paymentId =
            typeof d.payment_id === 'string' ? d.payment_id : null;
          const amountPaid = roundMoney(Number(d.amount_paid ?? 0));
          const amountPending = roundMoney(Number(d.amount_pending ?? 0));
          const contactChannel: PreRegistrationContactChannel =
            d.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';
          const receipt =
            input.finalStatus === 'completed' &&
            input.paymentMode !== 'pay_later' &&
            paymentId
              ? buildReceiptFromOutcome(d.receipt, {
                  paymentId,
                  appointmentId: input.appointmentId,
                  clientName: String(d.client_name ?? 'Cliente'),
                  clientPhone:
                    typeof d.client_phone === 'string' ? d.client_phone : null,
                  contactChannel,
                  serviceName: String(d.service_name ?? 'Atendimento'),
                  appointmentDate:
                    typeof d.appointment_date === 'string'
                      ? d.appointment_date
                      : null,
                  startTime:
                    typeof d.start_time === 'string'
                      ? d.start_time.slice(0, 5)
                      : null,
                  paymentMethod: input.paymentMethod ?? 'pix',
                  paymentType: input.paymentType ?? 'full',
                  amountPaid,
                  amountPending,
                  notes: input.notes?.trim() ?? '',
                })
              : null;

          triggerBotWorker(sessionToken ?? null, 15);
          return {
            ok: true,
            appointmentId: String(d.appointment_id ?? input.appointmentId),
            status: input.finalStatus,
            paymentStatus: String(d.payment_status ?? 'unpaid'),
            paymentId,
            receipt,
            clientType:
              d.client_type === 'pre_registered'
                ? 'pre_registered'
                : 'registered',
            contactChannel,
            clientName: String(d.client_name ?? 'Cliente'),
            clientPhone:
              typeof d.client_phone === 'string' ? d.client_phone : null,
            serviceName: String(d.service_name ?? 'Atendimento'),
            serviceCategory:
              typeof d.service_category === 'string' ? d.service_category : null,
            appointmentDate:
              typeof d.appointment_date === 'string' ? d.appointment_date : null,
            startTime:
              typeof d.start_time === 'string' ? d.start_time.slice(0, 5) : null,
            amountPaid,
            amountPending,
            dueDate: typeof d.due_date === 'string' ? d.due_date : null,
            studioWhatsapp:
              typeof d.studio_whatsapp === 'string' ? d.studio_whatsapp : null,
          };
        }
      } catch (err) {
        if (err instanceof SafeSupabaseCallError) {
          if (err.sessionExpired) throw err;
          if (
            err.code &&
            err.code !== '42883' &&
            err.code !== 'PGRST202' &&
            err.code !== '42501' &&
            err.code !== 'forbidden' &&
            err.code !== 'unauthorized'
          ) {
            throw err;
          }
        }
      }
    }
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizeSupabasePayload({
        action: 'resolve-service-pendency',
        appointmentId: input.appointmentId,
        finalStatus: input.finalStatus,
        paymentMode: input.paymentMode ?? 'pay_now',
        paymentMethod: input.paymentMethod ?? null,
        paymentType: input.paymentType ?? 'full',
        amountPaid: input.amountPaid,
        dueDate: input.dueDate ?? null,
        notes: input.notes ?? null,
      }),
    ),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<
    Partial<ResolveServicePendencyResult> & { error?: unknown }
  >(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível encerrar a pendência.'),
    );
  }

  invalidateAllRelatedCaches();
  emitPendenciesUpdated();

  const receipt =
    input.finalStatus === 'completed' &&
    input.paymentMode !== 'pay_later' &&
    data.paymentId
      ? buildReceiptFromOutcome(data.receipt, {
          paymentId: data.paymentId,
          appointmentId: input.appointmentId,
          clientName: data.clientName ?? 'Cliente',
          clientPhone: data.clientPhone ?? null,
          contactChannel: data.contactChannel ?? 'whatsapp',
          serviceName: data.serviceName ?? 'Atendimento',
          appointmentDate: data.appointmentDate ?? null,
          startTime: data.startTime ?? null,
          paymentMethod: input.paymentMethod ?? 'pix',
          paymentType: input.paymentType ?? 'full',
          amountPaid: Number(data.amountPaid ?? 0),
          amountPending: Number(data.amountPending ?? 0),
          notes: input.notes?.trim() ?? '',
        })
      : null;

  return {
    ok: true,
    appointmentId: data.appointmentId ?? input.appointmentId,
    status: data.status ?? input.finalStatus,
    paymentStatus: data.paymentStatus ?? 'unpaid',
    paymentId: data.paymentId ?? null,
    receipt,
    clientType: data.clientType ?? 'registered',
    contactChannel: data.contactChannel ?? 'whatsapp',
    clientName: data.clientName ?? 'Cliente',
    clientPhone: data.clientPhone ?? null,
    serviceName: data.serviceName ?? 'Atendimento',
    serviceCategory: data.serviceCategory ?? null,
    appointmentDate: data.appointmentDate ?? null,
    startTime: data.startTime ?? null,
    amountPaid: Number(data.amountPaid ?? 0),
    amountPending: Number(data.amountPending ?? 0),
    dueDate: data.dueDate ?? null,
    studioWhatsapp: data.studioWhatsapp ?? null,
  };
}

export async function settleDeferredPayment(
  input: SettleDeferredPaymentInput,
  sessionToken?: string | null,
): Promise<SettleDeferredPaymentResult> {
  if (isPreviewMode(sessionToken)) {
    const store = ensurePreviewPendencies();
    const target = store.find(
      (p) => p.id === input.pendencyId || p.paymentId === input.paymentId,
    );
    if (!target) {
      throw new Error('Pagamento pendente não encontrado.');
    }

    const todayIso = getLocalIsoDate(new Date());
    const targetClientType = target.isPreRegistered
      ? 'pre_registered'
      : 'registered';
    const targetPhone = target.clientPhone || null;

    if (input.action === 'reschedule_date') {
      const nextDue = input.newDueDate ?? todayIso;
      previewPendenciesStore = store.map((p) =>
        p.id === target.id
          ? {
              ...p,
              status: 'open',
              dueDate: nextDue,
              snoozedUntil: null,
              notes: input.notes?.trim() || p.notes,
            }
          : p,
      );
      invalidateAllRelatedCaches();
      emitPendenciesUpdated();
      return {
        ok: true,
        action: 'reschedule_date',
        paymentId: input.paymentId,
        appointmentId: target.appointmentId,
        status: 'pending',
        paymentType: 'deferred',
        method: null,
        amountPaid: target.amountPaid,
        amountPending: target.amountPending,
        dueDate: nextDue,
        paidAt: null,
        receipt: null,
        clientType: targetClientType,
        contactChannel: target.contactChannel,
        clientName: target.clientName,
        clientPhone: targetPhone,
        serviceName: target.serviceName,
        serviceCategory: target.serviceCategory || null,
        appointmentDate: target.scheduledDate,
        startTime: target.startTime,
        studioWhatsapp: '5569993626777',
      };
    }

    const method: PaymentMethod = input.paymentMethod ?? 'pix';
    const paidNow = roundMoney(
      Math.max(
        0.01,
        Math.min(target.amountPending, input.amountPaid ?? target.amountPending),
      ),
    );
    const remaining = roundMoney(Math.max(0, target.amountPending - paidNow));
    const totalPaidNow = roundMoney(target.amountPaid + paidNow);
    const nowIso = new Date().toISOString();

    if (remaining === 0) {
      previewPendenciesStore = store.filter((p) => p.id !== target.id);
    } else {
      const nextDue = input.newDueDate ?? target.dueDate ?? todayIso;
      previewPendenciesStore = store.map((p) =>
        p.id === target.id
          ? {
              ...p,
              pendencyType: 'partial_payment_due',
              status: 'open',
              amountPending: remaining,
              amountPaid: totalPaidNow,
              dueDate: nextDue,
              snoozedUntil: null,
            }
          : p,
      );
    }

    invalidateAllRelatedCaches();
    emitPendenciesUpdated();

    const receipt = buildReceiptFromOutcome(null, {
      paymentId: input.paymentId,
      appointmentId: target.appointmentId,
      clientName: target.clientName,
      clientPhone: targetPhone,
      contactChannel: target.contactChannel,
      serviceName: target.serviceName,
      appointmentDate: target.scheduledDate,
      startTime: target.startTime,
      paymentMethod: method,
      paymentType: remaining > 0 ? 'partial' : 'full',
      amountPaid: totalPaidNow,
      amountPending: remaining,
      notes: input.notes?.trim() ?? '',
    });

    return {
      ok: true,
      action: 'pay',
      paymentId: input.paymentId,
      appointmentId: target.appointmentId,
      status: remaining > 0 ? 'pending' : 'paid',
      paymentType: remaining > 0 ? 'partial' : 'full',
      method,
      amountPaid: totalPaidNow,
      amountPending: remaining,
      dueDate: remaining > 0 ? (input.newDueDate ?? target.dueDate) : null,
      paidAt: nowIso,
      receipt,
      clientType: targetClientType,
      contactChannel: target.contactChannel,
      clientName: target.clientName,
      clientPhone: targetPhone,
      serviceName: target.serviceName,
      serviceCategory: target.serviceCategory || null,
      appointmentDate: target.scheduledDate,
      startTime: target.startTime,
      studioWhatsapp: '5569993626777',
    };
  }

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (client) {
    const { data: sess } = await client.auth.getSession();
    if (sess.session?.access_token) {
      try {
        const d = await safeSupabaseRpc<Record<string, unknown>>(
          'admin_settle_deferred_payment',
          normalizeSupabasePayload({
            p_payment_id: input.paymentId,
            p_action: input.action,
            p_payment_method: input.paymentMethod ?? null,
            p_amount_paid: input.amountPaid ?? null,
            p_new_due_date: input.newDueDate ?? null,
            p_notes: input.notes ?? null,
          }),
          { requireSession: true, emitSessionExpiredOnFail: false },
        );

        if (d && typeof d === 'object') {
          const amountPendingAfter = roundMoney(Number(d.amount_pending ?? 0));
          const dueDateAfter = typeof d.due_date === 'string' ? d.due_date.slice(0, 10) : null;
          const todayIsoNow = getLocalIsoDate(new Date());
          const shouldClosePaymentPendency =
            (input.action === 'pay' && amountPendingAfter === 0) ||
            (Boolean(dueDateAfter) && dueDateAfter! > todayIsoNow);

          if (shouldClosePaymentPendency) {
            await reconcileResolvedPendenciesInDb({
              pendencyId: input.pendencyId,
              paymentId: input.paymentId,
              appointmentId:
                typeof d.appointment_id === 'string' ? d.appointment_id : null,
              settlePastPendencies: input.action === 'pay',
              settlePaymentPendencies: true,
            });
          }

          invalidateAllRelatedCaches();
          triggerFinancialRefresh();
          emitPendenciesUpdated();
          const amountPaid = roundMoney(Number(d.amount_paid ?? 0));
          const amountPending = roundMoney(Number(d.amount_pending ?? 0));
          const contactChannel: PreRegistrationContactChannel =
            d.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';
          const receipt =
            input.action === 'pay'
              ? buildReceiptFromOutcome(d.receipt, {
                  paymentId: input.paymentId,
                  appointmentId:
                    typeof d.appointment_id === 'string'
                      ? d.appointment_id
                      : null,
                  clientName: String(d.client_name ?? 'Cliente'),
                  clientPhone:
                    typeof d.client_phone === 'string' ? d.client_phone : null,
                  contactChannel,
                  serviceName: String(d.service_name ?? 'Atendimento'),
                  appointmentDate:
                    typeof d.appointment_date === 'string'
                      ? d.appointment_date
                      : null,
                  startTime:
                    typeof d.start_time === 'string'
                      ? d.start_time.slice(0, 5)
                      : null,
                  paymentMethod: input.paymentMethod ?? 'pix',
                  paymentType: amountPending > 0 ? 'partial' : 'full',
                  amountPaid,
                  amountPending,
                  notes: input.notes?.trim() ?? '',
                })
              : null;

          return {
            ok: true,
            action: input.action,
            paymentId: String(d.payment_id ?? input.paymentId),
            appointmentId:
              typeof d.appointment_id === 'string' ? d.appointment_id : null,
            status: amountPending > 0 ? 'pending' : 'paid',
            paymentType: String(d.payment_type ?? 'full'),
            method: (d.method as PaymentMethod | null) ?? input.paymentMethod ?? null,
            amountPaid,
            amountPending,
            dueDate: typeof d.due_date === 'string' ? d.due_date : null,
            paidAt: typeof d.paid_at === 'string' ? d.paid_at : null,
            receipt,
            clientType:
              d.client_type === 'pre_registered'
                ? 'pre_registered'
                : 'registered',
            contactChannel,
            clientName: String(d.client_name ?? 'Cliente'),
            clientPhone:
              typeof d.client_phone === 'string' ? d.client_phone : null,
            serviceName: String(d.service_name ?? 'Atendimento'),
            serviceCategory:
              typeof d.service_category === 'string' ? d.service_category : null,
            appointmentDate:
              typeof d.appointment_date === 'string' ? d.appointment_date : null,
            startTime:
              typeof d.start_time === 'string' ? d.start_time.slice(0, 5) : null,
            studioWhatsapp:
              typeof d.studio_whatsapp === 'string' ? d.studio_whatsapp : null,
          };
        }
      } catch (err) {
        if (err instanceof SafeSupabaseCallError) {
          if (err.sessionExpired) throw err;
          if (
            err.code &&
            err.code !== '42883' &&
            err.code !== 'PGRST202' &&
            err.code !== '42501' &&
            err.code !== 'forbidden' &&
            err.code !== 'unauthorized'
          ) {
            throw err;
          }
        }
      }
    }
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizeSupabasePayload({
        action: 'settle-deferred-payment',
        paymentId: input.paymentId,
        settleAction: input.action,
        paymentMethod: input.paymentMethod ?? null,
        amountPaid: input.amountPaid,
        newDueDate: input.newDueDate ?? null,
        notes: input.notes ?? null,
      }),
    ),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<
    Partial<SettleDeferredPaymentResult> & { error?: unknown }
  >(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível atualizar o pagamento pendente.',
      ),
    );
  }

  invalidateAllRelatedCaches();
  emitPendenciesUpdated();
  triggerBotWorker(sessionToken ?? null, 15);

  const receipt =
    input.action === 'pay'
      ? buildReceiptFromOutcome(data.receipt, {
          paymentId: input.paymentId,
          appointmentId: data.appointmentId ?? null,
          clientName: data.clientName ?? 'Cliente',
          clientPhone: data.clientPhone ?? null,
          contactChannel: data.contactChannel ?? 'whatsapp',
          serviceName: data.serviceName ?? 'Atendimento',
          appointmentDate: data.appointmentDate ?? null,
          startTime: data.startTime ?? null,
          paymentMethod: input.paymentMethod ?? 'pix',
          paymentType: Number(data.amountPending ?? 0) > 0 ? 'partial' : 'full',
          amountPaid: Number(data.amountPaid ?? 0),
          amountPending: Number(data.amountPending ?? 0),
          notes: input.notes?.trim() ?? '',
        })
      : null;

  return {
    ok: true,
    action: input.action,
    paymentId: data.paymentId ?? input.paymentId,
    appointmentId: data.appointmentId ?? null,
    status: data.status ?? (Number(data.amountPending ?? 0) > 0 ? 'pending' : 'paid'),
    paymentType: data.paymentType ?? 'full',
    method: data.method ?? input.paymentMethod ?? null,
    amountPaid: Number(data.amountPaid ?? 0),
    amountPending: Number(data.amountPending ?? 0),
    dueDate: data.dueDate ?? null,
    paidAt: data.paidAt ?? null,
    receipt,
    clientType: data.clientType ?? 'registered',
    contactChannel: data.contactChannel ?? 'whatsapp',
    clientName: data.clientName ?? 'Cliente',
    clientPhone: data.clientPhone ?? null,
    serviceName: data.serviceName ?? 'Atendimento',
    serviceCategory: data.serviceCategory ?? null,
    appointmentDate: data.appointmentDate ?? null,
    startTime: data.startTime ?? null,
    studioWhatsapp: data.studioWhatsapp ?? null,
  };
}
