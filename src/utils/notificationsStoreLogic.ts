/**
 * Lógica pura e determinística do estado reativo central de notificações
 * + sincronização síncrona de caches (`smartDataCache` e `queryCache`).
 *
 * Isolada para permitir testes unitários diretos em `node:test` / `tsx --test`
 * e garantir atualização otimista instantânea (0ms) com rollback seguro em erro.
 */

import { BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY } from '../services/clientPendenciesService';
import {
  isNotificationEffectivelyUnread,
  type MarkNotificationReadResult,
  type NotificationItem,
  type NotificationListResult,
} from '../services/notificationsService';
import {
  getSmartCache,
  patchSmartCacheByPrefix,
  setSmartCache,
} from '../store/smartDataCache';
import { peekCachedValue, writeCachedValue } from './queryCache';

export interface NotificationsStoreState {
  readonly scopeKey: string | null;
  readonly notifications: readonly NotificationItem[];
  readonly unreadCount: number;
  readonly popoverUnreadCount: number;
  readonly readOverrides: Readonly<Record<string, string>>;
  readonly allReadBeforeIso: string | null;
  readonly clearedPopoverAtIso: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly initialized: boolean;
}

export interface NotificationsStoreSnapshot {
  readonly notifications: readonly NotificationItem[];
  readonly unreadCount: number;
  readonly popoverUnreadCount: number;
  readonly readOverrides: Readonly<Record<string, string>>;
  readonly allReadBeforeIso: string | null;
}

export function createEmptyNotificationsStoreState(
  scopeKey: string | null = null,
): NotificationsStoreState {
  return {
    scopeKey,
    notifications: [],
    unreadCount: 0,
    popoverUnreadCount: 0,
    readOverrides: {},
    allReadBeforeIso: null,
    clearedPopoverAtIso: null,
    loading: false,
    refreshing: false,
    initialized: false,
  };
}

export function isItemMarkedReadByOverrides(
  id: string,
  createdAt: string | null | undefined,
  fallbackIsRead: boolean,
  readOverrides: Readonly<Record<string, string>>,
  allReadBeforeIso: string | null,
): boolean {
  if (fallbackIsRead) return true;
  if (Object.prototype.hasOwnProperty.call(readOverrides, id)) return true;
  if (allReadBeforeIso && createdAt) {
    const itemTs = Date.parse(createdAt);
    const markAllTs = Date.parse(allReadBeforeIso);
    if (!Number.isNaN(itemTs) && !Number.isNaN(markAllTs) && itemTs <= markAllTs) {
      return true;
    }
  }
  return false;
}

export function applyReadOverridesToNotificationItem(
  item: NotificationItem,
  readOverrides: Readonly<Record<string, string>>,
  allReadBeforeIso: string | null,
): NotificationItem {
  const overrideReadAt = readOverrides[item.id];
  if (overrideReadAt) {
    if (item.isRead && item.readAt) return item;
    return {
      ...item,
      isRead: true,
      readAt: item.readAt ?? overrideReadAt,
    };
  }
  if (
    !item.isRead &&
    isItemMarkedReadByOverrides(
      item.id,
      item.createdAt,
      item.isRead,
      readOverrides,
      allReadBeforeIso,
    )
  ) {
    return {
      ...item,
      isRead: true,
      readAt: item.readAt ?? allReadBeforeIso,
    };
  }
  return item;
}

export function computeEffectiveUnreadCount(
  items: readonly NotificationItem[],
): number {
  return items.filter(isNotificationEffectivelyUnread).length;
}

export function computeEffectivePopoverUnreadCount(
  items: readonly NotificationItem[],
): number {
  return items.filter(
    (item) => isNotificationEffectivelyUnread(item) && !item.clearedFromPopover,
  ).length;
}

export function takeNotificationsSnapshot(
  state: NotificationsStoreState,
): NotificationsStoreSnapshot {
  return {
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    popoverUnreadCount: state.popoverUnreadCount,
    readOverrides: state.readOverrides,
    allReadBeforeIso: state.allReadBeforeIso,
  };
}

