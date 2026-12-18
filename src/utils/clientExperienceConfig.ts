export type LoyaltyVisualStyle = 'stamps_gold' | 'progress_bar' | 'minimal_card';

export type ShowcaseCardLayout = 'grid' | 'compact_list';

export type ClientDashboardSectionId =
  | 'countdown'
  | 'shortcuts'
  | 'loyalty'
  | 'rules'
  | 'reactivation';

export type ClientExperienceSectionKey =
  | 'loyalty_config'
  | 'retention_and_booking_config'
  | 'showcase_and_dashboard_config'
  | 'all';

export interface LoyaltyExperienceConfig {
  readonly is_authorized_for_clients: boolean;
  readonly title: string;
  readonly subtitle: string;
  readonly target_appointments: number;
  readonly reward_description: string;
  readonly rules_text: string;
  readonly stamp_label: string;
  readonly visual_style: LoyaltyVisualStyle;
  readonly show_on_client_dashboard: boolean;
  readonly show_in_client_settings: boolean;
  readonly show_points_history: boolean;
  readonly auto_notify_bot_on_earn: boolean;
  readonly auto_notify_bot_on_reward: boolean;
}

export interface MissedDeadlineQueueConfig {
  readonly enabled: boolean;
  readonly show_rule_banner_to_client: boolean;
  readonly banner_title: string;
  readonly banner_message: string;
  readonly button_label: string;
  readonly allow_self_rebook_in_queue: boolean;
  readonly custom_bot_message: string;
}

export interface ManualBookingDisplayConfig {
  readonly show_origin_badge_to_client: boolean;
  readonly badge_label: string;
  readonly show_late_tolerance_notice: boolean;
  readonly custom_notice_text: string;
  readonly custom_bot_intro: string;
}

export interface ReactivationExperienceConfig {
  readonly inactivity_days_threshold: number;
  readonly show_welcome_back_banner_to_client: boolean;
  readonly banner_title: string;
  readonly banner_message: string;
  readonly cta_button_label: string;
  readonly default_bot_subject: string;
  readonly default_bot_message: string;
}

export interface RetentionAndBookingConfig {
  readonly missed_deadline_queue: MissedDeadlineQueueConfig;
  readonly manual_booking_display: ManualBookingDisplayConfig;
  readonly reactivation: ReactivationExperienceConfig;
}

export interface ShowcaseExperienceConfig {
  readonly hero_title: string;
  readonly hero_subtitle: string;
  readonly announcement_enabled: boolean;
  readonly announcement_text: string;
  readonly show_category_pills: boolean;
  readonly show_featured_section: boolean;
  readonly show_prices: boolean;
  readonly show_duration: boolean;
  readonly show_service_description: boolean;
  readonly show_media_carousel: boolean;
  readonly show_video_media: boolean;
  readonly show_public_reviews: boolean;
  readonly cta_button_label: string;
  readonly card_layout: ShowcaseCardLayout;
}

export interface MediaExperienceConfig {
  readonly allow_carousel_autoplay: boolean;
  readonly max_photos_per_service_display: number;
  readonly show_portfolio_gallery: boolean;
  readonly show_media_captions: boolean;
}

export interface ClientDashboardShortcutsConfig {
  readonly book: boolean;
  readonly appointments: boolean;
  readonly payments: boolean;
  readonly messages: boolean;
}

export interface ClientDashboardExperienceConfig {
  readonly welcome_title_template: string;
  readonly welcome_subtitle: string;
  readonly show_next_appointment_countdown: boolean;
  readonly show_quick_shortcuts: boolean;
  readonly shortcuts_enabled: ClientDashboardShortcutsConfig;
  readonly show_loyalty_card: boolean;
  readonly show_pending_reviews_prompt: boolean;
  readonly show_studio_rules_card: boolean;
  readonly studio_rules_custom_text: string;
  readonly sections_order: readonly ClientDashboardSectionId[];
}

