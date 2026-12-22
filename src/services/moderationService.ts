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
import {
  parseModerationStatusPayload,
  parsePreregistrationPhoneRestrictionPayload,
  parseSignupIdentityRestrictionPayload,
  type ModerationNoticePayload,
  type PreregistrationPhoneRestrictionResult,
  type SignupIdentityRestrictionResult,
} from '../utils/moderationNotice';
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
  readonly code?: string | null;
  readonly restrictionKind?: 'blocked' | 'banned' | 'none' | null;
  readonly moderationStatus?: string | null;
  readonly reason?: string | null;
  readonly respectfulMessage?: string | null;
  readonly remainingDays?: number | null;
}

export type IdentityAccessCheckResult = IdentityAccessResult;

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseIdentityAccessPayload(raw: unknown): IdentityAccessResult {
  const obj = asObj(raw);
  const code = obj.code ? String(obj.code) : null;
  const moderationStatus = obj.moderation_status
    ? String(obj.moderation_status)
    : null;
  const rawStatus = String(obj.status ?? moderationStatus ?? 'ok');
  const mappedRawStatus =
    rawStatus === 'active' ? 'ok' : rawStatus;
  const status: IdentityRestrictionStatus =
    mappedRawStatus === 'banned' ||
    mappedRawStatus === 'blocked_temporary' ||
    mappedRawStatus === 'blocked_indefinite' ||
    mappedRawStatus === 'already_exists'
      ? mappedRawStatus
      : 'ok';
  const restrictionKindRaw = String(obj.restriction_kind ?? '');
  const restrictionKind =
    restrictionKindRaw === 'blocked' ||
    restrictionKindRaw === 'banned' ||
    restrictionKindRaw === 'none'
      ? (restrictionKindRaw as 'blocked' | 'banned' | 'none')
      : status === 'banned'
        ? 'banned'
        : status === 'blocked_temporary' || status === 'blocked_indefinite'
          ? 'blocked'
          : null;
  const remainingDaysRaw = Number(obj.remaining_days ?? NaN);

  return {
    allowed:
      obj.allowed !== false &&
      status === 'ok' &&
      code !== 'ACCOUNT_MODERATED' &&
      code !== 'IDENTITY_RESTRICTED',
    status,
    blockedUntil: obj.blocked_until ? String(obj.blocked_until) : null,
    clauseCode: obj.clause_code
      ? String(obj.clause_code)
      : obj.violated_clause
        ? String(obj.violated_clause)
        : null,
    clauseTitle: obj.clause_title ? String(obj.clause_title) : null,
    clauseSummary: obj.clause_summary ? String(obj.clause_summary) : null,
    studioWhatsapp: obj.studio_whatsapp ? String(obj.studio_whatsapp) : null,
    studioInstagram: obj.studio_instagram ? String(obj.studio_instagram) : null,
    matchedFields: Array.isArray(obj.matched_fields)
      ? obj.matched_fields.map((v) => String(v))
      : undefined,
    code,
    restrictionKind,
    moderationStatus,
    reason: obj.reason ? String(obj.reason) : null,
    respectfulMessage: obj.respectful_message
      ? String(obj.respectful_message)
      : obj.message
        ? String(obj.message)
        : null,
    remainingDays: Number.isFinite(remainingDaysRaw) ? remainingDaysRaw : null,
  };
}

export async function checkIdentityAccess(input: {
  readonly mode: 'login' | 'signup';
  readonly email?: string | null;
  readonly cpf?: string | null;
  readonly phone?: string | null;
  readonly fullName?: string | null;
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
        fullName: input.fullName?.trim() || null,
        full_name: input.fullName?.trim() || null,
      }),
    });
    const json = await res.json().catch(() => null);
    const payload = parseIdentityAccessPayload(json);
    // Bloqueio de login e restrição de cadastro voltam como HTTP 403 com
    // código estável. Esses dois casos nunca viram fail-open silencioso.
    if (
      payload.code === 'ACCOUNT_MODERATED' ||
      payload.code === 'IDENTITY_RESTRICTED'
    ) {
      return payload;
    }
    if (!res.ok) {
      return { allowed: true, status: 'ok' };
    }
    if (!json || typeof json !== 'object') {
      return { allowed: true, status: 'ok' };
    }
    return payload;
  } catch {
    return { allowed: true, status: 'ok' };
  }
}

export async function checkClientLoginModerationStatus(
  identifier: string,
): Promise<ModerationNoticePayload | null> {
  const cleanIdentifier = identifier.trim();
  if (!cleanIdentifier) return null;

  try {
    const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();
    if (!client) return null;

    const { data, error } = await client.rpc(
      'check_client_login_moderation_status',
      { p_identifier: cleanIdentifier },
    );
    if (error || !data) return null;
    return parseModerationStatusPayload(data);
  } catch {
    return null;
  }
}

