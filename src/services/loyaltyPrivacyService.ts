import {
  ensureAuthenticatedSupabaseSession,
  normalizePayload,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import { getSupabaseClient } from '../lib/supabase';
import type { AuthenticatedUserSummary } from '../layouts/MobileShell';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  computeLoyaltyProgress,
  sanitizeOwnerBackupPayload,
  type ClientConsentSummary,
  type ClientPrivacyExportPayload,
  type ClientReviewRecord,
  type LoyaltyProgressSummary,
} from '../utils/loyaltyPrivacy';
import {
  buildPublicClientLoyaltyAndPromotions,
  type PublicClientPromotion,
} from '../utils/loyaltyCampaigns';
import type { AppointmentRecord } from '../utils/scheduling';
import { fetchClientAppointments } from './appointmentsService';
import { fetchClientPaidReceipts } from './financeService';
import { fetchInventory } from './inventoryService';
import {
  loadPreviewLoyaltyConfig,
  loadPreviewPromotions,
  loadPreviewRedemptions,
} from './loyaltyAdminService';
import { fetchAdminReportsData } from './reportsService';
import {
  anonymizeMyAccountRpc,
  exportClientUserDataRpc,
  exportOwnerOperationalBackupRpc,
  fetchMyLoyaltySummaryRpc,
  submitClientReviewRpc,
  type ClientLoyaltyRpcSummary,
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

const PREVIEW_REVIEWS_KEY = 'mq:preview:client-reviews:v1';

export interface ClientLoyaltyPayload {
  readonly loyaltyAuthorized: boolean;
  readonly programTitle: string | null;
  readonly progress: LoyaltyProgressSummary | null;
  readonly promotions: readonly PublicClientPromotion[];
  readonly reviews: ClientReviewRecord[];
}

export interface OwnerBackupPayload {
  readonly schemaVersion: string;
  readonly platform: string;
  readonly exportedAt: string;
  readonly exportedBy: {
    readonly id: string;
    readonly fullName: string;
    readonly role: string;
  };
  readonly tableCounts: Record<string, number>;
  readonly tables: Record<string, unknown>;
}

function loadPreviewReviews(): ClientReviewRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PREVIEW_REVIEWS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClientReviewRecord[]) : [];
  } catch {
    return [];
  }
}

function savePreviewReviews(reviews: readonly ClientReviewRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_REVIEWS_KEY, JSON.stringify(reviews));
  } catch {
    // quota
  }
}

async function getClientBearerHeaders(json = false): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(null, json);
}

async function getAdminBearerHeaders(
  sessionToken?: string | null,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, false);
}

function buildProgressFromRpc(
  summary: ClientLoyaltyRpcSummary,
): LoyaltyProgressSummary {
  const target = Math.max(2, Math.min(20, summary.targetAppointments || 5));
  const currentStamps = Math.max(0, Math.min(target, summary.currentCyclePoints || 0));
  const rewardsUnlocked = Math.max(0, summary.availableRewards || 0);
  const completedCount = Math.max(0, summary.totalPoints) + rewardsUnlocked * target;
  return {
    stampsRequired: target,
    completedCount,
    currentStamps,
    remainingForNextReward: Math.max(0, target - currentStamps),
    rewardsUnlocked,
    hasAvailableReward: rewardsUnlocked > 0,
    rewardTitle: 'Benefício especial definido pelo estúdio',
    rewardVoucherCode: null,
    slots: Array.from({ length: target }, (_, index) => ({
      index,
      filled: index < currentStamps,
      earnedDate: null,
      serviceName: null,
      appointmentId: null,
    })),
  };
}

