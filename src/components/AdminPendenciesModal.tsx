import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  DollarSign,
  ExternalLink,
  Instagram,
  Loader2,
  MessageCircle,
  Smartphone,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type { DirectPendencyTarget } from '../hooks/useAdminPendencies';
import {
  type DeferredPaymentSettleResult,
  type PendencyResolutionResult,
} from '../services/financeService';
import {
  buildDeferredPaymentThankYouMessage,
  dispatchThankYouWithReceiptInstagram,
  dispatchThankYouWithReceiptWhatsapp,
} from '../services/messageDispatchService';
import type { PaymentMethod, PaymentType } from '../types/database';
import { formatPriceBRL } from '../utils/catalog';
import {
  type AdminPendenciesSummary,
  type AdminPendencyItem,
  roundMoney,
} from '../utils/crmFinance';
import type { ReceiptFallbackInput } from '../utils/receiptFormatting';
import { formatDateBR, getLocalIsoDate } from '../utils/scheduling';
import { PaymentReceiptModal } from './common/PaymentReceiptModal';

export interface AdminPendenciesModalProps {
  readonly open: boolean;
  readonly summary: AdminPendenciesSummary;
  readonly directTarget: DirectPendencyTarget | null;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onSnooze: (pendencyId: string, hours?: number) => Promise<void>;
  readonly onResolveService: (input: {
    readonly appointmentId: string;
    readonly finalStatus: 'completed' | 'no_show' | 'cancelled_by_admin';
    readonly paymentMode: 'pay_now' | 'pay_later' | 'none';
    readonly paymentMethod?: PaymentMethod | null;
    readonly paymentType?: PaymentType;
    readonly amountPaid?: number | null;
    readonly dueDate?: string | null;
    readonly notes?: string | null;
  }) => Promise<PendencyResolutionResult>;
  readonly onSettleDeferred: (input: {
    readonly paymentId: string;
    readonly action: 'pay' | 'reschedule_date';
    readonly paymentMethod?: PaymentMethod | null;
    readonly amountPaid?: number | null;
    readonly newDueDate?: string | null;
    readonly notes?: string | null;
  }) => Promise<DeferredPaymentSettleResult>;
}

interface NormalizedActiveItem {
  readonly key: string;
  readonly pendencyId: string | null;
  readonly kind: 'service_closure' | 'deferred_payment';
  readonly appointmentId: string | null;
  readonly paymentId: string | null;
  readonly title: string;
  readonly description: string;
  readonly amountDue: number;
  readonly dueDate: string | null;
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly serviceName: string;
  readonly serviceCategory: string | null;
  readonly appointmentDate: string | null;
  readonly startTime: string | null;
}

interface DeferredConfirmationState {
  readonly title: string;
  readonly message: string;
  readonly clientName: string;
  readonly clientPhone: string | null;
  readonly contactChannel: 'whatsapp' | 'instagram';
  readonly dueDate: string | null;
}

function normalizeItems(
  summary: AdminPendenciesSummary,
  directTarget: DirectPendencyTarget | null,
): NormalizedActiveItem[] {
  if (directTarget) {
    if (directTarget.kind === 'pendency') {
      const p = directTarget.item;
      return [
        {
          key: p.id,
          pendencyId: p.id,
          kind: p.pendencyType === 'service_closure' ? 'service_closure' : 'deferred_payment',
          appointmentId: p.appointmentId,
          paymentId: p.paymentId,
          title: p.title,
          description: p.description,
          amountDue: p.amountDue,
          dueDate: p.dueDate,
          clientName: p.clientName,
          clientPhone: p.clientPhone,
          contactChannel: p.contactChannel,
          serviceName: p.serviceName,
          serviceCategory: p.serviceCategory,
          appointmentDate: p.appointmentDate,
          startTime: p.startTime,
        },
      ];
    }

    const u = directTarget.item;
    return [
      {
        key: u.paymentId,
        pendencyId: null,
        kind: 'deferred_payment',
        appointmentId: u.appointmentId,
        paymentId: u.paymentId,
        title: 'Pagamento combinado em outra data',
        description: `${u.clientName} · Vencimento ${u.dueDate ? formatDateBR(u.dueDate) : 'a definir'}`,
        amountDue: u.amountPending,
        dueDate: u.dueDate,
        clientName: u.clientName,
        clientPhone: u.clientPhone,
        contactChannel: u.contactChannel,
        serviceName: u.serviceName,
        serviceCategory: u.serviceCategory ?? null,
        appointmentDate: null,
        startTime: null,
      },
    ];
  }

  return summary.dueAlerts.map((p: AdminPendencyItem) => ({
    key: p.id,
    pendencyId: p.id,
    kind: p.pendencyType === 'service_closure' ? 'service_closure' : 'deferred_payment',
    appointmentId: p.appointmentId,
    paymentId: p.paymentId,
    title: p.title,
    description: p.description,
    amountDue: p.amountDue,
    dueDate: p.dueDate,
    clientName: p.clientName,
    clientPhone: p.clientPhone,
    contactChannel: p.contactChannel,
    serviceName: p.serviceName,
    serviceCategory: p.serviceCategory,
    appointmentDate: p.appointmentDate,
    startTime: p.startTime,
  }));
}

