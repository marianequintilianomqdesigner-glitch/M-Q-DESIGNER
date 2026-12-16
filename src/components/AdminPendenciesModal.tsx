import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  QrCode,
  ReceiptText,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../hooks/useAutoDismiss';
import { sendStudioDirectMessageToClient } from '../services/clientMessagesService';
import {
  buildDeferredPaymentThankYouMessage,
  dispatchDeferredThankYouInstagram,
  dispatchDeferredThankYouWhatsapp,
} from '../services/messageDispatchService';
import {
  resolveServicePendency,
  settleDeferredPayment,
  snoozeAdminPendency,
} from '../services/pendenciesService';
import type { PaymentMethod } from '../types/database';
import {
  isDeferredPaymentOverdue,
  type AdminPendenciesSummary,
  type AdminPendencyRecord,
} from '../utils/adminPendencies';
import { formatPriceBRL } from '../utils/catalog';
import { classifyClientAccount } from '../utils/clientAccountClassification';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
} from '../utils/numericInput';
import type { ReceiptFallbackInput } from '../utils/receiptFormatting';
import {
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  getManausDateParts,
} from '../utils/scheduling';
import { ContactChannelBadge } from './admin/PreRegistrationChannelControls';
import {
  CompleteAppointmentModal,
  type CompleteAppointmentTarget,
} from './admin/CompleteAppointmentModal';
import { PaymentReceiptModal } from './common/PaymentReceiptModal';

export interface AdminPendenciesModalProps {
  readonly open: boolean;
  readonly summary: AdminPendenciesSummary | null;
  readonly focusedPendencyId?: string | null;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onSnoozed?: (message: string) => void;
  readonly onResolved?: () => void;
}

type ExpandedAction =
  | { readonly pendencyId: string; readonly kind: 'complete_service' }
  | { readonly pendencyId: string; readonly kind: 'settle_payment' }
  | { readonly pendencyId: string; readonly kind: 'reschedule_due' };

interface DeferredConfirmationState {
  readonly clientId: string | null;
  readonly preClientId: string | null;
  readonly appointmentId: string;
  readonly scheduledDate: string;
  readonly startTime: string;
  readonly bookingCode: string;
  readonly serviceCategory: string | null;
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly serviceName: string;
  readonly dueDateIso: string;
  readonly amountPending: number;
  readonly message: string;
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

function getTomorrowIsoDate(): string {
  const parts = getManausDateParts(new Date());
  const tomorrow = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day + 1, 12, 0, 0),
  );
  return `${tomorrow.getUTCFullYear()}-${String(tomorrow.getUTCMonth() + 1).padStart(2, '0')}-${String(tomorrow.getUTCDate()).padStart(2, '0')}`;
}

