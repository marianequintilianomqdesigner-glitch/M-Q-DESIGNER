import type {
  CashTransactionType,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../types/database.ts';
import { formatPriceBRL } from './catalog.ts';
import {
  formatDateBR,
  formatTimeShort,
  getManausDateParts,
  toStudioIsoDate,
} from './scheduling.ts';
import { formatCpf, formatPhone, stripDigits } from './validators.ts';
import { buildWhatsappUrl, normalizeWhatsappPhone } from './whatsapp.ts';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  pix: 'Pix',
  cash: 'Dinheiro',
  card: 'Cartão',
};

export function formatPaymentMethodLabel(
  method: PaymentMethod | null | undefined,
): string {
  if (!method) return 'A definir';
  return PAYMENT_METHOD_LABELS[method] ?? 'A definir';
}

export const PAYMENT_TYPE_LABELS: Record<PaymentType, string> = {
  full: 'Total',
  deposit: 'Sinal de Reserva',
  partial: 'Parcial / Restante no Local',
  deferred: 'Combinado (Outra Data)',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  paid: 'Pago',
  pending: 'Pendente',
  refunded: 'Estornado',
};

export const CASH_TYPE_LABELS: Record<CashTransactionType, string> = {
  income: 'Entrada',
  expense: 'Saída',
};

export const CASH_EXPENSE_CATEGORIES: readonly string[] = [
  'Insumos e géis',
  'Descartáveis',
  'Café e copa',
  'Manutenção',
  'Transporte',
  'Outros',
];

export const CASH_INCOME_CATEGORIES: readonly string[] = [
  'Atendimento avulso',
  'Venda de produto',
  'Reforço de caixa',
  'Outros',
];

export interface DashboardMetricsSummary {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly totalRevenue: number;
  readonly completedAppointments: number;
  readonly paymentsCount: number;
  readonly totalPending: number;
  readonly cashIncome: number;
  readonly cashExpense: number;
  readonly cashBalance: number;
}

export interface ClientNoteRecord {
  readonly id: string;
  readonly clientId: string;
  readonly authorId: string | null;
  readonly authorName?: string;
  readonly noteText: string;
  readonly isPinned: boolean;
  readonly createdAt: string;
}

export interface PaymentRecord {
  readonly id: string;
  readonly appointmentId: string | null;
  readonly clientId: string | null;
  readonly preClientId?: string | null;
  readonly clientName?: string;
  readonly serviceName?: string;
  readonly serviceCategory?: string | null;
  readonly bookingCode?: string | null;
  readonly method: PaymentMethod | null;
  readonly paymentType: PaymentType;
  readonly status: PaymentStatus;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly notes: string;
  /** Nulo enquanto nenhum dinheiro entrou (pagamento em outra data). */
  readonly paidAt: string | null;
  readonly dueDate?: string | null;
}

export interface CashTransactionRecord {
  readonly id: string;
  readonly type: CashTransactionType;
  readonly category: string;
  readonly description: string;
  readonly amount: number;
  readonly transactionDate: string;
  readonly createdBy: string | null;
  readonly createdAt: string;
}

export type ClientAccountStatus =
  | 'active'
  | 'blocked'
  | 'blocked_temporary'
  | 'blocked_indefinite'
  | 'banned';

export interface CrmClientSummary {
  readonly id: string;
  readonly fullName: string;
  readonly cpf: string;
  readonly phone: string;
  readonly email: string;
  readonly isActiveAccount: boolean;
  readonly accountStatus?: ClientAccountStatus;
  readonly blockedUntil?: string | null;
  readonly blockedClauseCode?: string | null;
  readonly blockedReasonNote?: string | null;
  readonly blockedAt?: string | null;
  readonly whatsappVerified?: boolean;
  readonly whatsappVerifiedAt?: string | null;
  readonly whatsappVerifiedPhone?: string | null;
  readonly createdAt: string;
  readonly totalAppointments: number;
  readonly completedAppointments: number;
  readonly cancelledAppointments: number;
  readonly totalSpent: number;
  readonly totalPending: number;
  readonly lastVisitDate: string | null;
  readonly activityStatus: 'active' | 'inactive';
  readonly notesCount: number;
  readonly lastPortalVisitAt?: string | null;
  readonly portalVisitsCount?: number;
  readonly lastVisitDevice?: string | null;
  readonly daysSinceLastVisit?: number | null;
  readonly inactivityStatus?:
    | 'active'
    | 'attention'
    | 'inactive'
    | 'never_accessed';
}

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Calcula valores exatos de quitação e saldo restante pendente para lançamento de pagamento.
 * - `full`: quita integralmente o valor informado (pendente = 0).
 * - `deposit` / `partial`: registra o valor pago agora e calcula exatamente `amountPending = total - paid`.
 */
