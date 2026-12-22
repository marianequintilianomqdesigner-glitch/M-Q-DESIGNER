import {
  SafeSupabaseCallError,
  safeSupabaseRpc,
} from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import {
  getSmartCacheEntry,
  invalidateSmartCache,
  setSmartCache,
} from '../store/smartDataCache';
import { triggerBotWorker } from './botService';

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

export const CLIENT_PENDENCIES_CACHE_KEY = 'client_pendencies';
export const BOOT_OPEN_PENDENCIES_COUNT_KEY = 'boot:open_pendencies_count';
export const BOOT_UNREAD_NOTIFICATIONS_COUNT_KEY =
  'boot:unread_notifications_count';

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
  readonly clientSnoozedUntil?: string | null;
  readonly clientSnoozeCount?: number;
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

function buildDevPreviewPendencies(): ClientPendencyFastItem[] {
  const now = Date.now();
  const todayIso = new Date(now).toISOString().slice(0, 10);
  const yesterdayIso = new Date(now - 30 * 3600 * 1000).toISOString().slice(0, 10);
  const deadlineFuture = new Date(now + 18 * 3600 * 1000).toISOString();
  const deadlinePast = new Date(now - 6 * 3600 * 1000).toISOString();

  return [
    {
      appointmentId: 'preview-pendency-active-001',
      serviceId: 'svc-fibra-vidro',
      serviceName: 'Aplicação de Fibra de Vidro Mãos',
      appointmentDate: todayIso,
      startTime: '14:30',
      endTime: '16:30',
      period: 'afternoon',
      status: 'suspended',
      suspendedAt: new Date(now - 6 * 3600 * 1000).toISOString(),
      deadlineHours: 24,
      deadlineAt: deadlineFuture,
      isDeadlineExpired: false,
      remainingSeconds: 18 * 3600,
      allowedActions: ['reschedule', 'cancel'],
      statusMessage:
        'Seu atendimento passou do horário final. Você ainda está dentro do prazo de 24h configurado pelo estúdio para reagendar ou cancelar.',
      hasPendingRescheduleRequest: false,
    },
    {
      appointmentId: 'preview-pendency-expired-002',
      serviceId: 'svc-manutencao-gel',
      serviceName: 'Manutenção em Gel',
      appointmentDate: yesterdayIso,
      startTime: '09:00',
      endTime: '10:30',
      period: 'morning',
      status: 'suspended',
      suspendedAt: new Date(now - 30 * 3600 * 1000).toISOString(),
      deadlineHours: 24,
      deadlineAt: deadlinePast,
      isDeadlineExpired: true,
      remainingSeconds: 0,
      allowedActions: ['delete'],
      statusMessage:
        'Você perdeu o prazo configurado pelo estúdio. Exclua esta pendência e solicite um novo agendamento.',
      hasPendingRescheduleRequest: false,
    },
  ];
}

let devPreviewPendenciesStore: ClientPendencyFastItem[] | null = null;

function getDevPreviewStore(): ClientPendencyFastItem[] {
  if (!devPreviewPendenciesStore) {
    devPreviewPendenciesStore = buildDevPreviewPendencies();
  }
  return devPreviewPendenciesStore;
}

export function resetDevPreviewClientPendencies(): void {
  devPreviewPendenciesStore = null;
}

function isDevPreviewMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (!import.meta.env.DEV) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const previewRole = params.get('previewRole');
    return previewRole === 'client' || !getSupabaseClient();
  } catch {
    return false;
  }
}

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
    clientSnoozedUntil: asString(row.client_snoozed_until),
    clientSnoozeCount:
      typeof row.client_snooze_count === 'number' ? row.client_snooze_count : 0,
  };
}

async function hasActiveSession(): Promise<boolean> {
  const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
  if (!client) return false;
  const { data } = await client.auth.getSession();
  return Boolean(data.session?.access_token);
}

export function syncClientPendenciesCache(
  result: ClientPendenciesFastResult,
): void {
  setSmartCache(CLIENT_PENDENCIES_CACHE_KEY, result, {
    realtimeTables: ['appointments', 'admin_pendencies', 'appointment_renewal_requests'],
  });
  setSmartCache(BOOT_OPEN_PENDENCIES_COUNT_KEY, result.openCount, {
    realtimeTables: ['appointments', 'admin_pendencies', 'appointment_renewal_requests'],
  });
}

