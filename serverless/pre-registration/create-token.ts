import crypto from 'node:crypto';
import {
  extractRequestIp,
  getAppBaseUrl,
  hashClientIp,
  sha256Hex,
} from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  isSameOriginMutation,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';
import {
  decryptCode,
  encryptCode,
} from '../../api/_utils/crypto.ts';

interface CreateTokenBody {
  preClientId?: string;
  preRegisteredClientId?: string;
  pre_client_id?: string;
  id?: string;
  appointmentId?: string | null;
  appointment_id?: string | null;
  expiresHours?: number;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatIsoDateBR(iso: string | null | undefined): string {
  if (!iso) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function buildPreRegistrationShareMessage(params: {
  readonly firstName: string;
  readonly registrationLink: string;
  readonly preClientCode?: string | null;
  readonly appointment: Record<string, unknown> | null;
}): string {
  const firstName = params.firstName.trim() || 'Cliente';
  const apt = params.appointment;
  const serviceName =
    apt && typeof apt.service_name === 'string' && apt.service_name.trim()
      ? apt.service_name.trim()
      : null;
  const scheduledDate =
    apt && typeof apt.appointment_date === 'string'
      ? formatIsoDateBR(apt.appointment_date)
      : apt && typeof apt.scheduled_date === 'string'
        ? formatIsoDateBR(apt.scheduled_date)
        : null;
  const startTime =
    apt && typeof apt.start_time === 'string'
      ? apt.start_time.slice(0, 5)
      : null;
  const codeFooter = params.preClientCode?.trim()
    ? `\n\nCódigo de referência: ${params.preClientCode.trim()}`
    : '';

  if (serviceName && scheduledDate && startTime) {
    return (
      `Olá, ${firstName}! Seu atendimento de ${serviceName} está reservado para ${scheduledDate} às ${startTime} no estúdio Mariane Quintiliano — Nail Designer.\n\n` +
      `Para acompanhar seus horários, recibos e lembretes pelo aplicativo, conclua seu cadastro pelo seu link exclusivo:\n${params.registrationLink}${codeFooter}`
    );
  }

  return (
    `Olá, ${firstName}! Aqui está o seu link exclusivo para concluir o cadastro no aplicativo Mariane Quintiliano — Nail Designer:\n${params.registrationLink}${codeFooter}`
  );
}

/**
 * Serverless Function: POST /api/pre-registration/create-token
 *
 * Exclusivo para Administradora/Proprietária:
 * - Aceita `preClientId`, `preRegisteredClientId`, `pre_client_id` ou `id`.
 * - Reaproveita o MESMO link individual via `get_or_prepare_preregistration_token`
 *   enquanto estiver ativo, não usado e não expirado.
 * - Gera token criptográfico forte quando não houver token ativo, armazenando
 *   apenas `token_hash` (SHA-256) e `encrypted_token` (AES-256-GCM) no banco.
 * - Retorna `ok`, `success`, `link`, `url`, `registrationLink`, `registrationUrl`,
 *   `message`, `contactChannel`, `clientPhone`, `clientName` e `expiresAt`.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, success: false, error: 'Method Not Allowed' });
    return;
  }

  if (!isSameOriginMutation(req)) {
    res.status(403).json({
      ok: false,
      success: false,
      error: 'Origem da requisição não autorizada.',
    });
    return;
  }

  const auth = await requireAdminRole(req, ['owner', 'admin']);
  if (!auth.ok) {
    res.status(auth.status).json({ ok: false, success: false, error: auth.error });
    return;
  }

  const body = await readJsonBody<CreateTokenBody>(req);
  if (!body || typeof body !== 'object') {
    res.status(400).json({
      ok: false,
      success: false,
      error: 'Payload JSON inválido.',
    });
    return;
  }

  const rawPreClientId = [
    body.preClientId,
    body.preRegisteredClientId,
    body.pre_client_id,
    body.id,
  ]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    ?.trim() ?? '';

  if (!UUID_PATTERN.test(rawPreClientId)) {
    res.status(400).json({
      ok: false,
      success: false,
      error: 'Identificador de cliente pré-cadastrado inválido.',
    });
    return;
  }

  const preRegisteredClientId = rawPreClientId;
  const rawAppointmentId = [body.appointmentId, body.appointment_id]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    ?.trim() ?? '';
  const appointmentId = UUID_PATTERN.test(rawAppointmentId) ? rawAppointmentId : null;

  const expiresHours = Math.max(
    1,
    Math.min(336, Math.round(Number(body.expiresHours ?? 168))),
  );

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      success: false,
      error: 'Serviço administrativo indisponível.',
    });
    return;
  }

  const { data: preClient, error: preErr } = await supabaseAdmin
    .from('pre_registered_clients')
    .select('id, pre_client_code, first_name, phone, contact_channel, claimed_user_id, status')
    .eq('id', preRegisteredClientId)
    .maybeSingle();

  if (preErr || !preClient) {
    res.status(404).json({
      ok: false,
      success: false,
      error: 'Cliente pré-cadastrado não encontrado.',
    });
    return;
  }

  if (preClient.claimed_user_id || preClient.status === 'cancelled') {
    res.status(409).json({
      ok: false,
      success: false,
      error:
        preClient.status === 'cancelled'
          ? 'Este pré-cadastro foi cancelado e está preservado no histórico.'
          : 'Este pré-cadastro já concluiu a ativação da conta no sistema.',
    });
    return;
  }

  const contactChannel =
    preClient.contact_channel === 'instagram' ? 'instagram' : 'whatsapp';

  let rawToken = '';
  let expiresAt = '';
  let reusedExistingToken = false;

  const { data: preparedRaw } = await supabaseAdmin.rpc(
    'get_or_prepare_preregistration_token',
    { p_pre_client_id: preRegisteredClientId },
  );
  const prepared =
    preparedRaw && typeof preparedRaw === 'object' && !Array.isArray(preparedRaw)
      ? (preparedRaw as Record<string, unknown>)
      : {};

  const preparedAppointment =
    prepared.appointment &&
    typeof prepared.appointment === 'object' &&
    !Array.isArray(prepared.appointment)
      ? (prepared.appointment as Record<string, unknown>)
      : null;

  if (
    prepared.has_existing_token === true &&
    typeof prepared.encrypted_token === 'string' &&
    prepared.encrypted_token.trim()
  ) {
    try {
      rawToken = decryptCode(prepared.encrypted_token);
      expiresAt = new Date(String(prepared.expires_at ?? '')).toISOString();
      reusedExistingToken = Boolean(rawToken);
    } catch {
      rawToken = '';
      expiresAt = '';
      reusedExistingToken = false;
    }
  }

  if (reusedExistingToken) {
    await supabaseAdmin
      .from('pre_registration_tokens')
      .update({ last_shared_at: new Date().toISOString() })
      .eq('pre_registered_client_id', preRegisteredClientId)
      .eq('status', 'active')
      .is('used_at', null);
  } else {
    await supabaseAdmin
      .from('pre_registration_tokens')
      .update({ status: 'revoked' })
      .eq('pre_registered_client_id', preRegisteredClientId)
      .eq('status', 'active')
      .is('used_at', null);

    rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000).toISOString();

    const { error: insertErr } = await supabaseAdmin
      .from('pre_registration_tokens')
      .insert({
        pre_registered_client_id: preRegisteredClientId,
        appointment_id: appointmentId,
        token_hash: tokenHash,
        encrypted_token: encryptCode(rawToken),
        status: 'active',
        expires_at: expiresAt,
        created_by: auth.context.profile.id,
      });

    if (insertErr) {
      console.error('[pre-registration/create-token] insert error:', insertErr);
      res.status(500).json({
        ok: false,
        success: false,
        error: 'Não foi possível gerar o link único de pré-cadastro.',
      });
      return;
    }
  }

  const hostRaw = req.headers?.['x-forwarded-host'] ?? req.headers?.host;
  const protoRaw = req.headers?.['x-forwarded-proto'];
  const originRaw = req.headers?.origin;
  const appBaseUrl = getAppBaseUrl(hostRaw, protoRaw, originRaw);
  const registrationLink = `${appBaseUrl}/concluir-cadastro?token=${encodeURIComponent(rawToken)}`;

  const preClientCode =
    (typeof prepared.pre_client_code === 'string' && prepared.pre_client_code.trim()) ||
    (typeof (preClient as { pre_client_code?: string | null }).pre_client_code === 'string' &&
      (preClient as { pre_client_code?: string | null }).pre_client_code?.trim()) ||
    null;

  const message = buildPreRegistrationShareMessage({
    firstName: preClient.first_name,
    registrationLink,
    preClientCode,
    appointment: preparedAppointment,
  });

  await supabaseAdmin.from('audit_logs').insert({
    user_id: auth.context.profile.id,
    action: reusedExistingToken
      ? 'PRE_REGISTRATION_TOKEN_REUSED'
      : 'PRE_REGISTRATION_TOKEN_CREATED',
    resource: 'pre_registration_tokens',
    details: {
      pre_registered_client_id: preRegisteredClientId,
      pre_client_code: preClientCode,
      appointment_id: appointmentId,
      contact_channel: contactChannel,
      reused: reusedExistingToken,
      expires_at: expiresAt,
    },
    ip_address: hashClientIp(extractRequestIp(req.headers ?? {})),
  });

  res.status(200).json({
    ok: true,
    success: true,
    link: registrationLink,
    url: registrationLink,
    registrationLink,
    registrationUrl: registrationLink,
    message,
    reused: reusedExistingToken,
    expiresAt,
    preClientCode,
    pre_client_code: preClientCode,
    clientName: preClient.first_name,
    firstName: preClient.first_name,
    clientPhone: preClient.phone ?? null,
    phone: preClient.phone ?? null,
    contactChannel,
    contact_channel: contactChannel,
  });
}
