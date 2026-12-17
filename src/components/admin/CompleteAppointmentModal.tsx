import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  Layers,
  Loader2,
  QrCode,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  completeAppointmentStrict,
  type CompleteAppointmentStrictResult,
} from '../../services/appointmentCompletionService';
import type { CompletionPaymentMethod } from '../../types/database';
import {
  checkEarlyAppointmentCompletion,
  COMPLETION_PAYMENT_METHOD_OPTIONS,
  validateStrictCompletionDraft,
} from '../../utils/appointmentCompletion';
import { formatPriceBRL } from '../../utils/catalog';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../../utils/numericInput';
import type { ReceiptFallbackInput } from '../../utils/receiptFormatting';
import {
  formatDateBR,
  formatTimeShort,
  getManausDateParts,
} from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import { PaymentReceiptModal } from '../common/PaymentReceiptModal';

export interface CompleteAppointmentTarget {
  readonly id: string;
  readonly clientId: string | null;
  readonly preRegisteredClientId?: string | null;
  readonly clientName: string;
  readonly clientPhone?: string | null;
  readonly clientContactChannel?: 'whatsapp' | 'instagram' | null;
  readonly serviceName: string;
  readonly serviceCategory?: string | null;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly price: number;
  readonly bookingCode?: string | null;
}

interface CompleteAppointmentModalProps {
  readonly open: boolean;
  readonly target: CompleteAppointmentTarget | null;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onCompleted?: (result: CompleteAppointmentStrictResult) => void;
}

function getMethodIcon(id: CompletionPaymentMethod) {
  switch (id) {
    case 'pix':
      return QrCode;
    case 'cash':
      return Banknote;
    case 'card':
      return CreditCard;
    case 'mixed':
      return Layers;
    case 'deferred':
      return CalendarClock;
  }
}

