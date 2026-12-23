import {
  formatDateBR,
  isValidIsoDate,
  minutesToTimeHHMM,
  rangesOverlap,
  timeToMinutes,
} from './scheduling.ts';

export type AttendanceStatus =
  | 'pending'
  | 'confirmed_by_client'
  | 'reschedule_requested';

export type WaitlistPeriod = 'any' | 'morning' | 'afternoon' | 'night';

export type WaitlistStatus =
  | 'waiting'
  | 'notified'
  | 'booked'
  | 'expired'
  | 'cancelled';

export interface BookingDeepLinkParams {
  readonly serviceId: string | null;
  readonly date: string | null;
  readonly origin: 'manutencao' | 'lista_espera' | null;
}

export function parseBookingDeepLink(search: string): BookingDeepLinkParams {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const rawService = (params.get('servico') ?? '').trim();
  const rawDate = (params.get('data') ?? '').trim();
  const rawOrigin = (params.get('origem') ?? '').trim().toLowerCase();

  return {
    serviceId: rawService.length >= 2 && rawService.length <= 120 ? rawService : null,
    date: isValidIsoDate(rawDate) ? rawDate : null,
    origin:
      rawOrigin === 'manutencao'
        ? 'manutencao'
        : rawOrigin === 'lista_espera'
          ? 'lista_espera'
          : null,
  };
}

export function parseAttendanceConfirmQuery(search: string): string | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const id = (params.get('confirmar') ?? '').trim();
  return id.length >= 4 && id.length <= 120 ? id : null;
}

export interface AgendaAvailabilityPeriod {
  readonly period_name: 'morning' | 'afternoon' | 'night';
  readonly start_time: string;
  readonly end_time: string;
}

export interface AgendaBlockedItem {
  readonly id: string;
  readonly block_type: 'full_day' | 'period' | 'custom_slot';
  readonly period_name: 'morning' | 'afternoon' | 'night' | null;
  readonly start_time: string | null;
  readonly end_time: string | null;
  readonly reason: string | null;
}

export interface AgendaOccupiedRange {
  readonly start_time: string;
  readonly end_time: string;
  readonly status?: string;
}

export interface AgendaFreeWindow {
  readonly startTime: string;
  readonly endTime: string;
  readonly durationMinutes: number;
  readonly period: 'morning' | 'afternoon' | 'night';
}

const OCCUPYING_GRID_STATUSES = new Set([
  'pending',
  'confirmed',
  'in_progress',
  'completed',
]);

/**
 * Calcula janelas livres clicáveis de um dia na grade da agenda subtraindo
 * bloqueios (`blocked_times`) e agendamentos ativos das faixas de disponibilidade.
 */