export function computePaymentAmounts(input: {
  readonly totalPrice: number;
  readonly paymentType: PaymentType;
  readonly amountPaidInput?: number;
}): {
  readonly ok: boolean;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly status: PaymentStatus;
  readonly error?: string;
} {
  const safeTotal = Math.max(0, roundMoney(input.totalPrice));

  if (input.paymentType === 'deferred') {
    if (safeTotal <= 0) {
      return {
        ok: false,
        amountPaid: 0,
        amountPending: 0,
        status: 'pending',
        error: 'Informe um valor total maior que zero para agendar o pagamento.',
      };
    }

    return {
      ok: true,
      amountPaid: 0,
      amountPending: safeTotal,
      status: 'pending',
    };
  }

  if (input.paymentType === 'full') {
    const paid =
      typeof input.amountPaidInput === 'number' &&
      Number.isFinite(input.amountPaidInput) &&
      input.amountPaidInput > 0
        ? roundMoney(input.amountPaidInput)
        : safeTotal;

    if (paid <= 0) {
      return {
        ok: false,
        amountPaid: 0,
        amountPending: safeTotal,
        status: 'pending',
        error: 'Informe um valor pago maior que zero.',
      };
    }

    return {
      ok: true,
      amountPaid: paid,
      amountPending: 0,
      status: 'paid',
    };
  }

  const paid = roundMoney(input.amountPaidInput ?? 0);
  if (!Number.isFinite(paid) || paid < 0) {
    return {
      ok: false,
      amountPaid: 0,
      amountPending: safeTotal,
      status: 'pending',
      error: 'Informe um valor válido em Reais.',
    };
  }

  if (safeTotal > 0 && paid > safeTotal) {
    return {
      ok: false,
      amountPaid: paid,
      amountPending: 0,
      status: 'paid',
      error: 'O valor parcial não pode ultrapassar o valor total do atendimento.',
    };
  }

  const pending = Math.max(0, roundMoney(safeTotal - paid));
  const status: PaymentStatus = paid > 0 ? 'paid' : 'pending';

  return {
    ok: true,
    amountPaid: paid,
    amountPending: pending,
    status,
  };
}

/**
 * Determina automaticamente se a cliente está "Ativa" (atendimento nos últimos 30 dias)
 * ou "Inativa" (> 30 dias sem atendimento concluído ou confirmado).
 */
/**
 * Status considerados ativos na "Fila de Atendimentos do Dia" no Dashboard.
 * Agendamentos concluídos (`completed`), cancelados, reagendados ou falta
 * saem automaticamente da fila ativa e vão para Relatórios/Arquivos.
 */
export const ACTIVE_TODAY_QUEUE_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'suspended',
]);

/**
 * Filtra e ordena cronologicamente a fila ativa de atendimentos do dia atual,
 * garantindo que apenas reservas da data de hoje ainda pendentes/confirmadas
 * apareçam na fila do Dashboard (nunca concluídos ou de dias anteriores).
 */
export function filterActiveTodayQueue<
  T extends {
    readonly scheduledDate?: string;
    readonly scheduled_date?: string;
    readonly startTime?: string;
    readonly start_time?: string;
    readonly status: string;
  },
>(appointments: readonly T[], todayIso: string): T[] {
  const safeToday = toStudioIsoDate(todayIso);
  if (!safeToday) return [];

  return appointments
    .filter((apt) => {
      const dateIso = toStudioIsoDate(apt.scheduledDate ?? apt.scheduled_date ?? '');
      if (dateIso !== safeToday) return false;
      return ACTIVE_TODAY_QUEUE_STATUSES.has(String(apt.status ?? '').toLowerCase());
    })
    .sort((a, b) => {
      const tA = String(a.startTime ?? a.start_time ?? '');
      const tB = String(b.startTime ?? b.start_time ?? '');
      return tA.localeCompare(tB);
    });
}

export function isClientActiveLast30Days(
  appointments: readonly {
    readonly scheduledDate: string;
    readonly status: string;
  }[],
  referenceDate: Date = new Date(),
): boolean {
  const activeStatuses = new Set(['completed', 'confirmed']);
  const refParts = getManausDateParts(referenceDate);
  const refUtc = Date.UTC(refParts.year, refParts.month - 1, refParts.day);
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

  for (const apt of appointments) {
    if (!activeStatuses.has(apt.status)) continue;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(apt.scheduledDate.trim());
    if (!match) continue;
    const aptUtc = Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
    );
    const diff = refUtc - aptUtc;
    // Considera ativa se teve atendimento nos últimos 30 dias (inclusive hoje)
    // ou possui atendimento confirmado futuro próximo
    if (diff >= -thirtyDaysMs && diff <= thirtyDaysMs) {
      return true;
    }
  }
  return false;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Busca preditiva instantânea no CRM por Nome, CPF (com ou sem máscara) ou Telefone.
 */
export function filterClientsPredictive<
  T extends {
    readonly fullName: string;
    readonly cpf: string;
    readonly phone: string;
    readonly email?: string;
  },