export interface ShowcaseAndDashboardConfig {
  readonly showcase: ShowcaseExperienceConfig;
  readonly media: MediaExperienceConfig;
  readonly client_dashboard: ClientDashboardExperienceConfig;
}

export interface ClientExperienceConfig {
  readonly loyalty_config: LoyaltyExperienceConfig;
  readonly retention_and_booking_config: RetentionAndBookingConfig;
  readonly showcase_and_dashboard_config: ShowcaseAndDashboardConfig;
}

export const ALL_CLIENT_DASHBOARD_SECTIONS: readonly ClientDashboardSectionId[] = [
  'countdown',
  'shortcuts',
  'loyalty',
  'rules',
  'reactivation',
] as const;

export const DEFAULT_LOYALTY_EXPERIENCE_CONFIG: LoyaltyExperienceConfig = {
  is_authorized_for_clients: false,
  title: 'Fidelidade VIP',
  subtitle: 'Acumule atendimentos e ganhe benefícios exclusivos',
  target_appointments: 5,
  reward_description: '1 benefício especial definido pelo estúdio',
  rules_text: 'Cada atendimento concluído gera 1 carimbo no seu cartão digital.',
  stamp_label: 'Atendimento',
  visual_style: 'stamps_gold',
  show_on_client_dashboard: true,
  show_in_client_settings: true,
  show_points_history: true,
  auto_notify_bot_on_earn: true,
  auto_notify_bot_on_reward: true,
};

export const DEFAULT_RETENTION_BOOKING_CONFIG: RetentionAndBookingConfig = {
  missed_deadline_queue: {
    enabled: true,
    show_rule_banner_to_client: true,
    banner_title: 'Prazo de cancelamento encerrado',
    banner_message:
      'Seu horário anterior saiu do prazo permitido. Escolha abaixo um novo horário pela fila do estúdio.',
    button_label: 'Escolher novo horário na fila',
    allow_self_rebook_in_queue: true,
    custom_bot_message:
      'Seu novo agendamento pela fila de perda de prazo foi confirmado.',
  },
  manual_booking_display: {
    show_origin_badge_to_client: true,
    badge_label: 'Agendado pelo estúdio',
    show_late_tolerance_notice: true,
    custom_notice_text:
      'Agendamento registrado diretamente pela equipe do estúdio. Confira o horário e a tolerância de atraso.',
    custom_bot_intro:
      'Conforme combinamos, registramos o seu agendamento no sistema.',
  },
  reactivation: {
    inactivity_days_threshold: 30,
    show_welcome_back_banner_to_client: true,
    banner_title: 'Sentimos sua falta por aqui!',
    banner_message:
      'Que tal reservar seu próximo horário e manter suas unhas impecáveis?',
    cta_button_label: 'Agendar retorno',
    default_bot_subject: 'Sentimos sua falta no estúdio Mariane Quintiliano',
    default_bot_message:
      'Olá, {nome_cliente}! Já faz um tempinho desde o seu último atendimento. Acesse o portal e escolha o melhor horário para o seu retorno.',
  },
};

export const DEFAULT_SHOWCASE_DASHBOARD_CONFIG: ShowcaseAndDashboardConfig = {
  showcase: {
    hero_title: 'Mariane Quintiliano',
    hero_subtitle: 'Nail Designer e Estética',
    announcement_enabled: false,
    announcement_text: '',
    show_category_pills: true,
    show_featured_section: true,
    show_prices: true,
    show_duration: true,
    show_service_description: true,
    show_media_carousel: true,
    show_video_media: true,
    show_public_reviews: true,
    cta_button_label: 'Agendar Atendimento',
    card_layout: 'grid',
  },
  media: {
    allow_carousel_autoplay: false,
    max_photos_per_service_display: 5,
    show_portfolio_gallery: true,
    show_media_captions: true,
  },
  client_dashboard: {
    welcome_title_template: 'Olá, {primeiro_nome}!',
    welcome_subtitle: 'Acompanhe seus agendamentos e novidades do estúdio',
    show_next_appointment_countdown: true,
    show_quick_shortcuts: true,
    shortcuts_enabled: {
      book: true,
      appointments: true,
      payments: true,
      messages: true,
    },
    show_loyalty_card: true,
    show_pending_reviews_prompt: true,
    show_studio_rules_card: true,
    studio_rules_custom_text:
      'Chegue com tranquilidade e respeite o prazo de cancelamento e tolerância de atraso do estúdio.',
    sections_order: [...ALL_CLIENT_DASHBOARD_SECTIONS],
  },
};

