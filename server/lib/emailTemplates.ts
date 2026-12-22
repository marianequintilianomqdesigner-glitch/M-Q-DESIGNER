/**
 * Templates corporativos HTML de alto padrão para Gmail SMTP e Supabase Auth.
 * Identidade visual oficial M&Q DESIGNER:
 * - Fundo principal: #1C1C1C
 * - Cartão estrutural: #2A2A2A
 * - Dourado nobre: #D4AF55 / Dourado claro: #F2D27A / Dourado profundo: #9E7B2C
 * - Branco suave: #F7F7F5 / Texto secundário: #A3A3A0
 *
 * Todos os campos dinâmicos são escapados contra injeção de HTML e todas as tags
 * são fechadas de forma íntegra (sem quebras em </a> ou código exposto).
 */

export const DEFAULT_PRODUCTION_APP_URL = 'https://m-q-designer.vercel.app';
export const OFFICIAL_LOGO_RELATIVE_PATH =
  '/assets/aistudio/WhatsApp_Image_2026-12-06_at_11.19.50_e4321b7e.jpeg';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveSafeEmailBaseUrl(baseUrl?: string): string {
  const candidate = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(candidate)) {
    return candidate;
  }
  return DEFAULT_PRODUCTION_APP_URL;
}

export function resolveOfficialLogoUrl(baseUrl?: string): string {
  return `${resolveSafeEmailBaseUrl(baseUrl)}${OFFICIAL_LOGO_RELATIVE_PATH}`;
}

interface BrandEmailShellOptions {
  readonly baseUrl?: string;
  readonly preheader: string;
  readonly categoryLabel: string;
  readonly headline: string;
  readonly bodyHtml: string;
  readonly securityNoteHtml: string;
  readonly footerNote?: string;
}

/**
 * Estrutura base em tabelas compatível com Gmail, Outlook, Apple Mail e Mobile.
 * Espelha fielmente o layout preto, chumbo e dourado do sistema M&Q DESIGNER.
 */
function renderBrandEmailShell(options: BrandEmailShellOptions): string {
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(options.baseUrl));
  const preheader = escapeHtml(options.preheader);
  const categoryLabel = escapeHtml(options.categoryLabel);
  const headline = escapeHtml(options.headline);
  const footerNote = escapeHtml(
    options.footerNote ??
      'Mariane Quintiliano — Nail Designer · Dados protegidos conforme a LGPD.',
  );

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${headline}</title>
</head>
<body style="margin:0;padding:0;background-color:#1C1C1C;color:#F7F7F5;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1C1C1C;margin:0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px;background-color:#2A2A2A;border:1px solid #D4AF55;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:30px 28px 24px 28px;border-bottom:1px solid #3A3A38;">
              <img src="${logoUrl}" alt="Mariane Quintiliano — Nail Designer" width="88" height="88" style="display:block;width:88px;height:88px;border-radius:50%;border:2px solid #D4AF55;background-color:#1C1C1C;object-fit:cover;margin:0 auto 14px auto;" />
              <p style="margin:0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:600;letter-spacing:1.2px;line-height:1.2;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;font-size:11px;font-weight:700;letter-spacing:2.8px;text-transform:uppercase;">${categoryLabel}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;text-align:left;">
              <h1 style="margin:0 0 16px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:21px;font-weight:600;line-height:1.3;text-align:center;">${headline}</h1>
              ${options.bodyHtml}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:12px;line-height:1.55;color:#D4D4D0;">${options.securityNoteHtml}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:18px 24px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">${footerNote}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderPrimaryButton(hrefExpr: string, label: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0;">
                <tr>
                  <td align="center">
                    <a href="${hrefExpr}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.4px;text-decoration:none;padding:14px 30px;border-radius:8px;border:1px solid #F2D27A;">${label}</a>
                  </td>
                </tr>
              </table>`;
}

function renderCodeBox(codeExpr: string, caption: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
                <tr>
                  <td align="center" style="padding:18px 16px;">
                    <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">${escapeHtml(caption)}</p>
                    <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">${codeExpr}</p>
                  </td>
                </tr>
              </table>`;
}

/**
 * 1. Código 2FA do Portal Administrativo (Backend Gmail SMTP)
 */
