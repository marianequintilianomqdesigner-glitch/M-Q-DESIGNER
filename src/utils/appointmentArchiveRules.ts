/**
 * Fonte única e oficial de regras de arquivamento e permanência na Gestão de Agendamentos.
 * Alinhada 100% à função canônica `public.is_appointment_finalized_for_archive(text)`
 * da migration `20261222130000_arquivamento_somente_finalizados.sql`.
 *
 * REGRA ABSOLUTA:
 * - Um agendamento SÓ pode ir para Arquivados se estiver Concluído (`completed`)
 *   ou Cancelado explicitamente (`cancelled`, `cancelled_by_client`, `cancelled_by_admin`,
 *   `cancelled_in_time`, `cancelled_after_suspension`, `canceled`, `canceled_by_client`,
 *   `canceled_by_admin`).
 * - NUNCA usar data passada (`appointment_date < today`) para mandar um agendamento
 *   para Arquivados nem para escondê-lo da Gestão de Agendamentos.
 */

export const ARCHIVABLE_APPOINTMENT_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'cancelled',
  'cancelled_by_client',
  'cancelled_by_admin',
  'cancelled_in_time',
  'cancelled_after_suspension',
  'canceled',
  'canceled_by_client',
  'canceled_by_admin',
]);

export const APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS: readonly string[] = [
  'appointments',
  'active_appointments',
  'agenda_grid',
  'archived_appointments',
  'archives',
  'pendencies',
  'cash',
  'cash_overview',
  'dashboard',
  'notifications',
  'admin:agenda',
  'admin:cash',
  'admin:dashboard',
  'admin:pendencies',
  'admin:notifications',
];

/**
 * Retorna `true` EXCLUSIVAMENTE para agendamentos Concluídos ou Cancelados explicitamente.
 * Nunca retorna `true` para `confirmed`, `suspended`, `pending`, `in_progress`,
 * `rescheduled`, `missed_deadline`, `no_show`, `overdue`, `reschedule_requested` etc.
 */
export function isAppointmentFinalizedForArchive(
  status?: string | null,
): boolean {
  return ARCHIVABLE_APPOINTMENT_STATUSES.has(
    String(status ?? '').trim().toLowerCase(),
  );
}

/**
 * Retorna `true` se o agendamento pertence à lista ativa de Gestão de Agendamentos
 * (independentemente de a data/horário já ter passado).
 */
export function isAppointmentActiveInSchedule(appointment: {
  readonly status?: string | null;
  readonly history_deleted_at?: string | null;
  readonly historyDeletedAt?: string | null;
  readonly deleted_at?: string | null;
  readonly deletedAt?: string | null;
}): boolean {
  if (
    appointment.history_deleted_at ||
    appointment.historyDeletedAt ||
    appointment.deleted_at ||
    appointment.deletedAt
  ) {
    return false;
  }
  return !isAppointmentFinalizedForArchive(appointment.status);
}

/**
 * Verifica se um registro de `system_archives` / lista de Arquivos relacionado
 * a agendamentos é válido para exibição em Arquivados:
 * - Registros não-agendamento (contas LGPD, convites de admin, pagamentos, sistema) -> sempre permitidos.
 * - Agendamentos excluídos manualmente (`appointment_deleted`) -> sempre permitidos.
 * - Agendamentos concluídos/cancelados (`appointment_completed`, `appointment_cancelled` ou
 *   `sourceTable === 'appointments'`) -> SOMENTE se `originalStatus` for finalizado para arquivo.
 */