export const DEFAULT_CLIENT_EXPERIENCE_CONFIG: ClientExperienceConfig = {
  loyalty_config: DEFAULT_LOYALTY_EXPERIENCE_CONFIG,
  retention_and_booking_config: DEFAULT_RETENTION_BOOKING_CONFIG,
  showcase_and_dashboard_config: DEFAULT_SHOWCASE_DASHBOARD_CONFIG,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asString(value: unknown, fallback: string, maxLen = 500): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s*&\s*/g, ' e ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function asOptionalString(value: unknown, fallback: string, maxLen = 500): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/\s*&\s*/g, ' e ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function asInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeDashboardSectionsOrder(
  raw: unknown,
): ClientDashboardSectionId[] {
  const validSet = new Set<ClientDashboardSectionId>(ALL_CLIENT_DASHBOARD_SECTIONS);
  const result: ClientDashboardSectionId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        typeof item === 'string' &&
        validSet.has(item as ClientDashboardSectionId) &&
        !result.includes(item as ClientDashboardSectionId)
      ) {
        result.push(item as ClientDashboardSectionId);
      }
    }
  }
  for (const fallbackSection of ALL_CLIENT_DASHBOARD_SECTIONS) {
    if (!result.includes(fallbackSection)) {
      result.push(fallbackSection);
    }
  }
  return result;
}

