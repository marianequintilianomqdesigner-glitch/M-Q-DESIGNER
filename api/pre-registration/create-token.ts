import crypto from 'node:crypto';
import {
  extractRequestIp,
  getAppBaseUrl,
  hashClientIp,
  sha256Hex,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface CreateTokenBody {
  preRegisteredClientId?: string;
  pre_client_id?: string;
  appointmentId?: string | null;
  appointment_id?: string | null;
  expiresHours?: number;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSameOriginMutation(req: ApiRequest): boolean {
  const originHeader = req.headers?.origin;
  const hostHeader = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!origin || !host) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Serverless Function: POST /api/pre-registration/create-token
 *
 * Exclusivo para Administradora/Proprietária:
 * - Gera token criptográfico forte de 32 bytes (`crypto.randomBytes(32)`).
 * - Salva EXCLUSIVAMENTE o hash SHA-256 em `pre_registration_tokens` via Service Role.
 * - Retorna o link único `{APP_BASE_URL}/concluir-cadastro?token={RAW_TOKEN}`.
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

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const body = readJsonBody<CreateTokenBody>(req);
  if (!body) {
    res.status(400).json({ error: 'Payload JSON inválido.' });
    return;
  }

  const rawPreClientId =
    typeof body.preRegisteredClientId === 'string' && body.preRegisteredClientId.trim()
      ? body.preRegisteredClientId.trim()
      : typeof body.pre_client_id === 'string'
        ? body.pre_client_id.trim()
        : '';
  const preRegisteredClientId = rawPreClientId;
  if (!UUID_PATTERN.test(preRegisteredClientId)) {
    res.status(400).json({ error: 'Identificador de cliente pré-cadastrado inválido.' });
    return;
  }

  const rawAppointmentId =
    typeof body.appointmentId === 'string' && body.appointmentId.trim()
      ? body.appointmentId.trim()
      : typeof body.appointment_id === 'string'
        ? body.appointment_id.trim()
        : '';
  const appointmentId = UUID_PATTERN.test(rawAppointmentId) ? rawAppointmentId : null;

  const expiresHours = Math.max(
    1,
    Math.min(168, Math.round(Number(body.expiresHours ?? 72))),
  );

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({ error: 'Serviço administrativo indisponível.' });
    return;
  }

  const { data: preClient, error: preErr } = await supabaseAdmin
    .from('pre_registered_clients')
    .select('id, first_name, phone, contact_channel, claimed_user_id')
    .eq('id', preRegisteredClientId)
    .maybeSingle();

  if (preErr || !preClient) {
    res.status(404).json({ error: 'Cliente pré-cadastrado não encontrado.' });
    return;
  }

  if (preClient.claimed_user_id) {
    res.status(409).json({
      error: 'Este pré-cadastro já concluiu a ativação da conta no sistema.',
    });
    return;
  }

  const contactChannel =
    preClient.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';

  // Revoga tokens ativos anteriores deste pré-cadastro para manter link único ativo
  await supabaseAdmin
    .from('pre_registration_tokens')
    .update({ status: 'revoked' })
    .eq('pre_registered_client_id', preRegisteredClientId)
    .eq('status', 'active')
    .is('used_at', null);

  // Token criptográfico forte de 32 bytes (256 bits de entropia); apenas SHA-256 vai ao banco
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000).toISOString();

  const { error: insertErr } = await supabaseAdmin
    .from('pre_registration_tokens')
    .insert({
      pre_registered_client_id: preRegisteredClientId,
      appointment_id: appointmentId,
      token_hash: tokenHash,
      status: 'active',
      expires_at: expiresAt,
      created_by: auth.context.profile.id,
    });

  if (insertErr) {
    res.status(500).json({ error: 'Não foi possível gerar o link único de pré-cadastro.' });
    return;
  }

  const hostRaw = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const protoRaw = req.headers?.['x-forwarded-proto'];
  const requestHost = Array.isArray(hostRaw) ? hostRaw[0] : hostRaw;
  const requestProto = (Array.isArray(protoRaw) ? protoRaw[0] : protoRaw) || 'https';
  const appBaseUrl = getAppBaseUrl(requestHost, requestProto);
  const registrationLink = `${appBaseUrl}/concluir-cadastro?token=${encodeURIComponent(rawToken)}`;

  await supabaseAdmin.from('audit_logs').insert({
    user_id: auth.context.profile.id,
    action: 'PRE_REGISTRATION_TOKEN_CREATED',
    resource: 'pre_registration_tokens',
    details: {
      pre_registered_client_id: preRegisteredClientId,
      appointment_id: appointmentId,
      contact_channel: contactChannel,
      expires_at: expiresAt,
    },
    ip_address: hashClientIp(extractRequestIp(req.headers ?? {})),
  });

  res.status(201).json({
    ok: true,
    registrationLink,
    expiresAt,
    firstName: preClient.first_name,
    phone: preClient.phone ?? null,
    contactChannel,
    contact_channel: contactChannel,
  });
}
