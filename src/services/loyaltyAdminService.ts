import {
  ensureAuthenticatedSupabaseSession,
  normalizePayload,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import { getSupabaseClient } from '../lib/supabase';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  classifyAdminClientTier,
  computeAdminReviewsSummary,
  computeMonthlyGoalProgress,
  DEFAULT_LOYALTY_PROGRAM_CONFIG,
  sanitizeLoyaltyProgramConfig,
  sanitizePromotionalCampaign,
  type AdminClientLoyaltyMetrics,
  type AdminReviewItem,
  type AdminReviewsSummary,
  type BusinessGoalRecord,
  type LoyaltyProgramConfig,
  type LoyaltyRedemptionRecord,
  type MonthlyGoalProgressSummary,
  type PromotionalCampaignRecord,
} from '../utils/loyaltyCampaigns';
import { getManausIsoDate } from '../utils/scheduling';
import { fetchAdminReportsData } from './reportsService';
import {
  fetchAdminGoalProgressRpc,
  redeemAdminClientLoyaltyReward,
  upsertAdminGoalRpc,
} from './clientExperienceService';

function isRpcUnavailableError(error: unknown): boolean {
  const record =
    error && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : {};
  const code = typeof record.code === 'string' ? record.code : '';
  const message =
    typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    message.includes('could not find the function') ||
    message.includes('does not exist')
  );
}

async function syncAdminLoyaltyProgramRpc(config: LoyaltyProgramConfig): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const { data, error } = await client.rpc('admin_manage_loyalty_program', {
    p_config: {
      is_authorized_for_clients: config.isEnabled,
      title: config.title,
      target_appointments: config.stampsRequired,
      reward_description: config.rewardDescription,
    },
  });
  if (error) throw new Error(error.message);
  const record =
    data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  if (record.ok === false) {
    throw new Error(
      typeof record.message === 'string' && record.message.trim()
        ? record.message
        : 'Não foi possível sincronizar a fidelidade.',
    );
  }
}

export const PREVIEW_LOYALTY_CONFIG_KEY = 'mq:preview:loyalty-config:v1';
export const PREVIEW_PROMOTIONS_KEY = 'mq:preview:promotions:v1';
export const PREVIEW_REDEMPTIONS_KEY = 'mq:preview:loyalty-redemptions:v1';
export const PREVIEW_GOALS_KEY = 'mq:preview:business-goals:v1';
export const PREVIEW_REVIEW_VISIBILITY_KEY = 'mq:preview:review-visibility:v1';
const PREVIEW_CLIENT_REVIEWS_KEY = 'mq:preview:client-reviews:v1';

export const LOYALTY_CONFIG_UPDATED_EVENT = 'mq:loyalty-config-updated';

export interface AdminLoyaltyPromotionsPayload {
  readonly config: LoyaltyProgramConfig;
  readonly campaigns: PromotionalCampaignRecord[];
  readonly redemptions: LoyaltyRedemptionRecord[];
  readonly clients: AdminClientLoyaltyMetrics[];
}

export interface AdminReviewsPayload {
  readonly reviews: AdminReviewItem[];
  readonly summary: AdminReviewsSummary;
}

export interface AdminGoalsPayload {
  readonly monthKey: string;
  readonly goal: BusinessGoalRecord | null;
  readonly goals: BusinessGoalRecord[];
  readonly progress: MonthlyGoalProgressSummary;
}

function dispatchLoyaltyUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(LOYALTY_CONFIG_UPDATED_EVENT));
}

export function loadPreviewLoyaltyConfig(): LoyaltyProgramConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_LOYALTY_PROGRAM_CONFIG };
  try {
    const raw = window.localStorage.getItem(PREVIEW_LOYALTY_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_LOYALTY_PROGRAM_CONFIG };
    return sanitizeLoyaltyProgramConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_LOYALTY_PROGRAM_CONFIG };
  }
}

function savePreviewLoyaltyConfig(config: LoyaltyProgramConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_LOYALTY_CONFIG_KEY,
      JSON.stringify(config),
    );
  } catch {
    // ignore storage quota
  }
  dispatchLoyaltyUpdated();
}

