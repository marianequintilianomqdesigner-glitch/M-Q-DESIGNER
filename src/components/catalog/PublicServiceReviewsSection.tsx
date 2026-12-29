import { useMemo } from 'react';
import { BadgeCheck, Star } from 'lucide-react';
import {
  filterPublicReviewsByService,
  formatRatingBR,
  type PublicServiceReviewsPayload,
} from '../../utils/publicServiceReviews';
import { formatDateBR } from '../../utils/scheduling';
import { SkeletonBlock } from '../ui/ScreenSkeleton';

interface PublicServiceReviewsSectionProps {
  readonly payload: PublicServiceReviewsPayload | null | undefined;
  readonly isLoading: boolean;
  readonly selectedServiceId: string;
  readonly onSelectServiceId: (serviceId: string) => void;
}

function PublicReviewsSkeleton() {
  return (
    <section
      id="avaliacoes-das-clientes"
      data-testid="public-reviews-skeleton"
      aria-label="Carregando avaliações das clientes"
      className="space-y-3 border-t border-mq-border pt-5 pb-3"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1.5">
          <SkeletonBlock className="h-5 w-48" />
          <SkeletonBlock className="h-3.5 w-60" />
        </div>
        <SkeletonBlock className="h-12 w-44 rounded-xl" />
      </div>
      <div className="flex gap-2 overflow-hidden">
        <SkeletonBlock className="h-9 w-36 shrink-0 rounded-lg" />
        <SkeletonBlock className="h-9 w-44 shrink-0 rounded-lg" />
        <SkeletonBlock className="h-9 w-40 shrink-0 rounded-lg" />
      </div>
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="space-y-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-4"
          >
            <SkeletonBlock className="h-4 w-32" />
            <SkeletonBlock className="h-3.5 w-24" />
            <SkeletonBlock className="h-12 w-full" />
          </div>
        ))}
      </div>
    </section>
  );
}

