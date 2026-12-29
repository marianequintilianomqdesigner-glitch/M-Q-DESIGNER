import { useCallback, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  Clock,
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
  formatDuration,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
} from '../../utils/catalog';
import {
  findServiceRatingSummary,
  formatRatingBR,
  formatReviewCountLabel,
} from '../../utils/publicServiceReviews';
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

function getServiceCoverImage(service: CatalogServiceItem): string | null {
  const imageItem = service.media.find(
    (item) => item.mediaType === 'image' && Boolean(item.mediaUrl),
  );
  return imageItem?.mediaUrl ?? null;
}

function ServiceCoverThumb({
  service,
  priority = false,
}: {
  readonly service: CatalogServiceItem;
  readonly priority?: boolean;
}) {
  const coverUrl = getServiceCoverImage(service);
  if (coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={service.name}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#232323] via-[#1C1C1C] to-[#2B2412]">
      <span className="font-display text-sm font-semibold tracking-wider text-mq-gold/80 sm:text-xl">
        MQ
      </span>
    </div>
  );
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

      {/* Área principal limpa em largura total no Desktop e 4 quadros compactos estilo iFood no Mobile */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-2.5 py-2.5 sm:px-6 sm:py-4 lg:px-8 lg:py-5 xl:px-10"
      >
        <div
          data-testid="public-showcase-container"
          className="w-full space-y-4 lg:space-y-6"
        >
          {/* Faixa enxuta de Horário de Atendimento dinâmico (sem blocos excessivos) */}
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

          {/* FRENTE 3: Serviços em Destaque PRIMEIRO NA FRENTE puxando continuamente igual oferta de lojas */}
          {effectiveCategorySlug === 'todos' && marqueeOfferItems.length > 0 && (
            <section
              data-testid="public-featured-offers-strip"
              aria-label="Serviços em destaque"
              className="w-full space-y-1.5 sm:space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase sm:text-xs">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Em Destaque</span>
                </div>
                <span className="text-[10px] text-mq-muted sm:text-[11px]">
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
                  className="mq-offers-marquee-track gap-1.5 sm:gap-3 lg:gap-4"
                >
                  {marqueeOfferItems.map((svc, idx) => (
                    <button
                      key={`offer-${svc.id}-${idx}`}
                      type="button"
                      data-testid="featured-offer-card"
                      onClick={() => setSelectedService(svc)}
                      className="group flex w-[calc((100vw-38px)/4)] min-w-[78px] max-w-[104px] shrink-0 flex-col overflow-hidden rounded-xl border border-mq-gold/40 bg-mq-charcoal p-1.5 text-left transition-colors hover:border-mq-gold sm:w-[162px] sm:max-w-[162px] sm:p-2.5 lg:w-[196px] lg:max-w-[196px]"
                    >
                      <div className="aspect-square w-full overflow-hidden rounded-lg bg-mq-black">
                        <ServiceCoverThumb service={svc} priority={idx < 4} />
                      </div>
                      <p className="mt-1.5 line-clamp-2 min-h-[24px] text-[10px] leading-[1.2] font-medium text-mq-white group-hover:text-mq-gold sm:mt-2 sm:min-h-[34px] sm:text-xs sm:font-semibold">
                        {svc.name}
                      </p>
                      {showcase.show_prices && (
                        <p className="mt-1 font-mono text-[11px] font-bold text-mq-gold tabular-nums whitespace-nowrap sm:text-sm">
                          {formatPriceBRL(svc.price)}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* FRENTE 4: Catálogo em Grade Compacta Estilo iFood (4 quadros lado a lado no Mobile e 4 no Desktop) */}
          <section
            aria-label="Catálogo completo de serviços"
            className="w-full space-y-2 sm:space-y-3"
          >
            <div className="flex items-center justify-between px-0.5">
              <h2 className="font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
                {effectiveCategorySlug === 'todos'
                  ? 'Serviços'
                  : categories.find(
                      (c) => c.slug.toLowerCase() === effectiveCategorySlug,
                    )?.name ?? 'Serviços'}
              </h2>
              <span className="font-mono text-[10px] text-mq-muted tabular-nums sm:hidden">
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
                className="grid w-full grid-cols-4 gap-1.5 sm:gap-3 lg:gap-4 xl:grid-cols-4 xl:gap-5"
              >
                {filteredServices.map((service) => {
                  const ratingSummary = showcase.show_public_reviews
                    ? findServiceRatingSummary(serviceRatingSummaries, service)
                    : null;
                  return (
                    <article
                      key={service.id}
                      data-testid="service-card"
                      data-category={service.categorySlug}
                      className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal transition-all duration-150 hover:border-mq-gold/60 sm:hover:-translate-y-0.5"
                    >
                      {/* Área clicável principal (no Mobile abre o modal completo com fotos, detalhes e Agendar) */}
                      <button
                        type="button"
                        data-testid={`service-card-open-${service.id}`}
                        onClick={() => setSelectedService(service)}
                        aria-label={`Ver detalhes de ${service.name}`}
                        className="flex min-w-0 flex-1 flex-col p-1.5 text-left sm:p-2.5 lg:p-3"
                      >
                        <div className="aspect-square w-full overflow-hidden rounded-lg bg-mq-black sm:aspect-[4/3]">
                          <ServiceCoverThumb service={service} />
                        </div>

                        {/* Meta compacta apenas em telas maiores (limpo no mobile) */}
                        <div className="mt-2 hidden items-center justify-between gap-1.5 text-[11px] text-mq-muted sm:flex">
                          <span className="truncate font-medium text-mq-gold">
                            {service.categoryName}
                          </span>
                          {showcase.show_duration && (
                            <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
                              <Clock size={11} aria-hidden="true" />
                              {formatDuration(service.durationMinutes)}
                            </span>
                          )}
                        </div>

                        <h3 className="mt-1.5 line-clamp-2 min-h-[24px] text-[10px] leading-[1.2] font-medium text-mq-white transition-colors group-hover:text-mq-gold sm:mt-1 sm:min-h-[38px] sm:font-display sm:text-base sm:leading-snug sm:font-semibold lg:text-lg">
                          {service.name}
                        </h3>

                        {showcase.show_prices ? (
                          <p className="mt-1 font-mono text-[11px] font-bold text-mq-gold tabular-nums whitespace-nowrap sm:mt-1.5 sm:text-base">
                            {formatPriceBRL(service.price)}
                          </p>
                        ) : (
                          <p className="mt-1 truncate text-[10px] text-mq-muted sm:text-xs">
                            Consulte
                          </p>
                        )}
                      </button>

                      {/* Rodapé discreto apenas para telas sm/Desktop (Mobile mantém mini-card limpo estilo iFood) */}
                      <div className="hidden items-center justify-between gap-2 border-t border-mq-border/80 px-2.5 py-2 sm:flex lg:px-3 lg:py-2.5">
                        {ratingSummary ? (
                          <button
                            type="button"
                            data-testid={`service-rating-badge-${service.id}`}
                            onClick={() =>
                              handleFilterReviewsByService(
                                ratingSummary.serviceId,
                              )
                            }
                            aria-label={`Ver avaliações de ${service.name}, nota média ${formatRatingBR(ratingSummary.averageRating)}`}
                            className="inline-flex items-center gap-1 rounded-md border border-mq-gold/30 bg-mq-black px-1.5 py-0.5 text-[10px] font-medium text-mq-gold transition-colors hover:border-mq-gold hover:bg-mq-gold/10 lg:px-2 lg:text-[11px]"
                          >
                            <Star
                              size={10}
                              className="fill-mq-gold text-mq-gold"
                              aria-hidden="true"
                            />
                            <span className="font-mono font-semibold tabular-nums">
                              {formatRatingBR(ratingSummary.averageRating)}
                            </span>
                            <span className="hidden text-mq-muted xl:inline">
                              {formatReviewCountLabel(
                                ratingSummary.reviewsCount,
                              )}
                            </span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-mq-muted">
                            {showcase.show_duration
                              ? formatDuration(service.durationMinutes)
                              : 'Detalhes'}
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => onBookService(service)}
                          className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap lg:h-9 lg:px-3 lg:text-xs"
                        >
                          <Calendar size={13} aria-hidden="true" />
                          <span>{ctaLabel}</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Galeria de Trabalhos organizada em pastas por serviço */}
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