/**
 * Aplica marcação otimista imediata (0ms) de uma notificação específica como visualizada.
 */
export function applyOptimisticMarkNotificationRead(
  state: NotificationsStoreState,
  notificationId: string,
  nowIso: string = new Date().toISOString(),
): {
  readonly nextState: NotificationsStoreState;
  readonly snapshot: NotificationsStoreSnapshot;
  readonly wasUnread: boolean;
} {
  const snapshot = takeNotificationsSnapshot(state);
  const existing = state.notifications.find((item) => item.id === notificationId);
  const alreadyMarkedByOverride = Object.prototype.hasOwnProperty.call(
    state.readOverrides,
    notificationId,
  );

  const wasUnread = existing
    ? isNotificationEffectivelyUnread(existing) && !alreadyMarkedByOverride
    : !alreadyMarkedByOverride;

  const wasUnreadInPopover = existing
    ? isNotificationEffectivelyUnread(existing) &&
      !existing.clearedFromPopover &&
      !alreadyMarkedByOverride
    : wasUnread;

  const nextNotifications = existing
    ? state.notifications.map((item) =>
        item.id === notificationId
          ? {
              ...item,
              isRead: true,
              readAt: item.readAt ?? nowIso,
            }
          : item,
      )
    : state.notifications;

  const nextReadOverrides: Record<string, string> = {
    ...state.readOverrides,
    [notificationId]: state.readOverrides[notificationId] ?? nowIso,
  };

  const nextUnreadCount = wasUnread
    ? Math.max(0, state.unreadCount - 1)
    : state.unreadCount;
  const nextPopoverUnreadCount = wasUnreadInPopover
    ? Math.max(0, state.popoverUnreadCount - 1)
    : Math.min(state.popoverUnreadCount, nextUnreadCount);

  return {
    snapshot,
    wasUnread,
    nextState: {
      ...state,
      notifications: nextNotifications,
      unreadCount: nextUnreadCount,
      popoverUnreadCount: nextPopoverUnreadCount,
      readOverrides: nextReadOverrides,
    },
  };
}

/**
 * Aplica marcação otimista imediata (0ms) de todas as notificações como visualizadas.
 */
export function applyOptimisticMarkAllNotificationsRead(
  state: NotificationsStoreState,
  nowIso: string = new Date().toISOString(),
): {
  readonly nextState: NotificationsStoreState;
  readonly snapshot: NotificationsStoreSnapshot;
} {
  const snapshot = takeNotificationsSnapshot(state);
  const nextReadOverrides: Record<string, string> = { ...state.readOverrides };
  const nextNotifications = state.notifications.map((item) => {
    nextReadOverrides[item.id] = item.readAt ?? nowIso;
    if (item.isRead) return item;
    return {
      ...item,
      isRead: true,
      readAt: item.readAt ?? nowIso,
    };
  });

  return {
    snapshot,
    nextState: {
      ...state,
      notifications: nextNotifications,
      unreadCount: 0,
      popoverUnreadCount: 0,
      readOverrides: nextReadOverrides,
      allReadBeforeIso: nowIso,
    },
  };
}

/**
 * Reconcilia o estado local com o retorno autoritativo do Supabase (`unread_count` + `read_at`).
 */
export function reconcileServerMarkReadResult(
  state: NotificationsStoreState,
  result: MarkNotificationReadResult,
  markAll = false,
): NotificationsStoreState {
  const nextNotifications = state.notifications.map((item) => {
    if (markAll || (result.notificationId && item.id === result.notificationId)) {
      return {
        ...item,
        isRead: true,
        readAt: item.readAt ?? result.readAt,
      };
    }
    return item;
  });

  const nextUnreadCount =
    typeof result.unreadCount === 'number'
      ? Math.max(0, result.unreadCount)
      : state.unreadCount;

  const nextPopoverUnreadCount = markAll
    ? 0
    : Math.min(state.popoverUnreadCount, nextUnreadCount);

  return {
    ...state,
    notifications: nextNotifications,
    unreadCount: nextUnreadCount,
    popoverUnreadCount: nextPopoverUnreadCount,
  };
}

