import { escapeCsvCell } from './reportsAnalytics.ts';
import {
  formatDateBR,
  toStudioIsoDate,
  type AppointmentStatus,
} from './scheduling.ts';

export const LOYALTY_STAMPS_PER_REWARD = 5;

export interface LoyaltyCompletedAppointmentInput {
  readonly id: string;
  readonly scheduledDate: string;
  readonly serviceName: string;
  readonly status: AppointmentStatus;
}

export interface LoyaltyStampSlot {
  readonly index: number;
  readonly filled: boolean;
  readonly earnedDate: string | null;
  readonly serviceName: string | null;
  readonly appointmentId: string | null;
}

export interface LoyaltyProgressSummary {
  readonly stampsRequired: number;
  readonly completedCount: number;
  readonly currentStamps: number;
  readonly remainingForNextReward: number;
  readonly rewardsUnlocked: number;
  readonly hasAvailableReward: boolean;
  readonly rewardTitle: string;
  readonly rewardVoucherCode: string | null;
  readonly slots: readonly LoyaltyStampSlot[];
}

export interface ClientReviewRecord {
  readonly id: string;
  readonly appointmentId: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly rating: number;
  readonly testimonial: string;
  readonly createdAt: string;
}

export interface ClientConsentSummary {
  readonly id: string;
  readonly termsVersion: string;
  readonly termsTitle: string;
  readonly consentedAt: string;
  readonly consentGiven: boolean;
}

export interface ClientPrivacyExportPayload {
  readonly exportedAt: string;
  readonly platform: string;
  readonly profile: {
    readonly id: string;
    readonly fullName: string;
    readonly email: string;
    readonly phone: string;
    readonly cpf: string;
    readonly role: string;
    readonly createdAt?: string;
  };
  readonly consents: readonly ClientConsentSummary[];
  readonly appointments: readonly {
    readonly id: string;
    readonly scheduledDate: string;
    readonly startTime: string;
    readonly serviceName: string;
    readonly status: string;
    readonly price: number;
    readonly bookingCode: string;
  }[];
  readonly receipts: readonly {
    readonly id: string;
    readonly paidAt: string | null;
    readonly serviceName: string;
    readonly method: string | null;
    readonly amountPaid: number;
    readonly amountPending: number;
  }[];
  readonly reviews: readonly ClientReviewRecord[];
  readonly loyaltySummary: {
    readonly completedAppointments: number;
    readonly currentStamps: number;
    readonly stampsRequired: number;
    readonly rewardsUnlocked: number;
  };
}

export function computeLoyaltyProgress(
  appointments: readonly LoyaltyCompletedAppointmentInput[],
  redeemedRewardsCount = 0,
  options?: {
    readonly stampsRequired?: number;
    readonly rewardTitle?: string;
    readonly programTitle?: string;
  },
): LoyaltyProgressSummary {
  const stampsRequired = Math.max(
    2,
    Math.min(20, Math.trunc(options?.stampsRequired ?? LOYALTY_STAMPS_PER_REWARD)),
  );
  const rewardTitle =
    options?.rewardTitle?.trim() ||
    'Hidratação de Cutículas Premium ou 15% de benefício no próximo atendimento';

  const completed = appointments
    .filter((apt) => apt.status === 'completed')
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));

  const completedCount = completed.length;
  const totalCyclesCompleted = Math.floor(completedCount / stampsRequired);
  const safeRedeemed = Math.max(
    0,
    Math.min(totalCyclesCompleted, Math.floor(redeemedRewardsCount)),
  );
  const rewardsUnlocked = Math.max(0, totalCyclesCompleted - safeRedeemed);
  const hasAvailableReward = rewardsUnlocked > 0;

  // Quando a cliente fecha exatamente um ciclo com benefício disponível,
  // exibimos todos os carimbos dourados preenchidos para celebrar a conquista.
  const remainder = completedCount % stampsRequired;
  const currentStamps =
    completedCount > 0 && remainder === 0 && hasAvailableReward
      ? stampsRequired
      : remainder;

  const remainingForNextReward = hasAvailableReward
    ? 0
    : stampsRequired - currentStamps;

  const sliceStart = Math.max(0, completedCount - currentStamps);
  const activeCycleAppointments = completed.slice(sliceStart);

  const slots: LoyaltyStampSlot[] = Array.from(
    { length: stampsRequired },
    (_, idx) => {
      const earned = activeCycleAppointments[idx] ?? null;
      return {
        index: idx + 1,
        filled: Boolean(earned),
        earnedDate: earned?.scheduledDate ?? null,
        serviceName: earned?.serviceName ?? null,
        appointmentId: earned?.id ?? null,
      };
    },
  );

  const rewardVoucherCode = hasAvailableReward
    ? `FID-MQ-${String(totalCyclesCompleted * stampsRequired).padStart(3, '0')}`
    : null;

  return {
    stampsRequired,
    completedCount,
    currentStamps,
    remainingForNextReward,
    rewardsUnlocked,
    hasAvailableReward,
    rewardTitle,
    rewardVoucherCode,
    slots,
  };
}

