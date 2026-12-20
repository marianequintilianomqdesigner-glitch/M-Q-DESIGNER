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
  Save,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import {
  fetchBotSettings,
  fetchGmailPushBotAdminStatus,
  fetchGmailPushBotHealth,
  processGmailPushBotQueueNow,
  runGmailPushBotTest,
  updateBotSettings,
  type GmailPushBotAdminStatus,
  type GmailPushBotHealthStatus,
  type GmailPushBotLogEntry,
  type GmailPushBotSettings,
  type GmailPushBotSettingsDraft,
} from '../../services/gmailPushBotService';
import { toast } from '../../utils/toastBus';
import { OwnerBotHealthBanner } from './OwnerBotHealthBanner';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { SettingsAccountSkeleton } from '../ui/ScreenSkeleton';

const BOT_STATUS_CACHE_KEY = 'admin:bot:status';
const BOT_SETTINGS_CACHE_KEY = 'admin:bot:settings';
interface CachedBotStatus {
  readonly status: GmailPushBotAdminStatus | null;
  readonly health: GmailPushBotHealthStatus | null;
}
interface CachedBotSettings {
  readonly draft: GmailPushBotSettingsDraft;
  readonly updatedAt: string | null;
}

interface AdminGmailPushBotPanelProps {
  readonly sessionToken: string | null;
  readonly userRole?: string | null;
}

const BOT_FLOW_LABELS: Record<string, string> = {
  first_login_code: 'Código 1º Acesso',
  admin_login_code: 'Código de Acesso Admin',
  password_reset_code: 'Redefinição de Senha',
  booking_confirmed: 'Agendamento Confirmado',
  booking_reminder: 'Lembrete de Agendamento',
  booking_cancelled: 'Cancelamento',
  booking_rescheduled: 'Reagendamento',
  booking_suspended_late: 'Suspensão por Atraso',
  booking_deadline_cancelled: 'Cancelamento por Prazo',
  booking_missed_deadline: 'Atraso / Lista de Espera',
  renewal_requested: 'Solicitação de Renovação',
  renewal_decided: 'Decisão de Renovação',
  client_reschedule_requested: 'Pedido de Reagendamento',
  pendency_alert: 'Alerta de Pendência',
  payment_overdue_reminder: 'Lembrete de Pagamento',
  direct_message: 'Mensagem Direta',
  payment_receipt: 'Recibo de Pagamento',
  booking_completed_deferred: 'Concluído (Pagamento Combinado)',
  appointment_reminder: 'Lembrete de Horário',
  account_moderation: 'Aviso de Conta',
  maintenance_reminder: 'Manutenção Programada',
  attendance_confirmation_24h: 'Confirmação de Presença 24h',
  waitlist_slot_opened: 'Vaga Liberada na Lista de Espera',
};

function toSettingsDraft(settings: GmailPushBotSettings): GmailPushBotSettingsDraft {
  return {
    bot_enabled: settings.bot_enabled,
    sender_name: settings.sender_name,
    email_signature: settings.email_signature,
    send_access_codes: settings.send_access_codes,
    send_booking_confirmations: settings.send_booking_confirmations,
    send_booking_reminders: settings.send_booking_reminders,
    reminder_hours_before: settings.reminder_hours_before,
    send_late_suspension_alerts: settings.send_late_suspension_alerts,
    send_deadline_cancellation_alerts: settings.send_deadline_cancellation_alerts,
    send_direct_message_alerts: settings.send_direct_message_alerts,
    send_payment_receipt_alerts: settings.send_payment_receipt_alerts,
    template_reminder_title: settings.template_reminder_title,
    template_reminder_body: settings.template_reminder_body,
    template_suspended_title: settings.template_suspended_title,
    template_suspended_body: settings.template_suspended_body,
    template_deadline_cancelled_title: settings.template_deadline_cancelled_title,
    template_deadline_cancelled_body: settings.template_deadline_cancelled_body,
  };
}

