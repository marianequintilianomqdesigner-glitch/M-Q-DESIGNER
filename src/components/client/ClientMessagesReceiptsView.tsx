import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FinanceCashSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import {
  getSmartCacheEntry,
  setSmartCache,
} from '../../store/smartDataCache';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import {
  BellRing,
  CalendarClock,
  CheckCheck,
  Clock,
  Mail,
  MailOpen,
  ReceiptText,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  loadClientDirectMessages,
  markAllClientDirectMessagesRead,
  markClientDirectMessageRead,
  subscribeClientMessagesUpdated,
  type ClientPortalMessageRecord,
} from '../../services/clientMessagesService';
import { formatPriceBRL } from '../../utils/catalog';
import {
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
} from '../../utils/crmFinance';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import { formatDateBR, formatTimeShort } from '../../utils/scheduling';
import { STUDIO_OFFICIAL_WHATSAPP_DISPLAY } from '../../utils/whatsapp';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';

interface ClientMessagesReceiptsViewProps {
  readonly clientId: string;
  readonly clientName: string;
  readonly initialFilter?: MessagesFilter;
}

type MessagesFilter = 'all' | 'receipts' | 'unread';

function formatMessageTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const year = parsed.getFullYear();
  const hours = String(parsed.getHours()).padStart(2, '0');
  const minutes = String(parsed.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} às ${hours}:${minutes}`;
}

function resolveKindBadge(kind: ClientPortalMessageRecord['kind']): {
  readonly label: string;
  readonly className: string;
} {
  switch (kind) {
    case 'receipt_thank_you':
      return {
        label: 'Agradecimento e Recibo',
        className: 'border-mq-gold/55 bg-mq-gold/15 text-mq-gold',
      };
    case 'deferred_thank_you':
      return {
        label: 'Pagamento Combinado',
        className: 'border-amber-400/50 bg-amber-950/35 text-amber-200',
      };
    case 'booking_confirmation':
      return {
        label: 'Confirmação de Horário',
        className: 'border-emerald-400/45 bg-emerald-950/35 text-emerald-200',
      };
    default:
      return {
        label: 'Mensagem do Estúdio',
        className: 'border-mq-border bg-mq-charcoal text-mq-white',
      };
  }
}

export function ClientMessagesReceiptsView({
  clientId,
  clientName,
  initialFilter = 'all',
}: ClientMessagesReceiptsViewProps) {
  const cacheKey = `client:payments:receipts:${clientId}`;
  const cachedEntry = getSmartCacheEntry<ClientPortalMessageRecord[]>(cacheKey);
  const [messages, setMessages] = useState<ClientPortalMessageRecord[]>(
    () => cachedEntry?.data ?? [],
  );
  const [loading, setLoading] = useState<boolean>(() => !cachedEntry);
  const hasLoadedOnceRef = useRef<boolean>(Boolean(cachedEntry));
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [filter, setFilter] = useState<MessagesFilter>(initialFilter);
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
    readonly serviceCategory: string | null;
  } | null>(null);

  const fetchMessages = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setRefreshing(true);
      try {
        const result = await loadClientDirectMessages();
        hasLoadedOnceRef.current = true;
        setMessages(result.items);
        setSmartCache(cacheKey, result.items, {
          realtimeTables: ['payments', 'direct_messages'],
        });
      } catch {
        // mantém estado seguro
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [cacheKey],
  );

  useEffect(() => {
    const current = getSmartCacheEntry<ClientPortalMessageRecord[]>(cacheKey);
    if (!current || current.stale) {
      void fetchMessages(false);
    }
    const unsubscribeSync = subscribeClientMessagesUpdated(() => {
      void fetchMessages(false);
    });
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('client:payments') || k.startsWith('client:messages'),
        )
      ) {
        void fetchMessages(false);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      unsubscribeSync();
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [cacheKey, fetchMessages]);

  const unreadIds = useMemo(
    () => messages.filter((m) => !m.isRead).map((m) => m.id),
    [messages],
  );

  const filteredMessages = useMemo(() => {
    if (filter === 'receipts') {
      return messages.filter(
        (item) => Boolean(item.paymentId) || item.kind === 'receipt_thank_you',
      );
    }
    if (filter === 'unread') {
      return messages.filter((item) => !item.isRead);
    }
    return messages;
  }, [messages, filter]);

  const handleMarkRead = async (item: ClientPortalMessageRecord) => {
    if (item.isRead) return;
    setMessages((prev) =>
      prev.map((m) => (m.id === item.id ? { ...m, isRead: true } : m)),
    );
    try {
      await markClientDirectMessageRead(item.id);
    } catch {
      // mantém otimismo local
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadIds.length === 0) return;
    setMessages((prev) => prev.map((m) => ({ ...m, isRead: true })));
    try {
      await markAllClientDirectMessagesRead(unreadIds);
    } catch {
      // mantém estado local
    }
  };

  const handleOpenReceipt = (item: ClientPortalMessageRecord) => {
    void handleMarkRead(item);
    const effectivePaymentId = item.paymentId || `portal-${item.id}`;
    setReceiptTarget({
      paymentId: effectivePaymentId,
      serviceCategory: item.serviceCategory,
      fallback: {
        paymentId: effectivePaymentId,
        appointmentId: item.appointmentId,
        clientId,
        preClientId: null,
        studioWhatsapp: STUDIO_OFFICIAL_WHATSAPP_DISPLAY,
        clientName,
        contactChannel: 'whatsapp',
        serviceName: item.serviceName,
        serviceCategory: item.serviceCategory,
        appointmentDate: item.scheduledDate,
        appointmentTime: item.startTime,
        bookingCode: item.bookingCode,
        paymentMethod: item.paymentMethod ?? 'pix',
        paymentType: item.paymentType ?? 'full',
        paymentStatus: item.paymentStatus ?? 'paid',
        amountPaid: item.amountPaid,
        amountPending: item.amountPending,
        totalServiceValue:
          item.totalServiceValue || item.amountPaid + item.amountPending,
        notes: item.notes,
        paidAt: item.paidAt ?? item.createdAt,
      },
    });
  };

  if (loading && !hasLoadedOnceRef.current) {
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
      data-testid="client-messages-receipts-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden p-3 sm:p-4 lg:p-5"
    >
      {/* Cabeçalho + Canal Direto Oficial do Estúdio */}
      <header className="flex shrink-0 flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3.5">
        <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
          <div className="flex w-full min-w-0 items-center gap-3 md:w-auto">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-mq-gold/50 bg-mq-black text-mq-gold">
              <Mail size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate font-display text-lg font-semibold text-mq-white sm:text-xl">
                Mensagens e Recibos
              </h1>
            </div>
          </div>

          <div className="flex w-full flex-nowrap items-center gap-2 md:w-auto">
            {unreadIds.length > 0 && (
              <button
                type="button"
                data-testid="client-messages-mark-all-read"
                onClick={() => {
                  void handleMarkAllRead();
                }}
                className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap md:flex-none"
              >
                <CheckCheck size={14} className="shrink-0" aria-hidden="true" />
                <span className="truncate">Marcar todas como lidas ({unreadIds.length})</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                void fetchMessages(true);
              }}
              aria-label="Atualizar mensagens"
              className={`inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold md:w-9 ${
                unreadIds.length > 0 ? 'w-9' : 'w-full px-3 md:px-0'
              }`}
            >
              <RefreshCw
                size={14}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
              {unreadIds.length === 0 && (
                <span className="md:hidden">Atualizar</span>
              )}
            </button>
          </div>
        </div>

        {/* Barra de filtros + Canais oficiais do Estúdio (WhatsApp Business & Instagram Direct) */}
        <div className="flex flex-col gap-2 border-t border-mq-border/80 pt-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="tablist"
            aria-label="Filtrar mensagens"
            className="flex items-center gap-1.5"
          >
            {(
              [
                { id: 'all', label: `Todas (${messages.length})` },
                {
                  id: 'receipts',
                  label: `Com Recibo (${messages.filter((m) => Boolean(m.paymentId) || m.kind === 'receipt_thank_you').length})`,
                },
                { id: 'unread', label: `Não lidas (${unreadIds.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                data-testid={`client-messages-filter-${tab.id}`}
                onClick={() => setFilter(tab.id)}
                className={`h-8 rounded-lg border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filter === tab.id
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-gold/40 bg-mq-black px-3 text-[11px] font-semibold text-mq-gold">
            <Mail size={12} aria-hidden="true" />
            <BellRing size={12} aria-hidden="true" />
            <span>Sincronizado via Gmail + Push</span>
          </div>
        </div>
      </header>

      {/* Lista com rolagem isolada */}
      <section
        aria-label="Caixa de mensagens e recibos do estúdio"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
      >
        <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4">
          {loading ? (
            <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
              Carregando suas mensagens e recibos...
            </div>
          ) : filteredMessages.length === 0 ? (
            <div
              data-testid="client-messages-empty"
              className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-12 text-center"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-black text-mq-gold">
                <Sparkles size={20} aria-hidden="true" />
              </span>
              <p className="text-sm font-semibold text-mq-white">
                {filter === 'unread'
                  ? 'Nenhuma mensagem não lida no momento'
                  : filter === 'receipts'
                    ? 'Nenhum recibo enviado ainda'
                    : 'Nenhuma mensagem recebida ainda'}
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-mq-muted">
                Assim que o estúdio Mariane Quintiliano enviar um agradecimento,
                confirmação ou recibo oficial para a sua conta, tudo aparecerá aqui automaticamente.
              </p>
            </div>
          ) : (
            filteredMessages.map((item) => {
              const badge = resolveKindBadge(item.kind);
              const hasReceipt =
                Boolean(item.paymentId) ||
                item.kind === 'receipt_thank_you' ||
                item.amountPaid > 0;
              return (
                <article
                  key={item.id}
                  data-testid={`client-message-card-${item.id}`}
                  onClick={() => {
                    void handleMarkRead(item);
                  }}
                  className={`flex shrink-0 flex-col gap-3 rounded-xl border p-4 transition-colors ${
                    item.isRead
                      ? 'border-mq-border bg-mq-black/90'
                      : 'border-mq-gold/65 bg-mq-black shadow-lg'
                  }`}
                >
                  {/* Topo do card */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!item.isRead ? (
                          <span className="inline-flex items-center gap-1 rounded border border-mq-gold bg-mq-gold px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-mq-black">
                            <Mail size={10} aria-hidden="true" />
                            Nova
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-charcoal px-2 py-0.5 text-[10px] font-medium text-mq-muted">
                            <MailOpen size={10} aria-hidden="true" />
                            Lida
                          </span>
                        )}

                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}
                        >
                          {badge.label}
                        </span>

                        {item.receiptCode && (
                          <span className="rounded border border-mq-border bg-mq-charcoal px-2 py-0.5 font-mono text-[10px] text-mq-gold tabular-nums">
                            {item.receiptCode}
                          </span>
                        )}
                      </div>

                      <h2 className="text-sm font-semibold text-mq-white sm:text-base">
                        {item.title}
                      </h2>
                    </div>

                    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-mq-muted tabular-nums">
                      <Clock size={12} aria-hidden="true" />
                      {formatMessageTimestamp(item.createdAt)}
                    </span>
                  </div>

                  {/* Mensagem de agradecimento / orientação */}
                  <div className="rounded-lg border border-mq-border/80 bg-mq-charcoal/60 px-3.5 py-3">
                    <p className="whitespace-pre-line text-xs leading-relaxed text-mq-white/95 sm:text-[13px]">
                      {item.message}
                    </p>
                  </div>

                  {/* Resumo estruturado: Serviço, Horário, Valores */}
                  <div className="grid grid-cols-1 gap-2 rounded-lg border border-mq-border bg-mq-charcoal/40 p-3 sm:grid-cols-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-muted">
                        Serviço
                      </p>
                      <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                        {item.serviceName}
                      </p>
                      {item.bookingCode && (
                        <p className="font-mono text-[10px] text-mq-gold tabular-nums">
                          #{item.bookingCode}
                        </p>
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-muted">
                        Data e Horário
                      </p>
                      <p className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs font-semibold text-mq-white tabular-nums">
                        <CalendarClock
                          size={12}
                          className="shrink-0 text-mq-gold"
                          aria-hidden="true"
                        />
                        <span>
                          {item.scheduledDate
                            ? formatDateBR(item.scheduledDate)
                            : '—'}
                          {item.startTime
                            ? ` às ${formatTimeShort(item.startTime)}`
                            : ''}
                        </span>
                      </p>
                      {item.dueDate && item.amountPending > 0 && (
                        <p className="text-[10px] font-semibold text-amber-300">
                          Combinado: {formatDateBR(item.dueDate)}
                        </p>
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-muted">
                        Valores
                      </p>
                      {item.amountPaid > 0 ? (
                        <p className="mt-0.5 font-mono text-xs font-bold text-emerald-400 tabular-nums">
                          Pago: {formatPriceBRL(item.amountPaid)}
                          {item.paymentMethod
                            ? ` · ${formatPaymentMethodLabel(item.paymentMethod)}`
                            : ''}
                        </p>
                      ) : (
                        <p className="mt-0.5 font-mono text-xs font-bold text-mq-gold tabular-nums">
                          Valor: {formatPriceBRL(item.totalServiceValue)}
                        </p>
                      )}
                      {item.amountPending > 0 && (
                        <p className="font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                          Pendente: {formatPriceBRL(item.amountPending)}
                        </p>
                      )}
                      {item.paymentType && item.amountPaid > 0 && (
                        <p className="text-[10px] text-mq-muted">
                          {PAYMENT_TYPE_LABELS[item.paymentType]}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Rodapé de ações do card */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px] text-mq-muted">
                      Enviado por <strong className="text-mq-white">{item.senderName}</strong>
                    </span>

                    <div className="flex flex-wrap items-center gap-2">
                      {hasReceipt && (
                        <button
                          type="button"
                          data-testid={`client-message-open-receipt-${item.id}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleOpenReceipt(item);
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                        >
                          <ReceiptText size={14} aria-hidden="true" />
                          <span>Ver Recibo (PNG / PDF)</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>

      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        serviceCategory={receiptTarget?.serviceCategory ?? null}
        audience="client"
        onClose={() => setReceiptTarget(null)}
      />
    </div>
  );
}
