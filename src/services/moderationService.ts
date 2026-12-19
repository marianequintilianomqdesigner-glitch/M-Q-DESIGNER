import { apiFetch } from '../lib/apiFetch';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { invalidateSmartCache } from '../store/smartDataCache';
import { triggerFinancialRefresh } from '../hooks/useFinancialSync';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import {
  computeTemporaryBlockUntilIso,
  extractUpdatedCashOverviewFromRpc,
} from '../utils/clientModeration';
import type { CashOverviewPayload } from '../utils/financialSync';
import { invalidateFinanceCaches } from './financeService';
import { triggerBotWorker } from './gmailPushBotService';

export type IdentityRestrictionStatus =
  | 'ok'
  | 'banned'
  | 'blocked_temporary'
  | 'blocked_indefinite'
  | 'already_exists';

export interface IdentityAccessResult {
  readonly allowed: boolean;
  readonly status: IdentityRestrictionStatus;
  readonly blockedUntil?: string | null;
  readonly clauseCode?: string | null;
  readonly clauseTitle?: string | null;
  readonly clauseSummary?: string | null;
  readonly studioWhatsapp?: string | null;
  readonly studioInstagram?: string | null;
  readonly matchedFields?: readonly string[];
}

export type IdentityAccessCheckResult = IdentityAccessResult;

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseIdentityAccessPayload(raw: unknown): IdentityAccessResult {
  const obj = asObj(raw);
  const rawStatus = String(obj.status ?? 'ok');
  const status: IdentityRestrictionStatus =
    rawStatus === 'banned' ||
    rawStatus === 'blocked_temporary' ||
    rawStatus === 'blocked_indefinite' ||
    rawStatus === 'already_exists'
      ? rawStatus
      : 'ok';

  return {
    allowed: obj.allowed !== false && status === 'ok',
    status,
    blockedUntil: obj.blocked_until ? String(obj.blocked_until) : null,
    clauseCode: obj.clause_code ? String(obj.clause_code) : null,
    clauseTitle: obj.clause_title ? String(obj.clause_title) : null,
    clauseSummary: obj.clause_summary ? String(obj.clause_summary) : null,
    studioWhatsapp: obj.studio_whatsapp ? String(obj.studio_whatsapp) : null,
    studioInstagram: obj.studio_instagram ? String(obj.studio_instagram) : null,
    matchedFields: Array.isArray(obj.matched_fields)
      ? obj.matched_fields.map((v) => String(v))
      : undefined,
  };
}

export async function checkIdentityAccess(input: {
  readonly mode: 'login' | 'signup';
  readonly email?: string | null;
  readonly cpf?: string | null;
  readonly phone?: string | null;
}): Promise<IdentityAccessResult> {
  try {
    const res = await apiFetch('/api/auth/check-identity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: input.mode,
        email: input.email?.trim() || null,
        cpf: input.cpf?.trim() || null,
        phone: input.phone?.trim() || null,
      }),
    });
    if (!res.ok) {
      return { allowed: true, status: 'ok' };
    }
    const json = await res.json();
    return parseIdentityAccessPayload(json);
  } catch {
    return { allowed: true, status: 'ok' };
  }
}

function invalidateModerationCaches(includeArchives = false): void {
  const keys = [
    'clients',
    'appointments',
    'agenda_grid',
    'cash',
    'dashboard',
    'pendencies',
    'admin:crm',
    'finance:crm',
    'admin:agenda',
    'admin:cash',
    'admin:dashboard',
    'admin:pendencies',
  ];
  if (includeArchives) {
    keys.push('archives');
  }
  invalidateSmartCache(keys, { backgroundRefresh: true });
  invalidateFinanceCaches();
}

