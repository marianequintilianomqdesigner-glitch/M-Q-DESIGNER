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
  const revokeAuthOnly = body.revokeAuthOnly === true;
  const rawClause =
    typeof body.violatedClause === 'string' && body.violatedClause.trim()
      ? body.violatedClause.trim()
      : typeof body.violatedClauseCode === 'string' && body.violatedClauseCode.trim()
        ? body.violatedClauseCode.trim().toUpperCase()
        : null;
  const rawReason =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : typeof body.adminNote === 'string' && body.adminNote.trim()
        ? body.adminNote.trim().slice(0, 500)
        : null;

  if (!UUID_RX.test(clientId)) {
    res.status(400).json({ error: 'Identificador da cliente inválido.' });
    return;
  }

  // Nunca permite revogar/banir o próprio admin ou qualquer conta administrativa
  if (clientId === auth.context.profile.id) {
    res
      .status(403)
      .json({ error: 'Não é possível banir a própria conta administrativa.' });
    return;
  }

  const { data: targetProfile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, account_status')
    .eq('id', clientId)
    .maybeSingle();

  if (
    targetProfile &&
    (targetProfile.role === 'owner' || targetProfile.role === 'admin')
  ) {
    res
      .status(403)
      .json({ error: 'Não é possível banir uma conta administrativa.' });
    return;
  }

  // Em modo `revokeAuthOnly`, o frontend já executou a RPC `admin_ban_and_erase_client`.
  // Exigimos que o perfil já esteja marcado como `banned` ou tenha sido removido/anonimizado.
  if (revokeAuthOnly) {
    const rawStatus =
      targetProfile && typeof (targetProfile as Record<string, unknown>).account_status === 'string'
        ? String((targetProfile as Record<string, unknown>).account_status).toLowerCase()
        : null;
    if (targetProfile && rawStatus !== 'banned') {
      res.status(409).json({
        error: 'A cliente ainda não foi marcada como banida no banco de dados.',
      });
      return;
    }
  } else {
    if (!targetProfile) {
      res.status(404).json({ error: 'Cliente não encontrada.' });
      return;
    }
    const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
      'admin_ban_and_erase_client',
      {
        p_client_id: clientId,
        p_reason: rawReason ?? 'Banimento definitivo pela administração',
        p_violated_clause: rawClause,
      },
    );
    if (rpcErr) {
      res.status(400).json({
        error:
          rpcErr.message ||
          'Não foi possível executar o banimento definitivo da cliente.',
      });
      return;
    }
    const payload =
      rpcRes && typeof rpcRes === 'object' && !Array.isArray(rpcRes)
        ? (rpcRes as Record<string, unknown>)
        : {};
    if (payload.ok === false || payload.banned === false) {
      res.status(400).json({
        error:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'Não foi possível concluir o banimento definitivo da cliente.',
      });
      return;
    }
  }

  // Revoga sessões ativas e bloqueia/desativa permanentemente no Supabase Auth
  // (sem apagar histórico concluído de atendimentos ou pagamentos)
  let authBanned = false;
  let authSignedOut = false;

  try {
    const authAdmin = supabaseAdmin.auth.admin as unknown as {
      signOut?: (jwtOrUid: string, scope?: string) => Promise<{ error?: { message?: string } | null }>;
      updateUserById?: (
        uid: string,
        attributes: Record<string, unknown>,
      ) => Promise<{ error?: { message?: string } | null }>;
    };

    if (typeof authAdmin.signOut === 'function') {
      const signOutRes = await authAdmin
        .signOut(clientId, 'global')
        .catch(() => ({ error: null }));
      authSignedOut = !signOutRes?.error;
    }

    if (typeof authAdmin.updateUserById === 'function') {
      const banRes = await authAdmin
        .updateUserById(clientId, {
          ban_duration: '876000h',
        })
        .catch((err: unknown) => ({
          error: {
            message: err instanceof Error ? err.message : 'ban_update_failed',
          },
        }));
      authBanned = !banRes?.error;
    }
  } catch {
    authBanned = false;
  }

  // Fallback seguro caso `updateUserById` não esteja disponível ou o usuário precise ser removido no Auth
  let authDeleted = false;
  if (!authBanned) {
    const { error: deleteAuthErr } =
      await supabaseAdmin.auth.admin.deleteUser(clientId);
    if (!deleteAuthErr) {
      authDeleted = true;
      authBanned = true;
    } else if (
      !/not\s*found/i.test(deleteAuthErr.message ?? '')
    ) {
      console.warn(
        '[admin/ban-client] Aviso ao revogar/desativar usuário no Auth:',
        deleteAuthErr.message,
      );
    }
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  await Promise.allSettled([
    supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_revoke_banned_client_auth',
      resource: 'auth.users',
      details: {
        client_id: clientId,
        clause: rawClause,
        auth_banned: authBanned,
        auth_signed_out: authSignedOut,
        auth_deleted: authDeleted,
      },
      ip_address: ipHash,
    }),
  ]);

  res.status(200).json({
    ok: true,
    erased: true,
    authRevoked: authBanned || authSignedOut || authDeleted,
    authBanned,
    authDeleted,
    clauseCode: rawClause ?? '',
  });
}
