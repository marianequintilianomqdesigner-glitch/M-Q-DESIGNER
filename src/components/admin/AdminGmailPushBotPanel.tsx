import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Bot,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import {
  fetchGmailPushBotAdminStatus,
  processGmailPushBotQueueNow,
  runGmailPushBotTest,
  type GmailPushBotAdminStatus,
  type GmailPushBotLogEntry,
} from '../../services/gmailPushBotService';
import { toast } from '../../utils/toastBus';

interface AdminGmailPushBotPanelProps {
  readonly sessionToken: string | null;
}

const BOT_FLOW_LABELS: Record<string, string> = {
  first_login_code: 'Código 1º Acesso',
  password_reset_code: 'Redefinição de Senha',
  booking_confirmed: 'Agendamento Confirmado',
  booking_cancelled: 'Cancelamento',
  booking_rescheduled: 'Reagendamento',
  booking_missed_deadline: 'Atraso / Lista de Espera',
  renewal_requested: 'Solicitação de Renovação',
  renewal_decided: 'Decisão de Renovação',
  direct_message: 'Mensagem Direta',
  payment_receipt: 'Recibo de Pagamento',
  appointment_reminder: 'Lembrete de Horário',
  account_moderation: 'Aviso de Conta',
};

const TARGET_SCOPE_LABELS: Record<string, string> = {
  client_user: 'Cliente',
  admin_only: 'Admin',
  both: 'Ambos',
};

function formatManausDateTime(iso: string): string {
  try {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Manaus',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(parsed);
  } catch {
    return iso;
  }
}

function getChannelBadge(channel: GmailPushBotLogEntry['channel']): {
  label: string;
  className: string;
} {
  if (channel === 'gmail') {
    return {
      label: 'Gmail',
      className: 'border-mq-gold/45 bg-mq-gold/10 text-mq-gold',
    };
  }
  if (channel === 'push') {
    return {
      label: 'Push',
      className: 'border-emerald-400/40 bg-emerald-950/40 text-emerald-200',
    };
  }
  return {
    label: 'Motor',
    className: 'border-mq-border bg-mq-charcoal text-mq-muted',
  };
}

function getStatusBadge(status: GmailPushBotLogEntry['status']): {
  label: string;
  className: string;
} {
  if (status === 'sent') {
    return {
      label: 'Enviado',
      className: 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200',
    };
  }
  if (status === 'failed') {
    return {
      label: 'Falha',
      className: 'border-red-400/45 bg-red-950/40 text-red-200',
    };
  }
  return {
    label: 'Ignorado',
    className: 'border-mq-border bg-mq-black text-mq-muted',
  };
}

