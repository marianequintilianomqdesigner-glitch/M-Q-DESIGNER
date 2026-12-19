import { apiFetch } from '../lib/apiFetch';
import { translateSupabaseError } from '../lib/safeSupabaseCall';
import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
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
  const reasonText =
    input.adminNote?.trim().slice(0, 500) ||
    (input.blockType === 'temporary'
      ? 'Bloqueio temporário aplicado pela administração'
      : 'Bloqueio indeterminado aplicado pela administração');
  const cancelFuture = input.cancelFutureAppointments !== false;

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

  const pAction =
    input.blockType === 'temporary' ? 'block_temporary' : 'block_indefinite';

  const { data, error } = await client.rpc('admin_set_client_block_status', {
    p_client_id: input.clientId,
    p_action: pAction,
    p_reason: reasonText,
    p_violated_clause: clauseCode || null,
    p_blocked_until: resolvedBlockedUntil,
    p_cancel_future_appointments: cancelFuture,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(error, 'Não foi possível bloquear esta cliente.'),
    );
  }

  const raw = asObj(data);
  if (raw.ok === false) {
    throw new Error(
      typeof raw.error === 'string' && raw.error.trim()
        ? raw.error.trim()
        : 'Não foi possível bloquear esta cliente.',
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(raw);
  const cancelledCount = Number.isFinite(
    Number(
      raw.cancelled_future_appointments_count ??
        raw.cancelled_appointments_count ??
        0,
    ),
  )
    ? Math.max(
        0,
        Math.floor(
          Number(
            raw.cancelled_future_appointments_count ??
              raw.cancelled_appointments_count ??
              0,
          ),
        ),
      )
    : 0;

  invalidateModerationCaches(false);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  triggerBotWorker(sessionToken ?? null, 15);

  return {
    ok: true,
    accountStatus:
      raw.account_status === 'blocked_temporary'
        ? 'blocked_temporary'
        : raw.account_status === 'blocked_indefinite'
          ? 'blocked_indefinite'
          : pAction === 'block_temporary'
            ? 'blocked_temporary'
            : 'blocked_indefinite',
    blockedUntil:
      typeof raw.blocked_until === 'string' && raw.blocked_until.trim()
        ? raw.blocked_until.trim()
        : resolvedBlockedUntil,
    clauseCode:
      typeof raw.violated_clause === 'string' && raw.violated_clause.trim()
        ? raw.violated_clause.trim()
        : clauseCode,
    clauseTitle:
      typeof raw.clause_title === 'string' ? raw.clause_title : '',
    cancelledFutureAppointmentsCount: cancelledCount,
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

  const { data, error } = await client.rpc('admin_set_client_block_status', {
    p_client_id: input.clientId,
    p_action: 'unblock',
    p_reason:
      input.adminNote?.trim().slice(0, 500) ||
      'Conta desbloqueada pela administração',
    p_violated_clause: null,
    p_blocked_until: null,
    p_cancel_future_appointments: false,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(error, 'Não foi possível desbloquear a conta.'),
    );
  }

  const raw = asObj(data);
  if (raw.ok === false) {
    throw new Error(
      typeof raw.error === 'string' && raw.error.trim()
        ? raw.error.trim()
        : 'Não foi possível desbloquear a conta.',
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(raw);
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
  const clauseCode = input.violatedClauseCode?.trim().toUpperCase() || '';
  const reasonText =
    input.adminNote?.trim().slice(0, 500) ||
    'Banimento definitivo aplicado pela administração';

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

  // 1. Executa a RPC atômica oficial `admin_ban_and_erase_client`
  // (bloqueia futuros cadastros via hash, cancela futuros ativos e preserva histórico concluído em Arquivos e Caixa)
  const { data, error } = await client.rpc('admin_ban_and_erase_client', {
    p_client_id: input.clientId,
    p_reason: reasonText,
    p_violated_clause: clauseCode || null,
  });

  if (error) {
    throw new Error(
      translateSupabaseError(
        error,
        'Não foi possível banir definitivamente esta conta agora.',
      ),
    );
  }

  const raw = asObj(data);
  if (raw.ok === false || raw.banned === false) {
    throw new Error(
      typeof raw.error === 'string' && raw.error.trim()
        ? raw.error.trim()
        : 'Não foi possível confirmar o banimento definitivo desta conta.',
    );
  }

  // 2. Revoga sessão e desativa/bane definitivamente no Supabase Auth via endpoint administrativo seguro
  let authRevoked = false;
  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const res = await apiFetch('/api/admin/ban-client', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        clientId: input.clientId,
        revokeAuthOnly: true,
        violatedClauseCode: clauseCode || null,
        violatedClause: clauseCode || null,
        reason: reasonText,
        adminNote: reasonText,
      }),
    });
    if (res.ok) {
      authRevoked = true;
    }
  } catch {
    // O banimento no banco e os hashes de proteção já foram gravados com sucesso
    authRevoked = false;
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(raw);
  invalidateModerationCaches(true);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  triggerBotWorker(sessionToken ?? null, 15);

  return {
    ok: true,
    clauseCode,
    authRevoked,
    updatedCashOverview,
  };
}
