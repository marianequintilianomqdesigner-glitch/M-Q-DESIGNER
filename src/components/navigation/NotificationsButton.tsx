import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarCheck,
  CalendarClock,
  CheckCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { bootstrapSupabaseClient, getSupabaseClient } from '../../lib/supabase';
import {
  fetchAdminNotifications,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
} from '../../services/appointmentsService';
import {
  isStaffRole,
  type NotificationEventRecord,
} from '../../utils/scheduling';

interface NotificationsButtonProps {
  readonly user?: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly onOpenAgenda?: () => void;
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

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Agora';
  if (diffMin < 60) return `Há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Há ${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  return `Há ${diffDays}d`;
}

export function NotificationsButton({
  user = null,
  adminSessionToken = null,
  onOpenAgenda,
}: NotificationsButtonProps) {
  const staff = isStaffRole(user?.role);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationEventRecord[]>(
    [],
  );
  const [loading, setLoading] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(readSoundPreference);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const loadNotifications = useCallback(async () => {
    if (!staff) return;
    setLoading(true);
    try {
      const list = await fetchAdminNotifications(adminSessionToken);
      setNotifications(list);
    } catch {
      // Mantém lista atual caso falhe silenciosamente
    } finally {
      setLoading(false);
    }
  }, [staff, adminSessionToken]);

  // Carga inicial + inscrição real em tempo real via Supabase Realtime (postgres_changes)
  useEffect(() => {
    if (!staff) {
      setNotifications([]);
      return;
    }

    let active = true;
    void loadNotifications();

    let cleanupChannel: (() => void) | null = null;

    const subscribeRealtime = async () => {
      const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
      if (!active || !client) return;

      const channel = client
        .channel(`mq-notification-events-${user?.id ?? 'staff'}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notification_events',
          },
          (payload) => {
            const raw = payload.new as Record<string, unknown> | null;
            if (!raw || typeof raw.id !== 'string') return;

            const incoming: NotificationEventRecord = {
              id: raw.id,
              recipientRole:
                typeof raw.recipient_role === 'string'
                  ? raw.recipient_role
                  : 'owner',
              eventType:
                typeof raw.event_type === 'string' ? raw.event_type : 'event',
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

            // Idempotência obrigatória: ignora se o mesmo evento já estiver na lista
            setNotifications((prev) => {
              if (prev.some((item) => item.id === incoming.id)) {
                return prev;
              }
              return [incoming, ...prev].slice(0, 40);
            });

            if (soundEnabledRef.current) {
              playSubtleChime();
            }
          },
        )
        .subscribe();

      cleanupChannel = () => {
        void client.removeChannel(channel);
      };
    };

    void subscribeRealtime();

    return () => {
      active = false;
      cleanupChannel?.();
    };
  }, [staff, user?.id, loadNotifications]);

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

  const unreadCount = useMemo(
    () => notifications.filter((item) => !item.isRead).length,
    [notifications],
  );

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

  const handleMarkRead = async (id: string) => {
    setNotifications((prev) =>
      prev.map((item) => (item.id === id ? { ...item, isRead: true } : item)),
    );
    await markAdminNotificationRead(adminSessionToken, id).catch(() => undefined);
  };

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })));
    await markAllAdminNotificationsRead(adminSessionToken).catch(() => undefined);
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
          if (next && staff) {
            void loadNotifications();
          }
        }}
        aria-label={
          unreadCount > 0
            ? `Notificações (${unreadCount} não lidas)`
            : 'Notificações'
        }
        aria-expanded={open}
        className="relative flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
      >
        <Bell size={18} aria-hidden="true" />
        {staff && unreadCount > 0 && (
          <span
            data-testid="notifications-unread-badge"
            className="absolute -top-1 -right-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-mq-gold px-1 font-mono text-[10px] font-bold text-mq-black tabular-nums"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Central de notificações"
          data-testid="notifications-popover"
          className="absolute right-0 top-[52px] z-50 flex max-h-[72dvh] w-[min(340px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border border-mq-gold/45 bg-mq-charcoal shadow-2xl"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-3.5 py-2.5">
            <div>
              <p className="font-display text-sm font-semibold text-mq-white">
                Central de Notificações
              </p>
              {staff && (
                <p className="text-[10px] text-mq-muted">
                  Alertas da agenda em tempo real
                </p>
              )}
            </div>

            {staff && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={
                    soundEnabled ? 'Silenciar alerta sonoro' : 'Ativar alerta sonoro'
                  }
                  title={
                    soundEnabled ? 'Som de alerta ativado' : 'Som de alerta silenciado'
                  }
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
                >
                  {soundEnabled ? (
                    <Volume2 size={14} aria-hidden="true" />
                  ) : (
                    <VolumeX size={14} aria-hidden="true" />
                  )}
                </button>

                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleMarkAllRead();
                    }}
                    aria-label="Marcar todas como lidas"
                    title="Marcar todas como lidas"
                    className="flex h-8 items-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-2 text-[10px] font-semibold text-mq-gold transition-colors hover:border-mq-gold"
                  >
                    <CheckCheck size={13} aria-hidden="true" />
                    <span>Lidas</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="mq-scroll-isolated min-h-0 flex-1 p-2.5">
            {!staff ? (
              <p className="py-6 text-center text-xs leading-relaxed text-mq-muted">
                Acompanhe o status das suas reservas em &ldquo;Minhas Reservas&rdquo;.
              </p>
            ) : loading && notifications.length === 0 ? (
              <p className="py-6 text-center text-xs text-mq-muted">
                Carregando alertas...
              </p>
            ) : notifications.length === 0 ? (
              <p className="py-6 text-center text-xs leading-relaxed text-mq-muted">
                Nenhuma notificação da agenda no momento.
              </p>
            ) : (
              <ul className="space-y-2">
                {notifications.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!item.isRead) {
                          void handleMarkRead(item.id);
                        }
                        if (onOpenAgenda) {
                          setOpen(false);
                          onOpenAgenda();
                        }
                      }}
                      className={`flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors ${
                        item.isRead
                          ? 'border-mq-border bg-mq-black/55 opacity-75 hover:opacity-100'
                          : 'border-mq-gold/45 bg-mq-black hover:border-mq-gold'
                      }`}
                    >
                      {renderEventIcon(item.eventType)}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {item.title}
                          </p>
                          <span className="shrink-0 font-mono text-[10px] text-mq-muted">
                            {formatRelativeTime(item.createdAt)}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-mq-muted">
                          {item.message}
                        </p>
                      </div>
                      {!item.isRead && (
                        <span
                          aria-hidden="true"
                          className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-mq-gold"
                        />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {staff && onOpenAgenda && (
            <div className="shrink-0 border-t border-mq-border bg-mq-black px-3 py-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAgenda();
                }}
                className="flex min-h-[36px] w-full items-center justify-center rounded-lg border border-mq-gold/50 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                Abrir gestão da agenda
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
