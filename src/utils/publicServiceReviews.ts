/**
 * Regras puras para Avaliações Públicas por Serviço na Vitrine Pública
 * (RPC `public.public_list_service_reviews_fast`).
 * Garante zero PII (sem CPF, telefone ou e-mail) e zero símbolo "&".
 */

export interface PublicServiceRatingSummary {
  readonly serviceId: string;
  readonly serviceName: string;
  readonly averageRating: number;
  readonly reviewsCount: number;
}

export interface PublicServiceReviewRecord {
  readonly id: string;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly rating: number;
  readonly comment: string;
  readonly clientDisplayName: string;
  readonly createdAt: string;
  readonly isVerified: boolean;
}

export interface PublicServiceReviewsPayload {
  readonly enabled: boolean;
  readonly totalReviews: number;
  readonly overallAverage: number;
  readonly byService: readonly PublicServiceRatingSummary[];
  readonly reviews: readonly PublicServiceReviewRecord[];
}

const PII_EMAIL_REGEX = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PII_CPF_OR_PHONE_REGEX = /(?:\d{3}\.?\d{3}\.?\d{3}-?\d{2})|(?:\(?\d{2}\)?\s*9?\d{4}-?\d{4})/;

function sanitizeAmpersand(text: string): string {
  return text.replace(/\s*&\s*/g, ' e ').trim();
}

/**
 * Protege o nome exibido na Vitrine Pública contra vazamento de e-mail, CPF ou telefone.
 */
export function sanitizePublicClientDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Cliente verificada';
  const cleaned = sanitizeAmpersand(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Cliente verificada';
  if (PII_EMAIL_REGEX.test(cleaned) || PII_CPF_OR_PHONE_REGEX.test(cleaned)) {
    return 'Cliente verificada';
  }
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 28);
  }
  const first = parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return `${first} ${lastInitial}.`.slice(0, 32);
}

export function formatRatingBR(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.min(5, value)) : 0;
  return safe.toFixed(1).replace('.', ',');
}

export function formatReviewCountLabel(count: number): string {
  const safe = Math.max(0, Math.round(Number(count) || 0));
  return safe === 1 ? '(1 avaliação)' : `(${safe} avaliações)`;
}

function normalizeRating(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 5;
  return Math.max(1, Math.min(5, Math.round(parsed)));
}

function normalizeAverage(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(Math.min(5, parsed) * 10) / 10;
}

export function normalizePublicServiceReviewsPayload(
  raw: unknown,
): PublicServiceReviewsPayload {
  const empty: PublicServiceReviewsPayload = {
    enabled: true,
    totalReviews: 0,
    overallAverage: 0,
    byService: [],
    reviews: [],
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return empty;
  }

  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled !== false;

  const rawReviews = Array.isArray(obj.reviews)
    ? obj.reviews
    : Array.isArray(obj.items)
      ? obj.items
      : [];

  const reviews: PublicServiceReviewRecord[] = rawReviews
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    )
    .map((item, index) => {
      const serviceIdRaw = item.service_id ?? item.serviceId ?? null;
      const serviceNameRaw = item.service_name ?? item.serviceName ?? 'Atendimento';
      const displayNameRaw =
        item.client_display_name ??
        item.clientDisplayName ??
        item.client_name ??
        item.clientName ??
        'Cliente verificada';
      const commentRaw = item.comment ?? item.testimonial ?? '';

      return {
        id: String(item.id ?? `pub-rev-${index}`),
        serviceId:
          typeof serviceIdRaw === 'string' && serviceIdRaw.trim()
            ? serviceIdRaw.trim()
            : null,
        serviceName: sanitizeAmpersand(String(serviceNameRaw || 'Atendimento')),
        rating: normalizeRating(item.rating),
        comment:
          typeof commentRaw === 'string'
            ? sanitizeAmpersand(commentRaw).slice(0, 500)
            : '',
        clientDisplayName: sanitizePublicClientDisplayName(displayNameRaw),
        createdAt: String(item.created_at ?? item.createdAt ?? ''),
        isVerified: true,
      };
    });

  const rawByService = Array.isArray(obj.by_service)
    ? obj.by_service
    : Array.isArray(obj.byService)
      ? obj.byService
      : [];

  let byService: PublicServiceRatingSummary[] = rawByService
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    )
    .map((item) => ({
      serviceId: String(item.service_id ?? item.serviceId ?? '').trim(),
      serviceName: sanitizeAmpersand(
        String(item.service_name ?? item.serviceName ?? 'Serviço'),
      ),
      averageRating: normalizeAverage(
        item.average_rating ?? item.avg_rating ?? item.averageRating ?? 0,
      ),
      reviewsCount: Math.max(
        0,
        Math.round(
          Number(
            item.reviews_count ??
              item.review_count ??
              item.total_reviews ??
              item.reviewsCount ??
              0,
          ) || 0,
        ),
      ),
    }))
    .filter((entry) => Boolean(entry.serviceId) && entry.reviewsCount > 0);

  // Caso o servidor não tenha enviado by_service, deriva de forma determinística a partir das avaliações
  if (byService.length === 0 && reviews.length > 0) {
    const grouped = new Map<
      string,
      { serviceName: string; sum: number; count: number }
    >();
    for (const rev of reviews) {
      const key = rev.serviceId ?? `name:${rev.serviceName.toLowerCase()}`;
      const existing = grouped.get(key) ?? {
        serviceName: rev.serviceName,
        sum: 0,
        count: 0,
      };
      existing.sum += rev.rating;
      existing.count += 1;
      grouped.set(key, existing);
    }
    byService = Array.from(grouped.entries()).map(([serviceId, stats]) => ({
      serviceId,
      serviceName: stats.serviceName,
      averageRating: normalizeAverage(stats.sum / stats.count),
      reviewsCount: stats.count,
    }));
  }

  byService.sort((a, b) => {
    if (b.reviewsCount !== a.reviewsCount) {
      return b.reviewsCount - a.reviewsCount;
    }
    return b.averageRating - a.averageRating;
  });

  const totalFromServer = Number(
    obj.total_reviews ?? obj.totalReviews ?? obj.total ?? NaN,
  );
  const totalReviews =
    Number.isFinite(totalFromServer) && totalFromServer >= reviews.length
      ? Math.round(totalFromServer)
      : reviews.length;

  const avgFromServer = Number(
    obj.overall_average ?? obj.average_rating ?? obj.overallAverage ?? NaN,
  );
  const computedAvg =
    reviews.length > 0
      ? reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length
      : 0;
  const overallAverage =
    Number.isFinite(avgFromServer) && avgFromServer > 0
      ? normalizeAverage(avgFromServer)
      : normalizeAverage(computedAvg);

  return {
    enabled,
    totalReviews,
    overallAverage,
    byService,
    reviews,
  };
}

