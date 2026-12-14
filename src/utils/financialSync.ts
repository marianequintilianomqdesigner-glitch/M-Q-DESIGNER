import type { PaymentMethod } from '../types/database.ts';
import {
  filterNonMirroredCashTransactions,
  roundMoney,
  type CashTransactionRecord,
  type PaymentRecord,
} from './crmFinance.ts';
import { toStudioIsoDate } from './scheduling.ts';

export type CashOverviewEntryType = 'payment' | 'cash_transaction';

export type CashOverviewEntryFlow =
  | 'received'
  | 'manual_income'
  | 'expense'
  | 'pending';

export type StatementFilterTab =
  | 'all'
  | 'received'
  | 'manual_income'
  | 'expense'
  | 'pending';

export interface CashOverviewSummary {
  readonly total_received_services: number;
  readonly total_manual_income: number;
  readonly total_income: number;
  readonly total_expenses: number;
  readonly net_balance: number;
  readonly total_pending: number;
  readonly today_income: number;
  readonly today_expenses: number;
  readonly today_balance: number;
}

export interface CashOverviewEntry {
  readonly entry_type: CashOverviewEntryType;
  readonly entry_id: string;
  readonly flow: CashOverviewEntryFlow;
  readonly amount: number;
  readonly date: string;
  readonly title: string;
  readonly subtitle: string;
  readonly category: string;
  readonly method: PaymentMethod | null;
  readonly receipt_code: string | null;
  readonly client_id: string | null;
  readonly appointment_id: string | null;
  readonly can_delete: boolean;
}

export interface CashOverviewPayload {
  readonly period_start: string | null;
  readonly period_end: string | null;
  readonly summary: CashOverviewSummary;
  readonly received_entries: readonly CashOverviewEntry[];
  readonly entries: readonly CashOverviewEntry[];
}

export interface DeleteFinancialEntrySuccess {
  readonly deleted: true;
  readonly entry_type: CashOverviewEntryType;
  readonly entry_id: string;
  readonly removed_amount: number;
  readonly appointment_id: string | null;
  readonly appointment_payment_status: string | null;
  readonly updated_overview: CashOverviewPayload;
}

export const EMPTY_CASH_OVERVIEW: CashOverviewPayload = {
  period_start: null,
  period_end: null,
  summary: {
    total_received_services: 0,
    total_manual_income: 0,
    total_income: 0,
    total_expenses: 0,
    net_balance: 0,
    total_pending: 0,
    today_income: 0,
    today_expenses: 0,
    today_balance: 0,
  },
  received_entries: [],
  entries: [],
};

function toFiniteMoney(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? roundMoney(num) : 0;
}

function normalizeMethod(raw: unknown): PaymentMethod | null {
  if (raw === 'pix' || raw === 'cash' || raw === 'card') return raw;
  return null;
}

function normalizeEntryFlow(raw: unknown): CashOverviewEntryFlow {
  if (
    raw === 'received' ||
    raw === 'manual_income' ||
    raw === 'expense' ||
    raw === 'pending'
  ) {
    return raw;
  }
  return 'manual_income';
}

function normalizeEntryType(raw: unknown): CashOverviewEntryType {
  return raw === 'payment' ? 'payment' : 'cash_transaction';
}

export function normalizeCashOverviewEntry(
  raw: unknown,
): CashOverviewEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const entryId = typeof obj.entry_id === 'string' ? obj.entry_id.trim() : '';
  if (!entryId) return null;

  return {
    entry_type: normalizeEntryType(obj.entry_type),
    entry_id: entryId,
    flow: normalizeEntryFlow(obj.flow),
    amount: toFiniteMoney(obj.amount),
    date: typeof obj.date === 'string' ? obj.date.slice(0, 10) : '',
    title:
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : 'Lançamento',
    subtitle: typeof obj.subtitle === 'string' ? obj.subtitle.trim() : '',
    category:
      typeof obj.category === 'string' && obj.category.trim()
        ? obj.category.trim()
        : 'Geral',
    method: normalizeMethod(obj.method),
    receipt_code:
      typeof obj.receipt_code === 'string' && obj.receipt_code.trim()
        ? obj.receipt_code.trim()
        : null,
    client_id:
      typeof obj.client_id === 'string' && obj.client_id.trim()
        ? obj.client_id.trim()
        : null,
    appointment_id:
      typeof obj.appointment_id === 'string' && obj.appointment_id.trim()
        ? obj.appointment_id.trim()
        : null,
    can_delete: obj.can_delete !== false,
  };
}

