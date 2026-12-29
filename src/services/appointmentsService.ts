import { PREVIEW_SERVICES } from '../data/previewCatalog';
import { apiFetch } from '../lib/apiFetch';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
} from '../lib/supabase';
import type { ServicePeriod } from '../utils/catalog';
import {
  addMinutesToTime,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  filterSlotsByBlocks,
  generateAvailableSlots,
  getLocalIsoDate,
  getManausMinutesNow,
  normalizeTimeHHMM,
  rangesOverlap,
  timeToMinutes,
  type AppointmentBookingOrigin,
  type AppointmentRecord,
  type AppointmentRenewalRequestRecord,
  type AppointmentStatus,
  type AvailableTimeSlot,
  type BlockedTimeDraft,
  type BlockedTimeRecord,
  type BusinessSettingsData,
  type NotificationEventRecord,
  type OccupiedSlotWindow,
  type PreRegisteredClientRecord,
  type PreRegistrationContactChannel,
  type RenewalDecisionType,
} from '../utils/scheduling';
import { formatPhone, stripDigits } from '../utils/validators';
import {
  normalizeSupabasePayload,
  notifyAdminSessionExpired,
  SafeSupabaseCallError,
  safeSupabaseRpc,
  translateSupabaseError,
} from '../lib/safeSupabaseCall';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import {
  evaluateLocalAppointmentPolicy,
  normalizeAppointmentPolicyEvaluation,
  normalizeStudioSchedulePolicies,
  STUDIO_POLICIES_CACHE_KEY,
  type AppointmentPolicyEvaluation,
  type StudioSchedulePolicies,
} from '../utils/studioPolicies';
import { triggerFinancialRefresh } from '../hooks/useFinancialSync';
import {
  CLOSED_DAY_REASON,
  DEFAULT_WORKING_DAYS_CONFIG,
  findWorkingDayForDate,
  isTimeOutsideWorkingWindow,
} from '../utils/workingDays';
import {
  ADMIN_HISTORY_DELETE_INVALIDATION_KEYS,
  normalizeFastHistoryItem,
  type FastHistoryItemRecord,
} from '../utils/historyFinancialSync';
import {
  EXPIRED_BLOCK_ERROR_MESSAGE,
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
  isScheduleBlockDraftInPast,
  SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS,
} from '../utils/scheduleBlockRules';
import {
  extractUpdatedCashOverviewFromRpc,
  resolveArchivedClientName,
} from '../utils/clientModeration';
import {
  normalizeCashOverview,
  type CashOverviewPayload,
} from '../utils/financialSync';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  fetchWithCache,
  invalidateQueryCache,
  peekCachedValue,
  writeCachedValue,
} from '../utils/queryCache';
import { syncLiveWhatsappConfig } from './whatsappService';
import { dispatchPushNotification } from './pushService';
import { emitNotificationsSync } from './notificationsService';
import { recordPreviewCompletedAppointmentArchive } from './archivesService';
import { triggerBotWorker } from './gmailPushBotService';
import { getPreviewAttendanceOverride } from './studioRetentionService';
import {
  APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
  isAppointmentActiveInSchedule,
  sortAppointmentsByScheduledDateTime,
} from '../utils/appointmentArchiveRules';

const CACHE_ADMIN_APPOINTMENTS = 'appointments:admin';
const CACHE_ADMIN_SETTINGS = 'settings:admin';
const CACHE_CLIENT_APPOINTMENTS = 'appointments:client';

export interface AdminAppointmentsPayload {
  readonly appointments: AppointmentRecord[];
  readonly clients: AdminClientOption[];
  readonly preRegisteredClients: PreRegisteredClientRecord[];
  readonly renewalRequests: AppointmentRenewalRequestRecord[];
  readonly services: AdminServiceOption[];
  readonly settings: BusinessSettingsData;
  readonly blocks: BlockedTimeRecord[];
}

export interface ClientAppointmentsPayload {
  readonly appointments: AppointmentRecord[];
  readonly settings: BusinessSettingsData;
}

export function peekCachedAdminAppointments(
  _sessionToken?: string | null,
): AdminAppointmentsPayload | undefined {
  const cached = peekCachedValue<AdminAppointmentsPayload>(CACHE_ADMIN_APPOINTMENTS);
  if (!cached) return undefined;
  const studioToday = getStudioTodayYmd();
  return {
    ...cached,
    blocks: filterActiveScheduleBlocks(cached.blocks, studioToday),
  };
}

export function peekCachedAdminBusinessSettings(
  _sessionToken?: string | null,
): BusinessSettingsData | undefined {
  return peekCachedValue<BusinessSettingsData>(CACHE_ADMIN_SETTINGS);
}

export function peekCachedClientAppointments(): ClientAppointmentsPayload | undefined {
  return peekCachedValue<ClientAppointmentsPayload>(CACHE_CLIENT_APPOINTMENTS);
}

function invalidateSchedulingCaches(): void {
  invalidateQueryCache('appointments:');
  invalidateQueryCache('slots:');
  invalidateQueryCache('finance:');
  invalidateQueryCache('reports:');
  invalidateSmartCache(
    [
      'studio_policies',
      'settings',
      'boot',
      ...SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS,
      ...APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
      'clients',
      'pre_registered_clients',
      'admin_notifications',
      'client_notifications',
      'history',
      'client:history',
      'admin:agenda',
      'admin:cash',
      'admin:dashboard',
      'admin:pendencies',
      'admin:crm',
      'finance:crm',
    ],
    { backgroundRefresh: true },
  );
  emitNotificationsSync();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mq:finance-updated'));
  }
}

function isLocalPreviewOnly(
  client: ReturnType<typeof getSupabaseClient>,
  sessionToken: string | null,
): boolean {
  return Boolean(import.meta.env.DEV) && !client && !sessionToken;
}

export class SchedulingApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = 'unknown', status = 400) {
    super(message);
    this.name = 'SchedulingApiError';
    this.code = code;
    this.status = status;
  }
}

interface RawSettingsRow {
  readonly id?: string;
  readonly studio_name?: string | null;
  readonly phone_whatsapp?: string | null;
  readonly whatsapp_mode?: 'wa_me_business' | 'cloud_api' | null;
  readonly cancellation_limit_hours?: number | null;
  readonly late_tolerance_minutes?: number | null;
  readonly slot_interval_minutes?: number | null;
  readonly morning_start?: string | null;
  readonly morning_end?: string | null;
  readonly afternoon_start?: string | null;
  readonly afternoon_end?: string | null;
  readonly night_start?: string | null;
  readonly night_end?: string | null;
  readonly updated_at?: string | null;
}

interface RawRenewalRequestRow {
  readonly id: string;
  readonly appointment_id: string;
  readonly client_id: string;
  readonly status: 'pending' | 'reschedule_late' | 'require_new_booking' | 'resolved';
  readonly justification?: string | null;
  readonly admin_note?: string | null;
  readonly decided_by?: string | null;
  readonly decided_at?: string | null;
  readonly created_at: string;
  readonly client_name?: string | null;
  readonly client_phone?: string | null;
  readonly service_id?: string | null;
  readonly service_name?: string | null;
  readonly scheduled_date?: string | null;
  readonly start_time?: string | null;
  readonly booking_code?: string | null;
  readonly duration_minutes?: number | null;
}

interface RawPreRegisteredClientRow {
  readonly id: string;
  readonly pre_client_code?: string | null;
  readonly first_name: string;
  readonly phone?: string | null;
  readonly contact_channel?: string | null;
  readonly status?: string | null;
  readonly created_by?: string | null;
  readonly claimed_user_id?: string | null;
  readonly claimed_at?: string | null;
  readonly instagram_handle?: string | null;
  readonly created_at: string;
}

interface RawAppointmentRow {
  readonly id: string;
  readonly client_id: string | null;
  readonly pre_registered_client_id?: string | null;
  readonly is_pre_registered?: boolean;
  readonly client_name?: string | null;
  readonly client_phone?: string | null;
  readonly client_email?: string | null;
  readonly client_contact_channel?: string | null;
  readonly service_id: string | null;
  readonly service_name: string;
  readonly price: number | string;
  readonly duration_minutes: number;
  readonly scheduled_date: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly status: AppointmentStatus;
  readonly notes: string | null;
  readonly cancellation_reason: string | null;
  readonly booking_code?: string | null;
  readonly period?: ServicePeriod | null;
  readonly booking_origin?: AppointmentBookingOrigin | null;
  readonly rescheduled_from_id?: string | null;
  readonly previous_appointment_date?: string | null;
  readonly previous_start_time?: string | null;
  readonly rescheduled_at?: string | null;
  readonly rescheduled_by_role?: string | null;
  readonly suspended_at?: string | null;
  readonly payment_status?: string | null;
  readonly payment_due_date?: string | null;
  readonly payment_pending_amount?: number | string | null;
  readonly attendance_status?:
    | 'pending'
    | 'confirmed_by_client'
    | 'reschedule_requested'
    | null;
  readonly attendance_confirmed_at?: string | null;
  readonly actual_completion_date?: string | null;
  readonly completed_early?: boolean | null;
  readonly early_completion_note?: string | null;
  readonly completion_payment_method?:
    | 'pix'
    | 'cash'
    | 'card'
    | 'deferred'
    | 'mixed'
    | null;
  readonly completed_at?: string | null;
  readonly renewal_request?: RawRenewalRequestRow | null;
  readonly created_at?: string | null;
}

interface RawBlockedTimeRow {
  readonly id: string;
  readonly block_type: 'full_day' | 'period' | 'custom_slot';
  readonly start_date: string;
  readonly end_date: string;
  readonly period_name: ServicePeriod | null;
  readonly start_time: string | null;
  readonly end_time: string | null;
  readonly reason: string | null;
  readonly created_by?: string | null;
}

interface RawNotificationRow {
  readonly id: string;
  readonly recipient_role: string;
  readonly event_type: string;
  readonly title: string;
  readonly message: string;
  readonly metadata: Record<string, unknown> | null;
  readonly is_read: boolean;
  readonly created_at: string;
}

export interface AdminClientOption {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly role: string;
}

export interface AdminServiceOption {
  readonly id: string;
  readonly name: string;
  readonly price: number;
  readonly durationMinutes: number;
  readonly bufferMinutes: number;
}

export type CancelWithDeadlineResult =
  | {
      readonly outcome: 'cancelled_in_time';
      readonly appointment: AppointmentRecord;
    }
  | {
      readonly outcome: 'missed_deadline';
      readonly appointment: AppointmentRecord;
      readonly cancellationLimitHours: number;
      readonly message: string;
    };

function mapSettings(row: RawSettingsRow | null | undefined): BusinessSettingsData {
  const mapped: BusinessSettingsData = !row
    ? { ...DEFAULT_BUSINESS_SETTINGS }
    : {
        id: row.id,
        studioName: row.studio_name || DEFAULT_BUSINESS_SETTINGS.studioName,
        phoneWhatsapp: row.phone_whatsapp ?? '',
        whatsappMode:
          row.whatsapp_mode === 'cloud_api' ? 'cloud_api' : 'wa_me_business',
        cancellationLimitHours: Number(row.cancellation_limit_hours ?? 24),
        lateToleranceMinutes: Number(row.late_tolerance_minutes ?? 15),
        slotIntervalMinutes: Number(row.slot_interval_minutes ?? 30),
        morningStart: normalizeTimeHHMM(row.morning_start),
        morningEnd: normalizeTimeHHMM(row.morning_end),
        afternoonStart: normalizeTimeHHMM(row.afternoon_start),
        afternoonEnd: normalizeTimeHHMM(row.afternoon_end),
        nightStart: normalizeTimeHHMM(row.night_start),
        nightEnd: normalizeTimeHHMM(row.night_end),
        updatedAt: row.updated_at ?? undefined,
      };
  syncLiveWhatsappConfig(mapped);
  return mapped;
}

function mapRenewalRequest(
  row: RawRenewalRequestRow,
): AppointmentRenewalRequestRecord {
  return {
    id: row.id,
    appointmentId: row.appointment_id,
    clientId: row.client_id,
    status: row.status,
    justification: row.justification ?? '',
    adminNote: row.admin_note ?? '',
    decidedAt: row.decided_at ?? null,
    createdAt: row.created_at,
    clientName: row.client_name ?? undefined,
    clientPhone: row.client_phone ?? undefined,
    serviceId: row.service_id ?? undefined,
    serviceName: row.service_name ?? undefined,
    durationMinutes: row.duration_minutes ?? undefined,
    scheduledDate: row.scheduled_date ?? undefined,
    startTime: row.start_time
      ? (normalizeTimeHHMM(row.start_time) ?? row.start_time.slice(0, 5))
      : undefined,
    bookingCode: row.booking_code ?? undefined,
  };
}

function mapPreRegisteredClient(
  row: RawPreRegisteredClientRow,
): PreRegisteredClientRecord {
  return {
    id: row.id,
    preClientCode: row.pre_client_code ?? null,
    firstName: row.first_name,
    phone: row.phone ?? null,
    contactChannel: row.contact_channel === 'instagram' ? 'instagram' : 'whatsapp',
    status:
      row.status === 'converted' || row.status === 'cancelled'
        ? row.status
        : 'pending',
    claimedUserId: row.claimed_user_id ?? null,
    claimedAt: row.claimed_at ?? null,
    createdAt: row.created_at,
  };
}

function mapAppointment(row: RawAppointmentRow): AppointmentRecord {
  const startTime = normalizeTimeHHMM(row.start_time) ?? row.start_time.slice(0, 5);
  const endTime = normalizeTimeHHMM(row.end_time) ?? row.end_time.slice(0, 5);
  return {
    id: row.id,
    clientId: row.client_id,
    preRegisteredClientId: row.pre_registered_client_id ?? null,
    isPreRegistered:
      row.is_pre_registered ??
      Boolean(!row.client_id && row.pre_registered_client_id),
    clientName: row.client_name
      ? resolveArchivedClientName(row.client_name, 'Cliente arquivado')
      : !row.client_id && !row.pre_registered_client_id
        ? resolveArchivedClientName(row, 'Cliente arquivado')
        : undefined,
    clientPhone: row.client_phone ?? undefined,
    clientEmail: row.client_email ?? undefined,
    clientContactChannel:
      row.client_contact_channel === 'instagram'
        ? 'instagram'
        : row.client_contact_channel === 'whatsapp'
          ? 'whatsapp'
          : null,
    serviceId: row.service_id,
    serviceName: row.service_name,
    price: Number(row.price) || 0,
    durationMinutes: Number(row.duration_minutes) || 60,
    scheduledDate: row.scheduled_date,
    startTime,
    endTime,
    status: row.status,
    notes: row.notes ?? '',
    cancellationReason: row.cancellation_reason ?? '',
    bookingCode: row.booking_code ?? undefined,
    period: row.period ?? derivePeriodFromTime(startTime),
    bookingOrigin: row.booking_origin ?? 'standard',
    rescheduledFromId: row.rescheduled_from_id ?? null,
    previousAppointmentDate: row.previous_appointment_date ?? null,
    previousStartTime: row.previous_start_time
      ? (normalizeTimeHHMM(row.previous_start_time) ??
        row.previous_start_time.slice(0, 5))
      : null,
    rescheduledAt: row.rescheduled_at ?? null,
    rescheduledByRole: row.rescheduled_by_role ?? null,
    suspendedAt: row.suspended_at ?? null,
    paymentStatus: row.payment_status ?? null,
    paymentDueDate: row.payment_due_date ?? null,
    paymentPendingAmount: Number(row.payment_pending_amount ?? 0) || 0,
    attendanceStatus:
      row.attendance_status === 'confirmed_by_client' ||
      row.attendance_status === 'reschedule_requested'
        ? row.attendance_status
        : 'pending',
    attendanceConfirmedAt: row.attendance_confirmed_at ?? null,
    actualCompletionDate: row.actual_completion_date ?? null,
    completedEarly: Boolean(row.completed_early),
    earlyCompletionNote: row.early_completion_note ?? null,
    completionPaymentMethod: row.completion_payment_method ?? null,
    completedAt: row.completed_at ?? null,
    renewalRequest: row.renewal_request
      ? mapRenewalRequest(row.renewal_request)
      : null,
    createdAt: row.created_at ?? undefined,
  };
}

function mapBlockedTime(row: RawBlockedTimeRow): BlockedTimeRecord {
  return {
    id: row.id,
    blockType: row.block_type,
    startDate: row.start_date,
    endDate: row.end_date,
    periodName: row.period_name,
    startTime: normalizeTimeHHMM(row.start_time),
    endTime: normalizeTimeHHMM(row.end_time),
    reason: row.reason ?? '',
    createdBy: row.created_by ?? null,
  };
}