>(clients: readonly T[], query: string): T[] {
  const trimmed = query.trim();
  if (!trimmed) return [...clients];

  const normalizedQuery = normalizeSearchText(trimmed);
  const digitQuery = stripDigits(trimmed);

  return clients.filter((client) => {
    if (normalizeSearchText(client.fullName).includes(normalizedQuery)) {
      return true;
    }
    if (
      client.email &&
      normalizeSearchText(client.email).includes(normalizedQuery)
    ) {
      return true;
    }
    if (digitQuery.length > 0) {
      if (stripDigits(client.cpf).includes(digitQuery)) return true;
      if (stripDigits(client.phone).includes(digitQuery)) return true;
    }
    return false;
  });
}

export function formatMaskedCpf(rawCpf: string | null | undefined): string {
  const digits = stripDigits(rawCpf ?? '');
  if (!digits) return 'Não informado';
  return formatCpf(digits);
}

export function formatMaskedPhone(rawPhone: string | null | undefined): string {
  const digits = stripDigits(rawPhone ?? '');
  if (!digits) return 'Não informado';
  return formatPhone(digits);
}

export interface DailyCashSummary {
  readonly dateIso: string;
  readonly paymentsIncome: number;
  readonly manualIncome: number;
  readonly totalIncome: number;
  readonly totalExpense: number;
  readonly balance: number;
  readonly pendingTotal: number;
  readonly transactionsCount: number;
}

function parseIsoDayNumber(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim().slice(0, 10));
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

function resolvePaymentEffectiveDateIso(pay: {
  readonly paidAt?: string | null;
  readonly dueDate?: string | null;
}): string {
  if (pay.paidAt) return toStudioIsoDate(pay.paidAt);
  if (pay.dueDate) return toStudioIsoDate(pay.dueDate);
  return '';
}

export function isMirroredServiceCategory(category: string): boolean {
  const norm = normalizeSearchText(category);
  return (
    norm === 'atendimento' ||
    norm === 'atendimentos' ||
    norm === 'pagamento' ||
    norm === 'recebimento pendente'
  );
}

/**
 * Remove lançamentos manuais de caixa que espelham automaticamente pagamentos
 * já contabilizados na tabela `payments` (evitando dupla contagem, inclusive
 * quando o fuso UTC cruza a meia-noite).
 */
export function filterNonMirroredCashTransactions<
  T extends {
    readonly type: CashTransactionType;
    readonly category: string;
    readonly amount: number;
    readonly transactionDate: string;
  },
>(
  transactions: readonly T[],
  payments: readonly {
    readonly status: PaymentStatus;
    readonly amountPaid: number;
    readonly paidAt?: string | null;
    readonly dueDate?: string | null;
  }[],
): T[] {
  const availablePaymentSlots: {
    readonly amount: number;
    readonly dayNum: number | null;
    used: boolean;
  }[] = [];

  for (const pay of payments) {
    if (pay.status === 'refunded') continue;
    const paid = roundMoney(Number(pay.amountPaid) || 0);
    if (paid <= 0) continue;
    const dateIso = resolvePaymentEffectiveDateIso(pay);
    availablePaymentSlots.push({
      amount: paid,
      dayNum: dateIso ? parseIsoDayNumber(dateIso) : null,
      used: false,
    });
  }

  return transactions.filter((tx) => {
    if (tx.type !== 'income' || !isMirroredServiceCategory(tx.category)) {
      return true;
    }
    const txAmount = roundMoney(Number(tx.amount) || 0);
    const txDay = parseIsoDayNumber(tx.transactionDate);
    const match = availablePaymentSlots.find((slot) => {
      if (slot.used) return false;
      if (Math.abs(slot.amount - txAmount) > 0.009) return false;
      if (txDay !== null && slot.dayNum !== null) {
        return Math.abs(slot.dayNum - txDay) <= 1;
      }
      return true;
    });
    if (match) {
      match.used = true;
      return false;
    }
    return true;
  });
}

/**
 * Localiza os lançamentos espelhados em `cash_transactions` que correspondem a um
 * pagamento prestes a ser excluído, impedindo que um lançamento fantasma permaneça
 * somando no caixa após a exclusão do registro em `payments`.
 */
