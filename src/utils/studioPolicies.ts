/**
 * Regras dinâmicas de políticas de agendamento, cancelamento, tolerância de atraso
 * e reagendamento por perda de tempo — 100% conectadas à configuração do Administrador.
 * Zero hardcode de "24h" ou "15 min".
 */

import { getManausDateParts, getManausMinutesNow, timeToMinutes } from './scheduling';

export const STUDIO_POLICIES_CACHE_KEY = 'studio_policies';

export interface StudioSchedulePolicies {
  readonly timezone: string;
  readonly cancellationDeadlineHours: number;
  readonly delayToleranceMinutes: number;
  readonly slotIntervalMinutes: number;
  readonly serverNowLocal: string | null;
  readonly serverNow: string | null;
}

export interface AppointmentPolicyEvaluation {
  readonly ok: boolean;
  readonly appointmentId: string;
  readonly status: string;
  readonly timezone: string;
  readonly minutesUntilAppointment: number;
  readonly cancellationDeadlineHours: number;
  readonly cancellationDeadlineAt: string | null;
  readonly isWithinCancellationDeadline: boolean;
  readonly delayToleranceMinutes: number;
  readonly toleranceEndAt: string | null;
  readonly isPastTolerance: boolean;
  readonly hasMissedTime: boolean;
  readonly canClientCancelDirectly: boolean;
  readonly canClientRequestLateCancellation: boolean;
  readonly canClientRescheduleDirectly: boolean;
  readonly canClientRequestMissedTimeReschedule: boolean;
  readonly canClientRequestLateReschedule: boolean;
  readonly policySummaryMessage: string;
  readonly studioPolicies: StudioSchedulePolicies;
}

export function formatDeadlineHoursLabel(hours: number): string {
  const safe = Math.max(0, Math.round(Number(hours) || 0));
  if (safe === 1) return '1 hora';
  return `${safe} horas`;
}

export function formatToleranceMinutesLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(Number(minutes) || 0));
  if (safe === 1) return '1 minuto';
  return `${safe} min`;
}

export function normalizeStudioSchedulePolicies(
  raw: unknown,
  fallback?: Partial<StudioSchedulePolicies>,
): StudioSchedulePolicies {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const rawHours =
    obj.cancellation_deadline_hours ??
    obj.cancellation_limit_hours ??
    obj.cancellationDeadlineHours ??
    obj.cancellationLimitHours ??
    fallback?.cancellationDeadlineHours;

  const rawTolerance =
    obj.delay_tolerance_minutes ??
    obj.late_tolerance_minutes ??
    obj.delayToleranceMinutes ??
    obj.lateToleranceMinutes ??
    fallback?.delayToleranceMinutes;

  const rawInterval =
    obj.slot_interval_minutes ??
    obj.slotIntervalMinutes ??
    fallback?.slotIntervalMinutes;

  const parsedHours = Number(rawHours);
  const parsedTolerance = Number(rawTolerance);
  const parsedInterval = Number(rawInterval);

  return {
    timezone:
      typeof (obj.studio_timezone ?? obj.timezone) === 'string' &&
      String(obj.studio_timezone ?? obj.timezone).trim()
        ? String(obj.studio_timezone ?? obj.timezone).trim()
        : (fallback?.timezone ?? 'America/Manaus'),
    cancellationDeadlineHours:
      Number.isFinite(parsedHours) && parsedHours >= 0 ? parsedHours : 24,
    delayToleranceMinutes:
      Number.isFinite(parsedTolerance) && parsedTolerance >= 0
        ? parsedTolerance
        : 15,
    slotIntervalMinutes:
      Number.isFinite(parsedInterval) && parsedInterval >= 5
        ? parsedInterval
        : 30,
    serverNowLocal:
      typeof obj.server_now_local === 'string' ? obj.server_now_local : null,
    serverNow: typeof obj.server_now === 'string' ? obj.server_now : null,
  };
}

