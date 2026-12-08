import { PREVIEW_SERVICES } from '../data/previewCatalog';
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
  normalizeTimeHHMM,
  rangesOverlap,
  timeToMinutes,
  type AppointmentBookingOrigin,
  type AppointmentRecord,
  type AppointmentStatus,
  type AvailableTimeSlot,
  type BlockedTimeDraft,
  type BlockedTimeRecord,
  type BusinessSettingsData,
  type NotificationEventRecord,
  type OccupiedSlotWindow,
} from '../utils/scheduling';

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
  readonly cancellation_limit_hours?: number | null;
  readonly slot_interval_minutes?: number | null;
  readonly morning_start?: string | null;
  readonly morning_end?: string | null;
  readonly afternoon_start?: string | null;
  readonly afternoon_end?: string | null;
  readonly night_start?: string | null;
  readonly night_end?: string | null;
  readonly updated_at?: string | null;
}

interface RawAppointmentRow {
  readonly id: string;
  readonly client_id: string;
  readonly client_name?: string | null;
  readonly client_phone?: string | null;
  readonly client_email?: string | null;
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
  if (!row) return { ...DEFAULT_BUSINESS_SETTINGS };
  return {
    id: row.id,
    studioName: row.studio_name || DEFAULT_BUSINESS_SETTINGS.studioName,
    phoneWhatsapp: row.phone_whatsapp ?? '',
    cancellationLimitHours: Number(row.cancellation_limit_hours ?? 24),
    slotIntervalMinutes: Number(row.slot_interval_minutes ?? 30),
    morningStart: normalizeTimeHHMM(row.morning_start),
    morningEnd: normalizeTimeHHMM(row.morning_end),
    afternoonStart: normalizeTimeHHMM(row.afternoon_start),
    afternoonEnd: normalizeTimeHHMM(row.afternoon_end),
    nightStart: normalizeTimeHHMM(row.night_start),
    nightEnd: normalizeTimeHHMM(row.night_end),
    updatedAt: row.updated_at ?? undefined,
  };
}

function mapAppointment(row: RawAppointmentRow): AppointmentRecord {
  const startTime = normalizeTimeHHMM(row.start_time) ?? row.start_time.slice(0, 5);
  const endTime = normalizeTimeHHMM(row.end_time) ?? row.end_time.slice(0, 5);
  return {
    id: row.id,
    clientId: row.client_id,
    clientName: row.client_name ?? undefined,
    clientPhone: row.client_phone ?? undefined,
    clientEmail: row.client_email ?? undefined,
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
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    },
    {
      id: 'preview-apt-2',
      clientId: 'preview-client-1',
      clientName: 'Camila Ferreira',
      clientPhone: '(69) 99111-2222',
      clientEmail: 'camila@cliente.com',
      serviceId: PREVIEW_SERVICES[2]?.id ?? null,
      serviceName: 'Spa dos Pés & Esmaltação em Gel',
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
  ];
}

