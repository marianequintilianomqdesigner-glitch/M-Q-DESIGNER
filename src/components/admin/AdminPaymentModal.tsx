import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Banknote,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  MessageCircle,
  QrCode,
  ReceiptText,
  X,
} from 'lucide-react';
import { createAdminPayment } from '../../services/financeService';
import type { PaymentMethod, PaymentType } from '../../types/database';
import { formatPriceBRL } from '../../utils/catalog';
import {
  buildDigitalPaymentReceiptText,
  computePaymentAmounts,
  PAYMENT_METHOD_LABELS,
  PAYMENT_TYPE_LABELS,
  type PaymentRecord,
} from '../../utils/crmFinance';
import { formatDateBR, formatTimeShort } from '../../utils/scheduling';
import { buildWhatsappUrl } from '../../utils/whatsapp';

export interface PaymentModalTarget {
  readonly appointmentId?: string | null;
  readonly clientId?: string | null;
  readonly clientName: string;
  readonly clientPhone?: string;
  readonly serviceName: string;
  readonly scheduledDate?: string;
  readonly startTime?: string;
  readonly bookingCode?: string | null;
  readonly totalPrice: number;
  readonly alreadyPaid?: number;
}

interface AdminPaymentModalProps {
  readonly open: boolean;
  readonly target: PaymentModalTarget | null;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onRecorded?: (payment: PaymentRecord) => void;
}

const METHOD_OPTIONS: readonly {
  readonly id: PaymentMethod;
  readonly label: string;
  readonly Icon: typeof QrCode;
}[] = [
  { id: 'pix', label: 'Pix', Icon: QrCode },
  { id: 'cash', label: 'Dinheiro', Icon: Banknote },
  { id: 'card', label: 'Cartão', Icon: CreditCard },
];

const TYPE_OPTIONS: readonly {
  readonly id: PaymentType;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: 'full', label: 'Total', hint: 'Quitação integral' },
  { id: 'deposit', label: 'Sinal de Reserva', hint: 'Entrada + saldo no local' },
  { id: 'partial', label: 'Restante no Local', hint: 'Pagamento parcial' },
];

