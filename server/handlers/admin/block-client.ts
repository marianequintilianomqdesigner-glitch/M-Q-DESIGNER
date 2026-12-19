import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin.ts';
import { callAdminPreservationRpc } from '../../lib/adminPreservation.ts';

interface BlockClientBody {
  clientId?: string;
  blockType?: 'temporary' | 'indefinite';
  violatedClauseCode?: string | null;
  violatedClause?: string | null;
  days?: number | null;
  blockedUntilIso?: string | null;
  adminNote?: string | null;
  reason?: string | null;
  cancelFutureAppointments?: boolean;
}

const UUID_RX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Bloqueio administrativo atômico. A RPC preservadora é a única fonte da
 * alteração de status, dos cancelamentos opcionais, da auditoria e das
 * notificações. Não existe fallback de UPDATE/DELETE neste handler.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Servidor Supabase não configurado.' });
    return;
  }

  const body = readJsonBody<BlockClientBody>(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const blockType =
    body.blockType === 'temporary' || body.blockType === 'indefinite'
      ? body.blockType
      : null;
  const clause =
    typeof body.violatedClause === 'string' && body.violatedClause.trim()
      ? body.violatedClause.trim().toUpperCase()
      : typeof body.violatedClauseCode === 'string' &&
          body.violatedClauseCode.trim()
        ? body.violatedClauseCode.trim().toUpperCase()
        : 'CL-03';
  const days =
    blockType === 'temporary' ? Math.floor(Number(body.days ?? 0)) : null;
  const requestedBlockedUntil =
    typeof body.blockedUntilIso === 'string'
      ? body.blockedUntilIso.trim()
      : '';
  const reason =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : typeof body.adminNote === 'string' && body.adminNote.trim()
        ? body.adminNote.trim().slice(0, 500)
        : null;

  if (!UUID_RX.test(clientId)) {
    res.status(400).json({ error: 'Identificador da cliente inválido.' });
    return;
  }
  if (!blockType) {
    res
      .status(400)
      .json({ error: 'Informe o tipo de bloqueio (temporário ou indeterminado).' });
    return;
  }
  if (
    blockType === 'temporary' &&
    !requestedBlockedUntil &&
    (days === null || !Number.isFinite(days) || days < 1 || days > 3650)
  ) {
    res.status(400).json({
      error: 'Informe uma quantidade válida de dias (mínimo 1 dia).',
    });
    return;
  }

  let blockedUntilIso: string | null = null;
  if (blockType === 'temporary') {
    const parsedBlockedUntil = requestedBlockedUntil
      ? Date.parse(requestedBlockedUntil)
      : Date.now() + Number(days) * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(parsedBlockedUntil)) {
      res.status(400).json({
        error: 'Informe uma data e hora válidas para o bloqueio temporário.',
      });
      return;
    }
    if (parsedBlockedUntil <= Date.now()) {
      res.status(400).json({
        error: 'O bloqueio temporário precisa terminar em uma data futura.',
      });
      return;
    }
    blockedUntilIso = new Date(parsedBlockedUntil).toISOString();
  }
  const expectedStatus =
    blockType === 'temporary' ? 'blocked_temporary' : 'blocked_indefinite';

  const { data: rpcRes, error: rpcErr } = await callAdminPreservationRpc(
    supabaseAdmin,
    auth.context.profile.id,
    'set_block_status',
    {
      client_id: clientId,
      action:
        blockType === 'temporary' ? 'block_temporary' : 'block_indefinite',
      reason,
      violated_clause: clause,
      blocked_until: blockedUntilIso,
      cancel_future_appointments: body.cancelFutureAppointments === true,
    },
  );
  const payload = asRecord(rpcRes);

  if (rpcErr || payload.ok !== true) {
    res.status(409).json({
      error:
        (typeof payload.error === 'string' && payload.error) ||
        (typeof payload.message === 'string' && payload.message) ||
        rpcErr?.message ||
        'Não foi possível aplicar o bloqueio preservador.',
    });
    return;
  }

  const accountStatus =
    payload.account_status === 'blocked_temporary' ||
    payload.account_status === 'blocked_indefinite'
      ? payload.account_status
      : expectedStatus;
  const blockedUntil =
    typeof payload.blocked_until === 'string'
      ? payload.blocked_until
      : blockedUntilIso;
  const clauseCode =
    typeof payload.clause_code === 'string'
      ? payload.clause_code
      : typeof payload.violated_clause === 'string'
        ? payload.violated_clause
        : clause;
  const clauseTitle =
    typeof payload.clause_title === 'string' ? payload.clause_title : '';

  res.status(200).json({
    ok: true,
    clientId,
    accountStatus,
    blockedUntil,
    clauseCode,
    clauseTitle,
    cancelledFutureAppointmentsCount: Number(
      payload.cancelled_future_appointments_count ??
        payload.cancelled_appointments_count ??
        0,
    ),
    authSignedOut: payload.access_revoked === true,
    authSessionsRevoked: Number(payload.sessions_revoked ?? 0),
    physicalDelete: false,
  });
}