export function loadPreviewPromotions(): PromotionalCampaignRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_PROMOTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => sanitizePromotionalCampaign(item))
      .filter((item): item is PromotionalCampaignRecord => item !== null);
  } catch {
    return [];
  }
}

function savePreviewPromotions(campaigns: readonly PromotionalCampaignRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_PROMOTIONS_KEY,
      JSON.stringify(campaigns),
    );
  } catch {
    // ignore quota
  }
  dispatchLoyaltyUpdated();
}

export function loadPreviewRedemptions(): LoyaltyRedemptionRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_REDEMPTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LoyaltyRedemptionRecord[]) : [];
  } catch {
    return [];
  }
}

function savePreviewRedemptions(
  redemptions: readonly LoyaltyRedemptionRecord[],
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_REDEMPTIONS_KEY,
      JSON.stringify(redemptions),
    );
  } catch {
    // ignore quota
  }
  dispatchLoyaltyUpdated();
}

function loadPreviewGoals(): BusinessGoalRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_GOALS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BusinessGoalRecord[]) : [];
  } catch {
    return [];
  }
}

function savePreviewGoals(goals: readonly BusinessGoalRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_GOALS_KEY, JSON.stringify(goals));
  } catch {
    // ignore quota
  }
}

function loadPreviewReviewVisibility(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PREVIEW_REVIEW_VISIBILITY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

function savePreviewReviewVisibility(map: Record<string, boolean>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PREVIEW_REVIEW_VISIBILITY_KEY,
      JSON.stringify(map),
    );
  } catch {
    // ignore quota
  }
}

function buildPreviewClientsList(
  config: LoyaltyProgramConfig,
  redemptions: readonly LoyaltyRedemptionRecord[],
): AdminClientLoyaltyMetrics[] {
  const base = [
    {
      clientId: 'preview-client-1',
      fullName: 'Camila Ferreira',
      phone: '(69) 99211-4401',
      completedAppointments: 6,
      totalSpent: 1080,
      lastVisitDate: '2026-12-08',
    },
    {
      clientId: 'preview-client-2',
      fullName: 'Beatriz Almeida',
      phone: '(69) 99345-8820',
      completedAppointments: 4,
      totalSpent: 620,
      lastVisitDate: '2026-12-05',
    },
    {
      clientId: 'preview-client-3',
      fullName: 'Larissa Mendonça',
      phone: '(69) 99104-3319',
      completedAppointments: 2,
      totalSpent: 240,
      lastVisitDate: '2026-11-28',
    },
    {
      clientId: 'preview-client-4',
      fullName: 'Fernanda Costa',
      phone: '(69) 99812-0934',
      completedAppointments: 1,
      totalSpent: 150,
      lastVisitDate: '2026-11-18',
    },
  ];
  return base.map((c) => ({
    ...c,
    redeemedCount: redemptions.filter((r) => r.clientId === c.clientId).length,
    tier: classifyAdminClientTier(c.completedAppointments, c.totalSpent, {
      vipMinCompletedAppointments: config.vipMinCompletedAppointments,
      vipMinTotalSpent: config.vipMinTotalSpent,
    }),
  }));
}

