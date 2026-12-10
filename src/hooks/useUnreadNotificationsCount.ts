import { useCallback, useEffect, useState } from 'react';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import {
  loadNotifications,
  subscribeNotificationsSync,
} from '../services/notificationsService';
import { isStaffRole } from '../utils/scheduling';

/**
 * Mantém o contador total de notificações não lidas sincronizado entre
 * a Sidebar Desktop, o Drawer Mobile e o sino da Topbar.
 */
export function useUnreadNotificationsCount(
  user: AuthenticatedUserSummary | null,
  adminSessionToken?: string | null,
): number {
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const isAuthenticated = Boolean(user?.id);
  const staff = isStaffRole(user?.role);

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
    } catch {
      // Mantém último valor conhecido
    }
  }, [adminSessionToken, isAuthenticated, staff]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    return subscribeNotificationsSync(() => {
      void refresh();
    });
  }, [isAuthenticated, refresh]);

  return unreadCount;
}
