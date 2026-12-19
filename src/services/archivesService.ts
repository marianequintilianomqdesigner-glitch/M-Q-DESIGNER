import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { invalidateQueryCache } from '../utils/queryCache';
import { invalidateSmartCache } from '../store/smartDataCache';
import { removePreviewAppointment } from './appointmentsService';

/**
 * Camada das RPCs de arquivo e LGPD do contrato:
 *   • list_system_archives             (equipe e cliente)
 *   • admin_soft_delete_appointment    (equipe)
 *   • POST /api/account/delete         (exclusão definitiva LGPD + Auth)
 */

export type ArchiveCategory =
  | 'all'
  | 'appointment_completed'
  | 'appointment_cancelled'
  | 'appointment_deleted'
  | 'client_account_deleted'
  | 'other'
  | 'payment_record'
  | 'system_record';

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
  readonly other: number;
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
  counters: {
    completed: 0,
    cancelled: 0,
    deleted: 0,
    clientDeleted: 0,
    other: 0,
    total: 0,
  },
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
    category:
      typeof row.archive_category === 'string'
        ? row.archive_category
        : typeof row.category === 'string'
          ? row.category
          : '',
    sourceTable:
      typeof row.source_table === 'string'
        ? row.source_table
        : typeof row.sourceTable === 'string'
          ? row.sourceTable
          : '',
    sourceRecordId:
      typeof row.source_record_id === 'string'
        ? row.source_record_id
        : typeof row.sourceRecordId === 'string'
          ? row.sourceRecordId
          : null,
    clientLabel:
      typeof row.client_display_label === 'string'
        ? row.client_display_label
        : typeof row.clientLabel === 'string'
          ? row.clientLabel
          : '',
    isAnonymized: Boolean(row.is_anonymized ?? row.isAnonymized),
    title: typeof row.title === 'string' ? row.title : 'Registro arquivado',
    subtitle: typeof row.subtitle === 'string' ? row.subtitle : null,
    originalStatus:
      typeof row.original_status === 'string'
        ? row.original_status
        : typeof row.originalStatus === 'string'
          ? row.originalStatus
          : null,
    archiveReason:
      typeof row.archive_reason === 'string'
        ? row.archive_reason
        : typeof row.archiveReason === 'string'
          ? row.archiveReason
          : null,
    amount:
      typeof row.amount_snapshot === 'number'
        ? row.amount_snapshot
        : typeof row.amount_snapshot === 'string'
          ? Number(row.amount_snapshot)
          : typeof row.amount === 'number'
            ? row.amount
            : null,
    referenceDate:
      typeof row.reference_date === 'string'
        ? row.reference_date
        : typeof row.referenceDate === 'string'
          ? row.referenceDate
          : null,
    archivedAt:
      typeof row.archived_at === 'string'
        ? row.archived_at
        : typeof row.archivedAt === 'string'
          ? row.archivedAt
          : '',
    payload: asRecord(row.payload),
  };
}

export function mapArchiveList(payload: unknown): ArchiveListResult {
  const data = asRecord(payload);
  const counters = asRecord(data.counters);
  const items = Array.isArray(data.items) ? data.items.map(toArchiveItem) : [];

  const completed = toNumber(counters.completed);
  const cancelled = toNumber(counters.cancelled);
  const deleted = toNumber(counters.deleted);
  const clientDeleted = toNumber(counters.client_deleted ?? counters.clientDeleted);
  const explicitOther =
    counters.other !== undefined
      ? toNumber(counters.other)
      : toNumber(counters.payment_record) + toNumber(counters.system_record);
  const derivedTotal = toNumber(counters.total, items.length);
  const inferredOther = Math.max(
    explicitOther,
    Math.max(0, derivedTotal - completed - cancelled - deleted - clientDeleted),
  );

  return {
    ok: data.ok === true,
    items,
    total: toNumber(data.total, items.length),
    counters: {
      completed,
      cancelled,
      deleted,
      clientDeleted,
      other: inferredOther,
      total: derivedTotal,
    },
  };
}

