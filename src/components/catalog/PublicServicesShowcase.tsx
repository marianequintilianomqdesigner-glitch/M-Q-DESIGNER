import { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, Expand } from 'lucide-react';
import { fetchPublicCatalog } from '../../services/catalogService';
import {
  filterServicesByCategory,
  formatDuration,
  formatPriceBRL,
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
  type ServiceCategoryItem,
} from '../../utils/catalog';
import { ServiceDetailModal } from './ServiceDetailModal';
import { ServiceMediaCarousel } from './ServiceMediaCarousel';

interface PublicServicesShowcaseProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
}

export function PublicServicesShowcase({
  onBookService,
}: PublicServicesShowcaseProps) {
  const [categories, setCategories] = useState<readonly ServiceCategoryItem[]>(
    OFFICIAL_CATEGORIES,
  );
  const [services, setServices] = useState<readonly CatalogServiceItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [activeCategorySlug, setActiveCategorySlug] = useState<string>('todos');
  const [selectedService, setSelectedService] =
    useState<CatalogServiceItem | null>(null);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      setLoading(true);
      try {
        const result = await fetchPublicCatalog();
        if (!active) return;
        setCategories(result.categories);
        setServices(result.services);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadCatalog();
    return () => {
      active = false;
    };
  }, []);

  // Filtragem instantânea em memória sem recarregar a página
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

  return (
    <section
      data-testid="public-services-showcase"
      aria-label="Vitrine de Serviços"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Filtro superior horizontal fixo por categorias em pílulas táteis dourado e chumbo */}
      <div className="shrink-0 border-b border-mq-border bg-mq-black/95 px-4 py-3 lg:px-6">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div
            role="tablist"
            aria-label="Filtrar serviços por categoria"
            className="flex items-center gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeCategorySlug === 'todos'}
              onClick={() => setActiveCategorySlug('todos')}
              className={`inline-flex min-h-[40px] items-center justify-center rounded-full border px-4 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                activeCategorySlug === 'todos'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-charcoal text-mq-white/85 hover:border-mq-gold/60 hover:text-mq-gold'
              }`}
            >
              Todos
            </button>

            {categories.map((cat) => {
              const slug = cat.slug.toLowerCase();
              const isSelected = activeCategorySlug === slug;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveCategorySlug(slug)}
                  className={`inline-flex min-h-[40px] items-center justify-center rounded-full border px-4 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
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

      {/* Grid responsivo com scroll interno isolado (preserva barra fixa e 100dvh global) */}
      <div
        data-testid="services-scroll-region"
        className="mq-scroll-isolated min-h-0 flex-1 px-4 py-4 lg:px-6 lg:py-5"
      >
        <div className="mx-auto w-full max-w-6xl">
          {loading ? (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((skeleton) => (
                <div
                  key={skeleton}
                  className="overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
                >
                  <div className="aspect-[4/3] w-full animate-pulse bg-[#232323]" />
                  <div className="space-y-3 p-4">
                    <div className="h-3 w-24 animate-pulse rounded bg-[#333]" />
                    <div className="h-5 w-3/4 animate-pulse rounded bg-[#333]" />
                    <div className="h-10 w-full animate-pulse rounded bg-[#333]" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredServices.length === 0 ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-10 text-center">
              <p className="font-display text-xl font-semibold text-mq-white">
                Nenhum serviço publicado nesta categoria
              </p>
              <p className="mt-2 max-w-sm text-sm text-mq-muted">
                Escolha outra categoria acima ou aguarde novas opções cadastradas
                pelo estúdio.
              </p>
              {activeCategorySlug !== 'todos' && (countBySlug.todos ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveCategorySlug('todos')}
                  className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-gold/60 px-5 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                >
                  Ver todos os serviços
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredServices.map((service) => (
                <article
                  key={service.id}
                  data-testid="service-card"
                  data-category={service.categorySlug}
                  className="flex flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal transition-transform duration-150 hover:-translate-y-0.5 hover:border-mq-gold/55"
                >
                  {/* Carrossel integrado no card */}
                  <div className="relative">
                    <ServiceMediaCarousel
                      media={service.media}
                      serviceName={service.name}
                      aspectClass="aspect-[4/3]"
                      onOpenDetail={() => setSelectedService(service)}
                    />
                    <button
                      type="button"
                      onClick={() => setSelectedService(service)}
                      aria-label={`Ver detalhes de ${service.name}`}
                      className="absolute top-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-full border border-mq-border bg-mq-black/75 text-mq-white/90 transition-colors duration-150 hover:border-mq-gold hover:text-mq-gold"
                    >
                      <Expand size={14} aria-hidden="true" />
                    </button>
                  </div>

                  {/* Corpo do card com hierarquia limpa e preços tabulares */}
                  <div className="flex flex-1 flex-col p-4">
                    <div className="flex items-center justify-between gap-2 text-xs text-mq-muted">
                      <span className="truncate font-medium text-mq-gold">
                        {service.categoryName}
                        {service.isFeatured ? ' · Destaque' : ''}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
                        <Clock size={12} aria-hidden="true" />
                        {formatDuration(service.durationMinutes)}
                      </span>
                    </div>

                    <h2 className="mt-1.5 line-clamp-1 font-display text-xl font-semibold text-mq-white">
                      <button
                        type="button"
                        onClick={() => setSelectedService(service)}
                        className="text-left transition-colors hover:text-mq-gold"
                      >
                        {service.name}
                      </button>
                    </h2>

                    <p className="mt-1.5 line-clamp-2 flex-1 text-xs leading-relaxed text-mq-muted">
                      {service.description}
                    </p>

                    <div className="mt-4 flex items-center justify-between gap-3 border-t border-mq-border pt-3.5">
                      <span className="font-mono text-lg font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                        {formatPriceBRL(service.price)}
                      </span>

                      <button
                        type="button"
                        onClick={() => onBookService(service)}
                        className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
                      >
                        <Calendar size={14} aria-hidden="true" />
                        <span>Agendar Atendimento</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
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
