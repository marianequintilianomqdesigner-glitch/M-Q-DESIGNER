import { buildAdminInviteEmailHtml } from '../../../server/lib/emailTemplates.ts';
import { sendTransactionalEmail } from '../../../server/lib/mailer.ts';
import {
  administratorLabel,
  greetingFor,
  resolveGender,
  type GenderCode,
} from '../../_utils/genderLabels.ts';

export interface AdminInviteEmailInput {
  readonly to: string;
  readonly invitedName: string;
  readonly inviteCode: string;
  readonly expiresInHours: number;
  readonly inviteLink: string;
  readonly baseUrl?: string;
  /** Genero explicito/resolvido da pessoa convidada (opcional). */
  readonly gender?: GenderCode | null;
  /** Rotulo profissional resolvido (Administrador/Administradora). */
  readonly roleLabel?: string | null;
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
    const gender = resolveGender(input.gender, input.invitedName);
    const roleLabel = input.roleLabel ?? administratorLabel(gender);
    const html = buildAdminInviteEmailHtml({
      inviteName: input.invitedName,
      inviteExpiresHours: input.expiresInHours,
      inviteLink: input.inviteLink,
      inviteCode: input.inviteCode,
      baseUrl: input.baseUrl,
      gender,
      roleLabel,
    });
    const result = await sendTransactionalEmail({
      to: input.to,
      subject: input.inviteCode
        ? `Convite ${input.inviteCode} de acesso administrativo — Mariane Quintiliano`
        : 'Convite de acesso administrativo — Mariane Quintiliano',
      html,
      text: [
        `${greetingFor(gender, input.invitedName)},`,
        '',
        `Você recebeu o convite ${input.inviteCode} para integrar a equipe administrativa como ${roleLabel} (validade de ${input.expiresInHours} horas).`,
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