export function findNextPendingReviewAppointment<
  T extends {
    readonly id: string;
    readonly status: AppointmentStatus;
    readonly scheduledDate: string;
  },
>(
  appointments: readonly T[],
  existingReviews: readonly { readonly appointmentId: string }[],
  dismissedAppointmentIds: ReadonlySet<string> = new Set(),
): T | null {
  const reviewedIds = new Set(existingReviews.map((r) => r.appointmentId));
  const candidates = appointments
    .filter(
      (apt) =>
        apt.status === 'completed' &&
        !reviewedIds.has(apt.id) &&
        !dismissedAppointmentIds.has(apt.id),
    )
    .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate));

  return candidates[0] ?? null;
}

export function validateClientReviewInput(input: {
  readonly rating: number;
  readonly testimonial?: string;
}): {
  readonly valid: boolean;
  readonly rating: number;
  readonly testimonial: string;
  readonly error?: string;
} {
  const rating = Math.trunc(Number(input.rating));
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return {
      valid: false,
      rating: 0,
      testimonial: '',
      error: 'Selecione uma nota entre 1 e 5 estrelas.',
    };
  }
  const testimonial = String(input.testimonial ?? '').trim().slice(0, 500);
  return { valid: true, rating, testimonial };
}

const SENSITIVE_KEYS = new Set([
  'password',
  'password_hash',
  'token_hash',
  'code_hash',
  'p256dh',
  'auth',
  'ip_hash',
  'ip_address',
  'service_role_key',
  'vapid_private_key',
  'access_token',
  'refresh_token',
  'secret',
  'smtp_password',
]);

export function stripSensitiveFieldsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveFieldsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        continue;
      }
      clean[key] = stripSensitiveFieldsDeep(val);
    }
    return clean as T;
  }
  return value;
}

export function sanitizeOwnerBackupPayload<T extends Record<string, unknown>>(
  rawBackup: T,
): T {
  return stripSensitiveFieldsDeep(rawBackup);
}

export function buildClientPrivacyJson(
  payload: ClientPrivacyExportPayload,
): string {
  const sanitized = stripSensitiveFieldsDeep(payload);
  return JSON.stringify(sanitized, null, 2);
}

export function buildClientPrivacyCsv(
  payload: ClientPrivacyExportPayload,
): string {
  const lines: string[] = [];
  const pushRow = (cells: readonly unknown[]) => {
    lines.push(cells.map(escapeCsvCell).join(';'));
  };

  pushRow(['Portabilidade de Dados LGPD — Mariane Quintiliano Nail Designer']);
  pushRow(['Exportado em', payload.exportedAt]);
  lines.push('');

  pushRow(['DADOS CADASTRAIS']);
  pushRow(['Nome Completo', payload.profile.fullName]);
  pushRow(['E-mail', payload.profile.email]);
  pushRow(['Telefone', payload.profile.phone || '-']);
  pushRow(['CPF', payload.profile.cpf || '-']);
  pushRow([
    'Programa de Fidelidade',
    `${payload.loyaltySummary.currentStamps}/${payload.loyaltySummary.stampsRequired} carimbos (${payload.loyaltySummary.completedAppointments} atendimentos concluídos)`,
  ]);
  lines.push('');

  pushRow(['CONSENTIMENTOS LGPD']);
  pushRow(['Versão', 'Título', 'Status', 'Data do Aceite']);
  for (const consent of payload.consents) {
    pushRow([
      consent.termsVersion,
      consent.termsTitle,
      consent.consentGiven ? 'Aceito' : 'Revogado',
      consent.consentedAt,
    ]);
  }
  lines.push('');

  pushRow(['HISTÓRICO DE ATENDIMENTOS']);
  pushRow(['Data', 'Horário', 'Código', 'Serviço', 'Status', 'Valor (R$)']);
  for (const apt of payload.appointments) {
    pushRow([
      formatDateBR(apt.scheduledDate),
      apt.startTime,
      apt.bookingCode || '-',
      apt.serviceName,
      apt.status,
      Number(apt.price || 0).toFixed(2).replace('.', ','),
    ]);
  }
  lines.push('');

  pushRow(['RECIBOS PAGOS']);
  pushRow(['Data Pagamento', 'Serviço', 'Forma', 'Valor Pago (R$)']);
  for (const rec of payload.receipts) {
    pushRow([
      rec.paidAt ? formatDateBR(toStudioIsoDate(rec.paidAt)) : '-',
      rec.serviceName,
      rec.method ?? 'A definir',
      Number(rec.amountPaid || 0).toFixed(2).replace('.', ','),
    ]);
  }
  lines.push('');

  pushRow(['MINHAS AVALIAÇÕES']);
  pushRow(['Data', 'Serviço', 'Estrelas', 'Depoimento']);
  for (const rev of payload.reviews) {
    pushRow([
      formatDateBR(rev.scheduledDate),
      rev.serviceName,
      rev.rating,
      rev.testimonial || '-',
    ]);
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