export function normalizeClientExperienceConfig(
  raw: unknown,
): ClientExperienceConfig {
  const root = isRecord(raw) ? raw : {};
  const rawLoyalty = isRecord(root.loyalty_config) ? root.loyalty_config : {};
  const rawRetention = isRecord(root.retention_and_booking_config)
    ? root.retention_and_booking_config
    : {};
  const rawShowcaseDash = isRecord(root.showcase_and_dashboard_config)
    ? root.showcase_and_dashboard_config
    : {};

  const rawMissed = isRecord(rawRetention.missed_deadline_queue)
    ? rawRetention.missed_deadline_queue
    : {};
  const rawManual = isRecord(rawRetention.manual_booking_display)
    ? rawRetention.manual_booking_display
    : {};
  const rawReactivation = isRecord(rawRetention.reactivation)
    ? rawRetention.reactivation
    : {};

  const rawShowcase = isRecord(rawShowcaseDash.showcase)
    ? rawShowcaseDash.showcase
    : {};
  const rawMedia = isRecord(rawShowcaseDash.media) ? rawShowcaseDash.media : {};
  const rawDash = isRecord(rawShowcaseDash.client_dashboard)
    ? rawShowcaseDash.client_dashboard
    : {};
  const rawShortcuts = isRecord(rawDash.shortcuts_enabled)
    ? rawDash.shortcuts_enabled
    : {};

  const visualStyleRaw = rawLoyalty.visual_style;
  const visualStyle: LoyaltyVisualStyle =
    visualStyleRaw === 'progress_bar' || visualStyleRaw === 'minimal_card'
      ? visualStyleRaw
      : 'stamps_gold';

  const cardLayoutRaw = rawShowcase.card_layout;
  const cardLayout: ShowcaseCardLayout =
    cardLayoutRaw === 'compact_list' ? 'compact_list' : 'grid';

  return {
    loyalty_config: {
      is_authorized_for_clients: asBool(
        rawLoyalty.is_authorized_for_clients,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.is_authorized_for_clients,
      ),
      title:
        asString(rawLoyalty.title, DEFAULT_LOYALTY_EXPERIENCE_CONFIG.title, 80) ||
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.title,
      subtitle: asOptionalString(
        rawLoyalty.subtitle,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.subtitle,
        180,
      ),
      target_appointments: asInt(
        rawLoyalty.target_appointments,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.target_appointments,
        2,
        20,
      ),
      reward_description:
        asString(
          rawLoyalty.reward_description,
          DEFAULT_LOYALTY_EXPERIENCE_CONFIG.reward_description,
          220,
        ) || DEFAULT_LOYALTY_EXPERIENCE_CONFIG.reward_description,
      rules_text: asOptionalString(
        rawLoyalty.rules_text,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.rules_text,
        400,
      ),
      stamp_label:
        asString(
          rawLoyalty.stamp_label,
          DEFAULT_LOYALTY_EXPERIENCE_CONFIG.stamp_label,
          40,
        ) || DEFAULT_LOYALTY_EXPERIENCE_CONFIG.stamp_label,
      visual_style: visualStyle,
      show_on_client_dashboard: asBool(
        rawLoyalty.show_on_client_dashboard,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.show_on_client_dashboard,
      ),
      show_in_client_settings: asBool(
        rawLoyalty.show_in_client_settings,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.show_in_client_settings,
      ),
      show_points_history: asBool(
        rawLoyalty.show_points_history,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.show_points_history,
      ),
      auto_notify_bot_on_earn: asBool(
        rawLoyalty.auto_notify_bot_on_earn,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.auto_notify_bot_on_earn,
      ),
      auto_notify_bot_on_reward: asBool(
        rawLoyalty.auto_notify_bot_on_reward,
        DEFAULT_LOYALTY_EXPERIENCE_CONFIG.auto_notify_bot_on_reward,
      ),
    },
    retention_and_booking_config: {
      missed_deadline_queue: {
        enabled: asBool(
          rawMissed.enabled,
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.enabled,
        ),
        show_rule_banner_to_client: asBool(
          rawMissed.show_rule_banner_to_client,
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue
            .show_rule_banner_to_client,
        ),
        banner_title:
          asString(
            rawMissed.banner_title,
            DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.banner_title,
            120,
          ) ||
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.banner_title,
        banner_message:
          asString(
            rawMissed.banner_message,
            DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.banner_message,
            320,
          ) ||
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.banner_message,
        button_label:
          asString(
            rawMissed.button_label,
            DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.button_label,
            80,
          ) ||
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue.button_label,
        allow_self_rebook_in_queue: asBool(
          rawMissed.allow_self_rebook_in_queue,
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue
            .allow_self_rebook_in_queue,
        ),
        custom_bot_message: asOptionalString(
          rawMissed.custom_bot_message,
          DEFAULT_RETENTION_BOOKING_CONFIG.missed_deadline_queue
            .custom_bot_message,
          360,
        ),
      },
      manual_booking_display: {
        show_origin_badge_to_client: asBool(
          rawManual.show_origin_badge_to_client,
          DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display
            .show_origin_badge_to_client,
        ),
        badge_label:
          asString(
            rawManual.badge_label,
            DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display.badge_label,
            60,
          ) ||
          DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display.badge_label,
        show_late_tolerance_notice: asBool(
          rawManual.show_late_tolerance_notice,
          DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display
            .show_late_tolerance_notice,
        ),
        custom_notice_text: asOptionalString(
          rawManual.custom_notice_text,
          DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display
            .custom_notice_text,
          320,
        ),
        custom_bot_intro: asOptionalString(
          rawManual.custom_bot_intro,
          DEFAULT_RETENTION_BOOKING_CONFIG.manual_booking_display
            .custom_bot_intro,
          320,
        ),
      },
      reactivation: {
        inactivity_days_threshold: asInt(
          rawReactivation.inactivity_days_threshold,
          DEFAULT_RETENTION_BOOKING_CONFIG.reactivation
            .inactivity_days_threshold,
          1,
          3650,
        ),
        show_welcome_back_banner_to_client: asBool(
          rawReactivation.show_welcome_back_banner_to_client,
          DEFAULT_RETENTION_BOOKING_CONFIG.reactivation
            .show_welcome_back_banner_to_client,
        ),
        banner_title:
          asString(
            rawReactivation.banner_title,
            DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.banner_title,
            120,
          ) || DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.banner_title,
        banner_message:
          asString(
            rawReactivation.banner_message,
            DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.banner_message,
            320,
          ) || DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.banner_message,
        cta_button_label:
          asString(
            rawReactivation.cta_button_label,
            DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.cta_button_label,
            60,
          ) || DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.cta_button_label,
        default_bot_subject:
          asString(
            rawReactivation.default_bot_subject,
            DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.default_bot_subject,
            140,
          ) || DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.default_bot_subject,
        default_bot_message:
          asString(
            rawReactivation.default_bot_message,
            DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.default_bot_message,
            500,
          ) || DEFAULT_RETENTION_BOOKING_CONFIG.reactivation.default_bot_message,
      },
    },
    showcase_and_dashboard_config: {
      showcase: {
        hero_title:
          asString(
            rawShowcase.hero_title,
            DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.hero_title,
            100,
          ) || DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.hero_title,
        hero_subtitle: asOptionalString(
          rawShowcase.hero_subtitle,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.hero_subtitle,
          200,
        ),
        announcement_enabled: asBool(
          rawShowcase.announcement_enabled,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.announcement_enabled,
        ),
        announcement_text: asOptionalString(
          rawShowcase.announcement_text,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.announcement_text,
          240,
        ),
        show_category_pills: asBool(
          rawShowcase.show_category_pills,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_category_pills,
        ),
        show_featured_section: asBool(
          rawShowcase.show_featured_section,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_featured_section,
        ),
        show_prices: asBool(
          rawShowcase.show_prices,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_prices,
        ),
        show_duration: asBool(
          rawShowcase.show_duration,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_duration,
        ),
        show_service_description: asBool(
          rawShowcase.show_service_description,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_service_description,
        ),
        show_media_carousel: asBool(
          rawShowcase.show_media_carousel,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_media_carousel,
        ),
        show_video_media: asBool(
          rawShowcase.show_video_media,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_video_media,
        ),
        show_public_reviews: asBool(
          rawShowcase.show_public_reviews,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.show_public_reviews,
        ),
        cta_button_label:
          asString(
            rawShowcase.cta_button_label,
            DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.cta_button_label,
            60,
          ) || DEFAULT_SHOWCASE_DASHBOARD_CONFIG.showcase.cta_button_label,
        card_layout: cardLayout,
      },
      media: {
        allow_carousel_autoplay: asBool(
          rawMedia.allow_carousel_autoplay,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.media.allow_carousel_autoplay,
        ),
        max_photos_per_service_display: asInt(
          rawMedia.max_photos_per_service_display,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.media
            .max_photos_per_service_display,
          1,
          12,
        ),
        show_portfolio_gallery: asBool(
          rawMedia.show_portfolio_gallery,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.media.show_portfolio_gallery,
        ),
        show_media_captions: asBool(
          rawMedia.show_media_captions,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.media.show_media_captions,
        ),
      },
      client_dashboard: {
        welcome_title_template:
          asString(
            rawDash.welcome_title_template,
            DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
              .welcome_title_template,
            120,
          ) ||
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .welcome_title_template,
        welcome_subtitle: asOptionalString(
          rawDash.welcome_subtitle,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard.welcome_subtitle,
          200,
        ),
        show_next_appointment_countdown: asBool(
          rawDash.show_next_appointment_countdown,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .show_next_appointment_countdown,
        ),
        show_quick_shortcuts: asBool(
          rawDash.show_quick_shortcuts,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .show_quick_shortcuts,
        ),
        shortcuts_enabled: {
          book: asBool(rawShortcuts.book, true),
          appointments: asBool(rawShortcuts.appointments, true),
          payments: asBool(rawShortcuts.payments, true),
          messages: asBool(rawShortcuts.messages, true),
        },
        show_loyalty_card: asBool(
          rawDash.show_loyalty_card,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard.show_loyalty_card,
        ),
        show_pending_reviews_prompt: asBool(
          rawDash.show_pending_reviews_prompt,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .show_pending_reviews_prompt,
        ),
        show_studio_rules_card: asBool(
          rawDash.show_studio_rules_card,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .show_studio_rules_card,
        ),
        studio_rules_custom_text: asOptionalString(
          rawDash.studio_rules_custom_text,
          DEFAULT_SHOWCASE_DASHBOARD_CONFIG.client_dashboard
            .studio_rules_custom_text,
          360,
        ),
        sections_order: normalizeDashboardSectionsOrder(rawDash.sections_order),
      },
    },
  };
}

