import {
  DEFAULT_PRODUCTION_APP_URL,
  escapeHtml,
  resolveOfficialLogoUrl,
  resolveSafeEmailBaseUrl,
} from '../../server/lib/emailTemplates.ts';

export type GmailPushBotFlow =
  | 'first_login_code'
  | 'admin_login_code'
  | 'password_reset_code'
  | 'booking_confirmed'
  | 'booking_reminder'
  | 'booking_cancelled'
  | 'booking_rescheduled'
  | 'booking_suspended_late'
  | 'booking_deadline_cancelled'
  | 'booking_missed_deadline'
  | 'renewal_requested'
  | 'renewal_decided'
  | 'client_reschedule_requested'
  | 'pendency_alert'
  | 'payment_overdue_reminder'
  | 'direct_message'
  | 'payment_receipt'
  | 'booking_completed_deferred'
  | 'appointment_reminder'
  | 'account_moderation'
  | 'maintenance_reminder'
  | 'attendance_confirmation_24h'
  | 'waitlist_slot_opened'
  | 'missed_deadline_queue_booked'
  | 'admin_manual_booking'
  | 'client_reactivation'
  | 'loyalty_point_earned'
  | 'loyalty_reward_unlocked'
  | 'review_invitation'
  | 'review_received'
  | 'inventory_low_stock'
  | 'monthly_goal_reached'
  | 'admin_invite_accepted'
  | 'account_anonymized'
  | 'system_backup_success'
  | 'system_backup_failure'
  | 'admin_pendency_after_service_end'
  | 'client_pendency_suspended_within_deadline'
  | 'client_pendency_deadline_expired'
  | 'client_pendency_deleted_by_client'
  | 'pendency_resolved_by_admin'
  | 'suspended_reschedule_confirmed'
  | 'suspended_cancel_confirmed'
  | 'client_signup_welcome'
  | 'pre_registered_client_created'
  | 'pre_registered_converted'
  | 'account_blocked_temporary'
  | 'account_blocked_indefinite'
  | 'account_unblocked'
  | 'account_banned'
  | 'admin_invite_created'
  | 'admin_invite_revoked';

export const ALLOWED_GMAIL_PUSH_BOT_FLOWS: readonly GmailPushBotFlow[] = [
  'first_login_code',
  'admin_login_code',
  'password_reset_code',
  'booking_confirmed',
  'booking_reminder',
  'booking_cancelled',
  'booking_rescheduled',
  'booking_suspended_late',
  'booking_deadline_cancelled',
  'booking_missed_deadline',
  'renewal_requested',
  'renewal_decided',
  'client_reschedule_requested',
  'pendency_alert',
  'payment_overdue_reminder',
  'direct_message',
  'payment_receipt',
  'booking_completed_deferred',
  'appointment_reminder',
  'account_moderation',
  'maintenance_reminder',
  'attendance_confirmation_24h',
  'waitlist_slot_opened',
  'missed_deadline_queue_booked',
  'admin_manual_booking',
  'client_reactivation',
  'loyalty_point_earned',
  'loyalty_reward_unlocked',
  'review_invitation',
  'review_received',
  'inventory_low_stock',
  'monthly_goal_reached',
  'admin_invite_accepted',
  'account_anonymized',
  'system_backup_success',
  'system_backup_failure',
  'admin_pendency_after_service_end',
  'client_pendency_suspended_within_deadline',
  'client_pendency_deadline_expired',
  'client_pendency_deleted_by_client',
  'pendency_resolved_by_admin',
  'suspended_reschedule_confirmed',
  'suspended_cancel_confirmed',
  'client_signup_welcome',
  'pre_registered_client_created',
  'pre_registered_converted',
  'account_blocked_temporary',
  'account_blocked_indefinite',
  'account_unblocked',
  'account_banned',
  'admin_invite_created',
  'admin_invite_revoked',
];

const FLOW_CATEGORY_META: Record<
  GmailPushBotFlow,
  { readonly categoryLabel: string; readonly ctaLabel: string }