export function buildAdmin2faEmailHtml(params: {
  readonly accessTimestamp: string;
  readonly loginCode: string;
  readonly baseUrl?: string;
}): string {
  const timestamp = escapeHtml(params.accessTimestamp);
  const code = escapeHtml(params.loginCode);

  return renderBrandEmailShell({
    baseUrl: params.baseUrl,
    preheader: `Seu código administrativo 2FA é ${params.loginCode} (válido por 10 minutos).`,
    categoryLabel: 'PORTAL ADMINISTRATIVO · 2FA',
    headline: 'Código de Verificação de Acesso',
    bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#E5E5E2;">Uma tentativa de login administrativo foi iniciada com suas credenciais em <strong style="color:#F7F7F5;">${timestamp}</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Digite o código numérico abaixo na tela de verificação em duas etapas:</p>
              ${renderCodeBox(code, 'Código de uso único')}`,
    securityNoteHtml:
      'Este código expira em exatamente <strong style="color:#F7F7F5;">10 minutos</strong> e permite no máximo <strong style="color:#F7F7F5;">3 tentativas</strong>. Se você não iniciou este acesso, redefina sua senha imediatamente.',
  });
}

/**
 * 2. Convite Exclusivo de Nova Administradora (Backend Gmail SMTP)
 */
export function buildAdminInviteEmailHtml(params: {
  readonly inviteName: string;
  readonly inviteExpiresHours: number;
  readonly inviteLink: string;
  readonly inviteCode?: string;
  readonly baseUrl?: string;
}): string {
  const name = escapeHtml(params.inviteName);
  const hours = escapeHtml(String(params.inviteExpiresHours));
  const link = escapeHtml(params.inviteLink);
  const code = params.inviteCode ? escapeHtml(params.inviteCode) : null;

  return renderBrandEmailShell({
    baseUrl: params.baseUrl,
    preheader: `Convite administrativo exclusivo válido por ${params.inviteExpiresHours} horas.`,
    categoryLabel: 'GESTÃO EXECUTIVA · CONVITE',
    headline: 'Convite de Acesso Administrativo',
    bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Prezada(o) <strong>${name}</strong>,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Você recebeu um convite exclusivo para integrar a equipe administrativa da plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:8px;">
                <tr>
                  <td style="padding:12px 16px;font-size:13px;color:#E5E5E2;">
                    <strong style="color:#D4AF55;">Validade do convite:</strong> ${hours} horas a partir do envio deste e-mail.${code ? `<br/><strong style="color:#D4AF55;">Código do convite:</strong> ${code}` : ''}
                  </td>
                </tr>
              </table>
              ${renderPrimaryButton(link, 'Concluir cadastro administrativo')}`,
    securityNoteHtml:
      'Por segurança, o link é pessoal e intransferível. Ao abri-lo, você criará sua senha pessoal para acessar o portal administrativo. Se você não esperava este convite, ignore este e-mail.',
  });
}

/**
 * 3. Alerta de Segurança após Alteração Confirmada (Backend Gmail SMTP)
 */
export function buildSecurityAlertEmailHtml(params: {
  readonly fullName: string;
  readonly actionTitle: string;
  readonly actionSummary: string;
  readonly timestamp: string;
  readonly accountScope: 'admin' | 'client';
  readonly baseUrl?: string;
}): string {
  const name = escapeHtml(params.fullName);
  const actionTitle = escapeHtml(params.actionTitle);
  const actionSummary = escapeHtml(params.actionSummary);
  const timestamp = escapeHtml(params.timestamp);
  const category =
    params.accountScope === 'admin'
      ? 'ALERTA DE SEGURANÇA · ADMINISTRATIVO'
      : 'ALERTA DE SEGURANÇA · CONTA';

  return renderBrandEmailShell({
    baseUrl: params.baseUrl,
    preheader: `${params.actionTitle} concluída em ${params.timestamp}.`,
    categoryLabel: category,
    headline: actionTitle,
    bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá, <strong>${name}</strong>,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">${actionSummary}</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:8px;">
                <tr>
                  <td style="padding:12px 16px;font-size:13px;color:#E5E5E2;">
                    <strong style="color:#D4AF55;">Data e hora da validação:</strong> ${timestamp}
                  </td>
                </tr>
              </table>`,
    securityNoteHtml:
      'A operação somente foi efetivada após validação do link exclusivo e confirmação das perguntas de titularidade da conta. Caso não reconheça esta ação, solicite imediatamente uma nova redefinição de senha.',
  });
}

/**
 * 4. Confirmação de Cadastro após Conclusão de Pré-cadastro (Backend Gmail SMTP)
 */
export function buildClientSignupConfirmEmailHtml(params: {
  readonly clientName: string;
  readonly confirmUrl: string;
  readonly baseUrl?: string;
}): string {
  const name = escapeHtml(params.clientName);
  const confirmUrl = escapeHtml(params.confirmUrl);

  return renderBrandEmailShell({
    baseUrl: params.baseUrl,
    preheader: 'Confirme seu e-mail para ativar sua conta na Mariane Quintiliano — Nail Designer.',
    categoryLabel: 'NAIL DESIGNER · ATIVAÇÃO DE CONTA',
    headline: 'Confirme seu Cadastro',
    bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá, <strong>${name}</strong>,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Seu cadastro foi concluído e seus agendamentos já foram vinculados à sua conta na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Clique no botão abaixo para confirmar seu endereço de e-mail e liberar seu acesso:</p>
              ${renderPrimaryButton(confirmUrl, 'Confirmar meu e-mail')}`,
    securityNoteHtml:
      'Este link é pessoal, de uso único e expira em <strong style="color:#F7F7F5;">24 horas</strong>. Caso não tenha solicitado este cadastro, desconsidere esta mensagem com segurança.',
  });
}