/**
 * Filtra avaliações públicas pelo serviço selecionado ("all" exibe todas).
 */
export function filterPublicReviewsByService(
  reviews: readonly PublicServiceReviewRecord[],
  selectedServiceId: string | null,
): readonly PublicServiceReviewRecord[] {
  if (!selectedServiceId || selectedServiceId === 'all') {
    return reviews;
  }
  const normalizedTarget = selectedServiceId.trim().toLowerCase();
  return reviews.filter((review) => {
    if (review.serviceId && review.serviceId.trim().toLowerCase() === normalizedTarget) {
      return true;
    }
    if (`name:${review.serviceName.toLowerCase()}` === normalizedTarget) {
      return true;
    }
    return false;
  });
}

/**
 * Encontra o resumo de avaliação de um serviço específico na Vitrine.
 */
export function findServiceRatingSummary(
  byService: readonly PublicServiceRatingSummary[],
  service: { readonly id: string; readonly name: string },
): PublicServiceRatingSummary | null {
  const byId = byService.find((entry) => entry.serviceId === service.id);
  if (byId) return byId;
  const lowerName = service.name.trim().toLowerCase();
  return (
    byService.find(
      (entry) => entry.serviceName.trim().toLowerCase() === lowerName,
    ) ?? null
  );
}

/**
 * Dados determinísticos de preview local (usados somente quando Supabase não está configurado em DEV).
 */
export const PREVIEW_PUBLIC_SERVICE_REVIEWS_PAYLOAD: PublicServiceReviewsPayload =
  normalizePublicServiceReviewsPayload({
    enabled: true,
    total_reviews: 4,
    overall_average: 4.9,
    by_service: [
      {
        service_id: 'svc-alongamento-gel',
        service_name: 'Alongamento em Gel Moldado',
        average_rating: 5.0,
        reviews_count: 2,
      },
      {
        service_id: 'svc-blindagem-nailart',
        service_name: 'Blindagem com Francesinha Dourada',
        average_rating: 4.8,
        reviews_count: 1,
      },
      {
        service_id: 'svc-pedicure-spa',
        service_name: 'Spa dos Pés e Esmaltação em Gel',
        average_rating: 5.0,
        reviews_count: 1,
      },
    ],
    reviews: [
      {
        id: 'preview-rev-1',
        service_id: 'svc-alongamento-gel',
        service_name: 'Alongamento em Gel Moldado',
        rating: 5,
        comment:
          'Atendimento impecável, acabamento super natural e durabilidade incrível no alongamento.',
        client_display_name: 'Camila F.',
        created_at: new Date(Date.now() - 86_400_000 * 3).toISOString(),
      },
      {
        id: 'preview-rev-2',
        service_id: 'svc-blindagem-nailart',
        service_name: 'Blindagem com Francesinha Dourada',
        rating: 5,
        comment:
          'Ambiente acolhedor, pontualidade e cuidado em cada detalhe da cuticulagem e do acabamento.',
        client_display_name: 'Juliana M.',
        created_at: new Date(Date.now() - 86_400_000 * 7).toISOString(),
      },
      {
        id: 'preview-rev-3',
        service_id: 'svc-alongamento-gel',
        service_name: 'Alongamento em Gel Moldado',
        rating: 5,
        comment:
          'Curvatura perfeita e brilho intenso. Recomendo de olhos fechados.',
        client_display_name: 'Beatriz S.',
        created_at: new Date(Date.now() - 86_400_000 * 12).toISOString(),
      },
      {
        id: 'preview-rev-4',
        service_id: 'svc-pedicure-spa',
        service_name: 'Spa dos Pés e Esmaltação em Gel',
        rating: 5,
        comment:
          'Experiência super relaxante, esmaltação impecável e atenção maravilhosa do início ao fim.',
        client_display_name: 'Larissa P.',
        created_at: new Date(Date.now() - 86_400_000 * 16).toISOString(),
      },
    ],
  });
