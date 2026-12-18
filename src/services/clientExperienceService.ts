import {
  getSupabaseClient,
  bootstrapSupabaseClient,
  type TypedSupabaseClient,
} from '../lib/supabase';
import type { Database, Json } from '../types/database';

type ExperienceSection =
  Database['public']['Functions']['admin_update_client_experience_config']['Args']['p_section'];

export interface ClienteExperienceLoyaltyConfig {
  readonly isAuthorizedForClients: boolean;
  readonly title: string;
  readonly subtitle: string;
  readonly targetAppointments: number;
  readonly rewardDescription: string;
  readonly rulesText: string;
  readonly stampLabel: string;
  readonly visualStyle: string;
  readonly showOnClientDashboard: boolean;
  readonly showInClientSettings: boolean;
  readonly showPointsHistory: boolean;
  readonly autoNotifyBotOnEarn: boolean;
  readonly autoNotifyBotOnReward: boolean;
}

export interface MissedDeadlineQueueConfig {
  readonly enabled: boolean;
  readonly showRuleBannerToClient: boolean;
  readonly bannerTitle: string;
  readonly bannerMessage: string;
  readonly buttonLabel: string;
  readonly allowSelfRebookInQueue: boolean;
  readonly customBotMessage: string;
}

export interface ManualBookingDisplayConfig {
  readonly showOriginBadgeToClient: boolean;
  readonly badgeLabel: string;
  readonly showLateToleranceNotice: boolean;
  readonly customNoticeText: string;
  readonly customBotIntro: string;
}

export interface ReactivationConfig {
  readonly inactivityDaysThreshold: number;
  readonly showWelcomeBackBannerToClient: boolean;
  readonly bannerTitle: string;
  readonly bannerMessage: string;
  readonly ctaButtonLabel: string;
  readonly defaultBotSubject: string;
  readonly defaultBotMessage: string;
}

export interface RetentionAndBookingConfig {
  readonly missedDeadlineQueue: MissedDeadlineQueueConfig;
  readonly manualBookingDisplay: ManualBookingDisplayConfig;
  readonly reactivation: ReactivationConfig;
}

export interface ShowcaseConfig {
  readonly heroTitle: string;
  readonly heroSubtitle: string;
  readonly announcementEnabled: boolean;
  readonly announcementText: string;
  readonly showCategoryPills: boolean;
  readonly showFeaturedSection: boolean;
  readonly showPrices: boolean;
  readonly showDuration: boolean;
  readonly showServiceDescription: boolean;
  readonly showMediaCarousel: boolean;
  readonly showVideoMedia: boolean;
  readonly showPublicReviews: boolean;
  readonly ctaButtonLabel: string;
  readonly cardLayout: string;
}

export interface ShowcaseMediaConfig {
  readonly allowCarouselAutoplay: boolean;
  readonly maxPhotosPerServiceDisplay: number;
  readonly showPortfolioGallery: boolean;
  readonly showMediaCaptions: boolean;
}

export interface ClientDashboardShortcutsConfig {
  readonly book: boolean;
  readonly appointments: boolean;
  readonly payments: boolean;
  readonly messages: boolean;
}

export interface ClientDashboardConfig {
  readonly welcomeTitleTemplate: string;
  readonly welcomeSubtitle: string;
  readonly showNextAppointmentCountdown: boolean;
  readonly showQuickShortcuts: boolean;
  readonly shortcutsEnabled: ClientDashboardShortcutsConfig;
  readonly showLoyaltyCard: boolean;
  readonly showPendingReviewsPrompt: boolean;
  readonly showStudioRulesCard: boolean;
  readonly studioRulesCustomText: string;
  readonly sectionsOrder: readonly string[];
}

export interface ShowcaseAndDashboardConfig {
  readonly showcase: ShowcaseConfig;
  readonly media: ShowcaseMediaConfig;
  readonly clientDashboard: ClientDashboardConfig;
}

export interface ClientExperienceConfig {
  readonly loyaltyConfig: ClienteExperienceLoyaltyConfig;
  readonly retentionAndBookingConfig: RetentionAndBookingConfig;
  readonly showcaseAndDashboardConfig: ShowcaseAndDashboardConfig;
}

