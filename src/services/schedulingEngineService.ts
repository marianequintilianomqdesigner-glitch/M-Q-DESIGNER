import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  type TypedSupabaseClient,
} from '../lib/supabase';
import type {
  AppointmentBookingOrigin,
  AppointmentLifecycleStatus,
  Json,
  ServicePeriod,
} from '../types/database';
import {
  normalizeDayScheduleDetailedRpc,
  type DetailedDaySchedulePayload,
  type DetailedScheduleSlot,
} from '../utils/studioChannelsAndSchedule';
import {
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
  SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS,
} from '../utils/scheduleBlockRules';
import { invalidateSmartCache, setSmartCache } from '../store/smartDataCache';

/**
 * Camada de conexão única entre Frontend/Backend e o motor transacional de
 * agendamentos (Etapa 4).
 *
 * Toda escrita passa pelas RPCs do banco, que aplicam pg_advisory_xact_lock,
 * revalidam disponibilidade e registram histórico + notificações. Nenhuma
 * regra de concorrência deve ser duplicada aqui: este módulo é apenas o
 * contrato tipado para `supabase.rpc(...)`.
 *
 * Documentação: docs/MOTOR_AGENDAMENTOS.md
 * Migration: supabase/migrations/20261208000000_etapa4_motor_agendamentos.sql
 */

export interface EngineSlot {
  readonly startTime: string; // HH:MM
  readonly endTime: string; // HH:MM
  readonly period: ServicePeriod;
}

export type EngineResultCode =
  | 'created'
  | 'cancelled_in_time'
  | 'deadline_expired'
  | 'slot_taken'
  | 'blocked'
  | 'outside_availability'
  | 'invalid_parameters'
  | 'invalid_date'
  | 'invalid_time'
  | 'invalid_origin'
  | 'invalid_status'
  | 'past_time'
  | 'service_not_found'
  | 'not_found'
  | 'forbidden'
  | 'not_eligible'
  | 'already_rebooked'
  | 'closed_day'
  | 'outside_working_hours'
  | 'unknown';

export interface EngineResult {
  readonly ok: boolean;
  readonly code: EngineResultCode;
  readonly message: string;
  readonly appointmentId?: string;
  readonly bookingCode?: string;
  readonly status?: AppointmentLifecycleStatus;
  readonly bookingOrigin?: AppointmentBookingOrigin;
  readonly rescheduledFromId?: string | null;
  readonly priceSnapshot?: number;
  readonly cancellationLimitHours?: number;
  readonly suggestQueue: boolean;
  readonly raw: Json;
}

export interface CreateAppointmentInput {
  readonly clientId: string;
  readonly serviceId: string;
  readonly appointmentDate: string; // YYYY-MM-DD
  readonly startTime: string; // HH:MM
  readonly notes?: string;
  readonly bookingOrigin?: AppointmentBookingOrigin;
  readonly rescheduledFromId?: string | null;
}

export interface BookFromQueueInput {
  readonly clientId: string;
  readonly previousAppointmentId: string;
  readonly serviceId: string;
  readonly appointmentDate: string; // YYYY-MM-DD
  readonly startTime: string; // HH:MM
  readonly notes?: string;
}

async function resolveClient(): Promise<TypedSupabaseClient> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    throw new Error(
      'Supabase não configurado. Defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.',
    );
  }
  return client;
}

function normalizeTime(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  return raw.slice(0, 5);
}

function toJsonRecord(value: Json | null | undefined): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapResult(value: Json | null | undefined): EngineResult {
  const record = toJsonRecord(value);
  const code = typeof record.code === 'string' ? record.code : 'unknown';
  const status =
    typeof record.status === 'string'
      ? (record.status as AppointmentLifecycleStatus)
      : undefined;
  const origin =
    typeof record.booking_origin === 'string'
      ? (record.booking_origin as AppointmentBookingOrigin)
      : undefined;

  return {
    ok: record.ok === true,
    code: code as EngineResultCode,
    message:
      typeof record.message === 'string'
        ? record.message
        : 'Não foi possível concluir a operação de agendamento.',
    appointmentId:
      typeof record.appointment_id === 'string'
        ? record.appointment_id
        : undefined,
    bookingCode:
      typeof record.booking_code === 'string' ? record.booking_code : undefined,
    status,
    bookingOrigin: origin,
    rescheduledFromId:
      typeof record.rescheduled_from_id === 'string'
        ? record.rescheduled_from_id
        : null,
    priceSnapshot:
      typeof record.price_snapshot === 'number'
        ? record.price_snapshot
        : typeof record.price_snapshot === 'string'
          ? Number(record.price_snapshot)
          : undefined,
    cancellationLimitHours:
      typeof record.cancellation_limit_hours === 'number'
        ? record.cancellation_limit_hours
        : undefined,
    suggestQueue: record.suggest_queue === true,
    raw: value ?? null,
  };
}

