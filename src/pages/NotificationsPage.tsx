import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SmartScreenGate,
  TableListSkeleton,
} from '../components/ui/ScreenSkeleton';
import {
  getSmartCacheEntry,
  setSmartCache,
} from '../store/smartDataCache';
import { MQ_REALTIME_DOMAIN_EVENT } from '../hooks/useSmartRealtimeSync';
import { useAutoDismiss } from '../hooks/useAutoDismiss';
import {
  Archive,
  Bell,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCheck,
  ChevronRight,
  ClockAlert,
  Link2,
  Package,
  ReceiptText,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useOptionalNotifications } from '../contexts/NotificationsContext';
import {
  EMPTY_NOTIFICATION_LIST,
  isClientAllowedNotification,
  isNotificationAutoResolved,
  loadNotifications,
  markNotificationRead,
  subscribeNotificationsSync,
  type NotificationFilter,
  type NotificationItem,
  type NotificationListResult,
} from '../services/notificationsService';
import { subscribePrivateSessionCleared } from '../utils/sessionIsolation';
import {
  ADMIN_NOTIFICATION_CATEGORIES,
  CLIENT_NOTIFICATION_CATEGORIES,
  classifyNotificationDetailKind,
  formatManausDateTimeBR,
  formatNotificationRelativeTime,
  getClientSignupNotificationBadge,
  getNotificationCategoryLabel,
  getNotificationSeverityMeta,
} from '../utils/archivesNotifications';
import {
  resolveNotificationDisplayMessage,
  resolvePreClientCode,
} from '../utils/notificationMetadataFormatter';

export interface NotificationsPageFilters {
  readonly filter: NotificationFilter;
  readonly category: string;
  readonly search: string;
}

export const DEFAULT_NOTIFICATIONS_PAGE_FILTERS: NotificationsPageFilters = {
  filter: 'all',
  category: 'all',
  search: '',
};

export interface NotificationsPageProps {
  readonly isStaff: boolean;
  readonly sessionToken?: string | null;
  readonly filters?: NotificationsPageFilters;
  readonly onFiltersChange?: (next: NotificationsPageFilters) => void;
  readonly openPendenciesCount?: number;
  readonly onOpenPendencies?: () => void;
  readonly onOpenDetail: (notificationId: string) => void;
}

function renderNotificationIcon(item: NotificationItem) {
  const kind = classifyNotificationDetailKind(item.eventType, item.category);
  switch (kind) {
    case 'new_booking':
      return <CalendarCheck size={16} className="text-emerald-300" aria-hidden="true" />;
    case 'cancellation':
      return <XCircle size={16} className="text-red-300" aria-hidden="true" />;
    case 'reschedule':
      return <CalendarClock size={16} className="text-sky-300" aria-hidden="true" />;
    case 'late_renewal':
      return <ClockAlert size={16} className="text-amber-300" aria-hidden="true" />;
    case 'payment_receipt':
      return <ReceiptText size={16} className="text-mq-gold" aria-hidden="true" />;
    case 'inventory_low_stock':
      return <Package size={16} className="text-amber-300" aria-hidden="true" />;
    case 'review_loyalty':
      return <Sparkles size={16} className="text-mq-gold" aria-hidden="true" />;
    case 'client_signup_normal':
      return <UserPlus size={16} className="text-sky-300" aria-hidden="true" />;
    case 'preregistration':
      return <Link2 size={16} className="text-mq-gold" aria-hidden="true" />;
    case 'archive_lgpd':
      return <Archive size={16} className="text-mq-gold" aria-hidden="true" />;
    default:
      return <Bell size={16} className="text-mq-muted" aria-hidden="true" />;
  }
}

