import { sha256Hex } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

const INVALID_TOKEN_MESSAGE =
  'Este link de cadastro já foi utilizado ou expirou e não está mais disponível.';

/**
 * Serverless Function: GET /api/pre-registration/validate?token=...
 *
 * Calcula o SHA-256 do token recebido e verifica:
 * `status = 'active'`, `used_at IS NULL` e `expires_at > now()`.
 * Se usado, revogado ou expirado, bloqueia o formulário de forma segura.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const rawToken = readQueryParam(req, 'token').trim();
  if (rawToken.length < 24 || rawToken.length > 160) {
    res.status(400).json({
      valid: false,
      error: INVALID_TOKEN_MESSAGE,
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      valid: false,
      error: 'Serviço de validação indisponível no momento.',
    });
    return;
  }

  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  const { data: tokenRow, error: tokenErr } = await supabaseAdmin
    .from('pre_registration_tokens')
    .select('id, pre_registered_client_id, appointment_id, status, expires_at, used_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (
    tokenErr ||
    !tokenRow ||
    tokenRow.status !== 'active' ||
    tokenRow.used_at !== null ||
    tokenRow.expires_at <= nowIso
  ) {
    // Se expirou mas ainda consta como active, marca como expired de forma silenciosa
    if (tokenRow && tokenRow.status === 'active' && tokenRow.expires_at <= nowIso) {
      await supabaseAdmin
        .from('pre_registration_tokens')
        .update({ status: 'expired' })
        .eq('id', tokenRow.id);
    }

    res.status(410).json({
      valid: false,
      error: INVALID_TOKEN_MESSAGE,
    });
    return;
  }

  const { data: preClient, error: clientErr } = await supabaseAdmin
    .from('pre_registered_clients')
    .select('id, first_name, phone, contact_channel, claimed_user_id, status')
    .eq('id', tokenRow.pre_registered_client_id)
    .maybeSingle();

  if (
    clientErr ||
    !preClient ||
    preClient.claimed_user_id ||
    preClient.status === 'cancelled'
  ) {
    res.status(410).json({
      valid: false,
      error: INVALID_TOKEN_MESSAGE,
    });
    return;
  }

  const contactChannel =
    preClient.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';

  let appointmentSummary: {
    serviceName: string;
    scheduledDate: string;
    startTime: string;
    endTime: string;
    price: number;
    bookingCode: string;
  } | null = null;

  if (tokenRow.appointment_id) {
    const { data: apt } = await supabaseAdmin
      .from('appointments')
      .select('service_name, scheduled_date, start_time, end_time, price, booking_code')
      .eq('id', tokenRow.appointment_id)
      .maybeSingle();

    if (apt) {
      appointmentSummary = {
        serviceName: apt.service_name,
        scheduledDate: apt.scheduled_date,
        startTime: apt.start_time.slice(0, 5),
        endTime: apt.end_time.slice(0, 5),
        price: Number(apt.price) || 0,
        bookingCode: apt.booking_code,
      };
    }
  }

  res.status(200).json({
    valid: true,
    contact_channel: contactChannel,
    preRegistration: {
      firstName: preClient.first_name,
      first_name: preClient.first_name,
      phone: preClient.phone ?? null,
      contactChannel,
      contact_channel: contactChannel,
      expiresAt: tokenRow.expires_at,
      appointment: appointmentSummary,
    },
  });
}
