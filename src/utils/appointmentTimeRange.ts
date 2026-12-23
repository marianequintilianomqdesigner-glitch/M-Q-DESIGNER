/**
 * Utilitário único, puro e determinístico para formatação de janela de horário
 * de agendamentos e pendências (Administrador e Cliente).
 *
 * Regras blindadas:
 * 1. Strings puras de horário ("14:30" ou "14:30:00") NUNCA passam por `new Date()`,
 *    eliminando qualquer deslocamento ou dupla conversão de fuso horário.
 * 2. Timestamps ISO completos ("2026-12-22T20:30:00Z") são sempre formatados
 *    explicitamente no fuso oficial do estúdio (`America/Porto_Velho` por padrão).
 * 3. Trava anti-inversão absoluta: `endTime` só é aceito quando `toMinutes(endTime) > toMinutes(startTime)`.
 *    Caso ausente ou menor/igual a `startTime` (ex.: 15:00 -> 10:00), recalcula via `duration_minutes || 60`.
 */

export const DEFAULT_STUDIO_TIMEZONE = 'America/Porto_Velho';

const PURE_TIME_REGEX = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const TIME_RANGE_LABEL_REGEX = /(\d{1,2}:\d{2})\s*(?:às|as|a|-|–|—)\s*(\d{1,2}:\d{2})/i;
const INLINE_TIME_RANGE_GLOBAL_REGEX =
  /\b(das\s+)?(\d{1,2}:\d{2})\s*(?:às|as)\s*(\d{1,2}:\d{2})\b/gi;

export interface AppointmentTimeRangeInput {
  readonly start_time?: string | null;
  readonly startTime?: string | null;
  readonly appointment_time?: string | null;
  readonly appointmentTime?: string | null;
  readonly end_time?: string | null;
  readonly endTime?: string | null;
  readonly service_end_at?: string | null;
  readonly serviceEndAt?: string | null;
  readonly duration_minutes?: number | null;
  readonly durationMinutes?: number | null;
  readonly time_range_label?: string | null;
  readonly timeRangeLabel?: string | null;
}

