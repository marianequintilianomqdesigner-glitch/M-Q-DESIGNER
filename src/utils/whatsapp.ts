import { formatPriceBRL, SERVICE_PERIOD_LABELS, type ServicePeriod } from './catalog';
import { derivePeriodFromTime, formatDateBR, formatTimeShort } from './scheduling';

export type WhatsappFlowType =
  | 'new_booking'
  | 'cancel_in_time'
  | 'reschedule'
  | 'missed_deadline_queue';

export interface WhatsappMessageResult {
  readonly flow: WhatsappFlowType;
  readonly title: string;
  readonly subtitle: string;
  readonly buttonLabel: string;
  readonly message: string;
  readonly url: string | null;
  readonly phoneDigits: string;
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
