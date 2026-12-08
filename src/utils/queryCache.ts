interface CacheEntry<T> {
  readonly value: T;
  readonly updatedAt: number;
}

const memoryStore = new Map<string, CacheEntry<unknown>>();
const inFlightRequests = new Map<string, Promise<unknown>>();

/**
 * Lê um valor do cache em memória se ainda estiver dentro do tempo de validade (`maxAgeMs`).
 * Retorna `undefined` quando ausente ou expirado.
 */
export function readCachedValue<T>(key: string, maxAgeMs: number): T | undefined {
  const entry = memoryStore.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.updatedAt > maxAgeMs) {
    return undefined;
  }
  return entry.value as T;
}

/**
 * Lê o último valor armazenado mesmo se já estiver expirado (útil para renderização
 * instantânea stale-while-revalidate enquanto a atualização ocorre em segundo plano).
 */
export function peekCachedValue<T>(key: string): T | undefined {
  const entry = memoryStore.get(key);
  return entry ? (entry.value as T) : undefined;
}

/**
 * Grava um valor no cache em memória.
 */
export function writeCachedValue<T>(key: string, value: T): T {
  memoryStore.set(key, { value, updatedAt: Date.now() });
  return value;
}

/**
 * Executa busca com deduplicação de requisições concorrentes e cache de curta duração.
 * Se já houver uma requisição igual em andamento, reutiliza a mesma Promise.
 */
export async function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { readonly ttlMs?: number; readonly forceRefresh?: boolean } = {},
): Promise<T> {
  const ttlMs = options.ttlMs ?? 20_000;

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
export function invalidateQueryCache(prefix?: string): void {
  if (!prefix) {
    memoryStore.clear();
    return;
  }
  for (const key of memoryStore.keys()) {
    if (key.startsWith(prefix)) {
      memoryStore.delete(key);
    }
  }
}
