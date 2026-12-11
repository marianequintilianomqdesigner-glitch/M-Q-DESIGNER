import { formatPriceBRL } from './catalog.ts';
import { formatDateBR, formatTimeShort } from './scheduling.ts';
import type { PaymentMethod, PaymentStatus, PaymentType } from '../types/database.ts';
import type { PaymentReceiptData } from './receiptFormatting.ts';

export type ClientAccountStatus = 'registered' | 'pre_registered' | 'unidentified';

export interface ClientAccountClassificationInput {
  readonly clientId?: string | null;
  readonly preRegisteredClientId?: string | null;
  readonly preClientId?: string | null;
  readonly isPreRegistered?: boolean | null;
  readonly contactChannel?: 'whatsapp' | 'instagram' | null;
  readonly clientPhone?: string | null;
}

export interface ClientAccountClassification {
  readonly status: ClientAccountStatus;
  readonly isRegistered: boolean;
  readonly isPreRegistered: boolean;
  readonly canSendInAppToClientPortal: boolean;
  readonly shouldAttachRegistrationLink: boolean;
  readonly preferredExternalChannel: 'whatsapp' | 'instagram';
  readonly statusLabel: string;
}

function hasNonEmptyId(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Classifica automaticamente se um atendimento, pagamento ou ficha pertence a:
 * - Cliente já cadastrada (`registered`): possui `clientId` definitivo -> pode receber
 *   mensagens e recibos direto no Portal da Cliente e NUNCA recebe link de pré-cadastro.
 * - Cliente em pré-cadastro (`pre_registered`): ainda não possui conta definitiva -> recebe
 *   link único de conclusão via WhatsApp ou Instagram e não possui portal ativo ainda.
 */
export function classifyClientAccount(
  input: ClientAccountClassificationInput,
): ClientAccountClassification {
  const hasRegisteredId = hasNonEmptyId(input.clientId);
  const hasPreId =
    hasNonEmptyId(input.preRegisteredClientId) ||
    hasNonEmptyId(input.preClientId);
  const hasPhone =
    typeof input.clientPhone === 'string' &&
    input.clientPhone.replace(/\D/g, '').length >= 10;

  const preferredExternalChannel: 'whatsapp' | 'instagram' =
    input.contactChannel === 'instagram'
      ? 'instagram'
      : input.contactChannel === 'whatsapp'
        ? 'whatsapp'
        : hasPhone
          ? 'whatsapp'
          : 'instagram';

  // Se já existe `clientId` definitivo (inclusive após migração de pré-cadastro),
  // o sistema reconhece imediatamente como Cliente Cadastrada.
  if (hasRegisteredId) {
    return {
      status: 'registered',
      isRegistered: true,
      isPreRegistered: false,
      canSendInAppToClientPortal: true,
      shouldAttachRegistrationLink: false,
      preferredExternalChannel,
      statusLabel: 'Cliente Cadastrada',
    };
  }

  if (hasPreId || input.isPreRegistered === true) {
    return {
      status: 'pre_registered',
      isRegistered: false,
      isPreRegistered: true,
      canSendInAppToClientPortal: false,
      shouldAttachRegistrationLink: true,
      preferredExternalChannel,
      statusLabel:
        preferredExternalChannel === 'instagram'
          ? 'Pré-cadastro · Instagram'
          : 'Pré-cadastro · WhatsApp',
    };
  }

  return {
    status: 'unidentified',
    isRegistered: false,
    isPreRegistered: false,
    canSendInAppToClientPortal: false,
    shouldAttachRegistrationLink: false,
    preferredExternalChannel,
    statusLabel: 'Sem vínculo de conta',
  };
}

/**
 * Garante que clientes já cadastradas NUNCA recebam link de pré-cadastro
 * em confirmações, reagendamentos ou cancelamentos.
 */
export function sanitizeOutboundRegistrationLink(
  classification: ClientAccountClassification,
  registrationLink: string | null | undefined,
): string | null {
  if (!classification.shouldAttachRegistrationLink) {
    return null;
  }
  const trimmed = (registrationLink ?? '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface StudioDirectPortalMessagePayload {
  readonly clientId: string;
  readonly clientName: string;
  readonly kind: 'receipt_thank_you' | 'deferred_thank_you' | 'booking_confirmation' | 'general_thank_you';
  readonly title: string;
  readonly message: string;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly scheduledDate?: string | null;
  readonly startTime?: string | null;
  readonly bookingCode?: string | null;
  readonly appointmentId?: string | null;
  readonly paymentId?: string | null;
  readonly receiptCode?: string | null;
  readonly amountPaid?: number;
  readonly amountPending?: number;
  readonly totalServiceValue?: number;
  readonly paymentMethod?: PaymentMethod | null;
  readonly paymentType?: PaymentType | null;
  readonly paymentStatus?: PaymentStatus | null;
  readonly dueDate?: string | null;
  readonly notes?: string | null;
  readonly paidAt?: string | null;
}

/**
 * Constrói o pacote completo de mensagem + informações do serviço + valores + horários + recibo
 * para entrega direta na área "Mensagens e Recibos" do Portal da Cliente.
 */
export function buildDirectPortalMessageFromReceipt(options: {
  readonly receipt: PaymentReceiptData;
  readonly thankYouMessage: string;
  readonly serviceCategory?: string | null;
}): StudioDirectPortalMessagePayload | null {
  const classification = classifyClientAccount({
    clientId: options.receipt.clientId,
    preClientId: options.receipt.preClientId,
    contactChannel: options.receipt.contactChannel,
    clientPhone: options.receipt.clientPhone,
  });

  if (!classification.canSendInAppToClientPortal || !options.receipt.clientId) {
    return null;
  }

  const paidStr = formatPriceBRL(options.receipt.amountPaid);
  const datePart = options.receipt.appointmentDate
    ? formatDateBR(options.receipt.appointmentDate)
    : '';
  const timePart = options.receipt.appointmentTime
    ? formatTimeShort(options.receipt.appointmentTime)
    : '';

  const title = options.receipt.amountPending > 0.009
    ? `Agradecimento e Recibo de Sinal — ${options.receipt.serviceName}`
    : `Agradecimento e Recibo Oficial — ${options.receipt.serviceName}`;

  const summaryBits = [
    options.receipt.serviceName,
    datePart && timePart ? `${datePart} às ${timePart}` : datePart,
    `Pago: ${paidStr}`,
    options.receipt.receiptCode ? `Recibo ${options.receipt.receiptCode}` : '',
  ].filter(Boolean);

  return {
    clientId: options.receipt.clientId,
    clientName: options.receipt.clientName,
    kind: 'receipt_thank_you',
    title,
    message: options.thankYouMessage.trim() || summaryBits.join(' · '),
    serviceName: options.receipt.serviceName,
    serviceCategory: options.serviceCategory ?? options.receipt.serviceCategory ?? null,
    scheduledDate: options.receipt.appointmentDate || null,
    startTime: options.receipt.appointmentTime || null,
    bookingCode: options.receipt.bookingCode || null,
    appointmentId: options.receipt.appointmentId ?? null,
    paymentId: options.receipt.paymentId,
    receiptCode: options.receipt.receiptCode,
    amountPaid: options.receipt.amountPaid,
    amountPending: options.receipt.amountPending,
    totalServiceValue: options.receipt.totalServiceValue,
    paymentMethod: options.receipt.paymentMethod,
    paymentType: options.receipt.paymentType,
    paymentStatus: options.receipt.paymentStatus,
    notes: options.receipt.notes || null,
    paidAt: options.receipt.paidAt || null,
  };
}
