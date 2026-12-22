import { useEffect, useState } from 'react';
import {
  BOOT_OPEN_PENDENCIES_COUNT_KEY,
  CLIENT_PENDENCIES_CACHE_KEY,
  fetchClientPendenciesFast,
  type ClientPendenciesFastResult,
} from '../services/clientPendenciesService';
import {
  getSmartCacheEntry,
  subscribeSmartCache,
} from '../store/smartDataCache';
import { MQ_REALTIME_DOMAIN_EVENT } from './useSmartRealtimeSync';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import { isStaffRole } from '../utils/scheduling';

function readCachedClientPendenciesCount(): number {
  const listEntry = getSmartCacheEntry<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
  );
  if (listEntry?.data) {
    return Math.max(0, listEntry.data.openCount);
  }
  const bootCountEntry = getSmartCacheEntry<number>(
    BOOT_OPEN_PENDENCIES_COUNT_KEY,
  );
  if (typeof bootCountEntry?.data === 'number') {
    return Math.max(0, bootCountEntry.data);
  }
  return 0;
}

/**
 * Contador leve e reativo de pendências abertas para a cliente autenticada.
 * - Lê sincronamente do cache preenchido pelo `get_fast_boot_context()` sem waterfall no boot.
 * - Atualiza instantaneamente quando a tela Pendências resolve/exclui um item ou via Realtime.
 */
export function useClientPendenciesCount(
  user: AuthenticatedUserSummary | null,
): number {
  const isClient = Boolean(user && !isStaffRole(user.role));
  const [count, setCount] = useState<number>(() =>
    isClient ? readCachedClientPendenciesCount() : 0,
  );

  useEffect(() => {
    if (!isClient) {
      setCount(0);
      return;
    }

    let cancelled = false;
    setCount(readCachedClientPendenciesCount());

    const syncFromCache = () => {
      if (!cancelled) {
        setCount(readCachedClientPendenciesCount());
      }
    };

    const unsubList = subscribeSmartCache(
      CLIENT_PENDENCIES_CACHE_KEY,
      syncFromCache,
    );
    const unsubBoot = subscribeSmartCache(
      BOOT_OPEN_PENDENCIES_COUNT_KEY,
      syncFromCache,
    );

    const refreshQuietly = () => {
      void fetchClientPendenciesFast()
        .then((res) => {
          if (!cancelled) {
            setCount(Math.max(0, res.openCount));
          }
        })
        .catch(() => {
          // Mantém último valor em cache
        });
    };

    // Somente dispara consulta inicial leve se o boot ainda não tiver populado nenhum dos dois caches
    const hasBootOrList =
      getSmartCacheEntry<ClientPendenciesFastResult>(
        CLIENT_PENDENCIES_CACHE_KEY,
      ) !== null ||
      getSmartCacheEntry<number>(BOOT_OPEN_PENDENCIES_COUNT_KEY) !== null;

    if (!hasBootOrList) {
      refreshQuietly();
    }

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly domains?: readonly string[] }>)
        .detail;
      const domains = detail?.domains ?? [];
      if (
        domains.length === 0 ||
        domains.includes('appointments') ||
        domains.includes('my_appointments') ||
        domains.includes('pendencies') ||
        domains.includes('client_pendencies')
      ) {
        refreshQuietly();
      }
    };

    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      cancelled = true;
      unsubList();
      unsubBoot();
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [isClient, user?.id]);

  return count;
}
