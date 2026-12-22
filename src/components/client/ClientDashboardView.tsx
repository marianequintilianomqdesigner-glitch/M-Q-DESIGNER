import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CalendarCheck,
  CalendarPlus,
  Check,
  Copy,
  CreditCard,
  HeartHandshake,
  Mail,
  Sparkles,
  Tag,
  Timer,
} from 'lucide-react';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useServerClock } from '../../hooks/useServerClock';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import { DashboardSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import {
  fetchClientAppointments,
  peekCachedClientAppointments,
} from '../../services/appointmentsService';
import {
  fetchMyLoyaltySummaryRpc,
  type ClientLoyaltyRpcSummary,
} from '../../services/clientExperienceService';
import { LOYALTY_CONFIG_UPDATED_EVENT } from '../../services/loyaltyAdminService';
import { fetchClientLoyaltyAndReviews } from '../../services/loyaltyPrivacyService';
import { emitNotificationsSync } from '../../services/notificationsService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import type { AppNavId } from '../../types/layout';
import {
  SERVICE_PERIOD_LABELS,
  type CatalogServiceItem,
} from '../../utils/catalog';
import {
  formatWelcomeTitleTemplate,
  isClientInactiveByThreshold,
  isLoyaltyVisibleOnClientDashboard,
  type ClientDashboardSectionId,
} from '../../utils/clientExperienceConfig';
import { formatCountdownParts } from '../../utils/crmFinance';
import type { PublicClientPromotion } from '../../utils/loyaltyCampaigns';
import {
  findNextPendingReviewAppointment,
  type ClientReviewRecord,
  type LoyaltyProgressSummary,
} from '../../utils/loyaltyPrivacy';
import {
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  type AppointmentRecord,
} from '../../utils/scheduling';
import { LoyaltyStampCard } from './LoyaltyStampCard';
import { PostAppointmentReviewModal } from './PostAppointmentReviewModal';
import { ShowcaseServicesConveyor } from './ShowcaseServicesConveyor';

interface ClientDashboardViewProps {
  readonly clientName: string;
  readonly openClientPendenciesCount?: number;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onBookService: (service: CatalogServiceItem) => void;
}

export function ClientDashboardView({
  clientName,
  openClientPendenciesCount = 0,
  onNavigateSlot,
  onBookService,
}: ClientDashboardViewProps) {
  const serverClock = useServerClock();
  const { config: experienceConfig } = useClientExperienceConfig();
  const clientDashCfg =
    experienceConfig.showcase_and_dashboard_config.client_dashboard;
  const reactivationCfg =
    experienceConfig.retention_and_booking_config.reactivation;
  const loyaltyExpCfg = experienceConfig.loyalty_config;

  const cachedApts = peekCachedClientAppointments();

  const [appointments, setAppointments] = useState<AppointmentRecord[]>(
    () => cachedApts?.appointments ?? [],
  );
  const [loyaltyAuthorized, setLoyaltyAuthorized] = useState<boolean>(false);
  const [loyaltyProgramTitle, setLoyaltyProgramTitle] = useState<string | null>(
    null,
  );
  const [loyaltyProgress, setLoyaltyProgress] =
    useState<LoyaltyProgressSummary | null>(null);
  const [rpcLoyalty, setRpcLoyalty] = useState<ClientLoyaltyRpcSummary | null>(
    null,
  );
  const [promotions, setPromotions] = useState<readonly PublicClientPromotion[]>(
    [],
  );
  const [copiedPromoCode, setCopiedPromoCode] = useState<string | null>(null);
  const [reviews, setReviews] = useState<ClientReviewRecord[]>([]);
  const [reviewTarget, setReviewTarget] = useState<{
    readonly id: string;
    readonly serviceName: string;
    readonly scheduledDate: string;
  } | null>(null);
  const [dismissedReviewIds, setDismissedReviewIds] = useState<Set<string>>(
    () => new Set(),
  );
  const autoPromptedRef = useRef(false);

  const [loading, setLoading] = useState<boolean>(!cachedApts);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      try {
        const [aptRes, rpcSummary] = await Promise.all([
          fetchClientAppointments(),
          fetchMyLoyaltySummaryRpc().catch(() => null),
        ]);
        const loyaltyRes = await fetchClientLoyaltyAndReviews(
          aptRes.appointments,
        );
        if (!active) return;
        setAppointments(aptRes.appointments);
        setLoyaltyAuthorized(loyaltyRes.loyaltyAuthorized);
        setLoyaltyProgramTitle(loyaltyRes.programTitle);
        setLoyaltyProgress(loyaltyRes.progress);
        setRpcLoyalty(rpcSummary);
        setPromotions(loyaltyRes.promotions);
        setReviews(loyaltyRes.reviews);

        // Dispara automaticamente o modal pós-atendimento somente se habilitado pelo Admin
        if (
          !autoPromptedRef.current &&
          clientDashCfg.show_pending_reviews_prompt
        ) {
          const pendingReview = findNextPendingReviewAppointment(
            aptRes.appointments,
            loyaltyRes.reviews,
            dismissedReviewIds,
          );
          if (pendingReview) {
            autoPromptedRef.current = true;
            setReviewTarget({
              id: pendingReview.id,
              serviceName: pendingReview.serviceName,
              scheduledDate: pendingReview.scheduledDate,
            });
          }
        }
      } catch {
        // mantém estado atual seguro
      } finally {
        if (active) setLoading(false);
      }
    };
    if (!cachedApts || !isCachedValueFresh('appointments:client')) {
      void loadAll();
    }

    const onConfigUpdated = () => {
      void loadAll();
    };
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('client:dashboard') ||
            k.startsWith('client:loyalty') ||
            k.startsWith('appointments:client') ||
            k.startsWith('public:client-experience'),
        )
      ) {
        void loadAll();
      }
    };
    window.addEventListener(LOYALTY_CONFIG_UPDATED_EVENT, onConfigUpdated);
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      active = false;
      window.removeEventListener(LOYALTY_CONFIG_UPDATED_EVENT, onConfigUpdated);
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientDashCfg.show_pending_reviews_prompt]);

  // Atualiza contagem regressiva a cada 30 segundos
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const todayIso = useMemo(() => getLocalIsoDate(new Date(nowMs)), [nowMs]);

  const nextAppointment = useMemo(() => {
    const upcoming = appointments
      .filter(
        (a) =>
          (a.status === 'confirmed' || a.status === 'pending') &&
          a.scheduledDate >= todayIso,
      )
      .sort((a, b) => {
        const dateCmp = a.scheduledDate.localeCompare(b.scheduledDate);
        if (dateCmp !== 0) return dateCmp;
        return a.startTime.localeCompare(b.startTime);
      });
    return upcoming[0] ?? null;
  }, [appointments, todayIso]);

  const lastCompletedDate = useMemo(() => {
    const completed = appointments
      .filter((a) => a.status === 'completed')
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate));
    return completed[0]?.scheduledDate ?? null;
  }, [appointments]);

  const isClientInactiveForWelcomeBack = useMemo(() => {
    if (!reactivationCfg.show_welcome_back_banner_to_client) return false;
    if (nextAppointment) return false;
    if (!lastCompletedDate) return false;
    return isClientInactiveByThreshold(
      lastCompletedDate,
      reactivationCfg.inactivity_days_threshold,
      nowMs,
    );
  }, [
    lastCompletedDate,
    nextAppointment,
    nowMs,
    reactivationCfg.inactivity_days_threshold,
    reactivationCfg.show_welcome_back_banner_to_client,
  ]);

  const countdown = useMemo(() => {
    if (!nextAppointment) return null;
    return formatCountdownParts(
      nextAppointment.scheduledDate,
      nextAppointment.startTime,
      nowMs,
    );
  }, [nextAppointment, nowMs]);

  const reviewByAppointmentId = useMemo(
    () => new Map(reviews.map((r) => [r.appointmentId, r])),
    [reviews],
  );

  // Combina progresso da fidelidade respeitando target_appointments configurado pelo Admin
  const effectiveLoyaltyProgress = useMemo<LoyaltyProgressSummary | null>(() => {
    const target = Math.max(
      2,
      rpcLoyalty?.targetAppointments ?? loyaltyExpCfg.target_appointments,
    );
    const currentFromRpc = rpcLoyalty?.currentCyclePoints;
    if (typeof currentFromRpc === 'number') {
      const clamped = Math.min(target, Math.max(0, currentFromRpc));
      const availableRewards = Math.max(0, rpcLoyalty?.availableRewards ?? 0);
      const hasReward = availableRewards > 0 || currentFromRpc >= target;
      const historyListRpc = rpcLoyalty?.history ?? [];
      return {
        completedCount: rpcLoyalty?.totalPoints ?? currentFromRpc,
        rewardsUnlocked: availableRewards,
        stampsRequired: target,
        currentStamps: clamped,
        remainingForNextReward: hasReward ? 0 : Math.max(0, target - clamped),
        hasAvailableReward: hasReward,
        rewardTitle: loyaltyExpCfg.reward_description,
        rewardVoucherCode: loyaltyProgress?.rewardVoucherCode ?? null,
        slots: Array.from({ length: target }).map((_, idx) => {
          const slotIndex = idx + 1;
          const filled = slotIndex <= clamped;
          const hist = historyListRpc[idx];
          return {
            index: slotIndex,
            filled,
            appointmentId: null,
            earnedDate:
              filled && hist?.createdAt ? hist.createdAt.slice(0, 10) : null,
            serviceName: filled
              ? hist?.notes || 'Atendimento concluído'
              : null,
          };
        }),
      };
    }
    if (!loyaltyProgress) return null;
    return {
      ...loyaltyProgress,
      rewardTitle:
        loyaltyExpCfg.reward_description || loyaltyProgress.rewardTitle,
    };
  }, [loyaltyExpCfg, loyaltyProgress, rpcLoyalty]);

  // Trava rigorosa: somente exibe Fidelidade se is_authorized_for_clients=true + show_on_client_dashboard + show_loyalty_card
  const canShowLoyalty =
    isLoyaltyVisibleOnClientDashboard(
      experienceConfig,
      rpcLoyalty?.authorized ?? (loyaltyAuthorized ? true : undefined),
    ) && Boolean(effectiveLoyaltyProgress);

  const rawWelcomeTitle = formatWelcomeTitleTemplate(
    clientDashCfg.welcome_title_template,
    clientName,
  );
  const welcomeTitle = rawWelcomeTitle
    .replace(/\{saudacao\}/gi, serverClock.greeting)
    .replace(/^ol[áa]\s*,/i, `${serverClock.greeting},`)
    .replace(/!$/, '');

  const handleCloseReviewModal = () => {
    if (reviewTarget) {
      setDismissedReviewIds((prev) => {
        const next = new Set(prev);
        next.add(reviewTarget.id);
        return next;
      });
    }
    setReviewTarget(null);
  };

  const handleCopyCoupon = (code: string) => {
    if (!code) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).catch(() => undefined);
    }
    setCopiedPromoCode(code);
    window.setTimeout(() => {
      setCopiedPromoCode((prev) => (prev === code ? null : prev));
    }, 2500);
  };

  const renderAuthorizedPromotionsSection = (compact = false) => {
    if (promotions.length === 0) return null;
    return (
      <section
        aria-label="Promoções disponíveis"
        data-testid="client-promotions-section"
        className={`shrink-0 rounded-xl border border-mq-gold/45 bg-mq-charcoal ${
          compact ? 'p-3' : 'p-3.5'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
            <Tag size={13} aria-hidden="true" />
            <span>Promoções e Benefícios</span>
          </div>
          <span className="font-mono text-[10px] text-mq-muted">
            {promotions.length}{' '}
            {promotions.length === 1 ? 'ativa' : 'ativas'}
          </span>
        </div>

        <div
          className={`mt-2 grid gap-2 ${
            compact && promotions.length > 1
              ? 'grid-cols-1 sm:grid-cols-2'
              : 'grid-cols-1'
          }`}
        >
          {promotions.map((promo) => (
            <div
              key={promo.id}
              data-testid={`client-promotion-card-${promo.id}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-gold/30 bg-mq-black/75 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-mq-white">
                  {promo.title}
                </p>
                <p className="text-[11px] font-semibold text-mq-gold">
                  {promo.benefitLabel}
                </p>
                {promo.description && (
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-mq-muted">
                    {promo.description}
                  </p>
                )}
                {promo.endsAt && (
                  <p className="mt-0.5 font-mono text-[10px] text-mq-muted/90">
                    Válido até {formatDateBR(promo.endsAt)}
                  </p>
                )}
              </div>

              {promo.couponCode && (
                <button
                  type="button"
                  onClick={() => handleCopyCoupon(promo.couponCode)}
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 font-mono text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                >
                  {copiedPromoCode === promo.couponCode ? (
                    <>
                      <Check size={12} aria-hidden="true" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} aria-hidden="true" />
                      <span>{promo.couponCode}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  };

  if (loading && !cachedApts) {
    return (
      <SmartScreenGate isInitialLoading={true} skeleton={<DashboardSkeleton />}>
        {null}
      </SmartScreenGate>
    );
  }

  // Atalhos habilitados individualmente pelo Admin
  const enabledShortcuts = [
    clientDashCfg.shortcuts_enabled.book
      ? {
          id: 'book',
          label: 'Novo horário',
          icon: CalendarPlus,
          slot: 'agendar' as AppNavId,
          highlight: false,
          testId: 'client-shortcut-book',
        }
      : null,
    clientDashCfg.shortcuts_enabled.appointments
      ? {
          id: 'appointments',
          label: 'Minhas reservas',
          icon: CalendarCheck,
          slot: 'reservas' as AppNavId,
          highlight: false,
          testId: 'client-shortcut-appointments',
        }
      : null,
    clientDashCfg.shortcuts_enabled.payments
      ? {
          id: 'payments',
          label: 'Meus pagamentos',
          icon: CreditCard,
          slot: 'pagamentos' as AppNavId,
          highlight: false,
          testId: 'client-shortcut-payments',
        }
      : null,
    clientDashCfg.shortcuts_enabled.messages
      ? {
          id: 'messages',
          label: 'Mensagens e Recibos',
          icon: Mail,
          slot: 'mensagens' as AppNavId,
          highlight: true,
          testId: 'client-dashboard-open-messages',
        }
      : null,
  ].filter(Boolean) as Array<{
    readonly id: string;
    readonly label: string;
    readonly icon: typeof CalendarPlus;
    readonly slot: AppNavId;
    readonly highlight: boolean;
    readonly testId: string;
  }>;

  const renderConfigurableSection = (
    sectionKey: ClientDashboardSectionId,
  ): ReactNode => {
    if (sectionKey === 'countdown') {
      if (!clientDashCfg.show_next_appointment_countdown) return null;
      return (
        <section
          key="section-countdown"
          aria-label="Próximo agendamento"
          data-testid="client-next-appointment-card"
          className="flex shrink-0 flex-col justify-center rounded-xl border border-mq-gold/55 bg-mq-charcoal p-2.5 sm:p-3 lg:p-3.5"
        >
          {loading ? (
            <p className="text-xs text-mq-muted">
              Consultando seu próximo horário...
            </p>
          ) : nextAppointment && countdown ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-mq-gold uppercase sm:text-[11px]">
                  <Timer size={13} aria-hidden="true" />
                  <span>Próximo atendimento</span>
                </div>
                <h2 className="mt-0.5 truncate text-sm font-semibold text-mq-white sm:text-base lg:text-lg">
                  {nextAppointment.serviceName}
                </h2>
                <p className="mt-0.5 truncate text-[11px] text-mq-muted sm:text-xs">
                  {formatDateBR(nextAppointment.scheduledDate)} ·{' '}
                  {nextAppointment.period
                    ? SERVICE_PERIOD_LABELS[nextAppointment.period]
                    : 'Turno'}{' '}
                  às{' '}
                  <span className="font-mono font-semibold text-mq-white tabular-nums">
                    {formatTimeShort(nextAppointment.startTime)}
                  </span>
                  {nextAppointment.bookingCode && (
                    <span className="ml-1.5 font-mono text-[10px] text-mq-gold sm:text-[11px]">
                      #{nextAppointment.bookingCode}
                    </span>
                  )}
                </p>
                {(nextAppointment.paymentStatus === 'deferred' ||
                  (nextAppointment.paymentDueDate &&
                    nextAppointment.paymentStatus !== 'paid')) && (
                  <p className="mt-1 inline-block rounded border border-amber-400/50 bg-amber-950/35 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                    Aguardando Pagamento (Data:{' '}
                    {nextAppointment.paymentDueDate
                      ? formatDateBR(nextAppointment.paymentDueDate)
                      : 'A combinar'}
                    )
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-between gap-2.5 rounded-lg border border-mq-gold/40 bg-mq-black px-3 py-1.5 sm:flex-col sm:items-end sm:px-3.5 sm:py-2">
                <span className="text-[10px] tracking-wider text-mq-muted uppercase">
                  Faltam
                </span>
                <span
                  data-testid="client-countdown-value"
                  className="font-mono text-sm font-semibold text-mq-gold tabular-nums sm:text-lg lg:text-xl"
                >
                  {countdown.label}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <p className="text-xs font-semibold text-mq-gold">
                  Nenhum atendimento futuro marcado
                </p>
                <p className="mt-0.5 text-[11px] text-mq-muted sm:text-xs">
                  Reserve seu próximo horário diretamente pelo agendador.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateSlot('agendar')}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap sm:min-h-[40px]"
              >
                <CalendarPlus size={14} aria-hidden="true" />
                <span>Escolher horário</span>
              </button>
            </div>
          )}
        </section>
      );
    }

    if (sectionKey === 'reactivation') {
      if (!isClientInactiveForWelcomeBack) return null;
      return (
        <section
          key="section-reactivation"
          data-testid="client-reactivation-banner"
          aria-label="Retorno ao estúdio"
          className="flex shrink-0 flex-col items-start justify-between gap-2.5 rounded-xl border border-mq-gold/50 bg-gradient-to-r from-mq-charcoal via-mq-charcoal to-mq-gold/10 px-3.5 py-3 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <HeartHandshake
              size={18}
              className="mt-0.5 shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-mq-gold">
                {reactivationCfg.banner_title}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-mq-muted">
                {reactivationCfg.banner_message}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigateSlot('agendar')}
            className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{reactivationCfg.cta_button_label}</span>
          </button>
        </section>
      );
    }

    if (sectionKey === 'loyalty') {
      if (!canShowLoyalty && promotions.length === 0) return null;
      return (
        <div key="section-loyalty" className="shrink-0 space-y-2.5">
          {canShowLoyalty && effectiveLoyaltyProgress && (
            <LoyaltyStampCard
              progress={effectiveLoyaltyProgress}
              title={loyaltyProgramTitle}
              experienceConfig={loyaltyExpCfg}
              history={rpcLoyalty?.history ?? []}
              compact
            />
          )}
          {promotions.length > 0 && renderAuthorizedPromotionsSection(true)}
        </div>
      );
    }

    if (sectionKey === 'shortcuts') {
      if (!clientDashCfg.show_quick_shortcuts || enabledShortcuts.length === 0) {
        return null;
      }
      const gridCols =
        enabledShortcuts.length === 1
          ? 'grid-cols-1'
          : enabledShortcuts.length === 2
            ? 'grid-cols-2'
            : enabledShortcuts.length === 3
              ? 'grid-cols-2 sm:grid-cols-3'
              : 'grid-cols-2 sm:grid-cols-4';
      return (
        <section
          key="section-shortcuts"
          aria-label="Atalhos rápidos"
          className={`grid shrink-0 gap-1.5 sm:gap-2 ${gridCols}`}
        >
          {enabledShortcuts.map((shortcut) => {
            const Icon = shortcut.icon;
            return (
              <button
                key={shortcut.id}
                type="button"
                data-testid={shortcut.testId}
                onClick={() => onNavigateSlot(shortcut.slot)}
                className={`flex min-h-[36px] items-center gap-2 rounded-lg border px-2.5 text-left text-xs font-semibold transition-colors sm:min-h-[40px] sm:px-3 ${
                  shortcut.highlight
                    ? 'border-mq-gold/45 bg-mq-charcoal text-mq-gold hover:bg-mq-gold hover:text-mq-black'
                    : 'border-mq-border bg-mq-charcoal text-mq-white hover:border-mq-gold/60 hover:text-mq-gold'
                }`}
              >
                <Icon
                  size={14}
                  className={
                    shortcut.highlight ? 'shrink-0' : 'shrink-0 text-mq-gold'
                  }
                />
                <span className="truncate">{shortcut.label}</span>
              </button>
            );
          })}
        </section>
      );
    }

    // "Boas Práticas do Estúdio" removido da Tela Inicial do Cliente conforme diretriz
    return null;
  };

  return (
    <div
      data-testid="client-dashboard-view"
      className="flex h-full min-h-0 w-full flex-col gap-2 overflow-hidden px-3 py-2 sm:gap-2.5 sm:px-4 sm:py-2.5 lg:gap-3 lg:px-6 lg:py-3.5"
    >
      {/* Saudação dinâmica configurável pelo Admin */}
      <header className="flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <h1
            data-testid="client-dashboard-welcome-title"
            className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-2xl"
          >
            {welcomeTitle}
          </h1>
        </div>

        <button
          type="button"
          onClick={() => onNavigateSlot('agendar')}
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap sm:min-h-[40px] sm:px-3.5"
        >
          <CalendarPlus size={14} aria-hidden="true" />
          <span>Agendar</span>
        </button>
      </header>

      {/* Alerta sutil e compacto de pendências sem gerar rolagem na tela inicial */}
      {openClientPendenciesCount > 0 && (
        <div
          data-testid="client-dashboard-pendencies-banner"
          className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-400/45 bg-amber-950/30 px-3 py-1.5"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs text-amber-100">
            <AlertCircle
              size={14}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <span className="truncate font-medium">
              {openClientPendenciesCount === 1
                ? 'Você possui 1 pendência de agendamento aguardando sua ação.'
                : `Você possui ${openClientPendenciesCount} pendências de agendamento aguardando sua ação.`}
            </span>
          </div>
          <button
            type="button"
            data-testid="client-dashboard-open-pendencies"
            onClick={() => onNavigateSlot('pendencias')}
            className="inline-flex min-h-[30px] shrink-0 items-center rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
          >
            Ver pendências
          </button>
        </div>
      )}

      {/* Seções ordenadas dinamicamente conforme sections_order do Admin */}
      <div className="flex shrink-0 flex-col gap-2 lg:gap-2.5">
        {clientDashCfg.sections_order.map((sectionKey) =>
          renderConfigurableSection(sectionKey),
        )}
      </div>

      {/* Esteira Dinâmica de Serviços da Vitrine */}
      <ShowcaseServicesConveyor onBookService={onBookService} />

      <PostAppointmentReviewModal
        key={reviewTarget?.id ?? 'closed'}
        open={Boolean(reviewTarget)}
        appointment={reviewTarget}
        existingReview={
          reviewTarget
            ? reviewByAppointmentId.get(reviewTarget.id) ?? null
            : null
        }
        onSubmitted={(savedReview) => {
          setReviews((prev) => [
            savedReview,
            ...prev.filter((r) => r.appointmentId !== savedReview.appointmentId),
          ]);
          invalidateSmartCache(
            [
              'notifications',
              'client_notifications',
              'history',
              'client:history',
              'appointments',
              'reviews',
            ],
            { backgroundRefresh: true },
          );
          emitNotificationsSync();
        }}
        onClose={handleCloseReviewModal}
      />
    </div>
  );
}