export function formatWelcomeTitleTemplate(
  template: string,
  fullName: string | null | undefined,
): string {
  const firstName =
    (fullName ?? '')
      .trim()
      .split(/\s+/)
      .find((part) => part.length > 0) || 'Cliente';
  const safeTemplate = (template || 'Olá, {primeiro_nome}!').replace(
    /\s*&\s*/g,
    ' e ',
  );
  return safeTemplate
    .replace(/\{primeiro_nome\}/gi, firstName)
    .replace(/\{nome_cliente\}/gi, fullName?.trim() || firstName);
}

export function formatReactivationTemplate(
  template: string,
  fullName: string | null | undefined,
): string {
  const firstName =
    (fullName ?? '')
      .trim()
      .split(/\s+/)
      .find((part) => part.length > 0) || 'Cliente';
  const safeFullName = fullName?.trim() || firstName;
  return (template || '')
    .replace(/\s*&\s*/g, ' e ')
    .replace(/\{primeiro_nome\}/gi, firstName)
    .replace(/\{nome_cliente\}/gi, safeFullName);
}

export function computeDaysSinceIsoDate(
  isoDateOrTimestamp: string | null | undefined,
  referenceNowMs: number = Date.now(),
): number | null {
  if (!isoDateOrTimestamp || typeof isoDateOrTimestamp !== 'string') {
    return null;
  }
  const normalized = isoDateOrTimestamp.trim();
  if (!normalized) return null;
  const parsed =
    /^\d{4}-\d{2}-\d{2}$/.test(normalized)
      ? Date.parse(`${normalized}T12:00:00Z`)
      : Date.parse(normalized);
  if (Number.isNaN(parsed)) return null;
  const diffMs = referenceNowMs - parsed;
  if (diffMs <= 0) return 0;
  return Math.floor(diffMs / 86_400_000);
}