export function findMirroredCashTransactionIdsForPayment(
  payment: {
    readonly amountPaid: number;
    readonly paidAt?: string | null;
    readonly dueDate?: string | null;
  },
  transactions: readonly {
    readonly id: string;
    readonly type: CashTransactionType;
    readonly category: string;
    readonly description?: string | null;
    readonly amount: number;
    readonly transactionDate: string;
  }[],
  hints?: {
    readonly serviceName?: string | null;
    readonly clientName?: string | null;
  },
): string[] {
  const paidAmount = roundMoney(Number(payment.amountPaid) || 0);
  if (paidAmount <= 0) return [];

  const payDateIso = resolvePaymentEffectiveDateIso(payment);
  const payDay = payDateIso ? parseIsoDayNumber(payDateIso) : null;
  const normService = normalizeSearchText(hints?.serviceName ?? '');
  const normClient = normalizeSearchText(hints?.clientName ?? '');

  const mirroredIncome = transactions.filter(
    (tx) => tx.type === 'income' && isMirroredServiceCategory(tx.category),
  );
  if (mirroredIncome.length === 0) return [];

  const matchesHints = (tx: { readonly description?: string | null }) => {
    const desc = normalizeSearchText(tx.description ?? '');
    if (!desc) return false;
    const hasService = normService.length >= 2 && desc.includes(normService);
    const hasClient = normClient.length >= 2 && desc.includes(normClient);
    if (normService.length >= 2 && normClient.length >= 2) {
      return hasService && hasClient;
    }
    return hasService || hasClient;
  };

  // 1. Tentativa prioritária: correspondência exata de valor (±1 dia), preferindo descrição compatível
  const exactCandidates = mirroredIncome.filter((tx) => {
    const txAmount = roundMoney(Number(tx.amount) || 0);
    if (Math.abs(txAmount - paidAmount) > 0.009) return false;
    const txDay = parseIsoDayNumber(tx.transactionDate);
    if (payDay !== null && txDay !== null && Math.abs(payDay - txDay) > 1) {
      return false;
    }
    return true;
  });

  if (exactCandidates.length > 0) {
    const best = exactCandidates.find(matchesHints) ?? exactCandidates[0];
    return [best.id];
  }

  // 2. Caso o pagamento tenha sido quitado em etapas (ex.: parcial + Recebimento Pendente),
  // localiza o conjunto de espelhos da mesma cliente + serviço cuja soma fecha o total pago.
  if (normService.length >= 2 || normClient.length >= 2) {
    const hintMatches = mirroredIncome.filter((tx) => {
      if (!matchesHints(tx)) return false;
      const txDay = parseIsoDayNumber(tx.transactionDate);
      if (payDay !== null && txDay !== null && txDay > payDay + 1) {
        return false;
      }
      return true;
    });

    if (hintMatches.length > 0) {
      const selected: string[] = [];
      let sum = 0;
      for (const tx of hintMatches) {
        const txAmount = roundMoney(Number(tx.amount) || 0);
        if (txAmount <= 0) continue;
        if (roundMoney(sum + txAmount) <= roundMoney(paidAmount + 0.01)) {
          selected.push(tx.id);
          sum = roundMoney(sum + txAmount);
        }
        if (Math.abs(sum - paidAmount) <= 0.01) {
          return selected;
        }
      }
    }
  }

  return [];
}

/**
 * Recalcula o estado financeiro de um agendamento a partir dos pagamentos
 * remanescentes (ex.: após excluir um pagamento no Extrato Geral do Caixa).
 */
export function computeAppointmentPaymentStateFromPayments(
  remainingPayments: readonly {
    readonly status: PaymentStatus | string;
    readonly amountPaid: number;
    readonly amountPending: number;
    readonly dueDate?: string | null;
  }[],
): {
  readonly paymentStatus: 'unpaid' | 'deferred' | 'partial' | 'paid';
  readonly paymentDueDate: string | null;
} {
  const active = remainingPayments.filter((p) => p.status !== 'refunded');
  if (active.length === 0) {
    return { paymentStatus: 'unpaid', paymentDueDate: null };
  }

  let totalPaid = 0;
  let totalPending = 0;
  let earliestDueDate: string | null = null;

  for (const pay of active) {
    totalPaid = roundMoney(totalPaid + Math.max(0, Number(pay.amountPaid) || 0));
    const pending =
      pay.status === 'pending'
        ? Math.max(0, Number(pay.amountPending) || 0)
        : 0;
    totalPending = roundMoney(totalPending + pending);
    if (pending > 0 && pay.dueDate) {
      if (!earliestDueDate || pay.dueDate < earliestDueDate) {
        earliestDueDate = pay.dueDate;
      }
    }
  }

  if (totalPending > 0 && totalPaid > 0) {
    return { paymentStatus: 'partial', paymentDueDate: earliestDueDate };
  }
  if (totalPending > 0 && totalPaid <= 0) {
    return { paymentStatus: 'deferred', paymentDueDate: earliestDueDate };
  }
  if (totalPaid > 0) {
    return { paymentStatus: 'paid', paymentDueDate: null };
  }
  return { paymentStatus: 'unpaid', paymentDueDate: null };
}

export interface ConsolidatedCashSummary {
  readonly paymentsIncome: number;
  readonly manualIncome: number;
  readonly totalIncome: number;
  readonly totalExpense: number;
  readonly balance: number;
  readonly pendingTotal: number;
  readonly receivedPaymentsCount: number;
}

/**
 * Consolida todas as receitas recebidas (pagamentos + entradas manuais deduplicadas),
 * despesas e saldo acumulado de todo o histórico financeiro.
 */
