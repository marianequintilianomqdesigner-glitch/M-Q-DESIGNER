import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  CalendarRange,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Loader2,
  Printer,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import {
  fetchAdminAvailableClosingYears,
  fetchAdminMonthlyClosing,
} from '../../services/studioRetentionService';
import { formatPriceBRL } from '../../utils/catalog';
import { resolveArchivedClientName } from '../../utils/clientModeration';
import type { StudioPdfDocumentSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  buildMonthlyClosingCsv,
  buildMonthlyClosingCsvFilename,
  type MonthlyClosingReport,
} from '../../utils/retentionAndClosing';
import { formatDateBR, formatStudioTimestampBR } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';

interface AdminMonthlyClosingPanelProps {
  readonly isDesktop: boolean;
  readonly initialDateIso?: string;
}

const MONTH_OPTIONS = [
  { value: 1, label: 'Janeiro' },
  { value: 2, label: 'Fevereiro' },
  { value: 3, label: 'Março' },
  { value: 4, label: 'Abril' },
  { value: 5, label: 'Maio' },
  { value: 6, label: 'Junho' },
  { value: 7, label: 'Julho' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Setembro' },
  { value: 10, label: 'Outubro' },
  { value: 11, label: 'Novembro' },
  { value: 12, label: 'Dezembro' },
] as const;

function parseInitialYearMonth(iso?: string): { year: number; month: number } {
  if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m] = iso.split('-').map(Number);
    if (y >= 2020 && y <= 2100 && m >= 1 && m <= 12) {
      return { year: y, month: m };
    }
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

function buildMonthlyClosingPdfSpec(
  report: MonthlyClosingReport,
): StudioPdfDocumentSpec {
  const safeTotals = report.totals ?? {
    total_services_income: 0,
    total_manual_income: 0,
    total_income: 0,
    total_expenses: 0,
    net_profit: 0,
    total_pending: 0,
    appointments_completed_count: 0,
  };
  const safePaymentMethods = Array.isArray(report.by_payment_method)
    ? report.by_payment_method
    : [];
  const safeExpenseCategories = Array.isArray(report.expenses_by_category)
    ? report.expenses_by_category
    : [];
  const safeLedgerRows = Array.isArray(report.ledger_rows)
    ? report.ledger_rows
    : [];

  const monthLabel =
    MONTH_OPTIONS.find((m) => m.value === report.month)?.label ??
    String(report.month ?? 1).padStart(2, '0');
  const mm = String(report.month ?? 1).padStart(2, '0');
  const filename = `Fechamento_Mariane_Quintiliano_${report.year}_${mm}.pdf`;

  return {
    filename,
    categoryBadge: 'FECHAMENTO MENSAL CONTÁBIL',
    title: `Fechamento Mensal — ${monthLabel} / ${report.year}`,
    subtitle: `${report.studio_name || 'Mariane Quintiliano - Nail Designer'} · Período: ${formatDateBR(report.period_start)} a ${formatDateBR(report.period_end)}`,
    protocol: `MQ-FECH-${report.year}${mm}`,
    issuedAtLabel: formatStudioTimestampBR(new Date()),
    orientation: 'portrait',
    kpis: [
      {
        label: 'Total de Entradas',
        value: formatPriceBRL(safeTotals.total_income),
        helper: `Serviços: ${formatPriceBRL(safeTotals.total_services_income)} · Avulsas: ${formatPriceBRL(safeTotals.total_manual_income)}`,
        tone: 'emerald',
      },
      {
        label: 'Total de Saídas',
        value: formatPriceBRL(safeTotals.total_expenses),
        helper: `${safeExpenseCategories.length} categoria(s) de despesa`,
        tone: 'red',
      },
      {
        label: 'Lucro Líquido Estimado',
        value: formatPriceBRL(safeTotals.net_profit),
        helper: `${safeTotals.appointments_completed_count} atendimento(s) concluído(s)`,
        tone: 'gold',
      },
      {
        label: 'Total Pendente',
        value: formatPriceBRL(safeTotals.total_pending),
        helper: 'Valores em aberto no período',
        tone: 'amber',
      },
    ],
    sections: [
      {
        kind: 'table',
        title: 'Resumo por Forma de Pagamento',
        subtitle: 'Recebimentos conciliados no período selecionado',
        columns: ['Forma de Pagamento', 'Quantidade', 'Total Recebido'],
        rows: safePaymentMethods.map((item) => [
          item.label || 'Não informado',
          String(item.count ?? 0),
          formatPriceBRL(item.total),
        ]),
        rightAlignedColumns: [1, 2],
        emptyMessage: 'Nenhum recebimento registrado neste mês.',
      },
      {
        kind: 'table',
        title: 'Despesas por Categoria',
        subtitle: 'Saídas operacionais e insumos lançados no livro caixa',
        columns: ['Categoria', 'Quantidade', 'Total de Saídas'],
        rows: safeExpenseCategories.map((item) => [
          item.category || 'Outros',
          String(item.count ?? 0),
          formatPriceBRL(item.total),
        ]),
        rightAlignedColumns: [1, 2],
        emptyMessage: 'Nenhuma despesa registrada neste mês.',
      },
      {
        kind: 'table',
        title: 'Lançamentos Detalhados do Mês',
        subtitle: `${safeLedgerRows.length} registro(s) contábeis no período`,
        columns: ['Data', 'Fluxo', 'Descrição', 'Cliente', 'Forma', 'Valor'],
        rows: safeLedgerRows.map((row) => [
          formatDateBR(row.date),
          row.flow === 'expense' ? 'Saída' : 'Entrada',
          row.description || 'Lançamento',
          row.row_type === 'service_payment'
            ? resolveArchivedClientName(row, 'Cliente arquivado')
            : resolveArchivedClientName(row, '') || '—',
          row.method || '—',
          `${row.flow === 'expense' ? '- ' : '+ '}${formatPriceBRL(row.amount)}`,
        ]),
        rightAlignedColumns: [5],
        emptyMessage: 'Nenhum lançamento financeiro registrado no mês selecionado.',
      },
    ],
    footerNote:
      'Documento gerado automaticamente pelo Livro Caixa do estúdio Mariane Quintiliano — Nail Designer para conferência gerencial e contabilidade.',
  };
}

export function AdminMonthlyClosingPanel({
  isDesktop,
  initialDateIso,
}: AdminMonthlyClosingPanelProps) {
  const initial = useMemo(
    () => parseInitialYearMonth(initialDateIso),
    [initialDateIso],
  );
  const [year, setYear] = useState<number>(initial.year);
  const [month, setMonth] = useState<number>(initial.month);
  const [report, setReport] = useState<MonthlyClosingReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [exportingCsv, setExportingCsv] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [yearOptions, setYearOptions] = useState<number[]>(() => {
    const now = new Date();
    const baseYear = now.getFullYear();
    const smartMax = now.getMonth() + 1 >= 9 ? baseYear + 1 : baseYear;
    return Array.from(
      { length: smartMax - (baseYear - 2) + 1 },
      (_, i) => smartMax - i,
    );
  });

  useEffect(() => {
    let cancelled = false;
    void fetchAdminAvailableClosingYears()
      .then((available) => {
        if (cancelled || available.years.length === 0) return;
        setYearOptions(available.years);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const loadReport = useCallback(async (targetYear: number, targetMonth: number) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchAdminMonthlyClosing(targetYear, targetMonth);
      setReport(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o fechamento mensal.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport(year, month);
  }, [year, month, loadReport]);

  const selectedMonthLabel =
    MONTH_OPTIONS.find((item) => item.value === month)?.label ??
    String(month).padStart(2, '0');

  const safeTotals = report?.totals ?? {
    total_services_income: 0,
    total_manual_income: 0,
    total_income: 0,
    total_expenses: 0,
    net_profit: 0,
    total_pending: 0,
    appointments_completed_count: 0,
  };
  const safePaymentMethods = Array.isArray(report?.by_payment_method)
    ? report.by_payment_method
    : [];
  const safeExpenseCategories = Array.isArray(report?.expenses_by_category)
    ? report.expenses_by_category
    : [];
  const safeLedgerRows = Array.isArray(report?.ledger_rows)
    ? report.ledger_rows
    : [];

  const handleExportCsv = () => {
    if (!report || exportingCsv) return;
    setExportingCsv(true);
    try {
      const csv = buildMonthlyClosingCsv(report);
      const filename = buildMonthlyClosingCsvFilename(report.year, report.month);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.success(`CSV contábil exportado (${filename}).`);
    } catch {
      toast.error('Não foi possível exportar o arquivo CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleExportPdf = () => {
    if (!report || exportingPdf) return;
    setExportingPdf(true);
    try {
      const spec = buildMonthlyClosingPdfSpec(report);
      const result = downloadStudioPdf(spec);
      toast.success(`PDF contábil gerado com sucesso (${result.filename}).`);
    } catch {
      toast.error('Não foi possível gerar o PDF contábil.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handlePrintA4 = () => {
    if (!report) return;
    document.body.classList.add('mq-printing-closing');
    const cleanup = () => {
      document.body.classList.remove('mq-printing-closing');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    window.setTimeout(cleanup, 1500);
  };

  return (
    <div
      data-testid="admin-monthly-closing-panel"
      className="flex flex-col gap-3 pb-2"
    >
      {/* Seletor de Mês/Ano + Botões 1-Clique CSV e PDF */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-mq-gold/45 bg-mq-black p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full flex-nowrap items-center gap-1.5 sm:w-auto sm:gap-2">
          <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold sm:flex">
            <CalendarRange size={16} aria-hidden="true" />
          </span>

          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 sm:flex-none">
            <select
              aria-label="Selecionar mês do fechamento"
              data-testid="monthly-closing-month-select"
              value={month}
              onChange={(e) => setMonth(Number(e.target.value))}
              className="h-9 min-w-0 flex-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-white focus:border-mq-gold focus:outline-none sm:flex-none"
            >
              {MONTH_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Selecionar ano do fechamento"
              data-testid="monthly-closing-year-select"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="h-9 shrink-0 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs font-semibold text-mq-white focus:border-mq-gold focus:outline-none"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                void loadReport(year, month);
              }}
              disabled={loading}
              aria-label="Recarregar fechamento mensal"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                className={loading ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="flex w-full flex-nowrap items-center gap-1.5 sm:w-auto">
          <button
            type="button"
            data-testid="monthly-closing-export-csv-btn"
            disabled={loading || !report || exportingCsv}
            onClick={handleExportCsv}
            className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/55 bg-emerald-950/35 px-2.5 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500 hover:text-mq-black disabled:opacity-50 whitespace-nowrap sm:flex-none sm:px-3"
          >
            {exportingCsv ? (
              <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <FileSpreadsheet size={14} className="shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">Exportar CSV Contábil</span>
          </button>

          <button
            type="button"
            data-testid="monthly-closing-export-pdf-btn"
            disabled={loading || !report || exportingPdf}
            onClick={handleExportPdf}
            className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap sm:flex-none sm:px-3.5"
          >
            {exportingPdf ? (
              <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Download size={14} className="shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">Exportar PDF Contábil</span>
          </button>

          {isDesktop && (
            <button
              type="button"
              data-testid="monthly-closing-print-btn"
              disabled={loading || !report}
              onClick={handlePrintA4}
              aria-label="Imprimir fechamento mensal em A4"
              title="Imprimir folha A4 contábil"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
            >
              <Printer size={13} aria-hidden="true" />
              <span>Imprimir</span>
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {loading || !report ? (
        <div className="flex min-h-[220px] items-center justify-center gap-2 rounded-xl border border-mq-border bg-mq-black/60 text-xs text-mq-muted">
          <Loader2 size={16} className="animate-spin text-mq-gold" aria-hidden="true" />
          <span>Consolidando fechamento mensal de {selectedMonthLabel}/{year}...</span>
        </div>
      ) : (
        <div className="mq-print-closing-root space-y-3">
          {/* Cabeçalho visível apenas na impressão A4 */}
          <div className="hidden border-b-2 border-neutral-800 pb-3 mq-print-only">
            <h1 className="text-lg font-bold text-neutral-900">
              {report.studio_name || 'Mariane Quintiliano — Nail Designer'}
            </h1>
            <p className="text-xs text-neutral-700">
              Fechamento Mensal Contábil · {selectedMonthLabel}/{report.year} (
              {formatDateBR(report.period_start)} a {formatDateBR(report.period_end)})
            </p>
          </div>

          {/* 1. Resumo Executivo (4 KPIs) */}
          <section
            aria-label="Resumo executivo do mês"
            className="grid grid-cols-2 gap-2 lg:grid-cols-4"
          >
            <article className="rounded-xl border border-mq-border bg-mq-black p-3">
              <div className="flex items-center justify-between text-[11px] text-mq-muted">
                <span>Total de Entradas</span>
                <ArrowUpCircle size={14} className="text-emerald-400" aria-hidden="true" />
              </div>
              <p
                data-testid="closing-total-income"
                className="mt-1 font-mono text-base font-bold text-emerald-400 tabular-nums lg:text-lg"
              >
                {formatPriceBRL(safeTotals.total_income)}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
                Serv.: {formatPriceBRL(safeTotals.total_services_income)} · Man.:{' '}
                {formatPriceBRL(safeTotals.total_manual_income)}
              </p>
            </article>

            <article className="rounded-xl border border-mq-border bg-mq-black p-3">
              <div className="flex items-center justify-between text-[11px] text-mq-muted">
                <span>Total de Saídas</span>
                <ArrowDownCircle size={14} className="text-red-300" aria-hidden="true" />
              </div>
              <p
                data-testid="closing-total-expenses"
                className="mt-1 font-mono text-base font-bold text-red-300 tabular-nums lg:text-lg"
              >
                {formatPriceBRL(safeTotals.total_expenses)}
              </p>
              <p className="mt-0.5 text-[10px] text-mq-muted">
                {safeExpenseCategories.length} categoria(s) de despesa
              </p>
            </article>

            <article className="rounded-xl border border-mq-gold/60 bg-mq-black p-3">
              <div className="flex items-center justify-between text-[11px] text-mq-gold">
                <span>Lucro Líquido Estimado</span>
                <Wallet size={14} className="text-mq-gold" aria-hidden="true" />
              </div>
              <p
                data-testid="closing-net-profit"
                className="mt-1 font-mono text-base font-bold text-mq-gold tabular-nums lg:text-lg"
              >
                {formatPriceBRL(safeTotals.net_profit)}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
                {safeTotals.appointments_completed_count} atendimento(s) concluído(s)
              </p>
            </article>

            <article className="rounded-xl border border-amber-400/45 bg-mq-black p-3">
              <div className="flex items-center justify-between text-[11px] text-amber-200">
                <span>Total Pendente</span>
                <Clock size={14} className="text-amber-300" aria-hidden="true" />
              </div>
              <p
                data-testid="closing-total-pending"
                className="mt-1 font-mono text-base font-bold text-amber-300 tabular-nums lg:text-lg"
              >
                {formatPriceBRL(safeTotals.total_pending)}
              </p>
              <p className="mt-0.5 text-[10px] text-mq-muted">
                Período {report.period_label || `${selectedMonthLabel}/${year}`}
              </p>
            </article>
          </section>

          {/* 2. Resumo por Forma de Pagamento + Despesas por Categoria */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section
              aria-label="Resumo por forma de pagamento"
              className="rounded-xl border border-mq-border bg-mq-black p-3.5"
            >
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                <Landmark size={13} aria-hidden="true" />
                <span>Resumo por Forma de Pagamento</span>
              </h3>
              {safePaymentMethods.length === 0 ? (
                <p className="mt-2.5 text-xs text-mq-muted">
                  Nenhum recebimento conciliado neste período.
                </p>
              ) : (
                <div className="mt-2.5 divide-y divide-mq-border/60 text-xs">
                  {safePaymentMethods.map((item) => (
                    <div
                      key={item.method}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-mq-white">
                          {item.label}
                        </span>
                        <span className="ml-2 text-[11px] text-mq-muted">
                          ({item.count} lançamento{item.count === 1 ? '' : 's'})
                        </span>
                      </div>
                      <span className="font-mono font-semibold text-emerald-400 tabular-nums">
                        {formatPriceBRL(item.total)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section
              aria-label="Despesas por categoria"
              className="rounded-xl border border-mq-border bg-mq-black p-3.5"
            >
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-mq-gold">
                <FileText size={13} aria-hidden="true" />
                <span>Despesas por Categoria</span>
              </h3>
              {safeExpenseCategories.length === 0 ? (
                <p className="mt-2.5 text-xs text-mq-muted">
                  Nenhuma despesa registrada neste mês.
                </p>
              ) : (
                <div className="mt-2.5 divide-y divide-mq-border/60 text-xs">
                  {safeExpenseCategories.map((item) => (
                    <div
                      key={item.category}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-mq-white">
                          {item.category}
                        </span>
                        <span className="ml-2 text-[11px] text-mq-muted">
                          ({item.count} lançamento{item.count === 1 ? '' : 's'})
                        </span>
                      </div>
                      <span className="font-mono font-semibold text-red-300 tabular-nums">
                        {formatPriceBRL(item.total)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* 3. Lançamentos Detalhados do Mês */}
          <section
            aria-label="Lançamentos detalhados do mês"
            className="overflow-hidden rounded-xl border border-mq-border bg-mq-black"
          >
            <header className="flex items-center justify-between gap-2 border-b border-mq-border px-3.5 py-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-mq-gold">
                Lançamentos Detalhados do Mês ({safeLedgerRows.length})
              </h3>
              <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                {formatDateBR(report.period_start)} – {formatDateBR(report.period_end)}
              </span>
            </header>

            {safeLedgerRows.length === 0 ? (
              <p className="p-4 text-center text-xs text-mq-muted">
                Nenhum lançamento financeiro encontrado em {selectedMonthLabel}/{report.year}.
              </p>
            ) : isDesktop ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-mq-border bg-mq-charcoal/70 text-[10px] font-semibold uppercase text-mq-muted">
                    <tr>
                      <th className="px-3 py-2">Data</th>
                      <th className="px-3 py-2">Descrição</th>
                      <th className="px-3 py-2">Cliente / Categoria</th>
                      <th className="px-3 py-2">Forma</th>
                      <th className="px-3 py-2">Recibo</th>
                      <th className="px-3 py-2 text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-mq-border/60">
                    {safeLedgerRows.map((row) => {
                      const isExpense = row.flow === 'expense';
                      return (
                        <tr
                          key={`${row.row_type}-${row.entry_id}`}
                          className="hover:bg-mq-charcoal/40"
                        >
                          <td className="px-3 py-2 font-mono text-[11px] text-mq-muted tabular-nums whitespace-nowrap">
                            {formatDateBR(row.date)}
                          </td>
                          <td className="px-3 py-2 font-medium text-mq-white">
                            {row.description}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-mq-muted">
                            {(() => {
                              const resolvedClient =
                                row.row_type === 'service_payment'
                                  ? resolveArchivedClientName(row, 'Cliente arquivado')
                                  : resolveArchivedClientName(row, '');
                              return resolvedClient ? `${resolvedClient} · ` : '';
                            })()}
                            {row.category}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-mq-white/90 whitespace-nowrap">
                            {row.method}
                          </td>
                          <td className="px-3 py-2 font-mono text-[10px] text-mq-muted whitespace-nowrap">
                            {row.receipt_code ?? '—'}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                              isExpense ? 'text-red-300' : 'text-emerald-400'
                            }`}
                          >
                            {isExpense ? '- ' : '+ '}
                            {formatPriceBRL(row.amount)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="divide-y divide-mq-border/60">
                {safeLedgerRows.map((row) => {
                  const isExpense = row.flow === 'expense';
                  return (
                    <div
                      key={`${row.row_type}-${row.entry_id}`}
                      className="flex items-start justify-between gap-2 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-mq-white">
                          {row.description}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-mq-muted">
                          {formatDateBR(row.date)} ·{' '}
                          {row.row_type === 'service_payment'
                            ? resolveArchivedClientName(row, 'Cliente arquivado')
                            : resolveArchivedClientName(row, '') || row.category}{' '}
                          · {row.method}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                          isExpense ? 'text-red-300' : 'text-emerald-400'
                        }`}
                      >
                        {isExpense ? '- ' : '+ '}
                        {formatPriceBRL(row.amount)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
