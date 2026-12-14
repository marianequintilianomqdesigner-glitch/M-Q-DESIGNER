import {
  computeLoyaltyProgress,
  type LoyaltyCompletedAppointmentInput,
  type LoyaltyProgressSummary,
} from './loyaltyPrivacy.ts';
import {
  escapeCsvCell,
  type ConsolidatedReportSummary,
} from './reportsAnalytics.ts';
import { formatDateBR, getManausIsoDate } from './scheduling.ts';

/**
 * Modos de público-alvo (ESTRITAMENTE ADMINISTRATIVOS — jamais expostos ao cliente):
 * - disabled: desativado / oculto para todos os clientes
 * - all: liberado para todos os clientes cadastrados
 * - vip_frequent: liberado apenas para clientes VIP / mais frequentes (critério interno do admin)
 * - custom: liberado apenas para clientes selecionados individualmente pelo admin
 */
export type AudienceMode = 'disabled' | 'all' | 'vip_frequent' | 'custom';

export type AdminClientTier = 'vip' | 'frequent' | 'regular';

export type CampaignDiscountType = 'percent' | 'fixed' | 'gift';

export interface AudienceTargetingRule {
  readonly isActive: boolean;
  readonly audienceMode: AudienceMode;
  readonly vipMinCompletedAppointments: number;
  readonly vipMinTotalSpent: number;
  readonly allowedClientIds: readonly string[];
}

export interface LoyaltyProgramConfig {
  readonly isEnabled: boolean;
  readonly title: string;
  readonly stampsRequired: number;
  readonly rewardDescription: string;
  readonly audienceMode: AudienceMode;
  readonly vipMinCompletedAppointments: number;
  readonly vipMinTotalSpent: number;
  readonly allowedClientIds: readonly string[];
  readonly updatedAt: string;
}

