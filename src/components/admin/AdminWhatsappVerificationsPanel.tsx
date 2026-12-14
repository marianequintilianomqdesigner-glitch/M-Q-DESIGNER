import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { getSupabaseClient } from '../../lib/supabase';
import {
  approveWhatsappVerificationManually,
  listPendingWhatsappVerifications,
  prepareAdminWhatsappVerificationSend,
  subscribeWhatsappVerificationsChanged,
} from '../../services/whatsappVerificationService';
import { subscribeNotificationsSync } from '../../services/notificationsService';
import { toast } from '../../utils/toastBus';
import { openExternalMessengerLink } from '../../utils/whatsapp';
import {
  computeRemainingExpiryLabel,
  formatPhoneDisplayBR,
  getVerificationStatusLabel,
  type PendingWhatsappVerificationItem,
} from '../../utils/whatsappVerification';

export interface AdminWhatsappVerificationsPanelProps {
  readonly sessionToken?: string | null;
  readonly externalSearch?: string;
  readonly onCountChange?: (count: number) => void;
  readonly onClientApproved?: () => void;
}

export function AdminWhatsappVerificationsPanel({
  sessionToken,
  externalSearch,
  onCountChange,
  onClientApproved,
}: AdminWhatsappVerificationsPanelProps) {
  const [items, setItems] = useState<PendingWhatsappVerificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [internalSearch, setInternalSearch] = useState<string>('');
  const effectiveSearch =
    externalSearch !== undefined ? externalSearch : internalSearch;
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [fallbackLinks, setFallbackLinks] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const loadPending = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const result = await listPendingWhatsappVerifications(
          sessionToken,
          effectiveSearch,
        );
        setItems(result.items);
        onCountChange?.(result.pendingCount);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken, effectiveSearch, onCountChange],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPending(false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadPending]);

  // Atualiza contagem regressiva a cada segundo enquanto houver itens pendentes
  useEffect(() => {
    if (items.length === 0) return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [items.length]);

  // Atualização em tempo real via notification_events + barramento interno
  useEffect(() => {
    const unsubInternal = subscribeWhatsappVerificationsChanged(() => {
      void loadPending(true);
    });
    const unsubNotifSync = subscribeNotificationsSync(() => {
      void loadPending(true);
    });

    const supabase = getSupabaseClient();
    let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null =
      null;
    if (supabase) {
      channel = supabase
        .channel('mq-admin-whatsapp-verifications')
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notification_events',
            filter: 'recipient_role=eq.admin',
          },
          (payload) => {
            const row = payload.new as Record<string, unknown> | null;
            if (
              row?.event_type === 'whatsapp_verification_requested' ||
              row?.category === 'verifications'
            ) {
              void loadPending(true);
            }
          },
        )
        .subscribe();
    }

    return () => {
      unsubInternal();
      unsubNotifSync();
      if (supabase && channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [loadPending]);

  const handlePrepareSend = async (item: PendingWhatsappVerificationItem) => {
    if (sendingId || approvingId) return;
    setSendingId(item.id);
    try {
      const result = await prepareAdminWhatsappVerificationSend(
        item.id,
        sessionToken,
      );
      if (!result.ok || !result.whatsappSendUrl) {
        toast.error(
          result.error ||
            'Não foi possível preparar o envio do código no WhatsApp.',
        );
        void loadPending(true);
        return;
      }

      setFallbackLinks((prev) => ({
        ...prev,
        [item.id]: result.whatsappSendUrl!,
      }));

      setItems((prev) =>
        prev.map((curr) =>
          curr.id === item.id
            ? {
                ...curr,
                status: 'sent_to_whatsapp',
                sentAt: result.sentAt ?? new Date().toISOString(),
              }
            : curr,
        ),
      );

      openExternalMessengerLink(result.whatsappSendUrl);
      toast.success(
        `Mensagem pronta para ${item.clientFullName}! Basta tocar em Enviar no WhatsApp Business.`,
      );
    } finally {
      setSendingId(null);
    }
  };

  const handleManualApprove = async (item: PendingWhatsappVerificationItem) => {
    if (approvingId || sendingId) return;
    setApprovingId(item.id);
    try {
      const result = await approveWhatsappVerificationManually(
        item.id,
        sessionToken,
      );
      if (!result.ok) {
        toast.error(
          result.error || 'Não foi possível aprovar manualmente esta cliente.',
        );
        return;
      }

      setItems((prev) => {
        const next = prev.filter((curr) => curr.id !== item.id);
        onCountChange?.(next.length);
        return next;
      });
      onClientApproved?.();
      toast.success(
        `${item.clientFullName} foi aprovada manualmente e liberada no portal!`,
      );
    } finally {
      setApprovingId(null);
    }
  };

  return (
    <div
      data-testid="admin-whatsapp-verifications-panel"
      className="flex h-full min-h-0 flex-col gap-3"
    >
      {/* Barra de busca e atualização (somente quando não controlada pelo cabeçalho do CRM) */}
      {externalSearch === undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mq-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={internalSearch}
              onChange={(e) => setInternalSearch(e.target.value)}
              placeholder="Buscar cliente por nome, telefone ou e-mail..."
              className="min-h-[40px] w-full rounded-lg border border-mq-border bg-mq-black py-1.5 pr-3 pl-9 text-xs text-mq-white placeholder:text-mq-muted outline-none focus:border-mq-gold"
            />
          </div>

          <button
            type="button"
            onClick={() => void loadPending(true)}
            disabled={refreshing || loading}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 py-1.5 text-xs font-medium text-mq-white transition-colors hover:border-mq-gold/50 hover:text-mq-gold disabled:opacity-50"
          >
            <RefreshCw
              size={14}
              className={refreshing ? 'animate-spin text-mq-gold' : ''}
              aria-hidden="true"
            />
            Atualizar
          </button>
        </div>
      )}

      {/* Lista isolada com scroll próprio */}
      <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto pr-0.5">
        {loading ? (
          <div className="flex h-48 items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal/50">
            <div className="flex items-center gap-2.5 text-xs text-mq-muted">
              <Loader2 size={16} className="animate-spin text-mq-gold" />
              Carregando solicitações de verificação...
            </div>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal/60 px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
              <ShieldCheck size={22} aria-hidden="true" />
            </div>
            <h3 className="mt-3 font-display text-base font-semibold text-mq-white">
              Nenhuma verificação pendente
            </h3>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-mq-muted">
              Quando uma nova cliente solicitar o código de 6 dígitos no
              primeiro acesso, ela aparecerá aqui em tempo real para envio em 1
              toque ou aprovação manual.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {items.map((item) => {
              const expiry = computeRemainingExpiryLabel(
                item.expiresAt,
                nowMs,
              );
              const isSent = item.status === 'sent_to_whatsapp';
              const isSending = sendingId === item.id;
              const isApproving = approvingId === item.id;
              const fallbackUrl = fallbackLinks[item.id];

              return (
                <article
                  key={item.id}
                  data-testid={`whatsapp-verification-card-${item.id}`}
                  className="flex flex-col justify-between gap-3.5 rounded-xl border border-mq-border bg-mq-charcoal p-4 transition-colors hover:border-mq-gold/40"
                >
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-display text-base font-semibold text-mq-white">
                          {item.clientFullName}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-mq-white/75">
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Phone size={12} className="text-mq-gold" aria-hidden="true" />
                            {formatPhoneDisplayBR(item.phone || item.clientPhone)}
                          </span>
                          {item.clientEmail && (
                            <span className="inline-flex min-w-0 items-center gap-1 text-mq-muted">
                              <Mail size={12} aria-hidden="true" />
                              <span className="truncate">{item.clientEmail}</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                          isSent
                            ? 'border-sky-400/35 bg-sky-500/10 text-sky-200'
                            : 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                        }`}
                      >
                        {getVerificationStatusLabel(item.status)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-white/10 bg-mq-black/60 px-3 py-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium tabular-nums ${
                          expiry.expired ? 'text-rose-300' : 'text-mq-gold'
                        }`}
                      >
                        <Clock size={13} aria-hidden="true" />
                        {expiry.label}
                      </span>
                      <span className="text-[11px] tabular-nums text-mq-muted">
                        Tentativas: {item.attempts}/{item.maxAttempts}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => void handlePrepareSend(item)}
                      disabled={isSending || isApproving || expiry.expired}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-mq-gold px-3.5 py-2.5 text-xs font-semibold text-mq-black transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {isSending ? (
                        <>
                          <Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                          Preparando código...
                        </>
                      ) : (
                        <>
                          <MessageCircle size={14} aria-hidden="true" />
                          Enviar Código no WhatsApp
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleManualApprove(item)}
                      disabled={isSending || isApproving}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-mq-white/15 bg-mq-black px-3.5 py-2.5 text-xs font-medium text-mq-white transition-colors hover:border-emerald-400/50 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {isApproving ? (
                        <>
                          <Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                          Aprovando...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={14} aria-hidden="true" />
                          Aprovar Manualmente
                        </>
                      )}
                    </button>
                  </div>

                  {fallbackUrl && (
                    <a
                      href={fallbackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/35 bg-mq-gold/10 px-3 py-1.5 text-[11px] font-medium text-mq-gold transition-colors hover:bg-mq-gold/20"
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      Reabrir mensagem pronta no WhatsApp
                    </a>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