export const DEFAULT_CLIENT_EXPERIENCE_CONFIG: ClientExperienceConfig = {
  loyaltyConfig: {
    isAuthorizedForClients: false,
    title: 'Fidelidade VIP',
    subtitle: 'Acumule atendimentos e ganhe benefícios exclusivos',
    targetAppointments: 5,
    rewardDescription: '1 benefício especial definido pelo estúdio',
    rulesText: 'Cada atendimento concluído gera 1 carimbo no seu cartão digital.',
    stampLabel: 'Atendimento',
    visualStyle: 'stamps_gold',
    showOnClientDashboard: true,
    showInClientSettings: true,
    showPointsHistory: true,
    autoNotifyBotOnEarn: true,
    autoNotifyBotOnReward: true,
  },
  retentionAndBookingConfig: {
    missedDeadlineQueue: {
      enabled: true,
      showRuleBannerToClient: true,
      bannerTitle: 'Prazo de cancelamento encerrado',
      bannerMessage:
        'Seu horário anterior saiu do prazo permitido. Escolha abaixo um novo horário pela fila do estúdio.',
      buttonLabel: 'Escolher novo horário na fila',
      allowSelfRebookInQueue: true,
      customBotMessage:
        'Seu novo agendamento pela fila de perda de prazo foi confirmado.',
    },
    manualBookingDisplay: {
      showOriginBadgeToClient: true,
      badgeLabel: 'Agendado pelo estúdio',
      showLateToleranceNotice: true,
      customNoticeText:
        'Agendamento registrado diretamente pela equipe do estúdio. Confira o horário e a tolerância de atraso.',
      customBotIntro: 'Conforme combinamos, registramos o seu agendamento no sistema.',
    },
    reactivation: {
      inactivityDaysThreshold: 30,
      showWelcomeBackBannerToClient: true,
      bannerTitle: 'Sentimos sua falta por aqui!',
      bannerMessage: 'Que tal reservar seu próximo horário e manter suas unhas impecáveis?',
      ctaButtonLabel: 'Agendar retorno',
      defaultBotSubject: 'Sentimos sua falta no estúdio Mariane Quintiliano',
      defaultBotMessage:
        'Olá, {nome_cliente}! Já faz um tempinho desde o seu último atendimento. Acesse o portal e escolha o melhor horário para o seu retorno.',
    },
  },
  showcaseAndDashboardConfig: {
    showcase: {
      heroTitle: 'Mariane Quintiliano',
      heroSubtitle: 'Nail Designer e Estética',
      announcementEnabled: false,
      announcementText: '',
      showCategoryPills: true,
      showFeaturedSection: true,
      showPrices: true,
      showDuration: true,
      showServiceDescription: true,
      showMediaCarousel: true,
      showVideoMedia: true,
      showPublicReviews: true,
      ctaButtonLabel: 'Agendar Atendimento',
      cardLayout: 'grid',
    },
    media: {
      allowCarouselAutoplay: false,
      maxPhotosPerServiceDisplay: 5,
      showPortfolioGallery: true,
      showMediaCaptions: true,
    },
    clientDashboard: {
      welcomeTitleTemplate: 'Olá, {primeiro_nome}!',
      welcomeSubtitle: 'Acompanhe seus agendamentos e novidades do estúdio',
      showNextAppointmentCountdown: true,
      showQuickShortcuts: true,
      shortcutsEnabled: {
        book: true,
        appointments: true,
        payments: true,
        messages: true,
      },
      showLoyaltyCard: true,
      showPendingReviewsPrompt: true,
      showStudioRulesCard: true,
      studioRulesCustomText:
        'Chegue com tranquilidade e respeite o prazo de cancelamento e tolerância de atraso do estúdio.',
      sectionsOrder: ['countdown', 'shortcuts', 'loyalty', 'rules', 'reactivation'],
    },
  },
};

export interface MyLoyaltyTransaction {
  readonly id: string;
  readonly appointmentId: string | null;
  readonly pointsEarned: number;
  readonly transactionType: string;
  readonly notes: string | null;
  readonly createdAt: string;
}