async function fetchClientReviewsFromTable(
  knownAppointments?: readonly AppointmentRecord[],
): Promise<ClientReviewRecord[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  const { data: rows, error } = await client
    .from('reviews')
    .select('id, appointment_id, rating, comment, created_at')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error || !Array.isArray(rows) || rows.length === 0) return [];
  const aptById = new Map((knownAppointments ?? []).map((a) => [a.id, a]));
  return rows.map((row) => {
    const apt = aptById.get(row.appointment_id);
    return {
      id: row.id,
      appointmentId: row.appointment_id,
      serviceName: apt?.serviceName || 'Atendimento',
      scheduledDate: apt?.scheduledDate || '',
      rating: Math.max(1, Math.min(5, Number(row.rating) || 5)),
      testimonial: row.comment ?? '',
      createdAt: row.created_at,
    };
  });
}

export async function fetchClientLoyaltyAndReviews(
  knownAppointments?: readonly AppointmentRecord[],
): Promise<ClientLoyaltyPayload> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client) {
    const apts =
      knownAppointments ?? (await fetchClientAppointments()).appointments;
    const reviews = loadPreviewReviews();
    const completed = apts.filter((a) => a.status === 'completed');
    const previewInputs =
      completed.length >= 2
        ? completed
        : [
            ...completed,
            {
              id: 'preview-loyalty-1',
              scheduledDate: '2026-10-18',
              serviceName: 'Alongamento em Fibra de Vidro',
              status: 'completed' as const,
            },
            {
              id: 'preview-loyalty-2',
              scheduledDate: '2026-11-05',
              serviceName: 'Manutenção de Fibra de Vidro',
              status: 'completed' as const,
            },
            {
              id: 'preview-loyalty-3',
              scheduledDate: '2026-11-22',
              serviceName: 'Banho de Gel Natural',
              status: 'completed' as const,
            },
          ];

    const config = loadPreviewLoyaltyConfig();
    const campaigns = loadPreviewPromotions();
    const redemptions = loadPreviewRedemptions().filter(
      (r) => r.clientId === 'preview-client-1',
    );
    const totalSpent = completed.reduce(
      (acc, a) => acc + Math.max(0, Number(a.price) || 0),
      680,
    );

    const publicPayload = buildPublicClientLoyaltyAndPromotions({
      config,
      campaigns,
      clientId: 'preview-client-1',
      completedAppointments: previewInputs,
      totalSpent,
      redeemedCount: redemptions.length,
    });

    return {
      loyaltyAuthorized: publicPayload.loyaltyAuthorized,
      programTitle: publicPayload.programTitle,
      progress: publicPayload.progress,
      promotions: publicPayload.promotions,
      reviews,
    };
  }

  const headers = await getClientBearerHeaders();
  const response = await fetch('/api/client/loyalty', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly loyaltyAuthorized?: boolean;
    readonly programTitle?: string | null;
    readonly progress?: LoyaltyProgressSummary | null;
    readonly promotions?: PublicClientPromotion[];
    readonly reviews?: ClientReviewRecord[];
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível carregar suas informações de benefícios e avaliações.',
      ),
    );
  }

  let authorized = Boolean(payload.loyaltyAuthorized && payload.progress);
  let programTitle = authorized
    ? (payload.programTitle ?? 'Cartão Fidelidade Digital')
    : null;
  let progress = authorized ? (payload.progress ?? null) : null;
  try {
    const summary = await fetchMyLoyaltySummaryRpc();
    if (summary) {
      authorized = Boolean(summary.authorized && summary.visible);
      if (authorized) {
        programTitle = programTitle || 'Cartão Fidelidade Digital';
        progress = buildProgressFromRpc(summary);
      } else {
        programTitle = null;
        progress = null;
      }
    }
  } catch {
    // Mantém o resultado da API quando a RPC não responder.
  }

  let tableReviews: ClientReviewRecord[] = [];
  try {
    tableReviews = await fetchClientReviewsFromTable(knownAppointments);
  } catch {
    tableReviews = [];
  }
  const legacyReviews = payload.reviews ?? [];
  const reviews = [
    ...tableReviews,
    ...legacyReviews.filter(
      (legacy) =>
        !tableReviews.some(
          (row) =>
            row.appointmentId === legacy.appointmentId || row.id === legacy.id,
        ),
    ),
  ];

  return {
    loyaltyAuthorized: authorized,
    programTitle,
    progress,
    promotions: Array.isArray(payload.promotions) ? payload.promotions : [],
    reviews,
  };
}