export function normalizeAppointmentPolicyEvaluation(
  raw: unknown,
  fallbackAppointmentId = '',
): AppointmentPolicyEvaluation {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const studioPolicies = normalizeStudioSchedulePolicies(
    obj.studio_policies ?? obj,
  );
  const cancellationDeadlineHours =
    Number.isFinite(Number(obj.cancellation_deadline_hours))
      ? Number(obj.cancellation_deadline_hours)
      : studioPolicies.cancellationDeadlineHours;
  const delayToleranceMinutes =
    Number.isFinite(Number(obj.delay_tolerance_minutes))
      ? Number(obj.delay_tolerance_minutes)
      : studioPolicies.delayToleranceMinutes;
  const isWithinCancellationDeadline = Boolean(
    obj.is_within_cancellation_deadline,
  );
  const isPastTolerance = Boolean(obj.is_past_tolerance);
  const hasMissedTime = Boolean(obj.has_missed_time ?? isPastTolerance);

  const defaultSummary = hasMissedTime
    ? `O horário deste agendamento já passou da tolerância configurada de ${formatToleranceMinutesLabel(delayToleranceMinutes)}. Você pode solicitar reagendamento para análise da administração.`
    : isWithinCancellationDeadline
      ? `Você está dentro do prazo de ${formatDeadlineHoursLabel(cancellationDeadlineHours)} de antecedência configurado pelo estúdio.`
      : `Fora do prazo de ${formatDeadlineHoursLabel(cancellationDeadlineHours)} configurado pelo estúdio. A solicitação será enviada para decisão da administração.`;

  return {
    ok: obj.ok !== false,
    appointmentId: String(obj.appointment_id ?? fallbackAppointmentId),
    status: String(obj.status ?? 'confirmed'),
    timezone:
      typeof obj.timezone === 'string' && obj.timezone.trim()
        ? obj.timezone.trim()
        : studioPolicies.timezone,
    minutesUntilAppointment: Number(obj.minutes_until_appointment ?? 0) || 0,
    cancellationDeadlineHours,
    cancellationDeadlineAt:
      typeof obj.cancellation_deadline_at === 'string'
        ? obj.cancellation_deadline_at
        : null,
    isWithinCancellationDeadline,
    delayToleranceMinutes,
    toleranceEndAt:
      typeof obj.tolerance_end_at === 'string' ? obj.tolerance_end_at : null,
    isPastTolerance,
    hasMissedTime,
    canClientCancelDirectly: Boolean(
      obj.can_client_cancel_directly ?? isWithinCancellationDeadline,
    ),
    canClientRequestLateCancellation: Boolean(
      obj.can_client_request_late_cancellation ??
        (!isWithinCancellationDeadline && !hasMissedTime),
    ),
    canClientRescheduleDirectly: Boolean(
      obj.can_client_reschedule_directly ?? isWithinCancellationDeadline,
    ),
    canClientRequestMissedTimeReschedule: Boolean(
      obj.can_client_request_missed_time_reschedule ?? hasMissedTime,
    ),
    canClientRequestLateReschedule: Boolean(
      obj.can_client_request_late_reschedule ??
        (!isWithinCancellationDeadline && !hasMissedTime),
    ),
    policySummaryMessage:
      typeof obj.policy_summary_message === 'string' &&
      obj.policy_summary_message.trim()
        ? obj.policy_summary_message.trim()
        : defaultSummary,
    studioPolicies,
  };
}

/**
 * Calcula minutos restantes até o horário agendado usando o fuso America/Manaus
 * (espelhando exatamente a lógica de `get_appointment_policy_evaluation` no banco).
 */
export function computeMinutesUntilAppointmentManaus(
  scheduledDate: string,
  startTime: string,
  now: Date = new Date(),
): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduledDate.trim());
  if (!match) return 0;
  const aptMinutesOfDay = timeToMinutes(startTime);
  if (aptMinutesOfDay < 0) return 0;

  const aptDateUtc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    0,
    aptMinutesOfDay,
    0,
  );
  const nowParts = getManausDateParts(now);
  const nowMinutesOfDay = getManausMinutesNow(now);
  const nowManausAsUtc = Date.UTC(
    nowParts.year,
    nowParts.month - 1,
    nowParts.day,
    0,
    nowMinutesOfDay,
    0,
  );

  return Math.round((aptDateUtc - nowManausAsUtc) / 60_000);
}

