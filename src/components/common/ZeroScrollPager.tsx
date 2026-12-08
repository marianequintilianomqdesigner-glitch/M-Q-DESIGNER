import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ZeroScrollPagerProps {
  readonly page: number;
  readonly totalPages: number;
  readonly totalItems: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly itemLabel?: string;
  readonly onPageChange: (nextPage: number) => void;
  readonly compact?: boolean;
}

/**
 * Barra de paginação compacta para telas 100dvh sem barra de rolagem.
 * Mantém alvos táteis >= 36px/40px e números tabulares alinhados.
 */
export function ZeroScrollPager({
  page,
  totalPages,
  totalItems,
  startIndex,
  endIndex,
  itemLabel = 'itens',
  onPageChange,
  compact = false,
}: ZeroScrollPagerProps) {
  if (totalItems === 0) return null;

  return (
    <div
      data-testid="zero-scroll-pager"
      className={`flex shrink-0 items-center justify-between gap-2 border-t border-mq-border bg-mq-black/80 ${
        compact ? 'px-3 py-1.5' : 'px-4 py-2'
      }`}
    >
      <p className="truncate font-mono text-[11px] text-mq-muted tabular-nums">
        {startIndex}–{endIndex} de {totalItems}{' '}
        <span className="hidden sm:inline">{itemLabel}</span>
      </p>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="pager-prev"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          aria-label="Página anterior"
          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          <span className="hidden sm:inline">Anterior</span>
        </button>

        <span
          data-testid="pager-indicator"
          className="min-w-[68px] text-center font-mono text-[11px] font-semibold text-mq-gold tabular-nums whitespace-nowrap"
        >
          {page} / {totalPages}
        </span>

        <button
          type="button"
          data-testid="pager-next"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          aria-label="Próxima página"
          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
        >
          <span className="hidden sm:inline">Próxima</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
