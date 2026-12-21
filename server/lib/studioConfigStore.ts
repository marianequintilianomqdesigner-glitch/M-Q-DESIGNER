import type { getSupabaseAdmin } from './supabaseAdmin.ts';
import type { Json } from '../../src/types/database.ts';
import {
  DEFAULT_LOYALTY_PROGRAM_CONFIG,
  sanitizeLoyaltyProgramConfig,
  sanitizePromotionalCampaign,
  type AdminReviewItem,
  type BusinessGoalRecord,
  type LoyaltyProgramConfig,
  type LoyaltyRedemptionRecord,
  type PromotionalCampaignRecord,
} from '../../src/utils/loyaltyCampaigns.ts';
import type { ClientReviewRecord } from '../../src/utils/loyaltyPrivacy.ts';

type SupabaseAdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

const RESOURCE_LOYALTY_CONFIG = 'studio_loyalty_config';
const RESOURCE_PROMOTIONS_CONFIG = 'studio_promotions_config';
const RESOURCE_LOYALTY_REDEMPTIONS = 'studio_reward_redemptions';
const RESOURCE_BUSINESS_GOALS = 'studio_business_goals';
const RESOURCE_REVIEW_VISIBILITY = 'studio_review_visibility';
const RESOURCE_CLIENT_REVIEWS = 'studio_client_reviews';

interface StoredClientReviewSnapshot {
  readonly id: string;
  readonly appointmentId: string;
  readonly clientId: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly rating: number;
  readonly testimonial: string;
  readonly createdAt: string;
}

async function readLatestSnapshot<T>(
  supabaseAdmin: SupabaseAdminClient,
  resource: string,
): Promise<T | null> {
  const { data, error } = await supabaseAdmin
    .from('audit_logs')
    .select('details, created_at')
    .eq('resource', resource)
    .order('created_at', { ascending: false })
    .limit(1);

  if (error || !Array.isArray(data) || data.length === 0) {
    return null;
  }

  const row = data[0] as { details?: unknown };
  if (!row || typeof row.details !== 'object' || row.details === null) {
    return null;
  }

  const details = row.details as Record<string, unknown>;
  if ('snapshot' in details) {
    return details.snapshot as T;
  }
  return details as unknown as T;
}

async function writeSnapshot(
  supabaseAdmin: SupabaseAdminClient,
  params: {
    readonly resource: string;
    readonly action: string;
    readonly actorId: string;
    readonly ipHash: string;
    readonly snapshot: unknown;
  },
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const detailsPayload = JSON.parse(
    JSON.stringify({
      snapshot: params.snapshot,
      saved_at: new Date().toISOString(),
    }),
  ) as Json;

  const { error } = await supabaseAdmin.from('audit_logs').insert({
    user_id: params.actorId,
    action: params.action,
    resource: params.resource,
    details: detailsPayload,
    ip_address: params.ipHash,
  });

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export async function loadLoyaltyConfig(
  supabaseAdmin: SupabaseAdminClient,
): Promise<LoyaltyProgramConfig> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_LOYALTY_CONFIG,
  );
  if (!raw) {
    return { ...DEFAULT_LOYALTY_PROGRAM_CONFIG };
  }
  return sanitizeLoyaltyProgramConfig(raw);
}

export async function saveLoyaltyConfig(
  supabaseAdmin: SupabaseAdminClient,
  config: LoyaltyProgramConfig,
  actorId: string,
  ipHash: string,
): Promise<{
  readonly ok: boolean;
  readonly config: LoyaltyProgramConfig;
  readonly error?: string;
}> {
  const clean: LoyaltyProgramConfig = {
    ...sanitizeLoyaltyProgramConfig(config),
    updatedAt: new Date().toISOString(),
  };
  const saved = await writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_LOYALTY_CONFIG,
    action: 'save_loyalty_config',
    actorId,
    ipHash,
    snapshot: clean,
  });
  return { ok: saved.ok, config: clean, error: saved.error };
}

export async function loadPromotionalCampaigns(
  supabaseAdmin: SupabaseAdminClient,
): Promise<PromotionalCampaignRecord[]> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_PROMOTIONS_CONFIG,
  );
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((item) => sanitizePromotionalCampaign(item))
    .filter((item): item is PromotionalCampaignRecord => item !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function savePromotionalCampaigns(
  supabaseAdmin: SupabaseAdminClient,
  campaigns: readonly PromotionalCampaignRecord[],
  actorId: string,
  ipHash: string,
): Promise<{
  readonly ok: boolean;
  readonly campaigns: PromotionalCampaignRecord[];
  readonly error?: string;
}> {
  const cleaned = campaigns
    .map((item) => sanitizePromotionalCampaign(item))
    .filter((item): item is PromotionalCampaignRecord => item !== null);
  const saved = await writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_PROMOTIONS_CONFIG,
    action: 'save_promotional_campaigns',
    actorId,
    ipHash,
    snapshot: cleaned,
  });
  return { ok: saved.ok, campaigns: cleaned, error: saved.error };
}

