import { bootstrapSupabaseClient } from '../lib/supabase';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';

/**
 * Camada das RPCs de arquivo e LGPD do contrato:
 *   • list_system_archives            (equipe e cliente)
 *   • admin_soft_delete_appointment    (equipe)
 *   • archive_and_erase_client_account (a própria cliente)
 */

export type ArchiveCategory =
  | 'all'
  | 'appointment_completed'
  | 'appointment_cancelled'
  | 'appointment_deleted'
  | 'client_account_deleted';

export interface ArchiveActor {
  readonly isStaff: boolean;
  readonly sessionToken?: string | null;
}

export interface ArchiveItem {
  readonly id: string;
  readonly category: string;
  readonly sourceTable: string;
  readonly sourceRecordId: string | null;
  readonly clientLabel: string;
  readonly isAnonymized: boolean;
  readonly title: string;
  readonly subtitle: string | null;
  readonly originalStatus: string | null;
  readonly archiveReason: string | null;
  readonly amount: number | null;
  readonly referenceDate: string | null;
  readonly archivedAt: string;
  readonly payload: Record<string, unknown>;
}

export interface ArchiveCounters {
  readonly completed: number;
  readonly cancelled: number;
  readonly deleted: number;
  readonly clientDeleted: number;
  readonly total: number;
}

export interface ArchiveListResult {
  readonly ok: boolean;
  readonly items: ArchiveItem[];
  readonly total: number;
  readonly counters: ArchiveCounters;
}

export interface ArchiveQuery {
  readonly category?: ArchiveCategory;
  readonly search?: string;
  readonly dateFrom?: string | null;
  readonly dateTo?: string | null;
  readonly limit?: number;
  readonly offset?: number;
}

