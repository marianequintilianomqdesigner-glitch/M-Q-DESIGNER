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

interface BanClientBody {
  clientId?: string;
  violatedClauseCode?: string | null;
  violatedClause?: string | null;
  adminNote?: string | null;
  reason?: string | null;
  /** Legado: mesmo comportamento; a RPC idempotente também revoga o acesso. */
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
 * Banimento preservador atômico. A RPC guarda os hashes, ofusca o perfil,
 * cancela somente futuros ativos e revoga Auth/sessões/push por UPDATE.
 * Não há deleteUser, DELETE de registros ou fallback destrutivo.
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
      ? body.violatedClause.trim().toUpperCase()
      : typeof body.violatedClauseCode === 'string' &&
          body.violatedClauseCode.trim()
        ? body.violatedClauseCode.trim().toUpperCase()
        : null;
  const reasonText =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : typeof body.adminNote === 'string' && body.adminNote.trim()
        ? body.adminNote.trim().slice(0, 500)
        : 'Banimento definitivo preservador pela administração';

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
  if (!targetProfile) {
    res.status(404).json({ error: 'Cliente não encontrada.' });
    return;
  }
  if (targetProfile.role === 'owner' || targetProfile.role === 'admin') {
    res
      .status(403)
      .json({ error: 'Não é possível banir uma conta administrativa.' });
    return;
  }

  // Compatibilidade com consumidores que já baniram pelo cliente e chamam este
  // endpoint somente para revogar o Auth. Nesse modo não podemos banir novamente:
  // exigimos o estado preservado e deixamos a RPC fazer a revogação idempotente.
  const revokeAuthOnly = body.revokeAuthOnly === true;
  const targetStatus =
    typeof targetProfile.account_status === 'string'
      ? targetProfile.account_status.toLowerCase()
      : null;
  if (revokeAuthOnly && targetStatus !== 'banned') {
    res.status(409).json({
      error: 'A cliente ainda não foi marcada como banida no banco de dados.',
    });
    return;
  }

  const { data: rpcRes, error: rpcErr } = await callAdminPreservationRpc(
    supabaseAdmin,
    auth.context.profile.id,
    'ban_client',
    {
      client_id: clientId,
      reason: reasonText,
      violated_clause: rawClause,
    },
  );
  const payload = asRecord(rpcRes);

  if (rpcErr || payload.ok !== true) {
    res.status(409).json({
      error:
        (typeof payload.error === 'string' && payload.error) ||
        (typeof payload.message === 'string' && payload.message) ||
        rpcErr?.message ||
        'Não foi possível concluir o banimento preservador.',
    });
    return;
  }

  const authRevoked = payload.auth_revoked === true;
  res.status(200).json({
    ok: true,
    erased: false,
    banned: true,
    alreadyBanned: payload.already_banned === true,
    authRevoked,
    authBanned: authRevoked,
    authDeleted: false,
    clauseCode:
      typeof payload.clause_code === 'string'
        ? payload.clause_code
        : rawClause ?? '',
    clauseTitle:
      typeof payload.clause_title === 'string' ? payload.clause_title : '',
    cancelledFutureAppointmentsCount: Number(
      payload.cancelled_future_appointments_count ??
        payload.cancelled_appointments_count ??
        0,
    ),
    historyPreserved: payload.history_preserved !== false,
    physicalDelete: false,
  });
}