let previewSettingsStore: BusinessSettingsData = {
  ...DEFAULT_BUSINESS_SETTINGS,
  phoneWhatsapp: '(69) 99999-0000',
};
let previewAppointmentsStore: AppointmentRecord[] = buildInitialPreviewAppointments();
let previewBlocksStore: BlockedTimeRecord[] = [];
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
          ['pending', 'confirmed', 'completed'].includes(item.status),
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

  const data = (await response.json()) as {
    ok?: boolean;
    settings?: BusinessSettingsData;
    occupied?: OccupiedSlotWindow[];
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível consultar os horários livres.');
  }

  return {
    settings: data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS },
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
}> {
  const client = await resolveActiveSupabase();
  if (!client) {
    const occupied = previewAppointmentsStore
      .filter(
        (item) =>
          item.scheduledDate === params.date &&
          item.id !== params.excludeAppointmentId &&
          ['pending', 'confirmed', 'completed'].includes(item.status),
      )
      .map((item) => ({ startTime: item.startTime, endTime: item.endTime }));

    const todayIso = getLocalIsoDate();
    const minStartMinutes =
      params.date === todayIso
        ? new Date().getHours() * 60 + new Date().getMinutes() + 15
        : undefined;

    const rawSlots = generateAvailableSlots({
      settings: previewSettingsStore,
      durationMinutes: params.durationMinutes ?? 60,
      bufferMinutes: params.bufferMinutes ?? 15,
      allowedPeriods:
        params.allowedPeriods && params.allowedPeriods.length > 0
          ? params.allowedPeriods
          : ['morning', 'afternoon', 'night'],
      occupied,
      minStartMinutes,
    });

    const filtered = filterSlotsByBlocks(rawSlots, params.date, previewBlocksStore);
    return { settings: { ...previewSettingsStore }, slots: filtered };
  }

  const response = await fetch(
    `/api/client/availability?date=${encodeURIComponent(params.date)}&serviceId=${encodeURIComponent(params.serviceId)}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    },
  );

  const data = (await response.json()) as {
    ok?: boolean;
    settings?: BusinessSettingsData;
    slots?: AvailableTimeSlot[];
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível consultar os horários livres.');
  }

  return {
    settings: data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS },
    slots: data.slots ?? [],
  };
}

export async function fetchClientAppointments(): Promise<{
  readonly appointments: AppointmentRecord[];
  readonly settings: BusinessSettingsData;
}> {
  const client = await resolveActiveSupabase();
  if (!client) {
    return {
      appointments: previewAppointmentsStore.filter(
        (item) => item.clientId === 'preview-client-1',
      ),
      settings: { ...previewSettingsStore },
    };
  }

  const headers = await buildAuthHeaders(null);
  const response = await fetch('/api/client/appointments', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = (await response.json()) as {
    ok?: boolean;
    appointments?: RawAppointmentRow[];
    settings?: BusinessSettingsData;
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível carregar suas reservas.');
  }

  return {
    appointments: (data.appointments ?? []).map(mapAppointment),
    settings: data.settings ?? { ...DEFAULT_BUSINESS_SETTINGS },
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
  if (!client) {
    const duration = input.durationMinutes ?? 60;
    const endTime = addMinutesToTime(input.startTime, duration);
    const reqStart = timeToMinutes(input.startTime);
    const reqEnd = timeToMinutes(endTime);

    const hasConflict = previewAppointmentsStore.some((item) => {
      if (
        item.scheduledDate !== input.scheduledDate ||
        !['pending', 'confirmed', 'completed'].includes(item.status)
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
    previewAppointmentsStore = [created, ...previewAppointmentsStore];
    pushPreviewNotification(
      'appointment_created',
      'Novo agendamento confirmado',
      `${created.serviceName} em ${created.scheduledDate} às ${created.startTime} (${bookingCode}).`,
    );
    return created;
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

  const data = (await response.json()) as {
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment) {
    throw new SchedulingApiError(
      data.error ?? 'Não foi possível concluir a reserva.',
      data.code ?? 'unknown',
      response.status,
    );
  }

  return mapAppointment(data.appointment);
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
  if (!client) {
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

  const data = (await response.json()) as {
    ok?: boolean;
    code?: string;
    suggestQueue?: boolean;
    cancellationLimitHours?: number | null;
    appointment?: RawAppointmentRow | null;
    error?: string;
  };

  if (data.code === 'deadline_expired' && data.suggestQueue && data.appointment) {
    return {
      outcome: 'missed_deadline',
      appointment: mapAppointment(data.appointment),
      cancellationLimitHours:
        typeof data.cancellationLimitHours === 'number'
          ? data.cancellationLimitHours
          : 24,
      message:
        data.error ??
        'O prazo regulamentar de cancelamento expirou. Você pode escolher uma nova data pela fila.',
    };
  }

  if (!response.ok || !data.ok || !data.appointment) {
    throw new SchedulingApiError(
      data.error ?? 'Não foi possível cancelar a reserva.',
      data.code ?? 'unknown',
      response.status,
    );
  }

  return {
    outcome: 'cancelled_in_time',
    appointment: mapAppointment(data.appointment),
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
  if (!client) {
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

  const data = (await response.json()) as {
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    previousAppointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment || !data.previousAppointment) {
    throw new SchedulingApiError(
      data.error ?? 'Não foi possível concluir o reagendamento.',
      data.code ?? 'unknown',
      response.status,
    );
  }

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
  if (!client) {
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

  const data = (await response.json()) as {
    ok?: boolean;
    code?: string;
    appointment?: RawAppointmentRow;
    previousAppointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment || !data.previousAppointment) {
    throw new SchedulingApiError(
      data.error ?? 'Não foi possível concluir a nova marcação pela fila.',
      data.code ?? 'unknown',
      response.status,
    );
  }

  return {
    appointment: mapAppointment(data.appointment),
    previousAppointment: mapAppointment(data.previousAppointment),
  };
}

// --- API DO ADMINISTRADOR ---

export async function fetchAdminAppointments(
  sessionToken: string | null,
): Promise<{
  readonly appointments: AppointmentRecord[];
  readonly clients: AdminClientOption[];
  readonly services: AdminServiceOption[];
  readonly settings: BusinessSettingsData;
  readonly blocks: BlockedTimeRecord[];
}> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    return {
      appointments: [...previewAppointmentsStore],
      clients: [...PREVIEW_CLIENTS],
      services: PREVIEW_SERVICES.map((svc) => ({
        id: svc.id,
        name: svc.name,
        price: svc.price,
        durationMinutes: svc.durationMinutes,
        bufferMinutes: svc.bufferMinutes,
      })),
      settings: { ...previewSettingsStore },
      blocks: [...previewBlocksStore],
    };
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch('/api/admin/services?resource=appointments', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = (await response.json()) as {
    ok?: boolean;
    appointments?: RawAppointmentRow[];
    clients?: { id: string; full_name: string; email: string; phone: string; role: string }[];
    services?: { id: string; name: string; price: number | string; duration_minutes: number; buffer_minutes: number | null }[];
    settings?: RawSettingsRow | null;
    blocks?: RawBlockedTimeRow[];
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Falha ao carregar agendamentos administrativos.');
  }

  return {
    appointments: (data.appointments ?? []).map(mapAppointment),
    clients: (data.clients ?? []).map((c) => ({
      id: c.id,
      fullName: c.full_name,
      email: c.email,
      phone: c.phone,
      role: c.role,
    })),
    services: (data.services ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      price: Number(s.price) || 0,
      durationMinutes: Number(s.duration_minutes) || 60,
      bufferMinutes: s.buffer_minutes ?? 15,
    })),
    settings: mapSettings(data.settings),
    blocks: (data.blocks ?? []).map(mapBlockedTime),
  };
}

export async function createAdminAppointment(
  sessionToken: string | null,
  payload: {
    readonly clientId: string;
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
  if (!client && !sessionToken) {
    const cli = PREVIEW_CLIENTS.find((c) => c.id === payload.clientId);
    const created: AppointmentRecord = {
      id: `preview-apt-${Date.now()}`,
      clientId: payload.clientId,
      clientName: cli?.fullName ?? 'Cliente',
      clientPhone: cli?.phone ?? '',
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
      bookingOrigin: 'standard',
      rescheduledFromId: null,
    };
    previewAppointmentsStore = [created, ...previewAppointmentsStore];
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

  const data = (await response.json()) as {
    ok?: boolean;
    appointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment) {
    throw new Error(data.error ?? 'Não foi possível criar o agendamento.');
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
  if (!client && !sessionToken) {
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
    return updated;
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

  const data = (await response.json()) as {
    ok?: boolean;
    appointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment) {
    throw new Error(data.error ?? 'Não foi possível atualizar o agendamento.');
  }

  return mapAppointment(data.appointment);
}

export async function deleteAdminAppointment(
  sessionToken: string | null,
  appointmentId: string,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    previewAppointmentsStore = previewAppointmentsStore.filter(
      (item) => item.id !== appointmentId,
    );
    return;
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/services?appointmentId=${encodeURIComponent(appointmentId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );

  const data = (await response.json()) as { ok?: boolean; error?: string };
  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível excluir o agendamento.');
  }
}

export async function createAdminBlock(
  sessionToken: string | null,
  draft: BlockedTimeDraft,
): Promise<BlockedTimeRecord> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    const created: BlockedTimeRecord = {
      id: `preview-blk-${Date.now()}`,
      ...draft,
    };
    previewBlocksStore = [created, ...previewBlocksStore];
    return created;
  }

  const headers = await buildAuthHeaders(sessionToken, true);
  const response = await fetch('/api/admin/services', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      action: 'create-block',
      ...draft,
    }),
  });

  const data = (await response.json()) as {
    ok?: boolean;
    block?: RawBlockedTimeRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.block) {
    throw new Error(data.error ?? 'Não foi possível criar o bloqueio de agenda.');
  }

  return mapBlockedTime(data.block);
}

export async function deleteAdminBlock(
  sessionToken: string | null,
  blockId: string,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    previewBlocksStore = previewBlocksStore.filter((item) => item.id !== blockId);
    return;
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch(
    `/api/admin/services?blockId=${encodeURIComponent(blockId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
    },
  );

  const data = (await response.json()) as { ok?: boolean; error?: string };
  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível remover o bloqueio.');
  }
}

