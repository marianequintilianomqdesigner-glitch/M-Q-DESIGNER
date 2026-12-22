import { useCallback, useEffect, useState } from 'react';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import { BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY } from '../services/clientPendenciesService';
import {
  loadNotifications,
  subscribeNotificationsSync,
} from '../services/notificationsService';
import {
  getSmartCacheEntry,
  setSmartCache,
  subscribeSmartCache,
} from '../store/smartDataCache';
import { isStaffRole } from '../utils/scheduling';

const BOOT_COUNT_FRESH_WINDOW_MS = 30_000;

/**
 * Mantém o contador total de notificações não lidas sincronizado entre
 * a Sidebar Desktop, o Drawer Mobile e o sino da Topbar.
 * Lê sincronamente do cache preenchido pelo `get_fast_boot_context()` para evitar
 * waterfall de rede extra no carregamento inicial.
 */
export function useUnreadNotificationsCount(
  user: AuthenticatedUserSummary | null,
  adminSessionToken?: string | null,
): number {
  const isAuthenticated = Boolean(user?.id);
  const staff = isStaffRole(user?.role);

  const [unreadCount, setUnreadCount] = useState<number>(() => {
    if (!isAuthenticated) return 0;
    const bootEntry = getSmartCacheEntry<number>(
      BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
    );
    return typeof bootEntry?.data === 'number' ? Math.max(0, bootEntry.data) : 0;
  });

  const refresh = useCallback(async () => {
    if (!isAuthenticated) {
      setUnreadCount(0);
      return;
    }
    try {
      const result = await loadNotifications(
        { isStaff: staff, sessionToken: adminSessionToken ?? null },
        { scope: 'full', filter: 'unread', limit: 1 },
      );
      setUnreadCount(result.totalUnreadCount);
      setSmartCache(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY, result.totalUnreadCount);
    } catch {
      // Mantém último valor conhecido
    }
  }, [adminSessionToken, isAuthenticated, staff]);

  useEffect(() => {
    if (!isAuthenticated) {
      setUnreadCount(0);
      return;
    }

    const bootEntry = getSmartCacheEntry<number>(
      BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
    );
    if (
      bootEntry &&
      typeof bootEntry.data === 'number' &&
      !bootEntry.stale &&
      Date.now() - bootEntry.loadedAt < BOOT_COUNT_FRESH_WINDOW_MS
    ) {
      setUnreadCount(Math.max(0, bootEntry.data));
      return;
    }

    void refresh();
  }, [isAuthenticated, refresh]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const unsubscribeBootCache = subscribeSmartCache(
      BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
      () => {
        const latest = getSmartCacheEntry<number>(
          BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
        );
        if (latest && typeof latest.data === 'number') {
          setUnreadCount(Math.max(0, latest.data));
        }
      },
    );
    const unsubscribeSync = subscribeNotificationsSync(() => {
      void refresh();
    });
    const onFocus = () => {
      void refresh();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribeBootCache();
      unsubscribeSync();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isAuthenticated, refresh]);

  return unreadCount;
}