export interface MyLoyaltySummary {
  readonly authorized: boolean;
  readonly visible: boolean;
  readonly config: ClienteExperienceLoyaltyConfig | null;
  readonly totalPoints: number;
  readonly currentCyclePoints: number;
  readonly targetAppointments: number;
  readonly availableRewards: number;
  readonly history: readonly MyLoyaltyTransaction[];
}

export interface PublicReviewItem {
  readonly id: string;
  readonly rating: number;
  readonly comment: string | null;
  readonly createdAt: string;
  readonly clientName: string;
  readonly serviceName: string;
}

export interface PendingReviewAppointment {
  readonly appointmentId: string;
  readonly bookingCode: string | null;
  readonly serviceName: string;
  readonly appointmentDate: string;
  readonly completedAt: string | null;
}

export interface InventoryAlertItem {
  readonly id: string;
  readonly name: string;
  readonly sku: string | null;
  readonly currentStock: number;
  readonly minStock: number;
  readonly unit: string;
}

export interface InventoryAlertsPayload {
  readonly lowStockCount: number;
  readonly items: readonly InventoryAlertItem[];
  readonly checkedAt: string | null;
}

export interface BusinessGoalProgress {
  readonly monthKey: string;
  readonly year: number;
  readonly month: number;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
  readonly revenueAchieved: number;
  readonly appointmentsAchieved: number;
  readonly revenuePercent: number;
  readonly appointmentsPercent: number;
  readonly revenueGoalReached: boolean;
  readonly appointmentsGoalReached: boolean;
}

export interface ClientReactivationResult {
  readonly queued: boolean;
  readonly deduplicated: boolean;
  readonly queueId: string | null;
  readonly clientId: string;
  readonly clientName: string;
  readonly lastCompletedAppointmentDate: string | null;
  readonly inactiveDays: number | null;
  readonly inactivityDaysThreshold: number;
  readonly thresholdReached: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function isRpcUnavailableError(error: unknown): boolean {
  const record = asRecord(error);
  const code = asString(record.code);
  const message = asString(record.message).toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    message.includes('could not find the function') ||
    message.includes('does not exist')
  );
}

