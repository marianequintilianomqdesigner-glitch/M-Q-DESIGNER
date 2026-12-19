import { useMemo, useState } from 'react';
import {
  Calendar,
  Clock,
  Expand,
  Images,
  Megaphone,
  Sparkles,
  Star,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import { fetchPublicCatalog } from '../../services/catalogService';
import { fetchPublicShowcaseReviews } from '../../services/clientExperienceService';
import {
  filterServicesByCategory,
  formatDuration,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
} from '../../utils/catalog';
import { formatDateBR } from '../../utils/scheduling';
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
  const { config: experienceConfig } = useClientExperienceConfig();
  const showcase = experienceConfig.showcase_and_dashboard_config.showcase;
  const mediaCfg = experienceConfig.showcase_and_dashboard_config.media;

  const {
    data: catalogData,
    isInitialLoading,
    error,
    refetch,
  } = useSmartQuery('public:catalog', () => fetchPublicCatalog(), {
    scope: 'public',
    realtimeTables: ['services'],
  });

  const { data: publicReviewsPayload } = useSmartQuery(
    'public:reviews',
    () => fetchPublicShowcaseReviews(8),
    {
      scope: 'public',
      enabled: showcase.show_public_reviews,
      realtimeTables: ['reviews'],
    },
  );
  const publicReviews = publicReviewsPayload?.reviews ?? [];

  const categories = catalogData?.categories ?? OFFICIAL_CATEGORIES;
  const services = catalogData?.services ?? [];
  const [activeCategorySlug, setActiveCategorySlug] = useState<string>('todos');
  const [selectedService, setSelectedService] =
    useState<CatalogServiceItem | null>(null);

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

  const portfolioGallery = useMemo(() => {
    if (!mediaCfg.show_portfolio_gallery) return [];
    const items: Array<{
      readonly id: string;
      readonly mediaUrl: string;
      readonly service: CatalogServiceItem;
    }> = [];
    for (const svc of services) {
      for (const m of svc.media) {
        if (m.mediaType === 'image' && m.mediaUrl) {
          items.push({ id: `${svc.id}-${m.id}`, mediaUrl: m.mediaUrl, service: svc });
          if (items.length >= 6) return items;
        }
      }
    }
    return items;
  }, [mediaCfg.show_portfolio_gallery, services]);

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
          className="shrink-0 border-b border-mq-gold/40 bg-mq-gold/15 px-3 py-2 text-center text-xs font-semibold text-mq-gold lg:px-6"
        >
          <span className="inline-flex items-center justify-center gap-1.5">
            <Megaphone size={13} className="shrink-0" aria-hidden="true" />
            <span>{showcase.announcement_text}</span>
          </span>
        </div>
      )}

      {/* Filtro superior fixo sem rolagem horizontal (controlado por show_category_pills) */}
      {showcase.show_category_pills && (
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
      )}

      {/* Área central responsiva com scroll interno isolado (viewport 100dvh fixa) */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-3 py-3 lg:px-6 lg:py-4"
      >
        <div className="mx-auto w-full max-w-6xl space-y-5">
          {/* Cabeçalho Hero editável pelo Admin */}
          {(showcase.hero_title.trim() || showcase.hero_subtitle.trim()) && (
            <header
              data-testid="public-showcase-hero"
              className="rounded-xl border border-mq-gold/30 bg-gradient-to-r from-mq-charcoal via-mq-charcoal to-mq-gold/10 px-4 py-3.5 sm:px-5"
            >
              {showcase.hero_title.trim() && (
                <h1 className="font-display text-lg font-semibold text-mq-white sm:text-xl lg:text-2xl">
                  {showcase.hero_title}
                </h1>
              )}
              {showcase.hero_subtitle.trim() && (
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-mq-muted sm:text-sm">
                  {showcase.hero_subtitle}
                </p>
              )}
            </header>
          )}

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
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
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
              className="space-y-2.5"
            >
              {filteredServices.map((service) => (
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
              ))}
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
                  {showcase.show_media_carousel && (
                    <div className="relative">
                      <ServiceMediaCarousel
                        media={service.media}
                        serviceName={service.name}
                        aspectClass="aspect-[16/10]"
                        allowVideo={showcase.show_video_media}
                        maxItems={mediaCfg.max_photos_per_service_display}
                        autoplay={mediaCfg.allow_carousel_autoplay}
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

                    {showcase.show_service_description && (
                      <p className="mt-1 line-clamp-2 flex-1 text-xs leading-relaxed text-mq-muted">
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
              ))}
            </div>
          )}

          {/* Galeria de Portfólio controlada pelo Admin */}
          {mediaCfg.show_portfolio_gallery && portfolioGallery.length > 0 && (
            <section
              data-testid="public-showcase-portfolio"
              aria-label="Galeria de trabalhos do estúdio"
              className="space-y-2.5 border-t border-mq-border pt-4"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-mq-gold uppercase">
                <Images size={14} aria-hidden="true" />
                <span>Galeria de Trabalhos</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                {portfolioGallery.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedService(item.service)}
                    className="group relative aspect-square overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
                  >
                    <img
                      src={item.mediaUrl}
                      alt={item.service.name}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                    {mediaCfg.show_media_captions && (
                      <span className="absolute inset-x-0 bottom-0 truncate bg-mq-black/80 px-2 py-1 text-[10px] font-medium text-mq-white">
                        {item.service.name}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Avaliações Públicas Aprovadas pelo Admin (get_public_reviews) */}
          {showcase.show_public_reviews && publicReviews.length > 0 && (
            <section
              data-testid="public-showcase-reviews"
              aria-label="Avaliações das clientes"
              className="space-y-2.5 border-t border-mq-border pt-4 pb-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-mq-gold uppercase">
                  <Star size={14} className="fill-mq-gold" aria-hidden="true" />
                  <span>O que nossas clientes dizem</span>
                </div>
                <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                  {publicReviews.length}{' '}
                  {publicReviews.length === 1 ? 'avaliação' : 'avaliações'}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {publicReviews.map((review) => (
                  <article
                    key={review.id}
                    className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal p-3.5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-mq-white">
                          {review.clientName}
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-mq-gold">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star
                              key={i}
                              size={11}
                              className={
                                i < review.rating
                                  ? 'fill-mq-gold text-mq-gold'
                                  : 'text-mq-border'
                              }
                              aria-hidden="true"
                            />
                          ))}
                        </span>
                      </div>
                      {review.comment && (
                        <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-mq-muted">
                          “{review.comment}”
                        </p>
                      )}
                    </div>
                    <p className="mt-2.5 border-t border-mq-border/70 pt-2 text-[10px] text-mq-muted">
                      {review.serviceName}
                      {review.createdAt
                        ? ` · ${formatDateBR(review.createdAt.slice(0, 10))}`
                        : ''}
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
        showcaseConfig={showcase}
        mediaConfig={mediaCfg}
        onClose={() => setSelectedService(null)}
        onBookService={onBookService}
      />
    </section>
  );
}
