import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { triggerFinancialRefresh } from '../hooks/useFinancialSync';
import type { CompletionPaymentMethod } from '../types/database';
import { parseStrictCompletionError } from '../utils/appointmentCompletion';
import { APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS } from '../utils/appointmentArchiveRules';
import { invalidateSmartCache } from '../store/smartDataCache';
import { invalidateQueryCache } from '../utils/queryCache';
import {
  applyPreviewStrictCompletion,
  revertPreviewStrictCompletion,
} from './appointmentsService';
import { recordPreviewCompletedAppointmentArchive } from './archivesService';
import { triggerBotWorker } from './gmailPushBotService';
import {
  emitPendenciesUpdated,
  markPreviewPendencyResolvedByAppointment,
  reconcileResolvedPendenciesInDb,
} from './pendenciesService';

export interface CompleteAppointmentStrictInput {
  readonly appointmentId: string;
  readonly paymentMethod: CompletionPaymentMethod;
  readonly amountPaid: number | null;
  readonly actualCompletionDate: string | null;
  readonly confirmEarlyCompletion: boolean;
  readonly paymentDueDate: string | null;
  readonly notes: string | null;
  readonly sessionToken?: string | null;
  readonly previewMeta?: {
    readonly clientName: string;
    readonly serviceName: string;
    readonly scheduledDate: string;
    readonly startTime: string;
    readonly bookingCode: string | null;
    readonly totalPrice: number;
  };
}

export interface CompleteAppointmentStrictResult {
  readonly completed: boolean;
  readonly appointmentId: string;
  readonly paymentId: string | null;
  readonly actualCompletionDate: string;
  readonly completedEarly: boolean;
  readonly completionPaymentMethod: CompletionPaymentMethod;
  readonly paymentStatus: string;
  readonly paymentType: string;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly receipt: Record<string, unknown> | null;
}

export interface RevertAppointmentCompletionInput {
  readonly appointmentId: string;
  readonly reason: string;
  readonly sessionToken?: string | null;
}

export interface RevertAppointmentCompletionResult {
  readonly reverted: boolean;
  readonly appointmentId: string;
  readonly newStatus: 'confirmed';
  readonly reason: string;
  readonly removed: {
    readonly payments: number;
    readonly cashTransactions: number;
    readonly paymentReceipts: number;
    readonly maintenanceReminders: number;
    readonly adminPendencies: number;
  };
}

function invalidateAllAppointmentAndFinanceCaches(): void {
  invalidateQueryCache('appointments:');
  invalidateQueryCache('slots:');
  invalidateQueryCache('finance:');
  invalidateQueryCache('reports:');
  invalidateQueryCache('pendencies:');
  invalidateQueryCache('archives:');
  invalidateSmartCache(APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS, {
    backgroundRefresh: true,
  });
  triggerFinancialRefresh();
  emitPendenciesUpdated();
}

