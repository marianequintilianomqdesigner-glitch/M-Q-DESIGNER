import { formatPriceBRL, SERVICE_PERIOD_LABELS, type ServicePeriod } from './catalog.ts';
import { derivePeriodFromTime, formatDateBR, formatTimeShort } from './scheduling.ts';

export const INSTAGRAM_DIRECT_URL = 'https://www.instagram.com/direct/inbox/';

export type WhatsappFlowType =
  | 'new_booking'
  | 'cancel_in_time'
  | 'reschedule'
  | 'missed_deadline_queue'
  | 'suspended_renewal_request'
  | 'admin_renewal_rescheduled'
  | 'admin_renewal_require_new'
  | 'admin_booking_pre_registered'
  | 'admin_booking_pre_registered_instagram'
  | 'admin_booking_registered';

export interface WhatsappMessageResult {
  readonly flow: WhatsappFlowType;
  readonly channel?: 'whatsapp' | 'instagram';
  readonly title: string;
  readonly subtitle: string;
  readonly buttonLabel: string;
  readonly message: string;
  readonly url: string | null;
  readonly phoneDigits: string;
  readonly mode?: 'wa_me_business' | 'cloud_api';
}

/**
 * Formata número brasileiro (com ou sem DDI 55) para exibição com máscara amigável.
 */
export function formatWhatsappBrazilianDisplay(rawPhone: string | null | undefined): string {
  if (!rawPhone) return '';
  let digits = rawPhone.replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length >= 12) {
    digits = digits.slice(2);
  }
  digits = digits.slice(0, 11);
  if (digits.length === 0) return '';
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/**
 * Normaliza telefone brasileiro/internacional para uso em links https://wa.me/{digits}.
 * - Remove espaços, parênteses, hífens e símbolos.
 * - Se vier com 10 ou 11 dígitos (DDD + número BR), prefixa DDI 55 automaticamente.
 * - Retorna string vazia se o telefone não tiver dígitos suficientes (>= 10).
 */
export function normalizeWhatsappPhone(rawPhone: string | null | undefined): string {
  if (!rawPhone) return '';
  const digits = rawPhone.replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length < 10 || digits.length > 15) {
    return '';
  }
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

/**
 * Monta URL oficial e segura do WhatsApp Business gratuito (`wa.me`) com
 * codificação integral de acentos, pontuação, emojis e quebras de linha.
 */
export function buildWhatsappUrl(
  studioPhone: string | null | undefined,
  message: string,
): string | null {
  const digits = normalizeWhatsappPhone(studioPhone);
  const trimmed = message.trim();
  if (!digits || !trimmed) {
    return null;
  }
  const encodedText = encodeURIComponent(trimmed);
  return `https://wa.me/${digits}?text=${encodedText}`;
}

function resolvePeriodLabel(
  period: ServicePeriod | undefined,
  startTime: string,
): string {
  const effective = period ?? derivePeriodFromTime(startTime);
  return SERVICE_PERIOD_LABELS[effective] ?? 'Atendimento';
}

function cleanClientName(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  return trimmed.length > 0 ? trimmed : 'Cliente';
}

function cleanBookingCode(code: string | null | undefined): string {
  const trimmed = (code ?? '').trim();
  return trimmed.length > 0 ? trimmed : 'Em processamento';
}

export interface NewBookingWhatsappParams {
  readonly clientName?: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly endTime?: string;
  readonly price: number;
  readonly bookingCode?: string;
  readonly notes?: string;
  readonly studioPhone?: string | null;
}

/**
 * Fluxo 1 — Novo Agendamento
 */
