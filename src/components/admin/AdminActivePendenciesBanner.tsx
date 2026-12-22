import { AlertTriangle, ArrowRight } from 'lucide-react';
import {
  buildActivePendenciesBannerData,
  type AdminPendenciesSummary,
} from '../../utils/adminPendencies';

interface AdminActivePendenciesBannerProps {
  readonly summary?: AdminPendenciesSummary | null;
  readonly openPendenciesCount: number;
  readonly onResolveClick: () => void;
}

/**
 * Banner/Alerta Persistente de Pendências Ativas do Administrador.
 * - Exibido automaticamente sempre que `totalOpenCount > 0`.
 * - NÃO pode ser dispensado definitivamente enquanto houver pendências em aberto.
 * - Desaparece imediatamente quando todas as pendências forem resolvidas (`totalOpenCount === 0`).
 * - Responsivo para Mobile (360px-430px) e Desktop sem interferir no relógio centralizado do topo.
 */
export function AdminActivePendenciesBanner({
  summary = null,
  openPendenciesCount,
  onResolveClick,
}: AdminActivePendenciesBannerProps) {
  const data = buildActivePendenciesBannerData(summary, openPendenciesCount);

  if (!data.visible) {
    return null;
  }

  const headline =
    data.totalOpenCount === 1
      ? '1 pendência ativa aguardando decisão'
      : `${data.totalOpenCount} pendências ativas aguardando decisão`;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="admin-active-pendencies-banner"
      className="shrink-0 border-b border-amber-400/45 bg-gradient-to-r from-amber-950/75 via-mq-charcoal to-amber-950/60 px-3 py-2 text-amber-100 sm:px-4"
    >
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/55 bg-amber-500/20 text-amber-300 sm:mt-0">
            <AlertTriangle size={14} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold leading-snug text-amber-100 sm:truncate sm:text-[13px]">
              {headline}
            </p>
            {data.summaryChips.length > 0 && (
              <p className="text-[11px] leading-snug text-amber-200/85 sm:truncate">
                {data.summaryChips.join(' · ')}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          data-testid="admin-active-pendencies-resolve-btn"
          onClick={onResolveClick}
          className="inline-flex min-h-[34px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:w-auto"
        >
          <span>Resolver pendências</span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