export async function loadLoyaltyRedemptions(
  supabaseAdmin: SupabaseAdminClient,
): Promise<LoyaltyRedemptionRecord[]> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_LOYALTY_REDEMPTIONS,
  );
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object',
    )
    .map((item) => ({
      id: String(item.id ?? ''),
      clientId: String(item.clientId ?? ''),
      clientName: String(item.clientName ?? 'Cliente'),
      voucherCode: String(item.voucherCode ?? ''),
      rewardDescription: String(item.rewardDescription ?? ''),
      stampsConsumed: Math.max(1, Math.trunc(Number(item.stampsConsumed) || 5)),
      notes: String(item.notes ?? ''),
      redeemedAt: String(item.redeemedAt ?? new Date().toISOString()),
    }))
    .filter((item) => item.id.length > 0 && item.clientId.length > 0)
    .sort((a, b) => b.redeemedAt.localeCompare(a.redeemedAt));
}

export async function saveLoyaltyRedemptions(
  supabaseAdmin: SupabaseAdminClient,
  redemptions: readonly LoyaltyRedemptionRecord[],
  actorId: string,
  ipHash: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  return writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_LOYALTY_REDEMPTIONS,
    action: 'save_loyalty_redemptions',
    actorId,
    ipHash,
    snapshot: redemptions.slice(0, 500),
  });
}

export async function loadBusinessGoals(
  supabaseAdmin: SupabaseAdminClient,
): Promise<BusinessGoalRecord[]> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_BUSINESS_GOALS,
  );
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object',
    )
    .map((item) => ({
      monthKey: String(item.monthKey ?? '').trim(),
      revenueGoal: Math.max(0, Number(item.revenueGoal) || 0),
      appointmentsGoal: Math.max(0, Math.trunc(Number(item.appointmentsGoal) || 0)),
      notes: String(item.notes ?? '').trim().slice(0, 400),
      updatedAt: String(item.updatedAt ?? ''),
    }))
    .filter((item) => /^\d{4}-\d{2}$/.test(item.monthKey))
    .sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

export async function saveBusinessGoals(
  supabaseAdmin: SupabaseAdminClient,
  goals: readonly BusinessGoalRecord[],
  actorId: string,
  ipHash: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  return writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_BUSINESS_GOALS,
    action: 'save_business_goals',
    actorId,
    ipHash,
    snapshot: goals.slice(0, 60),
  });
}

export async function loadReviewVisibilityMap(
  supabaseAdmin: SupabaseAdminClient,
): Promise<Record<string, boolean>> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_REVIEW_VISIBILITY,
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const map: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    map[k] = Boolean(v);
  }
  return map;
}

export async function saveReviewVisibilityMap(
  supabaseAdmin: SupabaseAdminClient,
  map: Record<string, boolean>,
  actorId: string,
  ipHash: string,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  return writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_REVIEW_VISIBILITY,
    action: 'save_review_visibility',
    actorId,
    ipHash,
    snapshot: map,
  });
}

async function loadFallbackReviews(
  supabaseAdmin: SupabaseAdminClient,
): Promise<StoredClientReviewSnapshot[]> {
  const raw = await readLatestSnapshot<unknown>(
    supabaseAdmin,
    RESOURCE_CLIENT_REVIEWS,
  );
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object',
    )
    .map((item) => ({
      id: String(item.id ?? ''),
      appointmentId: String(item.appointmentId ?? ''),
      clientId: String(item.clientId ?? ''),
      serviceName: String(item.serviceName ?? 'Atendimento'),
      scheduledDate: String(item.scheduledDate ?? ''),
      rating: Math.max(1, Math.min(5, Math.trunc(Number(item.rating) || 5))),
      testimonial: String(item.testimonial ?? ''),
      createdAt: String(item.createdAt ?? new Date().toISOString()),
    }))
    .filter((item) => item.appointmentId.length > 0 && item.clientId.length > 0);
}

export async function recordClientReviewFallback(
  supabaseAdmin: SupabaseAdminClient,
  review: StoredClientReviewSnapshot,
  actorId: string,
  ipHash: string,
): Promise<void> {
  const existing = await loadFallbackReviews(supabaseAdmin);
  const filtered = existing.filter(
    (item) => item.appointmentId !== review.appointmentId,
  );
  await writeSnapshot(supabaseAdmin, {
    resource: RESOURCE_CLIENT_REVIEWS,
    action: 'save_client_review',
    actorId,
    ipHash,
    snapshot: [review, ...filtered].slice(0, 500),
  });
}

