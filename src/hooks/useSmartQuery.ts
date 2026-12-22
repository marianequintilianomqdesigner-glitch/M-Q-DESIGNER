import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_SMART_STALE_TIME_MS,
  getOrCreateSmartInFlight,
  getSmartCacheEntry,
  setSmartCache,
  subscribeSmartCache,
  type SmartCacheScope,
} from '../store/smartDataCache';

export interface UseSmartQueryOptions {
  /** Se false, não dispara fetch automático. Default: true */
  readonly enabled?: boolean;
  /** Tabelas Supabase Realtime que invalidam silenciosamente esta chave. */
  readonly realtimeTables?: readonly string[];
  /** Tempo máximo em ms antes de revalidar silenciosamente em segundo plano. Default: 5 min */
  readonly staleTimeMs?: number;
  /** Escopo de isolamento do cache ('user' por padrão; 'public' para vitrine pública). */
  readonly scope?: SmartCacheScope;
}

export interface UseSmartQueryResult<T> {
  readonly data: T | undefined;
  /** True APENAS na 1ª visita sem cache (!hasLoadedOnce). Usado pelo SmartScreenGate. */
  readonly isInitialLoading: boolean;
  /** True durante atualização silenciosa em segundo plano (NUNCA exibe skeleton). */
  readonly isRefreshing: boolean;
  /** True assim que a tela recebeu dados reais ao menos uma vez (ou leu do cache). */
  readonly hasLoadedOnce: boolean;
  readonly error: string | null;
  /** Refetch manual silencioso (não volta para skeleton se já carregou). */
  readonly refetch: (options?: { readonly force?: boolean }) => Promise<T | undefined>;
  /** Atualiza instantaneamente os dados em memória e no cache global sem flash. */
  readonly mutateLocal: (updater: T | ((prev: T | undefined) => T)) => void;
}

/**
 * Hook padronizado de busca + cache inteligente em memória:
 * - 1ª visita: `isInitialLoading = true` -> exibe Skeleton até resposta real do banco.
 * - 2ª/3ª/N-ésima visita: lê sincronamente do `smartDataCache` -> ZERO skeleton, ZERO refetch redundante.
 * - Quando invalidado via Realtime, versão do banco ou mutação local: atualiza silenciosamente em background.
 */