export interface PromotionalCampaignRecord {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly couponCode: string;
  readonly discountType: CampaignDiscountType;
  readonly discountValue: number;
  readonly benefitLabel: string;
  readonly isActive: boolean;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly usageLimit: number | null;
  readonly usedCount: number;
  readonly audienceMode: AudienceMode;
  readonly vipMinCompletedAppointments: number;
  readonly vipMinTotalSpent: number;
  readonly allowedClientIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LoyaltyRedemptionRecord {
  readonly id: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly voucherCode: string;
  readonly rewardDescription: string;
  readonly stampsConsumed: number;
  readonly notes: string;
  readonly redeemedAt: string;
}

/** Métricas internas do cliente — uso EXCLUSIVO do Portal Administrativo. */
export interface AdminClientLoyaltyMetrics {
  readonly clientId: string;
  readonly fullName: string;
  readonly phone: string;
  readonly completedAppointments: number;
  readonly totalSpent: number;
  readonly lastVisitDate: string | null;
  readonly redeemedCount: number;
  readonly tier: AdminClientTier;
}

/** Payload público seguro enviado ao Portal do Cliente (ZERO metadados de VIP/público-alvo). */
export interface PublicClientPromotion {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly couponCode: string;
  readonly discountType: CampaignDiscountType;
  readonly discountValue: number;
  readonly benefitLabel: string;
  readonly endsAt: string | null;
}

export interface PublicClientLoyaltyResponse {
  readonly loyaltyAuthorized: boolean;
  readonly programTitle: string | null;
  readonly progress: LoyaltyProgressSummary | null;
  readonly promotions: readonly PublicClientPromotion[];
}

export interface AdminReviewItem {
  readonly id: string;
  readonly appointmentId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly rating: number;
  readonly testimonial: string;
  readonly isPublished: boolean;
  readonly createdAt: string;
}

export interface AdminReviewsSummary {
  readonly totalReviews: number;
  readonly publishedCount: number;
  readonly hiddenCount: number;
  readonly averageRating: number;
  readonly distribution: readonly {
    readonly stars: number;
    readonly count: number;
    readonly pct: number;
  }[];
  readonly topRatedServices: readonly {
    readonly serviceName: string;
    readonly averageRating: number;
    readonly count: number;
  }[];
}

export interface BusinessGoalRecord {
  readonly monthKey: string; // YYYY-MM
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
  readonly notes: string;
  readonly updatedAt: string;
}

export interface MonthlyGoalProgressSummary {
  readonly monthKey: string;
  readonly revenueGoal: number;
  readonly appointmentsGoal: number;
  readonly realizedRevenue: number;
  readonly forecastedUpcomingRevenue: number;
  readonly projectedTotalRevenue: number;
  readonly revenueProgressPct: number;
  readonly projectedRevenuePct: number;
  readonly remainingRevenueToGoal: number;
  readonly completedAppointments: number;
  readonly upcomingConfirmedAppointments: number;
  readonly projectedTotalAppointments: number;
  readonly appointmentsProgressPct: number;
  readonly projectedAppointmentsPct: number;
  readonly remainingAppointmentsToGoal: number;
  readonly previousMonthKey: string;
  readonly previousMonthRevenue: number;
  readonly previousMonthCompletedAppointments: number;
  readonly revenueDeltaVsPreviousPct: number | null;
  readonly appointmentsDeltaVsPreviousPct: number | null;
}

export const AUDIENCE_MODE_LABELS: Record<AudienceMode, string> = {
  disabled: 'Desativado (oculto para clientes)',
  all: 'Todos os clientes cadastrados',
  vip_frequent: 'Clientes VIP e mais frequentes',
  custom: 'Clientes personalizados (seleção manual)',
};

export const ADMIN_CLIENT_TIER_LABELS: Record<AdminClientTier, string> = {
  vip: 'VIP',
  frequent: 'Frequente',
  regular: 'Regular',
};

/**
 * Por padrão, o Cartão Fidelidade Digital nasce DESATIVADO até que o administrador
 * configure e autorize explicitamente a exibição no Portal Administrativo.
 */
export const DEFAULT_LOYALTY_PROGRAM_CONFIG: LoyaltyProgramConfig = {
  isEnabled: false,
  title: 'Cartão Fidelidade Digital',
  stampsRequired: 5,
  rewardDescription:
    'Hidratação de Cutículas Premium ou 15% de benefício no próximo atendimento',
  audienceMode: 'disabled',
  vipMinCompletedAppointments: 3,
  vipMinTotalSpent: 300,
  allowedClientIds: [],
  updatedAt: '',
};

export function sanitizeAudienceMode(raw: unknown): AudienceMode {
  if (
    raw === 'disabled' ||
    raw === 'all' ||
    raw === 'vip_frequent' ||
    raw === 'custom'
  ) {
    return raw;
  }
  return 'disabled';
}

export function sanitizeLoyaltyProgramConfig(
  raw: unknown,
): LoyaltyProgramConfig {
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const isEnabled = Boolean(obj.isEnabled);
  const rawMode = sanitizeAudienceMode(obj.audienceMode);
  const audienceMode: AudienceMode = !isEnabled
    ? 'disabled'
    : rawMode === 'disabled'
      ? 'all'
      : rawMode;

  const title =
    typeof obj.title === 'string' && obj.title.trim().length >= 2
      ? obj.title.trim().slice(0, 80)
      : DEFAULT_LOYALTY_PROGRAM_CONFIG.title;

  const stampsRequired = Math.max(
    2,
    Math.min(20, Math.trunc(Number(obj.stampsRequired) || 5)),
  );

  const rewardDescription =
    typeof obj.rewardDescription === 'string' &&
    obj.rewardDescription.trim().length >= 3
      ? obj.rewardDescription.trim().slice(0, 200)
      : DEFAULT_LOYALTY_PROGRAM_CONFIG.rewardDescription;

  const vipMinCompletedAppointments = Math.max(
    1,
    Math.min(100, Math.trunc(Number(obj.vipMinCompletedAppointments) || 3)),
  );

  const vipMinTotalSpent = Math.max(
    0,
    Math.round((Number(obj.vipMinTotalSpent) || 0) * 100) / 100,
  );

  const allowedClientIds = Array.isArray(obj.allowedClientIds)
    ? Array.from(
        new Set(
          obj.allowedClientIds
            .map((id) => String(id ?? '').trim())
            .filter((id) => id.length > 0),
        ),
      )
    : [];

  return {
    isEnabled,
    title,
    stampsRequired,
    rewardDescription,
    audienceMode,
    vipMinCompletedAppointments,
    vipMinTotalSpent,
    allowedClientIds,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
  };
}

export function formatCampaignBenefitLabel(
  discountType: CampaignDiscountType,
  discountValue: number,
  customLabel?: string,
): string {
  const trimmed = (customLabel ?? '').trim();
  if (trimmed.length > 0) return trimmed.slice(0, 120);
  const safeVal = Math.max(0, Number(discountValue) || 0);
  if (discountType === 'percent') {
    return `${Math.round(safeVal)}% de desconto`;
  }
  if (discountType === 'fixed') {
    return `R$ ${safeVal.toFixed(2).replace('.', ',')} de desconto`;
  }
  return 'Benefício especial no estúdio';
}

export function sanitizePromotionalCampaign(
  raw: unknown,
): PromotionalCampaignRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 100) : '';
  if (!id || title.length < 2) return null;

  const discountType: CampaignDiscountType =
    obj.discountType === 'percent' ||
    obj.discountType === 'fixed' ||
    obj.discountType === 'gift'
      ? obj.discountType
      : 'percent';

  const rawVal = Number(obj.discountValue);
  const discountValue =
    discountType === 'percent'
      ? Math.max(0, Math.min(100, Number.isFinite(rawVal) ? rawVal : 0))
      : discountType === 'fixed'
        ? Math.max(0, Math.round((Number.isFinite(rawVal) ? rawVal : 0) * 100) / 100)
        : 0;

  const isActive = Boolean(obj.isActive);
  const rawMode = sanitizeAudienceMode(obj.audienceMode);
  const audienceMode: AudienceMode = !isActive
    ? rawMode
    : rawMode === 'disabled'
      ? 'all'
      : rawMode;

  const couponCode =
    typeof obj.couponCode === 'string'
      ? obj.couponCode
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, '')
          .slice(0, 24)
      : '';

  const startsAt =
    typeof obj.startsAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.startsAt.trim())
      ? obj.startsAt.trim()
      : null;
  const endsAt =
    typeof obj.endsAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.endsAt.trim())
      ? obj.endsAt.trim()
      : null;

  const rawLimit =
    obj.usageLimit === null || obj.usageLimit === undefined || obj.usageLimit === ''
      ? null
      : Math.max(1, Math.trunc(Number(obj.usageLimit) || 0));

  const usedCount = Math.max(0, Math.trunc(Number(obj.usedCount) || 0));

  const vipMinCompletedAppointments = Math.max(
    1,
    Math.min(100, Math.trunc(Number(obj.vipMinCompletedAppointments) || 3)),
  );
  const vipMinTotalSpent = Math.max(
    0,
    Math.round((Number(obj.vipMinTotalSpent) || 0) * 100) / 100,
  );
  const allowedClientIds = Array.isArray(obj.allowedClientIds)
    ? Array.from(
        new Set(
          obj.allowedClientIds
            .map((cid) => String(cid ?? '').trim())
            .filter((cid) => cid.length > 0),
        ),
      )
    : [];

  return {
    id,
    title,
    description:
      typeof obj.description === 'string'
        ? obj.description.trim().slice(0, 280)
        : '',
    couponCode,
    discountType,
    discountValue,
    benefitLabel: formatCampaignBenefitLabel(
      discountType,
      discountValue,
      typeof obj.benefitLabel === 'string' ? obj.benefitLabel : undefined,
    ),
    isActive,
    startsAt,
    endsAt,
    usageLimit: rawLimit,
    usedCount,
    audienceMode,
    vipMinCompletedAppointments,
    vipMinTotalSpent,
    allowedClientIds,
    createdAt:
      typeof obj.createdAt === 'string' && obj.createdAt
        ? obj.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt
        ? obj.updatedAt
        : new Date().toISOString(),
  };
}

