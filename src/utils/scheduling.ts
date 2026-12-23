import type { ServicePeriod } from './catalog.ts';
import { getAdminRoleLabel, type GenderSubject } from './genderLabels.ts';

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
export type WhatsappOtpDispatchMode =
  | 'free_assisted'
  | 'selfhosted_webhook'
  | 'meta_cloud_api';

export interface BusinessSettingsData {
  readonly id?: string;
  readonly studioName: string;
  readonly phoneWhatsapp: string;
  readonly whatsappMode: WhatsappMode;
  readonly requireWhatsappFirstLogin?: boolean;
  readonly whatsappOtpDispatchMode?: WhatsappOtpDispatchMode;
  readonly whatsappOtpExpiryMinutes?: number;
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
  | 'admin_manual_booking'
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
  readonly preClientCode?: string | null;
  readonly firstName: string;
  readonly phone: string | null;
  readonly contactChannel: PreRegistrationContactChannel;
  readonly status?: 'pending' | 'converted' | 'cancelled';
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
  readonly replacedSuspended?: boolean;
  readonly cancellationReason: string;
  readonly bookingCode?: string;
  readonly period?: ServicePeriod;
  readonly bookingOrigin?: AppointmentBookingOrigin;
  readonly rescheduledFromId?: string | null;
  readonly previousAppointmentDate?: string | null;
  readonly previousStartTime?: string | null;
  readonly rescheduledAt?: string | null;
  readonly rescheduledByRole?: string | null;
  readonly suspendedAt?: string | null;
  readonly cancelledAt?: string | null;
  readonly slotReleased?: boolean;
  readonly paymentStatus?: string | null;
  readonly paymentDueDate?: string | null;
  readonly paymentPendingAmount?: number;
  readonly attendanceStatus?:
    | 'pending'
    | 'confirmed_by_client'
    | 'reschedule_requested';
  readonly attendanceConfirmedAt?: string | null;
  readonly actualCompletionDate?: string | null;
  readonly completedEarly?: boolean;
  readonly earlyCompletionNote?: string | null;
  readonly completionPaymentMethod?:
    | 'pix'
    | 'cash'
    | 'card'
    | 'deferred'
    | 'mixed'
    | null;
  readonly completedAt?: string | null;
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
  readonly spannedPeriods?: readonly ServicePeriod[];
}

export interface ShiftWindowSegment {
  readonly period: ServicePeriod;
  readonly startMin: number;
  readonly endMin: number;
}

