import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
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
import {
  formatPriceBRL,
  isSafeMediaUrl,
  type CatalogServiceItem,
} from '../../utils/catalog';
import {
  CONVEYOR_DRAG_THRESHOLD_PX,
  formatServiceDurationShort,
  getNextMediaSlideIndex,
  isConveyorDragGesture,
  resolveConveyorLayoutMode,
  stepConveyorIndex,
  wrapConveyorScrollOffset,
} from '../../utils/showcaseConveyor';
import { SkeletonBlock } from '../ui/ScreenSkeleton';

interface ShowcaseServicesConveyorProps {
  readonly onBookService: (service: CatalogServiceItem) => void;
}

const CONVEYOR_SPEED_PX_PER_SEC = 34;
const MANUAL_STEP_RESUME_DELAY_MS = 1800;
const WHEEL_RESUME_DELAY_MS = 220;
const PHOTO_AUTOPLAY_INTERVAL_MS = 3200;

function ShowcaseConveyorSkeleton() {
  return (
    <section
      aria-label="Carregando serviços da vitrine"
      data-testid="showcase-conveyor-skeleton"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-2.5 sm:gap-2.5 sm:p-3.5 lg:p-4"
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="space-y-1">
          <SkeletonBlock className="h-4 w-44" />
          <SkeletonBlock className="h-3 w-52" />
        </div>
        <div className="flex items-center gap-1.5">
          <SkeletonBlock className="h-8 w-8 rounded-lg sm:h-9 sm:w-9" />
          <SkeletonBlock className="h-8 w-8 rounded-lg sm:h-9 sm:w-9" />
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className={`flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-black ${
              index >= 2 ? 'hidden lg:flex' : index === 1 ? 'hidden sm:flex' : 'flex'
            }`}
          >
            <SkeletonBlock className="min-h-0 flex-1 w-full rounded-none" />
            <div className="shrink-0 space-y-1.5 p-2 sm:space-y-2 sm:p-3">
              <SkeletonBlock className="h-4 w-3/4" />
              <SkeletonBlock className="h-4 w-24" />
              <SkeletonBlock className="h-9 w-full rounded-lg sm:h-10" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

interface ServiceConveyorCardProps {
  readonly service: CatalogServiceItem;
  readonly cardIndex: number;
  readonly isHighlighted: boolean;
  readonly isConveyorCard: boolean;
  readonly onHoverStart: () => void;
  readonly onHoverEnd: () => void;
  readonly onCardClick: () => void;
  readonly onBook: () => void;
}

function ServiceConveyorCard({
  service,
  cardIndex,
  isHighlighted,
  isConveyorCard,
  onHoverStart,
  onHoverEnd,
  onCardClick,
  onBook,
}: ServiceConveyorCardProps) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const [photoIndex, setPhotoIndex] = useState(0);

  const validImages = useMemo(
    () =>
      service.media.filter(
        (m) =>
          m.mediaType === 'image' &&
          isSafeMediaUrl(m.mediaUrl) &&
          !failedUrls[m.mediaUrl],
      ),
    [service.media, failedUrls],
  );

  const imageCount = validImages.length;
  const safePhotoIndex = imageCount > 0 ? photoIndex % imageCount : 0;

  // Transição automática contínua das fotos (igual à Vitrine), funcionando tanto
  // com a esteira em movimento quanto pausada, no Mobile e no Desktop.
  useEffect(() => {
    if (imageCount <= 1) return;

    let intervalId: number | null = null;
    const staggerMs = (cardIndex % 4) * 320;
    const startTimer = window.setTimeout(() => {
      intervalId = window.setInterval(() => {
        setPhotoIndex((prev) => getNextMediaSlideIndex(prev, imageCount));
      }, PHOTO_AUTOPLAY_INTERVAL_MS);
    }, staggerMs);

    return () => {
      window.clearTimeout(startTimer);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [imageCount, cardIndex]);

  return (
    <article
      data-testid={`showcase-conveyor-card-${service.id}`}
      data-highlighted={isHighlighted ? 'true' : 'false'}
      data-active-photo-index={imageCount > 0 ? safePhotoIndex : -1}
      data-photo-count={imageCount}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      onClick={onCardClick}
      className={`group relative flex h-full min-h-0 shrink-0 cursor-pointer select-none flex-col overflow-hidden rounded-xl border bg-mq-black transition-[transform,border-color,box-shadow] duration-200 ${
        isConveyorCard
          ? 'w-[244px] sm:w-[272px] lg:w-[292px] xl:w-[310px]'
          : 'w-full max-w-[340px]'
      } ${
        isHighlighted
          ? 'mq-gold-border-pulse -translate-y-0.5 border-mq-gold'
          : 'border-mq-border hover:border-mq-gold/65'
      }`}
    >
      {/* Galeria adaptável ocupando todo o espaço vertical restante do card */}
      <div className="relative min-h-0 w-full flex-1 overflow-hidden bg-gradient-to-br from-[#232018] via-[#191919] to-[#121212]">
        {imageCount > 0 ? (
          validImages.map((mediaItem, idx) => {
            const isCurrent = idx === safePhotoIndex;
            return (
              <img
                key={mediaItem.id}
                src={mediaItem.mediaUrl}
                alt={`${service.name} — foto ${idx + 1} de ${imageCount}`}
                referrerPolicy="no-referrer"
                draggable={false}
                loading={idx === 0 ? 'eager' : 'lazy'}
                decoding="async"
                onError={() =>
                  setFailedUrls((prev) => ({
                    ...prev,
                    [mediaItem.mediaUrl]: true,
                  }))
                }
                className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-[opacity,transform] duration-700 ease-out ${
                  isCurrent ? 'opacity-100' : 'opacity-0'
                } ${isHighlighted ? 'scale-[1.04]' : 'group-hover:scale-[1.03]'}`}
              />
            );
          })
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-mq-gold/75">
            <Sparkles size={24} aria-hidden="true" />
            <span className="max-w-[80%] truncate text-[10px] font-medium tracking-wider text-mq-muted uppercase">
              {service.categoryName || 'Nail Design'}
            </span>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-mq-black/90 via-mq-black/35 to-transparent" />

        <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-mq-black/80 px-2 py-0.5 text-[10px] font-medium text-mq-white backdrop-blur-xs">
            <Clock size={10} className="text-mq-gold" aria-hidden="true" />
            <span>{formatServiceDurationShort(service.durationMinutes)}</span>
          </span>

          {/* Indicadores sutis de transição de fotos (quando o serviço tem 2+ fotos) */}
          {imageCount > 1 && (
            <span
              aria-hidden="true"
              className="inline-flex items-center gap-1 rounded-full bg-mq-black/65 px-2 py-1 backdrop-blur-xs"
            >
              {validImages.map((img, idx) => (
                <span
                  key={img.id}
                  className={`h-1 rounded-full transition-all duration-300 ${
                    idx === safePhotoIndex
                      ? 'w-3.5 bg-mq-gold'
                      : 'w-1 bg-mq-white/45'
                  }`}
                />
              ))}
            </span>
          )}
        </div>
      </div>

      {/* Dados do serviço + CTA Agendar ancorado na base do card */}
      <div className="flex shrink-0 flex-col justify-between gap-1.5 p-2 sm:gap-2 sm:p-3">
        <div className="min-w-0">
          <h3 className="line-clamp-1 text-xs font-semibold text-mq-white sm:text-sm">
            {service.name}
          </h3>
          <p className="mt-0.5 font-mono text-[13px] font-bold text-mq-gold tabular-nums sm:text-[15px]">
            {formatPriceBRL(service.price)}
          </p>
        </div>

        <button
          type="button"
          data-testid={`showcase-conveyor-book-${service.id}`}
          data-conveyor-book-btn="true"
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            onBook();
          }}
          className={`inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all duration-200 whitespace-nowrap sm:min-h-[40px] ${
            isHighlighted
              ? 'bg-mq-gold text-mq-black shadow-[0_0_18px_rgba(212,175,55,0.45)]'
              : 'border border-mq-gold/50 bg-mq-charcoal text-mq-gold hover:bg-mq-gold hover:text-mq-black'
          }`}
        >
          <CalendarPlus size={14} aria-hidden="true" />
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
  const [lockedCardKey, setLockedCardKey] = useState<string | null>(null);
  const [manualPaused, setManualPaused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const wheelResumeTimerRef = useRef<number | null>(null);
  const scrollPosRef = useRef<number>(0);
  // 1 = fluxo padrão para a esquerda; -1 = fluxo invertido para a direita conforme gesto do usuário
  const flowDirectionRef = useRef<1 | -1>(1);
  const isDraggingRef = useRef<boolean>(false);
  const suppressNextClickRef = useRef<boolean>(false);
  const ignoreHoverUntilMoveRef = useRef<boolean>(false);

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

  // Clique ou toque fora da esteira (Mobile e Desktop) retoma movimento suave
  useEffect(() => {
    if (!lockedCardKey) return;
    const handleOutsidePointer = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setLockedCardKey(null);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
    };
  }, [lockedCardKey]);

  const layoutMode = resolveConveyorLayoutMode(services.length);
  const isPaused =
    isDragging ||
    Boolean(lockedCardKey) ||
    Boolean(hoveredKey) ||
    manualPaused;

  // Movimento contínuo bidirecional suave (requestAnimationFrame) para 3+ serviços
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
        const nextOffset = wrapConveyorScrollOffset(
          scrollPosRef.current +
            flowDirectionRef.current * CONVEYOR_SPEED_PX_PER_SEC * dtSeconds,
          halfWidth,
        );
        scrollPosRef.current = nextOffset;
        track.scrollLeft = nextOffset;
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
      if (wheelResumeTimerRef.current !== null) {
        window.clearTimeout(wheelResumeTimerRef.current);
      }
    };
  }, []);

  // Arraste / swipe horizontal fluido para Mobile (dedo) e Desktop (mouse)
  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (layoutMode !== 'conveyor') return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-conveyor-book-btn="true"]')) {
      return;
    }

    const track = trackRef.current;
    if (!track) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const startScrollLeft = track.scrollLeft;
    let lastX = startX;
    let dragged = false;
    let gestureAxis: 'undecided' | 'horizontal' | 'vertical' = 'undecided';

    const onWindowPointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      if (gestureAxis === 'undecided') {
        if (Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dy) >= 10) {
          gestureAxis = 'vertical';
          return;
        }
        if (isConveyorDragGesture(dx, CONVEYOR_DRAG_THRESHOLD_PX)) {
          gestureAxis = 'horizontal';
          dragged = true;
          isDraggingRef.current = true;
          setIsDragging(true);
          setLockedCardKey(null);
          setHoveredKey(null);
          setManualPaused(false);
          if (resumeTimerRef.current !== null) {
            window.clearTimeout(resumeTimerRef.current);
            resumeTimerRef.current = null;
          }
        }
      }

      if (gestureAxis !== 'horizontal') return;

      const stepDx = moveEvent.clientX - lastX;
      if (Math.abs(stepDx) >= 1) {
        // Arrastar para a esquerda (stepDx < 0) => esteira flui para a esquerda (+1)
        // Arrastar para a direita (stepDx > 0) => esteira flui para a direita (-1)
        flowDirectionRef.current = stepDx < 0 ? 1 : -1;
        lastX = moveEvent.clientX;
      }

      const halfWidth = track.scrollWidth / 2;
      if (halfWidth > 0) {
        const wrapped = wrapConveyorScrollOffset(startScrollLeft - dx, halfWidth);
        scrollPosRef.current = wrapped;
        track.scrollLeft = wrapped;
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
    };

    const onWindowPointerEnd = () => {
      cleanup();
      if (dragged) {
        suppressNextClickRef.current = true;
        ignoreHoverUntilMoveRef.current = true;
        isDraggingRef.current = false;
        setIsDragging(false);
        setHoveredKey(null);
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 90);
      }
    };

    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
    window.addEventListener('pointerup', onWindowPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerEnd, { passive: true });
  };

  // Suporte a gesto horizontal em trackpad / Shift+Scroll no Desktop (continua ao soltar)
  const handleTrackWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (layoutMode !== 'conveyor') return;
    const track = trackRef.current;
    if (!track) return;

    const horizontalDelta =
      Math.abs(event.deltaX) > Math.abs(event.deltaY)
        ? event.deltaX
        : event.shiftKey
          ? event.deltaY
          : 0;

    if (Math.abs(horizontalDelta) < 1) return;

    event.preventDefault();
    setLockedCardKey(null);
    setHoveredKey(null);
    setManualPaused(true);

    flowDirectionRef.current = horizontalDelta > 0 ? 1 : -1;

    const halfWidth = track.scrollWidth / 2;
    if (halfWidth > 0) {
      const wrapped = wrapConveyorScrollOffset(
        track.scrollLeft + horizontalDelta,
        halfWidth,
      );
      scrollPosRef.current = wrapped;
      track.scrollLeft = wrapped;
    }

    if (wheelResumeTimerRef.current !== null) {
      window.clearTimeout(wheelResumeTimerRef.current);
    }
    wheelResumeTimerRef.current = window.setTimeout(() => {
      setManualPaused(false);
    }, WHEEL_RESUME_DELAY_MS);
  };

  const handleManualStep = (direction: -1 | 1) => {
    if (services.length === 0) return;
    const nextIdx = stepConveyorIndex(activeIndex, direction, services.length);
    setActiveIndex(nextIdx);
    setLockedCardKey(null);
    setHoveredKey(null);
    setManualPaused(true);
    flowDirectionRef.current = direction;

    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
    }

    const track = trackRef.current;
    if (track && layoutMode === 'conveyor') {
      const cardStep = 290;
      const halfWidth = track.scrollWidth / 2;
      if (halfWidth > 0) {
        let baseLeft = track.scrollLeft;
        if (direction < 0 && baseLeft < cardStep) {
          baseLeft += halfWidth;
          track.scrollLeft = baseLeft;
        } else if (direction > 0 && baseLeft + cardStep >= halfWidth * 1.9) {
          baseLeft -= halfWidth;
          track.scrollLeft = Math.max(0, baseLeft);
        }
        const targetLeft = wrapConveyorScrollOffset(
          baseLeft + direction * cardStep,
          halfWidth,
        );
        scrollPosRef.current = targetLeft;
        track.scrollTo({ left: baseLeft + direction * cardStep, behavior: 'smooth' });
      }
    }

    resumeTimerRef.current = window.setTimeout(() => {
      if (trackRef.current) {
        const halfWidth = trackRef.current.scrollWidth / 2;
        const normalized = wrapConveyorScrollOffset(
          trackRef.current.scrollLeft,
          halfWidth,
        );
        scrollPosRef.current = normalized;
        trackRef.current.scrollLeft = normalized;
      }
      setManualPaused(false);
    }, MANUAL_STEP_RESUME_DELAY_MS);
  };

  const canHoverPointer = () => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  };

  const handleCardHoverStart = (key: string) => {
    if (isDraggingRef.current || !canHoverPointer()) return;
    if (ignoreHoverUntilMoveRef.current) return;
    setHoveredKey(key);
  };

  const handleCardHoverEnd = (key: string) => {
    ignoreHoverUntilMoveRef.current = false;
    setHoveredKey((prev) => (prev === key ? null : prev));
  };

  const handleCardClick = (key: string) => {
    if (suppressNextClickRef.current) return;
    setHoveredKey(null);
    setLockedCardKey((prev) => (prev === key ? null : key));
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
      data-paused={isPaused ? 'true' : 'false'}
      onPointerMove={(event) => {
        if (event.pointerType === 'mouse' && !isDraggingRef.current) {
          ignoreHoverUntilMoveRef.current = false;
        }
      }}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-2.5 sm:gap-2.5 sm:p-3.5 lg:p-4"
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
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
          <p className="mt-0.5 truncate text-[11px] leading-snug text-mq-muted">
            {layoutMode === 'conveyor'
              ? 'Arraste ou clique para pausar e agendar.'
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
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold sm:h-9 sm:w-9"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="conveyor-next-btn"
              onClick={() => handleManualStep(1)}
              aria-label="Avançar próximo serviço"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold sm:h-9 sm:w-9"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {layoutMode === 'static' ? (
        <div className="flex min-h-0 flex-1 flex-wrap items-stretch justify-center gap-3 py-1">
          {services.map((service, index) => {
            const key = service.id;
            const isHighlighted =
              lockedCardKey === key || hoveredKey === key;
            return (
              <ServiceConveyorCard
                key={key}
                service={service}
                cardIndex={index}
                isHighlighted={isHighlighted}
                isConveyorCard={false}
                onHoverStart={() => handleCardHoverStart(key)}
                onHoverEnd={() => handleCardHoverEnd(key)}
                onCardClick={() => handleCardClick(key)}
                onBook={() => onBookService(service)}
              />
            );
          })}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          <div
            ref={trackRef}
            data-testid="showcase-conveyor-track"
            onPointerDown={handleTrackPointerDown}
            onWheel={handleTrackWheel}
            className={`flex h-full min-h-0 w-full touch-pan-y select-none items-stretch gap-2.5 overflow-hidden px-1.5 py-1.5 sm:gap-3.5 sm:py-2 ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            {duplicatedServices.map((service, index) => {
              const key = `${service.id}-${index}`;
              const isHighlighted =
                lockedCardKey === key || (!lockedCardKey && hoveredKey === key);
              return (
                <ServiceConveyorCard
                  key={key}
                  service={service}
                  cardIndex={index}
                  isHighlighted={isHighlighted}
                  isConveyorCard={true}
                  onHoverStart={() => handleCardHoverStart(key)}
                  onHoverEnd={() => handleCardHoverEnd(key)}
                  onCardClick={() => handleCardClick(key)}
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
