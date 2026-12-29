import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  type TypedSupabaseClient,
} from '../lib/supabase';
import { invalidateSmartCache } from '../store/smartDataCache';
import {
  DEFAULT_WORKING_DAYS_CONFIG,
  buildWorkingDaysSavePayload,
  parseWorkingDaysConfig,
  validateWorkingDaysForSave,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from '../utils/workingDays';
import { WORKING_DAYS_CACHE_INVALIDATION_KEYS } from '../utils/workingDaysRules';

type WorkingDaysListener = (config: WorkingDaysConfigData) => void;

let cachedConfig: WorkingDaysConfigData | null = null;
let cachedAtMs = 0;
const CACHE_TTL_MS = 60_000;
const listeners = new Set<WorkingDaysListener>();

function notifyListeners(config: WorkingDaysConfigData): void {
  for (const listener of listeners) {
    try {
      listener(config);
    } catch {
      // Isola falhas individuais de subscribers
    }
  }
}

export function peekCachedWorkingDaysConfig(): WorkingDaysConfigData | null {
  return cachedConfig;
}

export function subscribeWorkingDaysConfig(
  listener: WorkingDaysListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function invalidateWorkingDaysCache(): void {
  cachedConfig = null;
  cachedAtMs = 0;
}

export function primeWorkingDaysCache(config: WorkingDaysConfigData | null): void {
  if (!config) return;
  cachedConfig = config;
  cachedAtMs = Date.now();
  notifyListeners(config);
}

async function resolveClient(): Promise<TypedSupabaseClient | null> {
  return getSupabaseClient() ?? (await bootstrapSupabaseClient());
}

/**
 * Le a configuracao oficial de Dias de Atendimento pela RPC publica
 * `get_working_days_config()`. Em modo preview (sem Supabase) ou diante de
 * qualquer falha de rede, devolve o espelho do seed para a interface nunca
 * travar; a regra autoritativa continua no PostgreSQL.
 */
export async function fetchWorkingDaysConfig(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<WorkingDaysConfigData> {
  if (
    !options.forceRefresh &&
    cachedConfig &&
    Date.now() - cachedAtMs < CACHE_TTL_MS
  ) {
    return cachedConfig;
  }

  const client = await resolveClient();
  if (!client) {
    return DEFAULT_WORKING_DAYS_CONFIG;
  }

  try {
    const { data, error } = await client.rpc('get_working_days_config');
    if (error || !data) {
      return cachedConfig ?? DEFAULT_WORKING_DAYS_CONFIG;
    }
    const parsed = parseWorkingDaysConfig(data);
    if (!parsed) {
      return cachedConfig ?? DEFAULT_WORKING_DAYS_CONFIG;
    }
    cachedConfig = parsed;
    cachedAtMs = Date.now();
    notifyListeners(parsed);
    return parsed;
  } catch {
    return cachedConfig ?? DEFAULT_WORKING_DAYS_CONFIG;
  }
}

/**
 * Grava os Dias de Atendimento pela RPC `admin_save_working_days_config`.
 * Somente owner/admin ativo com permissao escreve; qualquer bloqueio do
 * banco vira um Error com a mensagem amigavel retornada pelo PostgreSQL.
 */
export async function saveWorkingDaysConfig(
  days: readonly WorkingDayEntry[],
): Promise<WorkingDaysConfigData> {
  const validationError = validateWorkingDaysForSave(days);
  if (validationError) {
    throw new Error(validationError);
  }

  const client = await resolveClient();
  if (!client) {
    throw new Error('Supabase nao configurado. Nao foi possivel salvar os Dias de Atendimento.');
  }

  const { data, error } = await client.rpc('admin_save_working_days_config', {
    p_days: buildWorkingDaysSavePayload(days),
  });

  if (error) {
    throw new Error(
      error.message ||
        'Nao foi possivel salvar os Dias de Atendimento.',
    );
  }

  if (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    (data as { ok?: unknown }).ok === false
  ) {
    const message =
      typeof (data as { message?: unknown }).message === 'string'
        ? ((data as { message: string }).message as string)
        : 'Nao foi possivel salvar os Dias de Atendimento.';
    throw new Error(message);
  }

  const parsed = parseWorkingDaysConfig(data);
  if (!parsed) {
    throw new Error('Resposta invalida ao salvar os Dias de Atendimento.');
  }

  cachedConfig = parsed;
  cachedAtMs = Date.now();
  notifyListeners(parsed);
  invalidateSmartCache([...WORKING_DAYS_CACHE_INVALIDATION_KEYS], {
    backgroundRefresh: true,
  });
  return parsed;
}