export function PublicServiceReviewsSection({
  payload,
  isLoading,
  selectedServiceId,
  onSelectServiceId,
}: PublicServiceReviewsSectionProps) {
  const reviews = payload?.reviews ?? [];
  const byService = payload?.byService ?? [];

  const filteredReviews = useMemo(
    () => filterPublicReviewsByService(reviews, selectedServiceId),
    [reviews, selectedServiceId],
  );

  if (isLoading && !payload) {
    return <PublicReviewsSkeleton />;
  }

  if (!payload || !payload.enabled || reviews.length === 0) {
    return null;
  }

  const verifiedCountLabel =
    payload.totalReviews === 1
      ? '1 avaliação verificada'
      : `${payload.totalReviews} avaliações verificadas`;

  const roundedStars = Math.round(payload.overallAverage);

  return (
    <section
      id="avaliacoes-das-clientes"
      data-testid="public-showcase-reviews"
      aria-label="Avaliações das Clientes"
      className="space-y-4 border-t border-mq-border pt-5 pb-3"
    >
      {/* Cabeçalho e resumo geral */}
      <div className="flex flex-col gap-3 rounded-xl border border-mq-gold/30 bg-mq-charcoal p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
            <Star size={13} className="fill-mq-gold" aria-hidden="true" />
            <span>Experiências Reais no Estúdio</span>
          </div>
          <h2 className="mt-1 font-display text-lg font-semibold text-mq-white sm:text-xl">
            Avaliações das Clientes
          </h2>
          <p className="mt-0.5 text-xs text-mq-muted">
            Notas e depoimentos de atendimentos concluídos e verificados.
          </p>
        </div>

        <div
          data-testid="public-reviews-overall-summary"
          className="flex shrink-0 items-center gap-3 rounded-xl border border-mq-gold/35 bg-mq-black px-3.5 py-2.5"
        >
          <span className="font-mono text-2xl font-bold text-mq-gold tabular-nums">
            {formatRatingBR(payload.overallAverage)}
          </span>
          <div className="min-w-0">
            <div
              className="flex items-center gap-0.5 text-mq-gold"
              aria-label={`Nota média ${formatRatingBR(payload.overallAverage)} de 5 estrelas`}
            >
              {Array.from({ length: 5 }).map((_, i) => (
                <Star
                  key={i}
                  size={13}
                  className={
                    i < roundedStars
                      ? 'fill-mq-gold text-mq-gold'
                      : 'text-mq-border'
                  }
                  aria-hidden="true"
                />
              ))}
            </div>
            <p className="mt-0.5 text-[11px] font-medium text-mq-muted">
              {verifiedCountLabel}
            </p>
          </div>
        </div>
      </div>

      {/* Filtros por serviço */}
      <div
        role="tablist"
        aria-label="Filtrar avaliações por serviço"
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          role="tab"
          data-testid="public-reviews-filter-all"
          aria-selected={selectedServiceId === 'all'}
          onClick={() => onSelectServiceId('all')}
          className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
            selectedServiceId === 'all'
              ? 'border-mq-gold bg-mq-gold text-mq-black'
              : 'border-mq-border bg-mq-charcoal text-mq-white/85 hover:border-mq-gold/60 hover:text-mq-gold'
          }`}
        >
          <span>Todos os serviços</span>
          <span className="font-mono text-[11px] opacity-85 tabular-nums">
            ({reviews.length})
          </span>
        </button>

        {byService.map((entry) => {
          const isSelected = selectedServiceId === entry.serviceId;
          return (
            <button
              key={entry.serviceId}
              type="button"
              role="tab"
              data-testid={`public-reviews-filter-${entry.serviceId}`}
              aria-selected={isSelected}
              onClick={() => onSelectServiceId(entry.serviceId)}
              className={`inline-flex min-h-[36px] max-w-full items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                isSelected
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-charcoal text-mq-white/85 hover:border-mq-gold/60 hover:text-mq-gold'
              }`}
            >
              <span className="truncate">{entry.serviceName}</span>
              <span
                className={`inline-flex shrink-0 items-center gap-0.5 font-mono text-[11px] tabular-nums ${
                  isSelected ? 'text-mq-black' : 'text-mq-gold'
                }`}
              >
                <Star
                  size={11}
                  className={isSelected ? 'fill-mq-black' : 'fill-mq-gold'}
                  aria-hidden="true"
                />
                {formatRatingBR(entry.averageRating)}
              </span>
              <span className="shrink-0 font-mono text-[10px] opacity-80 tabular-nums">
                ({entry.reviewsCount})
              </span>
            </button>
          );
        })}
      </div>

      {/* Grade de cards de avaliação: 1 col Mobile, 2 cols Tablet, 3 cols Desktop */}
      {filteredReviews.length === 0 ? (
        <div className="rounded-xl border border-mq-border bg-mq-charcoal px-4 py-8 text-center">
          <p className="text-xs font-semibold text-mq-white">
            Ainda não há avaliações publicadas para este serviço.
          </p>
          <button
            type="button"
            onClick={() => onSelectServiceId('all')}
            className="mt-3 inline-flex min-h-[36px] items-center rounded-lg border border-mq-gold/55 px-3.5 text-xs font-semibold text-mq-gold hover:bg-mq-gold/10"
          >
            Ver todas as avaliações
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredReviews.map((review) => (
            <article
              key={review.id}
              data-testid={`public-review-card-${review.id}`}
              className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 transition-colors hover:border-mq-gold/45"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-mq-white sm:text-sm">
                      {review.clientDisplayName}
                    </p>
                    <p className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400">
                      <BadgeCheck size={12} aria-hidden="true" />
                      <span>Atendimento verificado</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span
                      className="inline-flex items-center gap-0.5 text-mq-gold"
                      aria-label={`Nota ${review.rating} de 5 estrelas`}
                    >
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Star
                          key={i}
                          size={12}
                          className={
                            i < review.rating
                              ? 'fill-mq-gold text-mq-gold'
                              : 'text-mq-border'
                          }
                          aria-hidden="true"
                        />
                      ))}
                    </span>
                    {review.createdAt && (
                      <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                        {formatDateBR(review.createdAt.slice(0, 10))}
                      </span>
                    )}
                  </div>
                </div>

                {review.comment && (
                  <p className="text-xs leading-relaxed text-mq-white/85 break-words">
                    &ldquo;{review.comment}&rdquo;
                  </p>
                )}
              </div>

              <div className="border-t border-mq-border/75 pt-2.5">
                <span className="inline-block max-w-full truncate rounded-md border border-mq-gold/30 bg-mq-black px-2 py-1 text-[11px] font-medium text-mq-gold">
                  {review.serviceName}
                </span>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
