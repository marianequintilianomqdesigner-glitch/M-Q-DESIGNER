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
import {
  resolveAppointmentTimeRange,
  sanitizePendencyMessageTimeRange,
} from '../utils/appointmentTimeRange';
import { triggerBotWorker } from './botService';

/**
 * Portal da cliente para pendências por horário final.
 *
 * Espelha exatamente o contrato do banco:
 * - `client_list_pendencies_fast()` devolve somente dados do agendamento,
 *   sem nenhum campo financeiro (preço, pagamento, caixa ou valor).
 * - `items`: todas as pendências em aberto (incluindo adiadas por 24h).
 * - `modal_items`: apenas pendências elegíveis para o modal automático
 *   (`client_snoozed_until IS NULL OR client_snoozed_until <= now()`).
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
  readonly pendencyId?: string | null;
  readonly serviceId: string | null;
  readonly serviceName: string;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly timeRangeLabel?: string;
  readonly durationMinutes: number | null;
  readonly period: string | null;
  readonly status: string;
  readonly suspendedAt: string | null;
  readonly serviceEndAt?: string | null;
  readonly deadlineHours: number;
  readonly deadlineAt: string | null;
  readonly isDeadlineExpired: boolean;
  readonly remainingSeconds: number;
  readonly allowedActions: readonly ClientPendencyAllowedAction[];
  readonly statusTitle?: string;
  readonly statusMessage: string;
  readonly hasPendingRescheduleRequest: boolean;
  readonly clientSnoozedUntil?: string | null;
  readonly clientSnoozeCount?: number;
  readonly isSnoozed?: boolean;
  readonly shouldShowModal?: boolean;
}

export interface ClientPendenciesFastResult {
  readonly items: readonly ClientPendencyFastItem[];
  readonly modalItems: readonly ClientPendencyFastItem[];
  readonly openCount: number;
  readonly modalCount: number;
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

export interface SnoozeClientPendenciesResult {
  readonly ok: boolean;
  readonly snoozedCount: number;
  readonly clientSnoozedUntil: string | null;
}

const EMPTY_RESULT: ClientPendenciesFastResult = {
  items: [],
  modalItems: [],
  openCount: 0,
  modalCount: 0,
  deadlineHours: 24,
  serverTime: null,
};

export function isClientPendencySnoozedNow(
  item: Pick<ClientPendencyFastItem, 'clientSnoozedUntil' | 'isSnoozed'>,
  nowMs = Date.now(),
): boolean {
  if (item.clientSnoozedUntil) {
    const untilMs = Date.parse(item.clientSnoozedUntil);
    return Number.isFinite(untilMs) && untilMs > nowMs;
  }
  return item.isSnoozed === true;
}

function buildDevPreviewPendencies(): ClientPendencyFastItem[] {
  const now = Date.now();
  const todayIso = new Date(now).toISOString().slice(0, 10);
  const yesterdayIso = new Date(now - 30 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const deadlineFuture = new Date(now + 18 * 3600 * 1000).toISOString();
  const deadlinePast = new Date(now - 6 * 3600 * 1000).toISOString();
  const suspendedRecent = new Date(now - 6 * 3600 * 1000).toISOString();
  const suspendedOld = new Date(now - 30 * 3600 * 1000).toISOString();

  return [
    {
      appointmentId: 'preview-pendency-active-001',
      pendencyId: 'preview-admin-pend-001',
      serviceId: 'svc-fibra-vidro',
      serviceName: 'Aplicação de Fibra de Vidro Mãos',
      appointmentDate: todayIso,
      startTime: '14:30',
      endTime: '16:30',
      durationMinutes: 120,
      period: 'afternoon',
      status: 'suspended',
      suspendedAt: suspendedRecent,
      serviceEndAt: suspendedRecent,
      deadlineHours: 24,
      deadlineAt: deadlineFuture,
      isDeadlineExpired: false,
      remainingSeconds: 18 * 3600,
      allowedActions: ['reschedule', 'cancel'],
      statusTitle: 'Agendamento Suspenso',
      statusMessage:
        'Seu atendimento passou do horário final. Você ainda está dentro do prazo de 24h configurado pelo estúdio para reagendar ou cancelar.',
      hasPendingRescheduleRequest: false,
      clientSnoozedUntil: null,
      clientSnoozeCount: 0,
      isSnoozed: false,
      shouldShowModal: true,
    },
    {
      appointmentId: 'preview-pendency-expired-002',
      pendencyId: 'preview-admin-pend-002',
      serviceId: 'svc-manutencao-gel',
      serviceName: 'Manutenção em Gel',
      appointmentDate: yesterdayIso,
      startTime: '09:00',
      endTime: '10:30',
      durationMinutes: 60,
      period: 'morning',
      status: 'suspended',
      suspendedAt: suspendedOld,
      serviceEndAt: suspendedOld,
      deadlineHours: 24,
      deadlineAt: deadlinePast,
      isDeadlineExpired: true,
      remainingSeconds: 0,
      allowedActions: ['delete'],
      statusTitle: 'Prazo Encerrado',
      statusMessage:
        'Você perdeu o prazo configurado pelo estúdio. Exclua esta pendência e solicite um novo agendamento.',
      hasPendingRescheduleRequest: false,
      clientSnoozedUntil: null,
      clientSnoozeCount: 0,
      isSnoozed: false,
      shouldShowModal: true,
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

function parseItem(
  row: Record<string, unknown>,
  nowMs: number,
): ClientPendencyFastItem | null {
  const appointmentId = asString(row.appointment_id ?? row.appointmentId);
  if (!appointmentId) return null;

  const clientSnoozedUntil = asString(
    row.client_snoozed_until ?? row.clientSnoozedUntil,
  );
  const snoozedByDate = Boolean(
    clientSnoozedUntil && Date.parse(clientSnoozedUntil) > nowMs,
  );
  const isSnoozed =
    typeof (row.is_snoozed ?? row.isSnoozed) === 'boolean'
      ? Boolean(row.is_snoozed ?? row.isSnoozed) &&
        (!clientSnoozedUntil || snoozedByDate)
      : snoozedByDate;
  const shouldShowModal =
    typeof (row.should_show_modal ?? row.shouldShowModal) === 'boolean'
      ? Boolean(row.should_show_modal ?? row.shouldShowModal) && !snoozedByDate
      : !isSnoozed;
  const isDeadlineExpired =
    row.is_deadline_expired === true || row.isDeadlineExpired === true;

  const durationMinutes =
    typeof row.duration_minutes === 'number'
      ? row.duration_minutes
      : typeof row.durationMinutes === 'number'
        ? row.durationMinutes
        : null;
  const resolvedRange = resolveAppointmentTimeRange({
    start_time: asString(row.start_time ?? row.startTime),
    end_time: asString(row.end_time ?? row.endTime),
    duration_minutes: durationMinutes,
    service_end_at: asString(row.service_end_at ?? row.serviceEndAt),
    time_range_label: asString(row.time_range_label ?? row.timeRangeLabel),
  });
  const rawStatusMessage =
    asString(row.status_message ?? row.statusMessage) ??
    'Agendamento suspenso após o horário marcado.';

  return {
    appointmentId,
    pendencyId: asString(row.pendency_id ?? row.pendencyId),
    serviceId: asString(row.service_id ?? row.serviceId),
    serviceName: asString(row.service_name ?? row.serviceName) ?? 'Atendimento',
    appointmentDate: asString(row.appointment_date ?? row.appointmentDate),
    startTime: resolvedRange.startTime,
    endTime: resolvedRange.endTime,
    timeRangeLabel: resolvedRange.label || undefined,
    durationMinutes,
    period: asString(row.period),
    status: asString(row.status) ?? 'suspended',
    suspendedAt: asString(row.suspended_at ?? row.suspendedAt),
    serviceEndAt: asString(row.service_end_at ?? row.serviceEndAt),
    deadlineHours:
      typeof row.deadline_hours === 'number'
        ? row.deadline_hours
        : typeof row.deadlineHours === 'number'
          ? row.deadlineHours
          : 24,
    deadlineAt: asString(row.deadline_at ?? row.deadlineAt),
    isDeadlineExpired,
    remainingSeconds:
      typeof row.remaining_seconds === 'number'
        ? row.remaining_seconds
        : typeof row.remainingSeconds === 'number'
          ? row.remainingSeconds
          : 0,
    allowedActions: parseAllowedActions(
      row.allowed_actions ?? row.allowedActions,
    ),
    statusTitle:
      asString(row.status_title ?? row.statusTitle) ??
      (isDeadlineExpired ? 'Prazo Encerrado' : 'Agendamento Suspenso'),
    statusMessage: sanitizePendencyMessageTimeRange(
      rawStatusMessage,
      resolvedRange,
    ),
    hasPendingRescheduleRequest:
      row.has_pending_reschedule_request === true ||
      row.hasPendingRescheduleRequest === true,
    clientSnoozedUntil,
    clientSnoozeCount:
      typeof row.client_snooze_count === 'number'
        ? row.client_snooze_count
        : typeof row.clientSnoozeCount === 'number'
          ? row.clientSnoozeCount
          : 0,
    isSnoozed,
    shouldShowModal,
  };
}

export function parseClientPendenciesFastPayload(
  data: Record<string, unknown> | null | undefined,
  nowMs = Date.now(),
): ClientPendenciesFastResult {
  if (!data || typeof data !== 'object') return EMPTY_RESULT;

  const serverTime = asString(data.server_time ?? data.serverTime);
  const parsedServerMs = serverTime ? Date.parse(serverTime) : NaN;
  const referenceNowMs = Number.isFinite(parsedServerMs)
    ? parsedServerMs
    : nowMs;

  const rawItems = Array.isArray(data.items)
    ? (data.items as Record<string, unknown>[])
    : [];
  const items = rawItems
    .map((row) => parseItem(row, referenceNowMs))
    .filter((item): item is ClientPendencyFastItem => Boolean(item));

  const rawModalItems = Array.isArray(data.modal_items)
    ? (data.modal_items as Record<string, unknown>[])
    : null;
  const modalItems = rawModalItems
    ? rawModalItems
        .map((row) => parseItem(row, referenceNowMs))
        .filter((item): item is ClientPendencyFastItem =>
          item !== null && !isClientPendencySnoozedNow(item, referenceNowMs),
        )
    : items.filter(
        (item) =>
          item.shouldShowModal !== false &&
          !isClientPendencySnoozedNow(item, referenceNowMs),
      );

  return {
    items,
    modalItems,
    openCount:
      typeof data.open_count === 'number' ? data.open_count : items.length,
    modalCount:
      typeof data.modal_count === 'number'
        ? data.modal_count
        : modalItems.length,
    deadlineHours:
      typeof data.deadline_hours === 'number' ? data.deadline_hours : 24,
    serverTime,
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
    realtimeTables: [
      'appointments',
      'admin_pendencies',
      'appointment_renewal_requests',
    ],
  });
  setSmartCache(BOOT_OPEN_PENDENCIES_COUNT_KEY, result.openCount, {
    realtimeTables: [
      'appointments',
      'admin_pendencies',
      'appointment_renewal_requests',
    ],
  });
}

export function removeClientPendencyOptimistically(
  appointmentId: string,
): void {
  if (devPreviewPendenciesStore) {
    devPreviewPendenciesStore = devPreviewPendenciesStore.filter(
      (item) => item.appointmentId !== appointmentId,
    );
  }
  const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
  );
  if (cached?.data) {
    const nextItems = cached.data.items.filter(
      (item) => item.appointmentId !== appointmentId,
    );
    const nextModalItems = cached.data.modalItems.filter(
      (item) => item.appointmentId !== appointmentId,
    );
    syncClientPendenciesCache({
      ...cached.data,
      items: nextItems,
      modalItems: nextModalItems,
      openCount: nextItems.length,
      modalCount: nextModalItems.length,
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
      modalItems: cached.data.modalItems.map((item) =>
        item.appointmentId === appointmentId
          ? { ...item, hasPendingRescheduleRequest: true }
          : item,
      ),
    });
  }
}

function applyOptimisticClientSnooze(
  appointmentIds: readonly string[] | null,
  snoozedUntilIso: string,
): void {
  const idSet =
    appointmentIds && appointmentIds.length > 0
      ? new Set(appointmentIds)
      : null;

  const patchItem = (item: ClientPendencyFastItem): ClientPendencyFastItem => {
    if (idSet && !idSet.has(item.appointmentId)) return item;
    return {
      ...item,
      clientSnoozedUntil: snoozedUntilIso,
      clientSnoozeCount: (item.clientSnoozeCount ?? 0) + 1,
      isSnoozed: true,
      shouldShowModal: false,
    };
  };

  if (devPreviewPendenciesStore) {
    devPreviewPendenciesStore = devPreviewPendenciesStore.map(patchItem);
  }

  const cached = getSmartCacheEntry<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
  );
  if (cached?.data) {
    const nextItems = cached.data.items.map(patchItem);
    const nextModalItems = nextItems.filter(
      (item) => !isClientPendencySnoozedNow(item) && item.shouldShowModal !== false,
    );
    syncClientPendenciesCache({
      ...cached.data,
      items: nextItems,
      modalItems: nextModalItems,
      openCount: nextItems.length,
      modalCount: nextModalItems.length,
    });
  }
}

export async function fetchClientPendenciesFast(
  sessionToken?: string | null,
): Promise<ClientPendenciesFastResult> {
  if (!sessionToken && !(await hasActiveSession())) {
    if (isDevPreviewMode()) {
      const nowMs = Date.now();
      const items = getDevPreviewStore();
      const modalItems = items.filter(
        (item) =>
          item.shouldShowModal !== false &&
          !isClientPendencySnoozedNow(item, nowMs),
      );
      const result: ClientPendenciesFastResult = {
        items,
        modalItems,
        openCount: items.length,
        modalCount: modalItems.length,
        deadlineHours: 24,
        serverTime: new Date(nowMs).toISOString(),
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
    const result = parseClientPendenciesFastPayload(data, Date.now());
    syncClientPendenciesCache(result);
    return result;
  } catch (err) {
    if (err instanceof SafeSupabaseCallError && err.sessionExpired) {
      throw err;
    }
    return EMPTY_RESULT;
  }
}

export async function snoozeClientPendencies24h(
  appointmentIds?: readonly string[] | null,
): Promise<SnoozeClientPendenciesResult> {
  const fallbackUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const normalizedIds =
    appointmentIds && appointmentIds.length > 0
      ? Array.from(new Set(appointmentIds.filter(Boolean)))
      : null;

  if (!(await hasActiveSession()) && isDevPreviewMode()) {
    applyOptimisticClientSnooze(normalizedIds, fallbackUntil);
    const count =
      normalizedIds?.length ?? getDevPreviewStore().length;
    return {
      ok: true,
      snoozedCount: count,
      clientSnoozedUntil: fallbackUntil,
    };
  }

  let resolvedUntil: string | null = null;
  let snoozedCount = 0;

  try {
    const batchData = await safeSupabaseRpc<Record<string, unknown>>(
      'client_snooze_pendencies_24h',
      { p_appointment_ids: normalizedIds },
      { requireSession: true, emitSessionExpiredOnFail: false },
    );
    if (batchData && typeof batchData === 'object') {
      resolvedUntil =
        asString(
          batchData.client_snoozed_until ??
            batchData.snoozed_until ??
            batchData.client_pendency_snoozed_until,
        ) ?? fallbackUntil;
      snoozedCount =
        typeof batchData.snoozed_count === 'number'
          ? batchData.snoozed_count
          : normalizedIds?.length ?? 1;
    }
  } catch (batchErr) {
    if (batchErr instanceof SafeSupabaseCallError && batchErr.sessionExpired) {
      throw batchErr;
    }
    // Fallback automático para a RPC singular `client_snooze_pendency(p_appointment_id)`
    const targetIds =
      normalizedIds && normalizedIds.length > 0
        ? normalizedIds
        : (
            getSmartCacheEntry<ClientPendenciesFastResult>(
              CLIENT_PENDENCIES_CACHE_KEY,
            )?.data?.modalItems ?? []
          ).map((item) => item.appointmentId);

    if (targetIds.length === 0) {
      return {
        ok: true,
        snoozedCount: 0,
        clientSnoozedUntil: fallbackUntil,
      };
    }

    const results = await Promise.allSettled(
      targetIds.map((appointmentId) =>
        safeSupabaseRpc<Record<string, unknown>>(
          'client_snooze_pendency',
          { p_appointment_id: appointmentId },
          { requireSession: true, emitSessionExpiredOnFail: false },
        ),
      ),
    );
    let lastError: unknown = null;
    for (const res of results) {
      if (res.status === 'fulfilled') {
        snoozedCount += 1;
        const until = asString(res.value?.client_snoozed_until);
        if (until) resolvedUntil = until;
      } else {
        lastError = res.reason;
      }
    }
    if (snoozedCount === 0 && lastError) {
      throw lastError instanceof Error
        ? lastError
        : new Error('Não foi possível adiar suas pendências agora.');
    }
  }

  const finalUntil = resolvedUntil ?? fallbackUntil;
  applyOptimisticClientSnooze(normalizedIds, finalUntil);
  invalidateSmartCache(['client_pendencies', 'boot'], {
    backgroundRefresh: true,
  });
  triggerBotWorker(null, 5);

  return {
    ok: true,
    snoozedCount: Math.max(snoozedCount, normalizedIds?.length ?? 1),
    clientSnoozedUntil: finalUntil,
  };
}

export async function snoozeClientPendency(
  appointmentId: string,
): Promise<{ readonly clientSnoozedUntil: string | null }> {
  const res = await snoozeClientPendencies24h([appointmentId]);
  return {
    clientSnoozedUntil: res.clientSnoozedUntil,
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
        'history',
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
        'history',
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
