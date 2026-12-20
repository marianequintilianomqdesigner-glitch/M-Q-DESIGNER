import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { Archive, Bell, CalendarCheck, CheckCheck, ChevronLeft, X } from 'lucide-react';
import {
  isNotificationAutoResolved,
  loadNotificationDetail,
  loadNotifications,
  markNotificationRead,
  type NotificationActor,
  type NotificationDetailResult,
  type NotificationFilter,
  type NotificationItem,
} from '../../services/notificationsService';
import {
  loadArchives,
  type ArchiveItem,
  type ArchiveListResult,
} from '../../services/archivesService';
import { getClientSignupNotificationBadge } from '../../utils/archivesNotifications';

interface NotificationCenterPanelProps {
  readonly open: boolean;
  readonly actor: NotificationActor;
  readonly onClose: () => void;
  readonly onOpenAgenda?: () => void;
}

type CenterTab = 'alerts' | 'archives';

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function prettyValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

const DETAIL_LABELS: Record<string, string> = {
  booking_code: 'Código',
  service_name: 'Serviço',
  price: 'Valor',
  scheduled_date: 'Data',
  start_time: 'Início',
  end_time: 'Fim',
  status: 'Status',
  cancellation_reason: 'Motivo do cancelamento',
  method: 'Forma de pagamento',
  amount_paid: 'Valor pago',
  receipt_code: 'Recibo',
  archive_reason: 'Motivo do arquivamento',
  full_name: 'Cliente',
  phone: 'Telefone',
  first_name: 'Cliente',
  notes: 'Observações',
  title: 'Título',
  subtitle: 'Detalhe',
};