export function normalizeClientExperienceConfig(raw: unknown): ClientExperienceConfig {
  const root = asRecord(raw);
  const loyalty = asRecord(root.loyalty_config);
  const retention = asRecord(root.retention_and_booking_config);
  const queue = asRecord(retention.missed_deadline_queue);
  const manual = asRecord(retention.manual_booking_display);
  const reactivation = asRecord(retention.reactivation);
  const showcaseRoot = asRecord(root.showcase_and_dashboard_config);
  const showcase = asRecord(showcaseRoot.showcase);
  const media = asRecord(showcaseRoot.media);
  const dashboard = asRecord(showcaseRoot.client_dashboard);
  const shortcuts = asRecord(dashboard.shortcuts_enabled);
  const d = DEFAULT_CLIENT_EXPERIENCE_CONFIG;

  return {
    loyaltyConfig: {
      isAuthorizedForClients: asBoolean(loyalty.is_authorized_for_clients, d.loyaltyConfig.isAuthorizedForClients),
      title: asString(loyalty.title, d.loyaltyConfig.title),
      subtitle: asString(loyalty.subtitle, d.loyaltyConfig.subtitle),
      targetAppointments: asNumber(loyalty.target_appointments, d.loyaltyConfig.targetAppointments),
      rewardDescription: asString(loyalty.reward_description, d.loyaltyConfig.rewardDescription),
      rulesText: asString(loyalty.rules_text, d.loyaltyConfig.rulesText),
      stampLabel: asString(loyalty.stamp_label, d.loyaltyConfig.stampLabel),
      visualStyle: asString(loyalty.visual_style, d.loyaltyConfig.visualStyle),
      showOnClientDashboard: asBoolean(loyalty.show_on_client_dashboard, d.loyaltyConfig.showOnClientDashboard),
      showInClientSettings: asBoolean(loyalty.show_in_client_settings, d.loyaltyConfig.showInClientSettings),
      showPointsHistory: asBoolean(loyalty.show_points_history, d.loyaltyConfig.showPointsHistory),
      autoNotifyBotOnEarn: asBoolean(loyalty.auto_notify_bot_on_earn, d.loyaltyConfig.autoNotifyBotOnEarn),
      autoNotifyBotOnReward: asBoolean(loyalty.auto_notify_bot_on_reward, d.loyaltyConfig.autoNotifyBotOnReward),
    },
    retentionAndBookingConfig: {
      missedDeadlineQueue: {
        enabled: asBoolean(queue.enabled, d.retentionAndBookingConfig.missedDeadlineQueue.enabled),
        showRuleBannerToClient: asBoolean(queue.show_rule_banner_to_client, true),
        bannerTitle: asString(queue.banner_title, d.retentionAndBookingConfig.missedDeadlineQueue.bannerTitle),
        bannerMessage: asString(queue.banner_message, d.retentionAndBookingConfig.missedDeadlineQueue.bannerMessage),
        buttonLabel: asString(queue.button_label, d.retentionAndBookingConfig.missedDeadlineQueue.buttonLabel),
        allowSelfRebookInQueue: asBoolean(queue.allow_self_rebook_in_queue, true),
        customBotMessage: asString(queue.custom_bot_message, d.retentionAndBookingConfig.missedDeadlineQueue.customBotMessage),
      },
      manualBookingDisplay: {
        showOriginBadgeToClient: asBoolean(manual.show_origin_badge_to_client, true),
        badgeLabel: asString(manual.badge_label, d.retentionAndBookingConfig.manualBookingDisplay.badgeLabel),
        showLateToleranceNotice: asBoolean(manual.show_late_tolerance_notice, true),
        customNoticeText: asString(manual.custom_notice_text, d.retentionAndBookingConfig.manualBookingDisplay.customNoticeText),
        customBotIntro: asString(manual.custom_bot_intro, d.retentionAndBookingConfig.manualBookingDisplay.customBotIntro),
      },
      reactivation: {
        inactivityDaysThreshold: asNumber(
          reactivation.inactivity_days_threshold,
          d.retentionAndBookingConfig.reactivation.inactivityDaysThreshold,
        ),
        showWelcomeBackBannerToClient: asBoolean(reactivation.show_welcome_back_banner_to_client, true),
        bannerTitle: asString(reactivation.banner_title, d.retentionAndBookingConfig.reactivation.bannerTitle),
        bannerMessage: asString(reactivation.banner_message, d.retentionAndBookingConfig.reactivation.bannerMessage),
        ctaButtonLabel: asString(reactivation.cta_button_label, d.retentionAndBookingConfig.reactivation.ctaButtonLabel),
        defaultBotSubject: asString(reactivation.default_bot_subject, d.retentionAndBookingConfig.reactivation.defaultBotSubject),
        defaultBotMessage: asString(reactivation.default_bot_message, d.retentionAndBookingConfig.reactivation.defaultBotMessage),
      },
    },
    showcaseAndDashboardConfig: {
      showcase: {
        heroTitle: asString(showcase.hero_title, d.showcaseAndDashboardConfig.showcase.heroTitle),
        heroSubtitle: asString(showcase.hero_subtitle, d.showcaseAndDashboardConfig.showcase.heroSubtitle),
        announcementEnabled: asBoolean(showcase.announcement_enabled, d.showcaseAndDashboardConfig.showcase.announcementEnabled),
        announcementText: asString(showcase.announcement_text, d.showcaseAndDashboardConfig.showcase.announcementText),
        showCategoryPills: asBoolean(showcase.show_category_pills, true),
        showFeaturedSection: asBoolean(showcase.show_featured_section, true),
        showPrices: asBoolean(showcase.show_prices, true),
        showDuration: asBoolean(showcase.show_duration, true),
        showServiceDescription: asBoolean(showcase.show_service_description, true),
        showMediaCarousel: asBoolean(showcase.show_media_carousel, true),
        showVideoMedia: asBoolean(showcase.show_video_media, true),
        showPublicReviews: asBoolean(showcase.show_public_reviews, true),
        ctaButtonLabel: asString(showcase.cta_button_label, d.showcaseAndDashboardConfig.showcase.ctaButtonLabel),
        cardLayout: asString(showcase.card_layout, d.showcaseAndDashboardConfig.showcase.cardLayout),
      },
      media: {
        allowCarouselAutoplay: asBoolean(media.allow_carousel_autoplay, false),
        maxPhotosPerServiceDisplay: asNumber(media.max_photos_per_service_display, 5),
        showPortfolioGallery: asBoolean(media.show_portfolio_gallery, true),
        showMediaCaptions: asBoolean(media.show_media_captions, true),
      },
      clientDashboard: {
        welcomeTitleTemplate: asString(dashboard.welcome_title_template, d.showcaseAndDashboardConfig.clientDashboard.welcomeTitleTemplate),
        welcomeSubtitle: asString(dashboard.welcome_subtitle, d.showcaseAndDashboardConfig.clientDashboard.welcomeSubtitle),
        showNextAppointmentCountdown: asBoolean(dashboard.show_next_appointment_countdown, true),
        showQuickShortcuts: asBoolean(dashboard.show_quick_shortcuts, true),
        shortcutsEnabled: {
          book: asBoolean(shortcuts.book, true),
          appointments: asBoolean(shortcuts.appointments, true),
          payments: asBoolean(shortcuts.payments, true),
          messages: asBoolean(shortcuts.messages, true),
        },
        showLoyaltyCard: asBoolean(dashboard.show_loyalty_card, true),
        showPendingReviewsPrompt: asBoolean(dashboard.show_pending_reviews_prompt, true),
        showStudioRulesCard: asBoolean(dashboard.show_studio_rules_card, true),
        studioRulesCustomText: asString(
          dashboard.studio_rules_custom_text,
          d.showcaseAndDashboardConfig.clientDashboard.studioRulesCustomText,
        ),
        sectionsOrder: asArray(dashboard.sections_order).filter((s): s is string => typeof s === 'string'),
      },
    },
  };
}

