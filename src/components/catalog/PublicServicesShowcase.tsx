import { useCallback, useMemo, useState } from 'react';
import {
  CalendarDays,
  Megaphone,
  Sparkles,
  Star,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import { fetchPublicCatalog } from '../../services/catalogService';
import { fetchPublicServiceReviewsFast } from '../../services/clientExperienceService';
import {
  filterServicesByCategory,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  resolveValidCarouselMedia,
  type CatalogServiceItem,
} from '../../utils/catalog';
import {
  findServiceRatingSummary,
  formatRatingBR,
} from '../../utils/publicServiceReviews';
import { AutoCycleCardImage } from '../AutoCycleCardImage';
import {
  CatalogServicesSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { PortfolioGalleryFolders } from './PortfolioGalleryFolders';
import { PublicServiceReviewsSection } from './PublicServiceReviewsSection';
import { ServiceDetailModal } from './ServiceDetailModal';

interface PublicServicesShowcaseProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
}

function getServiceImageUrls(service: CatalogServiceItem): string[] {
  const validPhotos = resolveValidCarouselMedia(service.media, {
    allowVideo: false,
  });
  return validPhotos.map((item) => item.mediaUrl);
}

export function PublicServicesShowcase({
  onBookService,
}: PublicServicesShowcaseProps) {
  const { config: experienceConfig } = useClientExperienceConfig();
  const { publicHoursSummary } = useWorkingDaysConfig();
  const showcase = experienceConfig.showcase_and_dashboard_config.showcase;
  const mediaCfg = experienceConfig.showcase_and_dashboard_config.media;

  const {
    data: catalogData,
    isInitialLoading,
    error,
    refetch,
  } = useSmartQuery('public:catalog', () => fetchPublicCatalog(), {
    scope: 'public',
    realtimeTables: ['services', 'service_media'],
  });

  const {
    data: publicReviewsPayload,
    isInitialLoading: reviewsInitialLoading,
  } = useSmartQuery(
    'public_reviews',
    () => fetchPublicServiceReviewsFast({ serviceId: null, limit: 40 }),
    {
      scope: 'public',
      enabled: showcase.show_public_reviews,
      realtimeTables: ['reviews'],
    },
  );
  const serviceRatingSummaries = publicReviewsPayload?.byService ?? [];

  const categories = catalogData?.categories ?? OFFICIAL_CATEGORIES;
  const services = catalogData?.services ?? [];
  const [activeCategorySlug, setActiveCategorySlug] = useState<string>('todos');
  const [selectedService, setSelectedService] =
    useState<CatalogServiceItem | null>(null);
  const [selectedReviewServiceId, setSelectedReviewServiceId] =
    useState<string>('all');
  const [offersPaused, setOffersPaused] = useState(false);

  const handleFilterReviewsByService = useCallback((serviceId: string) => {
    setSelectedReviewServiceId(serviceId);
    if (typeof document !== 'undefined') {
      const target = document.getElementById('avaliacoes-das-clientes');
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  const effectiveCategorySlug = showcase.show_category_pills
    ? activeCategorySlug
    : 'todos';

  // Serviços ordenados com destaques sempre na frente (preservando ordem original dentro de cada grupo)
  const filteredServices = useMemo(() => {
    const filtered = filterServicesByCategory(services, effectiveCategorySlug);
    return [...filtered].sort((a, b) => {
      if (a.isFeatured === b.isFeatured) return 0;
      return a.isFeatured ? -1 : 1;
    });
  }, [services, effectiveCategorySlug]);

  // Ofertas em destaque no topo: serviços marcados como destaque primeiro (ou top 4 caso nenhum marcado)
  const featuredOffers = useMemo(() => {
    const source = catalogData?.featuredServices ?? services;
    const marked = source.filter((s) => s.isPublished && s.isFeatured);
    if (marked.length > 0) return marked;
    return services.filter((s) => s.isPublished).slice(0, 4);
  }, [catalogData?.featuredServices, services]);

  // Duplica itens da faixa de ofertas para deslizar continuamente sem corte (loop 0% -> -50%)
  const marqueeOfferItems = useMemo(() => {
    if (featuredOffers.length === 0) return [];
    const base =
      featuredOffers.length >= 4
        ? featuredOffers
        : [
            ...featuredOffers,
            ...featuredOffers,
            ...featuredOffers,
            ...featuredOffers,
          ].slice(0, Math.max(4, featuredOffers.length * 2));
    return [...base, ...base];
  }, [featuredOffers]);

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

  const ctaLabel = showcase.cta_button_label?.trim() || 'Agendar';

  return (
    <section
      data-testid="public-services-showcase"
      aria-label="Vitrine de Serviços"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Faixa opcional de comunicado do Admin */}
      {showcase.announcement_enabled && showcase.announcement_text.trim() && (
        <div
          data-testid="public-showcase-announcement"
          className="shrink-0 border-b border-mq-gold/40 bg-mq-gold/15 px-3 py-1.5 text-center text-[11px] font-semibold text-mq-gold sm:px-6 lg:px-8 xl:px-10"
        >
          <span className="inline-flex items-center justify-center gap-1.5">
            <Megaphone size={12} className="shrink-0" aria-hidden="true" />
            <span>{showcase.announcement_text}</span>
          </span>
        </div>
      )}

      {/* Barra limpa de categorias em largura total */}
      {showcase.show_category_pills && (
        <div className="shrink-0 border-b border-mq-border bg-mq-black/95 px-2.5 py-2 sm:px-6 lg:px-8 xl:px-10">
          <div className="flex w-full items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Filtrar serviços por categoria"
              className="mq-no-scrollbar flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:gap-2"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeCategorySlug === 'todos'}
                onClick={() => setActiveCategorySlug('todos')}
                className={`inline-flex h-8 shrink-0 items-center justify-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors duration-150 whitespace-nowrap sm:h-9 sm:px-3 sm:text-xs ${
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
                    className={`inline-flex h-8 shrink-0 items-center justify-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors duration-150 whitespace-nowrap sm:h-9 sm:px-3 sm:text-xs ${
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

            <p className="hidden shrink-0 font-mono text-xs text-mq-muted tabular-nums sm:block whitespace-nowrap">
              {filteredServices.length}{' '}
              {filteredServices.length === 1 ? 'serviço' : 'serviços'}
            </p>
          </div>
        </div>
      )}

      {/* Área principal em largura total no Desktop e grade equilibrada de 3 quadros no Mobile / 4 no Desktop */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-2.5 py-2.5 sm:px-6 sm:py-4 lg:px-8 lg:py-5 xl:px-10"
      >
        <div
          data-testid="public-showcase-container"
          className="w-full space-y-5 lg:space-y-6"
        >
          {/* Faixa enxuta de Horário de Atendimento dinâmico */}
          <div
            data-testid="public-operating-hours-card"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-gold/30 bg-mq-charcoal/90 px-3 py-2 sm:px-4"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-gold/10 text-mq-gold">
                <CalendarDays size={14} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-semibold tracking-wider text-mq-gold uppercase">
                  Horário de Atendimento
                </p>
                <p
                  data-testid="public-operating-hours-text"
                  className="truncate text-[11px] font-medium text-mq-white sm:text-xs"
                >
                  {publicHoursSummary}
                </p>
              </div>
            </div>
            <span className="hidden text-[11px] text-mq-muted sm:inline">
              Toque em qualquer serviço para ver fotos e agendar
            </span>
          </div>

          {/* Esteira de Ofertas / Destaques no topo: 3 quadros visíveis no Mobile, 4 no Desktop, fotos ciclando */}
          {effectiveCategorySlug === 'todos' && marqueeOfferItems.length > 0 && (
            <section
              data-testid="public-featured-offers-strip"
              aria-label="Serviços em destaque"
              className="w-full space-y-2 sm:space-y-3"
            >
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase sm:text-xs">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Em Destaque</span>
                </div>
                <span className="text-[11px] text-mq-muted">
                  Ofertas do estúdio
                </span>
              </div>

              <div
                className="mq-offers-marquee-viewport mq-no-scrollbar w-full overflow-x-auto overflow-y-hidden"
                onMouseEnter={() => setOffersPaused(true)}
                onMouseLeave={() => setOffersPaused(false)}
                onTouchStart={() => setOffersPaused(true)}
                onTouchEnd={() => setOffersPaused(false)}
              >
                <div
                  data-testid="public-featured-offers-track"
                  data-paused={offersPaused ? 'true' : 'false'}
                  className="mq-offers-marquee-track gap-2 sm:gap-3 lg:gap-5"
                >
                  {marqueeOfferItems.map((svc, idx) => {
                    const offerImages = getServiceImageUrls(svc);
                    return (
                      <button
                        key={`offer-${svc.id}-${idx}`}
                        type="button"
                        data-testid="featured-offer-card"
                        onClick={() => setSelectedService(svc)}
                        className="mq-offers-marquee-card group flex shrink-0 flex-col overflow-hidden rounded-xl border border-mq-gold/40 bg-mq-charcoal p-2 text-left transition-colors hover:border-mq-gold sm:p-3"
                      >
                        <AutoCycleCardImage
                          images={offerImages}
                          alt={svc.name}
                          aspectRatio="aspect-square"
                          staggerIndex={idx}
                          priority={idx < 4}
                        />
                        <p className="mt-2 line-clamp-2 min-h-[32px] text-xs leading-snug font-medium text-mq-white transition-colors group-hover:text-mq-gold sm:min-h-[40px] sm:text-sm">
                          {svc.name}
                        </p>
                        <div className="mt-1 flex min-h-[20px] items-center justify-between gap-1 sm:min-h-[24px]">
                          {showcase.show_prices ? (
                            <p className="font-mono text-xs font-bold text-mq-gold tabular-nums whitespace-nowrap sm:text-base">
                              {formatPriceBRL(svc.price)}
                            </p>
                          ) : (
                            <p className="truncate text-[11px] text-mq-muted sm:text-xs">
                              Consulte
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {/* Grade de Serviços: exatamente 3 quadros por linha no Mobile e 4 no Desktop, com fotos trocando */}
          <section
            aria-label="Catálogo completo de serviços"
            className="w-full space-y-2.5 sm:space-y-3"
          >
            <div className="flex items-center justify-between gap-2 px-0.5">
              <h2
                data-testid="services-section-heading"
                className="font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl"
              >
                {effectiveCategorySlug === 'todos'
                  ? 'Serviços'
                  : categories.find(
                      (c) => c.slug.toLowerCase() === effectiveCategorySlug,
                    )?.name ?? 'Serviços'}
              </h2>
              <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                {filteredServices.length}{' '}
                {filteredServices.length === 1 ? 'opção' : 'opções'}
              </span>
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
                {effectiveCategorySlug !== 'todos' &&
                  (countBySlug.todos ?? 0) > 0 && (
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
              <div
                data-testid="public-services-grid"
                className="grid w-full grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-4 lg:gap-5"
              >
                {filteredServices.map((service, index) => {
                  const serviceImages = getServiceImageUrls(service);
                  const ratingSummary = showcase.show_public_reviews
                    ? findServiceRatingSummary(serviceRatingSummaries, service)
                    : null;
                  return (
                    <article
                      key={service.id}
                      data-testid="service-card"
                      data-category={service.categorySlug}
                      className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-2 transition-all duration-150 hover:border-mq-gold/60 sm:p-3 sm:hover:-translate-y-0.5"
                    >
                      <button
                        type="button"
                        data-testid={`service-card-open-${service.id}`}
                        onClick={() => setSelectedService(service)}
                        aria-label={`Ver detalhes de ${service.name}`}
                        className="flex min-w-0 flex-1 flex-col text-left focus-visible:outline-none"
                      >
                        <AutoCycleCardImage
                          images={serviceImages}
                          alt={service.name}
                          aspectRatio="aspect-square"
                          staggerIndex={index}
                        />

                        <h3 className="mt-2 line-clamp-2 min-h-[32px] font-sans text-xs leading-snug font-medium text-mq-white transition-colors group-hover:text-mq-gold sm:min-h-[40px] sm:text-sm">
                          {service.name}
                        </h3>

                        <div className="mt-1 flex min-h-[20px] items-center justify-between gap-1.5 sm:min-h-[24px]">
                          {showcase.show_prices ? (
                            <p className="font-mono text-xs font-bold text-mq-gold tabular-nums whitespace-nowrap sm:text-base">
                              {formatPriceBRL(service.price)}
                            </p>
                          ) : (
                            <p className="truncate text-[11px] text-mq-muted sm:text-xs">
                              Consulte
                            </p>
                          )}

                          {ratingSummary && (
                            <span
                              role="button"
                              tabIndex={0}
                              data-testid={`service-rating-badge-${service.id}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleFilterReviewsByService(
                                  ratingSummary.serviceId,
                                );
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  handleFilterReviewsByService(
                                    ratingSummary.serviceId,
                                  );
                                }
                              }}
                              aria-label={`Ver avaliações de ${service.name}, nota média ${formatRatingBR(ratingSummary.averageRating)}`}
                              className="hidden items-center gap-0.5 rounded border border-mq-gold/30 bg-mq-black px-1.5 py-0.5 text-[10px] font-semibold text-mq-gold transition-colors hover:border-mq-gold sm:inline-flex"
                            >
                              <Star
                                size={10}
                                className="fill-mq-gold text-mq-gold"
                                aria-hidden="true"
                              />
                              <span className="font-mono tabular-nums">
                                {formatRatingBR(ratingSummary.averageRating)}
                              </span>
                            </span>
                          )}
                        </div>
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Galerias de Fotos padronizadas no tamanho EXATO dos quadros de Serviços */}
          {mediaCfg.show_portfolio_gallery && (
            <PortfolioGalleryFolders
              services={services}
              onBookService={onBookService}
              ctaLabel={ctaLabel}
            />
          )}

          {/* Avaliações das Clientes por Serviço (public_list_service_reviews_fast) */}
          {showcase.show_public_reviews && (
            <PublicServiceReviewsSection
              payload={publicReviewsPayload}
              isLoading={reviewsInitialLoading}
              selectedServiceId={selectedReviewServiceId}
              onSelectServiceId={setSelectedReviewServiceId}
            />
          )}
        </div>
      </div>

      <ServiceDetailModal
        service={selectedService}
        showcaseConfig={showcase}
        mediaConfig={mediaCfg}
        onClose={() => setSelectedService(null)}
        onBookService={onBookService}
      />
    </section>
  );
}