export async function validateSignupIdentityRestrictions(input: {
  readonly fullName: string;
  readonly phone: string;
  readonly email: string;
  readonly cpf?: string | null;
}): Promise<SignupIdentityRestrictionResult> {
  try {
    const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();
    if (!client) {
      return {
        allowed: true,
        restrictionKind: 'none',
        matchedFields: [],
        respectfulMessage: null,
        reason: null,
        violatedClause: null,
        blockedUntil: null,
        remainingDays: null,
      };
    }

    const { data, error } = await client.rpc(
      'validate_signup_identity_restrictions',
      {
        p_full_name: input.fullName.trim() || null,
        p_phone: input.phone.trim() || null,
        p_email: input.email.trim().toLowerCase() || null,
        p_cpf: input.cpf?.trim() ? input.cpf.trim() : null,
      },
    );
    if (error || !data) {
      return {
        allowed: true,
        restrictionKind: 'none',
        matchedFields: [],
        respectfulMessage: null,
        reason: null,
        violatedClause: null,
        blockedUntil: null,
        remainingDays: null,
      };
    }
    return parseSignupIdentityRestrictionPayload(data);
  } catch {
    return {
      allowed: true,
      restrictionKind: 'none',
      matchedFields: [],
      respectfulMessage: null,
      reason: null,
      violatedClause: null,
      blockedUntil: null,
      remainingDays: null,
    };
  }
}

export async function adminCheckPreregistrationPhoneRestriction(
  phone: string,
): Promise<PreregistrationPhoneRestrictionResult> {
  const cleanPhone = phone.trim();
  if (!cleanPhone) {
    return {
      hasRestriction: false,
      restrictionKind: 'none',
      clientId: null,
      clientName: null,
      blockType: null,
      blockedUntil: null,
      remainingDays: null,
      reason: null,
      violatedClause: null,
      message: null,
    };
  }

  try {
    const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();
    if (!client) {
      return {
        hasRestriction: false,
        restrictionKind: 'none',
        clientId: null,
        clientName: null,
        blockType: null,
        blockedUntil: null,
        remainingDays: null,
        reason: null,
        violatedClause: null,
        message: null,
      };
    }

    const { data, error } = await client.rpc(
      'admin_check_preregistration_phone_restriction',
      { p_phone: cleanPhone },
    );
    if (error || !data) {
      return {
        hasRestriction: false,
        restrictionKind: 'none',
        clientId: null,
        clientName: null,
        blockType: null,
        blockedUntil: null,
        remainingDays: null,
        reason: null,
        violatedClause: null,
        message: null,
      };
    }
    return parsePreregistrationPhoneRestrictionPayload(data);
  } catch {
    return {
      hasRestriction: false,
      restrictionKind: 'none',
      clientId: null,
      clientName: null,
      blockType: null,
      blockedUntil: null,
      remainingDays: null,
      reason: null,
      violatedClause: null,
      message: null,
    };
  }
}

