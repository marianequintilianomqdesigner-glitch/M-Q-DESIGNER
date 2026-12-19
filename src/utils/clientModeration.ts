import type { ClientAccountStatus, CrmClientSummary } from './crmFinance.ts';
import {
  normalizeCashOverview,
  type CashOverviewPayload,
} from './financialSync.ts';

const INVALID_CLIENT_NAME_VALUES = new Set([
  '',
  'null',
  'undefined',
  'nan',
  'sem nome',
  'sem identificação',
  'sem identificacao',
  'desconhecido',
  'desconhecida',
  'n/a',
  '-',
  '—',
]);

function readCleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (INVALID_CLIENT_NAME_VALUES.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Resolve o nome de exibição da cliente a partir de registros arquivados ou
 * financeiros (mesmo quando `client_id === null && pre_client_id === null`),
 * evitando renderizar `null`, `"undefined"`, `"Sem nome"` ou `"Sem identificação"`.
 */
export function resolveArchivedClientName(
  item: unknown,
  fallbackLabel = 'Cliente arquivado',
): string {
  if (typeof item === 'string') {
    return readCleanName(item) ?? fallbackLabel;
  }
  const obj = asRecord(item);
  if (!obj) return fallbackLabel;

  const metadata = asRecord(obj.metadata);
  const payload = asRecord(obj.payload);

  const candidates: unknown[] = [
    obj.client_name,
    obj.clientName,
    obj.client_name_snapshot,
    obj.clientNameSnapshot,
    obj.client_display_label,
    obj.clientLabel,
    obj.full_name,
    obj.fullName,
    metadata?.client_name,
    metadata?.client_name_snapshot,
    metadata?.clientName,
    metadata?.full_name,
    payload?.client_name,
    payload?.client_name_snapshot,
    payload?.clientName,
    payload?.full_name,
    payload?.anonymized_label,
  ];

  for (const candidate of candidates) {
    const clean = readCleanName(candidate);
    if (clean) return clean;
  }

  return fallbackLabel;
}

/**
 * Apenas agendamentos ativos (`confirmed` ou `suspended`) entram como aviso
 * de agendamentos futuros em fluxos de bloqueio, banimento ou exclusão de
 * pré-cadastro. Atendimentos concluídos, cancelados ou arquivados NUNCA travam
 * moderação nem exclusão.
 */
export function isActiveFutureAppointmentStatus(status: unknown): boolean {
  const normalized =
    typeof status === 'string' ? status.trim().toLowerCase() : '';
  return normalized === 'confirmed' || normalized === 'suspended';
}

export interface AppointmentStatusLike {
  readonly status?: string | null;
  readonly scheduledDate?: string | null;
  readonly scheduled_date?: string | null;
  readonly deleted_at?: string | null;
}

/**
 * Conta apenas agendamentos ativos futuros (`confirmed` ou `suspended`),
 * ignorando totalmente atendimentos concluídos, cancelados, faltas ou excluídos.
 */
export function countActiveFutureAppointments(
  appointments: readonly AppointmentStatusLike[],
  todayIso?: string | null,
): number {
  const refDate =
    typeof todayIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayIso.trim())
      ? todayIso.trim()
      : null;

  let count = 0;
  for (const apt of appointments) {
    if (apt.deleted_at) continue;
    if (!isActiveFutureAppointmentStatus(apt.status)) continue;
    const rawDate = (apt.scheduledDate ?? apt.scheduled_date ?? '').slice(0, 10);
    if (refDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && rawDate < refDate) {
      continue;
    }
    count += 1;
  }
  return count;
}

/**
 * Verifica se a conta da cliente está banida definitivamente.
 */
export function isClientBannedStatus(
  status: ClientAccountStatus | string | null | undefined,
): boolean {
  return (
    typeof status === 'string' && status.trim().toLowerCase() === 'banned'
  );
}

/**
 * Verifica se a conta da cliente está bloqueada (temporária ou indeterminada).
 */
export function isClientBlockedStatus(
  status: ClientAccountStatus | string | null | undefined,
): boolean {
  const s = typeof status === 'string' ? status.trim().toLowerCase() : '';
  return (
    s === 'blocked' ||
    s === 'blocked_temporary' ||
    s === 'blocked_indefinite'
  );
}

/**
 * Separa clientes banidas da listagem ativa do CRM para que contas banidas
 * nunca poluam as abas de clientes ativas/inativas/todas, mantendo-as apenas
 * no filtro dedicado "Banidas".
 */
export function partitionCrmClientsByModeration<
  T extends Pick<CrmClientSummary, 'accountStatus'>,
>(clients: readonly T[]): {
  readonly nonBanned: T[];
  readonly blocked: T[];
  readonly banned: T[];
} {
  const nonBanned: T[] = [];
  const blocked: T[] = [];
  const banned: T[] = [];

  for (const client of clients) {
    if (isClientBannedStatus(client.accountStatus)) {
      banned.push(client);
      continue;
    }
    nonBanned.push(client);
    if (isClientBlockedStatus(client.accountStatus)) {
      blocked.push(client);
    }
  }

  return { nonBanned, blocked, banned };
}

/**
 * Calcula o timestamp ISO (`blocked_until`) para bloqueio temporário por dias
 * ou por data alvo explícita (`YYYY-MM-DD`, fim do dia em America/Porto_Velho -04:00).
 */
export function computeTemporaryBlockUntilIso(
  input:
    | { readonly mode: 'days'; readonly days: number; readonly nowMs?: number }
    | { readonly mode: 'date'; readonly untilDateIso: string },
): string | null {
  if (input.mode === 'date') {
    const clean = input.untilDateIso.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
    const parsed = Date.parse(`${clean}T23:59:59-04:00`);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed).toISOString();
  }

  const safeDays = Math.floor(Number(input.days));
  if (!Number.isFinite(safeDays) || safeDays < 1) return null;
  const clamped = Math.min(3650, safeDays);
  const baseMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  return new Date(baseMs + clamped * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Extrai e normaliza `updated_cash_overview` retornado pelas RPCs de
 * exclusão de agendamento, bloqueio/banimento ou exclusão de pré-cadastro.
 */
export function extractUpdatedCashOverviewFromRpc(
  raw: unknown,
): CashOverviewPayload | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const candidate = obj.updated_cash_overview ?? obj.updatedCashOverview;
  if (!candidate || typeof candidate !== 'object') return null;
  return normalizeCashOverview(candidate);
}
