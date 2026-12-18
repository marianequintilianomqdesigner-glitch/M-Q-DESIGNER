import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarCheck,
  CalendarPlus,
  Check,
  Copy,
  Mail,
  ReceiptText,
  Sparkles,
  Star,
  Tag,
  Timer,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import { DashboardSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import {
  fetchClientAppointments,
  peekCachedClientAppointments,
} from '../../services/appointmentsService';
import {
  fetchClientPaymentsOverview,
  peekCachedClientPaymentsOverview,
  type ClientPaidReceipt,
  type ClientPendingPayment,
} from '../../services/financeService';
import { LOYALTY_CONFIG_UPDATED_EVENT } from '../../services/loyaltyAdminService';
import { fetchClientLoyaltyAndReviews } from '../../services/loyaltyPrivacyService';
import {
  DEFAULT_CLIENT_EXPERIENCE_CONFIG,
  fetchPublicClientExperienceConfig,
  type ClientExperienceConfig,
} from '../../services/clientExperienceService';
import { getLiveWhatsappConfig } from '../../services/whatsappService';
import type { AppNavId } from '../../types/layout';
import { formatPriceBRL, SERVICE_PERIOD_LABELS } from '../../utils/catalog';
import {
  formatCountdownParts,
  formatPaymentMethodLabel,
  PAYMENT_TYPE_LABELS,
} from '../../utils/crmFinance';
import type { PublicClientPromotion } from '../../utils/loyaltyCampaigns';
import {
  findNextPendingReviewAppointment,
  type ClientReviewRecord,
  type LoyaltyProgressSummary,
} from '../../utils/loyaltyPrivacy';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  toStudioIsoDate,
  type AppointmentRecord,
} from '../../utils/scheduling';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';
import { LoyaltyStampCard } from './LoyaltyStampCard';
import { PostAppointmentReviewModal } from './PostAppointmentReviewModal';

interface ClientDashboardViewProps {
  readonly clientName: string;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
}