> = {
  first_login_code: {
    categoryLabel: 'SEGURANÇA · VERIFICAÇÃO DE ACESSO',
    ctaLabel: 'Confirmar e Entrar Automaticamente',
  },
  admin_login_code: {
    categoryLabel: 'SEGURANÇA · CÓDIGO DE ACESSO ADMINISTRATIVO',
    ctaLabel: 'Acessar Painel Administrativo',
  },
  password_reset_code: {
    categoryLabel: 'SEGURANÇA · REDEFINIÇÃO DE SENHA',
    ctaLabel: 'Acessar Recuperação',
  },
  booking_confirmed: {
    categoryLabel: 'AGENDA · CONFIRMAÇÃO DE HORÁRIO',
    ctaLabel: 'Ver Meu Agendamento',
  },
  booking_reminder: {
    categoryLabel: 'AGENDA · LEMBRETE DE AGENDAMENTO',
    ctaLabel: 'Ver Detalhes do Horário',
  },
  booking_cancelled: {
    categoryLabel: 'AGENDA · CANCELAMENTO REGISTRADO',
    ctaLabel: 'Abrir Minha Agenda',
  },
  booking_rescheduled: {
    categoryLabel: 'AGENDA · HORÁRIO REAGENDADO',
    ctaLabel: 'Ver Novo Horário',
  },
  booking_suspended_late: {
    categoryLabel: 'AGENDA · AGENDAMENTO SUSPENSO POR ATRASO',
    ctaLabel: 'Fazer Novo Agendamento',
  },
  booking_deadline_cancelled: {
    categoryLabel: 'AGENDA · AGENDAMENTO CANCELADO POR PRAZO',
    ctaLabel: 'Fazer Novo Agendamento',
  },
  booking_missed_deadline: {
    categoryLabel: 'AGENDA · REMARCAÇÃO PRIORITÁRIA',
    ctaLabel: 'Acompanhar Agendamento',
  },
  renewal_requested: {
    categoryLabel: 'AGENDA · SOLICITAÇÃO DE RENOVAÇÃO',
    ctaLabel: 'Ver Solicitação',
  },
  renewal_decided: {
    categoryLabel: 'AGENDA · DECISÃO DE RENOVAÇÃO',
    ctaLabel: 'Ver Detalhes na Agenda',
  },
  client_reschedule_requested: {
    categoryLabel: 'AGENDA · PEDIDO DE REAGENDAMENTO',
    ctaLabel: 'Reagendar na Agenda',
  },
  pendency_alert: {
    categoryLabel: 'GESTÃO · ALERTA DE PENDÊNCIA',
    ctaLabel: 'Abrir Pendências no Painel',
  },
  payment_overdue_reminder: {
    categoryLabel: 'FINANCEIRO · LEMBRETE DE PAGAMENTO',
    ctaLabel: 'Ver Meus Pagamentos',
  },
  direct_message: {
    categoryLabel: 'MENSAGENS · COMUNICAÇÃO DO ESTÚDIO',
    ctaLabel: 'Responder no Portal',
  },
  payment_receipt: {
    categoryLabel: 'FINANCEIRO · RECIBO OFICIAL',
    ctaLabel: 'Visualizar Recibo',
  },
  booking_completed_deferred: {
    categoryLabel: 'FINANCEIRO · ATENDIMENTO CONCLUÍDO',
    ctaLabel: 'Ver Detalhes no Aplicativo',
  },
  appointment_reminder: {
    categoryLabel: 'AGENDA · LEMBRETE DE ATENDIMENTO',
    ctaLabel: 'Ver Detalhes do Horário',
  },
  account_moderation: {
    categoryLabel: 'CONTA · AVISO ADMINISTRATIVO',
    ctaLabel: 'Acessar Minha Conta',
  },
  maintenance_reminder: {
    categoryLabel: 'AGENDA · MANUTENÇÃO PROGRAMADA',
    ctaLabel: 'Agendar Manutenção',
  },
  attendance_confirmation_24h: {
    categoryLabel: 'AGENDA · CONFIRMAÇÃO DE PRESENÇA',
    ctaLabel: 'Confirmar Presença',
  },
  waitlist_slot_opened: {
    categoryLabel: 'AGENDA · VAGA LIBERADA',
    ctaLabel: 'Garantir Meu Horário',
  },
  missed_deadline_queue_booked: {
    categoryLabel: 'AGENDA · FILA DE PERDA DE PRAZO',
    ctaLabel: 'Ver Meu Novo Horário',
  },
  admin_manual_booking: {
    categoryLabel: 'AGENDA · AGENDADO PELO ESTÚDIO',
    ctaLabel: 'Ver Detalhes do Agendamento',
  },
  client_reactivation: {
    categoryLabel: 'ATENDIMENTO · CONVITE DE RETORNO',
    ctaLabel: 'Agendar Meu Retorno',
  },
  loyalty_point_earned: {
    categoryLabel: 'FIDELIDADE · CARIMBO ACUMULADO',
    ctaLabel: 'Ver Meu Cartão Fidelidade',
  },
  loyalty_reward_unlocked: {
    categoryLabel: 'FIDELIDADE · PRÊMIO LIBERADO',
    ctaLabel: 'Ver Meu Prêmio no Portal',
  },
  review_invitation: {
    categoryLabel: 'AVALIAÇÃO · SUA OPINIÃO IMPORTA',
    ctaLabel: 'Avaliar Meu Atendimento',
  },
  review_received: {
    categoryLabel: 'GESTÃO · NOVA AVALIAÇÃO RECEBIDA',
    ctaLabel: 'Ver Avaliações no Painel',
  },
  inventory_low_stock: {
    categoryLabel: 'GESTÃO · ALERTA DE ESTOQUE CRÍTICO',
    ctaLabel: 'Abrir Controle de Estoque',
  },
  monthly_goal_reached: {
    categoryLabel: 'GESTÃO · META MENSAL ATINGIDA',
    ctaLabel: 'Abrir Relatórios e Metas',
  },
  admin_invite_accepted: {
    categoryLabel: 'EQUIPE · CONVITE ADMINISTRATIVO ACEITO',
    ctaLabel: 'Gerenciar Equipe no Painel',
  },
  account_anonymized: {
    categoryLabel: 'PRIVACIDADE · CONFIRMAÇÃO LGPD',
    ctaLabel: 'Acessar Vitrine do Estúdio',
  },
  system_backup_success: {
    categoryLabel: 'SISTEMA · BACKUP CONCLUÍDO',
    ctaLabel: 'Abrir Backups no Painel',
  },
  system_backup_failure: {
    categoryLabel: 'SISTEMA · FALHA NO BACKUP',
    ctaLabel: 'Verificar Backups no Painel',
  },
  admin_pendency_after_service_end: {
    categoryLabel: 'GESTÃO · ATENDIMENTO ENCERRADO SEM BAIXA',
    ctaLabel: 'Abrir Pendências no Painel',
  },
  client_pendency_suspended_within_deadline: {
    categoryLabel: 'AGENDA · ATENDIMENTO SUSPENSO APÓS O HORÁRIO',
    ctaLabel: 'Ver Minhas Pendências',
  },
  client_pendency_deadline_expired: {
    categoryLabel: 'AGENDA · PRAZO ENCERRADO PARA O ATENDIMENTO',
    ctaLabel: 'Resolver Minha Pendência',
  },
  client_pendency_deleted_by_client: {
    categoryLabel: 'GESTÃO · PENDÊNCIA EXCLUÍDA PELA CLIENTE',
    ctaLabel: 'Abrir Pendências no Painel',
  },
  pendency_resolved_by_admin: {
    categoryLabel: 'AGENDA · PENDÊNCIA RESOLVIDA PELO ESTÚDIO',
    ctaLabel: 'Ver Minha Agenda',
  },
  suspended_reschedule_confirmed: {
    categoryLabel: 'AGENDA · REAGENDAMENTO CONFIRMADO',
    ctaLabel: 'Ver Meu Novo Horário',
  },
  suspended_cancel_confirmed: {
    categoryLabel: 'AGENDA · CANCELAMENTO CONFIRMADO',
    ctaLabel: 'Abrir Minha Agenda',
  },
  client_signup_welcome: {
    categoryLabel: 'BOAS-VINDAS · CADASTRO CONFIRMADO',
    ctaLabel: 'Agendar Meu Horário',
  },
  pre_registered_client_created: {
    categoryLabel: 'AGENDA · PRÉ-CADASTRO REGISTRADO',
    ctaLabel: 'Ver Detalhes do Agendamento',
  },
  pre_registered_converted: {
    categoryLabel: 'BOAS-VINDAS · CADASTRO ATIVADO',
    ctaLabel: 'Acessar Meu Portal',
  },
  account_blocked_temporary: {
    categoryLabel: 'CONTA · ACESSO TEMPORARIAMENTE SUSPENSO',
    ctaLabel: 'Acessar Minha Conta',
  },
  account_blocked_indefinite: {
    categoryLabel: 'CONTA · ACESSO SUSPENSO',
    ctaLabel: 'Falar com o Estúdio',
  },
  account_unblocked: {
    categoryLabel: 'CONTA · ACESSO LIBERADO',
    ctaLabel: 'Acessar Minha Conta',
  },
  account_banned: {
    categoryLabel: 'CONTA · ACESSO ENCERRADO PELO ESTÚDIO',
    ctaLabel: 'Acessar Vitrine do Estúdio',
  },
  admin_invite_created: {
    categoryLabel: 'EQUIPE · NOVO CONVITE ADMINISTRATIVO',
    ctaLabel: 'Aceitar Convite e Entrar',
  },
  admin_invite_revoked: {
    categoryLabel: 'EQUIPE · CONVITE ADMINISTRATIVO ENCERRADO',
    ctaLabel: 'Gerenciar Equipe no Painel',
  },
};