function buildPreviewReviewsList(): AdminReviewItem[] {
  const visibility = loadPreviewReviewVisibility();
  const base: AdminReviewItem[] = [
    {
      id: 'preview-rev-1',
      appointmentId: 'preview-apt-rev-1',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      serviceName: 'Alongamento em Fibra de Vidro',
      scheduledDate: '2026-12-08',
      rating: 5,
      testimonial:
        'Acabamento impecável, super natural e durabilidade incrível!',
      isPublished: true,
      createdAt: '2026-12-08T18:10:00.000Z',
    },
    {
      id: 'preview-rev-2',
      appointmentId: 'preview-apt-rev-2',
      clientId: 'preview-client-2',
      clientName: 'Beatriz Almeida',
      serviceName: 'Banho de Gel Natural',
      scheduledDate: '2026-12-05',
      rating: 5,
      testimonial: 'Atendimento pontual, ambiente luxuoso e muito cuidado.',
      isPublished: true,
      createdAt: '2026-12-05T15:40:00.000Z',
    },
    {
      id: 'preview-rev-3',
      appointmentId: 'preview-apt-rev-3',
      clientId: 'preview-client-3',
      clientName: 'Larissa Mendonça',
      serviceName: 'Manutenção de Fibra de Vidro',
      scheduledDate: '2026-11-28',
      rating: 4,
      testimonial: 'Amei o brilho e o formato amendoado.',
      isPublished: true,
      createdAt: '2026-11-28T19:20:00.000Z',
    },
  ];

  // Inclui avaliações gravadas pela cliente no preview local
  let extra: AdminReviewItem[] = [];
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(PREVIEW_CLIENT_REVIEWS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          extra = parsed.map((item: Record<string, unknown>) => ({
            id: String(item.id ?? `rev-${Date.now()}`),
            appointmentId: String(item.appointmentId ?? ''),
            clientId: 'preview-client-1',
            clientName: 'Camila Ferreira',
            serviceName: String(item.serviceName ?? 'Atendimento'),
            scheduledDate: String(item.scheduledDate ?? ''),
            rating: Math.max(1, Math.min(5, Number(item.rating) || 5)),
            testimonial: String(item.testimonial ?? ''),
            isPublished: true,
            createdAt: String(item.createdAt ?? new Date().toISOString()),
          }));
        }
      }
    } catch {
      // ignore
    }
  }

  return [...extra, ...base].map((r) => ({
    ...r,
    isPublished:
      r.id in visibility
        ? visibility[r.id]
        : r.appointmentId in visibility
          ? visibility[r.appointmentId]
          : r.isPublished,
  }));
}

async function getAdminHeaders(
  sessionToken?: string | null,
  json = false,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, json);
}

export async function fetchAdminLoyaltyAndPromotions(
  sessionToken?: string | null,
): Promise<AdminLoyaltyPromotionsPayload> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const config = loadPreviewLoyaltyConfig();
    const campaigns = loadPreviewPromotions();
    const redemptions = loadPreviewRedemptions();
    const clients = buildPreviewClientsList(config, redemptions);
    return { config, campaigns, redemptions, clients };
  }

  const headers = await getAdminHeaders(sessionToken);
  const response = await fetch(
    '/api/admin/finance?resource=loyalty-promotions',
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly config?: LoyaltyProgramConfig;
    readonly campaigns?: PromotionalCampaignRecord[];
    readonly redemptions?: LoyaltyRedemptionRecord[];
    readonly clients?: AdminClientLoyaltyMetrics[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.config) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível carregar as configurações de fidelização e promoções.',
        ),
      ),
    );
  }

  return {
    config: payload.config,
    campaigns: payload.campaigns ?? [],
    redemptions: payload.redemptions ?? [],
    clients: payload.clients ?? [],
  };
}

export async function saveAdminLoyaltyConfig(
  config: LoyaltyProgramConfig,
  sessionToken?: string | null,
): Promise<LoyaltyProgramConfig> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const clean: LoyaltyProgramConfig = {
      ...sanitizeLoyaltyProgramConfig(config),
      updatedAt: new Date().toISOString(),
    };
    savePreviewLoyaltyConfig(clean);
    return clean;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'save-loyalty-config',
        config,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly config?: LoyaltyProgramConfig;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.config) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível salvar a configuração do cartão fidelidade.',
        ),
      ),
    );
  }

  const clean = payload.config;
  try {
    await syncAdminLoyaltyProgramRpc(clean);
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  dispatchLoyaltyUpdated();
  return clean;
}