export function ClientDashboardView({
  clientName,
  onNavigateSlot,
}: ClientDashboardViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isMobile = shellMode === 'mobile';

  const cachedApts = peekCachedClientAppointments();
  const cachedPayments = peekCachedClientPaymentsOverview();

  const [appointments, setAppointments] = useState<AppointmentRecord[]>(
    () => cachedApts?.appointments ?? [],
  );
  const [receipts, setReceipts] = useState<ClientPaidReceipt[]>(
    () => cachedPayments?.receipts ?? [],
  );
  const [pendingPayments, setPendingPayments] = useState<ClientPendingPayment[]>(
    () => cachedPayments?.pendingPayments ?? [],
  );
  const [experienceConfig, setExperienceConfig] =
    useState<ClientExperienceConfig>(DEFAULT_CLIENT_EXPERIENCE_CONFIG);
  const [loyaltyAuthorized, setLoyaltyAuthorized] = useState<boolean>(false);
  const [loyaltyProgramTitle, setLoyaltyProgramTitle] = useState<string | null>(
    null,
  );
  const [loyaltyProgress, setLoyaltyProgress] =
    useState<LoyaltyProgressSummary | null>(null);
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

  const [studioPhone, setStudioPhone] = useState<string>(
    () =>
      cachedApts?.settings.phoneWhatsapp || getLiveWhatsappConfig().studioPhone,
  );
  const [loading, setLoading] = useState<boolean>(!cachedApts);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [mobileTab, setMobileTab] = useState<'loyalty' | 'history' | 'receipts'>(
    'history',
  );
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      try {
        const [aptRes, payOverview] = await Promise.all([
          fetchClientAppointments(),
          fetchClientPaymentsOverview(),
        ]);
        const [loyaltyRes, loadedConfig] = await Promise.all([
          fetchClientLoyaltyAndReviews(aptRes.appointments),
          fetchPublicClientExperienceConfig().catch(() => null),
        ]);
        if (!active) return;
        if (loadedConfig) setExperienceConfig(loadedConfig);
        setAppointments(aptRes.appointments);
        setReceipts(payOverview.receipts);
        setPendingPayments(payOverview.pendingPayments);
        setLoyaltyAuthorized(loyaltyRes.loyaltyAuthorized);
        setLoyaltyProgramTitle(loyaltyRes.programTitle);
        setLoyaltyProgress(loyaltyRes.progress);
        setPromotions(loyaltyRes.promotions);
        setReviews(loyaltyRes.reviews);
        if (aptRes.settings.phoneWhatsapp) {
          setStudioPhone(aptRes.settings.phoneWhatsapp);
        }

        // Dispara automaticamente o modal pós-atendimento se houver atendimento concluído ainda não avaliado
        if (
          !autoPromptedRef.current &&
          (loadedConfig?.showcaseAndDashboardConfig.clientDashboard
            .showPendingReviewsPrompt ?? true)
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
    if (
      !cachedApts ||
      !isCachedValueFresh('appointments:client') ||
      !isCachedValueFresh('finance:client-overview')
    ) {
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
            k.startsWith('appointments:client') ||
            k.startsWith('finance:client'),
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
  }, []);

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

  const countdown = useMemo(() => {
    if (!nextAppointment) return null;
    return formatCountdownParts(
      nextAppointment.scheduledDate,
      nextAppointment.startTime,
      nowMs,
    );
  }, [nextAppointment, nowMs]);

  const historyList = useMemo(() => {
    return appointments
      .filter((a) => a.id !== nextAppointment?.id)
      .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate));
  }, [appointments, nextAppointment?.id]);

  const reviewByAppointmentId = useMemo(
    () => new Map(reviews.map((r) => [r.appointmentId, r])),
    [reviews],
  );

  const firstName = clientName.trim().split(/\s+/)[0] || 'Cliente';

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

  const dashboardConfig =
    experienceConfig.showcaseAndDashboardConfig.clientDashboard;
  const loyaltyCardVisible = dashboardConfig.showLoyaltyCard;
  const hasAuthorizedBenefits =
    (loyaltyAuthorized && Boolean(loyaltyProgress) && loyaltyCardVisible) ||
    promotions.length > 0;

  const reactivationBanner = useMemo(() => {
    const cfg = experienceConfig.retentionAndBookingConfig.reactivation;
    if (!cfg.showWelcomeBackBannerToClient) return null;
    const completedDates = appointments
      .filter((a) => a.status === 'completed')
      .map((a) => a.scheduledDate)
      .sort();
    const lastDate = completedDates[completedDates.length - 1];
    if (!lastDate) return null;
    const lastMs = Date.parse(lastDate);
    const todayMs = Date.parse(todayIso);
    if (Number.isNaN(lastMs) || Number.isNaN(todayMs)) return null;
    const inactiveDays = Math.floor((todayMs - lastMs) / 86_400_000);
    if (inactiveDays < Math.max(1, cfg.inactivityDaysThreshold)) return null;
    return cfg;
  }, [appointments, experienceConfig, todayIso]);
  const effectiveMobileTab =
    mobileTab === 'loyalty' && !hasAuthorizedBenefits ? 'history' : mobileTab;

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

  return (
    <div
      data-testid="client-dashboard-view"
      className="flex h-full min-h-0 w-full flex-col gap-2.5 overflow-hidden px-3 py-2.5 lg:gap-3 lg:px-6 lg:py-4"
    >
      {/* Saudação compacta */}
      <header className="flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-2xl">
            Olá, {firstName}
          </h1>
          <p className="truncate text-[11px] text-mq-muted">
            {dashboardConfig.welcomeSubtitle ||
              (hasAuthorizedBenefits
                ? 'Acompanhe seu próximo horário, benefícios disponíveis, avaliações e recibos.'
                : 'Acompanhe seu próximo horário, avaliações e recibos.')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateSlot('agendar')}
          className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
        >
          <CalendarPlus size={15} aria-hidden="true" />
          <span>Agendar</span>
        </button>
      </header>

      {reactivationBanner && (
        <section
          aria-label="Convite de retorno"
          data-testid="client-reactivation-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-gold/45 bg-mq-charcoal px-3.5 py-2.5"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-mq-gold">
              {reactivationBanner.bannerTitle}
            </p>
            <p className="mt-0.5 text-[11px] text-mq-muted">
              {reactivationBanner.bannerMessage}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateSlot('agendar')}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
          >
            <CalendarPlus size={14} aria-hidden="true" />
            <span>{reactivationBanner.ctaButtonLabel}</span>
          </button>
        </section>
      )}

      {/* Linha Hero: Próximo Agendamento + Benefícios autorizados (lado a lado no Desktop) */}
      <div className="grid shrink-0 grid-cols-1 gap-2.5 lg:grid-cols-12 lg:gap-3">
        <section
          aria-label="Próximo agendamento"
          data-testid="client-next-appointment-card"
          className={`flex flex-col justify-center rounded-xl border border-mq-gold/55 bg-mq-charcoal p-3.5 lg:p-4 ${
            !isMobile && hasAuthorizedBenefits
              ? 'lg:col-span-6'
              : 'lg:col-span-12'
          }`}
        >
          {loading ? (
            <p className="text-xs text-mq-muted">
              Consultando seu próximo horário...
            </p>
          ) : nextAppointment && countdown ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                  <Timer size={14} aria-hidden="true" />
                  <span>Próximo atendimento</span>
                </div>
                <h2 className="mt-1 truncate text-base font-semibold text-mq-white lg:text-lg">
                  {nextAppointment.serviceName}
                </h2>
                <p className="mt-0.5 text-xs text-mq-muted">
                  {formatDateBR(nextAppointment.scheduledDate)} ·{' '}
                  {nextAppointment.period
                    ? SERVICE_PERIOD_LABELS[nextAppointment.period]
                    : 'Turno'}{' '}
                  às{' '}
                  <span className="font-mono font-semibold text-mq-white tabular-nums">
                    {formatTimeShort(nextAppointment.startTime)}
                  </span>
                  {nextAppointment.bookingCode && (
                    <span className="ml-2 font-mono text-[11px] text-mq-gold">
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

              <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-mq-gold/40 bg-mq-black px-3.5 py-2 sm:flex-col sm:items-end">
                <span className="text-[10px] tracking-wider text-mq-muted uppercase">
                  Faltam
                </span>
                <span
                  data-testid="client-countdown-value"
                  className="font-mono text-lg font-semibold text-mq-gold tabular-nums lg:text-xl"
                >
                  {countdown.label}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-start justify-between gap-2.5 sm:flex-row sm:items-center">
              <div>
                <p className="text-xs font-semibold text-mq-gold">
                  Nenhum atendimento futuro marcado
                </p>
                <p className="mt-0.5 text-xs text-mq-muted">
                  Reserve seu próximo horário diretamente pelo agendador.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateSlot('agendar')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 whitespace-nowrap"
              >
                <CalendarPlus size={14} aria-hidden="true" />
                <span>Escolher horário</span>
              </button>
            </div>
          )}
        </section>

        {/* Cartão Fidelidade Digital OU Promoções no Desktop — SOMENTE quando autorizado pelo Admin */}
        {!isMobile && loyaltyAuthorized && loyaltyProgress && loyaltyCardVisible && (
          <div className="lg:col-span-6">
            <LoyaltyStampCard
              progress={loyaltyProgress}
              title={loyaltyProgramTitle}
              compact
            />
          </div>
        )}
        {!isMobile && !(loyaltyAuthorized && loyaltyCardVisible) && promotions.length > 0 && (
          <div className="lg:col-span-6">
            {renderAuthorizedPromotionsSection(true)}
          </div>
        )}
      </div>

      {/* Desktop: Promoções autorizadas quando o Cartão Fidelidade também está ativo */}
      {!isMobile &&
        loyaltyAuthorized &&
        loyaltyProgress &&
        promotions.length > 0 &&
        renderAuthorizedPromotionsSection(true)}

      {/* Atalhos Rápidos */}
      <section
        aria-label="Atalhos rápidos"
        className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-4"
      >
        <button
          type="button"
          onClick={() => onNavigateSlot('agendar')}
          className="flex min-h-[42px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <CalendarPlus size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Novo horário</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSlot('reservas')}
          className="flex min-h-[42px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <CalendarCheck size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Minhas reservas</span>
        </button>

        <button
          type="button"
          data-testid="client-dashboard-open-messages"
          onClick={() => onNavigateSlot('mensagens')}
          className="flex min-h-[42px] items-center gap-2 rounded-lg border border-mq-gold/45 bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
        >
          <Mail size={15} className="shrink-0" />
          <span className="truncate">Mensagens e Recibos</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigateSlot('servicos')}
          className="flex min-h-[42px] items-center gap-2 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-left text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
        >
          <Sparkles size={15} className="shrink-0 text-mq-gold" />
          <span className="truncate">Ver serviços</span>
        </button>
      </section>

      {/* Alternador Mobile: Benefícios (somente quando autorizado) vs Histórico vs Recibos Pagos */}
      {isMobile && (
        <div
          className={`grid shrink-0 gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1 ${
            hasAuthorizedBenefits ? 'grid-cols-3' : 'grid-cols-2'
          }`}
        >
          {hasAuthorizedBenefits && (
            <button
              type="button"
              data-testid="mobile-client-tab-loyalty"
              onClick={() => setMobileTab('loyalty')}
              className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
                effectiveMobileTab === 'loyalty'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              Benefícios
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-client-tab-history"
            onClick={() => setMobileTab('history')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              effectiveMobileTab === 'history'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Histórico ({historyList.length})
          </button>
          <button
            type="button"
            data-testid="mobile-client-tab-receipts"
            onClick={() => setMobileTab('receipts')}
            className={`min-h-[36px] rounded-md text-xs font-semibold transition-colors ${
              effectiveMobileTab === 'receipts'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted hover:text-mq-white'
            }`}
          >
            Recibos ({receipts.length + pendingPayments.length})
          </button>
        </div>
      )}

      {/* Mobile: Benefícios autorizados (Cartão Fidelidade e/ou Promoções) */}
      {isMobile &&
        effectiveMobileTab === 'loyalty' &&
        hasAuthorizedBenefits && (
          <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2.5 pb-1">
            {loyaltyAuthorized && loyaltyProgress && (
              <LoyaltyStampCard
                progress={loyaltyProgress}
                title={loyaltyProgramTitle}
              />
            )}
            {renderAuthorizedPromotionsSection(false)}
          </div>
        )}

      {/* Área inferior em 2 colunas (Desktop) ou Aba ativa (Mobile) */}
      {(!isMobile || effectiveMobileTab !== 'loyalty') && (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-2">
          {(!isMobile || effectiveMobileTab === 'history') && (
            <section
              aria-label="Histórico de atendimentos"
              className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
                <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                  Histórico Recente e Avaliações
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigateSlot('reservas')}
                  className="text-[11px] font-semibold text-mq-gold hover:underline"
                >
                  Ver tudo
                </button>
              </div>

              <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
                {historyList.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                    Seus atendimentos anteriores aparecerão aqui.
                  </div>
                ) : (
                  historyList.map((item) => {
                    const existingReview = reviewByAppointmentId.get(item.id);
                    const isCompleted = item.status === 'completed';
                    return (
                      <div
                        key={item.id}
                        className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {item.serviceName}
                          </p>
                          <p className="text-[11px] text-mq-muted">
                            {formatDateBR(item.scheduledDate)} às{' '}
                            {formatTimeShort(item.startTime)} ·{' '}
                            {APPOINTMENT_STATUS_LABELS[item.status]}
                          </p>
                          {(item.paymentStatus === 'deferred' ||
                            (item.paymentDueDate && item.paymentStatus !== 'paid')) && (
                            <p className="mt-0.5 text-[10px] font-semibold text-amber-300">
                              Aguardando Pagamento (Data:{' '}
                              {item.paymentDueDate
                                ? formatDateBR(item.paymentDueDate)
                                : 'A combinar'}
                              )
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {isCompleted && (
                            <button
                              type="button"
                              data-testid={`client-rate-btn-${item.id}`}
                              onClick={() =>
                                setReviewTarget({
                                  id: item.id,
                                  serviceName: item.serviceName,
                                  scheduledDate: item.scheduledDate,
                                })
                              }
                              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                                existingReview
                                  ? 'border-mq-gold/40 bg-mq-gold/10 text-mq-gold'
                                  : 'border-mq-gold/55 bg-mq-charcoal text-mq-gold hover:bg-mq-gold hover:text-mq-black'
                              }`}
                            >
                              <Star
                                size={12}
                                className={
                                  existingReview ? 'fill-mq-gold' : ''
                                }
                                aria-hidden="true"
                              />
                              <span>
                                {existingReview
                                  ? `${existingReview.rating}/5`
                                  : 'Avaliar'}
                              </span>
                            </button>
                          )}

                          <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                            {formatPriceBRL(item.price)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}

          {(!isMobile || effectiveMobileTab === 'receipts') && (
            <section
              aria-label="Meus recibos pagos"
              data-testid="client-paid-receipts-section"
              className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black/60 px-3.5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <ReceiptText
                    size={14}
                    className="text-mq-gold"
                    aria-hidden="true"
                  />
                  <h2 className="text-xs font-semibold tracking-wide text-mq-white uppercase">
                    Meus Recibos Pagos
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                  {receipts.length === 1 ? '1 pago' : `${receipts.length} pagos`}
                  {pendingPayments.length > 0
                    ? ` · ${pendingPayments.length} a pagar`
                    : ''}
                </span>
              </div>

              <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
                {pendingPayments.length > 0 && (
                  <div
                    data-testid="client-pending-payments-list"
                    className="space-y-1.5 rounded-lg border border-amber-400/45 bg-amber-950/20 p-2"
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                      Pagamentos Combinados / Outra Data
                    </p>
                    {pendingPayments.map((pending) => (
                      <div
                        key={pending.id}
                        data-testid={`client-pending-payment-${pending.id}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-amber-400/35 bg-mq-black px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {pending.serviceName}
                          </p>
                          <p className="text-[10px] font-semibold text-amber-200">
                            Aguardando Pagamento (Data:{' '}
                            {pending.dueDate
                              ? formatDateBR(pending.dueDate)
                              : 'A combinar'}
                            )
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-bold text-amber-300 tabular-nums">
                          {formatPriceBRL(pending.amountPending)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {receipts.length === 0 && pendingPayments.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center text-xs text-mq-muted">
                    Seus comprovantes de pagamento confirmados aparecerão aqui.
                  </div>
                ) : receipts.length === 0 ? null : (
                  receipts.map((rec) => (
                    <div
                      key={rec.id}
                      className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-mq-white">
                          {rec.serviceName}
                        </p>
                        <p className="text-[11px] text-mq-muted">
                          {rec.paidAt
                            ? formatDateBR(toStudioIsoDate(rec.paidAt))
                            : rec.scheduledDate
                              ? formatDateBR(rec.scheduledDate)
                              : '—'}{' '}
                          · {formatPaymentMethodLabel(rec.method)} (
                          {PAYMENT_TYPE_LABELS[rec.paymentType]})
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="text-right">
                          <p className="font-mono text-xs font-semibold text-emerald-400 tabular-nums">
                            {formatPriceBRL(rec.amountPaid)}
                          </p>
                          {rec.amountPending > 0 && (
                            <p className="font-mono text-[10px] text-amber-300 tabular-nums">
                              Resta {formatPriceBRL(rec.amountPending)}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          data-testid="client-open-receipt-btn"
                          onClick={() =>
                            setReceiptTarget({
                              paymentId: rec.id,
                              fallback: {
                                paymentId: rec.id,
                                appointmentId: rec.appointmentId,
                                studioWhatsapp: studioPhone,
                                clientName,
                                serviceName: rec.serviceName,
                                serviceCategory: rec.serviceCategory ?? null,
                                appointmentDate: rec.scheduledDate,
                                appointmentTime: rec.startTime,
                                bookingCode: rec.bookingCode,
                                paymentMethod: rec.method ?? 'pix',
                                paymentType: rec.paymentType,
                                paymentStatus: rec.status,
                                amountPaid: rec.amountPaid,
                                amountPending: rec.amountPending,
                                totalServiceValue:
                                  rec.amountPaid + rec.amountPending,
                                notes: null,
                                paidAt: rec.paidAt ?? rec.scheduledDate,
                              },
                            })
                          }
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                        >
                          <ReceiptText size={12} aria-hidden="true" />
                          <span>Ver Recibo</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </div>
      )}

      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        audience="client"
        onClose={() => setReceiptTarget(null)}
      />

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
        }}
        onClose={handleCloseReviewModal}
      />
    </div>
  );
}
