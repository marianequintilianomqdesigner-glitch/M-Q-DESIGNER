import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/types/database.ts';
import { normalizeBusinessSettingsDbRow } from './dbMappers.ts';

export type NormalizedBusinessSettingsRow = ReturnType<
  typeof normalizeBusinessSettingsDbRow
>;

interface CachedSettingsEntry {
  readonly row: NormalizedBusinessSettingsRow;
  readonly expiresAt: number;
}

const SETTINGS_TTL_MS = 15_000;

let cachedEntry: CachedSettingsEntry | null = null;
let inFlightPromise: Promise<NormalizedBusinessSettingsRow> | null = null;

/**
 * Lê e normaliza `public.business_settings` com cache em memória de curta duração (15s)
 * e deduplicação de requisições concorrentes no runtime serverless.
 */
export async function getCachedNormalizedSettingsRow(
  supabaseAdmin: SupabaseClient<Database>,
): Promise<NormalizedBusinessSettingsRow> {
  const now = Date.now();
  if (cachedEntry && now < cachedEntry.expiresAt) {
    return cachedEntry.row;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    const { data, error } = await supabaseAdmin
      .from('business_settings')
      .select('*')
      .limit(1)
      .maybeSingle();

    const normalized = normalizeBusinessSettingsDbRow(
      error ? null : ((data as Record<string, unknown> | null) ?? null),
    );

    if (!error) {
      cachedEntry = {
        row: normalized,
        expiresAt: Date.now() + SETTINGS_TTL_MS,
      };
    }

    return normalized;
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}

/**
 * Atualiza imediatamente o cache após `PATCH update-settings` para evitar leituras defasadas.
 */
export function primeBusinessSettingsCache(
  row: NormalizedBusinessSettingsRow,
): void {
  cachedEntry = {
    row,
    expiresAt: Date.now() + SETTINGS_TTL_MS,
  };
}

/**
 * Invalida o cache de configurações de estúdio no servidor.
 */
export function invalidateBusinessSettingsCache(): void {
  cachedEntry = null;
}