export function buildNewBookingWhatsapp(
  params: NewBookingWhatsappParams,
): WhatsappMessageResult {
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const startLabel = formatTimeShort(params.startTime);
  const timeRange = params.endTime
    ? `${startLabel} às ${formatTimeShort(params.endTime)}`
    : startLabel;

  const lines = [
    'Olá, Mariane Quintiliano! Acabei de confirmar um *novo agendamento* pelo aplicativo:',
    '',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Cliente:* ${cleanClientName(params.clientName)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Data:* ${formatDateBR(params.scheduledDate)}`,
    `• *Período:* ${periodLabel}`,
    `• *Horário:* ${timeRange}`,
    `• *Valor:* ${formatPriceBRL(params.price)}`,
  ];

  if (params.notes?.trim()) {
    lines.push(`• *Observações:* ${params.notes.trim()}`);
  }

  lines.push('', 'Aguardo a confirmação do atendimento. Obrigada!');

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.studioPhone);

  return {
    flow: 'new_booking',
    title: 'Agendamento confirmado',
    subtitle:
      'Seu horário já está reservado na agenda. Envie o comprovante pelo WhatsApp Business do estúdio para agilizar o atendimento.',
    buttonLabel: 'Enviar confirmação no WhatsApp',
    message,
    url: buildWhatsappUrl(params.studioPhone, message),
    phoneDigits,
  };
}

export interface CancelInTimeWhatsappParams {
  readonly clientName?: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly bookingCode?: string;
  readonly reason?: string;
  readonly studioPhone?: string | null;
}

/**
 * Fluxo 2 — Cancelamento no Prazo
 */
export function buildCancelInTimeWhatsapp(
  params: CancelInTimeWhatsappParams,
): WhatsappMessageResult {
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const lines = [
    'Olá, Mariane Quintiliano! Informo o *cancelamento dentro do prazo* da minha reserva pelo aplicativo:',
    '',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Cliente:* ${cleanClientName(params.clientName)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Data desmarcada:* ${formatDateBR(params.scheduledDate)}`,
    `• *Período:* ${periodLabel}`,
    `• *Horário:* ${formatTimeShort(params.startTime)}`,
  ];

  if (params.reason?.trim()) {
    lines.push(`• *Motivo:* ${params.reason.trim()}`);
  }

  lines.push('', 'O horário já foi liberado automaticamente na agenda.');

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.studioPhone);

  return {
    flow: 'cancel_in_time',
    title: 'Cancelamento registrado no prazo',
    subtitle:
      'Sua reserva foi cancelada dentro do prazo regulamentar e o horário voltou a ficar disponível. Avise o estúdio pelo WhatsApp.',
    buttonLabel: 'Avisar cancelamento no WhatsApp',
    message,
    url: buildWhatsappUrl(params.studioPhone, message),
    phoneDigits,
  };
}

export interface RescheduleWhatsappParams {
  readonly clientName?: string;
  readonly serviceName: string;
  readonly oldDate: string;
  readonly oldPeriod?: ServicePeriod;
  readonly oldStartTime: string;
  readonly oldBookingCode?: string;
  readonly newDate: string;
  readonly newPeriod?: ServicePeriod;
  readonly newStartTime: string;
  readonly newEndTime?: string;
  readonly newBookingCode?: string;
  readonly price: number;
  readonly studioPhone?: string | null;
}

/**
 * Fluxo 3 — Reagendamento no Prazo
 */
export function buildRescheduleWhatsapp(
  params: RescheduleWhatsappParams,
): WhatsappMessageResult {
  const oldPeriodLabel = resolvePeriodLabel(params.oldPeriod, params.oldStartTime);
  const newPeriodLabel = resolvePeriodLabel(params.newPeriod, params.newStartTime);
  const newTimeRange = params.newEndTime
    ? `${formatTimeShort(params.newStartTime)} às ${formatTimeShort(params.newEndTime)}`
    : formatTimeShort(params.newStartTime);

  const lines = [
    'Olá, Mariane Quintiliano! Realizei o *reagendamento no prazo* da minha reserva pelo aplicativo:',
    '',
    `• *Cliente:* ${cleanClientName(params.clientName)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Valor:* ${formatPriceBRL(params.price)}`,
    '',
    '*Horário anterior (liberado):*',
    `• Data: ${formatDateBR(params.oldDate)} · ${oldPeriodLabel} · ${formatTimeShort(params.oldStartTime)}`,
    `• Código anterior: ${cleanBookingCode(params.oldBookingCode)}`,
    '',
    '*Novo horário confirmado:*',
    `• Data: ${formatDateBR(params.newDate)} · ${newPeriodLabel} · ${newTimeRange}`,
    `• Novo código: ${cleanBookingCode(params.newBookingCode)}`,
    '',
    'Obrigada pela atenção!',
  ];

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.studioPhone);

  return {
    flow: 'reschedule',
    title: 'Reagendamento confirmado',
    subtitle:
      'Seu horário anterior foi substituído e a nova data já está reservada. Compartilhe o comprovante com o estúdio no WhatsApp.',
    buttonLabel: 'Enviar reagendamento no WhatsApp',
    message,
    url: buildWhatsappUrl(params.studioPhone, message),
    phoneDigits,
  };
}