export function NotificationsPage({
  isStaff,
  sessionToken = null,
  filters: controlledFilters,
  onFiltersChange,
  openPendenciesCount = 0,
  onOpenPendencies,
  onOpenDetail,
}: NotificationsPageProps) {
  const notificationsCtx = useOptionalNotifications();
  const [internalFilters, setInternalFilters] =
    useState<NotificationsPageFilters>(DEFAULT_NOTIFICATIONS_PAGE_FILTERS);

  const activeFilters = controlledFilters ?? internalFilters;
  const updateFilters = useCallback(
    (patch: Partial<NotificationsPageFilters>) => {
      const next: NotificationsPageFilters = { ...activeFilters, ...patch };
      if (onFiltersChange) {
        onFiltersChange(next);
      } else {
        setInternalFilters(next);
      }
    },
    [activeFilters, onFiltersChange],
  );

  const [debouncedSearch, setDebouncedSearch] = useState<string>(
    activeFilters.search,
  );
  const notifCacheKey = `notifications:${isStaff ? 'admin' : 'client'}:${activeFilters.filter}:${activeFilters.category}:${debouncedSearch}`;
  const cachedNotifs = getSmartCacheEntry<NotificationListResult>(notifCacheKey);
  const [result, setResult] = useState<NotificationListResult>(
    () => cachedNotifs?.data ?? EMPTY_NOTIFICATION_LIST,
  );
  const [loading, setLoading] = useState<boolean>(() => !cachedNotifs);
  const hasLoadedOnceRef = useRef<boolean>(Boolean(cachedNotifs));
  const [markingAll, setMarkingAll] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(error, () => setError(null), 6000);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(activeFilters.search.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [activeFilters.search]);

  const categoryOptions = useMemo(
    () =>
      isStaff
        ? ADMIN_NOTIFICATION_CATEGORIES
        : CLIENT_NOTIFICATION_CATEGORIES,
    [isStaff],
  );

  const fetchFullList = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const data = await loadNotifications(
          { isStaff, sessionToken },
          {
            scope: 'full',
            filter: activeFilters.filter,
            category: activeFilters.category,
            search: debouncedSearch || undefined,
            limit: 100,
          },
        );
        const safeData: NotificationListResult = isStaff
          ? data
          : (() => {
              const allowed = data.items.filter((item) =>
                isClientAllowedNotification(item),
              );
              return {
                ...data,
                items: allowed,
                total: allowed.length,
              };
            })();
        hasLoadedOnceRef.current = true;
        setResult(safeData);
        setSmartCache(notifCacheKey, safeData, {
          realtimeTables: isStaff
            ? ['notification_events', 'admin_pendencies']
            : ['notification_events'],
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar suas notificações.',
        );
      } finally {
        setLoading(false);
      }
    },
    [
      activeFilters.category,
      activeFilters.filter,
      debouncedSearch,
      isStaff,
      notifCacheKey,
      sessionToken,
    ],
  );

  useEffect(() => {
    return subscribePrivateSessionCleared(() => {
      hasLoadedOnceRef.current = false;
      setResult(EMPTY_NOTIFICATION_LIST);
      setLoading(true);
    });
  }, []);

  useEffect(() => {
    const existing = getSmartCacheEntry<NotificationListResult>(notifCacheKey);
    if (existing) {
      hasLoadedOnceRef.current = true;
      setResult(existing.data);
      setLoading(false);
      if (existing.stale) {
        void fetchFullList(true);
      }
      return;
    }
    void fetchFullList(false);
  }, [fetchFullList, notifCacheKey]);

  useEffect(() => {
    const unsubscribeSync = subscribeNotificationsSync(() => {
      void fetchFullList(true);
    });
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some((k) => k.startsWith('notifications'))
      ) {
        void fetchFullList(true);
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      unsubscribeSync();
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [fetchFullList]);

  // Projeta imediatamente qualquer marcação de leitura feita no Sino, Tela Inicial ou Detalhes
  const displayedItems = useMemo(() => {
    const projected = notificationsCtx
      ? notificationsCtx.applyReadStateToItems(result.items)
      : result.items;
    if (activeFilters.filter === 'unread') {
      return projected.filter(
        (item) => !item.isRead && !isNotificationAutoResolved(item),
      );
    }
    return projected;
  }, [activeFilters.filter, notificationsCtx, result.items]);

  const displayedTotalUnreadCount =
    notificationsCtx && notificationsCtx.initialized
      ? notificationsCtx.unreadCount
      : result.totalUnreadCount;

  const handleMarkAllRead = async () => {
    if (markingAll || displayedTotalUnreadCount <= 0) return;
    const previousResult = result;
    const nowIso = new Date().toISOString();
    const optimisticResult: NotificationListResult = {
      ...result,
      unreadCount: 0,
      unreadPopoverCount: 0,
      totalUnreadCount: 0,
      items:
        activeFilters.filter === 'unread'
          ? []
          : result.items.map((item) => ({
              ...item,
              isRead: true,
              readAt: item.readAt ?? nowIso,
            })),
    };
    setResult(optimisticResult);
    setSmartCache(notifCacheKey, optimisticResult, {
      realtimeTables: isStaff
        ? ['notification_events', 'admin_pendencies']
        : ['notification_events'],
    });
    setMarkingAll(true);
    setError(null);
    try {
      if (notificationsCtx) {
        const ok = await notificationsCtx.markAllNotificationsAsRead();
        if (!ok) {
          setResult(previousResult);
          return;
        }
      } else {
        await markNotificationRead({ isStaff, sessionToken }, { markAll: true });
      }
      void fetchFullList(true);
    } catch (err) {
      setResult(previousResult);
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível marcar todas como lidas.',
      );
    } finally {
      setMarkingAll(false);
    }
  };

  const handleOpenNotificationItem = (item: NotificationItem) => {
    const effectivelyRead = notificationsCtx
      ? notificationsCtx.isNotificationRead(item.id, item.isRead, item.createdAt)
      : item.isRead;
    const nowIso = new Date().toISOString();

    if (!effectivelyRead) {
      const nextUnread = Math.max(0, displayedTotalUnreadCount - 1);
      const nextItems =
        activeFilters.filter === 'unread'
          ? result.items.filter((row) => row.id !== item.id)
          : result.items.map((row) =>
              row.id === item.id
                ? { ...row, isRead: true, readAt: row.readAt ?? nowIso }
                : row,
            );
      const patched: NotificationListResult = {
        ...result,
        unreadCount: Math.max(0, result.unreadCount - 1),
        unreadPopoverCount: Math.max(0, result.unreadPopoverCount - 1),
        totalUnreadCount: nextUnread,
        items: nextItems,
      };
      setResult(patched);
      setSmartCache(notifCacheKey, patched, {
        realtimeTables: isStaff
          ? ['notification_events', 'admin_pendencies']
          : ['notification_events'],
      });
    }

    if (notificationsCtx) {
      notificationsCtx.openNotification(item, onOpenDetail);
      return;
    }

    if (!effectivelyRead) {
      void markNotificationRead(
        { isStaff, sessionToken },
        { id: item.id },
      ).catch(() => undefined);
    }
    onOpenDetail(item.id);
  };

  if (loading && !hasLoadedOnceRef.current) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<TableListSkeleton rows={6} />}
        error={error}
        onRetry={() => {
          void fetchFullList(false);
        }}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <section
      data-testid="notifications-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Cabeçalho fixo com título, contador de não lidas, filtros e busca */}
      <header className="shrink-0 border-b border-mq-border bg-mq-charcoal px-3 py-3 sm:px-5 sm:py-3.5">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2.5">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div className="flex w-full min-w-0 items-center gap-2.5 md:w-auto">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold">
                <Bell size={18} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate font-display text-lg font-semibold leading-tight text-mq-white sm:text-xl">
                    Notificações
                  </h1>
                  {displayedTotalUnreadCount > 0 && (
                    <span
                      data-testid="notifications-page-unread-count"
                      className="inline-flex h-5 shrink-0 items-center rounded-md bg-mq-gold px-1.5 font-mono text-[11px] font-bold text-mq-black tabular-nums"
                    >
                      {displayedTotalUnreadCount} não{' '}
                      {displayedTotalUnreadCount === 1 ? 'lida' : 'lidas'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 md:w-auto md:gap-2">
              {isStaff && openPendenciesCount > 0 && onOpenPendencies && (
                <button
                  type="button"
                  data-testid="notifications-pendencies-badge-btn"
                  onClick={onOpenPendencies}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-950/45 px-2.5 text-xs font-semibold text-amber-200 transition-colors hover:border-mq-gold hover:bg-mq-gold/20 hover:text-mq-gold whitespace-nowrap md:px-3"
                >
                  <ClockAlert size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
                  <span className="hidden md:inline">Pendências</span>
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-mq-gold px-1.5 font-mono text-[11px] font-bold text-mq-black tabular-nums">
                    {openPendenciesCount > 99 ? '99+' : openPendenciesCount}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="notifications-mark-all-read"
                onClick={() => void handleMarkAllRead()}
                disabled={markingAll || displayedTotalUnreadCount === 0}
                className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap md:flex-none"
              >
                <CheckCheck size={14} className="shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {markingAll ? 'Marcando...' : 'Marcar todas como lidas'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void fetchFullList(false)}
                disabled={loading}
                aria-label="Atualizar notificações"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
              >
                <RefreshCw
                  size={14}
                  className={loading ? 'animate-spin text-mq-gold' : ''}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          {/* Filtros de status + Categoria + Busca */}
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <div
              role="group"
              aria-label="Filtrar por leitura"
              className="inline-flex shrink-0 rounded-lg border border-mq-border bg-mq-black p-0.5"
            >
              {(
                [
                  { id: 'all', label: 'Todas' },
                  { id: 'unread', label: 'Não lidas' },
                  { id: 'read', label: 'Lidas' },
                ] as const
              ).map((tab) => {
                const active = activeFilters.filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateFilters({ filter: tab.id })}
                    className={`h-8 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-mq-gold text-mq-black font-semibold'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <select
              aria-label="Filtrar por categoria"
              value={activeFilters.category}
              onChange={(event) =>
                updateFilters({ category: event.target.value })
              }
              className="h-9 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none md:w-52"
            >
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>

            <div className="relative flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={activeFilters.search}
                onChange={(event) =>
                  updateFilters({ search: event.target.value })
                }
                placeholder="Buscar por título, cliente, serviço ou código..."
                aria-label="Buscar notificações"
                className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted/70 focus:border-mq-gold focus:outline-none sm:text-sm"
              />
            </div>
          </div>
        </div>
      </header>

      {/* Lista com rolagem isolada */}
      <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2">
          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-red-400/45 bg-red-950/40 px-4 py-3 text-xs text-red-200"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void fetchFullList(false)}
                className="shrink-0 rounded-md border border-red-300/40 px-2.5 py-1 font-semibold hover:bg-red-900/40"
              >
                Tentar novamente
              </button>
            </div>
          )}

          {loading ? (
            <div className="space-y-2 py-2">
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-20 animate-pulse rounded-xl border border-mq-border bg-mq-charcoal/70"
                />
              ))}
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal/50 px-6 py-12 text-center">
              <Bell size={28} className="text-mq-gold/70" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-mq-white">
                Nenhuma notificação encontrada neste filtro
              </p>
              <p className="mt-1 max-w-md text-xs text-mq-muted">
                {activeFilters.filter !== 'all' ||
                activeFilters.category !== 'all' ||
                debouncedSearch
                  ? 'Limpe ou ajuste os filtros acima para visualizar todo o seu histórico de alertas.'
                  : 'Assim que novos agendamentos, recibos, reagendamentos ou avisos acontecerem, eles aparecerão aqui.'}
              </p>
            </div>
          ) : (
            displayedItems.map((item) => {
              const severityMeta = getNotificationSeverityMeta(item.severity);
              const categoryLabel = getNotificationCategoryLabel(
                item.category,
                item.eventType,
              );
              const signupBadge = getClientSignupNotificationBadge(item);
              const preClientCode = resolvePreClientCode(item);
              const isHighlightedLink =
                signupBadge?.origin === 'preregistration_link';
              const isAutoResolved = isNotificationAutoResolved(item);
              const effectivelyRead = item.isRead || isAutoResolved;
              const safePreviewMessage = signupBadge
                ? signupBadge.displayMessage
                : resolveNotificationDisplayMessage(item) ||
                  item.summaryShort ||
                  item.message;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid="notification-list-item"
                  data-notification-id={item.id}
                  data-notification-read={effectivelyRead ? 'true' : 'false'}
                  data-auto-resolved={isAutoResolved ? 'true' : 'false'}
                  onClick={() => handleOpenNotificationItem(item)}
                  className={`group relative flex w-full items-start gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors sm:px-4 ${
                    isAutoResolved
                      ? 'border-mq-border/80 bg-mq-charcoal/50 opacity-80 hover:border-mq-gold/40 hover:opacity-100'
                      : isHighlightedLink && !effectivelyRead
                        ? 'border-mq-gold bg-mq-gold/10 hover:bg-mq-gold/15'
                        : effectivelyRead
                          ? 'border-mq-border/80 bg-mq-charcoal/55 hover:border-mq-gold/50 hover:bg-mq-charcoal/85'
                          : 'border-mq-gold/55 bg-mq-charcoal hover:border-mq-gold'
                  }`}
                >
                  {/* Indicador lateral de não lida */}
                  {!effectivelyRead && (
                    <span
                      aria-hidden="true"
                      className="absolute top-3 bottom-3 left-0 w-1 rounded-r bg-mq-gold"
                    />
                  )}

                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black">
                    {renderNotificationIcon(item)}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.notificationCode && (
                          <span
                            data-testid="notification-code-badge"
                            className="rounded-md border border-mq-border bg-mq-black px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-muted"
                          >
                            {item.notificationCode}
                          </span>
                        )}
                        {preClientCode && (
                          <span
                            data-testid="notification-pre-client-code-badge"
                            className="rounded-md border border-mq-gold/45 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-gold"
                          >
                            {preClientCode}
                          </span>
                        )}
                        {signupBadge ? (
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${signupBadge.badgeClass}`}
                          >
                            {signupBadge.badgeLabel}
                          </span>
                        ) : (
                          <span className="rounded-md border border-mq-border bg-mq-black px-2 py-0.5 text-[10px] font-medium text-mq-muted">
                            {categoryLabel}
                          </span>
                        )}
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${severityMeta.badgeClass}`}
                        >
                          {severityMeta.label}
                        </span>
                        {isAutoResolved ? (
                          <span
                            data-testid="notification-auto-resolved-badge"
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-950/35 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                          >
                            Resolvida automaticamente
                          </span>
                        ) : !effectivelyRead ? (
                          <span
                            data-testid={`notif-unread-badge-${item.id}`}
                            className="inline-flex items-center gap-1 text-[10px] font-semibold text-mq-gold"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-mq-gold" />
                            Não lida
                          </span>
                        ) : (
                          <span
                            data-testid={`notif-read-badge-${item.id}`}
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-mq-muted/85"
                          >
                            <Check size={11} className="shrink-0 text-emerald-400/80" aria-hidden="true" />
                            Visualizada
                          </span>
                        )}
                      </div>

                      <span
                        title={formatManausDateTimeBR(item.createdAt)}
                        className="shrink-0 font-mono text-[11px] text-mq-muted tabular-nums"
                      >
                        {formatNotificationRelativeTime(item.createdAt)}
                      </span>
                    </div>

                    <p
                      className={`mt-1.5 text-sm leading-snug ${
                        effectivelyRead
                          ? 'font-medium text-mq-white/75 group-hover:text-mq-gold'
                          : 'font-semibold text-mq-white group-hover:text-mq-gold'
                      }`}
                    >
                      {signupBadge ? signupBadge.displayTitle : item.title}
                    </p>

                    <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-mq-muted">
                      {safePreviewMessage}
                    </p>

                    {isAutoResolved && item.autoReadReason && (
                      <p className="mt-1 text-[10px] text-emerald-300/85">
                        {item.autoReadReason}
                      </p>
                    )}
                  </div>

                  <ChevronRight
                    size={16}
                    className="mt-3 shrink-0 text-mq-muted transition-transform group-hover:translate-x-0.5 group-hover:text-mq-gold"
                    aria-hidden="true"
                  />
                </button>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
