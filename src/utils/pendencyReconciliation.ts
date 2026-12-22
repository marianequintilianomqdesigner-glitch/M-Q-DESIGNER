import type { AdminPendencyType } from './adminPendencies.ts';

export const PAST_APPOINTMENT_PENDENCY_TYPES: readonly AdminPendencyType[] = [
  'unresolved_past_appointment',
  'service_closure',
] as const;

export const PAYMENT_PENDENCY_TYPES: readonly AdminPendencyType[] = [
  'overdue_deferred_payment',
  'deferred_payment_due',
  'partial_payment_due',
] as const;

export const OPEN_OR_SNOOZED_STATUSES = ['open', 'snoozed'] as const;

const PAST_TYPE_SET = new Set<string>(PAST_APPOINTMENT_PENDENCY_TYPES);
const PAYMENT_TYPE_SET = new Set<string>(PAYMENT_PENDENCY_TYPES);

export interface PendencyRowSnapshot {
  readonly id: string;
  readonly pendency_type: string;
  readonly status: string;
  readonly appointment_id?: string | null;
  readonly payment_id?: string | null;
  readonly renewal_request_id?: string | null;
  readonly due_date?: string | null;
}

export interface AppointmentStateSnapshot {
  readonly id: string;
  readonly status: string;
  readonly scheduled_date?: string | null;
  readonly start_time?: string | null;
  readonly end_time?: string | null;
  readonly payment_status?: string | null;
  readonly attendance_status?: string | null;
  readonly deleted_at?: string | null;
}

export interface PaymentStateSnapshot {
  readonly id: string;
  readonly appointment_id?: string | null;
  readonly status: string;
  readonly amount_paid: number;
  readonly amount_pending: number;
  readonly due_date?: string | null;
}

export interface RenewalRequestStateSnapshot {
  readonly id: string;
  readonly status: string;
}