function mapNotification(row: RawNotificationRow): NotificationEventRecord {
  return {
    id: row.id,
    recipientRole: row.recipient_role,
    eventType: row.event_type,
    title: row.title,
    message: row.message,
    metadata: row.metadata ?? null,
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

async function resolveActiveSupabase() {
  return getSupabaseClient() ?? (await bootstrapSupabaseClient());
}

async function resolveBearerToken(
  explicitToken: string | null = null,
): Promise<string | null> {
  if (explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }
  const client = await resolveActiveSupabase();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  let accessToken = data.session?.access_token ?? null;
  const expiresAt = data.session?.expires_at ?? 0;
  const nowSec = Math.floor(Date.now() / 1000);
  if (accessToken && expiresAt > 0 && expiresAt - nowSec < 60) {
    const refreshed = await client.auth.refreshSession().catch(() => null);
    if (refreshed?.data.session?.access_token) {
      accessToken = refreshed.data.session.access_token;
    }
  }
  return accessToken;
}

async function buildAuthHeaders(
  explicitToken: string | null = null,
  json = false,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  const token = await resolveBearerToken(explicitToken);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function makePreviewCode(dateIso: string): string {
  const compact = dateIso.replace(/-/g, '').slice(2);
  const rand = Math.random().toString(16).slice(2, 10).toUpperCase().padEnd(8, 'A');
  return `MQ-${compact}-${rand}`;
}

// Estado determinístico apenas para preview local quando Supabase não está conectado
function buildInitialPreviewAppointments(): AppointmentRecord[] {
  const today = new Date();
  const soon = new Date(today.getTime() + 3 * 60 * 60 * 1000);
  const soonHour = String(Math.min(20, Math.max(9, soon.getHours()))).padStart(2, '0');
  const soonStart = `${soonHour}:00`;
  const soonDate = getLocalIsoDate(soon);

  const inThreeDays = new Date();
  inThreeDays.setDate(inThreeDays.getDate() + 3);
  const inThreeDaysIso = getLocalIsoDate(inThreeDays);

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 2);
  const yesterdayIso = getLocalIsoDate(yesterday);

  return [
    {
      id: 'preview-apt-1',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Alongamento em Gel Moldado',
      price: 180,
      durationMinutes: 120,
      scheduledDate: inThreeDaysIso,
      startTime: '10:00',
      endTime: '12:00',
      status: 'confirmed',
      notes: 'Acabamento rosado translúcido com folha de ouro.',
      cancellationReason: '',
      bookingCode: 'MQ-261211-A1B2C3D4',
      period: 'morning',
      bookingOrigin: 'rescheduled',
      rescheduledFromId: 'preview-apt-old-1',
      previousAppointmentDate: yesterdayIso,
      previousStartTime: '14:00',
      rescheduledAt: new Date(Date.now() - 1000 * 60 * 90).toISOString(),
      rescheduledByRole: 'client',
    },
    {
      id: 'preview-apt-2',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: PREVIEW_SERVICES[2]?.id ?? null,
      serviceName: 'Spa dos Pés e Esmaltação em Gel',
      price: 95,
      durationMinutes: 60,
      scheduledDate: soonDate,
      startTime: soonStart,
      endTime: addMinutesToTime(soonStart, 60),
      status: 'confirmed',
      notes: 'Reserva próxima para validação da regra de prazo.',
      cancellationReason: '',
      bookingCode: 'MQ-261208-PRZ98765',
      period: derivePeriodFromTime(soonStart),
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      attendanceStatus: 'reschedule_requested',
    },
    {
      id: 'preview-apt-3',
      clientId: 'preview-client-2',
      clientName: 'Beatriz Oliveira',
      clientPhone: '(69) 99122-3344',
      clientEmail: 'beatriz@exemplo.com',
      serviceId: PREVIEW_SERVICES[1]?.id ?? null,
      serviceName: 'Box Braids Longas com Acabamento',
      price: 320,
      durationMinutes: 240,
      scheduledDate: yesterdayIso,
      startTime: '13:00',
      endTime: '17:00',
      status: 'completed',
      notes: 'Cor castanho escuro com anéis dourados.',
      cancellationReason: '',
      bookingCode: 'MQ-261206-BB112233',
      period: 'afternoon',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    },
    {
      id: 'preview-apt-4',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Manutenção de Gel com Blindagem',
      price: 130,
      durationMinutes: 90,
      scheduledDate: getLocalIsoDate(today),
      startTime: '09:00',
      endTime: '10:30',
      status: 'suspended',
      notes: 'Atraso superior à tolerância configurada.',
      cancellationReason: '',
      bookingCode: 'MQ-261208-SUSP001',
      period: 'morning',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
      suspendedAt: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
    },
    {
      id: 'preview-apt-5',
      clientId: null,
      preRegisteredClientId: 'preview-pre-1',
      isPreRegistered: true,
      clientName: 'Fernanda',
      clientPhone: '(69) 99876-5432',
      clientEmail: '',
      clientContactChannel: 'whatsapp',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Alongamento em Gel Moldado',
      price: 180,
      durationMinutes: 120,
      scheduledDate: inThreeDaysIso,
      startTime: '14:00',
      endTime: '16:00',
      status: 'confirmed',
      notes: 'Pré-cadastro rápido aguardando conclusão de cadastro.',
      cancellationReason: '',
      bookingCode: 'MQ-261211-PRE0005',
      period: 'afternoon',
      bookingOrigin: 'admin_for_preregistered',
      rescheduledFromId: null,
    },
    {
      id: 'preview-apt-6',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Alongamento em Fibra de Vidro',
      price: 220,
      durationMinutes: 150,
      scheduledDate: yesterdayIso,
      startTime: '09:30',
      endTime: '12:00',
      status: 'completed',
      notes: 'Acabamento natural almond com brilho espelhado.',
      cancellationReason: '',
      bookingCode: 'MQ-261209-CONC006',
      period: 'morning',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    },
    {
      id: 'preview-apt-7',
      clientId: 'preview-client-2',
      clientName: 'Beatriz Oliveira',
      clientPhone: '(69) 99122-3344',
      clientEmail: 'beatriz@exemplo.com',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Banho de Gel Natural',
      price: 140,
      durationMinutes: 90,
      scheduledDate: yesterdayIso,
      startTime: '16:00',
      endTime: '17:30',
      status: 'confirmed',
      notes: 'Horário já passado aguardando decisão administrativa (concluir, reagendar ou cancelar).',
      cancellationReason: '',
      bookingCode: 'MQ-261220-DEC007',
      period: 'afternoon',
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    },
  ];
}

let previewSettingsStore: BusinessSettingsData = {
  ...DEFAULT_BUSINESS_SETTINGS,
  phoneWhatsapp: '5569993626777',
  whatsappMode: 'wa_me_business',
  lateToleranceMinutes: 15,
};
syncLiveWhatsappConfig(previewSettingsStore);

let previewAppointmentsStore: AppointmentRecord[] = buildInitialPreviewAppointments();
let previewPreRegisteredClientsStore: PreRegisteredClientRecord[] = [
  {
    id: 'preview-pre-1',
    firstName: 'Fernanda',
    phone: '(69) 99876-5432',
    contactChannel: 'whatsapp',
    claimedUserId: null,
    claimedAt: null,
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: 'preview-pre-2',
    firstName: 'Larissa',
    phone: null,
    contactChannel: 'instagram',
    claimedUserId: null,
    claimedAt: null,
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  },
];
let previewRenewalRequestsStore: AppointmentRenewalRequestRecord[] = [
  {
    id: 'preview-ren-1',
    appointmentId: 'preview-apt-4',
    clientId: 'preview-client-1',
    status: 'pending',
    justification: 'Peguei trânsito inesperado na avenida, consigo chegar em 20 minutos.',
    adminNote: '',
    decidedAt: null,
    createdAt: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
    clientName: 'Camila Ferreira',
    clientPhone: '(69) 99111-2222',
    serviceName: 'Manutenção de Gel com Blindagem',
    scheduledDate: getLocalIsoDate(),
    startTime: '09:00',
    bookingCode: 'MQ-261208-SUSP001',
  },
];
let previewBlocksStore: BlockedTimeRecord[] = (() => {
  const base = getLocalIsoDate();
  const [y, m, d] = base.split('-').map(Number);
  const fullDayDt = new Date(Date.UTC(y, m - 1, d + 4, 12, 0, 0));
  const fullDayIso = `${fullDayDt.getUTCFullYear()}-${String(fullDayDt.getUTCMonth() + 1).padStart(2, '0')}-${String(fullDayDt.getUTCDate()).padStart(2, '0')}`;
  return [
    {
      id: 'preview-blk-fullday',
      blockType: 'full_day',
      startDate: fullDayIso,
      endDate: fullDayIso,
      periodName: null,
      startTime: null,
      endTime: null,
      reason: 'Agenda completa (lista de espera aberta)',
      createdBy: 'preview-owner-id',
    },
  ];
})();
let previewNotificationsStore: NotificationEventRecord[] = [
  {
    id: 'preview-notif-1',
    recipientRole: 'owner',
    eventType: 'appointment_created',
    title: 'Novo agendamento confirmado',
    message: 'Camila Ferreira reservou Alongamento em Gel Moldado às 10:00 (MQ-261211-A1B2C3D4).',
    metadata: { booking_code: 'MQ-261211-A1B2C3D4' },
    isRead: false,
    createdAt: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
  },
  {
    id: 'preview-notif-2',
    recipientRole: 'owner',
    eventType: 'renewal_requested',
    title: 'Solicitação de renovação pendente',
    message: 'Camila Ferreira solicitou renovação do agendamento suspenso MQ-261208-SUSP001.',
    metadata: { booking_code: 'MQ-261208-SUSP001' },
    isRead: false,
    createdAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
  },
];

const PREVIEW_CLIENTS: readonly AdminClientOption[] = [
  {
    id: 'preview-client-1',
    fullName: 'Camila Ferreira',
    email: 'camila@cliente.com',
    phone: '(69) 99111-2222',
    role: 'client',
  },
  {
    id: 'preview-client-2',
    fullName: 'Beatriz Oliveira',
    email: 'beatriz@exemplo.com',
    phone: '(69) 99122-3344',
    role: 'client',
  },
];

function pushPreviewNotification(
  eventType: string,
  title: string,
  message: string,
): void {
  previewNotificationsStore = [
    {
      id: `preview-notif-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      recipientRole: 'owner',
      eventType,
      title,
      message,
      metadata: null,
      isRead: false,
      createdAt: new Date().toISOString(),
    },
    ...previewNotificationsStore,
  ];
}

// --- API DO CLIENTE ---

export async function fetchDateAvailability(date: string): Promise<{
  readonly settings: BusinessSettingsData;
  readonly occupied: OccupiedSlotWindow[];
}> {
  const client = await resolveActiveSupabase();
  if (!client) {
    const occupied = previewAppointmentsStore
      .filter(
        (item) =>
          item.scheduledDate === date &&
          ['pending', 'confirmed', 'in_progress'].includes(item.status),
      )
      .map((item) => ({ startTime: item.startTime, endTime: item.endTime }));
    return { settings: { ...previewSettingsStore }, occupied };
  }

  const response = await fetch(
    `/api/client/availability?date=${encodeURIComponent(date)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    },
  );

  const data = await readApiJsonSafe<{
    ok?: boolean;
    settings?: BusinessSettingsData;
    occupied?: OccupiedSlotWindow[];
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível consultar os horários livres.',
      ),
    );
  }

  const resolvedSettings = data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS };
  syncLiveWhatsappConfig(resolvedSettings);
  return {
    settings: resolvedSettings,
    occupied: data.occupied ?? [],
  };
}

/**
 * Consulta os slots exatos reserváveis para uma data e serviço pela RPC
 * `get_available_slots` (via /api/client/availability?date=...&serviceId=...),
 * garantindo filtragem autoritativa de turnos ativos, bloqueios, buffer e reservas.
 */
export async function fetchServiceAvailableSlots(params: {
  readonly date: string;
  readonly serviceId: string;
  readonly durationMinutes?: number;
  readonly bufferMinutes?: number;
  readonly allowedPeriods?: readonly ServicePeriod[];
  readonly excludeAppointmentId?: string;
}): Promise<{
  readonly settings: BusinessSettingsData;
  readonly slots: AvailableTimeSlot[];
  readonly isClosedDay: boolean;
  readonly closedReason: string | null;
}> {
  const client = await resolveActiveSupabase();
  if (!client) {
    const occupied = previewAppointmentsStore
      .filter(
        (item) =>
          item.scheduledDate === params.date &&
          item.id !== params.excludeAppointmentId &&
          ['pending', 'confirmed', 'in_progress'].includes(item.status),
      )
      .map((item) => ({ startTime: item.startTime, endTime: item.endTime }));

    const todayIso = getLocalIsoDate();
    const minStartMinutes =
      params.date === todayIso
        ? getManausMinutesNow()
        : undefined;

    const rawSlots = generateAvailableSlots({
      settings: previewSettingsStore,
      durationMinutes: params.durationMinutes ?? 60,
      bufferMinutes:
        previewSettingsStore.slotIntervalMinutes === 0
          ? 0
          : (params.bufferMinutes ?? 15),
      allowedPeriods:
        params.allowedPeriods && params.allowedPeriods.length > 0
          ? params.allowedPeriods
          : ['morning', 'afternoon', 'night'],
      occupied,
      minStartMinutes,
    });

    const previewWorkingDay = findWorkingDayForDate(
      DEFAULT_WORKING_DAYS_CONFIG,
      params.date,
    );
    if (previewWorkingDay && previewWorkingDay.isOpen !== true) {
      return {
        settings: { ...previewSettingsStore },
        slots: [],
        isClosedDay: true,
        closedReason: CLOSED_DAY_REASON,
      };
    }

    const filtered = filterSlotsByBlocks(
      rawSlots,
      params.date,
      previewBlocksStore,
    ).filter(
      (slot) =>
        !isTimeOutsideWorkingWindow(previewWorkingDay, slot.startTime, slot.endTime),
    );
    return {
      settings: { ...previewSettingsStore },
      slots: filtered,
      isClosedDay: false,
      closedReason: null,
    };
  }

  const slotKey = `slots:${params.date}:${params.serviceId}`;
  return fetchWithCache(
    slotKey,
    async () => {
      const response = await fetch(
        `/api/client/availability?date=${encodeURIComponent(params.date)}&serviceId=${encodeURIComponent(params.serviceId)}`,
        {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        },
      );

      const data = await readApiJsonSafe<{
        ok?: boolean;
        settings?: BusinessSettingsData;
        slots?: AvailableTimeSlot[];
        isClosedDay?: boolean;
        closedReason?: string | null;
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        throw new Error(
          extractApiErrorMessage(
            data,
            'Não foi possível consultar os horários livres.',
          ),
        );
      }

      const resolvedSlotsSettings = data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS };
      syncLiveWhatsappConfig(resolvedSlotsSettings);
      const handlerClosedDay = data.isClosedDay === true;
      return {
        settings: resolvedSlotsSettings,
        slots: handlerClosedDay ? [] : (data.slots ?? []),
        isClosedDay: handlerClosedDay,
        closedReason: handlerClosedDay
          ? typeof data.closedReason === 'string' && data.closedReason.trim()
            ? data.closedReason
            : CLOSED_DAY_REASON
          : null,
      };
    },
    { ttlMs: 20_000 },
  );
}

export async function fetchClientAppointments(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<ClientAppointmentsPayload> {
  const client = await resolveActiveSupabase();
  if (!client) {
    syncLiveWhatsappConfig(previewSettingsStore);
    const renewalMap = new Map(
      previewRenewalRequestsStore.map((r) => [r.appointmentId, r]),
    );
    return {
      appointments: previewAppointmentsStore
        .filter((item) => item.clientId === 'preview-client-1')
        .map((item) => {
          const override = getPreviewAttendanceOverride(item.id);
          return {
            ...item,
            attendanceStatus:
              override?.status ?? item.attendanceStatus ?? 'pending',
            attendanceConfirmedAt:
              override?.confirmedAt ?? item.attendanceConfirmedAt ?? null,
            renewalRequest:
              renewalMap.get(item.id) ?? item.renewalRequest ?? null,
          };
        }),
      settings: { ...previewSettingsStore },
    };
  }

  return fetchWithCache<ClientAppointmentsPayload>(
    CACHE_CLIENT_APPOINTMENTS,
    async () => {
      const headers = await buildAuthHeaders(null);
      const response = await fetch('/api/client/appointments', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });

      const data = await readApiJsonSafe<{
        ok?: boolean;
        appointments?: RawAppointmentRow[];
        settings?: BusinessSettingsData;
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        throw new Error(
          extractApiErrorMessage(data, 'Não foi possível carregar suas reservas.'),
        );
      }

      const resolvedSettings = data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS };
      syncLiveWhatsappConfig(resolvedSettings);

      return {
        appointments: (data.appointments ?? []).map(mapAppointment),
        settings: resolvedSettings,
      };
    },
    { ttlMs: 15_000, forceRefresh: options.forceRefresh },
  );
}

/**
 * Executa a verificação automática de atrasos (`sync_overdue_appointments`)
 * sem custos de servidor/cron externo.
 */
export async function syncOverdueAppointments(
  adminSessionToken: string | null = null,
): Promise<{ readonly suspendedCount: number }> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, adminSessionToken)) {
    const now = new Date();
    const todayIso = getLocalIsoDate(now);
    const nowMinutes = getManausMinutesNow(now);
    const tolerance = previewSettingsStore.lateToleranceMinutes ?? 15;
    let count = 0;

    previewAppointmentsStore = previewAppointmentsStore.map((item) => {
      if (
        (item.status === 'pending' || item.status === 'confirmed') &&
        item.scheduledDate === todayIso &&
        nowMinutes > timeToMinutes(item.startTime) + tolerance
      ) {
        count += 1;
        return {
          ...item,
          status: 'suspended' as AppointmentStatus,
          suspendedAt: now.toISOString(),
        };
      }
      return item;
    });

    return { suspendedCount: count };
  }

  if (adminSessionToken) {
    const headers = await buildAuthHeaders(adminSessionToken, true);
    const response = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ action: 'sync-overdue' }),
    });
    if (!response.ok) return { suspendedCount: 0 };
    const data = (await response.json()) as { suspendedCount?: number };
    return { suspendedCount: Number(data.suspendedCount ?? 0) };
  }

  const headers = await buildAuthHeaders(null, true);
  if (!headers.Authorization) {
    return { suspendedCount: 0 };
  }
  const response = await fetch('/api/client/sync-overdue', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({}),
  });
  if (!response.ok) return { suspendedCount: 0 };
  const data = (await response.json()) as { suspendedCount?: number };
  return { suspendedCount: Number(data.suspendedCount ?? 0) };
}

/**
 * Módulo 2 (Cliente): Solicita renovação para agendamento suspenso por atraso.
 */
