import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Clock,
  FileText,
  Landmark,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Trash2,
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
  computeDailyCashSummary,
  computePaymentMethodBreakdown,
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
  type CashTransactionRecord,
  type PaymentRecord,
} from '../../utils/crmFinance';
import { buildCashFlowLedgerPdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  formatDateBR,
  formatTimeShort,
  toStudioIsoDate,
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

type CashTab = 'statement' | 'pendencies' | 'payments' | 'manual';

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

  const loadCash = useCallback(
    async (dateIso: string, force = false) => {
      if (force) setRefreshing(true);
      else if (!payload) setLoading(true);
      setErrorMsg(null);
      try {
        const next = await fetchAdminCashFlow(dateIso, sessionToken, { force });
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
    [sessionToken, payload],
  );

  useEffect(() => {
    void loadCash(selectedDate, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, sessionToken]);

  const statementRows = useMemo<StatementRow[]>(() => {
    const rows: StatementRow[] = [];

    if (activeTab === 'statement' || activeTab === 'payments') {
      for (const p of payload?.payments ?? []) {
        // Pagamentos adiados sem dinheiro recebido (paidAt === null) ficam na aba "Pendências e A Receber"
        if (!p.paidAt || p.amountPaid <= 0) continue;
        const pDate = toStudioIsoDate(p.paidAt);
        if (activeTab === 'statement' && pDate !== selectedDate) continue;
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

    if (activeTab === 'statement' || activeTab === 'manual') {
      for (const tx of payload?.transactions ?? []) {
        if (activeTab === 'statement' && tx.transactionDate !== selectedDate) {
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

    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? rows.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            r.subtitle.toLowerCase().includes(q),
        )
      : rows;

    return filtered.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
  }, [payload, activeTab, selectedDate, searchQuery]);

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
    () =>
      computePaymentMethodBreakdown(payload?.payments ?? [], selectedDate),
    [payload?.payments, selectedDate],
  );

  const settledPaymentsCount = useMemo(
    () =>
      (payload?.payments ?? []).filter(
        (p) =>
          p.amountPaid > 0 &&
          p.paidAt !== null &&
          toStudioIsoDate(p.paidAt) === selectedDate,
      ).length,
    [payload?.payments, selectedDate],
  );

  const handleExportAccountingPdf = () => {
    const paymentsList = payload?.payments ?? [];
    const transactionsList = payload?.transactions ?? [];
    const summary =
      payload?.dailySummary ??
      computeDailyCashSummary(transactionsList, paymentsList, selectedDate);
    const spec = buildCashFlowLedgerPdfSpec({
      selectedDate,
      dailySummary: summary,
      paymentBreakdown,
      payments: paymentsList,
      transactions: transactionsList,
      scope: activeTab === 'statement' ? 'day' : 'all',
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

  const summary = payload?.dailySummary;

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
              Escrituração contábil diária, conciliação por meio de pagamento e saldo líquido.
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
              className="h-9 w-full min-w-0 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none sm:w-auto sm:px-2.5"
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

      {/* Cards de Escrituração Contábil do Dia */}
      <section
        aria-label="Resumo contábil diário do livro caixa"
        className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3"
      >
        <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2">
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

        <article className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2">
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

        <article className="rounded-xl border border-mq-gold/55 bg-mq-charcoal px-3 py-2">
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
          onClick={() => setActiveTab('pendencies')}
          className={`rounded-xl border px-3 py-2 text-left transition-colors ${
            (pendencies.summary?.allPendencies.length ?? 0) > 0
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
            {loading
              ? '—'
              : formatPriceBRL(
                  Math.max(
                    summary?.pendingTotal ?? 0,
                    pendencies.summary?.totalPendingAmount ?? 0,
                  ),
                )}
          </p>
        </button>
      </section>

      {/* Conciliação Contábil por Meio de Pagamento */}
      <section
        aria-label="Conciliação por meio de pagamento"
        data-testid="cash-reconciliation-bar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-charcoal/90 px-3 py-1.5 text-[11px]"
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

      {/* Barra fixa de Abas + Busca */}
      <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
        <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1 sm:inline-flex">
          {(
            [
              { id: 'statement', label: 'Livro Diário' },
              { id: 'pendencies', label: 'Pendências e A Receber' },
              { id: 'payments', label: 'Recebimentos' },
              { id: 'manual', label: 'Lançamentos' },
            ] as const
          ).map((tab) => {
            const isPendTab = tab.id === 'pendencies';
            const pendCount = pendencies.summary?.allPendencies.length ?? 0;
            const pendTotal = pendencies.summary?.totalPendingAmount ?? 0;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`cash-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex min-h-[32px] items-center justify-center gap-1.5 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-mq-gold text-mq-black'
                    : isPendTab && pendCount > 0
                      ? 'border border-amber-400/45 bg-amber-950/30 text-amber-200 hover:bg-amber-950/50'
                      : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                <span>{tab.label}</span>
                {isPendTab && pendCount > 0 && (
                  <span
                    data-testid="cash-pendencies-badge"
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                      active
                        ? 'bg-mq-black text-mq-gold'
                        : 'bg-amber-400 text-mq-black'
                    }`}
                  >
                    <span>{pendCount}</span>
                    {isDesktop && <span>· {formatPriceBRL(pendTotal)}</span>}
                  </span>
                )}
              </button>
            );
          })}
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
          {activeTab === 'pendencies' ? (
            pendencies.loading && filteredPendencies.length === 0 ? (
              <div className="flex h-full min-h-[140px] items-center justify-center text-xs text-mq-muted">
                Sincronizando pendências e contas a receber...
              </div>
            ) : filteredPendencies.length === 0 ? (
              <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-1.5 text-center text-xs text-mq-muted">
                <CheckCircle2 size={22} className="text-emerald-400" />
                <span>Nenhuma pendência ou pagamento a receber em aberto.</span>
              </div>
            ) : (
              filteredPendencies.map((item) => {
                const isServiceClosure = item.pendencyType === 'service_closure';
                const isOverdue = isDeferredPaymentOverdue(item, clock.todayIso);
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
                          <ContactChannelBadge channel={item.contactChannel} />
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
                        <span className="text-mq-gold">{item.serviceName}</span>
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
            <div className="flex h-full min-h-[140px] items-center justify-center text-xs text-mq-muted">
              Calculando escrituração do caixa...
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

                    {row.kind === 'payment' && row.rawPayment && (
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
                      {row.kind === 'payment' && row.rawPayment && (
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