/**
 * Classificação interna de frequência/VIP — exibida EXCLUSIVAMENTE no Portal Administrativo.
 */
export function classifyAdminClientTier(
  completedAppointments: number,
  totalSpent: number,
  thresholds: {
    readonly vipMinCompletedAppointments?: number;
    readonly vipMinTotalSpent?: number;
  } = {},
): AdminClientTier {
  const minApts = Math.max(1, Math.trunc(thresholds.vipMinCompletedAppointments ?? 3));
  const minSpent = Math.max(0, Number(thresholds.vipMinTotalSpent ?? 300));
  if (
    completedAppointments >= minApts ||
    (minSpent > 0 && totalSpent >= minSpent)
  ) {
    return 'vip';
  }
  if (completedAppointments >= Math.max(2, Math.floor(minApts / 2))) {
    return 'frequent';
  }
  return 'regular';
}

/**
 * Avalia estritamente se um cliente está autorizado a visualizar um benefício
 * (Cartão Fidelidade ou Campanha Promocional) conforme a regra definida pelo Admin.
 */
export function isClientEligibleForAudience(
  rule: AudienceTargetingRule,
  client: {
    readonly clientId: string;
    readonly completedAppointments: number;
    readonly totalSpent: number;
  },
): boolean {
  if (!rule.isActive) return false;
  if (rule.audienceMode === 'disabled') return false;
  if (rule.audienceMode === 'all') return true;
  if (rule.audienceMode === 'custom') {
    return rule.allowedClientIds.includes(client.clientId);
  }
  if (rule.audienceMode === 'vip_frequent') {
    const meetsVisits =
      client.completedAppointments >= Math.max(1, rule.vipMinCompletedAppointments);
    const meetsSpend =
      rule.vipMinTotalSpent > 0 && client.totalSpent >= rule.vipMinTotalSpent;
    return meetsVisits || meetsSpend;
  }
  return false;
}

