import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { ChevronLeft, ChevronRight, Film, Image as ImageIcon } from 'lucide-react';
import {
  resolveValidCarouselMedia,
  type ServiceMediaItem,
} from '../../utils/catalog';

interface ServiceMediaCarouselProps {
  readonly media: readonly ServiceMediaItem[];
  readonly serviceName: string;
  readonly aspectClass?: string;
  readonly interactiveVideo?: boolean;
  readonly allowVideo?: boolean;
  readonly maxItems?: number;
  readonly autoplay?: boolean;
  readonly autoplayIntervalMs?: number;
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
  autoplay = true,
  autoplayIntervalMs = 3500,
  showCaptions = false,
  onOpenDetail,
}: ServiceMediaCarouselProps) {
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [isVideoPlaying, setIsVideoPlaying] = useState<boolean>(false);
  const [manualInteractionTick, setManualInteractionTick] = useState<number>(0);

  // Mantém a assinatura da lista de mídias para reiniciar índice ao trocar de serviço
  const mediaSignature = useMemo(
    () => media.map((item) => `${item.id}:${item.mediaUrl}`).join('|'),
    [media],
  );

  useEffect(() => {
    setActiveIndex(0);
    setFailedIds({});
    setIsVideoPlaying(false);
  }, [mediaSignature]);

  // Filtra estritamente mídias válidas e descarta automaticamente qualquer item quebrado (`failedIds`)
  // para que o fallback nunca apareça enquanto existir pelo menos 1 foto/vídeo real válido.
  const visibleMedia = useMemo(
    () =>
      resolveValidCarouselMedia(media, {
        allowVideo,
        maxItems,
        failedIds,
      }),
    [media, allowVideo, maxItems, failedIds],
  );

  const total = visibleMedia.length;
  const safeIndex = total > 0 ? activeIndex % total : 0;
  const current = total > 0 ? visibleMedia[safeIndex] : null;

  useEffect(() => {
    if (!autoplay || total <= 1 || isPaused || isVideoPlaying) return;

    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % total);
    }, Math.max(2000, autoplayIntervalMs));

    return () => window.clearInterval(timer);
  }, [
    autoplay,
    autoplayIntervalMs,
    total,
    isPaused,
    isVideoPlaying,
    manualInteractionTick,
  ]);

  const handlePrev = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (total <= 1) return;
    setIsVideoPlaying(false);
    setActiveIndex((prev) => (prev - 1 + total) % total);
    setManualInteractionTick((tick) => tick + 1);
  };

  const handleNext = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (total <= 1) return;
    setIsVideoPlaying(false);
    setActiveIndex((prev) => (prev + 1) % total);
    setManualInteractionTick((tick) => tick + 1);
  };

  return (
    <div
      data-testid="service-media-carousel"
      data-active-index={total > 0 ? safeIndex : -1}
      data-media-count={total}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocusCapture={() => setIsPaused(true)}
      onBlurCapture={() => setIsPaused(false)}
      className={`group relative w-full overflow-hidden bg-mq-black ${aspectClass}`}
    >
      {current ? (
        current.mediaType === 'video' ? (
          <div key={current.id} className="relative h-full w-full bg-mq-black">
            <video
              src={current.mediaUrl}
              controls={interactiveVideo}
              muted={!interactiveVideo}
              playsInline
              preload="metadata"
              className="h-full w-full object-cover"
              onPlay={() => setIsVideoPlaying(true)}
              onPause={() => setIsVideoPlaying(false)}
              onEnded={() => setIsVideoPlaying(false)}
              onError={() => {
                setIsVideoPlaying(false);
                setFailedIds((prev) => ({ ...prev, [current.id]: true }));
              }}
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
            key={current.id}
            src={current.mediaUrl}
            alt={`${serviceName} — foto ${safeIndex + 1} de ${total}`}
            referrerPolicy="no-referrer"
            loading="eager"
            onClick={onOpenDetail}
            onError={() =>
              setFailedIds((prev) => ({ ...prev, [current.id]: true }))
            }
            className={`h-full w-full object-cover transition-all duration-500 ease-out ${
              onOpenDetail ? 'cursor-pointer group-hover:scale-[1.03]' : ''
            }`}
          />
        )
      ) : (
        <div
          data-testid="service-media-empty-state"
          onClick={onOpenDetail}
          className={`flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#232323] via-[#1C1C1C] to-[#262219] px-4 text-center ${
            onOpenDetail ? 'cursor-pointer' : ''
          }`}
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-mq-gold/30 bg-mq-black/70 text-mq-gold/75">
            <ImageIcon size={18} aria-hidden="true" />
          </span>
          <span className="mt-2 line-clamp-1 font-display text-sm font-medium text-mq-white/85">
            {serviceName}
          </span>
          <span className="mt-0.5 text-[11px] text-mq-muted">
            Sem foto cadastrada
          </span>
        </div>
      )}

      {/* Legenda opcional controlada pelo Admin */}
      {showCaptions && current && (
        <div className="pointer-events-none absolute inset-x-0 bottom-7 px-3 text-center">
          <span className="inline-block max-w-full truncate rounded bg-mq-black/80 px-2 py-0.5 text-[10px] font-medium text-mq-white/90">
            {serviceName} ·{' '}
            {current.mediaType === 'video'
              ? 'Vídeo'
              : `Foto ${safeIndex + 1} de ${total}`}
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

      {/* Controles Anterior / Próximo do carrossel (exibidos apenas com 2+ mídias reais válidas) */}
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
                  setIsVideoPlaying(false);
                  setActiveIndex(idx);
                  setManualInteractionTick((tick) => tick + 1);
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
