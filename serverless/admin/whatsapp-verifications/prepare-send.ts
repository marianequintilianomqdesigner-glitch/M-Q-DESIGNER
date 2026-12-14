import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import { decryptCode } from '../../utils/whatsappOtpCrypto.ts';

interface PrepareSendBody {
  readonly verificationId?: unknown;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeBrazilWhatsapp(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return digits;
  }
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

/**
 * Serverless Function: POST /api/admin/whatsapp-verifications/prepare-send
 *
 * Exclusiva para owner/admin ativos:
 * - Decifra `encrypted_code` exclusivamente no servidor com AES-256-GCM (`decryptCode`).
 * - Marca a solicitação como `sent_to_whatsapp` e registra `sent_at`.
 * - Retorna o link `https://wa.me/{telefone_cliente}?text=...` pronto para envio em 1 toque.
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

  const authCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ ok: false, error: authCheck.error });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error: 'Serviço de banco de dados indisponível no servidor.',
    });
    return;
  }

  const body = readJsonBody<PrepareSendBody>(req);
  const verificationId =
    typeof body?.verificationId === 'string' ? body.verificationId.trim() : '';

  if (!UUID_PATTERN.test(verificationId)) {
    res.status(400).json({
      ok: false,
      error: 'Identificador da verificação de WhatsApp inválido.',
    });
    return;
  }

  const { data: row, error: fetchErr } = await supabaseAdmin
    .from('client_whatsapp_verifications')
    .select(
      'id, user_id, phone, encrypted_code, status, expires_at, created_at, sent_at',
    )
    .eq('id', verificationId)
    .maybeSingle();

  if (fetchErr || !row) {
    res.status(404).json({
      ok: false,
      error: 'Solicitação de verificação não encontrada.',
    });
    return;
  }

  if (row.status === 'verified') {
    res.status(409).json({
      ok: false,
      error: 'Esta verificação já foi confirmada pela cliente.',
    });
    return;
  }

  if (row.status === 'revoked' || row.status === 'locked') {
    res.status(400).json({
      ok: false,
      error:
        'Este código não está mais ativo. Peça para a cliente solicitar um novo código na tela de verificação.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const expiresAtMs = new Date(String(row.expires_at)).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) {
    await supabaseAdmin
      .from('client_whatsapp_verifications')
      .update({
        status: 'expired',
        encrypted_code: null,
        updated_at: nowIso,
      })
      .eq('id', verificationId);

    res.status(410).json({
      ok: false,
      error:
        'Este código expirou. A cliente precisa clicar em "Solicitar código" novamente para gerar um novo código.',
    });
    return;
  }

  if (typeof row.encrypted_code !== 'string' || !row.encrypted_code.trim()) {
    res.status(400).json({
      ok: false,
      error:
        'Código indisponível para envio manual. Peça para a cliente solicitar um novo código.',
    });
    return;
  }

  let plainCode = '';
  try {
    plainCode = decryptCode(row.encrypted_code);
  } catch {
    res.status(500).json({
      ok: false,
      error:
        'Não foi possível decifrar este código. Peça para a cliente solicitar um novo código.',
    });
    return;
  }

  const [profileRes, settingsRes] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('full_name, phone')
      .eq('id', row.user_id)
      .maybeSingle(),
    supabaseAdmin
      .from('business_settings')
      .select('whatsapp_otp_expiry_minutes')
      .limit(1)
      .maybeSingle(),
  ]);

  const clientName =
    (typeof profileRes.data?.full_name === 'string' &&
      profileRes.data.full_name.trim()) ||
    'Cliente';
  const clientPhoneRaw =
    String(row.phone ?? '') ||
    (typeof profileRes.data?.phone === 'string' ? profileRes.data.phone : '');
  const clientPhoneWa = normalizeBrazilWhatsapp(clientPhoneRaw);

  if (clientPhoneWa.length < 12) {
    res.status(400).json({
      ok: false,
      error: 'A cliente não possui um número de WhatsApp válido cadastrado.',
    });
    return;
  }

  const remainingMin = Math.max(
    1,
    Math.ceil((expiresAtMs - Date.now()) / 60_000),
  );
  const configuredExpiry = Number(
    (settingsRes.data as Record<string, unknown> | null)
      ?.whatsapp_otp_expiry_minutes,
  );
  const expiryMinutes =
    Number.isFinite(configuredExpiry) && configuredExpiry >= 5 && configuredExpiry <= 60
      ? Math.round(configuredExpiry)
      : remainingMin;

  await supabaseAdmin
    .from('client_whatsapp_verifications')
    .update({
      status: 'sent_to_whatsapp',
      sent_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', verificationId);

  const message = [
    `Olá, ${clientName}! ✨`,
    `Segue o seu código de confirmação do WhatsApp para liberar o seu primeiro acesso no portal Mariane Quintiliano — Nail Designer:`,
    `🔐 Código: ${plainCode}`,
    `Digite este código na tela do aplicativo/site (válido por ${expiryMinutes} minutos). Seja muito bem-vinda! 💅`,
  ].join('\n');

  const whatsappSendUrl = `https://wa.me/${clientPhoneWa}?text=${encodeURIComponent(message)}`;

  res.status(200).json({
    ok: true,
    whatsappSendUrl,
    expiresAt: row.expires_at,
    expiryMinutes,
    clientName,
    clientPhone: clientPhoneWa,
    sentAt: nowIso,
  });
}
