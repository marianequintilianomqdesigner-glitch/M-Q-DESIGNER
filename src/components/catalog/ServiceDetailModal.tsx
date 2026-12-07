import { useEffect } from 'react';
import { Calendar, Clock, X } from 'lucide-react';
import {
  formatDuration,
  formatPriceBRL,
  PERIOD_LABELS,
  type CatalogServiceItem,
} from '../../utils/catalog';
import { ServiceMediaCarousel } from './ServiceMediaCarousel';

interface ServiceDetailModalProps {
  readonly service: CatalogServiceItem | null;
  readonly onClose: () => void;
  readonly onBookService: (service: CatalogServiceItem) => void;
}

export function ServiceDetailModal({
  service,
  onClose,
  onBookService,
}: ServiceDetailModalProps) {
  useEffect(() => {
    if (!service) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [service, onClose]);

  if (!service) return null;

  const periodsText = service.allowedPeriods
    .map((period) => PERIOD_LABELS[period])
    .join(' · ');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="service-detail-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-mq-gold/45 bg-mq-charcoal shadow-2xl">
        {/* Cabeçalho compacto fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border px-5 py-3.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-mq-gold">
              {service.categoryName}
              {service.isFeatured ? ' · Destaque do estúdio' : ''}
            </p>
            <h2
              id="service-detail-title"
              className="truncate font-display text-xl font-semibold text-mq-white"
            >
              {service.name}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar detalhes do serviço"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo com scroll interno isolado caso a descrição seja extensa */}
        <div className="mq-scroll-isolated min-h-0 flex-1">
          <ServiceMediaCarousel
            media={service.media}
            serviceName={service.name}
            aspectClass="aspect-[4/3]"
            interactiveVideo
          />

          <div className="space-y-4 px-5 py-5">
            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-mq-border pb-4">
              <div>
                <span className="block text-xs text-mq-muted">
                  Investimento
                </span>
                <span className="font-mono text-2xl font-semibold text-mq-gold tabular-nums">
                  {formatPriceBRL(service.price)}
                </span>
              </div>

              <div className="flex items-center gap-4 text-xs text-mq-white/90">
                <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                  <Clock size={14} className="text-mq-gold" aria-hidden="true" />
                  {formatDuration(service.durationMinutes)}
                </span>
                <span aria-hidden="true" className="text-mq-border">
                  |
                </span>
                <span className="text-mq-muted">{periodsText}</span>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-mq-white">
                Sobre o atendimento
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-mq-white/85">
                {service.description ||
                  'Atendimento exclusivo realizado com protocolos de biossegurança e materiais de alta performance do estúdio Mariane Quintiliano.'}
              </p>
            </div>
          </div>
        </div>

        {/* Rodapé fixo com ação primária sempre visível */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-mq-border bg-mq-black px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted transition-colors duration-150 hover:text-mq-white whitespace-nowrap shrink-0"
          >
            Fechar
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onBookService(service);
            }}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap sm:flex-none"
          >
            <Calendar size={16} aria-hidden="true" />
            <span>Agendar Atendimento</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
