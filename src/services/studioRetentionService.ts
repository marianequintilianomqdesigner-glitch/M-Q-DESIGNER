import {
  bootstrapSupabaseClient,
  getSupabaseClient,
} from '../lib/supabase';
import { processGmailPushBotQueueNow } from './gmailPushBotService';
import {
  getSmartCacheEntry,
  setSmartCache,
} from '../store/smartDataCache';
import {
  computeDynamicClosingYears,
  type AgendaAvailabilityPeriod,
  type AgendaBlockedItem,
  type AttendanceStatus,
  type MonthlyClosingReport,
  type WaitlistPeriod,
  type WaitlistStatus,
} from '../utils/retentionAndClosing';
import {
  getLocalIsoDate,
  shiftIsoDateByDays,
  type AppointmentRecord,
} from '../utils/scheduling';
import type { Json } from '../types/database';
import {
  isAppointmentFinalizedForArchive,
  sortAppointmentsByScheduledDateTime,
} from '../utils/appointmentArchiveRules';
import { resolveArchivedClientName } from '../utils/clientModeration';
import { getStudioTodayYmd } from '../utils/scheduleBlockRules';

const ADMIN_RETENTION_SYNC_KEY = 'mq_admin_retention_sync_v1';

export interface WaitlistEntryRecord {
  readonly id: string;
  readonly clientId: string;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly desiredDate: string;
  readonly desiredPeriod: WaitlistPeriod;
  readonly status: WaitlistStatus;
  readonly notifiedAt: string | null;
  readonly createdAt: string;
}

export interface ClientTechnicalSheet {
  readonly id: string | null;
  readonly clientId: string;
  readonly preferredShape: string;
  readonly preferredGelBrand: string;
  readonly preferredGelShade: string;
  readonly nailPlateType: string;
  readonly allergiesSensitivities: string;
  readonly lastServiceNotes: string;
  readonly updatedAt: string | null;
}

export interface ClientTechnicalSheetDraft {
  readonly preferredShape: string;
  readonly preferredGelBrand: string;
  readonly preferredGelShade: string;
  readonly nailPlateType: string;
  readonly allergiesSensitivities: string;
  readonly lastServiceNotes: string;
}

export interface AgendaGridAppointmentItem {
  readonly id: string;
  readonly client_id: string | null;
  readonly pre_registered_client_id: string | null;
  readonly client_name: string;
  readonly service_id: string | null;
  readonly service_name: string;
  readonly start_time: string;
  readonly end_time: string;
  readonly duration_minutes: number;
  readonly price: number;
  readonly status: string;
  readonly attendance_status: AttendanceStatus;
  readonly attendance_confirmed_at: string | null;
  readonly booking_code: string | null;
  readonly notes: string | null;
  readonly rescheduled_from_id?: string | null;
  readonly previous_appointment_date?: string | null;
  readonly previous_start_time?: string | null;
  readonly rescheduled_by_role?: string | null;
}

export interface AgendaGridDay {
  readonly date: string;
  readonly day_of_week: number;
  readonly availability_periods: readonly AgendaAvailabilityPeriod[];
  readonly blocked_times: readonly AgendaBlockedItem[];
  readonly appointments: readonly AgendaGridAppointmentItem[];
  readonly appointments_count: number;
  readonly waitlist_count: number;
  readonly available_minutes: number;
  readonly occupied_minutes: number;
  readonly occupancy_percent: number;
}

export interface AgendaGridResponse {
  readonly ok: boolean;
  readonly start_date: string;
  readonly end_date: string;
  readonly days: readonly AgendaGridDay[];
}

export const WAITLIST_PERIOD_LABELS: Record<WaitlistPeriod, string> = {
  any: 'Qualquer horário',
  morning: 'Manhã',
  afternoon: 'Tarde',
  night: 'Noite',
};

export const TECHNICAL_SHAPE_PRESETS = [
  'Amendoada',
  'Quadrada',
  'Ballerina',
  'Stiletto',
  'Oval',
  'Redonda',
] as const;

// ---------------------------------------------------------------------------
// Estado de pré-visualização DEV (quando não há Supabase conectado localmente)
// ---------------------------------------------------------------------------
let previewWaitlistStore: WaitlistEntryRecord[] = [
  {
    id: 'wl-preview-1',
    clientId: 'preview-client-001',
    serviceId: 'svc-alongamento-gel',
    serviceName: 'Alongamento em Gel Moldado',
    desiredDate: shiftIsoDateByDays(getLocalIsoDate(), 3),
    desiredPeriod: 'afternoon',
    status: 'waiting',
    notifiedAt: null,
    createdAt: new Date().toISOString(),
  },
];