export function isClientInactiveByThreshold(
  lastCompletedDate: string | null | undefined,
  thresholdDays: number,
  referenceNowMs: number = Date.now(),
): { readonly inactive: boolean; readonly daysSinceLastVisit: number | null } {
  const safeThreshold = Math.max(1, Math.round(thresholdDays || 30));
  const days = computeDaysSinceIsoDate(lastCompletedDate, referenceNowMs);
  if (days === null) {
    return { inactive: false, daysSinceLastVisit: null };
  }
  return {
    inactive: days >= safeThreshold,
    daysSinceLastVisit: days,
  };
}

export function isLoyaltyVisibleOnClientDashboard(
  config: ClientExperienceConfig,
  serverAuthorized?: boolean,
): boolean {
  if (!config.loyalty_config.is_authorized_for_clients) return false;
  if (serverAuthorized === false) return false;
  return (
    config.loyalty_config.show_on_client_dashboard &&
    config.showcase_and_dashboard_config.client_dashboard.show_loyalty_card
  );
}

export function isLoyaltyVisibleInClientSettings(
  config: ClientExperienceConfig,
  serverAuthorized?: boolean,
): boolean {
  if (!config.loyalty_config.is_authorized_for_clients) return false;
  if (serverAuthorized === false) return false;
  return config.loyalty_config.show_in_client_settings;
}

