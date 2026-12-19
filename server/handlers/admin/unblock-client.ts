import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin.ts';

interface UnblockClientBody {
  clientId?: string;
  adminNote?: string | null;
  reason?: string | null;
}

const UUID_RX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Desbloqueio atômico via RPC `admin_set_client_block_status`. */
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

  const body = readJsonBody<UnblockClientBody>(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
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

  const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
    'admin_set_client_block_status',
    {
      p_client_id: clientId,
      p_action: 'unblock',
      p_reason: reason,
      p_violated_clause: null,
      p_blocked_until: null,
      p_cancel_future_appointments: false,
    },
  );
  const payload = asRecord(rpcRes);

  if (rpcErr || (payload.success !== true && payload.ok !== true)) {
    res.status(409).json({
      error:
        (typeof payload.error === 'string' && payload.error) ||
        (typeof payload.message === 'string' && payload.message) ||
        rpcErr?.message ||
        'Não foi possível desbloquear a conta.',
    });
    return;
  }

  res.status(200).json({
    ok: true,
    clientId,
    accountStatus: 'active',
    updatedCashOverview: payload.updated_cash_overview ?? null,
    physicalDelete: false,
  });
}