export function isArchiveEntryAllowedForDisplay(entry: {
  readonly category?: string | null;
  readonly archiveCategory?: string | null;
  readonly sourceTable?: string | null;
  readonly originalStatus?: string | null;
  readonly payload?: Record<string, unknown> | null;
}): boolean {
  const cat = String(entry.category ?? entry.archiveCategory ?? '')
    .trim()
    .toLowerCase();
  const source = String(entry.sourceTable ?? '').trim().toLowerCase();

  // Categorias de auditoria fora de agendamentos ou exclusão explícita
  if (
    cat === 'appointment_deleted' ||
    cat === 'client_account_deleted' ||
    cat === 'admin_invites' ||
    cat === 'admin_invite' ||
    cat === 'payment_record' ||
    cat === 'system_record'
  ) {
    return true;
  }

  const isAppointmentArchive =
    source === 'appointments' ||
    cat === 'appointment_completed' ||
    cat === 'appointment_cancelled';

  if (!isAppointmentArchive) {
    return true;
  }

  const rawStatus =
    entry.originalStatus ??
    (entry.payload && typeof entry.payload.status === 'string'
      ? entry.payload.status
      : null);

  if (rawStatus && String(rawStatus).trim().length > 0) {
    return isAppointmentFinalizedForArchive(rawStatus);
  }

  // Sem status explícito no registro legado, confia apenas nas categorias finalizadas
  return cat === 'appointment_completed' || cat === 'appointment_cancelled';
}

const PERIOD_SORT_FALLBACK_MINUTES: Readonly<Record<string, number>> = {
  morning: 9 * 60,
  manha: 9 * 60,
  manhã: 9 * 60,
  afternoon: 14 * 60,
  tarde: 14 * 60,
  night: 19 * 60,
  noite: 19 * 60,
};

function resolveDateSortKey(item: {
  readonly scheduledDate?: string | null;
  readonly scheduled_date?: string | null;
  readonly appointment_date?: string | null;
}): string {
  const raw =
    item.appointment_date ?? item.scheduledDate ?? item.scheduled_date ?? '';
  const cleaned = String(raw).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(cleaned) ? cleaned : '9999-12-31';
}

function resolveTimeSortMinutes(item: {
  readonly startTime?: string | null;
  readonly start_time?: string | null;
  readonly appointment_time?: string | null;
  readonly period?: string | null;
}): number {
  const rawTime =
    item.startTime ?? item.start_time ?? item.appointment_time ?? '';
  const match = /^(\d{1,2}):(\d{2})/.exec(String(rawTime).trim());
  if (match) {
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return h * 60 + m;
    }
  }
  const periodKey = String(item.period ?? '').trim().toLowerCase();
  return PERIOD_SORT_FALLBACK_MINUTES[periodKey] ?? 24 * 60;
}

/**
 * Ordena agendamentos rigorosamente em ordem cronológica crescente (ASC)
 * por data marcada e horário/período marcado.
 * Retorna um novo array sem mutar o original.
 */
export function sortAppointmentsByScheduledDateTime<
  T extends {
    readonly id?: string | null;
    readonly scheduledDate?: string | null;
    readonly scheduled_date?: string | null;
    readonly appointment_date?: string | null;
    readonly appointment_time?: string | null;
    readonly startTime?: string | null;
    readonly start_time?: string | null;
    readonly period?: string | null;
  },
>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const dateA = resolveDateSortKey(a);
    const dateB = resolveDateSortKey(b);
    if (dateA !== dateB) {
      return dateA.localeCompare(dateB);
    }
    const minA = resolveTimeSortMinutes(a);
    const minB = resolveTimeSortMinutes(b);
    if (minA !== minB) {
      return minA - minB;
    }
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
}

/**
 * Identifica se um agendamento ainda ATIVO (não concluído e não cancelado)
 * já ultrapassou sua data/horário marcado (para exibir selo claro "Aguardando decisão"
 * na Gestão de Agendamentos sem jamais removê-lo da lista ativa).
 */
export function isActiveAppointmentPastDue(
  appointment: {
    readonly scheduledDate?: string | null;
    readonly scheduled_date?: string | null;
    readonly appointment_date?: string | null;
    readonly startTime?: string | null;
    readonly start_time?: string | null;
    readonly status?: string | null;
  },
  todayIso: string,
  nowMinutes: number,
): boolean {
  if (!isAppointmentActiveInSchedule({ status: appointment.status })) {
    return false;
  }
  const dateKey = resolveDateSortKey(appointment);
  if (dateKey === '9999-12-31') return false;
  if (dateKey < todayIso) return true;
  if (dateKey > todayIso) return false;
  const startMin = resolveTimeSortMinutes(appointment);
  return startMin < 24 * 60 && startMin < nowMinutes;
}
