import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, RefreshCw, Sparkles } from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  fetchPublicClientExperienceConfig,
  isRpcUnavailableError,
  updateAdminClientExperienceConfig,
  type ClientExperienceConfig,
} from '../../services/clientExperienceService';

interface AdminClientExperiencePanelProps {
  readonly sessionToken?: string | null;
}

function ToggleField({
  label,
  description,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-mq-border bg-mq-black/60 px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-mq-white">{label}</p>
        {description && (
          <p className="mt-0.5 text-[11px] text-mq-muted">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-mq-gold bg-mq-gold'
            : 'border-mq-border bg-mq-charcoal'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
            checked
              ? 'translate-x-6 bg-mq-black'
              : 'translate-x-1 bg-mq-muted'
          }`}
        />
      </button>
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  multiline = false,
  maxLength = 200,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  readonly maxLength?: number;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
        {label}
      </span>
      {multiline ? (
        <textarea
          rows={2}
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white outline-none focus:border-mq-gold"
        />
      ) : (
        <input
          type="text"
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white outline-none focus:border-mq-gold"
        />
      )}
    </label>
  );
}

export function AdminClientExperiencePanel(
  _props: AdminClientExperiencePanelProps,
) {
  const [config, setConfig] = useState<ClientExperienceConfig>(
    DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useAutoDismiss(notice, () => setNotice(null), 4000);
  useAutoDismiss(error, () => setError(null), 6000);

  const loadConfig = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const next = await fetchPublicClientExperienceConfig();
      setConfig(next);
    } catch (err) {
      setError(
        isRpcUnavailableError(err)
          ? 'A configuração da experiência do cliente ainda não está disponível no banco.'
          : err instanceof Error
            ? err.message
            : 'Não foi possível carregar a configuração.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await updateAdminClientExperienceConfig('all', config);
      setConfig(saved);
      setNotice('Configuração da experiência do cliente salva e sincronizada.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a configuração.',
      );
    } finally {
      setSaving(false);
    }
  };

  const showcase = config.showcaseAndDashboardConfig.showcase;
  const dashboard = config.showcaseAndDashboardConfig.clientDashboard;
  const retention = config.retentionAndBookingConfig;

  return (
    <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-0.5">
      <form
        onSubmit={handleSave}
        className="flex flex-col gap-3 pb-3"
        data-testid="admin-client-experience-panel"
      >
        <header className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles size={16} className="text-mq-gold" aria-hidden="true" />
              <h2 className="font-display text-base font-semibold text-mq-white">
                Experiência do Cliente
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-mq-muted">
              Vitrine, painel da cliente, fila de perda de prazo, agendamento
              manual e reativação.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadConfig(true)}
              disabled={loading || saving}
              aria-label="Atualizar configuração"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              data-testid="save-client-experience-btn"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-60"
            >
              <Check size={14} aria-hidden="true" />
              <span>{saving ? 'Salvando...' : 'Salvar Configuração'}</span>
            </button>
          </div>
        </header>

        {notice && (
          <div
            role="status"
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300"
          >
            {notice}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300"
          >
            {error}
          </div>
        )}

        <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4">
          <h3 className="text-sm font-semibold text-mq-white">
            Vitrine Pública e Avaliações
          </h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label="Título principal da vitrine"
              value={showcase.heroTitle}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    showcase: { ...prev.showcaseAndDashboardConfig.showcase, heroTitle: value },
                  },
                }))
              }
              maxLength={80}
            />
            <TextField
              label="Subtítulo da vitrine"
              value={showcase.heroSubtitle}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    showcase: { ...prev.showcaseAndDashboardConfig.showcase, heroSubtitle: value },
                  },
                }))
              }
              maxLength={120}
            />
            <TextField
              label="Texto do aviso da vitrine"
              value={showcase.announcementText}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    showcase: { ...prev.showcaseAndDashboardConfig.showcase, announcementText: value },
                  },
                }))
              }
              multiline
              maxLength={240}
            />
            <div className="flex flex-col gap-2">
              <ToggleField
                label="Exibir aviso na vitrine"
                checked={showcase.announcementEnabled}
                onChange={(next) =>
                  setConfig((prev) => ({
                    ...prev,
                    showcaseAndDashboardConfig: {
                      ...prev.showcaseAndDashboardConfig,
                      showcase: { ...prev.showcaseAndDashboardConfig.showcase, announcementEnabled: next },
                    },
                  }))
                }
              />
              <ToggleField
                label="Exibir avaliações públicas"
                checked={showcase.showPublicReviews}
                onChange={(next) =>
                  setConfig((prev) => ({
                    ...prev,
                    showcaseAndDashboardConfig: {
                      ...prev.showcaseAndDashboardConfig,
                      showcase: { ...prev.showcaseAndDashboardConfig.showcase, showPublicReviews: next },
                    },
                  }))
                }
              />
            </div>
            <ToggleField
              label="Exibir preços na vitrine"
              checked={showcase.showPrices}
              onChange={(next) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    showcase: { ...prev.showcaseAndDashboardConfig.showcase, showPrices: next },
                  },
                }))
              }
            />
            <ToggleField
              label="Exibir duração dos serviços"
              checked={showcase.showDuration}
              onChange={(next) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    showcase: { ...prev.showcaseAndDashboardConfig.showcase, showDuration: next },
                  },
                }))
              }
            />
          </div>
        </section>

        <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4">
          <h3 className="text-sm font-semibold text-mq-white">
            Painel da Cliente
          </h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label="Subtítulo de boas-vindas"
              value={dashboard.welcomeSubtitle}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    clientDashboard: {
                      ...prev.showcaseAndDashboardConfig.clientDashboard,
                      welcomeSubtitle: value,
                    },
                  },
                }))
              }
              maxLength={160}
            />
            <TextField
              label="Texto das regras do estúdio"
              value={dashboard.studioRulesCustomText}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    clientDashboard: {
                      ...prev.showcaseAndDashboardConfig.clientDashboard,
                      studioRulesCustomText: value,
                    },
                  },
                }))
              }
              multiline
              maxLength={400}
            />
            <ToggleField
              label="Exibir cartão fidelidade no painel"
              checked={dashboard.showLoyaltyCard}
              onChange={(next) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    clientDashboard: {
                      ...prev.showcaseAndDashboardConfig.clientDashboard,
                      showLoyaltyCard: next,
                    },
                  },
                }))
              }
            />
            <ToggleField
              label="Pedir avaliação pós-atendimento"
              checked={dashboard.showPendingReviewsPrompt}
              onChange={(next) =>
                setConfig((prev) => ({
                  ...prev,
                  showcaseAndDashboardConfig: {
                    ...prev.showcaseAndDashboardConfig,
                    clientDashboard: {
                      ...prev.showcaseAndDashboardConfig.clientDashboard,
                      showPendingReviewsPrompt: next,
                    },
                  },
                }))
              }
            />
          </div>
        </section>

        <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4">
          <h3 className="text-sm font-semibold text-mq-white">
            Retenção, Fila e Reativação
          </h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                Dias de inatividade para reativação
              </span>
              <input
                type="number"
                min={1}
                max={3650}
                value={retention.reactivation.inactivityDaysThreshold}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    retentionAndBookingConfig: {
                      ...prev.retentionAndBookingConfig,
                      reactivation: {
                        ...prev.retentionAndBookingConfig.reactivation,
                        inactivityDaysThreshold: Math.max(
                          1,
                          Math.min(3650, Number(e.target.value) || 30),
                        ),
                      },
                    },
                  }))
                }
                className="min-h-[40px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white outline-none focus:border-mq-gold"
              />
            </label>
            <ToggleField
              label="Ativar fila de perda de prazo"
              checked={retention.missedDeadlineQueue.enabled}
              onChange={(next) =>
                setConfig((prev) => ({
                  ...prev,
                  retentionAndBookingConfig: {
                    ...prev.retentionAndBookingConfig,
                    missedDeadlineQueue: {
                      ...prev.retentionAndBookingConfig.missedDeadlineQueue,
                      enabled: next,
                    },
                  },
                }))
              }
            />
            <TextField
              label="Assunto padrão do robô de reativação"
              value={retention.reactivation.defaultBotSubject}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  retentionAndBookingConfig: {
                    ...prev.retentionAndBookingConfig,
                    reactivation: {
                      ...prev.retentionAndBookingConfig.reactivation,
                      defaultBotSubject: value,
                    },
                  },
                }))
              }
              maxLength={160}
            />
            <TextField
              label="Mensagem padrão do robô de reativação"
              value={retention.reactivation.defaultBotMessage}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  retentionAndBookingConfig: {
                    ...prev.retentionAndBookingConfig,
                    reactivation: {
                      ...prev.retentionAndBookingConfig.reactivation,
                      defaultBotMessage: value,
                    },
                  },
                }))
              }
              multiline
              maxLength={400}
            />
            <TextField
              label="Rótulo do agendamento manual"
              value={retention.manualBookingDisplay.badgeLabel}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  retentionAndBookingConfig: {
                    ...prev.retentionAndBookingConfig,
                    manualBookingDisplay: {
                      ...prev.retentionAndBookingConfig.manualBookingDisplay,
                      badgeLabel: value,
                    },
                  },
                }))
              }
              maxLength={80}
            />
            <TextField
              label="Aviso de tolerância do agendamento manual"
              value={retention.manualBookingDisplay.customNoticeText}
              onChange={(value) =>
                setConfig((prev) => ({
                  ...prev,
                  retentionAndBookingConfig: {
                    ...prev.retentionAndBookingConfig,
                    manualBookingDisplay: {
                      ...prev.retentionAndBookingConfig.manualBookingDisplay,
                      customNoticeText: value,
                    },
                  },
                }))
              }
              multiline
              maxLength={300}
            />
          </div>
        </section>
      </form>
    </div>
  );
}