export interface MissedDeadlineRebookWhatsappParams {
  readonly clientName?: string;
  readonly serviceName: string;
  readonly lostDate: string;
  readonly lostPeriod?: ServicePeriod;
  readonly lostStartTime: string;
  readonly lostBookingCode?: string;
  readonly newDate: string;
  readonly newPeriod?: ServicePeriod;
  readonly newStartTime: string;
  readonly newEndTime?: string;
  readonly newBookingCode?: string;
  readonly price: number;
  readonly studioPhone?: string | null;
}

/**
 * Fluxo 4 — Perda de Prazo e Nova Reserva na Fila
 */
export function buildMissedDeadlineRebookWhatsapp(
  params: MissedDeadlineRebookWhatsappParams,
): WhatsappMessageResult {
  const lostPeriodLabel = resolvePeriodLabel(params.lostPeriod, params.lostStartTime);
  const newPeriodLabel = resolvePeriodLabel(params.newPeriod, params.newStartTime);
  const newTimeRange = params.newEndTime
    ? `${formatTimeShort(params.newStartTime)} às ${formatTimeShort(params.newEndTime)}`
    : formatTimeShort(params.newStartTime);

  const lines = [
    'Olá, Mariane Quintiliano! Informo a *perda do prazo regulamentar* do meu horário anterior e a realização de uma *nova reserva pela fila* no aplicativo:',
    '',
    `• *Cliente:* ${cleanClientName(params.clientName)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Valor:* ${formatPriceBRL(params.price)}`,
    '',
    '*Horário anterior perdido (fora do prazo):*',
    `• Data: ${formatDateBR(params.lostDate)} · ${lostPeriodLabel} · ${formatTimeShort(params.lostStartTime)}`,
    `• Código anterior: ${cleanBookingCode(params.lostBookingCode)}`,
    '',
    '*Nova marcação confirmada pela fila:*',
    `• Data: ${formatDateBR(params.newDate)} · ${newPeriodLabel} · ${newTimeRange}`,
    `• Novo código: ${cleanBookingCode(params.newBookingCode)}`,
    '',
    'Ciente das regras de antecedência do estúdio. Obrigada!',
  ];

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.studioPhone);

  return {
    flow: 'missed_deadline_queue',
    title: 'Nova reserva pela fila confirmada',
    subtitle:
      'A perda do prazo do horário anterior foi registrada e sua nova marcação está garantida. Envie o aviso completo no WhatsApp do estúdio.',
    buttonLabel: 'Enviar aviso e nova reserva no WhatsApp',
    message,
    url: buildWhatsappUrl(params.studioPhone, message),
    phoneDigits,
  };
}

export interface SuspendedRenewalRequestWhatsappParams {
  readonly clientName?: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly bookingCode?: string;
  readonly justification?: string;
  readonly lateToleranceMinutes?: number;
  readonly studioPhone?: string | null;
}

/**
 * Fluxo 5 — Solicitação de Renovação de Agendamento Suspenso por Atraso (Cliente -> Estúdio)
 */