export async function submitClientAppointmentReview(input: {
  readonly appointmentId: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly rating: number;
  readonly testimonial: string;
}): Promise<ClientReviewRecord> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client) {
    const existing = loadPreviewReviews().filter(
      (r) => r.appointmentId !== input.appointmentId,
    );
    const created: ClientReviewRecord = {
      id: `rev-${Date.now()}`,
      appointmentId: input.appointmentId,
      serviceName: input.serviceName,
      scheduledDate: input.scheduledDate,
      rating: input.rating,
      testimonial: input.testimonial.trim(),
      createdAt: new Date().toISOString(),
    };
    savePreviewReviews([created, ...existing]);
    return created;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: false,
  });
  if (!sessionCheck.ok) {
    throw new Error(
      sessionCheck.error ?? 'Sua sessão expirou. Faça login novamente.',
    );
  }

  try {
    const saved = await submitClientReviewRpc({
      appointmentId: input.appointmentId,
      rating: input.rating,
      comment: input.testimonial.trim(),
    });
    return {
      id: saved.id || `rev-${Date.now()}`,
      appointmentId: input.appointmentId,
      serviceName: input.serviceName,
      scheduledDate: input.scheduledDate,
      rating: input.rating,
      testimonial: input.testimonial.trim(),
      createdAt: saved.createdAt || new Date().toISOString(),
    };
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  const headers = await getClientBearerHeaders(true);
  const response = await fetch('/api/client/loyalty', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizePayload({
        appointmentId: input.appointmentId,
        rating: input.rating,
        testimonial: input.testimonial,
      }),
    ),
  });
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly review?: ClientReviewRecord;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.review) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível enviar sua avaliação agora.',
        ),
      ),
    );
  }

  return payload.review;
}

