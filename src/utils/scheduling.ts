import type { ServicePeriod } from './catalog';

export type AppointmentStatus =
  | 'pending'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'suspended'
  | 'cancelled_after_suspension'
  | 'cancelled'
  | 'cancelled_by_admin'
  | 'cancelled_in_time'
  | 'rescheduled'
  | 'missed_deadline'
  | 'no_show';

export type WhatsappMode = 'wa_me_business' | 'cloud_api';

export interface BusinessSettingsData {
  readonly id?: string;
  readonly studioName: string;
  readonly phoneWhatsapp: string;
  readonly whatsappMode: WhatsappMode;
  readonly lateToleranceMinutes: number;
  readonly cancellationLimitHours: number;
  readonly slotIntervalMinutes: number;
  readonly morningStart: string | null;
  readonly morningEnd: string | null;
  readonly afternoonStart: string | null;
  readonly afternoonEnd: string | null;
  readonly nightStart: string | null;
  readonly nightEnd: string | null;
  readonly updatedAt?: string;
}

export type AppointmentBookingOrigin =
  | 'standard'
  | 'rescheduled'
  | 'missed_deadline_queue'
  | 'admin_manual'
  | 'admin_pre_registered'
  | 'admin_for_registered'
  | 'admin_for_preregistered'
  | 'late_reschedule_by_admin'
  | 'admin_rescheduled_preregistered'
  | 'renewal_rescheduled';

export type BlockedTimeType = 'full_day' | 'period' | 'custom_slot';

export type PreRegistrationContactChannel = 'whatsapp' | 'instagram';

export interface PreRegisteredClientRecord {
  readonly id: string;
  readonly firstName: string;
  readonly phone: string | null;
  readonly contactChannel: PreRegistrationContactChannel;
  readonly claimedUserId: string | null;
  readonly claimedAt: string | null;
  readonly createdAt?: string;
}

export type RenewalDecisionType = 'reschedule_late' | 'require_new_booking';

export type RenewalStatus =
  | 'pending'
  | 'reschedule_late'
  | 'require_new_booking'
  | 'resolved';

export interface AppointmentRenewalRequestRecord {
  readonly id: string;
  readonly appointmentId: string;
  readonly clientId: string;
  readonly clientName?: string;
  readonly clientPhone?: string;
  readonly serviceId?: string | null;
  readonly serviceName?: string;
  readonly durationMinutes?: number;
  readonly price?: number;
  readonly scheduledDate?: string;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly bookingCode?: string;
  readonly justification: string;
  readonly status: RenewalStatus;
  readonly adminNote: string;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

export interface AppointmentRecord {
  readonly id: string;
  readonly clientId: string | null;
  readonly preRegisteredClientId?: string | null;
  readonly isPreRegistered?: boolean;
  readonly clientName?: string;
  readonly clientPhone?: string;
  readonly clientEmail?: string;
  readonly clientContactChannel?: PreRegistrationContactChannel | null;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly price: number;
  readonly durationMinutes: number;
  readonly scheduledDate: string; // YYYY-MM-DD
  readonly startTime: string; // HH:MM or HH:MM:SS
  readonly endTime: string; // HH:MM or HH:MM:SS
  readonly status: AppointmentStatus;
  readonly notes: string;
  readonly cancellationReason: string;
  readonly bookingCode?: string;
  readonly period?: ServicePeriod;
  readonly bookingOrigin?: AppointmentBookingOrigin;
  readonly rescheduledFromId?: string | null;
  readonly suspendedAt?: string | null;
  readonly cancelledAt?: string | null;
  readonly slotReleased?: boolean;
  readonly renewalRequest?: AppointmentRenewalRequestRecord | null;
  readonly createdAt?: string;
}

export interface BlockedTimeRecord {
  readonly id: string;
  readonly blockType: BlockedTimeType;
  readonly startDate: string; // YYYY-MM-DD
  readonly endDate: string; // YYYY-MM-DD
  readonly periodName: ServicePeriod | null;
  readonly startTime: string | null; // HH:MM
  readonly endTime: string | null; // HH:MM
  readonly reason: string;
  readonly createdBy?: string | null;
}

export interface NotificationEventRecord {
  readonly id: string;
  readonly recipientRole: string;
  readonly eventType: string;
  readonly title: string;
  readonly message: string;
  readonly metadata: Record<string, unknown> | null;
  readonly isRead: boolean;
  readonly createdAt: string;
}

export interface OccupiedSlotWindow {
  readonly startTime: string;
  readonly endTime: string;
}

export interface AvailableTimeSlot {
  readonly startTime: string; // HH:MM
  readonly endTime: string; // HH:MM
  readonly period: ServicePeriod;
}

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettingsData = {
  studioName: 'Mariane Quintiliano | Nail Designer',
  phoneWhatsapp: '',
  whatsappMode: 'wa_me_business',
  lateToleranceMinutes: 15,
  cancellationLimitHours: 24,
  slotIntervalMinutes: 30,
  morningStart: '09:00',
  morningEnd: '12:00',
  afternoonStart: '13:00',
  afternoonEnd: '18:00',
  nightStart: '19:00',
  nightEnd: '21:00',
};

export const LATE_TOLERANCE_PRESETS = [5, 10, 15, 20, 30] as const;

export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  pending: 'Pendente',
  confirmed: 'Confirmado',
  in_progress: 'Em atendimento',
  completed: 'Concluído',
  suspended: 'Suspenso por atraso',
  cancelled_after_suspension: 'Cancelado após suspensão',
  cancelled: 'Cancelado',
  cancelled_by_admin: 'Cancelado pelo estúdio',
  cancelled_in_time: 'Cancelado no prazo',
  rescheduled: 'Reagendado',
  missed_deadline: 'Prazo perdido',
  no_show: 'Não compareceu',
};