export async function requestClientSuspendedRenewal(
  appointmentId: string,
  justification?: string,
): Promise<AppointmentRenewalRequestRecord> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const target = previewAppointmentsStore.find((a) => a.id === appointmentId);
    if (!target || target.status !== 'suspended') {
      throw new SchedulingApiError(
        'Apenas agendamentos suspensos por atraso podem solicitar renovação.',
        'invalid_status',
        400,
      );
    }

    const existing = previewRenewalRequestsStore.find(
      (r) => r.appointmentId === appointmentId && r.status === 'pending',
    );
    if (existing) {
      return existing;
    }

    const created: AppointmentRenewalRequestRecord = {
      id: `preview-ren-${Date.now()}`,
      appointmentId,
      clientId: target.clientId ?? 'preview-client-1',
      status: 'pending',
      justification: justification?.trim() ?? '',
      adminNote: '',
      decidedAt: null,
      createdAt: new Date().toISOString(),
      clientName: target.clientName ?? 'Camila Ferreira',
      clientPhone: target.clientPhone ?? '(69) 99111-2222',
      serviceName: target.serviceName,
      scheduledDate: target.scheduledDate,
      startTime: target.startTime,
      bookingCode: target.bookingCode,
    };

    previewRenewalRequestsStore = [created, ...previewRenewalRequestsStore];
    pushPreviewNotification(
      'renewal_requested',
      'Nova solicitação de renovação',
      `${created.clientName} solicitou renovação para ${target.serviceName} (${target.bookingCode ?? target.id}).`,
    );
    return created;
  }

  const headers = await buildAuthHeaders(null, true);
  const response = await fetch('/api/client/appointments', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'request-renewal',
      appointmentId,
      justification: justification?.trim() ?? '',
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    renewalRequest?: RawRenewalRequestRow | null;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new SchedulingApiError(
      extractApiErrorMessage(
        data,
        'Não foi possível enviar sua solicitação de renovação.',
      ),
      'renewal_failed',
      response.status,
    );
  }

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);
  if (data.renewalRequest) {
    return mapRenewalRequest(data.renewalRequest);
  }

  return {
    id: `req-${Date.now()}`,
    appointmentId,
    clientId: '',
    status: 'pending',
    justification: justification?.trim() ?? '',
    adminNote: '',
    decidedAt: null,
    createdAt: new Date().toISOString(),
  };
}

export async function createClientAppointment(input: {
  readonly serviceId: string;
  readonly serviceName?: string;
  readonly price?: number;
  readonly durationMinutes?: number;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly notes?: string;
}): Promise<AppointmentRecord> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const duration = input.durationMinutes ?? 60;
    const endTime = addMinutesToTime(input.startTime, duration);
    const reqStart = timeToMinutes(input.startTime);
    const reqEnd = timeToMinutes(endTime);

    const hasConflict = previewAppointmentsStore.some((item) => {
      if (
        item.scheduledDate !== input.scheduledDate ||
        !['pending', 'confirmed', 'in_progress'].includes(item.status)
      ) {
        return false;
      }
      return rangesOverlap(
        reqStart,
        reqEnd,
        timeToMinutes(item.startTime),
        timeToMinutes(item.endTime),
      );
    });

    if (hasConflict) {
      throw new SchedulingApiError(
        'Este horário acabou de ser reservado. Escolha outro horário disponível.',
        'slot_taken',
        409,
      );
    }

    const bookingCode = makePreviewCode(input.scheduledDate);
    const created: AppointmentRecord = {
      id: `preview-apt-${Date.now()}`,
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: input.serviceId,
      serviceName: input.serviceName ?? 'Serviço do Estúdio',
      price: input.price ?? 120,
      durationMinutes: duration,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      endTime,
      status: 'confirmed',
      notes: input.notes?.trim() ?? '',
      cancellationReason: '',
      bookingCode,
      period: derivePeriodFromTime(input.startTime),
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    };
    const hadSuspended = previewAppointmentsStore.some(
      (item) =>
        item.clientId === 'preview-client-1' && item.status === 'suspended',
    );
    // Se houver agendamento suspenso da mesma cliente, substitui automaticamente
    // marcando o anterior como `cancelled_after_suspension` (espelho de `client_book_replacing_suspended`).
    previewAppointmentsStore = previewAppointmentsStore.map((item) =>
      item.clientId === 'preview-client-1' && item.status === 'suspended'
        ? {
            ...item,
            status: 'cancelled_after_suspension' as AppointmentStatus,
            cancellationReason: 'Substituído por novo agendamento realizado pela cliente.',
          }
        : item,
    );
    const createdWithFlag: AppointmentRecord = hadSuspended
      ? { ...created, replacedSuspended: true }
      : created;
    previewAppointmentsStore = [createdWithFlag, ...previewAppointmentsStore];
    pushPreviewNotification(
      'appointment_created',
      'Novo agendamento confirmado',
      `${created.serviceName} em ${created.scheduledDate} às ${created.startTime} (${bookingCode}).`,
    );
    return createdWithFlag;
  }

  const headers = await buildAuthHeaders(null, true);
  const response = await fetch('/api/client/appointments', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      serviceId: input.serviceId,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      notes: input.notes ?? '',
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    replacedSuspended?: boolean;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.appointment) {
    throw new SchedulingApiError(
      extractApiErrorMessage(data, 'Não foi possível concluir a reserva.'),
      data?.code ?? 'unknown',
      response.status,
    );
  }

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);
  const mapped = mapAppointment(data.appointment);
  return data.replacedSuspended
    ? { ...mapped, replacedSuspended: true }
    : mapped;
}

/**
 * Aciona a regra transacional `cancel_appointment_with_deadline_check`:
 * - Dentro do prazo -> `{ outcome: 'cancelled_in_time', appointment }` (Fluxo 2)
 * - Fora do prazo   -> `{ outcome: 'missed_deadline', appointment, ... }` (Fluxo 4)
 */
export async function cancelClientAppointmentWithCheck(
  appointmentId: string,
  cancellationReason?: string,
): Promise<CancelWithDeadlineResult> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const target = previewAppointmentsStore.find((item) => item.id === appointmentId);
    if (!target) {
      throw new SchedulingApiError('Reserva não encontrada.', 'not_found', 404);
    }

    const check = canClientCancelAppointment(
      target,
      previewSettingsStore.cancellationLimitHours,
    );

    if (!check.allowed) {
      const missed: AppointmentRecord = {
        ...target,
        status: 'missed_deadline',
        cancellationReason:
          cancellationReason?.trim() ||
          `Tentativa de cancelamento fora do prazo de ${previewSettingsStore.cancellationLimitHours}h`,
      };
      previewAppointmentsStore = previewAppointmentsStore.map((item) =>
        item.id === appointmentId ? missed : item,
      );
      pushPreviewNotification(
        'appointment_missed_deadline',
        'Perda de prazo registrada',
        `${missed.serviceName} (${missed.bookingCode ?? missed.id}) entrou na fila por prazo expirado.`,
      );
      return {
        outcome: 'missed_deadline',
        appointment: missed,
        cancellationLimitHours: previewSettingsStore.cancellationLimitHours,
        message:
          check.reason ??
          `Prazo mínimo de ${previewSettingsStore.cancellationLimitHours}h encerrado.`,
      };
    }

    const cancelled: AppointmentRecord = {
      ...target,
      status: 'cancelled_in_time',
      cancellationReason: cancellationReason?.trim() || 'Cancelado pela cliente no prazo',
    };
    previewAppointmentsStore = previewAppointmentsStore.map((item) =>
      item.id === appointmentId ? cancelled : item,
    );
    pushPreviewNotification(
      'appointment_cancelled_in_time',
      'Cancelamento no prazo',
      `${cancelled.serviceName} em ${cancelled.scheduledDate} às ${cancelled.startTime} foi liberado.`,
    );
    return {
      outcome: 'cancelled_in_time',
      appointment: cancelled,
    };
  }

  const headers = await buildAuthHeaders(null, true);
  const response = await fetch('/api/client/appointments', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'cancel',
      appointmentId,
      cancellationReason: cancellationReason ?? '',
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    code?: string;
    suggestQueue?: boolean;
    cancellationLimitHours?: number | null;
    appointment?: RawAppointmentRow | null;
    error?: unknown;
  }>(response);

  if (data?.code === 'deadline_expired' && data.suggestQueue && data.appointment) {
    return {
      outcome: 'missed_deadline',
      appointment: mapAppointment(data.appointment),
      cancellationLimitHours:
        typeof data.cancellationLimitHours === 'number'
          ? data.cancellationLimitHours
          : 24,
      message: extractApiErrorMessage(
        data,
        'O prazo regulamentar de cancelamento expirou. Você pode escolher uma nova data pela fila.',
      ),
    };
  }

  if (!response.ok || !data?.ok || !data.appointment) {
    throw new SchedulingApiError(
      extractApiErrorMessage(data, 'Não foi possível cancelar a reserva.'),
      data?.code ?? 'unknown',
      response.status,
    );
  }

  invalidateSchedulingCaches();
  return {
    outcome: 'cancelled_in_time',
    appointment: mapAppointment(data.appointment),
  };
}

export interface CancelAppointmentPolicyResult {
  readonly ok: boolean;
  readonly code: string;
  readonly mode: 'direct_within_deadline' | 'pending_admin_decision';
  readonly cancelled: boolean;
  readonly appointmentId: string;
  readonly status: AppointmentStatus;
  readonly pendencyId: string | null;
  readonly cancellationDeadlineHours: number;
  readonly message: string;
  readonly policyEvaluation: AppointmentPolicyEvaluation | null;
}

export interface StrictClientRescheduleResult {
  readonly ok: boolean;
  readonly code: string;
  readonly mode: 'direct_rescheduled' | 'pending_admin_approval';
  readonly appointmentId: string;
  readonly newAppointmentId: string | null;
  readonly pendencyId: string | null;
  readonly pendencyType: string | null;
  readonly requestedDate: string;
  readonly requestedStartTime: string;
  readonly message: string;
}

/**
 * Busca as políticas dinâmicas de agendamento diretamente da RPC
 * `public.get_studio_schedule_policies()` (zero prazos hardcoded).
 */
export async function fetchStudioSchedulePolicies(
  options: { readonly forceRefresh?: boolean } = {},
): Promise<StudioSchedulePolicies> {
  if (!options.forceRefresh) {
    const cached = getSmartCacheEntry<StudioSchedulePolicies>(
      STUDIO_POLICIES_CACHE_KEY,
    );
    if (cached && !cached.stale && cached.data) {
      return cached.data;
    }
  }

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const previewPolicies = normalizeStudioSchedulePolicies({
      timezone: 'America/Manaus',
      cancellation_deadline_hours: previewSettingsStore.cancellationLimitHours,
      delay_tolerance_minutes: previewSettingsStore.lateToleranceMinutes,
      slot_interval_minutes: previewSettingsStore.slotIntervalMinutes,
    });
    setSmartCache(STUDIO_POLICIES_CACHE_KEY, previewPolicies, {
      scope: 'public',
      realtimeTables: ['business_settings'],
    });
    return previewPolicies;
  }

  if (client) {
    try {
      const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
        'get_studio_schedule_policies',
        {},
        { requireSession: false, emitSessionExpiredOnFail: false },
      );
      if (rpcData && typeof rpcData === 'object') {
        const normalized = normalizeStudioSchedulePolicies(rpcData);
        setSmartCache(STUDIO_POLICIES_CACHE_KEY, normalized, {
          scope: 'public',
          realtimeTables: ['business_settings'],
        });
        return normalized;
      }
    } catch {
      // Fallback abaixo via cache existente ou settings padrão
    }
  }

  const cachedFallback = getSmartCacheEntry<StudioSchedulePolicies>(
    STUDIO_POLICIES_CACHE_KEY,
  );
  if (cachedFallback?.data) {
    return cachedFallback.data;
  }

  return normalizeStudioSchedulePolicies({
    cancellation_deadline_hours: previewSettingsStore.cancellationLimitHours,
    delay_tolerance_minutes: previewSettingsStore.lateToleranceMinutes,
    slot_interval_minutes: previewSettingsStore.slotIntervalMinutes,
  });
}

/**
 * Avalia em tempo real no banco (`public.get_appointment_policy_evaluation`)
 * as políticas dinâmicas de cancelamento e reagendamento para um agendamento específico.
 */
export async function evaluateAppointmentPolicy(
  appointmentId: string,
  fallbackStub?: Pick<AppointmentRecord, 'scheduledDate' | 'startTime' | 'status'>,
): Promise<AppointmentPolicyEvaluation> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const target =
      previewAppointmentsStore.find((item) => item.id === appointmentId) ??
      fallbackStub;
    const policies = await fetchStudioSchedulePolicies();
    return evaluateLocalAppointmentPolicy({
      appointmentId,
      scheduledDate: target?.scheduledDate ?? getLocalIsoDate(),
      startTime: target?.startTime ?? '10:00',
      status: target?.status ?? 'confirmed',
      policies,
    });
  }

  if (client) {
    const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
      'get_appointment_policy_evaluation',
      { p_appointment_id: appointmentId },
      { requireSession: true, emitSessionExpiredOnFail: false },
    );
    if (rpcData && typeof rpcData === 'object') {
      const normalized = normalizeAppointmentPolicyEvaluation(
        rpcData,
        appointmentId,
      );
      setSmartCache(STUDIO_POLICIES_CACHE_KEY, normalized.studioPolicies, {
        scope: 'public',
        realtimeTables: ['business_settings'],
      });
      return normalized;
    }
  }

  const policies = await fetchStudioSchedulePolicies();
  return evaluateLocalAppointmentPolicy({
    appointmentId,
    scheduledDate: fallbackStub?.scheduledDate ?? getLocalIsoDate(),
    startTime: fallbackStub?.startTime ?? '10:00',
    status: fallbackStub?.status ?? 'confirmed',
    policies,
  });
}

/**
 * Cancelamento conectado 100% à RPC `public.client_cancel_appointment_with_policy`:
 * - Dentro do prazo configurado -> cancela diretamente (`mode: 'direct_within_deadline'`).
 * - Fora do prazo configurado -> NÃO cancela livremente; mantém agendamento e abre pendência
 *   persistente `late_cancellation_request` para decisão do Administrador (`mode: 'pending_admin_decision'`).
 */
export async function cancelClientAppointmentWithPolicy(
  appointmentId: string,
  reason?: string,
): Promise<CancelAppointmentPolicyResult> {
  const cleanId = appointmentId.trim();
  if (!cleanId) {
    throw new SchedulingApiError('Agendamento não identificado.', 'invalid_id', 400);
  }

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const target = previewAppointmentsStore.find((item) => item.id === cleanId);
    if (!target) {
      throw new SchedulingApiError('Reserva não encontrada.', 'not_found', 404);
    }

    const policies = await fetchStudioSchedulePolicies();
    const evaluation = evaluateLocalAppointmentPolicy({
      appointmentId: cleanId,
      scheduledDate: target.scheduledDate,
      startTime: target.startTime,
      status: target.status,
      policies,
    });

    if (evaluation.canClientCancelDirectly) {
      const cancelled: AppointmentRecord = {
        ...target,
        status: 'cancelled_in_time',
        cancellationReason: reason?.trim() || 'Cancelado pela cliente dentro do prazo',
      };
      previewAppointmentsStore = previewAppointmentsStore.map((item) =>
        item.id === cleanId ? cancelled : item,
      );
      invalidateSchedulingCaches();
      return {
        ok: true,
        code: 'cancelled_within_deadline',
        mode: 'direct_within_deadline',
        cancelled: true,
        appointmentId: cleanId,
        status: 'cancelled_in_time',
        pendencyId: null,
        cancellationDeadlineHours: evaluation.cancellationDeadlineHours,
        message: 'Agendamento cancelado dentro do prazo configurado pelo estúdio.',
        policyEvaluation: evaluation,
      };
    }

    const pendencyId = `preview-late-cancel-${Date.now()}`;
    previewAppointmentsStore = previewAppointmentsStore.map((item) =>
      item.id === cleanId
        ? {
            ...item,
            cancellationReason:
              reason?.trim() ||
              `Solicitação de cancelamento fora do prazo (${evaluation.cancellationDeadlineHours}h) aguardando decisão da administração.`,
          }
        : item,
    );
    invalidateSchedulingCaches();
    return {
      ok: true,
      code: 'late_cancellation_pending_admin',
      mode: 'pending_admin_decision',
      cancelled: false,
      appointmentId: cleanId,
      status: target.status,
      pendencyId,
      cancellationDeadlineHours: evaluation.cancellationDeadlineHours,
      message: `Solicitação de cancelamento fora do prazo (${evaluation.cancellationDeadlineHours}h) enviada para análise da administração.`,
      policyEvaluation: evaluation,
    };
  }

  const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
    'client_cancel_appointment_with_policy',
    {
      p_appointment_id: cleanId,
      p_reason: reason?.trim() || null,
    },
    { requireSession: true, emitSessionExpiredOnFail: false },
  );

  if (!rpcData || typeof rpcData !== 'object' || rpcData.ok === false) {
    throw new SchedulingApiError(
      typeof rpcData?.message === 'string'
        ? rpcData.message
        : 'Não foi possível processar o cancelamento deste agendamento.',
      typeof rpcData?.code === 'string' ? rpcData.code : 'cancel_failed',
      400,
    );
  }

  const rawMode = String(rpcData.mode ?? '');
  const mode: 'direct_within_deadline' | 'pending_admin_decision' =
    rawMode === 'direct_within_deadline' || rpcData.cancelled === true
      ? 'direct_within_deadline'
      : 'pending_admin_decision';

  const policyEvaluation =
    rpcData.policy_evaluation && typeof rpcData.policy_evaluation === 'object'
      ? normalizeAppointmentPolicyEvaluation(rpcData.policy_evaluation, cleanId)
      : null;

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);

  return {
    ok: true,
    code: typeof rpcData.code === 'string' ? rpcData.code : mode,
    mode,
    cancelled: Boolean(rpcData.cancelled ?? mode === 'direct_within_deadline'),
    appointmentId: String(rpcData.appointment_id ?? cleanId),
    status: (typeof rpcData.status === 'string'
      ? rpcData.status
      : mode === 'direct_within_deadline'
        ? 'cancelled_in_time'
        : 'confirmed') as AppointmentStatus,
    pendencyId:
      typeof rpcData.pendency_id === 'string' ? rpcData.pendency_id : null,
    cancellationDeadlineHours:
      typeof rpcData.cancellation_deadline_hours === 'number'
        ? rpcData.cancellation_deadline_hours
        : (policyEvaluation?.cancellationDeadlineHours ?? 24),
    message:
      typeof rpcData.message === 'string' && rpcData.message.trim()
        ? rpcData.message.trim()
        : mode === 'direct_within_deadline'
          ? 'Agendamento cancelado dentro do prazo configurado.'
          : 'Solicitação de cancelamento fora do prazo enviada para decisão da administração.',
    policyEvaluation,
  };
}

