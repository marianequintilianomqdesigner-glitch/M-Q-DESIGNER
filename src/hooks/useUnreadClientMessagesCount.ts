import { useCallback, useEffect, useState } from 'react';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import {
  loadClientDirectMessages,
  subscribeClientMessagesUpdated,
} from '../services/clientMessagesService';
import { subscribeNotificationsSync } from '../services/notificationsService';
import { isStaffRole } from '../utils/scheduling';

/**
 * Mantém o contador de mensagens/recibos não lidos do Portal da Cliente sincronizado
 * em tempo real na barra lateral (Desktop e Drawer Mobile).
 */
export function useUnreadClientMessagesCount(
  user: AuthenticatedUserSummary | null,
): number {
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const isClient = Boolean(user && !isStaffRole(user.role));

  const refresh = useCallback(async () => {
    if (!isClient) {
      setUnreadCount(0);
      return;
    }
    try {
      const res = await loadClientDirectMessages();
      setUnreadCount(res.unreadCount);
    } catch {
      // mantém último valor estável
    }
  }, [isClient]);

  useEffect(() => {
    if (!isClient) {
      setUnreadCount(0);
      return;
    }

    void refresh();
    const unsubMessages = subscribeClientMessagesUpdated(() => {
      void refresh();
    });
    const unsubNotifs = subscribeNotificationsSync(() => {
      void refresh();
    });
    const interval = window.setInterval(() => {
      void refresh();
    }, 45_000);

    return () => {
      unsubMessages();
      unsubNotifs();
      window.clearInterval(interval);
    };
  }, [isClient, refresh]);

  return unreadCount;
}