// ============================================================================
// Dados de demonstração exclusivamente em modo preview local sem Supabase
// ============================================================================

const PREVIEW_ARCHIVES: ArchiveItem[] = [
  {
    id: 'arc-completed-01',
    category: 'appointment_completed',
    sourceTable: 'appointments',
    sourceRecordId: 'apt-preview-1',
    clientLabel: 'Camila Ferreira',
    isAnonymized: false,
    title: 'Alongamento em Fibra de Vidro',
    subtitle: 'MQ-261209-CF01 · 09/12/2026 às 09:30',
    originalStatus: 'completed',
    archiveReason: 'Atendimento finalizado e arquivado automaticamente',
    amount: 220,
    referenceDate: '2026-12-09T13:30:00.000Z',
    archivedAt: '2026-12-09T15:35:00.000Z',
    payload: {
      booking_code: 'MQ-261209-CF01',
      service_name: 'Alongamento em Fibra de Vidro',
      client_name: 'Camila Ferreira',
      scheduled_date: '2026-12-09',
      start_time: '09:30',
      end_time: '11:30',
      period: 'morning',
      price: 220,
      status: 'completed',
      receipt_code: 'REC-20261209-001',
      payment_method: 'pix',
      status_history: [
        { status: 'confirmed', created_at: '2026-12-07T16:10:00.000Z', note: 'Reserva confirmada pela cliente' },
        { status: 'in_progress', created_at: '2026-12-09T13:32:00.000Z', note: 'Atendimento iniciado no estúdio' },
        { status: 'completed', created_at: '2026-12-09T15:30:00.000Z', note: 'Concluído com pagamento quitado' },
      ],
    },
  },
  {
    id: 'arc-cancelled-02',
    category: 'appointment_cancelled',
    sourceTable: 'appointments',
    sourceRecordId: 'apt-preview-2',
    clientLabel: 'Camila Ferreira',
    isAnonymized: false,
    title: 'Blindagem Natural em Gel',
    subtitle: 'MQ-261206-CF09 · 06/12/2026 às 16:00',
    originalStatus: 'cancelled_in_time',
    archiveReason: 'Cancelado pela cliente dentro do prazo de 24h',
    amount: 110,
    referenceDate: '2026-12-06T20:00:00.000Z',
    archivedAt: '2026-12-05T14:20:00.000Z',
    payload: {
      booking_code: 'MQ-261206-CF09',
      service_name: 'Blindagem Natural em Gel',
      client_name: 'Camila Ferreira',
      scheduled_date: '2026-12-06',
      start_time: '16:00',
      end_time: '17:15',
      period: 'afternoon',
      price: 110,
      status: 'cancelled_in_time',
      cancellation_reason: 'Imprevisto familiar informado com 28h de antecedência',
      slot_released: true,
      status_history: [
        { status: 'confirmed', created_at: '2026-12-02T19:00:00.000Z', note: 'Agendamento confirmado' },
        { status: 'cancelled_in_time', created_at: '2026-12-05T14:20:00.000Z', note: 'Vaga devolvida à agenda' },
      ],
    },
  },
  {
    id: 'arc-deleted-03',
    category: 'appointment_deleted',
    sourceTable: 'appointments',
    sourceRecordId: 'apt-preview-3',
    clientLabel: 'Fernanda (Pré-cadastro)',
    isAnonymized: false,
    title: 'Spa dos Pés e Esmaltação em Gel',
    subtitle: 'MQ-261208-FE12 · 08/12/2026 às 14:00',
    originalStatus: 'cancelled_by_admin',
    archiveReason: 'Removido da agenda ativa pela equipe — registro duplicado',
    amount: 95,
    referenceDate: '2026-12-08T18:00:00.000Z',
    archivedAt: '2026-12-08T12:10:00.000Z',
    payload: {
      booking_code: 'MQ-261208-FE12',
      service_name: 'Spa dos Pés e Esmaltação em Gel',
      client_name: 'Fernanda (Pré-cadastro)',
      scheduled_date: '2026-12-08',
      start_time: '14:00',
      end_time: '15:00',
      period: 'afternoon',
      price: 95,
      status: 'cancelled_by_admin',
      slot_released: true,
    },
  },
  {
    id: 'arc-lgpd-04',
    category: 'client_account_deleted',
    sourceTable: 'profiles',
    sourceRecordId: null,
    clientLabel: 'Cliente Excluído #A9F21C',
    isAnonymized: true,
    title: 'Conta Excluída — Cliente Excluído #A9F21C',
    subtitle: 'Dossiê anonimizado LGPD · 3 atendimentos preservados',
    originalStatus: 'deleted',
    archiveReason: 'Solicitação do próprio cliente (LGPD)',
    amount: 495,
    referenceDate: '2026-12-04T19:40:00.000Z',
    archivedAt: '2026-12-04T19:40:00.000Z',
    payload: {
      anonymized_label: 'Cliente Excluído #A9F21C',
      reason: 'Solicitação do próprio cliente (LGPD)',
      stats: {
        total_appointments: 3,
        completed: 2,
        cancelled: 1,
        no_show: 0,
        payments_count: 2,
        total_financial: 495,
      },
      appointments_history: [
        {
          booking_code: 'MQ-261015-90AA',
          service_name: 'Alongamento em Gel Moldado',
          scheduled_date: '2026-10-15',
          start_time: '09:00',
          end_time: '11:00',
          status: 'completed',
          price: 180,
        },
        {
          booking_code: 'MQ-261112-44BB',
          service_name: 'Box Braids Longas',
          scheduled_date: '2026-11-12',
          start_time: '13:30',
          end_time: '17:30',
          status: 'completed',
          price: 315,
        },
        {
          booking_code: 'MQ-261128-71CC',
          service_name: 'Blindagem Natural',
          scheduled_date: '2026-11-28',
          start_time: '15:00',
          end_time: '16:00',
          status: 'cancelled_in_time',
          price: 110,
        },
      ],
    },
  },
  {
    id: 'arc-payment-05',
    category: 'payment_record',
    sourceTable: 'payments',
    sourceRecordId: 'pay-preview-5',
    clientLabel: 'Beatriz Oliveira',
    isAnonymized: false,
    title: 'Recibo de Sinal Pix — Blindagem em Gel',
    subtitle: 'REC-20261209-002 · Pix (Sinal)',
    originalStatus: 'paid',
    archiveReason: 'Comprovante arquivado no livro caixa',
    amount: 50,
    referenceDate: '2026-12-09T15:00:00.000Z',
    archivedAt: '2026-12-09T15:05:00.000Z',
    payload: {
      receipt_code: 'REC-20261209-002',
      service_name: 'Blindagem em Gel + Esmaltação',
      method: 'pix',
      payment_type: 'deposit',
      amount_paid: 50,
      amount_pending: 100,
    },
  },
];

