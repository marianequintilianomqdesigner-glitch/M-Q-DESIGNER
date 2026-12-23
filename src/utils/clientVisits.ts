import { STUDIO_TIMEZONE } from './scheduling.ts';

export type PortalVisitInactivityStatus =
  | 'active'
  | 'attention'
  | 'inactive'
  | 'never_accessed';

export type PortalAccessFilter =
  | 'all'
  | 'active'
  | 'inactive'
  | 'never_accessed';

export const PORTAL_VISIT_RETURN_INTERVAL_MS = 30 * 60 * 1000;

export interface PortalVisitPresentation {
  readonly status: PortalVisitInactivityStatus;
  readonly daysSinceLastVisit: number | null;
  readonly badgeLabel: string;
  readonly tone: 'emerald' | 'amber' | 'red' | 'neutral';
  readonly formattedDateTime: string;
  readonly relativeLabel: string;
  readonly visitsCountLabel: string;
}

export function resolvePortalVisitDeviceHint(
  userAgent: string,
  viewportWidth?: number,
): 'mobile' | 'desktop' {
  const ua = (userAgent || '').toLowerCase();
  if (
    /android|iphone|ipad|ipod|mobile|blackberry|iemobile|opera mini/i.test(ua)
  ) {
    return 'mobile';
  }
  if (typeof viewportWidth === 'number' && viewportWidth > 0 && viewportWidth < 1024) {
    return 'mobile';
  }
  return 'desktop';
}

export function shouldRecordPortalVisitOnReturn(
  lastRecordedAtMs: number | null,
  nowMs: number = Date.now(),
): boolean {
  if (lastRecordedAtMs === null || !Number.isFinite(lastRecordedAtMs)) {
    return true;
  }
  return nowMs - lastRecordedAtMs > PORTAL_VISIT_RETURN_INTERVAL_MS;
}

export function formatPortalVisitDateTimeBR(
  iso: string | null | undefined,
): string {
  if (!iso || typeof iso !== 'string' || !iso.trim()) {
    return 'Nunca acessou o portal';
  }
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) {
    return 'Nunca acessou o portal';
  }
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: STUDIO_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts));
    const pick = (type: string) =>
      parts.find((part) => part.type === type)?.value ?? '';
    const day = pick('day');
    const month = pick('month');
    const year = pick('year');
    const hour = pick('hour');
    const minute = pick('minute');
    if (day && month && year && hour && minute) {
      return `${day}/${month}/${year} às ${hour}:${minute}`;
    }
  } catch {
    // fallback below
  }
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} às ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatPortalVisitRelativeLabel(
  daysSinceLastVisit: number | null,
  hasVisited: boolean,
): string {
  if (!hasVisited || daysSinceLastVisit === null || !Number.isFinite(daysSinceLastVisit)) {
    return 'Nunca acessou o portal';
  }
  const safeDays = Math.max(0, Math.floor(daysSinceLastVisit));
  if (safeDays === 0) return 'Hoje';
  if (safeDays === 1) return 'Há 1 dia';
  return `Há ${safeDays} dias`;
}

export function formatPortalVisitsCount(count: number | null | undefined): string {
  const safe =
    typeof count === 'number' && Number.isFinite(count)
      ? Math.max(0, Math.floor(count))
      : 0;
  return safe === 1 ? '1 visita' : `${safe} visitas`;
}

export function computeDaysSincePortalVisit(
  lastPortalVisitAt: string | null | undefined,
  referenceDate: Date = new Date(),
): number | null {
  if (!lastPortalVisitAt) return null;
  const ts = Date.parse(lastPortalVisitAt);
  if (Number.isNaN(ts)) return null;
  const diffMs = referenceDate.getTime() - ts;
  if (diffMs <= 0) return 0;
  return Math.floor(diffMs / (24 * 60 * 60 * 1000));
}

export function resolvePortalVisitPresentation(input: {
  readonly lastPortalVisitAt?: string | null;
  readonly portalVisitsCount?: number | null;
  readonly daysSinceLastVisit?: number | null;
  readonly inactivityStatus?: string | null;
  readonly referenceDate?: Date;
}): PortalVisitPresentation {
  const hasVisitTimestamp = Boolean(
    input.lastPortalVisitAt && !Number.isNaN(Date.parse(input.lastPortalVisitAt)),
  );
  const computedDays =
    typeof input.daysSinceLastVisit === 'number' &&
    Number.isFinite(input.daysSinceLastVisit)
      ? Math.max(0, Math.floor(input.daysSinceLastVisit))
      : computeDaysSincePortalVisit(
          input.lastPortalVisitAt,
          input.referenceDate,
        );

  let status: PortalVisitInactivityStatus;
  if (!hasVisitTimestamp || input.inactivityStatus === 'never_accessed') {
    status = 'never_accessed';
  } else if (
    input.inactivityStatus === 'active' ||
    input.inactivityStatus === 'attention' ||
    input.inactivityStatus === 'inactive'
  ) {
    status = input.inactivityStatus;
  } else if (computedDays === null) {
    status = 'never_accessed';
  } else if (computedDays <= 15) {
    status = 'active';
  } else if (computedDays <= 30) {
    status = 'attention';
  } else {
    status = 'inactive';
  }

  let badgeLabel: string;
  let tone: PortalVisitPresentation['tone'];

  if (status === 'active') {
    badgeLabel = 'Ativo';
    tone = 'emerald';
  } else if (status === 'attention') {
    const days = computedDays ?? 16;
    badgeLabel = `Ausente há ${days} ${days === 1 ? 'dia' : 'dias'}`;
    tone = 'amber';
  } else if (status === 'inactive') {
    const days = computedDays ?? 31;
    badgeLabel = `Inativo há ${days} ${days === 1 ? 'dia' : 'dias'}`;
    tone = 'red';
  } else {
    badgeLabel = 'Nunca acessou';
    tone = 'neutral';
  }

  return {
    status,
    daysSinceLastVisit: status === 'never_accessed' ? null : computedDays,
    badgeLabel,
    tone,
    formattedDateTime: formatPortalVisitDateTimeBR(input.lastPortalVisitAt),
    relativeLabel: formatPortalVisitRelativeLabel(
      status === 'never_accessed' ? null : computedDays,
      status !== 'never_accessed',
    ),
    visitsCountLabel: formatPortalVisitsCount(input.portalVisitsCount),
  };
}

export function matchesPortalAccessFilter(
  input: {
    readonly lastPortalVisitAt?: string | null;
    readonly daysSinceLastVisit?: number | null;
    readonly inactivityStatus?: string | null;
  },
  filter: PortalAccessFilter,
): boolean {
  if (filter === 'all') return true;
  const { status } = resolvePortalVisitPresentation(input);
  if (filter === 'active') return status === 'active';
  if (filter === 'inactive') return status === 'inactive' || status === 'attention';
  return status === 'never_accessed';
}
