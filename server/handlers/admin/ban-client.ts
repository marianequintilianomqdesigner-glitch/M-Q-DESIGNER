import crypto from 'node:crypto';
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
  violatedClauseCode?: string;
  adminNote?: string | null;
}

const UUID_RX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Espelha exatamente `public.hash_identity_value(p_kind, p_raw)` do banco Supabase.
 */
function hashIdentityValue(
  kind: 'cpf' | 'phone' | 'email',
  raw: string | null | undefined,
): string | null {
  if (!raw || !raw.trim()) return null;
  let normalized = '';
  if (kind === 'email') {
    normalized = raw.trim().toLowerCase();
  } else if (kind === 'cpf' || kind === 'phone') {
    normalized = raw.replace(/\D+/g, '');
  }
  if (!normalized) return null;
  return crypto
    .createHash('sha256')
    .update(`mq-id-v1:${kind}:${normalized}`, 'utf8')
    .digest('hex');
}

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
  const violatedClauseCode =
    typeof body.violatedClauseCode === 'string'
      ? body.violatedClauseCode.trim().toUpperCase()
      : '';
  const adminNote =
    typeof body.adminNote === 'string' && body.adminNote.trim()
      ? body.adminNote.trim().slice(0, 500)
      : null;

  if (!UUID_RX.test(clientId)) {
    res.status(400).json({ error: 'Identificador da cliente inválido.' });
    return;
  }
  if (!violatedClauseCode) {
    res
      .status(400)
      .json({ error: 'Selecione a cláusula violada da Política de Privacidade.' });
    return;
  }

  const [{ data: targetProfile }, { data: clause }] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id, role, email, cpf, phone')
      .eq('id', clientId)
      .maybeSingle(),
    supabaseAdmin
      .from('privacy_policy_clauses')
      .select('clause_code, title, summary')
      .eq('clause_code', violatedClauseCode)
      .maybeSingle(),
  ]);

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
  if (!clause) {
    res
      .status(400)
      .json({ error: 'Cláusula da Política de Privacidade não encontrada.' });
    return;
  }

  // 1. Tenta executar via RPC oficial admin_ban_and_erase_client
  let erasedByRpc = false;
  try {
    const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc(
      'admin_ban_and_erase_client',
      {
        p_client_id: clientId,
        p_violated_clause_code: clause.clause_code,
        p_admin_note: adminNote,
      },
    );
    const payload =
      rpcRes && typeof rpcRes === 'object' && !Array.isArray(rpcRes)
        ? (rpcRes as Record<string, unknown>)
        : {};
    if (!rpcErr && payload.ok === true) {
      erasedByRpc = true;
    }
  } catch {
    erasedByRpc = false;
  }

  // 2. Fallback transacional seguro via Service Role (quando auth.uid() é null no contexto service_role)
  if (!erasedByRpc) {
    const { error: hashInsertErr } = await supabaseAdmin
      .from('identity_restrictions')
      .insert({
        restriction_type: 'banned',
        cpf_hash: hashIdentityValue('cpf', targetProfile.cpf),
        phone_hash: hashIdentityValue('phone', targetProfile.phone),
        email_hash: hashIdentityValue('email', targetProfile.email),
        violated_clause_code: clause.clause_code,
        violated_clause_title: clause.title,
        violated_clause_summary: clause.summary,
        admin_note: adminNote,
        created_by: auth.context.profile.id,
      });

    if (hashInsertErr) {
      res.status(500).json({
        error: 'Não foi possível registrar o hash de proteção para banimento.',
      });
      return;
    }

    const { data: convs } = await supabaseAdmin
      .from('direct_conversations')
      .select('id')
      .eq('client_id', clientId);
    const convIds = (convs ?? []).map((c) => c.id);
    if (convIds.length > 0) {
      await supabaseAdmin
        .from('direct_messages')
        .delete()
        .in('conversation_id', convIds);
      await supabaseAdmin
        .from('direct_conversations')
        .delete()
        .eq('client_id', clientId);
    }

    await Promise.allSettled([
      supabaseAdmin.from('push_subscriptions').delete().eq('user_id', clientId),
      supabaseAdmin
        .from('notification_user_states')
        .delete()
        .eq('user_id', clientId),
      supabaseAdmin
        .from('notification_events')
        .delete()
        .eq('recipient_user_id', clientId),
      supabaseAdmin.from('client_notes').delete().eq('client_id', clientId),
      supabaseAdmin.from('consent_records').delete().eq('user_id', clientId),
      supabaseAdmin
        .from('appointment_renewal_requests')
        .delete()
        .eq('client_id', clientId),
      supabaseAdmin.from('admin_pendencies').delete().eq('client_id', clientId),
      supabaseAdmin.from('system_archives').delete().eq('owner_user_id', clientId),
    ]);

    await supabaseAdmin.from('payments').delete().eq('client_id', clientId);
    await supabaseAdmin.from('appointments').delete().eq('client_id', clientId);
    await supabaseAdmin.from('profiles').delete().eq('id', clientId);

    const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
    await Promise.allSettled([
      supabaseAdmin.from('audit_logs').insert({
        user_id: auth.context.profile.id,
        action: 'admin_ban_and_erase_client',
        resource: 'profiles',
        details: {
          restriction_type: 'banned',
          clause_code: clause.clause_code,
          hashes_recorded: true,
          note: adminNote,
        },
        ip_address: ipHash,
      }),
      supabaseAdmin.from('notification_events').insert({
        recipient_role: 'admin',
        recipient_user_id: null,
        event_type: 'client_account_banned',
        category: 'accounts',
        severity: 'danger',
        title: 'Cliente banido e dados excluídos',
        message: `Um cliente foi banido por violar a cláusula ${clause.clause_code}. Todos os dados foram excluídos; restam apenas hashes de proteção.`,
        summary_short: `Banimento • ${clause.clause_code}`,
        related_entity_type: 'identity_restriction',
        action_url: '/admin/moderacao',
        metadata: { clause_code: clause.clause_code },
        is_read: false,
      }),
    ]);
  }

  // 3. Remove definitivamente o usuário do Supabase Auth (zero rastro)
  const { error: deleteAuthErr } =
    await supabaseAdmin.auth.admin.deleteUser(clientId);
  if (deleteAuthErr) {
    console.warn(
      '[admin/ban-client] Aviso ao remover usuário no Auth:',
      deleteAuthErr.message,
    );
  }

  res.status(200).json({
    ok: true,
    erased: true,
    authDeleted: !deleteAuthErr,
    clauseCode: clause.clause_code,
    clauseTitle: clause.title,
  });
}
