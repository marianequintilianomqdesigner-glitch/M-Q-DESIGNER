import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { ChevronLeft, ChevronRight, Film, Sparkles } from 'lucide-react';
import type { ServiceMediaItem } from '../../utils/catalog';

interface ServiceMediaCarouselProps {
  readonly media: readonly ServiceMediaItem[];
  readonly serviceName: string;
  readonly aspectClass?: string;
  readonly interactiveVideo?: boolean;
  readonly allowVideo?: boolean;
  readonly maxItems?: number;
  readonly autoplay?: boolean;
  readonly showCaptions?: boolean;
  readonly onOpenDetail?: () => void;
}

export function ServiceMediaCarousel({
  media,
  serviceName,
  aspectClass = 'aspect-[4/3]',
  interactiveVideo = false,
  allowVideo = true,
  maxItems,
  autoplay = false,
  showCaptions = false,
  onOpenDetail,
}: ServiceMediaCarouselProps) {
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});

  const visibleMedia = useMemo(() => {
    const filtered = allowVideo
      ? media
      : media.filter((item) => item.mediaType !== 'video');
    if (typeof maxItems === 'number' && maxItems > 0) {
      return filtered.slice(0, maxItems);
    }
    return filtered;
  }, [media, allowVideo, maxItems]);

  const total = visibleMedia.length;
  const safeIndex = total > 0 ? Math.min(activeIndex, total - 1) : 0;
  const current = total > 0 ? visibleMedia[safeIndex] : null;
  const hasFailed = current ? Boolean(failedIds[current.id]) : false;

  useEffect(() => {
    if (!autoplay || interactiveVideo || total <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % total);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [autoplay, interactiveVideo, total]);

  const handlePrev = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (total <= 1) return;
    setActiveIndex((prev) => (prev - 1 + total) % total);
  };

  const handleNext = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (total <= 1) return;
    setActiveIndex((prev) => (prev + 1) % total);
  };

  return (
    <div
      className={`group relative w-full overflow-hidden bg-mq-black ${aspectClass}`}
    >
      {current && !hasFailed ? (
        current.mediaType === 'video' ? (
          <div className="relative h-full w-full bg-mq-black">
            <video
              src={current.mediaUrl}
              controls={interactiveVideo}
              muted={!interactiveVideo}
              playsInline
              preload="metadata"
              className="h-full w-full object-cover"
              onError={() =>
                setFailedIds((prev) => ({ ...prev, [current.id]: true }))
              }
            />
            {!interactiveVideo && (
              <span className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded bg-mq-black/80 px-2 py-1 text-[11px] font-medium text-mq-gold">
                <Film size={12} aria-hidden="true" />
                <span>Vídeo</span>
              </span>
            )}
          </div>
        ) : (
          <img
            src={current.mediaUrl}
            alt={`${serviceName} — foto ${safeIndex + 1} de ${total}`}
            referrerPolicy="no-referrer"
            loading="lazy"
            onClick={onOpenDetail}
            onError={() =>
              setFailedIds((prev) => ({ ...prev, [current.id]: true }))
            }
            className={`h-full w-full object-cover transition-transform duration-300 ${
              onOpenDetail ? 'cursor-pointer group-hover:scale-[1.03]' : ''
            }`}
          />
        )
      ) : (
        <div
          onClick={onOpenDetail}
          className={`flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#232323] via-[#1C1C1C] to-[#2B2518] px-4 text-center ${
            onOpenDetail ? 'cursor-pointer' : ''
          }`}
        >
          <Sparkles size={22} className="text-mq-gold/80" aria-hidden="true" />
          <span className="mt-2 line-clamp-1 font-display text-sm font-medium text-mq-white/85">
            {serviceName}
          </span>
        </div>
      )}

      {/* Legenda opcional controlada pelo Admin */}
      {showCaptions && current && !hasFailed && (
        <div className="pointer-events-none absolute inset-x-0 bottom-7 px-3 text-center">
          <span className="inline-block max-w-full truncate rounded bg-mq-black/80 px-2 py-0.5 text-[10px] font-medium text-mq-white/90">
            {serviceName} · {current.mediaType === 'video' ? 'Vídeo' : `Foto ${safeIndex + 1} de ${total}`}
          </span>
        </div>
      )}

      {/* Gradiente sutil inferior para legibilidade dos indicadores */}
      {total > 1 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
        />
      )}

      {/* Controles Anterior / Próximo do carrossel */}
      {total > 1 && (
        <>
          <button
            type="button"
            onClick={handlePrev}
            aria-label={`Mídia anterior de ${serviceName}`}
            className="absolute top-1/2 left-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-black/80 text-mq-white transition-colors duration-150 hover:border-mq-gold hover:text-mq-gold"
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleNext}
            aria-label={`Próxima mídia de ${serviceName}`}
            className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-mq-gold/40 bg-mq-black/80 text-mq-white transition-colors duration-150 hover:border-mq-gold hover:text-mq-gold"
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>

          <div
            aria-label="Indicadores do carrossel"
            className="absolute inset-x-0 bottom-2.5 flex items-center justify-center gap-1.5"
          >
            {visibleMedia.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                aria-label={`Ver mídia ${idx + 1} de ${serviceName}`}
                aria-pressed={idx === safeIndex}
                onClick={(event) => {
                  event.stopPropagation();
                  setActiveIndex(idx);
                }}
                className={`h-1.5 rounded-full transition-all duration-150 ${
                  idx === safeIndex
                    ? 'w-5 bg-mq-gold'
                    : 'w-1.5 bg-mq-white/45 hover:bg-mq-white/80'
                }`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