/**
 * Avalia localmente (para preview ou exibição síncrona imediata antes da RPC)
 * as políticas dinâmicas de um agendamento — sem NENHUM prazo hardcoded.
 */
export function evaluateLocalAppointmentPolicy(input: {
  readonly appointmentId: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly status: string;
  readonly policies: StudioSchedulePolicies;
  readonly now?: Date;
}): AppointmentPolicyEvaluation {
  const now = input.now ?? new Date();
  const minutesUntil = computeMinutesUntilAppointmentManaus(
    input.scheduledDate,
    input.startTime,
    now,
  );
  const deadlineMinutes = input.policies.cancellationDeadlineHours * 60;
  const toleranceMinutes = input.policies.delayToleranceMinutes;

  const isStatusMissed =
    input.status === 'suspended' || input.status === 'missed_deadline';
  const isPastTolerance =
    isStatusMissed || minutesUntil < -Math.max(0, toleranceMinutes);
  const isActive =
    input.status === 'confirmed' ||
    input.status === 'pending' ||
    isStatusMissed;
  const isWithinDeadline =
    !isPastTolerance &&
    (input.status === 'confirmed' || input.status === 'pending') &&
    minutesUntil >= deadlineMinutes;

  const canCancelDirectly =
    (input.status === 'confirmed' || input.status === 'pending') &&
    isWithinDeadline;
  const canRequestLateCancel =
    (input.status === 'confirmed' || input.status === 'pending') &&
    !isWithinDeadline &&
    !isPastTolerance;
  const canRequestMissedTimeReschedule = isActive && isPastTolerance;
  const canRequestLateReschedule =
    (input.status === 'confirmed' || input.status === 'pending') &&
    !isWithinDeadline &&
    !isPastTolerance;

  const hoursLabel = formatDeadlineHoursLabel(
    input.policies.cancellationDeadlineHours,
  );
  const tolLabel = formatToleranceMinutesLabel(
    input.policies.delayToleranceMinutes,
  );

  const policySummaryMessage = canRequestMissedTimeReschedule
    ? `O horário deste agendamento já ultrapassou a tolerância de ${tolLabel}. Você pode solicitar reagendamento para um novo horário futuro.`
    : canCancelDirectly
      ? `Dentro do prazo configurado de ${hoursLabel} de antecedência. O cancelamento será processado imediatamente.`
      : `Fora do prazo configurado de ${hoursLabel} de antecedência. Seu pedido será enviado para decisão da administração (o horário não será liberado automaticamente).`;

  return {
    ok: true,
    appointmentId: input.appointmentId,
    status: input.status,
    timezone: input.policies.timezone,
    minutesUntilAppointment: minutesUntil,
    cancellationDeadlineHours: input.policies.cancellationDeadlineHours,
    cancellationDeadlineAt: null,
    isWithinCancellationDeadline: isWithinDeadline,
    delayToleranceMinutes: input.policies.delayToleranceMinutes,
    toleranceEndAt: null,
    isPastTolerance,
    hasMissedTime: isPastTolerance,
    canClientCancelDirectly: canCancelDirectly,
    canClientRequestLateCancellation: canRequestLateCancel,
    canClientRescheduleDirectly: canCancelDirectly,
    canClientRequestMissedTimeReschedule: canRequestMissedTimeReschedule,
    canClientRequestLateReschedule: canRequestLateReschedule,
    policySummaryMessage,
    studioPolicies: input.policies,
  };
}

/**
 * Determina se um agendamento do cliente ultrapassou o horário/tolerância configurada
 * e está elegível para o fluxo explícito de "Solicitar Reagendamento".
 */
export function isAppointmentMissedTimeClientView(input: {
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly status: string;
  readonly delayToleranceMinutes: number;
  readonly now?: Date;
}): boolean {
  if (input.status === 'suspended' || input.status === 'missed_deadline') {
    return true;
  }
  if (input.status !== 'confirmed' && input.status !== 'pending') {
    return false;
  }
  const minutesUntil = computeMinutesUntilAppointmentManaus(
    input.scheduledDate,
    input.startTime,
    input.now ?? new Date(),
  );
  return minutesUntil < -Math.max(0, input.delayToleranceMinutes);
}
