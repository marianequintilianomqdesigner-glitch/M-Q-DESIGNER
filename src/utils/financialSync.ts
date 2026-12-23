import type { PaymentMethod } from '../types/database.ts';
import {
  filterNonMirroredCashTransactions,
  roundMoney,
  type CashTransactionRecord,
  type PaymentRecord,
} from './crmFinance.ts';
import { resolveAppointmentTimeRange } from './appointmentTimeRange.ts';
import { toStudioIsoDate, type AppointmentRecord } from './scheduling.ts';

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
  readonly forecast_appointments_total: number;
  readonly expected_from_appointments: number;
  readonly forecast_appointments_count: number;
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

export interface CashForecastAppointment {
  readonly id: string;
  readonly scheduled_date: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly status: string;
  readonly client_name: string;
  readonly service_name: string;
  readonly price: number;
  readonly booking_code: string | null;
  readonly is_pre_registered: boolean;
}

export interface CashOverviewPayload {
  readonly period_start: string | null;
  readonly period_end: string | null;
  readonly summary: CashOverviewSummary;
  readonly received_entries: readonly CashOverviewEntry[];
  readonly manual_income_entries: readonly CashOverviewEntry[];
  readonly expense_entries: readonly CashOverviewEntry[];
  readonly pending_entries: readonly CashOverviewEntry[];
  readonly forecast_appointments: readonly CashForecastAppointment[];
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
    forecast_appointments_total: 0,
    expected_from_appointments: 0,
    forecast_appointments_count: 0,
  },
  received_entries: [],
  manual_income_entries: [],
  expense_entries: [],
  pending_entries: [],
  forecast_appointments: [],
  entries: [],
};

function toFiniteMoney(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? roundMoney(num) : 0;
}

function toFiniteInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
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

const INVALID_CASH_CLIENT_NAMES = new Set([
  '',
  'null',
  'undefined',
  'nan',
  'sem nome',
  'sem identificação',
  'sem identificacao',
  'desconhecido',
  'desconhecida',
  'n/a',
  '-',
  '—',
]);

function readValidCashClientName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (INVALID_CASH_CLIENT_NAMES.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

function resolveCashSnapshotClientName(
  obj: Record<string, unknown>,
  fallback: string,
): string {
  const metadata =
    obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : null;
  const candidates: unknown[] = [
    obj.client_name,
    obj.clientName,
    obj.client_name_snapshot,
    obj.clientNameSnapshot,
    obj.subtitle,
    metadata?.client_name,
    metadata?.client_name_snapshot,
  ];
  for (const candidate of candidates) {
    const clean = readValidCashClientName(candidate);
    if (clean) return clean;
  }
  return fallback;
}

export function normalizeCashOverviewEntry(
  raw: unknown,
): CashOverviewEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const entryId =
    typeof obj.entry_id === 'string' && obj.entry_id.trim()
      ? obj.entry_id.trim()
      : typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : '';
  if (!entryId) return null;

  const entryType = normalizeEntryType(obj.entry_type);
  const resolvedSubtitle =
    entryType === 'payment'
      ? resolveCashSnapshotClientName(obj, 'Cliente arquivado')
      : readValidCashClientName(obj.subtitle) ?? '';

  return {
    entry_type: entryType,
    entry_id: entryId,
    flow: normalizeEntryFlow(obj.flow),
    amount: toFiniteMoney(obj.amount),
    date: typeof obj.date === 'string' ? obj.date.slice(0, 10) : '',
    title:
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : 'Lançamento',
    subtitle: resolvedSubtitle,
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

export function normalizeCashForecastAppointment(
  raw: unknown,
): CashForecastAppointment | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : typeof obj.appointment_id === 'string' && obj.appointment_id.trim()
        ? obj.appointment_id.trim()
        : '';
  if (!id) return null;

  const rawDate =
    typeof obj.scheduled_date === 'string'
      ? obj.scheduled_date
      : typeof obj.appointment_date === 'string'
        ? obj.appointment_date
        : typeof obj.date === 'string'
          ? obj.date
          : '';

  const resolvedTime = resolveAppointmentTimeRange({
    start_time: typeof obj.start_time === 'string' ? obj.start_time : null,
    end_time: typeof obj.end_time === 'string' ? obj.end_time : null,
    service_end_at:
      typeof obj.service_end_at === 'string' ? obj.service_end_at : null,
    duration_minutes:
      typeof obj.duration_minutes === 'number' ? obj.duration_minutes : null,
  });

  return {
    id,
    scheduled_date: rawDate.slice(0, 10),
    start_time: resolvedTime.startTime,
    end_time: resolvedTime.endTime,
    status:
      typeof obj.status === 'string' && obj.status.trim()
        ? obj.status.trim()
        : 'confirmed',
    client_name: resolveCashSnapshotClientName(obj, 'Cliente arquivado'),
    service_name:
      typeof obj.service_name === 'string' && obj.service_name.trim()
        ? obj.service_name.trim()
        : 'Atendimento',
    price: toFiniteMoney(
      obj.remaining_amount ??
        obj.price ??
        obj.price_snapshot ??
        obj.amount ??
        obj.expected_amount,
    ),
    booking_code:
      typeof obj.booking_code === 'string' && obj.booking_code.trim()
        ? obj.booking_code.trim()
        : null,
    is_pre_registered: Boolean(
      obj.is_pre_registered ?? obj.pre_registered_client_id ?? obj.pre_client_id,
    ),
  };
}

function normalizeEntryArray(raw: unknown): CashOverviewEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeCashOverviewEntry)
    .filter((item): item is CashOverviewEntry => item !== null);
}