const previewTechnicalSheetsStore = new Map<string, ClientTechnicalSheet>([
  [
    'preview-client-1',
    {
      id: 'sheet-preview-1',
      clientId: 'preview-client-1',
      preferredShape: 'Amendoada',
      preferredGelBrand: 'Volia Classic Cover',
      preferredGelShade: 'Nude Perolado com Folha de Ouro',
      nailPlateType: 'Lâmina fina e flexível — usar base fortalecedora',
      allergiesSensitivities:
        'Sensibilidade leve a primer ácido; utilizar primer adesivador sem ácido.',
      lastServiceNotes:
        'Curvatura C mantida em 20s na cabine; cliente preferiu acabamento brilhante.',
      updatedAt: new Date().toISOString(),
    },
  ],
  [
    'preview-client-001',
    {
      id: 'sheet-preview-001',
      clientId: 'preview-client-001',
      preferredShape: 'Amendoada',
      preferredGelBrand: 'Volia Classic Cover',
      preferredGelShade: 'Nude Perolado',
      nailPlateType: 'Lâmina natural normal',
      allergiesSensitivities:
        'Alergia a acetona pura — remover exclusivamente com lixamento técnico.',
      lastServiceNotes:
        'Retorno recomendado em 21 dias. Ótima aderência sem descolamento.',
      updatedAt: new Date().toISOString(),
    },
  ],
]);

const previewAttendanceStatusStore = new Map<
  string,
  { status: AttendanceStatus; confirmedAt: string | null }
>();

export function getPreviewAttendanceOverride(appointmentId: string): {
  readonly status: AttendanceStatus;
  readonly confirmedAt: string | null;
} | null {
  return previewAttendanceStatusStore.get(appointmentId) ?? null;
}

async function resolveClient() {
  return getSupabaseClient() ?? (await bootstrapSupabaseClient());
}

/**
 * Aciona em segundo plano (com throttle de 1x por sessão do navegador) as RPCs
 * gratuitas de manutenção automática e confirmação de presença 24h, disparando
 * o worker de Gmail e Push logo em seguida.
 */
export async function syncAdminRetentionAutomationsOnce(
  sessionToken?: string | null,
): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      if (window.sessionStorage.getItem(ADMIN_RETENTION_SYNC_KEY) === '1') {
        return;
      }
      window.sessionStorage.setItem(ADMIN_RETENTION_SYNC_KEY, '1');
    } catch {
      // Ignora caso sessionStorage esteja indisponível
    }
  }

  const client = await resolveClient();
  if (!client) return;

  try {
    const [maintRes, rem24Res] = await Promise.all([
      client.rpc('sync_and_enqueue_maintenance_reminders'),
      client.rpc('sync_and_enqueue_24h_reminders'),
    ]);

    const enqueuedCount =
      (Number(maintRes.data ?? 0) || 0) + (Number(rem24Res.data ?? 0) || 0);

    if (enqueuedCount > 0) {
      await processGmailPushBotQueueNow(sessionToken);
    }
  } catch {
    // Execução silenciosa em segundo plano — nunca interrompe a abertura do painel
  }
}

export async function triggerBotWorkerSilently(
  sessionToken?: string | null,
): Promise<void> {
  const client = await resolveClient();
  if (!client) return;
  try {
    await processGmailPushBotQueueNow(sessionToken);
  } catch {
    // Silencioso
  }
}

export async function respondClientAttendanceConfirmation(
  appointmentId: string,
  action: 'confirm' | 'request_reschedule',
): Promise<{
  readonly ok: boolean;
  readonly attendanceStatus: AttendanceStatus;
  readonly attendanceConfirmedAt: string | null;
  readonly redirectToReschedule: boolean;
}> {
  const client = await resolveClient();
  if (!client) {
    const nextStatus: AttendanceStatus =
      action === 'confirm' ? 'confirmed_by_client' : 'reschedule_requested';
    const confirmedAt = action === 'confirm' ? new Date().toISOString() : null;
    previewAttendanceStatusStore.set(appointmentId, {
      status: nextStatus,
      confirmedAt,
    });
    return {
      ok: true,
      attendanceStatus: nextStatus,
      attendanceConfirmedAt: confirmedAt,
      redirectToReschedule: action === 'request_reschedule',
    };
  }

  const { data, error } = await client.rpc(
    'client_respond_attendance_confirmation',
    {
      p_appointment_id: appointmentId,
      p_action: action,
    },
  );

  if (error) {
    throw new Error(
      error.message || 'Não foi possível registrar sua confirmação de presença.',
    );
  }

  const payload = (data ?? {}) as Record<string, unknown>;
  if (payload.ok === false) {
    throw new Error(
      typeof payload.message === 'string'
        ? payload.message
        : 'Não foi possível atualizar a confirmação de presença.',
    );
  }

  const statusRaw = String(payload.attendance_status ?? 'pending');
  const attendanceStatus: AttendanceStatus =
    statusRaw === 'confirmed_by_client'
      ? 'confirmed_by_client'
      : statusRaw === 'reschedule_requested'
        ? 'reschedule_requested'
        : 'pending';

  triggerBotWorkerSilently();

  return {
    ok: true,
    attendanceStatus,
    attendanceConfirmedAt:
      typeof payload.attendance_confirmed_at === 'string'
        ? payload.attendance_confirmed_at
        : null,
    redirectToReschedule: Boolean(payload.redirect_to_reschedule),
  };
}