export const BOOKING_ORIGIN_LABELS: Record<AppointmentBookingOrigin, string> = {
  standard: 'Reserva padrão',
  rescheduled: 'Reagendado',
  missed_deadline_queue: 'Fila de prazo perdido',
  admin_manual: 'Agendado pelo estúdio',
  admin_pre_registered: 'Pré-cadastro manual',
  admin_for_registered: 'Agendado pelo estúdio',
  admin_for_preregistered: 'Pré-cadastro manual',
  late_reschedule_by_admin: 'Reagendado com atraso',
  admin_rescheduled_preregistered: 'Reagendado (pré-cadastro)',
  renewal_rescheduled: 'Renovado com atraso',
};

export const BLOCK_TYPE_LABELS: Record<BlockedTimeType, string> = {
  full_day: 'Dia inteiro',
  period: 'Turno específico',
  custom_slot: 'Horário específico',
};

export const APPOINTMENT_STATUS_ORDER: readonly AppointmentStatus[] = [
  'confirmed',
  'in_progress',
  'suspended',
  'completed',
  'rescheduled',
  'cancelled_in_time',
  'cancelled_by_admin',
  'cancelled_after_suspension',
  'missed_deadline',
  'no_show',
  'pending',
  'cancelled',
] as const;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

export function isValidIsoDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function normalizeTimeHHMM(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = TIME_PATTERN.exec(trimmed);
  if (!match) return null;
  return `${match[1]}:${match[2]}`;
}