function computeOverdueDays(dueDateIso: string | null, todayIso: string): number {
  if (!dueDateIso || dueDateIso >= todayIso) return 0;
  const dueMs = Date.parse(`${dueDateIso}T12:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T12:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(todayMs)) return 0;
  return Math.max(0, Math.round((todayMs - dueMs) / (24 * 60 * 60 * 1000)));
}

export function AdminPendenciesModal({
  open,
  summary,
  focusedPendencyId = null,
  sessionToken = null,
  onClose,
  onSnoozed,
  onResolved,
}: AdminPendenciesModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const todayIso = getLocalIsoDate(new Date());

  const [expanded, setExpanded] = useState<ExpandedAction | null>(null);
  const [hiddenIds, setHiddenIds] = useState<readonly string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Campos de formulário da ação expandida
  const [paymentMode, setPaymentMode] = useState<'pay_now' | 'pay_later'>('pay_now');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('pix');
  const [paymentType, setPaymentType] = useState<'full' | 'partial'>('full');
  const [amountInput, setAmountInput] = useState<string>('');
  const [dueDateInput, setDueDateInput] = useState<string>(() =>
    getTomorrowIsoDate(),
  );
  const [notesInput, setNotesInput] = useState<string>('');

  // Pós-pagamento: abre PaymentReceiptModal com PNG + Agradecimento inteligente
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
    readonly serviceCategory: string | null;
  } | null>(null);

  // Pós-conclusão com "Pagar em outra data": mensagem opcional SEM recibo "PAGO"
  const [deferredConfirmation, setDeferredConfirmation] =
    useState<DeferredConfirmationState | null>(null);
  const [copiedDeferredMsg, setCopiedDeferredMsg] = useState<boolean>(false);
  const [portalSending, setPortalSending] = useState<boolean>(false);
  const [portalNotice, setPortalNotice] = useState<string | null>(null);
  const [strictCompleteContext, setStrictCompleteContext] = useState<{
    readonly pendencyId: string;
    readonly target: CompleteAppointmentTarget;
  } | null>(null);

  useAutoDismiss(errorMsg, () => setErrorMsg(null), 6000);
  useAutoDismiss(copiedDeferredMsg ? 'copied' : null, () => setCopiedDeferredMsg(false), 3000);
  useAutoDismiss(portalNotice, () => setPortalNotice(null), 5000);

  // Limpa estados transitórios ao abrir/fechar
  useEffect(() => {
    if (!open) {
      setExpanded(null);
      setHiddenIds([]);
      setErrorMsg(null);
      setDeferredConfirmation(null);
      setPortalNotice(null);
      setReceiptTarget(null);
      setStrictCompleteContext(null);
    }
  }, [open]);

  const visibleItems = useMemo<AdminPendencyRecord[]>(() => {
    if (!summary) return [];
    const baseList = focusedPendencyId
      ? summary.allPendencies.filter((item) => item.id === focusedPendencyId)
      : summary.dueAlerts;
    return baseList.filter((item) => !hiddenIds.includes(item.id));
  }, [summary, focusedPendencyId, hiddenIds]);

  // Se focou um item específico de pagamento vindo do Caixa, já abre expandido
  useEffect(() => {
    if (!open || !focusedPendencyId || visibleItems.length !== 1) return;
    const item = visibleItems[0];
    if (item.pendencyType === 'service_closure') return;
    if (expanded?.pendencyId === item.id) return;
    setPaymentMode('pay_now');
    setPaymentMethod('pix');
    setPaymentType('full');
    setAmountInput(item.amountPending.toFixed(2));
    setDueDateInput(item.dueDate && item.dueDate > todayIso ? item.dueDate : getTomorrowIsoDate());
    setNotesInput('');
    setExpanded({
      pendencyId: item.id,
      kind: 'settle_payment',
    });
  }, [open, focusedPendencyId, visibleItems, expanded?.pendencyId, todayIso]);

  if (!open) return null;

  if (strictCompleteContext) {
    return (
      <CompleteAppointmentModal
        open={true}
        target={strictCompleteContext.target}
        sessionToken={sessionToken}
        onClose={() => setStrictCompleteContext(null)}
        onCompleted={() => {
          const remaining = removeFromVisibleAndMaybeClose(
            strictCompleteContext.pendencyId,
          );
          setStrictCompleteContext(null);
          onResolved?.();
          if (remaining === 0) {
            onClose();
          }
        }}
      />
    );
  }

  // Quando o recibo oficial está aberto, renderiza-o por cima
  if (receiptTarget) {
    return (
      <PaymentReceiptModal
        open={true}
        paymentId={receiptTarget.paymentId}
        fallback={receiptTarget.fallback}
        serviceCategory={receiptTarget.serviceCategory}
        sessionToken={sessionToken}
        audience="admin"
        onClose={() => {
          setReceiptTarget(null);
          onResolved?.();
          if (visibleItems.length === 0) {
            onClose();
          }
        }}
      />
    );
  }

  const startExpand = (
    item: AdminPendencyRecord,
    kind: ExpandedAction['kind'],
  ) => {
    setErrorMsg(null);
    setPaymentMode('pay_now');
    setPaymentMethod('pix');
    setPaymentType('full');
    setAmountInput(item.amountPending.toFixed(2));
    setDueDateInput(
      item.dueDate && item.dueDate > todayIso
        ? item.dueDate
        : getTomorrowIsoDate(),
    );
    setNotesInput('');
    setExpanded({ pendencyId: item.id, kind });
  };

  const removeFromVisibleAndMaybeClose = (pendencyId: string) => {
    const remainingCount = visibleItems.filter((i) => i.id !== pendencyId).length;
    setHiddenIds((prev) => (prev.includes(pendencyId) ? prev : [...prev, pendencyId]));
    setExpanded(null);
    return remainingCount;
  };

  const handleSnooze = async (item: AdminPendencyRecord) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await snoozeAdminPendency(item.id, 24, sessionToken);
      const remaining = removeFromVisibleAndMaybeClose(item.id);
      onSnoozed?.(
        'Adiado! Se não for resolvido, voltará a aparecer em 24 horas.',
      );
      if (remaining === 0) {
        onClose();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível adiar esta pendência.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickNonCompleted = async (
    item: AdminPendencyRecord,
    finalStatus: 'no_show' | 'cancelled_by_admin',
  ) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await resolveServicePendency(
        {
          pendencyId: item.id,
          appointmentId: item.appointmentId,
          finalStatus,
        },
        sessionToken,
      );
      const remaining = removeFromVisibleAndMaybeClose(item.id);
      onResolved?.();
      if (remaining === 0) {
        onClose();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível atualizar o status do atendimento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmCompleteService = async (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    const total = item.totalPrice || item.amountPending;

    if (paymentMode === 'pay_later') {
      if (!dueDateInput || !/^\d{4}-\d{2}-\d{2}$/.test(dueDateInput)) {
        setErrorMsg('Informe a data combinada para o pagamento.');
        return;
      }
      setBusyId(item.id);
      try {
        const result = await resolveServicePendency(
          {
            pendencyId: item.id,
            appointmentId: item.appointmentId,
            finalStatus: 'completed',
            paymentMode: 'pay_later',
            dueDate: dueDateInput,
            notes: notesInput.trim() || null,
          },
          sessionToken,
        );
        removeFromVisibleAndMaybeClose(item.id);
        onResolved?.();
        const message = buildDeferredPaymentThankYouMessage({
          clientName: result.clientName,
          serviceName: result.serviceName,
          serviceCategory: result.serviceCategory,
          dueDateIso: result.dueDate ?? dueDateInput,
          amountPending: result.amountPending || total,
        });
        setDeferredConfirmation({
          clientId: item.clientId,
          preClientId: item.preRegisteredClientId,
          appointmentId: item.appointmentId,
          scheduledDate: item.scheduledDate,
          startTime: item.startTime,
          bookingCode: item.bookingCode,
          serviceCategory: result.serviceCategory ?? item.serviceCategory ?? null,
          clientName: result.clientName,
          clientPhone: result.clientPhone,
          contactChannel: result.contactChannel,
          serviceName: result.serviceName,
          dueDateIso: result.dueDate ?? dueDateInput,
          amountPending: result.amountPending || total,
          message,
        });
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Não foi possível registrar o pagamento combinado.',
        );
      } finally {
        setBusyId(null);
      }
      return;
    }

    // Pago Agora (Integral ou Parcial)
    const parsedPaid =
      paymentType === 'full' ? total : parseLocalizedNumber(amountInput, 0);
    if (!Number.isFinite(parsedPaid) || parsedPaid <= 0) {
      setErrorMsg('Informe um valor recebido maior que zero.');
      return;
    }
    if (paymentType === 'partial') {
      if (parsedPaid >= total) {
        setErrorMsg(
          'Para pagamento parcial, informe um valor menor que o total ou selecione Integral.',
        );
        return;
      }
      if (!dueDateInput || !/^\d{4}-\d{2}-\d{2}$/.test(dueDateInput)) {
        setErrorMsg('Informe a data combinada para o saldo restante.');
        return;
      }
    }

    setBusyId(item.id);
    try {
      const result = await resolveServicePendency(
        {
          pendencyId: item.id,
          appointmentId: item.appointmentId,
          finalStatus: 'completed',
          paymentMode: 'pay_now',
          paymentMethod,
          paymentType,
          amountPaid: parsedPaid,
          dueDate: paymentType === 'partial' ? dueDateInput : null,
          notes: notesInput.trim() || null,
        },
        sessionToken,
      );
      removeFromVisibleAndMaybeClose(item.id);
      if (result.paymentId) {
        setReceiptTarget({
          paymentId: result.paymentId,
          serviceCategory: result.serviceCategory ?? item.serviceCategory ?? null,
          fallback: {
            paymentId: result.paymentId,
            appointmentId: result.appointmentId,
            clientId: item.clientId,
            preClientId: item.preRegisteredClientId,
            contactChannel: item.contactChannel,
            clientName: result.clientName,
            clientPhone: result.clientPhone ?? '',
            serviceName: result.serviceName,
            appointmentDate: result.appointmentDate,
            appointmentTime: result.startTime,
            bookingCode: item.bookingCode || null,
            paymentMethod,
            paymentType,
            paymentStatus: result.amountPending > 0 ? 'pending' : 'paid',
            amountPaid: result.amountPaid,
            amountPending: result.amountPending,
            totalServiceValue: total,
            notes: notesInput.trim(),
            paidAt: new Date().toISOString(),
          },
        });
      } else {
        onResolved?.();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o atendimento e lançar o pagamento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmSettleDeferred = async (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    if (!item.paymentId) {
      setErrorMsg('Identificador do pagamento pendente ausente.');
      return;
    }

    const parsedPaid =
      paymentType === 'full'
        ? item.amountPending
        : parseLocalizedNumber(amountInput, 0);
    if (!Number.isFinite(parsedPaid) || parsedPaid <= 0) {
      setErrorMsg('Informe um valor recebido maior que zero.');
      return;
    }
    if (paymentType === 'partial') {
      if (parsedPaid >= item.amountPending) {
        setErrorMsg(
          'Para pagamento parcial, informe um valor menor que o saldo pendente ou selecione Integral.',
        );
        return;
      }
      if (!dueDateInput || !/^\d{4}-\d{2}-\d{2}$/.test(dueDateInput)) {
        setErrorMsg('Informe a nova data para o saldo restante.');
        return;
      }
    }

    setBusyId(item.id);
    try {
      const result = await settleDeferredPayment(
        {
          pendencyId: item.id,
          paymentId: item.paymentId,
          action: 'pay',
          paymentMethod,
          amountPaid: parsedPaid,
          newDueDate: paymentType === 'partial' ? dueDateInput : null,
          notes: notesInput.trim() || null,
        },
        sessionToken,
      );
      removeFromVisibleAndMaybeClose(item.id);
      setReceiptTarget({
        paymentId: result.paymentId,
        serviceCategory: result.serviceCategory ?? item.serviceCategory ?? null,
        fallback: {
          paymentId: result.paymentId,
          appointmentId: result.appointmentId,
          clientId: item.clientId,
          preClientId: item.preRegisteredClientId,
          contactChannel: item.contactChannel,
          clientName: result.clientName,
          clientPhone: result.clientPhone ?? '',
          serviceName: result.serviceName,
          appointmentDate: result.appointmentDate,
          appointmentTime: result.startTime,
          bookingCode: item.bookingCode || null,
          paymentMethod,
          paymentType: result.amountPending > 0 ? 'partial' : 'full',
          paymentStatus: result.amountPending > 0 ? 'pending' : 'paid',
          amountPaid: result.amountPaid,
          amountPending: result.amountPending,
          totalServiceValue: item.totalPrice || item.amountPending,
          notes: notesInput.trim(),
          paidAt: result.paidAt ?? new Date().toISOString(),
        },
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível confirmar o recebimento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmRescheduleDue = async (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    if (!item.paymentId) {
      setErrorMsg('Identificador do pagamento pendente ausente.');
      return;
    }
    if (!dueDateInput || !/^\d{4}-\d{2}-\d{2}$/.test(dueDateInput)) {
      setErrorMsg('Escolha a nova data de vencimento.');
      return;
    }

    setBusyId(item.id);
    try {
      await settleDeferredPayment(
        {
          pendencyId: item.id,
          paymentId: item.paymentId,
          action: 'reschedule_date',
          newDueDate: dueDateInput,
          notes: notesInput.trim() || null,
        },
        sessionToken,
      );
      const remaining = removeFromVisibleAndMaybeClose(item.id);
      onResolved?.();
      if (remaining === 0) {
        onClose();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível alterar a data do pagamento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid="admin-pendencies-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-pendencies-modal-title"
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/85 ${
        isDesktop ? 'p-6' : 'p-3'
      }`}
    >
      <div
        className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-3xl' : 'max-w-lg'
        }`}
      >
        {/* Cabeçalho fixo */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
              <AlertTriangle size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="admin-pendencies-modal-title"
                className="truncate font-display text-base font-semibold text-mq-white"
              >
                {deferredConfirmation
                  ? 'Pagamento Combinado Registrado'
                  : 'Pendências Administrativas'}
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {deferredConfirmation
                  ? 'O valor já consta em Caixa > Pendências e A Receber.'
                  : `${visibleItems.length} item(ns) aguardando definição · Total pendente: ${formatPriceBRL(summary?.totalPendingAmount ?? 0)}`}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="pendencies-modal-close-btn"
            onClick={onClose}
            aria-label="Fechar pendências"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {/* Corpo com rolagem isolada */}
        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4 sm:p-5">
          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
            >
              <AlertCircle size={15} className="mt-0.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Tela de confirmação após "Pagar em outra data" (SEM recibo "PAGO") */}
          {deferredConfirmation ? (
            <div
              data-testid="deferred-thankyou-panel"
              className="space-y-3 rounded-xl border border-mq-gold/45 bg-mq-black p-4"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2
                  size={18}
                  className="mt-0.5 shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-mq-white">
                    Atendimento concluído · Pagamento agendado para{' '}
                    <span className="font-mono text-mq-gold">
                      {formatDateBR(deferredConfirmation.dueDateIso)}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-mq-muted">
                    {deferredConfirmation.clientName} · {deferredConfirmation.serviceName} ·{' '}
                    <span className="font-mono text-amber-300">
                      {formatPriceBRL(deferredConfirmation.amountPending)}
                    </span>{' '}
                    (sem recibo de pagamento quitado até receber).
                  </p>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="deferred-thankyou-textarea"
                    className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold"
                  >
                    Enviar agradecimento pelo atendimento (sem recibo pago)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(deferredConfirmation.message)
                        .then(() => setCopiedDeferredMsg(true))
                        .catch(() => undefined);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-mq-border bg-mq-charcoal px-2 py-1 text-[11px] font-medium text-mq-white hover:border-mq-gold hover:text-mq-gold"
                  >
                    {copiedDeferredMsg ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedDeferredMsg ? 'Copiada!' : 'Copiar'}</span>
                  </button>
                </div>
                <textarea
                  id="deferred-thankyou-textarea"
                  rows={5}
                  value={deferredConfirmation.message}
                  onChange={(e) =>
                    setDeferredConfirmation((prev) =>
                      prev ? { ...prev, message: e.target.value } : null,
                    )
                  }
                  className="mt-1.5 w-full rounded-lg border border-mq-border bg-mq-charcoal p-2.5 text-xs leading-relaxed text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              {portalNotice && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg border border-emerald-400/45 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-100"
                >
                  <CheckCircle2 size={14} className="shrink-0 text-emerald-300" aria-hidden="true" />
                  <span>{portalNotice}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  {classifyClientAccount({
                    clientId: deferredConfirmation.clientId,
                    preClientId: deferredConfirmation.preClientId,
                    contactChannel: deferredConfirmation.contactChannel,
                    clientPhone: deferredConfirmation.clientPhone,
                  }).canSendInAppToClientPortal &&
                    deferredConfirmation.clientId && (
                      <button
                        type="button"
                        data-testid="pendency-deferred-send-portal-btn"
                        disabled={portalSending}
                        onClick={() => {
                          if (!deferredConfirmation.clientId) return;
                          setPortalSending(true);
                          setErrorMsg(null);
                          void sendStudioDirectMessageToClient(
                            {
                              clientId: deferredConfirmation.clientId,
                              clientName: deferredConfirmation.clientName,
                              kind: 'deferred_thank_you',
                              title: `Agradecimento — ${deferredConfirmation.serviceName}`,
                              message: deferredConfirmation.message,
                              serviceName: deferredConfirmation.serviceName,
                              serviceCategory: deferredConfirmation.serviceCategory,
                              scheduledDate: deferredConfirmation.scheduledDate,
                              startTime: deferredConfirmation.startTime,
                              bookingCode: deferredConfirmation.bookingCode,
                              appointmentId: deferredConfirmation.appointmentId,
                              amountPaid: 0,
                              amountPending: deferredConfirmation.amountPending,
                              totalServiceValue: deferredConfirmation.amountPending,
                              dueDate: deferredConfirmation.dueDateIso,
                            },
                            sessionToken,
                          )
                            .then(() => {
                              setPortalNotice(
                                'Mensagem enviada direto para o Portal da Cliente (Mensagens e Recibos)!',
                              );
                            })
                            .catch((err) => {
                              setErrorMsg(
                                err instanceof Error
                                  ? err.message
                                  : 'Não foi possível enviar no Portal da Cliente.',
                              );
                            })
                            .finally(() => {
                              setPortalSending(false);
                            });
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-gold bg-mq-gold/15 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
                      >
                        {portalSending ? (
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Mail size={14} aria-hidden="true" />
                        )}
                        <span>
                          {portalSending ? 'Enviando...' : 'Enviar no Portal da Cliente'}
                        </span>
                      </button>
                    )}

                  {deferredConfirmation.clientPhone && (
                    <button
                      type="button"
                      onClick={() => {
                        void dispatchDeferredThankYouWhatsapp({
                          targetPhone: deferredConfirmation.clientPhone ?? '',
                          message: deferredConfirmation.message,
                        }).then((res) => {
                          setPortalNotice(res.feedback);
                        });
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-mq-black hover:opacity-90"
                    >
                      <MessageCircle size={14} aria-hidden="true" />
                      <span>Enviar no WhatsApp</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      void dispatchDeferredThankYouInstagram({
                        message: deferredConfirmation.message,
                      }).then((res) => {
                        setPortalNotice(res.feedback);
                      });
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                  >
                    <Instagram size={14} aria-hidden="true" />
                    <span>Enviar no Instagram</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setDeferredConfirmation(null);
                    setPortalNotice(null);
                    if (visibleItems.length === 0) {
                      onClose();
                    }
                  }}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
                >
                  {visibleItems.length > 0 ? 'Próxima pendência' : 'Concluir'}
                </button>
              </div>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
              <CheckCircle2 size={28} className="text-emerald-400" />
              <p className="text-sm font-semibold text-mq-white">
                Tudo em dia por aqui!
              </p>
              <p className="text-xs text-mq-muted">
                Não há pendências aguardando definição imediata.
              </p>
            </div>
          ) : (
            visibleItems.map((item) => {
              const isServiceClosure = item.pendencyType === 'service_closure';
              const isOverdue = isDeferredPaymentOverdue(item, todayIso);
              const overdueDays = computeOverdueDays(item.dueDate, todayIso);
              const isBusy = busyId === item.id;
              const isExpandedHere = expanded?.pendencyId === item.id;

              return (
                <article
                  key={item.id}
                  data-testid={`pendency-card-${item.pendencyType}`}
                  data-pendency-id={item.id}
                  className={`rounded-xl border p-3.5 sm:p-4 ${
                    isServiceClosure
                      ? 'border-mq-gold/45 bg-mq-black'
                      : isOverdue
                        ? 'border-amber-400/60 bg-mq-black'
                        : 'border-mq-border bg-mq-black'
                  }`}
                >
                  {/* Cabeçalho do Card */}
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            isServiceClosure
                              ? 'border-mq-gold/50 bg-mq-gold/15 text-mq-gold'
                              : isOverdue
                                ? 'border-amber-400/60 bg-amber-950/50 text-amber-200'
                                : 'border-sky-400/45 bg-sky-950/40 text-sky-200'
                          }`}
                        >
                          {isServiceClosure
                            ? 'Atendimento Encerrado'
                            : item.pendencyType === 'partial_payment_due'
                              ? 'Saldo Restante'
                              : 'Pagamento Combinado'}
                        </span>

                        {item.isPreRegistered && (
                          <ContactChannelBadge channel={item.contactChannel} />
                        )}

                        {!isServiceClosure && item.dueDate && (
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                              overdueDays > 0
                                ? 'border-red-400/55 bg-red-950/45 text-red-200'
                                : isOverdue
                                  ? 'border-amber-400/55 bg-amber-950/45 text-amber-200'
                                  : 'border-mq-border bg-mq-charcoal text-mq-muted'
                            }`}
                          >
                            {overdueDays > 0
                              ? `Atrasado há ${overdueDays} dia(s)`
                              : isOverdue
                                ? `Vence hoje (${formatDateBR(item.dueDate)})`
                                : `Previsto: ${formatDateBR(item.dueDate)}`}
                          </span>
                        )}
                      </div>

                      <h3 className="truncate text-sm font-semibold text-mq-white">
                        {item.clientName}{' '}
                        <span className="font-normal text-mq-muted">—</span>{' '}
                        <span className="text-mq-gold">{item.serviceName}</span>
                      </h3>

                      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                        <span>{formatDateBR(item.scheduledDate)}</span>
                        <span>·</span>
                        <span>{formatTimeShort(item.startTime)}</span>
                        {item.clientPhone && (
                          <>
                            <span>·</span>
                            <span>{item.clientPhone}</span>
                          </>
                        )}
                      </p>

                      <p className="mt-1 text-xs leading-relaxed text-mq-white/90">
                        {isServiceClosure
                          ? 'O horário deste atendimento já passou. Informe o status e finalize o pagamento:'
                          : isOverdue
                            ? `Pagamento pendente vencido — Cliente ${item.clientName} • ${item.serviceName} • Data informada: ${item.dueDate ? formatDateBR(item.dueDate) : 'A definir'} • Valor pendente: ${formatPriceBRL(item.amountPending)}. Este pagamento já foi realizado?`
                            : `Pagamento combinado — Cliente ${item.clientName} • ${item.serviceName} • Data informada: ${item.dueDate ? formatDateBR(item.dueDate) : 'A definir'} • Valor pendente: ${formatPriceBRL(item.amountPending)}.`}
                      </p>

                      {item.notes && (
                        <p className="text-[11px] leading-snug text-mq-muted">
                          Obs.: {item.notes}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-baseline justify-between gap-2 sm:flex-col sm:items-end">
                      <span className="text-[10px] uppercase tracking-wide text-mq-muted">
                        {isServiceClosure ? 'Valor previsto' : 'Valor a receber'}
                      </span>
                      <span className="font-mono text-base font-bold text-mq-gold tabular-nums">
                        {formatPriceBRL(item.amountPending)}
                      </span>
                    </div>
                  </div>

                  {/* Ações primárias quando recolhido */}
                  {!isExpandedHere && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-mq-border/70 pt-3">
                      {isServiceClosure ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-complete-btn-${item.id}`}
                            onClick={() =>
                              setStrictCompleteContext({
                                pendencyId: item.id,
                                target: {
                                  id: item.appointmentId,
                                  clientId: item.clientId,
                                  preRegisteredClientId: item.preRegisteredClientId,
                                  clientName: item.clientName,
                                  clientPhone: item.clientPhone,
                                  clientContactChannel: item.contactChannel,
                                  serviceName: item.serviceName,
                                  serviceCategory: item.serviceCategory,
                                  scheduledDate: item.scheduledDate,
                                  startTime: item.startTime,
                                  price: item.totalPrice || item.amountPending,
                                  bookingCode: item.bookingCode,
                                },
                              })
                            }
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>Concluído</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-noshow-btn-${item.id}`}
                            onClick={() => {
                              void handleQuickNonCompleted(item, 'no_show');
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-950/30 px-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-950/55 disabled:opacity-50"
                          >
                            <UserX size={13} aria-hidden="true" />
                            <span>Falta</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-cancel-btn-${item.id}`}
                            onClick={() => {
                              void handleQuickNonCompleted(
                                item,
                                'cancelled_by_admin',
                              );
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-400/45 bg-red-950/30 px-2.5 text-xs font-semibold text-red-200 hover:bg-red-950/55 disabled:opacity-50"
                          >
                            <XCircle size={13} aria-hidden="true" />
                            <span>Cancelado</span>
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-settle-btn-${item.id}`}
                            onClick={() => startExpand(item, 'settle_payment')}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            <ReceiptText size={14} aria-hidden="true" />
                            <span>Confirmar Pagamento Agora</span>
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-reschedule-btn-${item.id}`}
                            onClick={() => startExpand(item, 'reschedule_due')}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-charcoal px-2.5 text-xs font-semibold text-mq-gold hover:bg-mq-gold/10 disabled:opacity-50"
                          >
                            <CalendarClock size={13} aria-hidden="true" />
                            <span>Alterar Data</span>
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        data-testid={`pendency-snooze-btn-${item.id}`}
                        onClick={() => {
                          void handleSnooze(item);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white disabled:opacity-50"
                      >
                        <Clock size={13} aria-hidden="true" />
                        <span>Resolver depois</span>
                      </button>
                    </div>
                  )}

                  {/* Painel expandido: TIPO A (Concluído -> Pago Agora vs Pagar em Outra Data) */}
                  {isExpandedHere && expanded.kind === 'complete_service' && (
                    <div className="mt-3 space-y-3 border-t border-mq-gold/30 pt-3">
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          data-testid="pendency-mode-pay-now"
                          onClick={() => setPaymentMode('pay_now')}
                          className={`flex h-9 items-center justify-center rounded-lg border text-xs font-semibold ${
                            paymentMode === 'pay_now'
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                          }`}
                        >
                          Pago Agora
                        </button>
                        <button
                          type="button"
                          data-testid="pendency-mode-pay-later"
                          onClick={() => setPaymentMode('pay_later')}
                          className={`flex h-9 items-center justify-center rounded-lg border text-xs font-semibold ${
                            paymentMode === 'pay_later'
                              ? 'border-amber-400 bg-amber-400 text-mq-black'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                          }`}
                        >
                          Pagar em Outra Data
                        </button>
                      </div>

                      {paymentMode === 'pay_now' ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-3 gap-1.5">
                            {METHOD_OPTIONS.map(({ id, label, Icon }) => (
                              <button
                                key={id}
                                type="button"
                                onClick={() => setPaymentMethod(id)}
                                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold ${
                                  paymentMethod === id
                                    ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                    : 'border-mq-border bg-mq-charcoal text-mq-white'
                                }`}
                              >
                                <Icon size={14} aria-hidden="true" />
                                <span>{label}</span>
                              </button>
                            ))}
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPaymentType('full');
                                setAmountInput(item.amountPending.toFixed(2));
                              }}
                              className={`h-9 rounded-lg border text-xs font-semibold ${
                                paymentType === 'full'
                                  ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                  : 'border-mq-border bg-mq-charcoal text-mq-muted'
                              }`}
                            >
                              Integral ({formatPriceBRL(item.amountPending)})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPaymentType('partial');
                                setAmountInput(
                                  (item.amountPending / 2).toFixed(2),
                                );
                              }}
                              className={`h-9 rounded-lg border text-xs font-semibold ${
                                paymentType === 'partial'
                                  ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                  : 'border-mq-border bg-mq-charcoal text-mq-muted'
                              }`}
                            >
                              Parcial (com saldo)
                            </button>
                          </div>

                          {paymentType === 'partial' && (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <div>
                                <label className="block text-[11px] text-mq-muted">
                                  Valor pago agora (R$)
                                </label>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={amountInput}
                                  onChange={(e) =>
                                    setAmountInput(
                                      sanitizeDecimalInput(e.target.value),
                                    )
                                  }
                                  className="mt-1 h-10 w-full rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 font-mono text-xs text-mq-gold focus:border-mq-gold focus:outline-none"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-mq-muted">
                                  Data do saldo restante *
                                </label>
                                <input
                                  type="date"
                                  value={dueDateInput}
                                  onChange={(e) => setDueDateInput(e.target.value)}
                                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2 rounded-lg border border-amber-400/35 bg-amber-950/20 p-3">
                          <p className="text-[11px] leading-relaxed text-amber-100">
                            O atendimento será marcado como concluído, ficará em{' '}
                            <strong>Caixa &gt; Pendências e A Receber</strong> e não
                            entrará como pago até a confirmação real do recebimento.
                          </p>
                          <div>
                            <label className="block text-[11px] font-medium text-mq-white">
                              Data combinada para o pagamento *
                            </label>
                            <input
                              type="date"
                              data-testid="pendency-due-date-input"
                              value={dueDateInput}
                              onChange={(e) => setDueDateInput(e.target.value)}
                              className="mt-1 h-10 w-full rounded-lg border border-amber-400/55 bg-mq-charcoal px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                        </div>
                      )}

                      <input
                        type="text"
                        maxLength={200}
                        value={notesInput}
                        onChange={(e) => setNotesInput(e.target.value)}
                        placeholder="Observação opcional (ex.: combinado Pix na sexta)..."
                        className="h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setExpanded(null)}
                          className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-medium text-mq-muted hover:text-mq-white"
                        >
                          Voltar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid="pendency-confirm-complete-btn"
                          onClick={() => {
                            void handleConfirmCompleteService(item);
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                        >
                          <CheckCircle2 size={14} aria-hidden="true" />
                          <span>
                            {isBusy
                              ? 'Salvando...'
                              : paymentMode === 'pay_later'
                                ? 'Registrar para outra data'
                                : 'Confirmar e gerar recibo'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Painel expandido: TIPO B (Confirmar Pagamento Agora) */}
                  {isExpandedHere && expanded.kind === 'settle_payment' && (
                    <div className="mt-3 space-y-2.5 border-t border-mq-gold/30 pt-3">
                      <div className="grid grid-cols-3 gap-1.5">
                        {METHOD_OPTIONS.map(({ id, label, Icon }) => (
                          <button
                            key={id}
                            type="button"
                            data-testid={`settle-method-${id}`}
                            onClick={() => setPaymentMethod(id)}
                            className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold ${
                              paymentMethod === id
                                ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                : 'border-mq-border bg-mq-charcoal text-mq-white'
                            }`}
                          >
                            <Icon size={14} aria-hidden="true" />
                            <span>{label}</span>
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentType('full');
                            setAmountInput(item.amountPending.toFixed(2));
                          }}
                          className={`h-9 rounded-lg border text-xs font-semibold ${
                            paymentType === 'full'
                              ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted'
                          }`}
                        >
                          Quitar Integral ({formatPriceBRL(item.amountPending)})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentType('partial');
                            setAmountInput((item.amountPending / 2).toFixed(2));
                          }}
                          className={`h-9 rounded-lg border text-xs font-semibold ${
                            paymentType === 'partial'
                              ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted'
                          }`}
                        >
                          Receber Parcial
                        </button>
                      </div>

                      {paymentType === 'partial' && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] text-mq-muted">
                              Valor recebido agora (R$)
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={amountInput}
                              onChange={(e) =>
                                setAmountInput(
                                  sanitizeDecimalInput(e.target.value),
                                )
                              }
                              className="mt-1 h-10 w-full rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 font-mono text-xs text-mq-gold focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-mq-muted">
                              Nova data do restante *
                            </label>
                            <input
                              type="date"
                              value={dueDateInput}
                              onChange={(e) => setDueDateInput(e.target.value)}
                              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                        </div>
                      )}

                      <input
                        type="text"
                        maxLength={200}
                        value={notesInput}
                        onChange={(e) => setNotesInput(e.target.value)}
                        placeholder="Observação opcional do recebimento..."
                        className="h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                      />

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setExpanded(null)}
                          className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-medium text-mq-muted hover:text-mq-white"
                        >
                          Voltar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid="pendency-confirm-settle-btn"
                          onClick={() => {
                            void handleConfirmSettleDeferred(item);
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                        >
                          <ReceiptText size={14} aria-hidden="true" />
                          <span>
                            {isBusy
                              ? 'Confirmando...'
                              : 'Confirmar e abrir recibo'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Painel expandido: TIPO B (Alterar Data do Pagamento) */}
                  {isExpandedHere && expanded.kind === 'reschedule_due' && (
                    <div className="mt-3 space-y-2.5 border-t border-mq-gold/30 pt-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="block text-[11px] text-mq-muted">
                            Nova data combinada *
                          </label>
                          <input
                            type="date"
                            value={dueDateInput}
                            onChange={(e) => setDueDateInput(e.target.value)}
                            className="mt-1 h-10 w-full rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-mq-muted">
                            Observação (opcional)
                          </label>
                          <input
                            type="text"
                            maxLength={200}
                            value={notesInput}
                            onChange={(e) => setNotesInput(e.target.value)}
                            placeholder="Ex.: Reagendado a pedido da cliente"
                            className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setExpanded(null)}
                          className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-medium text-mq-muted hover:text-mq-white"
                        >
                          Voltar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid="pendency-confirm-reschedule-btn"
                          onClick={() => {
                            void handleConfirmRescheduleDue(item);
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                        >
                          <CalendarClock size={14} aria-hidden="true" />
                          <span>{isBusy ? 'Salvando...' : 'Salvar nova data'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
