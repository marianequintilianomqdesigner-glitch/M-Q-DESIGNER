import { extractBearerToken } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import { hashCode, safeCompareHash } from '../utils/whatsappOtpCrypto.ts';

interface VerifyCodeBody {
  readonly code?: unknown;
}

const SIX_DIGIT_PATTERN = /^\d{6}$/;

/**
 * Serverless Function: POST /api/whatsapp-auth/verify-code
 *
 * Valida o código de 6 dígitos digitado pela cliente no primeiro login:
 * - Verifica Bearer Token no Supabase Auth e perfil ativo de cliente.
 * - Verifica validade temporal e limite de tentativas.
 * - Compara SHA-256 em tempo constante (`safeCompareHash`).
 * - Libera o perfil (`whatsapp_verified = true`, `first_login_completed_at`, `whatsapp_verified_phone`),
 *   apaga `encrypted_code`, grava `audit_logs` e cria `notification_events`.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({ error: 'Origem da requisição não autorizada.' });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de validação indisponível no servidor.',
    });
    return;
  }

  const authHeader = req.headers?.authorization;
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const bearer = extractBearerToken(rawHeader);
  if (!bearer) {
    res.status(401).json({
      ok: false,
      error: 'Sessão expirada. Faça login novamente para confirmar seu código.',
    });
    return;
  }

  const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(bearer);
  if (userErr || !userData?.user?.id) {
    res.status(401).json({
      ok: false,
      error: 'Token de autenticação inválido ou expirado.',
    });
    return;
  }

  const body = readJsonBody<VerifyCodeBody>(req);
  const rawCode =
    typeof body?.code === 'string'
      ? body.code.replace(/\D/g, '').trim()
      : '';

  if (!SIX_DIGIT_PATTERN.test(rawCode)) {
    res.status(400).json({
      ok: false,
      error: 'Digite os 6 dígitos numéricos recebidos no WhatsApp Business.',
    });
    return;
  }

  const userId = userData.user.id;
  const { data: profile, error: profileErr } = await supabaseAdmin
    .from('profiles')
    .select(
      'id, role, is_active, account_status, whatsapp_verified, first_login_completed_at',
    )
    .eq('id', userId)
    .maybeSingle();

  if (profileErr || !profile) {
    res.status(404).json({
      ok: false,
      error: 'Perfil da cliente não encontrado.',
    });
    return;
  }

  const profileRow = profile as Record<string, unknown>;
  if (profileRow.role !== 'client') {
    res.status(403).json({
      ok: false,
      error: 'Esta verificação aplica-se apenas a contas de clientes.',
    });
    return;
  }

  if (
    profileRow.is_active === false ||
    String(profileRow.account_status ?? 'active') !== 'active'
  ) {
    res.status(403).json({
      ok: false,
      error: 'Sua conta não está ativa para concluir a verificação.',
    });
    return;
  }

  if (profileRow.whatsapp_verified === true) {
    res.status(200).json({
      ok: true,
      verified: true,
      alreadyVerified: true,
    });
    return;
  }

  // Busca o registro ativo mais recente em client_whatsapp_verifications
  const { data: activeRow, error: fetchErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select(
      'id, user_id, phone, code_hash, dispatch_mode, status, attempts, max_attempts, expires_at',
    )
    .eq('user_id', userId)
    .in('status', ['pending', 'sent_to_whatsapp'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchErr || !activeRow) {
    res.status(404).json({
      ok: false,
      error:
        'Nenhum código ativo encontrado. Toque em "Solicitar código no WhatsApp Business" para receber um novo código.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const expiresAtMs = new Date(String(activeRow.expires_at)).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'expired',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', activeRow.id);

    res.status(400).json({
      ok: false,
      code: 'EXPIRED',
      error:
        'Este código expirou. Solicite um novo código no WhatsApp Business para continuar.',
    });
    return;
  }

  const currentAttempts = Number(activeRow.attempts ?? 0);
  const maxAttempts = Math.max(1, Number(activeRow.max_attempts ?? 5));

  if (currentAttempts >= maxAttempts) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'locked',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', activeRow.id);

    res.status(429).json({
      ok: false,
      code: 'LOCKED',
      remainingAttempts: 0,
      error:
        'Limite de tentativas atingido para este código. Solicite um novo código no WhatsApp Business.',
    });
    return;
  }

  const providedHash = hashCode(rawCode);
  const expectedHash = String(activeRow.code_hash ?? '');
  const isValid = safeCompareHash(providedHash, expectedHash);

  if (!isValid) {
    const nextAttempts = currentAttempts + 1;
    const remainingAttempts = Math.max(0, maxAttempts - nextAttempts);
    const shouldLock = remainingAttempts <= 0;

    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        attempts: nextAttempts,
        status: shouldLock ? 'locked' : activeRow.status,
        encrypted_code: shouldLock ? null : undefined,
        updated_at: nowIso,
      })
      .eq('id', activeRow.id);

    res.status(shouldLock ? 429 : 400).json({
      ok: false,
      code: shouldLock ? 'LOCKED' : 'INVALID_CODE',
      remainingAttempts,
      error: shouldLock
        ? 'Código incorreto e limite de tentativas atingido. Solicite um novo código no WhatsApp Business.'
        : remainingAttempts === 1
          ? 'Código incorreto. Você ainda tem 1 tentativa restante.'
          : `Código incorreto. Você ainda tem ${remainingAttempts} tentativas restantes.`,
    });
    return;
  }

  // Código válido -> conclui verificação com limpeza imediata do encrypted_code
  const verifiedPhone = String(activeRow.phone ?? '');
  const existingFirstLogin =
    typeof profileRow.first_login_completed_at === 'string' &&
    profileRow.first_login_completed_at
      ? profileRow.first_login_completed_at
      : nowIso;

  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'verified',
      verified_at: nowIso,
      encrypted_code: null,
      updated_at: nowIso,
    })
    .eq('id', activeRow.id);

  const { error: updateProfileErr } = await supabaseAdmin
    .from('profiles')
    .update({
      whatsapp_verified: true,
      whatsapp_verified_at: nowIso,
      first_login_completed_at: existingFirstLogin,
      whatsapp_verified_phone: verifiedPhone,
      updated_at: nowIso,
    })
    .eq('id', userId);

  if (updateProfileErr) {
    res.status(500).json({
      ok: false,
      error: 'Código validado, mas houve falha ao atualizar seu perfil. Tente novamente.',
    });
    return;
  }

  // Registra trilha de auditoria e notificação de conclusão
  await Promise.allSettled([
    supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action: 'whatsapp_first_login_verified',
      resource: 'client_whatsapp_verifications',
      details: {
        actor_role: 'client',
        verification_id: String(activeRow.id),
        phone: verifiedPhone,
        dispatch_mode: activeRow.dispatch_mode,
        verified_at: nowIso,
      },
    }),
    supabaseAdmin.from('notification_events').insert({
      recipient_role: 'client',
      recipient_user_id: userId,
      event_type: 'whatsapp_verification_completed',
      category: 'verifications',
      title: 'WhatsApp Business confirmado!',
      message:
        'Seu número de WhatsApp foi confirmado com sucesso. Seja bem-vinda ao portal Mariane Quintiliano — Nail Designer.',
      related_entity_type: 'whatsapp_verification',
      related_entity_id: String(activeRow.id),
      action_url: '/agendar',
      metadata: {
        verification_id: String(activeRow.id),
        phone: verifiedPhone,
        verified_at: nowIso,
      },
    }),
  ]);

  res.status(200).json({
    ok: true,
    verified: true,
    verifiedAt: nowIso,
    phone: verifiedPhone,
  });
}