export function buildSuspendedRenewalRequestWhatsapp(
  params: SuspendedRenewalRequestWhatsappParams,
): WhatsappMessageResult {
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const tolerance = Math.max(0, Math.round(params.lateToleranceMinutes ?? 15));
  const lines = [
    'Olá, Mariane Quintiliano! Solicitei pelo aplicativo a *renovação do meu agendamento suspenso por atraso*:',
    '',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Cliente:* ${cleanClientName(params.clientName)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Horário original:* ${formatDateBR(params.scheduledDate)} · ${periodLabel} · ${formatTimeShort(params.startTime)}`,
    `• *Regra de tolerância:* ${tolerance} min`,
  ];

  if (params.justification?.trim()) {
    lines.push(`• *Justificativa:* ${params.justification.trim()}`);
  }

  lines.push('', 'Aguardo seu retorno sobre a possibilidade de encaixe ou novo horário. Obrigada!');

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.studioPhone);

  return {
    flow: 'suspended_renewal_request',
    title: 'Solicitação de renovação enviada',
    subtitle:
      'Seu pedido foi registrado no painel do estúdio. Se desejar agilizar a resposta, avise também pelo WhatsApp Business.',
    buttonLabel: 'Avisar solicitação no WhatsApp',
    message,
    url: buildWhatsappUrl(params.studioPhone, message),
    phoneDigits,
  };
}

export interface AdminRenewalRescheduledWhatsappParams {
  readonly clientName?: string;
  readonly clientPhone?: string | null;
  readonly serviceName: string;
  readonly newDate: string;
  readonly newPeriod?: ServicePeriod;
  readonly newStartTime: string;
  readonly newEndTime?: string;
  readonly bookingCode?: string;
  readonly lateToleranceMinutes?: number;
  readonly adminNote?: string;
}

/**
 * Fluxo 6 — Decisão do Admin: Reagendar com Atraso (Estúdio -> Cliente)
 */
export function buildAdminRenewalRescheduledWhatsapp(
  params: AdminRenewalRescheduledWhatsappParams,
): WhatsappMessageResult {
  const firstName = cleanClientName(params.clientName).split(/\s+/)[0] ?? 'Cliente';
  const periodLabel = resolvePeriodLabel(params.newPeriod, params.newStartTime);
  const timeRange = params.newEndTime
    ? `${formatTimeShort(params.newStartTime)} às ${formatTimeShort(params.newEndTime)}`
    : formatTimeShort(params.newStartTime);
  const tolerance = Math.max(0, Math.round(params.lateToleranceMinutes ?? 15));

  const lines = [
    `Olá, ${firstName}! Sua solicitação de renovação foi *aprovada* no estúdio Mariane Quintiliano — Nail Designer.`,
    '',
    '*Novo horário reservado (reagendamento com atraso):*',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Serviço:* ${params.serviceName}`,
    `• *Data:* ${formatDateBR(params.newDate)}`,
    `• *Período:* ${periodLabel}`,
    `• *Horário:* ${timeRange}`,
  ];

  if (params.adminNote?.trim()) {
    lines.push(`• *Observação do estúdio:* ${params.adminNote.trim()}`);
  }

  lines.push(
    '',
    `Lembrete importante: a tolerância máxima de atraso é de *${tolerance} minutos*. Após esse prazo o agendamento é suspenso automaticamente.`,
    'Te esperamos no estúdio!',
  );

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.clientPhone);

  return {
    flow: 'admin_renewal_rescheduled',
    title: 'Reagendamento com atraso confirmado',
    subtitle:
      'O novo horário já está garantido na agenda. Envie a confirmação diretamente no WhatsApp da cliente.',
    buttonLabel: 'Avisar novo horário no WhatsApp',
    message,
    url: buildWhatsappUrl(params.clientPhone, message),
    phoneDigits,
  };
}

export interface AdminRenewalRequireNewWhatsappParams {
  readonly clientName?: string;
  readonly clientPhone?: string | null;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly bookingCode?: string;
  readonly adminNote?: string;
  readonly portalUrl?: string;
}

/**
 * Fluxo 7 — Decisão do Admin: Pedir Novo Agendamento (Estúdio -> Cliente)
 */
