import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  Clock,
  History,
  Loader2,
  RefreshCw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import {
  fetchClientAppointments,
  peekCachedClientAppointments,
} from '../../services/appointmentsService';
import {
  deleteOwnHistoryItemRpc,
  fetchClientOwnHistoryFastRpc,
} from '../../services/clientExperienceService';
import { fetchClientLoyaltyAndReviews } from '../../services/loyaltyPrivacyService';
import { emitNotificationsSync } from '../../services/notificationsService';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../../store/smartDataCache';
import { formatPriceBRL } from '../../utils/catalog';
import {
  CLIENT_HISTORY_DELETE_INVALIDATION_KEYS,
  CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS,
  extractClientReviewErrorMessage,
  resolveChargedAmount,
  type FastHistoryItemRecord,
} from '../../utils/historyFinancialSync';
import type { ClientReviewRecord } from '../../utils/loyaltyPrivacy';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  type AppointmentRecord,
  type AppointmentStatus,
} from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import { SkeletonBlock, SmartScreenGate } from '../ui/ScreenSkeleton';
import { PostAppointmentReviewModal } from './PostAppointmentReviewModal';

const CLIENT_HISTORY_CACHE_KEY = 'client:history';
const CLIENT_HISTORY_ALIAS_CACHE_KEY = 'client_history';

type HistoryFilter = 'all' | 'completed' | 'pending_review' | 'reviewed';

interface HistoryDisplayItem {
  readonly id: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly status: AppointmentStatus;
  readonly paymentStatus: string;
  readonly paymentDueDate: string | null;
  readonly chargedAmount: number;
}

interface CachedClientHistory {
  readonly items: readonly HistoryDisplayItem[];
  readonly reviews: readonly ClientReviewRecord[];
}

interface ClientHistoryViewProps {
  readonly onNewBooking?: () => void;
}

function toAppointmentStatus(raw: string): AppointmentStatus {
  const valid: AppointmentStatus[] = [
    'pending',
    'confirmed',
    'in_progress',
    'completed',
    'cancelled',
    'no_show',
    'missed_deadline',
    'suspended',
  ];
  return valid.includes(raw as AppointmentStatus)
    ? (raw as AppointmentStatus)
    : 'completed';
}

function mapFastHistoryToState(fastItems: readonly FastHistoryItemRecord[]): {
  readonly items: HistoryDisplayItem[];
  readonly reviews: ClientReviewRecord[];
} {
  const items: HistoryDisplayItem[] = [];
  const reviews: ClientReviewRecord[] = [];

  for (const row of fastItems) {
    items.push({
      id: row.appointmentId || row.id,
      serviceName: row.serviceName,
      scheduledDate: row.scheduledDate,
      startTime: row.startTime,
      status: toAppointmentStatus(row.status),
      paymentStatus: row.paymentStatus,
      paymentDueDate: row.paymentDueDate,
      chargedAmount: resolveChargedAmount({
        amountPaid: row.amountPaid,
        chargedAmount: row.amount,
      }),
    });

    if (row.reviewId && row.reviewRating !== null) {
      reviews.push({
        id: row.reviewId,
        appointmentId: row.appointmentId || row.id,
        serviceName: row.serviceName,
        scheduledDate: row.scheduledDate,
        rating: row.reviewRating,
        testimonial: row.reviewComment,
        createdAt: row.reviewCreatedAt ?? new Date().toISOString(),
      });
    }
  }

  return { items, reviews };
}

function mapAppointmentsToHistoryItems(
  appointments: readonly AppointmentRecord[],
  todayIso: string,
): HistoryDisplayItem[] {
  return appointments
    .filter(
      (a) =>
        a.status === 'completed' ||
        a.status === 'cancelled' ||
        a.status === 'no_show' ||
        a.scheduledDate < todayIso,
    )
    .map((a) => ({
      id: a.id,
      serviceName: a.serviceName,
      scheduledDate: a.scheduledDate,
      startTime: a.startTime,
      status: a.status,
      paymentStatus: a.paymentStatus ?? 'pending',
      paymentDueDate: a.paymentDueDate ?? null,
      chargedAmount: resolveChargedAmount({
        price: a.price,
      }),
    }));
}