export function timeToMinutes(value: string): number {
  const normalized = normalizeTimeHHMM(value);
  if (!normalized) return -1;
  const [h, m] = normalized.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTimeHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function addMinutesToTime(startTime: string, minutesToAdd: number): string {
  const start = timeToMinutes(startTime);
  if (start < 0) return '09:00';
  return minutesToTimeHHMM(start + minutesToAdd);
}

export function formatTimeShort(value: string): string {
  return normalizeTimeHHMM(value) ?? value.slice(0, 5);
}

export function formatDateBR(isoDate: string): string {
  if (!DATE_PATTERN.test(isoDate)) return isoDate;
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

export function getLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildUpcomingDates(
  daysCount = 14,
  fromDate: Date = new Date(),
): readonly { readonly iso: string; readonly weekday: string; readonly dayLabel: string }[] {
  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const list: { iso: string; weekday: string; dayLabel: string }[] = [];

  for (let i = 0; i < daysCount; i += 1) {
    const dt = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate() + i);
    list.push({
      iso: getLocalIsoDate(dt),
      weekday: i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : weekdays[dt.getDay()],
      dayLabel: `${String(dt.getDate()).padStart(2, '0')} ${months[dt.getMonth()]}`,
    });
  }

  return list;
}

export function rangesOverlap(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
): boolean {
  return startA < endB && startB < endA;
}

/**
 * Gera horários livres respeitando turnos configurados em business_settings,
 * períodos permitidos do serviço, duração + intervalo (buffer) e horários já ocupados.
 */
export function generateAvailableSlots(params: {
  readonly settings: BusinessSettingsData;
  readonly durationMinutes: number;
  readonly bufferMinutes?: number;
  readonly allowedPeriods: readonly ServicePeriod[];
  readonly occupied: readonly OccupiedSlotWindow[];
  readonly minStartMinutes?: number;
}): AvailableTimeSlot[] {
  const step = Math.max(15, Math.min(120, Math.round(params.settings.slotIntervalMinutes || 30)));
  const duration = Math.max(15, Math.round(params.durationMinutes));
  const buffer = Math.max(0, Math.round(params.bufferMinutes ?? 0));
  const allowed = new Set<ServicePeriod>(
    params.allowedPeriods.length > 0
      ? params.allowedPeriods
      : ['morning', 'afternoon', 'night'],
  );

  const occupiedRanges = params.occupied
    .map((item) => ({
      start: timeToMinutes(item.startTime),
      end: timeToMinutes(item.endTime),
    }))
    .filter((r) => r.start >= 0 && r.end > r.start);

  const windows: readonly {
    readonly period: ServicePeriod;
    readonly start: string | null;
    readonly end: string | null;
  }[] = [
    { period: 'morning', start: params.settings.morningStart, end: params.settings.morningEnd },
    { period: 'afternoon', start: params.settings.afternoonStart, end: params.settings.afternoonEnd },
    { period: 'night', start: params.settings.nightStart, end: params.settings.nightEnd },
  ];

  const slots: AvailableTimeSlot[] = [];
  const seen = new Set<string>();

  for (const win of windows) {
    if (!allowed.has(win.period)) continue;
    const winStart = win.start ? timeToMinutes(win.start) : -1;
    const winEnd = win.end ? timeToMinutes(win.end) : -1;
    if (winStart < 0 || winEnd <= winStart) continue;

    for (let cursor = winStart; cursor + duration <= winEnd; cursor += step) {
      if (params.minStartMinutes !== undefined && cursor < params.minStartMinutes) {
        continue;
      }

      const endMin = cursor + duration;
      const blockedEnd = endMin + buffer;
      const hasConflict = occupiedRanges.some((occ) =>
        rangesOverlap(cursor, blockedEnd, occ.start, occ.end),
      );
      if (hasConflict) continue;

      const startStr = minutesToTimeHHMM(cursor);
      if (seen.has(startStr)) continue;
      seen.add(startStr);

      slots.push({
        startTime: startStr,
        endTime: minutesToTimeHHMM(endMin),
        period: win.period,
      });
    }
  }

  return slots;
}

/**
 * Verifica se a cliente ainda pode cancelar a reserva dentro da política de antecedência.
 */
export function canClientCancelAppointment(
  appointment: Pick<AppointmentRecord, 'scheduledDate' | 'startTime' | 'status'>,
  cancellationLimitHours: number,
  now: Date = new Date(),
): { readonly allowed: boolean; readonly reason?: string } {
  if (appointment.status !== 'pending' && appointment.status !== 'confirmed') {
    return {
      allowed: false,
      reason: 'Apenas agendamentos pendentes ou confirmados podem ser cancelados.',
    };
  }

  const hhmm = normalizeTimeHHMM(appointment.startTime);
  if (!isValidIsoDate(appointment.scheduledDate) || !hhmm) {
    return { allowed: false, reason: 'Data ou horário inválido.' };
  }

  const [y, m, d] = appointment.scheduledDate.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  const scheduledAt = new Date(y, m - 1, d, h, min, 0, 0);
  const diffHours = (scheduledAt.getTime() - now.getTime()) / (1000 * 60 * 60);

  if (diffHours < cancellationLimitHours) {
    return {
      allowed: false,
      reason: `Cancelamentos pelo aplicativo são permitidos com no mínimo ${cancellationLimitHours}h de antecedência.`,
    };
  }

  return { allowed: true };
}

export function validateBusinessSettingsInput(raw: Record<string, unknown>):
  | { readonly ok: true; readonly data: BusinessSettingsData }
  | { readonly ok: false; readonly error: string } {
  const studioName =
    typeof raw.studioName === 'string' && raw.studioName.trim().length >= 2
      ? raw.studioName.trim().slice(0, 120)
      : 'Mariane Quintiliano | Nail Designer';

  const rawPhone =
    typeof raw.phoneWhatsapp === 'string'
      ? raw.phoneWhatsapp.trim().slice(0, 32)
      : '';
  const phoneDigitsOnly = rawPhone.replace(/\D/g, '').replace(/^0+/, '');
  const phoneWhatsapp =
    phoneDigitsOnly.length === 10 || phoneDigitsOnly.length === 11
      ? `55${phoneDigitsOnly}`
      : phoneDigitsOnly.length >= 12 && phoneDigitsOnly.length <= 15
        ? phoneDigitsOnly
        : '';

  if (rawPhone.length > 0 && !phoneWhatsapp) {
    return {
      ok: false,
      error: 'Informe um número de WhatsApp válido com DDD (10 ou 11 dígitos) ou DDI+DDD.',
    };
  }

  const whatsappMode: WhatsappMode =
    raw.whatsappMode === 'cloud_api' ? 'cloud_api' : 'wa_me_business';

  const lateToleranceMinutes = Math.round(Number(raw.lateToleranceMinutes ?? 15));
  if (
    !Number.isFinite(lateToleranceMinutes) ||
    lateToleranceMinutes < 0 ||
    lateToleranceMinutes > 180
  ) {
    return {
      ok: false,
      error: 'A tolerância de atraso deve estar entre 0 e 180 minutos.',
    };
  }

  const cancellationLimitHours = Math.round(Number(raw.cancellationLimitHours ?? 24));
  if (
    !Number.isFinite(cancellationLimitHours) ||
    cancellationLimitHours < 0 ||
    cancellationLimitHours > 168
  ) {
    return {
      ok: false,
      error: 'O prazo de cancelamento deve estar entre 0 e 168 horas.',
    };
  }

  const slotIntervalMinutes = Math.round(Number(raw.slotIntervalMinutes ?? 30));
  if (
    !Number.isFinite(slotIntervalMinutes) ||
    slotIntervalMinutes < 15 ||
    slotIntervalMinutes > 120
  ) {
    return {
      ok: false,
      error: 'O intervalo entre horários deve estar entre 15 e 120 minutos.',
    };
  }

  const pairs: readonly [string, string, string][] = [
    ['morningStart', 'morningEnd', 'Manhã'],
    ['afternoonStart', 'afternoonEnd', 'Tarde'],
    ['nightStart', 'nightEnd', 'Noite'],
  ];

  const normalized: Record<string, string | null> = {};

  for (const [startKey, endKey, label] of pairs) {
    const rawStart = typeof raw[startKey] === 'string' ? raw[startKey] : null;
    const rawEnd = typeof raw[endKey] === 'string' ? raw[endKey] : null;

    if (!rawStart && !rawEnd) {
      normalized[startKey] = null;
      normalized[endKey] = null;
      continue;
    }

    const start = normalizeTimeHHMM(rawStart);
    const end = normalizeTimeHHMM(rawEnd);
    if (!start || !end || timeToMinutes(end) <= timeToMinutes(start)) {
      return {
        ok: false,
        error: `Horário do turno ${label} inválido: o término deve ser após o início.`,
      };
    }

    normalized[startKey] = start;
    normalized[endKey] = end;
  }

  if (!normalized.morningStart && !normalized.afternoonStart && !normalized.nightStart) {
    return {
      ok: false,
      error: 'Mantenha ao menos um turno de funcionamento ativo.',
    };
  }

  return {
    ok: true,
    data: {
      studioName,
      phoneWhatsapp,
      whatsappMode,
      lateToleranceMinutes,
      cancellationLimitHours,
      slotIntervalMinutes,
      morningStart: normalized.morningStart ?? null,
      morningEnd: normalized.morningEnd ?? null,
      afternoonStart: normalized.afternoonStart ?? null,
      afternoonEnd: normalized.afternoonEnd ?? null,
      nightStart: normalized.nightStart ?? null,
      nightEnd: normalized.nightEnd ?? null,
    },
  };
}

export function isStaffRole(role: string | null | undefined): role is 'owner' | 'admin' {
  return role === 'owner' || role === 'admin';
}

export function formatRoleLabel(role: string | null | undefined): string {
  if (role === 'owner') return 'Proprietária';
  if (role === 'admin') return 'Administradora';
  return 'Cliente';
}

/**
 * Deriva o turno (manhã/tarde/noite) a partir do horário inicial HH:MM,
 * espelhando exatamente a função SQL public.derive_period(time).
 */
export function derivePeriodFromTime(startTime: string | null | undefined): ServicePeriod {
  const mins = startTime ? timeToMinutes(startTime) : -1;
  if (mins < 0 || mins < 12 * 60) return 'morning';
  if (mins < 18 * 60) return 'afternoon';
  return 'night';
}

/**
 * Constrói os 7 dias (Seg–Dom) da semana contendo `anchorIsoDate`.
 */
export function buildWeekDates(
  anchorIsoDate: string,
): readonly { readonly iso: string; readonly weekday: string; readonly shortDate: string }[] {
  const safeIso = isValidIsoDate(anchorIsoDate) ? anchorIsoDate : getLocalIsoDate();
  const [y, m, d] = safeIso.split('-').map(Number);
  const anchor = new Date(y, m - 1, d);
  const dayOfWeek = anchor.getDay(); // 0=Dom..6=Sáb
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(y, m - 1, d + diffToMonday);
  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  const week: { iso: string; weekday: string; shortDate: string }[] = [];
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    week.push({
      iso: getLocalIsoDate(dt),
      weekday: weekdays[dt.getDay()],
      shortDate: `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`,
    });
  }
  return week;
}