export function computeConsolidatedCashSummary(
  transactions: readonly CashTransactionRecord[],
  payments: readonly PaymentRecord[],
): ConsolidatedCashSummary {
  const dedupedTransactions = filterNonMirroredCashTransactions(
    transactions,
    payments,
  );

  let manualIncome = 0;
  let totalExpense = 0;
  for (const tx of dedupedTransactions) {
    const val = Number(tx.amount) || 0;
    if (tx.type === 'income') manualIncome += val;
    else if (tx.type === 'expense') totalExpense += val;
  }

  let paymentsIncome = 0;
  let pendingTotal = 0;
  let receivedPaymentsCount = 0;

  for (const pay of payments) {
    if (pay.status === 'refunded') continue;
    const paid = Number(pay.amountPaid) || 0;
    if (paid > 0 && (Boolean(pay.paidAt) || pay.status === 'paid' || pay.paymentType !== 'deferred')) {
      paymentsIncome += paid;
      receivedPaymentsCount += 1;
    }
    if (pay.status === 'pending') {
      pendingTotal += Math.max(0, Number(pay.amountPending) || 0);
    }
  }

  const totalIncome = roundMoney(manualIncome + paymentsIncome);
  const safeExpense = roundMoney(totalExpense);

  return {
    paymentsIncome: roundMoney(paymentsIncome),
    manualIncome: roundMoney(manualIncome),
    totalIncome,
    totalExpense: safeExpense,
    balance: roundMoney(totalIncome - safeExpense),
    pendingTotal: roundMoney(pendingTotal),
    receivedPaymentsCount,
  };
}

export interface ForecastRevenueSummary {
  readonly forecastRevenue: number;
  readonly appointmentsCount: number;
  readonly lastAppointmentDate: string | null;
}

const FORECAST_ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'confirmed',
  'in_progress',
  'completed',
]);

/**
 * Soma a previsão de faturamento de todos os agendamentos válidos (ativos ou concluídos)
 * e identifica a data mais distante na agenda.
 */
export function computeForecastRevenueSummary(
  appointments: readonly {
    readonly scheduledDate: string;
    readonly status: string;
    readonly price: number;
    readonly deletedAt?: string | null;
  }[],
): ForecastRevenueSummary {
  let forecastRevenue = 0;
  let appointmentsCount = 0;
  let lastAppointmentDate: string | null = null;

  for (const apt of appointments) {
    if (apt.deletedAt) continue;
    if (!FORECAST_ACTIVE_STATUSES.has(String(apt.status ?? '').toLowerCase())) {
      continue;
    }
    forecastRevenue += Math.max(0, Number(apt.price) || 0);
    appointmentsCount += 1;
    const dateIso = toStudioIsoDate(apt.scheduledDate);
    if (dateIso && (!lastAppointmentDate || dateIso > lastAppointmentDate)) {
      lastAppointmentDate = dateIso;
    }
  }

  return {
    forecastRevenue: roundMoney(forecastRevenue),
    appointmentsCount,
    lastAppointmentDate,
  };
}

/**
 * Calcula em memória o extrato consolidado de caixa para a data selecionada.
 */
export function computeDailyCashSummary(
  transactions: readonly CashTransactionRecord[],
  payments: readonly PaymentRecord[],
  targetDateIso: string,
): DailyCashSummary {
  const dedupedTransactions = filterNonMirroredCashTransactions(
    transactions,
    payments,
  );
  let manualIncome = 0;
  let totalExpense = 0;
  let transactionsCount = 0;

  for (const tx of dedupedTransactions) {
    if (tx.transactionDate !== targetDateIso) continue;
    transactionsCount += 1;
    if (tx.type === 'income') {
      manualIncome += Number(tx.amount) || 0;
    } else if (tx.type === 'expense') {
      totalExpense += Number(tx.amount) || 0;
    }
  }

  let paymentsIncome = 0;
  let pendingTotal = 0;

  for (const pay of payments) {
    if (pay.status === 'refunded') continue;

    // Dinheiro que entrou: conta quando existe valor efetivamente pago na data.
    const hasSettled =
      pay.amountPaid > 0 &&
      (Boolean(pay.paidAt) || pay.status === 'paid' || pay.paymentType !== 'deferred');
    if (hasSettled) {
      const payDateIso = resolvePaymentEffectiveDateIso(pay);
      if (payDateIso === targetDateIso) {
        paymentsIncome += Number(pay.amountPaid) || 0;
      }
    }

    // A receber: valor pendente (deferred ou saldo restante parcial).
    if (pay.status === 'pending') {
      pendingTotal += Math.max(0, Number(pay.amountPending) || 0);
    }
  }

  const totalIncome = roundMoney(manualIncome + paymentsIncome);
  const safeExpense = roundMoney(totalExpense);

  return {
    dateIso: targetDateIso,
    paymentsIncome: roundMoney(paymentsIncome),
    manualIncome: roundMoney(manualIncome),
    totalIncome,
    totalExpense: safeExpense,
    balance: roundMoney(totalIncome - safeExpense),
    pendingTotal: roundMoney(pendingTotal),
    transactionsCount,
  };
}

