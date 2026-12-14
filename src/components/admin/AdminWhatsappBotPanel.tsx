import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Link2,
  Loader2,
  MessageCircle,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Webhook,
} from 'lucide-react';
import {
  copyTextSafely,
  DEFAULT_OFFICIAL_WHATSAPP_LINK,
  fetchAdminWhatsappBotDashboard,
  saveAdminWhatsappBotSettings,
  type WhatsappBotDashboardData,
  type WhatsappBotMode,
  type WhatsappLinkStrategy,
} from '../../services/whatsappBotService';
import { toast } from '../../utils/toastBus';
import {
  formatWhatsappBrazilianDisplay,
  normalizeWhatsappPhone,
} from '../../utils/whatsapp';

interface AdminWhatsappBotPanelProps {
  readonly phoneInput: string;
  readonly onPhoneInputChange: (formatted: string) => void;
  readonly onSettingsSynced?: () => void;
}

const BOT_MODE_OPTIONS: readonly {
  readonly value: WhatsappBotMode;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    value: 'meta_cloud_free_window',
    title: 'Robô Oficial Meta Cloud API (1.000 respostas grátis/mês na janela 24h)',
    description:
      'Responde na hora dentro da janela gratuita de 24h iniciada pela cliente, sem templates pagos e com trava em 950/mês.',
  },
  {
    value: 'universal_bridge',
    title: 'Robô via Ponte Webhook (Mantém App WhatsApp Business no celular)',
    description:
      'Conecta com AutoResponder WA (Android) ou Evolution API mantendo o uso normal do aplicativo no seu celular.',
  },
  {
    value: 'manual_assisted',
    title: 'Modo Assistido Manual (1 toque pelo Admin)',
    description:
      'Desativa o robô automático e mantém o envio assistido em 1 toque diretamente pelo painel da administradora.',
  },
];

function formatMatchedTypeLabel(matchedType: string): string {
  switch (matchedType) {
    case 'otp_first_login':
      return 'Código 1º Login';
    case 'otp_password_reset':
      return 'Código Esqueci Senha';
    case 'outbox_new_booking':
      return 'Comprovante Novo Agendamento';
    case 'outbox_cancelled_in_time':
      return 'Cancelamento no Prazo';
    case 'outbox_rescheduled_booking':
      return 'Reagendamento';
    case 'outbox_missed_deadline_queue':
      return 'Fila Perda de Prazo';
    case 'outbox_renewal_requested':
      return 'Renovação de Suspenso';
    case 'outbox_replacing_suspended':
      return 'Substituição de Suspenso';
    case 'client_status':
      return 'Status da Cliente';
    case 'welcome_menu':
      return 'Boas-vindas / Vitrine';
    default:
      return matchedType || 'Interação';
  }
}

function formatLogStatusBadge(status: string): {
  readonly label: string;
  readonly className: string;
} {
  if (status === 'sent') {
    return {
      label: 'Enviado',
      className: 'border-emerald-400/40 bg-emerald-950/40 text-emerald-200',
    };
  }
  if (status === 'processed') {
    return {
      label: 'Recebido',
      className: 'border-mq-gold/40 bg-mq-gold/10 text-mq-gold',
    };
  }
  if (status === 'skipped_cap') {
    return {
      label: 'Limite mês',
      className: 'border-amber-400/40 bg-amber-950/40 text-amber-200',
    };
  }
  return {
    label: 'Falha',
    className: 'border-red-400/40 bg-red-950/40 text-red-200',
  };
}

function maskCanonicalPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return 'Número oculto';
  return `(**) *****-${digits.slice(-4)}`;
}

function formatShortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--/-- --:--';
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminWhatsappBotPanel({
  phoneInput,
  onPhoneInputChange,
  onSettingsSynced,
}: AdminWhatsappBotPanelProps) {
  const [dashboard, setDashboard] = useState<WhatsappBotDashboardData | null>(
    null,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);

  // Estado editável do formulário
  const [botEnabled, setBotEnabled] = useState<boolean>(true);
  const [botMode, setBotMode] = useState<WhatsappBotMode>(
    'meta_cloud_free_window',
  );
  const [officialLink, setOfficialLink] = useState<string>(
    DEFAULT_OFFICIAL_WHATSAPP_LINK,
  );
  const [linkStrategy, setLinkStrategy] =
    useState<WhatsappLinkStrategy>('official_link_copy');
  const [requireFirstLogin, setRequireFirstLogin] = useState<boolean>(true);
  const [allowPasswordReset, setAllowPasswordReset] = useState<boolean>(true);
  const [otpExpiryMinutes, setOtpExpiryMinutes] = useState<number>(15);

  const [copiedWebhook, setCopiedWebhook] = useState<'meta' | 'bridge' | null>(
    null,
  );
  const [logsExpanded, setLogsExpanded] = useState<boolean>(false);

  const origin = useMemo(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin.replace(/\/+$/, '');
    }
    return 'https://marianequintiliano.vercel.app';
  }, []);

  const metaWebhookUrl = `${origin}/api/whatsapp/webhook`;
  const bridgeWebhookUrl = `${origin}/api/whatsapp/bridge-reply`;

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminWhatsappBotDashboard();
      setDashboard(data);
      setBotEnabled(data.botEnabled);
      setBotMode(data.botMode);
      setOfficialLink(data.officialLink || DEFAULT_OFFICIAL_WHATSAPP_LINK);
      setLinkStrategy(data.linkStrategy);
      setRequireFirstLogin(data.requireWhatsappFirstLogin);
      setAllowPasswordReset(data.allowWhatsappPasswordReset);
      setOtpExpiryMinutes(data.otpExpiryMinutes);
      if (data.phoneWhatsapp) {
        onPhoneInputChange(formatWhatsappBrazilianDisplay(data.phoneWhatsapp));
      }
    } catch {
      toast.error('Não foi possível carregar o painel do Robô WhatsApp.');
    } finally {
      setLoading(false);
    }
  }, [onPhoneInputChange]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const normalizedPhoneDigits = useMemo(
    () => normalizeWhatsappPhone(phoneInput),
    [phoneInput],
  );

  const usedCount = dashboard?.monthlyOutboundUsed ?? 0;
  const capCount = dashboard?.monthlyCap ?? 950;
  const usagePercent = Math.min(
    100,
    Math.round((usedCount / Math.max(1, capCount)) * 100),
  );
  const progressBarColor =
    usagePercent >= 95
      ? 'bg-red-400'
      : usagePercent >= 80
        ? 'bg-amber-400'
        : 'bg-mq-gold';

  const handleCopyWebhook = async (kind: 'meta' | 'bridge', url: string) => {
    const ok = await copyTextSafely(url);
    if (ok) {
      setCopiedWebhook(kind);
      toast.success(
        kind === 'meta'
          ? 'URL do Webhook Meta Cloud API copiada!'
          : 'URL da Ponte Universal copiada!',
      );
      window.setTimeout(() => setCopiedWebhook(null), 2200);
    }
  };

  const handleSaveAll = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await saveAdminWhatsappBotSettings({
        whatsappBotEnabled: botEnabled,
        whatsappBotMode: botMode,
        whatsappOfficialLink:
          officialLink.trim() || DEFAULT_OFFICIAL_WHATSAPP_LINK,
        whatsappLinkStrategy: linkStrategy,
        phoneWhatsapp: normalizedPhoneDigits || '5569993626777',
        allowWhatsappPasswordReset: allowPasswordReset,
        requireWhatsappFirstLogin: requireFirstLogin,
        expiryMinutes: otpExpiryMinutes,
        whatsappBotMonthlyCap: capCount,
      });

      if (!result.ok) {
        toast.error(
          result.error ||
            'Não foi possível salvar as configurações do WhatsApp Business.',
        );
        return;
      }

      toast.success('Configurações do Robô WhatsApp Business salvas!');
      onSettingsSynced?.();
      await loadDashboard();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="admin-whatsapp-settings-panel"
      className="mq-scroll-isolated grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-x-hidden overflow-y-auto pr-0.5 lg:grid-cols-12"
    >
      {/* COLUNA ESQUERDA: Status Custo Zero + Modo do Robô + Webhooks */}
      <div className="flex min-w-0 flex-col gap-3 lg:col-span-6">
        {/* Card 1: Barra de Progresso Custo Zero + Liga/Desliga do Robô */}
        <section
          data-testid="whatsapp-bot-quota-card"
          className="rounded-xl border border-mq-gold/40 bg-mq-charcoal p-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-mq-gold">
                <Bot size={16} className="shrink-0" aria-hidden="true" />
                <h2 className="truncate font-display text-base font-semibold text-mq-white">
                  Robô WhatsApp Business (Custo Zero)
                </h2>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
                Responde códigos e comprovantes automaticamente dentro da janela
                gratuita de 24h iniciada pela cliente.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              disabled={loading}
              aria-label="Atualizar estatísticas do robô"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          </div>

          {/* Toggle Ativar Robô */}
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-black px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-mq-white">
                Ativar Robô de Resposta Automática
              </p>
              <p className="mt-0.5 text-[11px] text-mq-muted">
                {botEnabled
                  ? 'Ativo: códigos OTP e comprovantes respondidos na hora.'
                  : 'Pausado: atendimento volta para modo assistido manual.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={botEnabled}
              data-testid="toggle-whatsapp-bot-enabled"
              onClick={() => setBotEnabled((prev) => !prev)}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                botEnabled
                  ? 'border-mq-gold bg-mq-gold'
                  : 'border-mq-white/20 bg-mq-charcoal'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-mq-black transition-transform ${
                  botEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Barra de Progresso Custo Zero: X / 950 */}
          <div className="mt-3 rounded-xl border border-mq-border bg-mq-black p-3">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
              <span className="font-semibold text-mq-white">
                Consumo mensal gratuito
              </span>
              <span
                data-testid="whatsapp-bot-quota-text"
                className="font-mono text-xs font-bold text-mq-gold tabular-nums"
              >
                {usedCount} / {capCount} respostas automáticas usadas neste mês
              </span>
            </div>

            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-mq-charcoal">
              <div
                className={`h-full rounded-full transition-all duration-300 ${progressBarColor}`}
                style={{ width: `${Math.max(2, usagePercent)}%` }}
              />
            </div>

            <div className="mt-2 grid grid-cols-3 gap-2 text-center font-mono text-[10px] tabular-nums">
              <div className="rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-2 py-1.5">
                <p className="text-mq-muted">Restantes</p>
                <p className="mt-0.5 text-xs font-bold text-emerald-300">
                  {dashboard?.remainingFree ?? capCount}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-2 py-1.5">
                <p className="text-mq-muted">Códigos OTP</p>
                <p className="mt-0.5 text-xs font-bold text-mq-gold">
                  {dashboard?.monthlyOtpAutoDelivered ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-2 py-1.5">
                <p className="text-mq-muted">Comprovantes</p>
                <p className="mt-0.5 text-xs font-bold text-mq-white">
                  {dashboard?.monthlyOutboxEvents ?? 0}
                </p>
              </div>
            </div>
          </div>

          {/* Seletor de Modo do Robô */}
          <div className="mt-3 space-y-2">
            <p className="text-xs font-semibold text-mq-white">
              Modo de operação do Robô
            </p>
            <div className="space-y-1.5">
              {BOT_MODE_OPTIONS.map((option) => {
                const selected = botMode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-testid={`bot-mode-${option.value}`}
                    onClick={() => setBotMode(option.value)}
                    className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-mq-gold bg-mq-gold/10'
                        : 'border-mq-border bg-mq-black hover:border-mq-gold/40'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        selected
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-muted/50'
                      }`}
                    >
                      {selected && <Check size={10} aria-hidden="true" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold leading-snug text-mq-white">
                        {option.title}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-mq-muted">
                        {option.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Card 2: URLs dos Webhooks Prontas para Copiar */}
        <section
          data-testid="whatsapp-bot-webhooks-card"
          className="rounded-xl border border-mq-border bg-mq-charcoal p-4"
        >
          <div className="flex items-center gap-2 text-mq-gold">
            <Webhook size={15} className="shrink-0" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-mq-white">
              Endereços de Webhook (Prontos para Copiar)
            </h3>
          </div>
          <p className="mt-0.5 text-[11px] text-mq-muted">
            Cole no painel da Meta Cloud API ou no aplicativo Ponte. As chaves
            secretas ficam protegidas apenas nas variáveis de ambiente da Vercel.
          </p>

          <div className="mt-2.5 space-y-2">
            {/* Meta Webhook */}
            <div className="rounded-lg border border-mq-border bg-mq-black p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-mq-gold">
                  Webhook Oficial Meta Cloud API
                </span>
                <button
                  type="button"
                  data-testid="copy-meta-webhook-btn"
                  onClick={() => void handleCopyWebhook('meta', metaWebhookUrl)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-mq-gold/40 bg-mq-charcoal px-2 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                >
                  {copiedWebhook === 'meta' ? (
                    <Check size={11} aria-hidden="true" />
                  ) : (
                    <Copy size={11} aria-hidden="true" />
                  )}
                  <span>{copiedWebhook === 'meta' ? 'Copiado' : 'Copiar'}</span>
                </button>
              </div>
              <p className="mt-1 break-all font-mono text-[11px] text-mq-white/85">
                {metaWebhookUrl}
              </p>
            </div>

            {/* Bridge Webhook */}
            <div className="rounded-lg border border-mq-border bg-mq-black p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-emerald-300">
                  Ponte Universal (AutoResponder WA / Evolution API)
                </span>
                <button
                  type="button"
                  data-testid="copy-bridge-webhook-btn"
                  onClick={() =>
                    void handleCopyWebhook('bridge', bridgeWebhookUrl)
                  }
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-emerald-400/40 bg-mq-charcoal px-2 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500 hover:text-mq-black"
                >
                  {copiedWebhook === 'bridge' ? (
                    <Check size={11} aria-hidden="true" />
                  ) : (
                    <Copy size={11} aria-hidden="true" />
                  )}
                  <span>
                    {copiedWebhook === 'bridge' ? 'Copiado' : 'Copiar'}
                  </span>
                </button>
              </div>
              <p className="mt-1 break-all font-mono text-[11px] text-mq-white/85">
                {bridgeWebhookUrl}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* COLUNA DIREITA: Link Oficial, Número, Segurança 1º Login & Esqueci Senha + Histórico */}
      <div className="flex min-w-0 flex-col gap-3 lg:col-span-6">
        {/* Card 3: Link Oficial, Número & Regras de Autenticação */}
        <section
          data-testid="whatsapp-first-login-settings-card"
          className="rounded-xl border border-mq-border bg-mq-charcoal p-4"
        >
          <div className="flex items-center gap-2 text-mq-gold">
            <Link2 size={15} className="shrink-0" aria-hidden="true" />
            <h3 className="font-display text-base font-semibold text-mq-white">
              Canal Oficial e Autenticação por Código
            </h3>
          </div>

          <div className="mt-3 space-y-3">
            {/* Link Oficial */}
            <div>
              <label
                htmlFor="settings-whatsapp-official-link"
                className="block text-xs font-medium text-mq-white"
              >
                Link Oficial do WhatsApp Business
              </label>
              <input
                id="settings-whatsapp-official-link"
                data-testid="settings-whatsapp-official-link-input"
                type="url"
                value={officialLink}
                onChange={(event) => setOfficialLink(event.target.value)}
                placeholder={DEFAULT_OFFICIAL_WHATSAPP_LINK}
                className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
              />
            </div>

            {/* Número DDI+DDD + Estratégia */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-whatsapp-central"
                  className="block text-xs font-medium text-mq-white"
                >
                  Número WhatsApp (DDI+DDD)
                </label>
                <input
                  id="settings-whatsapp-central"
                  data-testid="settings-whatsapp-input"
                  type="tel"
                  inputMode="tel"
                  value={phoneInput}
                  onChange={(event) =>
                    onPhoneInputChange(
                      formatWhatsappBrazilianDisplay(event.target.value),
                    )
                  }
                  placeholder="+55 (69) 99362-6777"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-whatsapp-link-strategy"
                  className="block text-xs font-medium text-mq-white"
                >
                  Estratégia de abertura
                </label>
                <select
                  id="settings-whatsapp-link-strategy"
                  data-testid="select-whatsapp-link-strategy"
                  value={linkStrategy}
                  onChange={(event) =>
                    setLinkStrategy(event.target.value as WhatsappLinkStrategy)
                  }
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                >
                  <option value="official_link_copy">
                    Link oficial + cópia automática
                  </option>
                  <option value="phone_prefill">
                    Número direto com texto pronto
                  </option>
                </select>
              </div>
            </div>

            {/* Toggle Exigir 1º Login */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-black px-3 py-2.5">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
                  <ShieldCheck
                    size={13}
                    className="shrink-0 text-mq-gold"
                    aria-hidden="true"
                  />
                  <span>Exigir confirmação no 1º login</span>
                </p>
                <p className="mt-0.5 text-[11px] text-mq-muted">
                  Novas clientes confirmam o código de 6 dígitos antes de agendar.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={requireFirstLogin}
                data-testid="toggle-require-whatsapp-first-login"
                onClick={() => setRequireFirstLogin((prev) => !prev)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                  requireFirstLogin
                    ? 'border-mq-gold bg-mq-gold'
                    : 'border-mq-white/20 bg-mq-charcoal'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-mq-black transition-transform ${
                    requireFirstLogin ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Toggle Permitir Esqueci a Senha via WhatsApp */}
            <div className="flex items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-black px-3 py-2.5">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
                  <KeyRound
                    size={13}
                    className="shrink-0 text-emerald-400"
                    aria-hidden="true"
                  />
                  <span>Permitir &ldquo;Esqueci minha senha&rdquo; via WhatsApp</span>
                </p>
                <p className="mt-0.5 text-[11px] text-mq-muted">
                  Clientes podem redefinir a senha com código automático de 6 dígitos.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={allowPasswordReset}
                data-testid="toggle-allow-whatsapp-password-reset"
                onClick={() => setAllowPasswordReset((prev) => !prev)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                  allowPasswordReset
                    ? 'border-mq-gold bg-mq-gold'
                    : 'border-mq-white/20 bg-mq-charcoal'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-mq-black transition-transform ${
                    allowPasswordReset ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Validade do código OTP */}
            <div>
              <p className="text-xs font-medium text-mq-white">
                Validade do código de 6 dígitos
              </p>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {[10, 15, 30].map((minutes) => {
                  const selected = otpExpiryMinutes === minutes;
                  return (
                    <button
                      key={minutes}
                      type="button"
                      data-testid={`otp-expiry-${minutes}`}
                      onClick={() => setOtpExpiryMinutes(minutes)}
                      className={`min-h-[38px] rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                        selected
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      {minutes} min
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-end border-t border-mq-border/70 pt-3">
            <button
              type="button"
              data-testid="save-whatsapp-otp-settings-btn"
              onClick={() => void handleSaveAll()}
              disabled={saving}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:brightness-105 disabled:opacity-60 sm:w-auto"
            >
              {saving ? (
                <>
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  <span>Salvando...</span>
                </>
              ) : (
                <>
                  <Save size={14} aria-hidden="true" />
                  <span>Salvar Configurações do WhatsApp</span>
                </>
              )}
            </button>
          </div>
        </section>

        {/* Card 4: Mini Histórico Colapsável de Envios do Robô */}
        <section
          data-testid="whatsapp-bot-logs-card"
          className="rounded-xl border border-mq-border bg-mq-charcoal p-3.5"
        >
          <button
            type="button"
            data-testid="toggle-whatsapp-bot-logs-btn"
            onClick={() => setLogsExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Sparkles
                size={15}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
              <span className="truncate font-display text-sm font-semibold text-mq-white">
                Histórico Recente do Robô ({dashboard?.lastLogs.length ?? 0})
              </span>
            </div>
            {logsExpanded ? (
              <ChevronUp size={16} className="shrink-0 text-mq-muted" />
            ) : (
              <ChevronDown size={16} className="shrink-0 text-mq-muted" />
            )}
          </button>

          {logsExpanded && (
            <div className="mt-3 space-y-1.5 border-t border-mq-border/60 pt-2.5">
              {!dashboard || dashboard.lastLogs.length === 0 ? (
                <p className="py-2 text-center text-xs text-mq-muted">
                  Nenhuma resposta automática registrada neste mês ainda.
                </p>
              ) : (
                dashboard.lastLogs.slice(0, 12).map((log) => {
                  const badge = formatLogStatusBadge(log.status);
                  return (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-mq-border/70 bg-mq-black px-2.5 py-2 text-[11px]"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 font-semibold text-mq-white">
                          {log.direction === 'outbound' ? (
                            <CheckCircle2
                              size={12}
                              className="shrink-0 text-emerald-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <MessageCircle
                              size={12}
                              className="shrink-0 text-mq-gold"
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncate">
                            {formatMatchedTypeLabel(log.matchedType)}
                          </span>
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[10px] text-mq-muted tabular-nums">
                          {maskCanonicalPhone(log.senderPhoneCanonical)} ·{' '}
                          {formatShortDateTime(log.createdAt)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