export function removeClientPendencyOptimistically(
  appointmentId: string,
): void {
  const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
  );
  if (cached?.data) {
    const nextItems = cached.data.items.filter(
      (item) => item.appointmentId !== appointmentId,
    );
    syncClientPendenciesCache({
      ...cached.data,
      items: nextItems,
      openCount: nextItems.length,
    });
  } else {
    const currentCount =
      getSmartCacheEntry<number>(BOOT_OPEN_PENDENCIES_COUNT_KEY)?.data ?? 0;
    setSmartCache(
      BOOT_OPEN_PENDENCIES_COUNT_KEY,
      Math.max(0, currentCount - 1),
    );
  }
}

export function markClientPendencyRescheduleRequestedOptimistically(
  appointmentId: string,
): void {
  if (devPreviewPendenciesStore) {
    devPreviewPendenciesStore = devPreviewPendenciesStore.map((item) =>
      item.appointmentId === appointmentId
        ? { ...item, hasPendingRescheduleRequest: true }
        : item,
    );
  }
  const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
  );
  if (cached?.data) {
    syncClientPendenciesCache({
      ...cached.data,
      items: cached.data.items.map((item) =>
        item.appointmentId === appointmentId
          ? { ...item, hasPendingRescheduleRequest: true }
          : item,
      ),
    });
  }
}

export async function fetchClientPendenciesFast(
  sessionToken?: string | null,
): Promise<ClientPendenciesFastResult> {
  if (!sessionToken && !(await hasActiveSession())) {
    if (isDevPreviewMode()) {
      const items = getDevPreviewStore();
      const result: ClientPendenciesFastResult = {
        items,
        openCount: items.length,
        deadlineHours: 24,
        serverTime: new Date().toISOString(),
      };
      syncClientPendenciesCache(result);
      return result;
    }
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

    const result: ClientPendenciesFastResult = {
      items,
      openCount:
        typeof data.open_count === 'number' ? data.open_count : items.length,
      deadlineHours:
        typeof data.deadline_hours === 'number' ? data.deadline_hours : 24,
      serverTime: asString(data.server_time),
    };
    syncClientPendenciesCache(result);
    return result;
  } catch (err) {
    if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
      throw err;
    }
    return EMPTY_RESULT;
  }
}

export async function snoozeClientPendency(
  appointmentId: string,
): Promise<{ readonly clientSnoozedUntil: string | null }> {
  const data = await safeSupabaseRpc<Record<string, unknown>>(
    'client_snooze_pendency',
    { p_appointment_id: appointmentId },
    { requireSession: true, emitSessionExpiredOnFail: false },
  );
  triggerBotWorker(null, 5);
  return {
    clientSnoozedUntil:
      typeof data?.client_snoozed_until === 'string'
        ? data.client_snoozed_until
        : null,
  };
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

  if (!(await hasActiveSession()) && isDevPreviewMode()) {
    devPreviewPendenciesStore = getDevPreviewStore().filter(
      (item) => item.appointmentId !== appointmentId,
    );
    removeClientPendencyOptimistically(appointmentId);
    invalidateSmartCache(
      [
        'client_pendencies',
        'appointments',
        'client:appointments',
        'client:dashboard',
        'notifications',
        'client_notifications',
        'boot',
      ],
      { backgroundRefresh: true },
    );
    return {
      deleted: true,
      code: 'deleted',
      message:
        'Pendência excluída. Você já pode solicitar um novo agendamento.',
      appointmentId,
      deadlineAt: null,
    };
  }

  const data = await safeSupabaseRpc<Record<string, unknown>>(
    'client_delete_expired_pendency',
    { p_appointment_id: appointmentId },
    { requireSession: true, emitSessionExpiredOnFail: true },
  );

  const deleted = data?.deleted === true;
  if (deleted) {
    removeClientPendencyOptimistically(appointmentId);
    invalidateSmartCache(
      [
        'client_pendencies',
        'appointments',
        'client:appointments',
        'client:dashboard',
        'notifications',
        'client_notifications',
        'boot',
      ],
      { backgroundRefresh: true },
    );
    triggerBotWorker();
  }

  return {
    deleted,
    code: asString(data?.code) ?? undefined,
    message:
      asString(data?.message) ??
      (deleted
        ? 'Pendência excluída. Você já pode solicitar um novo agendamento.'
        : 'Não foi possível excluir esta pendência agora.'),
    appointmentId: asString(data?.appointment_id) ?? appointmentId,
    deadlineAt: asString(data?.deadline_at),
  };
}
