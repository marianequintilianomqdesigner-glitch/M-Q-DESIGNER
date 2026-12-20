export type ServerClockShift = 'morning' | 'afternoon' | 'night';

export type ServerClockGreeting = 'Bom dia' | 'Boa tarde' | 'Boa noite';

export interface ServerClockPayload {
  readonly server_now_iso: string;
  readonly server_epoch_ms: number;
  readonly timezone_iana: string;
  readonly shift: ServerClockShift;
  readonly greeting: ServerClockGreeting;
}

export interface LiveServerClockSnapshot {
  readonly epochMs: number;
  readonly shift: ServerClockShift;
  readonly greeting: ServerClockGreeting;
  /** Ex.: "14:05:09" */
  readonly timeWithSeconds: string;
  /** Ex.: "14:05" */
  readonly timeCompact: string;
  /** Ex.: "Sáb, 19 dez" */
  readonly dateCompact: string;
  /** Ex.: "19 dez" */
  readonly dateShortDayMonth: string;
  /** Ex.: "Sábado, 19 de dezembro" */
  readonly dateFull: string;
  /** Ex.: "Sábado, 19/12/2026" */
  readonly dateWeekdayNumeric: string;
  /** Indica se já houve sincronia com o servidor */
  readonly syncedWithServer: boolean;
}

export const DEFAULT_SERVER_TIMEZONE = 'America/Porto_Velho';

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function resolveSafeTimezone(value: unknown): string {
  return isValidIanaTimezone(value) ? value.trim() : DEFAULT_SERVER_TIMEZONE;
}

export function resolveShiftFromHour(hour: number): {
  readonly shift: ServerClockShift;
  readonly greeting: ServerClockGreeting;
} {
  if (hour >= 5 && hour < 12) {
    return { shift: 'morning', greeting: 'Bom dia' };
  }
  if (hour >= 12 && hour < 18) {
    return { shift: 'afternoon', greeting: 'Boa tarde' };
  }
  return { shift: 'night', greeting: 'Boa noite' };
}

export function extractHourInTimezone(date: Date, timeZone: string): number {
  const safeZone = resolveSafeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: safeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hourStr = parts.find((part) => part.type === 'hour')?.value ?? '0';
  const parsed = Number.parseInt(hourStr, 10);
  if (!Number.isFinite(parsed)) return 0;
  return parsed === 24 ? 0 : Math.max(0, Math.min(23, parsed));
}

export function resolveShiftAndGreetingForTime(
  date: Date,
  timeZone: string,
): {
  readonly shift: ServerClockShift;
  readonly greeting: ServerClockGreeting;
  readonly hour: number;
} {
  const hour = extractHourInTimezone(date, timeZone);
  const { shift, greeting } = resolveShiftFromHour(hour);
  return { shift, greeting, hour };
}

export function normalizeServerClockPayload(
  raw: unknown,
): ServerClockPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const rawEpoch = Number(record.server_epoch_ms);
  const rawIso =
    typeof record.server_now_iso === 'string'
      ? record.server_now_iso.trim()
      : '';
  const epochMs = Number.isFinite(rawEpoch) && rawEpoch > 0
    ? rawEpoch
    : rawIso
      ? Date.parse(rawIso)
      : Number.NaN;

  if (!Number.isFinite(epochMs) || epochMs <= 0) {
    return null;
  }

  const timezoneIana = resolveSafeTimezone(record.timezone_iana);
  const date = new Date(epochMs);
  const computed = resolveShiftAndGreetingForTime(date, timezoneIana);

  const shift: ServerClockShift =
    record.shift === 'morning' ||
    record.shift === 'afternoon' ||
    record.shift === 'night'
      ? record.shift
      : computed.shift;

  const greeting: ServerClockGreeting =
    record.greeting === 'Bom dia' ||
    record.greeting === 'Boa tarde' ||
    record.greeting === 'Boa noite'
      ? record.greeting
      : computed.greeting;

  return {
    server_now_iso: rawIso || date.toISOString(),
    server_epoch_ms: Math.round(epochMs),
    timezone_iana: timezoneIana,
    shift,
    greeting,
  };
}

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function cleanShortPtToken(value: string): string {
  return value.replace(/\.$/, '').trim();
}

/**
 * Formata o relógio ao vivo estritamente com o fuso interno oculto.
 * NUNCA expõe nome de cidade, estado ou identificador IANA/GMT em nenhuma propriedade.
 */
export function formatLiveServerClock(
  epochMs: number,
  timeZone: string,
  syncedWithServer = true,
): LiveServerClockSnapshot {
  const safeZone = resolveSafeTimezone(timeZone);
  const date = new Date(epochMs);

  const timeParts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: safeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const hhRaw = timeParts.find((p) => p.type === 'hour')?.value ?? '00';
  const hh = hhRaw === '24' ? '00' : hhRaw.padStart(2, '0');
  const mm = (timeParts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0');
  const ss = (timeParts.find((p) => p.type === 'second')?.value ?? '00').padStart(2, '0');

  const numericHour = Number.parseInt(hh, 10) || 0;
  const { shift, greeting } = resolveShiftFromHour(numericHour);

  const shortParts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: safeZone,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  }).formatToParts(date);

  const weekdayShort = capitalizeFirst(
    cleanShortPtToken(
      shortParts.find((p) => p.type === 'weekday')?.value ?? '',
    ),
  );
  const dayNum = (shortParts.find((p) => p.type === 'day')?.value ?? '').padStart(2, '0');
  const monthShort = cleanShortPtToken(
    shortParts.find((p) => p.type === 'month')?.value ?? '',
  ).toLowerCase();

  const fullParts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: safeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).formatToParts(date);

  const weekdayLong = capitalizeFirst(
    fullParts.find((p) => p.type === 'weekday')?.value ?? '',
  );
  const dayNumeric = fullParts.find((p) => p.type === 'day')?.value ?? dayNum;
  const monthLong = (
    fullParts.find((p) => p.type === 'month')?.value ?? monthShort
  ).toLowerCase();

  const numericDateParts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: safeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);

  const numericDay = (numericDateParts.find((p) => p.type === 'day')?.value ?? dayNum).padStart(2, '0');
  const numericMonth = (numericDateParts.find((p) => p.type === 'month')?.value ?? '01').padStart(2, '0');
  const numericYear = numericDateParts.find((p) => p.type === 'year')?.value ?? String(date.getUTCFullYear());

  return {
    epochMs,
    shift,
    greeting,
    timeWithSeconds: `${hh}:${mm}:${ss}`,
    timeCompact: `${hh}:${mm}`,
    dateCompact: `${weekdayShort}, ${dayNum} ${monthShort}`.trim(),
    dateShortDayMonth: `${dayNum} ${monthShort}`.trim(),
    dateFull: `${weekdayLong}, ${dayNumeric} de ${monthLong}`.trim(),
    dateWeekdayNumeric: `${weekdayLong}, ${numericDay}/${numericMonth}/${numericYear}`.trim(),
    syncedWithServer,
  };
}
