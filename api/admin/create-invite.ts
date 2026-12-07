import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskCpfDisplay,
  maskPhoneDisplay,
  stripDigits,
} from '../../src/utils/validators.ts';
import {
  extractRequestIp,
  generateInviteToken,
  getAdminPortalSlug,
  getAppBaseUrl,
  hashInviteToken,
} from '../../server/lib/adminAuth.ts';
import { buildAdminInviteEmailHtml } from '../../server/lib/emailTemplates.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import { sendTransactionalEmail } from '../../server/lib/mailer.ts';
import { getSupabaseAdmin } from '../../server/lib/supabaseAdmin.ts';

interface CreateInviteBody {
  fullName?: string;
  cpf?: string;
  email?: string;
  phone?: string;
  expiresInHours?: number;
}

const ALLOWED_EXPIRATION_HOURS = new Set([24, 48, 72]);

/**
 * Serverless Function: POST /api/admin/create-invite
 * Acesso restrito exclusivamente à proprietária (role = 'owner').
 * Grava convite com token SHA-256 em admin_invitations e dispara e-mail corporativo via Gmail SMTP.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const authCheck = await requireAdminRole(req, ['owner']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ error: authCheck.error });
    return;
  }

  const body = readJsonBody<CreateInviteBody>(req);
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const rawCpf = typeof body.cpf === 'string' ? body.cpf : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const rawPhone = typeof body.phone === 'string' ? body.phone : '';
  const expiresInHours = Number(body.expiresInHours ?? 24);

  if (fullName.length < 3) {
    res.status(400).json({ error: 'Informe o nome completo da nova colaboradora.' });
    return;
  }
  if (!isValidCpf(rawCpf)) {
    res.status(400).json({ error: 'CPF inválido. Verifique os dígitos informados.' });
    return;
  }
  if (!isValidEmail(email)) {
    res.status(400).json({ error: 'E-mail corporativo inválido.' });
    return;
  }
  if (!isValidPhone(rawPhone)) {
    res.status(400).json({ error: 'Telefone inválido. Inclua DDD ou DDI.' });
    return;
  }
  if (!ALLOWED_EXPIRATION_HOURS.has(expiresInHours)) {
    res.status(400).json({
      error: 'Selecione um prazo de expiração válido: 24h, 48h ou 72h.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error: 'Serviço de banco de dados administrativo não configurado.',
    });
    return;
  }

  const normalizedCpf = formatCpf(stripDigits(rawCpf));
  const normalizedPhone = formatPhone(rawPhone);
  const rawToken = generateInviteToken();
  const tokenHash = hashInviteToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInHours * 60 * 60 * 1000);

  // Revoga convites pendentes anteriores para o mesmo e-mail para evitar duplicidade
  await supabaseAdmin
    .from('admin_invitations')
    .update({ status: 'revoked' })
    .eq('email', email)
    .eq('status', 'pending');

  const { data: created, error: insertError } = await supabaseAdmin
    .from('admin_invitations')
    .insert({
      full_name: fullName,
      cpf: normalizedCpf,
      email,
      phone: normalizedPhone,
      token_hash: tokenHash,
      invited_by: authCheck.context.profile.id,
      expires_at: expiresAt.toISOString(),
      status: 'pending',
    })
    .select('id, full_name, email, expires_at, status, created_at')
    .single();

  if (insertError || !created) {
    res.status(500).json({
      error: 'Não foi possível registrar o convite administrativo.',
    });
    return;
  }

  const hostHeader = req.headers?.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req.headers?.['x-forwarded-proto'];
  const protocol =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0]?.trim() || 'https'
      : 'http';

  const baseUrl = getAppBaseUrl(host, protocol);
  const portalSlug = getAdminPortalSlug();
  const inviteLink = `${baseUrl}/${portalSlug}/aceitar-convite?token=${encodeURIComponent(rawToken)}`;

  const emailHtml = buildAdminInviteEmailHtml({
    inviteName: fullName,
    inviteExpiresHours: expiresInHours,
    inviteLink,
    baseUrl,
  });

  const mailResult = await sendTransactionalEmail({
    to: email,
    subject: 'Convite exclusivo de acesso administrativo — Mariane Quintiliano',
    html: emailHtml,
    text: `Prezada(o) ${fullName}, você recebeu um convite exclusivo (validade ${expiresInHours}h) para integrar a equipe administrativa: ${inviteLink}`,
  });

  const ipAddress = extractRequestIp(req.headers ?? {});
  await supabaseAdmin.from('audit_logs').insert({
    user_id: authCheck.context.profile.id,
    action: 'admin_invite_created',
    resource: 'admin_invitations',
    details: {
      invitation_id: created.id,
      invited_email: email,
      expires_in_hours: expiresInHours,
      email_sent: mailResult.ok,
    },
    ip_address: ipAddress,
  });

  res.status(201).json({
    ok: true,
    emailSent: mailResult.ok,
    warning: mailResult.ok
      ? undefined
      : 'Convite salvo, porém o e-mail SMTP não pôde ser disparado no momento.',
    invitation: {
      id: created.id,
      fullName: created.full_name,
      email: created.email,
      maskedCpf: maskCpfDisplay(normalizedCpf),
      maskedPhone: maskPhoneDisplay(normalizedPhone),
      expiresAt: created.expires_at,
      status: created.status,
      createdAt: created.created_at,
    },
  });
}
