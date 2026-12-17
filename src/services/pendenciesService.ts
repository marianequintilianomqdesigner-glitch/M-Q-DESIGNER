import { apiFetch } from '../lib/apiFetch';
import {
  normalizeSupabasePayload,
  notifyAdminSessionExpired,
  SafeSupabaseCallError,
  safeSupabaseRpc,
} from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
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
import {
  getLocalIsoDate,
  getManausDateParts,
  type PreRegistrationContactChannel,
} from '../utils/scheduling';
import { triggerBotWorker } from './gmailPushBotService';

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

function ensurePreviewPendencies(): AdminPendencyRecord[] {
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
}

function parseRpcPendenciesSummary(
  raw: Record<string, unknown>,
  now: Date = new Date(),
): AdminPendenciesSummary {
  const rawItems = Array.isArray(raw.items)
    ? (raw.items as Record<string, unknown>[])
    : Array.isArray(raw.all_open_pendencies)
      ? (raw.all_open_pendencies as Record<string, unknown>[])
      : Array.isArray(raw.due_alerts)
        ? (raw.due_alerts as Record<string, unknown>[])
        : [];
  const upcomingRaw = Array.isArray(raw.upcoming_deferred_payments)
    ? (raw.upcoming_deferred_payments as Record<string, unknown>[])
    : [];

  const normalizedOpen = rawItems.map((row) => normalizePendencyRow(row));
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
          client_reschedule_request: Number(
            rawCounts.client_reschedule_request ?? 0,
          ),
          rescheduled_appointment_review: Number(
            rawCounts.rescheduled_appointment_review ?? 0,
          ),
        }
      : undefined;

  return summarizeAdminPendencies([...normalizedOpen, ...normalizedUpcoming], {
    nowMs: now.getTime(),
    totalOpenOverride:
      typeof raw.total_open === 'number' ? raw.total_open : undefined,
    visibleNowCountOverride:
      typeof raw.visible_now_count === 'number'
        ? raw.visible_now_count
        : undefined,
    hasSnoozedOverride:
      typeof raw.has_snoozed === 'boolean' ? raw.has_snoozed : undefined,
    shouldOpenModalOverride:
      typeof raw.should_open_modal === 'boolean'
        ? raw.should_open_modal
        : undefined,
    hasQueuedBotEvents: Boolean(raw.has_queued_bot_events),
    countsByTypeOverride,
  });
}

export async function syncAndGetAdminPendencies(
  sessionToken?: string | null,
  options: { readonly includeSnoozed?: boolean } = {},
): Promise<AdminPendenciesSummary> {
  const includeSnoozed = Boolean(options.includeSnoozed);
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    const previewList = ensurePreviewPendencies();
    return summarizeAdminPendencies(previewList, {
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
          const parsed = parseRpcPendenciesSummary(rpcData, new Date());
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
          invalidateAllRelatedCaches();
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
          invalidateAllRelatedCaches();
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
