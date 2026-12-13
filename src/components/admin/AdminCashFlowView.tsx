import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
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
import { useStudioClock } from '../../hooks/useStudioClock';
import {
  createAdminCashTransaction,
  deleteAdminCashTransaction,
  deleteAdminPayment,
  fetchAdminCashFlow,
  peekCachedAdminCashFlow,
  type AdminCashFlowPayload,
} from '../../services/financeService';
import type { CashTransactionType } from '../../types/database';
import {
  isDeferredPaymentOverdue,
  isPendencySnoozedNow,
  type AdminPendencyRecord,
} from '../../utils/adminPendencies';
import { formatPriceBRL } from '../../utils/catalog';
import {
  CASH_EXPENSE_CATEGORIES,
  CASH_INCOME_CATEGORIES,
  computeConsolidatedCashSummary,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentMethodBreakdown,
  filterNonMirroredCashTransactions,
  findMirroredCashTransactionIdsForPayment,
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
  type CashTransactionRecord,
  type PaymentRecord,
} from '../../utils/crmFinance';
import { toast } from '../../utils/toastBus';
import { buildCashFlowLedgerPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  toStudioIsoDate,
  type AppointmentRecord,
} from '../../utils/scheduling';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../../utils/numericInput';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import { AdminPendenciesModal } from '../AdminPendenciesModal';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';
import { ContactChannelBadge } from './PreRegistrationChannelControls';

interface AdminCashFlowViewProps {
  readonly sessionToken?: string | null;
}

type ExpandedCashView =
  | 'statement'
  | 'payments'
  | 'manual'
  | 'pendencies'
  | 'forecast';

type StatementScope = 'day' | 'all';

interface StatementRow {
  readonly id: string;
  readonly kind: 'payment' | 'cash';
  readonly direction: 'income' | 'expense';
  readonly title: string;
  readonly subtitle: string;
  readonly amount: number;
  readonly pending: number;
  readonly dateIso: string;
  readonly rawPayment?: PaymentRecord;
  readonly rawCash?: CashTransactionRecord;
}

const FORECAST_STATUSES = new Set([
  'pending',
  'confirmed',
  'in_progress',
  'completed',
]);