function queryPreviewArchives(
  actor: ArchiveActor,
  query: ArchiveQuery,
): ArchiveListResult {
  const basePool = actor.isStaff
    ? PREVIEW_ARCHIVES
    : PREVIEW_ARCHIVES.filter(
        (item) =>
          item.category === 'appointment_completed' ||
          item.category === 'appointment_cancelled',
      );

  const searchLower = (query.search ?? '').trim().toLowerCase();
  const filteredByMeta = basePool.filter((item) => {
    if (searchLower) {
      const hay = [
        item.title,
        item.subtitle ?? '',
        item.clientLabel,
        item.archiveReason ?? '',
        String(item.payload.booking_code ?? ''),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }

    const refIso = (item.referenceDate ?? item.archivedAt).slice(0, 10);
    if (query.dateFrom && refIso < query.dateFrom) return false;
    if (query.dateTo && refIso > query.dateTo) return false;
    return true;
  });

  const counters: ArchiveCounters = {
    completed: filteredByMeta.filter((i) => i.category === 'appointment_completed')
      .length,
    cancelled: filteredByMeta.filter((i) => i.category === 'appointment_cancelled')
      .length,
    deleted: filteredByMeta.filter((i) => i.category === 'appointment_deleted')
      .length,
    clientDeleted: filteredByMeta.filter(
      (i) => i.category === 'client_account_deleted',
    ).length,
    other: filteredByMeta.filter(
      (i) => i.category === 'payment_record' || i.category === 'system_record',
    ).length,
    total: filteredByMeta.length,
  };

  const category = query.category ?? 'all';
  const items = filteredByMeta.filter((item) => {
    if (category === 'all') return true;
    if (category === 'other') {
      return (
        item.category === 'payment_record' || item.category === 'system_record'
      );
    }
    return item.category === category;
  });

  return {
    ok: true,
    items,
    total: items.length,
    counters,
  };
}

/**
 * Em modo preview local, registra automaticamente o atendimento concluído
 * no histórico de Arquivados (sem duplicar registros já arquivados).
 */
export function recordPreviewCompletedAppointmentArchive(input: {
  readonly appointmentId: string;
  readonly clientName: string;
  readonly serviceName: string;
  readonly scheduledDate?: string | null;
  readonly startTime?: string | null;
  readonly bookingCode?: string | null;
  readonly amountPaid: number;
  readonly method?: string;
  readonly notes?: string;
}): void {
  const alreadyExists = PREVIEW_ARCHIVES.some(
    (item) =>
      item.category === 'appointment_completed' &&
      item.sourceRecordId === input.appointmentId,
  );
  if (alreadyExists) return;

  const nowIso = new Date().toISOString();
  const datePart = input.scheduledDate ?? nowIso.slice(0, 10);
  const dateBr = /^\d{4}-\d{2}-\d{2}$/.test(datePart)
    ? `${datePart.slice(8, 10)}/${datePart.slice(5, 7)}/${datePart.slice(0, 4)}`
    : datePart;
  const timePart = input.startTime ? ` às ${input.startTime.slice(0, 5)}` : '';
  const codePart = input.bookingCode ? `${input.bookingCode} · ` : '';

  PREVIEW_ARCHIVES.unshift({
    id: `arc-completed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    category: 'appointment_completed',
    sourceTable: 'appointments',
    sourceRecordId: input.appointmentId,
    clientLabel: input.clientName || 'Cliente',
    isAnonymized: false,
    title: input.serviceName || 'Atendimento concluído',
    subtitle: `${codePart}${dateBr}${timePart}`,
    originalStatus: 'completed',
    archiveReason: 'Pagamento registrado e recibo emitido — arquivado automaticamente',
    amount: input.amountPaid,
    referenceDate: nowIso,
    archivedAt: nowIso,
    payload: {
      booking_code: input.bookingCode ?? null,
      service_name: input.serviceName,
      client_name: input.clientName,
      scheduled_date: datePart,
      start_time: input.startTime ?? null,
      price: input.amountPaid,
      status: 'completed',
      payment_method: input.method ?? 'pix',
      notes: input.notes ?? '',
    },
  });
}

async function staffHeaders(
  sessionToken: string | null,
  json: boolean,
): Promise<Record<string, string>> {
  return buildAuthenticatedHeaders(sessionToken, json);
}

/** Lista o arquivo. Equipe vê tudo; cliente vê só os próprios registros. */
export async function loadArchives(
  actor: ArchiveActor,
  query: ArchiveQuery = {},
): Promise<ArchiveListResult> {
  const category = query.category ?? 'all';
  const apiCategory = category === 'other' ? 'all' : category;

  if (!getSupabaseClient() && import.meta.env.DEV) {
    return queryPreviewArchives(actor, query);
  }

  if (actor.isStaff) {
    const params = new URLSearchParams({
      resource: 'archives',
      category: apiCategory,
      limit: String(query.limit ?? 80),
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
    const mapped = mapArchiveList(data);

    // Enriquecimento via RPC `admin_list_archived_appointments` (garante visibilidade imediata de concluídos/cancelados)
    let mergedItems = [...mapped.items];
    try {
      const sb = getSupabaseClient();
      if (sb) {
        const statusParam =
          category === 'appointment_completed'
            ? 'completed'
            : category === 'appointment_cancelled'
              ? 'cancelled'
              : null;
        const { data: rpcArchived } = await sb.rpc(
          'admin_list_archived_appointments',
          {
            p_search: query.search?.trim() || null,
            p_status_filter: statusParam,
            p_limit: query.limit ?? 80,
          },
        );
        const rows = Array.isArray(rpcArchived)
          ? rpcArchived
          : Array.isArray((rpcArchived as Record<string, unknown> | null)?.items)
            ? ((rpcArchived as Record<string, unknown>).items as unknown[])
            : [];
        if (rows.length > 0) {
          const existingRecordIds = new Set(
            mergedItems
              .map((it) => it.sourceRecordId || it.id)
              .filter(Boolean),
          );
          for (const rawRow of rows) {
            const r = asRecord(rawRow);
            const recId = String(r.appointment_id ?? r.id ?? '');
            if (!recId || existingRecordIds.has(recId)) continue;
            const st = String(r.status ?? '').toLowerCase();
            const isCompleted = st === 'completed';
            const mappedCat = isCompleted
              ? 'appointment_completed'
              : 'appointment_cancelled';
            if (category !== 'all' && category !== mappedCat) continue;
            existingRecordIds.add(recId);
            const dateStr = String(r.appointment_date ?? r.scheduled_date ?? '');
            const startStr = String(r.start_time ?? '').slice(0, 5);
            const codeStr = r.booking_code ? `${String(r.booking_code)} · ` : '';
            mergedItems.push({
              id: `rpc-apt-${recId}`,
              category: mappedCat,
              sourceTable: 'appointments',
              sourceRecordId: recId,
              clientLabel: String(r.client_name ?? 'Cliente'),
              isAnonymized: false,
              title: String(r.service_name ?? 'Atendimento'),
              subtitle: `${codeStr}${dateStr}${startStr ? ` às ${startStr}` : ''}`,
              originalStatus: st || null,
              archiveReason: String(
                r.cancellation_reason ??
                  (isCompleted
                    ? 'Atendimento concluído e arquivado'
                    : 'Atendimento cancelado e arquivado'),
              ),
              amount:
                typeof r.price === 'number'
                  ? r.price
                  : typeof r.price === 'string'
                    ? Number(r.price)
                    : null,
              referenceDate: dateStr || null,
              archivedAt: String(
                r.completed_at ?? r.cancelled_at ?? r.updated_at ?? dateStr,
              ),
              payload: r,
            });
          }
        }
      }
    } catch {
      // mantém lista principal de system_archives intacta
    }

    if (category === 'other') {
      const onlyOther = mergedItems.filter(
        (item) =>
          item.category === 'payment_record' ||
          item.category === 'system_record',
      );
      return {
        ...mapped,
        items: onlyOther,
        total: onlyOther.length,
      };
    }
    return {
      ...mapped,
      items: mergedItems,
      total: Math.max(mapped.total, mergedItems.length),
    };
  }

  const client = await bootstrapSupabaseClient();
  if (!client) {
    return import.meta.env.DEV
      ? queryPreviewArchives(actor, query)
      : EMPTY_ARCHIVE_LIST;
  }

  const { data, error } = await client.rpc('list_system_archives', {
    p_category: apiCategory,
    p_search: query.search ?? null,
    p_date_from: query.dateFrom ?? null,
    p_date_to: query.dateTo ?? null,
    p_limit: query.limit ?? 80,
    p_offset: query.offset ?? 0,
  });

  if (error) {
    throw new Error(error.message || 'Não foi possível carregar o arquivo.');
  }

  const mapped = mapArchiveList(data);
  if (category === 'other') {
    const onlyOther = mapped.items.filter(
      (item) =>
        item.category === 'payment_record' || item.category === 'system_record',
    );
    return {
      ...mapped,
      items: onlyOther,
      total: onlyOther.length,
    };
  }
  return mapped;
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
  if (!getSupabaseClient() && import.meta.env.DEV) {
    const archiveId = `arc-deleted-${Date.now()}`;
    PREVIEW_ARCHIVES.unshift({
      id: archiveId,
      category: 'appointment_deleted',
      sourceTable: 'appointments',
      sourceRecordId: appointmentId,
      clientLabel: 'Cliente da Agenda',
      isAnonymized: false,
      title: 'Agendamento excluído pela agenda',
      subtitle: `Registro #${appointmentId.slice(0, 8)}`,
      originalStatus: 'cancelled_by_admin',
      archiveReason: reason ?? 'Excluído e arquivado pela equipe',
      amount: null,
      referenceDate: new Date().toISOString(),
      archivedAt: new Date().toISOString(),
      payload: {
        reason: reason ?? 'Excluído e arquivado pela equipe',
        slot_released: true,
      },
    });
    removePreviewAppointment(appointmentId);
    invalidateQueryCache('appointments:');
    invalidateQueryCache('slots:');
    invalidateQueryCache('finance:');
    invalidateQueryCache('reports:');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mq:finance-updated'));
    }
    return { archiveId, slotReleased: true };
  }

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

  invalidateQueryCache('appointments:');
  invalidateQueryCache('slots:');
  invalidateQueryCache('finance:');
  invalidateQueryCache('reports:');
  invalidateSmartCache([
    'appointments',
    'agenda_grid',
    'cash',
    'dashboard',
    'pendencies',
    'archives',
  ]);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mq:finance-updated'));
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
  readonly authDeleted?: boolean;
}

