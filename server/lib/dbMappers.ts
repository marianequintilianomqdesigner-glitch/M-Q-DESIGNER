import {
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  normalizeTimeHHMM,
  type AppointmentBookingOrigin,
  type AppointmentStatus,
  type BusinessSettingsData,
  type RenewalStatus,
} from '../../src/utils/scheduling.ts';
import type { ServicePeriod } from '../../src/utils/catalog.ts';

type AnyRow = Record<string, unknown>;

function readString(row: AnyRow, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function readNumber(
  row: AnyRow,
  keys: readonly string[],
  fallback: number,
): number {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string' && val.trim().length > 0) {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

function normalizePeriod(
  rawPeriod: string | null,
  startTime: string,
): ServicePeriod {
  if (rawPeriod === 'morning' || rawPeriod === 'afternoon' || rawPeriod === 'night') {
    return rawPeriod;
  }
  return derivePeriodFromTime(startTime);
}

function normalizeRenewalStatus(raw: string | null): RenewalStatus {
  if (raw === 'reschedule_late' || raw === 'rescheduled_late') {
    return 'reschedule_late';
  }
  if (raw === 'require_new_booking') return 'require_new_booking';
  if (raw === 'resolved') return 'resolved';
  return 'pending';
}

export interface SafeAppointmentApiRow {
  readonly id: string;
  readonly client_id: string | null;
  readonly pre_registered_client_id: string | null;
  readonly service_id: string | null;
  readonly service_name: string;
  readonly price: number;
  readonly duration_minutes: number;
  readonly scheduled_date: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly status: AppointmentStatus;
  readonly notes: string | null;
  readonly cancellation_reason: string | null;
  readonly booking_code: string | null;
  readonly period: ServicePeriod;
  readonly booking_origin: AppointmentBookingOrigin;
  readonly rescheduled_from_id: string | null;
  readonly previous_appointment_date: string | null;
  readonly previous_start_time: string | null;
  readonly rescheduled_at: string | null;
  readonly rescheduled_by_role: string | null;
  readonly suspended_at: string | null;
  readonly payment_status: string | null;
  readonly payment_due_date: string | null;
  readonly payment_pending_amount: number;
  readonly attendance_status:
    | 'pending'
    | 'confirmed_by_client'
    | 'reschedule_requested';
  readonly attendance_confirmed_at: string | null;
  readonly actual_completion_date: string | null;
  readonly completed_early: boolean;
  readonly early_completion_note: string | null;
  readonly completion_payment_method: string | null;
  readonly completed_at: string | null;
  readonly created_at: string | null;
}

/**
 * Projeta uma linha crua de `public.appointments` para o contrato estável da API.
 * Tolera variações de colunas legadas/novas (ex.: `suspended_at` vs `late_suspended_at`,
 * `scheduled_date` vs `appointment_date`, `price` vs `price_snapshot`) sem quebrar
 * o carregamento da agenda nem vazar campos internos inesperados.
 */
export function normalizeAppointmentDbRow(raw: AnyRow): SafeAppointmentApiRow {
  const startTime =
    normalizeTimeHHMM(readString(raw, ['start_time'])) ??
    (readString(raw, ['start_time']) ?? '09:00').slice(0, 5);
  const endTime =
    normalizeTimeHHMM(readString(raw, ['end_time'])) ??
    (readString(raw, ['end_time']) ?? '10:00').slice(0, 5);
  const scheduledDate =
    readString(raw, ['scheduled_date', 'appointment_date']) ?? '';

  return {
    id: readString(raw, ['id']) ?? '',
    client_id: readString(raw, ['client_id']),
    pre_registered_client_id: readString(raw, ['pre_registered_client_id']),
    service_id: readString(raw, ['service_id']),
    service_name: readString(raw, ['service_name']) ?? 'Serviço',
    price: readNumber(raw, ['price', 'price_snapshot'], 0),
    duration_minutes: Math.max(
      1,
      Math.round(readNumber(raw, ['duration_minutes'], 60)),
    ),
    scheduled_date: scheduledDate,
    start_time: startTime,
    end_time: endTime,
    status: (readString(raw, ['status']) ?? 'confirmed') as AppointmentStatus,
    notes: readString(raw, ['notes']),
    cancellation_reason: readString(raw, ['cancellation_reason', 'suspended_reason']),
    booking_code: readString(raw, ['booking_code']),
    period: normalizePeriod(readString(raw, ['period']), startTime),
    booking_origin: (readString(raw, ['booking_origin']) ??
      'standard') as AppointmentBookingOrigin,
    rescheduled_from_id: readString(raw, ['rescheduled_from_id']),
    previous_appointment_date: readString(raw, ['previous_appointment_date']),
    previous_start_time: (() => {
      const prevTime = readString(raw, ['previous_start_time']);
      return prevTime ? (normalizeTimeHHMM(prevTime) ?? prevTime.slice(0, 5)) : null;
    })(),
    rescheduled_at: readString(raw, ['rescheduled_at']),
    rescheduled_by_role: readString(raw, ['rescheduled_by_role']),
    suspended_at: readString(raw, ['suspended_at', 'late_suspended_at']),
    payment_status: readString(raw, ['payment_status']),
    payment_due_date: readString(raw, ['payment_due_date']),
    payment_pending_amount: Math.max(
      0,
      readNumber(raw, ['payment_pending_amount', 'amount_pending'], 0),
    ),
    attendance_status: (() => {
      const rawAtt = readString(raw, ['attendance_status']);
      if (
        rawAtt === 'confirmed_by_client' ||
        rawAtt === 'reschedule_requested'
      ) {
        return rawAtt;
      }
      return 'pending';
    })(),
    attendance_confirmed_at: readString(raw, ['attendance_confirmed_at']),
    actual_completion_date: readString(raw, ['actual_completion_date']),
    completed_early: Boolean(raw.completed_early),
    early_completion_note: readString(raw, ['early_completion_note']),
    completion_payment_method: readString(raw, ['completion_payment_method']),
    completed_at: readString(raw, ['completed_at']),
    created_at: readString(raw, ['created_at']),
  };
}

export interface SafeRenewalApiRow {
  readonly id: string;
  readonly appointment_id: string;
  readonly client_id: string;
  readonly status: RenewalStatus;
  readonly justification: string | null;
  readonly admin_note: string | null;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly created_at: string;
}

/**
 * Projeta uma linha crua de `public.appointment_renewal_requests` tolerando
 * `justification`/`client_justification` e `admin_note`/`admin_decision_note`.
 */
export function normalizeRenewalDbRow(raw: AnyRow): SafeRenewalApiRow {
  return {
    id: readString(raw, ['id']) ?? '',
    appointment_id: readString(raw, ['appointment_id']) ?? '',
    client_id: readString(raw, ['client_id']) ?? '',
    status: normalizeRenewalStatus(readString(raw, ['status'])),
    justification: readString(raw, [
      'justification',
      'client_justification',
      'reason',
    ]),
    admin_note: readString(raw, ['admin_note', 'admin_decision_note', 'notes']),
    decided_by: readString(raw, ['decided_by']),
    decided_at: readString(raw, ['decided_at']),
    created_at: readString(raw, ['created_at']) ?? new Date().toISOString(),
  };
}

export interface SafePreRegisteredClientApiRow {
  readonly id: string;
  readonly pre_client_code: string | null;
  readonly first_name: string;
  readonly phone: string | null;
  readonly contact_channel: 'whatsapp' | 'instagram';
  readonly status: 'pending' | 'converted' | 'cancelled';
  readonly created_by: string | null;
  readonly claimed_user_id: string | null;
  readonly claimed_at: string | null;
  readonly instagram_handle: string | null;
  readonly created_at: string;
}

export function normalizePreRegisteredClientDbRow(
  raw: AnyRow,
): SafePreRegisteredClientApiRow {
  const rawStatus = readString(raw, ['status']);
  return {
    id: readString(raw, ['id']) ?? '',
    pre_client_code: readString(raw, ['pre_client_code', 'preClientCode']),
    first_name: readString(raw, ['first_name', 'name']) ?? 'Cliente',
    phone: readString(raw, ['phone']),
    contact_channel:
      readString(raw, ['contact_channel']) === 'instagram'
        ? 'instagram'
        : 'whatsapp',
    status:
      rawStatus === 'converted' || rawStatus === 'cancelled'
        ? rawStatus
        : 'pending',
    created_by: readString(raw, ['created_by']),
    claimed_user_id: readString(raw, ['claimed_user_id', 'user_id']),
    claimed_at: readString(raw, ['claimed_at']),
    instagram_handle: readString(raw, ['instagram_handle', 'instagramHandle']),
    created_at: readString(raw, ['created_at']) ?? new Date().toISOString(),
  };
}

export interface SafeBusinessSettingsApiRow {
  readonly id?: string;
  readonly studio_name: string;
  readonly phone_whatsapp: string;
  readonly whatsapp_mode: 'wa_me_business' | 'cloud_api';
  readonly require_whatsapp_first_login: boolean;
  readonly whatsapp_otp_dispatch_mode:
    | 'free_assisted'
    | 'selfhosted_webhook'
    | 'meta_cloud_api';
  readonly whatsapp_otp_expiry_minutes: number;
  readonly cancellation_limit_hours: number;
  readonly late_tolerance_minutes: number;
  readonly slot_interval_minutes: number;
  readonly morning_start: string | null;
  readonly morning_end: string | null;
  readonly afternoon_start: string | null;
  readonly afternoon_end: string | null;
  readonly night_start: string | null;
  readonly night_end: string | null;
  readonly updated_at?: string;
}

export function normalizeBusinessSettingsDbRow(
  raw: AnyRow | null | undefined,
): SafeBusinessSettingsApiRow {
  if (!raw) {
    return {
      studio_name: DEFAULT_BUSINESS_SETTINGS.studioName,
      phone_whatsapp: DEFAULT_BUSINESS_SETTINGS.phoneWhatsapp,
      whatsapp_mode: DEFAULT_BUSINESS_SETTINGS.whatsappMode,
      require_whatsapp_first_login: true,
      whatsapp_otp_dispatch_mode: 'free_assisted',
      whatsapp_otp_expiry_minutes: 15,
      cancellation_limit_hours: DEFAULT_BUSINESS_SETTINGS.cancellationLimitHours,
      late_tolerance_minutes: DEFAULT_BUSINESS_SETTINGS.lateToleranceMinutes,
      slot_interval_minutes: DEFAULT_BUSINESS_SETTINGS.slotIntervalMinutes,
      morning_start: DEFAULT_BUSINESS_SETTINGS.morningStart,
      morning_end: DEFAULT_BUSINESS_SETTINGS.morningEnd,
      afternoon_start: DEFAULT_BUSINESS_SETTINGS.afternoonStart,
      afternoon_end: DEFAULT_BUSINESS_SETTINGS.afternoonEnd,
      night_start: DEFAULT_BUSINESS_SETTINGS.nightStart,
      night_end: DEFAULT_BUSINESS_SETTINGS.nightEnd,
    };
  }

  const rawOtpMode = readString(raw, ['whatsapp_otp_dispatch_mode']);
  const otpDispatchMode =
    rawOtpMode === 'selfhosted_webhook' || rawOtpMode === 'meta_cloud_api'
      ? rawOtpMode
      : 'free_assisted';

  const rawExpiry = Math.round(
    readNumber(raw, ['whatsapp_otp_expiry_minutes'], 15),
  );
  const otpExpiryMinutes =
    rawExpiry >= 5 && rawExpiry <= 60 ? rawExpiry : 15;

  return {
    id: readString(raw, ['id']) ?? undefined,
    studio_name:
      readString(raw, ['studio_name']) ?? DEFAULT_BUSINESS_SETTINGS.studioName,
    phone_whatsapp: readString(raw, ['phone_whatsapp']) ?? '',
    whatsapp_mode:
      readString(raw, ['whatsapp_mode']) === 'cloud_api'
        ? 'cloud_api'
        : 'wa_me_business',
    require_whatsapp_first_login: raw.require_whatsapp_first_login !== false,
    whatsapp_otp_dispatch_mode: otpDispatchMode,
    whatsapp_otp_expiry_minutes: otpExpiryMinutes,
    cancellation_limit_hours: Math.max(
      0,
      Math.round(
        readNumber(
          raw,
          ['cancellation_limit_hours'],
          DEFAULT_BUSINESS_SETTINGS.cancellationLimitHours,
        ),
      ),
    ),
    late_tolerance_minutes: Math.max(
      0,
      Math.round(
        readNumber(
          raw,
          ['late_tolerance_minutes'],
          DEFAULT_BUSINESS_SETTINGS.lateToleranceMinutes,
        ),
      ),
    ),
    slot_interval_minutes: Math.max(
      0,
      Math.round(
        readNumber(
          raw,
          ['slot_interval_minutes'],
          DEFAULT_BUSINESS_SETTINGS.slotIntervalMinutes,
        ),
      ),
    ),
    morning_start: normalizeTimeHHMM(readString(raw, ['morning_start'])),
    morning_end: normalizeTimeHHMM(readString(raw, ['morning_end'])),
    afternoon_start: normalizeTimeHHMM(readString(raw, ['afternoon_start'])),
    afternoon_end: normalizeTimeHHMM(readString(raw, ['afternoon_end'])),
    night_start: normalizeTimeHHMM(readString(raw, ['night_start'])),
    night_end: normalizeTimeHHMM(readString(raw, ['night_end'])),
    updated_at: readString(raw, ['updated_at']) ?? undefined,
  };
}

export function businessSettingsRowToData(
  row: SafeBusinessSettingsApiRow,
): BusinessSettingsData {
  return {
    id: row.id,
    studioName: row.studio_name,
    phoneWhatsapp: row.phone_whatsapp,
    whatsappMode: row.whatsapp_mode,
    requireWhatsappFirstLogin: row.require_whatsapp_first_login,
    whatsappOtpDispatchMode: row.whatsapp_otp_dispatch_mode,
    whatsappOtpExpiryMinutes: row.whatsapp_otp_expiry_minutes,
    cancellationLimitHours: row.cancellation_limit_hours,
    lateToleranceMinutes: row.late_tolerance_minutes,
    slotIntervalMinutes: row.slot_interval_minutes,
    morningStart: row.morning_start,
    morningEnd: row.morning_end,
    afternoonStart: row.afternoon_start,
    afternoonEnd: row.afternoon_end,
    nightStart: row.night_start,
    nightEnd: row.night_end,
    updatedAt: row.updated_at,
  };
}
