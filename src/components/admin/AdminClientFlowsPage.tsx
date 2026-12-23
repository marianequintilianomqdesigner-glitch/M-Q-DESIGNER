import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CalendarClock,
  HeartHandshake,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useSmartQuery } from '../../hooks/useSmartQuery';
import { fetchPublicCatalog } from '../../services/catalogService';
import { updateAdminClientExperienceConfig } from '../../services/clientExperienceService';
import { fetchAdminClientsWithVisitsFast } from '../../services/financeService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  DEFAULT_RETENTION_BOOKING_CONFIG,
  DEFAULT_SHOWCASE_DASHBOARD_CONFIG,
  type RetentionAndBookingConfig,
  type ShowcaseAndDashboardConfig,
} from '../../utils/clientExperienceConfig';
import { resolvePortalVisitPresentation } from '../../utils/clientVisits';
import { toast } from '../../utils/toastBus';
import { CardsGridSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';

interface AdminClientFlowsPageProps {
  readonly onBack: () => void;
}

function FlowSwitch({
  checked,
  onChange,
  label,
  description,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: string;
  readonly description?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-xl border border-white/10 bg-[#1C1C1C] px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-[#F7F7F5] sm:text-sm">{label}</p>
        {description && (
          <p className="mt-0.5 text-[11px] leading-relaxed text-[#B8B8B2]">
            {description}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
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

export function AdminClientFlowsPage({ onBack }: AdminClientFlowsPageProps) {
  const { config, isInitialLoading, error, refetch, setConfig } =
    useClientExperienceConfig();

  const { data: publicCatalog } = useSmartQuery(
    'public:catalog',
    () => fetchPublicCatalog(),
    {
      scope: 'public',
      realtimeTables: ['services'],
    },
  );

  const [flowsDraft, setFlowsDraft] = useState<RetentionAndBookingConfig>(
    () => config.retention_and_booking_config ?? DEFAULT_RETENTION_BOOKING_CONFIG,
  );
  const [showcaseDraft, setShowcaseDraft] = useState<ShowcaseAndDashboardConfig>(
    () =>
      config.showcase_and_dashboard_config ?? DEFAULT_SHOWCASE_DASHBOARD_CONFIG,
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFlowsDraft(config.retention_and_booking_config);
  }, [config.retention_and_booking_config]);

  useEffect(() => {
    setShowcaseDraft(config.showcase_and_dashboard_config);
  }, [config.showcase_and_dashboard_config]);

  const { data: visitClients } = useSmartQuery(
    'admin:client-visits-fast',
    () => fetchAdminClientsWithVisitsFast(),
    {
      scope: 'user',
      realtimeTables: ['profiles'],
    },
  );

  const visitBreakdown = useMemo(() => {
    const rows = visitClients ?? [];
    let active = 0;
    let attention = 0;
    let inactive = 0;
    let neverAccessed = 0;
    for (const row of rows) {
      const pres = resolvePortalVisitPresentation({
        lastPortalVisitAt: row.lastPortalVisitAt,
        portalVisitsCount: row.portalVisitsCount,
        daysSinceLastVisit: row.daysSinceLastVisit,
        inactivityStatus: row.inactivityStatus,
      });
      if (pres.status === 'active') active += 1;
      else if (pres.status === 'attention') attention += 1;
      else if (pres.status === 'inactive') inactive += 1;
      else neverAccessed += 1;
    }
    return { total: rows.length, active, attention, inactive, neverAccessed };
  }, [visitClients]);

  const featuredServices = useMemo(
    () => (publicCatalog?.services ?? []).filter((s) => s.isPublished && s.isFeatured),
    [publicCatalog?.services],
  );

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const updatedFlows = await updateAdminClientExperienceConfig(
        'retention_and_booking_config',
        flowsDraft,
      );
      const updatedAll = await updateAdminClientExperienceConfig(
        'showcase_and_dashboard_config',
        {
          ...updatedFlows.showcase_and_dashboard_config,
          showcase: {
            ...updatedFlows.showcase_and_dashboard_config.showcase,
            show_featured_section: showcaseDraft.showcase.show_featured_section,
            cta_button_label: showcaseDraft.showcase.cta_button_label,
          },
          client_dashboard: {
            ...updatedFlows.showcase_and_dashboard_config.client_dashboard,
            show_quick_shortcuts:
              showcaseDraft.client_dashboard.show_quick_shortcuts,
          },
        },
      );
      setConfig(updatedAll);
      invalidateSmartCache([
        'public:client-experience-config',
        'public:catalog',
        'admin:crm',
        'finance:crm',
        'client:dashboard',
      ]);
      toast.success('Fluxo de Clientes salvo e sincronizado com a Vitrine.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o Fluxo de Clientes.',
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
        data-testid="admin-client-flows-page"
        className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#1C1C1C] text-[#F7F7F5]"
      >
        {/* Cabeçalho com botão Voltar para Clientes */}
        <header className="flex shrink-0 flex-col gap-2.5 border-b border-white/10 bg-[#2A2A2A]/70 px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between lg:px-6">
          <div className="flex w-full min-w-0 items-center gap-2.5 sm:gap-3 lg:w-auto">
            <button
              type="button"
              data-testid="client-flows-back-btn"
              onClick={onBack}
              aria-label="Voltar para Clientes"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] px-2.5 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:h-10 sm:px-3"
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span className="hidden sm:inline">Voltar para Clientes</span>
              <span className="sm:hidden">Voltar</span>
            </button>
            <div className="min-w-0">
              <h1 className="truncate font-display text-lg font-semibold text-[#F7F7F5] sm:text-xl">
                Fluxo de Clientes
              </h1>
            </div>
          </div>

          <div className="flex w-full shrink-0 flex-nowrap items-center gap-2 lg:w-auto">
            <button
              type="button"
              onClick={() => {
                void refetch({ force: true });
              }}
              aria-label="Atualizar configurações do fluxo de clientes"
              className="order-last inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#1C1C1C] text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] lg:order-first lg:w-auto lg:px-3"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span className="hidden lg:inline">Atualizar</span>
            </button>
            <button
              type="button"
              data-testid="client-flows-save-btn"
              disabled={saving}
              onClick={() => {
                void handleSave();
              }}
              className="inline-flex h-10 flex-1 min-w-0 items-center justify-center gap-2 rounded-xl bg-[#D4AF55] px-4 text-xs font-bold text-[#1C1C1C] transition-opacity hover:opacity-90 disabled:opacity-60 whitespace-nowrap lg:flex-none lg:w-auto"
            >
              {saving ? (
                <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Save size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{saving ? 'Salvando...' : 'Salvar Fluxo'}</span>
            </button>
          </div>
        </header>

        {/* 4 Cards organizados em grade 2 colunas no Desktop / empilhados no Mobile */}
        <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5">
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Card 1 — Fila por Perda de Prazo */}
            <section
              data-testid="flow-card-missed-deadline"
              className="flex flex-col gap-3.5 rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <CalendarClock size={17} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Fila por Perda de Prazo
                  </h2>
                </div>
              </div>

              <FlowSwitch
                checked={flowsDraft.missed_deadline_queue.enabled}
                onChange={(next) =>
                  setFlowsDraft((prev) => ({
                    ...prev,
                    missed_deadline_queue: {
                      ...prev.missed_deadline_queue,
                      enabled: next,
                    },
                  }))
                }
                label="Ativar fluxo de Fila por Perda de Prazo"
                description="Mostra o card de orientação e registra a cliente na fila de reagendamento."
              />

              <FlowSwitch
                checked={
                  flowsDraft.missed_deadline_queue.allow_self_rebook_in_queue
                }
                onChange={(next) =>
                  setFlowsDraft((prev) => ({
                    ...prev,
                    missed_deadline_queue: {
                      ...prev.missed_deadline_queue,
                      allow_self_rebook_in_queue: next,
                    },
                  }))
                }
                label="Permitir auto-reagendamento pela fila"
                description="A cliente escolhe o novo horário disponível direto no aplicativo."
              />

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Título exibido para a cliente
                </span>
                <input
                  type="text"
                  maxLength={90}
                  value={flowsDraft.missed_deadline_queue.banner_title}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      missed_deadline_queue: {
                        ...prev.missed_deadline_queue,
                        banner_title: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Texto orientativo no portal
                </span>
                <textarea
                  rows={2}
                  maxLength={240}
                  value={flowsDraft.missed_deadline_queue.banner_message}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      missed_deadline_queue: {
                        ...prev.missed_deadline_queue,
                        banner_message: e.target.value,
                      },
                    }))
                  }
                  className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Texto do botão
                  </span>
                  <input
                    type="text"
                    maxLength={50}
                    value={flowsDraft.missed_deadline_queue.button_label}
                    onChange={(e) =>
                      setFlowsDraft((prev) => ({
                        ...prev,
                        missed_deadline_queue: {
                          ...prev.missed_deadline_queue,
                          button_label: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Mensagem do Robô Gmail e Push PWA
                  </span>
                  <input
                    type="text"
                    maxLength={200}
                    value={flowsDraft.missed_deadline_queue.custom_bot_message}
                    onChange={(e) =>
                      setFlowsDraft((prev) => ({
                        ...prev,
                        missed_deadline_queue: {
                          ...prev.missed_deadline_queue,
                          custom_bot_message: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>
              </div>
            </section>

            {/* Card 2 — Agendamento Manual de Cliente Cadastrado */}
            <section
              data-testid="flow-card-manual-booking"
              className="flex flex-col gap-3.5 rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <UserCheck size={17} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Agendamento Manual de Cliente Cadastrado
                  </h2>
                </div>
              </div>

              <FlowSwitch
                checked={
                  flowsDraft.manual_booking_display.show_origin_badge_to_client
                }
                onChange={(next) =>
                  setFlowsDraft((prev) => ({
                    ...prev,
                    manual_booking_display: {
                      ...prev.manual_booking_display,
                      show_origin_badge_to_client: next,
                    },
                  }))
                }
                label="Exibir selo de agendamento feito pelo estúdio"
                description="Identifica no card da cliente quando o horário foi reservado pela administração."
              />

              <FlowSwitch
                checked={
                  flowsDraft.manual_booking_display.show_late_tolerance_notice
                }
                onChange={(next) =>
                  setFlowsDraft((prev) => ({
                    ...prev,
                    manual_booking_display: {
                      ...prev.manual_booking_display,
                      show_late_tolerance_notice: next,
                    },
                  }))
                }
                label="Exibir aviso de tolerância de atraso"
                description="Reforça a política de pontualidade nos agendamentos manuais."
              />

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Texto do selo
                </span>
                <input
                  type="text"
                  maxLength={50}
                  value={flowsDraft.manual_booking_display.badge_label}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      manual_booking_display: {
                        ...prev.manual_booking_display,
                        badge_label: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Texto exibido no card da cliente
                </span>
                <textarea
                  rows={2}
                  maxLength={220}
                  value={flowsDraft.manual_booking_display.custom_notice_text}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      manual_booking_display: {
                        ...prev.manual_booking_display,
                        custom_notice_text: e.target.value,
                      },
                    }))
                  }
                  className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Introdução do Robô Gmail e Push PWA
                </span>
                <input
                  type="text"
                  maxLength={200}
                  value={flowsDraft.manual_booking_display.custom_bot_intro}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      manual_booking_display: {
                        ...prev.manual_booking_display,
                        custom_bot_intro: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>
            </section>

            {/* Card 3 — Reativação de Clientes Inativas */}
            <section
              data-testid="flow-card-reactivation"
              className="flex flex-col gap-3.5 rounded-2xl border border-white/10 bg-[#2A2A2A] p-4 sm:p-5"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <HeartHandshake size={17} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Reativação de Clientes Inativas
                  </h2>
                </div>
              </div>

              <div
                data-testid="flows-portal-visits-summary"
                className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-[#1C1C1C] p-3 sm:grid-cols-4"
              >
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-2">
                  <p className="text-[10px] font-medium text-emerald-200/80">
                    Ativos no portal
                  </p>
                  <p className="mt-0.5 font-mono text-base font-bold text-emerald-300 tabular-nums">
                    {visitBreakdown.active}
                  </p>
                </div>
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-2">
                  <p className="text-[10px] font-medium text-amber-200/80">
                    Ausentes (16–30d)
                  </p>
                  <p className="mt-0.5 font-mono text-base font-bold text-amber-300 tabular-nums">
                    {visitBreakdown.attention}
                  </p>
                </div>
                <div className="rounded-lg border border-red-400/30 bg-red-950/30 px-2.5 py-2">
                  <p className="text-[10px] font-medium text-red-200/80">
                    Inativos (&gt;30d)
                  </p>
                  <p className="mt-0.5 font-mono text-base font-bold text-red-300 tabular-nums">
                    {visitBreakdown.inactive}
                  </p>
                </div>
                <div className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-2">
                  <p className="text-[10px] font-medium text-[#B8B8B2]">
                    Nunca acessaram
                  </p>
                  <p className="mt-0.5 font-mono text-base font-bold text-[#F7F7F5] tabular-nums">
                    {visitBreakdown.neverAccessed}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Dias para considerar inativa
                  </span>
                  <input
                    type="number"
                    min={7}
                    max={365}
                    data-testid="reactivation-days-input"
                    value={flowsDraft.reactivation.inactivity_days_threshold}
                    onChange={(e) =>
                      setFlowsDraft((prev) => ({
                        ...prev,
                        reactivation: {
                          ...prev.reactivation,
                          inactivity_days_threshold: Math.max(
                            7,
                            Math.min(365, Number(e.target.value) || 30),
                          ),
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 font-mono text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[#B8B8B2]">
                    Botão do banner de retorno
                  </span>
                  <input
                    type="text"
                    maxLength={50}
                    value={flowsDraft.reactivation.cta_button_label}
                    onChange={(e) =>
                      setFlowsDraft((prev) => ({
                        ...prev,
                        reactivation: {
                          ...prev.reactivation,
                          cta_button_label: e.target.value,
                        },
                      }))
                    }
                    className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                  />
                </label>
              </div>

              <FlowSwitch
                checked={
                  flowsDraft.reactivation.show_welcome_back_banner_to_client
                }
                onChange={(next) =>
                  setFlowsDraft((prev) => ({
                    ...prev,
                    reactivation: {
                      ...prev.reactivation,
                      show_welcome_back_banner_to_client: next,
                    },
                  }))
                }
                label="Exibir banner de retorno no app da cliente"
                description="Mostra um convite gentil no Dashboard da cliente quando ela passar do prazo de inatividade."
              />

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Assunto padrão do Robô (Gmail e Push)
                </span>
                <input
                  type="text"
                  maxLength={100}
                  value={flowsDraft.reactivation.default_bot_subject}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      reactivation: {
                        ...prev.reactivation,
                        default_bot_subject: e.target.value,
                      },
                    }))
                  }
                  className="h-10 rounded-xl border border-white/15 bg-[#1C1C1C] px-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Mensagem padrão de reativação (use {'{nome_cliente}'})
                </span>
                <textarea
                  rows={2}
                  maxLength={260}
                  value={flowsDraft.reactivation.default_bot_message}
                  onChange={(e) =>
                    setFlowsDraft((prev) => ({
                      ...prev,
                      reactivation: {
                        ...prev.reactivation,
                        default_bot_message: e.target.value,
                      },
                    }))
                  }
                  className="rounded-xl border border-white/15 bg-[#1C1C1C] p-3 text-sm text-[#F7F7F5] focus:border-[#D4AF55] focus:outline-none"
                />
              </label>
            </section>

            {/* Card 4 — Integração com Vitrine e Destaques */}
            <section
              data-testid="flow-card-showcase-integration"
              className="flex flex-col gap-3.5 rounded-2xl border border-[#D4AF55]/35 bg-[#2A2A2A] p-4 sm:p-5"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#D4AF55]/45 bg-[#1C1C1C] text-[#D4AF55]">
                  <Sparkles size={17} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="font-display text-base font-semibold text-[#F7F7F5]">
                    Integração com Vitrine e Destaques
                  </h2>
                </div>
              </div>

              <FlowSwitch
                checked={showcaseDraft.showcase.show_featured_section}
                onChange={(next) =>
                  setShowcaseDraft((prev) => ({
                    ...prev,
                    showcase: { ...prev.showcase, show_featured_section: next },
                  }))
                }
                label="Exibir seção Destaques do Estúdio na Vitrine"
                description="Mostra exclusivamente os serviços marcados manualmente como Destaque no catálogo."
              />

              <FlowSwitch
                checked={showcaseDraft.client_dashboard.show_quick_shortcuts}
                onChange={(next) =>
                  setShowcaseDraft((prev) => ({
                    ...prev,
                    client_dashboard: {
                      ...prev.client_dashboard,
                      show_quick_shortcuts: next,
                    },
                  }))
                }
                label="Ativar atalhos rápidos de retorno no Dashboard"
                description="Facilita reagendar manutenção ou escolher um serviço em destaque em 1 toque."
              />

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-[#B8B8B2]">
                  Texto do botão principal de agendamento na Vitrine
                </span>
                <input
                  type="text"
                  maxLength={40}
                  value={showcaseDraft.showcase.cta_button_label}
                  onChange={(e) =>
                    setShowcaseDraft((prev) => ({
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

              <div className="rounded-xl border border-white/10 bg-[#1C1C1C] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#D4AF55]">
                    Serviços atualmente em Destaque
                  </span>
                  <span className="font-mono text-xs font-bold text-[#F7F7F5] tabular-nums">
                    {featuredServices.length}
                  </span>
                </div>
                {featuredServices.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-[#B8B8B2]">
                    Nenhum serviço está marcado como Destaque no momento. Ative o selo Destaque em Vitrine e Serviços para exibi-lo aqui e na vitrine pública.
                  </p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {featuredServices.map((svc) => (
                      <span
                        key={svc.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#D4AF55]/40 bg-[#D4AF55]/10 px-2.5 py-1 text-[11px] font-medium text-[#D4AF55]"
                      >
                        <Sparkles size={11} aria-hidden="true" />
                        <span>{svc.name}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </SmartScreenGate>
  );
}