export async function completeAppointmentStrict(
  input: CompleteAppointmentStrictInput,
): Promise<CompleteAppointmentStrictResult> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  const isDevPreview = Boolean(import.meta.env.DEV) && !client && !input.sessionToken;

  if (isDevPreview) {
    const todayIso = input.actualCompletionDate || new Date().toISOString().slice(0, 10);
    const total = input.previewMeta?.totalPrice ?? input.amountPaid ?? 0;
    const paid =
      input.paymentMethod === 'deferred'
        ? 0
        : Math.max(0, Number(input.amountPaid ?? total));
    const pending =
      input.paymentMethod === 'deferred'
        ? total
        : Math.max(0, Number((total - paid).toFixed(2)));
    const paymentId = `preview-pay-${Date.now()}`;

    applyPreviewStrictCompletion({
      appointmentId: input.appointmentId,
      paymentMethod: input.paymentMethod,
      actualCompletionDate: todayIso,
      completedEarly: input.confirmEarlyCompletion,
      earlyCompletionNote: input.notes,
      paymentStatus: pending > 0 ? (input.paymentMethod === 'deferred' ? 'deferred' : 'partial') : 'paid',
      paymentDueDate: input.paymentMethod === 'deferred' ? input.paymentDueDate : null,
      paymentPendingAmount: pending,
    });

    if (input.previewMeta) {
      recordPreviewCompletedAppointmentArchive({
        appointmentId: input.appointmentId,
        clientName: input.previewMeta.clientName,
        serviceName: input.previewMeta.serviceName,
        scheduledDate: input.previewMeta.scheduledDate,
        startTime: input.previewMeta.startTime,
        bookingCode: input.previewMeta.bookingCode,
        amountPaid: paid,
        notes: input.notes ?? '',
      });
    }

    markPreviewPendencyResolvedByAppointment(input.appointmentId, {
      resolvePastPendencies: true,
      resolvePaymentPendencies: input.paymentMethod !== 'deferred' && pending === 0,
    });
    invalidateAllAppointmentAndFinanceCaches();

    return {
      completed: true,
      appointmentId: input.appointmentId,
      paymentId: input.paymentMethod === 'deferred' ? null : paymentId,
      actualCompletionDate: todayIso,
      completedEarly: input.confirmEarlyCompletion,
      completionPaymentMethod: input.paymentMethod,
      paymentStatus:
        input.paymentMethod === 'deferred'
          ? 'deferred'
          : pending > 0
            ? 'partial'
            : 'paid',
      paymentType:
        input.paymentMethod === 'deferred'
          ? 'deferred'
          : pending > 0
            ? 'partial'
            : 'full',
      amountPaid: paid,
      amountPending: pending,
      receipt: null,
    };
  }

  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await (
    client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message?: string } | null }>
  )('admin_complete_appointment_strict', {
    p_appointment_id: input.appointmentId,
    p_payment_method: input.paymentMethod,
    p_amount_paid: input.paymentMethod === 'deferred' ? 0 : input.amountPaid,
    p_actual_completion_date: input.actualCompletionDate,
    p_confirm_early_completion: input.confirmEarlyCompletion,
    p_payment_due_date:
      input.paymentMethod === 'deferred' ? input.paymentDueDate : null,
    p_notes: input.notes?.trim() || null,
  });

  if (error) {
    throw new Error(parseStrictCompletionError(error));
  }

  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const resolvedAmountPaid = Number(row.amount_paid ?? 0);
  const resolvedAmountPending = Number(row.amount_pending ?? 0);
  const resolvedPaymentId = typeof row.payment_id === 'string' ? row.payment_id : null;

  await reconcileResolvedPendenciesInDb({
    appointmentId: input.appointmentId,
    paymentId: resolvedPaymentId,
    settlePastPendencies: true,
    settlePaymentPendencies:
      input.paymentMethod !== 'deferred' && resolvedAmountPending === 0,
    amountPaidNow: input.paymentMethod !== 'deferred' ? resolvedAmountPaid : 0,
    excludePaymentId: resolvedPaymentId,
  });

  invalidateAllAppointmentAndFinanceCaches();
  triggerBotWorker(input.sessionToken ?? null, 15);

  return {
    completed: Boolean(row.completed ?? true),
    appointmentId: String(row.appointment_id ?? input.appointmentId),
    paymentId: typeof row.payment_id === 'string' ? row.payment_id : null,
    actualCompletionDate: String(
      row.actual_completion_date ??
        input.actualCompletionDate ??
        new Date().toISOString().slice(0, 10),
    ),
    completedEarly: Boolean(row.completed_early),
    completionPaymentMethod: (row.completion_payment_method ??
      input.paymentMethod) as CompletionPaymentMethod,
    paymentStatus: String(row.payment_status ?? 'paid'),
    paymentType: String(row.payment_type ?? 'full'),
    amountPaid: Number(row.amount_paid ?? 0),
    amountPending: Number(row.amount_pending ?? 0),
    receipt:
      row.receipt && typeof row.receipt === 'object'
        ? (row.receipt as Record<string, unknown>)
        : null,
  };
}

export async function revertAccidentalCompletion(
  input: RevertAppointmentCompletionInput,
): Promise<RevertAppointmentCompletionResult> {
  const trimmedReason =
    input.reason.trim() || 'Conclusão acidental revertida pela administração';

  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  const isDevPreview = Boolean(import.meta.env.DEV) && !client && !input.sessionToken;

  if (isDevPreview) {
    revertPreviewStrictCompletion(input.appointmentId);
    invalidateAllAppointmentAndFinanceCaches();
    return {
      reverted: true,
      appointmentId: input.appointmentId,
      newStatus: 'confirmed',
      reason: trimmedReason,
      removed: {
        payments: 1,
        cashTransactions: 1,
        paymentReceipts: 1,
        maintenanceReminders: 1,
        adminPendencies: 0,
      },
    };
  }

  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await (
    client.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message?: string } | null }>
  )('admin_revert_accidental_completion', {
    p_appointment_id: input.appointmentId,
    p_reason: trimmedReason,
  });

  if (error) {
    throw new Error(parseStrictCompletionError(error));
  }

  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const removed = (
    row.removed && typeof row.removed === 'object' ? row.removed : {}
  ) as Record<string, unknown>;

  invalidateAllAppointmentAndFinanceCaches();

  return {
    reverted: Boolean(row.reverted ?? true),
    appointmentId: String(row.appointment_id ?? input.appointmentId),
    newStatus: 'confirmed',
    reason: String(row.reason ?? trimmedReason),
    removed: {
      payments: Number(removed.payments ?? 0),
      cashTransactions: Number(removed.cash_transactions ?? 0),
      paymentReceipts: Number(removed.payment_receipts ?? 0),
      maintenanceReminders: Number(removed.maintenance_reminders ?? 0),
      adminPendencies: Number(removed.admin_pendencies ?? 0),
    },
  };
}