export async function saveAdminPromotionalCampaign(
  campaign: Partial<PromotionalCampaignRecord>,
  sessionToken?: string | null,
): Promise<{
  readonly campaign: PromotionalCampaignRecord;
  readonly campaigns: PromotionalCampaignRecord[];
}> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const existing = loadPreviewPromotions();
    const id =
      campaign.id && campaign.id.trim().length > 0
        ? campaign.id.trim()
        : `camp-${Date.now()}`;
    const prev = existing.find((c) => c.id === id);
    const nowIso = new Date().toISOString();
    const clean = sanitizePromotionalCampaign({
      ...campaign,
      id,
      usedCount: prev ? prev.usedCount : 0,
      createdAt: prev ? prev.createdAt : nowIso,
      updatedAt: nowIso,
    });
    if (!clean) {
      throw new Error('Informe um título válido para a campanha.');
    }
    const next = [clean, ...existing.filter((c) => c.id !== clean.id)];
    savePreviewPromotions(next);
    return { campaign: clean, campaigns: next };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'save-campaign',
        campaign,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly campaign?: PromotionalCampaignRecord;
    readonly campaigns?: PromotionalCampaignRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.campaign) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível salvar a campanha promocional.',
        ),
      ),
    );
  }

  dispatchLoyaltyUpdated();
  return {
    campaign: payload.campaign,
    campaigns: payload.campaigns ?? [],
  };
}

export async function toggleAdminPromotionalCampaign(
  campaignId: string,
  isActive: boolean,
  sessionToken?: string | null,
): Promise<PromotionalCampaignRecord[]> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const existing = loadPreviewPromotions();
    const next = existing.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            isActive,
            audienceMode:
              isActive && c.audienceMode === 'disabled' ? 'all' : c.audienceMode,
            updatedAt: new Date().toISOString(),
          }
        : c,
    );
    savePreviewPromotions(next);
    return next;
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'toggle-campaign',
        campaignId,
        isActive,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly campaigns?: PromotionalCampaignRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível atualizar o status da campanha.',
        ),
      ),
    );
  }

  dispatchLoyaltyUpdated();
  return payload.campaigns ?? [];
}

export async function deleteAdminPromotionalCampaign(
  campaignId: string,
  sessionToken?: string | null,
): Promise<PromotionalCampaignRecord[]> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const next = loadPreviewPromotions().filter((c) => c.id !== campaignId);
    savePreviewPromotions(next);
    return next;
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'delete-campaign',
        campaignId,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly campaigns?: PromotionalCampaignRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(payload, 'Não foi possível excluir a campanha.'),
      ),
    );
  }

  dispatchLoyaltyUpdated();
  return payload.campaigns ?? [];
}

