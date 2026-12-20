import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Bell,
  BellRing,
  Bot,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Gift,
  HardDrive,
  HelpCircle,
  Hourglass,
  Image,
  Instagram,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogIn,
  MessageCircle,
  Package,
  Receipt,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useHelpCenter } from '../../hooks/useHelpCenter';
import {
  buildWhatsappSupportCopyMessage,
  filterHelpCenterTopics,
  type HelpCenterScope,
  type HelpCenterTopic,
} from '../../utils/helpCenter';
import { toast } from '../../utils/toastBus';
import { HelpCenterSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import { HelpStepIllustration } from './HelpStepIllustration';

const HELP_ICON_MAP: Readonly<Record<string, LucideIcon>> = {
  bell: Bell,
  smartphone: Smartphone,
  'log-in': LogIn,
  'key-round': KeyRound,
  'life-buoy': LifeBuoy,
  'user-plus': UserPlus,
  'calendar-days': CalendarDays,
  hourglass: Hourglass,
  'user-check': UserCheck,
  receipt: Receipt,
  gift: Gift,
  'message-circle': MessageCircle,
  'bell-ring': BellRing,
  'shield-check': ShieldCheck,
  'layout-dashboard': LayoutDashboard,
  'calendar-check': CalendarCheck,
  lock: Lock,
  users: Users,
  'refresh-cw': RefreshCw,
  image: Image,
  award: Award,
  wallet: Wallet,
  package: Package,
  bot: Bot,
  'hard-drive': HardDrive,
  'help-circle': HelpCircle,
};

function getTopicIcon(iconKey: string): LucideIcon {
  return HELP_ICON_MAP[iconKey] ?? HelpCircle;
}

function copyTextFallback(text: string): void {
  if (typeof document === 'undefined') return;
  const temporaryInput = document.createElement('textarea');
  temporaryInput.value = text;
  temporaryInput.setAttribute('readonly', '');
  temporaryInput.style.position = 'fixed';
  temporaryInput.style.opacity = '0';
  document.body.appendChild(temporaryInput);
  temporaryInput.select();
  try {
    document.execCommand('copy');
  } catch {
    // Alguns navegadores bloqueiam a cópia sem interação adicional.
  } finally {
    temporaryInput.remove();
  }
}

export interface HelpCenterViewProps {
  readonly scope: HelpCenterScope;
  readonly embedded?: boolean;
  readonly onCloseModal?: () => void;
}

export function HelpCenterView({
  scope,
  embedded = false,
  onCloseModal,
}: HelpCenterViewProps) {
  const query = useHelpCenter(scope);
  const [searchText, setSearchText] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Todos');
  const [activeTopicSlug, setActiveTopicSlug] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);

  const payload = query.data;
  const topics = payload?.topics ?? [];
  const categories = payload?.categories ?? [];
  const contactLinks = payload?.contact_links;

  const filteredTopics = useMemo(
    () =>
      filterHelpCenterTopics(topics, {
        category: selectedCategory,
        query: searchText,
      }),
    [topics, selectedCategory, searchText],
  );

  const activeTopic: HelpCenterTopic | null = useMemo(() => {
    if (!activeTopicSlug) return null;
    return topics.find((item) => item.slug === activeTopicSlug) ?? null;
  }, [topics, activeTopicSlug]);

  const activeSteps = activeTopic?.steps ?? [];
  const safeStepIndex =
    activeSteps.length > 0
      ? Math.min(Math.max(stepIndex, 0), activeSteps.length - 1)
      : 0;
  const currentStep = activeSteps[safeStepIndex] ?? null;

  useEffect(() => {
    if (!activeTopic) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' && safeStepIndex < activeSteps.length - 1) {
        setStepIndex((prev) => Math.min(prev + 1, activeSteps.length - 1));
      } else if (event.key === 'ArrowLeft' && safeStepIndex > 0) {
        setStepIndex((prev) => Math.max(prev - 1, 0));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTopic, safeStepIndex, activeSteps.length]);

  const openTopic = (topic: HelpCenterTopic) => {
    setActiveTopicSlug(topic.slug);
    setStepIndex(0);
  };

  const closeTopic = () => {
    setActiveTopicSlug(null);
    setStepIndex(0);
  };

  const handleFinishGuide = () => {
    toast.success('Guia concluído.');
    closeTopic();
  };

  const handleWhatsappSupportClick = (topicTitle?: string | null) => {
    const textToCopy = buildWhatsappSupportCopyMessage(scope, topicTitle);
    // O aviso é síncrono para aparecer antes de o link oficial abrir em outra aba.
    toast.info('Abrindo o WhatsApp. A mensagem de dúvida está sendo copiada.');
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      void navigator.clipboard.writeText(textToCopy).catch(() => {
        copyTextFallback(textToCopy);
      });
    } else {
      copyTextFallback(textToCopy);
    }
  };

  const showStudioFooter =
    (scope === 'login' || scope === 'client') && Boolean(contactLinks);

  const renderStudioContactFooter = (topicTitle?: string | null) => (
    <footer
      data-testid="help-studio-contact-footer"
      className="flex flex-col items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#232323] p-3.5 sm:flex-row sm:items-center sm:px-4"
    >
      <p className="text-xs font-medium text-[#D6D6D0]">
        Ainda precisa falar com o estúdio?
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={contactLinks?.whatsapp_official_link}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="help-whatsapp-official-link"
          onClick={() => handleWhatsappSupportClick(topicTitle)}
          className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-[#D4AF55] px-3.5 text-xs font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90"
        >
          <MessageCircle size={14} aria-hidden="true" />
          <span>WhatsApp Oficial</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
        <a
          href={contactLinks?.instagram_official_url}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="help-instagram-official-link"
          className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#D4AF55]/50 bg-[#1C1C1C] px-3.5 text-xs font-semibold text-[#D4AF55] transition-colors hover:bg-[#D4AF55]/10"
        >
          <Instagram size={14} aria-hidden="true" />
          <span>Instagram</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>
    </footer>
  );

  return (
    <SmartScreenGate
      isInitialLoading={query.isInitialLoading}
      skeleton={<HelpCenterSkeleton />}
      error={query.error}
      showErrorFallback={!query.hasLoadedOnce && Boolean(query.error)}
      onRetry={() => {
        void query.refetch({ force: true });
      }}
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden"
    >
      <div
        data-testid={`help-center-view-${scope}`}
        className={`flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden ${
          embedded ? 'bg-[#1C1C1C]' : 'rounded-xl border border-mq-border bg-[#1C1C1C]'
        }`}
      >
        {activeTopic && currentStep ? (
          /* ===================== PASSO A PASSO ILUSTRADO ===================== */
          <div
            data-testid="help-center-step-viewer"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {/* Cabeçalho fixo do guia */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#222222] px-3 py-2.5 sm:px-5 sm:py-3">
              <button
                type="button"
                data-testid="help-back-to-topics-btn"
                onClick={closeTopic}
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-[#1C1C1C] px-2.5 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] sm:min-h-[40px] sm:px-3"
              >
                <ArrowLeft size={15} aria-hidden="true" />
                <span className="hidden sm:inline">Voltar para tópicos</span>
                <span className="sm:hidden">Tópicos</span>
              </button>

              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className="truncate rounded-md border border-[#D4AF55]/35 bg-[#D4AF55]/10 px-2 py-0.5 text-[11px] font-semibold text-[#D4AF55]">
                  {activeTopic.category}
                </span>
                <span
                  data-testid="help-step-counter"
                  className="shrink-0 font-mono text-xs font-semibold text-[#F7F7F5] tabular-nums whitespace-nowrap"
                >
                  Passo {safeStepIndex + 1} de {activeSteps.length}
                </span>
              </div>
            </div>

            {/* Corpo rolável isolado do passo atual */}
            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden px-3.5 py-3.5 sm:px-5 sm:py-4">
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold leading-snug text-[#F7F7F5] sm:text-lg">
                    {activeTopic.title}
                  </h2>
                </div>

                {/* Barra de progresso clicável entre passos */}
                <div
                  role="tablist"
                  aria-label="Passos deste guia"
                  className="grid gap-2"
                  style={{
                    gridTemplateColumns: `repeat(${activeSteps.length}, minmax(0, 1fr))`,
                  }}
                >
                  {activeSteps.map((step, idx) => {
                    const isCurrent = idx === safeStepIndex;
                    const isDone = idx < safeStepIndex;
                    return (
                      <button
                        key={step.step_number}
                        type="button"
                        role="tab"
                        aria-selected={isCurrent}
                        aria-label={`Ir para passo ${idx + 1}: ${step.title}`}
                        data-testid={`help-step-tab-${idx + 1}`}
                        onClick={() => setStepIndex(idx)}
                        className="group flex flex-col gap-1.5 text-left focus-visible:outline-none"
                      >
                        <span
                          className={`block h-1.5 w-full rounded-full transition-colors ${
                            isCurrent
                              ? 'bg-[#D4AF55]'
                              : isDone
                                ? 'bg-[#D4AF55]/55'
                                : 'bg-white/15 group-hover:bg-white/30'
                          }`}
                        />
                        <span
                          className={`truncate text-[11px] font-medium ${
                            isCurrent
                              ? 'text-[#D4AF55]'
                              : 'text-[#A8A298] group-hover:text-[#F7F7F5]'
                          }`}
                        >
                          {idx + 1}. {step.title}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Ilustração SVG nítida em destaque */}
                <HelpStepIllustration
                  visualKey={currentStep.visual_key}
                  fallbackKey={activeTopic.illustration_key}
                  title={currentStep.title}
                  className="mx-auto w-full max-w-[440px] shadow-lg"
                />

                {/* Card de instrução do passo atual */}
                <article className="rounded-xl border border-[#D4AF55]/25 bg-[#2A2A2A] p-3.5 sm:p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#D4AF55] font-mono text-xs font-bold text-[#1C1C1C] tabular-nums sm:h-8 sm:w-8 sm:text-sm">
                      {safeStepIndex + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold text-[#F7F7F5] sm:text-base">
                        {currentStep.title}
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-[#E2E2DC] sm:text-sm">
                        {currentStep.description}
                      </p>
                    </div>
                  </div>
                </article>
                {showStudioFooter && renderStudioContactFooter(activeTopic.title)}
              </div>
            </div>

            {/* Rodapé de navegação do passo a passo */}
            <div className="flex shrink-0 flex-col gap-2.5 border-t border-white/10 bg-[#222222] px-3.5 py-3 sm:px-5">
              <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-2.5">
                <button
                  type="button"
                  data-testid="help-step-prev-btn"
                  disabled={safeStepIndex === 0}
                  onClick={() => setStepIndex((prev) => Math.max(prev - 1, 0))}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#1C1C1C] px-4 text-xs font-semibold text-[#F7F7F5] transition-colors hover:border-[#D4AF55]/60 hover:text-[#D4AF55] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>Anterior</span>
                </button>

                {safeStepIndex < activeSteps.length - 1 ? (
                  <button
                    type="button"
                    data-testid="help-step-next-btn"
                    onClick={() =>
                      setStepIndex((prev) =>
                        Math.min(prev + 1, activeSteps.length - 1),
                      )
                    }
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#D4AF55] px-5 text-xs font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90"
                  >
                    <span>Próximo</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="help-step-finish-btn"
                    onClick={handleFinishGuide}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#D4AF55] px-5 text-xs font-semibold text-[#1C1C1C] transition-opacity hover:opacity-90"
                  >
                    <CheckCircle2 size={15} aria-hidden="true" />
                    <span>Concluir guia</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* ===================== CATÁLOGO DE TÓPICOS ===================== */
          <>
            {/* Barra de busca e filtros de categoria */}
            <div className="flex shrink-0 flex-col gap-3 border-b border-white/10 bg-[#222222] px-3.5 py-3.5 sm:px-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <HelpCircle
                    size={18}
                    className="shrink-0 text-[#D4AF55]"
                    aria-hidden="true"
                  />
                  <h2 className="truncate font-display text-base font-semibold text-[#F7F7F5] sm:text-lg">
                    Central de Ajuda
                  </h2>
                  <span
                    data-testid="help-topics-count"
                    className="shrink-0 rounded-md border border-[#D4AF55]/30 bg-[#1C1C1C] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#D4AF55] tabular-nums"
                  >
                    {filteredTopics.length}
                  </span>
                </div>

                {onCloseModal && (
                  <button
                    type="button"
                    onClick={onCloseModal}
                    aria-label="Fechar Central de Ajuda"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-[#1C1C1C] text-[#F7F7F5] transition-colors hover:border-[#D4AF55] hover:text-[#D4AF55]"
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Campo de busca instantânea */}
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#A8A298]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  data-testid="help-search-input"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="Buscar dúvida, botão ou recurso..."
                  aria-label="Buscar na Central de Ajuda"
                  className="h-11 w-full rounded-xl border border-white/15 bg-[#1C1C1C] pl-9 pr-9 text-sm text-[#F7F7F5] placeholder:text-[#A8A298]/70 focus:border-[#D4AF55] focus:outline-none"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    aria-label="Limpar busca"
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[#A8A298] hover:text-[#F7F7F5]"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Filtro de categorias */}
              {categories.length > 1 && (
                <div
                  role="tablist"
                  aria-label="Categorias da Central de Ajuda"
                  className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]"
                >
                  {['Todos', ...categories].map((category) => {
                    const active = selectedCategory === category;
                    return (
                      <button
                        key={category}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSelectedCategory(category)}
                        className={`inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'border-[#D4AF55] bg-[#D4AF55] text-[#1C1C1C]'
                            : 'border-white/12 bg-[#1C1C1C] text-[#B8B8B2] hover:border-[#D4AF55]/50 hover:text-[#F7F7F5]'
                        }`}
                      >
                        {category}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Grade rolável de tópicos */}
            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-3.5 sm:p-5">
              {filteredTopics.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-white/10 bg-[#242424] px-6 py-10 text-center">
                  <HelpCircle
                    size={28}
                    className="text-[#D4AF55]/80"
                    aria-hidden="true"
                  />
                  <p className="mt-3 text-sm font-semibold text-[#F7F7F5]">
                    Nenhum guia encontrado para esta busca.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText('');
                      setSelectedCategory('Todos');
                    }}
                    className="mt-3 inline-flex min-h-[40px] items-center justify-center rounded-lg border border-[#D4AF55]/50 bg-[#1C1C1C] px-4 text-xs font-semibold text-[#D4AF55] hover:bg-[#D4AF55]/10"
                  >
                    Mostrar todos os guias
                  </button>
                </div>
              ) : (
                <div
                  data-testid="help-topics-grid"
                  className="grid grid-cols-1 content-start gap-3 sm:grid-cols-2 xl:grid-cols-3"
                >
                  {filteredTopics.map((topic) => {
                    const Icon = getTopicIcon(topic.icon_key);
                    return (
                      <button
                        key={topic.slug}
                        type="button"
                        data-testid={`help-topic-card-${topic.slug}`}
                        onClick={() => openTopic(topic)}
                        className="group flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-[#2A2A2A] p-4 text-left transition-colors hover:border-[#D4AF55]/70 hover:bg-[#2F2F2F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF55]"
                      >
                        <div className="flex items-start gap-3">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#D4AF55]/35 bg-[#1C1C1C] text-[#D4AF55] transition-colors group-hover:bg-[#D4AF55] group-hover:text-[#1C1C1C]">
                            <Icon size={18} aria-hidden="true" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="block text-[11px] font-semibold tracking-wide text-[#D4AF55]">
                              {topic.category}
                            </span>
                            <h3 className="mt-0.5 text-sm font-semibold leading-snug text-[#F7F7F5]">
                              {topic.title}
                            </h3>
                          </div>
                        </div>

                        <p className="line-clamp-2 text-xs leading-relaxed text-[#C2C2BA]">
                          {topic.summary}
                        </p>

                        <div className="flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
                          <span className="font-mono text-[11px] text-[#A8A298] tabular-nums">
                            {topic.steps.length}{' '}
                            {topic.steps.length === 1 ? 'passo' : 'passos'}
                          </span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[#D4AF55]">
                            <span>Abrir guia</span>
                            <ChevronRight
                              size={14}
                              className="transition-transform group-hover:translate-x-0.5"
                              aria-hidden="true"
                            />
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Rodapé discreto com canais oficiais do estúdio (Login e Cliente) */}
              {showStudioFooter && contactLinks && renderStudioContactFooter()}
            </div>
          </>
        )}
      </div>
    </SmartScreenGate>
  );
}