/**
 * Exclusão definitiva da própria conta (LGPD):
 * Envia o Bearer Token para `POST /api/account/delete`, que executa
 * `archive_and_erase_client_account` no banco e remove o usuário no Supabase Auth.
 */
export async function deleteMyAccount(
  clientId: string,
  reason?: string,
): Promise<DeleteAccountResult> {
  if (!getSupabaseClient() && import.meta.env.DEV) {
    return {
      ok: true,
      label: `Cliente Excluído #${clientId.slice(0, 6).toUpperCase()}`,
      archivedId: `arc-lgpd-preview-${Date.now()}`,
      appointmentsArchived: 2,
      authDeleted: true,
      message:
        'Modo demonstração: simulação de exclusão definitiva e anonimização LGPD concluída.',
    };
  }

  const client = await bootstrapSupabaseClient();
  if (!client) {
    return { ok: false, code: 'no_client', message: 'Supabase indisponível.' };
  }

  const { data: sessionData } = await client.auth.getSession();
  const accessToken = sessionData.session?.access_token;

  if (!accessToken) {
    return {
      ok: false,
      code: 'unauthenticated',
      message: 'Sua sessão expirou. Entre novamente para excluir a conta.',
    };
  }

  const response = await fetch('/api/account/delete', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      reason: reason ?? 'Solicitação do próprio cliente (LGPD)',
    }),
  });

  const payload = await readApiJsonSafe<Record<string, unknown>>(response);

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      code: typeof payload?.code === 'string' ? payload.code : 'delete_failed',
      message: extractApiErrorMessage(
        payload,
        'Não foi possível excluir sua conta no momento.',
      ),
    };
  }

  return {
    ok: true,
    label: typeof payload.label === 'string' ? payload.label : undefined,
    archivedId:
      typeof payload.archivedId === 'string' ? payload.archivedId : undefined,
    appointmentsArchived: toNumber(payload.appointmentsArchived),
    authDeleted: payload.authDeleted === true,
    message: typeof payload.message === 'string' ? payload.message : undefined,
  };
}
