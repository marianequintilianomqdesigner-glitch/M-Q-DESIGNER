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

function getFirstName(fullName?: string | null): string {
  const firstName = fullName?.trim().split(/\s+/)[0];
  return firstName || 'Olá';
}

function getProfileLabel(user?: AuthenticatedUserSummary | null): string {
  if (!user) return '';
  if (user.role === 'owner') return 'Proprietária';
  if (user.role === 'admin') return 'Administradora';
  return 'Cliente';
}

/** Relógio ao vivo. O fuso é usado apenas para formatar e nunca é exibido. */
export function LiveServerClock({ user, variant }: LiveServerClockProps) {
  const clock = useServerClock();
  const firstName = getFirstName(user?.fullName);
  const greeting = `${clock.greeting}, ${firstName}`;
  const profileLabel = getProfileLabel(user);

  if (variant === 'mobile') {
    return (
      <div
        data-testid="mobile-live-server-clock"
        aria-label={`${greeting}, ${clock.dateShortDayMonth}, ${clock.timeWithSeconds}`}
        className="flex h-[30px] min-w-0 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#181818] pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))] text-[10px]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ShiftIcon shift={clock.shift} size={13} />
          <span className="truncate font-medium text-[#F7F7F5]">
            {greeting}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span className="text-[#C8C8C1]">{clock.dateShortDayMonth}</span>
          <span aria-hidden="true" className="text-[#D4AF55]">·</span>
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
          />
          <span className="font-mono text-[10px] font-semibold text-[#F7F7F5] tabular-nums">
            {clock.timeWithSeconds}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div
      data-testid="desktop-live-server-clock"
      aria-label={`${greeting}, ${profileLabel}, ${clock.dateFull}, ${clock.timeWithSeconds}`}
      className="inline-flex min-w-0 max-w-full items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#222222] px-3 py-1.5 text-xs whitespace-nowrap"
    >
      <ShiftIcon shift={clock.shift} size={14} />
      <span className="max-w-[150px] truncate font-medium text-[#F7F7F5]">
        {greeting}
      </span>
      {profileLabel && (
        <span className="shrink-0 rounded-md border border-[#D4AF55]/25 bg-[#D4AF55]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#D4AF55]">
          {profileLabel}
        </span>
      )}
      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-white/15" />
      <span className="max-w-[150px] truncate font-medium text-[#D6D6D0]">
        {clock.dateFull}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs font-semibold text-[#F7F7F5] tabular-nums">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D4AF55]"
        />
        <span>{clock.timeWithSeconds}</span>
      </span>
    </div>
  );
}
