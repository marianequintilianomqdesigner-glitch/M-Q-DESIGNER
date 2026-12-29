/**
 * Dias de Atendimento (working_days_config) — utilitarios puros.
 *
 * Espelha o contrato da RPC `public.get_working_days_config()`:
 *   { timezone, days: [{day_of_week, day_label, is_open, open_time,
 *   close_time, updated_at, updated_by}], open_days, closed_days }
 *
 * A regra autoritativa vive no PostgreSQL (RPCs, mq_slot_check, trigger em
 * appointments). Este modulo apenas interpreta a configuracao para a
 * interface exibir avisos e filtrar horarios antes do envio.
 */

export interface WorkingDayEntry {
  readonly dayOfWeek: number; // 0 = Domingo ... 6 = Sabado
  readonly dayLabel: string;
  readonly isOpen: boolean;
  readonly openTime: string; // HH:MM
  readonly closeTime: string; // HH:MM
  readonly updatedAt?: string | null;
  readonly updatedBy?: string | null;
}

export interface WorkingDaysConfigData {
  readonly timezone: string;
  readonly days: readonly WorkingDayEntry[];
  readonly openDays: readonly number[];
  readonly closedDays: readonly number[];
}

export const STUDIO_WORKING_DAYS_TIMEZONE = 'America/Porto_Velho';

/** Motivo exibido quando a data cai em dia configurado como fechado. */
export const CLOSED_DAY_REASON = 'Estudio fechado neste dia da semana.';

/** Mensagem exata devolvida pelo PostgreSQL ao tentar agendar em dia fechado. */
export const CLOSED_DAY_ERROR_MESSAGE =
  'Nao e possivel agendar nesta data pois este dia da semana esta configurado como fechado em Dias de Atendimento.';

/** Mensagem exata para horario fora da janela aberta do dia. */
export const OUTSIDE_WORKING_HOURS_ERROR_MESSAGE =
  'Nao e possivel agendar neste horario pois esta fora do horario de atendimento configurado em Dias de Atendimento.';

export const WORKING_DAY_LABELS: readonly string[] = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
];

/**
 * Configuracao espelhada no seed da migration (sabado e domingo abertos;
 * horarios da grade real de availability_periods: 06:30 as 23:50).
 * Usada apenas como fallback quando a RPC nao esta disponivel
 * (ex.: modo preview sem Supabase).
 */
export const DEFAULT_WORKING_DAYS_CONFIG: WorkingDaysConfigData = {
  timezone: STUDIO_WORKING_DAYS_TIMEZONE,
  days: WORKING_DAY_LABELS.map((dayLabel, dayOfWeek) => ({
    dayOfWeek,
    dayLabel,
    isOpen: dayOfWeek === 0 || dayOfWeek === 6,
    openTime: '06:30',
    closeTime: '23:50',
  })),
  openDays: [0, 6],
  closedDays: [1, 2, 3, 4, 5],
};

export function isValidHHMM(value: string): boolean {
  return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value.trim());
}

