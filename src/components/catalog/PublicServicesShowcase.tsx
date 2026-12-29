import { useCallback, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  Clock,
  Expand,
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
import { ServiceMediaCarousel } from './ServiceMediaCarousel';

interface PublicServicesShowcaseProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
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

  const filteredServices = useMemo(
    () => filterServicesByCategory(services, effectiveCategorySlug),
    [services, effectiveCategorySlug],
  );

  const featuredServices = useMemo(() => {
    const source = catalogData?.featuredServices ?? services;
    return source.filter((s) => s.isPublished && s.isFeatured);
  }, [catalogData?.featuredServices, services]);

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

  const ctaLabel = showcase.cta_button_label?.trim() || 'Agendar Atendimento';
  const isCompactList = showcase.card_layout === 'compact_list';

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
          className="shrink-0 border-b border-mq-gold/40 bg-mq-gold/15 px-4 py-2 text-center text-xs font-semibold text-mq-gold sm:px-6 lg:px-8 xl:px-10"
        >
          <span className="inline-flex items-center justify-center gap-1.5">
            <Megaphone size={13} className="shrink-0" aria-hidden="true" />
            <span>{showcase.announcement_text}</span>
          </span>
        </div>
      )}

      {/* Filtro superior fixo em largura total no Desktop e responsivo no Mobile */}
      {showcase.show_category_pills && (
        <div className="shrink-0 border-b border-mq-border bg-mq-black/95 px-4 py-2.5 sm:px-6 lg:px-8 lg:py-3 xl:px-10">
          <div className="flex w-full items-center justify-between gap-3">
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
      )}

      {/* Área central responsiva em largura total no Desktop com scroll interno isolado */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-4 py-3.5 sm:px-6 lg:px-8 lg:py-5 xl:px-10"
      >
        <div
          data-testid="public-showcase-container"
          className="w-full space-y-5 lg:space-y-6"
        >
          {/* Cabeçalho Hero em largura total com card dinâmico de Dias e Horários de Atendimento */}
          <header
            data-testid="public-showcase-hero"
            className="flex flex-col gap-3 rounded-xl border border-mq-gold/30 bg-gradient-to-r from-mq-charcoal via-mq-charcoal to-mq-gold/10 px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center lg:justify-between lg:gap-6 lg:px-6 lg:py-4"
          >
            <div className="min-w-0 flex-1">
              {showcase.hero_title.trim() ? (
                <h1 className="font-display text-lg font-semibold text-mq-white sm:text-xl lg:text-2xl">
                  {showcase.hero_title}
                </h1>
              ) : (
                <h1 className="font-display text-lg font-semibold text-mq-white sm:text-xl lg:text-2xl">
                  Mariane Quintiliano · Nail Designer
                </h1>
              )}
              {showcase.hero_subtitle.trim() && (
                <p className="mt-1 max-w-3xl text-xs leading-relaxed text-mq-muted sm:text-sm">
                  {showcase.hero_subtitle}
                </p>
              )}
            </div>

            <div
              data-testid="public-operating-hours-card"
              className="flex shrink-0 items-center gap-2.5 rounded-xl border border-mq-gold/40 bg-mq-black/85 px-3.5 py-2.5"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/35 bg-mq-gold/10 text-mq-gold">
                <CalendarDays size={15} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-mq-gold">
                  Horário de Atendimento
                </p>
                <p
                  data-testid="public-operating-hours-text"
                  className="text-xs font-medium text-mq-white"
                >
                  {publicHoursSummary}
                </p>
              </div>
            </div>
          </header>

          {/* Seção de Serviços em Destaque quando ativada */}
          {showcase.show_featured_section &&
            effectiveCategorySlug === 'todos' &&
            featuredServices.length > 0 && (
              <section
                data-testid="public-showcase-featured"
                aria-label="Serviços em destaque"
                className="space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-mq-gold uppercase">
                  <Sparkles size={14} aria-hidden="true" />
                  <span>Destaques do Estúdio</span>
                </div>
                <div
                  className={`grid grid-cols-1 gap-3 ${
                    featuredServices.length === 1
                      ? ''
                      : featuredServices.length === 2
                        ? 'sm:grid-cols-2'
                        : featuredServices.length === 3
                          ? 'sm:grid-cols-2 lg:grid-cols-3'
                          : 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
                  }`}
                >
                  {featuredServices.map((svc) => (
                    <div
                      key={`featured-${svc.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl border border-mq-gold/40 bg-mq-charcoal px-3.5 py-2.5"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedService(svc)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-xs font-semibold text-mq-white hover:text-mq-gold">
                          {svc.name}
                        </p>
                        <p className="mt-0.5 text-[11px] text-mq-muted">
                          {svc.categoryName}
                          {showcase.show_prices
                            ? ` · ${formatPriceBRL(svc.price)}`
                            : ''}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => onBookService(svc)}
                        className="inline-flex h-8 shrink-0 items-center rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black hover:opacity-90"
                      >
                        Agendar
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

          {/* Lista / Grade Principal de Serviços */}
          {filteredServices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center">
              <p className="font-display text-lg font-semibold text-mq-white">
                Nenhum serviço publicado nesta categoria
              </p>
              <p className="mt-1.5 max-w-sm text-xs text-mq-muted">
                Escolha outra categoria acima ou aguarde novas opções cadastradas
                pelo estúdio.
              </p>
              {effectiveCategorySlug !== 'todos' && (countBySlug.todos ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveCategorySlug('todos')}
                  className="mt-4 inline-flex h-10 items-center justify-center rounded-lg border border-mq-gold/60 px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                >
                  Ver todos os serviços
                </button>
              )}
            </div>
          ) : isCompactList ? (
            <div
              data-testid="public-services-compact-list"
              className="grid grid-cols-1 gap-3 xl:grid-cols-2"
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
                    className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 transition-colors hover:border-mq-gold/55 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-mq-muted">
                        <span className="font-medium text-mq-gold">
                          {service.categoryName}
                          {service.isFeatured ? ' · Destaque' : ''}
                        </span>
                        {showcase.show_duration && (
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Clock size={11} aria-hidden="true" />
                            {formatDuration(service.durationMinutes)}
                          </span>
                        )}
                      </div>
                      <h2 className="mt-0.5 font-display text-base font-semibold text-mq-white">
                        <button
                          type="button"
                          onClick={() => setSelectedService(service)}
                          className="text-left hover:text-mq-gold"
                        >
                          {service.name}
                        </button>
                      </h2>
                      {ratingSummary && (
                        <button
                          type="button"
                          data-testid={`service-rating-badge-${service.id}`}
                          onClick={() =>
                            handleFilterReviewsByService(ratingSummary.serviceId)
                          }
                          aria-label={`Ver avaliações de ${service.name}, nota média ${formatRatingBR(ratingSummary.averageRating)}`}
                          className="mt-1 inline-flex items-center gap-1 rounded-md border border-mq-gold/30 bg-mq-black px-2 py-0.5 text-[11px] font-medium text-mq-gold transition-colors hover:border-mq-gold hover:bg-mq-gold/10"
                        >
                          <Star
                            size={11}
                            className="fill-mq-gold text-mq-gold"
                            aria-hidden="true"
                          />
                          <span className="font-mono font-semibold tabular-nums">
                            {formatRatingBR(ratingSummary.averageRating)}
                          </span>
                          <span className="text-mq-muted">
                            {formatReviewCountLabel(ratingSummary.reviewsCount)}
                          </span>
                        </button>
                      )}
                      {showcase.show_service_description && service.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-mq-muted">
                          {service.description}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                      {showcase.show_prices && (
                        <span className="font-mono text-base font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                          {formatPriceBRL(service.price)}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onBookService(service)}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                      >
                        <Calendar size={14} aria-hidden="true" />
                        <span>{ctaLabel}</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredServices.map((service) => {
                const ratingSummary = showcase.show_public_reviews
                  ? findServiceRatingSummary(serviceRatingSummaries, service)
                  : null;
                return (
                  <article
                    key={service.id}
                    data-testid="service-card"
                    data-category={service.categorySlug}
                    className="flex flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal transition-transform duration-150 hover:-translate-y-0.5 hover:border-mq-gold/55"
                  >
                    {showcase.show_media_carousel && (
                      <div className="relative">
                        <ServiceMediaCarousel
                          media={service.media}
                          serviceName={service.name}
                          aspectClass="aspect-[16/10]"
                          allowVideo={showcase.show_video_media}
                          maxItems={mediaCfg.max_photos_per_service_display}
                          autoplay
                          showCaptions={mediaCfg.show_media_captions}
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
                    )}

                    <div className="flex flex-1 flex-col p-3.5 lg:p-4">
                      <div className="flex items-center justify-between gap-2 text-xs text-mq-muted">
                        <span className="truncate font-medium text-mq-gold">
                          {service.categoryName}
                          {service.isFeatured ? ' · Destaque' : ''}
                        </span>
                        {showcase.show_duration && (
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

                      {ratingSummary && (
                        <div className="mt-1.5">
                          <button
                            type="button"
                            data-testid={`service-rating-badge-${service.id}`}
                            onClick={() =>
                              handleFilterReviewsByService(
                                ratingSummary.serviceId,
                              )
                            }
                            aria-label={`Ver avaliações de ${service.name}, nota média ${formatRatingBR(ratingSummary.averageRating)}`}
                            className="inline-flex items-center gap-1 rounded-md border border-mq-gold/30 bg-mq-black px-2 py-0.5 text-[11px] font-medium text-mq-gold transition-colors hover:border-mq-gold hover:bg-mq-gold/10"
                          >
                            <Star
                              size={11}
                              className="fill-mq-gold text-mq-gold"
                              aria-hidden="true"
                            />
                            <span className="font-mono font-semibold tabular-nums">
                              {formatRatingBR(ratingSummary.averageRating)}
                            </span>
                            <span className="text-mq-muted">
                              {formatReviewCountLabel(
                                ratingSummary.reviewsCount,
                              )}
                            </span>
                          </button>
                        </div>
                      )}

                      {showcase.show_service_description && (
                        <p className="mt-1.5 line-clamp-2 flex-1 text-xs leading-relaxed text-mq-muted">
                          {service.description}
                        </p>
                      )}

                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-mq-border pt-3">
                        {showcase.show_prices ? (
                          <span className="font-mono text-base font-semibold text-mq-gold tabular-nums whitespace-nowrap lg:text-lg">
                            {formatPriceBRL(service.price)}
                          </span>
                        ) : (
                          <span className="text-xs text-mq-muted">
                            Consulte no agendamento
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => onBookService(service)}
                          className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
                        >
                          <Calendar size={14} aria-hidden="true" />
                          <span>{ctaLabel}</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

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