export function isManualBookingOrigin(
  bookingOrigin: string | null | undefined,
): boolean {
  return (
    bookingOrigin === 'admin_manual_booking' ||
    bookingOrigin === 'admin_manual' ||
    bookingOrigin === 'admin_for_registered'
  );
}

export function moveSectionInOrder(
  order: readonly ClientDashboardSectionId[],
  sectionId: ClientDashboardSectionId,
  direction: 'up' | 'down',
): ClientDashboardSectionId[] {
  const normalized = normalizeDashboardSectionsOrder(order);
  const idx = normalized.indexOf(sectionId);
  if (idx < 0) return normalized;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= normalized.length) return normalized;
  const copy = [...normalized];
  const [moved] = copy.splice(idx, 1);
  copy.splice(targetIdx, 0, moved);
  return copy;
}

function escapeCsvCell(value: unknown): string {
  const raw =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const safe = raw.replace(/\r?\n/g, ' ');
  if (/[",;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildClientUserDataCsv(data: Record<string, unknown>): string {
  const lines: string[] = ['Secao;Campo_ou_Item;Detalhes;Data'];
  const profile = isRecord(data.profile) ? data.profile : {};
  for (const [k, v] of Object.entries(profile)) {
    lines.push(
      ['Perfil', k, v, profile.created_at ?? ''].map(escapeCsvCell).join(';'),
    );
  }

  const pushArray = (
    sectionName: string,
    items: unknown,
    describe: (item: Record<string, unknown>) => [string, string, string],
  ) => {
    if (!Array.isArray(items)) return;
    for (const entry of items) {
      if (!isRecord(entry)) continue;
      const [label, detail, date] = describe(entry);
      lines.push(
        [sectionName, label, detail, date].map(escapeCsvCell).join(';'),
      );
    }
  };

  pushArray('Agendamentos', data.appointments, (a) => [
    String(a.service_name ?? a.serviceName ?? 'Atendimento'),
    `Status: ${String(a.status ?? '')} | Valor: ${String(a.price ?? '')}`,
    String(a.appointment_date ?? a.scheduledDate ?? ''),
  ]);
  pushArray('Pagamentos', data.payments, (p) => [
    String(p.service_name ?? p.serviceName ?? 'Pagamento'),
    `Pago: ${String(p.amount_paid ?? p.amountPaid ?? 0)} | Metodo: ${String(p.payment_method ?? p.method ?? '')}`,
    String(p.paid_at ?? p.paidAt ?? ''),
  ]);
  pushArray('Avaliacoes', data.reviews, (r) => [
    `Nota ${String(r.rating ?? '')}/5`,
    String(r.comment ?? r.testimonial ?? ''),
    String(r.created_at ?? r.createdAt ?? ''),
  ]);
  pushArray('Fidelidade', data.loyalty_transactions, (l) => [
    String(l.transaction_type ?? 'movimento'),
    `Pontos: ${String(l.points ?? 0)} | ${String(l.notes ?? '')}`,
    String(l.created_at ?? ''),
  ]);
  pushArray('Consentimentos', data.consent_records ?? data.consents, (c) => [
    String(c.terms_version ?? c.termsVersion ?? 'LGPD'),
    String(c.consent_given ?? c.consentGiven ?? true),
    String(c.consented_at ?? c.consentedAt ?? ''),
  ]);

  return `\uFEFF${lines.join('\n')}`;
}