export interface BlockedTimeDraft {
  readonly blockType: BlockedTimeType;
  readonly startDate: string;
  readonly endDate: string;
  readonly periodName: ServicePeriod | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly reason: string;
}

/**
 * Valida rascunho de bloqueio de agenda antes de enviar ao backend/banco.
 */
export function validateBlockedTimeDraft(raw: Record<string, unknown>):
  | { readonly ok: true; readonly data: BlockedTimeDraft }
  | { readonly ok: false; readonly error: string } {
  const blockType =
    raw.blockType === 'full_day' ||
    raw.blockType === 'period' ||
    raw.blockType === 'custom_slot'
      ? raw.blockType
      : null;

  if (!blockType) {
    return {
      ok: false,
      error: 'Escolha o tipo de bloqueio: dia inteiro, turno ou horário específico.',
    };
  }

  const startDate = typeof raw.startDate === 'string' ? raw.startDate.trim() : '';
  const endDate =
    typeof raw.endDate === 'string' && raw.endDate.trim()
      ? raw.endDate.trim()
      : startDate;

  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    return { ok: false, error: 'Informe datas válidas para o bloqueio.' };
  }
  if (endDate < startDate) {
    return {
      ok: false,
      error: 'A data final do bloqueio não pode ser anterior à data inicial.',
    };
  }

  const reason =
    typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 240) : '';

  if (blockType === 'full_day') {
    return {
      ok: true,
      data: {
        blockType,
        startDate,
        endDate,
        periodName: null,
        startTime: null,
        endTime: null,
        reason,
      },
    };
  }

  if (blockType === 'period') {
    const periodName =
      raw.periodName === 'morning' ||
      raw.periodName === 'afternoon' ||
      raw.periodName === 'night'
        ? raw.periodName
        : null;
    if (!periodName) {
      return {
        ok: false,
        error: 'Selecione o turno a bloquear (Manhã, Tarde ou Noite).',
      };
    }
    return {
      ok: true,
      data: {
        blockType,
        startDate,
        endDate,
        periodName,
        startTime: null,
        endTime: null,
        reason,
      },
    };
  }

  const startTime = normalizeTimeHHMM(
    typeof raw.startTime === 'string' ? raw.startTime : null,
  );
  const endTime = normalizeTimeHHMM(
    typeof raw.endTime === 'string' ? raw.endTime : null,
  );
  if (!startTime || !endTime || timeToMinutes(endTime) <= timeToMinutes(startTime)) {
    return {
      ok: false,
      error: 'Informe uma faixa de horários válida (término maior que o início).',
    };
  }

  return {
    ok: true,
    data: {
      blockType,
      startDate,
      endDate,
      periodName: null,
      startTime,
      endTime,
      reason,
    },
  };
}

