import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  BellRing,
  CalendarCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  Eraser,
  ExternalLink,
  ReceiptText,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useOptionalNotifications } from '../../contexts/NotificationsContext';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { bootstrapSupabaseClient, getSupabaseClient } from '../../lib/supabase';
import {
  clearNotificationsPanel,
  emitNotificationsSync,
  isClientAllowedNotification,
  loadNotifications as fetchNotifications,
  markNotificationRead,
  subscribeNotificationsSync,
  type NotificationActor,
  type NotificationItem,
} from '../../services/notificationsService';
import {
  formatNotificationRelativeTime,
  getClientSignupNotificationBadge,
} from '../../utils/archivesNotifications';
import { subscribePrivateSessionCleared } from '../../utils/sessionIsolation';
import {
  isStaffRole,
  type NotificationEventRecord,
} from '../../utils/scheduling';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';

/** Converte o item da RPC para o modelo compacto do popover rápido. */
function toEventRecord(item: NotificationItem): NotificationEventRecord {
  return {
    id: item.id,
    recipientRole: item.recipientRole,
    eventType: item.eventType,
    title: item.title,
    message: item.summaryShort ?? item.message,
    metadata: item.metadata,
    isRead: item.isRead,
    createdAt: item.createdAt,
  };
}

interface NotificationsButtonProps {
  readonly user?: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly onOpenAgenda?: () => void;
  readonly onOpenNotificationsFull?: () => void;
  readonly onOpenNotificationDetail?: (notificationId: string) => void;
}

const SOUND_PREF_KEY = 'mq_admin_notif_sound';

function readSoundPreference(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(SOUND_PREF_KEY) !== 'muted';
  } catch {
    return true;
  }
}

/**
 * Emite um alerta sonoro discreto (dois tons suaves) via Web Audio API
 * sem exigir arquivos externos nem quebrar em ambientes sem áudio.
 */
function playSubtleChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.045, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.26);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 650);
  } catch {
    // Silencioso caso o navegador bloqueie áudio sem interação prévia
  }
}

function mapRawNotificationEvent(
  raw: Record<string, unknown>,
): NotificationEventRecord {
  return {
    id: String(raw.id),
    recipientRole:
      typeof raw.recipient_role === 'string' ? raw.recipient_role : 'owner',
    eventType: typeof raw.event_type === 'string' ? raw.event_type : 'event',
    title:
      typeof raw.title === 'string' ? raw.title : 'Atualização da agenda',
    message: typeof raw.message === 'string' ? raw.message : '',
    metadata:
      raw.metadata && typeof raw.metadata === 'object'
        ? (raw.metadata as Record<string, unknown>)
        : null,
    isRead: Boolean(raw.is_read),
    createdAt:
      typeof raw.created_at === 'string'
        ? raw.created_at
        : new Date().toISOString(),
  };
}

