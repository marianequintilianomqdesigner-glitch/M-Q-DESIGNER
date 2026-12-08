import { PREVIEW_SERVICES } from '../data/previewCatalog';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  supabase,
} from '../lib/supabase';
import {
  addMinutesToTime,
  DEFAULT_BUSINESS_SETTINGS,
  getLocalIsoDate,
  normalizeTimeHHMM,
  type AppointmentRecord,
  type AppointmentStatus,
  type BusinessSettingsData,
  type OccupiedSlotWindow,
} from '../utils/scheduling';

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
  readonly created_at?: string | null;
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
    startTime: normalizeTimeHHMM(row.start_time) ?? row.start_time.slice(0, 5),
    endTime: normalizeTimeHHMM(row.end_time) ?? row.end_time.slice(0, 5),
    status: row.status,
    notes: row.notes ?? '',
    cancellationReason: row.cancellation_reason ?? '',
    createdAt: row.created_at ?? undefined,
  };
}

async function resolveBearerToken(
  explicitToken: string | null = null,
): Promise<string | null> {
  if (explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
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

// Estado determinístico apenas para preview local quando Supabase não está conectado
function buildInitialPreviewAppointments(): AppointmentRecord[] {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const nextWeek = new Date();
  nextWeek.setDate(nextWeek.getDate() + 3);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 2);

  return [
    {
      id: 'preview-apt-1',
      clientId: 'preview-client-1',
      clientName: 'Camila Andrade',
      clientPhone: '(11) 98765-4321',
      clientEmail: 'camila@exemplo.com',
      serviceId: PREVIEW_SERVICES[0]?.id ?? null,
      serviceName: 'Alongamento em Gel Moldado',
      price: 180,
      durationMinutes: 120,
      scheduledDate: getLocalIsoDate(tomorrow),
      startTime: '10:00',
      endTime: '12:00',
      status: 'confirmed',
      notes: 'Acabamento rosado translúcido com folha de ouro.',
      cancellationReason: '',
    },
    {
      id: 'preview-apt-2',
      clientId: 'preview-client-1',
      clientName: 'Camila Andrade',
      clientPhone: '(11) 98765-4321',
      clientEmail: 'camila@exemplo.com',
      serviceId: PREVIEW_SERVICES[2]?.id ?? null,
      serviceName: 'Spa dos Pés & Esmaltação em Gel',
      price: 95,
      durationMinutes: 60,
      scheduledDate: getLocalIsoDate(nextWeek),
      startTime: '15:00',
      endTime: '16:00',
      status: 'pending',
      notes: '',
      cancellationReason: '',
    },
    {
      id: 'preview-apt-3',
      clientId: 'preview-client-2',
      clientName: 'Beatriz Oliveira',
      clientPhone: '(11) 99122-3344',
      clientEmail: 'beatriz@exemplo.com',
      serviceId: PREVIEW_SERVICES[1]?.id ?? null,
      serviceName: 'Box Braids Longas com Acabamento',
      price: 320,
      durationMinutes: 240,
      scheduledDate: getLocalIsoDate(yesterday),
      startTime: '13:00',
      endTime: '17:00',
      status: 'completed',
      notes: 'Cor castanho escuro com anéis dourados.',
      cancellationReason: '',
    },
  ];
}

let previewSettingsStore: BusinessSettingsData = { ...DEFAULT_BUSINESS_SETTINGS };
let previewAppointmentsStore: AppointmentRecord[] = buildInitialPreviewAppointments();

const PREVIEW_CLIENTS: readonly AdminClientOption[] = [
  {
    id: 'preview-client-1',
    fullName: 'Camila Andrade',
    email: 'camila@exemplo.com',
    phone: '(11) 98765-4321',
    role: 'client',
  },
  {
    id: 'preview-client-2',
    fullName: 'Beatriz Oliveira',
    email: 'beatriz@exemplo.com',
    phone: '(11) 99122-3344',
    role: 'client',
  },
];

// --- API DO CLIENTE ---

export async function fetchDateAvailability(date: string): Promise<{
  readonly settings: BusinessSettingsData;
  readonly occupied: OccupiedSlotWindow[];
}> {
  if (!supabase) {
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

export async function fetchClientAppointments(): Promise<{
  readonly appointments: AppointmentRecord[];
  readonly settings: BusinessSettingsData;
}> {
  if (!supabase) {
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
  if (!supabase) {
    const duration = input.durationMinutes ?? 60;
    const created: AppointmentRecord = {
      id: `preview-apt-${Date.now()}`,
      clientId: 'preview-client-1',
      clientName: 'Camila Andrade',
      clientPhone: '(11) 98765-4321',
      clientEmail: 'camila@exemplo.com',
      serviceId: input.serviceId,
      serviceName: input.serviceName ?? 'Serviço do Estúdio',
      price: input.price ?? 120,
      durationMinutes: duration,
      scheduledDate: input.scheduledDate,
      startTime: input.startTime,
      endTime: addMinutesToTime(input.startTime, duration),
      status: 'pending',
      notes: input.notes?.trim() ?? '',
      cancellationReason: '',
    };
    previewAppointmentsStore = [created, ...previewAppointmentsStore];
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
    appointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment) {
    throw new Error(data.error ?? 'Não foi possível concluir a reserva.');
  }

  return mapAppointment(data.appointment);
}

export async function cancelClientAppointment(
  appointmentId: string,
  cancellationReason?: string,
): Promise<AppointmentRecord> {
  if (!supabase) {
    let updated: AppointmentRecord | null = null;
    previewAppointmentsStore = previewAppointmentsStore.map((item) => {
      if (item.id !== appointmentId) return item;
      updated = {
        ...item,
        status: 'cancelled',
        cancellationReason: cancellationReason?.trim() || 'Cancelado pela cliente',
      };
      return updated;
    });
    if (!updated) throw new Error('Reserva não encontrada.');
    return updated;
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
    appointment?: RawAppointmentRow;
    error?: string;
  };

  if (!response.ok || !data.ok || !data.appointment) {
    throw new Error(data.error ?? 'Não foi possível cancelar a reserva.');
  }

  return mapAppointment(data.appointment);
}

// --- API DO ADMINISTRADOR ---

export async function fetchAdminAppointments(
  sessionToken: string | null,
): Promise<{
  readonly appointments: AppointmentRecord[];
  readonly clients: AdminClientOption[];
  readonly services: AdminServiceOption[];
  readonly settings: BusinessSettingsData;
}> {
  if (!supabase && !sessionToken) {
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
  if (!supabase && !sessionToken) {
    const client = PREVIEW_CLIENTS.find((c) => c.id === payload.clientId);
    const created: AppointmentRecord = {
      id: `preview-apt-${Date.now()}`,
      clientId: payload.clientId,
      clientName: client?.fullName ?? 'Cliente',
      clientPhone: client?.phone ?? '',
      clientEmail: client?.email ?? '',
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
  if (!supabase && !sessionToken) {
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
  if (!supabase && !sessionToken) {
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

export async function fetchAdminBusinessSettings(
  sessionToken: string | null,
): Promise<BusinessSettingsData> {
  if (!supabase && !sessionToken) {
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
  if (!supabase && !sessionToken) {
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

  if (!response.ok || !data.ok) {
    throw new Error(data.error ?? 'Não foi possível salvar os horários do estúdio.');
  }

  return mapSettings(data.settings);
}