export interface CountdownParts {
  readonly isPast: boolean;
  readonly isNow: boolean;
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
  readonly label: string;
}

/**
 * Calcula contagem regressiva para o próximo atendimento da cliente.
 */
export function formatCountdownParts(
  scheduledDateIso: string,
  startTimeHHMM: string,
  nowMs: number = Date.now(),
): CountdownParts {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduledDateIso.trim());
  const timeMatch = /^(\d{1,2}):(\d{2})/.exec(startTimeHHMM.trim());
  if (!dateMatch || !timeMatch) {
    return {
      isPast: false,
      isNow: false,
      days: 0,
      hours: 0,
      minutes: 0,
      label: 'Em breve',
    };
  }

  const targetMs = new Date(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    0,
    0,
  ).getTime();

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    const elapsedMin = Math.abs(Math.floor(diffMs / 60_000));
    return {
      isPast: elapsedMin > 15,
      isNow: elapsedMin <= 15,
      days: 0,
      hours: 0,
      minutes: 0,
      label: elapsedMin <= 15 ? 'É agora!' : 'Horário iniciado',
    };
  }

  const totalMinutes = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  let label = '';
  if (days > 0) {
    label = `${days}d ${hours}h ${minutes}min`;
  } else if (hours > 0) {
    label = `${hours}h ${minutes}min`;
  } else {
    label = `${minutes} min`;
  }

  return {
    isPast: false,
    isNow: false,
    days,
    hours,
    minutes,
    label,
  };
}

export interface DigitalReceiptParams {
  readonly studioName?: string;
  readonly receiptId: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly scheduledDate?: string;
  readonly startTime?: string;
  readonly bookingCode?: string | null;
  readonly method: PaymentMethod | null;
  readonly paymentType: PaymentType;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly paidAt: string;
  readonly notes?: string;
}

/**
 * Monta texto limpo do recibo digital para cópia em 1 toque ou envio via WhatsApp Business.
 */
export function buildDigitalPaymentReceiptText(
  params: DigitalReceiptParams,
): string {
  const studio = params.studioName?.trim() || 'Mariane Quintiliano — Nail Designer';
  const shortId = params.receiptId.slice(0, 8).toUpperCase();
  const datePart = toStudioIsoDate(params.paidAt);
  const lines = [
    `*RECIBO DIGITAL — ${studio}*`,
    `Comprovante: #${shortId}`,
    `Emissão: ${formatDateBR(datePart)}`,
    '',
    `• *Cliente:* ${params.clientName}`,
    `• *Serviço:* ${params.serviceName}`,
  ];

  if (params.scheduledDate) {
    const timeSuffix = params.startTime
      ? ` às ${formatTimeShort(params.startTime)}`
      : '';
    lines.push(`• *Atendimento:* ${formatDateBR(params.scheduledDate)}${timeSuffix}`);
  }
  if (params.bookingCode) {
    lines.push(`• *Código da reserva:* ${params.bookingCode}`);
  }

  lines.push(
    `• *Forma:* ${formatPaymentMethodLabel(params.method)}`,
    `• *Modalidade:* ${PAYMENT_TYPE_LABELS[params.paymentType]}`,
    `• *Valor pago:* ${formatPriceBRL(params.amountPaid)}`,
  );

  if (params.amountPending > 0) {
    lines.push(
      `• *Saldo restante pendente:* ${formatPriceBRL(params.amountPending)}`,
    );
  } else {
    lines.push('• *Situação:* Quitado integralmente');
  }

  if (params.notes?.trim()) {
    lines.push(`• *Obs.:* ${params.notes.trim()}`);
  }

  lines.push('', '_Comprovante registrado no livro caixa do estúdio._');
  return lines.join('\n');
}

export function buildTelHref(phone: string | null | undefined): string | null {
  const digits = normalizeWhatsappPhone(phone);
  if (!digits) return null;
  return `tel:+${digits}`;
}

export interface CrmWhatsappTemplateResult {
  readonly id: 'reminder' | 'payment_receipt' | 'reactivation';
  readonly label: string;
  readonly description: string;
  readonly message: string;
  readonly url: string | null;
}

/**
 * Gera os 3 atalhos oficiais do CRM via WhatsApp Business (wa.me):
 * 1. Lembrete de Atendimento (24h/2h + orientação de remoção de esmalte comum)
 * 2. Confirmação de Pagamento / Recibo
 * 3. Reativação para clientes sem retorno há mais de 30 dias
 */