function invalidateModerationCaches(includeArchives = false): void {
  const keys = [
    'clients',
    'pre_registered_clients',
    'notifications',
    'admin_notifications',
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
  readonly accountStatus: 'blocked' | 'blocked_temporary' | 'blocked_indefinite';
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
  const clauseCode = input.violatedClauseCode?.trim().toUpperCase() || null;
  const normalizedReason = input.adminNote?.trim().slice(0, 500) || null;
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
      clauseCode: clauseCode ?? '',
      clauseTitle: 'Política de Privacidade',
      cancelledFutureAppointmentsCount: 0,
      updatedCashOverview: null,
    };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const rpcAction =
    input.blockType === 'temporary' ? 'block_temporary' : 'block_indefinite';

  const { data: rpcData, error: rpcError } = await client.rpc(
    'admin_set_client_block_status',
    {
      p_client_id: input.clientId,
      p_action: rpcAction,
      p_reason: normalizedReason,
      p_violated_clause: clauseCode,
      p_blocked_until:
        input.blockType === 'temporary' ? resolvedBlockedUntil : null,
      p_cancel_future_appointments: cancelFuture,
    },
  );

  if (rpcError) {
    console.error('[admin_set_client_block_status] Erro RPC:', {
      code: rpcError.code,
      message: rpcError.message,
    });
    throw new Error(
      translateSupabaseError(rpcError, 'Não foi possível bloquear esta cliente.'),
    );
  }

  const payload = asObj(rpcData);
  if (payload.success !== true && payload.ok !== true) {
    console.error('[admin_set_client_block_status] Retorno inesperado:', payload);
    const errMsg =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Não foi possível bloquear esta cliente.';
    throw new Error(errMsg);
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(payload);
  const cancelledCount = Number(
    payload.cancelled_future_count ??
      payload.cancelled_future_appointments_count ??
      0,
  );
  invalidateModerationCaches(false);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  void triggerBotWorker(sessionToken ?? null, 15);

  const rawStatus = String(payload.account_status ?? '');
  const accountStatus: 'blocked' | 'blocked_temporary' | 'blocked_indefinite' =
    rawStatus === 'blocked' ||
    rawStatus === 'blocked_temporary' ||
    rawStatus === 'blocked_indefinite'
      ? rawStatus
      : input.blockType === 'temporary'
        ? 'blocked_temporary'
        : 'blocked_indefinite';

  return {
    ok: true,
    accountStatus,
    blockedUntil:
      typeof payload.blocked_until === 'string'
        ? payload.blocked_until
        : resolvedBlockedUntil,
    clauseCode:
      typeof payload.violated_clause === 'string'
        ? payload.violated_clause
        : clauseCode ?? '',
    clauseTitle:
      typeof payload.clause_title === 'string' ? payload.clause_title : '',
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
  const normalizedReason = input.adminNote?.trim().slice(0, 500) || null;
  const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();
  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    invalidateModerationCaches(false);
    triggerFinancialRefresh();
    return { ok: true, updatedCashOverview: null };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data: rpcData, error: rpcError } = await client.rpc(
    'admin_set_client_block_status',
    {
      p_client_id: input.clientId,
      p_action: 'unblock',
      p_reason: normalizedReason,
      p_violated_clause: null,
      p_blocked_until: null,
      p_cancel_future_appointments: false,
    },
  );

  if (rpcError) {
    console.error('[admin_set_client_block_status:unblock] Erro RPC:', {
      code: rpcError.code,
      message: rpcError.message,
    });
    throw new Error(
      translateSupabaseError(rpcError, 'Não foi possível desbloquear a conta.'),
    );
  }

  const payload = asObj(rpcData);
  if (payload.success !== true && payload.ok !== true) {
    console.error('[admin_set_client_block_status:unblock] Retorno inesperado:', payload);
    const errMsg =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Não foi possível desbloquear a conta.';
    throw new Error(errMsg);
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(payload);
  invalidateModerationCaches(false);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  void triggerBotWorker(sessionToken ?? null, 15);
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
  const clauseCode = input.violatedClauseCode?.trim().toUpperCase() || null;
  const normalizedReason =
    input.adminNote?.trim().slice(0, 500) ||
    'Banimento definitivo pela administração';
  const client = (await bootstrapSupabaseClient()) ?? getSupabaseClient();

  if (Boolean(import.meta.env.DEV) && !client && !sessionToken) {
    invalidateModerationCaches(true);
    triggerFinancialRefresh();
    return {
      ok: true,
      clauseCode: clauseCode ?? 'CL-08',
      authRevoked: true,
      updatedCashOverview: null,
    };
  }
  if (!client) {
    throw new Error('Conexão com o banco de dados indisponível no momento.');
  }

  const { data: rpcData, error: rpcError } = await client.rpc(
    'admin_ban_and_erase_client',
    {
      p_client_id: input.clientId,
      p_reason: normalizedReason,
      p_violated_clause: clauseCode,
    },
  );

  if (rpcError) {
    console.error('[admin_ban_and_erase_client] Erro RPC:', {
      code: rpcError.code,
      message: rpcError.message,
    });
    throw new Error(
      translateSupabaseError(
        rpcError,
        'Não foi possível banir definitivamente esta conta.',
      ),
    );
  }

  const payload = asObj(rpcData);
  if (payload.banned !== true && payload.ok !== true) {
    console.error('[admin_ban_and_erase_client] Retorno inesperado:', payload);
    const errMsg =
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Não foi possível banir definitivamente esta conta.';
    throw new Error(errMsg);
  }

  // Revogação complementar via backend com service_role (signOut + ban_duration)
  // sem desfazer o banimento no banco caso o Auth falhe temporariamente.
  let authRevoked = payload.auth_revoked === true;
  try {
    const headers = await buildAuthenticatedHeaders(sessionToken, true);
    const revokeRes = await apiFetch('/api/admin/ban-client', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        clientId: input.clientId,
        revokeAuthOnly: true,
        violatedClause: clauseCode,
        reason: normalizedReason,
      }),
    });
    if (revokeRes.ok) {
      authRevoked = true;
    } else {
      console.warn(
        '[admin_ban_and_erase_client] Revogação auxiliar no Auth retornou status:',
        revokeRes.status,
      );
    }
  } catch (authErr) {
    console.warn(
      '[admin_ban_and_erase_client] Falha temporária ao revogar sessão no Auth:',
      authErr,
    );
  }

  const updatedCashOverview = extractUpdatedCashOverviewFromRpc(payload);
  invalidateModerationCaches(true);
  triggerFinancialRefresh(updatedCashOverview ?? undefined);
  void triggerBotWorker(sessionToken ?? null, 15);
  return {
    ok: true,
    clauseCode:
      typeof payload.violated_clause === 'string'
        ? payload.violated_clause
        : clauseCode ?? 'CL-08',
    authRevoked,
    updatedCashOverview,
  };
}
