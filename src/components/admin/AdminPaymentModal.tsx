import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Banknote,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  QrCode,
  ReceiptText,
  X,
} from 'lucide-react';
import { sendStudioDirectMessageToClient } from '../../services/clientMessagesService';
import { createAdminPayment } from '../../services/financeService';
import {
  buildDeferredPaymentThankYouMessage,
  dispatchDeferredThankYouInstagram,
  dispatchDeferredThankYouWhatsapp,
} from '../../services/messageDispatchService';
import { triggerGmailPushBotEvent } from '../../services/gmailPushBotService';
import type { PaymentMethod, PaymentType } from '../../types/database';
import { formatPriceBRL } from '../../utils/catalog';
import { classifyClientAccount } from '../../utils/clientAccountClassification';
import {
  computePaymentAmounts,
  type PaymentRecord,
} from '../../utils/crmFinance';
import { formatDateBR, formatTimeShort, getLocalIsoDate } from '../../utils/scheduling';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../../utils/numericInput';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';

export interface PaymentModalTarget {
  readonly appointmentId?: string | null;
  readonly clientId?: string | null;
  readonly preClientId?: string | null;
  readonly clientName: string;
  readonly clientPhone?: string;
  readonly contactChannel?: 'whatsapp' | 'instagram' | null;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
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
  { id: 'deposit', label: 'Sinal', hint: 'Entrada + saldo' },
  { id: 'partial', label: 'Parcial', hint: 'Restante depois' },
  { id: 'deferred', label: 'Outra Data', hint: 'Receber depois' },
];

function parseMoneyInput(raw: string): number {
  return parseLocalizedNumber(raw, 0);
}