export function buildCrmWhatsappTemplates(params: {
  readonly clientName: string;
  readonly clientPhone: string;
  readonly nextAppointment?: {
    readonly serviceName: string;
    readonly scheduledDate: string;
    readonly startTime: string;
  } | null;
  readonly lastPayment?: {
    readonly serviceName?: string;
    readonly amountPaid: number;
    readonly amountPending: number;
    readonly method: PaymentMethod | null;
    readonly paymentType: PaymentType;
  } | null;
  readonly portalUrl?: string;
}): readonly CrmWhatsappTemplateResult[] {
  const firstName =
    params.clientName.trim().split(/\s+/)[0] || 'Cliente';

  const reminderMessage = params.nextAppointment
    ? [
        `Olá, ${firstName}! Passando para lembrar do seu atendimento no estúdio *Mariane Quintiliano — Nail Designer*:`,
        '',
        `• *Serviço:* ${params.nextAppointment.serviceName}`,
        `• *Data:* ${formatDateBR(params.nextAppointment.scheduledDate)}`,
        `• *Horário:* ${formatTimeShort(params.nextAppointment.startTime)}`,
        '',
        'Orientação prévia: caso esteja usando esmalte comum, recomendamos removê-lo antes do atendimento para agilizar o processo.',
        'Qualquer dúvida estamos por aqui. Até breve!',
      ].join('\n')
    : [
        `Olá, ${firstName}! Tudo bem? Passando para confirmar seu próximo atendimento no estúdio *Mariane Quintiliano — Nail Designer*.`,
        '',
        'Orientação prévia: se estiver usando esmalte comum, recomendamos removê-lo antes de vir ao estúdio.',
        'Te esperamos!',
      ].join('\n');

  const paymentMessage = params.lastPayment
    ? [
        `Olá, ${firstName}! Confirmamos o recebimento do seu pagamento no estúdio *Mariane Quintiliano — Nail Designer*:`,
        '',
        `• *Serviço:* ${params.lastPayment.serviceName || 'Atendimento no estúdio'}`,
        `• *Forma:* ${formatPaymentMethodLabel(params.lastPayment.method)} (${PAYMENT_TYPE_LABELS[params.lastPayment.paymentType]})`,
        `• *Valor pago:* ${formatPriceBRL(params.lastPayment.amountPaid)}`,
        params.lastPayment.amountPending > 0
          ? `• *Saldo restante:* ${formatPriceBRL(params.lastPayment.amountPending)}`
          : '• *Status:* Quitado integralmente',
        '',
        'Obrigada pela preferência!',
      ].join('\n')
    : [
        `Olá, ${firstName}! Confirmamos o registro do seu pagamento no estúdio *Mariane Quintiliano — Nail Designer*.`,
        '',
        'Obrigada pela confiança e preferência!',
      ].join('\n');

  const showcaseLink = params.portalUrl?.trim() || '';
  const reactivationLines = [
    `Olá, ${firstName}! Sentimos sua falta por aqui no estúdio *Mariane Quintiliano — Nail Designer*!`,
    '',
    'Já faz um tempinho desde seu último atendimento e temos horários especiais esperando por você.',
  ];
  if (showcaseLink) {
    reactivationLines.push('', `Confira nossa vitrine e agende em 1 toque: ${showcaseLink}`);
  }
  reactivationLines.push('', 'Será um prazer cuidar das suas unhas novamente!');

  const reactivationMessage = reactivationLines.join('\n');

  return [
    {
      id: 'reminder',
      label: 'Lembrete de atendimento',
      description: 'Envia data, horário e orientação de esmalte',
      message: reminderMessage,
      url: buildWhatsappUrl(params.clientPhone, reminderMessage),
    },
    {
      id: 'payment_receipt',
      label: 'Confirmação de pagamento',
      description: 'Recibo rápido de quitação ou sinal',
      message: paymentMessage,
      url: buildWhatsappUrl(params.clientPhone, paymentMessage),
    },
    {
      id: 'reactivation',
      label: 'Reativação (30+ dias)',
      description: 'Convite amigável com link da vitrine',
      message: reactivationMessage,
      url: buildWhatsappUrl(params.clientPhone, reactivationMessage),
    },
  ];
}

/**
 * Calcula intervalo ISO [início da semana (segunda), hoje] para o card "Entradas da Semana".
 */
export function getCurrentWeekRangeIso(referenceDate: Date = new Date()): {
  readonly startIso: string;
  readonly endIso: string;
} {
  const manaus = getManausDateParts(referenceDate);
  const end = new Date(Date.UTC(manaus.year, manaus.month - 1, manaus.day, 12, 0, 0));
  const day = end.getUTCDay();
  const diffToMonday = day === 0 ? 6 : day - 1;
  const start = new Date(
    Date.UTC(manaus.year, manaus.month - 1, manaus.day - diffToMonday, 12, 0, 0),
  );
  const formatUtcIso = (dt: Date) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  return {
    startIso: formatUtcIso(start),
    endIso: formatUtcIso(end),
  };
}

export interface PaymentMethodBreakdown {
  readonly pix: number;
  readonly cash: number;
  readonly card: number;
}

/**
 * Consolida recebimentos confirmados por forma de pagamento (Pix, Dinheiro, Cartão)
 * para conciliação contábil diária.
 */
