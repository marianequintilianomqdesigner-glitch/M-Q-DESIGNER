import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SmartScreenGate, TableListSkeleton } from '../ui/ScreenSkeleton';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useFinancialSync } from '../../hooks/useFinancialSync';
import { useStudioClock } from '../../hooks/useStudioClock';
import { loadArchives } from '../../services/archivesService';
import {
  fetchAdminAppointments,
  fetchAdminPreRegisteredClients,
} from '../../services/appointmentsService';
import { fetchAdminCatalog } from '../../services/catalogService';
import { fetchAdminCashFlow, fetchAdminCrm } from '../../services/financeService';
import { fetchInventory } from '../../services/inventoryService';
import {
  fetchAdminLoyaltyAndPromotions,
  fetchAdminMonthlyGoals,
  fetchAdminReviews,
  saveAdminMonthlyGoal,
  toggleAdminReviewVisibility,
} from '../../services/loyaltyAdminService';
import { upsertAdminGoalRpc } from '../../services/clientExperienceService';
import {
  fetchAdminReportsData,
  peekCachedReportsData,
  type ReportsRawPayload,
} from '../../services/reportsService';
import { formatPriceBRL } from '../../utils/catalog';
import {
  computeConsolidatedCashSummary,
  computePaymentMethodBreakdown,
} from '../../utils/crmFinance';
import {
  buildAgendaModuleCsv,
  buildArchivesModuleCsv,
  buildCashFlowModuleCsv,
  buildClientsModuleCsv,
  buildFullSystemExecutivePdfSpec,
  buildGoalsModuleCsv,
  buildGoalsPdfSpec,
  buildInventoryModuleCsv,
  buildLoyaltyModuleCsv,
  buildLoyaltyPromotionsPdfSpec,
  buildReviewsModuleCsv,
  buildReviewsPdfSpec,
  buildServicesCatalogPdfSpec,
  buildServicesModuleCsv,
  REPORT_MODULES,
  type ReportModuleId,
} from '../../utils/moduleReportsEngine';
import {
  buildAgendaSchedulePdfSpec,
  buildArchivesListPdfSpec,
  buildCashFlowLedgerPdfSpec,
  buildConsolidatedReportPdfSpec,
  buildCrmDirectoryPdfSpec,
  buildInventoryPdfSpec,
  type StudioPdfDocumentSpec,
} from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import { buildConsolidatedReportCsv } from '../../utils/loyaltyCampaigns';
import {
  aggregateConsolidatedReport,
  REPORT_PERIOD_LABELS,
  type ReportBucketPoint,
  type ReportPeriod,
} from '../../utils/reportsAnalytics';
import { formatDateBR } from '../../utils/scheduling';
import {
  ReportModulePanel,
  type ModuleReportDatasets,
} from './ReportModuleCharts';

interface AdminReportsViewProps {
  readonly sessionToken?: string | null;
}

const PERIOD_OPTIONS: readonly ReportPeriod[] = [
  'monthly',
  'quarterly',
  'annual',
];

const DONUT_COLORS = ['#D4AF55', '#E7D192', '#8B857C'] as const;

