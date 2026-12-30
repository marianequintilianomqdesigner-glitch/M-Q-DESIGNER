import { useEffect, useMemo, useRef, useState } from 'react';

export interface AutoCycleCardImageProps {
  readonly images: readonly string[];
  readonly alt: string;
  readonly aspectRatio?: string;
  readonly staggerIndex?: number;
  readonly intervalMs?: number;
  readonly priority?: boolean;
  readonly fallbackLabel?: string;
  readonly onImageError?: (url: string) => void;
}

const MAX_INDICATOR_DOTS = 5;

/**
 * Componente reutilizável de imagem com troca automática (cross-fade suave)
 * usado na Esteira de Ofertas, nos Quadros de Serviços e nas Pastas de Galerias.
 * - Com 2+ fotos: alterna automaticamente a cada ~3,5s com defasagem (`staggerIndex`),
 *   indicadores discretos na base e pausa automática fora da tela (`IntersectionObserver`).
 * - Com 1 foto: exibe imagem fixa nítida sem piscar.
 * - Sem foto válida: exibe monograma MQ em acabamento dark/dourado.
 */
export function AutoCycleCardImage({
  images,
  alt,
  aspectRatio = 'aspect-square',
  staggerIndex = 0,
  intervalMs = 3500,
  priority = false,
  fallbackLabel = 'MQ',
  onImageError,
}: AutoCycleCardImageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [failedUrls, setFailedUrls] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [isVisible, setIsVisible] = useState(true);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  const validImages = useMemo(() => {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of images) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed) || failedUrls[trimmed]) continue;
      seen.add(trimmed);
      unique.push(trimmed);
    }
    return unique;
  }, [images, failedUrls]);

  // Mantém o índice dentro do intervalo quando a lista de fotos muda
  useEffect(() => {
    if (activeIndex >= validImages.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, validImages.length]);

  // Respeita `prefers-reduced-motion`
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  // Pausa o ciclo quando o card sai da área visível (economia de bateria/CPU)
  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsVisible(entry.isIntersecting);
        }
      },
      { threshold: 0.08 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Alternância automática defasada entre as fotos quando há 2+ imagens
  useEffect(() => {
    if (validImages.length < 2 || !isVisible || prefersReducedMotion) {
      return;
    }
    const safeInterval = Math.max(2000, intervalMs);
    const staggerOffsetMs = (Math.abs(staggerIndex) % 6) * 450;
    let intervalId: number | null = null;

    const startTimerId = window.setTimeout(() => {
      setActiveIndex((prev) => (prev + 1) % validImages.length);
      intervalId = window.setInterval(() => {
        setActiveIndex((prev) => (prev + 1) % validImages.length);
      }, safeInterval);
    }, safeInterval + staggerOffsetMs);

    return () => {
      window.clearTimeout(startTimerId);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, [validImages.length, isVisible, prefersReducedMotion, intervalMs, staggerIndex]);

  const handleError = (url: string) => {
    setFailedUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
    onImageError?.(url);
  };

  if (validImages.length === 0) {
    return (
      <div
        ref={containerRef}
        data-testid="auto-cycle-card-image"
        data-image-count="0"
        data-active-index="0"
        className={`relative ${aspectRatio} w-full overflow-hidden rounded-lg bg-gradient-to-br from-[#232323] via-[#1C1C1C] to-[#2B2412] flex items-center justify-center`}
      >
        <span className="font-display text-sm font-semibold tracking-wider text-mq-gold/80 sm:text-xl">
          {fallbackLabel}
        </span>
      </div>
    );
  }

  if (validImages.length === 1) {
    const singleUrl = validImages[0]!;
    return (
      <div
        ref={containerRef}
        data-testid="auto-cycle-card-image"
        data-image-count="1"
        data-active-index="0"
        className={`relative ${aspectRatio} w-full overflow-hidden rounded-lg bg-mq-black`}
      >
        <img
          src={singleUrl}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => handleError(singleUrl)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  const safeActiveIndex = activeIndex % validImages.length;
  const dotCount = Math.min(validImages.length, MAX_INDICATOR_DOTS);
  const activeDotIndex = safeActiveIndex % dotCount;

  return (
    <div
      ref={containerRef}
      data-testid="auto-cycle-card-image"
      data-image-count={validImages.length}
      data-active-index={safeActiveIndex}
      className={`relative ${aspectRatio} w-full overflow-hidden rounded-lg bg-mq-black`}
    >
      {validImages.map((url, idx) => {
        const isCurrent = idx === safeActiveIndex;
        return (
          <img
            key={`${url}-${idx}`}
            src={url}
            alt={idx === 0 ? alt : `${alt} — foto ${idx + 1}`}
            loading={priority && idx === 0 ? 'eager' : 'lazy'}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => handleError(url)}
            aria-hidden={!isCurrent}
            className={`absolute inset-0 h-full w-full object-cover transition-all duration-500 ease-out group-hover:scale-[1.03] ${
              isCurrent ? 'opacity-100 z-[1]' : 'opacity-0 z-0 pointer-events-none'
            }`}
          />
        );
      })}

      {/* Indicador discreto de múltiplas fotos na base */}
      <div
        aria-hidden="true"
        data-testid="auto-cycle-dots"
        className="pointer-events-none absolute inset-x-0 bottom-1.5 z-[2] flex items-center justify-center gap-1 px-1.5"
      >
        {Array.from({ length: dotCount }).map((_, dotIdx) => (
          <span
            key={dotIdx}
            className={`h-1 rounded-full transition-all duration-300 ${
              dotIdx === activeDotIndex
                ? 'w-2.5 bg-mq-gold shadow-sm'
                : 'w-1 bg-white/55'
            }`}
          />
        ))}
      </div>
    </div>
  );
}