export function NotificationsButton({
  user = null,
  adminSessionToken = null,
  onOpenAgenda,
  onOpenNotificationsFull,
  onOpenNotificationDetail,
}: NotificationsButtonProps) {
  const notificationsCtx = useOptionalNotifications();
  const hasContext = Boolean(notificationsCtx);
  const staff = isStaffRole(user?.role);
  const isAuthenticated = Boolean(user?.id && user?.role);
  const [open, setOpen] = useState(false);
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [fallbackNotifications, setFallbackNotifications] = useState<
    NotificationEventRecord[]
  >([]);
  const [fallbackTotalUnread, setFallbackTotalUnread] = useState<number>(0);
  const [fallbackLoading, setFallbackLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [panelClearedNotice, setPanelClearedNotice] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(readSoundPreference);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    return subscribePrivateSessionCleared(() => {
      setFallbackNotifications([]);
      setFallbackTotalUnread(0);
      setOpen(false);
      setPanelClearedNotice(false);
    });
  }, []);

  const actor = useMemo<NotificationActor>(
    () => ({
      isStaff: staff,
      userId: user?.id ?? null,
      sessionToken: adminSessionToken,
    }),
    [staff, user?.id, adminSessionToken],
  );

  // O sininho usa scope=popover: o que foi limpo sai do painel rápido,
  // mas permanece 100% visível na tela Notificações (scope=full).
  const loadPopoverNotifications = useCallback(async () => {
    if (!isAuthenticated || !user?.id) return;
    if (notificationsCtx) {
      await notificationsCtx.refreshNotifications({ silent: true });
      return;
    }
    setFallbackLoading(true);
    try {
      const result = await fetchNotifications(actor, {
        scope: 'popover',
        limit: 15,
      });
      const safeItems = staff
        ? result.items
        : result.items.filter((item) =>
            isClientAllowedNotification(item, user.id),
          );
      setFallbackNotifications(safeItems.map(toEventRecord));
      setFallbackTotalUnread(
        staff
          ? result.unreadPopoverCount
          : safeItems.filter((item) => !item.isRead && !item.clearedFromPopover)
              .length,
      );
      if (safeItems.length > 0) {
        setPanelClearedNotice(false);
      }
    } catch {
      // Mantém a lista atual se a rede falhar
    } finally {
      setFallbackLoading(false);
    }
  }, [isAuthenticated, actor, notificationsCtx, staff, user?.id]);

  const handleClearPanel = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      if (notificationsCtx) {
        await notificationsCtx.clearQuickPanel();
      } else {
        await clearNotificationsPanel(actor);
        setFallbackNotifications([]);
        setFallbackTotalUnread(0);
      }
      setPanelClearedNotice(true);
    } catch {
      // Mantém estado atual em caso de erro de rede
    } finally {
      setClearing(false);
    }
  };

  // Carga inicial + sincronização local + inscrição em tempo real (Supabase Realtime)
  useEffect(() => {
    if (!isAuthenticated) {
      setFallbackNotifications([]);
      setFallbackTotalUnread(0);
      return;
    }

    let active = true;
    if (!hasContext) {
      void loadPopoverNotifications();
    }

    const unsubscribeSync = subscribeNotificationsSync(() => {
      if (active) {
        void loadPopoverNotifications();
      }
    });

    let cleanupChannel: (() => void) | null = null;

    const subscribeRealtime = async () => {
      try {
        const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
        if (!active || !client) return;

        const topic = `mq-notification-events-${staff ? 'staff' : 'client'}-${user?.id ?? 'user'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const insertSubFilter = staff
          ? {
              event: 'INSERT' as const,
              schema: 'public',
              table: 'notification_events',
            }
          : {
              event: 'INSERT' as const,
              schema: 'public',
              table: 'notification_events',
              filter: `recipient_user_id=eq.${user?.id ?? ''}`,
            };
        const updateSubFilter = staff
          ? {
              event: 'UPDATE' as const,
              schema: 'public',
              table: 'notification_events',
            }
          : {
              event: 'UPDATE' as const,
              schema: 'public',
              table: 'notification_events',
              filter: `recipient_user_id=eq.${user?.id ?? ''}`,
            };
        const channel = client
          .channel(topic)
          .on(
            'postgres_changes',
            insertSubFilter,
            (payload) => {
              const raw = payload.new as Record<string, unknown> | null;
              if (!raw || typeof raw.id !== 'string') return;

              if (!staff && !isClientAllowedNotification(raw, user?.id ?? null)) {
                return;
              }

              const incoming = mapRawNotificationEvent(raw);

              setPanelClearedNotice(false);
              if (!hasContext) {
                setFallbackNotifications((prev) => {
                  if (prev.some((item) => item.id === incoming.id)) {
                    return prev;
                  }
                  return [incoming, ...prev].slice(0, 20);
                });
                setFallbackTotalUnread((prev) => prev + (incoming.isRead ? 0 : 1));
              }
              emitNotificationsSync();

              if (soundEnabledRef.current) {
                playSubtleChime();
              }
            },
          )
          .on(
            'postgres_changes',
            updateSubFilter,
            () => {
              if (active) {
                if (!hasContext) {
                  void loadPopoverNotifications();
                }
                emitNotificationsSync();
              }
            },
          )
          .subscribe();

        if (!active) {
          void client.removeChannel(channel);
          return;
        }

        cleanupChannel = () => {
          try {
            void client.removeChannel(channel);
          } catch {
            // ignora falha de limpeza
          }
        };
      } catch (realtimeErr) {
        console.warn(
          '[NotificationsButton] Falha não bloqueante no Realtime:',
          realtimeErr,
        );
      }
    };

    void subscribeRealtime();

    return () => {
      active = false;
      unsubscribeSync();
      cleanupChannel?.();
    };
  }, [hasContext, isAuthenticated, staff, user?.id, loadPopoverNotifications]);

  useEffect(() => {
    if (!open) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const notifications = useMemo<NotificationEventRecord[]>(() => {
    if (!notificationsCtx) return fallbackNotifications;
    const safeItems = staff
      ? notificationsCtx.popoverNotifications
      : notificationsCtx.popoverNotifications.filter((item) =>
          isClientAllowedNotification(item, user?.id ?? null),
        );
    return safeItems.slice(0, 15).map(toEventRecord);
  }, [fallbackNotifications, notificationsCtx, staff, user?.id]);

  const loading = notificationsCtx ? notificationsCtx.loading : fallbackLoading;

  const badgeCount = useMemo(() => {
    if (notificationsCtx) {
      return notificationsCtx.unreadCount;
    }
    const localUnread = fallbackNotifications.filter((item) => !item.isRead).length;
    return Math.max(localUnread, fallbackTotalUnread);
  }, [fallbackNotifications, fallbackTotalUnread, notificationsCtx]);

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SOUND_PREF_KEY, next ? 'on' : 'muted');
      } catch {
        // Ignora indisponibilidade de localStorage
      }
      return next;
    });
  };

  const handleSelectItem = (item: NotificationEventRecord) => {
    setOpen(false);

    if (notificationsCtx) {
      const targetNavigate = onOpenNotificationDetail
        ? (id: string) => onOpenNotificationDetail(id)
        : () => {
            onOpenAgenda?.();
          };
      notificationsCtx.openNotification(item.id, targetNavigate);
      return;
    }

    if (!item.isRead) {
      setFallbackNotifications((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, isRead: true } : row,
        ),
      );
      setFallbackTotalUnread((prev) => Math.max(0, prev - 1));
      void markNotificationRead(actor, { id: item.id }).catch(() => undefined);
    }
    if (onOpenNotificationDetail) {
      onOpenNotificationDetail(item.id);
      return;
    }
    onOpenAgenda?.();
  };

  const handleGoToFullPage = () => {
    setOpen(false);
    onOpenNotificationsFull?.();
  };

  const renderEventIcon = (eventType: string) => {
    if (eventType.includes('missed') || eventType.includes('cancel')) {
      return (
        <AlertTriangle
          size={14}
          className="mt-0.5 shrink-0 text-amber-300"
          aria-hidden="true"
        />
      );
    }
    if (eventType.includes('rebook') || eventType.includes('resched')) {
      return (
        <CalendarClock
          size={14}
          className="mt-0.5 shrink-0 text-sky-300"
          aria-hidden="true"
        />
      );
    }
    if (eventType.includes('payment') || eventType.includes('receipt')) {
      return (
        <ReceiptText
          size={14}
          className="mt-0.5 shrink-0 text-mq-gold"
          aria-hidden="true"
        />
      );
    }
    if (eventType.includes('archive') || eventType.includes('deleted')) {
      return (
        <Archive
          size={14}
          className="mt-0.5 shrink-0 text-mq-gold"
          aria-hidden="true"
        />
      );
    }
    return (
      <CalendarCheck
        size={14}
        className="mt-0.5 shrink-0 text-mq-gold"
        aria-hidden="true"
      />
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="notifications-trigger"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && isAuthenticated) {
            void loadPopoverNotifications();
          }
        }}
        aria-label={
          badgeCount > 0
            ? `Notificações (${badgeCount} não lidas)`
            : 'Notificações'
        }
        aria-expanded={open}
        className="relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
      >
        <Bell size={18} aria-hidden="true" />
        {isAuthenticated && badgeCount > 0 && (
          <span
            data-testid="notifications-unread-badge"
            className="absolute -top-1 -right-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-mq-gold px-1 font-mono text-[10px] font-bold text-mq-black tabular-nums"
          >
            {badgeCount > 9 ? '9+' : badgeCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Painel rápido de notificações"
          data-testid="notifications-popover"
          className="fixed inset-x-3 top-[64px] z-50 flex max-h-[76dvh] flex-col overflow-hidden rounded-xl border border-mq-gold/45 bg-mq-charcoal shadow-2xl sm:absolute sm:inset-x-auto sm:top-[52px] sm:right-0 sm:w-[370px]"
        >
          {/* Cabeçalho com "Limpar notificações" e "Ver todas" */}
          <div className="shrink-0 border-b border-mq-border bg-mq-black px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-sm font-semibold text-mq-white">
                  Notificações
                </p>
                {isAuthenticated && (
                  <p className="text-[10px] text-mq-muted">
                    Painel rápido em tempo real
                  </p>
                )}
              </div>

              {isAuthenticated && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-label={
                      soundEnabled
                        ? 'Silenciar alerta sonoro'
                        : 'Ativar alerta sonoro'
                    }
                    title={
                      soundEnabled
                        ? 'Som de alerta ativado'
                        : 'Som de alerta silenciado'
                    }
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
                  >
                    {soundEnabled ? (
                      <Volume2 size={14} aria-hidden="true" />
                    ) : (
                      <VolumeX size={14} aria-hidden="true" />
                    )}
                  </button>

                  {onOpenNotificationsFull && (
                    <button
                      type="button"
                      data-testid="popover-view-all-btn"
                      onClick={handleGoToFullPage}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                    >
                      <span>Ver todas</span>
                      <ExternalLink size={11} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {isAuthenticated && notifications.length > 0 && (
              <div className="mt-2 flex items-center justify-end border-t border-mq-border/60 pt-2">
                <button
                  type="button"
                  data-testid="notifications-clear-btn"
                  disabled={clearing}
                  onClick={() => void handleClearPanel()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
                >
                  <Eraser size={12} aria-hidden="true" />
                  <span>
                    {clearing ? 'Limpando...' : 'Limpar notificações'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Lista com rolagem isolada */}
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto p-2.5">
            {!isAuthenticated ? (
              <p className="py-6 text-center text-xs leading-relaxed text-mq-muted">
                Entre na sua conta para acompanhar alertas em tempo real e
                ativar notificações neste dispositivo.
              </p>
            ) : loading && notifications.length === 0 ? (
              <p className="py-6 text-center text-xs text-mq-muted">
                Carregando alertas...
              </p>
            ) : notifications.length === 0 ? (
              <div
                data-testid="notifications-popover-empty"
                className="flex flex-col items-center justify-center px-3 py-6 text-center"
              >
                <CheckCircle2
                  size={24}
                  className="text-mq-gold"
                  aria-hidden="true"
                />
                <p className="mt-2 text-xs font-semibold text-mq-white">
                  {panelClearedNotice
                    ? 'Painel rápido limpo!'
                    : 'Tudo em dia por aqui'}
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-mq-muted">
                  {panelClearedNotice
                    ? 'Todas as suas notificações continuam disponíveis na tela Notificações.'
                    : 'Nenhuma notificação pendente no painel rápido. Todo o histórico completo continua salvo na tela Notificações.'}
                </p>
                {onOpenNotificationsFull && (
                  <button
                    type="button"
                    onClick={handleGoToFullPage}
                    className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                  >
                    <Bell size={12} aria-hidden="true" />
                    <span>Abrir tela Notificações</span>
                  </button>
                )}
              </div>
            ) : (
              <ul className="space-y-2">
                {notifications.map((item) => {
                  const signupBadge = getClientSignupNotificationBadge(item);
                  const isHighlightedLink =
                    signupBadge?.origin === 'preregistration_link';
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        data-testid="popover-notification-item"
                        data-notification-id={item.id}
                        data-notification-read={item.isRead ? 'true' : 'false'}
                        onClick={() => handleSelectItem(item)}
                        className={`flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors ${
                          isHighlightedLink && !item.isRead
                            ? 'border-mq-gold bg-mq-gold/10 hover:bg-mq-gold/15'
                            : item.isRead
                              ? 'border-mq-border/80 bg-mq-black/50 opacity-80 hover:border-mq-gold/50 hover:opacity-100'
                              : 'border-mq-gold/50 bg-mq-black hover:border-mq-gold'
                        }`}
                      >
                        {renderEventIcon(item.eventType)}
                        <div className="min-w-0 flex-1">
                          {signupBadge && (
                            <span
                              className={`mb-1 inline-flex rounded border px-1.5 py-0.5 text-[9px] font-semibold ${signupBadge.badgeClass}`}
                            >
                              {signupBadge.badgeLabel}
                            </span>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <p
                              className={`truncate text-xs ${
                                item.isRead
                                  ? 'font-medium text-mq-white/75'
                                  : 'font-semibold text-mq-white'
                              }`}
                            >
                              {signupBadge ? signupBadge.displayTitle : item.title}
                            </p>
                            <span className="shrink-0 font-mono text-[10px] text-mq-muted tabular-nums">
                              {formatNotificationRelativeTime(item.createdAt)}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-mq-muted">
                            {signupBadge ? signupBadge.displayMessage : item.message}
                          </p>
                          {item.isRead && (
                            <span
                              data-testid={`popover-read-badge-${item.id}`}
                              className="mt-1 inline-flex items-center gap-1 text-[10px] font-medium text-mq-muted/85"
                            >
                              <Check size={10} className="shrink-0 text-emerald-400/80" aria-hidden="true" />
                              Visualizada
                            </span>
                          )}
                        </div>
                        {!item.isRead && (
                          <span
                            data-testid={`popover-unread-dot-${item.id}`}
                            aria-hidden="true"
                            className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-mq-gold"
                          />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {isAuthenticated && (
            <div className="shrink-0 space-y-1.5 border-t border-mq-border bg-mq-black px-3 py-2">
              {onOpenNotificationsFull && notifications.length > 0 && (
                <button
                  type="button"
                  data-testid="open-notifications-full-screen-btn"
                  onClick={handleGoToFullPage}
                  className="flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-border text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                >
                  <Bell size={13} aria-hidden="true" />
                  <span>Ver todas as notificações</span>
                </button>
              )}

              <button
                type="button"
                data-testid="open-device-push-modal-btn"
                onClick={() => {
                  setOpen(false);
                  setDeviceModalOpen(true);
                }}
                className="flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
              >
                <BellRing size={13} aria-hidden="true" />
                <span>Notificações deste dispositivo</span>
              </button>
            </div>
          )}
        </div>
      )}

      {deviceModalOpen && user && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Notificações deste Dispositivo"
          data-testid="device-notifications-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs"
        >
          <div className="relative w-full max-w-lg">
            <button
              type="button"
              data-testid="close-device-push-modal-btn"
              onClick={() => setDeviceModalOpen(false)}
              aria-label="Fechar configurações de notificações"
              className="absolute top-3 right-3 z-10 flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-white"
            >
              <X size={15} aria-hidden="true" />
            </button>
            <DeviceNotificationsCard
              userId={user.id}
              isStaff={staff}
              adminSessionToken={adminSessionToken}
            />
          </div>
        </div>
      )}
    </div>
  );
}
