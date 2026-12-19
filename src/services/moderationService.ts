import { getSupabaseClient } from '../lib/supabase';
import { buildAuthenticatedHeaders } from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import { invalidateFinanceCaches } from './financeService';
import { dispatchPushNotification } from './pushService';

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
    const res = await fetch('/api/auth/check-identity', {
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

export async function blockClientAccount(
  input: {
    readonly clientId: string;
    readonly blockType: 'temporary' | 'indefinite';
    readonly violatedClauseCode: string;
    readonly days?: number | null;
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
}> {
  if (Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken) {
    const blockedUntil =
      input.blockType === 'temporary' && input.days
        ? new Date(Date.now() + input.days * 86400_000).toISOString()
        : null;
    invalidateFinanceCaches();
    return {
      ok: true,
      accountStatus:
        input.blockType === 'temporary'
          ? 'blocked_temporary'
          : 'blocked_indefinite',
      blockedUntil,
      clauseCode: input.violatedClauseCode,
      clauseTitle: 'Cláusula da Política de Privacidade',
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await fetch('/api/admin/block-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(input),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    accountStatus?: 'blocked_temporary' | 'blocked_indefinite';
    blockedUntil?: string | null;
    clauseCode?: string;
    clauseTitle?: string;
    push?: {
      title?: string;
      body?: string;
      url?: string;
      recipientUserId?: string;
    };
    error?: unknown;
  }>(res);

  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(body, 'Não foi possível bloquear esta cliente.'),
    );
  }

  if (body.push?.recipientUserId) {
    void dispatchPushNotification(
      {
        event_type: 'client_account_blocked',
        category: 'accounts',
        recipient_role: 'client',
        recipient_user_id: body.push.recipientUserId,
        title: body.push.title ?? 'Sua conta foi bloqueada',
        body: body.push.body ?? 'Verifique o status da sua conta no aplicativo.',
        url: body.push.url ?? '/conta',
      },
      sessionToken,
    ).catch(() => undefined);
  }

  invalidateFinanceCaches();

  return {
    ok: true,
    accountStatus: body.accountStatus ?? 'blocked_indefinite',
    blockedUntil: body.blockedUntil ?? null,
    clauseCode: body.clauseCode ?? input.violatedClauseCode,
    clauseTitle: body.clauseTitle ?? '',
  };
}

export async function unblockClientAccount(
  input: {
    readonly clientId: string;
    readonly adminNote?: string | null;
  },
  sessionToken?: string | null,
): Promise<{ readonly ok: true }> {
  if (Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken) {
    invalidateFinanceCaches();
    return { ok: true };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await fetch('/api/admin/unblock-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(input),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    push?: {
      title?: string;
      body?: string;
      url?: string;
      recipientUserId?: string;
    };
    error?: unknown;
  }>(res);

  if (!res.ok || !body?.ok) {
    throw new Error(
      extractApiErrorMessage(body, 'Não foi possível desbloquear a conta.'),
    );
  }

  if (body.push?.recipientUserId) {
    void dispatchPushNotification(
      {
        event_type: 'client_account_unblocked',
        category: 'accounts',
        recipient_role: 'client',
        recipient_user_id: body.push.recipientUserId,
        title: body.push.title ?? 'Sua conta foi liberada',
        body:
          body.push.body ??
          'Você já pode agendar e enviar mensagens novamente.',
        url: body.push.url ?? '/agendamento',
      },
      sessionToken,
    ).catch(() => undefined);
  }

  invalidateFinanceCaches();
  return { ok: true };
}

export async function banAndEraseClientAccount(
  input: {
    readonly clientId: string;
    readonly violatedClauseCode: string;
    readonly adminNote?: string | null;
  },
  sessionToken?: string | null,
): Promise<{ readonly ok: true; readonly clauseCode: string }> {
  if (Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken) {
    invalidateFinanceCaches();
    return { ok: true, clauseCode: input.violatedClauseCode };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const res = await fetch('/api/admin/ban-client', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(input),
  });
  const body = await readApiJsonSafe<{
    ok?: boolean;
    clauseCode?: string;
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

  invalidateFinanceCaches();
  return {
    ok: true,
    clauseCode: body.clauseCode ?? input.violatedClauseCode,
  };
}
