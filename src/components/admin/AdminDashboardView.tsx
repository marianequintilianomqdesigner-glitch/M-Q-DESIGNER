import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CalendarClock,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  FileText,
  ReceiptText,
  RefreshCw,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useOptionalNotifications } from '../../contexts/NotificationsContext';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useFinancialSync } from '../../hooks/useFinancialSync';
import { useServerClock } from '../../hooks/useServerClock';
import { useStudioClock } from '../../hooks/useStudioClock';
import { useSyncOverdueAppointments } from '../../hooks/useSyncOverdueAppointments';
import { translateSupabaseError } from '../../lib/safeSupabaseCall';
import { NotificationDetailPage } from '../../pages/NotificationDetailPage';
import { markAllAdminNotificationsRead } from '../../services/appointmentsService';
import {
  fetchAdminDashboard,
  peekCachedAdminDashboard,
  type AdminDashboardPayload,
  type DashboardQueueItem,
} from '../../services/financeService';
import {
  markNotificationRead,
  type NotificationItem,
} from '../../services/notificationsService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import type {
  AdminAccessLevel,
  AdminPermissions,
} from '../../types/adminPermissions';
import type { AppNavId } from '../../types/layout';
import { hasAdminPermission } from '../../utils/adminPermissions';
import { formatPriceBRL, SERVICE_PERIOD_LABELS } from '../../utils/catalog';
import { filterActiveTodayQueue } from '../../utils/crmFinance';
import { resolveNotificationDisplayMessage } from '../../utils/notificationMetadataFormatter';
import { buildDashboardExecutivePdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  type NotificationEventRecord,
} from '../../utils/scheduling';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';
import { OwnerBotHealthBanner } from './OwnerBotHealthBanner';
import {
  DashboardSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import {
  invalidateQueryCache,
  isCachedValueFresh,
} from '../../utils/queryCache';

interface AdminDashboardViewProps {
  readonly sessionToken?: string | null;
  readonly userRole?: string | null;
  readonly userFullName?: string | null;
  readonly userAccessLevel?: AdminAccessLevel | null;
  readonly userPermissions?: AdminPermissions | null;
  readonly openPendenciesCount?: number;
  readonly onOpenPendencies?: () => void;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onOpenBotDiagnostics?: () => void;
  readonly onOpenArchiveRecord?: (archiveId?: string | null) => void;
  readonly onOpenConversation?: (params: {
    readonly conversationId?: string | null;
    readonly clientId?: string | null;
  }) => void;
}

function buildNotificationSeedItem(
  notif: NotificationEventRecord,
  markedReadIso: string,
): NotificationItem {
  const meta = notif.metadata ?? {};
  const category =
    typeof meta.category === 'string' && meta.category.trim()
      ? meta.category.trim()
      : 'general';
  const severity =
    typeof meta.severity === 'string' && meta.severity.trim()
      ? meta.severity.trim()
      : 'info';
  return {
    id: notif.id,
    recipientRole: notif.recipientRole || 'admin',
    recipientUserId: null,
    eventType: notif.eventType || 'general',
    category,
    severity,
    title: notif.title || 'Atualização',
    message: notif.message || '',
    summaryShort: null,
    relatedEntityType:
      typeof meta.entity_type === 'string' ? meta.entity_type : null,
    relatedEntityId:
      typeof meta.entity_id === 'string' ? meta.entity_id : null,
    actionUrl: typeof meta.action_url === 'string' ? meta.action_url : null,
    metadata: Object.keys(meta).length > 0 ? meta : null,
    isRead: true,
    readAt: notif.isRead ? markedReadIso : markedReadIso,
    clearedFromPopover: false,
    createdAt: notif.createdAt,
  };
}

function getStatusAccentClass(status: DashboardQueueItem['status']): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300';
    case 'confirmed':
      return 'border-mq-gold/45 bg-mq-gold/10 text-mq-gold';
    case 'pending':
      return 'border-amber-400/45 bg-amber-950/35 text-amber-200';
    case 'suspended':
      return 'border-orange-400/45 bg-orange-950/35 text-orange-200';
    default:
      return 'border-mq-border bg-mq-black text-mq-muted';
  }
}