export function computePaymentMethodBreakdown(
  payments: readonly PaymentRecord[],
  targetDateIso?: string,
): PaymentMethodBreakdown {
  let pix = 0;
  let cash = 0;
  let card = 0;

  for (const p of payments) {
    if (p.status === 'refunded' || p.amountPaid <= 0) continue;
    const hasSettled =
      Boolean(p.paidAt) || p.status === 'paid' || p.paymentType !== 'deferred';
    if (!hasSettled) continue;
    const dateIso = resolvePaymentEffectiveDateIso(p);
    if (targetDateIso && dateIso !== targetDateIso) continue;
    const val = Number(p.amountPaid) || 0;
    if (p.method === 'pix') pix += val;
    else if (p.method === 'cash') cash += val;
    else if (p.method === 'card') card += val;
  }

  return {
    pix: roundMoney(pix),
    cash: roundMoney(cash),
    card: roundMoney(card),
  };
}

function escapeCsvCell(value: string): string {
  const clean = value.replace(/\r?\n/g, ' ').trim();
  if (clean.includes(';') || clean.includes('"')) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

function formatMoneyCsv(value: number): string {
  return roundMoney(value).toFixed(2).replace('.', ',');
}

/**
 * Gera Livro Caixa formal em CSV (UTF-8 com BOM, separador ponto e vírgula)
 * com partidas ordenadas cronologicamente e saldo contábil acumulado.
 */
export function buildAccountingLedgerCsv(
  payments: readonly PaymentRecord[],
  transactions: readonly CashTransactionRecord[],
  filterDateIso?: string,
): string {
  interface LedgerEntry {
    readonly dateIso: string;
    readonly sortKey: string;
    readonly protocol: string;
    readonly nature: 'Receita' | 'Despesa';
    readonly category: string;
    readonly history: string;
    readonly methodLabel: string;
    readonly credit: number;
    readonly debit: number;
    readonly receivable: number;
  }

  const dedupedTransactions = filterNonMirroredCashTransactions(
    transactions,
    payments,
  );
  const entries: LedgerEntry[] = [];

  for (const p of payments) {
    if (p.status === 'refunded') continue;
    // Sem paid_at não entrou dinheiro: usa a data combinada (due_date).
    const dateIso = resolvePaymentEffectiveDateIso(p);
    if (filterDateIso && dateIso !== filterDateIso) continue;
    const hasSettled =
      p.amountPaid > 0 &&
      (Boolean(p.paidAt) || p.status === 'paid' || p.paymentType !== 'deferred');
    entries.push({
      dateIso,
      sortKey: p.paidAt ?? `${dateIso}T00:00:00.000Z`,
      protocol: p.bookingCode ? `#${p.bookingCode}` : `PG-${p.id.slice(0, 8).toUpperCase()}`,
      nature: 'Receita',
      category: `Serviços (${PAYMENT_TYPE_LABELS[p.paymentType]})`,
      history: `${p.clientName ?? 'Cliente'} - ${p.serviceName ?? 'Atendimento'}`,
      methodLabel: formatPaymentMethodLabel(p.method),
      credit: hasSettled ? roundMoney(p.amountPaid) : 0,
      debit: 0,
      receivable: p.status === 'pending' ? roundMoney(p.amountPending) : 0,
    });
  }

  for (const tx of dedupedTransactions) {
    if (filterDateIso && tx.transactionDate !== filterDateIso) continue;
    const isIncome = tx.type === 'income';
    entries.push({
      dateIso: tx.transactionDate,
      sortKey: tx.createdAt || `${tx.transactionDate}T00:00:00.000Z`,
      protocol: `CX-${tx.id.slice(0, 8).toUpperCase()}`,
      nature: isIncome ? 'Receita' : 'Despesa',
      category: tx.category,
      history: tx.description,
      methodLabel: 'Caixa',
      credit: isIncome ? roundMoney(tx.amount) : 0,
      debit: isIncome ? 0 : roundMoney(tx.amount),
      receivable: 0,
    });
  }

  entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const header = [
    'Data',
    'Protocolo',
    'Natureza',
    'Categoria Contábil',
    'Histórico',
    'Forma',
    'Entrada (R$)',
    'Saída (R$)',
    'Saldo Acumulado (R$)',
    'A Receber (R$)',
  ].join(';');

  let runningBalance = 0;
  const lines: string[] = [header];

  for (const entry of entries) {
    runningBalance = roundMoney(runningBalance + entry.credit - entry.debit);
    lines.push(
      [
        formatDateBR(entry.dateIso),
        entry.protocol,
        entry.nature,
        entry.category,
        entry.history,
        entry.methodLabel,
        formatMoneyCsv(entry.credit),
        formatMoneyCsv(entry.debit),
        formatMoneyCsv(runningBalance),
        formatMoneyCsv(entry.receivable),
      ]
        .map(escapeCsvCell)
        .join(';'),
    );
  }

  return `\uFEFF${lines.join('\n')}`;
}
