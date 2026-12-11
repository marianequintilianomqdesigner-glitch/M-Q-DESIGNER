import { formatPriceBRL } from './catalog.ts';
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_TYPE_LABELS,
} from './crmFinance.ts';
import { formatDateBR, formatTimeShort } from './scheduling.ts';
import type { PaymentMethod, PaymentStatus, PaymentType } from '../types/database.ts';

export type PaymentReceiptStatusLabel = 'PAGO' | 'SINAL RECEBIDO' | 'ESTORNADO';

export interface PaymentReceiptData {
  readonly receiptId: string;
  readonly receiptNumber: number;
  readonly receiptCode: string;
  readonly paymentId: string;
  readonly appointmentId: string | null;
  readonly clientId: string | null;
  readonly preClientId: string | null;
  readonly issuedAt: string;
  readonly studioName: string;
  readonly studioWhatsapp: string;
  readonly clientName: string;
  readonly clientCpfMasked: string;
  readonly clientPhone: string;
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly appointmentDate: string;
  readonly appointmentTime: string;
  readonly bookingCode: string;
  readonly paymentMethod: PaymentMethod;
  readonly paymentType: PaymentType;
  readonly paymentStatus: PaymentStatus;
  readonly amountPaid: number;
  readonly amountPending: number;
  readonly totalServiceValue: number;
  readonly notes: string;
  readonly paidAt: string;
}

export interface ReceiptFallbackInput {
  readonly paymentId: string;
  readonly appointmentId?: string | null;
  readonly clientId?: string | null;
  readonly preClientId?: string | null;
  readonly studioName?: string;
  readonly studioWhatsapp?: string;
  readonly clientName?: string;
  readonly clientCpf?: string | null;
  readonly clientPhone?: string | null;
  readonly contactChannel?: 'whatsapp' | 'instagram' | null;
  readonly serviceName?: string;
  readonly serviceCategory?: string | null;
  readonly appointmentDate?: string | null;
  readonly appointmentTime?: string | null;
  readonly bookingCode?: string | null;
  readonly paymentMethod?: PaymentMethod | null;
  readonly paymentType?: PaymentType;
  readonly paymentStatus?: PaymentStatus;
  readonly amountPaid?: number;
  readonly amountPending?: number;
  readonly totalServiceValue?: number;
  readonly notes?: string | null;
  readonly paidAt?: string | null;
}

export function resolveReceiptStatusBadge(
  paymentStatus: PaymentStatus | string,
  paymentType: PaymentType | string,
  amountPending: number,
): {
  readonly label: PaymentReceiptStatusLabel;
  readonly tone: 'paid' | 'deposit' | 'refunded';
} {
  if (paymentStatus === 'refunded') {
    return { label: 'ESTORNADO', tone: 'refunded' };
  }
  if (paymentType === 'deposit' || (paymentType === 'partial' && amountPending > 0.009)) {
    return { label: 'SINAL RECEBIDO', tone: 'deposit' };
  }
  return { label: 'PAGO', tone: 'paid' };
}

export function maskCpfForReceipt(rawCpf?: string | null): string {
  const trimmed = (rawCpf ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('*')) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 11) {
    return `***.***.***-${digits.slice(-2)}`;
  }
  return '';
}