export interface MergedShiftSpan {
  readonly startMin: number;
  readonly endMin: number;
  readonly segments: readonly ShiftWindowSegment[];
}

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettingsData = {
  studioName: 'Mariane Quintiliano | Nail Designer',
  phoneWhatsapp: '5569993626777',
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
  admin_manual_booking: 'Agendado pelo estúdio',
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

export function formatTimeShort(value: string | null | undefined): string {
  if (typeof value !== 'string' || !value.trim()) return '--:--';
  return normalizeTimeHHMM(value) ?? value.slice(0, 5);
}

/**
 * Rotulo de faixa a partir do inicio marcado e do termino real do
 * agendamento. Se o termino vier ausente ou invertido (<= inicio),
 * recalcula pela duracao quando disponivel; nunca exibe faixa invertida.
 */
export function getSafeTimeRangeLabel(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  durationMinutes?: number | null,
): string {
  const start = startTime ? normalizeTimeHHMM(startTime) : null;
  let end = endTime ? normalizeTimeHHMM(endTime) : null;
  if (start && (!end || timeToMinutes(end) <= timeToMinutes(start))) {
    const duration =
      typeof durationMinutes === 'number' && durationMinutes > 0
        ? durationMinutes
        : 0;
    end =
      duration > 0
        ? minutesToTimeHHMM(timeToMinutes(start) + duration)
        : null;
  }
  if (start && end) return `${start} às ${end}`;
  if (start) return start;
  return 'Horário a confirmar';
}

export function formatDateBR(isoDate: string | null | undefined): string {
  if (typeof isoDate !== 'string' || !isoDate.trim()) return '—';
  const normalized = isoDate.trim().slice(0, 10);
  if (!DATE_PATTERN.test(normalized)) return isoDate;
  const [year, month, day] = normalized.split('-');
  return `${day}/${month}/${year}`;
}

export const STUDIO_TIMEZONE = 'America/Manaus';

export interface ManausDateParts {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number; // 1-31
  readonly hour: number; // 0-23
  readonly minute: number; // 0-59
  readonly second: number; // 0-59
}

/**
 * Extrai data e hora oficiais do fuso horário do Amazonas (America/Manaus, UTC-4),
 * garantindo consistência entre navegador do cliente, painel admin e servidor Vercel.
 */
export function getManausDateParts(date: Date = new Date()): ManausDateParts {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: STUDIO_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);

    const read = (type: string): number =>
      Number(parts.find((p) => p.type === type)?.value ?? 0);

    const rawHour = read('hour');
    return {
      year: read('year'),
      month: read('month'),
      day: read('day'),
      hour: rawHour === 24 ? 0 : rawHour,
      minute: read('minute'),
      second: read('second'),
    };
  } catch {
    // Fallback determinístico UTC-4 caso Intl não suporte timeZone
    const shifted = new Date(date.getTime() - 4 * 60 * 60 * 1000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
    };
  }
}

export function getManausIsoDate(date: Date = new Date()): string {
  const p = getManausDateParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function getManausMinutesNow(date: Date = new Date()): number {
  const p = getManausDateParts(date);
  return p.hour * 60 + p.minute;
}

export function getManausWallClockDate(date: Date = new Date()): Date {
  const p = getManausDateParts(date);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * Converte data/hora civil do Amazonas (YYYY-MM-DD + HH:MM) para timestamp UTC (ms).
 * O Amazonas (America/Manaus) utiliza UTC-4 fixo durante o ano inteiro.
 */
export function manausDateTimeToUtcMs(isoDate: string, timeHHMM: string): number | null {
  const hhmm = normalizeTimeHHMM(timeHHMM);
  if (!isValidIsoDate(isoDate) || !hhmm) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h + 4, min, 0, 0);
}

export function getLocalIsoDate(date: Date = new Date()): string {
  return getManausIsoDate(date);
}

/**
 * Converte qualquer data ISO (`YYYY-MM-DD`), timestamp completo (`...T...Z` ou com offset)
 * ou objeto `Date` para a data civil oficial do estúdio (`YYYY-MM-DD` em America/Manaus).
 * Evita deslocamento de 1 dia causado por `.slice(0, 10)` em timestamps UTC ou duplo shift.
 */
export function toStudioIsoDate(
  value: string | Date | null | undefined,
): string {
  if (!value) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : getManausIsoDate(value);
  }
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  if (
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(trimmed) ||
    trimmed.endsWith('Z') ||
    /[+-]\d{2}:?\d{2}$/.test(trimmed)
  ) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return getManausIsoDate(parsed);
    }
  }
  const prefixMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return prefixMatch ? prefixMatch[1] : '';
}

const STUDIO_WEEKDAYS_FULL = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
] as const;

export function formatStudioClockTime(date: Date = new Date()): string {
  const p = getManausDateParts(date);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function formatStudioWeekdayAndDate(date: Date = new Date()): string {
  const p = getManausDateParts(date);
  const utcMidday = new Date(Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0));
  const weekday = STUDIO_WEEKDAYS_FULL[utcMidday.getUTCDay()] ?? '';
  const dd = String(p.day).padStart(2, '0');
  const mm = String(p.month).padStart(2, '0');
  return `${weekday}, ${dd}/${mm}/${p.year}`;
}