export function serializeClientExperienceConfig(config: ClientExperienceConfig): Record<string, Json> {
  const l = config.loyaltyConfig;
  const r = config.retentionAndBookingConfig;
  const s = config.showcaseAndDashboardConfig;
  return {
    loyalty_config: {
      is_authorized_for_clients: l.isAuthorizedForClients,
      title: l.title,
      subtitle: l.subtitle,
      target_appointments: l.targetAppointments,
      reward_description: l.rewardDescription,
      rules_text: l.rulesText,
      stamp_label: l.stampLabel,
      visual_style: l.visualStyle,
      show_on_client_dashboard: l.showOnClientDashboard,
      show_in_client_settings: l.showInClientSettings,
      show_points_history: l.showPointsHistory,
      auto_notify_bot_on_earn: l.autoNotifyBotOnEarn,
      auto_notify_bot_on_reward: l.autoNotifyBotOnReward,
    },
    retention_and_booking_config: {
      missed_deadline_queue: {
        enabled: r.missedDeadlineQueue.enabled,
        show_rule_banner_to_client: r.missedDeadlineQueue.showRuleBannerToClient,
        banner_title: r.missedDeadlineQueue.bannerTitle,
        banner_message: r.missedDeadlineQueue.bannerMessage,
        button_label: r.missedDeadlineQueue.buttonLabel,
        allow_self_rebook_in_queue: r.missedDeadlineQueue.allowSelfRebookInQueue,
        custom_bot_message: r.missedDeadlineQueue.customBotMessage,
      },
      manual_booking_display: {
        show_origin_badge_to_client: r.manualBookingDisplay.showOriginBadgeToClient,
        badge_label: r.manualBookingDisplay.badgeLabel,
        show_late_tolerance_notice: r.manualBookingDisplay.showLateToleranceNotice,
        custom_notice_text: r.manualBookingDisplay.customNoticeText,
        custom_bot_intro: r.manualBookingDisplay.customBotIntro,
      },
      reactivation: {
        inactivity_days_threshold: r.reactivation.inactivityDaysThreshold,
        show_welcome_back_banner_to_client: r.reactivation.showWelcomeBackBannerToClient,
        banner_title: r.reactivation.bannerTitle,
        banner_message: r.reactivation.bannerMessage,
        cta_button_label: r.reactivation.ctaButtonLabel,
        default_bot_subject: r.reactivation.defaultBotSubject,
        default_bot_message: r.reactivation.defaultBotMessage,
      },
    },
    showcase_and_dashboard_config: {
      showcase: {
        hero_title: s.showcase.heroTitle,
        hero_subtitle: s.showcase.heroSubtitle,
        announcement_enabled: s.showcase.announcementEnabled,
        announcement_text: s.showcase.announcementText,
        show_category_pills: s.showcase.showCategoryPills,
        show_featured_section: s.showcase.showFeaturedSection,
        show_prices: s.showcase.showPrices,
        show_duration: s.showcase.showDuration,
        show_service_description: s.showcase.showServiceDescription,
        show_media_carousel: s.showcase.showMediaCarousel,
        show_video_media: s.showcase.showVideoMedia,
        show_public_reviews: s.showcase.showPublicReviews,
        cta_button_label: s.showcase.ctaButtonLabel,
        card_layout: s.showcase.cardLayout,
      },
      media: {
        allow_carousel_autoplay: s.media.allowCarouselAutoplay,
        max_photos_per_service_display: s.media.maxPhotosPerServiceDisplay,
        show_portfolio_gallery: s.media.showPortfolioGallery,
        show_media_captions: s.media.showMediaCaptions,
      },
      client_dashboard: {
        welcome_title_template: s.clientDashboard.welcomeTitleTemplate,
        welcome_subtitle: s.clientDashboard.welcomeSubtitle,
        show_next_appointment_countdown: s.clientDashboard.showNextAppointmentCountdown,
        show_quick_shortcuts: s.clientDashboard.showQuickShortcuts,
        shortcuts_enabled: {
          book: s.clientDashboard.shortcutsEnabled.book,
          appointments: s.clientDashboard.shortcutsEnabled.appointments,
          payments: s.clientDashboard.shortcutsEnabled.payments,
          messages: s.clientDashboard.shortcutsEnabled.messages,
        },
        show_loyalty_card: s.clientDashboard.showLoyaltyCard,
        show_pending_reviews_prompt: s.clientDashboard.showPendingReviewsPrompt,
        show_studio_rules_card: s.clientDashboard.showStudioRulesCard,
        studio_rules_custom_text: s.clientDashboard.studioRulesCustomText,
        sections_order: [...s.clientDashboard.sectionsOrder],
      },
    },
  };
}

