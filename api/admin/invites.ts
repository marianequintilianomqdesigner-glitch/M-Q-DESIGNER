import { maskCpfDisplay, maskPhoneDisplay } from '../../src/utils/validators.ts';
import {
  applyApiSecurityHeaders,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

/**
 * Serverless Function: GET /api/admin/invites
 * Lista os convites administrativos (acesso estrito à role 'owner') e atualiza
 * automaticamente convites pendentes cujo prazo expirou para status = 'expired'.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const authCheck = await requireAdminRole(req, ['owner']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ error: authCheck.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de banco de dados administrativo não configurado.',
    });
    return;
  }

  const nowIso = new Date().toISOString();

  // Atualiza convites vencidos para 'expired'
  await supabaseAdmin
    .from('admin_invitations')
    .update({ status: 'expired' })
    .eq('status', 'pending')
    .lte('expires_at', nowIso);

  const { data, error } = await supabaseAdmin
    .from('admin_invitations')
    .select('id, full_name, cpf, email, phone, expires_at, status, created_at, accepted_at')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    res.status(500).json({ error: 'Não foi possível carregar os convites.' });
    return;
  }

  const invitations = (data ?? []).map((row) => ({
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    maskedCpf: maskCpfDisplay(row.cpf),
    maskedPhone: maskPhoneDisplay(row.phone),
    expiresAt: row.expires_at,
    status: row.status,
    createdAt: row.created_at,
    acceptedAt: row.accepted_at,
  }));

  res.status(200).json({ ok: true, invitations });
}
