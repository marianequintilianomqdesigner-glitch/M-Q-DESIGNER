import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  fetchAdminReviews,
  toggleAdminReviewVisibility,
} from '../../services/loyaltyAdminService';
import {
  computeAdminReviewsSummary,
  type AdminReviewItem,
} from '../../utils/loyaltyCampaigns';
import { formatDateBR } from '../../utils/scheduling';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { CardsGridSkeleton } from '../ui/ScreenSkeleton';

const ADMIN_REVIEWS_CACHE_KEY = 'admin:reviews';

interface AdminReviewsViewProps {
  readonly sessionToken?: string | null;
}

type RatingFilter = 'all' | '5' | '4' | 'low';

export function AdminReviewsView({
  sessionToken = null,
}: AdminReviewsViewProps) {
  const initialCached = useMemo(
    () => getSmartCacheEntry<AdminReviewItem[]>(ADMIN_REVIEWS_CACHE_KEY),
    [],
  );
  const [reviews, setReviews] = useState<AdminReviewItem[]>(
    () => initialCached?.data ?? [],
  );
  const [loading, setLoading] = useState(() => !initialCached);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>('all');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4000);
  useAutoDismiss(error, () => setError(null), 6000);

  const loadReviews = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminReviews(sessionToken);
      setReviews(data.reviews);
      setSmartCache(ADMIN_REVIEWS_CACHE_KEY, data.reviews);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar as avaliações.',
      );
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    const cached = getSmartCacheEntry<AdminReviewItem[]>(ADMIN_REVIEWS_CACHE_KEY);
    if (cached && !cached.stale) {
      setLoading(false);
      return;
    }
    void loadReviews(Boolean(cached));
  }, [loadReviews]);

  const summary = useMemo(() => computeAdminReviewsSummary(reviews), [reviews]);

  const filteredReviews = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reviews.filter((r) => {
      if (ratingFilter === '5' && r.rating !== 5) return false;
      if (ratingFilter === '4' && r.rating !== 4) return false;
      if (ratingFilter === 'low' && r.rating > 3) return false;
      if (!q) return true;
      return (
        r.clientName.toLowerCase().includes(q) ||
        r.serviceName.toLowerCase().includes(q) ||
        r.testimonial.toLowerCase().includes(q)
      );
    });
  }, [reviews, search, ratingFilter]);

  const handleToggleVisibility = async (item: AdminReviewItem) => {
    const nextPublished = !item.isPublished;
    setTogglingId(item.id);
    setError(null);
    try {
      await toggleAdminReviewVisibility(
        {
          reviewId: item.id,
          appointmentId: item.appointmentId,
          isPublished: nextPublished,
        },
        sessionToken,
      );
      setReviews((prev) =>
        prev.map((r) =>
          r.id === item.id ? { ...r, isPublished: nextPublished } : r,
        ),
      );
      setNotice(
        nextPublished
          ? 'Avaliação marcada como publicada.'
          : 'Avaliação ocultada com sucesso.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao alterar visibilidade da avaliação.',
      );
    } finally {
      setTogglingId(null);
    }
  };

  if (loading && reviews.length === 0) {
    return <CardsGridSkeleton cards={6} />;
  }

  return (
    <div
      data-testid="admin-reviews-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho fixo */}
      <header className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3 md:flex-row md:items-center md:justify-between">
        <div className="w-full min-w-0 md:w-auto">
          <div className="flex items-center gap-2">
            <Star
              size={18}
              className="shrink-0 fill-mq-gold text-mq-gold"
              aria-hidden="true"
            />
            <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-xl">
              Avaliações Pós-Atendimento
            </h1>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadReviews()}
          disabled={loading}
          aria-label="Atualizar avaliações"
          className="inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 md:h-10 md:w-10 md:px-0"
        >
          <RefreshCw
            size={14}
            className={loading ? 'animate-spin text-mq-gold' : ''}
            aria-hidden="true"
          />
          <span className="md:hidden">Atualizar</span>
        </button>
      </header>

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300"
        >
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300"
        >
          {error}
        </div>
      )}

      {/* Faixa de KPIs */}
      <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-mq-gold/30 bg-mq-charcoal px-3.5 py-2.5">
          <p className="text-[10px] font-semibold tracking-wider text-mq-muted uppercase">
            Nota Média
          </p>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="font-mono text-xl font-semibold text-mq-gold tabular-nums">
              {summary.averageRating.toFixed(1)}
            </span>
            <Star
              size={15}
              className="fill-mq-gold text-mq-gold"
              aria-hidden="true"
            />
          </div>
        </div>
        <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2.5">
          <p className="text-[10px] font-semibold tracking-wider text-mq-muted uppercase">
            Total
          </p>
          <p className="mt-1 font-mono text-xl font-semibold text-mq-white tabular-nums">
            {summary.totalReviews}
          </p>
        </div>
        <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2.5">
          <p className="text-[10px] font-semibold tracking-wider text-mq-muted uppercase">
            Publicadas
          </p>
          <p className="mt-1 font-mono text-xl font-semibold text-emerald-300 tabular-nums">
            {summary.publishedCount}
          </p>
        </div>
        <div className="rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2.5">
          <p className="text-[10px] font-semibold tracking-wider text-mq-muted uppercase">
            Ocultas
          </p>
          <p className="mt-1 font-mono text-xl font-semibold text-mq-muted tabular-nums">
            {summary.hiddenCount}
          </p>
        </div>
      </div>

      {/* Área principal 100dvh com scroll isolado */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto pb-2 lg:grid-cols-12 lg:overflow-hidden lg:pb-0">
        {/* Coluna lateral: Distribuição + Top Serviços */}
        <aside className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-4 lg:min-h-0 lg:overflow-y-auto">
          <div>
            <h2 className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
              Distribuição de Estrelas
            </h2>
            <div className="mt-2.5 space-y-2">
              {summary.distribution.map((row) => (
                <div
                  key={row.stars}
                  className="flex items-center gap-2.5 text-xs"
                >
                  <span className="w-8 shrink-0 font-mono text-mq-white tabular-nums">
                    {row.stars}★
                  </span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-mq-black">
                    <div
                      className="h-full rounded-full bg-mq-gold transition-all"
                      style={{ width: `${row.pct}%` }}
                    />
                  </div>
                  <span className="w-10 shrink-0 text-right font-mono text-[11px] text-mq-muted tabular-nums">
                    {row.count}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-mq-border pt-3">
            <h2 className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
              Serviços Mais Bem Avaliados
            </h2>
            {summary.topRatedServices.length === 0 ? (
              <p className="mt-2 text-xs text-mq-muted">
                Aguardando avaliações das clientes.
              </p>
            ) : (
              <div className="mt-2 space-y-2">
                {summary.topRatedServices.map((svc) => (
                  <div
                    key={svc.serviceName}
                    className="flex items-center justify-between gap-2 rounded-lg border border-mq-border/70 bg-mq-black/60 px-2.5 py-2 text-xs"
                  >
                    <span className="truncate text-mq-white">
                      {svc.serviceName}
                    </span>
                    <span className="shrink-0 font-mono text-mq-gold tabular-nums">
                      {svc.averageRating.toFixed(1)}★ ({svc.count})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Lista de avaliações */}
        <section className="flex flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-8 lg:min-h-0 lg:overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrar por cliente, serviço ou depoimento..."
                className="min-h-[38px] w-full rounded-lg border border-mq-border bg-mq-black pl-8 pr-3 text-xs text-mq-white outline-none focus:border-mq-gold"
              />
            </div>

            <div className="inline-flex rounded-lg border border-mq-border bg-mq-black p-1">
              {(
                [
                  { id: 'all', label: 'Todas' },
                  { id: '5', label: '5★' },
                  { id: '4', label: '4★' },
                  { id: 'low', label: '≤3★' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRatingFilter(tab.id)}
                  className={`min-h-[30px] rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                    ratingFilter === tab.id
                      ? 'bg-mq-gold text-mq-black'
                      : 'text-mq-muted hover:text-mq-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
            {filteredReviews.length === 0 ? (
              <p className="py-12 text-center text-xs text-mq-muted">
                Nenhuma avaliação encontrada com o filtro selecionado.
              </p>
            ) : (
              filteredReviews.map((item) => (
                <article
                  key={item.id}
                  className="rounded-xl border border-mq-border bg-mq-black/75 p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-mq-white">
                        {item.clientName}
                      </p>
                      <p className="mt-0.5 text-xs text-mq-muted">
                        {item.serviceName}
                        {item.scheduledDate
                          ? ` · ${formatDateBR(item.scheduledDate)}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <div
                        className="flex items-center gap-0.5"
                        aria-label={`${item.rating} de 5 estrelas`}
                      >
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star
                            key={n}
                            size={13}
                            className={
                              n <= item.rating
                                ? 'fill-mq-gold text-mq-gold'
                                : 'text-mq-border'
                            }
                            aria-hidden="true"
                          />
                        ))}
                      </div>

                      <button
                        type="button"
                        disabled={togglingId === item.id}
                        onClick={() => void handleToggleVisibility(item)}
                        className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors ${
                          item.isPublished
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                            : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        {item.isPublished ? (
                          <>
                            <Eye size={12} aria-hidden="true" />
                            <span>Publicada</span>
                          </>
                        ) : (
                          <>
                            <EyeOff size={12} aria-hidden="true" />
                            <span>Oculta</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {item.testimonial ? (
                    <p className="mt-2.5 rounded-lg border border-mq-border/60 bg-mq-charcoal/70 px-3 py-2 text-xs leading-relaxed text-mq-white/90">
                      “{item.testimonial}”
                    </p>
                  ) : (
                    <p className="mt-2 text-[11px] italic text-mq-muted">
                      Avaliação registrada sem depoimento escrito.
                    </p>
                  )}
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