export async function blockClientAccount(
  input: {
    readonly clientId: string;
    readonly blockType: 'temporary' | 'indefinite';
    readonly violatedClauseCode?: string | null;
    readonly days?: number | null;
    readonly blockedUntilIso?: string | null;
    readonly adminNote?: string | null;
    readonly cancelFutureAppointments?: boolean;
  },
  sessionToken?: string | null,
): Promise<{
  readonly ok: true;
  readonly accountStatus: 'blocked_temporary' | 'blocked_indefinite';
  readonly blockedUntil: string | null;
  readonly clauseCode: string;
  readonly clauseTitle: string;
  readonly cancelledFutureAppointmentsCount: number;
  readonly updatedCashOverview: CashOverviewPayload | null;
}> {
  const resolvedBlockedUntil =
    input.blockType === 'temporary'
      ? input.blockedUntilIso?.trim() ||
        computeTemporaryBlockUntilIso({
          mode: 'days',
          days: Number(input.days ?? 7),
        })
      : null;
  const clauseCode = input.violatedClauseCode?.trim().toUpperCase() || '';
  const cancelFuture = input.cancelFutureAppointments === true;
  const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();

  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    invalidateModerationCaches(false);
    triggerFinancialRefresh();
    return {
      ok: true,
      accountStatus:
        input.blockType === 'temporary'
          ? 'blocked_temporary'
          : 'blocked_indefinite',
      blockedUntil: resolvedBlockedUntil,
      clauseCode,
      clauseTitle: 'Política de Privacidade',
      cancelledFutureAppointmentsCount: 0,
      updatedCashOverview: null,
    };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await apiFetch('/api/admin/block-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      clientId: input.clientId,
      blockType: input.blockType,
      days: input.blockType === 'temporary' ? input.days ?? null : null,
      blockedUntilIso: resolvedBlockedUntil,
      violatedClauseCode: clauseCode || null,
      adminNote: input.adminNote ?? null,
      cancelFutureAppointments: cancelFuture,
    }),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    accountStatus?: 'blocked_temporary' | 'blocked_indefinite';
    blockedUntil?: string | null;
    clauseCode?: string;
    clauseTitle?: string;
    cancelledFutureAppointmentsCount?: number;
    updatedCashOverview?: unknown;
    error?: unknown;
  }>(res);

  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(body, 'Não foi possível bloquear esta cliente.'),
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(body);
  const cancelledCount = Number(body.cancelledFutureAppointmentsCount ?? 0);
  invalidateModerationCaches(false);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  triggerBotWorker(sessionToken ?? null, 15);

  return {
    ok: true,
    accountStatus:
      body.accountStatus ??
      (input.blockType === 'temporary'
        ? 'blocked_temporary'
        : 'blocked_indefinite'),
    blockedUntil: body.blockedUntil ?? resolvedBlockedUntil,
    clauseCode: body.clauseCode ?? clauseCode,
    clauseTitle: body.clauseTitle ?? '',
    cancelledFutureAppointmentsCount:
      Number.isFinite(cancelledCount) && cancelledCount > 0
        ? Math.floor(cancelledCount)
        : 0,
    updatedCashOverview,
  };
}

export async function unblockClientAccount(
  input: {
    readonly clientId: string;
    readonly adminNote?: string | null;
  },
  sessionToken?: string | null,
): Promise<{
  readonly ok: true;
  readonly updatedCashOverview: CashOverviewPayload | null;
}> {
  const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();
  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    invalidateModerationCaches(false);
    return { ok: true, updatedCashOverview: null };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await apiFetch('/api/admin/unblock-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(input),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    updatedCashOverview?: unknown;
    error?: unknown;
  }>(res);

  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(body, 'Não foi possível desbloquear a conta.'),
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(body);
  invalidateModerationCaches(false);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  triggerBotWorker(sessionToken ?? null, 15);
  return { ok: true, updatedCashOverview };
}

export async function banAndEraseClientAccount(
  input: {
    readonly clientId: string;
    readonly violatedClauseCode?: string | null;
    readonly adminNote?: string | null;
  },
  sessionToken?: string | null,
): Promise<{
  readonly ok: true;
  readonly clauseCode: string;
  readonly authRevoked: boolean;
  readonly updatedCashOverview: CashOverviewPayload | null;
}> {
  const clauseCode = input.violatedClauseCode?.trim().toUpperCase() || 'CL-05';
  const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();

  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    invalidateModerationCaches(true);
    triggerFinancialRefresh();
    return {
      ok: true,
      clauseCode,
      authRevoked: true,
      updatedCashOverview: null,
    };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  // O handler valida o ator e executa uma única RPC preservadora. Não há
  // chamada de RPC direta do navegador nem fallback destrutivo de Auth.
  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await apiFetch('/api/admin/ban-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      clientId: input.clientId,
      violatedClauseCode: clauseCode,
      adminNote: input.adminNote ?? null,
    }),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    clauseCode?: string;
    authRevoked?: boolean;
    updatedCashOverview?: unknown;
    error?: unknown;
  }>(res);

  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(
        body,
        'Não foi possível banir e preservar esta conta.',
      ),
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(body);
  invalidateModerationCaches(true);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  triggerBotWorker(sessionToken ?? null, 15);
  return {
    ok: true,
    clauseCode: body.clauseCode ?? clauseCode,
    authRevoked: body.authRevoked === true,
    updatedCashOverview,
  };
}