/**
 * Reagendamento estrito conectado à RPC `public.client_request_reschedule_strict`:
 * - Valida que data e horário são estritamente futuros e livres.
 * - Para perda de tempo (`missed_time_reschedule`) ou fora do prazo (`late_reschedule_request`),
 *   cria pendência persistente para aprovação da administração.
 * - Para dentro do prazo configurado, reagenda diretamente.
 */
export async function requestClientRescheduleStrict(input: {
  readonly appointmentId: string;
  readonly newDate: string;
  readonly newStartTime: string;
  readonly reason?: string;
  readonly clientNote?: string;
}): Promise<StrictClientRescheduleResult> {
  const appointmentId = input.appointmentId.trim();
  const newDate = input.newDate.trim();
  const newStartTime = normalizeTimeHHMM(input.newStartTime);

  if (!appointmentId || !newDate || !newStartTime) {
    throw new SchedulingApiError(
      'Selecione uma nova data e horário futuros para solicitar o reagendamento.',
      'invalid_params',
      400,
    );
  }

  const todayIso = getLocalIsoDate();
  if (newDate < todayIso) {
    throw new SchedulingApiError(
      'Escolha uma data futura para o reagendamento.',
      'past_date_forbidden',
      400,
    );
  }
  if (newDate === todayIso && timeToMinutes(newStartTime) <= getManausMinutesNow()) {
    throw new SchedulingApiError(
      'Escolha um horário futuro para o reagendamento.',
      'past_time_forbidden',
      400,
    );
  }

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const target = previewAppointmentsStore.find((item) => item.id === appointmentId);
    if (!target) {
      throw new SchedulingApiError('Reserva não encontrada.', 'not_found', 404);
    }

    const policies = await fetchStudioSchedulePolicies();
    const evaluation = evaluateLocalAppointmentPolicy({
      appointmentId,
      scheduledDate: target.scheduledDate,
      startTime: target.startTime,
      status: target.status,
      policies,
    });

    if (evaluation.canClientRescheduleDirectly) {
      const direct = await rescheduleClientAppointment({
        appointmentId,
        serviceId: target.serviceId,
        scheduledDate: newDate,
        startTime: newStartTime,
        notes: input.clientNote || target.notes,
      });
      return {
        ok: true,
        code: 'direct_rescheduled',
        mode: 'direct_rescheduled',
        appointmentId,
        newAppointmentId: direct.appointment.id,
        pendencyId: null,
        pendencyType: null,
        requestedDate: newDate,
        requestedStartTime: newStartTime,
        message: `Agendamento reagendado para ${newDate} às ${newStartTime}.`,
      };
    }

    const pendencyType = evaluation.hasMissedTime
      ? 'missed_time_reschedule'
      : 'late_reschedule_request';
    const pendencyId = `preview-resched-${Date.now()}`;
    previewAppointmentsStore = previewAppointmentsStore.map((item) =>
      item.id === appointmentId
        ? {
            ...item,
            attendanceStatus: 'reschedule_requested',
            notes: input.clientNote?.trim()
              ? `${item.notes ? `${item.notes} · ` : ''}Solicitação para ${newDate} às ${newStartTime}: ${input.clientNote.trim()}`
              : item.notes,
          }
        : item,
    );
    invalidateSchedulingCaches();
    return {
      ok: true,
      code: pendencyType,
      mode: 'pending_admin_approval',
      appointmentId,
      newAppointmentId: null,
      pendencyId,
      pendencyType,
      requestedDate: newDate,
      requestedStartTime: newStartTime,
      message: `Solicitação de reagendamento para ${newDate} às ${newStartTime} enviada para aprovação da administração.`,
    };
  }

  const rpcData = await safeSupabaseRpc<Record<string, unknown>>(
    'client_request_reschedule_strict',
    {
      p_appointment_id: appointmentId,
      p_new_date: newDate,
      p_new_start_time: newStartTime,
      p_new_reason: input.reason?.trim() || null,
      p_client_note: input.clientNote?.trim() || null,
    },
    { requireSession: true, emitSessionExpiredOnFail: false },
  );

  if (!rpcData || typeof rpcData !== 'object' || rpcData.ok === false) {
    throw new SchedulingApiError(
      typeof rpcData?.message === 'string'
        ? rpcData.message
        : 'Não foi possível enviar a solicitação de reagendamento.',
      typeof rpcData?.code === 'string' ? rpcData.code : 'reschedule_failed',
      400,
    );
  }

  const rawMode = String(rpcData.mode ?? '');
  const mode: 'direct_rescheduled' | 'pending_admin_approval' =
    rawMode === 'direct_rescheduled' ||
    rawMode === 'direct_within_deadline' ||
    Boolean(rpcData.new_appointment_id)
      ? 'direct_rescheduled'
      : 'pending_admin_approval';

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);

  return {
    ok: true,
    code: typeof rpcData.code === 'string' ? rpcData.code : mode,
    mode,
    appointmentId: String(rpcData.appointment_id ?? appointmentId),
    newAppointmentId:
      typeof rpcData.new_appointment_id === 'string'
        ? rpcData.new_appointment_id
        : null,
    pendencyId:
      typeof rpcData.pendency_id === 'string' ? rpcData.pendency_id : null,
    pendencyType:
      typeof rpcData.pendency_type === 'string' ? rpcData.pendency_type : null,
    requestedDate:
      typeof rpcData.requested_date === 'string'
        ? rpcData.requested_date
        : newDate,
    requestedStartTime:
      typeof rpcData.requested_start_time === 'string'
        ? rpcData.requested_start_time
        : newStartTime,
    message:
      typeof rpcData.message === 'string' && rpcData.message.trim()
        ? rpcData.message.trim()
        : mode === 'direct_rescheduled'
          ? 'Reagendamento confirmado com sucesso.'
          : 'Solicitação de reagendamento enviada para análise da administração.',
  };
}

/** Compatibilidade legada */
export async function cancelClientAppointment(
  appointmentId: string,
  cancellationReason?: string,
): Promise<AppointmentRecord> {
  const result = await cancelClientAppointmentWithCheck(
    appointmentId,
    cancellationReason,
  );
  if (result.outcome === 'missed_deadline') {
    throw new SchedulingApiError(result.message, 'deadline_expired', 400);
  }
  return result.appointment;
}

/**
 * Fluxo 3 — Reagendamento no Prazo
 */
export async function rescheduleClientAppointment(input: {
  readonly appointmentId: string;
  readonly serviceId?: string | null;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly notes?: string;
}): Promise<{
  readonly appointment: AppointmentRecord;
  readonly previousAppointment: AppointmentRecord;
}> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const current = previewAppointmentsStore.find((item) => item.id === input.appointmentId);
    if (!current) {
      throw new SchedulingApiError('Reserva não encontrada.', 'not_found', 404);
    }
    const endTime = addMinutesToTime(input.startTime, current.durationMinutes);
    const bookingCode = makePreviewCode(input.scheduledDate);
    const updatedPrevious: AppointmentRecord = {
      ...current,
      status: 'rescheduled',
      cancellationReason: `Reagendado para ${input.scheduledDate} às ${input.startTime}`,
    };
    const created: AppointmentRecord = {
      ...current,
      id: `preview-apt-${Date.now()}`,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      endTime,
      status: 'confirmed',
      notes: input.notes?.trim() ?? current.notes,
      cancellationReason: '',
      bookingCode,
      period: derivePeriodFromTime(input.startTime),
      bookingOrigin: 'rescheduled',
      rescheduledFromId: current.id,
      previousAppointmentDate: current.scheduledDate,
      previousStartTime: current.startTime,
      rescheduledAt: new Date().toISOString(),
      rescheduledByRole: 'client',
    };
    previewAppointmentsStore = [
      created,
      ...previewAppointmentsStore.map((item) =>
        item.id === current.id ? updatedPrevious : item,
      ),
    ];
    pushPreviewNotification(
      'appointment_rescheduled',
      'Reagendamento no prazo',
      `${created.serviceName} reagendado para ${created.scheduledDate} às ${created.startTime} (${bookingCode}).`,
    );
    return { appointment: created, previousAppointment: updatedPrevious };
  }

  const headers = await buildAuthHeaders(null, true);
  const response = await fetch('/api/client/appointments', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'reschedule',
      appointmentId: input.appointmentId,
      serviceId: input.serviceId ?? undefined,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      notes: input.notes ?? '',
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    previousAppointment?: RawAppointmentRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.appointment || !data.previousAppointment) {
    throw new SchedulingApiError(
      extractApiErrorMessage(data, 'Não foi possível concluir o reagendamento.'),
      data?.code ?? 'unknown',
      response.status,
    );
  }

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);
  return {
    appointment: mapAppointment(data.appointment),
    previousAppointment: mapAppointment(data.previousAppointment),
  };
}

/**
 * Fluxo 4 — Nova Reserva pela Fila após Perda de Prazo (`book_from_missed_deadline_queue`)
 */
export async function rebookMissedDeadlineQueue(input: {
  readonly previousAppointmentId: string;
  readonly serviceId?: string | null;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly notes?: string;
}): Promise<{
  readonly appointment: AppointmentRecord;
  readonly previousAppointment: AppointmentRecord;
}> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, null)) {
    const previous = previewAppointmentsStore.find(
      (item) => item.id === input.previousAppointmentId,
    );
    if (!previous) {
      throw new SchedulingApiError('Reserva anterior não encontrada.', 'not_found', 404);
    }
    const endTime = addMinutesToTime(input.startTime, previous.durationMinutes);
    const bookingCode = makePreviewCode(input.scheduledDate);
    const updatedPrevious: AppointmentRecord = {
      ...previous,
      status: 'rescheduled',
      cancellationReason:
        previous.cancellationReason || 'Reagendado pela fila após perda de prazo',
    };
    const created: AppointmentRecord = {
      ...previous,
      id: `preview-apt-${Date.now()}`,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      endTime,
      status: 'confirmed',
      notes: input.notes?.trim() ?? previous.notes,
      cancellationReason: '',
      bookingCode,
      period: derivePeriodFromTime(input.startTime),
      bookingOrigin: 'missed_deadline_queue',
      rescheduledFromId: previous.id,
    };
    previewAppointmentsStore = [
      created,
      ...previewAppointmentsStore.map((item) =>
        item.id === previous.id ? updatedPrevious : item,
      ),
    ];
    pushPreviewNotification(
      'appointment_rebooked_from_queue',
      'Nova reserva pela fila',
      `${created.serviceName} remarcado pela fila para ${created.scheduledDate} às ${created.startTime} (${bookingCode}).`,
    );
    return { appointment: created, previousAppointment: updatedPrevious };
  }

  const headers = await buildAuthHeaders(null, true);
  const response = await fetch('/api/client/appointments', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'rebook-queue',
      appointmentId: input.previousAppointmentId,
      serviceId: input.serviceId ?? undefined,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      notes: input.notes ?? '',
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    previousAppointment?: RawAppointmentRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.appointment || !data.previousAppointment) {
    throw new SchedulingApiError(
      extractApiErrorMessage(
        data,
        'Não foi possível concluir a nova marcação pela fila.',
      ),
      data?.code ?? 'unknown',
      response.status,
    );
  }

  invalidateSchedulingCaches();
  triggerBotWorker(null, 5);
  return {
    appointment: mapAppointment(data.appointment),
    previousAppointment: mapAppointment(data.previousAppointment),
  };
}

// --- API DO ADMINISTRADOR ---

interface RawActiveAppointmentFastRow {
  readonly id: string;
  readonly booking_code?: string | null;
  readonly status?: string | null;
  readonly attendance_status?: string | null;
  readonly attendance_confirmed_at?: string | null;
  readonly period?: ServicePeriod | null;
  readonly appointment_date?: string | null;
  readonly scheduled_date?: string | null;
  readonly start_time?: string | null;
  readonly end_time?: string | null;
  readonly duration_minutes?: number | null;
  readonly price?: number | string | null;
  readonly payment_status?: string | null;
  readonly client_type?: string | null;
  readonly client_id?: string | null;
  readonly pre_registered_client_id?: string | null;
  readonly client_name?: string | null;
  readonly client_phone?: string | null;
  readonly client_email?: string | null;
  readonly service_id?: string | null;
  readonly service_name?: string | null;
  readonly is_past_due?: boolean | null;
  readonly is_past_date?: boolean | null;
  readonly has_open_pendency?: boolean | null;
}

function mapActiveAppointmentFastRow(
  row: RawActiveAppointmentFastRow,
): AppointmentRecord {
  const scheduledDate = String(
    row.appointment_date ?? row.scheduled_date ?? '',
  ).slice(0, 10);
  const startTime =
    normalizeTimeHHMM(row.start_time ?? '') ??
    String(row.start_time ?? '09:00').slice(0, 5);
  const endTime =
    normalizeTimeHHMM(row.end_time ?? '') ??
    String(row.end_time ?? addMinutesToTime(startTime, Number(row.duration_minutes) || 60)).slice(0, 5);
  const status = (String(row.status ?? 'confirmed').trim().toLowerCase() ||
    'confirmed') as AppointmentStatus;

  return {
    id: row.id,
    clientId: row.client_id ?? null,
    preRegisteredClientId: row.pre_registered_client_id ?? null,
    isPreRegistered:
      row.client_type === 'pre_registered' ||
      Boolean(!row.client_id && row.pre_registered_client_id),
    clientName: row.client_name?.trim() || 'Cliente',
    clientPhone: row.client_phone ?? undefined,
    clientEmail: row.client_email ?? undefined,
    serviceId: row.service_id ?? null,
    serviceName: row.service_name?.trim() || 'Atendimento',
    price: Number(row.price) || 0,
    durationMinutes: Number(row.duration_minutes) || 60,
    scheduledDate,
    startTime,
    endTime,
    status,
    notes: '',
    cancellationReason: '',
    bookingCode: row.booking_code ?? undefined,
    period: row.period ?? derivePeriodFromTime(startTime),
    bookingOrigin:
      row.client_type === 'pre_registered'
        ? 'admin_for_preregistered'
        : 'standard',
    rescheduledFromId: null,
    paymentStatus: (row.payment_status as AppointmentRecord['paymentStatus']) ?? null,
    attendanceStatus:
      row.attendance_status === 'confirmed_by_client' ||
      row.attendance_status === 'reschedule_requested'
        ? row.attendance_status
        : 'pending',
    attendanceConfirmedAt: row.attendance_confirmed_at ?? null,
  };
}

/**
 * Carrega TODOS os agendamentos ativos (não finalizados e não excluídos) via RPC
 * `public.admin_list_active_appointments_fast()`, já ordenados cronologicamente
 * pela data e horário marcados — incluindo passados aguardando decisão.
 */
export async function fetchAdminActiveAppointmentsFast(
  sessionToken: string | null = null,
): Promise<AppointmentRecord[]> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const active = sortAppointmentsByScheduledDateTime(
      previewAppointmentsStore.filter((item) => isAppointmentActiveInSchedule(item)),
    );
    setSmartCache('active_appointments', active, {
      realtimeTables: ['appointments'],
    });
    return active;
  }

  if (!client) {
    return [];
  }

  try {
    const { data, error } = await client.rpc('admin_list_active_appointments_fast');
    if (error || !data || typeof data !== 'object') {
      return [];
    }
    const payload = data as { items?: RawActiveAppointmentFastRow[] };
    if (!Array.isArray(payload.items)) {
      return [];
    }
    const mapped = sortAppointmentsByScheduledDateTime(
      payload.items
        .map(mapActiveAppointmentFastRow)
        .filter((item) => isAppointmentActiveInSchedule(item)),
    );
    setSmartCache('active_appointments', mapped, {
      realtimeTables: ['appointments'],
    });
    return mapped;
  } catch {
    return [];
  }
}

export async function fetchAdminAppointments(
  sessionToken: string | null,
  options: { readonly forceRefresh?: boolean } = {},
): Promise<AdminAppointmentsPayload> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    syncLiveWhatsappConfig(previewSettingsStore);
    const renewalMap = new Map(
      previewRenewalRequestsStore.map((r) => [r.appointmentId, r]),
    );
    return {
      appointments: sortAppointmentsByScheduledDateTime(
        previewAppointmentsStore.map((item) => ({
          ...item,
          renewalRequest: renewalMap.get(item.id) ?? item.renewalRequest ?? null,
        })),
      ),
      clients: [...PREVIEW_CLIENTS],
      preRegisteredClients: [...previewPreRegisteredClientsStore],
      renewalRequests: [...previewRenewalRequestsStore],
      services: PREVIEW_SERVICES.map((svc) => ({
        id: svc.id,
        name: svc.name,
        price: svc.price,
        durationMinutes: svc.durationMinutes,
        bufferMinutes: svc.bufferMinutes,
      })),
      settings: { ...previewSettingsStore },
      blocks: filterActiveScheduleBlocks(previewBlocksStore, getStudioTodayYmd()),
    };
  }

  return fetchWithCache<AdminAppointmentsPayload>(
    CACHE_ADMIN_APPOINTMENTS,
    async () => {
      const headers = await buildAuthHeaders(sessionToken);
      const [response, fastActive] = await Promise.all([
        apiFetch('/api/admin/services?resource=appointments', {
          method: 'GET',
          credentials: 'same-origin',
          headers,
        }),
        client && !sessionToken
          ? fetchAdminActiveAppointmentsFast(sessionToken)
          : Promise.resolve<AppointmentRecord[]>([]),
      ]);

      const data = await readApiJsonSafe<{
        ok?: boolean;
        appointments?: RawAppointmentRow[];
        clients?: { id: string; full_name: string; email: string; phone: string; role: string }[];
        preRegisteredClients?: RawPreRegisteredClientRow[];
        renewalRequests?: RawRenewalRequestRow[];
        services?: { id: string; name: string; price: number | string; duration_minutes: number; buffer_minutes: number | null }[];
        settings?: RawSettingsRow | null;
        blocks?: RawBlockedTimeRow[];
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        throw new Error(
          extractApiErrorMessage(
            data,
            'Falha ao carregar agendamentos administrativos.',
          ),
        );
      }

      const mappedSettings = mapSettings(data.settings);
      writeCachedValue(CACHE_ADMIN_SETTINGS, mappedSettings);

      const apiAppointments = (data.appointments ?? []).map(mapAppointment);
      const mergedById = new Map<string, AppointmentRecord>();
      for (const item of apiAppointments) {
        mergedById.set(item.id, item);
      }
      // Garante que todo agendamento ativo (inclusive passados aguardando decisão)
      // retornado pela RPC autoritativa admin_list_active_appointments_fast esteja presente.
      for (const item of fastActive) {
        if (!mergedById.has(item.id)) {
          mergedById.set(item.id, item);
        }
      }

      return {
        appointments: sortAppointmentsByScheduledDateTime(
          Array.from(mergedById.values()),
        ),
        clients: (data.clients ?? [])
          .filter((c) => {
            const role = String(c.role ?? '').trim().toLowerCase();
            return role !== 'owner' && role !== 'admin';
          })
          .map((c) => ({
            id: c.id,
            fullName: c.full_name || 'Cliente',
            email: c.email || '',
            phone: c.phone || '',
            role: c.role || 'client',
          })),
        preRegisteredClients: (data.preRegisteredClients ?? []).map(
          mapPreRegisteredClient,
        ),
        renewalRequests: (data.renewalRequests ?? []).map(mapRenewalRequest),
        services: (data.services ?? []).map((s) => ({
          id: s.id,
          name: s.name,
          price: Number(s.price) || 0,
          durationMinutes: Number(s.duration_minutes) || 60,
          bufferMinutes: s.buffer_minutes ?? 15,
        })),
        settings: mappedSettings,
        blocks: filterActiveScheduleBlocks(
          (data.blocks ?? []).map(mapBlockedTime),
          getStudioTodayYmd(),
        ),
      };
    },
    { ttlMs: 15_000, forceRefresh: options.forceRefresh },
  );
}