function roundMoney(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function isPastAppointmentPendencyType(type: string): boolean {
  return PAST_TYPE_SET.has(type);
}

export function isPaymentPendencyType(type: string): boolean {
  return PAYMENT_TYPE_SET.has(type);
}

/**
 * Deduplica pendências abertas/adiadas que representam a mesma entidade usando
 * tipos legados e modernos (ex: `service_closure` vs `unresolved_past_appointment`,
 * ou `deferred_payment_due` vs `overdue_deferred_payment`).
 * Retorna os IDs redundantes que podem ser encerrados/ocultados com segurança.
 */
export function findDuplicatePendencyIds(
  rows: readonly PendencyRowSnapshot[],
): string[] {
  const canonicalRank = (type: string): number => {
    if (type === 'unresolved_past_appointment' || type === 'overdue_deferred_payment') {
      return 2;
    }
    if (type === 'service_closure' || type === 'deferred_payment_due' || type === 'partial_payment_due') {
      return 1;
    }
    return 0;
  };

  const keptByKey = new Map<string, { id: string; rank: number }>();
  const duplicateIds: string[] = [];

  for (const row of rows) {
    if (row.status !== 'open' && row.status !== 'snoozed') continue;
    let key: string | null = null;
    if (isPastAppointmentPendencyType(row.pendency_type) && row.appointment_id) {
      key = `past:${row.appointment_id}`;
    } else if (isPaymentPendencyType(row.pendency_type)) {
      if (row.payment_id) {
        key = `pay:${row.payment_id}`;
      } else if (row.appointment_id) {
        key = `pay-apt:${row.appointment_id}`;
      }
    } else if (row.pendency_type === 'late_renewal_request' && row.renewal_request_id) {
      key = `renewal:${row.renewal_request_id}`;
    } else if (row.pendency_type === 'client_reschedule_request' && row.appointment_id) {
      key = `resched-req:${row.appointment_id}`;
    }

    if (!key) continue;
    const rank = canonicalRank(row.pendency_type);
    const existing = keptByKey.get(key);
    if (!existing) {
      keptByKey.set(key, { id: row.id, rank });
    } else if (rank > existing.rank) {
      duplicateIds.push(existing.id);
      keptByKey.set(key, { id: row.id, rank });
    } else {
      duplicateIds.push(row.id);
    }
  }

  return duplicateIds;
}

/**
 * Identifica todas as pendências (`open` ou `snoozed`, tanto tipos legados quanto modernos)
 * que já estão resolvidas pelo estado real do agendamento, pagamento ou renovação no banco.
 */
export function computeStalePendencyIds(params: {
  readonly pendencies: readonly PendencyRowSnapshot[];
  readonly appointmentsById: ReadonlyMap<string, AppointmentStateSnapshot>;
  readonly paymentsById: ReadonlyMap<string, PaymentStateSnapshot>;
  readonly pendingPaymentsByAppointmentId?: ReadonlyMap<string, readonly PaymentStateSnapshot[]>;
  readonly renewalsById?: ReadonlyMap<string, RenewalRequestStateSnapshot>;
  readonly todayIso: string;
  readonly nowTimeHHMM?: string;
}): string[] {
  const {
    pendencies,
    appointmentsById,
    paymentsById,
    pendingPaymentsByAppointmentId,
    renewalsById,
    todayIso,
    nowTimeHHMM = '23:59',
  } = params;

  const stale = new Set<string>();

  for (const row of pendencies) {
    if (row.status !== 'open' && row.status !== 'snoozed') {
      continue;
    }

    // 1. Atendimento passado sem baixa (`unresolved_past_appointment` / `service_closure`)
    if (isPastAppointmentPendencyType(row.pendency_type)) {
      const aptId = row.appointment_id ?? null;
      if (!aptId) {
        stale.add(row.id);
        continue;
      }
      const apt = appointmentsById.get(aptId);
      if (!apt || apt.deleted_at) {
        stale.add(row.id);
        continue;
      }
      const aptDate = (apt.scheduled_date ?? '').slice(0, 10);
      // Agendamento suspenso apos o termino e acionavel ate ser concluido,
      // cancelado, reagendado para o futuro ou excluido. Nunca marcar como
      // obsoleto so pelo status: isso resolvia a pendencia recem-criada e
      // alimentava um loop de criar/resolver a cada sincronizacao.
      if (apt.status === 'suspended') {
        if (aptDate && aptDate > todayIso) {
          stale.add(row.id);
        }
        continue;
      }
      const isActionableStatus =
        apt.status === 'pending' ||
        apt.status === 'confirmed' ||
        apt.status === 'in_progress';
      if (!isActionableStatus) {
        stale.add(row.id);
        continue;
      }
      if (aptDate && aptDate > todayIso) {
        stale.add(row.id);
        continue;
      }
      if (aptDate === todayIso) {
        const endHHMM = (apt.end_time || apt.start_time || '23:59').slice(0, 5);
        if (endHHMM > nowTimeHHMM) {
          stale.add(row.id);
          continue;
        }
      }
      continue;
    }

    // 2. Pagamento pendente / em outra data (`overdue_deferred_payment` / `deferred_payment_due` / `partial_payment_due`)
    if (isPaymentPendencyType(row.pendency_type)) {
      const payId = row.payment_id ?? null;
      const aptId = row.appointment_id ?? null;
      const apt = aptId ? appointmentsById.get(aptId) : undefined;

      // Se o agendamento foi cancelado, falta ou excluído, encerra a pendência financeira
      if (
        apt &&
        (apt.deleted_at ||
          apt.status === 'no_show' ||
          apt.status === 'cancelled_by_admin' ||
          apt.status === 'cancelled_by_client' ||
          apt.status === 'cancelled')
      ) {
        stale.add(row.id);
        continue;
      }

      if (payId) {
        const pay = paymentsById.get(payId);
        if (!pay) {
          // Pagamento excluído ou já não consta entre os pendentes
          stale.add(row.id);
          continue;
        }
        const pendingVal = roundMoney(pay.amount_pending);
        const payDue = (pay.due_date ?? '').slice(0, 10);
        if (pay.status !== 'pending' || pendingVal <= 0) {
          stale.add(row.id);
          continue;
        }
        if (payDue && payDue > todayIso) {
          stale.add(row.id);
          continue;
        }
        // Se o atendimento já está marcado como pago e não há mais saldo pendente aberto
        if (apt?.payment_status === 'paid' && pendingVal <= 0) {
          stale.add(row.id);
          continue;
        }
      } else if (aptId) {
        if (!apt || apt.payment_status === 'paid') {
          stale.add(row.id);
          continue;
        }
        if (pendingPaymentsByAppointmentId) {
          const aptPendingList = pendingPaymentsByAppointmentId.get(aptId) ?? [];
          const hasDuePending = aptPendingList.some(
            (p) =>
              p.status === 'pending' &&
              roundMoney(p.amount_pending) > 0 &&
              (!(p.due_date ?? '').trim() || (p.due_date ?? '').slice(0, 10) <= todayIso),
          );
          if (!hasDuePending) {
            stale.add(row.id);
            continue;
          }
        }
      }
      continue;
    }

    // 3. Renovação por atraso (`late_renewal_request`)
    if (row.pendency_type === 'late_renewal_request') {
      if (renewalsById) {
        const reqId = row.renewal_request_id ?? null;
        const req = reqId ? renewalsById.get(reqId) : undefined;
        if (!req || req.status !== 'pending') {
          stale.add(row.id);
        }
      }
      continue;
    }

    // 4. Pedido de reagendamento pela cliente (`client_reschedule_request`)
    if (row.pendency_type === 'client_reschedule_request') {
      const aptId = row.appointment_id ?? null;
      const apt = aptId ? appointmentsById.get(aptId) : undefined;
      if (
        !apt ||
        apt.deleted_at ||
        apt.status !== 'confirmed' ||
        apt.attendance_status !== 'reschedule_requested'
      ) {
        stale.add(row.id);
      }
      continue;
    }
  }

  for (const dupId of findDuplicatePendencyIds(
    pendencies.filter((p) => !stale.has(p.id)),
  )) {
    stale.add(dupId);
  }

  return Array.from(stale);
}

export interface PendingPaymentSettlementPatch {
  readonly id: string;
  readonly status: 'paid' | 'pending';
  readonly payment_type: 'full' | 'partial';
  readonly amount_pending: number;
  readonly due_date: string | null;
}

/**
 * Quando um novo pagamento é lançado no Caixa (ou via Conclusão Rígida) para um
 * agendamento que já tinha registros anteriores com `status = 'pending'` e
 * `amount_pending > 0`, calcula como abater/quitar esses registros pendentes antigos
 * para que não fiquem gerando pendências fantasma para sempre.
 */
export function computeSettlementForExistingPendingPayments(params: {
  readonly existingPendingPayments: readonly PaymentStateSnapshot[];
  readonly newAmountPaid: number;
  readonly newPaymentIsFullSettlement: boolean;
  readonly excludePaymentId?: string | null;
}): PendingPaymentSettlementPatch[] {
  const {
    existingPendingPayments,
    newAmountPaid,
    newPaymentIsFullSettlement,
    excludePaymentId = null,
  } = params;

  const candidates = existingPendingPayments.filter(
    (p) =>
      p.id !== excludePaymentId &&
      p.status === 'pending' &&
      roundMoney(p.amount_pending) > 0,
  );

  if (candidates.length === 0) {
    return [];
  }

  let remainingCredit = roundMoney(Math.max(0, newAmountPaid));
  if (!newPaymentIsFullSettlement && remainingCredit <= 0) {
    return [];
  }

  const patches: PendingPaymentSettlementPatch[] = [];

  for (const pay of candidates) {
    const currentPending = roundMoney(pay.amount_pending);
    if (newPaymentIsFullSettlement || remainingCredit >= currentPending) {
      remainingCredit = roundMoney(Math.max(0, remainingCredit - currentPending));
      patches.push({
        id: pay.id,
        status: 'paid',
        payment_type: 'full',
        amount_pending: 0,
        due_date: null,
      });
    } else if (remainingCredit > 0) {
      const nextPending = roundMoney(Math.max(0, currentPending - remainingCredit));
      remainingCredit = 0;
      patches.push({
        id: pay.id,
        status: nextPending > 0 ? 'pending' : 'paid',
        payment_type: nextPending > 0 ? 'partial' : 'full',
        amount_pending: nextPending,
        due_date: nextPending > 0 ? (pay.due_date ?? null) : null,
      });
    }
  }

  return patches;
}
