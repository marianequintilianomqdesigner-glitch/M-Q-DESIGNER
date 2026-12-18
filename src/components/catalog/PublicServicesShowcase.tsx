import { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, Expand, Megaphone, Star } from 'lucide-react';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import { fetchPublicCatalog } from '../../services/catalogService';
import {
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  fetchPublicClientExperienceConfig,
  fetchPublicReviews,
  type PublicReviewItem,
} from '../../services/clientExperienceService';
import {
  filterServicesByCategory,
  formatDuration,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
} from '../../utils/catalog';
import {
  CatalogServicesSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { ServiceDetailModal } from './ServiceDetailModal';
import { ServiceMediaCarousel } from './ServiceMediaCarousel';

interface PublicServicesShowcaseProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
}

export function PublicServicesShowcase({
  onBookService,
}: PublicServicesShowcaseProps) {
  const {
    data: catalogData,
    isInitialLoading,
    error,
    refetch,
  } = useSmartQuery('public:catalog', () => fetchPublicCatalog(), {
    scope: 'public',
    realtimeTables: ['services'],
  });

  const categories = catalogData?.categories ?? OFFICIAL_CATEGORIES;
  const services = catalogData?.services ?? [];
  const [activeCategorySlug, setActiveCategorySlug] = useState<string>('todos');
  const [selectedService, setSelectedService] =
    useState<CatalogServiceItem | null>(null);
  const [experienceConfig, setExperienceConfig] = useState(
    DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  );
  const [publicReviews, setPublicReviews] = useState<PublicReviewItem[]>([]);

  useEffect(() => {
    let active = true;
    fetchPublicClientExperienceConfig()
      .then((config) => {
        if (active) setExperienceConfig(config);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const showcaseConfig = experienceConfig.showcaseAndDashboardConfig.showcase;

  useEffect(() => {
    if (!showcaseConfig.showPublicReviews) {
      setPublicReviews([]);
      return undefined;
    }
    let active = true;
    fetchPublicReviews(6)
      .then((res) => {
        if (active && res.enabled) setPublicReviews([...res.reviews]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [showcaseConfig.showPublicReviews]);

  const filteredServices = useMemo(
    () => filterServicesByCategory(services, activeCategorySlug),
    [services, activeCategorySlug],
  );

  const countBySlug = useMemo(() => {
    const counts: Record<string, number> = { todos: services.length };
    for (const svc of services) {
      const slug = (svc.categorySlug ?? '').toLowerCase();
      counts[slug] = (counts[slug] ?? 0) + 1;
    }
    return counts;
  }, [services]);

  if (isInitialLoading) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<CatalogServicesSkeleton />}
        error={error}
        onRetry={() => {
          void refetch({ force: true });
        }}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <section
      data-testid="public-services-showcase"
      aria-label="Vitrine de Serviços"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Filtro superior fixo sem rolagem horizontal */}
      <div className="shrink-0 border-b border-mq-border bg-mq-black/95 px-3 py-2.5 lg:px-6 lg:py-3">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Filtrar serviços por categoria"
            className="flex flex-wrap items-center gap-1.5 sm:gap-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeCategorySlug === 'todos'}
              onClick={() => setActiveCategorySlug('todos')}
              className={`inline-flex h-9 items-center justify-center rounded-lg border px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                activeCategorySlug === 'todos'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-charcoal text-mq-white/85 hover:border-mq-gold/60 hover:text-mq-gold'
              }`}
            >
              Todos
            </button>

            {categories.slice(0, 4).map((cat) => {
              const slug = cat.slug.toLowerCase();
              const isSelected = activeCategorySlug === slug;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveCategorySlug(slug)}
                  className={`inline-flex h-9 items-center justify-center rounded-lg border px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                    isSelected
                      ? 'border-mq-gold bg-mq-gold text-mq-black'
                      : 'border-mq-border bg-mq-charcoal text-mq-white/85 hover:border-mq-gold/60 hover:text-mq-gold'
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </div>

          <p className="hidden font-mono text-xs text-mq-muted tabular-nums sm:block whitespace-nowrap shrink-0">
            {filteredServices.length}{' '}
            {filteredServices.length === 1 ? 'serviço' : 'serviços'}
          </p>
        </div>
      </div>

      {/* Área central responsiva com scroll interno isolado (viewport 100dvh fixa) */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-3 py-3 lg:px-6 lg:py-4"
      >
        <div className="mx-auto w-full max-w-6xl">
          <div className="mb-3 rounded-xl border border-mq-gold/35 bg-mq-charcoal px-4 py-3">
            <h1 className="font-display text-xl font-semibold text-mq-white lg:text-2xl">
              {showcaseConfig.heroTitle}
            </h1>
            <p className="mt-0.5 text-xs text-mq-muted lg:text-sm">
              {showcaseConfig.heroSubtitle}
            </p>
            {showcaseConfig.announcementEnabled &&
              showcaseConfig.announcementText.trim().length > 0 && (
                <p className="mt-2 flex items-start gap-2 rounded-lg border border-mq-gold/40 bg-mq-black/70 px-3 py-2 text-xs text-mq-gold">
                  <Megaphone size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{showcaseConfig.announcementText}</span>
                </p>
              )}
          </div>

          {filteredServices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center">
              <p className="font-display text-lg font-semibold text-mq-white">
                Nenhum serviço publicado nesta categoria
              </p>
              <p className="mt-1.5 max-w-sm text-xs text-mq-muted">
                Escolha outra categoria acima ou aguarde novas opções cadastradas
                pelo estúdio.
              </p>
              {activeCategorySlug !== 'todos' && (countBySlug.todos ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveCategorySlug('todos')}
                  className="mt-4 inline-flex h-10 items-center justify-center rounded-lg border border-mq-gold/60 px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                >
                  Ver todos os serviços
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredServices.map((service) => (
                <article
                  key={service.id}
                  data-testid="service-card"
                  data-category={service.categorySlug}
                  className="flex flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal transition-transform duration-150 hover:-translate-y-0.5 hover:border-mq-gold/55"
                >
                  <div className="relative">
                    <ServiceMediaCarousel
                      media={service.media}
                      serviceName={service.name}
                      aspectClass="aspect-[16/10]"
                      onOpenDetail={() => setSelectedService(service)}
                    />
                    <button
                      type="button"
                      onClick={() => setSelectedService(service)}
                      aria-label={`Ver detalhes de ${service.name}`}
                      className="absolute top-2.5 right-2.5 flex h-8 w-8 items-center justify-center rounded-full border border-mq-border bg-mq-black/75 text-mq-white/90 transition-colors duration-150 hover:border-mq-gold hover:text-mq-gold"
                    >
                      <Expand size={13} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex flex-1 flex-col p-3.5 lg:p-4">
                    <div className="flex items-center justify-between gap-2 text-xs text-mq-muted">
                      <span className="truncate font-medium text-mq-gold">
                        {service.categoryName}
                        {service.isFeatured ? ' · Destaque' : ''}
                      </span>
                      {showcaseConfig.showDuration && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
                          <Clock size={12} aria-hidden="true" />
                          {formatDuration(service.durationMinutes)}
                        </span>
                      )}
                    </div>

                    <h2 className="mt-1 line-clamp-1 font-display text-lg font-semibold text-mq-white lg:text-xl">
                      <button
                        type="button"
                        onClick={() => setSelectedService(service)}
                        className="text-left transition-colors hover:text-mq-gold"
                      >
                        {service.name}
                      </button>
                    </h2>

                    {showcaseConfig.showServiceDescription && (
                      <p className="mt-1 line-clamp-2 flex-1 text-xs leading-relaxed text-mq-muted">
                        {service.description}
                      </p>
                    )}

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-mq-border pt-3">
                      {showcaseConfig.showPrices ? (
                        <span className="font-mono text-base font-semibold text-mq-gold tabular-nums whitespace-nowrap lg:text-lg">
                          {formatPriceBRL(service.price)}
                        </span>
                      ) : (
                        <span />
                      )}

                      <button
                        type="button"
                        onClick={() => onBookService(service)}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
                      >
                        <Calendar size={14} aria-hidden="true" />
                        <span>{showcaseConfig.ctaButtonLabel}</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {showcaseConfig.showPublicReviews && publicReviews.length > 0 && (
            <section
              aria-label="Avaliações das clientes"
              data-testid="public-reviews-section"
              className="mt-5 rounded-xl border border-mq-border bg-mq-charcoal p-4"
            >
              <h2 className="flex items-center gap-2 font-display text-base font-semibold text-mq-white">
                <Star size={15} className="fill-mq-gold text-mq-gold" aria-hidden="true" />
                <span>O que as clientes dizem</span>
              </h2>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {publicReviews.map((review) => (
                  <article
                    key={review.id}
                    className="rounded-lg border border-mq-border bg-mq-black/70 p-3"
                  >
                    <div className="flex items-center gap-1" aria-label={`${review.rating} de 5 estrelas`}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Star
                          key={n}
                          size={12}
                          className={n <= review.rating ? 'fill-mq-gold text-mq-gold' : 'text-mq-border'}
                          aria-hidden="true"
                        />
                      ))}
                    </div>
                    {review.comment && (
                      <p className="mt-2 text-xs leading-relaxed text-mq-white/90">
                        “{review.comment}”
                      </p>
                    )}
                    <p className="mt-2 text-[11px] text-mq-muted">
                      {review.clientName} · {review.serviceName}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <ServiceDetailModal
        service={selectedService}
        onClose={() => setSelectedService(null)}
        onBookService={onBookService}
      />
    </section>
  );
}

