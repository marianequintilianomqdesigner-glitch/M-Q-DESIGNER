import type {
  CashTransactionType,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../types/database.ts';
import {
  filterNonMirroredCashTransactions,
  PAYMENT_METHOD_LABELS,
  roundMoney,
} from './crmFinance.ts';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  getLocalIsoDate,
  toStudioIsoDate,
  type AppointmentStatus,
} from './scheduling.ts';

export type ReportPeriod = 'monthly' | 'quarterly' | 'annual';

export const REPORT_PERIOD_LABELS: Record<ReportPeriod, string> = {
  monthly: 'Mensal',
  quarterly: 'Trimestral',
  annual: 'Anual',
};

export interface ReportAppointmentInput {
  readonly id: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly serviceName: string;
  readonly clientName: string;
  readonly status: AppointmentStatus;
  readonly price: number;
  readonly bookingCode?: string | null;
}

export interface ReportPaymentInput {
  readonly id: string;
  readonly appointmentId: string | null;
  readonly clientName: string;
  readonly serviceName: string;
  readonly method: PaymentMethod | null;
  readonly paymentType: PaymentType;
  readonly status: PaymentStatus;
  readonly amountPaid: number;
  readonly amountPending: number;
  /** Nulo quando o dinheiro ainda não entrou (pagamento em outra data). */
  readonly paidAt: string | null;
  readonly dueDate?: string | null;
}

export interface ReportCashInput {
  readonly id: string;
  readonly type: CashTransactionType;
  readonly category: string;
  readonly description: string;
  readonly amount: number;
  readonly transactionDate: string;
}

export interface ReportBucketPoint {
  readonly key: string;
  readonly label: string;
  readonly fullLabel: string;
  readonly revenue: number;
  readonly expense: number;
  readonly net: number;
  readonly appointmentsCount: number;
  readonly completedCount: number;
}

export interface ServiceBreakdownRow {
  readonly serviceName: string;
  readonly count: number;
  readonly revenue: number;
  readonly sharePct: number;
}

export interface PaymentMethodBreakdownRow {
  readonly method: PaymentMethod;
  readonly label: string;
  readonly count: number;
  readonly total: number;
  readonly sharePct: number;
}

export interface ConsolidatedReportRow {
  readonly date: string;
  readonly startTime: string;
  readonly bookingCode: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly status: AppointmentStatus;
  readonly statusLabel: string;
  readonly paymentMethodLabel: string;
  readonly servicePrice: number;
  readonly amountPaid: number;
  readonly amountPending: number;
}

export interface ConsolidatedReportSummary {
  readonly period: ReportPeriod;
  readonly periodLabel: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly totalRevenue: number;
  readonly totalPaymentsRevenue: number;
  readonly totalCashIncome: number;
  readonly totalExpense: number;
  readonly netBalance: number;
  readonly totalAppointments: number;
  readonly completedAppointments: number;
  readonly cancelledAppointments: number;
  readonly averageTicket: number;
  readonly completionRatePct: number;
  readonly buckets: readonly ReportBucketPoint[];
  readonly topServices: readonly ServiceBreakdownRow[];
  readonly paymentMethods: readonly PaymentMethodBreakdownRow[];
  readonly rows: readonly ConsolidatedReportRow[];
}

const SHORT_MONTHS_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
] as const;