export async function fetchAdminNotifications(
  sessionToken: string | null,
): Promise<NotificationEventRecord[]> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    return [...previewNotificationsStore];
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch('/api/admin/services?resource=notifications', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = (await response.json()) as {
    ok?: boolean;
    notifications?: RawNotificationRow[];
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível carregar as notificações.');
  }

  return (data.notifications ?? []).map(mapNotification);
}

export async function markAdminNotificationRead(
  sessionToken: string | null,
  id: string,
): Promise<void> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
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
  if (!client && !sessionToken) {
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
): Promise<BusinessSettingsData> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    return { ...previewSettingsStore };
  }

  const headers = await buildAuthHeaders(sessionToken);
  const response = await fetch('/api/admin/services?resource=settings', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
  });

  const data = (await response.json()) as {
    ok?: boolean;
    settings?: RawSettingsRow;
    error?: string;
  };

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível carregar os horários do estúdio.');
  }

  return mapSettings(data.settings);
}

export async function updateAdminBusinessSettings(
  sessionToken: string | null,
  settings: BusinessSettingsData,
): Promise<BusinessSettingsData> {
  const client = await resolveActiveSupabase();
  if (!client && !sessionToken) {
    previewSettingsStore = { ...settings };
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

  const data = (await response.json()) as {
    ok?: boolean;
    settings?: RawSettingsRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.settings) {
    throw new Error(data.error ?? 'Não foi possível salvar os horários do estúdio.');
  }

  return mapSettings(data.settings);
}