interface SettingsToggleProps {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled: boolean;
}

function SettingsToggle({
  id,
  label,
  description,
  checked,
  onChange,
  disabled,
}: SettingsToggleProps) {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
    >
      <span className="min-w-0">
        <span className="block text-xs font-semibold text-mq-white">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-mq-muted">
          {description}
        </span>
      </span>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-mq-gold"
      />
    </label>
  );
}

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
  userRole = null,
}: AdminGmailPushBotPanelProps) {
  const initialCachedStatus = getSmartCacheEntry<CachedBotStatus>(BOT_STATUS_CACHE_KEY);
  const initialCachedSettings = getSmartCacheEntry<CachedBotSettings>(BOT_SETTINGS_CACHE_KEY);
  const [status, setStatus] = useState<GmailPushBotAdminStatus | null>(
    () => initialCachedStatus?.data.status ?? null,
  );
  const [health, setHealth] = useState<GmailPushBotHealthStatus | null>(
    () => initialCachedStatus?.data.health ?? null,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCachedStatus);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [processingQueue, setProcessingQueue] = useState<boolean>(false);
  const [runningTest, setRunningTest] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<'overview' | 'settings'>('overview');
  const [settingsDraft, setSettingsDraft] =
    useState<GmailPushBotSettingsDraft | null>(
      () => initialCachedSettings?.data.draft ?? null,
    );
  const [settingsUpdatedAt, setSettingsUpdatedAt] = useState<string | null>(
    () => initialCachedSettings?.data.updatedAt ?? null,
  );
  const [settingsLoading, setSettingsLoading] = useState<boolean>(
    () => !initialCachedSettings,
  );
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'initial') {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setLoadError(null);

      try {
        const [statusRes, healthRes] = await Promise.allSettled([
          fetchGmailPushBotAdminStatus(sessionToken),
          fetchGmailPushBotHealth(sessionToken),
        ]);

        const nextStatus =
          statusRes.status === 'fulfilled' ? statusRes.value : null;
        const nextHealth =
          healthRes.status === 'fulfilled' ? healthRes.value : null;

        if (statusRes.status === 'fulfilled') {
          setStatus(statusRes.value);
        } else {
          const message =
            statusRes.reason instanceof Error
              ? statusRes.reason.message
              : 'Não foi possível carregar o status do Robô Gmail e Push.';
          setLoadError(message);
          if (mode === 'refresh') {
            toast.error(message);
          }
        }

        if (healthRes.status === 'fulfilled') {
          setHealth(healthRes.value);
        }

        if (nextStatus || nextHealth) {
          setSmartCache<CachedBotStatus>(
            BOT_STATUS_CACHE_KEY,
            { status: nextStatus, health: nextHealth },
            { realtimeTables: ['bot_health_state', 'gmail_push_bot_queue'] },
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sessionToken],
  );

  const loadSettings = useCallback(async (silent = false) => {
    if (!silent) setSettingsLoading(true);
    setSettingsError(null);
    try {
      const data = await fetchBotSettings(sessionToken);
      const draft = toSettingsDraft(data);
      setSettingsDraft(draft);
      setSettingsUpdatedAt(data.updated_at);
      setSmartCache<CachedBotSettings>(BOT_SETTINGS_CACHE_KEY, {
        draft,
        updatedAt: data.updated_at,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar as configurações do robô.';
      setSettingsError(message);
    } finally {
      setSettingsLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedBotStatus>(BOT_STATUS_CACHE_KEY);
    if (cached && !cached.stale) {
      setLoading(false);
      return;
    }
    void loadStatus(cached ? 'refresh' : 'initial');
  }, [loadStatus]);

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedBotSettings>(BOT_SETTINGS_CACHE_KEY);
    if (cached && !cached.stale) {
      setSettingsLoading(false);
      return;
    }
    void loadSettings(Boolean(cached));
  }, [loadSettings]);

  const patchSettings = (
    patch: Partial<GmailPushBotSettingsDraft>,
  ): void => {
    setSettingsDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleSaveSettings = async () => {
    if (!settingsDraft || savingSettings) return;
    const hours = Math.round(Number(settingsDraft.reminder_hours_before));
    if (!Number.isFinite(hours) || hours < 1 || hours > 72) {
      toast.error('O lembrete deve ficar entre 1 e 72 horas antes do atendimento.');
      return;
    }
    setSavingSettings(true);
    try {
      const saved = await updateBotSettings(
        { ...settingsDraft, reminder_hours_before: hours },
        sessionToken,
      );
      setSettingsDraft(toSettingsDraft(saved));
      setSettingsUpdatedAt(saved.updated_at);
      toast.success('Configurações do robô salvas.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar as configurações do robô.',
      );
    } finally {
      setSavingSettings(false);
    }
  };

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
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
      >
        <SettingsAccountSkeleton />
      </div>
    );
  }

  return (
    <div
      data-testid="admin-gmail-push-bot-panel"
      className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden pr-0.5"
    >
      <OwnerBotHealthBanner
        userRole={userRole}
        showOpenDiagnosticsCta={false}
      />

      {/* Cabeçalho e ações imediatas */}
      <div className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-4">
        <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
          <div className="w-full min-w-0 md:w-auto">
            <div className="flex items-center gap-2">
              <Bot size={16} className="shrink-0 text-mq-gold" aria-hidden="true" />
              <h2 className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
                Robô Gmail e Push PWA
              </h2>
            </div>
          </div>

          <div className="flex w-full flex-nowrap items-center gap-1.5 md:w-auto md:shrink-0">
            <button
              type="button"
              data-testid="bot-run-test-btn"
              disabled={runningTest || processingQueue}
              onClick={() => void handleRunTest()}
              className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55 whitespace-nowrap md:flex-none md:px-3"
            >
              {runningTest ? (
                <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Send size={13} className="shrink-0" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {runningTest ? 'Testando...' : 'Testar Envio (Gmail e Push)'}
              </span>
              <span className="truncate sm:hidden">
                {runningTest ? 'Testando...' : 'Testar Envio'}
              </span>
            </button>

            <button
              type="button"
              data-testid="bot-process-queue-btn"
              disabled={processingQueue || runningTest}
              onClick={() => void handleProcessQueue()}
              className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 disabled:opacity-55 whitespace-nowrap md:flex-none md:px-3"
            >
              {processingQueue ? (
                <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Play size={13} className="shrink-0" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {processingQueue ? 'Processando...' : 'Processar Fila Agora'}
              </span>
              <span className="truncate sm:hidden">
                {processingQueue ? 'Processando...' : 'Processar Fila'}
              </span>
            </button>

            <button
              type="button"
              data-testid="bot-refresh-btn"
              disabled={refreshing}
              onClick={() => void loadStatus('refresh')}
              aria-label="Atualizar status do Robô Gmail e Push PWA"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-55 md:w-auto md:px-2.5"
            >
              <RefreshCw
                size={13}
                className={refreshing ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
              <span className="hidden md:inline">Atualizar</span>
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

      {/* Sub-navegacao: visao geral e configuracoes do robo */}
      <div
        role="tablist"
        aria-label="Seções do Robô Gmail e Push"
        className="flex w-fit max-w-full items-center gap-1.5 rounded-xl border border-mq-border bg-mq-charcoal p-1.5"
      >
        <button
          type="button"
          role="tab"
          data-testid="bot-tab-overview"
          aria-selected={view === 'overview'}
          onClick={() => setView('overview')}
          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-colors ${
            view === 'overview'
              ? 'bg-mq-gold text-mq-black'
              : 'bg-mq-black text-mq-muted hover:text-mq-white'
          }`}
        >
          <Bot size={13} aria-hidden="true" />
          <span>Visão geral</span>
        </button>
        <button
          type="button"
          role="tab"
          data-testid="bot-tab-settings"
          aria-selected={view === 'settings'}
          onClick={() => setView('settings')}
          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-colors ${
            view === 'settings'
              ? 'bg-mq-gold text-mq-black'
              : 'bg-mq-black text-mq-muted hover:text-mq-white'
          }`}
        >
          <Settings2 size={13} aria-hidden="true" />
          <span>Configurações do Robô</span>
        </button>
      </div>

      {/* Tela de configuracoes do robo */}
      {view === 'settings' && (
        <div
          data-testid="bot-settings-screen"
          className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:p-4"
        >
          {settingsLoading && !settingsDraft ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-mq-muted">
              <Loader2 size={15} className="animate-spin text-mq-gold" aria-hidden="true" />
              <span>Carregando configurações do robô...</span>
            </div>
          ) : settingsError && !settingsDraft ? (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-2.5 text-[11px] text-red-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                <span className="min-w-0 break-words">{settingsError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadSettings()}
                className="inline-flex h-8 w-fit items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Tentar novamente</span>
              </button>
            </div>
          ) : settingsDraft ? (
            <>
              {/* Geral */}
              <section className="flex flex-col gap-2.5">
                <h3 className="text-xs font-semibold text-mq-gold">Geral</h3>

                <SettingsToggle
                  id="bot-setting-enabled"
                  label="Ativar Robô de Automação Gmail e Push PWA"
                  description="Quando desligado, os envios automáticos de Gmail e Push ficam pausados."
                  checked={settingsDraft.bot_enabled}
                  onChange={(next) => patchSettings({ bot_enabled: next })}
                  disabled={savingSettings}
                />

                <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                  <label className="flex flex-col gap-1 text-[11px] text-mq-muted">
                    <span className="font-semibold text-mq-white">Nome do remetente</span>
                    <input
                      type="text"
                      value={settingsDraft.sender_name}
                      disabled={savingSettings}
                      onChange={(event) =>
                        patchSettings({ sender_name: event.target.value })
                      }
                      className="h-9 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white outline-none focus:border-mq-gold/60 disabled:opacity-55"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[11px] text-mq-muted">
                    <span className="font-semibold text-mq-white">
                      Lembrete antes do atendimento (horas)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={72}
                      value={settingsDraft.reminder_hours_before}
                      disabled={savingSettings}
                      onChange={(event) =>
                        patchSettings({
                          reminder_hours_before: Number(event.target.value),
                        })
                      }
                      className="h-9 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white tabular-nums outline-none focus:border-mq-gold/60 disabled:opacity-55"
                    />
                    <span className="text-[10px]">Use um valor entre 1 e 72 horas.</span>
                  </label>
                </div>

                <label className="flex flex-col gap-1 text-[11px] text-mq-muted">
                  <span className="font-semibold text-mq-white">Assinatura do e-mail</span>
                  <textarea
                    rows={2}
                    value={settingsDraft.email_signature}
                    disabled={savingSettings}
                    onChange={(event) =>
                      patchSettings({ email_signature: event.target.value })
                    }
                    className="resize-y rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white outline-none focus:border-mq-gold/60 disabled:opacity-55"
                  />
                </label>
              </section>

              {/* Canais de envio */}
              <section className="flex flex-col gap-2 border-t border-mq-border pt-3">
                <h3 className="text-xs font-semibold text-mq-gold">Canais de envio</h3>
                <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                  <SettingsToggle
                    id="bot-setting-access-codes"
                    label="Códigos de acesso"
                    description="Códigos de primeiro acesso, acesso administrativo e redefinição de senha."
                    checked={settingsDraft.send_access_codes}
                    onChange={(next) => patchSettings({ send_access_codes: next })}
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-booking-confirmations"
                    label="Confirmações de agendamento"
                    description="Avisos quando um horário for confirmado."
                    checked={settingsDraft.send_booking_confirmations}
                    onChange={(next) =>
                      patchSettings({ send_booking_confirmations: next })
                    }
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-booking-reminders"
                    label="Lembretes de agendamento"
                    description="Avisos antes do horário marcado."
                    checked={settingsDraft.send_booking_reminders}
                    onChange={(next) => patchSettings({ send_booking_reminders: next })}
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-late-suspensions"
                    label="Suspensão por atraso"
                    description="Avisos quando o agendamento for suspenso por atraso."
                    checked={settingsDraft.send_late_suspension_alerts}
                    onChange={(next) =>
                      patchSettings({ send_late_suspension_alerts: next })
                    }
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-deadline-cancelled"
                    label="Cancelamento por prazo"
                    description="Avisos quando o agendamento for cancelado por prazo."
                    checked={settingsDraft.send_deadline_cancellation_alerts}
                    onChange={(next) =>
                      patchSettings({ send_deadline_cancellation_alerts: next })
                    }
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-direct-messages"
                    label="Mensagens diretas"
                    description="Avisos de novas mensagens no chat."
                    checked={settingsDraft.send_direct_message_alerts}
                    onChange={(next) =>
                      patchSettings({ send_direct_message_alerts: next })
                    }
                    disabled={savingSettings}
                  />
                  <SettingsToggle
                    id="bot-setting-payment-receipts"
                    label="Recibos de pagamento"
                    description="Avisos quando um recibo oficial for emitido."
                    checked={settingsDraft.send_payment_receipt_alerts}
                    onChange={(next) =>
                      patchSettings({ send_payment_receipt_alerts: next })
                    }
                    disabled={savingSettings}
                  />
                </div>
              </section>

              {/* Modelos de mensagem */}
              <section className="flex flex-col gap-2.5 border-t border-mq-border pt-3">
                <div>
                  <h3 className="text-xs font-semibold text-mq-gold">
                    Modelos de mensagem
                  </h3>
                  <p className="mt-0.5 text-[10px] text-mq-muted">
                    Use as variáveis {'{nome_cliente}'}, {'{nome_servico}'}, {'{data}'} e{' '}
                    {'{horario}'} nos textos.
                  </p>
                </div>

                {[
                  {
                    key: 'reminder',
                    label: 'Lembrete de agendamento',
                    titleField: 'template_reminder_title' as const,
                    bodyField: 'template_reminder_body' as const,
                  },
                  {
                    key: 'suspended',
                    label: 'Suspensão por atraso',
                    titleField: 'template_suspended_title' as const,
                    bodyField: 'template_suspended_body' as const,
                  },
                  {
                    key: 'deadline_cancelled',
                    label: 'Cancelamento por prazo',
                    titleField: 'template_deadline_cancelled_title' as const,
                    bodyField: 'template_deadline_cancelled_body' as const,
                  },
                ].map((template) => (
                  <div
                    key={template.key}
                    className="flex flex-col gap-2 rounded-lg border border-mq-border bg-mq-black p-3"
                  >
                    <p className="text-[11px] font-semibold text-mq-white">
                      {template.label}
                    </p>
                    <input
                      type="text"
                      aria-label={`Título: ${template.label}`}
                      value={settingsDraft[template.titleField]}
                      disabled={savingSettings}
                      onChange={(event) =>
                        patchSettings({ [template.titleField]: event.target.value })
                      }
                      className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white outline-none focus:border-mq-gold/60 disabled:opacity-55"
                    />
                    <textarea
                      rows={2}
                      aria-label={`Texto: ${template.label}`}
                      value={settingsDraft[template.bodyField]}
                      disabled={savingSettings}
                      onChange={(event) =>
                        patchSettings({ [template.bodyField]: event.target.value })
                      }
                      className="resize-y rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2 text-xs text-mq-white outline-none focus:border-mq-gold/60 disabled:opacity-55"
                    />
                  </div>
                ))}
              </section>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mq-border pt-3">
                <span className="text-[10px] text-mq-muted">
                  {settingsUpdatedAt
                    ? `Última atualização: ${formatManausDateTime(settingsUpdatedAt)}`
                    : 'Configuração ainda não carregada.'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="bot-settings-reload-btn"
                    disabled={settingsLoading || savingSettings}
                    onClick={() => void loadSettings()}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/50 disabled:opacity-55"
                  >
                    <RefreshCw
                      size={13}
                      className={settingsLoading ? 'animate-spin text-mq-gold' : ''}
                      aria-hidden="true"
                    />
                    <span>Recarregar</span>
                  </button>
                  <button
                    type="button"
                    data-testid="bot-settings-save-btn"
                    disabled={savingSettings || settingsLoading}
                    onClick={() => void handleSaveSettings()}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
                  >
                    {savingSettings ? (
                      <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Save size={13} aria-hidden="true" />
                    )}
                    <span>
                      {savingSettings
                        ? 'Salvando...'
                        : 'Salvar Alterações do Robô'}
                    </span>
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Saúde dos canais + Isolamento de dispositivos */}
      {view === 'overview' && status && (
        <>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Canal Gmail SMTP com diagnóstico real via /api/bot/health */}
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
                  data-testid="bot-smtp-health-badge"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    health
                      ? health.smtp.ok
                        ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                        : 'border-red-400/45 bg-red-950/40 text-red-200'
                      : status.gmailSmtpConfigured
                        ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                        : 'border-amber-400/45 bg-amber-950/35 text-amber-200'
                  }`}
                >
                  {(health ? health.smtp.ok : status.gmailSmtpConfigured) ? (
                    <CheckCircle2 size={11} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={11} aria-hidden="true" />
                  )}
                  {health
                    ? health.smtp.ok
                      ? 'SMTP Verificado'
                      : 'Falha SMTP'
                    : status.gmailSmtpConfigured
                      ? 'Conectado'
                      : 'Pendente'}
                </span>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                <p className="text-[10px] text-mq-muted">Remetente protegido</p>
                <p className="mt-0.5 truncate font-mono text-xs text-mq-white">
                  {health?.smtp.senderMasked || status.gmailSenderMasked || 'Não configurado'}
                </p>
              </div>
              {health?.smtp.error ? (
                <p
                  data-testid="bot-smtp-health-error"
                  className="rounded-lg border border-red-400/40 bg-red-950/30 px-2.5 py-1.5 text-[11px] leading-snug text-red-200"
                >
                  {health.smtp.error}
                </p>
              ) : (
                <p className="text-[11px] text-mq-muted">
                  Conexão verificada em smtp.gmail.com:465. Envia códigos, confirmações, lembretes, recibos e avisos automaticamente.
                </p>
              )}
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
                  data-testid="bot-push-health-badge"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                    (health ? health.push.ok : status.vapidConfigured)
                      ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                      : 'border-amber-400/45 bg-amber-950/35 text-amber-200'
                  }`}
                >
                  {(health ? health.push.ok : status.vapidConfigured) ? (
                    <CheckCircle2 size={11} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={11} aria-hidden="true" />
                  )}
                  {(health ? health.push.ok : status.vapidConfigured)
                    ? 'Ativo'
                    : 'Pendente'}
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
                    <span>Administradores</span>
                  </div>
                  <p className="mt-0.5 font-mono text-base font-bold text-mq-white tabular-nums">
                    {status.activeDevices.admins}
                  </p>
                </div>
              </div>

              {health?.push.error ? (
                <p className="rounded-lg border border-amber-400/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] leading-snug text-amber-200">
                  {health.push.error}
                </p>
              ) : (
                <p className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                  <Smartphone size={12} className="shrink-0 text-mq-gold" aria-hidden="true" />
                  <span>Isolamento estrito por conta e perfil ativo no aparelho.</span>
                </p>
              )}
            </div>

            {/* Fila e métricas */}
            <div
              data-testid="bot-queue-metrics"
              className="flex flex-col justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 lg:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-mq-white">
                  Fila e Disparos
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
                <strong className="text-mq-white">
                  Testar Envio (Gmail e Push)
                </strong>{' '}
                para validar os canais agora.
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