/**
 * RPC get_available_slots(p_date, p_service_id)
 * Retorna os intervalos exatos reserváveis após deduzir reservas ativas,
 * bloqueios e períodos inativos. É pública (pode ser chamada sem sessão).
 */
export async function fetchAvailableSlots(
  date: string,
  serviceId: string,
): Promise<EngineSlot[]> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('get_available_slots', {
    p_date: date,
    p_service_id: serviceId,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível consultar a disponibilidade.',
    );
  }

  return (data ?? []).map((row) => ({
    startTime: normalizeTime(row.start_time),
    endTime: normalizeTime(row.end_time),
    period: row.period,
  }));
}

/**
 * RPC create_appointment(...)
 * Cria a reserva confirmada sob lock transacional por data e grava
 * notification_events. `ok=false` com code 'slot_taken' significa corrida
 * perdida: basta recarregar os slots e oferecer outro horário.
 */
export async function createAppointmentBooking(
  input: CreateAppointmentInput,
): Promise<EngineResult> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('create_appointment', {
    p_client_id: input.clientId,
    p_service_id: input.serviceId,
    p_appointment_date: input.appointmentDate,
    p_start_time: input.startTime,
    p_notes: input.notes ?? null,
    p_booking_origin: input.bookingOrigin ?? 'standard',
    p_rescheduled_from_id: input.rescheduledFromId ?? null,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível concluir a reserva.');
  }

  return mapResult(data);
}

/**
 * RPC cancel_appointment_with_deadline_check(p_appointment_id, p_client_id, p_reason)
 *
 * - ok=true  -> cancelled_in_time (dentro do prazo)
 * - ok=false -> deadline_expired (prazo expirado) + suggestQueue=true.
 *   A reserva passa a 'missed_deadline' e fica elegível para a fila.
 *
 * `reason` (opcional) é persistido em appointments.cancellation_reason e no
 * histórico de status, dentro da mesma transação. Deixe vazio para usar o
 * texto padrão do banco.
 */
export async function cancelAppointmentWithDeadlineCheck(
  appointmentId: string,
  clientId: string,
  reason?: string,
): Promise<EngineResult> {
  const client = await resolveClient();
  const { data, error } = await client.rpc(
    'cancel_appointment_with_deadline_check',
    {
      p_appointment_id: appointmentId,
      p_client_id: clientId,
      p_reason: reason?.trim() ? reason.trim() : null,
    },
  );

  if (error) {
    throw new Error(error.message || 'Não foi possível cancelar a reserva.');
  }

  return mapResult(data);
}

/**
 * RPC book_from_missed_deadline_queue(...)
 * Formaliza a nova reserva com booking_origin='missed_deadline_queue' e
 * rescheduled_from_id apontando para a reserva anterior perdida.
 */
export async function bookFromMissedDeadlineQueue(
  input: BookFromQueueInput,
): Promise<EngineResult> {
  const client = await resolveClient();
  const { data, error } = await client.rpc('book_from_missed_deadline_queue', {
    p_client_id: input.clientId,
    p_previous_appointment_id: input.previousAppointmentId,
    p_service_id: input.serviceId,
    p_appointment_date: input.appointmentDate,
    p_start_time: input.startTime,
    p_notes: input.notes ?? null,
  });

  if (error) {
    throw new Error(
      error.message || 'Não foi possível reagendar pela fila de prazo perdido.',
    );
  }

  return mapResult(data);
}

/** Histórico de status de uma reserva (staff ou dono da reserva, via RLS). */
export async function fetchAppointmentStatusHistory(appointmentId: string) {
  const client = await resolveClient();
  const { data, error } = await client
    .from('appointment_status_history')
    .select('id, appointment_id, old_status, new_status, changed_by, reason, created_at')
    .eq('appointment_id', appointmentId)
    .order('created_at', { ascending: true })
    .limit(100);

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar o histórico.');
  }

  return data ?? [];
}

/** Eventos de notificação do painel (RLS restringe a owner/admin). */
export async function fetchNotificationEvents(limit = 30) {
  const client = await resolveClient();
  const { data, error } = await client
    .from('notification_events')
    .select('id, recipient_role, event_type, title, message, metadata, is_read, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar as notificações.');
  }

  return data ?? [];
}

/** Marca um evento de notificação como lido. */
export async function markNotificationEventRead(eventId: string): Promise<void> {
  const client = await resolveClient();
  const { error } = await client
    .from('notification_events')
    .update({ is_read: true })
    .eq('id', eventId);

  if (error) {
    throw new Error(error.message || 'Não foi possível atualizar a notificação.');
  }
}