/**
 * Lista pré-cadastros pendentes para uso na aba Clientes (CRM) e Agenda.
 * Usa a RPC rápida `admin_list_pre_registered_clients_fast({})` sem N+1 com fallback seguro via API.
 */
export async function fetchAdminPreRegisteredClients(
  sessionToken: string | null,
): Promise<PreRegisteredClientRecord[]> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const previewList = [...previewPreRegisteredClientsStore];
    setSmartCache('pre_registered_clients', previewList, {
      realtimeTables: ['pre_registered_clients'],
    });
    return previewList;
  }

  // Tenta RPC rápida direta quando há sessão Supabase Auth ativa
  if (client && !sessionToken) {
    try {
      const { data: rpcData, error: rpcError } = await client.rpc(
        'admin_list_pre_registered_clients_fast',
        {},
      );
      if (!rpcError && rpcData && typeof rpcData === 'object') {
        const payload = rpcData as { items?: RawPreRegisteredClientRow[] };
        if (Array.isArray(payload.items)) {
          const mapped = payload.items.map(mapPreRegisteredClient);
          setSmartCache('pre_registered_clients', mapped, {
            realtimeTables: ['pre_registered_clients'],
          });
          return mapped;
        }
      }
    } catch {
      // Fallback transparente para a API administrativa
    }
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await apiFetch('/api/admin/services?resource=clients', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    preRegisteredClients?: RawPreRegisteredClientRow[];
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Falha ao carregar pré-cadastros.'),
    );
  }

  const mapped = (data.preRegisteredClients ?? []).map(mapPreRegisteredClient);
  setSmartCache('pre_registered_clients', mapped, {
    realtimeTables: ['pre_registered_clients'],
  });
  return mapped;
}

export interface PreregistrationPhoneRestrictionInfo {
  readonly restricted?: boolean;
  readonly restriction_kind?: string;
  readonly can_override?: boolean;
  readonly client_id?: string | null;
  readonly client_name?: string | null;
  readonly block_type?: string | null;
  readonly blocked_until?: string | null;
  readonly remaining_days?: number | null;
  readonly reason?: string | null;
  readonly violated_clause?: string | null;
  readonly message?: string | null;
  readonly warning_prompt?: string | null;
  readonly situacao?: string | null;
  readonly [key: string]: unknown;
}

export class PreregistrationPhoneRestrictionError extends Error {
  readonly code: 'PHONE_BLOCKED' | 'PHONE_BANNED_REQUIRES_CONFIRMATION';
  readonly restriction: PreregistrationPhoneRestrictionInfo | null;

  constructor(
    code: 'PHONE_BLOCKED' | 'PHONE_BANNED_REQUIRES_CONFIRMATION',
    message: string,
    restriction: PreregistrationPhoneRestrictionInfo | null,
  ) {
    super(message);
    this.name = 'PreregistrationPhoneRestrictionError';
    this.code = code;
    this.restriction = restriction;
  }
}

/**
 * Pré-checagem administrativa do WhatsApp antes de criar o pré-cadastro:
 * bloqueado impede sempre; banido pede confirmação explícita. Em falha de
 * rede, libera para a criação segura no servidor decidir (trava autoritativa).
 */
export async function checkAdminPreregistrationPhoneRestriction(
  sessionToken: string | null,
  phone: string | null | undefined,
): Promise<PreregistrationPhoneRestrictionInfo> {
  const freeRestriction: PreregistrationPhoneRestrictionInfo = {
    restricted: false,
    restriction_kind: 'none',
    can_override: true,
  };
  const digits = stripDigits(phone ?? '');
  if (digits.length < 10) {
    return freeRestriction;
  }
  try {
    const headers = await buildAuthHeaders(sessionToken, true);
    const response = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'check-preregistration-phone-restriction',
        phone: digits,
      }),
    });
    const data = await readApiJsonSafe<{
      ok?: boolean;
      restriction?: PreregistrationPhoneRestrictionInfo;
    }>(response);
    if (response.ok && data?.ok && data.restriction) {
      return data.restriction;
    }
  } catch {
    // Falha temporária não bloqueia: a criação segura confere de novo no servidor.
  }
  return freeRestriction;
}

/**
 * Módulo 3: Pré-cadastro rápido pelo Admin (WhatsApp ou Instagram).
 * Telefone bloqueado nunca é criado; telefone banido só é criado com
 * `allowBannedPhoneOverride` após confirmação explícita do administrador.
 */
export async function createAdminPreRegisteredClient(
  sessionToken: string | null,
  input: {
    readonly firstName: string;
    readonly contactChannel: PreRegistrationContactChannel;
    readonly phone?: string | null;
    readonly allowBannedPhoneOverride?: boolean;
    readonly instagramHandle?: string | null;
    readonly notes?: string | null;
  },
): Promise<PreRegisteredClientRecord> {
  const firstName = input.firstName.trim();
  const contactChannel: PreRegistrationContactChannel =
    input.contactChannel === 'instagram' ? 'instagram' : 'whatsapp';
  const rawPhoneDigits =
    contactChannel === 'whatsapp' && input.phone
      ? stripDigits(input.phone)
      : '';
  const phoneDigitsOrNull =
    contactChannel === 'whatsapp' && rawPhoneDigits.length > 0
      ? rawPhoneDigits
      : null;
  const formattedPhone =
    contactChannel === 'whatsapp' && rawPhoneDigits.length > 0
      ? formatPhone(rawPhoneDigits)
      : null;

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const created: PreRegisteredClientRecord = {
      id: `preview-pre-${Date.now()}`,
      preClientCode: null,
      firstName,
      phone: formattedPhone,
      contactChannel,
      claimedUserId: null,
      claimedAt: null,
      createdAt: new Date().toISOString(),
    };
    previewPreRegisteredClientsStore = [
      created,
      ...previewPreRegisteredClientsStore,
    ];
    return created;
  }

  // Tenta a RPC segura direto via Supabase Auth JWT quando sessão autenticada existe.
  // Ela devolve o código legível PRE-XXXX e aplica a trava de moderação no servidor.
  if (client) {
    const { data: sessData } = await client.auth.getSession();
    if (sessData.session?.access_token) {
      try {
        const payload = await safeSupabaseRpc<Record<string, unknown>>(
          'admin_create_pre_registered_client_safe',
          normalizeSupabasePayload({
            p_full_name: firstName,
            p_channel: contactChannel,
            p_phone: phoneDigitsOrNull,
            p_instagram_handle:
              contactChannel === 'instagram'
                ? input.instagramHandle?.trim() || null
                : null,
            p_notes: input.notes?.trim() || null,
            p_allow_banned_phone_override:
              input.allowBannedPhoneOverride === true,
          }),
          { requireSession: true, emitSessionExpiredOnFail: false },
        );

        if (payload && typeof payload === 'object') {
          if (payload.created === false || payload.ok === false) {
            const restriction =
              payload.restriction &&
              typeof payload.restriction === 'object'
                ? (payload.restriction as PreregistrationPhoneRestrictionInfo)
                : null;
            const payloadMessage =
              typeof payload.message === 'string' && payload.message.trim()
                ? payload.message
                : null;
            if (payload.code === 'phone_blocked') {
              throw new PreregistrationPhoneRestrictionError(
                'PHONE_BLOCKED',
                payloadMessage ??
                  'O número de telefone informado está vinculado a uma conta bloqueada.',
                restriction,
              );
            }
            if (payload.code === 'phone_banned_requires_confirmation') {
              throw new PreregistrationPhoneRestrictionError(
                'PHONE_BANNED_REQUIRES_CONFIRMATION',
                payloadMessage ??
                  'O número de telefone informado está vinculado a uma conta banida.',
                restriction,
              );
            }
            if (
              payload.code === 'duplicate_phone' ||
              payload.code === 'phone_exists' ||
              payload.code === 'invalid_phone' ||
              payload.code === 'invalid_parameters'
            ) {
              throw new Error(
                payloadMessage ??
                  'Não foi possível salvar o pré-cadastro rápido.',
              );
            }
            // Outros códigos (ex.: forbidden sem sessão) seguem para a rota da API.
          }
          const createdRow =
            payload.pre_client &&
            typeof payload.pre_client === 'object'
              ? (payload.pre_client as Record<string, unknown>)
              : {};
          const id =
            (typeof payload.id === 'string' && payload.id) ||
            (typeof createdRow.id === 'string' && createdRow.id) ||
            (typeof payload.pre_client_id === 'string' && payload.pre_client_id) ||
            (typeof payload.pre_registered_client_id === 'string' &&
              payload.pre_registered_client_id) ||
            '';
          if (id) {
            invalidateSchedulingCaches();
            return {
              id,
              preClientCode:
                (typeof payload.pre_client_code === 'string' &&
                  payload.pre_client_code) ||
                (typeof createdRow.pre_client_code === 'string' &&
                  createdRow.pre_client_code) ||
                null,
              firstName:
                (typeof createdRow.first_name === 'string' &&
                  createdRow.first_name.trim()) ||
                (typeof payload.first_name === 'string' && payload.first_name.trim()
                  ? payload.first_name.trim()
                  : firstName),
              phone:
                contactChannel === 'whatsapp'
                  ? formattedPhone ??
                    (typeof createdRow.phone === 'string'
                      ? createdRow.phone
                      : typeof payload.phone === 'string'
                        ? payload.phone
                        : null)
                  : null,
              contactChannel:
                createdRow.contact_channel === 'instagram' ||
                payload.contact_channel === 'instagram'
                  ? 'instagram'
                  : contactChannel,
              claimedUserId: null,
              claimedAt: null,
              createdAt:
                typeof payload.created_at === 'string'
                  ? payload.created_at
                  : new Date().toISOString(),
            };
          }
        }
      } catch (err) {
        if (err instanceof PreregistrationPhoneRestrictionError) {
          throw err;
        }
        if (err instanceof SafeSupabaseCallError) {
          if (err.sessionExpired) throw err;
          if (
            err.code &&
            err.code !== '42883' &&
            err.code !== 'PGRST202' &&
            err.code !== '42501' &&
            err.code !== 'forbidden' &&
            err.code !== 'unauthorized'
          ) {
            throw err;
          }
        }
      }
    }
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      normalizeSupabasePayload({
        action: 'create-pre-registered-client',
        firstName,
        contactChannel,
        phone: phoneDigitsOrNull,
        allowBannedPhoneOverride: input.allowBannedPhoneOverride === true,
        instagramHandle: input.instagramHandle?.trim() || null,
        notes: input.notes?.trim() || null,
      }),
    ),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente para salvar.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    code?: string;
    restriction?: PreregistrationPhoneRestrictionInfo | null;
    preRegisteredClient?: RawPreRegisteredClientRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.preRegisteredClient) {
    if (data?.code === 'PHONE_BLOCKED') {
      throw new PreregistrationPhoneRestrictionError(
        'PHONE_BLOCKED',
        extractApiErrorMessage(
          data,
          'O número de telefone informado está vinculado a uma conta bloqueada.',
        ),
        data.restriction ?? null,
      );
    }
    if (data?.code === 'PHONE_BANNED_REQUIRES_CONFIRMATION') {
      throw new PreregistrationPhoneRestrictionError(
        'PHONE_BANNED_REQUIRES_CONFIRMATION',
        extractApiErrorMessage(
          data,
          'O número de telefone informado está vinculado a uma conta banida.',
        ),
        data.restriction ?? null,
      );
    }
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível salvar o pré-cadastro rápido.',
      ),
    );
  }

  invalidateSchedulingCaches();
  return mapPreRegisteredClient(data.preRegisteredClient);
}

/**
 * Módulo 1 (Admin): edita um pré-cadastro antes da ativação da conta.
 */
export async function updateAdminPreRegisteredClient(
  sessionToken: string | null,
    input: {
    readonly preRegisteredClientId: string;
    readonly firstName: string;
    readonly contactChannel: PreRegistrationContactChannel;
    readonly phone?: string | null;
  },
): Promise<PreRegisteredClientRecord> {
  const contactChannel: PreRegistrationContactChannel =
    input.contactChannel === 'instagram' ? 'instagram' : 'whatsapp';
  const phone =
    contactChannel === 'whatsapp' && input.phone
      ? formatPhone(input.phone)
      : null;

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    let updated: PreRegisteredClientRecord | null = null;
    previewPreRegisteredClientsStore = previewPreRegisteredClientsStore.map((item) => {
      if (item.id !== input.preRegisteredClientId) return item;

      updated = {
        ...item,
        firstName: input.firstName,
        phone,
        contactChannel,
      };
      return updated;
    });
    if (!updated) throw new Error('Pré-cadastro não encontrado.');
    return updated;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'update-pre-registered-client',
      preRegisteredClientId: input.preRegisteredClientId,
      firstName: input.firstName,
      contactChannel,
      phone,
    }),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    preRegisteredClient?: RawPreRegisteredClientRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.preRegisteredClient) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível editar o pré-cadastro.'),
    );
  }

  invalidateSchedulingCaches();
  return mapPreRegisteredClient(data.preRegisteredClient);
}

export interface AdminDeletePreRegisteredClientResult {
  /** Compatibilidade da UI; o conteúdo identificável fica no arquivo escrito. */
  readonly deleted: true;
  readonly cancelled: true;
  readonly physicalDelete: boolean;
  readonly preClientId: string;
  readonly cancelledFutureAppointmentsCount: number;
  readonly updatedCashOverview: CashOverviewPayload | null;
}

function isActiveFuturePreviewAppointment(item: AppointmentRecord): boolean {
  if (item.status !== 'confirmed' && item.status !== 'suspended') return false;
  const today = getLocalIsoDate(new Date());
  if (item.scheduledDate < today) return false;
  if (item.scheduledDate > today) return true;
  return timeToMinutes(item.startTime) > getManausMinutesNow();
}

/**
 * Conta exclusivamente os agendamentos ativos futuros (`confirmed` ou `suspended`)
 * de um cliente pré-cadastrado. Atendimentos concluídos, cancelados ou arquivados
 * nunca entram nessa contagem nem bloqueiam a exclusão.
 */
export async function countPreRegisteredClientActiveFutureAppointments(
  sessionToken: string | null,
  preRegisteredClientId: string,
): Promise<number> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    return previewAppointmentsStore.filter(
      (item) =>
        item.preRegisteredClientId === preRegisteredClientId &&
        isActiveFuturePreviewAppointment(item),
    ).length;
  }

  if (!client) return 0;
  try {
    const now = new Date();
    const todayIso = getLocalIsoDate(now);
    const nowMinutes = getManausMinutesNow(now);
    const { data, error } = await client
      .from('appointments')
      .select('id, status, scheduled_date, start_time')
      .eq('pre_registered_client_id', preRegisteredClientId)
      .in('status', ['confirmed', 'suspended'])
      .gte('scheduled_date', todayIso)
      .is('deleted_at', null)
      .is('archived_at', null);

    if (error || !Array.isArray(data)) return 0;
    return data.filter((row) => {
      const scheduledDate = row.scheduled_date ?? '';
      if (scheduledDate < todayIso) return false;
      if (scheduledDate > todayIso) return true;
      const startTime =
        normalizeTimeHHMM(row.start_time ?? '') ?? row.start_time?.slice(0, 5) ?? '';
      return timeToMinutes(startTime) > nowMinutes;
    }).length;
  } catch {
    return 0;
  }
}

/**
 * Exclusão administrativa atômica do pré-cadastro após snapshot escrito.
 * Histórico concluído e valores financeiros são preservados; bookings ativos
 * confirmed/suspended são removidos somente quando solicitado.
 */