export function AdminGmailPushBotPanel({
  sessionToken,
}: AdminGmailPushBotPanelProps) {
  const [status, setStatus] = useState<GmailPushBotAdminStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [processingQueue, setProcessingQueue] = useState<boolean>(false);
  const [runningTest, setRunningTest] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setLoadError(null);

      try {
        const data = await fetchGmailPushBotAdminStatus(sessionToken);
        setStatus(data);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar o status do Robô Gmail & Push.';
        setLoadError(message);
        if (mode === 'refresh') {
          toast.error(message);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    void loadStatus('initial');
  }, [loadStatus]);

  const handleProcessQueue = async () => {
    if (processingQueue) return;
    setProcessingQueue(true);
    try {
      const result = await processGmailPushBotQueueNow(sessionToken);
      if (!result.ok) {
        toast.error(result.error ?? 'Falha ao processar a fila do robô.');
      } else {
        const summary =
          result.detail ??
          `Fila processada: ${result.sent ?? 0} enviado(s), ${result.failed ?? 0} falha(s).`;
        toast.success(summary);
        await loadStatus('refresh');
      }
    } catch {
      toast.error('Erro de conexão ao processar a fila do robô.');
    } finally {
      setProcessingQueue(false);
    }
  };

  const handleRunTest = async () => {
    if (runningTest) return;
    setRunningTest(true);
    try {
      const result = await runGmailPushBotTest(sessionToken);
      if (!result.ok) {
        toast.error(
          result.error ?? 'Não foi possível concluir o teste do robô.',
        );
      } else {
        toast.success(
          result.detail ??
            `Teste enviado: ${result.gmailSent ?? 0} Gmail e ${result.pushSent ?? 0} Push administrativo.`,
        );
        await loadStatus('refresh');
      }
    } catch {
      toast.error('Erro de conexão ao disparar teste do robô.');
    } finally {
      setRunningTest(false);
    }
  };

  if (loading && !status) {
    return (
      <div
        data-testid="admin-gmail-push-bot-panel"
        className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal p-6"
      >
        <div className="flex items-center gap-2 text-xs text-mq-muted">
          <Loader2 size={15} className="animate-spin text-mq-gold" aria-hidden="true" />
          <span>Carregando status do Robô Gmail &amp; Push...</span>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="admin-gmail-push-bot-panel"
      className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden pr-0.5"
    >
      {/* Cabeçalho e ações imediatas */}
      <div className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-4">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Bot size={16} className="shrink-0 text-mq-gold" aria-hidden="true" />
              <h2 className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
                Robô Inteligente Gmail &amp; Push
              </h2>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-mq-muted">
              100% gratuito para clientes cadastradas e equipe. WhatsApp e Instagram permanecem ativos apenas nos convites de Pré-Cadastro.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
            <button
              type="button"
              data-testid="bot-run-test-btn"
              disabled={runningTest || processingQueue}
              onClick={() => void handleRunTest()}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
            >
              {runningTest ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Send size={13} aria-hidden="true" />
              )}
              <span>{runningTest ? 'Testando...' : 'Testar Robô'}</span>
            </button>

            <button
              type="button"
              data-testid="bot-process-queue-btn"
              disabled={processingQueue || runningTest}
              onClick={() => void handleProcessQueue()}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 disabled:opacity-55"
            >
              {processingQueue ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Play size={13} aria-hidden="true" />
              )}
              <span>{processingQueue ? 'Processando...' : 'Processar Fila'}</span>
            </button>

            <button
              type="button"
              data-testid="bot-refresh-btn"
              disabled={refreshing}
              onClick={() => void loadStatus('refresh')}
              aria-label="Atualizar status do Robô Gmail e Push"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-55"
            >
              <RefreshCw
                size={13}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Atualizar</span>
            </button>
          </div>
        </div>

        {loadError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-2 text-[11px] text-red-200"
          >
            <AlertTriangle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
            <span className="min-w-0 break-words">{loadError}</span>
          </div>
        )}
      </div>

      {/* Saúde dos canais + Isolamento de dispositivos */}
      {status && (
        <>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Canal Gmail SMTP */}
            <div
              data-testid="bot-channel-gmail"
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 lg:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mail size={15} className="text-mq-gold" aria-hidden="true" />
                  <span className="text-xs font-semibold text-mq-white">
                    Gmail SMTP Oficial
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    status.gmailSmtpConfigured
                      ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                      : 'border-amber-400/45 bg-amber-950/35 text-amber-200'
                  }`}
                >
                  {status.gmailSmtpConfigured ? (
                    <CheckCircle2 size={11} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={11} aria-hidden="true" />
                  )}
                  {status.gmailSmtpConfigured ? 'Conectado' : 'Pendente'}
                </span>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                <p className="text-[10px] text-mq-muted">Remetente protegido</p>
                <p className="mt-0.5 truncate font-mono text-xs text-mq-white">
                  {status.gmailSenderMasked || 'Não configurado'}
                </p>
              </div>
              <p className="text-[11px] text-mq-muted">
                Dispara códigos, confirmações, recibos e mensagens com fallback automático quando o aparelho está sem Push.
              </p>
            </div>

            {/* Canal Web Push VAPID */}
            <div
              data-testid="bot-channel-push"
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 lg:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BellRing size={15} className="text-mq-gold" aria-hidden="true" />
                  <span className="text-xs font-semibold text-mq-white">
                    Web Push PWA (VAPID)
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    status.vapidConfigured
                      ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                      : 'border-amber-400/45 bg-amber-950/35 text-amber-200'
                  }`}
                >
                  {status.vapidConfigured ? (
                    <CheckCircle2 size={11} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={11} aria-hidden="true" />
                  )}
                  {status.vapidConfigured ? 'Ativo' : 'Pendente'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div
                  data-testid="bot-devices-clients"
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                >
                  <div className="flex items-center gap-1 text-[10px] text-mq-muted">
                    <Users size={11} className="text-mq-gold" aria-hidden="true" />
                    <span>Clientes</span>
                  </div>
                  <p className="mt-0.5 font-mono text-base font-bold text-mq-white tabular-nums">
                    {status.activeDevices.clients}
                  </p>
                </div>

                <div
                  data-testid="bot-devices-admins"
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                >
                  <div className="flex items-center gap-1 text-[10px] text-mq-muted">
                    <ShieldCheck size={11} className="text-mq-gold" aria-hidden="true" />
                    <span>Equipe Admin</span>
                  </div>
                  <p className="mt-0.5 font-mono text-base font-bold text-mq-white tabular-nums">
                    {status.activeDevices.admins}
                  </p>
                </div>
              </div>

              <p className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                <Smartphone size={12} className="shrink-0 text-mq-gold" aria-hidden="true" />
                <span>Isolamento estrito por conta e perfil ativo no aparelho.</span>
              </p>
            </div>

            {/* Fila e métricas */}
            <div
              data-testid="bot-queue-metrics"
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 lg:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-mq-white">
                  Fila &amp; Disparos
                </span>
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-mq-gold tabular-nums">
                  <Clock size={11} aria-hidden="true" />
                  Hoje: {status.sentToday}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <p className="text-[10px] text-mq-muted">Na fila</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-mq-gold tabular-nums">
                    {status.counts.queued + status.counts.processing}
                  </p>
                </div>
                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <p className="text-[10px] text-mq-muted">Entregues</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-emerald-300 tabular-nums">
                    {status.counts.sent}
                  </p>
                </div>
                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <p className="text-[10px] text-mq-muted">Falhas</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-red-300 tabular-nums">
                    {status.counts.failed}
                  </p>
                </div>
                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <p className="text-[10px] text-mq-muted">Total histórico</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-mq-white tabular-nums">
                    {status.counts.total}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Últimos 20 disparos */}
          <div
            data-testid="bot-logs-section"
            className="flex flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-mq-border pb-2">
              <h3 className="text-xs font-semibold text-mq-gold">
                Últimos disparos (até 20 registros)
              </h3>
              <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                {status.lastLogs.length}{' '}
                {status.lastLogs.length === 1 ? 'registro' : 'registros'}
              </span>
            </div>

            {status.lastLogs.length === 0 ? (
              <div className="rounded-lg border border-mq-border bg-mq-black px-4 py-6 text-center text-xs text-mq-muted">
                Nenhum disparo registrado ainda. Clique em{' '}
                <strong className="text-mq-white">Testar Robô</strong> para validar Gmail e Push agora.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {status.lastLogs.slice(0, 20).map((entry) => {
                  const channelBadge = getChannelBadge(entry.channel);
                  const statusBadge = getStatusBadge(entry.status);
                  const flowLabel =
                    BOT_FLOW_LABELS[entry.bot_flow] ?? entry.bot_flow;
                  const scopeLabel =
                    TARGET_SCOPE_LABELS[entry.target_scope] ??
                    entry.target_scope;

                  return (
                    <div
                      key={entry.id}
                      className="flex flex-col gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${channelBadge.className}`}
                          >
                            {channelBadge.label}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                          <span className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-muted">
                            {scopeLabel}
                          </span>
                          <span className="truncate text-xs font-semibold text-mq-white">
                            {flowLabel}
                          </span>
                        </div>

                        {entry.recipient_label && (
                          <p className="mt-1 truncate text-[11px] text-mq-white/90">
                            {entry.recipient_label}
                          </p>
                        )}
                        {entry.detail && (
                          <p className="mt-0.5 break-words text-[11px] text-mq-muted">
                            {entry.detail}
                          </p>
                        )}
                      </div>

                      <span className="shrink-0 font-mono text-[10px] text-mq-muted tabular-nums">
                        {formatManausDateTime(entry.created_at)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
