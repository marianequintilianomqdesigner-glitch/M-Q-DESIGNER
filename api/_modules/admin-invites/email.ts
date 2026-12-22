import { buildAdminInviteEmailHtml } from '../../../server/lib/emailTemplates.ts';
import { sendTransactionalEmail } from '../../../server/lib/mailer.ts';

export interface AdminInviteEmailInput {
  readonly to: string;
  readonly invitedName: string;
  readonly inviteCode: string;
  readonly expiresInHours: number;
  readonly inviteLink: string;
  readonly baseUrl?: string;
}

/**
 * Envia o e-mail de convite administrativo via Gmail SMTP existente.
 * Nunca lanca: falha de envio apenas retorna { sent: false } para o
 * chamador seguir com o fallback do link direto copiavel.
 */
export async function sendAdminInviteEmail(
  input: AdminInviteEmailInput,
): Promise<{ readonly sent: boolean }> {
  try {
    const html = buildAdminInviteEmailHtml({
      inviteName: input.invitedName,
      inviteExpiresHours: input.expiresInHours,
      inviteLink: input.inviteLink,
      inviteCode: input.inviteCode,
      baseUrl: input.baseUrl,
    });
    const result = await sendTransactionalEmail({
      to: input.to,
      subject: input.inviteCode
        ? `Convite ${input.inviteCode} de acesso administrativo — Mariane Quintiliano`
        : 'Convite de acesso administrativo — Mariane Quintiliano',
      html,
      text: [
        `Prezada(o) ${input.invitedName},`,
        '',
        `Você recebeu o convite ${input.inviteCode} para integrar a equipe administrativa (validade de ${input.expiresInHours} horas).`,
        'Acesse o link pessoal abaixo para criar sua senha e concluir o cadastro:',
        input.inviteLink,
        '',
        'Se você não esperava este convite, ignore este e-mail.',
      ].join('\n'),
    });
    return { sent: result.ok === true };
  } catch {
    return { sent: false };
  }
}