/**
 * Templates prontos em HTML puro para colar diretamente no painel do Supabase:
 * Authentication -> Emails -> Templates (Go template variables preservadas).
 */
export interface SupabaseSmtpEmailTemplate {
  readonly id:
    | 'confirm-signup'
    | 'reset-password'
    | 'change-email'
    | 'magic-link'
    | 'invite-user'
    | 'reauthentication';
  readonly supabasePanelName: string;
  readonly subject: string;
  readonly destinationRoute: string;
  readonly html: string;
}

export function buildSupabaseSmtpTemplates(
  baseUrl = DEFAULT_PRODUCTION_APP_URL,
): readonly SupabaseSmtpEmailTemplate[] {
  return [
    {
      id: 'confirm-signup',
      supabasePanelName: 'Confirm signup (Confirmação de Cadastro)',
      subject: 'Confirme seu cadastro — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/confirmar-cadastro',
      html: renderBrandEmailShell({
        baseUrl,
        preheader:
          'Confirme seu cadastro na plataforma Mariane Quintiliano — Nail Designer.',
        categoryLabel: 'NAIL DESIGNER · CONFIRMAÇÃO DE CADASTRO',
        headline: 'Confirme sua Conta',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Falta apenas um passo para ativar sua conta exclusiva e realizar agendamentos na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              ${renderCodeBox('{{ .Token }}', 'Código de confirmação')}
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Ou clique no botão abaixo para abrir nossa tela segura de confirmação:</p>
              ${renderPrimaryButton(
                '{{ .SiteURL }}/auth/confirmar-cadastro?token_hash={{ .TokenHash }}&type=signup',
                'Confirmar minha conta',
              )}`,
        securityNoteHtml:
          'Este link é pessoal, de uso único e expira em <strong style="color:#F7F7F5;">24 horas</strong>. Ao acessar, solicitaremos a validação dos seus dados de titularidade para garantir sua segurança.',
      }),
    },
    {
      id: 'reset-password',
      supabasePanelName:
        'Reset password (Redefinição de Senha — Cliente e Administrador)',
      subject: 'Redefinição de senha — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/redefinir-senha',
      html: renderBrandEmailShell({
        baseUrl,
        preheader:
          'Recebemos uma solicitação de redefinição de senha para sua conta.',
        categoryLabel: 'RECUPERAÇÃO DE ACESSO · SEGURANÇA',
        headline: 'Criar Nova Senha',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Identificamos um pedido de redefinição de senha para a sua conta na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Clique no botão abaixo para abrir a tela protegida de redefinição de credencial:</p>
              ${renderPrimaryButton(
                '{{ .SiteURL }}/auth/redefinir-senha?token_hash={{ .TokenHash }}&type=recovery',
                'Criar nova senha',
              )}`,
        securityNoteHtml:
          'Este link é de uso único e válido por <strong style="color:#F7F7F5;">1 hora</strong>. Para impedir acessos indevidos, nossa tela exigirá a confirmação de perguntas de segurança da sua conta antes de salvar a nova senha. Se você não solicitou esta alteração, ignore este e-mail.',
      }),
    },
    {
      id: 'change-email',
      supabasePanelName:
        'Change email address (Alteração de E-mail — Cliente e Administrador)',
      subject:
        'Confirme a alteração do seu e-mail — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/confirmar-email',
      html: renderBrandEmailShell({
        baseUrl,
        preheader: 'Confirme o novo endereço de e-mail vinculado à sua conta.',
        categoryLabel: 'ATUALIZAÇÃO CADASTRAL · SEGURANÇA',
        headline: 'Confirmar Novo E-mail',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Recebemos uma solicitação para atualizar o endereço de e-mail da sua conta para <strong style="color:#F2D27A;">{{ .NewEmail }}</strong>.</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Clique no botão abaixo para validar sua identidade e concluir a atualização no sistema:</p>
              ${renderPrimaryButton(
                '{{ .SiteURL }}/auth/confirmar-email?token_hash={{ .TokenHash }}&type=email_change',
                'Confirmar novo e-mail',
              )}`,
        securityNoteHtml:
          'Por proteção contra invasões, será exigida a confirmação dos dados de titularidade antes da sincronização do novo e-mail no banco de dados. Se você não pediu esta mudança, desconsidere esta mensagem.',
      }),
    },
    {
      id: 'magic-link',
      supabasePanelName: 'Magic link (Acesso Seguro por Link)',
      subject: 'Seu link seguro de acesso — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/acesso-magico',
      html: renderBrandEmailShell({
        baseUrl,
        preheader: 'Link exclusivo de acesso único à sua conta.',
        categoryLabel: 'ACESSO SEGURO · LINK EXCLUSIVO',
        headline: 'Entrar na sua Conta',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Utilize o código ou o link exclusivo abaixo para acessar sua conta com verificação de identidade:</p>
              ${renderCodeBox('{{ .Token }}', 'Código de acesso')}
              ${renderPrimaryButton(
                '{{ .SiteURL }}/auth/acesso-magico?token_hash={{ .TokenHash }}&type=magiclink',
                'Validar e acessar conta',
              )}`,
        securityNoteHtml:
          'Este acesso é individual e expira automaticamente em poucos minutos. Nunca encaminhe este e-mail para terceiros.',
      }),
    },
    {
      id: 'invite-user',
      supabasePanelName: 'Invite user (Convite de Nova Conta)',
      subject: 'Você foi convidada(o) — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/convite',
      html: renderBrandEmailShell({
        baseUrl,
        preheader:
          'Ative sua conta exclusiva na plataforma Mariane Quintiliano — Nail Designer.',
        categoryLabel: 'CONVITE EXCLUSIVO · ATIVAÇÃO',
        headline: 'Ativar sua Conta',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#D4D4D0;">Sua conta foi pré-cadastrada na plataforma <strong style="color:#F7F7F5;">Mariane Quintiliano — Nail Designer</strong>. Clique no botão abaixo para validar seus dados e definir sua senha pessoal:</p>
              ${renderPrimaryButton(
                '{{ .SiteURL }}/auth/convite?token_hash={{ .TokenHash }}&type=invite',
                'Ativar minha conta',
              )}`,
        securityNoteHtml:
          'Ao acessar o link, você passará pela verificação de titularidade e criará sua senha pessoal com criptografia segura.',
      }),
    },
    {
      id: 'reauthentication',
      supabasePanelName: 'Reauthentication (Código de Reautenticação)',
      subject:
        'Código de confirmação de segurança — Mariane Quintiliano Nail Designer',
      destinationRoute: '/auth/redefinir-senha',
      html: renderBrandEmailShell({
        baseUrl,
        preheader: 'Use o código de confirmação para autorizar uma ação sensível.',
        categoryLabel: 'PROTEÇÃO DE CONTA · REAUTENTICAÇÃO',
        headline: 'Confirme sua Identidade',
        bodyHtml: `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">Olá,</p>
              <p style="margin:0;font-size:14px;line-height:1.65;color:#D4D4D0;">Para autorizar a alteração de segurança solicitada na sua conta, informe o código numérico abaixo:</p>
              ${renderCodeBox('{{ .Token }}', 'Código de reautenticação')}`,
        securityNoteHtml:
          'Este código tem validade curta e uso único. Se você não solicitou esta ação sensível, altere sua senha imediatamente.',
      }),
    },
  ];
}
