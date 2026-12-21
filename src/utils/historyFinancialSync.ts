/**
 * Utilitários puros para sincronização financeira, valores cobrados,
 * exclusão de histórico (Admin e Cliente) e submissão segura de avaliações.
 */

export const CASH_DELETE_INVALIDATION_KEYS = [
  'cash',
  'cash_overview',
  'admin:cash:overview',
  'monthly_closing',
  'appointments',
  'agenda_grid',
  'history',
  'client_history',
  'client:history',
  'payments',
  'receipts',
  'reviews',
  'pending_reviews',
  'dashboard',
  'pendencies',
  'archives',
  'notifications',
  'admin_notifications',
  'client_notifications',
] as const;

export const ADMIN_HISTORY_DELETE_INVALIDATION_KEYS = [
  'cash',
  'cash_overview',
  'admin:cash:overview',
  'monthly_closing',
  'appointments',
  'agenda_grid',
  'history',
  'client_history',
  'client:history',
  'payments',
  'receipts',
  'reviews',
  'pending_reviews',
  'public_reviews',
  'public:reviews',
  'admin:reviews',
  'dashboard',
  'notifications',
  'admin_notifications',
  'client_notifications',
] as const;

export const CLIENT_HISTORY_DELETE_INVALIDATION_KEYS = [
  'history',
  'client_history',
  'client:history',
  'appointments',
  'client:appointments',
  'payments',
  'receipts',
  'reviews',
  'pending_reviews',
  'public_reviews',
  'public:reviews',
  'client:dashboard',
  'notifications',
  'client_notifications',
] as const;

export const CLIENT_REVIEW_SUBMIT_INVALIDATION_KEYS = [
  'history',
  'client_history',
  'client:history',
  'reviews',
  'pending_reviews',
  'public_reviews',
  'public:reviews',
  'admin:reviews',
  'notifications',
  'client_notifications',
  'client:dashboard',
] as const;

export interface ChargedAmountSources {
  readonly paymentAmountPaid?: number | string | null;
  readonly paymentAmount?: number | string | null;
  readonly amountPaid?: number | string | null;
  readonly amount?: number | string | null;
  readonly finalPrice?: number | string | null;
  readonly totalPrice?: number | string | null;
  readonly chargedAmount?: number | string | null;
  readonly price?: number | string | null;
  readonly servicePrice?: number | string | null;
}

function toValidMoneyNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100) / 100;
}

/**
 * Resolve o valor financeiro canônico exibido em todas as telas (Admin e Cliente):
 * Prioriza sempre o valor efetivamente pago/lançado no atendimento,
 * nunca permitindo que um preço desatualizado de catálogo sobrescreva o valor cobrado.
 *
 * Ordem estrita:
 * 1. payment.amount_paid (> 0)
 * 2. payment.amount (> 0)
 * 3. appointment.charged_amount / final_price / total_price (> 0)
 * 4. appointment.price (> 0)
 * 5. service_price / fallback numérico >= 0
 */
export function resolveChargedAmount(sources: ChargedAmountSources): number {
  const positiveCandidates = [
    sources.paymentAmountPaid,
    sources.paymentAmount,
    sources.amountPaid,
    sources.amount,
    sources.chargedAmount,
    sources.finalPrice,
    sources.totalPrice,
    sources.price,
    sources.servicePrice,
  ];

  for (const candidate of positiveCandidates) {
    const num = toValidMoneyNumber(candidate);
    if (num !== null && num > 0) {
      return num;
    }
  }

  for (const candidate of positiveCandidates) {
    const num = toValidMoneyNumber(candidate);
    if (num !== null) {
      return num;
    }
  }

  return 0;
}

export interface FastHistoryItemRecord {
  readonly id: string;
  readonly appointmentId: string;
  readonly bookingCode: string;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly status: string;
  readonly paymentStatus: string;
  readonly paymentDueDate: string | null;
  readonly amount: number;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly hasFinancialEntry: boolean;
  readonly reviewId: string | null;
  readonly reviewRating: number | null;
  readonly reviewComment: string;
  readonly reviewCreatedAt: string | null;
  readonly canReview: boolean;
  readonly completedAt: string | null;
}

