import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  FinanceCashSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileSignature,
  FileSpreadsheet,
  FileText,
  Landmark,
  Loader2,
  Maximize2,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAdminPendencies } from '../../hooks/useAdminPendencies';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  deleteFinancialEntryRpc,
  fetchCashOverviewRpc,
  peekLatestCashOverview,
  triggerFinancialRefresh,
  useFinancialSync,
} from '../../hooks/useFinancialSync';
import { useStudioClock } from '../../hooks/useStudioClock';
import {
  createAdminCashTransaction,
  fetchAdminCashFlow,
  peekCachedAdminCashFlow,
  type AdminCashFlowPayload,
} from '../../services/financeService';
import type { CashTransactionType } from '../../types/database';
import { openCopyrightContractNavigation } from '../../services/copyrightContractService';
import {
  isClientReschedulePendency,
  isCopyrightContractPendency,
  isDeferredPaymentOverdue,
  isLateCancellationPendency,
  isOverduePaymentPendency,
  isPastAppointmentPendency,
  isPendencySnoozedNow,
  isRenewalDecisionPendency,
  isRescheduledReviewPendency,
  type AdminPendencyRecord,
} from '../../utils/adminPendencies';
import {
  COPYRIGHT_CONTRACT_CODE,
  sortPendenciesWithCopyrightFirst,
} from '../../utils/copyrightContract';
import {
  resolveAppointmentTimeRange,
  sanitizePendencyMessageTimeRange,
} from '../../utils/appointmentTimeRange';
import { formatPriceBRL } from '../../utils/catalog';
import { resolveArchivedClientName } from '../../utils/clientModeration';
import {
  CASH_EXPENSE_CATEGORIES,
  CASH_INCOME_CATEGORIES,
  computeConsolidatedCashSummary,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentMethodBreakdown,
  formatPaymentMethodLabel,
} from '../../utils/crmFinance';
import {
  computeMethodBreakdownFromOverview,
  EMPTY_CASH_OVERVIEW,
  filterCashOverviewEntries,
  normalizeCashOverview,
  type CashOverviewEntry,
  type CashOverviewEntryFlow,
  type CashOverviewPayload,
  type StatementFilterTab,
} from '../../utils/financialSync';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../../utils/numericInput';
import { buildCashFlowLedgerPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  type AppointmentRecord,
} from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import { AdminPendenciesModal } from '../AdminPendenciesModal';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';
import { ContactChannelBadge } from './PreRegistrationChannelControls';
import { AdminMonthlyClosingPanel } from './AdminMonthlyClosingPanel';

interface AdminCashFlowViewProps {
  readonly sessionToken?: string | null;
  readonly onOpenCopyrightContractSign?: (options?: {
    readonly autoOpenSignModal?: boolean;
  }) => void;
}

type ExpandedCashView =
  | 'statement'
  | 'payments'
  | 'manual'
  | 'pendencies'
  | 'forecast'
  | 'monthly_closing';

type StatementScope = 'all' | 'day';

const FORECAST_STATUSES = new Set(['confirmed']);

const STATEMENT_FILTER_OPTIONS: readonly {
  readonly id: StatementFilterTab;
  readonly label: string;
}[] = [
  { id: 'all', label: 'Todos' },
  { id: 'received', label: 'Recebidos' },
  { id: 'manual_income', label: 'Entradas' },
  { id: 'expense', label: 'Saídas / Despesas' },
  { id: 'pending', label: 'Pendentes' },
];

const FLOW_BADGE_LABELS: Record<CashOverviewEntryFlow, string> = {
  received: 'Recebido',
  manual_income: 'Entrada',
  expense: 'Despesa / Saída',
  pending: 'Pendente',
};

function getEntryKey(entry: CashOverviewEntry): string {
  return `${entry.entry_type}:${entry.entry_id}:${entry.flow}`;
}