export interface ResolvedAppointmentTimeRange {
  readonly startTime: string;
  readonly endTime: string;
  readonly label: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeTimezone(studioTimezone?: string | null): string {
  const trimmed = typeof studioTimezone === 'string' ? studioTimezone.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_STUDIO_TIMEZONE;
}

/**
 * Extrai `"HH:MM"` com segurança:
 * - Para horários puros ("14:30", "14:30:00", "9:05"), extrai diretamente sem `new Date()`.
 * - Para timestamps ISO completos ("2026-12-22T20:30:00Z"), usa `Intl.DateTimeFormat`
 *   no fuso do estúdio (`studioTimezone || 'America/Porto_Velho'`).
 */
export function extractHHMM(
  value?: string | null,
  studioTimezone?: string | null,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  // 1. Horário puro HH:MM ou HH:MM:SS -> NUNCA passar por new Date()
  const pureMatch = PURE_TIME_REGEX.exec(trimmed);
  if (pureMatch) {
    const hours = Number(pureMatch[1]);
    const minutes = Number(pureMatch[2]);
    if (
      Number.isInteger(hours) &&
      Number.isInteger(minutes) &&
      hours >= 0 &&
      hours <= 23 &&
      minutes >= 0 &&
      minutes <= 59
    ) {
      return `${pad2(hours)}:${pad2(minutes)}`;
    }
    return null;
  }

  // 2. Timestamp ISO completo -> formatar explicitamente no fuso do estúdio
  const parsedDate = new Date(trimmed);
  if (Number.isNaN(parsedDate.getTime())) {
    return null;
  }

  const tz = normalizeTimezone(studioTimezone);
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(parsedDate);

    const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? NaN);
    const rawMinute = Number(
      parts.find((p) => p.type === 'minute')?.value ?? NaN,
    );
    if (Number.isInteger(rawHour) && Number.isInteger(rawMinute)) {
      const normalizedHour = rawHour === 24 ? 0 : rawHour;
      if (
        normalizedHour >= 0 &&
        normalizedHour <= 23 &&
        rawMinute >= 0 &&
        rawMinute <= 59
      ) {
        return `${pad2(normalizedHour)}:${pad2(rawMinute)}`;
      }
    }
  } catch {
    // Fallback defensivo caso o ambiente não suporte o fuso informado
    try {
      const fallbackParts = new Intl.DateTimeFormat('pt-BR', {
        timeZone: DEFAULT_STUDIO_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(parsedDate);
      const h = Number(fallbackParts.find((p) => p.type === 'hour')?.value ?? NaN);
      const m = Number(
        fallbackParts.find((p) => p.type === 'minute')?.value ?? NaN,
      );
      if (Number.isInteger(h) && Number.isInteger(m)) {
        return `${pad2(h === 24 ? 0 : h)}:${pad2(m)}`;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Converte `"HH:MM"` em minutos totais do dia (`h * 60 + m`).
 */
export function toMinutes(hhmm: string): number {
  const match = PURE_TIME_REGEX.exec(hhmm.trim());
  if (!match) return Number.NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return Number.NaN;
  }
  return hours * 60 + minutes;
}

/**
 * Soma minutos de duração com segurança a um horário `"HH:MM"`,
 * garantindo sempre horário válido dentro do dia e nunca invertido.
 */
export function addMinutesToHHMM(
  hhmm: string,
  durationMinutes: number,
): string {
  const startMinutes = toMinutes(hhmm);
  if (!Number.isFinite(startMinutes)) {
    return '10:00';
  }
  const safeDuration =
    Number.isFinite(durationMinutes) && durationMinutes > 0
      ? Math.round(durationMinutes)
      : 60;
  const maxDayMinute = 23 * 60 + 59;
  const endMinutes = Math.min(maxDayMinute, startMinutes + safeDuration);
  const hours = Math.floor(endMinutes / 60);
  const minutes = endMinutes % 60;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

/**
 * Resolve a janela oficial `{ startTime, endTime, label }` de qualquer agendamento
 * ou pendência (Admin ou Cliente), aplicando trava anti-inversão absoluta.
 */
export function resolveAppointmentTimeRange(
  item: AppointmentTimeRangeInput,
  studioTimezone?: string | null,
): ResolvedAppointmentTimeRange {
  const tz = normalizeTimezone(studioTimezone);
  const rawLabel = item.time_range_label ?? item.timeRangeLabel ?? null;
  const labelMatch =
    typeof rawLabel === 'string' ? TIME_RANGE_LABEL_REGEX.exec(rawLabel) : null;

  const startTime =
    extractHHMM(item.start_time ?? item.startTime, tz) ??
    extractHHMM(item.appointment_time ?? item.appointmentTime, tz) ??
    (labelMatch ? extractHHMM(labelMatch[1], tz) : null) ??
    '09:00';

  const startMinutes = toMinutes(startTime);

  const rawDuration = item.duration_minutes ?? item.durationMinutes ?? null;
  const durationMinutes =
    typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : 60;

  // Tenta extrair o horário final candidato em ordem de autoridade
  const candidates: Array<string | null> = [
    extractHHMM(item.end_time ?? item.endTime, tz),
    extractHHMM(item.service_end_at ?? item.serviceEndAt, tz),
    labelMatch ? extractHHMM(labelMatch[2], tz) : null,
  ];

  let endTime: string | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const candidateMinutes = toMinutes(candidate);
    // TRAVA ANTI-INVERSÃO ABSOLUTA: somente aceita endTime estritamente maior que startTime
    if (
      Number.isFinite(candidateMinutes) &&
      Number.isFinite(startMinutes) &&
      candidateMinutes > startMinutes
    ) {
      endTime = candidate;
      break;
    }
  }

  if (!endTime) {
    endTime = addMinutesToHHMM(startTime, durationMinutes);
  }

  return {
    startTime,
    endTime,
    label: `das ${startTime} às ${endTime}`,
  };
}

/**
 * Formata um timestamp ISO de prazo (`deadline_at`) em pt-BR no fuso oficial do estúdio.
 * Ex.: `"22/12/2026 às 16:30"`.
 */
export function formatStudioDeadlinePtBr(
  deadlineAt?: string | null,
  studioTimezone?: string | null,
): string | null {
  if (!deadlineAt) return null;
  const dateObj = new Date(deadlineAt);
  if (Number.isNaN(dateObj.getTime())) return null;

  const tz = normalizeTimezone(studioTimezone);
  try {
    const parts = new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(dateObj);

    const day = parts.find((p) => p.type === 'day')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const year = parts.find((p) => p.type === 'year')?.value;
    const rawHour = parts.find((p) => p.type === 'hour')?.value;
    const minute = parts.find((p) => p.type === 'minute')?.value;
    const hour = rawHour === '24' ? '00' : rawHour;

    if (day && month && year && hour && minute) {
      return `${day}/${month}/${year} às ${hour}:${minute}`;
    }
  } catch {
    // Fallback controlado
  }

  const hhmm = extractHHMM(deadlineAt, tz);
  const datePart = deadlineAt.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart) && hhmm) {
    const [y, m, d] = datePart.split('-');
    return `${d}/${m}/${y} às ${hhmm}`;
  }
  return null;
}

/**
 * Sanitiza mensagens ou observações vindas de registros históricos/cache que ainda
 * contenham faixa horária invertida (ex.: "das 15:00 às 10:00" ou "15:00 as 10:00"),
 * substituindo pela faixa canônica resolvida (`das HH:MM às HH:MM`).
 */
export function sanitizePendencyMessageTimeRange(
  message: string | null | undefined,
  resolvedRange: ResolvedAppointmentTimeRange,
): string {
  if (!message) return '';
  return message.replace(
    INLINE_TIME_RANGE_GLOBAL_REGEX,
    (fullMatch, prefix: string | undefined, startStr: string, endStr: string) => {
      const sMin = toMinutes(startStr);
      const eMin = toMinutes(endStr);
      if (Number.isFinite(sMin) && Number.isFinite(eMin) && eMin <= sMin) {
        return prefix ? resolvedRange.label : `${resolvedRange.startTime} às ${resolvedRange.endTime}`;
      }
      return fullMatch;
    },
  );
}