export function formatStudioTimestampBR(date: Date = new Date()): string {
  const p = getManausDateParts(date);
  const dd = String(p.day).padStart(2, '0');
  const mm = String(p.month).padStart(2, '0');
  const hh = String(p.hour).padStart(2, '0');
  const min = String(p.minute).padStart(2, '0');
  return `${dd}/${mm}/${p.year} às ${hh}:${min}`;
}

export function buildUpcomingDates(
  daysCount = 14,
  fromDate: Date = new Date(),
): readonly { readonly iso: string; readonly weekday: string; readonly dayLabel: string }[] {
  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const list: { iso: string; weekday: string; dayLabel: string }[] = [];
  const base = getManausDateParts(fromDate);

  for (let i = 0; i < daysCount; i += 1) {
    const dt = new Date(Date.UTC(base.year, base.month - 1, base.day + i, 12, 0, 0));
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    list.push({
      iso,
      weekday: i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : weekdays[dt.getUTCDay()],
      dayLabel: `${String(dt.getUTCDate()).padStart(2, '0')} ${months[dt.getUTCMonth()]}`,
    });
  }

  return list;
}

/**
 * Calcula automaticamente a duração em minutos a partir do horário de início e término.
 * Retorna `null` quando os horários são inválidos ou o término não é posterior ao início.
 */
export function computeDurationFromTimes(
  startTime: string,
  endTime: string,
): number | null {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  if (start < 0 || end < 0 || end <= start) return null;
  return end - start;
}

/**
 * Status que efetivamente ocupam a agenda no estúdio.
 * Cancelados, reagendados, suspensos e concluídos não bloqueiam novos encaixes.
 */
export const ACTIVE_OCCUPYING_STATUSES: readonly AppointmentStatus[] = [
  'pending',
  'confirmed',
  'in_progress',
];

export function isOccupyingAppointmentStatus(status: AppointmentStatus): boolean {
  return (
    status === 'pending' || status === 'confirmed' || status === 'in_progress'
  );
}

/**
 * Retorna os agendamentos ativos que colidem com a janela `[startTime, endTime)`
 * na mesma data. Permite múltiplos atendimentos para a mesma cliente no mesmo dia
 * sempre que os intervalos não se sobrepuserem.
 */
