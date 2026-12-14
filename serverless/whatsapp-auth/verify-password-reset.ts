import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  encodeClientPasswordForSupabase,
  validateClientPassword,
} from '../../src/utils/validators.ts';
import { brPhoneCanonicalKey } from '../utils/whatsappBotEngine.ts';
import { hashCode, safeCompareHash } from '../utils/whatsappOtpCrypto.ts';

interface VerifyPasswordResetBody {
  readonly identifier?: unknown;
  readonly code?: unknown;
  readonly newPassword?: unknown;
}

/**
 * POST /api/whatsapp-auth/verify-password-reset
 *
 * Valida o código de 6 dígitos (`purpose = 'password_reset'`) em tempo constante,
 * aplica limite de 5 tentativas, atualiza a senha no Supabase Auth com o mesmo
 * envelope compatível do cadastro de clientes e limpa o código criptografado.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ ok: false, error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de redefinição indisponível no servidor.',
    });
    return;
  }

  const body = readJsonBody<VerifyPasswordResetBody>(req);
  const identifier =
    typeof body.identifier === 'string' ? body.identifier.trim() : '';
  const cleanCode =
    typeof body.code === 'string' ? body.code.replace(/\D/g, '') : '';
  const newPassword =
    typeof body.newPassword === 'string' ? body.newPassword : '';

  if (identifier.length < 4 || identifier.length > 160) {
    res.status(400).json({
      ok: false,
      error: 'Informe o mesmo e-mail ou WhatsApp utilizado na solicitação.',
    });
    return;
  }

  if (!/^\d{6}$/.test(cleanCode)) {
    res.status(400).json({
      ok: false,
      error: 'Digite os 6 dígitos do código recebido no WhatsApp Business.',
    });
    return;
  }

  const pwdValidation = validateClientPassword(newPassword);
  if (!pwdValidation.valid) {
    res.status(400).json({
      ok: false,
      error: pwdValidation.reason ?? 'Nova senha inválida.',
    });
    return;
  }

  // Localiza perfil ativo da cliente
  const isEmail = identifier.includes('@');
  let matchedProfile: Record<string, unknown> | null = null;

  if (isEmail) {
    const { data } = await supabaseAdmin
      .from('profiles')
      .select('id, email, phone, role, is_active, account_status')
      .ilike('email', identifier.toLowerCase())
      .eq('role', 'client')
      .limit(1)
      .maybeSingle();
    matchedProfile = (data as Record<string, unknown> | null) ?? null;
  } else {
    const targetCanonical = brPhoneCanonicalKey(identifier);
    if (targetCanonical.length >= 12) {
      const last4 = targetCanonical.slice(-4);
      const { data: candidates } = await supabaseAdmin
        .from('profiles')
        .select('id, email, phone, role, is_active, account_status')
        .eq('role', 'client')
        .ilike('phone', `%${last4}%`)
        .limit(50);

      for (const row of candidates ?? []) {
        const rec = row as Record<string, unknown>;
        if (brPhoneCanonicalKey(String(rec.phone ?? '')) === targetCanonical) {
          matchedProfile = rec;
          break;
        }
      }
    }
  }

  if (
    !matchedProfile ||
    matchedProfile.is_active === false ||
    String(matchedProfile.account_status ?? 'active') !== 'active'
  ) {
    res.status(400).json({
      ok: false,
      error: 'Código inválido ou expirado. Solicite um novo código.',
    });
    return;
  }

  const userId = String(matchedProfile.id);
  const clientEmail = String(matchedProfile.email ?? '').trim().toLowerCase();

  const { data: row, error: fetchErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select('id, code_hash, status, attempts, max_attempts, expires_at')
    .eq('user_id', userId)
    .eq('purpose', 'password_reset')
    .in('status', ['pending', 'sent_to_whatsapp'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchErr || !row) {
    res.status(400).json({
      ok: false,
      error:
        'Nenhum código de redefinição ativo encontrado. Solicite um novo código pelo WhatsApp.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const expiresAtMs = new Date(String(row.expires_at)).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'expired',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', row.id);

    res.status(410).json({
      ok: false,
      expired: true,
      error: 'Este código expirou. Solicite um novo código no WhatsApp.',
    });
    return;
  }

  const attempts = Number(row.attempts ?? 0);
  const maxAttempts = Number(row.max_attempts ?? 5);

  if (attempts >= maxAttempts) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'locked',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', row.id);

    res.status(429).json({
      ok: false,
      locked: true,
      error: 'Limite de tentativas atingido. Solicite um novo código.',
    });
    return;
  }

  const candidateHash = hashCode(cleanCode);
  const valid = safeCompareHash(candidateHash, String(row.code_hash ?? ''));

  if (!valid) {
    const nextAttempts = attempts + 1;
    const lockedNow = nextAttempts >= maxAttempts;
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        attempts: nextAttempts,
        status: lockedNow ? 'locked' : row.status,
        encrypted_code: lockedNow ? null : undefined,
        updated_at: nowIso,
      })
      .eq('id', row.id);

    const remaining = Math.max(0, maxAttempts - nextAttempts);
    res.status(lockedNow ? 429 : 400).json({
      ok: false,
      locked: lockedNow,
      remainingAttempts: remaining,
      error: lockedNow
        ? 'Código incorreto. Limite de tentativas atingido — solicite um novo código.'
        : `Código incorreto. Você ainda tem ${remaining} tentativa${remaining === 1 ? '' : 's'}.`,
    });
    return;
  }

  // Atualiza a senha da cliente no Supabase Auth usando o envelope oficial
  const encodedPassword = encodeClientPasswordForSupabase(newPassword);
  const { error: updateAuthErr } = await supabaseAdmin.auth.admin.updateUserById(
    userId,
    { password: encodedPassword },
  );

  if (updateAuthErr) {
    res.status(500).json({
      ok: false,
      error: 'Não foi possível salvar a nova senha agora. Tente novamente.',
    });
    return;
  }

  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'verified',
      verified_at: nowIso,
      encrypted_code: null,
      updated_at: nowIso,
    })
    .eq('id', row.id);

  await supabaseAdmin.from('audit_logs').insert({
    user_id: userId,
    action: 'client_password_reset_via_whatsapp_otp',
    resource: 'client_whatsapp_verifications',
    details: {
      verification_id: row.id,
      verified_at: nowIso,
    },
  });

  res.status(200).json({
    ok: true,
    resetCompleted: true,
    email: clientEmail || null,
  });
}
