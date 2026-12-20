import { extractRequestIp, hashClientIp } from '../../lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin.ts';

interface BanClientBody {
  clientId?: string;
  violatedClauseCode?: string | null;
  violatedClause?: string | null;
  adminNote?: string | null;
  reason?: string | null;
  revokeAuthOnly?: boolean;
}

const UUID_RX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Revogação de acesso no Supabase Auth e banimento definitivo preservador.
 * Nunca exclui histórico concluído, recibos ou movimentações financeiras.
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

  const body = readJsonBody<BanClientBody>(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const rawClause =
    typeof body.violatedClause === 'string' && body.violatedClause.trim()
      ? body.violatedClause.trim().toUpperCase().slice(0, 32)
      : typeof body.violatedClauseCode === 'string' &&
          body.violatedClauseCode.trim()
        ? body.violatedClauseCode.trim().toUpperCase().slice(0, 32)
        : null;
  const reasonText =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : typeof body.adminNote === 'string' && body.adminNote.trim()
        ? body.adminNote.trim().slice(0, 500)
        : 'Banimento definitivo pela administração';

  if (!UUID_RX.test(clientId)) {
    res.status(400).json({ error: 'Identificador da cliente inválido.' });
    return;
  }
  if (clientId === auth.context.profile.id) {
    res
      .status(403)
      .json({ error: 'Não é possível banir a própria conta administrativa.' });
    return;
  }

  const { data: targetProfile, error: targetErr } = await supabaseAdmin
    .from('profiles')
    .select('id, role, account_status')
    .eq('id', clientId)
    .maybeSingle();

  if (targetErr) {
    res.status(500).json({ error: 'Não foi possível carregar a cliente.' });
    return;
  }

  const revokeAuthOnly = body.revokeAuthOnly === true;

  if (targetProfile && (targetProfile.role === 'owner' || targetProfile.role === 'admin')) {
    res
      .status(403)
      .json({ error: 'Não é possível banir uma conta administrativa.' });
    return;
  }

  const targetStatus =
    typeof targetProfile?.account_status === 'string'
      ? targetProfile.account_status.toLowerCase()
      : null;

  if (revokeAuthOnly) {
    if (targetProfile && targetStatus !== 'banned') {
      res.status(409).json({
        error: 'A cliente ainda não foi marcada como banida no banco de dados.',
      });
      return;
    }
  } else if (!targetProfile) {
    res.status(404).json({ error: 'Cliente não encontrada.' });
    return;
  }

  let payload: Record<string, unknown> = {};
  if (!revokeAuthOnly) {
    const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
      'admin_ban_and_erase_client',
      {
        p_client_id: clientId,
        p_reason: reasonText,
        p_violated_clause: rawClause,
      },
    );
    payload = asRecord(rpcRes);

    if (rpcErr || (payload.banned !== true && payload.ok !== true)) {
      res.status(409).json({
        error:
          (typeof payload.error === 'string' && payload.error) ||
          (typeof payload.message === 'string' && payload.message) ||
          rpcErr?.message ||
          'Não foi possível concluir o banimento definitivo.',
      });
      return;
    }
  }

  // Revoga sessões ativas e bloqueia definitivamente no Supabase Auth sem apagar histórico.
  let authRevoked = payload.auth_revoked === true;
  let authBanWarning: string | null = null;
  try {
    await supabaseAdmin.auth.admin.signOut(clientId, 'global').catch(() => undefined);
    const { error: banAuthErr } = await supabaseAdmin.auth.admin.updateUserById(
      clientId,
      { ban_duration: '876000h' },
    );
    if (banAuthErr) {
      authBanWarning = banAuthErr.message;
    } else {
      authRevoked = true;
    }
  } catch (err) {
    authBanWarning = err instanceof Error ? err.message : 'Falha na revogação Auth';
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  await supabaseAdmin
    .from('audit_logs')
    .insert({
      user_id: auth.context.profile.id,
      action: revokeAuthOnly
        ? 'admin_ban_client_auth_revoked'
        : 'admin_ban_client_endpoint',
      resource: 'profiles',
      details: {
        client_id: clientId,
        violated_clause: rawClause,
        auth_revoked: authRevoked,
        auth_warning: authBanWarning,
      },
      ip_address: ipHash,
    })
    .then(() => undefined, () => undefined);

  res.status(200).json({
    ok: true,
    erased: false,
    banned: true,
    alreadyBanned: payload.already_banned === true,
    authRevoked,
    authBanned: authRevoked,
    authDeleted: false,
    clauseCode:
      typeof payload.violated_clause === 'string'
        ? payload.violated_clause
        : rawClause ?? '',
    clauseTitle:
      typeof payload.clause_title === 'string' ? payload.clause_title : '',
    cancelledFutureAppointmentsCount: Number(
      payload.cancelled_future_count ??
        payload.cancelled_future_appointments_count ??
        0,
    ),
    updatedCashOverview: payload.updated_cash_overview ?? null,
    historyPreserved: true,
    physicalDelete: false,
  });
}