async function resolveClient(): Promise<TypedSupabaseClient> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new Error(
      'Supabase não configurado no frontend. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.',
    );
  }
  return client;
}

function failFromRpc(data: unknown, fallbackMessage: string): Error {
  const record = asRecord(data);
  const message = asString(record.message);
  return new Error(message || fallbackMessage);
}

export async function fetchPublicClientExperienceConfig(): Promise<ClientExperienceConfig> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('get_public_client_experience_config');
  if (error) throw new Error(error.message);
  return normalizeClientExperienceConfig(data);
}

export async function updateAdminClientExperienceConfig(
  section: ExperienceSection,
  config: ClientExperienceConfig,
): Promise<ClientExperienceConfig> {
  const client = await resolveClient();
  const serialized = serializeClientExperienceConfig(config);
  const payload: Json =
    section === 'all'
      ? serialized
      : (serialized[section] as Json);
  const { data, error } = await client.rpc('admin_update_client_experience_config', {
    p_section: section,
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível salvar a configuração da experiência do cliente.');
  }
  return normalizeClientExperienceConfig(record.config ?? data);
}

export async function fetchMyLoyaltySummary(): Promise<MyLoyaltySummary> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('get_my_loyalty_summary');
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.code === 'unauthenticated') {
    throw failFromRpc(data, 'É necessário estar autenticado.');
  }
  const history = asArray(record.history).map((item) => {
    const row = asRecord(item);
    return {
      id: asString(row.id),
      appointmentId: asNullableString(row.appointment_id),
      pointsEarned: asNumber(row.points_earned),
      transactionType: asString(row.transaction_type),
      notes: asNullableString(row.notes),
      createdAt: asString(row.created_at),
    };
  });
  return {
    authorized: asBoolean(record.authorized),
    visible: asBoolean(record.visible),
    config: record.config
      ? normalizeClientExperienceConfig({
          loyalty_config: record.config,
        }).loyaltyConfig
      : null,
    totalPoints: asNumber(record.total_points),
    currentCyclePoints: asNumber(record.current_cycle_points),
    targetAppointments: asNumber(record.target_appointments, 5),
    availableRewards: asNumber(record.available_rewards),
    history,
  };
}