export async function loadClientReviewsMerged(
  supabaseAdmin: SupabaseAdminClient,
  clientId: string,
): Promise<ClientReviewRecord[]> {
  const [tableRes, fallback] = await Promise.all([
    supabaseAdmin
      .from('appointment_reviews' as never)
      .select('*')
      .eq('client_id', clientId)
      .order('created_at', { ascending: false })
      .limit(120),
    loadFallbackReviews(supabaseAdmin),
  ]);

  const byAppointment = new Map<string, ClientReviewRecord>();

  if (!tableRes.error && Array.isArray(tableRes.data)) {
    for (const raw of tableRes.data as Record<string, unknown>[]) {
      const aptId = String(raw.appointment_id ?? '');
      if (!aptId) continue;
      byAppointment.set(aptId, {
        id: String(raw.id ?? `rev-${aptId}`),
        appointmentId: aptId,
        serviceName: String(raw.service_name ?? 'Atendimento'),
        scheduledDate: String(raw.scheduled_date ?? ''),
        rating: Math.max(1, Math.min(5, Math.trunc(Number(raw.rating) || 5))),
        testimonial: String(raw.testimonial ?? ''),
        createdAt: String(raw.created_at ?? new Date().toISOString()),
      });
    }
  }

  for (const fb of fallback) {
    if (fb.clientId !== clientId) continue;
    if (!byAppointment.has(fb.appointmentId)) {
      byAppointment.set(fb.appointmentId, {
        id: fb.id || `rev-${fb.appointmentId}`,
        appointmentId: fb.appointmentId,
        serviceName: fb.serviceName,
        scheduledDate: fb.scheduledDate,
        rating: fb.rating,
        testimonial: fb.testimonial,
        createdAt: fb.createdAt,
      });
    }
  }

  return Array.from(byAppointment.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export async function loadAllAdminReviewsMerged(
  supabaseAdmin: SupabaseAdminClient,
): Promise<AdminReviewItem[]> {
  const [tableRes, fallback, visibilityMap, profilesRes, historyDeletedRes] =
    await Promise.all([
      supabaseAdmin
        .from('appointment_reviews' as never)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(400),
      loadFallbackReviews(supabaseAdmin),
      loadReviewVisibilityMap(supabaseAdmin),
      supabaseAdmin.from('profiles').select('id, full_name').limit(1000),
      supabaseAdmin
        .from('appointments')
        .select('id')
        .not('history_deleted_at', 'is', null)
        .limit(1000),
    ]);

  // Avaliacoes de atendimentos com historico excluido nao aparecem para o admin.
  const historyDeletedAppointmentIds = new Set<string>();
  if (!historyDeletedRes.error && Array.isArray(historyDeletedRes.data)) {
    for (const row of historyDeletedRes.data as Record<string, unknown>[]) {
      const id = String(row.id ?? '');
      if (id) historyDeletedAppointmentIds.add(id);
    }
  }

  const nameById = new Map<string, string>();
  for (const row of (profilesRes.data ?? []) as Record<string, unknown>[]) {
    const id = String(row.id ?? '');
    const fullName = String(row.full_name ?? '').trim();
    if (id && fullName) {
      nameById.set(id, fullName);
    }
  }

  const byAppointment = new Map<string, AdminReviewItem>();

  if (!tableRes.error && Array.isArray(tableRes.data)) {
    for (const raw of tableRes.data as Record<string, unknown>[]) {
      const aptId = String(raw.appointment_id ?? '');
      const id = String(raw.id ?? `rev-${aptId}`);
      const clientId = String(raw.client_id ?? '');
      if (!aptId) continue;
      if (historyDeletedAppointmentIds.has(aptId)) continue;
      const defaultPublished =
        typeof raw.is_published === 'boolean' ? raw.is_published : true;
      const isPublished =
        id in visibilityMap
          ? visibilityMap[id]
          : aptId in visibilityMap
            ? visibilityMap[aptId]
            : defaultPublished;
      byAppointment.set(aptId, {
        id,
        appointmentId: aptId,
        clientId,
        clientName: nameById.get(clientId) ?? 'Cliente',
        serviceName: String(raw.service_name ?? 'Atendimento'),
        scheduledDate: String(raw.scheduled_date ?? ''),
        rating: Math.max(1, Math.min(5, Math.trunc(Number(raw.rating) || 5))),
        testimonial: String(raw.testimonial ?? ''),
        isPublished,
        createdAt: String(raw.created_at ?? new Date().toISOString()),
      });
    }
  }

  for (const fb of fallback) {
    if (byAppointment.has(fb.appointmentId)) continue;
    if (historyDeletedAppointmentIds.has(fb.appointmentId)) continue;
    const id = fb.id || `rev-${fb.appointmentId}`;
    const isPublished =
      id in visibilityMap
        ? visibilityMap[id]
        : fb.appointmentId in visibilityMap
          ? visibilityMap[fb.appointmentId]
          : true;
    byAppointment.set(fb.appointmentId, {
      id,
      appointmentId: fb.appointmentId,
      clientId: fb.clientId,
      clientName: nameById.get(fb.clientId) ?? 'Cliente',
      serviceName: fb.serviceName,
      scheduledDate: fb.scheduledDate,
      rating: fb.rating,
      testimonial: fb.testimonial,
      isPublished,
      createdAt: fb.createdAt,
    });
  }

  return Array.from(byAppointment.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}