export function AdminDashboardView({
  sessionToken = null,
  userRole = null,
  userFullName = null,
  userAccessLevel = null,
  userPermissions = null,
  openPendenciesCount = 0,
  onOpenPendencies,
  onNavigateSlot,
  onOpenBotDiagnostics,
  onOpenArchiveRecord,
  onOpenConversation,
}: AdminDashboardViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isMobile = shellMode === 'mobile';
  const clock = useStudioClock(15_000);
  const serverClock = useServerClock();
  const rbacProfile = useMemo(
    () => ({
      role: userRole,
      adminAccessLevel: userAccessLevel,
      adminPermissions: userPermissions,
    }),
    [userRole, userAccessLevel, userPermissions],
  );
  const canPendencies = hasAdminPermission(rbacProfile, 'pendencies');
  const canFinanceCash = hasAdminPermission(rbacProfile, 'finance_cash');
  const canAppointments = hasAdminPermission(rbacProfile, 'appointments');
  const canNotifications = hasAdminPermission(rbacProfile, 'notifications');
  const adminGreetingName = (userFullName ?? '').trim();
  const dashboardGreeting = adminGreetingName
    ? `${serverClock.greeting}, ${adminGreetingName}`
    : serverClock.greeting;
  const notificationsCtx = useOptionalNotifications();
  const cached = peekCachedAdminDashboard();

  const [payload, setPayload] = useState<AdminDashboardPayload | null>(
    () => (cached && cached.todayDate === clock.todayIso ? cached : null),
  );
  const [loading, setLoading] = useState<boolean>(
    !(cached && cached.todayDate === clock.todayIso),
  );
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const lastFetchedAtRef = useRef<number>(0);

  useAutoDismiss(pdfNotice, () => setPdfNotice(null));
  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);

  // Mobile alterna entre Fila do Dia e Notificações sem gerar scroll global
  const [mobileTab, setMobileTab] = useState<'queue' | 'notifications'>(
    'queue',
  );
  const [paymentTarget, setPaymentTarget] =
    useState<PaymentModalTarget | null>(null);
  const [selectedRecentNotification, setSelectedRecentNotification] =
    useState<NotificationItem | null>(null);

  useEffect(() => {
    if (!canNotifications && mobileTab === 'notifications') {
      setMobileTab('queue');
    }
  }, [canNotifications, mobileTab]);

  useEffect(() => {
    if (!selectedRecentNotification) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedRecentNotification(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedRecentNotification]);

  const hasPayloadRef = useRef<boolean>(Boolean(payload));

  const loadDashboard = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true);
      else if (!hasPayloadRef.current) setLoading(true);
      setErrorMsg(null);
      try {
        const next = await fetchAdminDashboard(sessionToken, { force });
        hasPayloadRef.current = true;
        setPayload(next);
        lastFetchedAtRef.current = Date.now();
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Não foi possível atualizar o painel executivo.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken],
  );

  // Recarrega na 1ª visita, quando o cache estiver stale/expirado ou quando virar o dia (meia-noite)
  useEffect(() => {
    const isDayMismatch = Boolean(payload && payload.todayDate !== clock.todayIso);
    if (!hasPayloadRef.current || isDayMismatch || !isCachedValueFresh('finance:dashboard')) {
      void loadDashboard(isDayMismatch);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadDashboard, clock.todayIso]);

  // Mantém o Dashboard e a Fila de Hoje sincronizados via Realtime, versões do banco e eventos locais
  useEffect(() => {
    const onFinanceUpdated = () => {
      void loadDashboard(true);
    };
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) => k.startsWith('admin:dashboard') || k.startsWith('finance:dashboard'),
        )
      ) {
        void loadDashboard(true);
      }
    };
    window.addEventListener('mq:finance-updated', onFinanceUpdated);
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener('mq:finance-updated', onFinanceUpdated);
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadDashboard]);

  useFinancialSync({
    enabled: true,
    onRefresh: () => {
      void loadDashboard(true);
    },
  });

  useSyncOverdueAppointments({
    sessionToken,
    enabled: true,
    onSynced: () => {
      void loadDashboard(true);
    },
  });

  // Garantia adicional no cliente: Fila de Hoje exibe APENAS atendimentos ativos da data de hoje
  const activeTodayIso = payload?.todayDate ?? clock.todayIso;
  const todayQueue = useMemo(
    () => filterActiveTodayQueue(payload?.todayQueue ?? [], activeTodayIso),
    [payload?.todayQueue, activeTodayIso],
  );
  // Projeta imediatamente qualquer leitura realizada via Barra Lateral, Sino ou Detalhes
  const recentNotifications = useMemo(() => {
    const raw = payload?.recentNotifications ?? [];
    if (!notificationsCtx) return raw;
    return raw.map((notif) => {
      const projectedRead = notificationsCtx.isNotificationRead(
        notif.id,
        notif.isRead,
        notif.createdAt,
      );
      return projectedRead === notif.isRead
        ? notif
        : { ...notif, isRead: projectedRead };
    });
  }, [notificationsCtx, payload?.recentNotifications]);

  const handleOpenRecentNotification = useCallback(
    (notif: NotificationEventRecord) => {
      const nowIso = new Date().toISOString();
      const alreadyRead = notificationsCtx
        ? notificationsCtx.isNotificationRead(
            notif.id,
            notif.isRead,
            notif.createdAt,
          )
        : notif.isRead;

      setSelectedRecentNotification(buildNotificationSeedItem(notif, nowIso));

      if (!alreadyRead) {
        setPayload((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            metrics: {
              ...prev.metrics,
              unreadNotificationsCount: Math.max(
                0,
                prev.metrics.unreadNotificationsCount - 1,
              ),
              pendingAlertsCount: Math.max(
                0,
                prev.metrics.pendingAlertsCount - 1,
              ),
            },
            recentNotifications: prev.recentNotifications.map((item) =>
              item.id === notif.id ? { ...item, isRead: true } : item,
            ),
          };
        });

        if (notificationsCtx) {
          void notificationsCtx.markNotificationAsRead(notif.id);
        } else {
          void markNotificationRead(
            { isStaff: true, sessionToken },
            { id: notif.id },
          )
            .then(() => {
              invalidateSmartCache(
                ['notifications', 'admin_notifications', 'finance:dashboard'],
                { backgroundRefresh: true },
              );
              invalidateQueryCache('finance:dashboard');
            })
            .catch(() => {
              // Mantém abertura fluida do modal; sincronização regular corrige qualquer divergência
            });
        }
      }
    },
    [notificationsCtx, sessionToken],
  );

  const handleMarkAllRead = async () => {
    const previousPayload = payload;
    if (payload) {
      setPayload({
        ...payload,
        metrics: {
          ...payload.metrics,
          unreadNotificationsCount: 0,
        },
        recentNotifications: payload.recentNotifications.map((item) => ({
          ...item,
          isRead: true,
        })),
      });
    }
    try {
      if (notificationsCtx) {
        const ok = await notificationsCtx.markAllNotificationsAsRead();
        if (!ok && previousPayload) {
          setPayload(previousPayload);
          return;
        }
      } else {
        await markAllAdminNotificationsRead(sessionToken);
      }
      invalidateSmartCache(
        ['notifications', 'admin_notifications', 'finance:dashboard'],
        { backgroundRefresh: true },
      );
      invalidateQueryCache('finance:dashboard');
      void loadDashboard(true);
    } catch (err) {
      if (previousPayload) {
        setPayload(previousPayload);
      }
      setErrorMsg(
        translateSupabaseError(
          err,
          'Não foi possível marcar as notificações como lidas.',
        ),
      );
    }
  };

  const handleExportDashboardPdf = () => {
    if (!payload) return;
    const spec = buildDashboardExecutivePdfSpec({
      ...payload,
      todayDate: activeTodayIso,
      todayQueue,
    });
    const result = downloadStudioPdf(spec);
    setPdfNotice(`PDF emitido com sucesso (${result.filename}).`);
    window.setTimeout(() => {
      setPdfNotice((prev) => (prev?.includes(result.filename) ? null : prev));
    }, 4000);
  };

  const metrics = payload?.metrics;

  if (loading && !payload) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<DashboardSkeleton />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="admin-dashboard-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-5 lg:py-3.5"
    >
      {/* Cabeçalho compacto + Relógio sincronizado + Ações rápidas */}
      <header className="flex shrink-0 flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="w-full min-w-0 md:w-auto">
          <h1
            data-testid="admin-dashboard-greeting"
            className="truncate font-display text-lg font-semibold leading-tight text-mq-white lg:text-xl"
          >
            {dashboardGreeting}
          </h1>
        </div>

        <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 md:w-auto md:gap-2">
          {canPendencies && openPendenciesCount > 0 && onOpenPendencies && (
            <button
              type="button"
              data-testid="dashboard-pendencies-badge-btn"
              onClick={onOpenPendencies}
              aria-label={`Abrir central de pendências (${openPendenciesCount} em aberto)`}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-950/45 px-2.5 text-xs font-semibold text-amber-200 transition-colors hover:border-mq-gold hover:bg-mq-gold/20 hover:text-mq-gold whitespace-nowrap md:h-[38px]"
            >
              <Bell size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
              <span className="hidden md:inline">Pendências</span>
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-mq-gold px-1.5 font-mono text-[11px] font-bold text-mq-black tabular-nums">
                {openPendenciesCount > 99 ? '99+' : openPendenciesCount}
              </span>
            </button>
          )}

          {canFinanceCash && (
            <button
              type="button"
              data-testid="dashboard-open-cash-btn"
              onClick={() => onNavigateSlot('admin-caixa')}
              className="inline-flex h-10 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap md:h-[38px] md:flex-none md:px-3"
            >
              <Wallet size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Abrir Caixa</span>
            </button>
          )}

          <button
            type="button"
            data-testid="dashboard-export-pdf-btn"
            onClick={handleExportDashboardPdf}
            disabled={loading || !payload}
            aria-label="Exportar resumo executivo em PDF"
            className="inline-flex h-10 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap md:h-[38px] md:flex-none md:px-3"
          >
            <FileText size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Exportar PDF</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadDashboard(true);
            }}
            disabled={refreshing}
            aria-label="Atualizar métricas do dashboard"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 whitespace-nowrap md:h-[38px] md:w-auto md:px-3"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-mq-gold' : ''}
              aria-hidden="true"
            />
            <span className="hidden md:inline">Atualizar</span>
          </button>
        </div>
      </header>

      <OwnerBotHealthBanner
        userRole={userRole}
        showOpenDiagnosticsCta
        onOpenBotDiagnostics={onOpenBotDiagnostics}
      />

      {pdfNotice && (
        <div
          role="status"
          data-testid="dashboard-pdf-notice"
          className="shrink-0 rounded-lg border border-mq-gold/50 bg-mq-gold/10 px-3 py-1.5 text-xs text-mq-white"
        >
          {pdfNotice}
        </div>
      )}

      {/* 4 Cards Superiores em Dourado e Chumbo */}
      <section
        aria-label="Indicadores executivos"
        className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3"
      >
        {/* Card 1: Atendimentos Hoje */}
        <article className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal px-2.5 py-2 lg:px-4 lg:py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-mq-muted">
              Atendimentos Hoje
            </span>
            <CalendarClock
              size={15}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span
              data-testid="kpi-today-appointments"
              className="font-mono text-xl font-semibold text-mq-white tabular-nums lg:text-2xl"
            >
              {loading ? '—' : metrics?.todayAppointmentsCount ?? 0}
            </span>
            <span className="truncate font-mono text-[10px] text-mq-muted tabular-nums">
              {(metrics?.todayCompletedCount ?? 0) === 1
                ? '1 concluído'
                : `${metrics?.todayCompletedCount ?? 0} concluídos`}
            </span>
          </div>
        </article>

        {/* Card 2: Faturamento do Dia (Destaque Dourado) */}
        <article className="flex flex-col justify-between rounded-xl border border-mq-gold/55 bg-mq-charcoal px-2.5 py-2 lg:px-4 lg:py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-mq-gold">
              Faturamento do Dia
            </span>
            <Wallet
              size={15}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-1">
            <span
              data-testid="kpi-today-revenue"
              className="truncate font-mono text-lg font-semibold text-mq-gold tabular-nums lg:text-2xl"
            >
              {loading ? '—' : formatPriceBRL(metrics?.todayRevenue ?? 0)}
            </span>
            {(metrics?.todayPending ?? 0) > 0 && (
              <span className="hidden truncate font-mono text-[10px] text-amber-300 tabular-nums xl:inline">
                +{formatPriceBRL(metrics?.todayPending ?? 0)} pend.
              </span>
            )}
          </div>
        </article>

        {/* Card 3: Entradas da Semana */}
        <article className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal px-2.5 py-2 lg:px-4 lg:py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-mq-muted">
              Entradas da Semana
            </span>
            <TrendingUp
              size={15}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span
              data-testid="kpi-week-entries"
              className="truncate font-mono text-lg font-semibold text-mq-white tabular-nums lg:text-2xl"
            >
              {loading ? '—' : formatPriceBRL(metrics?.weekEntriesTotal ?? 0)}
            </span>
          </div>
        </article>

        {/* Card 4: Avisos Pendentes */}
        <article className="flex flex-col justify-between rounded-xl border border-mq-border bg-mq-charcoal px-2.5 py-2 lg:px-4 lg:py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-mq-muted">
              Avisos Pendentes
            </span>
            <Bell
              size={15}
              className={
                (metrics?.pendingAlertsCount ?? 0) > 0
                  ? 'shrink-0 text-mq-gold'
                  : 'shrink-0 text-mq-muted'
              }
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span
              data-testid="kpi-pending-alerts"
              className={`font-mono text-xl font-semibold tabular-nums lg:text-2xl ${
                (metrics?.pendingAlertsCount ?? 0) > 0
                  ? 'text-mq-gold'
                  : 'text-mq-white'
              }`}
            >
              {loading ? '—' : metrics?.pendingAlertsCount ?? 0}
            </span>
            <span className="truncate text-[10px] text-mq-muted">
              {(metrics?.unreadNotificationsCount ?? 0) === 1
                ? '1 não lido'
                : `${metrics?.unreadNotificationsCount ?? 0} não lidos`}
            </span>
          </div>
        </article>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {/* Alternador Mobile (mantém 100dvh sem scroll global; títulos limpos sem contadores) */}
      {isMobile && canNotifications && (
        <div className="grid shrink-0 grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal p-1">
          <button
            type="button"
            data-testid="dashboard-mobile-tab-queue"
            onClick={() => setMobileTab('queue')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              mobileTab === 'queue'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Fila de Hoje
          </button>
          <button
            type="button"
            data-testid="dashboard-mobile-tab-notifications"
            onClick={() => setMobileTab('notifications')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              mobileTab === 'notifications'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Notificações
          </button>
        </div>
      )}

      {/* Área Central em 2 Colunas (Desktop) ou Aba Ativa (Mobile) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-12">
        {/* Coluna 1: Fila de Atendimentos do Dia */}
        {(!isMobile || mobileTab === 'queue' || !canNotifications) && (
          <section
            aria-label="Fila de atendimentos do dia"
            className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal ${
              canNotifications ? 'lg:col-span-7' : 'lg:col-span-12'
            }`}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Clock size={15} className="text-mq-gold" aria-hidden="true" />
                <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                  Fila de Hoje ({formatDateBR(activeTodayIso)})
                </h2>
              </div>
              {canAppointments && (
                <button
                  type="button"
                  onClick={() => onNavigateSlot('admin-agenda')}
                  className="text-[11px] font-semibold text-mq-gold hover:underline whitespace-nowrap"
                >
                  Ver agenda completa
                </button>
              )}
            </div>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5 lg:p-3">
              {loading ? (
                <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                  Carregando fila do dia...
                </div>
              ) : todayQueue.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                  <CalendarClock
                    size={22}
                    className="text-mq-muted"
                    aria-hidden="true"
                  />
                  <p className="text-xs text-mq-muted">
                    {(metrics?.todayCompletedCount ?? 0) > 0
                      ? `Todos os ${metrics?.todayCompletedCount} atendimento(s) de hoje (${formatDateBR(activeTodayIso)}) já foram concluídos.`
                      : `Nenhum atendimento ativo na fila de hoje (${formatDateBR(activeTodayIso)}).`}
                  </p>
                  {canAppointments && (
                    <button
                      type="button"
                      onClick={() => onNavigateSlot('admin-agenda')}
                      className="min-h-[36px] rounded-lg border border-mq-gold/50 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold/10"
                    >
                      Abrir Agenda
                    </button>
                  )}
                </div>
              ) : (
                todayQueue.map((item) => {
                  const isPaidFull =
                    item.paidTotal > 0 && item.pendingTotal <= 0;
                  return (
                    <div
                      key={item.id}
                      data-testid={`dashboard-queue-row-${item.id}`}
                      className="flex shrink-0 items-center justify-between gap-2.5 rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex w-[54px] shrink-0 flex-col items-center rounded-md border border-mq-gold/35 bg-mq-charcoal py-1">
                          <span className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                            {formatTimeShort(item.startTime)}
                          </span>
                          <span className="text-[9px] text-mq-muted">
                            {item.period
                              ? SERVICE_PERIOD_LABELS[item.period]
                              : 'Turno'}
                          </span>
                        </div>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-xs font-semibold text-mq-white">
                              {item.clientName}
                            </p>
                            <span
                              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${getStatusAccentClass(item.status)}`}
                            >
                              {APPOINTMENT_STATUS_LABELS[item.status]}
                            </span>
                            {(item.paymentStatus === 'deferred' ||
                              (item.paymentDueDate && item.paymentStatus !== 'paid')) && (
                              <span className="shrink-0 rounded border border-amber-400/45 bg-amber-950/35 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                                Aguardando Pagamento (
                                {item.paymentDueDate
                                  ? `Data: ${formatDateBR(item.paymentDueDate)}`
                                  : 'Outra data'}
                                )
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-mq-muted">
                            {item.serviceName} ·{' '}
                            <span className="font-mono text-mq-white/90 tabular-nums">
                              {formatPriceBRL(item.price)}
                            </span>
                            {item.paidTotal > 0 && (
                              <span className="ml-1.5 font-mono text-emerald-400 tabular-nums">
                                ({isPaidFull ? 'Quitado' : `Pago ${formatPriceBRL(item.paidTotal)}`})
                              </span>
                            )}
                          </p>
                        </div>
                      </div>

                      {canFinanceCash && (
                        <button
                          type="button"
                          data-testid={`dashboard-pay-btn-${item.id}`}
                          onClick={() =>
                            setPaymentTarget({
                              appointmentId: item.id,
                              clientId: item.clientId,
                              preClientId: item.preRegisteredClientId ?? null,
                              contactChannel: item.clientContactChannel ?? 'whatsapp',
                              clientName: item.clientName ?? 'Cliente',
                              clientPhone: item.clientPhone,
                              serviceName: item.serviceName,
                              serviceCategory: item.serviceCategory ?? null,
                              scheduledDate: item.scheduledDate,
                              startTime: item.startTime,
                              bookingCode: item.bookingCode,
                              totalPrice: item.price,
                              alreadyPaid: item.paidTotal,
                            })
                          }
                          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                        >
                          <ReceiptText size={13} aria-hidden="true" />
                          <span>{isPaidFull ? 'Novo Pgto' : 'Pagar'}</span>
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* Coluna 2: Notificações Recentes */}
        {canNotifications && (!isMobile || mobileTab === 'notifications') && (
          <section
            aria-label="Notificações recentes"
            className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-5"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Bell size={15} className="text-mq-gold" aria-hidden="true" />
                <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                  Notificações Recentes
                </h2>
              </div>
              {(notificationsCtx?.initialized
                ? notificationsCtx.unreadCount
                : (metrics?.unreadNotificationsCount ?? 0)) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    void handleMarkAllRead();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-mq-gold hover:underline whitespace-nowrap"
                >
                  <CheckCheck size={13} aria-hidden="true" />
                  <span>Marcar lidas</span>
                </button>
              )}
            </div>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5 lg:p-3">
              {loading ? (
                <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                  Carregando alertas...
                </div>
              ) : recentNotifications.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center">
                  <Bell
                    size={20}
                    className="text-mq-muted"
                    aria-hidden="true"
                  />
                  <p className="text-xs text-mq-muted">
                    Sem notificações recentes no momento.
                  </p>
                </div>
              ) : (
                recentNotifications.map((notif) => {
                  const previewMessage = resolveNotificationDisplayMessage({
                    eventType: notif.eventType,
                    message: notif.message,
                    metadata: notif.metadata ?? null,
                  });
                  return (
                    <button
                      key={notif.id}
                      type="button"
                      data-testid={`dashboard-recent-notif-${notif.id}`}
                      data-notification-read={notif.isRead ? 'true' : 'false'}
                      onClick={() => handleOpenRecentNotification(notif)}
                      className={`group w-full shrink-0 cursor-pointer rounded-lg border px-3 py-2 text-left transition-all hover:border-mq-gold/75 hover:bg-mq-charcoal/80 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mq-gold/60 ${
                        notif.isRead
                          ? 'border-mq-border/80 bg-mq-black/55 opacity-85 hover:opacity-100'
                          : 'border-mq-gold/45 bg-mq-black'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p
                          className={`truncate text-xs group-hover:text-mq-gold ${
                            notif.isRead
                              ? 'font-medium text-mq-white/75'
                              : 'font-semibold text-mq-white'
                          }`}
                        >
                          {notif.title}
                        </p>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {!notif.isRead ? (
                            <span
                              data-testid={`dashboard-recent-notif-unread-${notif.id}`}
                              className="h-2 w-2 shrink-0 rounded-full bg-mq-gold"
                            />
                          ) : (
                            <span
                              data-testid={`dashboard-recent-notif-read-${notif.id}`}
                              className="inline-flex items-center gap-0.5 text-[10px] font-medium text-mq-muted/85"
                            >
                              <Check size={10} className="shrink-0 text-emerald-400/80" aria-hidden="true" />
                              Visualizada
                            </span>
                          )}
                          <ChevronRight
                            size={13}
                            className="text-mq-muted transition-transform group-hover:translate-x-0.5 group-hover:text-mq-gold"
                            aria-hidden="true"
                          />
                        </div>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-mq-muted">
                        {previewMessage || notif.message}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        )}
      </div>

      {/* Modal/Drawer responsivo com Detalhes Oficiais da Notificação */}
      {selectedRecentNotification && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Detalhes da notificação"
          data-testid="dashboard-notification-detail-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setSelectedRecentNotification(null);
            }
          }}
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/75 p-0 pt-[var(--safe-top)] backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div
            data-testid="dashboard-notification-detail-modal"
            className="flex h-[92dvh] max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-mq-gold/45 bg-mq-black pb-[var(--safe-bottom)] shadow-2xl sm:h-[86dvh] sm:max-h-[820px] sm:max-w-3xl sm:rounded-2xl sm:pb-0"
          >
            <NotificationDetailPage
              isStaff
              sessionToken={sessionToken}
              notificationId={selectedRecentNotification.id}
              initialNotification={selectedRecentNotification}
              backLabel="Fechar"
              onBack={() => setSelectedRecentNotification(null)}
              onNavigateSlot={(slotId) => {
                setSelectedRecentNotification(null);
                onNavigateSlot(slotId);
              }}
              onOpenArchiveRecord={(archiveId) => {
                setSelectedRecentNotification(null);
                if (onOpenArchiveRecord) {
                  onOpenArchiveRecord(archiveId);
                } else {
                  onNavigateSlot('arquivos');
                }
              }}
              onOpenConversation={(conversationId) => {
                setSelectedRecentNotification(null);
                if (onOpenConversation) {
                  onOpenConversation({ conversationId });
                } else {
                  onNavigateSlot('mensagens');
                }
              }}
            />
          </div>
        </div>
      )}

      {/* Modal rápido de pagamento + Recibo digital */}
      <AdminPaymentModal
        open={Boolean(paymentTarget)}
        target={paymentTarget}
        sessionToken={sessionToken}
        onClose={() => setPaymentTarget(null)}
        onRecorded={() => {
          void loadDashboard(true);
        }}
      />
    </div>
  );
}