export async function adminManageLoyaltyProgram(
  config: Record<string, Json>,
): Promise<{
  readonly loyaltyConfig: ClienteExperienceLoyaltyConfig;
  readonly visibleToClients: boolean;
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('admin_manage_loyalty_program', {
    p_config: config,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível salvar a fidelidade.');
  }
  return {
    loyaltyConfig: normalizeClientExperienceConfig({
      loyalty_config: record.loyalty_config,
    }).loyaltyConfig,
    visibleToClients: asBoolean(record.visible_to_clients),
  };
}

export async function adminRedeemClientLoyaltyReward(
  clientId: string,
  notes?: string | null,
): Promise<{
  readonly transactionId: string | null;
  readonly pointsRedeemed: number;
  readonly availableRewardsAfter: number;
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('admin_redeem_client_loyalty_reward', {
    p_client_id: clientId,
    p_notes: notes ?? null,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível resgatar a recompensa.');
  }
  return {
    transactionId: asNullableString(record.transaction_id),
    pointsRedeemed: asNumber(record.points_redeemed),
    availableRewardsAfter: asNumber(record.available_rewards_after),
  };
}

export async function submitClientReview(
  appointmentId: string,
  rating: number,
  comment?: string | null,
): Promise<{
  readonly id: string;
  readonly appointmentId: string;
  readonly clientId: string | null;
  readonly rating: number;
  readonly comment: string | null;
  readonly isPublished: boolean;
  readonly createdAt: string;
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('client_submit_review', {
    p_appointment_id: appointmentId,
    p_rating: rating,
    p_comment: comment ?? null,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível enviar sua avaliação agora.');
  }
  const review = asRecord(record.review);
  return {
    id: asString(review.id),
    appointmentId: asString(review.appointment_id),
    clientId: asNullableString(review.client_id),
    rating: asNumber(review.rating),
    comment: asNullableString(review.comment),
    isPublished: asBoolean(review.is_published, true),
    createdAt: asString(review.created_at),
  };
}

export async function fetchPendingReviewAppointments(): Promise<{
  readonly enabled: boolean;
  readonly items: readonly PendingReviewAppointment[];
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('get_pending_review_appointments');
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível consultar avaliações pendentes.');
  }
  return {
    enabled: asBoolean(record.enabled, true),
    items: asArray(record.items).map((item) => {
      const row = asRecord(item);
      return {
        appointmentId: asString(row.appointment_id),
        bookingCode: asNullableString(row.booking_code),
        serviceName: asString(row.service_name, 'Atendimento'),
        appointmentDate: asString(row.appointment_date),
        completedAt: asNullableString(row.completed_at),
      };
    }),
  };
}

export async function fetchPublicReviews(limit = 12): Promise<{
  readonly enabled: boolean;
  readonly reviews: readonly PublicReviewItem[];
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('get_public_reviews', { p_limit: limit });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível carregar as avaliações públicas.');
  }
  return {
    enabled: asBoolean(record.enabled, true),
    reviews: asArray(record.reviews).map((item) => {
      const row = asRecord(item);
      return {
        id: asString(row.id),
        rating: asNumber(row.rating),
        comment: asNullableString(row.comment),
        createdAt: asString(row.created_at),
        clientName: asString(row.client_name, 'Cliente'),
        serviceName: asString(row.service_name, 'Atendimento'),
      };
    }),
  };
}

export async function fetchInventoryAlerts(): Promise<InventoryAlertsPayload> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('check_inventory_alerts');
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível verificar os alertas de estoque.');
  }
  return {
    lowStockCount: asNumber(record.low_stock_count),
    checkedAt: asNullableString(record.checked_at),
    items: asArray(record.items).map((item) => {
      const row = asRecord(item);
      return {
        id: asString(row.id),
        name: asString(row.name),
        sku: asNullableString(row.sku),
        currentStock: asNumber(row.current_stock),
        minStock: asNumber(row.min_stock),
        unit: asString(row.unit, 'un'),
      };
    }),
  };
}

