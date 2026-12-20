import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Sparkles,
} from 'lucide-react';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import {
  fetchShowcaseServicesFast,
  SHOWCASE_SERVICES_CACHE_KEY,
} from '../../services/catalogService';
import {
  getSmartCacheEntry,
  subscribeSmartCache,
} from '../../store/smartDataCache';
import { formatPriceBRL, type CatalogServiceItem } from '../../utils/catalog';
import {
  formatServiceDurationShort,
  resolveConveyorLayoutMode,
  stepConveyorIndex,
} from '../../utils/showcaseConveyor';
import { SkeletonBlock } from '../ui/ScreenSkeleton';

interface ShowcaseServicesConveyorProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
}

const CONVEYOR_SPEED_PX_PER_SEC = 34;
const MANUAL_STEP_RESUME_DELAY_MS = 2200;

function ShowcaseConveyorSkeleton() {
  return (
    <section
      aria-label="Carregando serviços da vitrine"
      data-testid="showcase-conveyor-skeleton"
      className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3 sm:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-1">
          <SkeletonBlock className="h-4 w-44" />
          <SkeletonBlock className="h-3 w-56" />
        </div>
        <div className="flex items-center gap-1.5">
          <SkeletonBlock className="h-8 w-8 rounded-lg" />
          <SkeletonBlock className="h-8 w-8 rounded-lg" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className={`flex flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-black ${
              index >= 2 ? 'hidden lg:flex' : index === 1 ? 'hidden sm:flex' : 'flex'
            }`}
          >
            <SkeletonBlock className="h-32 w-full rounded-none" />
            <div className="space-y-2 p-3">
              <SkeletonBlock className="h-4 w-3/4" />
              <div className="flex items-center justify-between">
                <SkeletonBlock className="h-3 w-14" />
                <SkeletonBlock className="h-4 w-20" />
              </div>
              <SkeletonBlock className="h-8 w-full rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

interface ServiceConveyorCardProps {
  readonly service: CatalogServiceItem;
  readonly isHighlighted: boolean;
  readonly isConveyorCard: boolean;
  readonly onHoverStart: () => void;
  readonly onHoverEnd: () => void;
  readonly onSelectMobile: () => void;
  readonly onBook: () => void;
}

function ServiceConveyorCard({
  service,
  isHighlighted,
  isConveyorCard,
  onHoverStart,
  onHoverEnd,
  onSelectMobile,
  onBook,
}: ServiceConveyorCardProps) {
  const [imageError, setImageError] = useState(false);

  const primaryImage = useMemo(() => {
    const img = service.media.find((m) => m.mediaType === 'image');
    return img?.mediaUrl ?? null;
  }, [service.media]);

  return (
    <article
      data-testid={`showcase-conveyor-card-${service.id}`}
      data-highlighted={isHighlighted ? 'true' : 'false'}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      onClick={onSelectMobile}
      className={`group relative flex shrink-0 cursor-pointer flex-col overflow-hidden rounded-xl border bg-mq-black transition-all duration-300 ${
        isConveyorCard
          ? 'w-[228px] sm:w-[244px] lg:w-[254px]'
          : 'w-full max-w-[280px]'
      } ${
        isHighlighted
          ? '-translate-y-1 border-mq-gold ring-2 ring-mq-gold/75 shadow-[0_0_24px_rgba(212,175,55,0.28)]'
          : 'border-mq-border hover:border-mq-gold/60'
      }`}
    >
      {/* Pulso suave dourado quando focado/selecionado */}
      {isHighlighted && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-xl ring-2 ring-mq-gold/55 animate-pulse"
        />
      )}

      {/* Foto do serviço com fallback refinado */}
      <div className="relative h-32 w-full shrink-0 overflow-hidden bg-gradient-to-br from-[#232018] via-[#191919] to-[#121212] sm:h-36">
        {primaryImage && !imageError ? (
          <img
            src={primaryImage}
            alt={service.name}
            loading="lazy"
            decoding="async"
            onError={() => setImageError(true)}
            className={`h-full w-full object-cover transition-transform duration-500 ${
              isHighlighted ? 'scale-105' : 'group-hover:scale-105'
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-mq-gold/75">
            <Sparkles size={22} aria-hidden="true" />
            <span className="max-w-[80%] truncate text-[10px] font-medium tracking-wider text-mq-muted uppercase">
              {service.categoryName || 'Nail Design'}
            </span>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-mq-black/90 via-mq-black/35 to-transparent" />

        <span className="absolute bottom-2 left-2.5 inline-flex items-center gap-1 rounded-md border border-white/10 bg-mq-black/80 px-2 py-0.5 text-[10px] font-medium text-mq-white backdrop-blur-xs">
          <Clock size={10} className="text-mq-gold" aria-hidden="true" />
          <span>{formatServiceDurationShort(service.durationMinutes)}</span>
        </span>
      </div>

      {/* Dados do serviço + CTA Agendar */}
      <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
        <div className="min-w-0">
          <h3 className="line-clamp-1 text-xs font-semibold text-mq-white sm:text-[13px]">
            {service.name}
          </h3>
          <p className="mt-1 font-mono text-sm font-bold text-mq-gold tabular-nums">
            {formatPriceBRL(service.price)}
          </p>
        </div>

        <button
          type="button"
          data-testid={`showcase-conveyor-book-${service.id}`}
          onClick={(event) => {
            event.stopPropagation();
            onBook();
          }}
          className={`inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all duration-200 whitespace-nowrap ${
            isHighlighted
              ? 'bg-mq-gold text-mq-black shadow-[0_0_16px_rgba(212,175,55,0.4)]'
              : 'border border-mq-gold/50 bg-mq-charcoal text-mq-gold hover:bg-mq-gold hover:text-mq-black'
          }`}
        >
          <CalendarPlus size={13} aria-hidden="true" />
          <span>Agendar</span>
        </button>
      </div>
    </article>
  );
}

export function ShowcaseServicesConveyor({
  onBookService,
}: ShowcaseServicesConveyorProps) {
  const initialCached = getSmartCacheEntry<CatalogServiceItem[]>(
    SHOWCASE_SERVICES_CACHE_KEY,
  );
  const [services, setServices] = useState<CatalogServiceItem[]>(
    () => initialCached?.data ?? [],
  );
  const [initialLoading, setInitialLoading] = useState<boolean>(!initialCached);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [selectedMobileKey, setSelectedMobileKey] = useState<string | null>(
    null,
  );
  const [manualPaused, setManualPaused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const scrollPosRef = useRef<number>(0);

  const loadServices = useCallback(async (forceRefresh = false) => {
    try {
      const list = await fetchShowcaseServicesFast({ forceRefresh });
      setServices(list);
    } catch {
      // mantém dados em cache caso ocorra falha transitória
    } finally {
      setInitialLoading(false);
    }
  }, []);

  // Carregamento inicial + SWR
  useEffect(() => {
    void loadServices(false);
  }, [loadServices]);

  // Assinatura de cache + Realtime + revalidação silenciosa ao retornar para a aba
  useEffect(() => {
    const unsubscribeCache = subscribeSmartCache(
      SHOWCASE_SERVICES_CACHE_KEY,
      (event) => {
        if (event.type === 'updated') {
          const entry = getSmartCacheEntry<CatalogServiceItem[]>(
            SHOWCASE_SERVICES_CACHE_KEY,
          );
          if (entry) {
            setServices(entry.data);
          }
        } else if (event.type === 'invalidated' || event.type === 'cleared') {
          void loadServices(true);
        }
      },
    );

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k === 'showcase_services' ||
            k === 'services' ||
            k.startsWith('public:catalog') ||
            k.startsWith('catalog:'),
        )
      ) {
        void loadServices(true);
      }
    };

    const onVisibilityOrFocus = () => {
      if (
        typeof document === 'undefined' ||
        document.visibilityState === 'visible'
      ) {
        void loadServices(true);
      }
    };

    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    return () => {
      unsubscribeCache();
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [loadServices]);

  // Toque fora da esteira no Mobile retoma movimento suave
  useEffect(() => {
    if (!selectedMobileKey) return;
    const handleOutsidePointer = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setSelectedMobileKey(null);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
    };
  }, [selectedMobileKey]);

  const layoutMode = resolveConveyorLayoutMode(services.length);
  const isPaused =
    Boolean(hoveredKey) || Boolean(selectedMobileKey) || manualPaused;

  // Movimento contínuo suave (requestAnimationFrame) para 3+ serviços
  useEffect(() => {
    if (layoutMode !== 'conveyor' || isPaused) return;
    const track = trackRef.current;
    if (!track) return;

    let frameId = 0;
    let lastTimestamp = performance.now();
    scrollPosRef.current = track.scrollLeft;

    const tick = (now: number) => {
      const dtSeconds = Math.min(0.1, (now - lastTimestamp) / 1000);
      lastTimestamp = now;

      const halfWidth = track.scrollWidth / 2;
      if (halfWidth > 0) {
        scrollPosRef.current += CONVEYOR_SPEED_PX_PER_SEC * dtSeconds;
        if (scrollPosRef.current >= halfWidth) {
          scrollPosRef.current -= halfWidth;
        }
        track.scrollLeft = scrollPosRef.current;
      }

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [layoutMode, isPaused, services.length]);

  useEffect(() => {
    return () => {
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current);
      }
    };
  }, []);

  const handleManualStep = (direction: -1 | 1) => {
    if (services.length === 0) return;
    const nextIdx = stepConveyorIndex(activeIndex, direction, services.length);
    setActiveIndex(nextIdx);
    setSelectedMobileKey(null);
    setManualPaused(true);

    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }

    const track = trackRef.current;
    if (track && layoutMode === 'conveyor') {
      const cardStep = 264;
      const halfWidth = track.scrollWidth / 2;
      let targetLeft = track.scrollLeft + direction * cardStep;
      if (halfWidth > 0) {
        if (targetLeft < 0) {
          targetLeft += halfWidth;
          track.scrollLeft = targetLeft + cardStep;
        } else if (targetLeft >= halfWidth) {
          targetLeft -= halfWidth;
          track.scrollLeft = Math.max(0, targetLeft - cardStep);
        }
      }
      scrollPosRef.current = targetLeft;
      track.scrollTo({ left: targetLeft, behavior: 'smooth' });
    }

    resumeTimerRef.current = window.setTimeout(() => {
      setManualPaused(false);
    }, MANUAL_STEP_RESUME_DELAY_MS);
  };

  if (initialLoading) {
    return <ShowcaseConveyorSkeleton />;
  }

  if (layoutMode === 'hidden') {
    return null;
  }

  const duplicatedServices =
    layoutMode === 'conveyor' ? [...services, ...services] : services;

  return (
    <section
      ref={containerRef}
      aria-label="Serviços da Vitrine"
      data-testid="showcase-services-conveyor"
      data-layout-mode={layoutMode}
      className="flex shrink-0 flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3 sm:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles
              size={14}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <h2 className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
              Serviços da Vitrine
            </h2>
          </div>
          <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
            {layoutMode === 'conveyor'
              ? 'Toque ou passe o mouse para pausar e agendar.'
              : 'Escolha um procedimento para agendar seu próximo horário.'}
          </p>
        </div>

        {/* Botões manuais Voltar e Avançar (Mobile e Desktop) */}
        {layoutMode === 'conveyor' && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="conveyor-prev-btn"
              onClick={() => handleManualStep(-1)}
              aria-label="Voltar serviço anterior"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="conveyor-next-btn"
              onClick={() => handleManualStep(1)}
              aria-label="Avançar próximo serviço"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {layoutMode === 'static' ? (
        <div className="flex flex-wrap items-stretch justify-center gap-3">
          {services.map((service) => {
            const key = service.id;
            const isHighlighted =
              hoveredKey === key || selectedMobileKey === key;
            return (
              <ServiceConveyorCard
                key={key}
                service={service}
                isHighlighted={isHighlighted}
                isConveyorCard={false}
                onHoverStart={() => setHoveredKey(key)}
                onHoverEnd={() =>
                  setHoveredKey((prev) => (prev === key ? null : prev))
                }
                onSelectMobile={() =>
                  setSelectedMobileKey((prev) => (prev === key ? null : key))
                }
                onBook={() => onBookService(service)}
              />
            );
          })}
        </div>
      ) : (
        <div className="relative">
          <div
            ref={trackRef}
            data-testid="showcase-conveyor-track"
            onScroll={() => {
              if (trackRef.current && isPaused) {
                scrollPosRef.current = trackRef.current.scrollLeft;
              }
            }}
            className="flex touch-pan-y gap-3 overflow-x-auto px-1 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {duplicatedServices.map((service, index) => {
              const key = `${service.id}-${index}`;
              const isHighlighted =
                hoveredKey === key || selectedMobileKey === key;
              return (
                <ServiceConveyorCard
                  key={key}
                  service={service}
                  isHighlighted={isHighlighted}
                  isConveyorCard={true}
                  onHoverStart={() => setHoveredKey(key)}
                  onHoverEnd={() =>
                    setHoveredKey((prev) => (prev === key ? null : prev))
                  }
                  onSelectMobile={() =>
                    setSelectedMobileKey((prev) => (prev === key ? null : key))
                  }
                  onBook={() => onBookService(service)}
                />
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
