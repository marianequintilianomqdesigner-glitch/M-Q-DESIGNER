/**
 * Regras puras e formatadores unificados de Dias de Atendimento (working_days_config).
 *
 * Sem dependencia de DOM/React — projetado para ser compartilhado entre
 * Vitrine Publica, Portal do Cliente, Portal do Administrador e testes unitarios.
 */

import {
  DEFAULT_WORKING_DAYS_CONFIG,
  findWorkingDayForDate,
  getDayOfWeekForYmd,
  isDateClosedWorkingDay,
  isTimeOutsideWorkingWindow,
  isValidHHMM,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from './workingDays';
import {
  isValidIsoDate,
  shiftIsoDateByDays,
  timeToMinutes,
  type AvailableTimeSlot,
  type BlockedTimeRecord,
} from './scheduling';

export const FULL_WEEKDAY_LABELS_PT: readonly string[] = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
];

export const SHORT_WEEKDAY_LABELS_PT: readonly string[] = [
  'Dom',
  'Seg',
  'Ter',
  'Qua',
  'Qui',
  'Sex',
  'Sáb',
];

/** Ordem de leitura natural em PT-BR (Segunda -> Sábado -> Domingo). */
const NATURAL_WEEKDAY_DISPLAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

/** Ordem completa no modal de configuracao (Domingo -> Sábado, 0..6). */
export const MODAL_WEEKDAY_ORDER: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export const WORKING_DAYS_CACHE_INVALIDATION_KEYS = [
  'working_days',
  'availability',
  'appointments',
  'agenda_grid',
  'boot',
  'admin:agenda',
  'public:catalog',
] as const;

export interface WorkingDateEvaluation {
  readonly isClosed: boolean;
  readonly dayOfWeek: number;
  readonly day: WorkingDayEntry | null;
  readonly fullDayLabel: string;
  readonly openDaysList: string;
  readonly warningMessage: string | null;
}

/**
 * Junta itens em portugues natural sem usar "&" (ex.: "Sábado e Domingo",
 * "Quinta, Sexta e Sábado").
 */