/** Períodos de disponibilidade configurados (público). */
export async function fetchAvailabilityPeriods() {
  const client = await resolveClient();
  const { data, error } = await client
    .from('availability_periods')
    .select('id, day_of_week, period_name, start_time, end_time, is_active')
    .order('day_of_week', { ascending: true })
    .order('start_time', { ascending: true });

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar os períodos.');
  }

  return data ?? [];
}

export interface RawBlockedTimeEngineRow {
  readonly id: string;
  readonly block_type: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly period_name: string | null;
  readonly start_time: string | null;
  readonly end_time: string | null;
  readonly reason: string | null;
  readonly created_by?: string | null;
}

/**
 * Bloqueios de agenda ativos via RPC oficial `admin_list_schedule_blocks_fast()`.
 * A RPC remove bloqueios com data encerrada no servidor antes de listar e retorna
 * `deleted_expired_count` + `studio_today`. Caso bloqueios vencidos tenham sido removidos,
 * invalida os caches de agenda/slots no smartDataCache.
 */
export async function fetchBlockedTimes(): Promise<RawBlockedTimeEngineRow[]> {
  const client = await resolveClient();

  try {
    const { data: rpcData, error: rpcError } = await client.rpc(
      'admin_list_schedule_blocks_fast',
    );
    if (!rpcError && rpcData && typeof rpcData === 'object') {
      const payload = rpcData as {
        readonly studio_today?: string | null;
        readonly deleted_expired_count?: number | null;
        readonly blocks?: readonly RawBlockedTimeEngineRow[];
        readonly blocked_times?: readonly RawBlockedTimeEngineRow[];
        readonly items?: readonly RawBlockedTimeEngineRow[];
      };
      const studioToday = getStudioTodayYmd(payload.studio_today);
      const rawRows = Array.isArray(payload.blocks)
        ? payload.blocks
        : Array.isArray(payload.blocked_times)
          ? payload.blocked_times
          : Array.isArray(payload.items)
            ? payload.items
            : [];
      const activeRows = filterActiveScheduleBlocks(rawRows, studioToday);
      const deletedCount = Number(payload.deleted_expired_count ?? 0);

      setSmartCache('schedule_blocks', activeRows, {
        realtimeTables: ['blocked_times'],
      });
      if (Number.isFinite(deletedCount) && deletedCount > 0) {
        invalidateSmartCache([...SCHEDULE_BLOCK_CACHE_INVALIDATION_KEYS], {
          backgroundRefresh: true,
        });
      }
      return activeRows;
    }
  } catch {
    // Fallback seguro para leitura direta filtrada pelo dia atual do estúdio
  }

  const studioToday = getStudioTodayYmd();
  const { data, error } = await client
    .from('blocked_times')
    .select(
      'id, block_type, start_date, end_date, period_name, start_time, end_time, reason, created_by',
    )
    .gte('end_date', studioToday)
    .order('start_date', { ascending: true })
    .limit(200);

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar os bloqueios.');
  }

  const activeRows = filterActiveScheduleBlocks(
    (data ?? []) as RawBlockedTimeEngineRow[],
    studioToday,
  );
  setSmartCache('schedule_blocks', activeRows, {
    realtimeTables: ['blocked_times'],
  });
  return activeRows;
}

/**
 * RPC `get_day_schedule_slots_detailed(p_date, p_service_id)`
 * Retorna slots detalhados com status explícito:
 * `available` | `booked` | `blocked` | `past`, além de `isFullDayBlocked` e `fullDayBlockReason`.
 */
export async function fetchDayScheduleSlotsDetailed(
  date: string,
  serviceId?: string | null,
): Promise<DetailedDaySchedulePayload | null> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) {
    if (!import.meta.env.DEV) return null;
    const studioToday = getStudioTodayYmd();
    if (date < studioToday) {
      return {
        date,
        isPastDate: true,
        isFullDayBlocked: false,
        fullDayBlockReason: null,
        isClosedDay: false,
        closedReason: null,
        slots: [],
      };
    }
    // Preview local: demonstra um horário bloqueado em vermelho (12:00 às 13:00)
    // para validação visual do painel de detalhes de bloqueio em datas de hoje/futuras.
    const previewBlockedSlot: DetailedScheduleSlot = {
      startTime: '12:00',
      endTime: '13:00',
      period: 'morning',
      status: 'blocked',
      blockReason: 'Intervalo reservado pela profissional (almoço e esterilização)',
      blockType: 'time_range',
    };
    return {
      date,
      isPastDate: false,
      isFullDayBlocked: false,
      fullDayBlockReason: null,
      isClosedDay: false,
      closedReason: null,
      slots: [previewBlockedSlot],
    };
  }

  try {
    const { data, error } = await client.rpc('get_day_schedule_slots_detailed', {
      p_date: date,
      p_service_id: serviceId ?? null,
    });
    if (error || !data) {
      return null;
    }
    return normalizeDayScheduleDetailedRpc(data, date);
  } catch {
    return null;
  }
}