export function buildAdminRenewalRequireNewWhatsapp(
  params: AdminRenewalRequireNewWhatsappParams,
): WhatsappMessageResult {
  const firstName = cleanClientName(params.clientName).split(/\s+/)[0] ?? 'Cliente';
  const lines = [
    `Olá, ${firstName}! Sobre sua solicitação de renovação do horário de *${params.serviceName}* (${formatDateBR(params.scheduledDate)} às ${formatTimeShort(params.startTime)} · Código ${cleanBookingCode(params.bookingCode)}):`,
    '',
    'No momento não conseguimos realizar o encaixe no mesmo turno, mas você já pode escolher uma *nova data e horário livre* diretamente pelo portal do cliente.',
  ];

  if (params.adminNote?.trim()) {
    lines.push('', `*Recado do estúdio:* ${params.adminNote.trim()}`);
  }

  if (params.portalUrl?.trim()) {
    lines.push('', `Acesse o portal para escolher seu novo horário: ${params.portalUrl.trim()}`);
  }

  lines.push('', 'Assim que você confirmar o novo horário, o agendamento suspenso será atualizado automaticamente no seu histórico.');

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.clientPhone);

  return {
    flow: 'admin_renewal_require_new',
    title: 'Orientação registrada para novo agendamento',
    subtitle:
      'O botão "Fazer Novo Agendamento" já foi liberado no portal da cliente. Envie o aviso pelo WhatsApp.',
    buttonLabel: 'Orientar cliente no WhatsApp',
    message,
    url: buildWhatsappUrl(params.clientPhone, message),
    phoneDigits,
  };
}

export interface AdminPreRegisteredBookingWhatsappParams {
  readonly firstName: string;
  readonly clientPhone: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly endTime?: string;
  readonly price: number;
  readonly bookingCode?: string;
  readonly lateToleranceMinutes: number;
  readonly registrationLink: string;
}

/**
 * Fluxo 8 — Agendamento feito pelo Admin para Cliente Pré-cadastrado (com link único + regra de atraso)
 */