export async function fetchClientWaitlistEntries(): Promise<
  WaitlistEntryRecord[]
> {
  const client = await resolveClient();
  if (!client) {
    return previewWaitlistStore.filter(
      (item) => item.status === 'waiting' || item.status === 'notified',
    );
  }

  const { data: sessionData } = await client.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return [];

  const { data: rows, error } = await client
    .from('waitlist_entries')
    .select(
      'id, client_id, service_id, desired_date, desired_period, status, notified_at, created_at',
    )
    .eq('client_id', userId)
    .in('status', ['waiting', 'notified'])
    .order('desired_date', { ascending: true })
    .limit(20);

  if (error || !rows) return [];

  const serviceIds = Array.from(
    new Set(
      rows
        .map((r) => r.service_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );

  const serviceNameMap = new Map<string, string>();
  if (serviceIds.length > 0) {
    const { data: svcRows } = await client
      .from('services')
      .select('id, name')
      .in('id', serviceIds);
    for (const s of svcRows ?? []) {
      serviceNameMap.set(s.id, s.name);
    }
  }

  return rows.map((row) => ({
    id: row.id,
    clientId: row.client_id,
    serviceId: row.service_id,
    serviceName:
      (row.service_id ? serviceNameMap.get(row.service_id) : null) ??
      'Atendimento desejado',
    desiredDate: row.desired_date,
    desiredPeriod: row.desired_period as WaitlistPeriod,
    status: row.status as WaitlistStatus,
    notifiedAt: row.notified_at,
    createdAt: row.created_at,
  }));
}

export async function joinClientWaitlist(params: {
  readonly serviceId: string | null;
  readonly serviceName?: string;
  readonly desiredDate: string;
  readonly desiredPeriod: WaitlistPeriod;
}): Promise<WaitlistEntryRecord> {
  const client = await resolveClient();
  if (!client) {
    const existing = previewWaitlistStore.find(
      (item) =>
        item.desiredDate === params.desiredDate &&
        item.serviceId === params.serviceId &&
        item.status === 'waiting',
    );
    if (existing) {
      const updated: WaitlistEntryRecord = {
        ...existing,
        desiredPeriod: params.desiredPeriod,
      };
      previewWaitlistStore = previewWaitlistStore.map((item) =>
        item.id === existing.id ? updated : item,
      );
      return updated;
    }
    const created: WaitlistEntryRecord = {
      id: `wl-preview-${Date.now()}`,
      clientId: 'preview-client-001',
      serviceId: params.serviceId,
      serviceName: params.serviceName ?? 'Atendimento selecionado',
      desiredDate: params.desiredDate,
      desiredPeriod: params.desiredPeriod,
      status: 'waiting',
      notifiedAt: null,
      createdAt: new Date().toISOString(),
    };
    previewWaitlistStore = [created, ...previewWaitlistStore];
    return created;
  }

  const { data, error } = await client.rpc('join_waitlist', {
    p_service_id: params.serviceId,
    p_desired_date: params.desiredDate,
    p_desired_period: params.desiredPeriod,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível entrar na lista de espera.',
    );
  }

  const payload = (data ?? {}) as Record<string, unknown>;
  if (payload.ok === false) {
    throw new Error(
      typeof payload.message === 'string'
        ? payload.message
        : 'Não foi possível registrar sua entrada na lista de espera.',
    );
  }

  return {
    id: String(payload.id ?? ''),
    clientId: String(payload.client_id ?? ''),
    serviceId: params.serviceId,
    serviceName: params.serviceName ?? 'Atendimento selecionado',
    desiredDate: params.desiredDate,
    desiredPeriod: params.desiredPeriod,
    status: 'waiting',
    notifiedAt: null,
    createdAt: new Date().toISOString(),
  };
}

export async function leaveClientWaitlist(waitlistId: string): Promise<void> {
  const client = await resolveClient();
  if (!client) {
    previewWaitlistStore = previewWaitlistStore.filter(
      (item) => item.id !== waitlistId,
    );
    return;
  }

  const { error } = await client.rpc('leave_waitlist', {
    p_waitlist_id: waitlistId,
  });
  if (error) {
    throw new Error(
      error.message || 'Não foi possível sair da lista de espera.',
    );
  }
}

export async function fetchClientTechnicalSheet(
  clientId: string,
): Promise<ClientTechnicalSheet> {
  const emptySheet: ClientTechnicalSheet = {
    id: null,
    clientId,
    preferredShape: '',
    preferredGelBrand: '',
    preferredGelShade: '',
    nailPlateType: '',
    allergiesSensitivities: '',
    lastServiceNotes: '',
    updatedAt: null,
  };

  const client = await resolveClient();
  if (!client) {
    return previewTechnicalSheetsStore.get(clientId) ?? emptySheet;
  }

  const { data, error } = await client
    .from('client_technical_sheets')
    .select(
      'id, client_id, preferred_shape, preferred_gel_brand, preferred_gel_shade, nail_plate_type, allergies_sensitivities, last_service_notes, updated_at',
    )
    .eq('client_id', clientId)
    .maybeSingle();

  if (error || !data) {
    return emptySheet;
  }

  return {
    id: data.id,
    clientId: data.client_id,
    preferredShape: data.preferred_shape ?? '',
    preferredGelBrand: data.preferred_gel_brand ?? '',
    preferredGelShade: data.preferred_gel_shade ?? '',
    nailPlateType: data.nail_plate_type ?? '',
    allergiesSensitivities: data.allergies_sensitivities ?? '',
    lastServiceNotes: data.last_service_notes ?? '',
    updatedAt: data.updated_at,
  };
}

export async function upsertClientTechnicalSheet(
  clientId: string,
  draft: ClientTechnicalSheetDraft,
): Promise<ClientTechnicalSheet> {
  const client = await resolveClient();
  if (!client) {
    const saved: ClientTechnicalSheet = {
      id: previewTechnicalSheetsStore.get(clientId)?.id ?? `sheet-${Date.now()}`,
      clientId,
      preferredShape: draft.preferredShape.trim(),
      preferredGelBrand: draft.preferredGelBrand.trim(),
      preferredGelShade: draft.preferredGelShade.trim(),
      nailPlateType: draft.nailPlateType.trim(),
      allergiesSensitivities: draft.allergiesSensitivities.trim(),
      lastServiceNotes: draft.lastServiceNotes.trim(),
      updatedAt: new Date().toISOString(),
    };
    previewTechnicalSheetsStore.set(clientId, saved);
    return saved;
  }

  const payloadData: Record<string, Json> = {
    preferred_shape: draft.preferredShape.trim() || null,
    preferred_gel_brand: draft.preferredGelBrand.trim() || null,
    preferred_gel_shade: draft.preferredGelShade.trim() || null,
    nail_plate_type: draft.nailPlateType.trim() || null,
    allergies_sensitivities: draft.allergiesSensitivities.trim() || null,
    last_service_notes: draft.lastServiceNotes.trim() || null,
  };

  const { data, error } = await client.rpc('admin_upsert_client_technical_sheet', {
    p_client_id: clientId,
    p_data: payloadData,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível salvar a ficha técnica da cliente.',
    );
  }

  const res = (data ?? {}) as Record<string, unknown>;
  if (res.ok === false) {
    throw new Error(
      typeof res.message === 'string'
        ? res.message
        : 'Falha ao salvar a ficha técnica.',
    );
  }

  return {
    id: typeof res.id === 'string' ? res.id : null,
    clientId,
    preferredShape: draft.preferredShape.trim(),
    preferredGelBrand: draft.preferredGelBrand.trim(),
    preferredGelShade: draft.preferredGelShade.trim(),
    nailPlateType: draft.nailPlateType.trim(),
    allergiesSensitivities: draft.allergiesSensitivities.trim(),
    lastServiceNotes: draft.lastServiceNotes.trim(),
    updatedAt:
      typeof res.updated_at === 'string'
        ? res.updated_at
        : new Date().toISOString(),
  };
}

/**
 * Busca mapa `client_id -> alergias/sensibilidades` para exibir alertas
 * compactos na Agenda sem consultas N+1.
 */
export async function fetchClientAllergyMap(
  clientIds: readonly string[],
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(
    new Set(clientIds.filter((id) => typeof id === 'string' && id.trim().length > 0)),
  );
  const result = new Map<string, string>();
  if (uniqueIds.length === 0) return result;

  const client = await resolveClient();
  if (!client) {
    for (const id of uniqueIds) {
      const sheet = previewTechnicalSheetsStore.get(id);
      if (sheet?.allergiesSensitivities.trim()) {
        result.set(id, sheet.allergiesSensitivities.trim());
      }
    }
    return result;
  }

  const { data, error } = await client
    .from('client_technical_sheets')
    .select('client_id, allergies_sensitivities')
    .in('client_id', uniqueIds)
    .not('allergies_sensitivities', 'is', null);

  if (error || !data) return result;

  for (const row of data) {
    const allergy =
      typeof row.allergies_sensitivities === 'string'
        ? row.allergies_sensitivities.trim()
        : '';
    if (allergy) {
      result.set(row.client_id, allergy);
    }
  }
  return result;
}

/**
 * Somente concluidos e cancelados explicitos saem da Gestao para Arquivos.
 * Vencidos, suspensos, reagendados, falta e nao comparecimento aguardando
 * decisao permanecem visiveis na grade, na posicao cronologica marcada.
 */

function buildPreviewAgendaGrid(
  startDate: string,
  endDate: string,
  livePreviewAppointments?: readonly AppointmentRecord[],
): AgendaGridResponse {
  const days: AgendaGridDay[] = [];
  const today = getLocalIsoDate();
  let cursor = startDate;
  let guard = 0;

  while (cursor <= endDate && guard < 14) {
    const [y, m, d] = cursor.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
    const isToday = cursor === today;
    const isTomorrow = cursor === shiftIsoDateByDays(today, 1);

    const availabilityPeriods: AgendaAvailabilityPeriod[] =
      dow === 0
        ? []
        : [
            { period_name: 'morning', start_time: '09:00', end_time: '12:00' },
            { period_name: 'afternoon', start_time: '13:30', end_time: '18:00' },
            { period_name: 'night', start_time: '19:00', end_time: '21:00' },
          ];

    let appointments: AgendaGridAppointmentItem[];
    if (Array.isArray(livePreviewAppointments)) {
      appointments = livePreviewAppointments
        .filter((apt) => {
          const st = String(apt.status ?? '').toLowerCase();
          return (
            apt.scheduledDate === cursor &&
            !isAppointmentFinalizedForArchive(st)
          );
        })
        .map((apt) => ({
          id: apt.id,
          client_id: apt.clientId ?? null,
          pre_registered_client_id: apt.preRegisteredClientId ?? null,
          client_name: apt.clientName?.trim() || 'Cliente',
          service_id: apt.serviceId ?? null,
          service_name: apt.serviceName || 'Atendimento',
          start_time: String(apt.startTime ?? '09:00').slice(0, 5),
          end_time: String(apt.endTime ?? '10:00').slice(0, 5),
          duration_minutes: Math.max(15, Number(apt.durationMinutes) || 60),
          price: Number(apt.price) || 0,
          status: apt.status,
          attendance_status: apt.attendanceStatus ?? 'pending',
          attendance_confirmed_at: apt.attendanceConfirmedAt ?? null,
          booking_code: apt.bookingCode ?? null,
          notes: apt.notes || null,
          rescheduled_from_id: apt.rescheduledFromId ?? null,
          previous_appointment_date: apt.previousAppointmentDate ?? null,
          previous_start_time: apt.previousStartTime ?? null,
          rescheduled_by_role: apt.rescheduledByRole ?? null,
        }))
        .sort((a, b) => a.start_time.localeCompare(b.start_time));
    } else {
      appointments = isToday
        ? [
            {
              id: 'grid-apt-1',
              client_id: 'preview-client-1',
              pre_registered_client_id: null,
              client_name: 'Camila Ferreira',
              service_id: 'svc-alongamento-gel',
              service_name: 'Alongamento em Gel Moldado',
              start_time: '09:00',
              end_time: '11:00',
              duration_minutes: 120,
              price: 180,
              status: 'confirmed',
              attendance_status: 'confirmed_by_client',
              attendance_confirmed_at: new Date().toISOString(),
              booking_code: 'MQ-2041',
              notes: 'Formato amendoado com folha de ouro.',
              rescheduled_from_id: 'grid-apt-prev-1',
              previous_appointment_date: shiftIsoDateByDays(today, -1),
              previous_start_time: '14:00',
              rescheduled_by_role: 'client',
            },
            {
              id: 'grid-apt-2',
              client_id: 'preview-client-001',
              pre_registered_client_id: null,
              client_name: 'Beatriz Almeida',
              service_id: 'svc-blindagem-nailart',
              service_name: 'Blindagem com Francesinha Dourada',
              start_time: '14:00',
              end_time: '15:15',
              duration_minutes: 75,
              price: 110,
              status: 'confirmed',
              attendance_status: 'pending',
              attendance_confirmed_at: null,
              booking_code: 'MQ-2042',
              notes: null,
            },
          ]
        : isTomorrow
          ? [
              {
                id: 'grid-apt-3',
                client_id: 'preview-client-1',
                pre_registered_client_id: null,
                client_name: 'Camila Ferreira',
                service_id: 'svc-pedicure-spa',
                service_name: 'Spa dos Pés e Esmaltação em Gel',
                start_time: '10:00',
                end_time: '11:00',
                duration_minutes: 60,
                price: 95,
                status: 'confirmed',
                attendance_status: 'reschedule_requested',
                attendance_confirmed_at: null,
                booking_code: 'MQ-2048',
                notes: 'Cliente solicitou reagendamento pelo lembrete 24h.',
              },
            ]
          : [];
    }

    const blockedTimes: AgendaBlockedItem[] = isTomorrow
      ? [
          {
            id: 'blk-preview-1',
            block_type: 'custom_slot',
            period_name: null,
            start_time: '16:00',
            end_time: '17:30',
            reason: 'Reposição de estoque de géis',
          },
        ]
      : [];

    const availableMinutes = dow === 0 ? 0 : 570;
    const occupiedMinutes = appointments.reduce(
      (sum, item) => sum + item.duration_minutes,
      0,
    );
    const occupancyPercent =
      availableMinutes > 0
        ? Math.min(100, Math.round((occupiedMinutes / availableMinutes) * 100))
        : 0;

    days.push({
      date: cursor,
      day_of_week: dow,
      availability_periods: availabilityPeriods,
      blocked_times: blockedTimes,
      appointments,
      appointments_count: appointments.length,
      waitlist_count: isToday ? 2 : isTomorrow ? 1 : 0,
      available_minutes: availableMinutes,
      occupied_minutes: occupiedMinutes,
      occupancy_percent: occupancyPercent,
    });

    cursor = shiftIsoDateByDays(cursor, 1);
    guard += 1;
  }

  return {
    ok: true,
    start_date: startDate,
    end_date: endDate,
    days,
  };
}

export async function fetchAdminAgendaGrid(
  startDate: string,
  endDate: string,
  livePreviewAppointments?: readonly AppointmentRecord[],
): Promise<AgendaGridResponse> {
  const client = await resolveClient();
  if (!client) {
    return buildPreviewAgendaGrid(startDate, endDate, livePreviewAppointments);
  }

  const { data, error } = await client.rpc('admin_get_agenda_grid', {
    p_start_date: startDate,
    p_end_date: endDate,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível carregar a grade da agenda.',
    );
  }

  const payload = (data ?? {}) as unknown as AgendaGridResponse;
  if (!payload || payload.ok === false || !Array.isArray(payload.days)) {
    throw new Error('Resposta inesperada ao consultar a grade da agenda.');
  }

  const studioToday = getStudioTodayYmd();

  return {
    ...payload,
    days: payload.days.map((day) => {
      const filteredApts: AgendaGridAppointmentItem[] =
        sortAppointmentsByScheduledDateTime(
          (Array.isArray(day.appointments) ? day.appointments : []).filter(
            (apt: AgendaGridAppointmentItem) =>
              !isAppointmentFinalizedForArchive(apt.status),
          ),
        );
      return {
        ...day,
        blocked_times:
          day.date < studioToday
            ? []
            : Array.isArray(day.blocked_times)
              ? day.blocked_times
              : [],
        appointments: filteredApts,
        appointments_count: filteredApts.length,
      };
    }),
  };
}

function buildPreviewMonthlyClosing(
  year: number,
  month: number,
): MonthlyClosingReport {
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ddLast = String(lastDay).padStart(2, '0');

  return {
    ok: true,
    year,
    month,
    period_label: `${mm}/${year}`,
    period_start: `${year}-${mm}-01`,
    period_end: `${year}-${mm}-${ddLast}`,
    studio_name: 'Mariane Quintiliano - Nail Designer',
    generated_at: new Date().toISOString(),
    totals: {
      total_income: 3840,
      total_services_income: 3490,
      total_manual_income: 350,
      total_expenses: 785.5,
      net_profit: 3054.5,
      total_pending: 290,
      appointments_completed_count: 24,
    },
    by_payment_method: [
      { method: 'pix', label: 'Pix', total: 2210, count: 14 },
      { method: 'card', label: 'Cartão', total: 890, count: 6 },
      { method: 'cash', label: 'Dinheiro', total: 390, count: 4 },
    ],
    expenses_by_category: [
      { category: 'Insumos e Géis', total: 485.5, count: 3 },
      { category: 'Energia e Espaço', total: 210, count: 1 },
      { category: 'Descartáveis e Esterilização', total: 90, count: 2 },
    ],
    ledger_rows: [
      {
        row_type: 'service_payment',
        flow: 'income',
        entry_id: 'pay-prev-1',
        date: `${year}-${mm}-05`,
        description: 'Alongamento em Gel Moldado',
        client_name: 'Camila Ferreira',
        category: 'Serviço',
        method: 'Pix',
        receipt_code: 'REC-2026-0101',
        appointment_id: 'apt-1',
        payment_id: 'pay-prev-1',
        amount: 180,
      },
      {
        row_type: 'service_payment',
        flow: 'income',
        entry_id: 'pay-prev-2',
        date: `${year}-${mm}-08`,
        description: 'Box Braids Longas com Acabamento',
        client_name: 'Larissa Souza',
        category: 'Serviço',
        method: 'Cartão',
        receipt_code: 'REC-2026-0104',
        appointment_id: 'apt-2',
        payment_id: 'pay-prev-2',
        amount: 320,
      },
      {
        row_type: 'manual_transaction',
        flow: 'expense',
        entry_id: 'tx-prev-1',
        date: `${year}-${mm}-10`,
        description: 'Reposição Gel Volia Classic Cover e Top Coat',
        client_name: null,
        category: 'Insumos e Géis',
        method: 'Caixa',
        receipt_code: null,
        appointment_id: null,
        payment_id: null,
        amount: 285.5,
      },
      {
        row_type: 'service_payment',
        flow: 'income',
        entry_id: 'pay-prev-3',
        date: `${year}-${mm}-12`,
        description: 'Blindagem com Francesinha Dourada',
        client_name: 'Beatriz Almeida',
        category: 'Serviço',
        method: 'Dinheiro',
        receipt_code: 'REC-2026-0109',
        appointment_id: 'apt-3',
        payment_id: 'pay-prev-3',
        amount: 110,
      },
    ],
  };
}

function normalizeMonthlyClosingReport(
  raw: unknown,
  year: number,
  month: number,
): MonthlyClosingReport {
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ddLast = String(lastDay).padStart(2, '0');
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawTotals =
    obj.totals && typeof obj.totals === 'object'
      ? (obj.totals as Record<string, unknown>)
      : {};
  const toMoney = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  };
  const toInt = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  };

  const byMethod = Array.isArray(obj.by_payment_method)
    ? obj.by_payment_method
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object'),
        )
        .map((item) => ({
          method: typeof item.method === 'string' ? item.method : 'other',
          label: typeof item.label === 'string' ? item.label : 'Outro',
          total: toMoney(item.total),
          count: toInt(item.count),
        }))
    : [];

  const expensesByCategory = Array.isArray(obj.expenses_by_category)
    ? obj.expenses_by_category
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object'),
        )
        .map((item) => ({
          category:
            typeof item.category === 'string' && item.category.trim()
              ? item.category.trim()
              : 'Geral',
          total: toMoney(item.total),
          count: toInt(item.count),
        }))
    : [];

  const ledgerRows = Array.isArray(obj.ledger_rows)
    ? obj.ledger_rows
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object'),
        )
        .map((row, idx) => ({
          row_type: (
            row.row_type === 'manual_transaction'
              ? 'manual_transaction'
              : 'service_payment'
          ) as 'service_payment' | 'manual_transaction',
          flow: (row.flow === 'expense' ? 'expense' : 'income') as
            | 'income'
            | 'expense',
          entry_id:
            typeof row.entry_id === 'string' && row.entry_id.trim()
              ? row.entry_id.trim()
              : `row-${idx}`,
          date:
            typeof row.date === 'string' && row.date.trim()
              ? row.date.slice(0, 10)
              : `${year}-${mm}-01`,
          description:
            typeof row.description === 'string' && row.description.trim()
              ? row.description.trim()
              : 'Lançamento',
          client_name:
            row.row_type === 'manual_transaction'
              ? (() => {
                  const candidate = resolveArchivedClientName(row, '');
                  return candidate || null;
                })()
              : resolveArchivedClientName(row, 'Cliente arquivado'),
          category:
            typeof row.category === 'string' && row.category.trim()
              ? row.category.trim()
              : 'Geral',
          method:
            typeof row.method === 'string' && row.method.trim()
              ? row.method.trim()
              : 'Caixa',
          receipt_code:
            typeof row.receipt_code === 'string' && row.receipt_code.trim()
              ? row.receipt_code.trim()
              : null,
          appointment_id:
            typeof row.appointment_id === 'string' && row.appointment_id.trim()
              ? row.appointment_id.trim()
              : null,
          payment_id:
            typeof row.payment_id === 'string' && row.payment_id.trim()
              ? row.payment_id.trim()
              : null,
          amount: toMoney(row.amount),
        }))
    : [];

  const totalServicesIncome = toMoney(rawTotals.total_services_income);
  const totalManualIncome = toMoney(rawTotals.total_manual_income);
  const totalIncome =
    rawTotals.total_income !== undefined && rawTotals.total_income !== null
      ? toMoney(rawTotals.total_income)
      : toMoney(totalServicesIncome + totalManualIncome);
  const totalExpenses = toMoney(rawTotals.total_expenses);
  const netProfit =
    rawTotals.net_profit !== undefined && rawTotals.net_profit !== null
      ? toMoney(rawTotals.net_profit)
      : toMoney(totalIncome - totalExpenses);

  return {
    ok: true,
    year: toInt(obj.year) || year,
    month: toInt(obj.month) || month,
    period_label:
      typeof obj.period_label === 'string' && obj.period_label.trim()
        ? obj.period_label.trim()
        : `${mm}/${year}`,
    period_start:
      typeof obj.period_start === 'string' && obj.period_start.trim()
        ? obj.period_start.slice(0, 10)
        : `${year}-${mm}-01`,
    period_end:
      typeof obj.period_end === 'string' && obj.period_end.trim()
        ? obj.period_end.slice(0, 10)
        : `${year}-${mm}-${ddLast}`,
    studio_name:
      typeof obj.studio_name === 'string' && obj.studio_name.trim()
        ? obj.studio_name.trim()
        : 'Mariane Quintiliano - Nail Designer',
    generated_at:
      typeof obj.generated_at === 'string' && obj.generated_at.trim()
        ? obj.generated_at
        : new Date().toISOString(),
    totals: {
      total_income: totalIncome,
      total_services_income: totalServicesIncome,
      total_manual_income: totalManualIncome,
      total_expenses: totalExpenses,
      net_profit: netProfit,
      total_pending: toMoney(rawTotals.total_pending),
      appointments_completed_count: toInt(
        rawTotals.appointments_completed_count,
      ),
    },
    by_payment_method: byMethod,
    expenses_by_category: expensesByCategory,
    ledger_rows: ledgerRows,
  };
}

