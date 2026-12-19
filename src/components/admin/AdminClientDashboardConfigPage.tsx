import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  LayoutDashboard,
  Loader2,
  RefreshCw,
  Save,
  Store,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { updateAdminClientExperienceConfig } from '../../services/clientExperienceService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  ALL_CLIENT_DASHBOARD_SECTIONS,
  DEFAULT_SHOWCASE_DASHBOARD_CONFIG,
  type ClientDashboardSectionId,
  type ShowcaseAndDashboardConfig,
  type ShowcaseCardLayout,
} from '../../utils/clientExperienceConfig';
import { toast } from '../../utils/toastBus';
import { SettingsAccountSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';

const SECTION_LABELS: Record<ClientDashboardSectionId, string> = {
  countdown: 'Contagem regressiva do próximo atendimento',
  shortcuts: 'Atalhos rápidos da cliente',
  loyalty: 'Cartão Fidelidade Digital (vinculado à autorização)',
  rules: 'Card de boas práticas e regras do estúdio',
  reactivation: 'Convite de retorno para clientes inativas',
};

function CleanToggle({
  checked,
  onChange,
  label,
  description,
  testId,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: string;
  readonly description?: string;
  readonly testId?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#1C1C1C] px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-[#F7F7F5]">{label}</p>
        {description && (
          <p className="mt-0.5 text-[11px] leading-snug text-[#B8B8B2]">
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

export function AdminClientDashboardConfigPage() {
  const { config, isInitialLoading, error, refetch, setConfig } =
    useClientExperienceConfig();

  const [draft, setDraft] = useState<ShowcaseAndDashboardConfig>(
    () =>
      config.showcase_and_dashboard_config ?? DEFAULT_SHOWCASE_DASHBOARD_CONFIG,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(config.showcase_and_dashboard_config);
  }, [config.showcase_and_dashboard_config]);

  const orderedSections: ClientDashboardSectionId[] = [
    ...draft.client_dashboard.sections_order,
    ...ALL_CLIENT_DASHBOARD_SECTIONS.filter(
      (id) => !draft.client_dashboard.sections_order.includes(id),
    ),
  ];

  const moveSection = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= orderedSections.length) return;
    const next = [...orderedSections];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setDraft((prev) => ({
      ...prev,
      client_dashboard: {
        ...prev.client_dashboard,
        sections_order: next,
      },
    }));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await updateAdminClientExperienceConfig(
        'showcase_and_dashboard_config',
        draft,
      );
      setConfig(updated);
      invalidateSmartCache([
        'public:client-experience-config',
        'public:catalog',
        'client:dashboard',
      ]);
      toast.success('Configuração do Dashboard do Cliente e da Vitrine salva.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a configuração do Dashboard.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SmartScreenGate
      isInitialLoading={isInitialLoading}
      skeleton={<SettingsAccountSkeleton />}
      error={error}
      onRetry={() => {
        void refetch({ force: true });
      }}
    >
      <div
        data-testid="admin-client-dashboard-config-page"
        className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#1C1C1C] text-[#F7F7F5]"
      >
        {/* Cabeçalho fixo */}
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-white/10 bg-[#2A2A2A]/75 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold text-[#F7F7F5] sm:text-lg">
                Configuração do Dashboard do Cliente
              </h2>
              <p className="mt-0.5 text-xs text-[#B8B8B2]">
                Personalize a aparência do portal da cliente e os elementos exibidos na Vitrine Pública.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void refetch({ force: true });
              }}
              aria-label="Atualizar configuração do dashboard"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#1C1C1C] text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:hidden"
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void refetch({ force: true });
              }}
              aria-label="Atualizar configuração do dashboard"
              className="hidden h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:inline-flex"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              data-testid="save-dashboard-config-btn"
              disabled={saving}
              onClick={() => {
                void handleSave();
              }}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-[#D4AF55] px-4 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap sm:w-auto"
            >
              {saving ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={13} aria-hidden="true" />
              )}
              <span>{saving ? 'Salvando...' : 'Salvar Alterações'}</span>
            </button>
          </div>
        </div>

        {/* Conteúdo com scroll interno isolado */}
        <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto p-4 lg:p-5">
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Bloco 1 — Aparência do Dashboard do Cliente */}
            <section
              data-testid="dashboard-config-client-block"
              className="rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <LayoutDashboard size={17} aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Aparência do Dashboard do Cliente
                  </h3>
                  <p className="text-[11px] text-[#B8B8B2]">
                    Defina saudação, regras exibidas, blocos visíveis e ordem de apresentação.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Saudação principal (use {'{primeiro_nome}'})
                  </span>
                  <input
                    type="text"
                    data-testid="dashboard-welcome-template-input"
                    maxLength={80}
                    value={draft.client_dashboard.welcome_title_template}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        client_dashboard: {
                          ...prev.client_dashboard,
                          welcome_title_template: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Subtítulo do painel
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    value={draft.client_dashboard.welcome_subtitle}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        client_dashboard: {
                          ...prev.client_dashboard,
                          welcome_subtitle: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5 sm:col-span-2">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Texto do card de regras do estúdio
                  </span>
                  <textarea
                    rows={2}
                    maxLength={260}
                    value={draft.client_dashboard.studio_rules_custom_text}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        client_dashboard: {
                          ...prev.client_dashboard,
                          studio_rules_custom_text: e.target.value,
                        },
                      }))
                    }
                    className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <CleanToggle
                  checked={draft.client_dashboard.show_next_appointment_countdown}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        show_next_appointment_countdown: next,
                      },
                    }))
                  }
                  label="Contagem regressiva do próximo agendamento"
                />
                <CleanToggle
                  checked={draft.client_dashboard.show_quick_shortcuts}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        show_quick_shortcuts: next,
                      },
                    }))
                  }
                  label="Barra de atalhos rápidos"
                />
                <CleanToggle
                  checked={draft.client_dashboard.shortcuts_enabled.book}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        shortcuts_enabled: {
                          ...prev.client_dashboard.shortcuts_enabled,
                          book: next,
                        },
                      },
                    }))
                  }
                  label="Atalho: Novo horário"
                />
                <CleanToggle
                  checked={draft.client_dashboard.shortcuts_enabled.appointments}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        shortcuts_enabled: {
                          ...prev.client_dashboard.shortcuts_enabled,
                          appointments: next,
                        },
                      },
                    }))
                  }
                  label="Atalho: Minhas reservas"
                />
                <CleanToggle
                  checked={draft.client_dashboard.shortcuts_enabled.payments}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        shortcuts_enabled: {
                          ...prev.client_dashboard.shortcuts_enabled,
                          payments: next,
                        },
                      },
                    }))
                  }
                  label="Atalho: Meus pagamentos"
                />
                <CleanToggle
                  checked={draft.client_dashboard.shortcuts_enabled.messages}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        shortcuts_enabled: {
                          ...prev.client_dashboard.shortcuts_enabled,
                          messages: next,
                        },
                      },
                    }))
                  }
                  label="Atalho: Mensagens e Recibos"
                />
                <CleanToggle
                  checked={draft.client_dashboard.show_loyalty_card}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        show_loyalty_card: next,
                      },
                    }))
                  }
                  label="Cartão Fidelidade no Dashboard"
                  description="Só aparece se a Fidelização estiver autorizada na tela Fidelidade."
                />
                <CleanToggle
                  checked={draft.client_dashboard.show_pending_reviews_prompt}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      client_dashboard: {
                        ...prev.client_dashboard,
                        show_pending_reviews_prompt: next,
                      },
                    }))
                  }
                  label="Convite de avaliação pós-atendimento"
                />
                <div className="sm:col-span-2">
                  <CleanToggle
                    checked={draft.client_dashboard.show_studio_rules_card}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        client_dashboard: {
                          ...prev.client_dashboard,
                          show_studio_rules_card: next,
                        },
                      }))
                    }
                    label="Card de regras do estúdio"
                  />
                </div>
              </div>

              {/* Controle simples de ordem das seções */}
              <div className="space-y-2 pt-1">
                <p className="text-xs font-semibold tracking-wide text-[#D4AF55] uppercase">
                  Ordem das seções no Dashboard da Cliente
                </p>
                <div className="space-y-1.5">
                  {orderedSections.map((secId, index) => (
                    <div
                      key={secId}
                      data-testid={`section-order-row-${secId}`}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#1C1C1C] px-3.5 py-2"
                    >
                      <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-[#F7F7F5]">
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#2A2A2A] font-mono text-[11px] font-bold text-[#D4AF55]">
                          {index + 1}
                        </span>
                        <span className="truncate">{SECTION_LABELS[secId]}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => moveSection(index, -1)}
                          aria-label={`Subir ${SECTION_LABELS[secId]}`}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 bg-[#2A2A2A] text-[#F7F7F5] hover:border-[#D4AF55] hover:text-[#D4AF55] disabled:opacity-35"
                        >
                          <ArrowUp size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={index === orderedSections.length - 1}
                          onClick={() => moveSection(index, 1)}
                          aria-label={`Descer ${SECTION_LABELS[secId]}`}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 bg-[#2A2A2A] text-[#F7F7F5] hover:border-[#D4AF55] hover:text-[#D4AF55] disabled:opacity-35"
                        >
                          <ArrowDown size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* Bloco 2 — Aparência da Vitrine Pública e Mídia */}
            <section
              data-testid="dashboard-config-showcase-block"
              className="rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <Store size={17} aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Aparência da Vitrine Pública e Mídia
                  </h3>
                  <p className="text-[11px] text-[#B8B8B2]">
                    Controle textos da vitrine, aviso opcional, layout de cards, limite de fotos e exibições.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Título da Vitrine
                  </span>
                  <input
                    type="text"
                    maxLength={80}
                    value={draft.showcase.hero_title}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase: { ...prev.showcase, hero_title: e.target.value },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Subtítulo da Vitrine
                  </span>
                  <input
                    type="text"
                    maxLength={140}
                    value={draft.showcase.hero_subtitle}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase: {
                          ...prev.showcase,
                          hero_subtitle: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Texto do botão CTA
                  </span>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.showcase.cta_button_label}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase: {
                          ...prev.showcase,
                          cta_button_label: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Layout dos cards
                    </span>
                    <select
                      data-testid="showcase-layout-select"
                      value={draft.showcase.card_layout}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          showcase: {
                            ...prev.showcase,
                            card_layout: e.target.value as ShowcaseCardLayout,
                          },
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    >
                      <option value="grid">Grade</option>
                      <option value="compact_list">Lista compacta</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-[#B8B8B2]">
                      Limite de fotos
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={draft.media.max_photos_per_service_display}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          media: {
                            ...prev.media,
                            max_photos_per_service_display: Math.max(
                              1,
                              Math.min(10, Number(e.target.value) || 5),
                            ),
                          },
                        }))
                      }
                      className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  </label>
                </div>

                <div className="sm:col-span-2 space-y-2.5">
                  <CleanToggle
                    testId="showcase-announcement-switch"
                    checked={draft.showcase.announcement_enabled}
                    onChange={(next) =>
                      setDraft((prev) => ({
                        ...prev,
                        showcase: {
                          ...prev.showcase,
                          announcement_enabled: next,
                        },
                      }))
                    }
                    label="Exibir faixa de aviso opcional no topo da Vitrine"
                  />
                  {draft.showcase.announcement_enabled && (
                    <input
                      type="text"
                      data-testid="showcase-announcement-input"
                      maxLength={140}
                      placeholder="Ex.: Agenda de final de ano aberta com horários limitados!"
                      value={draft.showcase.announcement_text}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          showcase: {
                            ...prev.showcase,
                            announcement_text: e.target.value,
                          },
                        }))
                      }
                      className="h-10 w-full rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <CleanToggle
                  checked={draft.showcase.show_category_pills}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_category_pills: next },
                    }))
                  }
                  label="Pílulas de categorias"
                />
                <CleanToggle
                  checked={draft.showcase.show_featured_section}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_featured_section: next },
                    }))
                  }
                  label="Seção Destaques do Estúdio"
                />
                <CleanToggle
                  checked={draft.showcase.show_prices}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_prices: next },
                    }))
                  }
                  label="Exibir preços dos serviços"
                />
                <CleanToggle
                  checked={draft.showcase.show_duration}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_duration: next },
                    }))
                  }
                  label="Exibir duração estimada"
                />
                <CleanToggle
                  checked={draft.showcase.show_service_description}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: {
                        ...prev.showcase,
                        show_service_description: next,
                      },
                    }))
                  }
                  label="Exibir descrição dos serviços"
                />
                <CleanToggle
                  checked={draft.showcase.show_media_carousel}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_media_carousel: next },
                    }))
                  }
                  label="Carrossel de fotos nos cards"
                />
                <CleanToggle
                  checked={draft.showcase.show_video_media}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_video_media: next },
                    }))
                  }
                  label="Exibir vídeos nos serviços"
                />
                <CleanToggle
                  checked={draft.showcase.show_public_reviews}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      showcase: { ...prev.showcase, show_public_reviews: next },
                    }))
                  }
                  label="Exibir avaliações públicas aprovadas"
                />
                <CleanToggle
                  checked={draft.media.show_portfolio_gallery}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      media: { ...prev.media, show_portfolio_gallery: next },
                    }))
                  }
                  label="Galeria de Trabalhos no rodapé"
                />
                <CleanToggle
                  checked={draft.media.allow_carousel_autoplay}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      media: { ...prev.media, allow_carousel_autoplay: next },
                    }))
                  }
                  label="Passar fotos automaticamente no carrossel"
                />
                <CleanToggle
                  checked={draft.media.show_media_captions}
                  onChange={(next) =>
                    setDraft((prev) => ({
                      ...prev,
                      media: { ...prev.media, show_media_captions: next },
                    }))
                  }
                  label="Legendas sobre fotos do carrossel"
                />
              </div>
            </section>
          </div>
        </div>
      </div>
    </SmartScreenGate>
  );
}
