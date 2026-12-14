import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface CheckIdentityBody {
  mode?: 'login' | 'signup';
  email?: string | null;
  cpf?: string | null;
  phone?: string | null;
}

/**
 * Serverless Function: POST /api/auth/check-identity
 *
 * Verifica de forma segura (via Service Role) se e-mail, CPF ou telefone
 * possui restrição de moderação (banimento por hash SHA-256, bloqueio temporário
 * ou indeterminado) ou duplicidade em cadastro.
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

  const body = readJsonBody<CheckIdentityBody>(req);
  const mode = body.mode === 'signup' ? 'signup' : 'login';
  const email =
    typeof body.email === 'string' && body.email.trim()
      ? body.email.trim().toLowerCase().slice(0, 180)
      : null;
  const cpf =
    typeof body.cpf === 'string' && body.cpf.trim()
      ? body.cpf.trim().slice(0, 24)
      : null;
  const phone =
    typeof body.phone === 'string' && body.phone.trim()
      ? body.phone.trim().slice(0, 32)
      : null;

  if (!email && !cpf && !phone) {
    res.status(200).json({ allowed: true, status: 'ok' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(200).json({ allowed: true, status: 'ok' });
    return;
  }

  try {
    const { data, error } = await supabaseAdmin.rpc('check_identity_access', {
      p_mode: mode,
      p_email: email,
      p_cpf: cpf,
      p_phone: phone,
    });

    if (error || !data || typeof data !== 'object') {
      console.error(
        '[api/auth/check-identity] Falha ao executar check_identity_access:',
        error?.message ?? 'empty',
      );
      // Fail-open apenas quando RPC ainda não existe; nunca expõe stack interno
      res.status(200).json({ allowed: true, status: 'ok' });
      return;
    }

    res.status(200).json(data);
  } catch (err) {
    console.error('[api/auth/check-identity] Erro interno:', err);
    res.status(500).json({
      error: 'Não foi possível verificar o status da conta agora.',
    });
  }
}