export async function deleteAdminPreRegisteredClient(
  sessionToken: string | null,
  preRegisteredClientId: string,
  options: {
    readonly cancelFutureAppointments?: boolean;
    readonly reason?: string | null;
  } = {},
): Promise<AdminDeletePreRegisteredClientResult> {
  const reason =
    options.reason?.trim().slice(0, 300) ||
    'Pré-cadastro excluído pela administração';
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    let cancelledCount = 0;
    previewAppointmentsStore = previewAppointmentsStore.filter((item) => {
      if (
        item.preRegisteredClientId === preRegisteredClientId &&
        isActiveFuturePreviewAppointment(item)
      ) {
        cancelledCount += 1;
        return false;
      }
      return true;
    });
    previewPreRegisteredClientsStore = previewPreRegisteredClientsStore.filter(
      (item) => item.id !== preRegisteredClientId,
    );
    invalidateSmartCache(
      [
        'clients',
        'pre_registered_clients',
        'appointments',
        'agenda_grid',
        'cash',
        'dashboard',
        'pendencies',
        'archives',
      ],
      { backgroundRefresh: true },
    );
    invalidateSchedulingCaches();
    triggerFinancialRefresh();
    return {
      deleted: true,
      cancelled: true,
      physicalDelete: true,
      preClientId: preRegisteredClientId,
      cancelledFutureAppointmentsCount: cancelledCount,
      updatedCashOverview: null,
    };
  }

  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data: rpcData, error: rpcError } = await client.rpc(
    'admin_delete_pre_registered_client',
    {
      p_pre_client_id: preRegisteredClientId,
      p_reason: reason,
      p_cancel_future_appointments: true,
    },
  );

  if (rpcError) {
    console.error('[admin_delete_pre_registered_client] Erro RPC:', {
      code: rpcError.code,
      message: rpcError.message,
    });
    throw new Error(
      translateSupabaseError(
        rpcError,
        'Não foi possível excluir o cliente pré-cadastrado.',
      ),
    );
  }

  const payload =
    rpcData && typeof rpcData === 'object' && !Array.isArray(rpcData)
      ? (rpcData as Record<string, unknown>)
      : {};

  if (payload.deleted !== true) {
    console.error('[admin_delete_pre_registered_client] Retorno inesperado:', payload);
    const errMsg =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Não foi possível excluir o cliente pré-cadastrado.';
    throw new Error(errMsg);
  }

  invalidateSmartCache(
    [
      'clients',
      'pre_registered_clients',
      'appointments',
      'agenda_grid',
      'cash',
      'dashboard',
      'pendencies',
      'archives',
      'admin:crm',
      'finance:crm',
      'admin:agenda',
      'admin:cash',
      'admin:dashboard',
      'admin:pendencies',
    ],
    { backgroundRefresh: true },
  );
  invalidateSchedulingCaches();
  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(payload);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  void triggerBotWorker(sessionToken ?? null, 15);

  const rawRemovedCount = Number(
    payload.removed_active_appointments ??
      payload.cancelled_future_appointments_count ??
      0,
  );
  return {
    deleted: true,
    cancelled: true,
    physicalDelete: payload.physical_delete !== false,
    preClientId:
      typeof payload.pre_client_id === 'string'
        ? payload.pre_client_id
        : preRegisteredClientId,
    cancelledFutureAppointmentsCount:
      Number.isFinite(rawRemovedCount) && rawRemovedCount > 0
        ? Math.floor(rawRemovedCount)
        : 0,
    updatedCashOverview,
  };
}

/**
 * Módulo 3: Gera link único criptográfico `/concluir-cadastro?token=...` via servidor.
 */
export async function createAdminPreRegistrationToken(
  sessionToken: string | null,
  input: {
    readonly preRegisteredClientId: string;
    readonly appointmentId?: string | null;
  },
): Promise<{ readonly registrationLink: string; readonly expiresAt: string }> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    const targetPre = previewPreRegisteredClientsStore.find(
      (item) => item.id === input.preRegisteredClientId,
    );
    const previewToken =
      targetPre?.contactChannel === 'instagram'
        ? 'preview-instagram-token'
        : 'preview-valid-token';
    return {
      registrationLink: `${origin}/concluir-cadastro?token=${previewToken}`,
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
    };
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/pre-registration/create-token', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      preClientId: input.preRegisteredClientId,
      preRegisteredClientId: input.preRegisteredClientId,
      appointmentId: input.appointmentId ?? null,
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    success?: boolean;
    link?: string;
    url?: string;
    registrationLink?: string;
    registrationUrl?: string;
    message?: string;
    expiresAt?: string;
    error?: unknown;
  }>(response);

  const resolvedLink =
    data?.link ?? data?.registrationLink ?? data?.registrationUrl ?? data?.url ?? '';

  if (!response.ok || (!data?.ok && !data?.success) || !resolvedLink) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível gerar o link exclusivo de conclusão de cadastro.',
      ),
    );
  }

  return {
    registrationLink: resolvedLink,
    expiresAt: data.expiresAt ?? '',
  };
}

export interface AdminAppointmentReminderPayload {
  readonly appointmentId: string;
  readonly bookingCode: string | null;
  readonly status: string;
  readonly clientType: 'registered' | 'pre_registered';
  readonly clientId: string | null;
  readonly preClientId: string | null;
  readonly contactChannel: 'whatsapp' | 'instagram' | null;
  readonly clientName: string;
  readonly clientEmail: string | null;
  readonly clientPhone: string | null;
  readonly serviceName: string;
  readonly durationMinutes: number;
  readonly appointmentDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly price: number;
  readonly lateToleranceMinutes: number;
}

/**
 * Busca os dados consolidados de um agendamento via RPC oficial
 * `admin_get_appointment_reminder_payload` para envio imediato de lembrete
 * (Gmail e Push para cliente cadastrada; WhatsApp/Instagram com link único
 * para cliente pré-cadastrada).
 */
export async function fetchAdminAppointmentReminderPayload(
  sessionToken: string | null,
  appointment: AppointmentRecord,
): Promise<AdminAppointmentReminderPayload> {
  const fallback: AdminAppointmentReminderPayload = {
    appointmentId: appointment.id,
    bookingCode: appointment.bookingCode ?? null,
    status: appointment.status,
    clientType: appointment.isPreRegistered ? 'pre_registered' : 'registered',
    clientId: appointment.clientId ?? null,
    preClientId: appointment.preRegisteredClientId ?? null,
    contactChannel: appointment.clientContactChannel ?? null,
    clientName: appointment.clientName ?? 'Cliente',
    clientEmail: null,
    clientPhone: appointment.clientPhone ?? null,
    serviceName: appointment.serviceName,
    durationMinutes: appointment.durationMinutes,
    appointmentDate: appointment.scheduledDate,
    startTime: appointment.startTime,
    endTime: appointment.endTime,
    price: appointment.price,
    lateToleranceMinutes: previewSettingsStore.lateToleranceMinutes ?? 15,
  };

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken) || !client) {
    return fallback;
  }

  try {
    const { data, error } = await (client as unknown as {
      rpc: (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message?: string } | null }>;
    }).rpc('admin_get_appointment_reminder_payload', {
      p_appointment_id: appointment.id,
    });

    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      return fallback;
    }

    const row = data as Record<string, unknown>;
    if (row.ok === false) {
      return fallback;
    }

    return {
      appointmentId: String(row.appointment_id ?? appointment.id),
      bookingCode:
        typeof row.booking_code === 'string'
          ? row.booking_code
          : fallback.bookingCode,
      status: String(row.status ?? fallback.status),
      clientType:
        row.client_type === 'pre_registered' ? 'pre_registered' : 'registered',
      clientId:
        typeof row.client_id === 'string' ? row.client_id : fallback.clientId,
      preClientId:
        typeof row.pre_client_id === 'string'
          ? row.pre_client_id
          : fallback.preClientId,
      contactChannel:
        row.contact_channel === 'instagram'
          ? 'instagram'
          : row.contact_channel === 'whatsapp'
            ? 'whatsapp'
            : fallback.contactChannel,
      clientName:
        typeof row.client_name === 'string' && row.client_name.trim()
          ? row.client_name.trim()
          : fallback.clientName,
      clientEmail:
        typeof row.client_email === 'string' && row.client_email.trim()
          ? row.client_email.trim()
          : null,
      clientPhone:
        typeof row.client_phone === 'string' && row.client_phone.trim()
          ? row.client_phone.trim()
          : fallback.clientPhone,
      serviceName:
        typeof row.service_name === 'string' && row.service_name.trim()
          ? row.service_name.trim()
          : fallback.serviceName,
      durationMinutes: Number(
        row.duration_minutes ?? fallback.durationMinutes,
      ),
      appointmentDate: String(
        row.appointment_date ?? fallback.appointmentDate,
      ),
      startTime: String(row.start_time ?? fallback.startTime).slice(0, 5),
      endTime: String(row.end_time ?? fallback.endTime).slice(0, 5),
      price: Number(row.price ?? fallback.price),
      lateToleranceMinutes: Number(
        row.late_tolerance_minutes ?? fallback.lateToleranceMinutes,
      ),
    };
  } catch {
    return fallback;
  }
}

/**
 * Módulo 2 (Admin): Decide solicitação de renovação de agendamento suspenso.
 */
export async function decideAdminRenewalRequest(
  sessionToken: string | null,
  input: {
    readonly renewalRequestId: string;
    readonly decision: RenewalDecisionType;
    readonly newDate?: string;
    readonly newStartTime?: string;
    readonly adminNote?: string;
  },
): Promise<{ readonly ok: true; readonly newBookingCode?: string }> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const targetReq = previewRenewalRequestsStore.find(
      (r) => r.id === input.renewalRequestId,
    );
    if (!targetReq) {
      throw new Error('Solicitação de renovação não encontrada.');
    }

    let newBookingCode: string | undefined;
    if (input.decision === 'reschedule_late' && input.newDate && input.newStartTime) {
      const origApt = previewAppointmentsStore.find(
        (a) => a.id === targetReq.appointmentId,
      );
      newBookingCode = makePreviewCode(input.newDate);
      if (origApt) {
        const rescheduled: AppointmentRecord = {
          ...origApt,
          id: `preview-apt-${Date.now()}`,
          scheduledDate: input.newDate,
          startTime: input.newStartTime,
          endTime: addMinutesToTime(input.newStartTime, origApt.durationMinutes),
          status: 'confirmed',
          bookingCode: newBookingCode,
          period: derivePeriodFromTime(input.newStartTime),
          bookingOrigin: 'rescheduled',
          rescheduledFromId: origApt.id,
          suspendedAt: null,
        };
        previewAppointmentsStore = [
          rescheduled,
          ...previewAppointmentsStore.map((a) =>
            a.id === origApt.id
              ? { ...a, status: 'rescheduled' as AppointmentStatus }
              : a,
          ),
        ];
      }
    }

    previewRenewalRequestsStore = previewRenewalRequestsStore.map((r) =>
      r.id === input.renewalRequestId
        ? {
            ...r,
            status:
              input.decision === 'reschedule_late'
                ? 'reschedule_late'
                : 'require_new_booking',
            adminNote: input.adminNote?.trim() ?? '',
            decidedAt: new Date().toISOString(),
          }
        : r,
    );

    return { ok: true, newBookingCode };
  }

  if (client) {
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData.session?.access_token) {
      const rpcDecision =
        input.decision === 'reschedule_late'
          ? 'approve_reschedule'
          : 'require_new_booking';
      const newPeriod = input.newStartTime
        ? derivePeriodFromTime(input.newStartTime)
        : null;
      const rpcRes = await (
        client.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('admin_decide_renewal_request', {
        p_renewal_request_id: input.renewalRequestId,
        p_decision: rpcDecision,
        p_new_date: input.newDate ?? null,
        p_new_start_time: input.newStartTime ?? null,
        p_new_period: newPeriod,
        p_admin_note: input.adminNote?.trim() || null,
      });

      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        const payload = rpcRes.data as Record<string, unknown>;
        if (payload.ok === false) {
          throw new Error(
            typeof payload.message === 'string'
              ? payload.message
              : 'Não foi possível registrar a decisão de renovação.',
          );
        }
        invalidateSchedulingCaches();
        triggerBotWorker(sessionToken, 15);
        return {
          ok: true,
          newBookingCode:
            typeof payload.booking_code === 'string'
              ? payload.booking_code
              : typeof payload.new_booking_code === 'string'
                ? payload.new_booking_code
                : undefined,
        };
      }
    }
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'decide-renewal',
      renewalRequestId: input.renewalRequestId,
      decision: input.decision,
      newDate: input.newDate ?? null,
      newStartTime: input.newStartTime ?? null,
      adminNote: input.adminNote?.trim() ?? null,
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    result?: { booking_code?: string };
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível registrar a decisão de renovação.',
      ),
    );
  }

  invalidateSchedulingCaches();
  triggerBotWorker(sessionToken, 15);
  return { ok: true, newBookingCode: data.result?.booking_code };
}

export async function createAdminAppointment(
  sessionToken: string | null,
  payload: {
    readonly clientId?: string | null;
    readonly preRegisteredClientId?: string | null;
    readonly serviceId: string | null;
    readonly serviceName: string;
    readonly price: number;
    readonly durationMinutes: number;
    readonly scheduledDate: string;
    readonly startTime: string;
    readonly endTime?: string;
    readonly status: AppointmentStatus;
    readonly notes: string;
  },
): Promise<AppointmentRecord> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const cli = payload.clientId
      ? PREVIEW_CLIENTS.find((c) => c.id === payload.clientId)
      : undefined;
    const preCli = payload.preRegisteredClientId
      ? previewPreRegisteredClientsStore.find(
          (p) => p.id === payload.preRegisteredClientId,
        )
      : undefined;

    const created: AppointmentRecord = {
      id: `preview-apt-${Date.now()}`,
      clientId: payload.clientId ?? null,
      preRegisteredClientId: payload.preRegisteredClientId ?? null,
      isPreRegistered: Boolean(!payload.clientId && payload.preRegisteredClientId),
      clientName: cli?.fullName ?? preCli?.firstName ?? 'Cliente',
      clientPhone: cli?.phone ?? preCli?.phone ?? '',
      clientEmail: cli?.email ?? '',
      serviceId: payload.serviceId,
      serviceName: payload.serviceName,
      price: payload.price,
      durationMinutes: payload.durationMinutes,
      scheduledDate: payload.scheduledDate,
      startTime: payload.startTime,
      endTime: payload.endTime ?? addMinutesToTime(payload.startTime, payload.durationMinutes),
      status: payload.status,
      notes: payload.notes,
      cancellationReason: '',
      bookingCode: makePreviewCode(payload.scheduledDate),
      period: derivePeriodFromTime(payload.startTime),
      bookingOrigin: 'admin_manual_booking',
      rescheduledFromId: null,
    };
    previewAppointmentsStore = [created, ...previewAppointmentsStore];
    invalidateSchedulingCaches();
    return created;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-appointment',
      ...payload,
    }),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    appointment?: RawAppointmentRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.appointment) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível criar o agendamento.'),
    );
  }

  invalidateSchedulingCaches();
  if (payload.clientId) {
    void triggerBotWorker(sessionToken, 15);
  }
  return mapAppointment(data.appointment);
}

export async function updateAdminAppointment(
  sessionToken: string | null,
  appointmentId: string,
  patch: Partial<{
    readonly serviceId: string | null;
    readonly serviceName: string;
    readonly price: number;
    readonly durationMinutes: number;
    readonly scheduledDate: string;
    readonly startTime: string;
    readonly endTime: string;
    readonly status: AppointmentStatus;
    readonly notes: string;
    readonly cancellationReason: string;
  }>,
): Promise<AppointmentRecord> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    let updated: AppointmentRecord | null = null;
    previewAppointmentsStore = previewAppointmentsStore.map((item) => {
      if (item.id !== appointmentId) return item;
      const nextStart = patch.startTime ?? item.startTime;
      const nextDuration = patch.durationMinutes ?? item.durationMinutes;
      const nextEnd =
        patch.endTime ??
        (patch.startTime || patch.durationMinutes
          ? addMinutesToTime(nextStart, nextDuration)
          : item.endTime);
      updated = {
        ...item,
        ...patch,
        startTime: nextStart,
        durationMinutes: nextDuration,
        endTime: nextEnd,
        period: derivePeriodFromTime(nextStart),
      };
      return updated;
    });
    if (!updated) throw new Error('Agendamento não encontrado.');
    const completedRecord: AppointmentRecord = updated;
    if (patch.status === 'completed') {
      recordPreviewCompletedAppointmentArchive({
        appointmentId: completedRecord.id,
        clientName: completedRecord.clientName ?? 'Cliente',
        serviceName: completedRecord.serviceName,
        scheduledDate: completedRecord.scheduledDate,
        startTime: completedRecord.startTime,
        bookingCode: completedRecord.bookingCode ?? null,
        amountPaid: completedRecord.price,
        notes: completedRecord.notes,
      });
    }
    invalidateSchedulingCaches();
    return completedRecord;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'update-appointment',
      id: appointmentId,
      ...patch,
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    appointment?: RawAppointmentRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.appointment) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível atualizar o agendamento.'),
    );
  }

  invalidateSchedulingCaches();
  return mapAppointment(data.appointment);
}

/**
 * Em modo preview local, marca o agendamento como concluído quando o pagamento
 * é registrado, removendo-o da agenda ativa e atualizando os caches.
 */
export function markPreviewAppointmentCompleted(
  appointmentId: string,
): AppointmentRecord | null {
  let matched: AppointmentRecord | null = null;
  previewAppointmentsStore = previewAppointmentsStore.map((item) => {
    if (item.id !== appointmentId) return item;
    matched = { ...item, status: 'completed' };
    return matched;
  });
  invalidateSchedulingCaches();
  return matched;
}

export function applyPreviewStrictCompletion(input: {
  readonly appointmentId: string;
  readonly paymentMethod: 'pix' | 'cash' | 'card' | 'deferred' | 'mixed';
  readonly actualCompletionDate: string;
  readonly completedEarly: boolean;
  readonly earlyCompletionNote: string | null;
  readonly paymentStatus: string;
  readonly paymentDueDate: string | null;
  readonly paymentPendingAmount: number;
}): AppointmentRecord | null {
  let matched: AppointmentRecord | null = null;
  const nowIso = new Date().toISOString();
  previewAppointmentsStore = previewAppointmentsStore.map((item) => {
    if (item.id !== input.appointmentId) return item;
    matched = {
      ...item,
      status: 'completed',
      actualCompletionDate: input.actualCompletionDate,
      completedEarly: input.completedEarly,
      earlyCompletionNote: input.earlyCompletionNote,
      completionPaymentMethod: input.paymentMethod,
      completedAt: nowIso,
      paymentStatus: input.paymentStatus,
      paymentDueDate: input.paymentDueDate,
      paymentPendingAmount: input.paymentPendingAmount,
    };
    return matched;
  });
  invalidateSchedulingCaches();
  return matched;
}