export function formatNaturalListPT(items: readonly string[]): string {
  const clean = items.map((s) => s.trim()).filter(Boolean);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} e ${clean[1]}`;
  return `${clean.slice(0, -1).join(', ')} e ${clean[clean.length - 1]}`;
}

export function getOrderedOpenDays(
  config: WorkingDaysConfigData | null | undefined,
): WorkingDayEntry[] {
  const safe = config ?? DEFAULT_WORKING_DAYS_CONFIG;
  const openByDow = new Map<number, WorkingDayEntry>();
  for (const day of safe.days) {
    if (day.isOpen) {
      openByDow.set(day.dayOfWeek, day);
    }
  }
  const ordered: WorkingDayEntry[] = [];
  for (const dow of NATURAL_WEEKDAY_DISPLAY_ORDER) {
    const entry = openByDow.get(dow);
    if (entry) ordered.push(entry);
  }
  return ordered;
}

export function formatOpenDaysFullList(
  config: WorkingDaysConfigData | null | undefined,
): string {
  const openDays = getOrderedOpenDays(config);
  if (openDays.length === 0) return 'nenhum dia configurado';
  if (openDays.length === 7) return 'Todos os dias da semana';
  return formatNaturalListPT(
    openDays.map((d) => FULL_WEEKDAY_LABELS_PT[d.dayOfWeek] ?? d.dayLabel),
  );
}

/**
 * Resumo compacto para o botao "Dias de Atendimento" no cabecalho da Agenda Admin.
 * Ex.: "Aberto: Sáb e Dom" | "Aberto: Todos os dias" | "Aberto: Fechado"
 */
export function formatWorkingDaysCompactSummary(
  config: WorkingDaysConfigData | null | undefined,
): string {
  const openDays = getOrderedOpenDays(config);
  if (openDays.length === 0) return 'Estúdio fechado';
  if (openDays.length === 7) return 'Aberto: Todos os dias';
  const shortList = formatNaturalListPT(
    openDays.map((d) => SHORT_WEEKDAY_LABELS_PT[d.dayOfWeek] ?? d.dayLabel),
  );
  return `Aberto: ${shortList}`;
}

/**
 * Texto dinamico de horario de funcionamento para a Vitrine Publica.
 * Ex.: "Atendimento: Sábado e Domingo, das 06:30 às 23:50"
 */
export function formatPublicOperatingHoursSummary(
  config: WorkingDaysConfigData | null | undefined,
): string {
  const openDays = getOrderedOpenDays(config);
  if (openDays.length === 0) {
    return 'Atendimento temporariamente fechado';
  }

  const firstOpen = openDays[0].openTime;
  const firstClose = openDays[0].closeTime;
  const allSameHours = openDays.every(
    (d) => d.openTime === firstOpen && d.closeTime === firstClose,
  );

  if (allSameHours) {
    const daysText =
      openDays.length === 7
        ? 'Todos os dias'
        : formatNaturalListPT(
            openDays.map((d) => FULL_WEEKDAY_LABELS_PT[d.dayOfWeek] ?? d.dayLabel),
          );
    return `Atendimento: ${daysText}, das ${firstOpen} às ${firstClose}`;
  }

  const perDayText = formatNaturalListPT(
    openDays.map(
      (d) =>
        `${SHORT_WEEKDAY_LABELS_PT[d.dayOfWeek] ?? d.dayLabel} (${d.openTime} às ${d.closeTime})`,
    ),
  );
  return `Atendimento: ${perDayText}`;
}

/**
 * Avalia uma data YYYY-MM-DD segundo working_days_config e produz a mensagem
 * padronizada para bloqueio no Cliente e no Admin.
 */
export function evaluateWorkingDate(
  config: WorkingDaysConfigData | null | undefined,
  ymd: string,
): WorkingDateEvaluation {
  const safe = config ?? DEFAULT_WORKING_DAYS_CONFIG;
  const dow = getDayOfWeekForYmd(ymd);
  const day = findWorkingDayForDate(safe, ymd);
  const fullDayLabel =
    dow >= 0 && dow <= 6 ? FULL_WEEKDAY_LABELS_PT[dow] : 'Este dia';
  const openDaysList = formatOpenDaysFullList(safe);
  const isClosed = isDateClosedWorkingDay(safe, ymd);

  if (!isClosed) {
    return {
      isClosed: false,
      dayOfWeek: dow,
      day,
      fullDayLabel,
      openDaysList,
      warningMessage: null,
    };
  }

  const openDays = getOrderedOpenDays(safe);
  const warningMessage =
    openDays.length > 0
      ? `Estúdio fechado neste dia da semana. Dias de atendimento: ${openDaysList}.`
      : 'Estúdio fechado neste dia da semana. Nenhum dia de atendimento está aberto no momento.';

  return {
    isClosed: true,
    dayOfWeek: dow,
    day,
    fullDayLabel,
    openDaysList,
    warningMessage,
  };
}

/**
 * Encontra a proxima data aberta a partir de `fromYmd` (inclusive).
 * Se `fromYmd` ja for um dia aberto, retorna `fromYmd`.
 * Se todos os 7 dias estiverem fechados, devolve `fromYmd` sem entrar em loop.
 */
export function findNextOpenWorkingDate(
  config: WorkingDaysConfigData | null | undefined,
  fromYmd: string,
  maxLookaheadDays = 60,
): string {
  if (!isValidIsoDate(fromYmd)) return fromYmd;
  const safe = config ?? DEFAULT_WORKING_DAYS_CONFIG;
  const hasAnyOpen = safe.days.some((d) => d.isOpen);
  if (!hasAnyOpen) return fromYmd;

  const limit = Math.max(1, Math.min(365, Math.floor(maxLookaheadDays)));
  for (let offset = 0; offset <= limit; offset += 1) {
    const candidate = offset === 0 ? fromYmd : shiftIsoDateByDays(fromYmd, offset);
    if (!isDateClosedWorkingDay(safe, candidate)) {
      return candidate;
    }
  }
  return fromYmd;
}

/**
 * Atalho rapido: "Somente Finais de Semana (Sáb e Dom)".
 * Mantem horarios validos ja configurados para cada dia, com fallback seguro 06:30–23:50.
 */
export function buildWeekendOnlyWorkingDaysDraft(
  currentDays: readonly WorkingDayEntry[],
): WorkingDayEntry[] {
  const byDow = new Map<number, WorkingDayEntry>();
  for (const day of currentDays) {
    byDow.set(day.dayOfWeek, day);
  }
  return MODAL_WEEKDAY_ORDER.map((dow) => {
    const existing = byDow.get(dow);
    const openTime =
      existing && isValidHHMM(existing.openTime) ? existing.openTime : '06:30';
    const closeTime =
      existing && isValidHHMM(existing.closeTime) && existing.closeTime > openTime
        ? existing.closeTime
        : '23:50';
    return {
      dayOfWeek: dow,
      dayLabel: FULL_WEEKDAY_LABELS_PT[dow],
      isOpen: dow === 0 || dow === 6,
      openTime,
      closeTime,
      updatedAt: existing?.updatedAt ?? null,
      updatedBy: existing?.updatedBy ?? null,
    };
  });
}

/**
 * Filtra uma lista de horarios disponiveis aplicando simultaneamente:
 * 1) Regra de working_days_config (dia aberto + janela open_time..close_time)
 * 2) Bloqueios manuais ativos (full_day, period, custom_slot)
 */
export function filterSlotsByWorkingDayAndBlocks(
  slots: readonly AvailableTimeSlot[],
  config: WorkingDaysConfigData | null | undefined,
  ymd: string,
  blocks: readonly BlockedTimeRecord[] = [],
): AvailableTimeSlot[] {
  const safe = config ?? DEFAULT_WORKING_DAYS_CONFIG;
  if (isDateClosedWorkingDay(safe, ymd)) {
    return [];
  }
  const day = findWorkingDayForDate(safe, ymd);
  const matchingBlocks = blocks.filter(
    (b) => ymd >= b.startDate && ymd <= b.endDate,
  );
  if (matchingBlocks.some((b) => b.blockType === 'full_day')) {
    return [];
  }

  return slots.filter((slot) => {
    if (isTimeOutsideWorkingWindow(day, slot.startTime, slot.endTime)) {
      return false;
    }

    const slotStartMin = timeToMinutes(slot.startTime);
    const slotEndMin = timeToMinutes(slot.endTime);

    for (const blk of matchingBlocks) {
      if (blk.blockType === 'period' && blk.periodName === slot.period) {
        return false;
      }
      if (blk.blockType === 'custom_slot' && blk.startTime && blk.endTime) {
        const blkStart = timeToMinutes(blk.startTime);
        const blkEnd = timeToMinutes(blk.endTime);
        if (
          slotStartMin >= 0 &&
          slotEndMin > slotStartMin &&
          blkStart >= 0 &&
          blkEnd > blkStart &&
          slotStartMin < blkEnd &&
          slotEndMin > blkStart
        ) {
          return false;
        }
      }
    }

    return true;
  });
}

/**
 * Retorna quais datas de um intervalo [startDate..endDate] ja estao fechadas
 * pela regra semanal de Dias de Atendimento (para aviso informativo em Bloqueios).
 */
export function getClosedDaysInRange(
  config: WorkingDaysConfigData | null | undefined,
  startDate: string,
  endDate: string,
): readonly { readonly iso: string; readonly fullDayLabel: string }[] {
  if (!isValidIsoDate(startDate)) return [];
  const effectiveEnd = isValidIsoDate(endDate) && endDate >= startDate ? endDate : startDate;
  const safe = config ?? DEFAULT_WORKING_DAYS_CONFIG;
  const closed: { iso: string; fullDayLabel: string }[] = [];

  for (let i = 0; i < 31; i += 1) {
    const candidate = i === 0 ? startDate : shiftIsoDateByDays(startDate, i);
    if (candidate > effectiveEnd) break;
    if (isDateClosedWorkingDay(safe, candidate)) {
      const dow = getDayOfWeekForYmd(candidate);
      closed.push({
        iso: candidate,
        fullDayLabel: FULL_WEEKDAY_LABELS_PT[dow] ?? 'Dia fechado',
      });
    }
  }
  return closed;
}