/**
 * Reverte uma atualização otimista em caso de erro real no banco/rede.
 */
export function rollbackNotificationsSnapshot(
  state: NotificationsStoreState,
  snapshot: NotificationsStoreSnapshot,
): NotificationsStoreState {
  return {
    ...state,
    notifications: snapshot.notifications,
    unreadCount: snapshot.unreadCount,
    popoverUnreadCount: snapshot.popoverUnreadCount,
    readOverrides: snapshot.readOverrides,
    allReadBeforeIso: snapshot.allReadBeforeIso,
  };
}

/**
 * Mescla uma lista fresca vinda do banco preservando overrides de leitura ainda em voo.
 */
export function mergeServerNotificationsList(
  state: NotificationsStoreState,
  list: NotificationListResult,
  inFlightReadIds: ReadonlySet<string>,
  inFlightMarkAll: boolean,
): NotificationsStoreState {
  // Retém apenas overrides cujas requisições ainda estão em voo para não mascarar reaberturas legítimas do banco
  const retainedOverrides: Record<string, string> = {};
  for (const id of inFlightReadIds) {
    const ts = state.readOverrides[id];
    if (ts) {
      retainedOverrides[id] = ts;
    }
  }
  const activeAllReadBeforeIso = inFlightMarkAll ? state.allReadBeforeIso : null;

  const projectedItems = list.items.map((item) =>
    applyReadOverridesToNotificationItem(
      item,
      retainedOverrides,
      activeAllReadBeforeIso,
    ),
  );

  // Calcula quantas notificações ainda estão em voo marcando como lida na lista recém-chegada
  let inFlightUnreadAdjustment = 0;
  for (const item of list.items) {
    if (
      isNotificationEffectivelyUnread(item) &&
      (inFlightMarkAll || inFlightReadIds.has(item.id))
    ) {
      inFlightUnreadAdjustment += 1;
    }
  }

  const serverTotalUnread = Math.max(0, list.totalUnreadCount);
  const serverPopoverUnread = Math.max(0, list.unreadPopoverCount);

  const nextUnreadCount = inFlightMarkAll
    ? 0
    : Math.max(0, serverTotalUnread - inFlightUnreadAdjustment);
  const nextPopoverUnreadCount = inFlightMarkAll
    ? 0
    : Math.max(0, Math.min(serverPopoverUnread, nextUnreadCount));

  return {
    ...state,
    notifications: projectedItems,
    unreadCount: nextUnreadCount,
    popoverUnreadCount: nextPopoverUnreadCount,
    readOverrides: retainedOverrides,
    allReadBeforeIso: activeAllReadBeforeIso,
    loading: false,
    refreshing: false,
    initialized: true,
  };
}

interface DashboardCacheShape {
  readonly metrics?: {
    readonly unreadNotificationsCount?: number;
    readonly pendingAlertsCount?: number;
    readonly [key: string]: unknown;
  };
  readonly recentNotifications?: readonly {
    readonly id: string;
    readonly isRead: boolean;
    readonly [key: string]: unknown;
  }[];
  readonly [key: string]: unknown;
}

/**
 * Atualiza sincronamente todas as camadas de cache em memória (`smartDataCache` + `queryCache`)
 * para que alternar entre abas ou recarregar componentes nunca ressuscite `isRead: false` obsoleto.
 */
