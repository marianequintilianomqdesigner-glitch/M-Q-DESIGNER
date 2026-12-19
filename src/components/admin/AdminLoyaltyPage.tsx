import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BellRing,
  CheckCircle2,
  Eye,
  EyeOff,
  Gift,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Users,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import { updateAdminClientExperienceConfig } from '../../services/clientExperienceService';
import { fetchAdminLoyaltyAndPromotions } from '../../services/loyaltyAdminService';
import {
  DEFAULT_LOYALTY_EXPERIENCE_CONFIG,
  type LoyaltyExperienceConfig,
  type LoyaltyVisualStyle,
} from '../../utils/clientExperienceConfig';
import { toast } from '../../utils/toastBus';
import { CardsGridSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';

interface AdminLoyaltyPageProps {
  readonly sessionToken?: string | null;
}

function ElegantSwitch({
  checked,
  onChange,
  label,
  description,
  testId,
  highlighted = false,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: string;
  readonly description?: string;
  readonly testId?: string;
  readonly highlighted?: boolean;
}) {
  return (
    <div
      className={`flex items-start justify-between gap-4 rounded-xl border px-4 py-3 transition-colors ${
        highlighted
          ? checked
            ? 'border-[#D4AF55] bg-[#D4AF55]/10'
            : 'border-[#D4AF55]/45 bg-[#1C1C1C]'
          : 'border-white/10 bg-[#1C1C1C]'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-[#F7F7F5]">{label}</p>
        {description && (
          <p className="mt-0.5 text-xs leading-relaxed text-[#B8B8B2]">
            {description}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
          checked
            ? 'border-[#D4AF55] bg-[#D4AF55]'
            : 'border-white/20 bg-[#2A2A2A]'
        }`}
      >
        <span
          className={`inline-block h-4.5 w-4.5 rounded-full transition-transform ${
            checked
              ? 'translate-x-5.5 bg-[#1C1C1C]'
              : 'translate-x-0.5 bg-[#F7F7F5]/75'
          }`}
        />
      </button>
    </div>
  );
}

function LoyaltyLiveCardPreview({
  draft,
}: {
  readonly draft: LoyaltyExperienceConfig;
}) {
  const total = Math.max(2, Math.min(20, draft.target_appointments || 5));
  const filled = Math.min(total, Math.max(1, Math.floor(total * 0.6)));
  const percent = Math.round((filled / total) * 100);

  return (
    <div
      data-testid="admin-loyalty-live-preview"
      className="rounded-2xl border border-[#D4AF55]/50 bg-[#2A2A2A] p-4 shadow-lg"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#D4AF55] uppercase">
          <Eye size={13} aria-hidden="true" />
          <span>Prévia ao vivo no app da cliente</span>
        </span>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
            draft.is_authorized_for_clients
              ? 'border-emerald-500/45 bg-emerald-950/45 text-emerald-300'
              : 'border-amber-400/45 bg-amber-950/40 text-amber-200'
          }`}
        >
          {draft.is_authorized_for_clients
            ? 'Visível para clientes'
            : 'Oculto até autorizar'}
        </span>
      </div>

      <div className="rounded-xl border border-[#D4AF55]/35 bg-[#1C1C1C] p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-[#D4AF55] uppercase">
              <Award size={14} aria-hidden="true" />
              <span className="truncate">{draft.title || 'Fidelidade VIP'}</span>
            </p>
            <p className="mt-1 text-xs text-[#B8B8B2]">
              {draft.subtitle || 'Acumule atendimentos e ganhe benefícios exclusivos'}
            </p>
          </div>
          <span className="shrink-0 font-mono text-sm font-bold text-[#D4AF55] tabular-nums">
            {filled}/{total}
          </span>
        </div>

        {draft.visual_style === 'progress_bar' ? (
          <div className="mt-4 space-y-1.5">
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#2A2A2A]">
              <div
                className="h-full rounded-full bg-[#D4AF55] transition-all duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>
            <p className="text-[11px] text-[#B8B8B2]">
              {filled} de {total} {(draft.stamp_label || 'Atendimento').toLowerCase()}s concluídos ({percent}%)
            </p>
          </div>
        ) : draft.visual_style === 'minimal_card' ? (
          <div className="mt-4 flex items-center justify-between rounded-xl border border-white/10 bg-[#2A2A2A]/70 px-3.5 py-2.5 text-xs">
            <span className="text-[#B8B8B2]">
              {draft.stamp_label || 'Atendimento'}s acumulados
            </span>
            <span className="font-mono font-bold text-[#F7F7F5] tabular-nums">
              {filled} de {total}
            </span>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            {Array.from({ length: Math.min(total, 10) }).map((_, idx) => {
              const active = idx < filled;
              return (
                <span
                  key={idx}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl border text-xs font-bold ${
                    active
                      ? 'border-[#D4AF55] bg-[#D4AF55] text-[#1C1C1C]'
                      : 'border-white/15 bg-[#2A2A2A] text-[#B8B8B2]'
                  }`}
                >
                  {active ? <Sparkles size={14} aria-hidden="true" /> : idx + 1}
                </span>
              );
            })}
            {total > 10 && (
              <span className="flex h-9 items-center px-2 font-mono text-xs text-[#B8B8B2]">
                +{total - 10}
              </span>
            )}
          </div>
        )}

        <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#D4AF55]/30 bg-[#D4AF55]/10 px-3 py-2 text-xs text-[#D4AF55]">
          <Gift size={14} className="shrink-0" aria-hidden="true" />
          <span className="truncate font-medium">
            Benefício: {draft.reward_description || '1 benefício especial definido pelo estúdio'}
          </span>
        </div>

        {draft.rules_text.trim() && (
          <p className="mt-3 text-[11px] leading-relaxed text-[#B8B8B2]">
            {draft.rules_text}
          </p>
        )}
      </div>
    </div>
  );
}