export function isCampaignWithinScheduleAndQuota(
  campaign: PromotionalCampaignRecord,
  todayIso: string = getManausIsoDate(),
): boolean {
  if (!campaign.isActive) return false;
  if (campaign.audienceMode === 'disabled') return false;
  if (campaign.startsAt && todayIso < campaign.startsAt) return false;
  if (campaign.endsAt && todayIso > campaign.endsAt) return false;
  if (
    campaign.usageLimit !== null &&
    campaign.usedCount >= campaign.usageLimit
  ) {
    return false;
  }
  return true;
}

/**
 * Remove explicitamente QUALQUER referência a VIP, frequência, tier ou público-alvo
 * antes de retornar o payload para o Portal do Cliente.
 */
export function toPublicClientPromotion(
  campaign: PromotionalCampaignRecord,
): PublicClientPromotion {
  return {
    id: campaign.id,
    title: campaign.title,
    description: campaign.description,
    couponCode: campaign.couponCode,
    discountType: campaign.discountType,
    discountValue: campaign.discountValue,
    benefitLabel: campaign.benefitLabel,
    endsAt: campaign.endsAt,
  };
}

/**
 * Constrói o payload sanitizado para o Portal do Cliente:
 * - Cartão Fidelidade só aparece (`loyaltyAuthorized: true`) quando autorizado pelo Admin e elegível.
 * - Campanhas/Cupons só aparecem quando ativas, dentro da validade/limite e autorizadas para o cliente.
 * - NENHUMA informação de VIP, frequência, tier ou público personalizado é incluída na saída.
 */
export function buildPublicClientLoyaltyAndPromotions(input: {
  readonly config: LoyaltyProgramConfig;
  readonly campaigns: readonly PromotionalCampaignRecord[];
  readonly clientId: string;
  readonly completedAppointments: readonly LoyaltyCompletedAppointmentInput[];
  readonly totalSpent: number;
  readonly redeemedCount?: number;
  readonly todayIso?: string;
}): PublicClientLoyaltyResponse {
  const completedCount = input.completedAppointments.filter(
    (a) => a.status === 'completed',
  ).length;
  const clientMetrics = {
    clientId: input.clientId,
    completedAppointments: completedCount,
    totalSpent: Math.max(0, Number(input.totalSpent) || 0),
  };

  const loyaltyAuthorized = isClientEligibleForAudience(
    {
      isActive: input.config.isEnabled,
      audienceMode: input.config.audienceMode,
      vipMinCompletedAppointments: input.config.vipMinCompletedAppointments,
      vipMinTotalSpent: input.config.vipMinTotalSpent,
      allowedClientIds: input.config.allowedClientIds,
    },
    clientMetrics,
  );

  const progress = loyaltyAuthorized
    ? computeLoyaltyProgress(
        input.completedAppointments,
        input.redeemedCount ?? 0,
        {
          stampsRequired: input.config.stampsRequired,
          rewardTitle: input.config.rewardDescription,
          programTitle: input.config.title,
        },
      )
    : null;

  const todayIso = input.todayIso ?? getManausIsoDate();
  const promotions = input.campaigns
    .filter(
      (campaign) =>
        isCampaignWithinScheduleAndQuota(campaign, todayIso) &&
        isClientEligibleForAudience(
          {
            isActive: campaign.isActive,
            audienceMode: campaign.audienceMode,
            vipMinCompletedAppointments: campaign.vipMinCompletedAppointments,
            vipMinTotalSpent: campaign.vipMinTotalSpent,
            allowedClientIds: campaign.allowedClientIds,
          },
          clientMetrics,
        ),
    )
    .map(toPublicClientPromotion);

  return {
    loyaltyAuthorized,
    programTitle: loyaltyAuthorized ? input.config.title : null,
    progress,
    promotions,
  };
}

/**
 * Consolida métricas gerenciais de Avaliações pós-atendimento para o Admin.
 */
