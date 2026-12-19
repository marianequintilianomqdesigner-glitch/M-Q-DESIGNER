import { Moon, Sun, Sunset } from 'lucide-react';
import { useServerClock } from '../../hooks/useServerClock';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import type { ServerClockShift } from '../../utils/serverClock';
import { formatRoleLabel, isStaffRole } from '../../utils/scheduling';

interface LiveServerClockProps {
  readonly user: AuthenticatedUserSummary | null;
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
    return <Sun size={size} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />;
  }
  if (shift === 'afternoon') {
    return (
      <Sunset size={size} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />
    );
  }
  return <Moon size={size} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />;
}

function extractFirstName(user: AuthenticatedUserSummary | null): string {
  if (!user || typeof user.fullName !== 'string') return '';
  const cleaned = user.fullName.trim();
  if (!cleaned) return '';
  return cleaned.split(/\s+/)[0] ?? '';
}

/**
 * Relógio ao vivo sincronizado com o servidor.
 * Exibe apenas saudação, primeiro nome, perfil, ícone do turno, data e hora ao vivo.
 * NUNCA exibe nome de cidade, estado ou identificador de fuso horário.
 */
export function LiveServerClock({ user, variant }: LiveServerClockProps) {
  const clock = useServerClock();
  const firstName = extractFirstName(user);
  const staff = user ? isStaffRole(user.role) : false;
  const roleLabel = user
    ? staff
      ? formatRoleLabel(user.role)
      : 'Cliente'
    : '';
  const greetingText = firstName
    ? `${clock.greeting}, ${firstName}`
    : clock.greeting;

  if (variant === 'mobile') {
    return (
      <div
        data-testid="mobile-live-server-clock"
        aria-label={`${greetingText}, ${clock.dateFull}, ${clock.timeWithSeconds}`}
        className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#181818] pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))] text-[11px]"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <ShiftIcon shift={clock.shift} size={13} />
          <span className="truncate font-medium text-[#F7F7F5]">
            {greetingText}
          </span>
          {roleLabel && (
            <span className="hidden xs:inline shrink-0 text-[10px] font-medium text-[#D4AF55]/90">
              · {roleLabel}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-[#F7F7F5]/90 tabular-nums whitespace-nowrap">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
          />
          <span className="text-[#A8A298]">{clock.dateShortDayMonth}</span>
          <span aria-hidden="true" className="text-white/25">
            •
          </span>
          <span className="font-semibold text-[#F7F7F5]">
            {clock.timeWithSeconds}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="desktop-live-server-clock"
      aria-label={`${greetingText}, ${clock.dateFull}, ${clock.timeWithSeconds}`}
      className="flex min-w-0 items-center gap-3 rounded-lg border border-white/10 bg-[#222222] px-3 py-1.5 text-xs whitespace-nowrap"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ShiftIcon shift={clock.shift} size={14} />
        <span className="truncate font-medium text-[#F7F7F5]">
          {greetingText}
        </span>
        {roleLabel && (
          <span className="hidden text-[11px] font-medium text-[#D4AF55] xl:inline">
            · {roleLabel}
          </span>
        )}
      </div>

      <span
        aria-hidden="true"
        className="h-3.5 w-px shrink-0 bg-white/15"
      />

      <div className="flex shrink-0 items-center gap-2 tabular-nums">
        <span className="hidden text-[11px] text-[#B8B8B2] lg:inline">
          {clock.dateCompact}
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#F7F7F5] tabular-nums">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
          />
          <span>{clock.timeWithSeconds}</span>
        </span>
      </div>
    </div>
  );
}
