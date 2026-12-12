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

interface UnblockClientBody {
  clientId?: string;
  adminNote?: string | null;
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

  const body = readJsonBody<UnblockClientBody>(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const adminNote =
    typeof body.adminNote === 'string' && body.adminNote.trim()
      ? body.adminNote.trim().slice(0, 500)
      : null;

  if (!UUID_RX.test(clientId)) {
    res.status(400).json({ error: 'Identificador da cliente inválido.' });
    return;
  }

  const { data: targetProfile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, account_status')
    .eq('id', clientId)
    .maybeSingle();

  if (!targetProfile) {
    res.status(404).json({ error: 'Cliente não encontrada.' });
    return;
  }
  if (targetProfile.role === 'owner' || targetProfile.role === 'admin') {
    res
      .status(403)
      .json({ error: 'Esta conta é administrativa e não pode ser alterada aqui.' });
    return;
  }

  const { error: updateErr } = await supabaseAdmin
    .from('profiles')
    .update({
      account_status: 'active',
      blocked_until: null,
      blocked_clause_code: null,
      blocked_reason_note: null,
      blocked_at: null,
      blocked_by: null,
    })
    .eq('id', clientId);

  if (updateErr) {
    res.status(500).json({ error: 'Não foi possível desbloquear a conta agora.' });
    return;
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  const title = 'Sua conta foi liberada';
  const message =
    'O bloqueio da sua conta terminou. Você já pode agendar e enviar mensagens novamente.';

  await Promise.allSettled([
    supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_unblock_client',
      resource: 'profiles',
      details: {
        client_id: clientId,
        previous_status: targetProfile.account_status,
        note: adminNote,
      },
      ip_address: ipHash,
    }),
    supabaseAdmin.from('notification_events').insert({
      recipient_role: 'client',
      recipient_user_id: clientId,
      event_type: 'client_account_unblocked',
      category: 'accounts',
      severity: 'success',
      title,
      message,
      summary_short: 'Conta liberada',
      related_entity_type: 'profile',
      related_entity_id: clientId,
      action_url: '/agendamento',
      metadata: { client_id: clientId },
      is_read: false,
    }),
  ]);

  res.status(200).json({
    ok: true,
    clientId,
    accountStatus: 'active',
    previousStatus: targetProfile.account_status,
    push: {
      title,
      body: message,
      url: '/agendamento',
      category: 'accounts',
      recipientUserId: clientId,
    },
  });
}