function downloadCsvFile(csvContent: string, filename: string): void {
  const safeName = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function AdminReportsView({ sessionToken = null }: AdminReportsViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const clock = useStudioClock(30_000);
  const initialCached = useMemo(() => peekCachedReportsData(), []);

  const [activeModule, setActiveModule] = useState<ReportModuleId>('consolidated');
  const [rawData, setRawData] = useState<ReportsRawPayload | null>(
    () => initialCached ?? null,
  );
  const [datasets, setDatasets] = useState<ModuleReportDatasets>({});
  const hasRawDataRef = useRef<boolean>(Boolean(initialCached));
  const datasetsRef = useRef<ModuleReportDatasets>({});
  const [period, setPeriod] = useState<ReportPeriod>('monthly');
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [exportingAll, setExportingAll] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [focusedBucketKey, setFocusedBucketKey] = useState<string | null>(null);
  const [quickRevGoal, setQuickRevGoal] = useState<string>('');
  const [quickAptGoal, setQuickAptGoal] = useState<string>('');
  const [savingQuickGoal, setSavingQuickGoal] = useState<boolean>(false);
  const [togglingReviewId, setTogglingReviewId] = useState<string | null>(null);

  useAutoDismiss(exportNotice, () => setExportNotice(null), 5000);
  useAutoDismiss(error, () => setError(null), 6000);

  const loadConsolidated = useCallback(
    async (forceRefresh = false) => {
      if (!forceRefresh && !hasRawDataRef.current) setLoading(true);
      setError(null);
      try {
        const res = await fetchAdminReportsData(sessionToken, { forceRefresh });
        hasRawDataRef.current = true;
        setRawData(res);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os relatórios consolidados.',
        );
      } finally {
        setLoading(false);
      }
    },
    [sessionToken],
  );

  const loadModuleDataset = useCallback(
    async (
      moduleId: ReportModuleId,
      forceRefresh = false,
    ): Promise<ModuleReportDatasets> => {
      if (moduleId === 'consolidated') {
        await loadConsolidated(forceRefresh);
        return datasetsRef.current;
      }

      if (!forceRefresh && datasetsRef.current[moduleId]) {
        return datasetsRef.current;
      }

      setLoading(true);
      setError(null);
      try {
        let patch: Partial<ModuleReportDatasets> = {};

        if (moduleId === 'cash') {
          const cashPayload = await fetchAdminCashFlow(
            clock.todayIso,
            sessionToken,
            { force: forceRefresh },
          );
          const overallSummary = computeConsolidatedCashSummary(
            cashPayload.transactions,
            cashPayload.payments,
          );
          const paymentBreakdown = computePaymentMethodBreakdown(
            cashPayload.payments,
          );
          patch = {
            cash: {
              date: cashPayload.date,
              dailySummary: cashPayload.dailySummary,
              overallSummary,
              forecastSummary: cashPayload.forecastSummary,
              paymentBreakdown,
              payments: cashPayload.payments,
              transactions: cashPayload.transactions,
            },
          };
        } else if (moduleId === 'clients') {
          const [crmPayload, preList] = await Promise.all([
            fetchAdminCrm(sessionToken, { force: forceRefresh }),
            fetchAdminPreRegisteredClients(sessionToken),
          ]);
          patch = {
            clients: {
              clients: crmPayload.clients,
              preRegistered: preList,
            },
          };
        } else if (moduleId === 'agenda') {
          const agendaPayload = await fetchAdminAppointments(sessionToken, {
            forceRefresh,
          });
          patch = {
            agenda: {
              appointments: agendaPayload.appointments,
            },
          };
        } else if (moduleId === 'services') {
          const catalogPayload = await fetchAdminCatalog(sessionToken, {
            forceRefresh,
          });
          patch = {
            services: {
              services: catalogPayload.services,
            },
          };
        } else if (moduleId === 'inventory') {
          const invPayload = await fetchInventory(sessionToken);
          patch = {
            inventory: {
              items: invPayload.items,
              movements: invPayload.movements,
            },
          };
        } else if (moduleId === 'loyalty') {
          const loyaltyPayload = await fetchAdminLoyaltyAndPromotions(sessionToken);
          patch = {
            loyalty: loyaltyPayload,
          };
        } else if (moduleId === 'reviews') {
          const reviewsPayload = await fetchAdminReviews(sessionToken);
          patch = {
            reviews: reviewsPayload,
          };
        } else if (moduleId === 'goals') {
          const monthKey = clock.todayIso.slice(0, 7);
          const goalsPayload = await fetchAdminMonthlyGoals(monthKey, sessionToken);
          setQuickRevGoal(
            goalsPayload.goal && goalsPayload.goal.revenueGoal > 0
              ? String(goalsPayload.goal.revenueGoal)
              : '',
          );
          setQuickAptGoal(
            goalsPayload.goal && goalsPayload.goal.appointmentsGoal > 0
              ? String(goalsPayload.goal.appointmentsGoal)
              : '',
          );
          patch = {
            goals: {
              monthKey: goalsPayload.monthKey,
              progress: goalsPayload.progress,
              goals: goalsPayload.goals,
            },
          };
        } else if (moduleId === 'archives') {
          const archPayload = await loadArchives(
            { isStaff: true, sessionToken },
            { category: 'all', limit: 200 },
          );
          patch = {
            archives: {
              items: archPayload.items,
            },
          };
        }

        const next = { ...datasetsRef.current, ...patch };
        datasetsRef.current = next;
        setDatasets(next);
        return next;
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os dados deste módulo.',
        );
        return datasetsRef.current;
      } finally {
        setLoading(false);
      }
    },
    [clock.todayIso, loadConsolidated, sessionToken],
  );

  useEffect(() => {
    void loadModuleDataset(activeModule, false);
  }, [activeModule, loadModuleDataset, clock.todayIso]);

  useFinancialSync({
    enabled: true,
    onRefresh: () => {
      void loadModuleDataset(activeModule, true);
    },
  });

  const report = useMemo(() => {
    return aggregateConsolidatedReport(
      {
        appointments: rawData?.appointments ?? [],
        payments: rawData?.payments ?? [],
        cashTransactions: rawData?.cashTransactions ?? [],
      },
      period,
    );
  }, [rawData, period, clock.todayIso]);

  const focusedBucket: ReportBucketPoint | null = useMemo(() => {
    if (!report.buckets.length) return null;
    if (focusedBucketKey) {
      const found = report.buckets.find((b) => b.key === focusedBucketKey);
      if (found) return found;
    }
    return report.buckets[report.buckets.length - 1] ?? null;
  }, [report.buckets, focusedBucketKey]);

  const activeModuleMeta = useMemo(
    () =>
      REPORT_MODULES.find((m) => m.id === activeModule) ?? REPORT_MODULES[0]!,
    [activeModule],
  );

  const handleExportPdf = async () => {
    const currentDatasets =
      activeModule === 'consolidated'
        ? datasetsRef.current
        : await loadModuleDataset(activeModule, false);

    let spec: StudioPdfDocumentSpec | null = null;

    if (activeModule === 'consolidated') {
      spec = buildConsolidatedReportPdfSpec(report);
    } else if (activeModule === 'cash' && currentDatasets.cash) {
      spec = buildCashFlowLedgerPdfSpec({
        selectedDate: currentDatasets.cash.date,
        dailySummary: currentDatasets.cash.dailySummary,
        overallSummary: currentDatasets.cash.overallSummary,
        forecastSummary: currentDatasets.cash.forecastSummary,
        paymentBreakdown: currentDatasets.cash.paymentBreakdown,
        payments: currentDatasets.cash.payments,
        transactions: currentDatasets.cash.transactions,
        scope: 'all',
      });
    } else if (activeModule === 'clients' && currentDatasets.clients) {
      spec = buildCrmDirectoryPdfSpec(
        currentDatasets.clients.clients,
        currentDatasets.clients.preRegistered,
        'Relatório completo de clientes (CRM)',
      );
    } else if (activeModule === 'agenda' && currentDatasets.agenda) {
      spec = buildAgendaSchedulePdfSpec(
        currentDatasets.agenda.appointments,
        'Base completa da agenda de atendimentos',
      );
    } else if (activeModule === 'services' && currentDatasets.services) {
      spec = buildServicesCatalogPdfSpec(currentDatasets.services.services);
    } else if (activeModule === 'inventory' && currentDatasets.inventory) {
      spec = buildInventoryPdfSpec(
        currentDatasets.inventory.items,
        currentDatasets.inventory.movements,
      );
    } else if (activeModule === 'loyalty' && currentDatasets.loyalty) {
      spec = buildLoyaltyPromotionsPdfSpec(currentDatasets.loyalty);
    } else if (activeModule === 'reviews' && currentDatasets.reviews) {
      spec = buildReviewsPdfSpec(
        currentDatasets.reviews.reviews,
        currentDatasets.reviews.summary,
      );
    } else if (activeModule === 'goals' && currentDatasets.goals) {
      spec = buildGoalsPdfSpec(currentDatasets.goals);
    } else if (activeModule === 'archives' && currentDatasets.archives) {
      spec = buildArchivesListPdfSpec(
        currentDatasets.archives.items,
        'Histórico consolidado de arquivos do sistema',
      );
    }

    if (!spec) {
      setError('Aguarde o carregamento dos dados do módulo para gerar o PDF.');
      return;
    }

    const result = downloadStudioPdf(spec);
    setExportNotice(
      `PDF de ${activeModuleMeta.label} gerado com gráficos (${result.filename}).`,
    );
  };

  const handleExportFullSystemPdf = async () => {
    setExportingAll(true);
    setError(null);
    try {
      const monthKey = clock.todayIso.slice(0, 7);
      const [cashRes, crmRes, preRes, catalogRes, invRes, loyaltyRes, reviewsRes, goalsRes, archRes] =
        await Promise.allSettled([
          fetchAdminCashFlow(clock.todayIso, sessionToken),
          fetchAdminCrm(sessionToken),
          fetchAdminPreRegisteredClients(sessionToken),
          fetchAdminCatalog(sessionToken),
          fetchInventory(sessionToken),
          fetchAdminLoyaltyAndPromotions(sessionToken),
          fetchAdminReviews(sessionToken),
          fetchAdminMonthlyGoals(monthKey, sessionToken),
          loadArchives({ isStaff: true, sessionToken }, { category: 'all', limit: 200 }),
        ]);

      const spec = buildFullSystemExecutivePdfSpec({
        consolidated: report,
        cash:
          cashRes.status === 'fulfilled'
            ? {
                overallSummary: computeConsolidatedCashSummary(
                  cashRes.value.transactions,
                  cashRes.value.payments,
                ),
                forecastSummary: cashRes.value.forecastSummary,
                paymentBreakdown: computePaymentMethodBreakdown(
                  cashRes.value.payments,
                ),
              }
            : undefined,
        clients:
          crmRes.status === 'fulfilled'
            ? {
                clients: crmRes.value.clients,
                preRegistered: preRes.status === 'fulfilled' ? preRes.value : [],
              }
            : undefined,
        services:
          catalogRes.status === 'fulfilled' ? catalogRes.value.services : undefined,
        inventory: invRes.status === 'fulfilled' ? invRes.value.items : undefined,
        loyalty: loyaltyRes.status === 'fulfilled' ? loyaltyRes.value : undefined,
        reviews: reviewsRes.status === 'fulfilled' ? reviewsRes.value.summary : undefined,
        goals: goalsRes.status === 'fulfilled' ? goalsRes.value.progress : undefined,
        archivesCount:
          archRes.status === 'fulfilled' ? archRes.value.items.length : undefined,
      });

      const result = downloadStudioPdf(spec);
      setExportNotice(
        `Relatório Executivo Completo (todos os módulos com gráficos) emitido em PDF (${result.filename}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o relatório completo.',
      );
    } finally {
      setExportingAll(false);
    }
  };

  const handleExportCsv = async () => {
    const currentDatasets =
      activeModule === 'consolidated'
        ? datasetsRef.current
        : await loadModuleDataset(activeModule, false);

    let csvContent: string | null = null;
    let filename = `relatorio-${activeModule}-${clock.todayIso}.csv`;

    if (activeModule === 'consolidated') {
      csvContent = buildConsolidatedReportCsv(report);
      filename = `relatorio-${period}-${report.startDate}-a-${report.endDate}.csv`;
    } else if (activeModule === 'cash' && currentDatasets.cash) {
      csvContent = buildCashFlowModuleCsv({
        payments: currentDatasets.cash.payments,
        transactions: currentDatasets.cash.transactions,
        summary: currentDatasets.cash.overallSummary,
      });
      filename = `caixa-fluxo-${clock.todayIso}.csv`;
    } else if (activeModule === 'clients' && currentDatasets.clients) {
      csvContent = buildClientsModuleCsv(
        currentDatasets.clients.clients,
        currentDatasets.clients.preRegistered,
      );
      filename = `clientes-crm-${clock.todayIso}.csv`;
    } else if (activeModule === 'agenda' && currentDatasets.agenda) {
      csvContent = buildAgendaModuleCsv(currentDatasets.agenda.appointments);
      filename = `agenda-atendimentos-${clock.todayIso}.csv`;
    } else if (activeModule === 'services' && currentDatasets.services) {
      csvContent = buildServicesModuleCsv(currentDatasets.services.services);
      filename = `catalogo-servicos-${clock.todayIso}.csv`;
    } else if (activeModule === 'inventory' && currentDatasets.inventory) {
      csvContent = buildInventoryModuleCsv(currentDatasets.inventory.items);
      filename = `estoque-insumos-${clock.todayIso}.csv`;
    } else if (activeModule === 'loyalty' && currentDatasets.loyalty) {
      csvContent = buildLoyaltyModuleCsv(currentDatasets.loyalty);
      filename = `fidelizacao-promocoes-${clock.todayIso}.csv`;
    } else if (activeModule === 'reviews' && currentDatasets.reviews) {
      csvContent = buildReviewsModuleCsv(currentDatasets.reviews.reviews);
      filename = `avaliacoes-clientes-${clock.todayIso}.csv`;
    } else if (activeModule === 'goals' && currentDatasets.goals) {
      csvContent = buildGoalsModuleCsv(currentDatasets.goals);
      filename = `metas-mensais-${currentDatasets.goals.monthKey}.csv`;
    } else if (activeModule === 'archives' && currentDatasets.archives) {
      csvContent = buildArchivesModuleCsv(currentDatasets.archives.items);
      filename = `arquivos-sistema-${clock.todayIso}.csv`;
    }

    if (!csvContent) {
      setError('Aguarde o carregamento dos dados do módulo para exportar CSV.');
      return;
    }

    downloadCsvFile(csvContent, filename);
    setExportNotice(
      `Planilha CSV de ${activeModuleMeta.label} exportada (${filename}).`,
    );
  };

  // Cálculo de geometria SVG do gráfico principal (Receitas x Despesas)
  const chartGeom = useMemo(() => {
    const width = 640;
    const height = 210;
    const padLeft = 56;
    const padRight = 18;
    const padTop = 16;
    const padBottom = 34;
    const innerW = width - padLeft - padRight;
    const innerH = height - padTop - padBottom;

    const maxVal = Math.max(
      100,
      ...report.buckets.map((b) => Math.max(b.revenue, b.expense)),
    );
    const niceMax = Math.ceil(maxVal / 100) * 100;
    const count = Math.max(1, report.buckets.length);
    const groupW = innerW / count;
    const barW = Math.min(26, Math.max(7, groupW * 0.32));

    const yFor = (val: number) =>
      padTop + innerH - (Math.max(0, val) / niceMax) * innerH;

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      value: Math.round(niceMax * ratio),
      y: padTop + innerH - ratio * innerH,
    }));

    const points = report.buckets.map((bucket, idx) => {
      const centerX = padLeft + idx * groupW + groupW / 2;
      const revY = yFor(bucket.revenue);
      const expY = yFor(bucket.expense);
      const netY = yFor(Math.max(0, bucket.net));
      return {
        bucket,
        centerX,
        revX: centerX - barW - 2,
        revY,
        revH: Math.max(2, padTop + innerH - revY),
        expX: centerX + 2,
        expY,
        expH: Math.max(2, padTop + innerH - expY),
        netY,
      };
    });

    const netPolyline = points
      .map((pt) => `${pt.centerX.toFixed(1)},${pt.netY.toFixed(1)}`)
      .join(' ');

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      padBottom,
      innerH,
      barW,
      ticks,
      points,
      netPolyline,
    };
  }, [report.buckets]);

  // Geometria SVG do Donut de Formas de Pagamento
  const donutSegments = useMemo(() => {
    const radius = 47;
    const circumference = 2 * Math.PI * radius;
    const total = report.paymentMethods.reduce((acc, m) => acc + m.total, 0);
    let offset = 0;

    return report.paymentMethods.map((m, idx) => {
      const ratio = total > 0 ? m.total / total : 0;
      const dash = ratio * circumference;
      const seg = {
        ...m,
        color: DONUT_COLORS[idx % DONUT_COLORS.length],
        dasharray: `${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}`,
        dashoffset: -offset,
      };
      offset += dash;
      return seg;
    });
  }, [report.paymentMethods]);

  if (loading && !hasRawDataRef.current && !rawData) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<TableListSkeleton rows={6} />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="admin-reports-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho fixo com seletor de período e exportação PDF/CSV */}
      <header className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <BarChart3
                  size={18}
                  className="shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-xl">
                  Relatórios — {activeModuleMeta.label}
                </h1>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-mq-muted">
                {activeModule === 'consolidated' ? (
                  <span className="font-mono tabular-nums">
                    Período {report.periodLabel}: {formatDateBR(report.startDate)} a{' '}
                    {formatDateBR(report.endDate)} · {report.totalAppointments}{' '}
                    atendimentos
                  </span>
                ) : (
                  activeModuleMeta.description
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                void loadModuleDataset(activeModule, true);
              }}
              disabled={loading}
              aria-label="Atualizar dados do relatório"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold lg:hidden"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
            {activeModule === 'consolidated' && (
              <div
                role="tablist"
                aria-label="Período do relatório"
                className="grid w-full grid-cols-4 gap-1 rounded-lg border border-mq-border bg-mq-black p-1 sm:inline-flex sm:w-auto"
              >
                {PERIOD_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    role="tab"
                    data-testid={`report-period-${opt}`}
                    aria-selected={period === opt}
                    onClick={() => {
                      setPeriod(opt);
                      setFocusedBucketKey(null);
                    }}
                    className={`h-8 rounded-md px-2 text-xs font-semibold transition-colors whitespace-nowrap sm:px-2.5 ${
                      period === opt
                        ? 'bg-mq-gold text-mq-black'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    {REPORT_PERIOD_LABELS[opt]}
                  </button>
                ))}
              </div>
            )}

            <div
              className={`grid items-center gap-1.5 sm:flex sm:items-center sm:gap-2 ${
                activeModule === 'consolidated' ? 'grid-cols-3' : 'grid-cols-2'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  void loadModuleDataset(activeModule, true);
                }}
                disabled={loading}
                aria-label="Atualizar dados do relatório"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold lg:inline-flex"
              >
                <RefreshCw
                  size={14}
                  className={loading ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                data-testid="export-report-csv-btn"
                onClick={() => {
                  void handleExportCsv();
                }}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap sm:px-3"
              >
                <FileSpreadsheet size={14} className="shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Exportar CSV</span>
                <span className="sm:hidden">CSV</span>
              </button>

              {activeModule === 'consolidated' && (
                <button
                  type="button"
                  data-testid="export-report-full-pdf-btn"
                  disabled={exportingAll}
                  onClick={() => {
                    void handleExportFullSystemPdf();
                  }}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap disabled:opacity-60 sm:px-3"
                >
                  <Layers size={14} className="shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">
                    {exportingAll ? 'Montando...' : 'PDF Geral'}
                  </span>
                  <span className="sm:hidden">
                    {exportingAll ? '...' : 'Geral'}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="export-report-pdf-btn"
                onClick={() => {
                  void handleExportPdf();
                }}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:px-3.5"
              >
                <FileText size={14} className="shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Exportar PDF</span>
                <span className="sm:hidden">PDF</span>
              </button>
            </div>
          </div>
        </div>

        {/* Barra de seleção de todos os módulos do sistema (scroll horizontal isolado) */}
        <nav
          aria-label="Módulos de relatório"
          className="flex items-center gap-1.5 overflow-x-auto border-t border-mq-border/70 pt-2.5 pb-0.5 [scrollbar-width:none]"
        >
          {REPORT_MODULES.map((mod) => {
            const selected = activeModule === mod.id;
            return (
              <button
                key={mod.id}
                type="button"
                data-testid={`report-module-${mod.id}`}
                aria-pressed={selected}
                onClick={() => setActiveModule(mod.id)}
                className={`min-h-[32px] shrink-0 rounded-md border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  selected
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                }`}
              >
                {mod.shortLabel}
              </button>
            );
          })}
        </nav>
      </header>

      {error && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3.5 py-2 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {exportNotice && (
        <div
          role="status"
          data-testid="report-export-notice"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3.5 py-2 text-xs text-mq-white"
        >
          <CheckCircle2
            size={14}
            className="shrink-0 text-mq-gold"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{exportNotice}</span>
          <Download size={13} className="shrink-0 text-mq-gold" aria-hidden="true" />
        </div>
      )}

      {/* Área principal com rolagem isolada dentro de 100dvh */}
      <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3.5 pr-0.5">
        {activeModule !== 'consolidated' ? (
          <>
            {activeModule === 'goals' && (
              <section
                data-testid="reports-quick-goal-card"
                aria-label="Definir meta do mês"
                className="shrink-0 rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3.5"
              >
                <div className="flex flex-wrap items-end gap-2.5">
                  <div className="min-w-[160px] flex-1">
                    <label
                      htmlFor="reports-goal-rev-input"
                      className="block text-[10px] font-semibold tracking-wider text-mq-muted uppercase"
                    >
                      Meta de Faturamento (R$) — {clock.todayIso.slice(0, 7)}
                    </label>
                    <input
                      id="reports-goal-rev-input"
                      type="number"
                      min={0}
                      step="50"
                      value={quickRevGoal}
                      onChange={(e) => setQuickRevGoal(e.target.value)}
                      placeholder="Ex.: 8500"
                      className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                  <div className="min-w-[140px] flex-1">
                    <label
                      htmlFor="reports-goal-apt-input"
                      className="block text-[10px] font-semibold tracking-wider text-mq-muted uppercase"
                    >
                      Meta de Atendimentos
                    </label>
                    <input
                      id="reports-goal-apt-input"
                      type="number"
                      min={0}
                      step="1"
                      value={quickAptGoal}
                      onChange={(e) => setQuickAptGoal(e.target.value)}
                      placeholder="Ex.: 55"
                      className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="reports-save-quick-goal-btn"
                    disabled={savingQuickGoal}
                    onClick={async () => {
                      const monthKey = clock.todayIso.slice(0, 7);
                      const [yStr, mStr] = monthKey.split('-');
                      const revenueGoal = Math.max(
                        0,
                        Number(quickRevGoal.replace(',', '.')) || 0,
                      );
                      const appointmentsGoal = Math.max(
                        0,
                        Math.trunc(Number(quickAptGoal) || 0),
                      );
                      setSavingQuickGoal(true);
                      setError(null);
                      try {
                        await Promise.allSettled([
                          saveAdminMonthlyGoal(
                            {
                              monthKey,
                              revenueGoal,
                              appointmentsGoal,
                              notes: '',
                            },
                            sessionToken,
                          ),
                          upsertAdminGoalRpc({
                            year: Number(yStr) || new Date().getFullYear(),
                            month: Number(mStr) || new Date().getMonth() + 1,
                            revenueGoal,
                            appointmentsGoal,
                          }),
                        ]);
                        await loadModuleDataset('goals', true);
                        setExportNotice('Meta do mês salva e sincronizada.');
                      } catch (err) {
                        setError(
                          err instanceof Error
                            ? err.message
                            : 'Não foi possível salvar a meta do mês.',
                        );
                      } finally {
                        setSavingQuickGoal(false);
                      }
                    }}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black hover:opacity-90 disabled:opacity-50"
                  >
                    <span>
                      {savingQuickGoal ? 'Salvando...' : 'Salvar Meta do Mês'}
                    </span>
                  </button>
                </div>
              </section>
            )}

            {activeModule === 'reviews' &&
              (datasets.reviews?.reviews.length ?? 0) > 0 && (
                <section
                  data-testid="reports-reviews-moderation"
                  aria-label="Moderação de avaliações para vitrine pública"
                  className="shrink-0 space-y-2 rounded-xl border border-mq-gold/35 bg-mq-charcoal p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
                      Moderação da Vitrine Pública
                    </h2>
                    <span className="text-[11px] text-mq-muted">
                      Escolha quais avaliações ficam visíveis na vitrine
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {datasets.reviews!.reviews.slice(0, 6).map((rev) => (
                      <div
                        key={rev.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-mq-white">
                            {rev.clientName} · {rev.rating}/5
                          </p>
                          <p className="truncate text-[11px] text-mq-muted">
                            {rev.testimonial || rev.serviceName}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={togglingReviewId === rev.id}
                          onClick={async () => {
                            setTogglingReviewId(rev.id);
                            try {
                              await toggleAdminReviewVisibility(
                                {
                                  reviewId: rev.id,
                                  appointmentId: rev.appointmentId,
                                  isPublished: !rev.isPublished,
                                },
                                sessionToken,
                              );
                              await loadModuleDataset('reviews', true);
                              setExportNotice(
                                !rev.isPublished
                                  ? 'Avaliação publicada na vitrine.'
                                  : 'Avaliação ocultada da vitrine.',
                              );
                            } catch (err) {
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Falha ao alterar visibilidade da avaliação.',
                              );
                            } finally {
                              setTogglingReviewId(null);
                            }
                          }}
                          className={`inline-flex h-8 shrink-0 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors ${
                            rev.isPublished
                              ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-900/50'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                          }`}
                        >
                          {rev.isPublished ? 'Publicada' : 'Oculta'}
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

            <ReportModulePanel
              moduleId={activeModule}
              datasets={datasets}
              isDesktop={isDesktop}
            />
          </>
        ) : (
          <>
            {/* 4 Cartões KPI Consolidados */}
            <section
              aria-label="Indicadores do período"
              className="grid shrink-0 grid-cols-2 gap-2.5 lg:grid-cols-4"
            >
              <div className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-3.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-mq-muted">
                  <span>Faturamento Bruto</span>
                  <ArrowUpRight size={14} className="text-mq-gold" aria-hidden="true" />
                </div>
                <p
                  data-testid="report-kpi-revenue"
                  className="mt-1.5 font-mono text-lg font-bold text-mq-gold tabular-nums lg:text-xl"
                >
                  {formatPriceBRL(report.totalRevenue)}
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
                  Serviços {formatPriceBRL(report.totalPaymentsRevenue)} · Extras{' '}
                  {formatPriceBRL(report.totalCashIncome)}
                </p>
              </div>

              <div className="rounded-xl border border-mq-border bg-mq-charcoal p-3.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-mq-muted">
                  <span>Despesas do Período</span>
                  <ArrowDownRight
                    size={14}
                    className="text-amber-300"
                    aria-hidden="true"
                  />
                </div>
                <p
                  data-testid="report-kpi-expense"
                  className="mt-1.5 font-mono text-lg font-bold text-mq-white tabular-nums lg:text-xl"
                >
                  {formatPriceBRL(report.totalExpense)}
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
                  Lançamentos de saída no livro caixa
                </p>
              </div>

              <div className="rounded-xl border border-mq-border bg-mq-charcoal p-3.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-mq-muted">
                  <span>Saldo Líquido</span>
                  <TrendingUp
                    size={14}
                    className={
                      report.netBalance >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }
                    aria-hidden="true"
                  />
                </div>
                <p
                  data-testid="report-kpi-net"
                  className={`mt-1.5 font-mono text-lg font-bold tabular-nums lg:text-xl ${
                    report.netBalance >= 0 ? 'text-emerald-400' : 'text-red-300'
                  }`}
                >
                  {formatPriceBRL(report.netBalance)}
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
                  Resultado consolidado do período
                </p>
              </div>

              <div className="rounded-xl border border-mq-border bg-mq-charcoal p-3.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-mq-muted">
                  <span>Ticket Médio e Conclusão</span>
                </div>
                <p
                  data-testid="report-kpi-ticket"
                  className="mt-1.5 font-mono text-lg font-bold text-mq-white tabular-nums lg:text-xl"
                >
                  {formatPriceBRL(report.averageTicket)}
                </p>
                <p className="mt-0.5 font-mono text-[11px] leading-snug text-mq-muted tabular-nums">
                  {report.completedAppointments}/{report.totalAppointments} concluídos (
                  {report.completionRatePct}%)
                </p>
              </div>
            </section>

            {/* Gráficos SVG: Evolução Financeira + Meios de Pagamento */}
            <section className="grid shrink-0 grid-cols-1 gap-3 lg:grid-cols-12">
              <div className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                      Evolução de Receitas e Despesas ({report.periodLabel})
                    </h2>
                    <p className="mt-0.5 text-[11px] text-mq-muted">
                      Gráfico vetorial fielmente incluído no PDF gerado.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-mq-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-mq-gold" />
                      Receita
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-stone-500" />
                      Despesa
                    </span>
                  </div>
                </div>

                {focusedBucket && (
                  <div
                    data-testid="report-chart-focus"
                    className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/35 bg-mq-black px-3 py-1.5 font-mono text-[11px] tabular-nums"
                  >
                    <span className="font-semibold text-mq-white">
                      {focusedBucket.fullLabel}
                    </span>
                    <span className="text-mq-gold">
                      Receita: {formatPriceBRL(focusedBucket.revenue)}
                    </span>
                    <span className="text-mq-muted">
                      Despesa: {formatPriceBRL(focusedBucket.expense)}
                    </span>
                    <span
                      className={
                        focusedBucket.net >= 0 ? 'text-emerald-400' : 'text-red-300'
                      }
                    >
                      Líquido: {formatPriceBRL(focusedBucket.net)}
                    </span>
                    <span className="text-mq-muted">
                      {focusedBucket.completedCount} concluídos
                    </span>
                  </div>
                )}

                <div className="mt-3 w-full overflow-hidden">
                  <svg
                    data-testid="report-revenue-svg"
                    viewBox={`0 0 ${chartGeom.width} ${chartGeom.height}`}
                    className="h-[205px] w-full select-none"
                    role="img"
                    aria-label={`Gráfico financeiro ${report.periodLabel} de receitas e despesas`}
                  >
                    <defs>
                      <linearGradient id="mqGoldBar" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#E7C873" />
                        <stop offset="100%" stopColor="#B88E2F" />
                      </linearGradient>
                    </defs>

                    {chartGeom.ticks.map((tick) => (
                      <g key={tick.value}>
                        <line
                          x1={chartGeom.padLeft}
                          x2={chartGeom.width - chartGeom.padRight}
                          y1={tick.y}
                          y2={tick.y}
                          stroke="#383838"
                          strokeDasharray={tick.value === 0 ? undefined : '3 4'}
                          strokeWidth="1"
                        />
                        <text
                          x={chartGeom.padLeft - 8}
                          y={tick.y + 3.5}
                          textAnchor="end"
                          fill="#9E988E"
                          fontSize="10"
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                        >
                          {tick.value >= 1000
                            ? `${(tick.value / 1000).toFixed(1)}k`
                            : String(tick.value)}
                        </text>
                      </g>
                    ))}

                    {chartGeom.points.map((pt) => {
                      const isFocused = focusedBucket?.key === pt.bucket.key;
                      return (
                        <g
                          key={pt.bucket.key}
                          className="cursor-pointer"
                          onMouseEnter={() => setFocusedBucketKey(pt.bucket.key)}
                          onClick={() => setFocusedBucketKey(pt.bucket.key)}
                        >
                          {isFocused && (
                            <rect
                              x={pt.revX - 5}
                              y={chartGeom.padTop}
                              width={chartGeom.barW * 2 + 14}
                              height={chartGeom.innerH}
                              rx="4"
                              fill="#D4AF55"
                              fillOpacity="0.08"
                            />
                          )}
                          <rect
                            x={pt.revX}
                            y={pt.revY}
                            width={chartGeom.barW}
                            height={pt.revH}
                            rx="3"
                            fill="url(#mqGoldBar)"
                            opacity={isFocused ? 1 : 0.85}
                          />
                          <rect
                            x={pt.expX}
                            y={pt.expY}
                            width={chartGeom.barW}
                            height={pt.expH}
                            rx="3"
                            fill="#78716C"
                            opacity={isFocused ? 0.95 : 0.72}
                          />
                          <text
                            x={pt.centerX}
                            y={chartGeom.height - 10}
                            textAnchor="middle"
                            fill={isFocused ? '#D4AF55' : '#A8A29E'}
                            fontSize="10.5"
                            fontWeight={isFocused ? '700' : '500'}
                          >
                            {pt.bucket.label}
                          </text>
                        </g>
                      );
                    })}

                    {chartGeom.points.length > 1 && (
                      <polyline
                        fill="none"
                        stroke="#F7F7F5"
                        strokeOpacity="0.55"
                        strokeWidth="1.5"
                        points={chartGeom.netPolyline}
                      />
                    )}
                  </svg>
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-4">
                <div>
                  <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                    Recebimentos por Meio
                  </h2>
                  <p className="mt-0.5 text-[11px] text-mq-muted">
                    Participação de Pix, Cartão e Dinheiro no período.
                  </p>
                </div>

                <div className="my-3 flex items-center justify-center">
                  <svg
                    data-testid="report-methods-svg"
                    viewBox="0 0 120 120"
                    className="h-36 w-36"
                    role="img"
                    aria-label="Distribuição de recebimentos por forma de pagamento"
                  >
                    <circle
                      cx="60"
                      cy="60"
                      r="47"
                      fill="none"
                      stroke="#1C1C1C"
                      strokeWidth="11"
                    />
                    {donutSegments.map((seg) => (
                      <circle
                        key={seg.method}
                        cx="60"
                        cy="60"
                        r="47"
                        fill="none"
                        stroke={seg.color}
                        strokeWidth="11"
                        strokeDasharray={seg.dasharray}
                        strokeDashoffset={seg.dashoffset}
                        transform="rotate(-90 60 60)"
                      />
                    ))}
                    <text
                      x="60"
                      y="55"
                      textAnchor="middle"
                      fill="#A8A29E"
                      fontSize="7.5"
                      letterSpacing="0.08em"
                    >
                      RECEBIDO
                    </text>
                    <text
                      x="60"
                      y="68"
                      textAnchor="middle"
                      fill="#F7F7F5"
                      fontSize="9.5"
                      fontWeight="700"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {formatPriceBRL(report.totalPaymentsRevenue)}
                    </text>
                  </svg>
                </div>

                <div className="space-y-1.5">
                  {donutSegments.map((seg) => (
                    <div
                      key={seg.method}
                      className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs"
                    >
                      <span className="flex items-center gap-2 text-mq-white">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: seg.color }}
                        />
                        {seg.label}
                      </span>
                      <span className="font-mono text-mq-gold tabular-nums">
                        {formatPriceBRL(seg.total)}{' '}
                        <span className="text-[10px] text-mq-muted">
                          ({seg.sharePct}%)
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Ranking de Serviços + Tabela Consolidada */}
            <section className="grid shrink-0 grid-cols-1 gap-3 pb-2 lg:grid-cols-12">
              <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-5">
                <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                  Serviços de Maior Faturamento
                </h2>
                <div className="mt-3 space-y-2.5">
                  {report.topServices.length === 0 ? (
                    <p className="text-xs text-mq-muted">
                      Nenhum serviço registrado neste período.
                    </p>
                  ) : (
                    report.topServices.map((svc) => (
                      <div key={svc.serviceName} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-mq-white">
                            {svc.serviceName}
                          </span>
                          <span className="shrink-0 font-mono text-mq-gold tabular-nums">
                            {formatPriceBRL(svc.revenue)} · {svc.count}x
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-mq-black">
                          <div
                            className="h-full rounded-full bg-mq-gold transition-all"
                            style={{ width: `${Math.max(4, svc.sharePct)}%` }}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="flex flex-col rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-7">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                    Atendimentos Consolidados ({report.rows.length})
                  </h2>
                  <span className="text-[11px] text-mq-muted">
                    Gráficos + tabela completa no PDF
                  </span>
                </div>

                <div className="mt-3">
                  {report.rows.length === 0 ? (
                    <p className="py-6 text-center text-xs text-mq-muted">
                      Sem atendimentos registrados no período selecionado.
                    </p>
                  ) : isDesktop ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[460px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-mq-border text-[10px] tracking-wider text-mq-muted uppercase">
                            <th className="py-1.5 pr-2 font-semibold">Data</th>
                            <th className="py-1.5 pr-2 font-semibold">Cliente</th>
                            <th className="py-1.5 pr-2 font-semibold">Serviço</th>
                            <th className="py-1.5 pr-2 font-semibold">Status</th>
                            <th className="py-1.5 text-right font-semibold">Recebido</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-mq-border/60">
                          {report.rows.slice(0, 12).map((row, index) => (
                            <tr key={`${row.date}-${row.startTime}-${index}`}>
                              <td className="py-2 pr-2 font-mono text-[11px] text-mq-muted tabular-nums whitespace-nowrap">
                                {formatDateBR(row.date)} · {row.startTime}
                              </td>
                              <td className="max-w-[140px] truncate py-2 pr-2 font-medium text-mq-white">
                                {row.clientName}
                              </td>
                              <td className="max-w-[160px] truncate py-2 pr-2 text-mq-muted">
                                {row.serviceName}
                              </td>
                              <td className="py-2 pr-2 text-[11px] text-mq-muted whitespace-nowrap">
                                {row.statusLabel}
                              </td>
                              <td className="py-2 text-right font-mono font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                                {formatPriceBRL(row.amountPaid)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="space-y-2" data-testid="report-rows-mobile-cards">
                      {report.rows.slice(0, 12).map((row, index) => (
                        <article
                          key={`${row.date}-${row.startTime}-${index}`}
                          className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-mq-white">
                                {row.clientName}
                              </p>
                              <p className="truncate text-[11px] text-mq-muted">
                                {row.serviceName}
                              </p>
                            </div>
                            <span className="shrink-0 font-mono text-xs font-bold text-mq-gold tabular-nums">
                              {formatPriceBRL(row.amountPaid)}
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center justify-between text-[11px] text-mq-muted">
                            <span className="font-mono tabular-nums">
                              {formatDateBR(row.date)} · {row.startTime}
                            </span>
                            <span>{row.statusLabel}</span>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