export const EMPTY_ARCHIVE_LIST: ArchiveListResult = {
  ok: false,
  items: [],
  total: 0,
  counters: { completed: 0, cancelled: 0, deleted: 0, clientDeleted: 0, total: 0 },
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toArchiveItem(raw: unknown): ArchiveItem {
  const row = asRecord(raw);
  return {
    id: String(row.id ?? ''),
    category: typeof row.archive_category === 'string' ? row.archive_category : '',
    sourceTable: typeof row.source_table === 'string' ? row.source_table : '',
    sourceRecordId:
      typeof row.source_record_id === 'string' ? row.source_record_id : null,
    clientLabel:
      typeof row.client_display_label === 'string' ? row.client_display_label : '',
    isAnonymized: Boolean(row.is_anonymized),
    title: typeof row.title === 'string' ? row.title : 'Registro arquivado',
    subtitle: typeof row.subtitle === 'string' ? row.subtitle : null,
    originalStatus:
      typeof row.original_status === 'string' ? row.original_status : null,
    archiveReason:
      typeof row.archive_reason === 'string' ? row.archive_reason : null,
    amount:
      typeof row.amount_snapshot === 'number'
        ? row.amount_snapshot
        : typeof row.amount_snapshot === 'string'
          ? Number(row.amount_snapshot)
          : null,
    referenceDate:
      typeof row.reference_date === 'string' ? row.reference_date : null,
    archivedAt: typeof row.archived_at === 'string' ? row.archived_at : '',
    payload: asRecord(row.payload),
  };
}

export function mapArchiveList(payload: unknown): ArchiveListResult {
  const data = asRecord(payload);
  const counters = asRecord(data.counters);
  const items = Array.isArray(data.items) ? data.items.map(toArchiveItem) : [];

  return {
    ok: data.ok === true,
    items,
    total: toNumber(data.total, items.length),
    counters: {
      completed: toNumber(counters.completed),
      cancelled: toNumber(counters.cancelled),
      deleted: toNumber(counters.deleted),
      clientDeleted: toNumber(counters.client_deleted),
      total: toNumber(counters.total, items.length),
    },
  };
}

async function staffHeaders(
  sessionToken: string | null,
  json: boolean,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (json) headers['Content-Type'] = 'application/json';
  if (sessionToken && sessionToken.trim().length > 0) {
    headers.Authorization = `Bearer ${sessionToken.trim()}`;
  }
  return headers;
}

/** Lista o arquivo. Equipe vê tudo; cliente vê só os próprios registros. */
export async function loadArchives(
  actor: ArchiveActor,
  query: ArchiveQuery = {},
): Promise<ArchiveListResult> {
  const category = query.category ?? 'all';

  if (actor.isStaff) {
    const params = new URLSearchParams({
      resource: 'archives',
      category,
      limit: String(query.limit ?? 50),
      offset: String(query.offset ?? 0),
    });
    if (query.search) params.set('search', query.search);
    if (query.dateFrom) params.set('from', query.dateFrom);
    if (query.dateTo) params.set('to', query.dateTo);

    const response = await fetch(`/api/admin/services?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: await staffHeaders(actor.sessionToken ?? null, false),
    });
    const data = await readApiJsonSafe<Record<string, unknown>>(response);
    if (!response.ok) {
      throw new Error(
        extractApiErrorMessage(data, 'Não foi possível carregar o arquivo.'),
      );
    }
    return mapArchiveList(data);
  }

  const client = await bootstrapSupabaseClient();
  if (!client) return EMPTY_ARCHIVE_LIST;

  const { data, error } = await client.rpc('list_system_archives', {
    p_category: category,
    p_search: query.search ?? null,
    p_date_from: query.dateFrom ?? null,
    p_date_to: query.dateTo ?? null,
    p_limit: query.limit ?? 50,
    p_offset: query.offset ?? 0,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar o arquivo.');
  }

  return mapArchiveList(data);
}

/**
 * Exclusão lógica pelo painel: grava deleted_at, libera a vaga futura e
 * arquiva em system_archives (RPC admin_soft_delete_appointment).
 */
export async function softDeleteAppointment(
  sessionToken: string | null,
  appointmentId: string,
  reason?: string,
): Promise<{ archiveId: string | null; slotReleased: boolean }> {
  const headers = await staffHeaders(sessionToken, true);
  const response = await fetch(
    `/api/admin/services?appointmentId=${encodeURIComponent(appointmentId)}`,
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ reason: reason ?? null }),
    },
  );

  const data = await readApiJsonSafe<{
    ok?: boolean;
    archiveId?: string | null;
    slotReleased?: boolean;
    error?: unknown;
  }>(response);

  if (!response.ok || !data?.ok) {
    throw new Error(
      extractApiErrorMessage(data, 'Não foi possível excluir o agendamento.'),
    );
  }

  return {
    archiveId: typeof data.archiveId === 'string' ? data.archiveId : null,
    slotReleased: data.slotReleased === true,
  };
}

export interface DeleteAccountResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly label?: string;
  readonly archivedId?: string;
  readonly appointmentsArchived?: number;
}

/**
 * Exclusão da própria conta (LGPD): arquiva um dossiê anonimizado e apaga os
 * dados pessoais do perfil. RPC archive_and_erase_client_account.
 */
export async function deleteMyAccount(
  clientId: string,
  reason?: string,
): Promise<DeleteAccountResult> {
  const client = await bootstrapSupabaseClient();
  if (!client) {
    return { ok: false, code: 'no_client', message: 'Supabase indisponível.' };
  }

  const { data, error } = await client.rpc('archive_and_erase_client_account', {
    p_client_id: clientId,
    p_reason: reason ?? null,
  });

  if (error) {
    return { ok: false, code: 'rpc_error', message: error.message };
  }

  const payload = asRecord(data);
  return {
    ok: payload.ok === true,
    code: typeof payload.code === 'string' ? payload.code : undefined,
    message: typeof payload.message === 'string' ? payload.message : undefined,
    label: typeof payload.label === 'string' ? payload.label : undefined,
    archivedId:
      typeof payload.archived_id === 'string' ? payload.archived_id : undefined,
    appointmentsArchived: toNumber(payload.appointments_archived),
  };
}