export function revertPreviewStrictCompletion(
  appointmentId: string,
): AppointmentRecord | null {
  let matched: AppointmentRecord | null = null;
  previewAppointmentsStore = previewAppointmentsStore.map((item) => {
    if (item.id !== appointmentId) return item;
    matched = {
      ...item,
      status: 'confirmed',
      actualCompletionDate: null,
      completedEarly: false,
      earlyCompletionNote: null,
      completionPaymentMethod: null,
      completedAt: null,
      paymentStatus: 'unpaid',
      paymentDueDate: null,
      paymentPendingAmount: 0,
    };
    return matched;
  });
  invalidateSchedulingCaches();
  return matched;
}

/**
 * Retorna um snapshot atualizado dos agendamentos em modo preview local para
 * manter Caixa (Receita Prevista) sincronizado com Gestão de Agenda.
 */
export function getPreviewAppointmentsSnapshot(): AppointmentRecord[] {
  return [...previewAppointmentsStore];
}

/**
 * Remove um agendamento do store de preview local após exclusão lógica.
 */
export function removePreviewAppointment(appointmentId: string): void {
  previewAppointmentsStore = previewAppointmentsStore.filter(
    (item) => item.id !== appointmentId,
  );
  invalidateSchedulingCaches();
}

export async function deleteAdminAppointment(
  sessionToken: string | null,
  appointmentId: string,
  reason?: string | null,
): Promise<void> {
  await deleteAdminAppointmentStrict(sessionToken, appointmentId, reason);
}

export interface AdminDeleteAppointmentStrictResult {
  readonly deleted: true;
  readonly appointmentId: string;
  readonly removedForecastAmount: number;
  readonly updatedCashOverview: CashOverviewPayload | null;
}

/**
 * Exclusão definitiva atômica de agendamento (cliente cadastrado ou pré-cadastrado):
 * chama exclusivamente a RPC `admin_delete_appointment(p_appointment_id, p_reason)`,
 * arquivando snapshot completo em `system_archives`, limpando dependências/caixa,
 * disparando o robô de lista de espera em background e retornando `updated_cash_overview`.
 */
export async function deleteAdminAppointmentStrict(
  sessionToken: string | null,
  appointmentId: string,
  reason?: string | null,
): Promise<AdminDeleteAppointmentStrictResult> {
  const trimmedReason =
    typeof reason === 'string' && reason.trim().length > 0
      ? reason.trim().slice(0, 300)
      : 'Excluído pela administração em Gestão de Agendamentos';

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const target = previewAppointmentsStore.find(
      (item) => item.id === appointmentId,
    );
    if (!target) {
      throw new Error('Agendamento não encontrado.');
    }
    const removedAmount = Number.isFinite(Number(target.price))
      ? Number(target.price)
      : 0;
    previewAppointmentsStore = previewAppointmentsStore.filter(
      (item) => item.id !== appointmentId,
    );
    invalidateSchedulingCaches();
    triggerFinancialRefresh();
    return {
      deleted: true,
      appointmentId,
      removedForecastAmount: removedAmount,
      updatedCashOverview: null,
    };
  }

  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await client.rpc('admin_delete_appointment', {
    p_appointment_id: appointmentId,
    p_reason: trimmedReason,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível excluir o agendamento.',
      ),
    );
  }

  const raw =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  if (!raw || raw.deleted !== true) {
    throw new Error(
      'Não foi possível confirmar a exclusão do agendamento. Tente novamente.',
    );
  }

  const updatedCashOverview = raw.updated_cash_overview
    ? normalizeCashOverview(raw.updated_cash_overview)
    : null;

  invalidateSchedulingCaches();
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  // Dispara worker em background (non-blocking) para eventual aviso de lista de espera
  triggerBotWorker(sessionToken ?? null, 15);

  return {
    deleted: true,
    appointmentId:
      typeof raw.appointment_id === 'string' && raw.appointment_id.trim()
        ? raw.appointment_id.trim()
        : appointmentId,
    removedForecastAmount: Number.isFinite(Number(raw.removed_forecast_amount))
      ? Number(raw.removed_forecast_amount)
      : 0,
    updatedCashOverview,
  };
}

export interface AdminHistoryDeletionResult {
  readonly deleted: boolean;
  readonly appointmentId: string;
  readonly removedFinancialEntry: boolean;
  readonly updatedCashOverview: CashOverviewPayload | null;
}

/**
 * Carrega o histórico rápido de uma cliente no painel admin via
 * `public.admin_list_client_history_fast(p_client_id, p_limit)`.
 */
export async function fetchAdminClientHistoryFastRpc(
  clientId: string,
  limit = 50,
): Promise<FastHistoryItemRecord[] | null> {
  const client = await resolveActiveSupabase();
  if (!client) {
    return null;
  }

  try {
    const { data, error } = await client.rpc('admin_list_client_history_fast', {
      p_client_id: clientId,
      p_limit: limit,
    });
    if (error || !data) {
      return null;
    }

    const rawItems = Array.isArray(data)
      ? data
      : typeof data === 'object' &&
          Array.isArray((data as Record<string, unknown>).items)
        ? ((data as Record<string, unknown>).items as unknown[])
        : typeof data === 'object' &&
            Array.isArray((data as Record<string, unknown>).history)
          ? ((data as Record<string, unknown>).history as unknown[])
          : null;

    if (!rawItems) return null;

    return rawItems
      .filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object' && !Array.isArray(item)),
      )
      .map(normalizeFastHistoryItem)
      .filter((item) => Boolean(item.id));
  } catch {
    return null;
  }
}

/**
 * Exclui um atendimento do histórico da cliente pelo painel admin.
 * Chama `public.admin_delete_client_history_item(p_appointment_id, p_remove_financial_entry, p_reason)`.
 * Atualiza o Caixa se `updated_cash_overview` for retornado e invalida todos os caches relacionados.
 */
export async function deleteAdminClientHistoryItemRpc(
  appointmentId: string,
  options: {
    readonly reason?: string;
    readonly removeFinancialEntry?: boolean;
    readonly sessionToken?: string | null;
  } = {},
): Promise<AdminHistoryDeletionResult> {
  const removeFinancial = options.removeFinancialEntry ?? true;
  const trimmedReason =
    typeof options.reason === 'string' && options.reason.trim().length > 0
      ? options.reason.trim().slice(0, 300)
      : 'Exclusão de histórico na Ficha da Cliente pelo administrador';

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, options.sessionToken ?? null)) {
    previewAppointmentsStore = previewAppointmentsStore.filter(
      (item) => item.id !== appointmentId,
    );
    invalidateSchedulingCaches();
    invalidateSmartCache([...ADMIN_HISTORY_DELETE_INVALIDATION_KEYS], {
      backgroundRefresh: true,
    });
    triggerFinancialRefresh();
    return {
      deleted: true,
      appointmentId,
      removedFinancialEntry: removeFinancial,
      updatedCashOverview: null,
    };
  }

  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data, error } = await client.rpc('admin_delete_client_history_item', {
    p_appointment_id: appointmentId,
    p_remove_financial_entry: removeFinancial,
    p_reason: trimmedReason,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível excluir o item do histórico.',
      ),
    );
  }

  const raw =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  if (raw && (raw.ok === false || raw.deleted === false)) {
    throw new Error(
      typeof raw.message === 'string' && raw.message.trim()
        ? raw.message
        : 'Não foi possível excluir o item do histórico.',
    );
  }

  const updatedCashOverview = raw?.updated_cash_overview
    ? normalizeCashOverview(raw.updated_cash_overview)
    : null;

  invalidateSchedulingCaches();
  invalidateSmartCache([...ADMIN_HISTORY_DELETE_INVALIDATION_KEYS], {
    backgroundRefresh: true,
  });
  triggerFinancialRefresh(updatedCashOverview ?? undefined);

  return {
    deleted: true,
    appointmentId,
    removedFinancialEntry: Boolean(
      raw?.removed_financial_entry ?? removeFinancial,
    ),
    updatedCashOverview,
  };
}

export interface AdminRescheduleResult {
  readonly oldAppointmentId: string;
  readonly oldDate: string;
  readonly oldStartTime: string;
  readonly oldBookingCode: string;
  readonly newAppointmentId: string;
  readonly newBookingCode: string;
  readonly newDate: string;
  readonly newStartTime: string;
  readonly newEndTime: string;
  readonly newPeriod: ServicePeriod;
  readonly serviceName: string;
  readonly price: number;
  readonly clientType: 'registered' | 'preregistered';
  readonly contactChannel: PreRegistrationContactChannel;
  readonly clientId: string | null;
  readonly preClientId: string | null;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly lateToleranceMinutes: number;
  readonly studioWhatsapp: string;
  readonly requiresNewPreregistrationToken: boolean;
  readonly registrationLink: string | null;
}

function normalizeRescheduleRpcPayload(
  raw: Record<string, unknown>,
  fallback: {
    readonly oldAppointment: AppointmentRecord;
    readonly newDate: string;
    readonly newStartTime: string;
    readonly newPeriod: ServicePeriod;
  },
): Omit<AdminRescheduleResult, 'registrationLink'> {
  const newStart =
    normalizeTimeHHMM(String(raw.new_start_time ?? fallback.newStartTime)) ??
    fallback.newStartTime;
  const newEnd =
    normalizeTimeHHMM(String(raw.new_end_time ?? '')) ??
    addMinutesToTime(newStart, fallback.oldAppointment.durationMinutes);
  const oldStart =
    normalizeTimeHHMM(
      String(raw.old_start_time ?? fallback.oldAppointment.startTime),
    ) ?? fallback.oldAppointment.startTime;
  const clientType =
    raw.client_type === 'preregistered' ||
    (!raw.client_id && Boolean(raw.pre_client_id)) ||
    fallback.oldAppointment.isPreRegistered
      ? 'preregistered'
      : 'registered';
  const contactChannel: PreRegistrationContactChannel =
    raw.contact_channel === 'instagram'
      ? 'instagram'
      : raw.contact_channel === 'whatsapp'
        ? 'whatsapp'
        : fallback.oldAppointment.clientContactChannel ??
          (fallback.oldAppointment.clientPhone ? 'whatsapp' : 'instagram');

  return {
    oldAppointmentId: String(raw.old_appointment_id ?? fallback.oldAppointment.id),
    oldDate: String(raw.old_date ?? fallback.oldAppointment.scheduledDate),
    oldStartTime: oldStart,
    oldBookingCode: String(
      raw.old_booking_code ?? fallback.oldAppointment.bookingCode ?? '',
    ),
    newAppointmentId: String(raw.new_appointment_id ?? ''),
    newBookingCode: String(raw.new_booking_code ?? ''),
    newDate: String(raw.new_date ?? fallback.newDate),
    newStartTime: newStart,
    newEndTime: newEnd,
    newPeriod:
      raw.new_period === 'morning' ||
      raw.new_period === 'afternoon' ||
      raw.new_period === 'night'
        ? raw.new_period
        : fallback.newPeriod,
    serviceName: String(raw.service_name ?? fallback.oldAppointment.serviceName),
    price: Number(raw.price ?? fallback.oldAppointment.price) || 0,
    clientType,
    contactChannel,
    clientId:
      typeof raw.client_id === 'string' && raw.client_id.length > 0
        ? raw.client_id
        : fallback.oldAppointment.clientId,
    preClientId:
      typeof raw.pre_client_id === 'string' && raw.pre_client_id.length > 0
        ? raw.pre_client_id
        : fallback.oldAppointment.preRegisteredClientId ?? null,
    clientName: String(
      raw.client_name ?? fallback.oldAppointment.clientName ?? 'Cliente',
    ),
    clientPhone: String(
      raw.client_phone ?? fallback.oldAppointment.clientPhone ?? '',
    ),
    lateToleranceMinutes:
      Number(raw.late_tolerance_minutes ?? previewSettingsStore.lateToleranceMinutes) || 15,
    studioWhatsapp: String(
      raw.studio_whatsapp ?? previewSettingsStore.phoneWhatsapp ?? '',
    ),
    requiresNewPreregistrationToken: Boolean(
      raw.requires_new_preregistration_token ?? clientType === 'preregistered',
    ),
  };
}

/**
 * Módulo 1 — Reagendamento pelo Admin (`admin_reschedule_appointment`).
 * Se for cliente pré-cadastrado, revoga o token antigo (no banco) e gera
 * imediatamente um novo link único via `POST /api/pre-registration/create-token`.
 * Se for cliente cadastrado, dispara Web Push via `POST /api/push/dispatch`.
 */
export async function adminRescheduleAppointment(
  sessionToken: string | null,
  input: {
    readonly appointment: AppointmentRecord;
    readonly newDate: string;
    readonly newStartTime: string;
    readonly newPeriod?: ServicePeriod;
    readonly reason?: string;
  },
): Promise<AdminRescheduleResult> {
  const newPeriod = input.newPeriod ?? derivePeriodFromTime(input.newStartTime);
  const client = await resolveActiveSupabase();

  // Preview mode (sem Supabase conectado)
  if (isLocalPreviewOnly(client, sessionToken)) {
    const target =
      previewAppointmentsStore.find((item) => item.id === input.appointment.id) ??
      input.appointment;
    const endTime = addMinutesToTime(input.newStartTime, target.durationMinutes);
    const reqStart = timeToMinutes(input.newStartTime);
    const reqEnd = timeToMinutes(endTime);

    const conflict = previewAppointmentsStore.some((item) => {
      if (
        item.id === target.id ||
        item.scheduledDate !== input.newDate ||
        !['pending', 'confirmed', 'in_progress'].includes(item.status)
      ) {
        return false;
      }
      return rangesOverlap(
        reqStart,
        reqEnd,
        timeToMinutes(item.startTime),
        timeToMinutes(item.endTime),
      );
    });
    if (conflict) {
      throw new SchedulingApiError(
        'Este horário já está ocupado na agenda. Escolha outro horário livre.',
        'slot_taken',
        409,
      );
    }

    const newCode = makePreviewCode(input.newDate);
    const newId = `preview-apt-${Date.now()}`;
    const isPreReg = Boolean(!target.clientId && target.preRegisteredClientId);
    const created: AppointmentRecord = {
      ...target,
      id: newId,
      scheduledDate: input.newDate,
      startTime: input.newStartTime,
      endTime,
      status: 'confirmed',
      bookingCode: newCode,
      period: newPeriod,
      bookingOrigin: isPreReg ? 'admin_rescheduled_preregistered' : 'rescheduled',
      rescheduledFromId: target.id,
      previousAppointmentDate: target.scheduledDate,
      previousStartTime: target.startTime,
      rescheduledAt: new Date().toISOString(),
      rescheduledByRole: 'admin',
      suspendedAt: null,
      cancellationReason: '',
    };

    previewAppointmentsStore = [
      created,
      ...previewAppointmentsStore.map((item) =>
        item.id === target.id
          ? {
              ...item,
              status: 'rescheduled' as AppointmentStatus,
              slotReleased: true,
              cancellationReason:
                input.reason?.trim() ||
                `Reagendado para ${input.newDate} às ${input.newStartTime}`,
            }
          : item,
      ),
    ];

    pushPreviewNotification(
      'appointment_rescheduled',
      'Agendamento reagendado pelo estúdio',
      `${target.clientName ?? 'Cliente'} · ${target.serviceName} alterado para ${input.newDate} às ${input.newStartTime} (${newCode}).`,
    );
    invalidateSchedulingCaches();

    let registrationLink: string | null = null;
    if (isPreReg && target.preRegisteredClientId) {
      const tokenRes = await createAdminPreRegistrationToken(sessionToken, {
        preRegisteredClientId: target.preRegisteredClientId,
        appointmentId: newId,
      });
      registrationLink = tokenRes.registrationLink;
    }

    const channel: PreRegistrationContactChannel =
      target.clientContactChannel ??
      (target.clientPhone ? 'whatsapp' : 'instagram');

    return {
      oldAppointmentId: target.id,
      oldDate: target.scheduledDate,
      oldStartTime: target.startTime,
      oldBookingCode: target.bookingCode ?? '',
      newAppointmentId: newId,
      newBookingCode: newCode,
      newDate: input.newDate,
      newStartTime: input.newStartTime,
      newEndTime: endTime,
      newPeriod,
      serviceName: target.serviceName,
      price: target.price,
      clientType: isPreReg ? 'preregistered' : 'registered',
      contactChannel: channel,
      clientId: target.clientId,
      preClientId: target.preRegisteredClientId ?? null,
      clientName: target.clientName ?? 'Cliente',
      clientPhone: target.clientPhone ?? '',
      lateToleranceMinutes: previewSettingsStore.lateToleranceMinutes,
      studioWhatsapp: previewSettingsStore.phoneWhatsapp,
      requiresNewPreregistrationToken: isPreReg,
      registrationLink,
    };
  }

  let rawResult: Record<string, unknown> | null = null;

  // Tenta RPC direta via Supabase Auth JWT quando sessão ativa existe
  if (client) {
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData.session?.access_token) {
      const rpcRes = await (
        client.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('admin_reschedule_appointment', {
        p_appointment_id: input.appointment.id,
        p_new_date: input.newDate,
        p_new_start_time: input.newStartTime,
        p_new_period: newPeriod,
        p_reason: input.reason?.trim() || null,
      });

      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        const payload = rpcRes.data as Record<string, unknown>;
        if (payload.ok === false) {
          throw new SchedulingApiError(
            typeof payload.message === 'string'
              ? payload.message
              : 'Não foi possível reagendar este atendimento.',
            typeof payload.code === 'string' ? payload.code : 'reschedule_failed',
            409,
          );
        }
        rawResult = payload;
      }
    }
  }

  // Fallback para endpoint autenticado /api/admin/services (sessão cookie HttpOnly)
  if (!rawResult) {
    const headers = await buildAuthHeaders(sessionToken, true);
    const response = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'reschedule-appointment',
        appointmentId: input.appointment.id,
        newDate: input.newDate,
        newStartTime: input.newStartTime,
        newPeriod,
        reason: input.reason?.trim() || null,
      }),
    });

    const data = await readApiJsonSafe<{
      ok?: boolean;
      result?: Record<string, unknown>;
      code?: string;
      error?: unknown;
    }>(response);

    if (!response.ok || !data?.ok || !data.result) {
      throw new SchedulingApiError(
        extractApiErrorMessage(data, 'Não foi possível reagendar o atendimento.'),
        data?.code ?? 'reschedule_failed',
        response.status,
      );
    }
    rawResult = data.result;
  }

  invalidateSchedulingCaches();
  triggerBotWorker(sessionToken, 15);

  const normalized = normalizeRescheduleRpcPayload(rawResult, {
    oldAppointment: input.appointment,
    newDate: input.newDate,
    newStartTime: input.newStartTime,
    newPeriod,
  });

  // Se for pré-cadastro, gera novo token individual (o anterior foi revogado no banco)
  let registrationLink: string | null = null;
  if (normalized.requiresNewPreregistrationToken && normalized.preClientId) {
    const tokenRes = await createAdminPreRegistrationToken(sessionToken, {
      preRegisteredClientId: normalized.preClientId,
      appointmentId: normalized.newAppointmentId || null,
    });
    registrationLink = tokenRes.registrationLink;
  }

  // Se for cliente cadastrado, dispara Web Push + Robô Gmail/Push silenciosamente em segundo plano
  if (normalized.clientId) {
    void dispatchPushNotification(
      {
        event_type: 'admin_rescheduled',
        recipient_role: 'client',
        recipient_user_id: normalized.clientId,
        category: 'reschedules',
        title: 'Horário reagendado pelo estúdio',
        body: `${normalized.serviceName} reagendado para ${normalized.newDate.split('-').reverse().join('/')} às ${normalized.newStartTime}.`,
        url: '/#reservas',
      },
      sessionToken,
    );
  }

  return {
    ...normalized,
    registrationLink,
  };
}