export function AdminLoyaltyPage({ sessionToken = null }: AdminLoyaltyPageProps) {
  const { config, isInitialLoading, error, refetch, setConfig } =
    useClientExperienceConfig();

  const { data: loyaltySummaryData, refetch: refetchClients } = useSmartQuery(
    'admin:loyalty:clients-ready',
    () => fetchAdminLoyaltyAndPromotions(sessionToken),
    {
      scope: 'user',
      realtimeTables: ['loyalty_transactions', 'appointments'],
    },
  );

  const [draft, setDraft] = useState<LoyaltyExperienceConfig>(
    () => config.loyalty_config ?? DEFAULT_LOYALTY_EXPERIENCE_CONFIG,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(config.loyalty_config);
  }, [config.loyalty_config]);

  const clientsReadyForReward = useMemo(() => {
    const list = loyaltySummaryData?.clients ?? [];
    const target = Math.max(2, draft.target_appointments || 5);
    return list
      .map((c) => {
        const earned = Math.floor(c.completedAppointments / target);
        const rewardsAvailable = Math.max(0, earned - c.redeemedCount);
        return {
          ...c,
          rewardsAvailable,
        };
      })
      .filter((c) => c.rewardsAvailable > 0);
  }, [loyaltySummaryData?.clients, draft.target_appointments]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await updateAdminClientExperienceConfig(
        'loyalty_config',
        draft,
      );
      setConfig(updated);
      toast.success(
        draft.is_authorized_for_clients
          ? 'Fidelização Digital salva e liberada para as clientes.'
          : 'Configurações de Fidelização salvas (mantida oculta para clientes).',
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a Fidelização Digital.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SmartScreenGate
      isInitialLoading={isInitialLoading}
      skeleton={<CardsGridSkeleton cards={4} />}
      error={error}
      onRetry={() => {
        void refetch({ force: true });
      }}
    >
      <div
        data-testid="admin-loyalty-page"
        className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#1C1C1C] text-[#F7F7F5]"
      >
        {/* Cabeçalho fixo limpo */}
        <header className="flex shrink-0 flex-col gap-2.5 border-b border-white/10 bg-[#2A2A2A]/70 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between lg:px-6">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Award size={18} className="shrink-0 text-[#D4AF55]" aria-hidden="true" />
                <h1 className="truncate font-display text-lg font-semibold text-[#F7F7F5] sm:text-xl">
                  Fidelidade
                </h1>
              </div>
              <p className="mt-0.5 text-xs text-[#B8B8B2]">
                Configure o Cartão Fidelidade digital, defina metas, benefícios e controle quando liberar para as clientes.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                void refetch({ force: true });
                void refetchClients({ force: true });
              }}
              aria-label="Atualizar dados de fidelidade"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#1C1C1C] text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:hidden"
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void refetch({ force: true });
                void refetchClients({ force: true });
              }}
              aria-label="Atualizar dados de fidelidade"
              className="hidden h-10 items-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:inline-flex"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              data-testid="loyalty-save-btn"
              disabled={saving}
              onClick={() => {
                void handleSave();
              }}
              className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-[#D4AF55] px-4 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:h-10 sm:w-auto"
            >
              {saving ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={14} aria-hidden="true" />
              )}
              <span>{saving ? 'Salvando...' : 'Salvar Fidelidade'}</span>
            </button>
          </div>
        </header>

        {/* Área principal com scroll interno isolado */}
        <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5">
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Coluna principal de configuração (7 cols) */}
            <div className="space-y-4 lg:col-span-7">
              {/* Switch principal em destaque */}
              <div className="rounded-2xl border border-[#D4AF55]/45 bg-[#2A2A2A] p-4 space-y-3">
                <ElegantSwitch
                  highlighted
                  testId="loyalty-authorize-switch"
                  checked={draft.is_authorized_for_clients}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      is_authorized_for_clients: next,
                    }))
                  }
                  label="Autorizar e exibir Fidelização Digital para os clientes"
                  description="Enquanto esta chave estiver desativada, nenhum cartão, aba ou menção de fidelidade aparece no aplicativo do cliente."
                />

                {!draft.is_authorized_for_clients && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
                    <EyeOff size={15} className="mt-0.5 shrink-0 text-amber-300" aria-hidden="true" />
                    <span>
                      Modo preparação ativo: ajuste textos, meta de atendimentos, benefício e estilo visual com calma. As clientes só verão o cartão quando você ativar a autorização acima e salvar.
                    </span>
                  </div>
                )}
              </div>

              {/* Formulário limpo em 2 colunas Desktop / empilhado Mobile */}
              <div className="rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5 space-y-4">
                <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                  Identidade, Meta e Benefício
                </h2>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Título do programa
                    </span>
                    <input
                      type="text"
                      data-testid="loyalty-title-input"
                      maxLength={60}
                      value={draft.title}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, title: e.target.value }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Rótulo do carimbo
                    </span>
                    <input
                      type="text"
                      maxLength={30}
                      value={draft.stamp_label}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          stamp_label: e.target.value,
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5 sm:col-span-2">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Subtítulo exibido no cartão
                    </span>
                    <input
                      type="text"
                      maxLength={120}
                      value={draft.subtitle}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          subtitle: e.target.value,
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Meta de atendimentos (2 a 20)
                    </span>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      data-testid="loyalty-target-input"
                      value={draft.target_appointments}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          target_appointments: Math.max(
                            2,
                            Math.min(20, Number(e.target.value) || 5),
                          ),
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Estilo visual do cartão
                    </span>
                    <select
                      data-testid="loyalty-style-select"
                      value={draft.visual_style}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          visual_style: e.target.value as LoyaltyVisualStyle,
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    >
                      <option value="stamps_gold">Carimbos Dourados</option>
                      <option value="progress_bar">Barra de Progresso</option>
                      <option value="minimal_card">Cartão Minimalista</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1.5 sm:col-span-2">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Descrição do benefício
                    </span>
                    <input
                      type="text"
                      maxLength={140}
                      value={draft.reward_description}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          reward_description: e.target.value,
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>

                  <label className="flex flex-col gap-1.5 sm:col-span-2">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Regras do programa
                    </span>
                    <textarea
                      rows={3}
                      maxLength={320}
                      value={draft.rules_text}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          rules_text: e.target.value,
                        }))
                      }
                      className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>
                </div>
              </div>

              {/* Onde exibir e Alertas do Robô */}
              <div className="rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <BellRing size={16} className="text-[#D4AF55]" aria-hidden="true" />
                  <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Onde exibir e Alertas do Robô Gmail e Push PWA
                  </h2>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <ElegantSwitch
                    checked={draft.show_on_client_dashboard}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        show_on_client_dashboard: next,
                      }))
                    }
                    label="Exibir no Dashboard da Cliente"
                    description="Mostra o cartão na tela inicial do portal."
                  />
                  <ElegantSwitch
                    checked={draft.show_in_client_settings}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        show_in_client_settings: next,
                      }))
                    }
                    label="Exibir em Configurações da Cliente"
                    description="Habilita a aba Fidelidade no perfil."
                  />
                  <ElegantSwitch
                    checked={draft.show_points_history}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        show_points_history: next,
                      }))
                    }
                    label="Mostrar histórico de carimbos"
                    description="Exibe os atendimentos que geraram pontos."
                  />
                  <ElegantSwitch
                    checked={draft.auto_notify_bot_on_earn}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        auto_notify_bot_on_earn: next,
                      }))
                    }
                    label="Avisar novo carimbo (Robô)"
                    description="Envia Gmail e Push PWA ao ganhar ponto."
                  />
                  <div className="sm:col-span-2">
                    <ElegantSwitch
                      checked={draft.auto_notify_bot_on_reward}
                      onChange={(next) =>
                        setDraft((prev) => ({
                          ...prev,
                          auto_notify_bot_on_reward: next,
                        }))
                      }
                      label="Avisar prêmio desbloqueado (Robô Gmail e Push PWA)"
                      description="Notifica automaticamente a cliente assim que completar a meta de carimbos."
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Coluna lateral: Prévia ao vivo + Clientes prontas para resgate (5 cols) */}
            <div className="space-y-4 lg:col-span-5">
              <LoyaltyLiveCardPreview draft={draft} />

              <div
                data-testid="loyalty-ready-clients-card"
                className="rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users size={16} className="text-[#D4AF55]" aria-hidden="true" />
                    <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                      Prêmios prontos para resgate
                    </h2>
                  </div>
                  <span className="rounded-full border border-[#D4AF55]/45 bg-[#D4AF55]/15 px-2.5 py-0.5 font-mono text-xs font-bold text-[#D4AF55] tabular-nums">
                    {clientsReadyForReward.length}
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#B8B8B2]">
                  Clientes que completaram a meta e já podem resgatar o benefício na Ficha da Cliente em Clientes.
                </p>

                {clientsReadyForReward.length === 0 ? (
                  <div className="mt-3 rounded-xl border border-white/10 bg-[#1C1C1C] px-4 py-5 text-center text-xs text-[#B8B8B2]">
                    Nenhuma cliente com prêmio pendente de resgate no momento.
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    {clientsReadyForReward.slice(0, 6).map((client) => (
                      <div
                        key={client.clientId}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[#D4AF55]/25 bg-[#1C1C1C] px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#F7F7F5]">
                            {client.fullName}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[#B8B8B2]">
                            {client.completedAppointments} atendimentos concluídos
                          </p>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                          <CheckCircle2 size={12} aria-hidden="true" />
                          <span>
                            {Math.max(1, client.rewardsAvailable)} pronto
                            {client.rewardsAvailable > 1 ? 's' : ''}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </SmartScreenGate>
  );
}
