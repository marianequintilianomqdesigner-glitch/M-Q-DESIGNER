import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowDownCircle,
  ArrowUpCircle,
  CalendarClock,
  FileText,
  Landmark,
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
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { DirectPendencyTarget } from '../../hooks/useAdminPendencies';
import { useStudioClock } from '../../hooks/useStudioClock';
import {
  createAdminCashTransaction,
  deleteAdminCashTransaction,
  deleteAdminPayment,
  fetchAdminCashFlow,
  fetchAdminPendencies,
  peekCachedAdminCashFlow,
  type AdminCashFlowPayload,
} from '../../services/financeService';
import type { CashTransactionType } from '../../types/database';
import { formatPriceBRL } from '../../utils/catalog';
import {
  CASH_EXPENSE_CATEGORIES,
  CASH_INCOME_CATEGORIES,
  computeConsolidatedCashSummary,
  computeDailyCashSummary,
  computeForecastRevenueSummary,
  computePaymentMethodBreakdown,
  filterNonMirroredCashTransactions,
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
  type AdminPendenciesSummary,
  type CashTransactionRecord,
  type PaymentRecord,
} from '../../utils/crmFinance';
import { buildCashFlowLedgerPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import { formatDateBR, toStudioIsoDate } from '../../utils/scheduling';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../../utils/numericInput';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';

interface AdminCashFlowViewProps {
  readonly sessionToken?: string | null;
}

type CashTab = 'statement' | 'payments' | 'manual' | 'pendencies';
type CashScope = 'all' | 'day';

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

export function AdminCashFlowView({
  sessionToken = null,
}: AdminCashFlowViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const clock = useStudioClock(30_000);
  const manualDatePickedRef = useRef(false);
  const [selectedDate, setSelectedDate] = useState<string>(() => clock.todayIso);
  const [cashScope, setCashScope] = useState<CashScope>('all');
  const cached = peekCachedAdminCashFlow(selectedDate);

  const [payload, setPayload] = useState<AdminCashFlowPayload | null>(
    () => cached ?? null,
  );
  const hasPayloadRef = useRef<boolean>(Boolean(cached));
  const [loading, setLoading] = useState<boolean>(!cached);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!manualDatePickedRef.current && selectedDate !== clock.todayIso) {
      setSelectedDate(clock.todayIso);
    }
  }, [clock.todayIso, selectedDate]);

  const [activeTab, setActiveTab] = useState<CashTab>('statement');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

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

  // Modal de Pagamento de Agendamento
  const [paymentTarget, setPaymentTarget] =
    useState<PaymentModalTarget | null>(null);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  const [pendenciesSummary, setPendenciesSummary] =
    useState<AdminPendenciesSummary | null>(null);

  const openPendencyTarget = useCallback((target: DirectPendencyTarget | null) => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('mq:open-pendency-modal', { detail: target }),
    );
  }, []);

  const loadCash = useCallback(
    async (dateIso: string, force = false) => {
      if (force) setRefreshing(true);
      else if (!hasPayloadRef.current) setLoading(true);
      setErrorMsg(null);
      try {
        const [next, pendNext] = await Promise.all([
          fetchAdminCashFlow(dateIso, sessionToken, { force }),
          fetchAdminPendencies(sessionToken).catch(() => null),
        ]);
        hasPayloadRef.current = true;
        setPayload(next);
        if (pendNext) {
          setPendenciesSummary(pendNext);
        }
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

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onFinanceUpdated = () => {
      void loadCash(selectedDate, true);
    };
    window.addEventListener('mq:finance-updated', onFinanceUpdated);
    return () => {
      window.removeEventListener('mq:finance-updated', onFinanceUpdated);
    };
  }, [loadCash, selectedDate]);

  const dedupedTransactions = useMemo(
    () =>
      filterNonMirroredCashTransactions(
        payload?.transactions ?? [],
        payload?.payments ?? [],
      ),
    [payload?.transactions, payload?.payments],
  );

  const statementRows = useMemo<StatementRow[]>(() => {
    const rows: StatementRow[] = [];

    if (activeTab === 'statement' || activeTab === 'payments') {
      for (const p of payload?.payments ?? []) {
        if (p.status === 'refunded') continue;
        const paidDate = p.paidAt
          ? toStudioIsoDate(p.paidAt)
          : p.status === 'paid' && p.dueDate
            ? toStudioIsoDate(p.dueDate)
            : '';
        const dueDateIso = p.dueDate ? toStudioIsoDate(p.dueDate) : '';
        if (activeTab === 'statement') {
          if (p.amountPaid <= 0) continue;
          if (cashScope === 'day' && paidDate !== selectedDate) continue;
        }
        const effectiveDate = paidDate || dueDateIso || selectedDate;
        const isDeferredPending = p.status === 'pending' && p.amountPaid <= 0;
        const subtitle = isDeferredPending
          ? `Aguardando Pagamento (Data: ${dueDateIso ? formatDateBR(dueDateIso) : 'A definir'}) · ${PAYMENT_TYPE_LABELS[p.paymentType]}`
          : `${formatDateBR(effectiveDate)} · ${formatPaymentMethodLabel(p.method)} (${PAYMENT_TYPE_LABELS[p.paymentType]})`;
        rows.push({
          id: `pay:${p.id}`,
          kind: 'payment',
          direction: 'income',
          title: `${p.clientName ?? 'Cliente'} — ${p.serviceName ?? 'Atendimento'}`,
          subtitle,
          amount: p.amountPaid,
          pending: p.amountPending,
          dateIso: effectiveDate,
          rawPayment: p,
        });
      }
    }

    if (activeTab === 'statement' || activeTab === 'manual') {
      for (const tx of dedupedTransactions) {
        const txDate = toStudioIsoDate(tx.transactionDate);
        if (activeTab === 'statement' && cashScope === 'day' && txDate !== selectedDate) {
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
          dateIso: txDate || tx.transactionDate,
          rawCash: tx,
        });
      }
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? rows.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.subtitle.toLowerCase().includes(q),
        )
      : rows;

    return filtered.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  }, [payload?.payments, dedupedTransactions, activeTab, cashScope, selectedDate, searchQuery]);

  const pendenciesCount =
    (pendenciesSummary?.allOpenPendencies.length ?? 0) +
    (pendenciesSummary?.upcomingDeferredPayments.length ?? 0);

  const filteredOpenPendencies = useMemo(() => {
    const list = pendenciesSummary?.allOpenPendencies ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.clientName.toLowerCase().includes(q) ||
        item.serviceName.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    );
  }, [pendenciesSummary?.allOpenPendencies, searchQuery]);

  const filteredUpcomingDeferred = useMemo(() => {
    const list = pendenciesSummary?.upcomingDeferredPayments ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.clientName.toLowerCase().includes(q) ||
        item.serviceName.toLowerCase().includes(q),
    );
  }, [pendenciesSummary?.upcomingDeferredPayments, searchQuery]);

  const dailySummary = useMemo(
    () =>
      payload?.dailySummary ??
      computeDailyCashSummary(
        payload?.transactions ?? [],
        payload?.payments ?? [],
        selectedDate,
      ),
    [payload, selectedDate],
  );

  const overallSummary = useMemo(
    () =>
      payload?.overallSummary ??
      computeConsolidatedCashSummary(
        payload?.transactions ?? [],
        payload?.payments ?? [],
      ),
    [payload],
  );

  const forecastSummary = useMemo(
    () =>
      payload?.forecastSummary ??
      computeForecastRevenueSummary(payload?.appointments ?? []),
    [payload],
  );

  const paymentBreakdown = useMemo(
    () =>
      cashScope === 'all'
        ? computePaymentMethodBreakdown(payload?.payments ?? [])
        : computePaymentMethodBreakdown(payload?.payments ?? [], selectedDate),
    [payload?.payments, cashScope, selectedDate],
  );

  const settledPaymentsCount = useMemo(
    () =>
      (payload?.payments ?? []).filter((p) => {
        if (p.status === 'refunded' || p.amountPaid <= 0) return false;
        if (cashScope === 'all') return true;
        const payDate = p.paidAt
          ? toStudioIsoDate(p.paidAt)
          : p.status === 'paid' && p.dueDate
            ? toStudioIsoDate(p.dueDate)
            : '';
        return payDate === selectedDate;
      }).length,
    [payload?.payments, cashScope, selectedDate],
  );

  const handleExportAccountingPdf = () => {
    const paymentsList = payload?.payments ?? [];
    const transactionsList = payload?.transactions ?? [];
    const spec = buildCashFlowLedgerPdfSpec({
      selectedDate,
      dailySummary,
      overallSummary,
      forecastSummary,
      paymentBreakdown,
      payments: paymentsList,
      transactions: transactionsList,
      scope: cashScope,
    });
    const result = downloadStudioPdf(spec);
    setPdfNotice(`Livro Caixa emitido em PDF (${result.filename}).`);
    window.setTimeout(() => {
      setPdfNotice((prev) => (prev?.includes(result.filename) ? null : prev));
    }, 4000);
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
    try {
      if (row.kind === 'cash' && row.rawCash) {
        await deleteAdminCashTransaction(row.rawCash.id, sessionToken);
      } else if (row.kind === 'payment' && row.rawPayment) {
        await deleteAdminPayment(row.rawPayment.id, sessionToken);
      }
      setConfirmDeleteKey(null);
      await loadCash(selectedDate, true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Falha ao remover registro.',
      );
    }
  };

  const activeIncome =
    cashScope === 'all' ? overallSummary.totalIncome : dailySummary.totalIncome;
  const activeExpense =
    cashScope === 'all' ? overallSummary.totalExpense : dailySummary.totalExpense;
  const activeBalance =
    cashScope === 'all' ? overallSummary.balance : dailySummary.balance;
  const activePending =
    cashScope === 'all' ? overallSummary.pendingTotal : dailySummary.pendingTotal;

  return (
    <div
      data-testid="admin-cashflow-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Cabeçalho fixo com Escopo / Data + Botões de Ação Contábil */}
      <header className="flex shrink-0 flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl">
              Livro Caixa e Pagamentos
            </h1>
            <p className="truncate text-[11px] text-mq-muted">
              {cashScope === 'all'
                ? 'Sincronização integral de recebimentos, receitas manuais, saídas e saldo em caixa.'
                : `Movimentação contábil de ${formatDateBR(selectedDate)}, conciliação e saldo líquido.`}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 lg:hidden">
            <button
              type="button"
              data-testid="cash-export-pdf-mobile-btn"
              onClick={handleExportAccountingPdf}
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
            <div className="inline-flex shrink-0 rounded-lg border border-mq-border bg-mq-charcoal p-0.5">
              <button
                type="button"
                data-testid="cash-scope-all-btn"
                onClick={() => setCashScope('all')}
                className={`h-8 rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  cashScope === 'all'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Geral
              </button>
              <button
                type="button"
                data-testid="cash-scope-day-btn"
                onClick={() => setCashScope('day')}
                className={`h-8 rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  cashScope === 'day'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Por Dia
              </button>
            </div>
            <input
              type="date"
              aria-label="Data do livro caixa"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) {
                  manualDatePickedRef.current = e.target.value !== clock.todayIso;
                  setSelectedDate(e.target.value);
                  setCashScope('day');
                }
              }}
              className="h-9 w-full min-w-0 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none sm:w-auto sm:px-2.5"
            />
            {selectedDate !== clock.todayIso && (
              <button
                type="button"
                onClick={() => {
                  manualDatePickedRef.current = false;
                  setSelectedDate(clock.todayIso);
                  setCashScope('day');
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
              const appointments = payload?.appointments ?? [];
              const preferredApt =
                appointments.find(
                  (a) =>
                    (a.status === 'confirmed' ||
                      a.status === 'pending' ||
                      a.status === 'completed') &&
                    a.paymentStatus !== 'paid',
                ) ??
                appointments.find(
                  (a) =>
                    a.status === 'confirmed' ||
                    a.status === 'pending' ||
                    a.status === 'completed',
                ) ??
                appointments[0];
              setPaymentTarget(
                preferredApt
                  ? {
                      appointmentId: preferredApt.id,
                      clientId: preferredApt.clientId,
                      preClientId: preferredApt.preRegisteredClientId,
                      clientName: preferredApt.clientName ?? 'Cliente',
                      clientPhone: preferredApt.clientPhone,
                      contactChannel: preferredApt.clientContactChannel ?? 'whatsapp',
                      serviceName: preferredApt.serviceName,
                      serviceCategory: preferredApt.serviceCategory ?? null,
                      scheduledDate: preferredApt.scheduledDate,
                      startTime: preferredApt.startTime,
                      bookingCode: preferredApt.bookingCode,
                      totalPrice: preferredApt.price,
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
            onClick={handleExportAccountingPdf}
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

      {/* Cards de Escrituração Contábil (Entradas, Saídas, Saldo e A Receber) */}
      <section
        aria-label="Resumo contábil do livro caixa"
        className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3"
      >
        <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-mq-muted">
            <span>{cashScope === 'all' ? 'Entradas Totais' : 'Receitas do Dia'}</span>
            <ArrowUpCircle size={14} className="text-emerald-400" />
          </div>
          <p
            data-testid="cash-summary-income"
            className="mt-1 font-mono text-base font-semibold text-emerald-400 tabular-nums lg:text-lg"
          >
            {loading ? '—' : formatPriceBRL(activeIncome)}
          </p>
          {cashScope === 'all' && !loading && (
            <p className="mt-0.5 truncate text-[10px] text-mq-muted tabular-nums">
              Hoje: {formatPriceBRL(dailySummary.totalIncome)}
            </p>
          )}
        </article>

        <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-mq-muted">
            <span>{cashScope === 'all' ? 'Saídas Totais' : 'Despesas do Dia'}</span>
            <ArrowDownCircle size={14} className="text-red-300" />
          </div>
          <p
            data-testid="cash-summary-expense"
            className="mt-1 font-mono text-base font-semibold text-red-300 tabular-nums lg:text-lg"
          >
            {loading ? '—' : formatPriceBRL(activeExpense)}
          </p>
          {cashScope === 'all' && !loading && (
            <p className="mt-0.5 truncate text-[10px] text-mq-muted tabular-nums">
              Hoje: {formatPriceBRL(dailySummary.totalExpense)}
            </p>
          )}
        </article>

        <article className="rounded-xl border border-mq-gold/55 bg-mq-charcoal px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-mq-gold">
            <span>{cashScope === 'all' ? 'Saldo em Caixa' : 'Saldo do Dia'}</span>
            <Wallet size={14} className="text-mq-gold" />
          </div>
          <p
            data-testid="cash-summary-balance"
            className="mt-1 font-mono text-base font-semibold text-mq-gold tabular-nums lg:text-lg"
          >
            {loading ? '—' : formatPriceBRL(activeBalance)}
          </p>
          {cashScope === 'all' && !loading && (
            <p className="mt-0.5 truncate text-[10px] text-mq-muted tabular-nums">
              Hoje: {formatPriceBRL(dailySummary.balance)}
            </p>
          )}
        </article>

        <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-mq-muted">
            <span>Contas a Receber</span>
            <ReceiptText size={14} className="text-amber-300" />
          </div>
          <p
            data-testid="cash-summary-pending"
            className="mt-1 font-mono text-base font-semibold text-amber-300 tabular-nums lg:text-lg"
          >
            {loading ? '—' : formatPriceBRL(activePending)}
          </p>
          {cashScope === 'all' && !loading && (
            <p className="mt-0.5 truncate text-[10px] text-mq-muted tabular-nums">
              Valores pendentes em aberto
            </p>
          )}
        </article>
      </section>

      {/* Espaço Reservado: Receita Prevista da Agenda (NÃO integrada ao saldo do caixa) */}
      <section
        aria-label="Receita prevista da agenda"
        data-testid="cash-forecast-revenue-card"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-gold/45 bg-mq-black px-3.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
            <TrendingUp size={15} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h2 className="text-xs font-semibold text-mq-white">
                Receita prevista
              </h2>
              <span className="text-[10px] text-mq-muted">
                Previsão da agenda · não somada ao saldo do caixa
              </span>
            </div>
            <p
              data-testid="cash-forecast-last-date"
              className="mt-0.5 truncate text-[11px] text-mq-muted tabular-nums"
            >
              {forecastSummary.lastAppointmentDate ? (
                <>
                  Até{' '}
                  <strong className="font-mono text-mq-white">
                    {formatDateBR(forecastSummary.lastAppointmentDate)}
                  </strong>{' '}
                  · {forecastSummary.appointmentsCount} agendamento(s) ativo(s)
                </>
              ) : (
                'Nenhum agendamento ativo previsto na agenda'
              )}
            </p>
          </div>
        </div>

        <p
          data-testid="cash-forecast-revenue"
          className="shrink-0 font-mono text-base font-semibold text-mq-gold tabular-nums lg:text-lg"
        >
          {loading ? '—' : formatPriceBRL(forecastSummary.forecastRevenue)}
        </p>
      </section>

      {/* Conciliação Contábil por Meio de Pagamento */}
      <section
        aria-label="Conciliação por meio de pagamento"
        data-testid="cash-reconciliation-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-charcoal/90 px-3 py-1.5 text-[11px]"
      >
        <div className="flex items-center gap-1.5 font-semibold text-mq-gold">
          <Landmark size={13} className="shrink-0" aria-hidden="true" />
          <span>
            Conciliação ({cashScope === 'all' ? 'Caixa Completo' : formatDateBR(selectedDate)}):
          </span>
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

      {/* Barra fixa de Abas + Busca */}
      <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
        <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1 sm:grid-cols-4">
          {(
            [
              {
                id: 'statement',
                label: cashScope === 'all' ? 'Extrato Geral' : 'Livro Diário',
              },
              { id: 'payments', label: 'Recebimentos' },
              { id: 'manual', label: 'Lançamentos' },
              { id: 'pendencies', label: 'Pendências e A Receber' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`cash-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id === 'pendencies' && pendenciesCount > 0 && (
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                    activeTab === 'pendencies'
                      ? 'bg-mq-black text-mq-gold'
                      : 'bg-amber-400/20 text-amber-300'
                  }`}
                >
                  {pendenciesCount}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="relative flex-1">
          <Search
            size={14}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filtrar por cliente, categoria ou descrição..."
            className="h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/65 focus:border-mq-gold focus:outline-none"
          />
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {/* Lista de Movimentações com rolagem interna isolada */}
      <section
        aria-label="Movimentações do livro caixa"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
      >
        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-2.5">
          {loading ? (
            <div className="flex h-full min-h-[140px] items-center justify-center text-xs text-mq-muted">
              Calculando escrituração do caixa...
            </div>
          ) : activeTab === 'pendencies' ? (
            <div data-testid="cash-pendencies-tab" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/40 bg-mq-black px-3 py-2.5">
                <div>
                  <p className="text-xs font-semibold text-mq-white">
                    Total combinado a receber
                  </p>
                  <p className="text-[11px] text-mq-muted">
                    Atendimentos vencidos sem fechamento e pagamentos agendados para outra data
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                    {formatPriceBRL(pendenciesSummary?.totals.totalPendingAmount ?? 0)}
                  </span>
                  {(pendenciesSummary?.dueAlerts.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => openPendencyTarget(null)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black hover:opacity-90"
                    >
                      <CalendarClock size={12} aria-hidden="true" />
                      <span>Resolver Alertas ({pendenciesSummary?.dueAlerts.length})</span>
                    </button>
                  )}
                </div>
              </div>

              {filteredOpenPendencies.length === 0 &&
              filteredUpcomingDeferred.length === 0 ? (
                <div className="flex min-h-[140px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                  <CalendarClock size={20} />
                  <span>Nenhuma pendência ou valor a receber em aberto.</span>
                </div>
              ) : (
                <>
                  {filteredOpenPendencies.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                        Pendências Vencidas ou Sem Fechamento ({filteredOpenPendencies.length})
                      </p>
                      {filteredOpenPendencies.map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-col justify-between gap-2 rounded-lg border border-amber-400/35 bg-mq-black px-3 py-2.5 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-xs font-semibold text-mq-white">
                                {item.clientName} · {item.serviceName}
                              </p>
                              {item.snoozedUntil && (
                                <span className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-muted">
                                  Adiado até {formatDateBR(toStudioIsoDate(item.snoozedUntil))}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-mq-muted">
                              {item.title} · {item.description}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center justify-between gap-2.5 sm:justify-end">
                            <span className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
                              {formatPriceBRL(item.amountDue)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                openPendencyTarget({ kind: 'pendency', item })
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
                            >
                              <span>Resolver Agora</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {filteredUpcomingDeferred.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-muted">
                        Pagamentos Combinados em Outra Data ({filteredUpcomingDeferred.length})
                      </p>
                      {filteredUpcomingDeferred.map((item) => (
                        <div
                          key={item.paymentId}
                          className="flex flex-col justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-mq-white">
                              {item.clientName} · {item.serviceName}
                            </p>
                            <p className="mt-0.5 truncate text-[11px] text-amber-200/90">
                              Aguardando Pagamento (Data:{' '}
                              {item.dueDate ? formatDateBR(item.dueDate) : 'A definir'}) · Canal:{' '}
                              {item.contactChannel === 'instagram' ? 'Instagram' : 'WhatsApp'}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center justify-between gap-2.5 sm:justify-end">
                            <span className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                              {formatPriceBRL(item.amountPending)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                openPendencyTarget({ kind: 'upcoming', item })
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                            >
                              <span>Confirmar Recebimento / Alterar Data</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : statementRows.length === 0 ? (
            <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
              <Wallet size={20} />
              <span>Nenhuma movimentação encontrada para este filtro.</span>
            </div>
          ) : (
            statementRows.map((row) =>
              isDesktop ? (
                <div
                  key={row.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {row.direction === 'income' ? (
                      <ArrowUpCircle
                        size={17}
                        className="shrink-0 text-emerald-400"
                      />
                    ) : (
                      <ArrowDownCircle
                        size={17}
                        className="shrink-0 text-red-300"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-mq-white">
                        {row.title}
                      </p>
                      <p className="truncate text-[11px] text-mq-muted">
                        {row.subtitle}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <div className="text-right">
                      <p
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          row.direction === 'income'
                            ? 'text-emerald-400'
                            : 'text-red-300'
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

                    {row.kind === 'payment' &&
                      row.rawPayment &&
                      row.rawPayment.status === 'pending' &&
                      row.rawPayment.amountPending > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const pay = row.rawPayment!;
                            const linkedApt = payload?.appointments.find(
                              (a) => a.id === pay.appointmentId,
                            );
                            openPendencyTarget({
                              kind: 'upcoming',
                              item: {
                                paymentId: pay.id,
                                appointmentId: pay.appointmentId,
                                clientName: pay.clientName ?? linkedApt?.clientName ?? 'Cliente',
                                clientType: pay.preClientId ? 'pre_registered' : 'registered',
                                contactChannel: pay.contactChannel ?? 'whatsapp',
                                clientPhone: pay.clientPhone ?? linkedApt?.clientPhone ?? null,
                                serviceName: pay.serviceName ?? linkedApt?.serviceName ?? 'Atendimento',
                                serviceCategory: pay.serviceCategory ?? linkedApt?.serviceCategory ?? null,
                                amountPending: pay.amountPending,
                                dueDate: pay.dueDate ?? null,
                                paymentType: pay.paymentType,
                              },
                            });
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
                        >
                          <CalendarClock size={12} aria-hidden="true" />
                          <span>Receber / Data</span>
                        </button>
                      )}

                    {row.kind === 'payment' &&
                      row.rawPayment &&
                      row.rawPayment.amountPaid > 0 && (
                      <button
                        type="button"
                        data-testid="cash-open-receipt-btn"
                        onClick={() => {
                          const pay = row.rawPayment!;
                          const linkedApt = payload?.appointments.find(
                            (a) => a.id === pay.appointmentId,
                          );
                          setReceiptTarget({
                            paymentId: pay.id,
                            fallback: {
                              paymentId: pay.id,
                              appointmentId: pay.appointmentId,
                              clientId: pay.clientId,
                              preClientId: pay.preClientId ?? linkedApt?.preRegisteredClientId ?? null,
                              clientName: pay.clientName ?? linkedApt?.clientName ?? 'Cliente',
                              clientPhone: pay.clientPhone ?? linkedApt?.clientPhone ?? '',
                              contactChannel: pay.contactChannel ?? linkedApt?.clientContactChannel ?? 'whatsapp',
                              serviceName: pay.serviceName ?? linkedApt?.serviceName ?? 'Atendimento',
                              serviceCategory: pay.serviceCategory ?? linkedApt?.serviceCategory ?? null,
                              appointmentDate: linkedApt?.scheduledDate ?? null,
                              appointmentTime: linkedApt?.startTime ?? null,
                              bookingCode: pay.bookingCode ?? linkedApt?.bookingCode ?? null,
                              paymentMethod: pay.method ?? 'pix',
                              paymentType: pay.paymentType,
                              paymentStatus: pay.status,
                              amountPaid: pay.amountPaid,
                              amountPending: pay.amountPending,
                              totalServiceValue: pay.amountPaid + pay.amountPending,
                              notes: pay.notes,
                              paidAt: pay.paidAt,
                            },
                          });
                        }}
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
                          onClick={() => {
                            void handleDeleteRow(row);
                          }}
                          className="rounded border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200"
                        >
                          Excluir
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="rounded border border-mq-border px-1.5 py-1 text-[10px] text-mq-muted"
                        >
                          Não
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(row.id)}
                        aria-label="Excluir lançamento"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-red-400/60 hover:text-red-300"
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
                          row.direction === 'income'
                            ? 'text-emerald-400'
                            : 'text-red-300'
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
                      {row.kind === 'payment' &&
                        row.rawPayment &&
                        row.rawPayment.status === 'pending' &&
                        row.rawPayment.amountPending > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const pay = row.rawPayment!;
                              const linkedApt = payload?.appointments.find(
                                (a) => a.id === pay.appointmentId,
                              );
                              openPendencyTarget({
                                kind: 'upcoming',
                                item: {
                                  paymentId: pay.id,
                                  appointmentId: pay.appointmentId,
                                  clientName: pay.clientName ?? linkedApt?.clientName ?? 'Cliente',
                                  clientType: pay.preClientId ? 'pre_registered' : 'registered',
                                  contactChannel: pay.contactChannel ?? 'whatsapp',
                                  clientPhone: pay.clientPhone ?? linkedApt?.clientPhone ?? null,
                                  serviceName: pay.serviceName ?? linkedApt?.serviceName ?? 'Atendimento',
                                  serviceCategory: pay.serviceCategory ?? linkedApt?.serviceCategory ?? null,
                                  amountPending: pay.amountPending,
                                  dueDate: pay.dueDate ?? null,
                                  paymentType: pay.paymentType,
                                },
                              });
                            }}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-mq-gold px-2 text-[11px] font-semibold text-mq-black whitespace-nowrap"
                          >
                            <CalendarClock size={12} aria-hidden="true" />
                            <span>Receber</span>
                          </button>
                        )}

                      {row.kind === 'payment' &&
                        row.rawPayment &&
                        row.rawPayment.amountPaid > 0 && (
                        <button
                          type="button"
                          data-testid="cash-open-receipt-btn"
                          onClick={() => {
                            const pay = row.rawPayment!;
                            const linkedApt = payload?.appointments.find(
                              (a) => a.id === pay.appointmentId,
                            );
                            setReceiptTarget({
                              paymentId: pay.id,
                              fallback: {
                                paymentId: pay.id,
                                appointmentId: pay.appointmentId,
                                clientId: pay.clientId,
                                preClientId: pay.preClientId ?? linkedApt?.preRegisteredClientId ?? null,
                                clientName: pay.clientName ?? linkedApt?.clientName ?? 'Cliente',
                                clientPhone: pay.clientPhone ?? linkedApt?.clientPhone ?? '',
                                contactChannel: pay.contactChannel ?? linkedApt?.clientContactChannel ?? 'whatsapp',
                                serviceName: pay.serviceName ?? linkedApt?.serviceName ?? 'Atendimento',
                                serviceCategory: pay.serviceCategory ?? linkedApt?.serviceCategory ?? null,
                                appointmentDate: linkedApt?.scheduledDate ?? null,
                                appointmentTime: linkedApt?.startTime ?? null,
                                bookingCode: pay.bookingCode ?? linkedApt?.bookingCode ?? null,
                                paymentMethod: pay.method ?? 'pix',
                                paymentType: pay.paymentType,
                                paymentStatus: pay.status,
                                amountPaid: pay.amountPaid,
                                amountPending: pay.amountPending,
                                totalServiceValue: pay.amountPaid + pay.amountPending,
                                notes: pay.notes,
                                paidAt: pay.paidAt,
                              },
                            });
                          }}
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
                            onClick={() => {
                              void handleDeleteRow(row);
                            }}
                            className="rounded border border-red-400/60 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200"
                          >
                            Excluir
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(null)}
                            className="rounded border border-mq-border px-1.5 py-1 text-[10px] text-mq-muted"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(row.id)}
                          aria-label="Excluir lançamento"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-red-400/60 hover:text-red-300"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ),
            )
          )}
        </div>
      </section>

      {/* Modal de Lançamento Manual de Caixa */}
      {cashModalOpen && (
        <div
          data-testid="cash-manual-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-modal-title"
          className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
            isDesktop ? 'p-6' : 'p-3'
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setCashModalOpen(false);
          }}
        >
          <div
            className={`w-full overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-2xl' : 'max-w-md'
            }`}
          >
            <header className="flex items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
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
              className={`space-y-3.5 ${isDesktop ? 'p-5' : 'p-4'}`}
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
    </div>
  );
}