export function syncNotificationCachesAfterRead(params: {
  readonly isStaff: boolean;
  readonly notificationId?: string | null;
  readonly markAll?: boolean;
  readonly readAt: string;
  readonly unreadCount?: number | null;
}): void {
  const scopePrefix = params.isStaff ? 'notifications:admin:' : 'notifications:client:';
  const markAll = params.markAll === true;
  const targetId = params.notificationId ?? null;

  // 1) Atualiza contador global de boot usado por hooks de sidebar/sino
  if (typeof params.unreadCount === 'number' && Number.isFinite(params.unreadCount)) {
    setSmartCache(
      BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
      Math.max(0, params.unreadCount),
      { realtimeTables: ['notification_events'] },
    );
  } else {
    const prevCount = getSmartCache<number>(BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY);
    if (typeof prevCount === 'number') {
      setSmartCache(
        BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY,
        markAll ? 0 : Math.max(0, prevCount - 1),
        { realtimeTables: ['notification_events'] },
      );
    }
  }

  // 2) Atualiza TODAS as variações de filtro cacheadas de `notifications:{admin|client}:*`
  patchSmartCacheByPrefix<NotificationListResult>(scopePrefix, (prev, key) => {
    if (!prev || !Array.isArray(prev.items)) return undefined;
    const isUnreadFilterKey = key.includes(':unread:');
    let changed = false;

    const updatedItems: NotificationItem[] = [];
    for (const item of prev.items) {
      const shouldMark = markAll || (targetId !== null && item.id === targetId);
      if (shouldMark && !item.isRead) {
        changed = true;
        if (isUnreadFilterKey) {
          // Na aba "Não lidas", remove o item que acabou de ser lido
          continue;
        }
        updatedItems.push({
          ...item,
          isRead: true,
          readAt: item.readAt ?? params.readAt,
        });
      } else {
        updatedItems.push(item);
      }
    }

    if (!changed && typeof params.unreadCount !== 'number') {
      return undefined;
    }

    const nextTotalUnread =
      typeof params.unreadCount === 'number'
        ? Math.max(0, params.unreadCount)
        : markAll
          ? 0
          : Math.max(0, prev.totalUnreadCount - (changed ? 1 : 0));

    return {
      ...prev,
      items: updatedItems,
      total: isUnreadFilterKey ? updatedItems.length : prev.total,
      unreadCount: computeEffectiveUnreadCount(updatedItems),
      unreadPopoverCount: Math.min(
        computeEffectivePopoverUnreadCount(updatedItems),
        nextTotalUnread,
      ),
      totalUnreadCount: nextTotalUnread,
    };
  });

  // 3) No fluxo administrativo, sincroniza também o cache do Dashboard (`finance:dashboard`)
  if (params.isStaff) {
    const cachedDashboard = peekCachedValue<DashboardCacheShape>('finance:dashboard');
    if (cachedDashboard && Array.isArray(cachedDashboard.recentNotifications)) {
      let unreadDelta = 0;
      const nextRecent = cachedDashboard.recentNotifications.map((item) => {
        const shouldMark = markAll || (targetId !== null && item.id === targetId);
        if (shouldMark && !item.isRead) {
          unreadDelta += 1;
          return { ...item, isRead: true };
        }
        return item;
      });

      const prevMetrics = cachedDashboard.metrics ?? {};
      const prevUnreadMetric =
        typeof prevMetrics.unreadNotificationsCount === 'number'
          ? prevMetrics.unreadNotificationsCount
          : 0;
      const nextUnreadMetric =
        typeof params.unreadCount === 'number'
          ? Math.max(0, params.unreadCount)
          : markAll
            ? 0
            : Math.max(0, prevUnreadMetric - unreadDelta);

      const prevPendingAlerts =
        typeof prevMetrics.pendingAlertsCount === 'number'
          ? prevMetrics.pendingAlertsCount
          : 0;
      const nextPendingAlerts =
        unreadDelta > 0
          ? Math.max(0, prevPendingAlerts - unreadDelta)
          : prevPendingAlerts;

      writeCachedValue('finance:dashboard', {
        ...cachedDashboard,
        metrics: {
          ...prevMetrics,
          unreadNotificationsCount: nextUnreadMetric,
          pendingAlertsCount: nextPendingAlerts,
        },
        recentNotifications: nextRecent,
      });
    }
  }
}