const CANCELLED_STATUSES = new Set<AppointmentStatus>([
  'cancelled',
  'cancelled_in_time',
  'cancelled_after_suspension',
  'cancelled_by_admin',
  'missed_deadline',
  'no_show',
]);

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(base: Date, days: number): Date {
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function toMonthKey(year: number, monthIndexZero: number): string {
  return `${year}-${String(monthIndexZero + 1).padStart(2, '0')}`;
}

function toIsoDay(value: string): string {
  return toStudioIsoDate(value);
}

export function computeReportDateRange(
  period: ReportPeriod,
  anchorDate?: Date,
): {
  readonly startDate: string;
  readonly endDate: string;
  readonly buckets: readonly {
    readonly key: string;
    readonly label: string;
    readonly fullLabel: string;
    readonly startIso: string;
    readonly endIso: string;
  }[];
} {
  let endObj: Date;
  if (anchorDate) {
    endObj = new Date(
      anchorDate.getFullYear(),
      anchorDate.getMonth(),
      anchorDate.getDate(),
    );
  } else {
    const manausIso = getLocalIsoDate(new Date());
    const [y, m, d] = manausIso.split('-').map(Number);
    endObj = new Date(y, (m || 1) - 1, d || 1);
  }
  const endDate = formatYmd(endObj);

  if (period === 'monthly') {
    // Últimos 28 dias organizados em 4 semanas contínuas (Sem 1..Sem 4)
    const startObj = addDays(endObj, -27);
    const buckets: {
      readonly key: string;
      readonly label: string;
      readonly fullLabel: string;
      readonly startIso: string;
      readonly endIso: string;
    }[] = [];

    for (let i = 0; i < 4; i += 1) {
      const bStart = addDays(startObj, i * 7);
      const bEnd = i === 3 ? endObj : addDays(startObj, i * 7 + 6);
      const sIso = formatYmd(bStart);
      const eIso = formatYmd(bEnd);
      buckets.push({
        key: `w-${i + 1}`,
        label: `Sem ${i + 1}`,
        fullLabel: `${formatDateBR(sIso).slice(0, 5)} a ${formatDateBR(eIso).slice(0, 5)}`,
        startIso: sIso,
        endIso: eIso,
      });
    }

    return {
      startDate: formatYmd(startObj),
      endDate,
      buckets,
    };
  }

  const monthCount = period === 'quarterly' ? 3 : 12;
  const buckets: {
    readonly key: string;
    readonly label: string;
    readonly fullLabel: string;
    readonly startIso: string;
    readonly endIso: string;
  }[] = [];

  for (let offset = monthCount - 1; offset >= 0; offset -= 1) {
    const mDate = new Date(endObj.getFullYear(), endObj.getMonth() - offset, 1);
    const mEnd = new Date(mDate.getFullYear(), mDate.getMonth() + 1, 0);
    const year = mDate.getFullYear();
    const monthIdx = mDate.getMonth();
    const key = toMonthKey(year, monthIdx);
    const shortMonth = SHORT_MONTHS_PT[monthIdx] ?? 'Mês';
    const yearShort = String(year).slice(-2);
    buckets.push({
      key,
      label: period === 'annual' ? shortMonth : `${shortMonth}/${yearShort}`,
      fullLabel: `${shortMonth}/${year}`,
      startIso: formatYmd(mDate),
      endIso: offset === 0 ? endDate : formatYmd(mEnd),
    });
  }

  return {
    startDate: buckets[0]?.startIso ?? endDate,
    endDate,
    buckets,
  };
}

export function aggregateConsolidatedReport(
  input: {
    readonly appointments: readonly ReportAppointmentInput[];
    readonly payments: readonly ReportPaymentInput[];
    readonly cashTransactions: readonly ReportCashInput[];
  },
  period: ReportPeriod,
  anchorDate: Date = new Date(),
): ConsolidatedReportSummary {
  const range = computeReportDateRange(period, anchorDate);

  const inRange = (isoDay: string): boolean =>
    Boolean(isoDay) && isoDay >= range.startDate && isoDay <= range.endDate;

  const filteredAppointments = input.appointments
    .filter((apt) => inRange(toIsoDay(apt.scheduledDate)))
    .sort((a, b) => {
      const cmp = b.scheduledDate.localeCompare(a.scheduledDate);
      return cmp !== 0 ? cmp : b.startTime.localeCompare(a.startTime);
    });

  // Recebido usa paid_at. A receber usa due_date. Nunca mistura os dois.
  const filteredPayments = input.payments.filter((pay) => {
    if (pay.status === 'refunded') return false;
    const refDay = pay.paidAt
      ? toIsoDay(pay.paidAt)
      : pay.dueDate
        ? toIsoDay(pay.dueDate)
        : '';
    return refDay ? inRange(refDay) : false;
  });

  const filteredCash = input.cashTransactions.filter((tx) =>
    inRange(toIsoDay(tx.transactionDate)),
  );

  const bucketStats = range.buckets.map((bucket) => ({
    ...bucket,
    revenue: 0,
    expense: 0,
    appointmentsCount: 0,
    completedCount: 0,
  }));

  const findBucketForDate = (isoDay: string) =>
    bucketStats.find((b) => isoDay >= b.startIso && isoDay <= b.endIso);

  const paymentsByApt = new Map<
    string,
    { paid: number; pending: number; methods: Set<PaymentMethod> }
  >();

  let totalPaymentsRevenue = 0;
  const methodAgg = new Map<PaymentMethod, { count: number; total: number }>();

  for (const pay of filteredPayments) {
    if (pay.status === 'refunded') continue;
    const paidDay = pay.paidAt ? toIsoDay(pay.paidAt) : '';
    const amountPaid = Math.max(0, Number(pay.amountPaid) || 0);
    const amountPending = Math.max(0, Number(pay.amountPending) || 0);

    // Receita só com data de recebimento. Sinal e parcial entram no caixa.
    if (paidDay && amountPaid > 0) {
      totalPaymentsRevenue = roundMoney(totalPaymentsRevenue + amountPaid);
      const bucket = findBucketForDate(paidDay);
      if (bucket) {
        bucket.revenue = roundMoney(bucket.revenue + amountPaid);
      }

      if (pay.method) {
        const mEntry = methodAgg.get(pay.method) ?? { count: 0, total: 0 };
        mEntry.count += 1;
        mEntry.total = roundMoney(mEntry.total + amountPaid);
        methodAgg.set(pay.method, mEntry);
      }
    }

    if (pay.appointmentId) {
      const curr = paymentsByApt.get(pay.appointmentId) ?? {
        paid: 0,
        pending: 0,
        methods: new Set<PaymentMethod>(),
      };
      if (amountPaid > 0) {
        curr.paid = roundMoney(curr.paid + amountPaid);
        if (pay.method) {
          curr.methods.add(pay.method);
        }
      }
      if (pay.status === 'pending') {
        curr.pending = roundMoney(curr.pending + amountPending);
      }
      paymentsByApt.set(pay.appointmentId, curr);
    }
  }

  const dedupedCash = filterNonMirroredCashTransactions(
    filteredCash,
    filteredPayments,
  );

  let totalCashIncome = 0;
  let totalExpense = 0;
  for (const tx of dedupedCash) {
    const txDay = toIsoDay(tx.transactionDate);
    const amt = Math.max(0, Number(tx.amount) || 0);
    const bucket = findBucketForDate(txDay);
    if (tx.type === 'income') {
      totalCashIncome = roundMoney(totalCashIncome + amt);
      if (bucket) bucket.revenue = roundMoney(bucket.revenue + amt);
    } else if (tx.type === 'expense') {
      totalExpense = roundMoney(totalExpense + amt);
      if (bucket) bucket.expense = roundMoney(bucket.expense + amt);
    }
  }

  const serviceAgg = new Map<string, { count: number; revenue: number }>();
  let completedAppointments = 0;
  let cancelledAppointments = 0;

  const rows: ConsolidatedReportRow[] = filteredAppointments.map((apt) => {
    const aptDay = toIsoDay(apt.scheduledDate);
    const bucket = findBucketForDate(aptDay);
    if (bucket) {
      bucket.appointmentsCount += 1;
      if (apt.status === 'completed') {
        bucket.completedCount += 1;
      }
    }

    if (apt.status === 'completed') {
      completedAppointments += 1;
    } else if (CANCELLED_STATUSES.has(apt.status)) {
      cancelledAppointments += 1;
    }

    const payInfo = paymentsByApt.get(apt.id);
    const amountPaid = payInfo?.paid ?? 0;
    const amountPending = payInfo?.pending ?? 0;

    if (!CANCELLED_STATUSES.has(apt.status)) {
      const svcKey = apt.serviceName.trim() || 'Atendimento';
      const entry = serviceAgg.get(svcKey) ?? { count: 0, revenue: 0 };
      entry.count += 1;
      entry.revenue = roundMoney(
        entry.revenue + (amountPaid > 0 ? amountPaid : Number(apt.price) || 0),
      );
      serviceAgg.set(svcKey, entry);
    }

    const methodsList = payInfo ? Array.from(payInfo.methods) : [];
    const paymentMethodLabel =
      methodsList.length > 0
        ? methodsList.map((m) => PAYMENT_METHOD_LABELS[m] ?? m).join(' / ')
        : 'Não lançado';

    return {
      date: aptDay,
      startTime: String(apt.startTime ?? '').slice(0, 5),
      bookingCode: apt.bookingCode ?? '',
      clientName: apt.clientName || 'Cliente',
      serviceName: apt.serviceName || 'Atendimento',
      status: apt.status,
      statusLabel: APPOINTMENT_STATUS_LABELS[apt.status] ?? apt.status,
      paymentMethodLabel,
      servicePrice: roundMoney(Number(apt.price) || 0),
      amountPaid,
      amountPending,
    };
  });

  const totalRevenue = roundMoney(totalPaymentsRevenue + totalCashIncome);
  const netBalance = roundMoney(totalRevenue - totalExpense);
  const totalAppointments = filteredAppointments.length;
  const completionRatePct =
    totalAppointments > 0
      ? Math.round((completedAppointments / totalAppointments) * 100)
      : 0;
  const averageTicket =
    completedAppointments > 0
      ? roundMoney(totalPaymentsRevenue / completedAppointments)
      : totalAppointments > 0
        ? roundMoney(totalRevenue / totalAppointments)
        : 0;

  const totalServiceRevenue = Array.from(serviceAgg.values()).reduce(
    (acc, item) => acc + item.revenue,
    0,
  );
  const topServices: ServiceBreakdownRow[] = Array.from(serviceAgg.entries())
    .map(([serviceName, data]) => ({
      serviceName,
      count: data.count,
      revenue: data.revenue,
      sharePct:
        totalServiceRevenue > 0
          ? Math.round((data.revenue / totalServiceRevenue) * 100)
          : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 6);

  const methodOrder: readonly PaymentMethod[] = ['pix', 'card', 'cash'];
  const paymentMethods: PaymentMethodBreakdownRow[] = methodOrder.map((method) => {
    const data = methodAgg.get(method) ?? { count: 0, total: 0 };
    return {
      method,
      label: PAYMENT_METHOD_LABELS[method],
      count: data.count,
      total: data.total,
      sharePct:
        totalPaymentsRevenue > 0
          ? Math.round((data.total / totalPaymentsRevenue) * 100)
          : 0,
    };
  });

  const buckets: ReportBucketPoint[] = bucketStats.map((b) => ({
    key: b.key,
    label: b.label,
    fullLabel: b.fullLabel,
    revenue: b.revenue,
    expense: b.expense,
    net: roundMoney(b.revenue - b.expense),
    appointmentsCount: b.appointmentsCount,
    completedCount: b.completedCount,
  }));

  return {
    period,
    periodLabel: REPORT_PERIOD_LABELS[period],
    startDate: range.startDate,
    endDate: range.endDate,
    totalRevenue,
    totalPaymentsRevenue,
    totalCashIncome,
    totalExpense,
    netBalance,
    totalAppointments,
    completedAppointments,
    cancelledAppointments,
    averageTicket,
    completionRatePct,
    buckets,
    topServices,
    paymentMethods,
    rows,
  };
}

const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const normalized = raw.replace(/\r?\n/g, ' ').trim();
  const safe = CSV_FORMULA_PREFIX.test(normalized)
    ? `'${normalized}`
    : normalized;
  if (/[;,"]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatMoneyCsv(value: number): string {
  return roundMoney(value).toFixed(2).replace('.', ',');
}

export function buildConsolidatedReportCsv(
  report: ConsolidatedReportSummary,
): string {
  const lines: string[] = [];
  const pushRow = (cells: readonly unknown[]) => {
    lines.push(cells.map(escapeCsvCell).join(';'));
  };

  pushRow(['Relatório Consolidado — Mariane Quintiliano Nail Designer']);
  pushRow([
    'Período',
    `${report.periodLabel} (${formatDateBR(report.startDate)} a ${formatDateBR(report.endDate)})`,
  ]);
  pushRow(['Faturamento Bruto (R$)', formatMoneyCsv(report.totalRevenue)]);
  pushRow(['Despesas no Período (R$)', formatMoneyCsv(report.totalExpense)]);
  pushRow(['Saldo Líquido (R$)', formatMoneyCsv(report.netBalance)]);
  pushRow(['Atendimentos no Período', report.totalAppointments]);
  pushRow(['Atendimentos Concluídos', report.completedAppointments]);
  pushRow(['Ticket Médio (R$)', formatMoneyCsv(report.averageTicket)]);
  lines.push('');

  pushRow([
    'Data',
    'Horário',
    'Código',
    'Cliente',
    'Serviço',
    'Status',
    'Forma de Pagamento',
    'Valor do Serviço (R$)',
    'Valor Recebido (R$)',
    'Saldo Pendente (R$)',
  ]);

  let sumPrice = 0;
  let sumPaid = 0;
  let sumPending = 0;

  for (const row of report.rows) {
    sumPrice = roundMoney(sumPrice + row.servicePrice);
    sumPaid = roundMoney(sumPaid + row.amountPaid);
    sumPending = roundMoney(sumPending + row.amountPending);
    pushRow([
      formatDateBR(row.date),
      row.startTime,
      row.bookingCode || '-',
      row.clientName,
      row.serviceName,
      row.statusLabel,
      row.paymentMethodLabel,
      formatMoneyCsv(row.servicePrice),
      formatMoneyCsv(row.amountPaid),
      formatMoneyCsv(row.amountPending),
    ]);
  }

  pushRow([
    'TOTAL',
    '',
    '',
    `${report.rows.length} atendimentos`,
    '',
    '',
    '',
    formatMoneyCsv(sumPrice),
    formatMoneyCsv(sumPaid),
    formatMoneyCsv(sumPending),
  ]);

  return `\uFEFF${lines.join('\r\n')}`;
}

export function triggerBrowserFileDownload(
  content: string,
  filename: string,
  mimeType: string,
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