export async function fetchClientPrivacyData(
  user: AuthenticatedUserSummary,
  activeTerms: { readonly version: string; readonly title: string },
): Promise<ClientPrivacyExportPayload> {
  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client) {
    const [aptRes, receipts] = await Promise.all([
      fetchClientAppointments(),
      fetchClientPaidReceipts(),
    ]);
    const reviews = loadPreviewReviews();
    const loyalty = computeLoyaltyProgress(aptRes.appointments);
    const consents: ClientConsentSummary[] = [
      {
        id: 'preview-consent-1',
        termsVersion: activeTerms.version || '1.0.0',
        termsTitle: activeTerms.title || 'Termos de Uso e Privacidade LGPD',
        consentedAt: new Date(Date.now() - 14 * 86_400_000).toISOString(),
        consentGiven: true,
      },
    ];

    return {
      exportedAt: new Date().toISOString(),
      platform: 'Mariane Quintiliano — Nail Designer',
      profile: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        cpf: user.cpf,
        role: user.role,
      },
      consents,
      appointments: aptRes.appointments.map((a) => ({
        id: a.id,
        scheduledDate: a.scheduledDate,
        startTime: a.startTime,
        serviceName: a.serviceName,
        status: a.status,
        price: a.price,
        bookingCode: a.bookingCode ?? '',
      })),
      receipts: receipts.map((r) => ({
        id: r.id,
        paidAt: r.paidAt,
        serviceName: r.serviceName,
        method: r.method,
        amountPaid: r.amountPaid,
        amountPending: r.amountPending,
      })),
      reviews,
      loyaltySummary: {
        completedAppointments: loyalty.completedCount,
        currentStamps: loyalty.currentStamps,
        stampsRequired: loyalty.stampsRequired,
        rewardsUnlocked: loyalty.rewardsUnlocked,
      },
    };
  }

  try {
    const exported = await exportClientUserDataRpc();
    if (!exported) {
      throw new Error('RPC export_user_data does not exist');
    }
    const profileRaw = (exported.profile ?? {}) as Record<string, unknown>;
    const appointmentsRaw = Array.isArray(exported.appointments)
      ? (exported.appointments as Record<string, unknown>[])
      : [];
    const paymentsRaw = Array.isArray(exported.payments)
      ? (exported.payments as Record<string, unknown>[])
      : [];
    const reviewsRaw = Array.isArray(exported.reviews)
      ? (exported.reviews as Record<string, unknown>[])
      : [];
    const loyaltyRaw = Array.isArray(exported.loyalty_transactions)
      ? (exported.loyalty_transactions as Record<string, unknown>[])
      : [];
    const consentsRaw = Array.isArray(exported.consent_records)
      ? (exported.consent_records as Record<string, unknown>[])
      : [];
    const earned = loyaltyRaw.reduce(
      (sum, row) =>
        row.transaction_type === 'earn' || row.transaction_type === 'reversal'
          ? sum + (Number(row.points_earned) || 0)
          : sum,
      0,
    );
    const redeemed = loyaltyRaw.filter(
      (row) => row.transaction_type === 'redeem',
    ).length;
    const target = 5;
    const apptById = new Map(
      appointmentsRaw.map((a) => [String(a.id), a]),
    );
    const mappedReviews: ClientReviewRecord[] = reviewsRaw.map((r) => {
      const apt = apptById.get(String(r.appointment_id));
      return {
        id: String(r.id),
        appointmentId: String(r.appointment_id ?? ''),
        serviceName: String(apt?.service_name ?? 'Atendimento'),
        scheduledDate: String(apt?.appointment_date ?? ''),
        rating: Number(r.rating) || 5,
        testimonial: String(r.comment ?? ''),
        createdAt: String(r.created_at ?? ''),
      };
    });
    return {
      exportedAt: String(exported.generated_at ?? new Date().toISOString()),
      platform: 'Mariane Quintiliano — Nail Designer',
      profile: {
        id: String(profileRaw.id ?? user.id),
        fullName: String(profileRaw.full_name ?? user.fullName),
        email: String(profileRaw.email ?? user.email ?? ''),
        phone: String(profileRaw.phone ?? user.phone ?? ''),
        cpf: String(profileRaw.cpf ?? user.cpf ?? ''),
        role: String(profileRaw.role ?? user.role),
        createdAt: profileRaw.created_at
          ? String(profileRaw.created_at)
          : undefined,
      },
      consents: consentsRaw.map((c) => ({
        id: String(c.id),
        termsVersion: activeTerms.version || '1.0.0',
        termsTitle: activeTerms.title || String(c.doc_type || 'Termos LGPD'),
        consentedAt: String(c.consented_at ?? ''),
        consentGiven: Boolean(c.consent_given),
      })),
      appointments: appointmentsRaw.map((a) => ({
        id: String(a.id),
        scheduledDate: String(a.appointment_date ?? ''),
        startTime: String(a.start_time ?? ''),
        serviceName: String(a.service_name ?? 'Atendimento'),
        status: String(a.status ?? ''),
        price: Number(a.price) || 0,
        bookingCode: String(a.booking_code ?? ''),
      })),
      receipts: paymentsRaw.map((p) => ({
        id: String(p.id),
        paidAt: p.paid_at ? String(p.paid_at) : null,
        serviceName: String(
          apptById.get(String(p.appointment_id))?.service_name ?? 'Atendimento',
        ),
        method: p.method ? String(p.method) : null,
        amountPaid: Number(p.amount_paid) || 0,
        amountPending: Number(p.amount_pending) || 0,
      })),
      reviews: mappedReviews,
      loyaltySummary: {
        completedAppointments: Math.max(0, earned),
        currentStamps: Math.max(0, earned % target),
        stampsRequired: target,
        rewardsUnlocked: Math.max(0, Math.floor(earned / target) - redeemed),
      },
    };
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  const headers = await getClientBearerHeaders();
  const response = await fetch('/api/client/privacy-export', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly exportData?: ClientPrivacyExportPayload;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.exportData) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível consultar seus dados de privacidade LGPD.',
      ),
    );
  }

  return payload.exportData;
}