export function AdminPaymentModal({
  open,
  target,
  sessionToken = null,
  onClose,
  onRecorded,
}: AdminPaymentModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [method, setMethod] = useState<PaymentMethod>('pix');
  const [paymentType, setPaymentType] = useState<PaymentType>('full');
  const [totalInput, setTotalInput] = useState<string>('');
  const [paidInput, setPaidInput] = useState<string>('');
  const [dueDate, setDueDate] = useState<string>(() => getLocalIsoDate());
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recordedPayment, setRecordedPayment] = useState<PaymentRecord | null>(
    null,
  );
  const [deferredWaUrl, setDeferredWaUrl] = useState<string | null>(null);
  const [deferredFeedback, setDeferredFeedback] = useState<string | null>(null);
  const [sendingDeferredPortal, setSendingDeferredPortal] =
    useState<boolean>(false);
  const [sentDeferredPortal, setSentDeferredPortal] = useState<boolean>(false);

  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);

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
    setDueDate(getLocalIsoDate());
    setNotes('');
    setErrorMsg(null);
    setRecordedPayment(null);
    setDeferredWaUrl(null);
    setDeferredFeedback(null);
    setSendingDeferredPortal(false);
    setSentDeferredPortal(false);
  }, [open, target]);

  const totalNumeric = useMemo(() => parseMoneyInput(totalInput), [totalInput]);
  const paidNumeric = useMemo(() => parseMoneyInput(paidInput), [paidInput]);

  const calculation = useMemo(
    () =>
      computePaymentAmounts({
        totalPrice: totalNumeric,
        paymentType,
        amountPaidInput:
          paymentType === 'full'
            ? totalNumeric
            : paymentType === 'deferred'
              ? 0
              : paidNumeric,
      }),
    [totalNumeric, paymentType, paidNumeric],
  );

  const receiptFallback = useMemo(() => {
    if (!recordedPayment || !target) return null;
    return {
      paymentId: recordedPayment.id,
      appointmentId: recordedPayment.appointmentId ?? target.appointmentId ?? null,
      clientId: recordedPayment.clientId ?? target.clientId ?? null,
      preClientId: recordedPayment.preClientId ?? target.preClientId ?? null,
      clientName: target.clientName,
      clientPhone: target.clientPhone ?? '',
      contactChannel: target.contactChannel ?? 'whatsapp',
      serviceName: target.serviceName,
      serviceCategory: target.serviceCategory ?? null,
      appointmentDate: target.scheduledDate ?? null,
      appointmentTime: target.startTime ?? null,
      bookingCode: target.bookingCode ?? null,
      paymentMethod: recordedPayment.method ?? 'pix',
      paymentType: recordedPayment.paymentType,
      paymentStatus: recordedPayment.status,
      amountPaid: recordedPayment.amountPaid,
      amountPending: recordedPayment.amountPending,
      totalServiceValue: totalNumeric || target.totalPrice,
      notes: recordedPayment.notes,
      paidAt: recordedPayment.paidAt ?? new Date().toISOString(),
    };
  }, [recordedPayment, target, totalNumeric]);

  if (!open || !target) return null;

  const handleSelectType = (nextType: PaymentType) => {
    setPaymentType(nextType);
    setErrorMsg(null);
    if (nextType === 'full') {
      setPaidInput(totalNumeric > 0 ? totalNumeric.toFixed(2) : '');
    } else if (nextType === 'deferred') {
      setPaidInput('0.00');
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

    if (paymentType === 'deferred' && !dueDate) {
      setErrorMsg('Informe a data combinada para o pagamento.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createAdminPayment(
        {
          appointmentId: target.appointmentId ?? null,
          clientId: target.clientId ?? null,
          preClientId: target.preClientId ?? null,
          clientName: target.clientName,
          serviceName: target.serviceName,
          bookingCode: target.bookingCode ?? null,
          method: paymentType === 'deferred' ? null : method,
          paymentType,
          totalPrice: totalNumeric,
          amountPaid: calculation.amountPaid,
          dueDate: calculation.amountPending > 0 ? dueDate || null : null,
          notes,
        },
        sessionToken,
      );
      setRecordedPayment(created);
      onRecorded?.(created);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mq:refresh-pendencies'));
      }

      const pushClientId = created.clientId ?? target.clientId ?? null;
      if (pushClientId && created.amountPaid > 0) {
        void triggerGmailPushBotEvent({
          botFlow: 'payment_receipt',
          targetScope: 'client_user',
          targetUserId: pushClientId,
          pushCategory: 'payments',
          title: 'Recibo de pagamento disponível',
          body: `Pagamento de ${formatPriceBRL(created.amountPaid)} registrado para ${target.serviceName}. Veja seu recibo no portal.`,
          actionUrl: '/mensagens',
          templatePayload: {
            clientName: target.clientName,
            serviceName: target.serviceName,
            amountFormatted: formatPriceBRL(created.amountPaid),
            paymentMethod: created.method ?? 'pix',
            bookingCode: target.bookingCode ?? null,
          },
          relatedEntityId: created.id,
          sessionToken,
        });
      }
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

  if (recordedPayment && recordedPayment.paymentType === 'deferred') {
    const deferredMessage = buildDeferredPaymentThankYouMessage({
      clientName: target.clientName,
      serviceName: target.serviceName,
      serviceCategory: target.serviceCategory ?? null,
      amountPending: recordedPayment.amountPending,
      dueDateIso: recordedPayment.dueDate ?? dueDate,
    });
    const effectiveDueDate = recordedPayment.dueDate ?? dueDate;
    const targetClassification = classifyClientAccount({
      clientId: recordedPayment.clientId ?? target.clientId ?? null,
      preClientId: recordedPayment.preClientId ?? target.preClientId ?? null,
      contactChannel: target.contactChannel ?? null,
      clientPhone: target.clientPhone ?? null,
    });

    const handleSendDeferredToPortal = async () => {
      const targetClientId = recordedPayment.clientId ?? target.clientId ?? null;
      if (!targetClientId) return;
      setSendingDeferredPortal(true);
      setDeferredFeedback(null);
      try {
        await sendStudioDirectMessageToClient(
          {
            clientId: targetClientId,
            clientName: target.clientName,
            kind: 'deferred_thank_you',
            title: `Agradecimento e Pagamento Combinado — ${target.serviceName}`,
            message: deferredMessage,
            serviceName: target.serviceName,
            serviceCategory: target.serviceCategory ?? null,
            scheduledDate: target.scheduledDate ?? null,
            startTime: target.startTime ?? null,
            bookingCode: target.bookingCode ?? null,
            appointmentId: recordedPayment.appointmentId ?? target.appointmentId ?? null,
            paymentId: null,
            receiptCode: null,
            amountPaid: 0,
            amountPending: recordedPayment.amountPending,
            totalServiceValue: totalNumeric || target.totalPrice,
            paymentMethod: null,
            paymentType: 'deferred',
            paymentStatus: 'pending',
            dueDate: effectiveDueDate || null,
            notes: recordedPayment.notes || null,
          },
          sessionToken,
        );
        void triggerGmailPushBotEvent({
          botFlow: 'payment_receipt',
          targetScope: 'client_user',
          targetUserId: targetClientId,
          pushCategory: 'payments',
          title: `Pagamento combinado · ${target.serviceName}`,
          body: `Valor combinado de ${formatPriceBRL(recordedPayment.amountPending)} para ${effectiveDueDate ? formatDateBR(effectiveDueDate) : 'data a definir'}.`,
          actionUrl: '/mensagens',
          templatePayload: {
            clientName: target.clientName,
            serviceName: target.serviceName,
            amountFormatted: formatPriceBRL(recordedPayment.amountPending),
            dueDate: effectiveDueDate ? formatDateBR(effectiveDueDate) : 'A definir',
            thankYouMessage: deferredMessage,
          },
          relatedEntityId: recordedPayment.id,
          sessionToken,
        });
        setSentDeferredPortal(true);
        setDeferredFeedback(
          'Agradecimento e detalhes enviados no Portal da Cliente via Gmail e Push!',
        );
      } catch (err) {
        setDeferredFeedback(
          err instanceof Error
            ? err.message
            : 'Não foi possível enviar para o portal da cliente.',
        );
      } finally {
        setSendingDeferredPortal(false);
      }
    };

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pagamento combinado em outra data"
        className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
          isDesktop ? 'lg:p-6' : ''
        }`}
      >
        <div className="safe-modal-panel flex w-full max-w-lg flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-amber-300">
                Aguardando Pagamento (Data:{' '}
                {effectiveDueDate ? formatDateBR(effectiveDueDate) : 'A definir'})
              </p>
              <h2 className="truncate text-sm font-semibold text-mq-white">
                Pagamento combinado para outra data
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>

          <div className="mq-scroll-isolated flex-1 space-y-3 p-4">
            <div className="rounded-xl border border-mq-border bg-mq-black p-3">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                Mensagem para a cliente (sem marcação de pago)
              </p>
              <p className="whitespace-pre-line text-xs leading-relaxed text-mq-white/95">
                {deferredMessage}
              </p>
            </div>

            {targetClassification.canSendInAppToClientPortal && (
              <button
                type="button"
                disabled={sendingDeferredPortal}
                data-testid="deferred-send-portal-btn"
                onClick={() => {
                  void handleSendDeferredToPortal();
                }}
                className={`flex h-10 w-full items-center justify-center gap-2 rounded-lg px-3 text-xs font-bold transition-opacity hover:opacity-90 disabled:opacity-50 ${
                  sentDeferredPortal
                    ? 'border border-emerald-400/60 bg-emerald-950/45 text-emerald-200'
                    : 'bg-mq-gold text-mq-black'
                }`}
              >
                {sendingDeferredPortal ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : sentDeferredPortal ? (
                  <CheckCircle2 size={15} aria-hidden="true" />
                ) : (
                  <Mail size={15} aria-hidden="true" />
                )}
                <span>
                  {sendingDeferredPortal
                    ? 'Enviando via Gmail + Push...'
                    : sentDeferredPortal
                      ? 'Enviado via Gmail + Push!'
                      : 'Enviar via Gmail + Push (Portal)'}
                </span>
              </button>
            )}

            {targetClassification.isPreRegistered && (
              <>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => {
                      void dispatchDeferredThankYouWhatsapp({
                        message: deferredMessage,
                        targetPhone: target.clientPhone,
                        autoOpen: true,
                      }).then((outcome) => {
                        if (outcome.fallbackUrl) setDeferredWaUrl(outcome.fallbackUrl);
                        setDeferredFeedback(outcome.feedback);
                      });
                    }}
                    className="flex h-10 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-mq-black hover:opacity-90"
                  >
                    <MessageCircle size={15} aria-hidden="true" />
                    <span>WhatsApp (Pré-Cadastro)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void dispatchDeferredThankYouInstagram({
                        message: deferredMessage,
                        target: 'inbox',
                        autoOpen: true,
                      }).then((outcome) => {
                        setDeferredFeedback(outcome.feedback);
                      });
                    }}
                    className="flex h-10 items-center justify-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-gold/15 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                  >
                    <Instagram size={15} aria-hidden="true" />
                    <span>Instagram (Pré-Cadastro)</span>
                  </button>
                </div>

                {deferredWaUrl && (
                  <a
                    href={deferredWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-950/35 px-3 text-xs font-semibold text-emerald-200 hover:bg-emerald-500 hover:text-mq-black"
                  >
                    <span>Abrir conversa no WhatsApp</span>
                    <ExternalLink size={13} aria-hidden="true" />
                  </a>
                )}
              </>
            )}

            {deferredFeedback && (
              <p className="rounded-lg border border-emerald-400/40 bg-emerald-950/30 px-3 py-2 text-[11px] text-emerald-200">
                {deferredFeedback}
              </p>
            )}

            <button
              type="button"
              onClick={onClose}
              className="flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
            >
              Concluir
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (recordedPayment && receiptFallback) {
    return (
      <PaymentReceiptModal
        open={true}
        paymentId={recordedPayment.id}
        fallback={receiptFallback}
        serviceCategory={target.serviceCategory ?? null}
        sessionToken={sessionToken}
        audience="admin"
        onClose={onClose}
      />
    );
  }

  return (
    <div
      data-testid="admin-payment-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'lg:p-6' : ''
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-3xl' : 'max-w-lg'
        }`}
      >
        {/* Cabeçalho fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-3.5">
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
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo */}
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="mq-scroll-isolated min-h-0 flex-1 p-5">
            {errorMsg && (
              <div
                role="alert"
                className="mb-3.5 flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
              >
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className={isDesktop ? 'grid grid-cols-12 gap-5' : 'space-y-3.5'}>
              {/* Coluna esquerda (desktop) / Bloco 1 (mobile): Resumo + Forma + Modalidade */}
              <div className={isDesktop ? 'col-span-6 space-y-3.5' : 'space-y-3.5'}>
                {target.scheduledDate && (
                  <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5 text-xs">
                    <span className="text-mq-muted">
                      {formatDateBR(target.scheduledDate)}
                      {target.startTime ? ` · ${formatTimeShort(target.startTime)}` : ''}
                    </span>
                    <span className="font-mono font-semibold text-mq-gold tabular-nums">
                      Previsto: {formatPriceBRL(target.totalPrice)}
                    </span>
                  </div>
                )}

                {/* Forma de pagamento */}
                {paymentType === 'deferred' ? (
                  <div className="rounded-lg border border-amber-400/35 bg-amber-950/20 px-3.5 py-2.5 text-xs text-amber-200">
                    <p className="flex items-center gap-1.5 font-semibold">
                      <CalendarClock size={14} aria-hidden="true" />
                      <span>Pagamento combinado para outra data</span>
                    </p>
                    <p className="mt-1 text-[11px] text-mq-muted">
                      Nenhum valor entra no caixa hoje e o meio de pagamento será definido no dia do acerto.
                    </p>
                  </div>
                ) : (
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
                )}

                {/* Modalidade */}
                <div>
                  <span className="block text-[11px] font-medium text-mq-muted">
                    Modalidade
                  </span>
                  <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {TYPE_OPTIONS.map((opt) => {
                      const selected = paymentType === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`payment-type-${opt.id}`}
                          onClick={() => handleSelectType(opt.id)}
                          className={`flex min-h-[52px] flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center transition-colors ${
                            selected
                              ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                              : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
                          }`}
                        >
                          <span className="text-xs font-semibold leading-tight">
                            {opt.label}
                          </span>
                          <span className="mt-0.5 text-[10px] leading-tight text-mq-muted">
                            {opt.hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Coluna direita (desktop) / Bloco 2 (mobile): Valores + Saldo + Data combinada + Observação */}
              <div className={isDesktop ? 'col-span-6 space-y-3.5' : 'space-y-3.5'}>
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
                      type="text"
                      inputMode="decimal"
                      placeholder="0,00"
                      value={totalInput}
                      onChange={(e) => {
                        const sanitized = sanitizeDecimalInput(e.target.value);
                        setTotalInput(sanitized);
                        if (paymentType === 'full') {
                          setPaidInput(sanitized);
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
                      type="text"
                      inputMode="decimal"
                      placeholder="0,00"
                      disabled={paymentType === 'full' || paymentType === 'deferred'}
                      value={
                        paymentType === 'full'
                          ? totalInput
                          : paymentType === 'deferred'
                            ? '0.00'
                            : paidInput
                      }
                      onChange={(e) => setPaidInput(sanitizeDecimalInput(e.target.value))}
                      className="mt-1 h-11 w-full rounded-lg border border-mq-gold/55 bg-mq-black px-3 font-mono text-sm font-semibold text-mq-gold tabular-nums focus:border-mq-gold focus:outline-none disabled:opacity-75"
                    />
                  </div>
                </div>

                {calculation.amountPending > 0 && (
                  <div>
                    <label
                      htmlFor="pay-due-date"
                      className="block text-[11px] font-medium text-amber-200"
                    >
                      {paymentType === 'deferred'
                        ? 'Data combinada para o pagamento'
                        : 'Data prevista para o restante'}
                    </label>
                    <input
                      id="pay-due-date"
                      data-testid="payment-due-date-input"
                      type="date"
                      required={paymentType === 'deferred'}
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="mt-1 h-10 w-full rounded-lg border border-amber-400/45 bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                )}

                {/* Resumo ao vivo do saldo restante */}
                <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3.5 py-3">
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
              </div>
            </div>
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-muted transition-colors hover:text-mq-white"
            >
              Cancelar
            </button>
            <button
              type="submit"
              data-testid="confirm-payment-btn"
              disabled={submitting || !calculation.ok}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <ReceiptText size={15} aria-hidden="true" />
              <span>
                {submitting
                  ? 'Registrando...'
                  : paymentType === 'deferred'
                    ? 'Salvar data combinada'
                    : 'Confirmar e gerar recibo'}
              </span>
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