export function computeAdminReviewsSummary(
  reviews: readonly AdminReviewItem[],
): AdminReviewsSummary {
  const totalReviews = reviews.length;
  const publishedCount = reviews.filter((r) => r.isPublished).length;
  const hiddenCount = totalReviews - publishedCount;
  const sum = reviews.reduce((acc, r) => acc + Math.max(1, Math.min(5, r.rating)), 0);
  const averageRating =
    totalReviews > 0 ? Math.round((sum / totalReviews) * 10) / 10 : 0;

  const distribution = [5, 4, 3, 2, 1].map((stars) => {
    const count = reviews.filter((r) => Math.round(r.rating) === stars).length;
    const pct = totalReviews > 0 ? Math.round((count / totalReviews) * 100) : 0;
    return { stars, count, pct };
  });

  const byService = new Map<string, { sum: number; count: number }>();
  for (const r of reviews) {
    const key = r.serviceName.trim() || 'Atendimento';
    const prev = byService.get(key) ?? { sum: 0, count: 0 };
    byService.set(key, { sum: prev.sum + r.rating, count: prev.count + 1 });
  }

  const topRatedServices = Array.from(byService.entries())
    .map(([serviceName, stat]) => ({
      serviceName,
      averageRating: Math.round((stat.sum / stat.count) * 10) / 10,
      count: stat.count,
    }))
    .sort((a, b) => b.averageRating - a.averageRating || b.count - a.count)
    .slice(0, 6);

  return {
    totalReviews,
    publishedCount,
    hiddenCount,
    averageRating,
    distribution,
    topRatedServices,
  };
}

