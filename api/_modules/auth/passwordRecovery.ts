import crypto from 'node:crypto';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import { sendTransactionalEmail } from '../../../server/lib/mailer.ts';
import { hashClientIp } from '../../../server/lib/adminAuth.ts';
import {
  escapeHtml,
  renderBrandEmailShell,
  renderLongLinkBlock,
  renderPrimaryButton,
} from '../../_utils/emailBrandTemplate.ts';
import { getPublicProductionOrigin } from '../../_utils/publicAppUrl.ts';
import { enforceOriginAndCsrf } from '../../_utils/originGuard.ts';
import {
  enforcePersistentRateLimits,
  extractIpFromRequest,
} from '../../_utils/rateLimit.ts';

/**
 * Recuperação de senha no servidor (cliente e administrador).
 *
 * `POST /api/auth/recovery-request` com `{ email }`:
 * - resposta neutra sempre (anti-enumeração), respeitando contas inativas,
 *   banidas ou bloqueadas pela moderação;
 * - o link é gerado pelo Supabase Auth (`generateLink` tipo recovery) mas o
 *   `hashed_token` é remontado sobre a origem pública oficial de produção —
 *   nunca sobre host de preview protegido pelo login SSO da Vercel;
 * - o e-mail sai pelo template mestre compacto com a logo oficial otimizada;
 * - cada solicitação grava uma trilha em `password_recovery_challenges`
 *   (tipo de desafio conforme os dados de titularidade já cadastrados),
 *   encerrada quando a troca de senha é concluída no fluxo unificado de
 *   perguntas de segurança (`/api/client/security-challenge` e
 *   `/api/client/complete-auth-action`, idênticos para cliente e admin).
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NEUTRAL_RECOVERY_MESSAGE =
  'Se o e-mail estiver cadastrado, enviamos um link seguro para o seu Gmail. Ele expira em 1 hora e funciona apenas uma vez.';
const BLOCKED_ACCOUNT_STATUSES = new Set([
  'banned',
  'blocked_temporary',
  'blocked_indefinite',
]);

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function digitsOnly(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

function escapeLikePattern(value: string): string {
  return value.replace(/[%_\\]/g, (char) => `\\${char}`);
}

function firstNameOf(fullName: string | null | undefined): string {
  const first = (fullName ?? '').trim().split(/\s+/).filter(Boolean)[0] ?? '';
  return first.length >= 2 ? first : '';
}

type RecoveryProfile = {
  readonly id: string;
  readonly role: string | null;
  readonly full_name: string | null;
  readonly email: string | null;
  readonly cpf: string | null;
  readonly phone: string | null;
  readonly is_active: boolean | null;
  readonly account_status: string | null;
};

export async function handlePasswordRecoveryRequest(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Método não permitido.' });
    return;
  }

  if (!enforceOriginAndCsrf(req, res)) {
    return;
  }

  const body = readJsonBody<{ email?: string }>(req);
  const normalizedEmail = (body.email ?? '').trim().toLowerCase();

  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    res.status(400).json({
      ok: false,
      error: 'Informe um e-mail válido para continuar.',
    });
    return;
  }

  const clientIp = extractIpFromRequest(req);
  const ipAllowed = await enforcePersistentRateLimits(res, [
    {
      actionName: 'auth_recovery_request_ip',
      identifier: clientIp,
      maxHits: 5,
      windowSeconds: 900,
      lockSeconds: 900,
      progressive: true,
    },
    {
      actionName: 'auth_recovery_request_email',
      identifier: sha256Hex(normalizedEmail),
      maxHits: 3,
      windowSeconds: 3600,
      lockSeconds: 3600,
      progressive: true,
    },
  ]);
  if (!ipAllowed) {
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      ok: false,
      error:
        'Serviço de recuperação indisponível no momento. Tente novamente em instantes.',
    });
    return;
  }

  const neutralOk = () =>
    res.status(200).json({ ok: true, message: NEUTRAL_RECOVERY_MESSAGE });

  const { data: profileData } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, email, cpf, phone, is_active, account_status')
    .ilike('email', escapeLikePattern(normalizedEmail))
    .maybeSingle();

  const profile = (profileData ?? null) as RecoveryProfile | null;

  // Anti-enumeração: conta inexistente, inativa ou moderada recebe a mesma
  // resposta neutra, sem envio de e-mail e sem revelar o motivo.
  if (
    !profile ||
    profile.is_active === false ||
    BLOCKED_ACCOUNT_STATUSES.has(
      (profile.account_status ?? '').trim().toLowerCase(),
    )
  ) {
    neutralOk();
    return;
  }

  const userEmail = (profile.email ?? '').trim().toLowerCase() || normalizedEmail;
  const origin = getPublicProductionOrigin();
  const redirectTo = `${origin}/auth/redefinir-senha`;

  const { data: linkData, error: linkError } =
    await supabaseAdmin.auth.admin.generateLink({
      type: 'recovery',
      email: userEmail,
      options: { redirectTo },
    });

  const hashedToken = linkData?.properties?.hashed_token;
  if (linkError || !hashedToken) {
    res.status(500).json({
      ok: false,
      error:
        'Não foi possível enviar o link de recuperação agora. Tente novamente em instantes.',
    });
    return;
  }

  const recoveryLink = `${redirectTo}?token_hash=${hashedToken}&type=recovery`;
  const userRole =
    profile.role === 'owner'
      ? 'owner'
      : profile.role === 'admin'
        ? 'admin'
        : 'client';
  const hasIdentityData =
    digitsOnly(profile.cpf).length >= 11 || digitsOnly(profile.phone).length >= 10;

  // Trilha do desafio (melhor esforço): registra a solicitação e substitui
  // desafios anteriores ainda não utilizados da mesma conta.
  try {
    await supabaseAdmin
      .from('password_recovery_challenges')
      .delete()
      .eq('user_id', profile.id)
      .is('used_at', null);
    await supabaseAdmin.from('password_recovery_challenges').insert({
      user_id: profile.id,
      user_role: userRole,
      recovery_token_hash: sha256Hex(hashedToken),
      challenge_type: hasIdentityData ? 'security_questions' : 'identity_fallback',
    });
  } catch {
    // A trilha nunca bloqueia o envio do link de recuperação.
  }

  const firstName = firstNameOf(profile.full_name);
  const greeting = firstName ? `Olá, ${escapeHtml(firstName)}.` : 'Olá.';
  const linkHref = escapeHtml(recoveryLink);

  const bodyHtml = `
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#F5F5F4;">${greeting}</p>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#D4D4D0;">Recebemos uma solicitação de redefinição de senha para a sua conta na plataforma Mariane Quintiliano - Nail Designer. Para continuar com segurança, abra o link abaixo, confirme suas perguntas de segurança e crie a nova senha.</p>
              <p style="margin:0 0 6px 0;font-size:13px;line-height:1.5;color:#D4D4D0;">1. Toque no botão para abrir a tela segura de redefinição.<br />2. Confirme os dados de titularidade da sua conta.<br />3. Crie a nova senha e entre com ela.</p>
              ${renderPrimaryButton(linkHref, 'Criar nova senha')}
              ${renderLongLinkBlock(linkHref, 'Link completo de acesso')}
              <p style="margin:0;font-size:12px;line-height:1.5;color:#A8A29E;">Se o botão não funcionar, copie o link completo acima e cole na barra de endereços do navegador.</p>`;

  const html = renderBrandEmailShell({
    baseUrl: origin,
    preheader: 'Redefinição de senha da sua conta',
    categoryLabel: 'Recuperação de acesso',
    headline: 'Redefinição de senha',
    bodyHtml,
    securityNoteHtml:
      'Este link é pessoal, de uso único, e expira em 1 hora. Ao acessá-lo, você confirmará suas perguntas de segurança antes de criar a nova senha. Se você não reconhece esta solicitação, ignore este e-mail com segurança: nenhuma alteração será feita.',
  });

  const text = [
    'Redefinição de senha — Mariane Quintiliano Nail Designer',
    '',
    firstName ? `Olá, ${firstName}.` : 'Olá.',
    'Recebemos uma solicitação de redefinição de senha para a sua conta.',
    'Abra o link abaixo, confirme suas perguntas de segurança e crie a nova senha:',
    recoveryLink,
    '',
    'O link é pessoal, de uso único, e expira em 1 hora.',
    'Se você não reconhece esta solicitação, ignore este e-mail com segurança.',
  ].join('\n');

  const sendResult = await sendTransactionalEmail({
    to: userEmail,
    subject: 'Redefinição de senha — Mariane Quintiliano Nail Designer',
    html,
    text,
  });

  if (!sendResult.ok) {
    res.status(500).json({
      ok: false,
      error:
        'Não foi possível enviar o link de recuperação agora. Tente novamente em instantes.',
    });
    return;
  }

  try {
    await supabaseAdmin.from('audit_logs').insert({
      user_id: profile.id,
      action: 'auth_recovery_requested',
      resource: 'auth_password_recovery',
      details: { role: userRole },
      ip_address: hashClientIp(clientIp),
    });
  } catch {
    // Auditoria em melhor esforço: o envio já foi concluído.
  }

  neutralOk();
}

export default handlePasswordRecoveryRequest;
