import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import { getSupabaseClient } from '../lib/supabase';
import {
  loadClientDirectMessages,
  subscribeClientMessagesUpdated,
} from '../services/clientMessagesService';
import {
  listMyConversations,
  subscribeDirectMessagesUpdated,
} from '../services/directMessagesService';
import { subscribeNotificationsSync } from '../services/notificationsService';
import { isStaffRole } from '../utils/scheduling';

/**
 * Mantém o contador dourado de mensagens não lidas sincronizado em tempo real
 * na barra lateral (Desktop e Drawer Mobile) tanto para Admin quanto para Cliente.
 */
export function useUnreadClientMessagesCount(
  user: AuthenticatedUserSummary | null,
  adminSessionToken: string | null = null,
): number {
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userId = user?.id ?? null;
  const staff = user ? isStaffRole(user.role) : false;

  const refresh = useCallback(async () => {
    if (!userId) {
      setUnreadCount(0);
      return;
    }
    try {
      const dmRes = await listMyConversations({
        roleHint: staff ? 'staff' : 'client',
        sessionToken: adminSessionToken,
      });
      if (staff) {
        setUnreadCount(dmRes.unreadCount);
        return;
      }
      const portalRes = await loadClientDirectMessages().catch(() => ({
        unreadCount: 0,
      }));
      setUnreadCount(Math.max(dmRes.unreadCount, dmRes.unreadCount + portalRes.unreadCount));
    } catch {
      // mantém último valor estável
    }
  }, [userId, staff, adminSessionToken]);

  useEffect(() => {
    if (!userId) {
      setUnreadCount(0);
      return;
    }

    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void refresh();
      }, 300);
    };

    void refresh();
    const unsubDirect = subscribeDirectMessagesUpdated(scheduleRefresh);
    const unsubMessages = subscribeClientMessagesUpdated(scheduleRefresh);
    const unsubNotifs = subscribeNotificationsSync(scheduleRefresh);

    const client = getSupabaseClient();
    let channel: ReturnType<NonNullable<typeof client>['channel']> | null = null;
    if (client) {
      try {
        const topic = `mq-unread-dm-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        channel = client
          .channel(topic)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'direct_messages' },
            scheduleRefresh,
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'direct_conversations' },
            scheduleRefresh,
          )
          .subscribe();
      } catch (realtimeErr) {
        console.warn(
          '[useUnreadClientMessagesCount] Falha não bloqueante no Realtime:',
          realtimeErr,
        );
        channel = null;
      }
    }

    const interval = window.setInterval(() => {
      void refresh();
    }, 45_000);

    return () => {
      unsubDirect();
      unsubMessages();
      unsubNotifs();
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (client && channel) {
        try {
          void client.removeChannel(channel);
        } catch {
          // ignora falha de limpeza
        }
      }
      window.clearInterval(interval);
    };
  }, [userId, refresh]);

  return unreadCount;
}