export function getPreviousMonthKey(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month <= 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

export function formatMonthKeyLabelPT(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  const months = [
    'Janeiro',
    'Fevereiro',
    'Março',
    'Abril',
    'Maio',
    'Junho',
    'Julho',
    'Agosto',
    'Setembro',
    'Outubro',
    'Novembro',
    'Dezembro',
  ];
  const idx = Number(match[2]) - 1;
  return `${months[idx] ?? match[2]} de ${match[1]}`;
}

/**
 * Calcula progresso das Metas Mensais (faturamento + atendimentos), comparativo
 * com o mês anterior e projeção baseada nos agendamentos confirmados do mês.
 */
export function computeMonthlyGoalProgress(input: {
  readonly monthKey: string;
  readonly goal: BusinessGoalRecord | null;
  readonly appointments: readonly {
    readonly scheduledDate: string;
    readonly status: string;
    readonly price: number;
  }[];
  readonly payments: readonly {
    readonly paidAt: string | null;
    readonly status: string;
    readonly amountPaid: number;
  }[];
  readonly cashTransactions: readonly {
    readonly transactionDate: string;
    readonly type: 'income' | 'expense';
    readonly amount: number;
  }[];
}): MonthlyGoalProgressSummary {
  const monthKey = input.monthKey;
  const previousMonthKey = getPreviousMonthKey(monthKey);
  const revenueGoal = Math.max(0, Number(input.goal?.revenueGoal ?? 0));
  const appointmentsGoal = Math.max(
    0,
    Math.trunc(Number(input.goal?.appointmentsGoal ?? 0)),
  );

  const revenueForMonth = (targetMonth: string): number => {
    const paySum = input.payments
      .filter(
        (p) =>
          p.status === 'paid' &&
          typeof p.paidAt === 'string' &&
          p.paidAt.slice(0, 7) === targetMonth,
      )
      .reduce((acc, p) => acc + Math.max(0, Number(p.amountPaid) || 0), 0);

    const cashIncomeSum = input.cashTransactions
      .filter(
        (tx) =>
          tx.type === 'income' && tx.transactionDate.slice(0, 7) === targetMonth,
      )
      .reduce((acc, tx) => acc + Math.max(0, Number(tx.amount) || 0), 0);

    return Math.round((paySum + cashIncomeSum) * 100) / 100;
  };

  const realizedRevenue = revenueForMonth(monthKey);
  const previousMonthRevenue = revenueForMonth(previousMonthKey);

  const monthApts = input.appointments.filter(
    (a) => a.scheduledDate.slice(0, 7) === monthKey,
  );
  const completedAppointments = monthApts.filter(
    (a) => a.status === 'completed',
  ).length;

  const upcomingConfirmed = monthApts.filter(
    (a) =>
      a.status === 'confirmed' ||
      a.status === 'pending' ||
      a.status === 'in_progress',
  );
  const upcomingConfirmedAppointments = upcomingConfirmed.length;
  const forecastedUpcomingRevenue =
    Math.round(
      upcomingConfirmed.reduce(
        (acc, a) => acc + Math.max(0, Number(a.price) || 0),
        0,
      ) * 100,
    ) / 100;

  const projectedTotalRevenue =
    Math.round((realizedRevenue + forecastedUpcomingRevenue) * 100) / 100;
  const projectedTotalAppointments =
    completedAppointments + upcomingConfirmedAppointments;

  const previousMonthCompletedAppointments = input.appointments.filter(
    (a) =>
      a.scheduledDate.slice(0, 7) === previousMonthKey &&
      a.status === 'completed',
  ).length;

  const revenueProgressPct =
    revenueGoal > 0 ? Math.min(999, Math.round((realizedRevenue / revenueGoal) * 100)) : 0;
  const projectedRevenuePct =
    revenueGoal > 0
      ? Math.min(999, Math.round((projectedTotalRevenue / revenueGoal) * 100))
      : 0;

  const appointmentsProgressPct =
    appointmentsGoal > 0
      ? Math.min(999, Math.round((completedAppointments / appointmentsGoal) * 100))
      : 0;
  const projectedAppointmentsPct =
    appointmentsGoal > 0
      ? Math.min(
          999,
          Math.round((projectedTotalAppointments / appointmentsGoal) * 100),
        )
      : 0;

  const revenueDeltaVsPreviousPct =
    previousMonthRevenue > 0
      ? Math.round(
          ((realizedRevenue - previousMonthRevenue) / previousMonthRevenue) * 100,
        )
      : null;

  const appointmentsDeltaVsPreviousPct =
    previousMonthCompletedAppointments > 0
      ? Math.round(
          ((completedAppointments - previousMonthCompletedAppointments) /
            previousMonthCompletedAppointments) *
            100,
        )
      : null;

  return {
    monthKey,
    revenueGoal,
    appointmentsGoal,
    realizedRevenue,
    forecastedUpcomingRevenue,
    projectedTotalRevenue,
    revenueProgressPct,
    projectedRevenuePct,
    remainingRevenueToGoal: Math.max(
      0,
      Math.round((revenueGoal - realizedRevenue) * 100) / 100,
    ),
    completedAppointments,
    upcomingConfirmedAppointments,
    projectedTotalAppointments,
    appointmentsProgressPct,
    projectedAppointmentsPct,
    remainingAppointmentsToGoal: Math.max(
      0,
      appointmentsGoal - completedAppointments,
    ),
    previousMonthKey,
    previousMonthRevenue,
    previousMonthCompletedAppointments,
    revenueDeltaVsPreviousPct,
    appointmentsDeltaVsPreviousPct,
  };
}

/**
 * Gera exportação CSV UTF-8 com BOM (compatível com Excel pt-BR) do Relatório Consolidado.
 */
export function buildConsolidatedReportCsv(
  report: ConsolidatedReportSummary,
): string {
  const lines: string[] = [];
  const pushRow = (cells: readonly unknown[]) => {
    lines.push(cells.map(escapeCsvCell).join(';'));
  };

  pushRow([`Relatório Gerencial (${report.periodLabel}) — Mariane Quintiliano`]);
  pushRow([
    'Período',
    `${formatDateBR(report.startDate)} a ${formatDateBR(report.endDate)}`,
  ]);
  pushRow([
    'Faturamento Bruto (R$)',
    report.totalRevenue.toFixed(2).replace('.', ','),
  ]);
  pushRow([
    'Despesas (R$)',
    report.totalExpense.toFixed(2).replace('.', ','),
  ]);
  pushRow([
    'Saldo Líquido (R$)',
    report.netBalance.toFixed(2).replace('.', ','),
  ]);
  pushRow([
    'Atendimentos Concluídos',
    `${report.completedAppointments}/${report.totalAppointments} (${report.completionRatePct}%)`,
  ]);
  lines.push('');

  pushRow(['Data', 'Horário', 'Cliente', 'Serviço', 'Status', 'Valor Serviço (R$)', 'Valor Recebido (R$)']);
  for (const row of report.rows) {
    pushRow([
      formatDateBR(row.date),
      row.startTime,
      row.clientName,
      row.serviceName,
      row.statusLabel,
      Number(row.servicePrice || 0).toFixed(2).replace('.', ','),
      Number(row.amountPaid || 0).toFixed(2).replace('.', ','),
    ]);
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
