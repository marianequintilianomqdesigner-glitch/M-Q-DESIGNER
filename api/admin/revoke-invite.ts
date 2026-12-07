import { extractRequestIp } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface RevokeInviteBody {
  invitationId?: string;
}

/**
 * Serverless Function: POST /api/admin/revoke-invite
 * Revoga um convite administrativo pendente (acesso estrito à role 'owner').
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const authCheck = await requireAdminRole(req, ['owner']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ error: authCheck.error });
    return;
  }

  const body = readJsonBody<RevokeInviteBody>(req);
  const invitationId =
    typeof body.invitationId === 'string' ? body.invitationId.trim() : '';

  if (!invitationId) {
    res.status(400).json({ error: 'Identificador do convite não informado.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de banco de dados administrativo não configurado.',
    });
    return;
  }

  const { data: updated, error } = await supabaseAdmin
    .from('admin_invitations')
    .update({ status: 'revoked' })
    .eq('id', invitationId)
    .eq('status', 'pending')
    .select('id, status')
    .maybeSingle();

  if (error || !updated) {
    res.status(404).json({
      error: 'Convite pendente não encontrado ou já finalizado.',
    });
    return;
  }

  const ipAddress = extractRequestIp(req.headers ?? {});
  await supabaseAdmin.from('audit_logs').insert({
    user_id: authCheck.context.profile.id,
    action: 'admin_invite_revoked',
    resource: 'admin_invitations',
    details: { invitation_id: invitationId },
    ip_address: ipAddress,
  });

  res.status(200).json({ ok: true, id: updated.id, status: updated.status });
}
