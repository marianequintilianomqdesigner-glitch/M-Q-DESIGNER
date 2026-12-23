/**
 * Contexto Reativo Central de Notificações — Única Fonte de Verdade.
 *
 * Sincroniza instantaneamente (0ms) todos os pontos de exibição e clique:
 * - Barra Lateral (página completa de Notificações + badge do menu lateral)
 * - Sino do cabeçalho (badge + popover rápido)
 * - Tela Inicial do Administrador ("Notificações Recentes")
 * - Tela / Modal de Detalhes da Notificação (rede de segurança)
 *
 * Isolamento absoluto:
 * - Escopo estrito `${user.role}:${user.id}` — reseta 100% ao trocar de conta/papel
 *   ou ao disparar `clearAllPrivateSessionData()`.
 * - Cliente NUNCA chama RPCs administrativas (`admin_mark_notifications_read`).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import { isStaffRole } from '../utils/scheduling';
import { BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY } from '../services/clientPendenciesService';
import {
  clearNotificationsPanel,
  loadNotifications,
  markNotificationReadDetailed,
  NotificationReadError,
  subscribeNotificationsSync,
  type NotificationItem,
} from '../services/notificationsService';
import {
  getSmartCache,
  setSmartCache,
  subscribeSmartCache,
} from '../store/smartDataCache';
import {
  applyOptimisticMarkAllNotificationsRead,
  applyOptimisticMarkNotificationRead,
  applyReadOverridesToNotificationItem,
  createEmptyNotificationsStoreState,
  isItemMarkedReadByOverrides,
  mergeServerNotificationsList,
  reconcileServerMarkReadResult,
  rollbackNotificationsSnapshot,
  syncNotificationCachesAfterRead,
  type NotificationsStoreState,
} from '../utils/notificationsStoreLogic';
import {
  isClientAllowedNotification,
  subscribePrivateSessionCleared,
} from '../utils/sessionIsolation';
import { toast } from '../utils/toastBus';

export interface NotificationsContextValue {
  readonly scopeKey: string | null;
  readonly isStaff: boolean;
  readonly notifications: readonly NotificationItem[];
  readonly popoverNotifications: readonly NotificationItem[];
  readonly unreadCount: number;
  readonly popoverUnreadCount: number;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly initialized: boolean;
  readonly isNotificationRead: (
    id: string,
    fallbackIsRead?: boolean,
    createdAt?: string | null,
  ) => boolean;
  readonly applyReadStateToItems: <T extends NotificationItem>(
    items: readonly T[],
  ) => T[];
  readonly markNotificationAsRead: (notificationId: string) => Promise<boolean>;
  readonly markAllNotificationsAsRead: () => Promise<boolean>;
  readonly openNotification: (
    itemOrId: NotificationItem | string,
    onNavigate?: (notificationId: string) => void,
  ) => void;
  readonly clearQuickPanel: () => Promise<number>;
  readonly refreshNotifications: (options?: {
    readonly silent?: boolean;
  }) => Promise<void>;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(
  null,
);

interface NotificationsProviderProps {
  readonly user: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly children: ReactNode;
}

export function NotificationsProvider({
  user,
  adminSessionToken = null,
  children,
}: NotificationsProviderProps) {
  const userId = user?.id ?? null;
  const userRole = user?.role ?? null;
  const isStaff = Boolean(userRole && isStaffRole(userRole));
  const scopeKey = userId && userRole ? `${userRole}:${userId}` : null;

  const [state, setState] = useState<NotificationsStoreState>(() => {
    const empty = createEmptyNotificationsStoreState(scopeKey);
    const bootUnread = getSmartCache<number>(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY);
    if (typeof bootUnread === 'number' && Number.isFinite(bootUnread)) {
      return {
        ...empty,
        unreadCount: Math.max(0, bootUnread),
        popoverUnreadCount: Math.max(0, bootUnread),
      };
    }
    return empty;
  });

  const stateRef = useRef<NotificationsStoreState>(state);
  stateRef.current = state;

  const scopeKeyRef = useRef<string | null>(scopeKey);
  scopeKeyRef.current = scopeKey;

  const inFlightReadIdsRef = useRef<Set<string>>(new Set());
  const inFlightMarkAllRef = useRef<boolean>(false);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);

  const actor = useMemo(
    () => ({
      isStaff,
      sessionToken: isStaff ? adminSessionToken : null,
      userId,
    }),
    [adminSessionToken, isStaff, userId],
  );

  const resetStoreState = useCallback((nextScope: string | null) => {
    inFlightReadIdsRef.current.clear();
    inFlightMarkAllRef.current = false;
    refreshInFlightRef.current = null;
    const empty = createEmptyNotificationsStoreState(nextScope);
    stateRef.current = empty;
    setState(empty);
  }, []);

  const refreshNotifications = useCallback(
    async (options?: { readonly silent?: boolean }): Promise<void> => {
      const currentScope = scopeKeyRef.current;
      if (!currentScope || !userId) {
        resetStoreState(null);
        return;
      }

      if (refreshInFlightRef.current) {
        return refreshInFlightRef.current;
      }

      const silent = options?.silent === true;
      setState((prev) => ({
        ...prev,
        loading: !prev.initialized && !silent,
        refreshing: prev.initialized && !silent,
      }));

      const run = (async () => {
        try {
          const result = await loadNotifications(actor, {
            scope: 'full',
            filter: 'all',
            category: 'all',
            limit: 50,
          });

          // Aborta se a sessão/conta mudou durante a requisição (isolamento estrito)
          if (scopeKeyRef.current !== currentScope) return;

          const safeItems = isStaff
            ? result.items
            : result.items.filter((item) =>
                isClientAllowedNotification(item, userId),
              );

          const normalizedResult = isStaff
            ? result
            : {
                ...result,
                items: safeItems,
              };

          setState((prev) => {
            const merged = mergeServerNotificationsList(
              prev,
              normalizedResult,
              inFlightReadIdsRef.current,
              inFlightMarkAllRef.current,
            );
            setSmartCache(
              BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
              merged.unreadCount,
              { realtimeTables: ['notification_events'] },
            );
            return merged;
          });
        } catch {
          if (scopeKeyRef.current !== currentScope) return;
          setState((prev) => ({
            ...prev,
            loading: false,
            refreshing: false,
            initialized: true,
          }));
        } finally {
          refreshInFlightRef.current = null;
        }
      })();

      refreshInFlightRef.current = run;
      return run;
    },
    [actor, isStaff, resetStoreState, userId],
  );

  // Reseta 100% do estado ao trocar de conta/papel ou quando clearAllPrivateSessionData() disparar
  useEffect(() => {
    resetStoreState(scopeKey);
    if (!scopeKey) return;

    const bootUnread = getSmartCache<number>(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY);
    if (typeof bootUnread === 'number' && Number.isFinite(bootUnread)) {
      setState((prev) => ({
        ...prev,
        unreadCount: Math.max(0, bootUnread),
        popoverUnreadCount: Math.max(0, bootUnread),
      }));
    }

    void refreshNotifications({ silent: false });
  }, [scopeKey, resetStoreState, refreshNotifications]);

  // Escuta limpeza atômica de sessão privada (logout / troca de conta)
  useEffect(() => {
    return subscribePrivateSessionCleared(() => {
      resetStoreState(null);
    });
  }, [resetStoreState]);

  // Escuta eventos globais de sincronização (Realtime + outras abas)
  useEffect(() => {
    if (!scopeKey) return undefined;

    const unsubscribeSync = subscribeNotificationsSync(() => {
      // Evita refetch redundante se uma marcação de leitura está exatamente em voo
      if (inFlightReadIdsRef.current.size > 0 || inFlightMarkAllRef.current) {
        return;
      }
      void refreshNotifications({ silent: true });
    });

    const unsubscribeBootCount = subscribeSmartCache(
      BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
      (event) => {
        if (event.type === 'cleared') {
          resetStoreState(null);
          return;
        }
        const nextBoot = getSmartCache<number>(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY);
        if (typeof nextBoot === 'number' && Number.isFinite(nextBoot)) {
          setState((prev) =>
            prev.unreadCount === Math.max(0, nextBoot)
              ? prev
              : {
                  ...prev,
                  unreadCount: Math.max(0, nextBoot),
                  popoverUnreadCount: Math.min(
                    prev.popoverUnreadCount,
                    Math.max(0, nextBoot),
                  ),
                },
          );
        }
      },
    );

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshNotifications({ silent: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      unsubscribeSync();
      unsubscribeBootCount();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [scopeKey, refreshNotifications, resetStoreState]);

  const markNotificationAsRead = useCallback(
    async (notificationId: string): Promise<boolean> => {
      const cleanId = notificationId?.trim();
      const currentScope = scopeKeyRef.current;
      if (!cleanId || !currentScope) return false;

      // Idempotência: se já está em voo para o mesmo ID, não duplica RPC
      if (inFlightReadIdsRef.current.has(cleanId)) {
        return true;
      }

      const nowIso = new Date().toISOString();
      const { nextState, snapshot, wasUnread } =
        applyOptimisticMarkNotificationRead(stateRef.current, cleanId, nowIso);

      // Se já estava marcada localmente como lida e já carregamos do servidor, evita escrita redundante
      const existingItem = stateRef.current.notifications.find(
        (item) => item.id === cleanId,
      );
      if (existingItem && existingItem.isRead && !wasUnread) {
        return true;
      }

      inFlightReadIdsRef.current.add(cleanId);

      // Atualização otimista síncrona (0ms) na UI e nos caches de todas as telas
      stateRef.current = nextState;
      setState(nextState);
      syncNotificationCachesAfterRead({
        isStaff,
        notificationId: cleanId,
        markAll: false,
        readAt: nowIso,
        unreadCount: nextState.unreadCount,
      });

      try {
        const result = await markNotificationReadDetailed(actor, {
          id: cleanId,
          markAll: false,
        });

        if (scopeKeyRef.current !== currentScope) {
          return true;
        }

        const reconciled = reconcileServerMarkReadResult(
          stateRef.current,
          result,
          false,
        );
        stateRef.current = reconciled;
        setState(reconciled);
        syncNotificationCachesAfterRead({
          isStaff,
          notificationId: cleanId,
          markAll: false,
          readAt: result.readAt,
          unreadCount:
            typeof result.unreadCount === 'number'
              ? result.unreadCount
              : reconciled.unreadCount,
        });
        return true;
      } catch (err) {
        const errorCode =
          err instanceof NotificationReadError ? err.code : 'UNKNOWN_ERROR';
        const errorMessage =
          err instanceof Error
            ? err.message
            : 'Não foi possível marcar a notificação como visualizada.';
        console.error(
          '[NotificationsContext] Rollback ao marcar notificação como lida:',
          {
            code: errorCode,
            message: errorMessage,
            notificationId: cleanId,
            isStaff,
          },
        );

        if (scopeKeyRef.current === currentScope) {
          const rolledBack = rollbackNotificationsSnapshot(
            stateRef.current,
            snapshot,
          );
          stateRef.current = rolledBack;
          setState(rolledBack);
          setSmartCache(
            BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
            rolledBack.unreadCount,
            { realtimeTables: ['notification_events'] },
          );
          toast.error(
            'Não foi possível salvar a visualização da notificação. Tente novamente.',
            { durationMs: 4200 },
          );
        }
        return false;
      } finally {
        inFlightReadIdsRef.current.delete(cleanId);
      }
    },
    [actor, isStaff],
  );

  const markAllNotificationsAsRead = useCallback(async (): Promise<boolean> => {
    const currentScope = scopeKeyRef.current;
    if (!currentScope) return false;
    if (inFlightMarkAllRef.current) return true;

    const nowIso = new Date().toISOString();
    const { nextState, snapshot } = applyOptimisticMarkAllNotificationsRead(
      stateRef.current,
      nowIso,
    );

    inFlightMarkAllRef.current = true;
    stateRef.current = nextState;
    setState(nextState);
    syncNotificationCachesAfterRead({
      isStaff,
      notificationId: null,
      markAll: true,
      readAt: nowIso,
      unreadCount: 0,
    });

    try {
      const result = await markNotificationReadDetailed(actor, {
        id: null,
        markAll: true,
      });

      if (scopeKeyRef.current !== currentScope) {
        return true;
      }

      const reconciled = reconcileServerMarkReadResult(
        stateRef.current,
        result,
        true,
      );
      stateRef.current = reconciled;
      setState(reconciled);
      syncNotificationCachesAfterRead({
        isStaff,
        notificationId: null,
        markAll: true,
        readAt: result.readAt,
        unreadCount:
          typeof result.unreadCount === 'number' ? result.unreadCount : 0,
      });
      return true;
    } catch (err) {
      const errorCode =
        err instanceof NotificationReadError ? err.code : 'UNKNOWN_ERROR';
      const errorMessage =
        err instanceof Error
          ? err.message
          : 'Não foi possível marcar todas as notificações como visualizadas.';
      console.error(
        '[NotificationsContext] Rollback ao marcar todas como lidas:',
        {
          code: errorCode,
          message: errorMessage,
          isStaff,
        },
      );

      if (scopeKeyRef.current === currentScope) {
        const rolledBack = rollbackNotificationsSnapshot(
          stateRef.current,
          snapshot,
        );
        stateRef.current = rolledBack;
        setState(rolledBack);
        setSmartCache(
          BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
          rolledBack.unreadCount,
          { realtimeTables: ['notification_events'] },
        );
        toast.error(
          'Não foi possível marcar todas as notificações como visualizadas.',
          { durationMs: 4200 },
        );
      }
      return false;
    } finally {
      inFlightMarkAllRef.current = false;
    }
  }, [actor, isStaff]);

  const openNotification = useCallback(
    (
      itemOrId: NotificationItem | string,
      onNavigate?: (notificationId: string) => void,
    ) => {
      const id =
        typeof itemOrId === 'string' ? itemOrId.trim() : itemOrId.id.trim();
      if (!id) return;

      const isAlreadyRead =
        typeof itemOrId === 'string'
          ? isItemMarkedReadByOverrides(
              id,
              null,
              false,
              stateRef.current.readOverrides,
              stateRef.current.allReadBeforeIso,
            ) &&
            Boolean(
              stateRef.current.notifications.find((n) => n.id === id)?.isRead,
            )
          : isItemMarkedReadByOverrides(
              itemOrId.id,
              itemOrId.createdAt,
              itemOrId.isRead,
              stateRef.current.readOverrides,
              stateRef.current.allReadBeforeIso,
            );

      if (!isAlreadyRead) {
        void markNotificationAsRead(id);
      }

      onNavigate?.(id);
    },
    [markNotificationAsRead],
  );

  const clearQuickPanel = useCallback(async (): Promise<number> => {
    const currentScope = scopeKeyRef.current;
    if (!currentScope) return 0;

    const prevState = stateRef.current;
    const nowIso = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      notifications: prev.notifications.map((item) => ({
        ...item,
        clearedFromPopover: true,
      })),
      popoverUnreadCount: 0,
      clearedPopoverAtIso: nowIso,
    }));

    try {
      const cleared = await clearNotificationsPanel(actor);
      return cleared;
    } catch (err) {
      if (scopeKeyRef.current === currentScope) {
        setState(prevState);
      }
      throw err;
    }
  }, [actor]);

  const isNotificationRead = useCallback(
    (
      id: string,
      fallbackIsRead = false,
      createdAt?: string | null,
    ): boolean => {
      const inStore = state.notifications.find((item) => item.id === id);
      return isItemMarkedReadByOverrides(
        id,
        createdAt ?? inStore?.createdAt ?? null,
        Boolean(fallbackIsRead || inStore?.isRead),
        state.readOverrides,
        state.allReadBeforeIso,
      );
    },
    [state.allReadBeforeIso, state.notifications, state.readOverrides],
  );

  const applyReadStateToItems = useCallback(
    <T extends NotificationItem>(items: readonly T[]): T[] =>
      items.map((item) => {
        const projected = applyReadOverridesToNotificationItem(
          item,
          state.readOverrides,
          state.allReadBeforeIso,
        );
        return projected as T;
      }),
    [state.allReadBeforeIso, state.readOverrides],
  );

  const popoverNotifications = useMemo(
    () => state.notifications.filter((item) => !item.clearedFromPopover),
    [state.notifications],
  );

  const value = useMemo<NotificationsContextValue>(
    () => ({
      scopeKey,
      isStaff,
      notifications: state.notifications,
      popoverNotifications,
      unreadCount: state.unreadCount,
      popoverUnreadCount: state.popoverUnreadCount,
      loading: state.loading,
      refreshing: state.refreshing,
      initialized: state.initialized,
      isNotificationRead,
      applyReadStateToItems,
      markNotificationAsRead,
      markAllNotificationsAsRead,
      openNotification,
      clearQuickPanel,
      refreshNotifications,
    }),
    [
      applyReadStateToItems,
      clearQuickPanel,
      isNotificationRead,
      isStaff,
      markAllNotificationsAsRead,
      markNotificationAsRead,
      openNotification,
      popoverNotifications,
      refreshNotifications,
      scopeKey,
      state.initialized,
      state.loading,
      state.notifications,
      state.popoverUnreadCount,
      state.refreshing,
      state.unreadCount,
    ],
  );

  return (
    <NotificationsContext.Provider value={value}>
      {children}
    </NotificationsContext.Provider>
  );
}

export function useNotifications(): NotificationsContextValue {
  const ctx = useContext(NotificationsContext);
  if (!ctx) {
    throw new Error(
      'useNotifications deve ser utilizado dentro de um NotificationsProvider.',
    );
  }
  return ctx;
}

export function useOptionalNotifications(): NotificationsContextValue | null {
  return useContext(NotificationsContext);
}
