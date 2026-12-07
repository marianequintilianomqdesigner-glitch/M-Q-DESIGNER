/**
 * Templates corporativos HTML para envio via Gmail SMTP (Seção 2.2 do Manual).
 * Todos os campos dinâmicos são escapados para evitar injeção de HTML.
 */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildAdmin2faEmailHtml(params: {
  readonly accessTimestamp: string;
  readonly loginCode: string;
}): string {
  const timestamp = escapeHtml(params.accessTimestamp);
  const code = escapeHtml(params.loginCode);

  return `<div style="background-color: #1C1C1C; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; color: #F7F7F5; text-align: center;">
  <table align="center" width="100%" style="max-width: 500px; background-color: #2A2A2A; border-radius: 8px; border: 1px solid #D4AF55; padding: 32px;">
    <tr>
      <td>
        <h1 style="color: #D4AF55; font-size: 20px; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 2px;">Mariane Quintiliano</h1>
        <p style="color: #A3A3A3; font-size: 12px; margin-top: 0; margin-bottom: 24px;">AUTENTICAÇÃO EM DUAS ETAPAS</p>
        <p style="font-size: 14px; line-height: 1.6; color: #CCCCCC; text-align: left;">Uma solicitação de acesso administrativo foi realizada com suas credenciais em <strong>${timestamp}</strong>.</p>
        <p style="font-size: 14px; line-height: 1.6; color: #CCCCCC; text-align: left;">Insira o código numérico de 6 dígitos abaixo na tela de validação:</p>
        <div style="margin: 24px 0; padding: 16px; background-color: #1C1C1C; border-radius: 6px; font-size: 28px; font-weight: bold; letter-spacing: 8px; color: #D4AF55; text-align: center;">${code}</div>
        <p style="font-size: 12px; line-height: 1.5; color: #E5E7EB; text-align: left;">Este código expira em exatamente <strong>10 minutos</strong>. Se você não realizou esta tentativa de acesso, altere sua senha imediatamente e contate o suporte.</p>
      </td>
    </tr>
  </table>
</div>`;
}

export function buildAdminInviteEmailHtml(params: {
  readonly inviteName: string;
  readonly inviteExpiresHours: number;
  readonly inviteLink: string;
}): string {
  const name = escapeHtml(params.inviteName);
  const hours = escapeHtml(String(params.inviteExpiresHours));
  const link = escapeHtml(params.inviteLink);

  return `<div style="background-color: #1C1C1C; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; color: #F7F7F5; text-align: center;">
  <table align="center" width="100%" style="max-width: 500px; background-color: #2A2A2A; border-radius: 8px; border: 1px solid #D4AF55; padding: 32px;">
    <tr>
      <td>
        <h1 style="color: #D4AF55; font-size: 20px; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 2px;">Mariane Quintiliano</h1>
        <p style="color: #A3A3A3; font-size: 12px; margin-top: 0; margin-bottom: 24px;">PORTAL DE GESTÃO EXECUTIVA</p>
        <p style="font-size: 14px; line-height: 1.6; color: #F7F7F5; text-align: left;">Prezada(o) <strong>${name}</strong>,</p>
        <p style="font-size: 14px; line-height: 1.6; color: #CCCCCC; text-align: left;">A proprietária cadastrou previamente suas informações no sistema e convida você para integrar a equipe administrativa da plataforma.</p>
        <p style="font-size: 13px; line-height: 1.5; color: #E5E7EB; text-align: left; background-color: #1C1C1C; padding: 12px; border-radius: 4px;"><strong>Validade do convite:</strong> ${hours} horas a contar do recebimento deste e-mail.</p>
        <div style="margin: 28px 0; text-align: center;">
          <a href="${link}" style="background-color: #D4AF55; color: #1C1C1C; font-weight: bold; text-decoration: none; padding: 14px 28px; border-radius: 6px; font-size: 14px; display: inline-block;">Concluir cadastro administrativo</a>
        </div>
        <p style="font-size: 11px; line-height: 1.4; color: #888888; text-align: left;">Para sua segurança, no momento do acesso será solicitado que confirme os dados já registrados (CPF e telefone) e registre sua senha pessoal.</p>
      </td>
    </tr>
  </table>
</div>`;
}