export function findAppointmentTimeConflicts(params: {
  readonly appointments: readonly AppointmentRecord[];
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly excludeAppointmentId?: string | null;
}): AppointmentRecord[] {
  if (!isValidIsoDate(params.scheduledDate)) return [];
  const start = timeToMinutes(params.startTime);
  const end = timeToMinutes(params.endTime);
  if (start < 0 || end <= start) return [];

  return params.appointments.filter((item) => {
    if (item.scheduledDate !== params.scheduledDate) return false;
    if (params.excludeAppointmentId && item.id === params.excludeAppointmentId) {
      return false;
    }
    if (!isOccupyingAppointmentStatus(item.status)) return false;
    const itemStart = timeToMinutes(item.startTime);
    const itemEnd = timeToMinutes(item.endTime);
    if (itemStart < 0 || itemEnd <= itemStart) return false;
    return rangesOverlap(start, end, itemStart, itemEnd);
  });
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
 *
 * Quando `slotIntervalMinutes === 0`, o estúdio opera em modo encaixe imediato
 * (zero intervalo obrigatório entre atendimentos): o buffer efetivo é zerado e
 * os horários candidatos incluem tanto a grade regular de 15 min quanto o minuto
 * exato de término de cada atendimento já marcado dentro do turno.
 */
/**
 * Agrupa turnos adjacentes contínuos (ex.: Manhã 08:00–12:50 + Tarde 12:50–18:00,
 * ou Tarde 12:50–18:00 + Noite 18:00–22:00) em janelas unificadas para permitir
 * agendamentos que atravessam dois turnos sem bloqueio artificial.
 */
export function buildMergedShiftSpans(
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
  allowedPeriods?: readonly ServicePeriod[],
): MergedShiftSpan[] {
  const allowed = new Set<ServicePeriod>(
    allowedPeriods && allowedPeriods.length > 0
      ? allowedPeriods
      : ['morning', 'afternoon', 'night'],
  );

  const rawWindows: readonly {
    readonly period: ServicePeriod;
    readonly start: string | null;
    readonly end: string | null;
  }[] = [
    { period: 'morning', start: settings.morningStart, end: settings.morningEnd },
    { period: 'afternoon', start: settings.afternoonStart, end: settings.afternoonEnd },
    { period: 'night', start: settings.nightStart, end: settings.nightEnd },
  ];

  const activeSegments: ShiftWindowSegment[] = [];
  for (const win of rawWindows) {
    if (!allowed.has(win.period)) continue;
    const startMin = win.start ? timeToMinutes(win.start) : -1;
    const endMin = win.end ? timeToMinutes(win.end) : -1;
    if (startMin < 0 || endMin <= startMin) continue;
    activeSegments.push({ period: win.period, startMin, endMin });
  }

  activeSegments.sort((a, b) => a.startMin - b.startMin);

  const spans: {
    startMin: number;
    endMin: number;
    segments: ShiftWindowSegment[];
  }[] = [];

  for (const seg of activeSegments) {
    const prev = spans[spans.length - 1];
    if (prev && seg.startMin <= prev.endMin) {
      prev.endMin = Math.max(prev.endMin, seg.endMin);
      prev.segments.push(seg);
    } else {
      spans.push({
        startMin: seg.startMin,
        endMin: seg.endMin,
        segments: [seg],
      });
    }
  }

  return spans;
}

/**
 * Verifica se o intervalo [startMin, endMin) cabe dentro de algum turno isolado
 * ou de uma janela contínua formada por turnos adjacentes conectados.
 */
export function fitsWithinShiftSpans(
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
  startMin: number,
  endMin: number,
  allowedPeriods?: readonly ServicePeriod[],
): {
  readonly fits: boolean;
  readonly startPeriod: ServicePeriod;
  readonly spannedPeriods: readonly ServicePeriod[];
} {
  if (startMin < 0 || endMin <= startMin) {
    return {
      fits: false,
      startPeriod: derivePeriodFromTime(minutesToTimeHHMM(Math.max(0, startMin))),
      spannedPeriods: [],
    };
  }

  const spans = buildMergedShiftSpans(settings, allowedPeriods);
  for (const span of spans) {
    if (startMin >= span.startMin && endMin <= span.endMin) {
      const startSeg =
        span.segments.find((seg) => startMin >= seg.startMin && startMin < seg.endMin) ??
        span.segments[0];
      const spanned = span.segments
        .filter((seg) => rangesOverlap(startMin, endMin, seg.startMin, seg.endMin))
        .map((seg) => seg.period);
      return {
        fits: true,
        startPeriod: startSeg.period,
        spannedPeriods: spanned.length > 0 ? spanned : [startSeg.period],
      };
    }
  }

  const fallbackPeriod = derivePeriodFromTime(minutesToTimeHHMM(startMin));
  return {
    fits: false,
    startPeriod: fallbackPeriod,
    spannedPeriods: [fallbackPeriod],
  };
}

/**
 * Detecta se turnos adjacentes estão configurados sem intervalo entre si
 * (ex.: Manhã termina 12:50 e Tarde inicia 12:50), habilitando atendimentos contínuos.
 */
export function getContiguousShiftLinks(
  settings: Pick<
    BusinessSettingsData,
    | 'morningStart'
    | 'morningEnd'
    | 'afternoonStart'
    | 'afternoonEnd'
    | 'nightStart'
    | 'nightEnd'
  >,
): {
  readonly morningToAfternoon: boolean;
  readonly afternoonToNight: boolean;
} {
  const mStart = settings.morningStart ? timeToMinutes(settings.morningStart) : -1;
  const mEnd = settings.morningEnd ? timeToMinutes(settings.morningEnd) : -1;
  const aStart = settings.afternoonStart ? timeToMinutes(settings.afternoonStart) : -1;
  const aEnd = settings.afternoonEnd ? timeToMinutes(settings.afternoonEnd) : -1;
  const nStart = settings.nightStart ? timeToMinutes(settings.nightStart) : -1;
  const nEnd = settings.nightEnd ? timeToMinutes(settings.nightEnd) : -1;

  const morningActive = mStart >= 0 && mEnd > mStart;
  const afternoonActive = aStart >= 0 && aEnd > aStart;
  const nightActive = nStart >= 0 && nEnd > nStart;

  return {
    morningToAfternoon: morningActive && afternoonActive && aStart <= mEnd,
    afternoonToNight: afternoonActive && nightActive && nStart <= aEnd,
  };
}

export function generateAvailableSlots(params: {
  readonly settings: BusinessSettingsData;
  readonly durationMinutes: number;
  readonly bufferMinutes?: number;
  readonly allowedPeriods: readonly ServicePeriod[];
  readonly occupied: readonly OccupiedSlotWindow[];
  readonly minStartMinutes?: number;
}): AvailableTimeSlot[] {
  const rawInterval = Number(params.settings.slotIntervalMinutes);
  const isZeroGap = Number.isFinite(rawInterval) && Math.round(rawInterval) === 0;
  const step = isZeroGap
    ? 15
    : Math.max(15, Math.min(120, Math.round(Number.isFinite(rawInterval) ? rawInterval : 30)));
  const duration = Math.max(15, Math.round(params.durationMinutes));
  const buffer = isZeroGap ? 0 : Math.max(0, Math.round(params.bufferMinutes ?? 0));

  const occupiedRanges = params.occupied
    .map((item) => ({
      start: timeToMinutes(item.startTime),
      end: timeToMinutes(item.endTime),
    }))
    .filter((r) => r.start >= 0 && r.end > r.start);

  const mergedSpans = buildMergedShiftSpans(params.settings, params.allowedPeriods);

  const slots: AvailableTimeSlot[] = [];
  const seen = new Set<string>();

  for (const span of mergedSpans) {
    // Monta lista ordenada de horários candidatos na janela contínua (incluindo início exato de cada turno interno)
    const candidateStarts = new Set<number>();
    for (let cursor = span.startMin; cursor + duration <= span.endMin; cursor += step) {
      candidateStarts.add(cursor);
    }
    for (const seg of span.segments) {
      for (let cursor = seg.startMin; cursor + duration <= span.endMin && cursor < seg.endMin; cursor += step) {
        candidateStarts.add(cursor);
      }
    }
    if (isZeroGap) {
      for (const occ of occupiedRanges) {
        if (occ.end >= span.startMin && occ.end + duration <= span.endMin) {
          candidateStarts.add(occ.end);
        }
      }
    }

    const sortedCandidates = Array.from(candidateStarts).sort((a, b) => a - b);

    for (const cursor of sortedCandidates) {
      if (params.minStartMinutes !== undefined && cursor < params.minStartMinutes) {
        continue;
      }

      const endMin = cursor + duration;
      if (endMin > span.endMin) continue;

      const blockedEnd = endMin + buffer;
      const hasConflict = occupiedRanges.some((occ) =>
        rangesOverlap(cursor, blockedEnd, occ.start, occ.end),
      );
      if (hasConflict) continue;

      const startStr = minutesToTimeHHMM(cursor);
      if (seen.has(startStr)) continue;
      seen.add(startStr);

      const startSeg =
        span.segments.find((seg) => cursor >= seg.startMin && cursor < seg.endMin) ??
        span.segments[0];
      const spannedPeriods = span.segments
        .filter((seg) => rangesOverlap(cursor, endMin, seg.startMin, seg.endMin))
        .map((seg) => seg.period);

      slots.push({
        startTime: startStr,
        endTime: minutesToTimeHHMM(endMin),
        period: startSeg.period,
        spannedPeriods: spannedPeriods.length > 0 ? spannedPeriods : [startSeg.period],
      });
    }
  }

  return slots;
}

/**
 * Verifica se a cliente ainda pode cancelar a reserva dentro da política de antecedência
 * considerando o horário oficial do Amazonas (America/Manaus, UTC-4).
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

  const scheduledUtcMs = manausDateTimeToUtcMs(
    appointment.scheduledDate,
    appointment.startTime,
  );
  if (scheduledUtcMs === null) {
    return { allowed: false, reason: 'Data ou horário inválido.' };
  }

  const diffHours = (scheduledUtcMs - now.getTime()) / (1000 * 60 * 60);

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
    slotIntervalMinutes < 0 ||
    slotIntervalMinutes > 120
  ) {
    return {
      ok: false,
      error: 'O intervalo entre horários deve estar entre 0 e 120 minutos.',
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

export function formatRoleLabel(
  role: string | null | undefined,
  subject?: GenderSubject,
): string {
  return getAdminRoleLabel(role, subject);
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
  const anchor = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayOfWeek = anchor.getUTCDay(); // 0=Dom..6=Sáb
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  const week: { iso: string; weekday: string; shortDate: string }[] = [];
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(Date.UTC(y, m - 1, d + diffToMonday + i, 12, 0, 0));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    week.push({
      iso: `${yy}-${mm}-${dd}`,
      weekday: weekdays[dt.getUTCDay()],
      shortDate: `${dd}/${mm}`,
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

    const slotPeriods =
      slot.spannedPeriods && slot.spannedPeriods.length > 0
        ? slot.spannedPeriods
        : [slot.period];

    for (const block of activeBlocks) {
      if (block.blockType === 'full_day') return false;
      if (
        block.blockType === 'period' &&
        block.periodName &&
        slotPeriods.includes(block.periodName)
      ) {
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

/**
 * Desloca uma data ISO (YYYY-MM-DD) em N dias (positivos ou negativos) sem risco de fuso/DST.
 */
export function shiftIsoDateByDays(isoDate: string, deltaDays: number): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export interface WeekScheduleDayGroup {
  readonly iso: string;
  readonly weekday: string;
  readonly shortDate: string;
  readonly isToday: boolean;
  readonly appointments: AppointmentRecord[];
  readonly blocks: BlockedTimeRecord[];
}

/**
 * Agrupa todos os 7 dias da semana (com agendamentos ordenados por horário e bloqueios)
 * para garantir paridade completa entre Mobile e Desktop na visão Semanal da Agenda.
 */
export function buildWeekScheduleDays(input: {
  readonly referenceIso: string;
  readonly todayIso: string;
  readonly appointments: readonly AppointmentRecord[];
  readonly blocks: readonly BlockedTimeRecord[];
  readonly weekOffsetDays?: number;
}): WeekScheduleDayGroup[] {
  const shiftedRef =
    input.weekOffsetDays && input.weekOffsetDays !== 0
      ? shiftIsoDateByDays(input.referenceIso, input.weekOffsetDays)
      : input.referenceIso;
  const weekDays = buildWeekDates(shiftedRef);

  return weekDays.map((day) => {
    const dayAppointments = input.appointments
      .filter((apt) => apt.scheduledDate === day.iso)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    const dayBlocks = input.blocks.filter(
      (blk) => day.iso >= blk.startDate && day.iso <= blk.endDate,
    );
    return {
      iso: day.iso,
      weekday: day.weekday,
      shortDate: day.shortDate,
      isToday: day.iso === input.todayIso,
      appointments: dayAppointments,
      blocks: dayBlocks,
    };
  });
}