export function NotificationCenterPanel({
  open,
  actor,
  onClose,
  onOpenAgenda,
}: NotificationCenterPanelProps) {
  const [tab, setTab] = useState<CenterTab>('alerts');
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useAutoDismiss(error, () => setError(null), 6000);
  const [detail, setDetail] = useState<NotificationDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [archives, setArchives] = useState<ArchiveListResult | null>(null);
  const [archivesLoading, setArchivesLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await loadNotifications(actor, {
        scope: 'full',
        filter,
        limit: 100,
      });
      setItems(result.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao carregar as notificações.',
      );
    } finally {
      setLoading(false);
    }
  }, [actor, filter]);

  useEffect(() => {
    if (!open || tab !== 'alerts') return;
    void refresh();
  }, [open, tab, refresh]);

  useEffect(() => {
    if (!open || tab !== 'archives') return;
    let active = true;
    setArchivesLoading(true);
    loadArchives(actor, { limit: 100 })
      .then((result) => {
        if (active) setArchives(result);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            err instanceof Error ? err.message : 'Falha ao carregar os arquivos.',
          );
        }
      })
      .finally(() => {
        if (active) setArchivesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab, actor]);

  const openDetail = async (item: NotificationItem) => {
    setDetail({ ok: true, notification: item });
    setDetailLoading(true);
    try {
      const result = await loadNotificationDetail(actor, item.id);
      setDetail(result);
      if (!item.isRead) {
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, isRead: true } : row)),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao abrir o detalhe.');
    } finally {
      setDetailLoading(false);
    }
  };

  const markAll = async () => {
    setItems((prev) => prev.map((row) => ({ ...row, isRead: true })));
    await markNotificationRead(actor, { markAll: true }).catch(() => undefined);
  };

  const relatedRows = useMemo(() => {
    const related = detail?.relatedData ?? {};
    const rows: { key: string; value: string }[] = [];

    for (const key of ['appointment', 'payment', 'receipt', 'archive', 'renewal_request']) {
      const block = related[key];
      if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
      for (const [field, value] of Object.entries(block as Record<string, unknown>)) {
        if (['id', 'payload', 'metadata', 'created_at', 'updated_at'].includes(field)) {
          continue;
        }
        if (value === null || value === '' || typeof value === 'object') continue;
        rows.push({
          key: DETAIL_LABELS[field] ?? field,
          value: prettyValue(value),
        });
      }
    }

    const serviceName = related.service_name;
    if (typeof serviceName === 'string' && serviceName.trim()) {
      rows.unshift({ key: 'Serviço', value: serviceName });
    }

    const history = related.status_history;
    if (Array.isArray(history)) {
      rows.push({ key: 'Mudanças de status', value: String(history.length) });
    }

    return rows.slice(0, 14);
  }, [detail]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Central de notificações"
      data-testid="notifications-full-screen"
      className="fixed inset-0 z-[60] flex flex-col bg-mq-black pb-[var(--safe-bottom)] text-mq-white"
    >
      <div aria-hidden="true" className="safe-top-strip" />
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {detail ? (
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="Voltar para a lista"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border text-mq-muted hover:border-mq-gold hover:text-mq-gold"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
          ) : null}
          <div className="min-w-0">
            <p className="truncate font-display text-sm font-semibold">
              {detail ? 'Detalhe da notificação' : 'Central de Notificações'}
            </p>
            <p className="truncate text-[10px] text-mq-muted">
              {tab === 'alerts'
                ? 'Tudo que aconteceu na agenda, mesmo o que saiu do sininho'
                : 'Histórico arquivado do estúdio'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {!detail && tab === 'alerts' ? (
            <button
              type="button"
              onClick={() => void markAll()}
              className="flex h-9 items-center gap-1 rounded-lg border border-mq-border px-2 text-[10px] font-semibold text-mq-gold hover:border-mq-gold"
            >
              <CheckCheck size={13} aria-hidden="true" />
              <span>Lidas</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar central de notificações"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border text-mq-muted hover:border-mq-gold hover:text-mq-white"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {!detail ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-mq-border px-3 py-2">
          <button
            type="button"
            onClick={() => setTab('alerts')}
            className={`flex min-h-[32px] flex-1 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold ${
              tab === 'alerts'
                ? 'bg-mq-gold text-mq-black'
                : 'border border-mq-border text-mq-muted'
            }`}
          >
            <Bell size={12} aria-hidden="true" />
            <span>Alertas</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('archives')}
            className={`flex min-h-[32px] flex-1 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold ${
              tab === 'archives'
                ? 'bg-mq-gold text-mq-black'
                : 'border border-mq-border text-mq-muted'
            }`}
          >
            <Archive size={12} aria-hidden="true" />
            <span>Arquivos</span>
          </button>
        </div>
      ) : null}

      {tab === 'alerts' && !detail ? (
        <div className="flex shrink-0 items-center gap-1.5 px-3 py-2">
          {(
            [
              { id: 'all', label: 'Todas' },
              { id: 'unread', label: 'Não lidas' },
              { id: 'read', label: 'Lidas' },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setFilter(option.id)}
              className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${
                filter === option.id
                  ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                  : 'border-mq-border text-mq-muted'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}

      <main className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {error ? (
          <p className="mb-2 rounded-lg border border-red-400/40 bg-red-950/30 px-3 py-2 text-[11px] text-red-200">
            {error}
          </p>
        ) : null}

        {detail ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3">
              <p className="text-sm font-semibold text-mq-white">
                {detail.notification?.title ?? 'Notificação'}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-mq-muted">
                {detail.notification?.message ?? ''}
              </p>
              {detail.notification?.createdAt ? (
                <p className="mt-1.5 font-mono text-[10px] text-mq-muted">
                  {formatDateTime(detail.notification.createdAt)}
                </p>
              ) : null}
            </div>

            {detailLoading ? (
              <p className="py-4 text-center text-xs text-mq-muted">Carregando...</p>
            ) : null}

            {relatedRows.length > 0 ? (
              <dl className="divide-y divide-mq-border rounded-xl border border-mq-border">
                {relatedRows.map((row, index) => (
                  <div
                    key={`${row.key}-${index}`}
                    className="flex items-start justify-between gap-3 px-3 py-2 text-[11px]"
                  >
                    <dt className="text-mq-muted">{row.key}</dt>
                    <dd className="max-w-[60%] break-words text-right font-mono text-mq-white">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}

            {detail.availableActions && detail.availableActions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {detail.availableActions.includes('open_appointment') && onOpenAgenda ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAgenda();
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black"
                  >
                    <CalendarCheck size={13} aria-hidden="true" />
                    <span>Abrir agenda</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : tab === 'alerts' ? (
          loading ? (
            <p className="py-6 text-center text-xs text-mq-muted">Carregando...</p>
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-xs text-mq-muted">
              Nenhuma notificação neste filtro.
            </p>
          ) : (
            <ul className="space-y-2">
              {items.map((item) => {
                const signupBadge = getClientSignupNotificationBadge(item);
                const isHighlightedLink =
                  signupBadge?.origin === 'preregistration_link';
                const isAutoResolved = isNotificationAutoResolved(item);
                const effectivelyRead = item.isRead || isAutoResolved;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void openDetail(item)}
                      className={`w-full rounded-xl border p-2.5 text-left ${
                        isAutoResolved
                          ? 'border-mq-border/75 bg-mq-black/45 opacity-80'
                          : isHighlightedLink && !effectivelyRead
                            ? 'border-mq-gold bg-mq-gold/10'
                            : effectivelyRead
                              ? 'border-mq-border bg-mq-black/60'
                              : 'border-mq-gold/45 bg-mq-charcoal'
                      }`}
                    >
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        {item.notificationCode && (
                          <span className="inline-flex rounded border border-mq-border bg-mq-black px-1.5 py-0.5 font-mono text-[9px] font-semibold text-mq-muted">
                            {item.notificationCode}
                          </span>
                        )}
                        {signupBadge && (
                          <span
                            className={`inline-flex rounded border px-1.5 py-0.5 text-[9px] font-semibold ${signupBadge.badgeClass}`}
                          >
                            {signupBadge.badgeLabel}
                          </span>
                        )}
                        {isAutoResolved && (
                          <span className="inline-flex rounded border border-emerald-500/35 bg-emerald-950/35 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                            Resolvida automaticamente
                          </span>
                        )}
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 truncate text-xs font-semibold text-mq-white">
                          {signupBadge ? signupBadge.displayTitle : item.title}
                        </p>
                        <span className="shrink-0 font-mono text-[10px] text-mq-muted">
                          {formatDateTime(item.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-mq-muted">
                        {signupBadge
                          ? signupBadge.displayMessage
                          : item.summaryShort ?? item.message}
                      </p>
                      {isAutoResolved && item.autoReadReason && (
                        <p className="mt-1 text-[10px] text-emerald-300/85">
                          {item.autoReadReason}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : archivesLoading ? (
          <p className="py-6 text-center text-xs text-mq-muted">Carregando...</p>
        ) : !archives || archives.items.length === 0 ? (
          <p className="py-6 text-center text-xs text-mq-muted">
            Nenhum registro arquivado ainda.
          </p>
        ) : (
          <ul className="space-y-2">
            {archives.items.map((item: ArchiveItem) => (
              <li
                key={item.id}
                className="rounded-xl border border-mq-border bg-mq-charcoal p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 truncate text-xs font-semibold text-mq-white">
                    {item.title}
                  </p>
                  <span className="shrink-0 font-mono text-[10px] text-mq-muted">
                    {item.referenceDate ? formatDateTime(item.referenceDate) : ''}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-mq-muted">
                  {item.subtitle ?? item.clientLabel}
                </p>
                {item.archiveReason ? (
                  <p className="mt-1 text-[10px] text-mq-muted">
                    Motivo: {item.archiveReason}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
