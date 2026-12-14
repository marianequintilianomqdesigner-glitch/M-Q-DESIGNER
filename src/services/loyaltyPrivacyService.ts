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

  const authorized = Boolean(payload.loyaltyAuthorized && payload.progress);
  return {
    loyaltyAuthorized: authorized,
    programTitle: authorized ? (payload.programTitle ?? 'Cartão Fidelidade Digital') : null,
    progress: authorized ? (payload.progress ?? null) : null,
    promotions: Array.isArray(payload.promotions) ? payload.promotions : [],
    reviews: payload.reviews ?? [],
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
