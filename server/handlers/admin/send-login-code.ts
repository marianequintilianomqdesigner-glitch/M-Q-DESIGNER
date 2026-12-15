import { isValidEmail } from '../../../src/utils/validators.ts';
import {
  extractRequestIp,
  generateNumericOtp6,
  hashLoginCode,
  signAdminSession,
} from '../../lib/adminAuth.ts';
import { buildAdmin2faEmailHtml } from '../../lib/emailTemplates.ts';
import {
  applyApiSecurityHeaders,
  buildAdminSessionCookie,
  readJsonBody,
  verifyPasswordWithSupabase,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';
import { sendSignupConfirmationEmail } from '../../lib/confirmEmail.ts';
import {
  isMailerConfigured,
  sendTransactionalEmail,
} from '../../lib/mailer.ts';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin.ts';

interface SendLoginCodeBody {
  email?: string;
  password?: string;
}

const CODE_TTL_MINUTES = 10;

function formatAccessTimestamp(date: Date): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'America/Manaus',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

/**
 * Serverless Function: POST /api/admin/send-login-code
 * Etapa 1 do 2FA administrativo: valida credenciais, confirma perfil owner/admin ativo,
 * grava hash SHA-256 com validade de 10 minutos e envia código de 6 dígitos via Gmail SMTP.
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

  const body = readJsonBody<SendLoginCodeBody>(req);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!isValidEmail(email) || password.length < 6) {
    res.status(400).json({
      error: 'Informe um e-mail válido e sua senha administrativa.',
    });
    return;
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    res.status(503).json({
      error:
        'Autenticação administrativa indisponível: variáveis do servidor Supabase ainda não foram configuradas.',
    });
    return;
  }

  const verifiedUser = await verifyPasswordWithSupabase(email, password);
  if (!verifiedUser.ok) {
    if (verifiedUser.reason === 'email_not_confirmed') {
      // Reenvia o código de confirmação para que o acesso seja liberado.
      const confirmation = await sendSignupConfirmationEmail(email);

      res.status(403).json({
        error: confirmation.ok
          ? 'Confirme seu e-mail antes de acessar o portal. Enviamos um novo código para a sua caixa de entrada (verifique também o spam).'
          : 'Confirme seu e-mail antes de acessar o portal. Não conseguimos reenviar o código agora; tente novamente em alguns instantes.',
        code: 'email_not_confirmed',
        confirmationEmailSent: confirmation.ok,
      });
      return;
    }

    res.status(401).json({
      error: 'Credenciais inválidas ou acesso não autorizado.',
    });
    return;
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, email, is_active')
    .eq('id', verifiedUser.userId)
    .maybeSingle();

  if (
    profileError ||
    !profile ||
    !profile.is_active ||
    (profile.role !== 'owner' && profile.role !== 'admin')
  ) {
    res.status(403).json({
      error: 'Acesso negado. Esta conta não possui permissão administrativa ativa.',
    });
    return;
  }

  const code = generateNumericOtp6();
  const codeHash = hashLoginCode(code);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MINUTES * 60 * 1000);

  // Invalida verificações pendentes anteriores para o mesmo usuário
  await supabaseAdmin
    .from('admin_login_verifications')
    .update({ expires_at: now.toISOString() })
    .eq('user_id', profile.id)
    .is('verified_at', null);

  const { data: verification, error: insertError } = await supabaseAdmin
    .from('admin_login_verifications')
    .insert({
      user_id: profile.id,
      code_hash: codeHash,
      attempts: 0,
      expires_at: expiresAt.toISOString(),
    })
    .select('id, expires_at')
    .single();

  if (insertError || !verification) {
    res.status(500).json({
      error: 'Não foi possível gerar o código de verificação administrativa.',
    });
    return;
  }

  let dynamicSenderName: string | null = null;
  try {
    const { data: botCfg } = await supabaseAdmin
      .from('bot_automation_settings')
      .select('sender_name')
      .limit(1)
      .maybeSingle();
    if (
      botCfg &&
      typeof botCfg.sender_name === 'string' &&
      botCfg.sender_name.trim()
    ) {
      dynamicSenderName = botCfg.sender_name.trim();
    }
  } catch {
    // mantém remetente padrão
  }

  const emailHtml = buildAdmin2faEmailHtml({
    accessTimestamp: formatAccessTimestamp(now),
    loginCode: code,
  });

  const mailResult = await sendTransactionalEmail({
    to: profile.email,
    subject: 'Código de confirmação de login — Portal Administrativo Mariane Quintiliano',
    html: emailHtml,
    text: `Seu código de confirmação de login administrativo é ${code}. Este código expira em 10 minutos.`,
    senderName: dynamicSenderName,
  });

  if (!mailResult.ok) {
    await supabaseAdmin
      .from('admin_login_verifications')
      .delete()
      .eq('id', verification.id);

    // Sem SMTP configurado o código 2FA não pode ser entregue. Para não
    // bloquear totalmente o acesso da proprietária, a sessão é liberada com a
    // senha já validada e o perfil owner/admin confirmado, deixando registro
    // explícito na auditoria. Assim que GMAIL_SMTP_APP_PASSWORD existir, o
    // fluxo volta a exigir o código por e-mail.
    if (!isMailerConfigured()) {
      const fallbackSession = signAdminSession({
        sub: profile.id,
        role: profile.role,
        email: profile.email,
        fullName: profile.full_name,
      });

      await supabaseAdmin.from('audit_logs').insert({
        user_id: profile.id,
        action: 'admin_login_2fa_skipped_smtp_unavailable',
        resource: 'admin_session',
        details: {
          role: profile.role,
          expires_at: fallbackSession.expiresAt,
        },
        ip_address: extractRequestIp(req.headers ?? {}),
      });

      res.setHeader(
        'Set-Cookie',
        buildAdminSessionCookie(fallbackSession.token, req.headers),
      );
      res.status(200).json({
        ok: true,
        twoFactorSkipped: true,
        sessionToken: fallbackSession.token,
        expiresAt: fallbackSession.expiresAt,
        admin: {
          id: profile.id,
          role: profile.role,
          email: profile.email,
          fullName: profile.full_name,
        },
      });
      return;
    }

    res.status(503).json({
      error:
        mailResult.error ??
        'Não foi possível enviar o código 2FA por e-mail. Verifique as credenciais SMTP.',
    });
    return;
  }

  const ipAddress = extractRequestIp(req.headers ?? {});
  await supabaseAdmin.from('audit_logs').insert({
    user_id: profile.id,
    action: 'admin_2fa_code_sent',
    resource: 'admin_login_verifications',
    details: {
      verification_id: verification.id,
      role: profile.role,
    },
    ip_address: ipAddress,
  });

  res.status(200).json({
    ok: true,
    verificationId: verification.id,
    expiresAt: verification.expires_at,
    expiresInSeconds: CODE_TTL_MINUTES * 60,
  });
}