export async function saveBusinessGoal(
  year: number,
  month: number,
  revenueGoal: number,
  appointmentsGoal: number,
): Promise<{
  readonly monthKey: string;
  readonly year: number;
  readonly month: number;
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
  readonly notes: string;
  readonly updatedAt: string;
}> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('admin_upsert_business_goal', {
    p_year: year,
    p_month: month,
    p_revenue_goal: revenueGoal,
    p_appointments_goal: appointmentsGoal,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível salvar a meta mensal.');
  }
  const goal = asRecord(record.goal);
  return {
    monthKey: asString(goal.month_key),
    year: asNumber(goal.year, year),
    month: asNumber(goal.month, month),
    revenueGoal: asNumber(goal.revenue_goal),
    appointmentsGoal: asNumber(goal.appointments_goal),
    notes: asString(goal.notes),
    updatedAt: asString(goal.updated_at),
  };
}

export async function fetchBusinessGoalProgress(
  year: number,
  month: number,
): Promise<BusinessGoalProgress> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('admin_get_business_goal_progress', {
    p_year: year,
    p_month: month,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível carregar o progresso das metas.');
  }
  return {
    monthKey: asString(record.month_key),
    year: asNumber(record.year, year),
    month: asNumber(record.month, month),
    periodStart: asString(record.period_start),
    periodEnd: asString(record.period_end),
    revenueGoal: asNumber(record.revenue_goal),
    appointmentsGoal: asNumber(record.appointments_goal),
    revenueAchieved: asNumber(record.revenue_achieved),
    appointmentsAchieved: asNumber(record.appointments_achieved),
    revenuePercent: asNumber(record.revenue_percent),
    appointmentsPercent: asNumber(record.appointments_percent),
    revenueGoalReached: asBoolean(record.revenue_goal_reached),
    appointmentsGoalReached: asBoolean(record.appointments_goal_reached),
  };
}

export async function sendClientReactivation(
  clientId: string,
  customSubject?: string | null,
  customMessage?: string | null,
): Promise<ClientReactivationResult> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('admin_send_client_reactivation', {
    p_client_id: clientId,
    p_custom_subject: customSubject ?? null,
    p_custom_message: customMessage ?? null,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível enviar a reativação.');
  }
  return {
    queued: asBoolean(record.queued),
    deduplicated: asBoolean(record.deduplicated),
    queueId: asNullableString(record.queue_id),
    clientId: asString(record.client_id, clientId),
    clientName: asString(record.client_name, 'Cliente'),
    lastCompletedAppointmentDate: asNullableString(record.last_completed_appointment_date),
    inactiveDays:
      record.inactive_days === null || record.inactive_days === undefined
        ? null
        : asNumber(record.inactive_days),
    inactivityDaysThreshold: asNumber(record.inactivity_days_threshold, 30),
    thresholdReached: asBoolean(record.threshold_reached),
  };
}

export async function exportMyData(): Promise<Record<string, unknown>> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('export_user_data');
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível exportar seus dados.');
  }
  return record;
}

export async function anonymizeMyAccount(confirmText: string): Promise<void> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('anonymize_my_account', {
    p_confirm_text: confirmText,
  });
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível anonimizar sua conta.');
  }
}

export async function exportOwnerOperationalBackup(): Promise<Record<string, unknown>> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('owner_export_operational_backup');
  if (error) throw new Error(error.message);
  const record = asRecord(data);
  if (record.ok === false) {
    throw failFromRpc(data, 'Não foi possível gerar o backup operacional.');
  }
  return record;
}