export interface BuildBotEmailInput {
  readonly botFlow: GmailPushBotFlow;
  readonly recipientName?: string | null;
  readonly subject: string;
  readonly bodyText: string;
  readonly actionUrl?: string | null;
  readonly ctaLabel?: string | null;
  readonly secondaryActionUrl?: string | null;
  readonly secondaryCtaLabel?: string | null;
  readonly baseUrl?: string;
  readonly highlightCode?: string | null;
  readonly signature?: string | null;
}

export function resolveBotAbsoluteActionUrl(
  actionUrl?: string | null,
  baseUrl?: string,
): string {
  const safeBase = resolveSafeEmailBaseUrl(baseUrl ?? DEFAULT_PRODUCTION_APP_URL);
  if (!actionUrl || typeof actionUrl !== 'string') {
    return safeBase;
  }
  const trimmed = actionUrl.trim();
  if (!trimmed) return safeBase;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${safeBase}${trimmed}`;
  }
  if (trimmed.startsWith('#')) {
    return `${safeBase}/${trimmed}`;
  }
  if (trimmed.startsWith(safeBase)) {
    return trimmed;
  }
  return safeBase;
}

export function maskEmailAddress(email: string | null | undefined): string {
  if (!email) return 'Não configurado';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(3, local.length));
  return `${visible}***@${domain}`;
}

export function buildGmailPushBotEmailHtml(input: BuildBotEmailInput): string {
  const meta =
    FLOW_CATEGORY_META[input.botFlow] ?? FLOW_CATEGORY_META.direct_message;
  const safeBase = resolveSafeEmailBaseUrl(input.baseUrl);
  const logoUrl = escapeHtml(resolveOfficialLogoUrl(safeBase));
  const headline = escapeHtml(input.subject.trim() || 'Atualização do Estúdio');
  const categoryLabel = escapeHtml(meta.categoryLabel);
  const greetingName = input.recipientName?.trim()
    ? `Olá, <strong style="color:#F7F7F5;">${escapeHtml(input.recipientName.trim())}</strong>,`
    : 'Olá,';

  const paragraphs = input.bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(
      (line) =>
        `<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#E5E5E2;">${escapeHtml(line)}</p>`,
    )
    .join('\n');

  const safeCode = input.highlightCode?.trim();
  const codeBlockHtml = safeCode
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0;background-color:#1C1C1C;border:1px solid #3A3A38;border-radius:10px;">
        <tr>
          <td align="center" style="padding:18px 16px;">
            <p style="margin:0 0 8px 0;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#A3A3A0;">Código de segurança</p>
            <p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#F2D27A;line-height:1.2;">${escapeHtml(safeCode)}</p>
          </td>
        </tr>
      </table>`
    : '';

  const resolvedAction = escapeHtml(
    resolveBotAbsoluteActionUrl(input.actionUrl, safeBase),
  );
  const ctaLabel = escapeHtml(input.ctaLabel?.trim() || meta.ctaLabel);
  const secondaryAction = input.secondaryActionUrl?.trim()
    ? escapeHtml(resolveBotAbsoluteActionUrl(input.secondaryActionUrl, safeBase))
    : null;
  const secondaryCtaLabel = escapeHtml(
    input.secondaryCtaLabel?.trim() || 'Preciso reagendar',
  );
  const footerSignature = escapeHtml(
    input.signature?.trim() ||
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
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${headline}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#141414;margin:0;padding:12px 8px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mq-email-card" style="width:100%;max-width:520px;margin:0 auto;background-color:#1C1C1C;border:1px solid #332B18;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:3px;background-color:#D4AF55;background-image:linear-gradient(90deg,#9E7B2C 0%,#F2D27A 50%,#9E7B2C 100%);font-size:0;line-height:0;"></td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:14px 16px;border-bottom:1px solid #332B18;">
              <img src="${logoUrl}" alt="Mariane Quintiliano — Nail Designer" width="56" height="56" style="display:block;width:56px;height:56px;max-width:56px;max-height:56px;margin:0 auto 8px auto;border-radius:50%;object-fit:cover;border:2px solid #D4AF55;" />
              <p style="margin:0;color:#D4AF55;font-family:Georgia,'Times New Roman',serif;font-size:15px;font-weight:600;letter-spacing:1.2px;line-height:1.25;">Mariane Quintiliano</p>
              <p style="margin:6px 0 0 0;color:#D4AF55;color:#A8A29E;font-size:11px;font-weight:700;letter-spacing:2.2px;line-height:1.3;text-transform:uppercase;">${categoryLabel}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 18px;text-align:left;">
              <h1 style="margin:0 0 14px 0;color:#F7F7F5;font-family:Georgia,'Times New Roman',serif;font-size:19px;font-weight:600;line-height:1.3;text-align:center;">${headline}</h1>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#F7F7F5;">${greetingName}</p>
              ${paragraphs}
              ${codeBlockHtml}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 16px 0;">
                <tr>
                  <td align="center">
                    <a href="${resolvedAction}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#D4AF55;color:#1C1C1C;font-size:14px;font-weight:700;letter-spacing:0.3px;text-decoration:none;padding:11px 22px;border-radius:10px;margin:4px;">${ctaLabel}</a>
                    ${
                      secondaryAction
                        ? `<a href="${secondaryAction}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#1C1C1C;color:#F7F7F5;font-size:13px;font-weight:600;letter-spacing:0.2px;text-decoration:none;padding:11px 20px;border-radius:10px;border:1px solid #D4AF55;margin:4px;">${secondaryCtaLabel}</a>`
                        : ''
                    }
                  </td>
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;background-color:#1C1C1C;border-left:3px solid #D4AF55;border-radius:6px;">
                <tr>
                  <td style="padding:12px 14px;font-size:12px;line-height:1.5;color:#D4D4D0;">
                    Comunicação automática enviada pelo canal oficial <strong style="color:#F7F7F5;">Gmail e Push PWA</strong> do estúdio.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#1C1C1C;padding:16px 20px;border-top:1px solid #3A3A38;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8F8F8B;">${footerSignature}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