export async function fetchOwnerOperationalBackup(
  owner: AuthenticatedUserSummary,
  sessionToken?: string | null,
): Promise<OwnerBackupPayload> {
  if (owner.role !== 'owner') {
    throw new Error(
      'Acesso restrito: somente a Proprietária pode gerar o backup operacional.',
    );
  }

  const client = getSupabaseClient();
  if (import.meta.env.DEV && !client && !sessionToken) {
    const [reports, inventory] = await Promise.all([
      fetchAdminReportsData(null),
      fetchInventory(null),
    ]);
    const exportedAt = new Date().toISOString();
    return sanitizeOwnerBackupPayload({
      schemaVersion: '1.0.0',
      platform: 'Mariane Quintiliano — Nail Designer',
      exportedAt,
      exportedBy: {
        id: owner.id,
        fullName: owner.fullName,
        role: owner.role,
      },
      tableCounts: {
        appointments: reports.appointments.length,
        payments: reports.payments.length,
        cash_transactions: reports.cashTransactions.length,
        inventory_items: inventory.items.length,
        inventory_movements: inventory.movements.length,
      },
      tables: {
        appointments: reports.appointments,
        payments: reports.payments,
        cash_transactions: reports.cashTransactions,
        inventory_items: inventory.items,
        inventory_movements: inventory.movements,
      },
    }) as OwnerBackupPayload;
  }

  const sessionCheck = await ensureAuthenticatedSupabaseSession({
    requireAdminSession: true,
    adminSessionToken: sessionToken,
  });
  if (!sessionCheck.ok) {
    throw new Error(
      sessionCheck.error ?? 'Sessão administrativa expirada.',
    );
  }

  try {
    const backup = await exportOwnerOperationalBackupRpc();
    if (!backup) {
      throw new Error('RPC owner_export_operational_backup does not exist');
    }
    const counts = (backup.counts ?? {}) as Record<string, unknown>;
    const tableCounts: Record<string, number> = {};
    for (const [key, value] of Object.entries(counts)) {
      tableCounts[key] = Number(value) || 0;
    }
    const tables: Record<string, unknown> = {
      client_experience_config: backup.client_experience_config ?? {},
      services: backup.services ?? [],
      profiles: backup.profiles ?? [],
      appointments: backup.appointments ?? [],
      payments: backup.payments ?? [],
      cash_transactions: backup.cash_transactions ?? [],
      reviews: backup.reviews ?? [],
      loyalty_transactions: backup.loyalty_transactions ?? [],
      inventory_items: backup.inventory_items ?? [],
      inventory_movements: [],
      business_goals: backup.business_goals ?? [],
    };
    return sanitizeOwnerBackupPayload({
      schemaVersion: '1.0.0',
      platform: 'Mariane Quintiliano — Nail Designer',
      exportedAt: String(backup.generated_at ?? new Date().toISOString()),
      exportedBy: {
        id: owner.id,
        fullName: owner.fullName,
        role: owner.role,
      },
      tableCounts,
      tables,
    }) as unknown as OwnerBackupPayload;
  } catch (err) {
    if (!isRpcUnavailableError(err)) {
      throw err;
    }
  }

  const headers = await getAdminBearerHeaders(sessionToken);
  const response = await fetch('/api/admin/finance?resource=backup', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    readonly ok?: boolean;
    readonly backup?: OwnerBackupPayload;
    readonly error?: unknown;
  }>(response);

  if (!response.ok || !payload?.ok || !payload.backup) {
    throw new Error(
      translateSupabaseError(
        extractApiErrorMessage(
          payload,
          'Não foi possível gerar o backup operacional seguro.',
        ),
      ),
    );
  }

  return sanitizeOwnerBackupPayload(
    payload.backup as unknown as Record<string, unknown>,
  ) as unknown as OwnerBackupPayload;
}

export async function anonymizeClientAccount(_confirmText: string): Promise<void> {
  await anonymizeMyAccountRpc();
}