export async function fetchAdminMonthlyClosing(
  year: number,
  month: number,
): Promise<MonthlyClosingReport> {
  const client = await resolveClient();
  if (!client) {
    return buildPreviewMonthlyClosing(year, month);
  }

  const { data, error } = await client.rpc('admin_get_monthly_closing', {
    p_year: year,
    p_month: month,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível gerar o fechamento mensal.',
    );
  }

  const rawPayload = (data ?? {}) as Record<string, unknown>;
  if (rawPayload.ok === false) {
    throw new Error('Dados do fechamento mensal indisponíveis no momento.');
  }

  return normalizeMonthlyClosingReport(rawPayload, year, month);
}

export interface AvailableClosingYears {
  readonly years: number[];
  readonly currentYear: number;
  readonly minYear: number;
  readonly maxYear: number;
}

const CLOSING_YEARS_CACHE_KEY = 'admin:closing-years';

/**
 * Anos disponíveis do fechamento mensal calculados no servidor com regra
 * inteligente: de setembro em diante o ano seguinte já é liberado.
 * Usa cache SWR + fallback local dinâmico idêntico (2028+ automático).
 */
export async function fetchAdminAvailableClosingYears(
  options?: { readonly force?: boolean },
): Promise<AvailableClosingYears> {
  const now = new Date();
  const currentYear = now.getFullYear();
  const fallbackYears = computeDynamicClosingYears(undefined, 2025, now);
  const localFallback: AvailableClosingYears = {
    years: fallbackYears,
    currentYear,
    minYear: fallbackYears[fallbackYears.length - 1] ?? 2025,
    maxYear: fallbackYears[0] ?? currentYear,
  };

  if (!options?.force) {
    const cached = getSmartCacheEntry<AvailableClosingYears>(
      CLOSING_YEARS_CACHE_KEY,
    );
    if (cached && !cached.stale && cached.data.years.length > 0) {
      return cached.data;
    }
  }

  const client = await resolveClient();
  if (!client) {
    setSmartCache(CLOSING_YEARS_CACHE_KEY, localFallback, { scope: 'user' });
    return localFallback;
  }

  const { data, error } = await client.rpc(
    'admin_get_available_closing_years',
  );
  if (error || !data || typeof data !== 'object') {
    return localFallback;
  }

  const raw = data as Record<string, unknown>;
  const serverYears = Array.isArray(raw.years)
    ? raw.years
        .map((y) => (typeof y === 'number' ? y : Number(y)))
        .filter((y) => Number.isFinite(y))
    : [];
  const serverMinYear =
    typeof raw.min_year === 'number' ? raw.min_year : undefined;
  const mergedYears = computeDynamicClosingYears(
    serverYears,
    serverMinYear,
    now,
  );

  const resolved: AvailableClosingYears = {
    years: mergedYears,
    currentYear:
      typeof raw.current_year === 'number' ? raw.current_year : currentYear,
    minYear: mergedYears[mergedYears.length - 1] ?? localFallback.minYear,
    maxYear: mergedYears[0] ?? localFallback.maxYear,
  };

  setSmartCache(CLOSING_YEARS_CACHE_KEY, resolved, { scope: 'user' });
  return resolved;
}