export function buildAdminPreRegisteredBookingWhatsapp(
  params: AdminPreRegisteredBookingWhatsappParams,
): WhatsappMessageResult {
  const firstName = cleanClientName(params.firstName).split(/\s+/)[0] ?? 'Cliente';
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const timeRange = params.endTime
    ? `${formatTimeShort(params.startTime)} às ${formatTimeShort(params.endTime)}`
    : formatTimeShort(params.startTime);
  const tolerance = Math.max(0, Math.round(params.lateToleranceMinutes));

  const lines = [
    `Olá, ${firstName}! Seu atendimento no estúdio *Mariane Quintiliano — Nail Designer* foi agendado com sucesso:`,
    '',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Serviço(s):* ${params.serviceName}`,
    `• *Data:* ${formatDateBR(params.scheduledDate)}`,
    `• *Período:* ${periodLabel}`,
    `• *Horário:* ${timeRange}`,
    `• *Valor total:* ${formatPriceBRL(params.price)}`,
    '',
    `⏰ *Regra de tolerância de atraso:* temos tolerância máxima de *${tolerance} minutos*. Após esse prazo, o horário fica automaticamente suspenso no sistema.`,
    '',
    'Para acompanhar seu agendamento e liberar todos os recursos do aplicativo, conclua seu cadastro pelo seu *link único e pessoal*:',
    params.registrationLink,
    '',
    'Atenção: este link é individual e de uso único.',
  ];

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.clientPhone);

  return {
    flow: 'admin_booking_pre_registered',
    title: 'Agendamento e link único prontos',
    subtitle:
      'O horário foi reservado e o link pessoal de conclusão de cadastro foi gerado. Envie tudo em 1 toque pelo WhatsApp.',
    buttonLabel: 'Enviar confirmação e link no WhatsApp',
    message,
    url: buildWhatsappUrl(params.clientPhone, message),
    phoneDigits,
  };
}

export interface AdminRegisteredBookingWhatsappParams {
  readonly clientName: string;
  readonly clientPhone: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly endTime?: string;
  readonly price: number;
  readonly bookingCode?: string;
  readonly lateToleranceMinutes: number;
}

/**
 * Fluxo 9 — Agendamento feito pelo Admin para Cliente JÁ Cadastrado (com regra de atraso)
 */
export function buildAdminRegisteredBookingWhatsapp(
  params: AdminRegisteredBookingWhatsappParams,
): WhatsappMessageResult {
  const firstName = cleanClientName(params.clientName).split(/\s+/)[0] ?? 'Cliente';
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const timeRange = params.endTime
    ? `${formatTimeShort(params.startTime)} às ${formatTimeShort(params.endTime)}`
    : formatTimeShort(params.startTime);
  const tolerance = Math.max(0, Math.round(params.lateToleranceMinutes));

  const lines = [
    `Olá, ${firstName}! Confirmamos seu atendimento no estúdio *Mariane Quintiliano — Nail Designer*:`,
    '',
    `• *Código:* ${cleanBookingCode(params.bookingCode)}`,
    `• *Serviço(s):* ${params.serviceName}`,
    `• *Data:* ${formatDateBR(params.scheduledDate)}`,
    `• *Período:* ${periodLabel}`,
    `• *Horário:* ${timeRange}`,
    `• *Valor total:* ${formatPriceBRL(params.price)}`,
    '',
    `⏰ *Tolerância de atrasos:* o estúdio trabalha com tolerância máxima de *${tolerance} minutos*. Após esse limite, o agendamento entra automaticamente em suspensão por atraso.`,
    '',
    'Seu horário já está visível em *Minhas Reservas* no aplicativo. Até lá!',
  ];

  const message = lines.join('\n');
  const phoneDigits = normalizeWhatsappPhone(params.clientPhone);

  return {
    flow: 'admin_booking_registered',
    channel: 'whatsapp',
    title: 'Agendamento registrado na agenda',
    subtitle:
      'A reserva já aparece na conta da cliente. Envie a confirmação completa com a regra de atrasos pelo WhatsApp.',
    buttonLabel: 'Enviar confirmação no WhatsApp',
    message,
    url: buildWhatsappUrl(params.clientPhone, message),
    phoneDigits,
  };
}

export interface PreRegisteredInstagramMessageParams {
  readonly firstName: string;
  readonly serviceName: string;
  readonly scheduledDate: string;
  readonly period?: ServicePeriod;
  readonly startTime: string;
  readonly price: number;
  readonly bookingCode?: string;
  readonly lateToleranceMinutes: number;
  readonly registrationLink: string;
}

/**
 * Fluxo 10 — Mensagem pronta para Instagram Direct (Cliente Pré-cadastrado via Instagram).
 * Texto limpo sem asteriscos de markdown, otimizado para cópia automática e colagem no Direct.
 */
export function buildPreRegisteredInstagramMessage(
  params: PreRegisteredInstagramMessageParams,
): WhatsappMessageResult {
  const firstName = cleanClientName(params.firstName).split(/\s+/)[0] ?? 'Cliente';
  const periodLabel = resolvePeriodLabel(params.period, params.startTime);
  const startLabel = formatTimeShort(params.startTime);
  const tolerance = Math.max(0, Math.round(params.lateToleranceMinutes));
  const safePrice = Number.isFinite(params.price) ? Math.max(0, params.price) : 0;
  const formattedNumericPrice = safePrice.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const shortCode = cleanBookingCode(params.bookingCode).replace(/^#/, '');

  const lines = [
    `Olá, ${firstName}! ✨ Seu agendamento no estúdio Mariane Quintiliano — Nail Designer foi confirmado:`,
    '',
    `• Serviço: ${params.serviceName}`,
    `• Data: ${formatDateBR(params.scheduledDate)}`,
    `• Período / Horário: ${periodLabel} às ${startLabel}`,
    `• Valor previsto: R$ ${formattedNumericPrice}`,
    `• Código da reserva: #${shortCode}`,
    '',
    `⚠️ Regra de atraso tolerado: aguardamos até ${tolerance} minutos de tolerância. Após esse prazo, o sistema suspende o agendamento automaticamente.`,
    '',
    '🔗 Conclua seu cadastro no portal para acompanhar seu agendamento e acessar todas as funções do sistema:',
    params.registrationLink,
    '',
    '(Este link é pessoal, de uso único e fica indisponível automaticamente após a conclusão do cadastro.)',
  ];

  const message = lines.join('\n');

  return {
    flow: 'admin_booking_pre_registered_instagram',
    channel: 'instagram',
    title: 'Agendamento e mensagem para Instagram prontos',
    subtitle:
      'O horário foi reservado e o link pessoal de cadastro foi incluído na mensagem abaixo. Copie e cole diretamente no Direct da cliente.',
    buttonLabel: 'Copiar mensagem e abrir Direct do Instagram',
    message,
    url: INSTAGRAM_DIRECT_URL,
    phoneDigits: '',
  };
}