export function parseWorkingDaysConfig(
  raw: unknown,
): WorkingDaysConfigData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const rawDays = Array.isArray(record.days) ? record.days : [];
  const byDow = new Map<number, WorkingDayEntry>();

  for (const item of rawDays) {
    if (!item || typeof item !== 'object') continue;
    const day = item as Record<string, unknown>;
    const dowRaw = Number(day.day_of_week ?? day.dayOfWeek);
    if (!Number.isInteger(dowRaw) || dowRaw < 0 || dowRaw > 6) continue;
    const openTime = String(day.open_time ?? day.openTime ?? '08:00').slice(0, 5);
    const closeTime = String(day.close_time ?? day.closeTime ?? '19:00').slice(0, 5);
    byDow.set(dowRaw, {
      dayOfWeek: dowRaw,
      dayLabel:
        typeof day.day_label === 'string' && day.day_label.trim()
          ? day.day_label.trim()
          : typeof day.dayLabel === 'string' && day.dayLabel.trim()
            ? day.dayLabel.trim()
            : WORKING_DAY_LABELS[dowRaw],
      isOpen: day.is_open === true || day.isOpen === true,
      openTime: isValidHHMM(openTime) ? openTime : '08:00',
      closeTime: isValidHHMM(closeTime) ? closeTime : '19:00',
      updatedAt:
        typeof day.updated_at === 'string' ? day.updated_at : null,
      updatedBy:
        typeof day.updated_by === 'string' ? day.updated_by : null,
    });
  }

  const days: WorkingDayEntry[] = [];
  for (let dow = 0; dow <= 6; dow += 1) {
    days.push(
      byDow.get(dow) ?? {
        dayOfWeek: dow,
        dayLabel: WORKING_DAY_LABELS[dow],
        isOpen: false,
        openTime: '08:00',
        closeTime: '19:00',
      },
    );
  }

  return {
    timezone:
      typeof record.timezone === 'string' && record.timezone.trim()
        ? record.timezone.trim()
        : STUDIO_WORKING_DAYS_TIMEZONE,
    days,
    openDays: days.filter((day) => day.isOpen).map((day) => day.dayOfWeek),
    closedDays: days.filter((day) => !day.isOpen).map((day) => day.dayOfWeek),
  };
}

/** Dia da semana (0=Domingo ... 6=Sabado) de uma data AAAA-MM-DD, sem fuso. */
export function getDayOfWeekForYmd(ymd: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? '').trim());
  if (!match) return -1;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return date.getUTCDay();
}

export function findWorkingDayForDate(
  config: WorkingDaysConfigData | null | undefined,
  ymd: string,
): WorkingDayEntry | null {
  if (!config) return null;
  const dow = getDayOfWeekForYmd(ymd);
  if (dow < 0) return null;
  return config.days.find((day) => day.dayOfWeek === dow) ?? null;
}

export function isDateClosedWorkingDay(
  config: WorkingDaysConfigData | null | undefined,
  ymd: string,
): boolean {
  const day = findWorkingDayForDate(config, ymd);
  if (!day) return false;
  return day.isOpen !== true;
}

export function isTimeOutsideWorkingWindow(
  day: WorkingDayEntry | null | undefined,
  startHHMM: string,
  endHHMM?: string | null,
): boolean {
  if (!day || day.isOpen !== true) return false;
  const start = String(startHHMM ?? '').slice(0, 5);
  if (!isValidHHMM(start)) return false;
  if (start < day.openTime) return true;
  if (endHHMM) {
    const end = String(endHHMM).slice(0, 5);
    if (isValidHHMM(end) && end > day.closeTime) return true;
  } else if (start >= day.closeTime) {
    return true;
  }
  return false;
}

/** Payload exato esperado por admin_save_working_days_config(p_days). */
export function buildWorkingDaysSavePayload(
  days: readonly WorkingDayEntry[],
): Array<{
  day_of_week: number;
  is_open: boolean;
  open_time: string;
  close_time: string;
}> {
  return [...days]
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
    .map((day) => ({
      day_of_week: day.dayOfWeek,
      is_open: day.isOpen === true,
      open_time: day.openTime,
      close_time: day.closeTime,
    }));
}

export function validateWorkingDaysForSave(
  days: readonly WorkingDayEntry[],
): string | null {
  if (days.length !== 7) {
    return 'Informe exatamente os 7 dias da semana.';
  }
  const seen = new Set<number>();
  for (const day of days) {
    if (
      !Number.isInteger(day.dayOfWeek) ||
      day.dayOfWeek < 0 ||
      day.dayOfWeek > 6 ||
      seen.has(day.dayOfWeek)
    ) {
      return 'Dia da semana invalido ou duplicado.';
    }
    seen.add(day.dayOfWeek);
    if (!isValidHHMM(day.openTime) || !isValidHHMM(day.closeTime)) {
      return `Horario invalido em ${day.dayLabel}. Use o formato HH:MM.`;
    }
    if (day.isOpen && day.openTime >= day.closeTime) {
      return `Em ${day.dayLabel}, a abertura deve ser menor que o encerramento.`;
    }
  }
  return null;
}