export interface AdminCancelResult {
  readonly appointmentId: string;
  readonly bookingCode: string;
  readonly status: 'cancelled_by_admin' | 'no_show';
  readonly slotReleased: boolean;
  readonly clientType: 'registered' | 'preregistered';
  readonly contactChannel: PreRegistrationContactChannel;
  readonly clientId: string | null;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly serviceName: string;
  readonly appointmentDate: string;
  readonly startTime: string;
  readonly studioWhatsapp: string;
}

/**
 * Módulo 2 — Cancelamento pelo Admin com liberação imediata da vaga (`admin_cancel_appointment`).
 */
export async function adminCancelAppointment(
  sessionToken: string | null,
  input: {
    readonly appointment: AppointmentRecord;
    readonly cancelType: 'cancelled_by_admin' | 'no_show';
    readonly reason?: string;
  },
): Promise<AdminCancelResult> {
  const client = await resolveActiveSupabase();

  // Preview mode (sem Supabase conectado)
  if (isLocalPreviewOnly(client, sessionToken)) {
    const target =
      previewAppointmentsStore.find((item) => item.id === input.appointment.id) ??
      input.appointment;
    const now = new Date();
    const todayIso = getLocalIsoDate(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const slotReleased =
      target.scheduledDate > todayIso ||
      (target.scheduledDate === todayIso && timeToMinutes(target.startTime) > nowMin);

    previewAppointmentsStore = previewAppointmentsStore.map((item) =>
      item.id === target.id
        ? {
            ...item,
            status: input.cancelType,
            slotReleased,
            cancelledAt: now.toISOString(),
            cancellationReason:
              input.reason?.trim() ||
              (input.cancelType === 'no_show'
                ? 'Cliente não compareceu (Falta)'
                : 'Cancelado pela administração'),
          }
        : item,
    );

    pushPreviewNotification(
      input.cancelType === 'no_show'
        ? 'appointment_no_show'
        : 'appointment_cancelled_by_admin',
      input.cancelType === 'no_show'
        ? 'Falta registrada'
        : 'Agendamento cancelado pelo estúdio',
      `${target.clientName ?? 'Cliente'} · ${target.serviceName} (${target.scheduledDate} às ${target.startTime}).`,
    );
    invalidateSchedulingCaches();

    const isPreReg = Boolean(!target.clientId && target.preRegisteredClientId);
    const channel: PreRegistrationContactChannel =
      target.clientContactChannel ??
      (target.clientPhone ? 'whatsapp' : 'instagram');

    return {
      appointmentId: target.id,
      bookingCode: target.bookingCode ?? '',
      status: input.cancelType,
      slotReleased,
      clientType: isPreReg ? 'preregistered' : 'registered',
      contactChannel: channel,
      clientId: target.clientId,
      clientName: target.clientName ?? 'Cliente',
      clientPhone: target.clientPhone ?? '',
      serviceName: target.serviceName,
      appointmentDate: target.scheduledDate,
      startTime: target.startTime,
      studioWhatsapp: previewSettingsStore.phoneWhatsapp,
    };
  }

  let rawResult: Record<string, unknown> | null = null;

  if (client) {
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData.session?.access_token) {
      const rpcRes = await (
        client.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message?: string } | null }>
      )('admin_cancel_appointment', {
        p_appointment_id: input.appointment.id,
        p_cancel_type: input.cancelType,
        p_reason: input.reason?.trim() || null,
      });

      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        const payload = rpcRes.data as Record<string, unknown>;
        if (payload.ok === false) {
          throw new SchedulingApiError(
            typeof payload.message === 'string'
              ? payload.message
              : 'Não foi possível cancelar o agendamento.',
            typeof payload.code === 'string' ? payload.code : 'cancel_failed',
            400,
          );
        }
        rawResult = payload;
      }
    }
  }

  if (!rawResult) {
    const headers = await buildAuthHeaders(sessionToken, true);
    const response = await fetch('/api/admin/services', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'cancel-appointment',
        appointmentId: input.appointment.id,
        cancelType: input.cancelType,
        reason: input.reason?.trim() || null,
      }),
    });

    const data = await readApiJsonSafe<{
      ok?: boolean;
      result?: Record<string, unknown>;
      code?: string;
      error?: unknown;
    }>(response);

    if (!response.ok || !data?.ok || !data.result) {
      throw new SchedulingApiError(
        extractApiErrorMessage(data, 'Não foi possível cancelar o agendamento.'),
        data?.code ?? 'cancel_failed',
        response.status,
      );
    }
    rawResult = data.result;
  }

  invalidateSchedulingCaches();
  triggerBotWorker(sessionToken, 15);

  const startTime =
    normalizeTimeHHMM(String(rawResult.start_time ?? input.appointment.startTime)) ??
    input.appointment.startTime;
  const isPreReg =
    rawResult.client_type === 'preregistered' ||
    Boolean(!input.appointment.clientId && input.appointment.preRegisteredClientId);
  const contactChannel: PreRegistrationContactChannel =
    rawResult.contact_channel === 'instagram'
      ? 'instagram'
      : rawResult.contact_channel === 'whatsapp'
        ? 'whatsapp'
        : input.appointment.clientContactChannel ??
          (input.appointment.clientPhone ? 'whatsapp' : 'instagram');

  const normalized: AdminCancelResult = {
    appointmentId: String(rawResult.appointment_id ?? input.appointment.id),
    bookingCode: String(rawResult.booking_code ?? input.appointment.bookingCode ?? ''),
    status: rawResult.status === 'no_show' ? 'no_show' : 'cancelled_by_admin',
    slotReleased: Boolean(rawResult.slot_released),
    clientType: isPreReg ? 'preregistered' : 'registered',
    contactChannel,
    clientId: input.appointment.clientId,
    clientName: String(rawResult.client_name ?? input.appointment.clientName ?? 'Cliente'),
    clientPhone: String(rawResult.client_phone ?? input.appointment.clientPhone ?? ''),
    serviceName: String(rawResult.service_name ?? input.appointment.serviceName),
    appointmentDate: String(
      rawResult.appointment_date ?? input.appointment.scheduledDate,
    ),
    startTime,
    studioWhatsapp: String(
      rawResult.studio_whatsapp ?? previewSettingsStore.phoneWhatsapp ?? '',
    ),
  };

  if (normalized.clientId) {
    void dispatchPushNotification(
      {
        event_type:
          normalized.status === 'no_show'
            ? 'admin_marked_no_show'
            : 'admin_cancelled_appointment',
        recipient_role: 'client',
        recipient_user_id: normalized.clientId,
        category: 'cancellations',
        title:
          normalized.status === 'no_show'
            ? 'Atendimento encerrado por falta'
            : 'Agendamento cancelado pelo estúdio',
        body: `${normalized.serviceName} de ${normalized.appointmentDate.split('-').reverse().join('/')} às ${normalized.startTime} foi atualizado.`,
        url: '/#reservas',
      },
      sessionToken,
    );
  }

  return normalized;
}

export interface FastAdminScheduleBlocksResult {
  readonly items: BlockedTimeRecord[];
  readonly deletedExpiredCount: number;
  readonly studioToday: string;
  readonly serverTime: string;
}

/**
 * Lista os bloqueios ativos de agenda via RPC oficial `public.admin_list_schedule_blocks_fast()`.
 * A RPC executa limpeza automática de bloqueios com data encerrada no servidor antes de retornar.
 * Quando `deleted_expired_count > 0`, invalida automaticamente os caches de agenda/slots.
 */
export async function fetchAdminScheduleBlocksFast(
  sessionToken: string | null = null,
): Promise<FastAdminScheduleBlocksResult> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const studioToday = getStudioTodayYmd();
    const beforeCount = previewBlocksStore.length;
    const active = filterActiveScheduleBlocks(previewBlocksStore, studioToday);
    previewBlocksStore = active;
    const deletedCount = Math.max(0, beforeCount - active.length);
    setSmartCache('schedule_blocks', active, {
      realtimeTables: ['blocked_times'],
    });
    if (deletedCount > 0) {
      invalidateSmartCache([...SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS], {
        backgroundRefresh: true,
      });
    }
    return {
      items: active,
      deletedExpiredCount: deletedCount,
      studioToday,
      serverTime: new Date().toISOString(),
    };
  }

  // Caminho principal: RPC rápida direta autenticada via Supabase Auth
  if (client && !sessionToken) {
    try {
      const { data: rpcData, error: rpcError } = await client.rpc(
        'admin_list_schedule_blocks_fast',
      );
      if (!rpcError && rpcData && typeof rpcData === 'object') {
        const payload = rpcData as {
          readonly studio_today?: string | null;
          readonly server_time?: string | null;
          readonly deleted_expired_count?: number | null;
          readonly blocks?: readonly RawBlockedTimeRow[];
          readonly blocked_times?: readonly RawBlockedTimeRow[];
          readonly items?: readonly RawBlockedTimeRow[];
        };
        const studioToday = getStudioTodayYmd(payload.studio_today);
        const rawList = Array.isArray(payload.blocks)
          ? payload.blocks
          : Array.isArray(payload.blocked_times)
            ? payload.blocked_times
            : Array.isArray(payload.items)
              ? payload.items
              : [];
        const activeItems = filterActiveScheduleBlocks(
          rawList.map(mapBlockedTime),
          studioToday,
        );
        const deletedExpiredCount = Math.max(
          0,
          Number(payload.deleted_expired_count ?? 0) || 0,
        );
        setSmartCache('schedule_blocks', activeItems, {
          realtimeTables: ['blocked_times'],
        });
        if (deletedExpiredCount > 0) {
          invalidateSmartCache([...SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS], {
            backgroundRefresh: true,
          });
          invalidateSchedulingCaches();
        }
        return {
          items: activeItems,
          deletedExpiredCount,
          studioToday,
          serverTime:
            typeof payload.server_time === 'string' && payload.server_time
              ? payload.server_time
              : new Date().toISOString(),
        };
      }
    } catch {
      // Fallback transparente para a API administrativa
    }
  }

  // Fallback para sessão 2FA por cookie / token administrativo
  const headers = await buildAuthHeaders(sessionToken);
  const response = await apiFetch('/api/admin/services?resource=blocks', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    blocks?: RawBlockedTimeRow[];
    deleted_expired_count?: number;
    studio_today?: string;
    server_time?: string;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Falha ao carregar bloqueios de agenda.'),
    );
  }

  const studioToday = getStudioTodayYmd(data.studio_today);
  const activeItems = filterActiveScheduleBlocks(
    (data.blocks ?? []).map(mapBlockedTime),
    studioToday,
  );
  const deletedExpiredCount = Math.max(
    0,
    Number(data.deleted_expired_count ?? 0) || 0,
  );
  setSmartCache('schedule_blocks', activeItems, {
    realtimeTables: ['blocked_times'],
  });
  if (deletedExpiredCount > 0) {
    invalidateSmartCache([...SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS], {
      backgroundRefresh: true,
    });
    invalidateSchedulingCaches();
  }

  return {
    items: activeItems,
    deletedExpiredCount,
    studioToday,
    serverTime: data.server_time ?? new Date().toISOString(),
  };
}

export async function createAdminBlock(
  sessionToken: string | null,
  draft: BlockedTimeDraft,
): Promise<BlockedTimeRecord> {
  const studioToday = getStudioTodayYmd();
  if (isScheduleBlockDraftInPast(draft.startDate, draft.endDate, studioToday)) {
    throw new Error(EXPIRED_BLOCK_ERROR_MESSAGE);
  }

  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    const created: BlockedTimeRecord = {
      id: `preview-blk-${Date.now()}`,
      ...draft,
    };
    previewBlocksStore = filterActiveScheduleBlocks(
      [created, ...previewBlocksStore],
      studioToday,
    );
    setSmartCache('schedule_blocks', previewBlocksStore, {
      realtimeTables: ['blocked_times'],
    });
    invalidateSchedulingCaches();
    return created;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await apiFetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-block',
      ...draft,
    }),
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    block?: RawBlockedTimeRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.block) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível criar o bloqueio de agenda.',
      ),
    );
  }

  invalidateSchedulingCaches();
  return mapBlockedTime(data.block);
}

export async function deleteAdminBlock(
  sessionToken: string | null,
  blockId: string,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    previewBlocksStore = previewBlocksStore.filter((item) => item.id !== blockId);
    setSmartCache('schedule_blocks', previewBlocksStore, {
      realtimeTables: ['blocked_times'],
    });
    invalidateSchedulingCaches();
    return;
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await apiFetch(
    `/api/admin/services?blockId=${encodeURIComponent(blockId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );

  const data = await readApiJsonSafe<{ ok?: boolean; error?: unknown }>(
    response,
  );
  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível remover o bloqueio.'),
    );
  }
  invalidateSchedulingCaches();
}

export async function fetchAdminNotifications(
  sessionToken: string | null,
): Promise<NotificationEventRecord[]> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    return [...previewNotificationsStore];
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch('/api/admin/services?resource=notifications', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = await readApiJsonSafe<{
    ok?: boolean;
    notifications?: RawNotificationRow[];
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível carregar as notificações.'),
    );
  }

  return (data.notifications ?? []).map(mapNotification);
}

export async function markAdminNotificationRead(
  sessionToken: string | null,
  id: string,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    previewNotificationsStore = previewNotificationsStore.map((item) =>
      item.id === id ? { ...item, isRead: true } : item,
    );
    return;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'mark-notification-read',
      id,
    }),
  });
}

export async function markAllAdminNotificationsRead(
  sessionToken: string | null,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    previewNotificationsStore = previewNotificationsStore.map((item) => ({
      ...item,
      isRead: true,
    }));
    return;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'mark-all-notifications-read',
    }),
  });
}

export async function fetchAdminBusinessSettings(
  sessionToken: string | null,
  options: { readonly forceRefresh?: boolean } = {},
): Promise<BusinessSettingsData> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    syncLiveWhatsappConfig(previewSettingsStore);
    return { ...previewSettingsStore };
  }

  return fetchWithCache<BusinessSettingsData>(
    CACHE_ADMIN_SETTINGS,
    async () => {
      const headers = await buildAuthHeaders(sessionToken);
      const response = await fetch('/api/admin/services?resource=settings', {
        method: 'GET',
        credentials: 'same-origin',
        headers,
      });

      const data = await readApiJsonSafe<{
        ok?: boolean;
        settings?: RawSettingsRow;
        error?: unknown;
      }>(response);

      if (!response.ok || !data?.ok) {
        throw new Error(
          extractApiErrorMessage(
            data,
            'Não foi possível carregar os horários do estúdio.',
          ),
        );
      }

      return mapSettings(data.settings);
    },
    { ttlMs: 30_000, forceRefresh: options.forceRefresh },
  );
}

export async function updateAdminBusinessSettings(
  sessionToken: string | null,
  settings: BusinessSettingsData,
): Promise<BusinessSettingsData> {
  const client = await resolveActiveSupabase();
  if (isLocalPreviewOnly(client, sessionToken)) {
    previewSettingsStore = { ...settings };
    syncLiveWhatsappConfig(previewSettingsStore);
    return { ...previewSettingsStore };
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'update-settings',
      ...settings,
    }),
  });

  if (response.status === 401) {
    notifyAdminSessionExpired(
      'Sessão administrativa expirada. Faça login novamente.',
    );
  }

  const data = await readApiJsonSafe<{
    ok?: boolean;
    settings?: RawSettingsRow;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok || !data.settings) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível salvar os horários do estúdio.',
      ),
    );
  }

  const mapped = mapSettings(data.settings);
  writeCachedValue(CACHE_ADMIN_SETTINGS, mapped);
  setSmartCache(
    STUDIO_POLICIES_CACHE_KEY,
    normalizeStudioSchedulePolicies({
      cancellation_deadline_hours: mapped.cancellationLimitHours,
      delay_tolerance_minutes: mapped.lateToleranceMinutes,
      slot_interval_minutes: mapped.slotIntervalMinutes,
    }),
    { scope: 'public', realtimeTables: ['business_settings'] },
  );
  invalidateSchedulingCaches();
  return mapped;
}
