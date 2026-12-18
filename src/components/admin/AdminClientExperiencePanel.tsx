import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Award,
  CheckCircle2,
  Eye,
  EyeOff,
  Gift,
  LayoutGrid,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  SlidersHorizontal,
  Store,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { updateAdminClientExperienceConfig } from '../../services/clientExperienceService';
import {
  moveSectionInOrder,
  normalizeClientExperienceConfig,
  type ClientDashboardSectionId,
  type ClientExperienceConfig,
  type LoyaltyVisualStyle,
  type ShowcaseCardLayout,
} from '../../utils/clientExperienceConfig';
import { toast } from '../../utils/toastBus';

type SubTabId = 'loyalty' | 'flows' | 'showcase_dashboard';

const SECTION_LABELS: Record<ClientDashboardSectionId, string> = {
  countdown: 'Contagem regressiva do próximo atendimento',
  shortcuts: 'Atalhos rápidos do portal',
  loyalty: 'Cartão Fidelidade Digital (quando autorizado)',
  rules: 'Card de regras e orientações do estúdio',
  reactivation: 'Banner de boas-vindas para retorno (inativas)',
};

function ToggleRow({
  label,
  description,
  checked,
  onChange,
  testId,
  highlight = false,
}: {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly testId?: string;
  readonly highlight?: boolean;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
        highlight
          ? checked
            ? 'border-mq-gold/70 bg-mq-gold/10'
            : 'border-amber-400/45 bg-amber-950/20'
          : 'border-mq-border bg-mq-black/75 hover:border-mq-gold/40'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-mq-white">{label}</p>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        onClick={(e) => {
          e.preventDefault();
          onChange(!checked);
        }}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-mq-gold bg-mq-gold'
            : 'border-mq-border bg-mq-charcoal'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
            checked
              ? 'translate-x-5.5 bg-mq-black'
              : 'translate-x-1 bg-mq-muted'
          }`}
        />
      </button>
    </label>
  );
}

function LoyaltyLivePreview({
  config,
}: {
  readonly config: ClientExperienceConfig['loyalty_config'];
}) {
  const target = Math.max(2, Math.min(20, config.target_appointments || 5));
  const filledSample = Math.min(3, target - 1);
  const progressPct = Math.round((filledSample / target) * 100);

  return (
    <div
      data-testid="loyalty-live-preview"
      className="rounded-xl border border-mq-gold/45 bg-mq-black p-4"
    >
      <div className="flex items-center justify-between gap-2 border-b border-mq-border pb-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
          <Eye size={13} aria-hidden="true" />
          <span>Prévia ao vivo no App da Cliente</span>
        </span>
        <span
          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
            config.is_authorized_for_clients
              ? 'border-emerald-500/45 bg-emerald-950/40 text-emerald-300'
              : 'border-amber-400/45 bg-amber-950/35 text-amber-200'
          }`}
        >
          {config.is_authorized_for_clients
            ? 'Visível para clientes'
            : 'Oculto até você autorizar'}
        </span>
      </div>

      <div
        className={`mt-3 rounded-xl border p-4 transition-opacity ${
          config.is_authorized_for_clients
            ? 'border-mq-gold/50 bg-mq-charcoal opacity-100'
            : 'border-dashed border-mq-border bg-mq-charcoal/50 opacity-75'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
              <Award size={13} aria-hidden="true" />
              <span>{config.title || 'Fidelidade VIP'}</span>
            </p>
            {config.subtitle ? (
              <p className="mt-0.5 text-xs text-mq-muted">{config.subtitle}</p>
            ) : null}
          </div>
          <span className="shrink-0 font-mono text-xs font-bold text-mq-gold tabular-nums">
            {filledSample}/{target}
          </span>
        </div>

        {config.visual_style === 'progress_bar' ? (
          <div className="mt-3 space-y-1.5">
            <div className="h-3 w-full overflow-hidden rounded-full bg-mq-black">
              <div
                className="h-full rounded-full bg-mq-gold transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <p className="text-[11px] text-mq-muted">
              Faltam {Math.max(0, target - filledSample)} {config.stamp_label || 'Atendimento'}(s) para liberar:
            </p>
          </div>
        ) : config.visual_style === 'minimal_card' ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-mq-gold/30 bg-mq-black/75 px-3 py-2.5">
            <div>
              <p className="text-[10px] tracking-wider text-mq-muted uppercase">
                Progresso Atual
              </p>
              <p className="font-mono text-base font-bold text-mq-white tabular-nums">
                {filledSample} de {target} {config.stamp_label || 'Atendimento'}s
              </p>
            </div>
            <span className="rounded-lg border border-mq-gold/50 bg-mq-gold/15 px-2.5 py-1 font-mono text-xs font-semibold text-mq-gold tabular-nums">
              {progressPct}%
            </span>
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {Array.from({ length: Math.min(target, 10) }).map((_, idx) => {
              const filled = idx < filledSample;
              return (
                <div
                  key={idx}
                  className={`flex h-9 w-9 flex-col items-center justify-center rounded-lg border text-[10px] font-bold ${
                    filled
                      ? 'border-mq-gold bg-mq-gold text-mq-black'
                      : 'border-mq-border bg-mq-black text-mq-muted'
                  }`}
                >
                  {filled ? (
                    <Sparkles size={13} aria-hidden="true" />
                  ) : (
                    <span>{idx + 1}</span>
                  )}
                </div>
              );
            })}
            {target > 10 && (
              <span className="self-center font-mono text-[11px] text-mq-muted">
                +{target - 10}
              </span>
            )}
          </div>
        )}

        <div className="mt-3 flex items-center gap-2 rounded-lg border border-mq-gold/30 bg-mq-black/70 px-3 py-2 text-xs text-mq-white">
          <Gift size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
          <span className="truncate font-medium">
            Prêmio: {config.reward_description}
          </span>
        </div>

        {config.rules_text ? (
          <p className="mt-2 text-[11px] leading-relaxed text-mq-muted">
            {config.rules_text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function AdminClientExperiencePanel() {
  const { config, isInitialLoading, refetch, setConfig } =
    useClientExperienceConfig();
  const [subTab, setSubTab] = useState<SubTabId>('loyalty');
  const [draft, setDraft] = useState<ClientExperienceConfig>(config);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  useEffect(() => {
    setDraft(normalizeClientExperienceConfig(config));
  }, [config]);

  useEffect(() => {
    if (!savedBanner) return;
    const timer = window.setTimeout(() => setSavedBanner(null), 4500);
    return () => window.clearTimeout(timer);
  }, [savedBanner]);

  const handleSaveLoyalty = async () => {
    setSavingSection('loyalty_config');
    try {
      const updated = await updateAdminClientExperienceConfig(
        'loyalty_config',
        draft.loyalty_config,
      );
      setConfig(updated);
      setDraft(updated);
      const msg = updated.loyalty_config.is_authorized_for_clients
        ? 'Fidelização Digital salva e liberada para as clientes.'
        : 'Fidelização Digital salva e mantida oculta para as clientes.';
      setSavedBanner(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao salvar configurações de fidelização.';
      toast.error(msg);
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveFlows = async () => {
    setSavingSection('retention_and_booking_config');
    try {
      const updated = await updateAdminClientExperienceConfig(
        'retention_and_booking_config',
        draft.retention_and_booking_config,
      );
      setConfig(updated);
      setDraft(updated);
      const msg = 'Fluxos de perda de prazo, agendamento manual e reativação salvos.';
      setSavedBanner(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao salvar fluxos do cliente.';
      toast.error(msg);
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveShowcaseDashboard = async () => {
    setSavingSection('showcase_and_dashboard_config');
    try {
      const updated = await updateAdminClientExperienceConfig(
        'showcase_and_dashboard_config',
        draft.showcase_and_dashboard_config,
      );
      setConfig(updated);
      setDraft(updated);
      const msg = 'Vitrine pública, mídia e dashboard da cliente atualizados.';
      setSavedBanner(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao salvar vitrine e dashboard da cliente.';
      toast.error(msg);
    } finally {
      setSavingSection(null);
    }
  };

  const loyalty = draft.loyalty_config;
  const missedQueue = draft.retention_and_booking_config.missed_deadline_queue;
  const manualDisplay =
    draft.retention_and_booking_config.manual_booking_display;
  const reactivation = draft.retention_and_booking_config.reactivation;
  const showcase = draft.showcase_and_dashboard_config.showcase;
  const media = draft.showcase_and_dashboard_config.media;
  const clientDash = draft.showcase_and_dashboard_config.client_dashboard;

  return (
    <div
      data-testid="admin-client-experience-panel"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho fixo */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <SlidersHorizontal
              size={17}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <h2 className="truncate font-display text-base font-semibold text-mq-white lg:text-lg">
              Personalização da Experiência da Cliente
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-mq-muted">
            Controle total sobre Fidelização Digital, fluxos de atendimento,
            vitrine pública e portal da cliente em tempo real.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refetch({ force: true })}
          disabled={isInitialLoading || savingSection !== null}
          aria-label="Recarregar personalização"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
        >
          <RefreshCw
            size={13}
            className={isInitialLoading ? 'animate-spin text-mq-gold' : ''}
            aria-hidden="true"
          />
          <span>Atualizar</span>
        </button>
      </header>

      {/* Sub-abas */}
      <nav
        aria-label="Seções de personalização do cliente"
        className="grid shrink-0 grid-cols-1 gap-1.5 rounded-xl border border-mq-border bg-mq-black p-1.5 sm:grid-cols-3"
      >
        {(
          [
            {
              id: 'loyalty',
              label: 'Fidelização Digital',
              icon: Award,
            },
            {
              id: 'flows',
              label: 'Fluxos do Cliente',
              icon: SlidersHorizontal,
            },
            {
              id: 'showcase_dashboard',
              label: 'Vitrine, Mídia e Dashboard',
              icon: Store,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`exp-subtab-${tab.id}`}
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:bg-mq-charcoal hover:text-mq-white'
              }`}
            >
              <Icon size={14} aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {savedBanner && (
        <div
          role="status"
          data-testid="client-experience-saved-banner"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-emerald-500/45 bg-emerald-950/35 px-3.5 py-2 text-xs text-emerald-200"
        >
          <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
          <span>{savedBanner}</span>
        </div>
      )}

      {/* Área de rolagem isolada */}
      <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5 pb-6">
        {subTab === 'loyalty' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-7">
              <ToggleRow
                highlight
                testId="loyalty-authorize-switch"
                label="Autorizar exibição da Fidelização Digital para clientes"
                description={
                  loyalty.is_authorized_for_clients
                    ? 'ATIVO: clientes autorizadas visualizam o cartão nos locais habilitados abaixo.'
                    : 'OCULTO POR PADRÃO: nada de fidelidade aparece no app da cliente enquanto esta chave estiver desligada.'
                }
                checked={loyalty.is_authorized_for_clients}
                onChange={(next) =>
                  setDraft((prev) => ({
                    ...prev,
                    loyalty_config: {
                      ...prev.loyalty_config,
                      is_authorized_for_clients: next,
                    },
                  }))
                }
              />

              {!loyalty.is_authorized_for_clients && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-400/40 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">
                  <EyeOff size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    Você pode configurar textos, meta de atendimentos, prêmio e
                    estilo visual com calma agora. O programa só ficará visível
                    para as clientes quando você ativar a autorização acima e
                    clicar em Salvar.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Título do programa
                  </span>
                  <input
                    type="text"
                    maxLength={80}
                    data-testid="loyalty-title-input"
                    value={loyalty.title}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        loyalty_config: {
                          ...prev.loyalty_config,
                          title: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Rótulo do carimbo
                  </span>
                  <input
                    type="text"
                    maxLength={40}
                    value={loyalty.stamp_label}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        loyalty_config: {
                          ...prev.loyalty_config,
                          stamp_label: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Subtítulo exibido no cartão
                </span>
                <input
                  type="text"
                  maxLength={180}
                  value={loyalty.subtitle}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        subtitle: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Meta de atendimentos (2 a 20)
                  </span>
                  <input
                    type="number"
                    min={2}
                    max={20}
                    data-testid="loyalty-target-input"
                    value={loyalty.target_appointments}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        loyalty_config: {
                          ...prev.loyalty_config,
                          target_appointments: Math.max(
                            2,
                            Math.min(20, Number(e.target.value) || 2),
                          ),
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Estilo visual do cartão
                  </span>
                  <select
                    data-testid="loyalty-style-select"
                    value={loyalty.visual_style}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        loyalty_config: {
                          ...prev.loyalty_config,
                          visual_style: e.target.value as LoyaltyVisualStyle,
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    <option value="stamps_gold">Selos Dourados (Padrão)</option>
                    <option value="progress_bar">Barra de Progresso</option>
                    <option value="minimal_card">Cartão Minimalista</option>
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Descrição do prêmio
                </span>
                <input
                  type="text"
                  maxLength={220}
                  value={loyalty.reward_description}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        reward_description: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Regras exibidas no cartão
                </span>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={loyalty.rules_text}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        rules_text: e.target.value,
                      },
                    }))
                  }
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                <ToggleRow
                  label="Exibir no Dashboard da Cliente"
                  checked={loyalty.show_on_client_dashboard}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        show_on_client_dashboard: next,
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Exibir em Configurações da Cliente"
                  checked={loyalty.show_in_client_settings}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        show_in_client_settings: next,
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Mostrar histórico de carimbos"
                  checked={loyalty.show_points_history}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        show_points_history: next,
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Robô: avisar a cada ponto ganho"
                  checked={loyalty.auto_notify_bot_on_earn}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        auto_notify_bot_on_earn: next,
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Robô: avisar ao liberar prêmio"
                  checked={loyalty.auto_notify_bot_on_reward}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      loyalty_config: {
                        ...prev.loyalty_config,
                        auto_notify_bot_on_reward: next,
                      },
                    }))
                  }
                />
              </div>

              <div className="flex justify-end border-t border-mq-border pt-3">
                <button
                  type="button"
                  data-testid="save-loyalty-experience-btn"
                  disabled={savingSection !== null}
                  onClick={() => void handleSaveLoyalty()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {savingSection === 'loyalty_config' ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save size={14} aria-hidden="true" />
                  )}
                  <span>
                    {savingSection === 'loyalty_config'
                      ? 'Salvando...'
                      : 'Salvar Fidelização'}
                  </span>
                </button>
              </div>
            </section>

            <aside className="space-y-3 lg:col-span-5">
              <LoyaltyLivePreview config={loyalty} />
            </aside>
          </div>
        )}

        {subTab === 'flows' && (
          <div className="space-y-4">
            {/* Bloco 1: Fila de Perda de Prazo */}
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4">
              <div className="flex items-center gap-2 border-b border-mq-border pb-2.5">
                <ShieldAlert size={15} className="text-mq-gold" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-semibold text-mq-white">
                    Fila de Perda de Prazo
                  </h3>
                  <p className="text-[11px] text-mq-muted">
                    Define o banner, textos e autonomia de remarcação na fila
                    quando a cliente perde o prazo regulamentar.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <ToggleRow
                  label="Fluxo da fila ativo"
                  checked={missedQueue.enabled}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        missed_deadline_queue: {
                          ...prev.retention_and_booking_config
                            .missed_deadline_queue,
                          enabled: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Mostrar banner de regra"
                  checked={missedQueue.show_rule_banner_to_client}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        missed_deadline_queue: {
                          ...prev.retention_and_booking_config
                            .missed_deadline_queue,
                          show_rule_banner_to_client: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Permitir escolha pela cliente"
                  checked={missedQueue.allow_self_rebook_in_queue}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        missed_deadline_queue: {
                          ...prev.retention_and_booking_config
                            .missed_deadline_queue,
                          allow_self_rebook_in_queue: next,
                        },
                      },
                    }))
                  }
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Título do banner
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    value={missedQueue.banner_title}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          missed_deadline_queue: {
                            ...prev.retention_and_booking_config
                              .missed_deadline_queue,
                            banner_title: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Texto do botão de remarcação
                  </span>
                  <input
                    type="text"
                    maxLength={80}
                    value={missedQueue.button_label}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          missed_deadline_queue: {
                            ...prev.retention_and_booking_config
                              .missed_deadline_queue,
                            button_label: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Mensagem explicativa no portal
                  </span>
                  <textarea
                    rows={2}
                    maxLength={320}
                    value={missedQueue.banner_message}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          missed_deadline_queue: {
                            ...prev.retention_and_booking_config
                              .missed_deadline_queue,
                            banner_message: e.target.value,
                          },
                        },
                      }))
                    }
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Mensagem personalizada do Robô (Gmail e Push)
                  </span>
                  <textarea
                    rows={2}
                    maxLength={360}
                    value={missedQueue.custom_bot_message}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          missed_deadline_queue: {
                            ...prev.retention_and_booking_config
                              .missed_deadline_queue,
                            custom_bot_message: e.target.value,
                          },
                        },
                      }))
                    }
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>
            </section>

            {/* Bloco 2: Agendamento Manual para Cliente Cadastrada */}
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4">
              <div className="border-b border-mq-border pb-2.5">
                <h3 className="text-sm font-semibold text-mq-white">
                  Exibição de Agendamento Manual (Cliente Cadastrada)
                </h3>
                <p className="text-[11px] text-mq-muted">
                  Personalize o selo, o aviso exibido na tela da cliente e a
                  introdução enviada pelo Robô Gmail e Push.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <ToggleRow
                  label="Exibir selo de origem no card da cliente"
                  checked={manualDisplay.show_origin_badge_to_client}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        manual_booking_display: {
                          ...prev.retention_and_booking_config
                            .manual_booking_display,
                          show_origin_badge_to_client: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Exibir aviso de tolerância de atraso"
                  checked={manualDisplay.show_late_tolerance_notice}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        manual_booking_display: {
                          ...prev.retention_and_booking_config
                            .manual_booking_display,
                          show_late_tolerance_notice: next,
                        },
                      },
                    }))
                  }
                />
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Texto do selo de origem
                </span>
                <input
                  type="text"
                  maxLength={60}
                  value={manualDisplay.badge_label}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        manual_booking_display: {
                          ...prev.retention_and_booking_config
                            .manual_booking_display,
                          badge_label: e.target.value,
                        },
                      },
                    }))
                  }
                  className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Aviso no card de Meus Agendamentos
                  </span>
                  <textarea
                    rows={2}
                    maxLength={320}
                    value={manualDisplay.custom_notice_text}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          manual_booking_display: {
                            ...prev.retention_and_booking_config
                              .manual_booking_display,
                            custom_notice_text: e.target.value,
                          },
                        },
                      }))
                    }
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Introdução do Robô (Gmail e Push)
                  </span>
                  <textarea
                    rows={2}
                    maxLength={320}
                    value={manualDisplay.custom_bot_intro}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          manual_booking_display: {
                            ...prev.retention_and_booking_config
                              .manual_booking_display,
                            custom_bot_intro: e.target.value,
                          },
                        },
                      }))
                    }
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>
            </section>

            {/* Bloco 3: Reativação de Clientes Inativas */}
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4">
              <div className="border-b border-mq-border pb-2.5">
                <h3 className="text-sm font-semibold text-mq-white">
                  Reativação de Clientes Inativas
                </h3>
                <p className="text-[11px] text-mq-muted">
                  Controla a régua de dias de inatividade usada no CRM, no
                  banner de retorno da cliente e no disparo pelo Robô.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Dias sem atendimento para classificar como Inativa
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    data-testid="reactivation-days-input"
                    value={reactivation.inactivity_days_threshold}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          reactivation: {
                            ...prev.retention_and_booking_config.reactivation,
                            inactivity_days_threshold: Math.max(
                              1,
                              Math.min(3650, Number(e.target.value) || 30),
                            ),
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <ToggleRow
                  label="Exibir banner de retorno no Dashboard"
                  description="Aparece apenas para clientes acima do prazo de dias."
                  checked={reactivation.show_welcome_back_banner_to_client}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        reactivation: {
                          ...prev.retention_and_booking_config.reactivation,
                          show_welcome_back_banner_to_client: next,
                        },
                      },
                    }))
                  }
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Título do banner de retorno
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    value={reactivation.banner_title}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          reactivation: {
                            ...prev.retention_and_booking_config.reactivation,
                            banner_title: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Texto do botão CTA
                  </span>
                  <input
                    type="text"
                    maxLength={60}
                    value={reactivation.cta_button_label}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          reactivation: {
                            ...prev.retention_and_booking_config.reactivation,
                            cta_button_label: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Mensagem do banner de retorno
                </span>
                <textarea
                  rows={2}
                  maxLength={320}
                  value={reactivation.banner_message}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      retention_and_booking_config: {
                        ...prev.retention_and_booking_config,
                        reactivation: {
                          ...prev.retention_and_booking_config.reactivation,
                          banner_message: e.target.value,
                        },
                      },
                    }))
                  }
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Assunto padrão do Robô (Gmail)
                  </span>
                  <input
                    type="text"
                    maxLength={140}
                    value={reactivation.default_bot_subject}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          reactivation: {
                            ...prev.retention_and_booking_config.reactivation,
                            default_bot_subject: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Mensagem padrão de reativação (suporta {'{nome_cliente}'})
                  </span>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={reactivation.default_bot_message}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        retention_and_booking_config: {
                          ...prev.retention_and_booking_config,
                          reactivation: {
                            ...prev.retention_and_booking_config.reactivation,
                            default_bot_message: e.target.value,
                          },
                        },
                      }))
                    }
                    className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <div className="flex justify-end border-t border-mq-border pt-3">
                <button
                  type="button"
                  data-testid="save-flows-experience-btn"
                  disabled={savingSection !== null}
                  onClick={() => void handleSaveFlows()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {savingSection === 'retention_and_booking_config' ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save size={14} aria-hidden="true" />
                  )}
                  <span>
                    {savingSection === 'retention_and_booking_config'
                      ? 'Salvando...'
                      : 'Salvar Fluxos do Cliente'}
                  </span>
                </button>
              </div>
            </section>
          </div>
        )}

        {subTab === 'showcase_dashboard' && (
          <div className="space-y-4">
            {/* Vitrine Pública e Mídia */}
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4">
              <div className="flex items-center gap-2 border-b border-mq-border pb-2.5">
                <LayoutGrid size={15} className="text-mq-gold" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-semibold text-mq-white">
                    Vitrine Pública e Mídia
                  </h3>
                  <p className="text-[11px] text-mq-muted">
                    Personalize títulos, faixa de aviso, layout dos cards,
                    carrossel de fotos e vídeos e avaliações públicas.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Título principal da vitrine
                  </span>
                  <input
                    type="text"
                    maxLength={100}
                    value={showcase.hero_title}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          showcase: {
                            ...prev.showcase_and_dashboard_config.showcase,
                            hero_title: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Subtítulo da vitrine
                  </span>
                  <input
                    type="text"
                    maxLength={200}
                    value={showcase.hero_subtitle}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          showcase: {
                            ...prev.showcase_and_dashboard_config.showcase,
                            hero_subtitle: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Texto do botão CTA
                  </span>
                  <input
                    type="text"
                    maxLength={60}
                    value={showcase.cta_button_label}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          showcase: {
                            ...prev.showcase_and_dashboard_config.showcase,
                            cta_button_label: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Layout dos serviços
                  </span>
                  <select
                    data-testid="showcase-layout-select"
                    value={showcase.card_layout}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          showcase: {
                            ...prev.showcase_and_dashboard_config.showcase,
                            card_layout: e.target.value as ShowcaseCardLayout,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    <option value="grid">Grade de Cards (Padrão)</option>
                    <option value="compact_list">Lista Compacta</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Máx. fotos por serviço (1 a 12)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={media.max_photos_per_service_display}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          media: {
                            ...prev.showcase_and_dashboard_config.media,
                            max_photos_per_service_display: Math.max(
                              1,
                              Math.min(12, Number(e.target.value) || 5),
                            ),
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black/60 p-3">
                <ToggleRow
                  testId="showcase-announcement-switch"
                  label="Exibir faixa de aviso no topo da Vitrine"
                  checked={showcase.announcement_enabled}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          announcement_enabled: next,
                        },
                      },
                    }))
                  }
                />
                {showcase.announcement_enabled && (
                  <input
                    type="text"
                    maxLength={240}
                    data-testid="showcase-announcement-input"
                    value={showcase.announcement_text}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          showcase: {
                            ...prev.showcase_and_dashboard_config.showcase,
                            announcement_text: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="Ex.: Agenda de fim de ano aberta com horários especiais."
                    className="h-10 w-full rounded-lg border border-mq-gold/45 bg-mq-charcoal px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <ToggleRow
                  label="Categorias clicáveis"
                  checked={showcase.show_category_pills}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_category_pills: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Seção de Destaques"
                  checked={showcase.show_featured_section}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_featured_section: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Exibir preços"
                  checked={showcase.show_prices}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_prices: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Exibir duração"
                  checked={showcase.show_duration}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_duration: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Descrição dos serviços"
                  checked={showcase.show_service_description}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_service_description: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Carrossel de fotos"
                  checked={showcase.show_media_carousel}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_media_carousel: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Exibir vídeos nos serviços"
                  checked={showcase.show_video_media}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_video_media: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Galeria de portfólio"
                  checked={media.show_portfolio_gallery}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        media: {
                          ...prev.showcase_and_dashboard_config.media,
                          show_portfolio_gallery: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Legendas nas mídias"
                  checked={media.show_media_captions}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        media: {
                          ...prev.showcase_and_dashboard_config.media,
                          show_media_captions: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Avaliações públicas na Vitrine"
                  checked={showcase.show_public_reviews}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        showcase: {
                          ...prev.showcase_and_dashboard_config.showcase,
                          show_public_reviews: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Autoplay no carrossel"
                  checked={media.allow_carousel_autoplay}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        media: {
                          ...prev.showcase_and_dashboard_config.media,
                          allow_carousel_autoplay: next,
                        },
                      },
                    }))
                  }
                />
              </div>
            </section>

            {/* Dashboard da Cliente */}
            <section className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4">
              <div className="border-b border-mq-border pb-2.5">
                <h3 className="text-sm font-semibold text-mq-white">
                  Dashboard da Cliente
                </h3>
                <p className="text-[11px] text-mq-muted">
                  Personalize saudação ({'{primeiro_nome}'}), visibilidade dos
                  cards, atalhos individuais e ordem de exibição.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Saudação principal (use {'{primeiro_nome}'})
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    data-testid="dashboard-welcome-template-input"
                    value={clientDash.welcome_title_template}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          client_dashboard: {
                            ...prev.showcase_and_dashboard_config
                              .client_dashboard,
                            welcome_title_template: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-semibold text-mq-muted">
                    Subtítulo de boas-vindas
                  </span>
                  <input
                    type="text"
                    maxLength={200}
                    value={clientDash.welcome_subtitle}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase_and_dashboard_config: {
                          ...prev.showcase_and_dashboard_config,
                          client_dashboard: {
                            ...prev.showcase_and_dashboard_config
                              .client_dashboard,
                            welcome_subtitle: e.target.value,
                          },
                        },
                      }))
                    }
                    className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-mq-muted">
                  Texto personalizado do Card de Regras do Estúdio
                </span>
                <textarea
                  rows={2}
                  maxLength={360}
                  value={clientDash.studio_rules_custom_text}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          studio_rules_custom_text: e.target.value,
                        },
                      },
                    }))
                  }
                  className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <ToggleRow
                  label="Contagem regressiva do próximo horário"
                  checked={clientDash.show_next_appointment_countdown}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          show_next_appointment_countdown: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Bloco de atalhos rápidos"
                  checked={clientDash.show_quick_shortcuts}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          show_quick_shortcuts: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Card de Fidelidade no Dashboard"
                  description="Respeita autorização principal."
                  checked={clientDash.show_loyalty_card}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          show_loyalty_card: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Convite para avaliar atendimentos"
                  checked={clientDash.show_pending_reviews_prompt}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          show_pending_reviews_prompt: next,
                        },
                      },
                    }))
                  }
                />
                <ToggleRow
                  label="Card de Regras do Estúdio"
                  checked={clientDash.show_studio_rules_card}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase_and_dashboard_config: {
                        ...prev.showcase_and_dashboard_config,
                        client_dashboard: {
                          ...prev.showcase_and_dashboard_config
                            .client_dashboard,
                          show_studio_rules_card: next,
                        },
                      },
                    }))
                  }
                />
              </div>

              {clientDash.show_quick_shortcuts && (
                <div className="rounded-lg border border-mq-border bg-mq-black/55 p-3">
                  <p className="mb-2 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                    Atalhos rápidos individuais
                  </p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(
                      [
                        { key: 'book', label: 'Agendar' },
                        { key: 'appointments', label: 'Agendamentos' },
                        { key: 'payments', label: 'Pagamentos' },
                        { key: 'messages', label: 'Mensagens' },
                      ] as const
                    ).map((sc) => (
                      <ToggleRow
                        key={sc.key}
                        label={sc.label}
                        checked={clientDash.shortcuts_enabled[sc.key]}
                        onChange={(next) =>
                          setDraft((prev) => ({
                            ...prev,
                            showcase_and_dashboard_config: {
                              ...prev.showcase_and_dashboard_config,
                              client_dashboard: {
                                ...prev.showcase_and_dashboard_config
                                  .client_dashboard,
                                shortcuts_enabled: {
                                  ...prev.showcase_and_dashboard_config
                                    .client_dashboard.shortcuts_enabled,
                                  [sc.key]: next,
                                },
                              },
                            },
                          }))
                        }
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Ordenação de seções */}
              <div className="rounded-lg border border-mq-border bg-mq-black/55 p-3">
                <p className="mb-2 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                  Ordem dos blocos no Dashboard da Cliente
                </p>
                <div className="space-y-1.5">
                  {clientDash.sections_order.map((secId, index) => (
                    <div
                      key={secId}
                      data-testid={`section-order-row-${secId}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-mq-gold/15 font-mono text-[10px] font-bold text-mq-gold">
                          {index + 1}
                        </span>
                        <span className="truncate font-medium text-mq-white">
                          {SECTION_LABELS[secId]}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={index === 0}
                          aria-label={`Subir ${SECTION_LABELS[secId]}`}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              showcase_and_dashboard_config: {
                                ...prev.showcase_and_dashboard_config,
                                client_dashboard: {
                                  ...prev.showcase_and_dashboard_config
                                    .client_dashboard,
                                  sections_order: moveSectionInOrder(
                                    prev.showcase_and_dashboard_config
                                      .client_dashboard.sections_order,
                                    secId,
                                    'up',
                                  ),
                                },
                              },
                            }))
                          }
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-35"
                        >
                          <ArrowUp size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={index === clientDash.sections_order.length - 1}
                          aria-label={`Descer ${SECTION_LABELS[secId]}`}
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              showcase_and_dashboard_config: {
                                ...prev.showcase_and_dashboard_config,
                                client_dashboard: {
                                  ...prev.showcase_and_dashboard_config
                                    .client_dashboard,
                                  sections_order: moveSectionInOrder(
                                    prev.showcase_and_dashboard_config
                                      .client_dashboard.sections_order,
                                    secId,
                                    'down',
                                  ),
                                },
                              },
                            }))
                          }
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-35"
                        >
                          <ArrowDown size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end border-t border-mq-border pt-3">
                <button
                  type="button"
                  data-testid="save-showcase-dashboard-btn"
                  disabled={savingSection !== null}
                  onClick={() => void handleSaveShowcaseDashboard()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {savingSection === 'showcase_and_dashboard_config' ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save size={14} aria-hidden="true" />
                  )}
                  <span>
                    {savingSection === 'showcase_and_dashboard_config'
                      ? 'Salvando...'
                      : 'Salvar Vitrine e Dashboard'}
                  </span>
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