export async function registerAdminLoyaltyRedemption(
  input: {
    readonly clientId: string;
    readonly clientName?: string;
    readonly rewardDescription?: string;
    readonly notes?: string;
  },
  sessionToken?: string | null,
): Promise<{
  readonly redemption: LoyaltyRedemptionRecord;
  readonly redemptions: LoyaltyRedemptionRecord[];
}> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const config = loadPreviewLoyaltyConfig();
    const existing = loadPreviewRedemptions();
    const record: LoyaltyRedemptionRecord = {
      id: `red-${Date.now()}`,
      clientId: input.clientId,
      clientName: input.clientName || 'Cliente',
      voucherCode: `MQ-FID-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      rewardDescription: input.rewardDescription || config.rewardDescription,
      stampsConsumed: config.stampsRequired,
      notes: input.notes?.trim() ?? '',
      redeemedAt: new Date().toISOString(),
    };
    const next = [record, ...existing];
    savePreviewRedemptions(next);
    return { redemption: record, redemptions: next };
  }

  let rpcTransactionId: string | null = null;
  try {
    const rpcRes = await redeemAdminClientLoyaltyReward(
      input.clientId,
      input.notes ?? undefined,
    );
    rpcTransactionId = rpcRes.ok ? `red-${Date.now()}` : null;
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'register-redemption',
        clientId: input.clientId,
        rewardDescription: input.rewardDescription,
        notes: input.notes,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly redemption?: LoyaltyRedemptionRecord;
    readonly redemptions?: LoyaltyRedemptionRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.redemption) {
    if (rpcTransactionId) {
      const config = loadPreviewLoyaltyConfig();
      const record: LoyaltyRedemptionRecord = {
        id: rpcTransactionId,
        clientId: input.clientId,
        clientName: input.clientName || 'Cliente',
        voucherCode: `MQ-FID-${rpcTransactionId.slice(0, 6).toUpperCase()}`,
        rewardDescription: input.rewardDescription || config.rewardDescription,
        stampsConsumed: config.stampsRequired,
        notes: input.notes?.trim() ?? '',
        redeemedAt: new Date().toISOString(),
      };
      dispatchLoyaltyUpdated();
      return { redemption: record, redemptions: [record] };
    }
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(payload, 'Não foi possível registrar o resgate.'),
      ),
    );
  }

  dispatchLoyaltyUpdated();
  return {
    redemption: payload.redemption,
    redemptions: payload.redemptions ?? [],
  };
}

async function fetchReviewsFromTable(): Promise<AdminReviewItem[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  const { data: rows, error } = await client
    .from('reviews')
    .select('id, appointment_id, client_id, rating, comment, is_published, created_at')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error || !Array.isArray(rows) || rows.length === 0) return [];

  const appointmentIds = Array.from(
    new Set(rows.map((r) => r.appointment_id).filter((id): id is string => Boolean(id))),
  );
  const clientIds = Array.from(
    new Set(rows.map((r) => r.client_id).filter((id): id is string => Boolean(id))),
  );

  const appointmentInfo = new Map<
    string,
    { serviceName: string; scheduledDate: string }
  >();
  if (appointmentIds.length > 0) {
    const { data: aptRows } = await client
      .from('appointments')
      .select('id, service_name, appointment_date')
      .in('id', appointmentIds);
    for (const apt of aptRows ?? []) {
      appointmentInfo.set(apt.id, {
        serviceName: apt.service_name || 'Atendimento',
        scheduledDate: apt.appointment_date ?? '',
      });
    }
  }

  const clientNames = new Map<string, string>();
  if (clientIds.length > 0) {
    const { data: profileRows } = await client
      .from('profiles')
      .select('id, full_name')
      .in('id', clientIds);
    for (const profile of profileRows ?? []) {
      clientNames.set(profile.id, profile.full_name || 'Cliente');
    }
  }

  return rows.map((row) => {
    const apt = appointmentInfo.get(row.appointment_id);
    return {
      id: row.id,
      appointmentId: row.appointment_id,
      clientId: row.client_id ?? '',
      clientName: (row.client_id && clientNames.get(row.client_id)) || 'Cliente',
      serviceName: apt?.serviceName || 'Atendimento',
      scheduledDate: apt?.scheduledDate || '',
      rating: Math.max(1, Math.min(5, Number(row.rating) || 5)),
      testimonial: row.comment ?? '',
      isPublished: Boolean(row.is_published),
      createdAt: row.created_at,
    };
  });
}

export async function fetchAdminReviews(
  sessionToken?: string | null,
): Promise<AdminReviewsPayload> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const reviews = buildPreviewReviewsList();
    return {
      reviews,
      summary: computeAdminReviewsSummary(reviews),
    };
  }

  let tableReviews: AdminReviewItem[] = [];
  try {
    tableReviews = await fetchReviewsFromTable();
  } catch {
    tableReviews = [];
  }

  const headers = await getAdminHeaders(sessionToken);
  const response = await fetch('/api/admin/finance?resource=reviews', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly reviews?: AdminReviewItem[];
    readonly summary?: AdminReviewsSummary;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.summary) {
    if (tableReviews.length > 0) {
      return {
        reviews: tableReviews,
        summary: computeAdminReviewsSummary(tableReviews),
      };
    }
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(payload, 'Não foi possível carregar as avaliações.'),
      ),
    );
  }

  const legacyReviews = payload.reviews ?? [];
  const merged = [
    ...tableReviews,
    ...legacyReviews.filter(
      (legacy) =>
        !tableReviews.some(
          (row) =>
            row.id === legacy.id || row.appointmentId === legacy.appointmentId,
        ),
    ),
  ];
  return {
    reviews: merged,
    summary: computeAdminReviewsSummary(merged),
  };
}

export async function toggleAdminReviewVisibility(
  input: {
    readonly reviewId: string;
    readonly appointmentId: string;
    readonly isPublished: boolean;
  },
  sessionToken?: string | null,
): Promise<void> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const map = loadPreviewReviewVisibility();
    map[input.reviewId] = input.isPublished;
    if (input.appointmentId) map[input.appointmentId] = input.isPublished;
    savePreviewReviewVisibility(map);
    return;
  }

  const supabaseClient = getSupabaseClient();
  if (supabaseClient && input.reviewId) {
    try {
      await supabaseClient
        .from('reviews')
        .update({ is_published: input.isPublished })
        .eq('id', input.reviewId);
    } catch {
      // A rota legada abaixo continua sendo a fonte de verdade de fallback.
    }
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'toggle-review-visibility',
        reviewId: input.reviewId,
        appointmentId: input.appointmentId,
        isPublished: input.isPublished,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível atualizar a visibilidade da avaliação.',
        ),
      ),
    );
  }
}

export async function fetchAdminMonthlyGoals(
  monthKey?: string,
  sessionToken?: string | null,
): Promise<AdminGoalsPayload> {
  const resolvedMonth =
    monthKey && /^\d{4}-\d{2}$/.test(monthKey)
      ? monthKey
      : getManausIsoDate().slice(0, 7);

  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const [goals, reports] = await Promise.all([
      Promise.resolve(loadPreviewGoals()),
      fetchAdminReportsData(null),
    ]);
    const activeGoal = goals.find((g) => g.monthKey === resolvedMonth) ?? null;
    const progress = computeMonthlyGoalProgress({
      monthKey: resolvedMonth,
      goal: activeGoal,
      appointments: reports.appointments.map((a) => ({
        scheduledDate: a.scheduledDate,
        status: a.status,
        price: Number(a.price || 0),
      })),
      payments: reports.payments.map((p) => ({
        paidAt: p.paidAt,
        status: p.status,
        amountPaid: Number(p.amountPaid || 0),
      })),
      cashTransactions: reports.cashTransactions.map((tx) => ({
        transactionDate: tx.transactionDate,
        type: tx.type,
        amount: Number(tx.amount || 0),
      })),
    });

    return {
      monthKey: resolvedMonth,
      goal: activeGoal,
      goals,
      progress,
    };
  }

  const [yearStr, monthStr] = resolvedMonth.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  let rpcProgress: MonthlyGoalProgressSummary | null = null;
  try {
    const progress = await fetchAdminGoalProgressRpc(year, month);
    if (!progress) throw new Error('RPC de progresso de metas indisponível.');
    const prevDate = new Date(Date.UTC(year, month - 2, 1));
    rpcProgress = {
      monthKey: progress.monthKey || resolvedMonth,
      revenueGoal: progress.revenueGoal,
      appointmentsGoal: progress.appointmentsGoal,
      realizedRevenue: progress.revenueAchieved,
      forecastedUpcomingRevenue: 0,
      projectedTotalRevenue: progress.revenueAchieved,
      revenueProgressPct: progress.revenuePercent,
      projectedRevenuePct: progress.revenuePercent,
      remainingRevenueToGoal: Math.max(0, progress.revenueGoal - progress.revenueAchieved),
      completedAppointments: progress.appointmentsAchieved,
      upcomingConfirmedAppointments: 0,
      projectedTotalAppointments: progress.appointmentsAchieved,
      appointmentsProgressPct: progress.appointmentsPercent,
      projectedAppointmentsPct: progress.appointmentsPercent,
      remainingAppointmentsToGoal: Math.max(
        0,
        progress.appointmentsGoal - progress.appointmentsAchieved,
      ),
      previousMonthKey: `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`,
      previousMonthRevenue: 0,
      previousMonthCompletedAppointments: 0,
      revenueDeltaVsPreviousPct: null,
      appointmentsDeltaVsPreviousPct: null,
    };
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      rpcProgress = null;
    }
  }

  const headers = await getAdminHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/finance?resource=goals&month=${encodeURIComponent(resolvedMonth)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
  );
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly monthKey?: string;
    readonly goal?: BusinessGoalRecord | null;
    readonly goals?: BusinessGoalRecord[];
    readonly progress?: MonthlyGoalProgressSummary;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.progress) {
    if (rpcProgress) {
      const goal: BusinessGoalRecord = {
        monthKey: resolvedMonth,
        revenueGoal: rpcProgress.revenueGoal,
        appointmentsGoal: rpcProgress.appointmentsGoal,
        notes: '',
        updatedAt: new Date().toISOString(),
      };
      return {
        monthKey: resolvedMonth,
        goal: rpcProgress.revenueGoal > 0 || rpcProgress.appointmentsGoal > 0 ? goal : null,
        goals: rpcProgress.revenueGoal > 0 || rpcProgress.appointmentsGoal > 0 ? [goal] : [],
        progress: rpcProgress,
      };
    }
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível carregar as metas mensais.',
        ),
      ),
    );
  }

  const progress = rpcProgress
    ? {
        ...payload.progress,
        revenueGoal: rpcProgress.revenueGoal,
        appointmentsGoal: rpcProgress.appointmentsGoal,
        realizedRevenue: rpcProgress.realizedRevenue,
        completedAppointments: rpcProgress.completedAppointments,
        revenueProgressPct: rpcProgress.revenueProgressPct,
        appointmentsProgressPct: rpcProgress.appointmentsProgressPct,
        remainingRevenueToGoal: rpcProgress.remainingRevenueToGoal,
        remainingAppointmentsToGoal: rpcProgress.remainingAppointmentsToGoal,
      }
    : payload.progress;

  return {
    monthKey: payload.monthKey ?? resolvedMonth,
    goal: payload.goal ?? null,
    goals: payload.goals ?? [],
    progress,
  };
}

export async function saveAdminMonthlyGoal(
  input: {
    readonly monthKey: string;
    readonly revenueGoal: number;
    readonly appointmentsGoal: number;
    readonly notes: string;
  },
  sessionToken?: string | null,
): Promise<{
  readonly goal: BusinessGoalRecord;
  readonly goals: BusinessGoalRecord[];
}> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const existing = loadPreviewGoals();
    const nextGoal: BusinessGoalRecord = {
      monthKey: input.monthKey,
      revenueGoal: Math.max(0, Number(input.revenueGoal) || 0),
      appointmentsGoal: Math.max(0, Math.trunc(Number(input.appointmentsGoal) || 0)),
      notes: input.notes.trim().slice(0, 400),
      updatedAt: new Date().toISOString(),
    };
    const next = [
      nextGoal,
      ...existing.filter((g) => g.monthKey !== input.monthKey),
    ].sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    savePreviewGoals(next);
    return { goal: nextGoal, goals: next };
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(sessionCheck.error ?? 'Sessão administrativa expirada.');
  }

  const [yearStr, monthStr] = input.monthKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  let savedGoal: BusinessGoalRecord | null = null;
  try {
    const ok = await upsertAdminGoalRpc({
      year,
      month,
      revenueGoal: Math.max(0, Number(input.revenueGoal) || 0),
      appointmentsGoal: Math.max(
        0,
        Math.trunc(Number(input.appointmentsGoal) || 0),
      ),
    });
    if (ok) {
      savedGoal = {
        monthKey: input.monthKey,
        revenueGoal: Math.max(0, Number(input.revenueGoal) || 0),
        appointmentsGoal: Math.max(
          0,
          Math.trunc(Number(input.appointmentsGoal) || 0),
        ),
        notes: input.notes.trim().slice(0, 400),
        updatedAt: new Date().toISOString(),
      };
    }
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  const headers = await getAdminHeaders(sessionToken, true);
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        action: 'save-goal',
        monthKey: input.monthKey,
        revenueGoal: input.revenueGoal,
        appointmentsGoal: input.appointmentsGoal,
        notes: input.notes,
      }),
    ),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly goal?: BusinessGoalRecord;
    readonly goals?: BusinessGoalRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.goal) {
    if (savedGoal) {
      return { goal: savedGoal, goals: [savedGoal] };
    }
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(payload, 'Não foi possível salvar a meta mensal.'),
      ),
    );
  }

  return {
    goal: savedGoal ? { ...payload.goal, ...savedGoal, notes: payload.goal.notes } : payload.goal,
    goals: payload.goals ?? [],
  };
}