export function computeFreeWindowsForDay(params: {
  readonly availabilityPeriods: readonly AgendaAvailabilityPeriod[];
  readonly blockedTimes: readonly AgendaBlockedItem[];
  readonly appointments: readonly AgendaOccupiedRange[];
  readonly minWindowMinutes?: number;
}): AgendaFreeWindow[] {
  const minMinutes = Math.max(15, params.minWindowMinutes ?? 30);

  if (params.blockedTimes.some((b) => b.block_type === 'full_day')) {
    return [];
  }

  const blockedPeriods = new Set(
    params.blockedTimes
      .filter((b) => b.block_type === 'period' && b.period_name)
      .map((b) => b.period_name!),
  );

  const busyIntervals: Array<{ start: number; end: number }> = [];

  for (const blk of params.blockedTimes) {
    if (blk.block_type === 'custom_slot' && blk.start_time && blk.end_time) {
      const start = timeToMinutes(blk.start_time);
      const end = timeToMinutes(blk.end_time);
      if (start >= 0 && end > start) {
        busyIntervals.push({ start, end });
      }
    }
  }

  for (const apt of params.appointments) {
    if (apt.status && !OCCUPYING_GRID_STATUSES.has(apt.status)) {
      continue;
    }
    const start = timeToMinutes(apt.start_time);
    const end = timeToMinutes(apt.end_time);
    if (start >= 0 && end > start) {
      busyIntervals.push({ start, end });
    }
  }

  busyIntervals.sort((a, b) => a.start - b.start);

  const freeWindows: AgendaFreeWindow[] = [];

  for (const period of params.availabilityPeriods) {
    if (blockedPeriods.has(period.period_name)) continue;
    const pStart = timeToMinutes(period.start_time);
    const pEnd = timeToMinutes(period.end_time);
    if (pStart < 0 || pEnd <= pStart) continue;

    let segments: Array<{ start: number; end: number }> = [
      { start: pStart, end: pEnd },
    ];

    for (const busy of busyIntervals) {
      const nextSegments: Array<{ start: number; end: number }> = [];
      for (const seg of segments) {
        if (!rangesOverlap(seg.start, seg.end, busy.start, busy.end)) {
          nextSegments.push(seg);
          continue;
        }
        if (busy.start > seg.start) {
          nextSegments.push({ start: seg.start, end: busy.start });
        }
        if (busy.end < seg.end) {
          nextSegments.push({ start: busy.end, end: seg.end });
        }
      }
      segments = nextSegments;
    }

    for (const seg of segments) {
      const duration = seg.end - seg.start;
      if (duration >= minMinutes) {
        freeWindows.push({
          startTime: minutesToTimeHHMM(seg.start),
          endTime: minutesToTimeHHMM(seg.end),
          durationMinutes: duration,
          period: period.period_name,
        });
      }
    }
  }

  return freeWindows.sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export function formatOccupancyLabel(percent: number): string {
  const safe = Number.isFinite(percent)
    ? Math.max(0, Math.min(100, Math.round(percent)))
    : 0;
  return `${safe}% ocupado`;
}

export interface MonthlyClosingTotals {
  readonly total_income: number;
  readonly total_services_income: number;
  readonly total_manual_income: number;
  readonly total_expenses: number;
  readonly net_profit: number;
  readonly total_pending: number;
  readonly appointments_completed_count: number;
}

export interface MonthlyClosingPaymentBreakdown {
  readonly method: string;
  readonly label: string;
  readonly total: number;
  readonly count: number;
}

export interface MonthlyClosingExpenseCategory {
  readonly category: string;
  readonly total: number;
  readonly count: number;
}

export interface MonthlyClosingLedgerRow {
  readonly row_type: 'service_payment' | 'manual_transaction' | string;
  readonly flow: 'income' | 'expense' | string;
  readonly entry_id: string;
  readonly date: string;
  readonly description: string;
  readonly client_name: string | null;
  readonly category: string;
  readonly method: string;
  readonly receipt_code: string | null;
  readonly appointment_id: string | null;
  readonly payment_id: string | null;
  readonly amount: number;
}

export interface MonthlyClosingReport {
  readonly ok: boolean;
  readonly year: number;
  readonly month: number;
  readonly period_label: string;
  readonly period_start: string;
  readonly period_end: string;
  readonly studio_name: string;
  readonly generated_at: string;
  readonly totals: MonthlyClosingTotals;
  readonly by_payment_method: readonly MonthlyClosingPaymentBreakdown[];
  readonly expenses_by_category: readonly MonthlyClosingExpenseCategory[];
  readonly ledger_rows: readonly MonthlyClosingLedgerRow[];
}

export function sanitizeCsvCell(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw).replace(/\r?\n/g, ' ').trim();
  // Neutraliza injeção de fórmulas em planilhas (Excel / LibreOffice / Google Sheets)
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[;"\n\r,]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatCsvDecimalBR(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toFixed(2).replace('.', ',');
}

export function buildMonthlyClosingCsvFilename(
  year: number,
  month: number,
): string {
  const safeYear = Math.max(2020, Math.min(2100, Math.round(year)));
  const safeMonth = String(Math.max(1, Math.min(12, Math.round(month)))).padStart(
    2,
    '0',
  );
  return `Fechamento_Mariane_Quintiliano_${safeYear}_${safeMonth}.csv`;
}

/**
 * Calcula dinamicamente os anos disponíveis para o Fechamento Mensal:
 * - De janeiro a agosto (mês 1..8): libera até o ano corrente.
 * - De setembro em diante (mês 9..12): já antecipa e libera o ano seguinte (currentYear + 1).
 * - Preserva qualquer ano histórico retornado pelo servidor ou `minRecordedYear` (padrão 2025).
 * - Retorna em ordem decrescente (mais recente primeiro), sem limite fixo em 2027.
 */
export function computeDynamicClosingYears(
  serverYears?: readonly number[],
  minRecordedYear?: number,
  referenceDate: Date = new Date(),
): number[] {
  const currentYear = referenceDate.getFullYear();
  const currentMonth = referenceDate.getMonth() + 1;
  const smartMaxYear = currentMonth >= 9 ? currentYear + 1 : currentYear;

  const validServerYears = Array.isArray(serverYears)
    ? serverYears
        .map((y) => Math.floor(Number(y)))
        .filter((y) => Number.isFinite(y) && y >= 2020 && y <= 2150)
    : [];

  const baselineMin =
    typeof minRecordedYear === 'number' &&
    Number.isFinite(minRecordedYear) &&
    minRecordedYear >= 2020
      ? Math.floor(minRecordedYear)
      : 2025;

  const minYear = Math.min(
    currentYear,
    baselineMin,
    ...(validServerYears.length > 0 ? validServerYears : [currentYear]),
  );
  const maxYear = Math.max(
    smartMaxYear,
    ...(validServerYears.length > 0 ? validServerYears : [smartMaxYear]),
  );

  const years: number[] = [];
  for (let y = maxYear; y >= minYear; y -= 1) {
    years.push(y);
  }
  return years;
}

/**
 * Gera CSV contábil compatível com Excel Brasil (UTF-8 com BOM, separador `;`,
 * valores formatados em padrão brasileiro e proteção contra injeção de fórmula).
 */
export function buildMonthlyClosingCsv(report: MonthlyClosingReport): string {
  const lines: string[] = [];

  lines.push(
    [
      sanitizeCsvCell(report.studio_name || 'Mariane Quintiliano - Nail Designer'),
      sanitizeCsvCell(`Fechamento Mensal ${report.period_label}`),
      sanitizeCsvCell(`Período: ${formatDateBR(report.period_start)} a ${formatDateBR(report.period_end)}`),
    ].join(';'),
  );
  lines.push('');

  lines.push('RESUMO EXECUTIVO;VALOR (R$)');
  lines.push(`Total de Entradas;${formatCsvDecimalBR(report.totals.total_income)}`);
  lines.push(
    `Entradas de Serviços;${formatCsvDecimalBR(report.totals.total_services_income)}`,
  );
  lines.push(
    `Entradas Manuais;${formatCsvDecimalBR(report.totals.total_manual_income)}`,
  );
  lines.push(`Total de Saídas;${formatCsvDecimalBR(report.totals.total_expenses)}`);
  lines.push(
    `Lucro Líquido Estimado;${formatCsvDecimalBR(report.totals.net_profit)}`,
  );
  lines.push(`Total Pendente;${formatCsvDecimalBR(report.totals.total_pending)}`);
  lines.push(
    `Atendimentos Concluídos;${Math.max(0, Math.round(report.totals.appointments_completed_count))}`,
  );
  lines.push('');

  lines.push('RESUMO POR FORMA DE PAGAMENTO;QUANTIDADE;TOTAL (R$)');
  for (const item of report.by_payment_method) {
    lines.push(
      [
        sanitizeCsvCell(item.label),
        String(item.count),
        formatCsvDecimalBR(item.total),
      ].join(';'),
    );
  }
  lines.push('');

  lines.push('DESPESAS POR CATEGORIA;QUANTIDADE;TOTAL (R$)');
  for (const item of report.expenses_by_category) {
    lines.push(
      [
        sanitizeCsvCell(item.category),
        String(item.count),
        formatCsvDecimalBR(item.total),
      ].join(';'),
    );
  }
  lines.push('');

  lines.push(
    'DATA;TIPO;FLUXO;DESCRIÇÃO;CLIENTE;CATEGORIA;FORMA DE PAGAMENTO;RECIBO;VALOR (R$)',
  );

  for (const row of report.ledger_rows) {
    const tipoLabel =
      row.row_type === 'service_payment'
        ? 'Recebimento de Serviço'
        : 'Lançamento de Caixa';
    const fluxoLabel = row.flow === 'expense' ? 'Saída' : 'Entrada';
    const signedAmount =
      row.flow === 'expense' ? -Math.abs(row.amount) : Math.abs(row.amount);

    lines.push(
      [
        sanitizeCsvCell(formatDateBR(row.date)),
        sanitizeCsvCell(tipoLabel),
        sanitizeCsvCell(fluxoLabel),
        sanitizeCsvCell(row.description),
        sanitizeCsvCell(row.client_name ?? '—'),
        sanitizeCsvCell(row.category),
        sanitizeCsvCell(row.method),
        sanitizeCsvCell(row.receipt_code ?? '—'),
        formatCsvDecimalBR(signedAmount),
      ].join(';'),
    );
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
