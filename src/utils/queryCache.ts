interface CacheEntry<T> {
  readonly value: T;
  readonly updatedAt: number;
  readonly stale?: boolean;
}

const memoryStore = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const invalidationHooks = new Set<(prefix?: string) => void>();

/**
 * Permite que o `smartDataCache` escute invalidações disparadas pelos serviços legados
 * (`invalidateSchedulingCaches`, `invalidateFinanceCaches`, etc.) sem criar ciclo de import.
 */
export function registerQueryCacheInvalidationHook(
  hook: (prefix?: string) => void,
): () => void {
  invalidationHooks.add(hook);
  return () => {
    invalidationHooks.delete(hook);
  };
}

/**
 * Lê um valor do cache em memória se ainda estiver fresco (`!stale` e dentro de `maxAgeMs`).
 * Retorna `undefined` quando ausente, expirado ou marcado como stale.
 */
export function readCachedValue<T>(key: string, maxAgeMs: number): T | undefined {
  const entry = memoryStore.get(key);
  if (!entry || entry.stale) return undefined;
  if (Date.now() - entry.updatedAt > maxAgeMs) {
    return undefined;
  }
  return entry.value as T;
}

/**
 * Lê o último valor armazenado mesmo se já estiver expirado ou stale (renderização instantânea
 * stale-while-revalidate sem skeleton enquanto a atualização ocorre em segundo plano).
 */
export function peekCachedValue<T>(key: string): T | undefined {
  const entry = memoryStore.get(key);
  return entry ? (entry.value as T) : undefined;
}

/**
 * Indica se já existe um valor fresco em cache para evitar refetch redundante ao retornar à tela.
 */
export function isCachedValueFresh(key: string, maxAgeMs = 5 * 60_000): boolean {
  return readCachedValue(key, maxAgeMs) !== undefined;
}

/**
 * Grava um valor fresco no cache em memória.
 */
export function writeCachedValue<T>(key: string, value: T): T {
  memoryStore.set(key, { value, updatedAt: Date.now(), stale: false });
  return value;
}

/**
 * Marca entradas como stale SEM apagá-las da memória (mantém renderização instantânea
 * na tela e permite revalidação silenciosa em segundo plano).
 */
export function markQueryCacheStale(prefix?: string): void {
  for (const [key, entry] of memoryStore.entries()) {
    if (!prefix || key.startsWith(prefix)) {
      memoryStore.set(key, { ...entry, stale: true });
    }
  }
}

/**
 * Executa busca com deduplicação de requisições concorrentes e cache em memória.
 * TTL padrão de 5 minutos (invalidado em tempo real via Realtime, versão do banco e mutações).
 */
export async function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { readonly ttlMs?: number; readonly forceRefresh?: boolean } = {},
): Promise<T> {
  const ttlMs = options.ttlMs ?? 5 * 60_000;

  if (!options.forceRefresh) {
    const fresh = readCachedValue<T>(key, ttlMs);
    if (fresh !== undefined) {
      return fresh;
    }
  }

  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const pending = fetcher()
    .then((result) => writeCachedValue(key, result))
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, pending);
  return pending;
}

/**
 * Invalida chaves por prefixo (ou limpa todo o cache quando omitido).
 */
export function invalidateQueryCache(
  prefix?: string,
  options?: { readonly silent?: boolean },
): void {
  if (!prefix) {
    memoryStore.clear();
    inFlightRequests.clear();
  } else {
    for (const key of memoryStore.keys()) {
      if (key.startsWith(prefix)) {
        memoryStore.delete(key);
      }
    }
  }

  if (!options?.silent) {
    for (const hook of invalidationHooks) {
      try {
        hook(prefix);
      } catch {
        // Isola falhas de assinantes
      }
    }
  }
}
