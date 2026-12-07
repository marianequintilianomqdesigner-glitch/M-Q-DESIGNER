import { maskCpfDisplay, maskPhoneDisplay } from '../../src/utils/validators.ts';
import { hashInviteToken } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

/**
 * Serverless Function: GET /api/admin/verify-invite?token=...
 * Valida o token da URL no backend, marca automaticamente como 'expired' caso
 * o prazo tenha vencido e retorna os dados mascarados pré-cadastrados pela proprietária.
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

  const rawToken = readQueryParam(req, 'token').trim();
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
    res.status(400).json({
      valid: false,
      status: 'invalid',
      error: 'Link de convite inválido ou incompleto.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      valid: false,
      status: 'unavailable',
      error:
        'Validação de convite temporariamente indisponível: servidor Supabase não configurado.',
    });
    return;
  }

  const tokenHash = hashInviteToken(rawToken);
  const { data: invite, error } = await supabaseAdmin
    .from('admin_invitations')
    .select('id, full_name, cpf, email, phone, expires_at, status')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !invite) {
    res.status(404).json({
      valid: false,
      status: 'not_found',
      error: 'Convite não localizado ou inválido. Solicite um novo convite à proprietária.',
    });
    return;
  }

  if (invite.status === 'accepted') {
    res.status(410).json({
      valid: false,
      status: 'accepted',
      error: 'Este convite já foi utilizado para ativar uma conta administrativa.',
    });
    return;
  }

  if (invite.status === 'revoked') {
    res.status(410).json({
      valid: false,
      status: 'revoked',
      error: 'Este convite foi revogado pela proprietária.',
    });
    return;
  }

  const now = Date.now();
  const expiresAtMs = new Date(invite.expires_at).getTime();

  if (invite.status === 'expired' || now >= expiresAtMs) {
    if (invite.status !== 'expired') {
      await supabaseAdmin
        .from('admin_invitations')
        .update({ status: 'expired' })
        .eq('id', invite.id);
    }

    res.status(410).json({
      valid: false,
      status: 'expired',
      error:
        'Este convite expirou e não permite mais cadastros retroativos. Solicite um novo convite à proprietária.',
    });
    return;
  }

  res.status(200).json({
    valid: true,
    status: 'pending',
    invitation: {
      fullName: invite.full_name,
      email: invite.email,
      maskedCpf: maskCpfDisplay(invite.cpf),
      maskedPhone: maskPhoneDisplay(invite.phone),
      expiresAt: invite.expires_at,
    },
  });
}
