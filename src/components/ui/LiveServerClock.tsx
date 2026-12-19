import { Moon, Sun, Sunset } from 'lucide-react';
import { useServerClock } from '../../hooks/useServerClock';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import type { ServerClockShift } from '../../utils/serverClock';

interface LiveServerClockProps {
  readonly user?: AuthenticatedUserSummary | null;
  readonly variant: 'desktop' | 'mobile';
}

function ShiftIcon({
  shift,
  size,
}: {
  readonly shift: ServerClockShift;
  readonly size: number;
}) {
  if (shift === 'morning') {
    return (
      <Sun size={size} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />
    );
  }
  if (shift === 'afternoon') {
    return (
      <Sunset
        size={size}
        className="shrink-0 text-[#D4AF55]"
        aria-hidden="true"
      />
    );
  }
  return (
    <Moon size={size} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />
  );
}

/**
 * Relógio ao vivo sincronizado com o servidor.
 * Exibe apenas ícone do turno, data ("Sábado, 19/12/2026") e hora ao vivo ("HH:MM:SS") centralizados.
 * NUNCA exibe nome de cidade, estado, fuso horário ou papel duplicado no topo.
 */
export function LiveServerClock({ variant }: LiveServerClockProps) {
  const clock = useServerClock();

  if (variant === 'mobile') {
    return (
      <div
        data-testid="mobile-live-server-clock"
        aria-label={`${clock.dateWeekdayNumeric}, ${clock.timeWithSeconds}`}
        className="flex h-[30px] shrink-0 items-center justify-center gap-2 border-b border-white/10 bg-[#181818] pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))] text-[11px]"
      >
        <ShiftIcon shift={clock.shift} size={13} />
        <span className="truncate font-medium text-[#F7F7F5]">
          {clock.dateWeekdayNumeric}
        </span>
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
        />
        <span className="shrink-0 font-mono text-[11px] font-semibold text-[#F7F7F5] tabular-nums whitespace-nowrap">
          {clock.timeWithSeconds}
        </span>
      </div>
    );
  }

  return (
    <div
      data-testid="desktop-live-server-clock"
      aria-label={`${clock.dateWeekdayNumeric}, ${clock.timeWithSeconds}`}
      className="inline-flex min-w-0 items-center justify-center gap-2.5 rounded-lg border border-white/10 bg-[#222222] px-3.5 py-1.5 text-xs whitespace-nowrap"
    >
      <ShiftIcon shift={clock.shift} size={14} />
      <span className="font-medium text-[#F7F7F5]">
        {clock.dateWeekdayNumeric}
      </span>
      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-white/15" />
      <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#F7F7F5] tabular-nums">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
        />
        <span>{clock.timeWithSeconds}</span>
      </span>
    </div>
  );
}