export function normalizeFastHistoryItem(
  raw: Record<string, unknown>,
): FastHistoryItemRecord {
  const appointmentId = String(raw.appointment_id ?? raw.id ?? '').trim();
  const amountPaid = toValidMoneyNumber(raw.amount_paid) ?? 0;
  const amountPending = toValidMoneyNumber(raw.amount_pending) ?? 0;
  const resolvedAmount = resolveChargedAmount({
    paymentAmountPaid: raw.payment_amount_paid as number | string | null,
    paymentAmount: raw.payment_amount as number | string | null,
    amountPaid: raw.amount_paid as number | string | null,
    amount: raw.amount as number | string | null,
    chargedAmount: raw.charged_amount as number | string | null,
    finalPrice: raw.final_price as number | string | null,
    totalPrice: raw.total_price as number | string | null,
    price: raw.price as number | string | null,
    servicePrice: raw.service_price as number | string | null,
  });

  const reviewObj =
    raw.review && typeof raw.review === 'object' && !Array.isArray(raw.review)
      ? (raw.review as Record<string, unknown>)
      : null;

  const reviewIdRaw = raw.review_id ?? reviewObj?.id ?? null;
  const reviewRatingRaw = raw.review_rating ?? reviewObj?.rating ?? null;
  const reviewCommentRaw = raw.review_comment ?? reviewObj?.comment ?? '';
  const reviewCreatedAtRaw =
    raw.review_created_at ?? reviewObj?.created_at ?? null;

  const status = String(raw.status ?? 'completed').trim() || 'completed';
  const reviewId =
    typeof reviewIdRaw === 'string' && reviewIdRaw.trim()
      ? reviewIdRaw.trim()
      : null;
  const reviewRating =
    reviewRatingRaw !== null &&
    reviewRatingRaw !== undefined &&
    Number.isFinite(Number(reviewRatingRaw))
      ? Math.max(1, Math.min(5, Math.round(Number(reviewRatingRaw))))
      : null;

  return {
    id: appointmentId,
    appointmentId,
    bookingCode: String(raw.booking_code ?? '').trim(),
    serviceId:
      typeof raw.service_id === 'string' && raw.service_id.trim()
        ? raw.service_id.trim()
        : null,
    serviceName: String(raw.service_name ?? 'Atendimento').trim() || 'Atendimento',
    scheduledDate: String(raw.scheduled_date ?? '').slice(0, 10),
    startTime: String(raw.start_time ?? '09:00').slice(0, 5),
    endTime: String(raw.end_time ?? '').slice(0, 5),
    status,
    paymentStatus: String(raw.payment_status ?? 'paid').trim() || 'paid',
    paymentDueDate:
      typeof raw.payment_due_date === 'string' && raw.payment_due_date.trim()
        ? raw.payment_due_date.trim().slice(0, 10)
        : null,
    amount: resolvedAmount,
    amountPaid,
    amountPending,
    hasFinancialEntry:
      raw.has_financial_entry === true ||
      Boolean(raw.payment_id) ||
      amountPaid > 0,
    reviewId,
    reviewRating,
    reviewComment: typeof reviewCommentRaw === 'string' ? reviewCommentRaw.trim() : '',
    reviewCreatedAt:
      typeof reviewCreatedAtRaw === 'string' && reviewCreatedAtRaw.trim()
        ? reviewCreatedAtRaw.trim()
        : null,
    canReview:
      typeof raw.can_review === 'boolean'
        ? raw.can_review
        : status === 'completed' && !reviewId,
    completedAt:
      typeof raw.completed_at === 'string' && raw.completed_at.trim()
        ? raw.completed_at.trim()
        : null,
  };
}

export interface ClientReviewRpcPayload {
  readonly p_appointment_id: string;
  readonly p_rating: number;
  readonly p_comment: string | null;
  readonly p_is_public: boolean;
}

/**
 * Monta exatamente o payload de 4 parâmetros exigido pela RPC
 * `public.client_submit_review(p_appointment_id, p_rating, p_comment, p_is_public)`.
 * Nunca envia `undefined`.
 */
export function buildClientReviewRpcPayload(input: {
  readonly appointmentId: string;
  readonly rating: number;
  readonly comment?: string | null;
  readonly isPublic?: boolean;
}): ClientReviewRpcPayload {
  const appointmentId = String(input.appointmentId ?? '').trim();
  const parsedRating = Math.round(Number(input.rating));
  const clampedRating = Number.isFinite(parsedRating)
    ? Math.max(1, Math.min(5, parsedRating))
    : 5;
  const trimmedComment =
    typeof input.comment === 'string' ? input.comment.trim() : '';

  return {
    p_appointment_id: appointmentId,
    p_rating: clampedRating,
    p_comment: trimmedComment.length > 0 ? trimmedComment.slice(0, 500) : null,
    p_is_public: input.isPublic !== false,
  };
}

/**
 * Extrai mensagem limpa e fiel ao erro real da RPC `client_submit_review`.
 * NUNCA mascara falhas de avaliação da cliente como
 * "Sem permissão administrativa para gravar este registro".
 */
export function extractClientReviewErrorMessage(
  error: unknown,
  fallback = 'Não foi possível enviar sua avaliação agora. Tente novamente.',
): string {
  const rawMessage =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : error &&
            typeof error === 'object' &&
            'message' in error &&
            typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : '';

  const trimmed = rawMessage.trim();
  if (!trimmed) return fallback;

  const lower = trimmed.toLowerCase();
  if (lower.includes('permissão administrativa')) {
    return 'Não foi possível validar sua conta para enviar esta avaliação. Atualize a página e tente novamente.';
  }
  if (lower.includes('jwt expired') || lower.includes('invalid jwt')) {
    return 'Sua sessão expirou. Faça login novamente para enviar sua avaliação.';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Sem conexão no momento. Verifique sua internet e tente novamente.';
  }
  if (lower.includes('not_authenticated') || lower.includes('não autenticado')) {
    return 'Faça login novamente para enviar sua avaliação.';
  }
  if (lower.includes('not_completed') || lower.includes('concluído')) {
    return trimmed;
  }
  if (lower.includes('appointment_not_found') || lower.includes('não encontrado')) {
    return 'Atendimento não encontrado para avaliação.';
  }
  if (lower.includes('permission denied') || lower.includes('row-level security')) {
    return 'Não foi possível validar sua permissão neste atendimento. Recarregue o aplicativo e tente novamente.';
  }

  return trimmed;
}