export function AdminCashFlowView({
  sessionToken = null,
}: AdminCashFlowViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const clock = useStudioClock(30_000);
  const manualDatePickedRef = useRef(false);
  const [selectedDate, setSelectedDate] = useState<string>(() => clock.todayIso);
  const cached = peekCachedAdminCashFlow(selectedDate);

  const [payload, setPayload] = useState<AdminCashFlowPayload | null>(
    () => cached ?? null,
  );
  const [loading, setLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!manualDatePickedRef.current && selectedDate !== clock.todayIso) {
      setSelectedDate(clock.todayIso);
    }
  }, [clock.todayIso, selectedDate]);

  const [expandedView, setExpandedView] = useState<ExpandedCashView | null>(
    null,
  );
  const [statementScope, setStatementScope] = useState<StatementScope>('day');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingRowId, setDeletingRowId] = useState<string | null>(null);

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

  useAutoDismiss(pdfNotice, () => setPdfNotice(null));
  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);
  useAutoDismiss(cashFormError, () => setCashFormError(null), 6000);

  // Pendências e A Receber integradas ao Caixa (inclui adiadas 24h e futuras)
  const pendencies = useAdminPendencies({
    enabled: true,
    sessionToken,
    autoOpenModal: false,
  });

  // Modal de Pagamento de Agendamento
  const [paymentTarget, setPaymentTarget] =
    useState<PaymentModalTarget | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  const hasPayloadRef = useRef<boolean>(false);
  const lastFetchAtRef = useRef<number>(0);

  const loadCash = useCallback(
    async (dateIso: string, force = false) => {
      if (force) setRefreshing(true);
      else if (!hasPayloadRef.current) setLoading(true);
      setErrorMsg(null);
      try {
        const next = await fetchAdminCashFlow(dateIso, sessionToken, { force });
        hasPayloadRef.current = true;
        lastFetchAtRef.current = Date.now();
        setPayload(next);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Falha ao carregar fluxo de caixa.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    void loadCash(selectedDate, false);
  }, [loadCash, selectedDate]);

  // Sincronização automática sempre que agendamentos, pagamentos ou lançamentos mudarem
  useEffect(() => {
    const onFinanceUpdated = () => {
      void loadCash(selectedDate, true);
    };
    const onWindowFocus = () => {
      if (Date.now() - lastFetchAtRef.current < 45_000) return;
      void loadCash(selectedDate, false);
    };
    window.addEventListener('mq:finance-updated', onFinanceUpdated);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('mq:finance-updated', onFinanceUpdated);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [loadCash, selectedDate]);

  // Fecha o modal expandido com tecla ESC
  useEffect(() => {
    if (!expandedView) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !cashModalOpen &&
        !paymentTarget &&
        !receiptTarget &&
        !pendencies.modalOpen
      ) {
        setExpandedView(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    expandedView,
    cashModalOpen,
    paymentTarget,
    receiptTarget,
    pendencies.modalOpen,
  ]);

  const dedupedTransactions = useMemo(
    () =>
      filterNonMirroredCashTransactions(
        payload?.transactions ?? [],
        payload?.payments ?? [],
      ),
    [payload?.transactions, payload?.payments],
  );

  const consolidatedSummary = useMemo(
    () =>
      computeConsolidatedCashSummary(
        payload?.transactions ?? [],
        payload?.payments ?? [],
      ),
    [payload?.transactions, payload?.payments],
  );

  // Receita Prevista sincronizada com Gestão de Agendamentos (separada do saldo do caixa)
  const forecastSummary = useMemo(
    () =>
      payload?.forecastSummary ??
      computeForecastRevenueSummary(payload?.appointments ?? []),
    [payload?.forecastSummary, payload?.appointments],
  );

  const forecastAppointments = useMemo<AppointmentRecord[]>(() => {
    const list = (payload?.appointments ?? []).filter((apt) =>
      FORECAST_STATUSES.has(String(apt.status ?? '').toLowerCase()),
    );
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? list.filter((apt) =>
          `${apt.clientName ?? ''} ${apt.serviceName} ${apt.bookingCode ?? ''} ${apt.scheduledDate}`
            .toLowerCase()
            .includes(q),
        )
      : list;
    return [...filtered].sort((a, b) => {
      const dateCmp = a.scheduledDate.localeCompare(b.scheduledDate);
      return dateCmp !== 0 ? dateCmp : a.startTime.localeCompare(b.startTime);
    });
  }, [payload?.appointments, searchQuery]);

  const buildRowsForView = useCallback(
    (
      view: 'statement' | 'payments' | 'manual',
      scope: StatementScope,
      query: string,
    ): StatementRow[] => {
      const rows: StatementRow[] = [];

      if (view === 'statement' || view === 'payments') {
        for (const p of payload?.payments ?? []) {
          if (p.status === 'refunded') continue;
          if (!p.paidAt || p.amountPaid <= 0) continue;
          const pDate = toStudioIsoDate(p.paidAt);
          if (view === 'statement' && scope === 'day' && pDate !== selectedDate) {
            continue;
          }
          rows.push({
            id: `pay:${p.id}`,
            kind: 'payment',
            direction: 'income',
            title: `${p.clientName ?? 'Cliente'} — ${p.serviceName ?? 'Atendimento'}`,
            subtitle: `${formatDateBR(pDate)} · ${formatPaymentMethodLabel(p.method)} (${PAYMENT_TYPE_LABELS[p.paymentType]})`,
            amount: p.amountPaid,
            pending: p.amountPending,
            dateIso: pDate,
            rawPayment: p,
          });
        }
      }

      if (view === 'statement' || view === 'manual') {
        for (const tx of dedupedTransactions) {
          if (
            view === 'statement' &&
            scope === 'day' &&
            tx.transactionDate !== selectedDate
          ) {
            continue;
          }
          rows.push({
            id: `cash:${tx.id}`,
            kind: 'cash',
            direction: tx.type,
            title: tx.description,
            subtitle: `${formatDateBR(tx.transactionDate)} · ${tx.category}`,
            amount: tx.amount,
            pending: 0,
            dateIso: tx.transactionDate,
            rawCash: tx,
          });
        }
      }

      const q = query.trim().toLowerCase();
      const filtered = q
        ? rows.filter(
            (r) =>
              r.title.toLowerCase().includes(q) ||
              r.subtitle.toLowerCase().includes(q),
          )
        : rows;

      return filtered.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
    },
    [payload?.payments, dedupedTransactions, selectedDate],
  );

  const dayStatementRows = useMemo(
    () => buildRowsForView('statement', 'day', ''),
    [buildRowsForView],
  );

  const allPaymentsRows = useMemo(
    () => buildRowsForView('payments', 'all', ''),
    [buildRowsForView],
  );

  const allManualRows = useMemo(
    () => buildRowsForView('manual', 'all', ''),
    [buildRowsForView],
  );

  const activeModalRows = useMemo<StatementRow[]>(() => {
    if (
      expandedView === 'statement' ||
      expandedView === 'payments' ||
      expandedView === 'manual'
    ) {
      return buildRowsForView(expandedView, statementScope, searchQuery);
    }
    return [];
  }, [expandedView, statementScope, searchQuery, buildRowsForView]);

  const filteredPendencies = useMemo<AdminPendencyRecord[]>(() => {
    const list = pendencies.summary?.allPendencies ?? [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? list.filter((item) =>
          `${item.clientName} ${item.serviceName} ${item.notes} ${item.bookingCode}`
            .toLowerCase()
            .includes(q),
        )
      : list;
    return [...filtered].sort((a, b) => {
      const aOverdue =
        a.pendencyType === 'service_closure' ||
        isDeferredPaymentOverdue(a, clock.todayIso);
      const bOverdue =
        b.pendencyType === 'service_closure' ||
        isDeferredPaymentOverdue(b, clock.todayIso);
      if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
      return (a.dueDate ?? a.scheduledDate).localeCompare(
        b.dueDate ?? b.scheduledDate,
      );
    });
  }, [pendencies.summary?.allPendencies, searchQuery, clock.todayIso]);

  const paymentBreakdown = useMemo(
    () => computePaymentMethodBreakdown(payload?.payments ?? [], selectedDate),
    [payload?.payments, selectedDate],
  );

  const settledPaymentsCount = useMemo(
    () =>
      (payload?.payments ?? []).filter(
        (p) =>
          p.status !== 'refunded' &&
          p.amountPaid > 0 &&
          p.paidAt !== null &&
          toStudioIsoDate(p.paidAt) === selectedDate,
      ).length,
    [payload?.payments, selectedDate],
  );

  const handleExportAccountingPdf = (overrideScope?: 'day' | 'all') => {
    const paymentsList = payload?.payments ?? [];
    const transactionsList = payload?.transactions ?? [];
    const summary =
      payload?.dailySummary ??
      computeDailyCashSummary(transactionsList, paymentsList, selectedDate);
    const scope: 'day' | 'all' =
      overrideScope ??
      (expandedView === 'statement' && statementScope === 'day'
        ? 'day'
        : expandedView === 'payments' ||
            expandedView === 'manual' ||
            (expandedView === 'statement' && statementScope === 'all')
          ? 'all'
          : 'day');
    const spec = buildCashFlowLedgerPdfSpec({
      selectedDate,
      dailySummary: summary,
      overallSummary: consolidatedSummary,
      forecastSummary,
      paymentBreakdown:
        scope === 'all'
          ? computePaymentMethodBreakdown(paymentsList)
          : paymentBreakdown,
      payments: paymentsList,
      transactions: transactionsList,
      scope,
    });
    const result = downloadStudioPdf(spec);
    setPdfNotice(`Livro Caixa emitido em PDF (${result.filename}).`);
  };

  const openExpandedSubView = (view: ExpandedCashView) => {
    setSearchQuery('');
    setConfirmDeleteKey(null);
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
      await loadCash(selectedDate, true);
    } catch (err) {
      setCashFormError(
        err instanceof Error ? err.message : 'Erro ao salvar lançamento.',
      );
    } finally {
      setSavingCash(false);
    }
  };

  const handleDeleteRow = async (row: StatementRow) => {
    if (deletingRowId) return;
    setDeletingRowId(row.id);
    try {
      if (row.kind === 'cash' && row.rawCash) {
        await deleteAdminCashTransaction(row.rawCash.id, sessionToken);
      } else if (row.kind === 'payment' && row.rawPayment) {
        await deleteAdminPayment(row.rawPayment.id, sessionToken);
      }

      // Atualiza imediatamente o extrato e os totais do caixa (incluindo remoção de espelho)
      setPayload((prev) => {
        if (!prev) return prev;
        let nextPayments = prev.payments;
        let nextTransactions = prev.transactions;

        if (row.kind === 'cash' && row.rawCash) {
          const targetId = row.rawCash.id;
          nextTransactions = prev.transactions.filter((tx) => tx.id !== targetId);
        } else if (row.kind === 'payment' && row.rawPayment) {
          const targetPay = row.rawPayment;
          const mirroredIds = findMirroredCashTransactionIdsForPayment(
            targetPay,
            prev.transactions,
            {
              serviceName: targetPay.serviceName,
              clientName: targetPay.clientName,
            },
          );
          nextPayments = prev.payments.filter((p) => p.id !== targetPay.id);
          if (mirroredIds.length > 0) {
            nextTransactions = prev.transactions.filter(
              (tx) => !mirroredIds.includes(tx.id),
            );
          }
        }

        return {
          ...prev,
          payments: nextPayments,
          transactions: nextTransactions,
          dailySummary: computeDailyCashSummary(
            nextTransactions,
            nextPayments,
            selectedDate,
          ),
        };
      });

      setConfirmDeleteKey(null);
      await Promise.all([
        loadCash(selectedDate, true),
        pendencies.refresh({ silent: true }),
      ]);
      toast.success(
        row.kind === 'payment'
          ? 'Recebimento excluído e valores do caixa atualizados.'
          : 'Lançamento excluído e valores do caixa atualizados.',
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Falha ao remover registro.';
      toast.error(msg);
    } finally {
      setDeletingRowId(null);
    }
  };

  const openReceiptFromRow = (row: StatementRow) => {
    if (row.kind !== 'payment' || !row.rawPayment) return;
    const pay = row.rawPayment;
    const linkedApt = payload?.appointments.find(
      (a) => a.id === pay.appointmentId,
    );
    setReceiptTarget({
      paymentId: pay.id,
      fallback: {
        paymentId: pay.id,
        appointmentId: pay.appointmentId,
        clientId: pay.clientId,
        clientName: pay.clientName ?? linkedApt?.clientName ?? 'Cliente',
        clientPhone: linkedApt?.clientPhone ?? '',
        serviceName: pay.serviceName ?? linkedApt?.serviceName ?? 'Atendimento',
        appointmentDate: linkedApt?.scheduledDate ?? null,
        appointmentTime: linkedApt?.startTime ?? null,
        bookingCode: pay.bookingCode ?? linkedApt?.bookingCode ?? null,
        paymentMethod: pay.method,
        paymentType: pay.paymentType,
        paymentStatus: pay.status,
        amountPaid: pay.amountPaid,
        amountPending: pay.amountPending,
        totalServiceValue: pay.amountPaid + pay.amountPending,
        notes: pay.notes,
        paidAt: pay.paidAt ?? new Date().toISOString(),
      },
    });
  };

  const renderStatementRow = (row: StatementRow) =>
    isDesktop ? (
      <div
        key={row.id}
        className="flex items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {row.direction === 'income' ? (
            <ArrowUpCircle size={17} className="shrink-0 text-emerald-400" />
          ) : (
            <ArrowDownCircle size={17} className="shrink-0 text-red-300" />
          )}
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-mq-white">
              {row.title}
            </p>
            <p className="truncate text-[11px] text-mq-muted">{row.subtitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <div className="text-right">
            <p
              className={`font-mono text-xs font-semibold tabular-nums ${
                row.direction === 'income' ? 'text-emerald-400' : 'text-red-300'
              }`}
            >
              {row.direction === 'income' ? '+' : '-'}{' '}
              {formatPriceBRL(row.amount)}
            </p>
            {row.pending > 0 && (
              <p className="font-mono text-[10px] text-amber-300 tabular-nums">
                Pend. {formatPriceBRL(row.pending)}
              </p>
            )}
          </div>

          {row.kind === 'payment' && row.rawPayment && (
            <button
              type="button"
              data-testid="cash-open-receipt-btn"
              onClick={() => openReceiptFromRow(row)}
              aria-label="Abrir recibo oficial em imagem"
              title="Recibo oficial (PNG / PDF)"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
            >
              <ReceiptText size={12} aria-hidden="true" />
              <span>Recibo</span>
            </button>
          )}

          {confirmDeleteKey === row.id ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid={`cash-row-delete-confirm-${row.id}`}
                disabled={deletingRowId !== null}
                onClick={() => {
                  void handleDeleteRow(row);
                }}
                className="inline-flex items-center gap-1 rounded border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200 disabled:opacity-60"
              >
                {deletingRowId === row.id ? (
                  <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                ) : null}
                <span>{deletingRowId === row.id ? 'Excluindo...' : 'Excluir'}</span>
              </button>
              <button
                type="button"
                disabled={deletingRowId !== null}
                onClick={() => setConfirmDeleteKey(null)}
                className="rounded border border-mq-border px-1.5 py-1 text-[10px] text-mq-muted disabled:opacity-50"
              >
                Não
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-testid={`cash-row-delete-trigger-${row.id}`}
              disabled={deletingRowId !== null}
              onClick={() => setConfirmDeleteKey(row.id)}
              aria-label="Excluir lançamento"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>
    ) : (
      <article
        key={row.id}
        className="flex flex-col gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            {row.direction === 'income' ? (
              <ArrowUpCircle
                size={16}
                className="mt-0.5 shrink-0 text-emerald-400"
              />
            ) : (
              <ArrowDownCircle
                size={16}
                className="mt-0.5 shrink-0 text-red-300"
              />
            )}
            <p className="text-xs font-semibold leading-snug text-mq-white">
              {row.title}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p
              className={`font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                row.direction === 'income' ? 'text-emerald-400' : 'text-red-300'
              }`}
            >
              {row.direction === 'income' ? '+' : '-'}{' '}
              {formatPriceBRL(row.amount)}
            </p>
            {row.pending > 0 && (
              <p className="font-mono text-[10px] text-amber-300 tabular-nums">
                Pend. {formatPriceBRL(row.pending)}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-mq-border/50 pt-2">
          <p className="min-w-0 flex-1 text-[11px] leading-snug text-mq-muted">
            {row.subtitle}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {row.kind === 'payment' && row.rawPayment && (
              <button
                type="button"
                data-testid="cash-open-receipt-btn"
                onClick={() => openReceiptFromRow(row)}
                aria-label="Abrir recibo oficial"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold"
              >
                <ReceiptText size={12} aria-hidden="true" />
                <span>Recibo</span>
              </button>
            )}

            {confirmDeleteKey === row.id ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid={`cash-row-delete-confirm-${row.id}`}
                  disabled={deletingRowId !== null}
                  onClick={() => {
                    void handleDeleteRow(row);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200 disabled:opacity-60"
                >
                  {deletingRowId === row.id ? (
                    <Loader2 size={10} className="animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>{deletingRowId === row.id ? 'Excluindo...' : 'Excluir'}</span>
                </button>
                <button
                  type="button"
                  disabled={deletingRowId !== null}
                  onClick={() => setConfirmDeleteKey(null)}
                  className="rounded border border-mq-border px-1.5 py-1 text-[10px] text-mq-muted disabled:opacity-50"
                >
                  Não
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid={`cash-row-delete-trigger-${row.id}`}
                disabled={deletingRowId !== null}
                onClick={() => setConfirmDeleteKey(row.id)}
                aria-label="Excluir lançamento"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        </div>
      </article>
    );

  const summary = payload?.dailySummary;
  const pendCount = pendencies.summary?.allPendencies.length ?? 0;
  const pendTotal = Math.max(
    summary?.pendingTotal ?? 0,
    pendencies.summary?.totalPendingAmount ?? 0,
  );

  const expandedMeta = useMemo(() => {
    switch (expandedView) {
      case 'statement':
        return {
          title: 'Extrato Geral do Caixa',
          subtitle:
            statementScope === 'day'
              ? `Movimentações de ${formatDateBR(selectedDate)} · Saldo do dia: ${formatPriceBRL(summary?.balance ?? 0)}`
              : `Histórico consolidado · Saldo acumulado: ${formatPriceBRL(consolidatedSummary.balance)}`,
          Icon: Wallet,
        };
      case 'payments':
        return {
          title: 'Recebimentos de Atendimentos',
          subtitle: `${allPaymentsRows.length} pagamento(s) recebido(s) · Total: ${formatPriceBRL(consolidatedSummary.paymentsIncome)}`,
          Icon: ReceiptText,
        };
      case 'manual':
        return {
          title: 'Lançamentos Manuais de Caixa',
          subtitle: `${allManualRows.length} lançamento(s) · Entradas: ${formatPriceBRL(consolidatedSummary.manualIncome)} · Saídas: ${formatPriceBRL(consolidatedSummary.totalExpense)}`,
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
      default:
        return null;
    }
  }, [
    expandedView,
    statementScope,
    selectedDate,
    summary?.balance,
    consolidatedSummary.balance,
    consolidatedSummary.paymentsIncome,
    consolidatedSummary.manualIncome,
    consolidatedSummary.totalExpense,
    allPaymentsRows.length,
    allManualRows.length,
    pendCount,
    pendTotal,
    forecastSummary.lastAppointmentDate,
    forecastSummary.appointmentsCount,
  ]);

  return (
    <div
      data-testid="admin-cashflow-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Cabeçalho fixo com Data + Botões de Ação Contábil */}
      <header className="flex shrink-0 flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl">
              Livro Caixa e Pagamentos
            </h1>
            <p className="truncate text-[11px] text-mq-muted">
              Escrituração contábil diária, conciliação por meio de pagamento e previsão da agenda.
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 lg:hidden">
            <button
              type="button"
              data-testid="cash-export-pdf-mobile-btn"
              onClick={() => handleExportAccountingPdf('day')}
              aria-label="Exportar livro caixa em PDF"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold hover:bg-mq-gold/10"
            >
              <FileText size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                void loadCash(selectedDate, true);
              }}
              disabled={refreshing}
              aria-label="Atualizar livro caixa"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white hover:border-mq-gold/60 hover:text-mq-gold"
            >
              <RefreshCw
                size={14}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
              />
            </button>
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 sm:flex sm:items-center sm:gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="date"
              aria-label="Data do livro caixa"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) {
                  manualDatePickedRef.current = e.target.value !== clock.todayIso;
                  setSelectedDate(e.target.value);
                }
              }}
              className="h-9 w-full min-w-0 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none sm:w-auto sm:px-2.5"
            />
            {selectedDate !== clock.todayIso && (
              <button
                type="button"
                onClick={() => {
                  manualDatePickedRef.current = false;
                  setSelectedDate(clock.todayIso);
                }}
                className="h-9 shrink-0 rounded-lg border border-mq-gold/45 bg-mq-charcoal px-2 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold/10 whitespace-nowrap"
              >
                Hoje
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="cash-new-entry-btn"
            onClick={() => openCashModal('expense')}
            className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg bg-mq-gold px-2.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:min-h-[38px] sm:gap-1.5 sm:px-3"
          >
            <Plus size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Novo Lançamento</span>
            <span className="sm:hidden">Lançar</span>
          </button>

          <button
            type="button"
            data-testid="cash-record-payment-btn"
            onClick={() => {
              const firstApt = payload?.appointments[0];
              setPaymentTarget(
                firstApt
                  ? {
                      appointmentId: firstApt.id,
                      clientId: firstApt.clientId,
                      clientName: firstApt.clientName ?? 'Cliente',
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
            className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap sm:min-h-[38px] sm:gap-1.5 sm:px-3"
          >
            <ReceiptText size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Lançar Pagamento</span>
            <span className="sm:hidden">Pagar</span>
          </button>

          <button
            type="button"
            data-testid="cash-export-pdf-btn"
            onClick={() => handleExportAccountingPdf('day')}
            className="hidden min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap lg:inline-flex"
          >
            <FileText size={14} aria-hidden="true" />
            <span>Exportar PDF</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadCash(selectedDate, true);
            }}
            disabled={refreshing}
            aria-label="Atualizar livro caixa"
            className="hidden h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white hover:border-mq-gold/60 hover:text-mq-gold lg:inline-flex"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-mq-gold' : ''}
            />
          </button>
        </div>
      </header>

      {pdfNotice && (
        <div
          role="status"
          data-testid="cash-pdf-notice"
          className="shrink-0 rounded-lg border border-mq-gold/50 bg-mq-gold/10 px-3 py-1.5 text-xs text-mq-white"
        >
          {pdfNotice}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {/* Área principal com rolagem isolada e sem listas esmagadas no mobile */}
      <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2.5 pr-0.5 lg:gap-3">
        {/* 1. Cards de Escrituração Contábil do Dia (valores efetivos do caixa) */}
        <section
          aria-label="Resumo contábil diário do livro caixa"
          className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3"
        >
          <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Receitas do Dia</span>
              <ArrowUpCircle size={14} className="text-emerald-400" />
            </div>
            <p
              data-testid="cash-summary-income"
              className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary?.totalIncome ?? 0)}
            </p>
          </article>

          <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Despesas do Dia</span>
              <ArrowDownCircle size={14} className="text-red-300" />
            </div>
            <p
              data-testid="cash-summary-expense"
              className="mt-1 font-mono text-base font-semibold text-red-300 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary?.totalExpense ?? 0)}
            </p>
          </article>

          <article className="rounded-xl border border-mq-gold/55 bg-mq-charcoal px-3 py-2.5">
            <div className="flex items-center justify-between text-[11px] text-mq-gold">
              <span>Saldo Contábil</span>
              <Wallet size={14} className="text-mq-gold" />
            </div>
            <p
              data-testid="cash-summary-balance"
              className="mt-1 font-mono text-base font-semibold text-mq-gold tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(summary?.balance ?? 0)}
            </p>
          </article>

          <button
            type="button"
            onClick={() => openExpandedSubView('pendencies')}
            className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
              pendCount > 0
                ? 'border-amber-400/55 bg-mq-charcoal hover:border-amber-300'
                : 'border-mq-border bg-mq-charcoal hover:border-mq-gold/50'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] text-mq-muted">
              <span>Pendências e A Receber</span>
              <ReceiptText size={14} className="text-amber-300" />
            </div>
            <p
              data-testid="cash-summary-pending"
              className="mt-1 font-mono text-base font-semibold text-amber-300 tabular-nums lg:text-lg"
            >
              {loading ? '—' : formatPriceBRL(pendTotal)}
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
            <span>Conciliação ({formatDateBR(selectedDate)}):</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-mq-white">
            <span>
              <span className="text-mq-muted">Pix:</span>{' '}
              {formatPriceBRL(paymentBreakdown.pix)}
            </span>
            <span>
              <span className="text-mq-muted">Dinheiro:</span>{' '}
              {formatPriceBRL(paymentBreakdown.cash)}
            </span>
            <span>
              <span className="text-mq-muted">Cartão:</span>{' '}
              {formatPriceBRL(paymentBreakdown.card)}
            </span>
            <span className="text-mq-muted">
              {settledPaymentsCount} recebimento(s)
            </span>
          </div>
        </section>

        {/* 4. Sub-telas Expansíveis (Mobile & Desktop) — abrem amplas como Lançar Pagamento */}
        <section
          aria-label="Subtelas do livro caixa"
          data-testid="cash-subscreens-grid"
          className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 lg:gap-3"
        >
          <button
            type="button"
            data-testid="cash-tab-statement"
            onClick={() => openExpandedSubView('statement')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/70 hover:bg-mq-charcoal/80"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/35 bg-mq-black text-mq-gold">
                <Wallet size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold group-hover:translate-x-0.5 transition-transform">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">
                Extrato Geral
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {dayStatementRows.length} movimento(s) em{' '}
                {formatDateBR(selectedDate)} · Saldo completo{' '}
                <span className="font-mono text-mq-white tabular-nums">
                  {formatPriceBRL(consolidatedSummary.balance)}
                </span>
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-payments"
            onClick={() => openExpandedSubView('payments')}
            className="group flex flex-col justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left transition-colors hover:border-mq-gold/70 hover:bg-mq-charcoal/80"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/35 bg-mq-black text-emerald-400">
                <ReceiptText size={15} aria-hidden="true" />
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold group-hover:translate-x-0.5 transition-transform">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">
                Recebimentos
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {allPaymentsRows.length} recibo(s) pago(s) · Total{' '}
                <span className="font-mono text-emerald-400 tabular-nums">
                  {formatPriceBRL(consolidatedSummary.paymentsIncome)}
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
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold group-hover:translate-x-0.5 transition-transform">
                <span>Abrir</span>
                <ChevronRight size={14} aria-hidden="true" />
              </span>
            </div>
            <div>
              <p className="text-sm font-semibold text-mq-white">Lançamentos</p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {allManualRows.length} entrada(s) e saída(s) manuais no caixa
              </p>
            </div>
          </button>

          <button
            type="button"
            data-testid="cash-tab-pendencies"
            onClick={() => openExpandedSubView('pendencies')}
            className={`group flex flex-col justify-between gap-2 rounded-xl border p-3.5 text-left transition-colors ${
              pendCount > 0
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
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-gold group-hover:translate-x-0.5 transition-transform">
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
                {pendCount > 0 ? (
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
        </section>

        {/* 5. Prévia rápida no Desktop para manter o painel rico (clique expande tela completa) */}
        {isDesktop && (
          <section
            aria-label="Movimentações recentes do dia"
            className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border px-4 py-2.5">
              <div>
                <h2 className="text-xs font-semibold text-mq-white">
                  Movimentações de {formatDateBR(selectedDate)}
                </h2>
                <p className="text-[11px] text-mq-muted">
                  Clique em qualquer subtela acima ou em Expandir para visualizar em tela ampla com filtros e pesquisa.
                </p>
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
                  Calculando escrituração do caixa...
                </div>
              ) : dayStatementRows.length === 0 ? (
                <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                  <Wallet size={20} />
                  <span>
                    Nenhuma movimentação registrada em {formatDateBR(selectedDate)}.
                  </span>
                </div>
              ) : (
                dayStatementRows.map((row) => renderStatementRow(row))
              )}
            </div>
          </section>
        )}
      </div>

      {/* MODAL EXPANSÍVEL DAS SUBTELAS DO CAIXA (tela cheia no mobile e ampla no desktop, padrão Lançar Pagamento) */}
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
            if (e.target === e.currentTarget) setExpandedView(null);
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

                {expandedView !== 'pendencies' && expandedView !== 'forecast' && (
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

            {/* Navegação rápida em faixa única horizontal sem ocupar múltiplas linhas no mobile */}
            <div className="shrink-0 border-b border-mq-border bg-mq-black/50 px-3 py-2 sm:px-5">
              <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {(
                  [
                    { id: 'statement', label: 'Extrato Geral' },
                    { id: 'payments', label: 'Recebimentos' },
                    { id: 'manual', label: 'Lançamentos' },
                    {
                      id: 'pendencies',
                      label:
                        pendCount > 0
                          ? `Pendências (${pendCount})`
                          : 'Pendências e A Receber',
                    },
                    { id: 'forecast', label: 'Receita Prevista' },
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
                        setConfirmDeleteKey(null);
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

            {/* Barra de busca + filtro contextual */}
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
                      : 'Filtrar por cliente, categoria ou descrição...'
                  }
                  className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
                />
              </div>

              {expandedView === 'statement' && (
                <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-black p-1">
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
                </div>
              )}
            </div>

            {/* Conteúdo principal amplo e rolável da subtela */}
            <div
              data-testid="cash-expanded-subview-list"
              className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-3 sm:p-5"
            >
              {expandedView === 'forecast' ? (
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
                              {apt.clientName ?? 'Cliente'} —{' '}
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
                    const isServiceClosure =
                      item.pendencyType === 'service_closure';
                    const isOverdue = isDeferredPaymentOverdue(
                      item,
                      clock.todayIso,
                    );
                    const isSnoozed = isPendencySnoozedNow(item);

                    return (
                      <article
                        key={item.id}
                        data-testid={`cash-pendency-row-${item.id}`}
                        className={`flex flex-col gap-2 rounded-lg border px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between ${
                          isServiceClosure
                            ? 'border-mq-gold/50 bg-mq-black'
                            : isOverdue
                              ? 'border-amber-400/60 bg-amber-950/15'
                              : 'border-mq-border bg-mq-black'
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                isServiceClosure
                                  ? 'border-mq-gold/50 bg-mq-gold/15 text-mq-gold'
                                  : isOverdue
                                    ? 'border-amber-400/60 bg-amber-950/50 text-amber-200'
                                    : 'border-sky-400/45 bg-sky-950/40 text-sky-200'
                              }`}
                            >
                              {isServiceClosure
                                ? 'Encerrar Atendimento'
                                : isOverdue
                                  ? 'Vencido / Hoje'
                                  : 'A Receber Futuro'}
                            </span>

                            {item.isPreRegistered && (
                              <ContactChannelBadge
                                channel={item.contactChannel}
                              />
                            )}

                            {isSnoozed && (
                              <span className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-muted">
                                <Clock size={10} aria-hidden="true" />
                                <span>Adiado 24h</span>
                              </span>
                            )}
                          </div>

                          <p className="truncate text-xs font-semibold text-mq-white">
                            {item.clientName} —{' '}
                            <span className="text-mq-gold">
                              {item.serviceName}
                            </span>
                          </p>

                          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                            <span>
                              Atendimento: {formatDateBR(item.scheduledDate)} às{' '}
                              {formatTimeShort(item.startTime)}
                            </span>
                            {item.dueDate && !isServiceClosure && (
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
                              {item.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-mq-border/50 pt-2 sm:border-t-0 sm:pt-0">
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

                          <button
                            type="button"
                            data-testid={`cash-pendency-resolve-btn-${item.id}`}
                            onClick={() => pendencies.openModal(item.id)}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                          >
                            {isServiceClosure ? (
                              <AlertTriangle size={13} aria-hidden="true" />
                            ) : (
                              <ReceiptText size={13} aria-hidden="true" />
                            )}
                            <span>
                              {isServiceClosure ? 'Resolver' : 'Receber Agora'}
                            </span>
                          </button>
                        </div>
                      </article>
                    );
                  })
                )
              ) : loading ? (
                <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-mq-muted">
                  Calculando escrituração do caixa...
                </div>
              ) : activeModalRows.length === 0 ? (
                <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                  <Wallet size={22} />
                  <span>Nenhuma movimentação encontrada para este filtro.</span>
                </div>
              ) : (
                activeModalRows.map((row) => renderStatementRow(row))
              )}
            </div>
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
                  className="min-h-[42px] rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  {savingCash ? 'Salvando...' : 'Salvar no caixa'}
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
        sessionToken={sessionToken}
        onClose={pendencies.closeModal}
        onSnoozed={(message) => pendencies.setSnoozeToast(message)}
        onResolved={() => {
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
