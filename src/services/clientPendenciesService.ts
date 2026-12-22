import {
  SafeSupabaseCallError,
  safeSupabaseRpc,
} from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';

/**
 * Portal da cliente para pendências por horário final.
 *
 * Espelha exatamente o contrato do banco:
 * - `client_list_pendencies_fast()` devolve somente dados do agendamento,
 *   sem nenhum campo financeiro (preço, pagamento, caixa ou valor).
 * - Dentro do prazo dinâmico do estúdio: `allowed_actions` traz
 *   `reschedule` e `cancel`.
 * - Após o prazo: `allowed_actions` traz apenas `delete`, que chama
 *   `client_delete_expired_pendency(uuid)` para excluir com snapshot.
 */

export type ClientPendencyAllowedAction = 'reschedule' | 'cancel' | 'delete';

export interface ClientPendencyFastItem {
  readonly appointmentId: string;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly period: string | null;
  readonly status: string;
  readonly suspendedAt: string | null;
  readonly deadlineHours: number;
  readonly deadlineAt: string | null;
  readonly isDeadlineExpired: boolean;
  readonly remainingSeconds: number;
  readonly allowedActions: readonly ClientPendencyAllowedAction[];
  readonly statusMessage: string;
  readonly hasPendingRescheduleRequest: boolean;
}

export interface ClientPendenciesFastResult {
  readonly items: readonly ClientPendencyFastItem[];
  readonly openCount: number;
  readonly deadlineHours: number;
  readonly serverTime: string | null;
}

export interface DeleteExpiredClientPendencyResult {
  readonly deleted: boolean;
  readonly code?: string;
  readonly message: string;
  readonly appointmentId?: string;
  readonly deadlineAt?: string | null;
}

const EMPTY_RESULT: ClientPendenciesFastResult = {
  items: [],
  openCount: 0,
  deadlineHours: 24,
  serverTime: null,
};

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseAllowedActions(value: unknown): ClientPendencyAllowedAction[] {
  if (!Array.isArray(value)) return [];
  const allowed: ClientPendencyAllowedAction[] = [];
  for (const entry of value) {
    if (entry === 'reschedule' || entry === 'cancel' || entry === 'delete') {
      allowed.push(entry);
    }
  }
  return allowed;
}

function parseItem(row: Record<string, unknown>): ClientPendencyFastItem | null {
  const appointmentId = asString(row.appointment_id);
  if (!appointmentId) return null;
  return {
    appointmentId,
    serviceId: asString(row.service_id),
    serviceName: asString(row.service_name) ?? 'Atendimento',
    appointmentDate: asString(row.appointment_date),
    startTime: asString(row.start_time),
    endTime: asString(row.end_time),
    period: asString(row.period),
    status: asString(row.status) ?? 'suspended',
    suspendedAt: asString(row.suspended_at),
    deadlineHours:
      typeof row.deadline_hours === 'number' ? row.deadline_hours : 24,
    deadlineAt: asString(row.deadline_at),
    isDeadlineExpired: row.is_deadline_expired === true,
    remainingSeconds:
      typeof row.remaining_seconds === 'number' ? row.remaining_seconds : 0,
    allowedActions: parseAllowedActions(row.allowed_actions),
    statusMessage:
      asString(row.status_message) ??
      'Agendamento suspenso após o horário marcado.',
    hasPendingRescheduleRequest: row.has_pending_reschedule_request === true,
  };
}

async function hasActiveSession(): Promise<boolean> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) return false;
  const { data } = await client.auth.getSession();
  return Boolean(data.session?.access_token);
}

export async function fetchClientPendenciesFast(
  sessionToken?: string | null,
): Promise<ClientPendenciesFastResult> {
  if (!sessionToken && !(await hasActiveSession())) {
    return EMPTY_RESULT;
  }

  try {
    const data = await safeSupabaseRpc<Record<string, unknown>>(
      'client_list_pendencies_fast',
      {},
      { requireSession: true, emitSessionExpiredOnFail: false },
    );
    if (!data || typeof data !== 'object') return EMPTY_RESULT;

    const rawItems = Array.isArray(data.items)
      ? (data.items as Record<string, unknown>[])
      : [];
    const items = rawItems
      .map(parseItem)
      .filter((item): item is ClientPendencyFastItem => Boolean(item));

    return {
      items,
      openCount:
        typeof data.open_count === 'number' ? data.open_count : items.length,
      deadlineHours:
        typeof data.deadline_hours === 'number' ? data.deadline_hours : 24,
      serverTime: asString(data.server_time),
    };
  } catch (err) {
    if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
      throw err;
    }
    return EMPTY_RESULT;
  }
}

export async function deleteExpiredClientPendency(
  appointmentId: string,
): Promise<DeleteExpiredClientPendencyResult> {
  if (!appointmentId) {
    return {
      deleted: false,
      code: 'not_found',
      message: 'Agendamento não encontrado.',
    };
  }

  const data = await safeSupabaseRpc<Record<string, unknown>>(
    'client_delete_expired_pendency',
    { p_appointment_id: appointmentId },
    { requireSession: true, emitSessionExpiredOnFail: true },
  );

  return {
    deleted: data?.deleted === true,
    code: asString(data?.code) ?? undefined,
    message:
      asString(data?.message) ??
      (data?.deleted === true
        ? 'Pendência excluída com sucesso. Você já pode solicitar um novo agendamento.'
        : 'Não foi possível excluir esta pendência agora.'),
    appointmentId: asString(data?.appointment_id) ?? appointmentId,
    deadlineAt: asString(data?.deadline_at),
  };
}