export function normalizeCashOverview(raw: unknown): CashOverviewPayload {
  if (!raw || typeof raw !== 'object') return EMPTY_CASH_OVERVIEW;
  const obj = raw as Record<string, unknown>;
  const rawSummary =
    obj.summary && typeof obj.summary === 'object'
      ? (obj.summary as Record<string, unknown>)
      : {};

  const primaryEntries = normalizeEntryArray(obj.entries);
  const explicitReceived = normalizeEntryArray(obj.received_entries);
  const explicitManualIncome = normalizeEntryArray(obj.manual_income_entries);
  const explicitExpenses = normalizeEntryArray(obj.expense_entries);
  const explicitPending = normalizeEntryArray(obj.pending_entries);

  let entries: CashOverviewEntry[] = primaryEntries;
  if (entries.length === 0) {
    const mergedMap = new Map<string, CashOverviewEntry>();
    for (const item of [
      ...explicitReceived,
      ...explicitManualIncome,
      ...explicitExpenses,
      ...explicitPending,
    ]) {
      mergedMap.set(`${item.entry_type}:${item.entry_id}:${item.flow}`, item);
    }
    entries = Array.from(mergedMap.values());
  }

  const receivedEntries =
    explicitReceived.length > 0 && primaryEntries.length === 0
      ? explicitReceived
      : entries.filter((item) => item.flow === 'received');
  const manualIncomeEntries =
    explicitManualIncome.length > 0 && primaryEntries.length === 0
      ? explicitManualIncome
      : entries.filter((item) => item.flow === 'manual_income');
  const expenseEntries =
    explicitExpenses.length > 0 && primaryEntries.length === 0
      ? explicitExpenses
      : entries.filter((item) => item.flow === 'expense');
  const pendingEntries =
    explicitPending.length > 0 && primaryEntries.length === 0
      ? explicitPending
      : entries.filter((item) => item.flow === 'pending');

  const forecastAppointments = Array.isArray(obj.forecast_appointments)
    ? obj.forecast_appointments
        .map(normalizeCashForecastAppointment)
        .filter(
          (item): item is CashForecastAppointment =>
            item !== null && item.status === 'confirmed',
        )
    : [];

  const totalReceived = toFiniteMoney(rawSummary.total_received_services);
  const totalManual = toFiniteMoney(rawSummary.total_manual_income);
  const totalIncome =
    rawSummary.total_income !== undefined && rawSummary.total_income !== null
      ? toFiniteMoney(rawSummary.total_income)
      : roundMoney(totalReceived + totalManual);
  const totalExpenses = toFiniteMoney(rawSummary.total_expenses);
  const netBalance =
    rawSummary.net_balance !== undefined && rawSummary.net_balance !== null
      ? toFiniteMoney(rawSummary.net_balance)
      : roundMoney(totalIncome - totalExpenses);
  const todayIncome = toFiniteMoney(rawSummary.today_income);
  const todayExpenses = toFiniteMoney(rawSummary.today_expenses);
  const todayBalance =
    rawSummary.today_balance !== undefined && rawSummary.today_balance !== null
      ? toFiniteMoney(rawSummary.today_balance)
      : roundMoney(todayIncome - todayExpenses);

  const computedForecastSum = roundMoney(
    forecastAppointments.reduce((acc, item) => acc + item.price, 0),
  );
  const forecastTotalRaw =
    rawSummary.forecast_appointments_total ??
    rawSummary.expected_from_appointments ??
    obj.forecast_appointments_total;
  const forecastTotal =
    forecastTotalRaw !== undefined && forecastTotalRaw !== null
      ? toFiniteMoney(forecastTotalRaw)
      : computedForecastSum;
  const forecastCountRaw =
    rawSummary.forecast_appointments_count ?? obj.forecast_appointments_count;
  const forecastCount =
    forecastCountRaw !== undefined && forecastCountRaw !== null
      ? toFiniteInt(forecastCountRaw)
      : forecastAppointments.length;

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
      forecast_appointments_total: forecastTotal,
      expected_from_appointments: forecastTotal,
      forecast_appointments_count: forecastCount,
    },
    received_entries: receivedEntries,
    manual_income_entries: manualIncomeEntries,
    expense_entries: expenseEntries,
    pending_entries: pendingEntries,
    forecast_appointments: forecastAppointments,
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
  readonly appointments?: readonly AppointmentRecord[];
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
    const dateCmp = String(b.date ?? '').localeCompare(String(a.date ?? ''));
    return dateCmp !== 0
      ? dateCmp
      : String(a.entry_id ?? '').localeCompare(String(b.entry_id ?? ''));
  });

  // Receita prevista: exclusivamente agendamentos confirmados ainda não pagos
  const forecastAppointments: CashForecastAppointment[] = [];
  let forecastTotal = 0;
  for (const apt of input.appointments ?? []) {
    const status = String(apt.status ?? '').toLowerCase();
    const payStatus = String(apt.paymentStatus ?? 'unpaid').toLowerCase();
    if (status !== 'confirmed' || payStatus === 'paid') continue;
    const price = toFiniteMoney(apt.price);
    forecastTotal = roundMoney(forecastTotal + price);
    forecastAppointments.push({
      id: String(apt.id ?? ''),
      scheduled_date: String(apt.scheduledDate ?? ''),
      start_time: String(apt.startTime ?? ''),
      end_time: String(apt.endTime ?? ''),
      status,
      client_name: apt.clientName?.trim() || 'Cliente',
      service_name: apt.serviceName?.trim() || 'Atendimento',
      price,
      booking_code: apt.bookingCode ?? null,
      is_pre_registered: Boolean(apt.isPreRegistered),
    });
  }
  forecastAppointments.sort((a, b) => {
    const dCmp = a.scheduled_date.localeCompare(b.scheduled_date);
    return dCmp !== 0 ? dCmp : a.start_time.localeCompare(b.start_time);
  });

  const receivedEntries = entries.filter((item) => item.flow === 'received');
  const manualIncomeEntries = entries.filter(
    (item) => item.flow === 'manual_income',
  );
  const expenseEntries = entries.filter((item) => item.flow === 'expense');
  const pendingEntries = entries.filter((item) => item.flow === 'pending');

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
      forecast_appointments_total: forecastTotal,
      expected_from_appointments: forecastTotal,
      forecast_appointments_count: forecastAppointments.length,
    },
    received_entries: receivedEntries,
    manual_income_entries: manualIncomeEntries,
    expense_entries: expenseEntries,
    pending_entries: pendingEntries,
    forecast_appointments: forecastAppointments,
    entries,
  };
}