function parseMoneyInput(raw: string): number {
  const cleaned = raw.replace(/[^\d.,]/g, '').replace(',', '.');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function AdminPaymentModal({
  open,
  target,
  sessionToken = null,
  onClose,
  onRecorded,
}: AdminPaymentModalProps) {
  const [method, setMethod] = useState<PaymentMethod>('pix');
  const [paymentType, setPaymentType] = useState<PaymentType>('full');
  const [totalInput, setTotalInput] = useState<string>('');
  const [paidInput, setPaidInput] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recordedPayment, setRecordedPayment] = useState<PaymentRecord | null>(
    null,
  );
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    if (!open || !target) return;
    const remainingBase = Math.max(
      0,
      Number((target.totalPrice - (target.alreadyPaid ?? 0)).toFixed(2)),
    );
    const effectiveTotal = remainingBase > 0 ? remainingBase : target.totalPrice;
    setMethod('pix');
    setPaymentType('full');
    setTotalInput(effectiveTotal > 0 ? effectiveTotal.toFixed(2) : '');
    setPaidInput(effectiveTotal > 0 ? effectiveTotal.toFixed(2) : '');
    setNotes('');
    setErrorMsg(null);
    setRecordedPayment(null);
    setCopied(false);
  }, [open, target]);

  const totalNumeric = useMemo(() => parseMoneyInput(totalInput), [totalInput]);
  const paidNumeric = useMemo(() => parseMoneyInput(paidInput), [paidInput]);

  const calculation = useMemo(
    () =>
      computePaymentAmounts({
        totalPrice: totalNumeric,
        paymentType,
        amountPaidInput: paymentType === 'full' ? totalNumeric : paidNumeric,
      }),
    [totalNumeric, paymentType, paidNumeric],
  );

  const receiptText = useMemo(() => {
    if (!recordedPayment || !target) return '';
    return buildDigitalPaymentReceiptText({
      receiptId: recordedPayment.id,
      clientName: target.clientName,
      serviceName: target.serviceName,
      scheduledDate: target.scheduledDate,
      startTime: target.startTime,
      bookingCode: target.bookingCode,
      method: recordedPayment.method,
      paymentType: recordedPayment.paymentType,
      amountPaid: recordedPayment.amountPaid,
      amountPending: recordedPayment.amountPending,
      paidAt: recordedPayment.paidAt,
      notes: recordedPayment.notes,
    });
  }, [recordedPayment, target]);

  const whatsappUrl = useMemo(() => {
    if (!receiptText || !target?.clientPhone) return null;
    return buildWhatsappUrl(target.clientPhone, receiptText);
  }, [receiptText, target?.clientPhone]);

  if (!open || !target) return null;

  const handleSelectType = (nextType: PaymentType) => {
    setPaymentType(nextType);
    setErrorMsg(null);
    if (nextType === 'full') {
      setPaidInput(totalNumeric > 0 ? totalNumeric.toFixed(2) : '');
    } else if (nextType === 'deposit' && totalNumeric > 0) {
      const suggestedDeposit = Math.max(10, Math.round(totalNumeric * 0.3));
      setPaidInput(suggestedDeposit.toFixed(2));
    } else if (nextType === 'partial' && totalNumeric > 0) {
      const suggestedHalf = Number((totalNumeric / 2).toFixed(2));
      setPaidInput(suggestedHalf.toFixed(2));
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);

    if (!calculation.ok) {
      setErrorMsg(calculation.error ?? 'Verifique os valores informados.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createAdminPayment(
        {
          appointmentId: target.appointmentId ?? null,
          clientId: target.clientId ?? null,
          clientName: target.clientName,
          serviceName: target.serviceName,
          bookingCode: target.bookingCode ?? null,
          method,
          paymentType,
          totalPrice: totalNumeric,
          amountPaid: calculation.amountPaid,
          notes,
        },
        sessionToken,
      );
      setRecordedPayment(created);
      onRecorded?.(created);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível registrar o pagamento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyReceipt = async () => {
    if (!receiptText) return;
    try {
      await navigator.clipboard.writeText(receiptText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      data-testid="admin-payment-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
        {/* Cabeçalho fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
              <ReceiptText size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="payment-modal-title"
                className="truncate text-sm font-semibold text-mq-white"
              >
                {recordedPayment
                  ? 'Recibo Digital Emitido'
                  : 'Lançar Pagamento de Agendamento'}
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {target.clientName} · {target.serviceName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar modal de pagamento"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo */}
        {recordedPayment ? (
          <div
            data-testid="digital-receipt-view"
            className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
          >
            <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
              <CheckCircle2
                size={16}
                className="shrink-0 text-emerald-400"
                aria-hidden="true"
              />
              <span>
                Pagamento registrado via{' '}
                <strong>{PAYMENT_METHOD_LABELS[recordedPayment.method]}</strong> (
                {PAYMENT_TYPE_LABELS[recordedPayment.paymentType]}).
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-mq-border bg-mq-black p-3">
                <p className="text-[11px] text-mq-muted">Valor pago</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-gold tabular-nums">
                  {formatPriceBRL(recordedPayment.amountPaid)}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black p-3">
                <p className="text-[11px] text-mq-muted">Saldo pendente</p>
                <p
                  data-testid="receipt-pending-amount"
                  className={`mt-0.5 font-mono text-base font-semibold tabular-nums ${
                    recordedPayment.amountPending > 0
                      ? 'text-amber-300'
                      : 'text-emerald-400'
                  }`}
                >
                  {formatPriceBRL(recordedPayment.amountPending)}
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-mq-border bg-mq-black p-3">
              <p className="mb-1.5 text-[11px] font-medium text-mq-gold">
                Prévia do Recibo Digital
              </p>
              <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-mq-white/90">
                {receiptText}
              </pre>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                data-testid="copy-receipt-btn"
                onClick={() => {
                  void handleCopyReceipt();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
              >
                {copied ? (
                  <>
                    <Check size={15} aria-hidden="true" />
                    <span>Recibo copiado</span>
                  </>
                ) : (
                  <>
                    <Copy size={15} aria-hidden="true" />
                    <span>Copiar recibo</span>
                  </>
                )}
              </button>

              {whatsappUrl ? (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="send-receipt-whatsapp-btn"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  <MessageCircle size={15} aria-hidden="true" />
                  <span>Enviar no WhatsApp</span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                >
                  Concluir
                </button>
              )}
            </div>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              void handleSubmit(event);
            }}
            className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
          >
            {target.scheduledDate && (
              <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3.5 py-2 text-xs">
                <span className="text-mq-muted">
                  {formatDateBR(target.scheduledDate)}
                  {target.startTime ? ` · ${formatTimeShort(target.startTime)}` : ''}
                </span>
                <span className="font-mono font-semibold text-mq-gold tabular-nums">
                  Previsto: {formatPriceBRL(target.totalPrice)}
                </span>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
              >
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Forma de pagamento */}
            <div>
              <span className="block text-[11px] font-medium text-mq-muted">
                Forma de pagamento
              </span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {METHOD_OPTIONS.map(({ id, label, Icon }) => {
                  const selected = method === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`payment-method-${id}`}
                      onClick={() => setMethod(id)}
                      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors ${
                        selected
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
                      }`}
                    >
                      <Icon size={15} aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Modalidade */}
            <div>
              <span className="block text-[11px] font-medium text-mq-muted">
                Modalidade
              </span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {TYPE_OPTIONS.map((opt) => {
                  const selected = paymentType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`payment-type-${opt.id}`}
                      onClick={() => handleSelectType(opt.id)}
                      className={`flex min-h-[48px] flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center transition-colors ${
                        selected
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
                      }`}
                    >
                      <span className="text-xs font-semibold leading-tight">
                        {opt.label}
                      </span>
                      <span className="mt-0.5 text-[10px] text-mq-muted leading-tight">
                        {opt.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Valores com cálculo automático do saldo restante */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="pay-total-value"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Valor do serviço (R$)
                </label>
                <input
                  id="pay-total-value"
                  type="number"
                  step="0.01"
                  min="0"
                  value={totalInput}
                  onChange={(e) => {
                    setTotalInput(e.target.value);
                    if (paymentType === 'full') {
                      setPaidInput(e.target.value);
                    }
                  }}
                  className="mt-1 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="pay-paid-value"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Valor recebido agora (R$)
                </label>
                <input
                  id="pay-paid-value"
                  data-testid="payment-amount-paid-input"
                  type="number"
                  step="0.01"
                  min="0"
                  disabled={paymentType === 'full'}
                  value={paymentType === 'full' ? totalInput : paidInput}
                  onChange={(e) => setPaidInput(e.target.value)}
                  className="mt-1 h-11 w-full rounded-lg border border-mq-gold/55 bg-mq-black px-3 font-mono text-sm font-semibold text-mq-gold tabular-nums focus:border-mq-gold focus:outline-none disabled:opacity-75"
                />
              </div>
            </div>

            {/* Resumo ao vivo do saldo restante */}
            <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5">
              <div>
                <p className="text-[11px] text-mq-muted">
                  Saldo restante pendente
                </p>
                <p className="text-[10px] text-mq-muted/80">
                  Calculado automaticamente
                </p>
              </div>
              <span
                data-testid="payment-pending-preview"
                className={`font-mono text-base font-semibold tabular-nums ${
                  calculation.amountPending > 0
                    ? 'text-amber-300'
                    : 'text-emerald-400'
                }`}
              >
                {formatPriceBRL(calculation.amountPending)}
              </span>
            </div>

            <div>
              <label
                htmlFor="pay-notes"
                className="block text-[11px] font-medium text-mq-muted"
              >
                Observação (opcional)
              </label>
              <input
                id="pay-notes"
                type="text"
                maxLength={200}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ex.: Comprovante Pix conferido, sinal de 30%..."
                className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted transition-colors hover:text-mq-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                data-testid="confirm-payment-btn"
                disabled={submitting || !calculation.ok}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <ReceiptText size={15} aria-hidden="true" />
                <span>
                  {submitting ? 'Registrando...' : 'Confirmar e gerar recibo'}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