export function normalizeCashOverview(raw: unknown): CashOverviewPayload {
  if (!raw || typeof raw !== 'object') return EMPTY_CASH_OVERVIEW;
  const obj = raw as Record<string, unknown>;
  const rawSummary =
    obj.summary && typeof obj.summary === 'object'
      ? (obj.summary as Record<string, unknown>)
      : {};

  const rawEntries = Array.isArray(obj.entries)
    ? obj.entries
    : Array.isArray(obj.received_entries)
      ? obj.received_entries
      : [];

  const entries = rawEntries
    .map(normalizeCashOverviewEntry)
    .filter((item): item is CashOverviewEntry => item !== null);

  const totalReceived = toFiniteMoney(rawSummary.total_received_services);
  const totalManual = toFiniteMoney(rawSummary.total_manual_income);
  const totalIncome =
    rawSummary.total_income !== undefined
      ? toFiniteMoney(rawSummary.total_income)
      : roundMoney(totalReceived + totalManual);
  const totalExpenses = toFiniteMoney(rawSummary.total_expenses);
  const netBalance =
    rawSummary.net_balance !== undefined
      ? toFiniteMoney(rawSummary.net_balance)
      : roundMoney(totalIncome - totalExpenses);
  const todayIncome = toFiniteMoney(rawSummary.today_income);
  const todayExpenses = toFiniteMoney(rawSummary.today_expenses);
  const todayBalance =
    rawSummary.today_balance !== undefined
      ? toFiniteMoney(rawSummary.today_balance)
      : roundMoney(todayIncome - todayExpenses);

  return {
    period_start:
      typeof obj.period_start === 'string' && obj.period_start
        ? obj.period_start.slice(0, 10)
        : null,
    period_end:
      typeof obj.period_end === 'string' && obj.period_end
        ? obj.period_end.slice(0, 10)
        : null,
    summary: {
      total_received_services: totalReceived,
      total_manual_income: totalManual,
      total_income: totalIncome,
      total_expenses: totalExpenses,
      net_balance: netBalance,
      total_pending: toFiniteMoney(rawSummary.total_pending),
      today_income: todayIncome,
      today_expenses: todayExpenses,
      today_balance: todayBalance,
    },
    received_entries: entries,
    entries,
  };
}

export function normalizeDeleteFinancialEntryResult(
  raw: unknown,
): DeleteFinancialEntrySuccess | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.deleted !== true) return null;
  const entryId = typeof obj.entry_id === 'string' ? obj.entry_id.trim() : '';
  if (!entryId) return null;

  return {
    deleted: true,
    entry_type: normalizeEntryType(obj.entry_type),
    entry_id: entryId,
    removed_amount: toFiniteMoney(obj.removed_amount),
    appointment_id:
      typeof obj.appointment_id === 'string' && obj.appointment_id.trim()
        ? obj.appointment_id.trim()
        : null,
    appointment_payment_status:
      typeof obj.appointment_payment_status === 'string'
        ? obj.appointment_payment_status
        : null,
    updated_overview: normalizeCashOverview(obj.updated_overview),
  };
}