export function useSmartQuery<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  options?: UseSmartQueryOptions,
): UseSmartQueryResult<T> {
  const enabled = options?.enabled !== false;
  const staleTimeMs = options?.staleTimeMs ?? DEFAULT_SMART_STALE_TIME_MS;
  const scope = options?.scope;
  const realtimeTablesKey = (options?.realtimeTables ?? []).join(',');

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const realtimeTablesRef = useRef<readonly string[]>(
    options?.realtimeTables ?? [],
  );
  realtimeTablesRef.current = options?.realtimeTables ?? [];

  const [state, setState] = useState<{
    readonly key: string;
    readonly data: T | undefined;
    readonly hasLoadedOnce: boolean;
    readonly isRefreshing: boolean;
    readonly error: string | null;
  }>(() => {
    const cached = getSmartCacheEntry<T>(cacheKey);
    if (cached) {
      return {
        key: cacheKey,
        data: cached.data,
        hasLoadedOnce: true,
        isRefreshing: false,
        error: null,
      };
    }
    return {
      key: cacheKey,
      data: undefined,
      hasLoadedOnce: false,
      isRefreshing: false,
      error: null,
    };
  });

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Sincroniza imediatamente quando cacheKey mudar (leitura síncrona do cache sem skeleton)
  if (state.key !== cacheKey) {
    const cached = getSmartCacheEntry<T>(cacheKey);
    setState({
      key: cacheKey,
      data: cached ? cached.data : undefined,
      hasLoadedOnce: Boolean(cached),
      isRefreshing: false,
      error: null,
    });
  }

  const executeFetch = useCallback(
    async (opts?: { readonly force?: boolean }): Promise<T | undefined> => {
      if (!enabled) return getSmartCacheEntry<T>(cacheKey)?.data;

      const cached = getSmartCacheEntry<T>(cacheKey);
      const isFresh =
        cached !== null &&
        !cached.stale &&
        Date.now() - cached.loadedAt < staleTimeMs;

      if (!opts?.force && isFresh) {
        if (mountedRef.current) {
          setState((prev) =>
            prev.key === cacheKey &&
            prev.hasLoadedOnce &&
            prev.data === cached.data
              ? prev
              : {
                  key: cacheKey,
                  data: cached.data,
                  hasLoadedOnce: true,
                  isRefreshing: false,
                  error: null,
                },
          );
        }
        return cached.data;
      }

      if (mountedRef.current && cached) {
        setState((prev) =>
          prev.key === cacheKey
            ? { ...prev, isRefreshing: true, error: null }
            : prev,
        );
      }

      try {
        const result = await getOrCreateSmartInFlight<T>(cacheKey, () =>
          fetcherRef.current(),
        );
        const isUnchanged = (() => {
          if (!cached) return false;
          if (Object.is(cached.data, result)) return true;
          try {
            return JSON.stringify(cached.data) === JSON.stringify(result);
          } catch {
            return false;
          }
        })();
        setSmartCache(cacheKey, result, {
          realtimeTables: realtimeTablesRef.current,
          scope,
        });
        if (mountedRef.current) {
          setState((prev) => {
            if (
              isUnchanged &&
              prev.key === cacheKey &&
              prev.hasLoadedOnce &&
              !prev.isRefreshing &&
              prev.error === null
            ) {
              return prev;
            }
            return {
              key: cacheKey,
              data: isUnchanged && prev.hasLoadedOnce ? prev.data : result,
              hasLoadedOnce: true,
              isRefreshing: false,
              error: null,
            };
          });
        }
        return result;
      } catch (err) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Falha ao carregar dados. Tente novamente.';
        if (mountedRef.current) {
          setState((prev) =>
            prev.key === cacheKey
              ? {
                  ...prev,
                  hasLoadedOnce: prev.hasLoadedOnce,
                  isRefreshing: false,
                  error: message,
                }
              : prev,
          );
        }
        return cached?.data;
      }
    },
    [cacheKey, enabled, scope, staleTimeMs],
  );

  // 1ª carga (quando não há cache) ou revalidação silenciosa (quando marcado como stale)
  useEffect(() => {
    if (!enabled) return;
    const cached = getSmartCacheEntry<T>(cacheKey);
    const shouldFetch =
      !cached || cached.stale || Date.now() - cached.loadedAt >= staleTimeMs;
    if (shouldFetch) {
      void executeFetch({ force: Boolean(cached?.stale) });
    }
  }, [cacheKey, enabled, executeFetch, staleTimeMs, realtimeTablesKey]);

  // Assina atualizações e invalidações do cache global (Realtime, versão do banco, mutações)
  useEffect(() => {
    if (!enabled) return;
    return subscribeSmartCache(cacheKey, (event) => {
      if (!mountedRef.current) return;
      if (event.type === 'updated') {
        const latest = getSmartCacheEntry<T>(cacheKey);
        if (latest) {
          setState({
            key: cacheKey,
            data: latest.data,
            hasLoadedOnce: true,
            isRefreshing: false,
            error: null,
          });
        }
        return;
      }
      if (event.type === 'invalidated' && event.backgroundRefresh !== false) {
        void executeFetch({ force: true });
        return;
      }
      if (event.type === 'cleared') {
        setState({
          key: cacheKey,
          data: undefined,
          hasLoadedOnce: false,
          isRefreshing: false,
          error: null,
        });
      }
    });
  }, [cacheKey, enabled, executeFetch]);

  const mutateLocal = useCallback(
    (updater: T | ((prev: T | undefined) => T)) => {
      const current = getSmartCacheEntry<T>(cacheKey)?.data;
      const next =
        typeof updater === 'function'
          ? (updater as (prev: T | undefined) => T)(current)
          : updater;
      setSmartCache(cacheKey, next, {
        realtimeTables: realtimeTablesRef.current,
        scope,
      });
    },
    [cacheKey, scope],
  );

  const isInitialLoading = enabled && !state.hasLoadedOnce && !state.error;

  return {
    data: state.data,
    isInitialLoading,
    isRefreshing: state.isRefreshing,
    hasLoadedOnce: state.hasLoadedOnce,
    error: state.error,
    refetch: executeFetch,
    mutateLocal,
  };
}