export function AdminCashFlowView({
  sessionToken = null,
  onOpenCopyrightContractSign,
}: AdminCashFlowViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const clock = useStudioClock(30_000);
  const manualDatePickedRef = useRef(false);
  const [selectedDate, setSelectedDate] = useState<string>(() => clock.todayIso);

  const initialOverview = peekLatestCashOverview();
  const initialAux = peekCachedAdminCashFlow(selectedDate);

  // Fonte única de verdade para totais do caixa e Extrato Geral: RPC admin_get_cash_overview
  const [overview, setOverview] = useState<CashOverviewPayload>(() =>
    initialOverview ? normalizeCashOverview(initialOverview) : EMPTY_CASH_OVERVIEW,
  );
  const [auxPayload, setAuxPayload] = useState<AdminCashFlowPayload | null>(
    () => initialAux ?? null,
  );
  const [loading, setLoading] = useState<boolean>(!initialOverview);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  useEffect(() => {
    if (!manualDatePickedRef.current && selectedDate !== clock.todayIso) {
      setSelectedDate(clock.todayIso);
    }
  }, [clock.todayIso, selectedDate]);

  const [expandedView, setExpandedView] = useState<ExpandedCashView | null>(
    null,
  );
  const [statementFilter, setStatementFilter] =
    useState<StatementFilterTab>('all');
  const [statementScope, setStatementScope] = useState<StatementScope>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Modal de Confirmação de Exclusão (chamada exclusiva à RPC admin_delete_financial_entry)
  const [deleteTarget, setDeleteTarget] = useState<CashOverviewEntry | null>(
    null,
  );
  const [deleteReason, setDeleteReason] = useState<string>('');
  const [deletingEntry, setDeletingEntry] = useState<boolean>(false);

  // Modal de Lançamento Manual de Caixa (Despesa / Receita Avulsa)
  const [cashModalOpen, setCashModalOpen] = useState<boolean>(false);
  const [cashType, setCashType] = useState<CashTransactionType>('expense');
  const [cashCategory, setCashCategory] = useState<string>(
    CASH_EXPENSE_CATEGORIES[0],
  );
  const [cashDescription, setCashDescription] = useState<string>('');
  const [cashAmount, setCashAmount] = useState<string>('');
  const [savingCash, setSavingCash] = useState<boolean>(false);
  const [cashFormError, setCashFormError] = useState<string | null>(null);

  useAutoDismiss(cashFormError, () => setCashFormError(null), 6000);

  // Pendências e A Receber integradas ao Caixa
  const pendencies = useAdminPendencies({
    enabled: true,
    sessionToken,
    autoOpenModal: false,
  });

  // Modal de Pagamento e Recibo
  const [paymentTarget, setPaymentTarget] =
    useState<PaymentModalTarget | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  const hasLoadedOverviewRef = useRef<boolean>(Boolean(initialOverview));
  const lastFetchAtRef = useRef<number>(0);

  const loadCash = useCallback(
    async (dateIso: string, force = false) => {
      if (force) setRefreshing(true);
      else if (!hasLoadedOverviewRef.current) setLoading(true);

      try {
        const [nextOverview, auxResult] = await Promise.all([
          fetchCashOverviewRpc({
            startDate: null,
            endDate: null,
            sessionToken,
          }),
          fetchAdminCashFlow(dateIso, sessionToken, { force }).catch(
            () => null,
          ),
        ]);
        hasLoadedOverviewRef.current = true;
        lastFetchAtRef.current = Date.now();
        setOverview(normalizeCashOverview(nextOverview));
        if (auxResult) {
          setAuxPayload(auxResult);
        }
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : 'Falha ao carregar os dados do caixa.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    const auxCacheKey = `finance:cash:${selectedDate}`;
    if (!hasLoadedOverviewRef.current || !isCachedValueFresh(auxCacheKey)) {
      void loadCash(selectedDate, false);
    }
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) => k.startsWith('admin:cash') || k.startsWith('finance:'),
        )
      ) {
        void loadCash(selectedDate, true);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadCash, selectedDate]);

  // Sincronização reativa global (barramento local + Supabase Realtime com debounce de 250ms)
  useFinancialSync({
    enabled: true,
    onRefresh: (updatedOverview) => {
      if (updatedOverview) {
        hasLoadedOverviewRef.current = true;
        setOverview(normalizeCashOverview(updatedOverview));
      }
      void loadCash(selectedDate, true);
    },
  });

  useEffect(() => {
    const onWindowFocus = () => {
      if (Date.now() - lastFetchAtRef.current < 45_000) return;
      void loadCash(selectedDate, false);
    };
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [loadCash, selectedDate]);

  // Tecla ESC fecha o modal mais acima
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deleteTarget && !deletingEntry) {
        setDeleteTarget(null);
        setDeleteReason('');
        return;
      }
      if (
        expandedView &&
        !cashModalOpen &&
        !paymentTarget &&
        !receiptTarget &&
        !pendencies.modalOpen &&
        !deleteTarget
      ) {
        setExpandedView(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    deleteTarget,
    deletingEntry,
    expandedView,
    cashModalOpen,
    paymentTarget,
    receiptTarget,
    pendencies.modalOpen,
  ]);

  const safeOverview = useMemo(
    () => normalizeCashOverview(overview),
    [overview],
  );
  const summary = safeOverview.summary;
  const allEntries = safeOverview.entries;

  // Receita Prevista sincronizada com Agenda (exclusivamente confirmados não pagos; cancelados/excluídos nunca entram)
  const forecastAppointments = useMemo<AppointmentRecord[]>(() => {
    const rpcForecast = safeOverview.forecast_appointments;
    const baseList: AppointmentRecord[] =
      rpcForecast.length > 0 || summary.forecast_appointments_count === 0 && hasLoadedOverviewRef.current
        ? rpcForecast.map((item) => ({
            id: item.id,
            clientId: null,
            clientName: resolveArchivedClientName(item, 'Cliente arquivado'),
            clientPhone: '',
            serviceId: '',
            serviceName: item.service_name,
            scheduledDate: item.scheduled_date,
            startTime: item.start_time,
            endTime: item.end_time,
            durationMinutes: 60,
            status: item.status as AppointmentRecord['status'],
            price: item.price,
            notes: '',
            cancellationReason: '',
            bookingCode: item.booking_code ?? undefined,
            isPreRegistered: item.is_pre_registered,
            paymentStatus: 'unpaid',
            createdAt: '',
          }))
        : (auxPayload?.appointments ?? []).filter((apt) => {
            const st = String(apt.status ?? '').toLowerCase();
            const paySt = String(apt.paymentStatus ?? 'unpaid').toLowerCase();
            return FORECAST_STATUSES.has(st) && paySt !== 'paid';
          });

    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? baseList.filter((apt) =>
          `${apt.clientName ?? ''} ${apt.serviceName ?? ''} ${apt.bookingCode ?? ''} ${apt.scheduledDate ?? ''}`
            .toLowerCase()
            .includes(q),
        )
      : baseList;
    return [...filtered].sort((a, b) => {
      const dateCmp = String(a.scheduledDate ?? '').localeCompare(
        String(b.scheduledDate ?? ''),
      );
      return dateCmp !== 0
        ? dateCmp
        : String(a.startTime ?? '').localeCompare(String(b.startTime ?? ''));
    });
  }, [
    safeOverview.forecast_appointments,
    summary.forecast_appointments_count,
    auxPayload?.appointments,
    searchQuery,
  ]);

  const forecastSummary = useMemo(() => {
    const rpcForecast = safeOverview.forecast_appointments;
    if (hasLoadedOverviewRef.current) {
      let lastDate: string | null = null;
      for (const item of rpcForecast) {
        if (item.scheduled_date && (!lastDate || item.scheduled_date > lastDate)) {
          lastDate = item.scheduled_date;
        }
      }
      const total = summary.forecast_appointments_total;
      const count =
        summary.forecast_appointments_count > 0
          ? summary.forecast_appointments_count
          : rpcForecast.length;
      return {
        forecastRevenue: total,
        lastAppointmentDate: lastDate,
        appointmentsCount: count,
      };
    }
    const confirmedUnpaid = (auxPayload?.appointments ?? []).filter((apt) => {
      const st = String(apt.status ?? '').toLowerCase();
      const paySt = String(apt.paymentStatus ?? 'unpaid').toLowerCase();
      return FORECAST_STATUSES.has(st) && paySt !== 'paid';
    });
    return computeForecastRevenueSummary(confirmedUnpaid);
  }, [
    safeOverview.forecast_appointments,
    summary.forecast_appointments_total,
    summary.forecast_appointments_count,
    auxPayload?.appointments,
  ]);

  // Contagens derivadas diretamente de safeOverview.entries (fonte única RPC)
  const receivedEntries = useMemo(
    () => allEntries.filter((item) => item.flow === 'received'),
    [allEntries],
  );
  const manualEntries = useMemo(
    () =>
      allEntries.filter(
        (item) => item.flow === 'manual_income' || item.flow === 'expense',
      ),
    [allEntries],
  );

  const inlineStatementEntries = useMemo(
    () =>
      filterCashOverviewEntries(
        allEntries,
        statementFilter,
        '',
        statementScope === 'day' ? selectedDate : null,
      ),
    [allEntries, statementFilter, statementScope, selectedDate],
  );

  const activeModalEntries = useMemo<CashOverviewEntry[]>(() => {
    if (expandedView === 'statement') {
      return filterCashOverviewEntries(
        allEntries,
        statementFilter,
        searchQuery,
        statementScope === 'day' ? selectedDate : null,
      );
    }
    if (expandedView === 'payments') {
      return filterCashOverviewEntries(allEntries, 'received', searchQuery, null);
    }
    if (expandedView === 'manual') {
      const q = searchQuery.trim().toLowerCase();
      return manualEntries.filter((item) => {
        if (!q) return true;
        return `${item.title} ${item.subtitle} ${item.category} ${item.date}`
          .toLowerCase()
          .includes(q);
      });
    }
    return [];
  }, [
    expandedView,
    allEntries,
    manualEntries,
    statementFilter,
    statementScope,
    selectedDate,
    searchQuery,
  ]);

  const filteredPendencies = useMemo<AdminPendencyRecord[]>(() => {
    const list = pendencies.summary?.allPendencies ?? [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? list.filter((item) =>
          `${item.title ?? ''} ${item.reason ?? ''} ${item.contractCode ?? ''} ${item.clientName ?? ''} ${item.serviceName ?? ''} ${item.notes ?? ''} ${item.bookingCode ?? ''}`
            .toLowerCase()
            .includes(q),
        )
      : list;
    const sorted = [...filtered].sort((a, b) => {
      const aUrgent =
        isPastAppointmentPendency(a.pendencyType) ||
        isLateCancellationPendency(a.pendencyType) ||
        isRenewalDecisionPendency(a.pendencyType) ||
        isDeferredPaymentOverdue(a, clock.todayIso);
      const bUrgent =
        isPastAppointmentPendency(b.pendencyType) ||
        isLateCancellationPendency(b.pendencyType) ||
        isRenewalDecisionPendency(b.pendencyType) ||
        isDeferredPaymentOverdue(b, clock.todayIso);
      if (aUrgent !== bUrgent) return aUrgent ? -1 : 1;
      return String(a.dueDate ?? a.scheduledDate ?? '').localeCompare(
        String(b.dueDate ?? b.scheduledDate ?? ''),
      );
    });
    return sortPendenciesWithCopyrightFirst(sorted);
  }, [pendencies.summary?.allPendencies, searchQuery, clock.todayIso]);

  const handleNavigateCopyrightContract = useCallback(
    (options: { readonly autoOpenSignModal?: boolean } = {}) => {
      setExpandedView(null);
      pendencies.closeModal({ preservePendingAlert: true });
      if (onOpenCopyrightContractSign) {
        onOpenCopyrightContractSign(options);
      } else {
        openCopyrightContractNavigation(options);
      }
    },
    [onOpenCopyrightContractSign, pendencies],
  );

  const methodBreakdown = useMemo(
    () => computeMethodBreakdownFromOverview(allEntries, null),
    [allEntries],
  );

  const pendCount = pendencies.summary?.allPendencies?.length ?? 0;
  const pendTotal = Math.max(
    summary.total_pending,
    pendencies.summary?.totalPendingAmount ?? 0,
  );

  const handleExportAccountingPdf = (overrideScope?: 'day' | 'all') => {
    const paymentsList = auxPayload?.payments ?? [];
    const transactionsList = auxPayload?.transactions ?? [];
    const dailyCalc = computeDailyCashSummary(
      transactionsList,
      paymentsList,
      selectedDate,
    );
    const overallCalc = computeConsolidatedCashSummary(
      transactionsList,
      paymentsList,
    );
    const scope: 'day' | 'all' =
      overrideScope ??
      (expandedView === 'statement' && statementScope === 'day' ? 'day' : 'all');

    try {
      const spec = buildCashFlowLedgerPdfSpec({
        selectedDate,
        dailySummary: {
          ...dailyCalc,
          totalIncome: summary.today_income,
          totalExpense: summary.today_expenses,
          balance: summary.today_balance,
          pendingTotal: pendTotal,
        },
        overallSummary: {
          ...overallCalc,
          paymentsIncome: summary.total_received_services,
          manualIncome: summary.total_manual_income,
          totalIncome: summary.total_income,
          totalExpense: summary.total_expenses,
          balance: summary.net_balance,
          pendingTotal: pendTotal,
        },
        forecastSummary,
        paymentBreakdown:
          scope === 'all'
            ? {
                pix: methodBreakdown.pix,
                cash: methodBreakdown.cash,
                card: methodBreakdown.card,
              }
            : computePaymentMethodBreakdown(paymentsList, selectedDate),
        payments: paymentsList,
        transactions: transactionsList,
        scope,
      });
      const result = downloadStudioPdf(spec);
      toast.success(`Livro Caixa emitido em PDF (${result.filename}).`);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível emitir o Livro Caixa em PDF.',
      );
    }
  };

  const openExpandedSubView = (
    view: ExpandedCashView,
    initialFilter?: StatementFilterTab,
  ) => {
    setSearchQuery('');
    if (initialFilter) {
      setStatementFilter(initialFilter);
    }
    setExpandedView(view);
  };

  const openCashModal = (type: CashTransactionType) => {
    setCashType(type);
    setCashCategory(
      type === 'expense'
        ? CASH_EXPENSE_CATEGORIES[0]
        : CASH_INCOME_CATEGORIES[0],
    );
    setCashDescription('');
    setCashAmount('');
    setCashFormError(null);
    setCashModalOpen(true);
  };

  const handleSaveCash = async (event: FormEvent) => {
    event.preventDefault();
    setCashFormError(null);
    const parsedAmount = parseLocalizedNumber(cashAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setCashFormError('Informe um valor maior que zero.');
      return;
    }
    if (cashDescription.trim().length < 2) {
      setCashFormError('Informe uma descrição curta do lançamento.');
      return;
    }

    setSavingCash(true);
    try {
      await createAdminCashTransaction(
        {
          type: cashType,
          category: cashCategory,
          description: cashDescription.trim(),
          amount: parsedAmount,
          transactionDate: selectedDate,
        },
        sessionToken,
      );
      setCashModalOpen(false);
      triggerFinancialRefresh();
      await loadCash(selectedDate, true);
      toast.success(
        cashType === 'expense'
          ? 'Despesa registrada e saldo do caixa atualizado.'
          : 'Entrada avulsa registrada e saldo do caixa atualizado.',
      );
    } catch (err) {
      setCashFormError(
        err instanceof Error ? err.message : 'Erro ao salvar lançamento.',
      );
    } finally {
      setSavingCash(false);
    }
  };

  const openDeleteModal = (entry: CashOverviewEntry) => {
    setDeleteTarget(entry);
    setDeleteReason('');
  };

  const handleConfirmDeleteEntry = async () => {
    if (!deleteTarget || deletingEntry) return;
    setDeletingEntry(true);
    try {
      const result = await deleteFinancialEntryRpc({
        entryType: deleteTarget.entry_type,
        entryId: deleteTarget.entry_id,
        reason: deleteReason.trim() || null,
        sessionToken,
      });

      // Atualiza IMEDIATAMENTE todos os cards e a lista do Extrato Geral usando updated_overview
      setOverview(normalizeCashOverview(result.updated_overview));
      setDeleteTarget(null);
      setDeleteReason('');

      // Sincroniza pendências e dados auxiliares em segundo plano (zero pulo de tela)
      void Promise.all([
        pendencies.refresh({ silent: true }),
        fetchAdminCashFlow(selectedDate, sessionToken, { force: true })
          .then((aux) => setAuxPayload(aux))
          .catch(() => undefined),
      ]);

      toast.success(
        'Lançamento excluído e valores do caixa atualizados com sucesso.',
      );
    } catch (err) {
      // NUNCA fecha o modal nem remove o item local se houver erro
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir o lançamento financeiro.',
      );
    } finally {
      setDeletingEntry(false);
    }
  };

  const openReceiptFromEntry = (entry: CashOverviewEntry) => {
    if (entry.entry_type !== 'payment') return;
    const rawPay = (auxPayload?.payments ?? []).find(
      (p) => p.id === entry.entry_id,
    );
    const linkedApt = (auxPayload?.appointments ?? []).find(
      (a) => a.id === (entry.appointment_id ?? rawPay?.appointmentId),
    );
    setReceiptTarget({
      paymentId: entry.entry_id,
      fallback: {
        paymentId: entry.entry_id,
        appointmentId: entry.appointment_id ?? rawPay?.appointmentId ?? null,
        clientId: entry.client_id ?? rawPay?.clientId ?? null,
        clientName: resolveArchivedClientName(
          {
            client_name: entry.subtitle,
            clientName: rawPay?.clientName ?? linkedApt?.clientName,
          },
          'Cliente arquivado',
        ),
        clientPhone: linkedApt?.clientPhone ?? '',
        serviceName:
          entry.title || rawPay?.serviceName || linkedApt?.serviceName || 'Atendimento',
        appointmentDate: linkedApt?.scheduledDate ?? entry.date ?? null,
        appointmentTime: linkedApt?.startTime ?? null,
        bookingCode: entry.receipt_code ?? linkedApt?.bookingCode ?? null,
        paymentMethod: entry.method ?? rawPay?.method ?? null,
        paymentType: rawPay?.paymentType ?? 'full',
        paymentStatus: rawPay?.status ?? (entry.flow === 'pending' ? 'pending' : 'paid'),
        amountPaid:
          entry.flow === 'received' ? entry.amount : rawPay?.amountPaid ?? 0,
        amountPending:
          entry.flow === 'pending' ? entry.amount : rawPay?.amountPending ?? 0,
        totalServiceValue:
          (rawPay?.amountPaid ?? (entry.flow === 'received' ? entry.amount : 0)) +
          (rawPay?.amountPending ?? (entry.flow === 'pending' ? entry.amount : 0)),
        notes: rawPay?.notes ?? '',
        paidAt: rawPay?.paidAt ?? new Date().toISOString(),
      },
    });
  };

  const renderEntryRow = (entry: CashOverviewEntry) => {
    const key = getEntryKey(entry);
    const isExpense = entry.flow === 'expense';
    const isPending = entry.flow === 'pending';
    const amountPrefix = isExpense ? '-' : isPending ? '' : '+';
    const amountClass = isExpense
      ? 'text-red-300'
      : isPending
        ? 'text-amber-300'
        : 'text-emerald-400';

    const cleanSubtitle =
      entry.entry_type === 'payment'
        ? resolveArchivedClientName(
            { client_name: entry.subtitle },
            'Cliente arquivado',
          )
        : resolveArchivedClientName({ client_name: entry.subtitle }, '') || null;

    const subtitleText = [
      entry.date ? formatDateBR(entry.date) : null,
      cleanSubtitle,
      entry.method ? formatPaymentMethodLabel(entry.method) : entry.category,
    ]
      .filter(Boolean)
      .join(' · ');

    return isDesktop ? (
      <div
        key={key}
        data-testid={`cash-entry-row-${entry.entry_type}-${entry.entry_id}`}
        className="flex items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {isExpense ? (
            <ArrowDownCircle size={17} className="shrink-0 text-red-300" />
          ) : isPending ? (
            <Clock size={17} className="shrink-0 text-amber-300" />
          ) : (
            <ArrowUpCircle size={17} className="shrink-0 text-emerald-400" />
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-xs font-semibold text-mq-white">
                {entry.title}
              </p>
              <span
                className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  isExpense
                    ? 'border-red-400/40 bg-red-950/35 text-red-200'
                    : isPending
                      ? 'border-amber-400/40 bg-amber-950/35 text-amber-200'
                      : entry.flow === 'received'
                        ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-300'
                        : 'border-mq-gold/40 bg-mq-gold/10 text-mq-gold'
                }`}
              >
                {FLOW_BADGE_LABELS[entry.flow]}
              </span>
            </div>
            <p className="truncate text-[11px] text-mq-muted">{subtitleText}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <div className="text-right">
            <p
              className={`font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${amountClass}`}
            >
              {amountPrefix ? `${amountPrefix} ` : ''}
              {formatPriceBRL(entry.amount)}
            </p>
          </div>

          {entry.entry_type === 'payment' && entry.flow === 'received' && (
            <button
              type="button"
              data-testid="cash-open-receipt-btn"
              onClick={() => openReceiptFromEntry(entry)}
              aria-label="Abrir recibo oficial em imagem"
              title="Recibo oficial (PNG / PDF)"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
            >
              <ReceiptText size={12} aria-hidden="true" />
              <span>Recibo</span>
            </button>
          )}

          {entry.can_delete && (
            <button
              type="button"
              data-testid={`cash-row-delete-trigger-${entry.entry_type}:${entry.entry_id}`}
              onClick={() => openDeleteModal(entry)}
              aria-label={`Excluir ${entry.title}`}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-red-400/60 hover:text-red-300"
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    ) : (
      <article
        key={key}
        data-testid={`cash-entry-row-${entry.entry_type}-${entry.entry_id}`}
        className="flex flex-col gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            {isExpense ? (
              <ArrowDownCircle
                size={16}
                className="mt-0.5 shrink-0 text-red-300"
              />
            ) : isPending ? (
              <Clock size={16} className="mt-0.5 shrink-0 text-amber-300" />
            ) : (
              <ArrowUpCircle
                size={16}
                className="mt-0.5 shrink-0 text-emerald-400"
              />
            )}
            <div className="min-w-0">
              <p className="break-words text-xs font-semibold leading-snug text-mq-white">
                {entry.title}
              </p>
              <span
                className={`mt-1 inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  isExpense
                    ? 'border-red-400/40 bg-red-950/35 text-red-200'
                    : isPending
                      ? 'border-amber-400/40 bg-amber-950/35 text-amber-200'
                      : entry.flow === 'received'
                        ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-300'
                        : 'border-mq-gold/40 bg-mq-gold/10 text-mq-gold'
                }`}
              >
                {FLOW_BADGE_LABELS[entry.flow]}
              </span>
            </div>
          </div>

          <div className="shrink-0 text-right">
            <p
              className={`font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${amountClass}`}
            >
              {amountPrefix ? `${amountPrefix} ` : ''}
              {formatPriceBRL(entry.amount)}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-mq-border/50 pt-2">
          <p className="min-w-0 flex-1 text-[11px] leading-snug text-mq-muted">
            {subtitleText}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {entry.entry_type === 'payment' && entry.flow === 'received' && (
              <button
                type="button"
                data-testid="cash-open-receipt-btn"
                onClick={() => openReceiptFromEntry(entry)}
                aria-label="Abrir recibo oficial"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold"
              >
                <ReceiptText size={12} aria-hidden="true" />
                <span>Recibo</span>
              </button>
            )}

            {entry.can_delete && (
              <button
                type="button"
                data-testid={`cash-row-delete-trigger-${entry.entry_type}:${entry.entry_id}`}
                onClick={() => openDeleteModal(entry)}
                aria-label={`Excluir ${entry.title}`}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-red-400/60 hover:text-red-300"
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  const expandedMeta = useMemo(() => {
    switch (expandedView) {
      case 'statement':
        return {
          title: 'Extrato Geral do Caixa',
          subtitle: `${allEntries.length} lançamento(s) · Saldo do Caixa: ${formatPriceBRL(summary.net_balance)}`,
          Icon: Wallet,
        };
      case 'payments':
        return {
          title: 'Recebimentos de Atendimentos',
          subtitle: `${receivedEntries.length} pagamento(s) recebido(s) · Total: ${formatPriceBRL(summary.total_received_services)}`,
          Icon: ReceiptText,
        };
      case 'manual':
        return {
          title: 'Lançamentos Manuais de Caixa',
          subtitle: `${manualEntries.length} lançamento(s) · Entradas: ${formatPriceBRL(summary.total_manual_income)} · Saídas: ${formatPriceBRL(summary.total_expenses)}`,
          Icon: ArrowUpCircle,
        };
      case 'pendencies':
        return {
          title: 'Pendências e A Receber',
          subtitle:
            pendCount > 0
              ? `${pendCount} item(ns) em aberto · Total a receber: ${formatPriceBRL(pendTotal)}`
              : 'Nenhuma pendência ou valor a receber em aberto',
          Icon: AlertTriangle,
        };
      case 'forecast':
        return {
          title: 'Receita Prevista da Agenda',
          subtitle: forecastSummary.lastAppointmentDate
            ? `Previsão até ${formatDateBR(forecastSummary.lastAppointmentDate)} · ${forecastSummary.appointmentsCount} atendimento(s) · Não somada ao saldo do caixa`
            : 'Nenhum agendamento válido na agenda no momento',
          Icon: TrendingUp,
        };
      case 'monthly_closing':
        return {
          title: 'Fechamento Mensal Contábil',
          subtitle:
            'Resumo executivo do mês, conciliação por forma de pagamento e exportação 1-clique em PDF e CSV',
          Icon: FileSpreadsheet,
        };
      default:
        return null;
    }
  }, [
    expandedView,
    allEntries.length,
    receivedEntries.length,
    manualEntries.length,
    summary.net_balance,
    summary.total_received_services,
    summary.total_manual_income,
    summary.total_expenses,
    pendCount,
    pendTotal,
    forecastSummary.lastAppointmentDate,
    forecastSummary.appointmentsCount,
  ]);

  if (loading && !hasLoadedOverviewRef.current) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<FinanceCashSkeleton />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="admin-cashflow-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Cabeçalho fixo com Data + Botões de Ação Contábil */}
      <header className="flex shrink-0 flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="w-full min-w-0 lg:w-auto">
          <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl">
            Livro Caixa e Pagamentos
          </h1>
        </div>

        <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 lg:w-auto lg:gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1 lg:flex-none">
            <input
              type="date"
              aria-label="Data de referência"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) {
                  manualDatePickedRef.current = e.target.value !== clock.todayIso;
                  setSelectedDate(e.target.value);
                }
              }}
              className="h-9 w-full min-w-0 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none sm:px-2.5 lg:h-[38px] lg:w-auto"
            />
            {selectedDate !== clock.todayIso && (
              <button
                type="button"
                onClick={() => {
                  manualDatePickedRef.current = false;
                  setSelectedDate(clock.todayIso);
                }}
                className="h-9 shrink-0 rounded-lg border border-mq-gold/45 bg-mq-charcoal px-2 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold/10 whitespace-nowrap lg:h-[38px]"
              >
                Hoje
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="cash-new-entry-btn"
            onClick={() => openCashModal('expense')}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg bg-mq-gold px-2.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:h-[38px] sm:gap-1.5 sm:px-3"
          >
            <Plus size={14} className="shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Novo Lançamento</span>
            <span className="sm:hidden">Lançar</span>
          </button>

          <button
            type="button"
            data-testid="cash-record-payment-btn"
            onClick={() => {
              const firstApt = auxPayload?.appointments[0];
              setPaymentTarget(
                firstApt
                  ? {
                      appointmentId: firstApt.id,
                      clientId: firstApt.clientId,
                      clientName: resolveArchivedClientName(
                        firstApt,
                        'Cliente arquivado',
                      ),
                      clientPhone: firstApt.clientPhone,
                      serviceName: firstApt.serviceName,
                      scheduledDate: firstApt.scheduledDate,
                      startTime: firstApt.startTime,
                      bookingCode: firstApt.bookingCode,
                      totalPrice: firstApt.price,
                    }
                  : {
                      clientName: 'Atendimento Avulso',
                      serviceName: 'Serviço no Estúdio',
                      totalPrice: 150,
                    },
              );
            }}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap sm:h-[38px] sm:gap-1.5 sm:px-3"
          >
            <ReceiptText size={14} className="shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Lançar Pagamento</span>
            <span className="sm:hidden">Pagar</span>
          </button>

          <button
            type="button"
            data-testid="cash-open-monthly-closing-btn"
            onClick={() => openExpandedSubView('monthly_closing')}
            className="hidden min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-gold/10 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap lg:inline-flex"
          >
            <FileSpreadsheet size={14} aria-hidden="true" />
            <span>Fechamento Mensal</span>
          </button>

          <button
            type="button"
            data-testid="cash-export-pdf-btn"
            onClick={() => handleExportAccountingPdf('all')}
            aria-label="Exportar livro caixa em PDF"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap lg:h-[38px] lg:w-auto lg:px-3"
          >
            <FileText size={14} className="shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">Exportar PDF</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadCash(selectedDate, true);
            }}
            disabled={refreshing}
            aria-label="Atualizar livro caixa"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 lg:h-[38px]"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-mq-gold' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {/* Área principal com rolagem isolada e zero vazamento horizontal */}
      <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2.5 overflow-x-hidden pr-0.5 pb-4 lg:gap-3">
        {/* 1. Cards de Totais do Caixa (fonte única: RPC admin_get_cash_overview) */}
        <section
          aria-label="Resumo contábil do livro caixa"
          className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-5 lg:gap-2.5"
        >
          <article className="col-span-2 rounded-xl border border-mq-gold/60 bg-mq-charcoal px-3.5 py-2.5 lg:col-span-1">
            <div className="flex items-center justify-between text-[11px] text-mq-gold">
              <span>Saldo do Caixa</span>
              <Wallet size={14} className="text-mq-gold" />
            </div>
            <p
              data-testid="cash-summary-balance"
              className="mt-1 font-mono text-lg font-semibold text-mq-gold tabular-nums"
            >
              {loading ? '—' : formatPriceBRL(summary.net_balance)}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
              Hoje: {loading ? '—' : formatPriceBRL(summary.today_balance)}
            </p>
          </article>

          <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Recebidos</span>
              <ReceiptText size={14} className="text-emerald-400" />
            </div>
            <p
              data-testid="cash-summary-received"
              className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary.total_received_services)}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
              {receivedEntries.length} atendimento(s)
            </p>
          </article>

          <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Entradas</span>
              <ArrowUpCircle size={14} className="text-emerald-400" />
            </div>
            <p
              data-testid="cash-summary-income"
              className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary.total_income)}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
              Avulsas: {loading ? '—' : formatPriceBRL(summary.total_manual_income)}
            </p>
          </article>

          <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Saídas / Despesas</span>
              <ArrowDownCircle size={14} className="text-red-300" />
            </div>
            <p
              data-testid="cash-summary-expense"
              className="mt-1 font-mono text-base font-semibold text-red-300 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary.total_expenses)}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
              Hoje: {loading ? '—' : formatPriceBRL(summary.today_expenses)}
            </p>
          </article>

          <button
            type="button"
            onClick={() => openExpandedSubView('pendencies')}
            className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
              pendCount > 0 || pendTotal > 0
                ? 'border-amber-400/55 bg-mq-charcoal hover:border-amber-300'
                : 'border-mq-border bg-mq-charcoal hover:border-mq-gold/50'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Pendentes</span>
              <Clock size={14} className="text-amber-300" />
            </div>
            <p
              data-testid="cash-summary-pending"
              className="mt-1 font-mono text-base font-semibold text-amber-300 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(pendTotal)}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-mq-muted tabular-nums">
              {pendCount > 0 ? `${pendCount} pendência(s)` : 'Sem pendências'}
            </p>
          </button>
        </section>

        {/* 2. Espaço Reservado — Receita Prevista da Agenda (NÃO somada ao caixa) */}
        <section
          aria-label="Receita prevista da agenda"
          data-testid="cash-forecast-revenue-card"
          className="shrink-0 rounded-xl border border-dashed border-mq-gold/55 bg-mq-black/75 px-3.5 py-3 lg:px-4"
        >
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-mq-gold/45 bg-mq-gold/10 text-mq-gold">
                <CalendarClock size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-sm font-semibold text-mq-white lg:text-base">
                    Receita Prevista
                  </h2>
                  <span className="rounded border border-mq-gold/35 bg-mq-charcoal px-2 py-0.5 text-[10px] font-medium text-mq-muted">
                    Espaço reservado · não somada ao saldo do caixa
                  </span>
                </div>
                <p
                  data-testid="cash-forecast-last-date"
                  className="mt-1 text-xs text-mq-muted"
                >
                  {loading ? (
                    'Sincronizando agenda...'
                  ) : forecastSummary.lastAppointmentDate ? (
                    <>
                      Previsão acumulada até{' '}
                      <strong className="font-mono text-mq-white tabular-nums">
                        {formatDateBR(forecastSummary.lastAppointmentDate)}
                      </strong>{' '}
                      (último agendamento) ·{' '}
                      <span className="font-mono text-mq-gold/90 tabular-nums">
                        {forecastSummary.appointmentsCount}{' '}
                        {forecastSummary.appointmentsCount === 1
                          ? 'agendamento'
                          : 'agendamentos'}
                      </span>
                    </>
                  ) : (
                    'Nenhum agendamento ativo encontrado na agenda.'
                  )}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-mq-border/60 pt-2.5 sm:justify-end sm:border-t-0 sm:pt-0">
              <div className="text-left sm:text-right">
                <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                  Previsão da agenda
                </p>
                <p
                  data-testid="cash-forecast-revenue-value"
                  className="font-mono text-lg font-bold text-mq-gold tabular-nums lg:text-xl"
                >
                  {loading ? '—' : formatPriceBRL(forecastSummary.forecastRevenue)}
                </p>
              </div>

              <button
                type="button"
                data-testid="cash-tab-forecast"
                onClick={() => openExpandedSubView('forecast')}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
              >
                <Maximize2 size={13} aria-hidden="true" />
                <span>Ver detalhes</span>
              </button>
            </div>
          </div>
        </section>

        {/* 3. Conciliação Contábil por Meio de Pagamento */}
        <section
          aria-label="Conciliação por meio de pagamento"
          data-testid="cash-reconciliation-bar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-charcoal/90 px-3 py-2 text-[11px]"
        >
          <div className="flex items-center gap-1.5 font-semibold text-mq-gold">
            <Landmark size={13} className="shrink-0" aria-hidden="true" />
            <span>Conciliação de Recebidos:</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-mq-white">
            <span>
              <span className="text-mq-muted">Pix:</span>{' '}
              {formatPriceBRL(methodBreakdown.pix)}
            </span>
            <span>
              <span className="text-mq-muted">Dinheiro:</span>{' '}
              {formatPriceBRL(methodBreakdown.cash)}
            </span>
            <span>
              <span className="text-mq-muted">Cartão:</span>{' '}
              {formatPriceBRL(methodBreakdown.card)}
            </span>
            <span className="text-mq-muted">
              {methodBreakdown.receivedCount} recebimento(s)
            </span>
          </div>
        </section>

        {/* 4. Sub-telas Expansíveis (Mobile e Desktop) */}
        <section
          aria-label="Subtelas do livro caixa"
          data-testid="cash-subscreens-grid"
          className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5 lg:gap-2.5"
        >
          <button
            type="button"
            data-testid="cash-tab-statement"
            onClick={() => openExpandedSubView('statement', 'all')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/70 hover:bg-mq-charcoal/80"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/35 bg-mq-black text-mq-gold">
                <Wallet size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold transition-transform group-hover:translate-x-0.5">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">
                Extrato Geral
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {allEntries.length} movimento(s) · Saldo{' '}
                <span className="font-mono text-mq-white tabular-nums">
                  {formatPriceBRL(summary.net_balance)}
                </span>
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-payments"
            onClick={() => openExpandedSubView('statement', 'received')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/70 hover:bg-mq-charcoal/80"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/35 bg-mq-black text-emerald-400">
                <ReceiptText size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold transition-transform group-hover:translate-x-0.5">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">Recebidos</p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {receivedEntries.length} pagamento(s) · Total{' '}
                <span className="font-mono text-emerald-400 tabular-nums">
                  {formatPriceBRL(summary.total_received_services)}
                </span>
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-manual"
            onClick={() => openExpandedSubView('manual')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/70 hover:bg-mq-charcoal/80"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/35 bg-mq-black text-mq-gold">
                <ArrowUpCircle size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold transition-transform group-hover:translate-x-0.5">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">Lançamentos</p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {manualEntries.length} entrada(s) e saída(s) manuais no caixa
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-pendencies"
            onClick={() => openExpandedSubView('pendencies')}
            className={`group flex flex-col justify-between gap-2 rounded-xl border p-3.5 text-left transition-colors ${
              pendCount > 0 || pendTotal > 0
                ? 'border-amber-400/60 bg-amber-950/20 hover:border-amber-300'
                : 'border-mq-border bg-mq-charcoal hover:border-mq-gold/70'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/45 bg-mq-black text-amber-300">
                <AlertTriangle size={15} aria-hidden="true" />
              </span>
              <div className="flex items-center gap-1.5">
                {pendCount > 0 && (
                  <span
                    data-testid="cash-pendencies-badge"
                    className="inline-flex items-center rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-mq-black tabular-nums"
                  >
                    {pendCount}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold transition-transform group-hover:translate-x-0.5">
                  <span>Abrir</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </span>
              </div>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">
                Pendências e A Receber
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {pendTotal > 0 ? (
                  <>
                    Em aberto:{' '}
                    <span className="font-mono font-semibold text-amber-300 tabular-nums">
                      {formatPriceBRL(pendTotal)}
                    </span>
                  </>
                ) : (
                  'Tudo em dia · sem valores pendentes'
                )}
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-monthly-closing"
            onClick={() => openExpandedSubView('monthly_closing')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-gold/55 bg-mq-black/85 p-3.5 text-left transition-colors hover:border-mq-gold hover:bg-mq-charcoal"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                <FileSpreadsheet size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold transition-transform group-hover:translate-x-0.5">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">
                Fechamento Mensal
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                Relatório contábil com PDF e CSV em 1 clique
              </p>
            </div>
          </button>
        </section>

        {/* 5. Extrato Geral interativo no Desktop (com filtros Todos / Recebidos / Entradas / Saídas) */}
        {isDesktop && (
          <section
            aria-label="Extrato Geral do Caixa"
            data-testid="cash-inline-statement-section"
            className="flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-mq-border px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {STATEMENT_FILTER_OPTIONS.map((opt) => {
                  const active = statementFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`cash-inline-filter-${opt.id}`}
                      onClick={() => setStatementFilter(opt.id)}
                      className={`h-8 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid="cash-expand-statement-btn"
                onClick={() => openExpandedSubView('statement')}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                <Maximize2 size={13} aria-hidden="true" />
                <span>Expandir Extrato Geral</span>
              </button>
            </div>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-3">
              {loading ? (
                <div className="flex h-full min-h-[120px] items-center justify-center text-xs text-mq-muted">
                  Sincronizando extrato geral do caixa...
                </div>
              ) : inlineStatementEntries.length === 0 ? (
                <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                  <Wallet size={20} />
                  <span>Nenhum lançamento encontrado para este filtro.</span>
                </div>
              ) : (
                inlineStatementEntries.map((entry) => renderEntryRow(entry))
              )}
            </div>
          </section>
        )}
      </div>

      {/* MODAL EXPANSÍVEL DAS SUBTELAS DO CAIXA */}
      {expandedView && expandedMeta && (
        <div
          data-testid="cash-expanded-subview-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-subview-modal-title"
          className={`fixed inset-0 z-50 flex items-center justify-center bg-black/85 ${
            isDesktop ? 'p-6' : 'p-0'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !deleteTarget) {
              setExpandedView(null);
            }
          }}
        >
          <div
            className={`flex w-full flex-col overflow-hidden bg-mq-charcoal shadow-2xl ${
              isDesktop
                ? 'h-[92dvh] max-h-[92dvh] max-w-5xl rounded-xl border border-mq-gold/55'
                : 'h-[100dvh] max-h-[100dvh] rounded-none border-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
            }`}
          >
            {/* Cabeçalho fixo */}
            <header className="flex shrink-0 items-center justify-between gap-2.5 border-b border-mq-border bg-mq-black px-4 py-3 sm:px-5 sm:py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                  <expandedMeta.Icon size={17} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2
                    id="cash-subview-modal-title"
                    className="truncate text-sm font-semibold text-mq-white sm:text-base"
                  >
                    {expandedMeta.title}
                  </h2>
                  <p className="truncate text-[11px] text-mq-muted">
                    {expandedMeta.subtitle}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {expandedView === 'manual' && (
                  <button
                    type="button"
                    onClick={() => openCashModal('expense')}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span className="hidden sm:inline">Novo Lançamento</span>
                    <span className="sm:hidden">Lançar</span>
                  </button>
                )}

                {expandedView !== 'pendencies' &&
                  expandedView !== 'forecast' &&
                  expandedView !== 'monthly_closing' && (
                  <button
                    type="button"
                    onClick={() =>
                      handleExportAccountingPdf(
                        expandedView === 'statement' ? statementScope : 'all',
                      )
                    }
                    aria-label="Exportar visualização atual em PDF"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span className="hidden sm:inline">PDF</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="cash-subview-close-btn"
                  onClick={() => setExpandedView(null)}
                  aria-label="Fechar subtela"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Navegação rápida entre subtelas */}
            <div className="shrink-0 border-b border-mq-border bg-mq-black/50 px-3 py-2 sm:px-5">
              <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(
                  [
                    { id: 'statement', label: 'Extrato Geral' },
                    { id: 'payments', label: 'Recebidos' },
                    { id: 'manual', label: 'Lançamentos' },
                    {
                      id: 'pendencies',
                      label:
                        pendCount > 0
                          ? `Pendências (${pendCount})`
                          : 'Pendências e A Receber',
                    },
                    { id: 'forecast', label: 'Receita Prevista' },
                    { id: 'monthly_closing', label: 'Fechamento Mensal' },
                  ] as const
                ).map((item) => {
                  const active = expandedView === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`cash-modal-switch-${item.id}`}
                      onClick={() => {
                        setExpandedView(item.id);
                        if (item.id === 'payments') {
                          setStatementFilter('received');
                        }
                      }}
                      className={`inline-flex h-8 shrink-0 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : item.id === 'pendencies' && pendCount > 0
                            ? 'border-amber-400/50 bg-amber-950/30 text-amber-200 hover:bg-amber-950/50'
                            : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/50 hover:text-mq-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Filtros do Extrato Geral (Todos / Recebidos / Entradas / Saídas / Pendentes) */}
            {expandedView === 'statement' && (
              <div className="shrink-0 border-b border-mq-border/70 bg-mq-black/30 px-3 py-2 sm:px-5">
                <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {STATEMENT_FILTER_OPTIONS.map((opt) => {
                    const active = statementFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`cash-modal-filter-${opt.id}`}
                        onClick={() => setStatementFilter(opt.id)}
                        className={`inline-flex h-7 shrink-0 items-center rounded-md border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'border-mq-gold bg-mq-gold/20 text-mq-gold'
                            : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Barra de busca + filtro de período */}
            {expandedView !== 'monthly_closing' && (
              <div className="flex shrink-0 flex-col gap-2 border-b border-mq-border/70 px-3 py-2 sm:flex-row sm:items-center sm:px-5 sm:py-2.5">
                <div className="relative flex-1">
                  <Search
                    size={14}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                  />
                  <input
                    type="search"
                    data-testid="cash-modal-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={
                      expandedView === 'forecast'
                        ? 'Filtrar por cliente, serviço, código ou data...'
                        : 'Filtrar por cliente, categoria, forma ou descrição...'
                    }
                    className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                {expandedView === 'statement' && (
                  <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-black p-1">
                    <button
                      type="button"
                      data-testid="cash-scope-all-btn"
                      onClick={() => setStatementScope('all')}
                      className={`h-7 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        statementScope === 'all'
                          ? 'bg-mq-gold text-mq-black'
                          : 'text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      Todo o Histórico
                    </button>
                    <button
                      type="button"
                      data-testid="cash-scope-day-btn"
                      onClick={() => setStatementScope('day')}
                      className={`h-7 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        statementScope === 'day'
                          ? 'bg-mq-gold text-mq-black'
                          : 'text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      Dia ({formatDateBR(selectedDate)})
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Conteúdo principal rolável da subtela */}
            <div
              data-testid="cash-expanded-subview-list"
              className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-3 sm:p-5"
            >
              {expandedView === 'monthly_closing' ? (
                <AdminMonthlyClosingPanel
                  isDesktop={isDesktop}
                  initialDateIso={selectedDate}
                />
              ) : expandedView === 'forecast' ? (
                <>
                  <div className="mb-2 grid grid-cols-1 gap-2 rounded-xl border border-dashed border-mq-gold/55 bg-mq-black p-3.5 sm:grid-cols-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                        Receita Prevista Total
                      </p>
                      <p className="mt-0.5 font-mono text-lg font-bold text-mq-gold tabular-nums">
                        {formatPriceBRL(forecastSummary.forecastRevenue)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                        Última Data Agendada
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-mq-white tabular-nums">
                        {forecastSummary.lastAppointmentDate
                          ? `Até ${formatDateBR(forecastSummary.lastAppointmentDate)}`
                          : 'Sem agendamentos'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                        Atendimentos na Previsão
                      </p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-mq-white tabular-nums">
                        {forecastSummary.appointmentsCount} válido(s) · sincronizado com a Agenda
                      </p>
                    </div>
                  </div>

                  {forecastAppointments.length === 0 ? (
                    <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                      <CalendarClock size={22} className="text-mq-gold/70" />
                      <span>Nenhum agendamento ativo encontrado na previsão.</span>
                    </div>
                  ) : (
                    forecastAppointments.map((apt) => {
                      const isLatestDate =
                        Boolean(forecastSummary.lastAppointmentDate) &&
                        apt.scheduledDate === forecastSummary.lastAppointmentDate;
                      return (
                        <article
                          key={apt.id}
                          className={`flex flex-col gap-1.5 rounded-lg border px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                            isLatestDate
                              ? 'border-mq-gold/55 bg-mq-black'
                              : 'border-mq-border bg-mq-black'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                                {formatDateBR(apt.scheduledDate)} ·{' '}
                                {formatTimeShort(apt.startTime)}
                              </span>
                              <span className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] font-semibold text-mq-muted">
                                {APPOINTMENT_STATUS_LABELS[apt.status] ?? apt.status}
                              </span>
                              {isLatestDate && (
                                <span className="rounded border border-mq-gold/50 bg-mq-gold/15 px-1.5 py-0.5 text-[10px] font-semibold text-mq-gold">
                                  Última data da agenda
                                </span>
                              )}
                            </div>
                            <p className="mt-1 truncate text-xs font-semibold text-mq-white">
                              {resolveArchivedClientName(apt, 'Cliente arquivado')} —{' '}
                              <span className="text-mq-muted">{apt.serviceName}</span>
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-mq-border/50 pt-1.5 sm:border-t-0 sm:pt-0">
                            <span className="font-mono text-sm font-bold text-mq-gold tabular-nums">
                              {formatPriceBRL(apt.price)}
                            </span>
                          </div>
                        </article>
                      );
                    })
                  )}
                </>
              ) : expandedView === 'pendencies' ? (
                pendencies.loading && filteredPendencies.length === 0 ? (
                  <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-mq-muted">
                    Sincronizando pendências e contas a receber...
                  </div>
                ) : filteredPendencies.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                    <CheckCircle2 size={24} className="text-emerald-400" />
                    <span>
                      Nenhuma pendência ou pagamento a receber em aberto.
                    </span>
                  </div>
                ) : (
                  filteredPendencies.map((item) => {
                    const isSnoozed = isPendencySnoozedNow(item);

                    if (isCopyrightContractPendency(item.pendencyType)) {
                      const contractCode =
                        item.contractCode || COPYRIGHT_CONTRACT_CODE;
                      const descriptionText =
                        item.reason ||
                        item.notes ||
                        'Seu Contrato de Direitos Autorais do sistema ainda aguarda sua assinatura eletrônica obrigatória.';

                      return (
                        <article
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          data-testid={`cash-pendency-row-${item.id}`}
                          data-pendency-type="copyright_contract_signature"
                          onClick={() =>
                            handleNavigateCopyrightContract({
                              autoOpenSignModal: true,
                            })
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              handleNavigateCopyrightContract({
                                autoOpenSignModal: true,
                              });
                            }
                          }}
                          className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-[#C9A24B]/60 bg-gradient-to-br from-[#1C170D] via-[#121212] to-[#171209] px-4 py-3.5 shadow-[0_8px_24px_rgba(201,162,75,0.12)] transition-all hover:border-[#E6C677] sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded border border-[#C9A24B]/55 bg-[#C9A24B]/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#E6C677]">
                                <FileSignature size={11} aria-hidden="true" />
                                Assinatura Obrigatória
                              </span>
                              <span className="inline-flex items-center rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-[#E7DEC8]">
                                {contractCode}
                              </span>
                              <span className="inline-flex items-center rounded border border-amber-400/35 bg-amber-950/35 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                                Pendente até assinatura
                              </span>
                              {isSnoozed && (
                                <span
                                  data-testid={`cash-pendency-snoozed-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-muted"
                                >
                                  <Clock size={10} aria-hidden="true" />
                                  <span>Lembrete adiado por 24h</span>
                                </span>
                              )}
                            </div>

                            <p className="text-xs sm:text-sm font-semibold text-[#F7F1E3] group-hover:text-[#E6C677] transition-colors">
                              {item.title ||
                                'Assinatura pendente - Contrato de Direitos Autorais'}
                            </p>

                            <p className="text-[11px] leading-relaxed text-[#D7CEBC]">
                              {descriptionText}
                            </p>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#C9A24B]/20 pt-2.5 sm:border-t-0 sm:pt-0">
                            <button
                              type="button"
                              data-testid={`cash-pendency-copyright-view-${item.id}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleNavigateCopyrightContract({
                                  autoOpenSignModal: false,
                                });
                              }}
                              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[#C9A24B]/35 bg-white/5 px-3 text-xs font-medium text-[#E6C677] transition-colors hover:bg-white/10 whitespace-nowrap"
                            >
                              <FileText size={13} aria-hidden="true" />
                              <span>Visualizar contrato</span>
                            </button>

                            <button
                              type="button"
                              data-testid={`cash-pendency-copyright-sign-${item.id}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleNavigateCopyrightContract({
                                  autoOpenSignModal: true,
                                });
                              }}
                              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-3 text-xs font-semibold text-[#111111] shadow-[0_4px_14px_rgba(201,162,75,0.28)] transition-all hover:brightness-110 whitespace-nowrap"
                            >
                              <FileSignature size={13} aria-hidden="true" />
                              <span>{item.actionLabel || 'Ir para assinatura'}</span>
                            </button>
                          </div>
                        </article>
                      );
                    }

                    const isPastService = isPastAppointmentPendency(
                      item.pendencyType,
                    );
                    const isPayment = isOverduePaymentPendency(
                      item.pendencyType,
                    );
                    const isRenewal = isRenewalDecisionPendency(
                      item.pendencyType,
                    );
                    const isLateCancel = isLateCancellationPendency(
                      item.pendencyType,
                    );
                    const isClientResched = isClientReschedulePendency(
                      item.pendencyType,
                    );
                    const isReschedReview = isRescheduledReviewPendency(
                      item.pendencyType,
                    );
                    const isOverdue = isDeferredPaymentOverdue(
                      item,
                      clock.todayIso,
                    );

                    const badgeLabel = isPastService
                      ? 'Atendimento encerrado'
                      : isLateCancel
                        ? 'Cancelamento fora do prazo'
                        : isRenewal
                          ? 'Reagendamento pendente'
                          : isClientResched
                            ? 'Pediu reagendamento'
                            : isReschedReview
                              ? 'Reagendamento para conferência'
                              : isOverdue
                                ? 'Vencido / Hoje'
                                : 'A Receber Futuro';

                    const badgeStyle = isPastService
                      ? 'border-mq-gold/50 bg-mq-gold/15 text-mq-gold'
                      : isLateCancel
                        ? 'border-red-400/50 bg-red-950/45 text-red-200'
                        : isRenewal
                          ? 'border-orange-400/50 bg-orange-950/40 text-orange-200'
                          : isOverdue
                            ? 'border-amber-400/60 bg-amber-950/50 text-amber-200'
                            : 'border-sky-400/45 bg-sky-950/40 text-sky-200';

                    return (
                      <article
                        key={item.id}
                        data-testid={`cash-pendency-row-${item.id}`}
                        className={`flex flex-col gap-2 rounded-lg border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between ${
                          isPastService
                            ? 'border-mq-gold/50 bg-mq-black'
                            : isOverdue || isLateCancel
                              ? 'border-amber-400/60 bg-amber-950/15'
                              : 'border-mq-border bg-mq-black'
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badgeStyle}`}
                            >
                              {badgeLabel}
                            </span>

                            {item.isPreRegistered ? (
                              <ContactChannelBadge
                                channel={item.contactChannel}
                              />
                            ) : (
                              <span className="inline-flex items-center rounded border border-emerald-400/35 bg-emerald-950/25 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                                Cadastrado
                              </span>
                            )}

                            {isSnoozed && (
                              <span
                                data-testid={`cash-pendency-snoozed-${item.id}`}
                                className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-muted"
                              >
                                <Clock size={10} aria-hidden="true" />
                                <span>Adiada na tela por 24h</span>
                              </span>
                            )}
                          </div>

                          <p className="truncate text-xs font-semibold text-mq-white">
                            {item.clientName} —{' '}
                            <span className="text-mq-gold">
                              {item.serviceName}
                            </span>
                          </p>

                          {(() => {
                            const resolvedRange = resolveAppointmentTimeRange(item);
                            return (
                              <>
                                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                                  <span data-testid={`cash-pendency-time-range-${item.id}`}>
                                    Atendimento: {formatDateBR(item.scheduledDate)} ·{' '}
                                    {resolvedRange.label}
                                  </span>
                                  {item.dueDate && isPayment && (
                                    <span
                                      className={
                                        isOverdue
                                          ? 'font-semibold text-amber-300'
                                          : 'text-sky-200'
                                      }
                                    >
                                      · Combinado: {formatDateBR(item.dueDate)}
                                    </span>
                                  )}
                                </p>

                                {item.notes && (
                                  <p className="truncate text-[11px] text-mq-muted">
                                    {sanitizePendencyMessageTimeRange(
                                      item.notes,
                                      resolvedRange,
                                    )}
                                  </p>
                                )}
                              </>
                            );
                          })()}
                        </div>

                        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-mq-border/50 pt-2 sm:border-t-0 sm:pt-0">
                          {isPayment && (
                            <div className="text-left sm:text-right">
                              <p className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                                {formatPriceBRL(item.amountPending)}
                              </p>
                              {item.amountPaid > 0 && (
                                <p className="font-mono text-[10px] text-emerald-400 tabular-nums">
                                  Já pago: {formatPriceBRL(item.amountPaid)}
                                </p>
                              )}
                            </div>
                          )}

                          <button
                            type="button"
                            data-testid={`cash-pendency-resolve-btn-${item.id}`}
                            onClick={() => pendencies.openModal(item.id)}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                          >
                            {isPayment ? (
                              <ReceiptText size={13} aria-hidden="true" />
                            ) : (
                              <AlertTriangle size={13} aria-hidden="true" />
                            )}
                            <span>
                              {isPayment ? 'Receber Agora' : 'Resolver'}
                            </span>
                          </button>
                        </div>
                      </article>
                    );
                  })
                )
              ) : loading ? (
                <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-mq-muted">
                  Sincronizando extrato geral do caixa...
                </div>
              ) : activeModalEntries.length === 0 ? (
                <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                  <Wallet size={22} />
                  <span>Nenhuma movimentação encontrada para este filtro.</span>
                </div>
              ) : (
                activeModalEntries.map((entry) => renderEntryRow(entry))
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL COMPACTO DE CONFIRMAÇÃO DE EXCLUSÃO (RPC admin_delete_financial_entry) */}
      {deleteTarget && (
        <div
          data-testid="cash-delete-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-delete-confirm-title"
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/85 p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingEntry) {
              setDeleteTarget(null);
              setDeleteReason('');
            }
          }}
        >
          <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-red-400/50 bg-mq-charcoal shadow-2xl">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/45 bg-red-950/40 text-red-300">
                  <Trash2 size={15} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold tracking-wider text-red-300 uppercase">
                    Confirmar Exclusão no Caixa
                  </p>
                  <h2
                    id="cash-delete-confirm-title"
                    className="truncate font-display text-base font-semibold text-mq-white"
                  >
                    Remover lançamento financeiro
                  </h2>
                </div>
              </div>
              <button
                type="button"
                disabled={deletingEntry}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteReason('');
                }}
                aria-label="Fechar confirmação"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white disabled:opacity-50"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4">
              <div className="rounded-lg border border-mq-border bg-mq-black p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="inline-block rounded border border-mq-gold/40 bg-mq-gold/10 px-1.5 py-0.5 text-[10px] font-semibold text-mq-gold">
                      {FLOW_BADGE_LABELS[deleteTarget.flow]}
                    </span>
                    <p
                      data-testid="cash-delete-modal-item-title"
                      className="mt-1.5 break-words text-sm font-semibold text-mq-white"
                    >
                      {deleteTarget.title}
                    </p>
                    <p className="mt-0.5 text-xs text-mq-muted">
                      {[
                        deleteTarget.date ? formatDateBR(deleteTarget.date) : null,
                        deleteTarget.subtitle || null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                      Valor a remover
                    </p>
                    <p
                      data-testid="cash-delete-modal-amount"
                      className="mt-0.5 font-mono text-base font-bold text-red-300 tabular-nums whitespace-nowrap"
                    >
                      {formatPriceBRL(deleteTarget.amount)}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-mq-muted">
                O valor será removido imediatamente do saldo do caixa e sincronizado
                com Dashboard, Relatórios, CRM e Pendências. Um registro de auditoria
                será mantido automaticamente.
              </p>

              <div>
                <label
                  htmlFor="cash-delete-reason"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Motivo da exclusão (opcional)
                </label>
                <input
                  id="cash-delete-reason"
                  data-testid="cash-delete-reason-input"
                  type="text"
                  maxLength={240}
                  disabled={deletingEntry}
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Ex.: Lançamento duplicado ou valor incorreto"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none disabled:opacity-50"
                />
              </div>
            </div>

            <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={deletingEntry}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteReason('');
                }}
                className="min-h-[40px] w-full rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted hover:text-mq-white disabled:opacity-50 sm:w-auto"
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="cash-delete-confirm-btn"
                disabled={deletingEntry}
                onClick={() => {
                  void handleConfirmDeleteEntry();
                }}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-red-400/70 bg-red-600/85 px-4 text-xs font-semibold text-mq-white transition-colors hover:bg-red-600 disabled:opacity-60 sm:w-auto"
              >
                {deletingEntry ? (
                  <>
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    <span>Excluindo...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Confirmar Exclusão</span>
                  </>
                )}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Lançamento Manual de Caixa */}
      {cashModalOpen && (
        <div
          data-testid="cash-manual-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-modal-title"
          className={`fixed inset-0 z-[55] flex items-center justify-center bg-black/85 ${
            isDesktop ? 'p-6' : 'p-2.5'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setCashModalOpen(false);
          }}
        >
          <div
            className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-2xl' : 'max-w-lg'
            }`}
          >
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
              <div>
                <p className="text-[11px] font-semibold text-mq-gold">
                  Livro Caixa · Escrituração
                </p>
                <h2
                  id="cash-modal-title"
                  className="font-display text-base font-semibold text-mq-white"
                >
                  Lançamento Manual de Caixa
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setCashModalOpen(false)}
                aria-label="Fechar modal"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={16} />
              </button>
            </header>

            <form
              onSubmit={(e) => {
                void handleSaveCash(e);
              }}
              className={`mq-scroll-isolated min-h-0 flex-1 space-y-3.5 ${isDesktop ? 'p-5' : 'p-4'}`}
            >
              {cashFormError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{cashFormError}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="cash-type-expense"
                  onClick={() => {
                    setCashType('expense');
                    setCashCategory(CASH_EXPENSE_CATEGORIES[0]);
                  }}
                  className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold ${
                    cashType === 'expense'
                      ? 'border-red-400/70 bg-red-950/40 text-red-200'
                      : 'border-mq-border bg-mq-black text-mq-muted'
                  }`}
                >
                  <ArrowDownCircle size={15} />
                  <span>Despesa / Saída</span>
                </button>
                <button
                  type="button"
                  data-testid="cash-type-income"
                  onClick={() => {
                    setCashType('income');
                    setCashCategory(CASH_INCOME_CATEGORIES[0]);
                  }}
                  className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold ${
                    cashType === 'income'
                      ? 'border-emerald-500/70 bg-emerald-950/40 text-emerald-300'
                      : 'border-mq-border bg-mq-black text-mq-muted'
                  }`}
                >
                  <ArrowUpCircle size={15} />
                  <span>Receita Avulsa</span>
                </button>
              </div>

              <div className={isDesktop ? 'grid grid-cols-2 gap-3.5' : 'space-y-3'}>
                <div>
                  <label
                    htmlFor="cash-cat"
                    className="block text-[11px] font-medium text-mq-muted"
                  >
                    Categoria
                  </label>
                  <select
                    id="cash-cat"
                    value={cashCategory}
                    onChange={(e) => setCashCategory(e.target.value)}
                    className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    {(cashType === 'expense'
                      ? CASH_EXPENSE_CATEGORIES
                      : CASH_INCOME_CATEGORIES
                    ).map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="cash-amount"
                    className="block text-[11px] font-medium text-mq-muted"
                  >
                    Valor (R$)
                  </label>
                  <input
                    id="cash-amount"
                    data-testid="cash-amount-input"
                    type="text"
                    inputMode="decimal"
                    required
                    value={cashAmount}
                    onChange={(e) =>
                      setCashAmount(sanitizeDecimalInput(e.target.value))
                    }
                    placeholder="0,00"
                    className="mt-1 h-11 w-full rounded-lg border border-mq-gold/50 bg-mq-black px-3 font-mono text-sm font-semibold text-mq-gold tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="cash-desc"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Descrição
                </label>
                <input
                  id="cash-desc"
                  data-testid="cash-description-input"
                  type="text"
                  required
                  maxLength={180}
                  value={cashDescription}
                  onChange={(e) => setCashDescription(e.target.value)}
                  placeholder={
                    cashType === 'expense'
                      ? 'Ex.: Reposição urgente de lixas e algodão'
                      : 'Ex.: Venda de óleo de cutícula avulso'
                  }
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setCashModalOpen(false)}
                  className="min-h-[42px] rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  data-testid="cash-submit-btn"
                  disabled={savingCash}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  {savingCash && (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  )}
                  <span>{savingCash ? 'Salvando...' : 'Salvar no caixa'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal rápido de pagamento + Recibo oficial PNG */}
      <AdminPaymentModal
        open={Boolean(paymentTarget)}
        target={paymentTarget}
        sessionToken={sessionToken}
        onClose={() => setPaymentTarget(null)}
        onRecorded={() => {
          triggerFinancialRefresh();
          void loadCash(selectedDate, true);
        }}
      />

      {/* Modal de Recibo Oficial (PNG / WhatsApp / Instagram / PDF) */}
      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        sessionToken={sessionToken}
        audience="admin"
        onClose={() => setReceiptTarget(null)}
      />

      {/* Modal de Pendências acionado diretamente pelo Caixa > Pendências e A Receber */}
      <AdminPendenciesModal
        open={pendencies.modalOpen}
        summary={pendencies.summary}
        focusedPendencyId={pendencies.focusedPendencyId}
        showSnoozed={pendencies.showSnoozedInModal}
        sessionToken={sessionToken}
        onClose={pendencies.closeModal}
        onSnoozed={(message) => pendencies.setSnoozeToast(message)}
        onOpenCopyrightContractSign={handleNavigateCopyrightContract}
        onResolved={() => {
          triggerFinancialRefresh();
          void pendencies.refresh({ silent: true });
          void loadCash(selectedDate, true);
        }}
      />

      {pendencies.snoozeToast && (
        <div
          role="status"
          data-testid="pendencies-snooze-toast"
          className="fixed right-4 bottom-4 z-[60] flex max-w-sm items-center gap-2 rounded-xl border border-mq-gold/60 bg-mq-charcoal px-4 py-3 text-xs font-medium text-mq-white shadow-2xl"
        >
          <Clock size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
          <span>{pendencies.snoozeToast}</span>
        </div>
      )}
    </div>
  );
}