export function AdminPendenciesModal({
  open,
  summary,
  directTarget,
  sessionToken = null,
  onClose,
  onSnooze,
  onResolveService,
  onSettleDeferred,
}: AdminPendenciesModalProps) {
  const items = useMemo(
    () => normalizeItems(summary, directTarget),
    [summary, directTarget],
  );

  const [selectedKey, setSelectedKey] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Estado Tipo A (Fechamento de Atendimento)
  const [serviceChoice, setServiceChoice] = useState<
    'pay_now' | 'pay_later' | 'no_show' | 'cancelled_by_admin'
  >('pay_now');

  // Estado Tipo B (Pagamento em Outra Data)
  const [deferredChoice, setDeferredChoice] = useState<'pay' | 'reschedule_date'>('pay');

  // Campos financeiros compartilhados
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('pix');
  const [isPartialPayment, setIsPartialPayment] = useState<boolean>(false);
  const [amountInput, setAmountInput] = useState<string>('');
  const [dueDateInput, setDueDateInput] = useState<string>('');
  const [notesInput, setNotesInput] = useState<string>('');

  // Fluxo pós-resolução (Recibo PNG OU Mensagem Pagamento em Outra Data)
  const [receiptTarget, setReceiptTarget] = useState<{
    readonly paymentId: string;
    readonly fallback: ReceiptFallbackInput;
  } | null>(null);
  const [deferredConfirmation, setDeferredConfirmation] =
    useState<DeferredConfirmationState | null>(null);
  const [deferredWaUrl, setDeferredWaUrl] = useState<string | null>(null);
  const [deferredFeedback, setDeferredFeedback] = useState<string | null>(null);

  const activeItem = useMemo(() => {
    if (items.length === 0) return null;
    return items.find((i) => i.key === selectedKey) ?? items[0];
  }, [items, selectedKey]);

  const todayIso = getLocalIsoDate(new Date());

  // Reseta campos ao trocar o item selecionado
  useEffect(() => {
    if (!activeItem) return;
    setError(null);
    setServiceChoice('pay_now');
    setDeferredChoice('pay');
    setPaymentMethod('pix');
    setIsPartialPayment(false);
    setAmountInput(activeItem.amountDue > 0 ? activeItem.amountDue.toFixed(2) : '');
    setDueDateInput(todayIso);
    setNotesInput('');
  }, [activeItem?.key, activeItem?.amountDue, todayIso]);

  // Fecha automaticamente se fila ficar vazia e não houver recibo/mensagem pós-ação aberto
  useEffect(() => {
    if (!open) return;
    if (
      items.length === 0 &&
      !receiptTarget &&
      !deferredConfirmation
    ) {
      onClose();
    }
  }, [open, items.length, receiptTarget, deferredConfirmation, onClose]);

  if (!open) return null;

  const parseAmount = (): number | null => {
    const cleaned = amountInput.replace(',', '.').trim();
    if (!cleaned) return null;
    const val = Number(cleaned);
    return Number.isFinite(val) ? roundMoney(val) : null;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeItem) return;
    setSubmitting(true);
    setError(null);

    try {
      if (activeItem.kind === 'service_closure' && activeItem.appointmentId) {
        if (serviceChoice === 'no_show' || serviceChoice === 'cancelled_by_admin') {
          await onResolveService({
            appointmentId: activeItem.appointmentId,
            finalStatus: serviceChoice,
            paymentMode: 'none',
            notes: notesInput.trim() || null,
          });
          if (directTarget) onClose();
          return;
        }

        if (serviceChoice === 'pay_later') {
          if (!dueDateInput) {
            setError('Informe a data combinada para o pagamento.');
            return;
          }
          const result = await onResolveService({
            appointmentId: activeItem.appointmentId,
            finalStatus: 'completed',
            paymentMode: 'pay_later',
            paymentType: 'deferred',
            dueDate: dueDateInput,
            notes: notesInput.trim() || null,
          });
          const message = buildDeferredPaymentThankYouMessage({
            clientName: result.clientName,
            serviceName: result.serviceName,
            serviceCategory: result.serviceCategory,
            amountPending: result.amountPending,
            dueDateIso: result.dueDate ?? dueDateInput,
          });
          setDeferredWaUrl(null);
          setDeferredFeedback(null);
          setDeferredConfirmation({
            title: 'Atendimento fechado · Pagamento em outra data',
            message,
            clientName: result.clientName,
            clientPhone: result.clientPhone,
            contactChannel: result.contactChannel,
            dueDate: result.dueDate ?? dueDateInput,
          });
          return;
        }

        // pay_now
        const total = activeItem.amountDue;
        const paid = isPartialPayment ? parseAmount() : total;
        if (paid === null || paid <= 0) {
          setError('Informe um valor pago maior que zero.');
          return;
        }
        if (total > 0 && paid > total) {
          setError('O valor pago não pode ultrapassar o valor do serviço.');
          return;
        }
        const remaining = Math.max(0, roundMoney(total - paid));
        if (remaining > 0 && !dueDateInput) {
          setError('Informe a data prevista para receber o saldo restante.');
          return;
        }

        const result = await onResolveService({
          appointmentId: activeItem.appointmentId,
          finalStatus: 'completed',
          paymentMode: 'pay_now',
          paymentMethod,
          paymentType: remaining > 0 ? 'partial' : 'full',
          amountPaid: paid,
          dueDate: remaining > 0 ? dueDateInput : null,
          notes: notesInput.trim() || null,
        });

        if (result.paymentId) {
          setReceiptTarget({
            paymentId: result.paymentId,
            fallback: {
              paymentId: result.paymentId,
              appointmentId: result.appointmentId,
              clientName: result.clientName,
              clientPhone: result.clientPhone,
              contactChannel: result.contactChannel,
              serviceName: result.serviceName,
              serviceCategory: result.serviceCategory,
              appointmentDate: result.appointmentDate,
              appointmentTime: result.startTime,
              paymentMethod,
              paymentType: remaining > 0 ? 'partial' : 'full',
              paymentStatus: 'paid',
              amountPaid: result.amountPaid,
              amountPending: result.amountPending,
              totalServiceValue: total || result.amountPaid,
              notes: notesInput.trim(),
              studioWhatsapp: result.studioWhatsapp ?? undefined,
            },
          });
        } else if (directTarget) {
          onClose();
        }
        return;
      }

      // Tipo B: Pagamento em outra data / saldo restante
      if (activeItem.kind === 'deferred_payment' && activeItem.paymentId) {
        if (deferredChoice === 'reschedule_date') {
          if (!dueDateInput) {
            setError('Informe a nova data combinada.');
            return;
          }
          const result = await onSettleDeferred({
            paymentId: activeItem.paymentId,
            action: 'reschedule_date',
            newDueDate: dueDateInput,
            notes: notesInput.trim() || null,
          });
          const message = buildDeferredPaymentThankYouMessage({
            clientName: result.clientName,
            serviceName: result.serviceName,
            serviceCategory: result.serviceCategory,
            amountPending: result.amountPending,
            dueDateIso: result.dueDate ?? dueDateInput,
          });
          setDeferredWaUrl(null);
          setDeferredFeedback(null);
          setDeferredConfirmation({
            title: 'Nova data combinada registrada',
            message,
            clientName: result.clientName,
            clientPhone: result.clientPhone,
            contactChannel: result.contactChannel,
            dueDate: result.dueDate ?? dueDateInput,
          });
          return;
        }

        const totalPending = activeItem.amountDue;
        const paid = isPartialPayment ? parseAmount() : totalPending;
        if (paid === null || paid <= 0) {
          setError('Informe um valor recebido maior que zero.');
          return;
        }
        if (paid > totalPending) {
          setError('O valor recebido não pode ultrapassar o saldo em aberto.');
          return;
        }
        const remaining = Math.max(0, roundMoney(totalPending - paid));

        const result = await onSettleDeferred({
          paymentId: activeItem.paymentId,
          action: 'pay',
          paymentMethod,
          amountPaid: paid,
          newDueDate: remaining > 0 ? dueDateInput || activeItem.dueDate : null,
          notes: notesInput.trim() || null,
        });

        setReceiptTarget({
          paymentId: result.paymentId,
          fallback: {
            paymentId: result.paymentId,
            appointmentId: result.appointmentId,
            clientName: result.clientName,
            clientPhone: result.clientPhone,
            contactChannel: result.contactChannel,
            serviceName: result.serviceName,
            serviceCategory: result.serviceCategory,
            appointmentDate: result.appointmentDate,
            appointmentTime: result.startTime,
            paymentMethod,
            paymentType: remaining > 0 ? 'partial' : 'full',
            paymentStatus: 'paid',
            amountPaid: result.amountPaid,
            amountPending: result.amountPending,
            totalServiceValue: roundMoney(result.amountPaid + result.amountPending),
            notes: notesInput.trim(),
            paidAt: result.paidAt,
            studioWhatsapp: result.studioWhatsapp ?? undefined,
          },
        });
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a resolução da pendência.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSnoozeClick = async () => {
    if (!activeItem?.pendencyId) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSnooze(activeItem.pendencyId, 24);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível adiar a pendência.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendDeferredWhatsapp = async () => {
    if (!deferredConfirmation) return;
    const outcome = await dispatchThankYouWithReceiptWhatsapp({
      message: deferredConfirmation.message,
      clientPhone: deferredConfirmation.clientPhone,
    });
    if (outcome.url) setDeferredWaUrl(outcome.url);
    setDeferredFeedback(outcome.feedback);
  };

  const handleSendDeferredInstagram = async () => {
    if (!deferredConfirmation) return;
    const outcome = await dispatchThankYouWithReceiptInstagram({
      message: deferredConfirmation.message,
    });
    setDeferredFeedback(outcome.feedback);
  };

  const closeDeferredConfirmation = () => {
    setDeferredConfirmation(null);
    setDeferredWaUrl(null);
    setDeferredFeedback(null);
    if (directTarget || items.length === 0) {
      onClose();
    }
  };

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pendências do estúdio"
        data-testid="admin-pendencies-modal"
        className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-3 sm:p-5"
      >
        <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
          {/* Cabeçalho */}
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-charcoal text-mq-gold">
                <AlertTriangle size={17} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate font-display text-base font-semibold text-mq-white">
                  {deferredConfirmation
                    ? deferredConfirmation.title
                    : directTarget
                      ? 'Resolver Pendência'
                      : `Pendências em Aberto (${items.length})`}
                </h2>
                <p className="truncate text-[11px] text-mq-muted">
                  {deferredConfirmation
                    ? `Envie a confirmação sem marcar como pago · ${deferredConfirmation.clientName}`
                    : 'Feche atendimentos encerrados ou confirme pagamentos combinados'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={deferredConfirmation ? closeDeferredConfirmation : onClose}
              aria-label="Fechar pendências"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </header>

          {/* Tela Pós-Ação: Pagamento em Outra Data (sem recibo PAGO) */}
          {deferredConfirmation ? (
            <div className="mq-scroll-isolated flex-1 space-y-3 overflow-y-auto p-4">
              <div className="rounded-xl border border-amber-400/35 bg-amber-950/20 p-3">
                <p className="text-xs font-semibold text-amber-200">
                  Aguardando Pagamento (Data:{' '}
                  {deferredConfirmation.dueDate
                    ? formatDateBR(deferredConfirmation.dueDate)
                    : 'A definir'}
                  )
                </p>
                <p className="mt-1 text-[11px] text-mq-muted">
                  Nenhum valor entrou no caixa hoje e nenhum recibo de quitação foi emitido. O lembrete voltará na data combinada.
                </p>
              </div>

              <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                  Mensagem de Agradecimento e Confirmação
                </p>
                <p className="whitespace-pre-line text-xs leading-relaxed text-mq-white/95">
                  {deferredConfirmation.message}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => void handleSendDeferredWhatsapp()}
                  className="flex h-10 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-mq-black hover:opacity-90"
                >
                  <MessageCircle size={15} aria-hidden="true" />
                  <span>Enviar no WhatsApp</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendDeferredInstagram()}
                  className="flex h-10 items-center justify-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-gold/15 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                >
                  <Instagram size={15} aria-hidden="true" />
                  <span>Enviar no Instagram</span>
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

              {deferredFeedback && (
                <p className="rounded-lg border border-emerald-400/40 bg-emerald-950/30 px-3 py-2 text-[11px] text-emerald-200">
                  {deferredFeedback}
                </p>
              )}

              <button
                type="button"
                onClick={closeDeferredConfirmation}
                className="flex h-10 w-full items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
              >
                {items.length > 0 && !directTarget ? 'Próxima Pendência' : 'Concluir'}
              </button>
            </div>
          ) : activeItem ? (
            <form
              onSubmit={handleSubmit}
              className="mq-scroll-isolated flex-1 space-y-3 overflow-y-auto p-4"
            >
              {/* Seletor rápido quando houver mais de 1 alerta */}
              {items.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {items.map((item, idx) => {
                    const isSelected = item.key === activeItem.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setSelectedKey(item.key)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          isSelected
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        {idx + 1}. {item.clientName.split(' ')[0]}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Resumo do item ativo */}
              <div className="rounded-xl border border-mq-border bg-mq-black p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                      {activeItem.kind === 'service_closure'
                        ? 'Atendimento Sem Fechamento'
                        : 'Pagamento Combinado'}
                    </p>
                    <h3 className="mt-0.5 truncate text-sm font-semibold text-mq-white">
                      {activeItem.clientName} · {activeItem.serviceName}
                    </h3>
                    <p className="mt-0.5 text-xs text-mq-muted">
                      {activeItem.description}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className="text-[10px] uppercase text-mq-muted">Valor</span>
                    <p className="font-mono text-sm font-bold text-mq-gold tabular-nums">
                      {formatPriceBRL(activeItem.amountDue)}
                    </p>
                  </div>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-400/50 bg-red-950/35 px-3 py-2 text-xs text-red-200"
                >
                  {error}
                </div>
              )}

              {/* Opções específicas Tipo A */}
              {activeItem.kind === 'service_closure' && (
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-muted">
                    O que aconteceu neste atendimento?
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setServiceChoice('pay_now')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                        serviceChoice === 'pay_now'
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white/80 hover:border-mq-gold/50'
                      }`}
                    >
                      <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
                      <span>Concluído · Pagar agora</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setServiceChoice('pay_later')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                        serviceChoice === 'pay_later'
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white/80 hover:border-mq-gold/50'
                      }`}
                    >
                      <CalendarClock size={15} className="shrink-0" aria-hidden="true" />
                      <span>Pagamento em outra data</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setServiceChoice('no_show')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                        serviceChoice === 'no_show'
                          ? 'border-amber-400 bg-amber-950/40 text-amber-200'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      <Clock size={14} className="shrink-0" aria-hidden="true" />
                      <span>Cliente faltou</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setServiceChoice('cancelled_by_admin')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                        serviceChoice === 'cancelled_by_admin'
                          ? 'border-red-400 bg-red-950/40 text-red-200'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      <XCircle size={14} className="shrink-0" aria-hidden="true" />
                      <span>Cancelado</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Opções específicas Tipo B */}
              {activeItem.kind === 'deferred_payment' && (
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-muted">
                    Como deseja resolver este recebimento?
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDeferredChoice('pay')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                        deferredChoice === 'pay'
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white/80 hover:border-mq-gold/50'
                      }`}
                    >
                      <DollarSign size={15} className="shrink-0" aria-hidden="true" />
                      <span>Confirmar Pagamento Agora</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeferredChoice('reschedule_date')}
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                        deferredChoice === 'reschedule_date'
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-white/80 hover:border-mq-gold/50'
                      }`}
                    >
                      <CalendarClock size={15} className="shrink-0" aria-hidden="true" />
                      <span>Alterar Data do Pagamento</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Bloco de Pagamento Imediato (Tipo A pay_now ou Tipo B pay) */}
              {((activeItem.kind === 'service_closure' && serviceChoice === 'pay_now') ||
                (activeItem.kind === 'deferred_payment' && deferredChoice === 'pay')) && (
                <div className="space-y-3 rounded-xl border border-mq-border bg-mq-black/70 p-3">
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mq-muted">
                      Forma de pagamento
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'pix', label: 'Pix', Icon: Smartphone },
                          { id: 'cash', label: 'Dinheiro', Icon: Wallet },
                          { id: 'card', label: 'Cartão', Icon: CreditCard },
                        ] as const
                      ).map(({ id, label, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setPaymentMethod(id)}
                          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                            paymentMethod === id
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-charcoal text-mq-white hover:border-mq-gold/50'
                          }`}
                        >
                          <Icon size={14} aria-hidden="true" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-mq-muted">Recebimento</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsPartialPayment(false)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                          !isPartialPayment
                            ? 'border-mq-gold bg-mq-gold/20 text-mq-gold'
                            : 'border-mq-border text-mq-muted'
                        }`}
                      >
                        Integral ({formatPriceBRL(activeItem.amountDue)})
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsPartialPayment(true)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                          isPartialPayment
                            ? 'border-mq-gold bg-mq-gold/20 text-mq-gold'
                            : 'border-mq-border text-mq-muted'
                        }`}
                      >
                        Parcial
                      </button>
                    </div>
                  </div>

                  {isPartialPayment && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-mq-muted">
                          Valor pago agora (R$)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          max={activeItem.amountDue || undefined}
                          value={amountInput}
                          onChange={(e) => setAmountInput(e.target.value)}
                          required
                          className="h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-mq-muted">
                          Data p/ restante
                        </span>
                        <input
                          type="date"
                          value={dueDateInput}
                          onChange={(e) => setDueDateInput(e.target.value)}
                          required
                          className="h-9 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              {/* Data combinada (Tipo A pay_later ou Tipo B reschedule_date) */}
              {((activeItem.kind === 'service_closure' && serviceChoice === 'pay_later') ||
                (activeItem.kind === 'deferred_payment' &&
                  deferredChoice === 'reschedule_date')) && (
                <div className="space-y-2 rounded-xl border border-amber-400/35 bg-amber-950/15 p-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-amber-200">
                      Data combinada para o pagamento
                    </span>
                    <input
                      type="date"
                      value={dueDateInput}
                      onChange={(e) => setDueDateInput(e.target.value)}
                      required
                      className="h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </label>
                </div>
              )}

              {/* Observação opcional */}
              <label className="block space-y-1">
                <span className="text-[11px] text-mq-muted">
                  Observação (opcional)
                </span>
                <input
                  type="text"
                  maxLength={240}
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder="Ex.: combinado pagar no quinto dia útil"
                  className="h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </label>

              {/* Ações de rodapé */}
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
                {activeItem.pendencyId ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleSnoozeClick()}
                    data-testid="pendency-snooze-btn"
                    className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:border-mq-gold/50 hover:text-mq-white disabled:opacity-50"
                  >
                    <Clock size={14} aria-hidden="true" />
                    <span>Resolver depois (24h)</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex h-10 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:text-mq-white"
                  >
                    Cancelar
                  </button>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  data-testid="pendency-submit-btn"
                  className="flex h-10 items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  {submitting && <Loader2 size={14} className="animate-spin" />}
                  <span>
                    {activeItem.kind === 'service_closure'
                      ? serviceChoice === 'pay_now'
                        ? 'Concluir & Emitir Recibo'
                        : serviceChoice === 'pay_later'
                          ? 'Salvar Data Combinada'
                          : 'Confirmar Encerramento'
                      : deferredChoice === 'pay'
                        ? 'Confirmar Recebimento & Recibo'
                        : 'Atualizar Data'}
                  </span>
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </div>

      {/* Modal de Recibo + Agradecimento disparado automaticamente após pagamento */}
      <PaymentReceiptModal
        open={Boolean(receiptTarget)}
        paymentId={receiptTarget?.paymentId ?? null}
        fallback={receiptTarget?.fallback ?? null}
        sessionToken={sessionToken}
        audience="admin"
        onClose={() => {
          setReceiptTarget(null);
          if (directTarget || items.length === 0) {
            onClose();
          }
        }}
      />
    </>
  );
}
