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

interface BlockClientBody {
  clientId?: string;
  blockType?: 'temporary' | 'indefinite';
  violatedClauseCode?: string;
  days?: number | null;
  adminNote?: string | null;
}

const UUID_RX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatPortoVelhoDateTime(date: Date): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Porto_Velho',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString();
  }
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

  const body = readJsonBody<BlockClientBody>(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
  const blockType =
    body.blockType === 'temporary' || body.blockType === 'indefinite'
      ? body.blockType
      : null;
  const violatedClauseCode =
    typeof body.violatedClauseCode === 'string'
      ? body.violatedClauseCode.trim().toUpperCase()
      : '';
  const days =
    blockType === 'temporary' ? Math.floor(Number(body.days ?? 0)) : null;
  const adminNote =
    typeof body.adminNote === 'string' && body.adminNote.trim()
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
  if (!violatedClauseCode) {
    res
      .status(400)
      .json({ error: 'Selecione a cláusula violada da Política de Privacidade.' });
    return;
  }
  if (blockType === 'temporary' && (!days || days < 1 || days > 3650)) {
    res.status(400).json({
      error: 'Informe uma quantidade válida de dias (mínimo 1 dia).',
    });
    return;
  }

  const [{ data: targetProfile }, { data: clause }] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id, full_name, role, account_status')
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
      .json({ error: 'Não é possível bloquear uma conta administrativa.' });
    return;
  }
  if (!clause) {
    res
      .status(400)
      .json({ error: 'Cláusula da Política de Privacidade não encontrada.' });
    return;
  }

  const now = new Date();
  const blockedUntilDate =
    blockType === 'temporary' && days
      ? new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
      : null;
  const blockedUntilIso = blockedUntilDate ? blockedUntilDate.toISOString() : null;
  const accountStatus =
    blockType === 'temporary' ? 'blocked_temporary' : 'blocked_indefinite';

  const { error: updateErr } = await supabaseAdmin
    .from('profiles')
    .update({
      account_status: accountStatus,
      blocked_until: blockedUntilIso,
      blocked_clause_code: clause.clause_code,
      blocked_reason_note: adminNote,
      blocked_at: now.toISOString(),
      blocked_by: auth.context.profile.id,
    })
    .eq('id', clientId);

  if (updateErr) {
    res.status(500).json({ error: 'Não foi possível aplicar o bloqueio agora.' });
    return;
  }

  // Revoga sessões ativas do cliente imediatamente no Supabase Auth
  try {
    const authAdmin = supabaseAdmin.auth.admin as unknown as {
      signOut?: (jwtOrUid: string, scope?: string) => Promise<unknown>;
    };
    if (typeof authAdmin.signOut === 'function') {
      await authAdmin.signOut(clientId, 'global').catch(() => undefined);
    }
  } catch {
    // O guarda no frontend e RLS garantem encerramento imediato da sessão mesmo se signOut não for suportado
  }

  const ipHash = hashClientIp(extractRequestIp(req.headers ?? {}));
  const title =
    blockType === 'temporary'
      ? 'Sua conta foi bloqueada temporariamente'
      : 'Sua conta está bloqueada';
  const message =
    blockType === 'temporary' && blockedUntilDate
      ? `Sua conta ficou bloqueada por ${days} dia(s), até ${formatPortoVelhoDateTime(blockedUntilDate)}. Cláusula ${clause.clause_code} — ${clause.title}.`
      : `Sua conta está bloqueada por tempo indeterminado, em análise pela equipe. Cláusula ${clause.clause_code} — ${clause.title}.`;

  await Promise.allSettled([
    supabaseAdmin.from('audit_logs').insert({
      user_id: auth.context.profile.id,
      action: 'admin_block_client',
      resource: 'profiles',
      details: {
        client_id: clientId,
        block_type: blockType,
        days,
        blocked_until: blockedUntilIso,
        clause_code: clause.clause_code,
        note: adminNote,
      },
      ip_address: ipHash,
    }),
    supabaseAdmin.from('notification_events').insert({
      recipient_role: 'client',
      recipient_user_id: clientId,
      event_type: 'client_account_blocked',
      category: 'accounts',
      severity: 'warning',
      title,
      message,
      summary_short:
        blockType === 'temporary'
          ? 'Bloqueio temporário'
          : 'Bloqueio indeterminado',
      related_entity_type: 'profile',
      related_entity_id: clientId,
      action_url: '/conta',
      metadata: {
        block_type: blockType,
        blocked_until: blockedUntilIso,
        clause_code: clause.clause_code,
        clause_title: clause.title,
      },
      is_read: false,
    }),
  ]);

  res.status(200).json({
    ok: true,
    clientId,
    accountStatus,
    blockedUntil: blockedUntilIso,
    clauseCode: clause.clause_code,
    clauseTitle: clause.title,
    push: {
      title,
      body: message,
      url: '/conta',
      category: 'accounts',
      recipientUserId: clientId,
    },
  });
}