/**
 * Identifica agendamentos ativos (pendentes/confirmados) já marcados na janela de um bloqueio.
 * Função puramente informativa para alerta prévio à administradora — nunca altera nem remove reservas.
 */
export function findAppointmentsImpactedByBlock(
  appointments: readonly AppointmentRecord[],
  draft: Pick<
    BlockedTimeDraft,
    'blockType' | 'startDate' | 'endDate' | 'periodName' | 'startTime' | 'endTime'
  >,
): AppointmentRecord[] {
  if (!isValidIsoDate(draft.startDate) || !isValidIsoDate(draft.endDate)) {
    return [];
  }

  const blockStartMin = draft.startTime ? timeToMinutes(draft.startTime) : -1;
  const blockEndMin = draft.endTime ? timeToMinutes(draft.endTime) : -1;

  return appointments.filter((item) => {
    if (item.status !== 'pending' && item.status !== 'confirmed') {
      return false;
    }
    if (item.scheduledDate < draft.startDate || item.scheduledDate > draft.endDate) {
      return false;
    }

    if (draft.blockType === 'full_day') {
      return true;
    }

    if (draft.blockType === 'period') {
      if (!draft.periodName) return false;
      const itemPeriod = item.period ?? derivePeriodFromTime(item.startTime);
      return itemPeriod === draft.periodName;
    }

    if (blockStartMin < 0 || blockEndMin <= blockStartMin) {
      return false;
    }
    const itemStart = timeToMinutes(item.startTime);
    const itemEnd = timeToMinutes(item.endTime);
    if (itemStart < 0 || itemEnd <= itemStart) return false;
    return rangesOverlap(itemStart, itemEnd, blockStartMin, blockEndMin);
  });
}

/**
 * Filtra slots livres em modo preview local removendo horários cobertos por `blocked_times`.
 */
export function filterSlotsByBlocks(
  slots: readonly AvailableTimeSlot[],
  date: string,
  blocks: readonly BlockedTimeRecord[],
): AvailableTimeSlot[] {
  const activeBlocks = blocks.filter(
    (b) => date >= b.startDate && date <= b.endDate,
  );
  if (activeBlocks.length === 0) return [...slots];

  return slots.filter((slot) => {
    const slotStart = timeToMinutes(slot.startTime);
    const slotEnd = timeToMinutes(slot.endTime);

    for (const block of activeBlocks) {
      if (block.blockType === 'full_day') return false;
      if (block.blockType === 'period' && block.periodName === slot.period) {
        return false;
      }
      if (
        block.blockType === 'custom_slot' &&
        block.startTime &&
        block.endTime
      ) {
        const bStart = timeToMinutes(block.startTime);
        const bEnd = timeToMinutes(block.endTime);
        if (bStart >= 0 && bEnd > bStart && rangesOverlap(slotStart, slotEnd, bStart, bEnd)) {
          return false;
        }
      }
    }
    return true;
  });
}
