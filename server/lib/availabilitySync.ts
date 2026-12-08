import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, ServicePeriod } from '../../src/types/database.ts';
import {
  normalizeTimeHHMM,
  timeToMinutes,
  type BusinessSettingsData,
} from '../../src/utils/scheduling.ts';

export interface AvailabilityPeriodRow {
  readonly day_of_week: number;
  readonly period_name: ServicePeriod;
  readonly start_time: string;
  readonly end_time: string;
  readonly is_active: boolean;
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const ALL_PERIODS: readonly ServicePeriod[] = ['morning', 'afternoon', 'night'];

/**
 * Converte os turnos configurados em `business_settings` nas linhas desejadas
 * de `public.availability_periods` (Domingo=0 .. Sábado=6).
 */
export function buildDesiredAvailabilityPeriods(
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
): Record<ServicePeriod, AvailabilityPeriodRow[]> {
  const shiftMap: Record<
    ServicePeriod,
    { readonly start: string | null; readonly end: string | null }
  > = {
    morning: {
      start: normalizeTimeHHMM(settings.morningStart),
      end: normalizeTimeHHMM(settings.morningEnd),
    },
    afternoon: {
      start: normalizeTimeHHMM(settings.afternoonStart),
      end: normalizeTimeHHMM(settings.afternoonEnd),
    },
    night: {
      start: normalizeTimeHHMM(settings.nightStart),
      end: normalizeTimeHHMM(settings.nightEnd),
    },
  };

  const result: Record<ServicePeriod, AvailabilityPeriodRow[]> = {
    morning: [],
    afternoon: [],
    night: [],
  };

  for (const period of ALL_PERIODS) {
    const { start, end } = shiftMap[period];
    if (!start || !end || timeToMinutes(end) <= timeToMinutes(start)) {
      result[period] = [];
      continue;
    }

    result[period] = ALL_DAYS.map((day) => ({
      day_of_week: day,
      period_name: period,
      start_time: `${start}:00`,
      end_time: `${end}:00`,
      is_active: true,
    }));
  }

  return result;
}

/**
 * Identifica quais turnos (`morning`, `afternoon`, `night`) estão dessincronizados
 * entre `public.availability_periods` e `public.business_settings`.
 */
export function findOutOfSyncPeriods(
  existingRows: readonly {
    readonly day_of_week: number;
    readonly period_name: string;
    readonly start_time: string;
    readonly end_time: string;
    readonly is_active: boolean;
  }[],
  desiredByPeriod: Record<ServicePeriod, AvailabilityPeriodRow[]>,
): ServicePeriod[] {
  const dirty: ServicePeriod[] = [];

  for (const period of ALL_PERIODS) {
    const desired = desiredByPeriod[period];
    const activeExisting = existingRows.filter(
      (row) => row.period_name === period && row.is_active === true,
    );

    if (desired.length === 0) {
      if (activeExisting.length > 0) {
        dirty.push(period);
      }
      continue;
    }

    if (activeExisting.length !== desired.length) {
      dirty.push(period);
      continue;
    }

    const expectedStart = normalizeTimeHHMM(desired[0].start_time);
    const expectedEnd = normalizeTimeHHMM(desired[0].end_time);
    const coveredDays = new Set<number>();
    let allMatch = true;

    for (const row of activeExisting) {
      const rowStart = normalizeTimeHHMM(row.start_time);
      const rowEnd = normalizeTimeHHMM(row.end_time);
      if (rowStart !== expectedStart || rowEnd !== expectedEnd) {
        allMatch = false;
        break;
      }
      coveredDays.add(row.day_of_week);
    }

    if (!allMatch || coveredDays.size !== ALL_DAYS.length) {
      dirty.push(period);
    }
  }

  return dirty;
}

const SYNC_CACHE_TTL_MS = 60_000;
let lastSyncedSignature: string | null = null;
let lastSyncedAt = 0;

function computeShiftSignature(
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
): string {
  return [
    normalizeTimeHHMM(settings.morningStart) ?? '',
    normalizeTimeHHMM(settings.morningEnd) ?? '',
    normalizeTimeHHMM(settings.afternoonStart) ?? '',
    normalizeTimeHHMM(settings.afternoonEnd) ?? '',
    normalizeTimeHHMM(settings.nightStart) ?? '',
    normalizeTimeHHMM(settings.nightEnd) ?? '',
  ].join('|');
}

export function clearAvailabilitySyncCache(): void {
  lastSyncedSignature = null;
  lastSyncedAt = 0;
}

/**
 * Garante que `public.availability_periods` (usada pelas RPCs `get_available_slots`
 * e `create_appointment`) esteja 100% sincronizada com `public.business_settings`
 * (Manhã, Tarde e Noite). Usa cache de assinatura de 60s para evitar queries
 * repetidas em `GET` consecutivos e só escreve quando há divergência real.
 */
export async function syncAvailabilityPeriodsFromSettings(
  supabaseAdmin: SupabaseClient<Database>,
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
  options: { readonly force?: boolean } = {},
): Promise<{ readonly synced: boolean; readonly updatedPeriods: ServicePeriod[] }> {
  const signature = computeShiftSignature(settings);
  const now = Date.now();
  if (
    !options.force &&
    lastSyncedSignature === signature &&
    now - lastSyncedAt < SYNC_CACHE_TTL_MS
  ) {
    return { synced: true, updatedPeriods: [] };
  }

  const desiredByPeriod = buildDesiredAvailabilityPeriods(settings);

  const { data: existingRows, error: fetchErr } = await supabaseAdmin
    .from('availability_periods')
    .select('day_of_week, period_name, start_time, end_time, is_active');

  if (fetchErr) {
    return { synced: false, updatedPeriods: [] };
  }

  const dirtyPeriods = findOutOfSyncPeriods(existingRows ?? [], desiredByPeriod);
  if (dirtyPeriods.length === 0) {
    lastSyncedSignature = signature;
    lastSyncedAt = Date.now();
    return { synced: true, updatedPeriods: [] };
  }

  let allWritesSucceeded = true;

  for (const period of dirtyPeriods) {
    const { error: deleteErr } = await supabaseAdmin
      .from('availability_periods')
      .delete()
      .eq('period_name', period);

    if (deleteErr) {
      console.error(
        `[availabilitySync] Erro ao limpar turno ${period}:`,
        deleteErr.message,
      );
      allWritesSucceeded = false;
      continue;
    }

    const rowsToInsert = desiredByPeriod[period];
    if (rowsToInsert.length > 0) {
      const { error: insertErr } = await supabaseAdmin
        .from('availability_periods')
        .insert(rowsToInsert);
      if (insertErr) {
        console.error(
          `[availabilitySync] Erro ao gravar turno ${period}:`,
          insertErr.message,
        );
        allWritesSucceeded = false;
      }
    }
  }

  if (allWritesSucceeded) {
    lastSyncedSignature = signature;
    lastSyncedAt = Date.now();
  }

  return { synced: allWritesSucceeded, updatedPeriods: dirtyPeriods };
}
