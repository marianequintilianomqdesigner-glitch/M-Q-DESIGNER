import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Images,
  X,
} from 'lucide-react';
import {
  buildPortfolioGalleryAlbums,
  type CatalogServiceItem,
  type PortfolioGalleryAlbum,
} from '../../utils/catalog';

interface PortfolioGalleryFoldersProps {
  readonly services: readonly CatalogServiceItem[];
  readonly onBookService: (service: CatalogServiceItem) => void;
  readonly ctaLabel?: string;
}

export function PortfolioGalleryFolders({
  services,
  onBookService,
  ctaLabel = 'Agendar',
}: PortfolioGalleryFoldersProps) {
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const [openAlbumId, setOpenAlbumId] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const albums = useMemo<PortfolioGalleryAlbum[]>(
    () => buildPortfolioGalleryAlbums(services, { failedIds }),
    [services, failedIds],
  );

  const openAlbum = useMemo(
    () => albums.find((album) => album.serviceId === openAlbumId) ?? null,
    [albums, openAlbumId],
  );

  // Se o serviço for excluído ou perder todas as fotos enquanto a pasta estiver aberta, fecha automaticamente
  useEffect(() => {
    if (openAlbumId && !openAlbum) {
      setOpenAlbumId(null);
      setLightboxIndex(null);
    }
  }, [openAlbumId, openAlbum]);

  // Ajusta o índice do lightbox se a quantidade de fotos mudar
  useEffect(() => {
    if (lightboxIndex === null) return;
    if (!openAlbum || openAlbum.photos.length === 0) {
      setLightboxIndex(null);
      return;
    }
    if (lightboxIndex >= openAlbum.photos.length) {
      setLightboxIndex(openAlbum.photos.length - 1);
    }
  }, [lightboxIndex, openAlbum]);

  const handleMarkFailed = useCallback((mediaId: string) => {
    setFailedIds((prev) => (prev[mediaId] ? prev : { ...prev, [mediaId]: true }));
  }, []);

  const handleCloseFolder = useCallback(() => {
    setLightboxIndex(null);
    setOpenAlbumId(null);
  }, []);

  const handleStepLightbox = useCallback(
    (delta: number) => {
      if (!openAlbum || openAlbum.photos.length <= 1) return;
      setLightboxIndex((prev) => {
        if (prev === null) return 0;
        const total = openAlbum.photos.length;
        return (prev + delta + total) % total;
      });
    },
    [openAlbum],
  );

  // Bloqueia scroll de fundo e responde a ESC / setas do teclado
  useEffect(() => {
    if (!openAlbum) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (lightboxIndex !== null) {
          setLightboxIndex(null);
        } else {
          setOpenAlbumId(null);
        }
        return;
      }
      if (lightboxIndex !== null) {
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          handleStepLightbox(1);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          handleStepLightbox(-1);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openAlbum, lightboxIndex, handleStepLightbox]);

  if (albums.length === 0) {
    return null;
  }

  const activeLightboxPhoto =
    openAlbum && lightboxIndex !== null
      ? openAlbum.photos[lightboxIndex] ?? null
      : null;

  const folderModalContent =
    openAlbum && typeof document !== 'undefined'
      ? createPortal(
          <>
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Pasta ${openAlbum.serviceName}`}
              data-testid="portfolio-folder-modal"
              className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 backdrop-blur-sm sm:p-6"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  handleCloseFolder();
                }
              }}
            >
              <div className="flex h-full w-full flex-col bg-mq-black sm:h-[min(84dvh,760px)] sm:max-w-5xl sm:overflow-hidden sm:rounded-2xl sm:border sm:border-mq-gold/30 sm:bg-mq-charcoal sm:shadow-2xl">
                {/* Cabeçalho da Pasta */}
                <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-mq-border bg-mq-black/95 px-3 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] backdrop-blur-md sm:bg-mq-charcoal/95 sm:px-5 sm:py-3.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleCloseFolder}
                      aria-label="Voltar para pastas"
                      className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] items-center justify-center rounded-xl border border-mq-border bg-mq-surface text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold shrink-0"
                    >
                      <ArrowLeft size={18} aria-hidden="true" />
                    </button>

                    <div className="min-w-0">
                      <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-mq-muted">
                        <span>Galeria de Trabalhos</span>
                        <span aria-hidden="true">/</span>
                        <span>{openAlbum.categoryName}</span>
                      </div>
                      <h3 className="truncate font-serif text-base font-medium text-mq-white sm:text-lg">
                        {openAlbum.serviceName}
                      </h3>
                      <p className="text-[11px] text-mq-muted tabular-nums">
                        {openAlbum.photoCount}{' '}
                        {openAlbum.photoCount === 1 ? 'foto' : 'fotos'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const targetService = openAlbum.service;
                        handleCloseFolder();
                        onBookService(targetService);
                      }}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      <Calendar size={14} aria-hidden="true" />
                      <span>{ctaLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCloseFolder}
                      aria-label="Fechar pasta"
                      className="hidden sm:inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-mq-border bg-mq-surface text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </header>

                {/* Grade com todas as fotos da pasta */}
                <div className="flex-1 overflow-y-auto overscroll-contain p-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-5">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 lg:grid-cols-4">
                    {openAlbum.photos.map((photo, index) => (
                      <button
                        key={photo.id}
                        type="button"
                        data-testid={`portfolio-folder-photo-${index}`}
                        aria-label={`Ampliar foto ${index + 1} de ${openAlbum.serviceName}`}
                        onClick={() => setLightboxIndex(index)}
                        className="group relative aspect-square sm:aspect-[4/3] overflow-hidden rounded-xl border border-mq-border bg-mq-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mq-gold"
                      >
                        <img
                          src={photo.mediaUrl}
                          alt={`${openAlbum.serviceName} — foto ${index + 1}`}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() => handleMarkFailed(photo.id)}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Visualizador em Tela Cheia (Lightbox) */}
            {activeLightboxPhoto && lightboxIndex !== null && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`${openAlbum.serviceName} — foto ${lightboxIndex + 1} de ${openAlbum.photos.length}`}
                data-testid="portfolio-lightbox"
                className="fixed inset-0 z-[130] flex flex-col bg-black/95"
                onTouchStart={(event) => {
                  touchStartXRef.current = event.touches[0]?.clientX ?? null;
                }}
                onTouchEnd={(event) => {
                  const startX = touchStartXRef.current;
                  touchStartXRef.current = null;
                  if (startX === null) return;
                  const endX = event.changedTouches[0]?.clientX ?? startX;
                  const deltaX = endX - startX;
                  if (Math.abs(deltaX) > 40) {
                    handleStepLightbox(deltaX < 0 ? 1 : -1);
                  }
                }}
              >
                <div className="flex items-center justify-between gap-3 px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">
                      {openAlbum.serviceName}
                    </p>
                    <p className="text-xs text-white/70 tabular-nums">
                      {lightboxIndex + 1} / {openAlbum.photos.length}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLightboxIndex(null)}
                    aria-label="Fechar foto"
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-white/20 bg-white/10 text-white transition-colors hover:bg-white/20"
                  >
                    <X size={20} aria-hidden="true" />
                  </button>
                </div>

                <div
                  className="relative flex flex-1 items-center justify-center px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-14"
                  onClick={(event) => {
                    if (event.target === event.currentTarget) {
                      setLightboxIndex(null);
                    }
                  }}
                >
                  {openAlbum.photos.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleStepLightbox(-1)}
                      aria-label="Foto anterior"
                      className="absolute left-2 sm:left-4 z-10 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-white/20 bg-black/60 text-white transition-colors hover:bg-black/80"
                    >
                      <ChevronLeft size={22} aria-hidden="true" />
                    </button>
                  )}

                  <img
                    src={activeLightboxPhoto.mediaUrl}
                    alt={`${openAlbum.serviceName} — foto ${lightboxIndex + 1}`}
                    referrerPolicy="no-referrer"
                    onError={() => handleMarkFailed(activeLightboxPhoto.id)}
                    className="max-h-[80dvh] max-w-full rounded-lg object-contain select-none"
                  />

                  {openAlbum.photos.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleStepLightbox(1)}
                      aria-label="Próxima foto"
                      className="absolute right-2 sm:right-4 z-10 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-white/20 bg-black/60 text-white transition-colors hover:bg-black/80"
                    >
                      <ChevronRight size={22} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </>,
          document.body,
        )
      : null;

  return (
    <section
      data-testid="public-showcase-portfolio"
      aria-label="Galeria de Trabalhos"
      className="space-y-4 border-t border-mq-border pt-5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Images size={16} className="text-mq-gold" aria-hidden="true" />
          <h2 className="font-serif text-lg font-medium text-mq-white sm:text-xl">
            Galeria de Trabalhos
          </h2>
        </div>
        <span className="text-xs text-mq-muted tabular-nums">
          {albums.length} {albums.length === 1 ? 'pasta' : 'pastas'}
        </span>
      </div>

      {/* Grade de Pastas: estilo galeria de celular no mobile e pastas de computador no desktop */}
      <div
        data-testid="portfolio-folder-grid"
        className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 sm:gap-5 lg:grid-cols-4 xl:grid-cols-5"
      >
        {albums.map((album) => {
          const countLabel =
            album.photoCount === 1 ? '1 foto' : `${album.photoCount} fotos`;
          return (
            <button
              key={album.serviceId}
              type="button"
              data-testid={`portfolio-folder-card-${album.serviceId}`}
              aria-label={`Abrir pasta ${album.serviceName}, ${countLabel}`}
              onClick={() => {
                setOpenAlbumId(album.serviceId);
                setLightboxIndex(null);
              }}
              className="group flex flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mq-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-mq-black rounded-2xl"
            >
              {/* Aba superior estilo pasta no Desktop (>= sm) */}
              <div
                aria-hidden="true"
                className="hidden sm:flex items-center gap-1.5 h-5 w-20 rounded-t-lg border-t border-x border-mq-border bg-mq-charcoal px-2.5 text-mq-gold/80 transition-colors duration-150 group-hover:border-mq-gold/50 group-hover:text-mq-gold"
              >
                <FolderOpen size={11} />
              </div>

              {/* Camada superior sutil estilo álbum empilhado de celular no Mobile (< sm) */}
              <div
                aria-hidden="true"
                className="sm:hidden mx-2.5 h-1.5 rounded-t-lg border-x border-t border-mq-border/80 bg-mq-surface/90 transition-colors duration-150 group-hover:border-mq-gold/40"
              />

              {/* Capa da pasta = sempre a 1ª foto real do serviço */}
              <div className="relative aspect-square sm:aspect-[4/3] w-full overflow-hidden rounded-2xl sm:rounded-tl-none sm:rounded-tr-2xl sm:rounded-b-2xl border border-mq-border bg-mq-charcoal transition-colors duration-150 group-hover:border-mq-gold/50">
                <img
                  src={album.coverUrl}
                  alt={`Capa de ${album.serviceName}`}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => handleMarkFailed(album.coverMediaId)}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
              </div>

              {/* Nome do serviço abaixo da capa da pasta */}
              <div className="mt-2 px-0.5 space-y-0.5">
                <span className="block text-sm font-medium text-mq-white leading-snug line-clamp-2 transition-colors duration-150 group-hover:text-mq-gold">
                  {album.serviceName}
                </span>
                <span className="block text-[11px] text-mq-muted truncate tabular-nums">
                  {album.categoryName} · {countLabel}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {folderModalContent}
    </section>
  );
}