function ClientHistorySkeleton() {
  return (
    <div
      data-testid="client-history-skeleton"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1.5">
          <SkeletonBlock className="h-6 w-48" />
          <SkeletonBlock className="h-3.5 w-64" />
        </div>
        <SkeletonBlock className="h-9 w-28" />
      </div>

      <div className="grid grid-cols-3 gap-2">
        <SkeletonBlock className="h-16 rounded-xl" />
        <SkeletonBlock className="h-16 rounded-xl" />
        <SkeletonBlock className="h-16 rounded-xl" />
      </div>

      <div className="flex gap-1.5">
        <SkeletonBlock className="h-8 w-20 rounded-lg" />
        <SkeletonBlock className="h-8 w-24 rounded-lg" />
        <SkeletonBlock className="h-8 w-28 rounded-lg" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
        {Array.from({ length: 5 }).map((_, index) => (
          <div
            key={index}
            className="flex items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5"
          >
            <div className="min-w-0 flex-1 space-y-2">
              <SkeletonBlock className="h-4 w-44" />
              <SkeletonBlock className="h-3 w-56" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <SkeletonBlock className="h-8 w-20 rounded-lg" />
              <SkeletonBlock className="h-4 w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ClientHistoryView({ onNewBooking }: ClientHistoryViewProps) {
  const todayIso = useMemo(() => getLocalIsoDate(new Date()), []);
  const cachedHistory =
    getSmartCacheEntry<CachedClientHistory>(CLIENT_HISTORY_CACHE_KEY) ??
    getSmartCacheEntry<CachedClientHistory>(CLIENT_HISTORY_ALIAS_CACHE_KEY);
  const cachedApts = peekCachedClientAppointments();

  const [historyItems, setHistoryItems] = useState<HistoryDisplayItem[]>(() => {
    if (cachedHistory?.data?.items) {
      return [...cachedHistory.data.items];
    }
    if (cachedApts?.appointments) {
      return mapAppointmentsToHistoryItems(cachedApts.appointments, todayIso);
    }
    return [];
  });
  const [reviews, setReviews] = useState<ClientReviewRecord[]>(() =>
    cachedHistory?.data?.reviews ? [...cachedHistory.data.reviews] : [],
  );
  const [initialLoading, setInitialLoading] = useState<boolean>(
    !cachedHistory && !cachedApts,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [reviewTarget, setReviewTarget] = useState<{
    readonly id: string;
    readonly serviceName: string;
    readonly scheduledDate: string;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HistoryDisplayItem | null>(
    null,
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const persistHistoryCache = useCallback(
    (
      nextItems: readonly HistoryDisplayItem[],
      nextReviews: readonly ClientReviewRecord[],
    ) => {
      const payload: CachedClientHistory = {
        items: nextItems,
        reviews: nextReviews,
      };
      setSmartCache<CachedClientHistory>(CLIENT_HISTORY_CACHE_KEY, payload, {
        realtimeTables: ['appointments', 'reviews', 'payments'],
      });
      setSmartCache<CachedClientHistory>(
        CLIENT_HISTORY_ALIAS_CACHE_KEY,
        payload,
        {
          realtimeTables: ['appointments', 'reviews', 'payments'],
        },
      );
    },
    [],
  );

  const loadHistory = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setRefreshing(true);
      } else if (!getSmartCacheEntry(CLIENT_HISTORY_CACHE_KEY)) {
        setInitialLoading(true);
      }
      setLoadError(null);

      try {
        // Prioriza a RPC rápida dedicada `public.client_list_own_history_fast`
        const fastItems = await fetchClientOwnHistoryFastRpc(50);
        if (fastItems !== null) {
          const mapped = mapFastHistoryToState(fastItems);
          setHistoryItems(mapped.items);
          setReviews(mapped.reviews);
          persistHistoryCache(mapped.items, mapped.reviews);
          return;
        }

        // Fallback seguro (modo preview local em DEV ou ambiente sem RPC)
        const aptRes = await fetchClientAppointments();
        const loyaltyRes = await fetchClientLoyaltyAndReviews(
          aptRes.appointments,
        );
        const mappedItems = mapAppointmentsToHistoryItems(
          aptRes.appointments,
          todayIso,
        );
        setHistoryItems(mappedItems);
        setReviews(loyaltyRes.reviews);
        persistHistoryCache(mappedItems, loyaltyRes.reviews);
      } catch (err) {
        setLoadError(
          extractClientReviewErrorMessage(
            err,
            'Não foi possível carregar seu histórico de atendimentos.',
          ),
        );
      } finally {
        setInitialLoading(false);
        setRefreshing(false);
      }
    },
    [persistHistoryCache, todayIso],
  );

  useEffect(() => {
    void loadHistory('initial');
  }, [loadHistory]);

  useEffect(() => {
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('client:history') ||
            k === 'history' ||
            k === 'client_history' ||
            k.startsWith('client:appointments') ||
            k.startsWith('appointments:client') ||
            k.startsWith('reviews') ||
            k === 'pending_reviews' ||
            k === 'payments',
        )
      ) {
        void loadHistory('refresh');
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadHistory]);

  const handleConfirmDeleteHistoryItem = useCallback(async () => {
    if (!deleteTarget || deletingId) return;
    const item = deleteTarget;
    setDeletingId(item.id);
    setLoadError(null);
    try {
      await deleteOwnHistoryItemRpc(item.id);
      const nextItems = historyItems.filter((a) => a.id !== item.id);
      const nextReviews = reviews.filter((r) => r.appointmentId !== item.id);
      setHistoryItems(nextItems);
      setReviews(nextReviews);
      persistHistoryCache(nextItems, nextReviews);
      invalidateSmartCache([...CLIENT_HISTORY_DELETE_INVALIDATION_KEYS], {
        backgroundRefresh: true,
      });
      emitNotificationsSync();
      setDeleteTarget(null);
      toast.success('Registro excluído do histórico com sucesso.');
    } catch (err) {
      const message = extractClientReviewErrorMessage(
        err,
        'Não foi possível excluir este item do seu histórico.',
      );
      setLoadError(message);
      toast.error(message);
    } finally {
      setDeletingId(null);
    }
  }, [deleteTarget, deletingId, historyItems, persistHistoryCache, reviews]);

  const reviewByAppointmentId = useMemo(
    () => new Map(reviews.map((r) => [r.appointmentId, r])),
    [reviews],
  );

  const historyList = useMemo(() => {
    return [...historyItems].sort((a, b) => {
      const dateCmp = b.scheduledDate.localeCompare(a.scheduledDate);
      if (dateCmp !== 0) return dateCmp;
      return b.startTime.localeCompare(a.startTime);
    });
  }, [historyItems]);

  const metrics = useMemo(() => {
    let completed = 0;
    let reviewed = 0;
    let pendingReview = 0;
    for (const item of historyList) {
      if (item.status === 'completed') {
        completed += 1;
        if (reviewByAppointmentId.has(item.id)) {
          reviewed += 1;
        } else {
          pendingReview += 1;
        }
      }
    }
    return {
      total: historyList.length,
      completed,
      reviewed,
      pendingReview,
    };
  }, [historyList, reviewByAppointmentId]);

  const filteredList = useMemo(() => {
    return historyList.filter((item) => {
      if (filter === 'completed') return item.status === 'completed';
      if (filter === 'pending_review') {
        return item.status === 'completed' && !reviewByAppointmentId.has(item.id);
      }
      if (filter === 'reviewed') {
        return reviewByAppointmentId.has(item.id);
      }
      return true;
    });
  }, [filter, historyList, reviewByAppointmentId]);

  return (
    <SmartScreenGate
      isInitialLoading={initialLoading}
      skeleton={<ClientHistorySkeleton />}
      error={loadError}
      showErrorFallback={Boolean(loadError && historyItems.length === 0)}
      onRetry={() => void loadHistory('initial')}
    >
      <div
        data-testid="client-history-view"
        className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
      >
        {/* Cabeçalho responsivo: título acima, ações + sincronizar alinhados na linha abaixo */}
        <header className="flex shrink-0 flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <History
                size={18}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-2xl">
                Histórico e Avaliações
              </h1>
            </div>
            <p className="mt-0.5 text-xs text-mq-muted">
              Acompanhe seus atendimentos anteriores e avalie sua experiência no
              estúdio.
            </p>
          </div>

          <div className="flex w-full flex-nowrap items-center gap-1.5 md:w-auto md:shrink-0">
            {onNewBooking && (
              <button
                type="button"
                onClick={onNewBooking}
                className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap md:flex-none"
              >
                <CalendarCheck size={14} aria-hidden="true" />
                <span>Novo Agendamento</span>
              </button>
            )}

            <button
              type="button"
              data-testid="client-history-refresh-btn"
              disabled={refreshing}
              onClick={() => void loadHistory('refresh')}
              aria-label="Sincronizar histórico de atendimentos"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-50 md:w-auto md:px-3"
            >
              <RefreshCw
                size={14}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
              <span className="hidden md:inline">Atualizar</span>
            </button>
          </div>
        </header>

        {/* Resumo compacto */}
        <section
          aria-label="Resumo do histórico"
          className="grid shrink-0 grid-cols-3 gap-2"
        >
          <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <p className="text-[10px] font-medium text-mq-muted">
              Atendimentos
            </p>
            <p className="mt-0.5 font-mono text-base font-bold text-mq-white tabular-nums">
              {metrics.total}
            </p>
          </div>
          <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <p className="text-[10px] font-medium text-mq-muted">Avaliados</p>
            <p className="mt-0.5 font-mono text-base font-bold text-emerald-400 tabular-nums">
              {metrics.reviewed}
            </p>
          </div>
          <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3 py-2.5">
            <p className="text-[10px] font-medium text-mq-muted">
              Para avaliar
            </p>
            <p className="mt-0.5 font-mono text-base font-bold text-mq-gold tabular-nums">
              {metrics.pendingReview}
            </p>
          </div>
        </section>

        {/* Filtros rápidos */}
        <div
          role="tablist"
          aria-label="Filtrar histórico"
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]"
        >
          {(
            [
              { id: 'all', label: `Todos (${metrics.total})` },
              { id: 'completed', label: `Concluídos (${metrics.completed})` },
              {
                id: 'pending_review',
                label: `Avaliar (${metrics.pendingReview})`,
              },
              { id: 'reviewed', label: `Avaliados (${metrics.reviewed})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`inline-flex h-8 shrink-0 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/45 hover:text-mq-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Lista de Histórico Recente e Avaliações */}
        <section
          aria-label="Histórico Recente e Avaliações"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
            <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
              Histórico Recente e Avaliações
            </h2>
            <span className="font-mono text-[11px] text-mq-muted tabular-nums">
              {filteredList.length}{' '}
              {filteredList.length === 1 ? 'registro' : 'registros'}
            </span>
          </div>

          <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5 sm:p-3">
            {filteredList.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
                <Clock
                  size={24}
                  className="text-mq-muted/70"
                  aria-hidden="true"
                />
                <p className="text-xs font-semibold text-mq-white">
                  {filter === 'all'
                    ? 'Seus atendimentos anteriores aparecerão aqui.'
                    : 'Nenhum atendimento encontrado neste filtro.'}
                </p>
                {filter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setFilter('all')}
                    className="mt-1 rounded-lg border border-mq-gold/50 px-3 py-1.5 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold/10"
                  >
                    Ver todo o histórico
                  </button>
                )}
              </div>
            ) : (
              filteredList.map((item) => {
                const existingReview = reviewByAppointmentId.get(item.id);
                const isCompleted = item.status === 'completed';

                return (
                  <article
                    key={item.id}
                    data-testid={`client-history-item-${item.id}`}
                    className="flex flex-col gap-2 rounded-xl border border-mq-border bg-mq-black p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                        {item.serviceName}
                      </p>
                      <p className="text-[11px] text-mq-muted">
                        {formatDateBR(item.scheduledDate)} às{' '}
                        {formatTimeShort(item.startTime)} ·{' '}
                        <span className="text-mq-white/85">
                          {APPOINTMENT_STATUS_LABELS[item.status]}
                        </span>
                      </p>

                      {existingReview?.testimonial && (
                        <p className="line-clamp-2 rounded-lg border border-mq-gold/20 bg-mq-charcoal/80 px-2.5 py-1.5 text-[11px] text-mq-white/85">
                          &ldquo;{existingReview.testimonial}&rdquo;
                        </p>
                      )}

                      {(item.paymentStatus === 'deferred' ||
                        (item.paymentDueDate &&
                          item.paymentStatus !== 'paid')) && (
                        <p className="text-[10px] font-semibold text-amber-300">
                          Aguardando Pagamento (Data:{' '}
                          {item.paymentDueDate
                            ? formatDateBR(item.paymentDueDate)
                            : 'A combinar'}
                          )
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-mq-border/60 pt-2 sm:justify-end sm:border-t-0 sm:pt-0">
                      <span className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                        {formatPriceBRL(item.chargedAmount)}
                      </span>

                      <button
                        type="button"
                        data-testid={`client-history-delete-btn-${item.id}`}
                        disabled={deletingId === item.id}
                        onClick={() => setDeleteTarget(item)}
                        aria-label={`Excluir ${item.serviceName} do histórico`}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-border px-2.5 text-[11px] font-semibold text-mq-muted transition-colors hover:border-red-400/60 hover:text-red-200 disabled:opacity-50"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>Excluir</span>
                      </button>

                      {isCompleted && (
                        <button
                          type="button"
                          data-testid={`client-rate-btn-${item.id}`}
                          onClick={() =>
                            setReviewTarget({
                              id: item.id,
                              serviceName: item.serviceName,
                              scheduledDate: item.scheduledDate,
                            })
                          }
                          className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            existingReview
                              ? 'border-mq-gold/40 bg-mq-gold/10 text-mq-gold'
                              : 'border-mq-gold/55 bg-mq-charcoal text-mq-gold hover:bg-mq-gold hover:text-mq-black'
                          }`}
                        >
                          <Star
                            size={12}
                            className={existingReview ? 'fill-mq-gold' : ''}
                            aria-hidden="true"
                          />
                          <span>
                            {existingReview
                              ? `${existingReview.rating}/5 · Editar`
                              : 'Avaliar'}
                          </span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>

        {/* Modal de confirmação de exclusão de item do histórico (Cliente) */}
        {deleteTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="client-delete-history-title"
            data-testid="client-delete-history-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5"
            onClick={(e) => {
              if (e.target === e.currentTarget && !deletingId) {
                setDeleteTarget(null);
              }
            }}
          >
            <div className="w-full max-w-md overflow-hidden rounded-xl border border-red-400/50 bg-mq-charcoal shadow-2xl">
              <header className="flex items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/40 bg-red-950/50 text-red-300">
                    <AlertTriangle size={16} aria-hidden="true" />
                  </span>
                  <h2
                    id="client-delete-history-title"
                    className="font-display text-base font-semibold text-mq-white"
                  >
                    Excluir do histórico
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={Boolean(deletingId)}
                  onClick={() => setDeleteTarget(null)}
                  aria-label="Fechar confirmação de exclusão"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </header>

              <div className="space-y-3 p-4">
                <p className="text-xs leading-relaxed text-mq-white/90">
                  Deseja excluir este atendimento do seu histórico? Ele também
                  deixará de aparecer para avaliação.
                </p>

                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                  <p className="truncate text-xs font-semibold text-mq-white">
                    {deleteTarget.serviceName}
                  </p>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-mq-muted">
                    <span>
                      {formatDateBR(deleteTarget.scheduledDate)} às{' '}
                      {formatTimeShort(deleteTarget.startTime)}
                    </span>
                    <span className="font-mono font-semibold text-mq-gold tabular-nums">
                      {formatPriceBRL(deleteTarget.chargedAmount)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={Boolean(deletingId)}
                    onClick={() => setDeleteTarget(null)}
                    className="min-h-[38px] rounded-lg border border-mq-border px-4 text-xs font-semibold text-mq-muted hover:text-mq-white"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    data-testid="client-confirm-delete-history-btn"
                    disabled={Boolean(deletingId)}
                    onClick={() => void handleConfirmDeleteHistoryItem()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {deletingId ? (
                      <Loader2
                        size={13}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Trash2 size={13} aria-hidden="true" />
                    )}
                    <span>{deletingId ? 'Excluindo...' : 'Excluir'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <PostAppointmentReviewModal
          key={reviewTarget?.id ?? 'closed'}
          open={Boolean(reviewTarget)}
          appointment={reviewTarget}
          existingReview={
            reviewTarget
              ? reviewByAppointmentId.get(reviewTarget.id) ?? null
              : null
          }
          onSubmitted={(savedReview) => {
            setReviews((prev) => {
              const next = [
                savedReview,
                ...prev.filter(
                  (r) => r.appointmentId !== savedReview.appointmentId,
                ),
              ];
              persistHistoryCache(historyItems, next);
              return next;
            });
            invalidateSmartCache([...CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS], {
              backgroundRefresh: true,
            });
            emitNotificationsSync();
          }}
          onClose={() => setReviewTarget(null)}
        />
      </div>
    </SmartScreenGate>
  );
}