export function filterCashOverviewEntries(
  entries: readonly CashOverviewEntry[],
  filter: StatementFilterTab,
  query = '',
  dateFilterIso?: string | null,
): CashOverviewEntry[] {
  const normalizedQuery = query.trim().toLowerCase();

  return entries.filter((item) => {
    if (dateFilterIso && item.date !== dateFilterIso) {
      return false;
    }
    if (filter !== 'all' && item.flow !== filter) {
      return false;
    }
    if (!normalizedQuery) return true;

    const haystack = [
      item.title,
      item.subtitle,
      item.category,
      item.method ?? '',
      item.receipt_code ?? '',
      item.date,
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });
}

export function computeMethodBreakdownFromOverview(
  entries: readonly CashOverviewEntry[],
  dateFilterIso?: string | null,
): {
  readonly pix: number;
  readonly cash: number;
  readonly card: number;
  readonly receivedCount: number;
} {
  let pix = 0;
  let cash = 0;
  let card = 0;
  let receivedCount = 0;

  for (const item of entries) {
    if (item.flow !== 'received') continue;
    if (dateFilterIso && item.date !== dateFilterIso) continue;
    receivedCount += 1;
    if (item.method === 'pix') pix = roundMoney(pix + item.amount);
    else if (item.method === 'cash') cash = roundMoney(cash + item.amount);
    else if (item.method === 'card') card = roundMoney(card + item.amount);
  }

  return { pix, cash, card, receivedCount };
}

/**
 * Constrói o mesmo contrato de `admin_get_cash_overview` a partir de registros em memória
 * (usado em modo Preview local e testes unitários).
 */
export function buildCashOverviewFromRecords(input: {
  readonly payments: readonly PaymentRecord[];
  readonly transactions: readonly CashTransactionRecord[];
  readonly todayIso: string;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
}): CashOverviewPayload {
  const start = input.startDate ?? null;
  const end = input.endDate ?? null;
  const inRange = (iso: string): boolean => {
    if (!iso) return false;
    if (start && iso < start) return false;
    if (end && iso > end) return false;
    return true;
  };

  const dedupedTransactions = filterNonMirroredCashTransactions(
    input.transactions,
    input.payments,
  );

  let totalReceived = 0;
  let totalManual = 0;
  let totalExpenses = 0;
  let totalPending = 0;
  let todayIncome = 0;
  let todayExpenses = 0;

  const entries: CashOverviewEntry[] = [];

  for (const pay of input.payments) {
    if (pay.status === 'refunded') continue;

    if (pay.amountPaid > 0 && pay.paidAt) {
      const paidDate = toStudioIsoDate(pay.paidAt);
      if (paidDate === input.todayIso) {
        todayIncome = roundMoney(todayIncome + pay.amountPaid);
      }
      if (inRange(paidDate)) {
        totalReceived = roundMoney(totalReceived + pay.amountPaid);
        entries.push({
          entry_type: 'payment',
          entry_id: pay.id,
          flow: 'received',
          amount: roundMoney(pay.amountPaid),
          date: paidDate,
          title: pay.serviceName ?? 'Atendimento',
          subtitle: pay.clientName ?? 'Cliente',
          category: 'Atendimento',
          method: pay.method,
          receipt_code: pay.bookingCode ?? null,
          client_id: pay.clientId,
          appointment_id: pay.appointmentId,
          can_delete: true,
        });
      }
    }

    if (pay.status === 'pending' && pay.amountPending > 0) {
      const dueDate =
        pay.dueDate ?? (pay.paidAt ? toStudioIsoDate(pay.paidAt) : input.todayIso);
      if (!start && !end ? true : inRange(dueDate)) {
        totalPending = roundMoney(totalPending + pay.amountPending);
        entries.push({
          entry_type: 'payment',
          entry_id: pay.id,
          flow: 'pending',
          amount: roundMoney(pay.amountPending),
          date: dueDate,
          title: 'Pagamento pendente',
          subtitle: pay.clientName ?? 'Cliente',
          category: 'Pendente',
          method: pay.method,
          receipt_code: null,
          client_id: pay.clientId,
          appointment_id: pay.appointmentId,
          can_delete: true,
        });
      }
    }
  }

  for (const tx of dedupedTransactions) {
    const txDate = tx.transactionDate;
    if (tx.type === 'income') {
      if (txDate === input.todayIso) {
        todayIncome = roundMoney(todayIncome + tx.amount);
      }
      if (inRange(txDate)) {
        totalManual = roundMoney(totalManual + tx.amount);
        entries.push({
          entry_type: 'cash_transaction',
          entry_id: tx.id,
          flow: 'manual_income',
          amount: roundMoney(tx.amount),
          date: txDate,
          title: tx.description,
          subtitle: 'Entrada avulsa',
          category: tx.category,
          method: null,
          receipt_code: null,
          client_id: null,
          appointment_id: null,
          can_delete: true,
        });
      }
    } else if (tx.type === 'expense') {
      if (txDate === input.todayIso) {
        todayExpenses = roundMoney(todayExpenses + tx.amount);
      }
      if (inRange(txDate)) {
        totalExpenses = roundMoney(totalExpenses + tx.amount);
        entries.push({
          entry_type: 'cash_transaction',
          entry_id: tx.id,
          flow: 'expense',
          amount: roundMoney(tx.amount),
          date: txDate,
          title: tx.description,
          subtitle: 'Saída / despesa',
          category: tx.category,
          method: null,
          receipt_code: null,
          client_id: null,
          appointment_id: null,
          can_delete: true,
        });
      }
    }
  }

  entries.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    return dateCmp !== 0 ? dateCmp : a.entry_id.localeCompare(b.entry_id);
  });

  const totalIncome = roundMoney(totalReceived + totalManual);
  const netBalance = roundMoney(totalIncome - totalExpenses);
  const todayBalance = roundMoney(todayIncome - todayExpenses);

  return {
    period_start: start,
    period_end: end,
    summary: {
      total_received_services: totalReceived,
      total_manual_income: totalManual,
      total_income: totalIncome,
      total_expenses: totalExpenses,
      net_balance: netBalance,
      total_pending: totalPending,
      today_income: todayIncome,
      today_expenses: todayExpenses,
      today_balance: todayBalance,
    },
    received_entries: entries,
    entries,
  };
}