function getTomorrowStudioIso(): string {
  const parts = getManausDateParts(new Date());
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function CompleteAppointmentModal({
  open,
  target,
  sessionToken = null,
  onClose,
  onCompleted,
}: CompleteAppointmentModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';

  // Nenhuma forma de pagamento pré-selecionada silenciosamente
  const [paymentMethod, setPaymentMethod] =
    useState<CompletionPaymentMethod | null>(null);
  const [amountInput, setAmountInput] = useState<string>('');
  const [paymentDueDate, setPaymentDueDate] = useState<string>(() =>
    getTomorrowStudioIso(),
  );
  const [actualCompletionDate, setActualCompletionDate] = useState<string>('');
  const [confirmEarlyCompletion, setConfirmEarlyCompletion] =
    useState<boolean>(false);
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Recibo oficial pós-conclusão (quando pago)
  const [receiptState, setReceiptState] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
    readonly serviceCategory: string | null;
    readonly completionResult: CompleteAppointmentStrictResult;
  } | null>(null);

  const earlyCheck = useMemo(() => {
    if (!target) {
      return checkEarlyAppointmentCompletion({
        scheduledDate: '',
        startTime: '00:00',
      });
    }
    return checkEarlyAppointmentCompletion({
      scheduledDate: target.scheduledDate,
      startTime: target.startTime,
    });
  }, [target]);

  useEffect(() => {
    if (!open || !target) return;
    setPaymentMethod(null);
    setAmountInput(target.price > 0 ? target.price.toFixed(2) : '');
    setPaymentDueDate(getTomorrowStudioIso());
    setActualCompletionDate(earlyCheck.todayIso);
    setConfirmEarlyCompletion(false);
    setNotes('');
    setErrorMsg(null);
    setSubmitting(false);
    setReceiptState(null);
  }, [open, target, earlyCheck.todayIso]);

  const parsedAmount = useMemo(
    () => parseLocalizedNumber(amountInput, 0),
    [amountInput],
  );

  const validation = useMemo(
    () =>
      validateStrictCompletionDraft({
        paymentMethod,
        amountPaid: parsedAmount,
        paymentDueDate,
        isEarly: earlyCheck.isEarly,
        actualCompletionDate,
        confirmEarlyCompletion,
        todayIso: earlyCheck.todayIso,
      }),
    [
      paymentMethod,
      parsedAmount,
      paymentDueDate,
      earlyCheck.isEarly,
      earlyCheck.todayIso,
      actualCompletionDate,
      confirmEarlyCompletion,
    ],
  );

  if (!open || !target) return null;

  if (receiptState) {
    return (
      <PaymentReceiptModal
        open={true}
        paymentId={receiptState.paymentId}
        fallback={receiptState.fallback}
        serviceCategory={receiptState.serviceCategory}
        sessionToken={sessionToken}
        audience="admin"
        onClose={() => {
          const result = receiptState.completionResult;
          setReceiptState(null);
          onCompleted?.(result);
          onClose();
        }}
      />
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    if (!validation.valid || !paymentMethod) {
      setErrorMsg(
        validation.firstError ??
          'Preencha todos os campos obrigatórios antes de concluir.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await completeAppointmentStrict({
        appointmentId: target.id,
        paymentMethod,
        amountPaid: paymentMethod === 'deferred' ? 0 : parsedAmount,
        actualCompletionDate: earlyCheck.isEarly
          ? actualCompletionDate
          : earlyCheck.todayIso,
        confirmEarlyCompletion: earlyCheck.isEarly ? confirmEarlyCompletion : false,
        paymentDueDate: paymentMethod === 'deferred' ? paymentDueDate : null,
        notes: notes.trim() || null,
        sessionToken,
        previewMeta: {
          clientName: target.clientName,
          serviceName: target.serviceName,
          scheduledDate: target.scheduledDate,
          startTime: target.startTime,
          bookingCode: target.bookingCode ?? null,
          totalPrice: target.price,
        },
      });

      const earlySuffix = result.completedEarly
        ? ` (realizado em ${formatDateBR(result.actualCompletionDate)})`
        : '';

      if (paymentMethod === 'deferred') {
        toast.success(
          `Atendimento de ${target.clientName} concluído${earlySuffix}. Pagamento combinado para ${formatDateBR(paymentDueDate)}.`,
        );
        onCompleted?.(result);
        onClose();
        return;
      }

      toast.success(
        `Atendimento de ${target.clientName} concluído${earlySuffix} e pagamento registrado no Caixa.`,
      );

      if (result.paymentId && !result.paymentId.startsWith('preview-pay-')) {
        setReceiptState({
          paymentId: result.paymentId,
          serviceCategory: target.serviceCategory ?? null,
          completionResult: result,
          fallback: {
            paymentId: result.paymentId,
            appointmentId: target.id,
            clientId: target.clientId,
            preClientId: target.preRegisteredClientId ?? null,
            contactChannel: target.clientContactChannel ?? 'whatsapp',
            clientName: target.clientName,
            clientPhone: target.clientPhone ?? '',
            serviceName: target.serviceName,
            serviceCategory: target.serviceCategory ?? null,
            appointmentDate: result.completedEarly
              ? result.actualCompletionDate
              : target.scheduledDate,
            appointmentTime: target.startTime,
            bookingCode: target.bookingCode ?? null,
            paymentMethod:
              paymentMethod === 'pix' ||
              paymentMethod === 'cash' ||
              paymentMethod === 'card'
                ? paymentMethod
                : 'pix',
            paymentType: result.amountPending > 0 ? 'partial' : 'full',
            paymentStatus: result.amountPending > 0 ? 'pending' : 'paid',
            amountPaid: result.amountPaid,
            amountPending: result.amountPending,
            totalServiceValue: target.price,
            notes: [
              result.completedEarly
                ? `Concluído antecipadamente em ${formatDateBR(result.actualCompletionDate)}`
                : '',
              paymentMethod === 'mixed' ? 'Pagamento Misto' : '',
              notes.trim(),
            ]
              .filter(Boolean)
              .join(' · '),
            paidAt: new Date().toISOString(),
          },
        });
        return;
      }

      onCompleted?.(result);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o atendimento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="complete-appointment-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="complete-appointment-modal-title"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'lg:p-6' : ''
      }`}
    >
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-lg' : 'max-w-md'
        }`}
      >
        {/* Cabeçalho fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
              <CheckCircle2 size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="complete-appointment-modal-title"
                className="truncate font-display text-base font-semibold text-mq-white"
              >
                Concluir Atendimento
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {target.clientName} · {target.serviceName}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar modal de conclusão"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:text-mq-white disabled:opacity-50"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo com rolagem isolada */}
        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-4 sm:p-5">
          {/* Resumo do atendimento */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-black px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] text-mq-muted">Agendado para</p>
              <p className="font-mono text-xs font-semibold text-mq-white tabular-nums">
                {formatDateBR(target.scheduledDate)} às{' '}
                {formatTimeShort(target.startTime)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-mq-muted">Valor do serviço</p>
              <p className="font-mono text-sm font-bold text-mq-gold tabular-nums">
                {formatPriceBRL(target.price)}
              </p>
            </div>
          </div>

          {/* Alerta de Conclusão Antecipada (obrigatório quando no futuro) */}
          {earlyCheck.isEarly && (
            <div
              role="alert"
              data-testid="early-completion-alert"
              className="space-y-3 rounded-xl border border-amber-400/60 bg-amber-950/35 p-3.5"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  size={17}
                  className="mt-0.5 shrink-0 text-amber-300"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-amber-200">
                    Conclusão antes do período agendado
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-amber-100/90">
                    {earlyCheck.alertMessage}
                  </p>
                </div>
              </div>

              <div>
                <label
                  htmlFor="complete-actual-date"
                  className="flex items-center gap-1.5 text-xs font-semibold text-amber-100"
                >
                  <CalendarDays size={13} className="text-mq-gold" aria-hidden="true" />
                  <span>Data real da conclusão</span>
                </label>
                <input
                  id="complete-actual-date"
                  data-testid="complete-actual-date-input"
                  type="date"
                  required
                  max={earlyCheck.todayIso}
                  value={actualCompletionDate}
                  onChange={(event) => setActualCompletionDate(event.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-amber-400/50 bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                />
              </div>

              <label
                htmlFor="complete-early-confirm"
                className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-400/35 bg-mq-black/75 px-3 py-2.5"
              >
                <input
                  id="complete-early-confirm"
                  data-testid="complete-early-confirm-checkbox"
                  type="checkbox"
                  checked={confirmEarlyCompletion}
                  onChange={(event) =>
                    setConfirmEarlyCompletion(event.target.checked)
                  }
                  className="mt-0.5 h-4 w-4 shrink-0 accent-mq-gold"
                />
                <span className="text-[11px] leading-snug text-amber-100">
                  Confirmo que o atendimento foi realmente realizado nesta data e
                  desejo concluir antecipadamente.
                </span>
              </label>
            </div>
          )}

          {/* Seleção obrigatória da forma de pagamento (SEM padrão pré-selecionado) */}
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-mq-white">
              Forma de pagamento obrigatória
            </legend>
            <p className="text-[11px] text-mq-muted">
              Selecione como a cliente realizou ou combinará o pagamento deste atendimento.
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {COMPLETION_PAYMENT_METHOD_OPTIONS.map((opt) => {
                const Icon = getMethodIcon(opt.id);
                const selected = paymentMethod === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`complete-payment-method-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => {
                      setPaymentMethod(opt.id);
                      setErrorMsg(null);
                    }}
                    className={`flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-xl border px-2.5 py-2 text-center transition-colors ${
                      selected
                        ? opt.id === 'deferred'
                          ? 'border-amber-400 bg-amber-400/15 text-amber-200'
                          : 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                        : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
                    } ${opt.id === 'deferred' ? 'col-span-2 sm:col-span-2' : ''}`}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span className="text-xs font-semibold leading-tight">
                      {opt.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Valor recebido (para pagamentos imediatos) ou Data Combinada (para deferred) */}
          {paymentMethod && paymentMethod !== 'deferred' && (
            <div>
              <label
                htmlFor="complete-amount-paid"
                className="block text-xs font-semibold text-mq-white"
              >
                Valor recebido (R$)
              </label>
              <input
                id="complete-amount-paid"
                data-testid="complete-amount-paid-input"
                type="text"
                inputMode="decimal"
                required
                value={amountInput}
                onChange={(event) =>
                  setAmountInput(sanitizeDecimalInput(event.target.value))
                }
                placeholder="0,00"
                className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm font-semibold text-mq-gold tabular-nums focus:border-mq-gold focus:outline-none"
              />
              {parsedAmount > 0 && parsedAmount < target.price && (
                <p className="mt-1 text-[11px] text-amber-200">
                  Saldo restante de{' '}
                  <span className="font-mono font-semibold">
                    {formatPriceBRL(target.price - parsedAmount)}
                  </span>{' '}
                  será acompanhado no Caixa.
                </p>
              )}
            </div>
          )}

          {paymentMethod === 'deferred' && (
            <div className="space-y-1.5 rounded-xl border border-amber-400/45 bg-amber-950/25 p-3">
              <label
                htmlFor="complete-payment-due-date"
                className="flex items-center gap-1.5 text-xs font-semibold text-amber-200"
              >
                <CalendarClock size={14} aria-hidden="true" />
                <span>Data combinada para o pagamento</span>
              </label>
              <input
                id="complete-payment-due-date"
                data-testid="complete-payment-due-date-input"
                type="date"
                required
                value={paymentDueDate}
                onChange={(event) => setPaymentDueDate(event.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-amber-400/50 bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
              />
              <p className="text-[11px] text-amber-100/80">
                O atendimento será concluído sem marcar como pago até o recebimento
                em Caixa e Pendências.
              </p>
            </div>
          )}

          {/* Observações opcionais */}
          <div>
            <label
              htmlFor="complete-notes"
              className="block text-xs font-medium text-mq-white"
            >
              Observações (opcional)
            </label>
            <textarea
              id="complete-notes"
              rows={2}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={
                paymentMethod === 'mixed'
                  ? 'Ex.: R$ 100 no Pix e R$ 50 em dinheiro'
                  : 'Observações sobre a conclusão ou pagamento...'
              }
              className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              data-testid="complete-appointment-error"
              className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/45 px-3 py-2 text-xs text-red-200"
            >
              <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Rodapé fixo */}
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-medium text-mq-muted transition-colors hover:text-mq-white disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            data-testid="complete-appointment-submit-btn"
            disabled={!validation.valid || submitting}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={14} aria-hidden="true" />
            )}
            <span>
              {submitting ? 'Concluindo...' : 'Confirmar Conclusão'}
            </span>
          </button>
        </footer>
      </form>
    </div>
  );
}