export function formatReceiptDateTimeBR(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    if (/^\d{4}-\d{2}-\d{2}/.test(iso)) {
      return formatDateBR(iso.slice(0, 10));
    }
    return iso;
  }
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const year = parsed.getFullYear();
  const hours = String(parsed.getHours()).padStart(2, '0');
  const minutes = String(parsed.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} às ${hours}:${minutes}`;
}

export function buildReceiptFilename(receiptCode: string): string {
  const safeCode = receiptCode
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return `Recibo_${safeCode || 'MQ'}.png`;
}

export function buildReceiptShareCaption(data: PaymentReceiptData): string {
  const status = resolveReceiptStatusBadge(
    data.paymentStatus,
    data.paymentType,
    data.amountPending,
  );
  const firstName = data.clientName.trim().split(/\s+/)[0] || 'Cliente';
  const lines = [
    `Olá, ${firstName}! Segue o seu Recibo Oficial de Pagamento do estúdio ${data.studioName}.`,
    `Código: ${data.receiptCode} · Status: ${status.label}`,
    `Serviço: ${data.serviceName}`,
    `Valor pago: ${formatPriceBRL(data.amountPaid)} (${PAYMENT_METHOD_LABELS[data.paymentMethod]})`,
  ];
  if (data.amountPending > 0.009) {
    lines.push(`Saldo pendente: ${formatPriceBRL(data.amountPending)}`);
  }
  lines.push('Obrigado pela preferência!');
  return lines.join('\n');
}

function asPaymentMethod(value: unknown, fallback: PaymentMethod): PaymentMethod {
  if (value === 'pix' || value === 'cash' || value === 'card') return value;
  return fallback;
}

function asPaymentType(value: unknown, fallback: PaymentType): PaymentType {
  if (
    value === 'full' ||
    value === 'deposit' ||
    value === 'partial' ||
    value === 'deferred'
  ) {
    return value;
  }
  return fallback;
}

function asPaymentStatus(value: unknown, fallback: PaymentStatus): PaymentStatus {
  if (value === 'paid' || value === 'pending' || value === 'refunded') {
    return value;
  }
  if (value === 'partial') {
    return 'paid';
  }
  return fallback;
}

export function normalizeIssueReceiptPayload(
  raw: Record<string, unknown>,
  fallback: ReceiptFallbackInput,
): PaymentReceiptData {
  const snapshot =
    raw.snapshot && typeof raw.snapshot === 'object' && !Array.isArray(raw.snapshot)
      ? (raw.snapshot as Record<string, unknown>)
      : {};

  const nowIso = new Date().toISOString();
  const amountPaid = Number(snapshot.amount_paid ?? fallback.amountPaid ?? 0) || 0;
  const amountPending =
    Number(snapshot.amount_pending ?? fallback.amountPending ?? 0) || 0;
  const totalServiceValue =
    Number(
      snapshot.total_service_value ??
        fallback.totalServiceValue ??
        amountPaid + amountPending,
    ) || amountPaid + amountPending;

  const receiptNumber = Number(raw.receipt_number ?? 1) || 1;
  const year = new Date().getFullYear();
  const fallbackCode = `MQ-${year}-${String(receiptNumber).padStart(6, '0')}`;
  const receiptCode =
    typeof raw.receipt_code === 'string' && raw.receipt_code.trim().length > 0
      ? raw.receipt_code.trim()
      : fallbackCode;

  const rawDate =
    typeof snapshot.appointment_date === 'string' && snapshot.appointment_date.trim()
      ? snapshot.appointment_date.trim().slice(0, 10)
      : (fallback.appointmentDate ?? '').slice(0, 10);
  const rawTime =
    typeof snapshot.appointment_time === 'string' && snapshot.appointment_time.trim()
      ? formatTimeShort(snapshot.appointment_time.trim())
      : fallback.appointmentTime
        ? formatTimeShort(fallback.appointmentTime)
        : '';

  const rawPhone =
    typeof snapshot.client_phone === 'string'
      ? snapshot.client_phone.trim()
      : (fallback.clientPhone ?? '').trim();

  const channel: 'whatsapp' | 'instagram' =
    snapshot.contact_channel === 'instagram' || fallback.contactChannel === 'instagram'
      ? 'instagram'
      : 'whatsapp';

  const paymentMethod = asPaymentMethod(
    snapshot.payment_method,
    fallback.paymentMethod ?? 'pix',
  );
  const paymentType = asPaymentType(
    snapshot.payment_type,
    fallback.paymentType ?? 'full',
  );
  const paymentStatus = asPaymentStatus(
    snapshot.payment_status,
    fallback.paymentStatus ?? 'paid',
  );

  return {
    receiptId:
      typeof raw.receipt_id === 'string' && raw.receipt_id.trim()
        ? raw.receipt_id.trim()
        : `rcpt-${fallback.paymentId}`,
    receiptNumber,
    receiptCode,
    paymentId:
      typeof raw.payment_id === 'string' && raw.payment_id.trim()
        ? raw.payment_id.trim()
        : fallback.paymentId,
    appointmentId:
      typeof raw.appointment_id === 'string' && raw.appointment_id.trim()
        ? raw.appointment_id.trim()
        : (fallback.appointmentId ?? null),
    clientId:
      typeof raw.client_id === 'string' && raw.client_id.trim()
        ? raw.client_id.trim()
        : (fallback.clientId ?? null),
    preClientId:
      typeof raw.pre_client_id === 'string' && raw.pre_client_id.trim()
        ? raw.pre_client_id.trim()
        : (fallback.preClientId ?? null),
    issuedAt:
      typeof raw.issued_at === 'string' && raw.issued_at.trim()
        ? raw.issued_at.trim()
        : nowIso,
    studioName:
      typeof snapshot.studio_name === 'string' && snapshot.studio_name.trim()
        ? snapshot.studio_name.trim()
        : (fallback.studioName || 'Mariane Quintiliano — Nail Designer'),
    studioWhatsapp:
      typeof snapshot.studio_whatsapp === 'string' && snapshot.studio_whatsapp.trim()
        ? snapshot.studio_whatsapp.trim()
        : (fallback.studioWhatsapp?.trim() || '(69) 99362-6777'),
    clientName:
      typeof snapshot.client_name === 'string' && snapshot.client_name.trim()
        ? snapshot.client_name.trim()
        : (fallback.clientName || 'Cliente'),
    clientCpfMasked: maskCpfForReceipt(
      typeof snapshot.client_cpf_masked === 'string'
        ? snapshot.client_cpf_masked
        : fallback.clientCpf,
    ),
    clientPhone: rawPhone,
    contactChannel: channel,
    serviceName:
      typeof snapshot.service_name === 'string' && snapshot.service_name.trim()
        ? snapshot.service_name.trim()
        : (fallback.serviceName || 'Serviço do Estúdio'),
    serviceCategory:
      typeof snapshot.service_category === 'string' && snapshot.service_category.trim()
        ? snapshot.service_category.trim()
        : (fallback.serviceCategory ?? null),
    appointmentDate: rawDate,
    appointmentTime: rawTime,
    bookingCode:
      typeof snapshot.booking_code === 'string' && snapshot.booking_code.trim()
        ? snapshot.booking_code.trim()
        : (fallback.bookingCode ?? ''),
    paymentMethod,
    paymentType,
    paymentStatus,
    amountPaid: Math.round(amountPaid * 100) / 100,
    amountPending: Math.round(amountPending * 100) / 100,
    totalServiceValue: Math.round(totalServiceValue * 100) / 100,
    notes:
      typeof snapshot.notes === 'string'
        ? snapshot.notes.trim()
        : (fallback.notes ?? '').trim(),
    paidAt:
      typeof snapshot.paid_at === 'string' && snapshot.paid_at.trim()
        ? snapshot.paid_at.trim()
        : (fallback.paidAt ?? nowIso),
  };
}

export { PAYMENT_METHOD_LABELS, PAYMENT_TYPE_LABELS };
