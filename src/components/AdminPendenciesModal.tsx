import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CalendarClock,
  Check,
  CheckCircle2,
  FileSignature,
  FileText,
  Clock,
  Copy,
  ExternalLink,
  Instagram,
  Loader2,
  MessageCircle,
  RefreshCw,
  Send,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type { PaymentMethod } from '../types/database';
import {
  adminRescheduleAppointment,
  decideAdminRenewalRequest,
} from '../services/appointmentsService';
import { triggerBotWorker } from '../services/gmailPushBotService';
import {
  dismissOrAckPendency,
  markPreviewPendencyResolved,
  resolveAdminPendencyAction,
  resolveServicePendency,
  sendOverduePaymentReminder,
  settleDeferredPayment,
  snoozeAdminPendencies24h,
  type PaymentReceiptRecord,
} from '../services/pendenciesService';
import { openCopyrightContractNavigation } from '../services/copyrightContractService';
import {
  isClientReschedulePendency,
  isCopyrightContractPendency,
  isLateCancellationPendency,
  isLateReschedulePendency,
  isMissedTimeReschedulePendency,
  isOverduePaymentPendency,
  isPastAppointmentPendency,
  isPendencySnoozedNow,
  isRenewalDecisionPendency,
  isRescheduledReviewPendency,
  type AdminPendenciesSummary,
  type AdminPendencyRecord,
} from '../utils/adminPendencies';
import {
  COPYRIGHT_CONTRACT_CODE,
  sortPendenciesWithCopyrightFirst,
} from '../utils/copyrightContract';
import {
  resolveAppointmentTimeRange,
  sanitizePendencyMessageTimeRange,
} from '../utils/appointmentTimeRange';
import { formatPriceBRL } from '../utils/catalog';
import {
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  type AppointmentRecord,
} from '../utils/scheduling';
import { toast } from '../utils/toastBus';
import { buildWhatsappUrl } from '../utils/whatsapp';
import {
  CompleteAppointmentModal,
  type CompleteAppointmentTarget,
} from './admin/CompleteAppointmentModal';
import { PaymentReceiptModal } from './common/PaymentReceiptModal';

interface AdminPendenciesModalProps {
  readonly open: boolean;
  readonly summary: AdminPendenciesSummary | null;
  readonly focusedPendencyId?: string | null;
  readonly showSnoozed?: boolean;
  readonly sessionToken?: string | null;
  readonly onClose: () => void;
  readonly onSnoozed?: (message: string) => void;
  readonly onResolved: () => void;
  readonly onOpenCopyrightContractSign?: (options?: {
    readonly autoOpenSignModal?: boolean;
  }) => void;
}

const PAYMENT_METHODS: readonly {
  readonly id: PaymentMethod;
  readonly label: string;
}[] = [
  { id: 'pix', label: 'Pix' },
  { id: 'cash', label: 'Dinheiro' },
  { id: 'card', label: 'Cartão' },
];

type InlineActionState =
  | null
  | { readonly kind: 'reschedule'; readonly pendencyId: string }
  | { readonly kind: 'settle'; readonly pendencyId: string }
  | { readonly kind: 'renewal_approve'; readonly pendencyId: string };

function buildPaymentReminderMessage(
  clientName: string,
  serviceName: string,
  amountPending: number,
  dueDate: string | null,
): string {
  const firstName = clientName.trim().split(' ')[0] || 'Cliente';
  const formattedDate = dueDate ? formatDateBR(dueDate) : 'a data combinada';
  return [
    `Olá, ${firstName}! ✨`,
    `Passando com carinho para lembrar do pagamento combinado do atendimento *${serviceName}*.`,
    `• Valor em aberto: *${formatPriceBRL(amountPending)}*`,
    `• Data combinada: *${formattedDate}*`,
    'Assim que realizar o pagamento, me avise por aqui para emitirmos o seu comprovante oficial. 💅',
    '— Mariane Quintiliano · Nail Designer',
  ].join('\n');
}

function buildPreRegRescheduleShareMessage(params: {
  readonly clientName: string;
  readonly serviceName: string;
  readonly newDate: string;
  readonly newStartTime: string;
  readonly registrationLink: string | null;
}): string {
  const firstName = params.clientName.trim().split(' ')[0] || 'Cliente';
  return [
    `Olá, ${firstName}! ✨`,
    `Seu atendimento de *${params.serviceName}* foi reagendado para *${formatDateBR(params.newDate)}* às *${params.newStartTime}*.`,
    params.registrationLink
      ? `Complete seu cadastro neste novo link exclusivo: ${params.registrationLink}`
      : '',
    '— Mariane Quintiliano · Nail Designer',
  ]
    .filter(Boolean)
    .join('\n');
}

function toAppointmentStub(item: AdminPendencyRecord): AppointmentRecord {
  return {
    id: item.appointmentId,
    clientId: item.clientId,
    preRegisteredClientId: item.preRegisteredClientId,
    isPreRegistered: item.isPreRegistered,
    clientName: item.clientName,
    clientPhone: item.clientPhone,
    clientContactChannel: item.contactChannel,
    serviceId: null,
    serviceName: item.serviceName,
    price: item.totalPrice,
    durationMinutes: 60,
    scheduledDate: item.scheduledDate,
    startTime: item.startTime ?? '',
    endTime: item.endTime ?? '',
    status: 'confirmed',
    notes: item.notes,
    cancellationReason: '',
    bookingCode: item.bookingCode,
  };
}

function getPendencyBadgeMeta(item: AdminPendencyRecord): {
  readonly label: string;
  readonly badgeClass: string;
} {
  if (isPastAppointmentPendency(item.pendencyType)) {
    return {
      label: 'Atendimento encerrado',
      badgeClass: 'border-amber-400/50 bg-amber-950/40 text-amber-200',
    };
  }
  if (isOverduePaymentPendency(item.pendencyType)) {
    return {
      label:
        item.pendencyType === 'partial_payment_due'
          ? 'Saldo parcial pendente'
          : 'Pagamento vencido',
      badgeClass: 'border-red-400/50 bg-red-950/40 text-red-200',
    };
  }
  if (isLateCancellationPendency(item.pendencyType)) {
    return {
      label: 'Cancelamento fora do prazo',
      badgeClass: 'border-red-400/50 bg-red-950/40 text-red-200',
    };
  }
  if (isMissedTimeReschedulePendency(item.pendencyType)) {
    return {
      label: 'Tempo de atendimento perdido',
      badgeClass: 'border-orange-400/50 bg-orange-950/40 text-orange-200',
    };
  }
  if (isLateReschedulePendency(item.pendencyType)) {
    return {
      label: 'Reagendamento fora do prazo',
      badgeClass: 'border-orange-400/50 bg-orange-950/40 text-orange-200',
    };
  }
  if (isRenewalDecisionPendency(item.pendencyType)) {
    return {
      label: 'Renovação de atraso',
      badgeClass: 'border-orange-400/50 bg-orange-950/40 text-orange-200',
    };
  }
  if (isClientReschedulePendency(item.pendencyType)) {
    return {
      label: 'Pediu reagendamento',
      badgeClass: 'border-sky-400/50 bg-sky-950/40 text-sky-200',
    };
  }
  if (item.pendencyType === 'copyright_contract_signature') {
    return {
      label: 'Assinatura pendente',
      badgeClass: 'border-mq-gold/50 bg-mq-gold/15 text-mq-gold',
    };
  }
  return {
    label: 'Reagendamento para conferência',
    badgeClass: 'border-mq-gold/50 bg-mq-gold/15 text-mq-gold',
  };
}

export function AdminPendenciesModal({
  open,
  summary,
  focusedPendencyId = null,
  showSnoozed = false,
  sessionToken = null,
  onClose,
  onSnoozed,
  onResolved,
  onOpenCopyrightContractSign,
}: AdminPendenciesModalProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [snoozingAll, setSnoozingAll] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inlineAction, setInlineAction] = useState<InlineActionState>(null);

  // Inputs inline para Reagendar / Aprovar Renovação / Quitar
  const [newDate, setNewDate] = useState<string>(() => getLocalIsoDate(new Date()));
  const [newTime, setNewTime] = useState<string>('10:00');
  const [actionNote, setActionNote] = useState<string>('');
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>('pix');
  const [settleAmount, setSettleAmount] = useState<string>('');
  const [settleNewDueDate, setSettleNewDueDate] = useState<string>('');

  // Modais secundários integrados
  const [completeTarget, setCompleteTarget] = useState<{
    readonly pendencyId: string;
    readonly appointment: AppointmentRecord;
  } | null>(null);
  const [receiptModal, setReceiptModal] = useState<{
    readonly receipt: PaymentReceiptRecord;
    readonly clientType: 'registered' | 'pre_registered';
  } | null>(null);
  const [preRegShareModal, setPreRegShareModal] = useState<{
    readonly title: string;
    readonly clientName: string;
    readonly clientPhone: string;
    readonly channel: 'whatsapp' | 'instagram';
    readonly message: string;
    readonly link: string | null;
  } | null>(null);
  const [copiedShare, setCopiedShare] = useState<boolean>(false);
  const [optimisticallyResolvedIds, setOptimisticallyResolvedIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const markOptimisticallyResolved = (pendencyId: string) => {
    setOptimisticallyResolvedIds((prev) => {
      const next = new Set(prev);
      next.add(pendencyId);
      return next;
    });
  };

  useEffect(() => {
    // Limpa IDs otimistas apenas quando o servidor já removeu esses itens do resumo
    if (!summary) return;
    const activeIds = new Set(summary.allPendencies.map((item) => item.id));
    setOptimisticallyResolvedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (activeIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [summary]);

  const visibleItems = useMemo(() => {
    if (!summary) return [];
    const dueList = summary.modalItems ?? summary.dueAlerts;
    const baseRaw =
      showSnoozed || Boolean(focusedPendencyId)
        ? summary.allPendencies
        : dueList.length > 0
          ? dueList
          : summary.allPendencies;
    const base = sortPendenciesWithCopyrightFirst(
      baseRaw.filter((item) => !optimisticallyResolvedIds.has(item.id)),
    );

    if (!focusedPendencyId) return base;
    const focused = base.find((item) => item.id === focusedPendencyId);
    if (!focused) return base;
    return [focused, ...base.filter((item) => item.id !== focusedPendencyId)];
  }, [summary, showSnoozed, focusedPendencyId, optimisticallyResolvedIds]);

  useEffect(() => {
    if (!open) {
      setInlineAction(null);
      setErrorMsg(null);
      setBusyId(null);
      setOptimisticallyResolvedIds(new Set());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !completeTarget && !receiptModal && !preRegShareModal) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, completeTarget, receiptModal, preRegShareModal]);

  if (!open && !completeTarget && !receiptModal && !preRegShareModal) {
    return null;
  }

  const openInlineReschedule = (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    setNewDate(item.scheduledDate >= getLocalIsoDate(new Date()) ? item.scheduledDate : getLocalIsoDate(new Date()));
    setNewTime(item.startTime || '10:00');
    setActionNote('');
    setInlineAction({ kind: 'reschedule', pendencyId: item.id });
  };

  const openInlineSettle = (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    setSettleMethod('pix');
    setSettleAmount(
      String(
        item.amountPending > 0 ? item.amountPending : item.totalPrice,
      ).replace('.', ','),
    );
    setSettleNewDueDate(item.dueDate ?? getLocalIsoDate(new Date()));
    setActionNote('');
    setInlineAction({ kind: 'settle', pendencyId: item.id });
  };

  const openInlineRenewalApprove = (item: AdminPendencyRecord) => {
    setErrorMsg(null);
    setNewDate(item.newAppointmentDate ?? getLocalIsoDate(new Date()));
    setNewTime(item.newStartTime ?? '14:00');
    setActionNote('');
    setInlineAction({ kind: 'renewal_approve', pendencyId: item.id });
  };

  const handleSnoozeAll24h = async () => {
    setSnoozingAll(true);
    setErrorMsg(null);
    try {
      const ids = visibleItems.map((item) => item.id);
      await snoozeAdminPendencies24h(ids.length > 0 ? ids : null, sessionToken);
      const msg =
        'Pendências adiadas. Este aviso voltará em 24 horas caso não sejam resolvidas.';
      onSnoozed?.(msg);
      toast.info(msg);
      onResolved();
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível adiar as pendências agora.',
      );
    } finally {
      setSnoozingAll(false);
    }
  };

  const handleAckPendency = async (item: AdminPendencyRecord) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await dismissOrAckPendency(item.id, sessionToken);
      markOptimisticallyResolved(item.id);
      toast.success('Pendência confirmada como ciente.');
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível confirmar ciência desta pendência.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handlePastMarkNoShowOrCancel = async (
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
          notes:
            finalStatus === 'no_show'
              ? 'Falta registrada pela central de pendências.'
              : 'Cancelamento registrado pela central de pendências.',
        },
        sessionToken,
      );
      markOptimisticallyResolved(item.id);
      triggerBotWorker(sessionToken, 15);
      toast.success(
        finalStatus === 'no_show'
          ? 'Falta registrada e pendência encerrada.'
          : 'Atendimento cancelado e pendência encerrada.',
      );
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível atualizar este atendimento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReschedule = async (item: AdminPendencyRecord) => {
    if (!newDate || !newTime) {
      setErrorMsg('Informe a nova data e o novo horário para reagendar.');
      return;
    }
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const result = await adminRescheduleAppointment(sessionToken, {
        appointment: toAppointmentStub(item),
        newDate,
        newStartTime: newTime,
        reason: actionNote.trim() || 'Reagendado pela administração',
      });
      markOptimisticallyResolved(item.id);
      markPreviewPendencyResolved(item.id);
      triggerBotWorker(sessionToken, 15);
      setInlineAction(null);

      if (result.clientType === 'preregistered') {
        const message = buildPreRegRescheduleShareMessage({
          clientName: result.clientName,
          serviceName: result.serviceName,
          newDate: result.newDate,
          newStartTime: result.newStartTime,
          registrationLink: result.registrationLink,
        });
        setPreRegShareModal({
          title: 'Novo link de pré-cadastro gerado',
          clientName: result.clientName,
          clientPhone: result.clientPhone,
          channel: result.contactChannel,
          message,
          link: result.registrationLink,
        });
        toast.success('Atendimento reagendado e novo link único gerado.');
      } else {
        toast.success(
          `Reagendado para ${formatDateBR(result.newDate)} às ${result.newStartTime}. Cliente notificada via Gmail e Push PWA.`,
        );
      }
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível reagendar este atendimento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSendPaymentReminder = async (item: AdminPendencyRecord) => {
    if (!item.paymentId) {
      setErrorMsg('Este item não possui um registro de pagamento vinculado.');
      return;
    }
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const res = await sendOverduePaymentReminder(
        item.paymentId,
        item,
        sessionToken,
      );
      if (res.channel === 'gmail_push_bot') {
        toast.success('Lembrete enviado por Gmail e Push PWA!');
      } else {
        const message = buildPaymentReminderMessage(
          res.clientName,
          item.serviceName,
          res.amountPending || item.amountPending,
          res.dueDate,
        );
        setPreRegShareModal({
          title:
            res.channel === 'instagram'
              ? 'Enviar lembrete pelo Instagram'
              : 'Enviar lembrete pelo WhatsApp',
          clientName: res.clientName,
          clientPhone: res.clientPhone,
          channel: res.channel,
          message,
          link: null,
        });
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o lembrete de pagamento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmSettlePayment = async (
    item: AdminPendencyRecord,
    action: 'pay' | 'reschedule_date',
  ) => {
    if (!item.paymentId) {
      setErrorMsg('Pagamento vinculado não encontrado.');
      return;
    }
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const parsedAmount = Number(settleAmount.replace(',', '.'));
      if (action === 'pay' && (!Number.isFinite(parsedAmount) || parsedAmount <= 0)) {
        setErrorMsg('Informe um valor recebido maior que zero.');
        setBusyId(null);
        return;
      }
      if (action === 'reschedule_date' && !settleNewDueDate) {
        setErrorMsg('Informe a nova data combinada para o pagamento.');
        setBusyId(null);
        return;
      }

      const res = await settleDeferredPayment(
        {
          pendencyId: item.id,
          paymentId: item.paymentId,
          action,
          paymentMethod: action === 'pay' ? settleMethod : null,
          amountPaid: action === 'pay' ? parsedAmount : undefined,
          newDueDate: action === 'reschedule_date' ? settleNewDueDate : null,
          notes: actionNote.trim() || null,
        },
        sessionToken,
      );
      const todayIso = getLocalIsoDate(new Date());
      const settledFully =
        (action === 'pay' && res.amountPending <= 0) ||
        (action === 'reschedule_date' && Boolean(settleNewDueDate) && settleNewDueDate > todayIso);
      if (settledFully) {
        markOptimisticallyResolved(item.id);
      }
      triggerBotWorker(sessionToken, 15);
      setInlineAction(null);

      if (action === 'pay' && res.receipt) {
        setReceiptModal({
          receipt: res.receipt,
          clientType: res.clientType,
        });
        toast.success(
          res.clientType === 'registered'
            ? 'Pagamento quitado no caixa e recibo enviado via Gmail e Push PWA!'
            : 'Pagamento quitado no caixa! Recibo pronto para compartilhar.',
        );
      } else if (action === 'reschedule_date') {
        toast.success(
          `Nova data de pagamento definida para ${formatDateBR(settleNewDueDate)}.`,
        );
      }
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível atualizar este pagamento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleLateCancellationDecision = async (
    item: AdminPendencyRecord,
    action: 'cancel_appointment' | 'dismiss',
  ) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await resolveAdminPendencyAction(
        {
          pendencyId: item.id,
          action,
          reason:
            action === 'cancel_appointment'
              ? 'Cancelamento fora do prazo aprovado pela administração.'
              : 'Cancelamento fora do prazo recusado; agendamento mantido pela administração.',
        },
        sessionToken,
      );
      markOptimisticallyResolved(item.id);
      triggerBotWorker(sessionToken, 15);
      toast.success(
        action === 'cancel_appointment'
          ? 'Atendimento cancelado e pendência encerrada.'
          : 'Solicitação recusada; agendamento mantido.',
      );
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível registrar a decisão sobre o cancelamento.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleStrictRescheduleDecision = async (
    item: AdminPendencyRecord,
    action:
      | 'approve_reschedule'
      | 'reject_reschedule'
      | 'cancel_appointment'
      | 'mark_no_show',
  ) => {
    const targetDate = newDate || item.newAppointmentDate || '';
    const targetTime = newTime || item.newStartTime || '';
    if (action === 'approve_reschedule' && (!targetDate || !targetTime)) {
      setErrorMsg('Informe a nova data e horário para aprovar o reagendamento.');
      return;
    }
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await resolveAdminPendencyAction(
        {
          pendencyId: item.id,
          action,
          newDate: action === 'approve_reschedule' ? targetDate : null,
          newStartTime: action === 'approve_reschedule' ? targetTime : null,
          reason:
            actionNote.trim() ||
            (action === 'approve_reschedule'
              ? 'Reagendamento aprovado pela administração.'
              : action === 'reject_reschedule'
                ? 'Solicitação de reagendamento recusada pela administração.'
                : action === 'mark_no_show'
                  ? 'Falta registrada pela central de pendências.'
                  : 'Atendimento cancelado pela administração.'),
        },
        sessionToken,
      );
      markOptimisticallyResolved(item.id);
      markPreviewPendencyResolved(item.id);
      setInlineAction(null);
      toast.success(
        action === 'approve_reschedule'
          ? `Reagendamento aprovado para ${formatDateBR(targetDate)} às ${targetTime}. Cliente notificada via Gmail e Push PWA.`
          : action === 'reject_reschedule'
            ? 'Solicitação de reagendamento recusada e pendência encerrada.'
            : action === 'mark_no_show'
              ? 'Falta registrada e pendência encerrada.'
              : 'Atendimento cancelado e pendência encerrada.',
      );
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível registrar a decisão sobre esta solicitação.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDecideRenewal = async (
    item: AdminPendencyRecord,
    decision: 'reschedule_late' | 'require_new_booking',
  ) => {
    // Pendências de reagendamento por perda de tempo / fora do prazo (ou renovação sem renewalRequestId)
    // são decididas atomicamente via `admin_resolve_pendency_action`.
    const isStrictResched =
      isMissedTimeReschedulePendency(item.pendencyType) ||
      isLateReschedulePendency(item.pendencyType) ||
      !item.renewalRequestId;

    if (isStrictResched) {
      await handleStrictRescheduleDecision(
        item,
        decision === 'reschedule_late'
          ? 'approve_reschedule'
          : 'reject_reschedule',
      );
      return;
    }

    const renewalId = item.renewalRequestId;
    if (decision === 'reschedule_late' && (!newDate || !newTime)) {
      setErrorMsg('Informe a nova data e horário para aprovar com atraso.');
      return;
    }
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await decideAdminRenewalRequest(sessionToken, {
        renewalRequestId: renewalId,
        decision,
        newDate: decision === 'reschedule_late' ? newDate : undefined,
        newStartTime: decision === 'reschedule_late' ? newTime : undefined,
        adminNote:
          actionNote.trim() ||
          (decision === 'require_new_booking'
            ? 'Sem encaixe imediato; solicitamos novo agendamento pelo aplicativo.'
            : 'Renovação aprovada com novo horário pela administração.'),
      });
      markOptimisticallyResolved(item.id);
      markPreviewPendencyResolved(item.id);
      triggerBotWorker(sessionToken, 15);
      setInlineAction(null);
      toast.success(
        decision === 'reschedule_late'
          ? `Renovação aprovada para ${formatDateBR(newDate)} às ${newTime}. Cliente notificada via Gmail e Push PWA.`
          : 'Solicitação respondida: cliente orientada via Gmail e Push PWA a fazer novo agendamento.',
      );
      onResolved();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível registrar a decisão de renovação.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyShareMessage = async () => {
    if (!preRegShareModal) return;
    try {
      await navigator.clipboard.writeText(preRegShareModal.message);
      setCopiedShare(true);
      toast.success('Mensagem copiada! Cole no Instagram ou WhatsApp da cliente.');
      setTimeout(() => setCopiedShare(false), 2500);
    } catch {
      toast.warning('Não foi possível copiar automaticamente.');
    }
  };

  const rawTotalOpen = summary?.totalOpen ?? summary?.allPendencies.length ?? visibleItems.length;
  const totalOpen = Math.max(
    visibleItems.length,
    rawTotalOpen - optimisticallyResolvedIds.size,
  );

  return (
    <>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-pendencies-modal-title"
          data-testid="admin-pendencies-modal"
          className="safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
        >
          <div className="safe-modal-panel flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-mq-gold/45 bg-mq-charcoal text-mq-white shadow-2xl">
            {/* Cabeçalho */}
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border bg-mq-black/80 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                  <BellRing size={19} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2
                    id="admin-pendencies-modal-title"
                    className="truncate font-display text-base font-semibold text-mq-white sm:text-lg"
                  >
                    Central de Pendências ({totalOpen})
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Fechar central de pendências"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold"
              >
                <X size={17} aria-hidden="true" />
              </button>
            </header>

            {errorMsg && (
              <div
                role="alert"
                className="mx-4 mt-3 flex items-center gap-2 rounded-xl border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200 sm:mx-5"
              >
                <AlertTriangle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Corpo com rolagem isolada */}
            <div className="mq-scroll-isolated flex-1 space-y-3 p-4 sm:p-5">
              {visibleItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-black/70 px-4 py-10 text-center">
                  <CheckCircle2 size={32} className="text-emerald-400" aria-hidden="true" />
                  <p className="mt-2 font-display text-base font-semibold text-mq-white">
                    Nenhuma pendência em aberto
                  </p>
                  <p className="mt-1 text-xs text-mq-muted">
                    Sua agenda, pagamentos combinados e solicitações de clientes estão em dia.
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => {
                  const isBusy = busyId === item.id;
                  const snoozed = isPendencySnoozedNow(item);

                  if (isCopyrightContractPendency(item.pendencyType)) {
                    const contractCode =
                      item.contractCode || COPYRIGHT_CONTRACT_CODE;
                    const descriptionText =
                      item.reason ||
                      item.notes ||
                      'Seu Contrato de Direitos Autorais do sistema ainda aguarda sua assinatura eletrônica obrigatória.';
                    const triggerCopyrightNavigation = (
                      autoOpenSignModal: boolean,
                    ) => {
                      if (onOpenCopyrightContractSign) {
                        onOpenCopyrightContractSign({ autoOpenSignModal });
                      } else {
                        onClose();
                        openCopyrightContractNavigation({ autoOpenSignModal });
                      }
                    };

                    return (
                      <article
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        data-testid="pendency-card-copyright_contract_signature"
                        onClick={() => triggerCopyrightNavigation(true)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            triggerCopyrightNavigation(true);
                          }
                        }}
                        className="group cursor-pointer rounded-xl border border-[#C9A24B]/60 bg-gradient-to-br from-[#1C170D] via-[#121212] to-[#171209] p-4 shadow-[0_10px_28px_rgba(201,162,75,0.12)] transition-all hover:border-[#E6C677] hover:shadow-[0_12px_32px_rgba(201,162,75,0.2)]"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 rounded-md border border-[#C9A24B]/55 bg-[#C9A24B]/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#E6C677]">
                                <FileSignature size={11} aria-hidden="true" />
                                Assinatura Obrigatória
                              </span>
                              <span className="inline-flex items-center rounded-md border border-white/15 bg-white/5 px-2 py-0.5 font-mono text-[10px] font-medium text-[#E7DEC8]">
                                {contractCode}
                              </span>
                              <span className="inline-flex items-center rounded-md border border-amber-400/35 bg-amber-950/35 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                                Pendente até assinatura
                              </span>
                              {snoozed && (
                                <span
                                  data-testid={`pendency-snoozed-badge-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2 py-0.5 text-[10px] font-medium text-mq-muted"
                                >
                                  <Clock size={10} aria-hidden="true" />
                                  Lembrete adiado por 24h
                                </span>
                              )}
                            </div>

                            <h3 className="font-display text-sm sm:text-base font-semibold text-[#F7F1E3] group-hover:text-[#E6C677] transition-colors">
                              {item.title ||
                                'Assinatura pendente - Contrato de Direitos Autorais'}
                            </h3>

                            <p className="text-xs leading-relaxed text-[#D7CEBC]">
                              {descriptionText}
                            </p>
                          </div>
                        </div>

                        <div className="mt-3.5 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-copyright-sign-${item.id}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              triggerCopyrightNavigation(true);
                            }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#D4AF55] via-[#C9A24B] to-[#B08935] px-3.5 py-2 text-xs font-semibold text-[#111111] shadow-[0_4px_16px_rgba(201,162,75,0.28)] transition-all hover:brightness-110 disabled:opacity-50"
                          >
                            <FileSignature size={14} aria-hidden="true" />
                            <span>{item.actionLabel || 'Ir para assinatura'}</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`pendency-copyright-view-${item.id}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              triggerCopyrightNavigation(false);
                            }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C9A24B]/35 bg-white/5 px-3 py-2 text-xs font-medium text-[#E6C677] transition-colors hover:bg-white/10 disabled:opacity-50"
                          >
                            <FileText size={13} aria-hidden="true" />
                            <span>Visualizar contrato</span>
                          </button>
                        </div>
                      </article>
                    );
                  }

                  const meta = getPendencyBadgeMeta(item);
                  const isPast = isPastAppointmentPendency(item.pendencyType);
                  const isOverduePay = isOverduePaymentPendency(item.pendencyType);
                  const isRenewal = isRenewalDecisionPendency(item.pendencyType);
                  const isLateCancel = isLateCancellationPendency(item.pendencyType);
                  const isClientResched = isClientReschedulePendency(item.pendencyType);
                  const isReschedReview = isRescheduledReviewPendency(item.pendencyType);

                  const showRescheduleBox =
                    inlineAction?.kind === 'reschedule' &&
                    inlineAction.pendencyId === item.id;
                  const showSettleBox =
                    inlineAction?.kind === 'settle' &&
                    inlineAction.pendencyId === item.id;
                  const showRenewalApproveBox =
                    inlineAction?.kind === 'renewal_approve' &&
                    inlineAction.pendencyId === item.id;

                  return (
                    <article
                      key={item.id}
                      data-testid={`pendency-card-${item.pendencyType}`}
                      className="rounded-xl border border-mq-border bg-mq-black/90 p-3.5 transition-colors hover:border-mq-gold/35 sm:p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            {item.isPreRegistered ? (
                              <span
                                data-testid={`pendency-client-type-${item.id}`}
                                className="inline-flex items-center rounded-md border border-amber-400/35 bg-amber-950/30 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                              >
                                Pré-cadastrado ·{' '}
                                {item.contactChannel === 'instagram'
                                  ? 'Instagram'
                                  : 'WhatsApp'}
                              </span>
                            ) : (
                              <span
                                data-testid={`pendency-client-type-${item.id}`}
                                className="inline-flex items-center rounded-md border border-emerald-400/35 bg-emerald-950/25 px-2 py-0.5 text-[10px] font-semibold text-emerald-200"
                              >
                                Cadastrado
                              </span>
                            )}
                            {snoozed && (
                              <span
                                data-testid={`pendency-snoozed-badge-${item.id}`}
                                className="inline-flex items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2 py-0.5 text-[10px] font-medium text-mq-muted"
                              >
                                <Clock size={10} aria-hidden="true" />
                                Adiada na tela por 24h
                              </span>
                            )}
                          </div>

                          <h3 className="mt-1.5 text-sm font-semibold text-mq-white">
                            {item.clientName} ·{' '}
                            <span className="text-mq-gold">{item.serviceName}</span>
                          </h3>

                          {(() => {
                            const resolvedRange = resolveAppointmentTimeRange(item);
                            return (
                              <p className="mt-0.5 text-xs text-mq-muted">
                                {formatDateBR(item.scheduledDate)} ·{' '}
                                <span
                                  data-testid={`pendency-time-range-${item.id}`}
                                  className="font-mono font-medium text-mq-white tabular-nums"
                                >
                                  {resolvedRange.label ||
                                    `${formatTimeShort(item.startTime)}${
                                      item.endTime
                                        ? ` às ${formatTimeShort(item.endTime)}`
                                        : ''
                                    }`}
                                </span>
                                {item.bookingCode ? ` · Cód. ${item.bookingCode}` : ''}
                                {item.amountPending > 0
                                  ? ` · Em aberto: ${formatPriceBRL(item.amountPending)}`
                                  : item.totalPrice > 0
                                    ? ` · ${formatPriceBRL(item.totalPrice)}`
                                    : ''}
                              </p>
                            );
                          })()}
                        </div>

                        {isOverduePay && item.dueDate && (
                          <span className="shrink-0 rounded-lg border border-red-400/40 bg-red-950/35 px-2.5 py-1 text-[11px] font-semibold text-red-200">
                            Venc.: {formatDateBR(item.dueDate)}
                          </span>
                        )}
                      </div>

                      {/* Destaque visual Antes -> Novo / Solicitado */}
                      {(isReschedReview ||
                        ((isMissedTimeReschedulePendency(item.pendencyType) ||
                          isLateReschedulePendency(item.pendencyType)) &&
                          (item.newAppointmentDate || item.newStartTime))) && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-mq-gold/40 bg-mq-gold/10 px-3 py-2 text-xs text-mq-white">
                          <CalendarClock size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
                          <span className="font-medium text-mq-muted">
                            Original:{' '}
                            <strong className="text-mq-white">
                              {item.previousAppointmentDate
                                ? formatDateBR(item.previousAppointmentDate)
                                : formatDateBR(item.scheduledDate)}
                              {item.previousStartTime
                                ? ` às ${item.previousStartTime}`
                                : item.startTime
                                  ? ` às ${item.startTime}`
                                  : ''}
                            </strong>
                          </span>
                          <ArrowRight size={13} className="shrink-0 text-mq-gold" aria-hidden="true" />
                          <span className="font-medium text-mq-gold">
                            {isReschedReview ? 'Novo:' : 'Solicitado:'}{' '}
                            <strong>
                              {formatDateBR(item.newAppointmentDate ?? item.scheduledDate)} às{' '}
                              {item.newStartTime ?? item.startTime}
                            </strong>
                          </span>
                        </div>
                      )}

                      {item.notes && (
                        <p className="mt-2 rounded-lg border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-mq-muted">
                          {sanitizePendencyMessageTimeRange(
                            item.notes,
                            resolveAppointmentTimeRange(item),
                          )}
                        </p>
                      )}

                      {/* AÇÕES POR TIPO DE PENDÊNCIA */}
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {isPast && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setCompleteTarget({
                                  pendencyId: item.id,
                                  appointment: toAppointmentStub(item),
                                })
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <CheckCircle2 size={14} aria-hidden="true" />
                              <span>Concluir Atendimento</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openInlineReschedule(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 py-1.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/15 disabled:opacity-50"
                            >
                              <RefreshCw size={13} aria-hidden="true" />
                              <span>Reagendar</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handlePastMarkNoShowOrCancel(item, 'no_show')
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-1.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <XCircle size={13} aria-hidden="true" />
                              )}
                              <span>Marcar Falta</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handlePastMarkNoShowOrCancel(
                                  item,
                                  'cancelled_by_admin',
                                )
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-1.5 text-xs font-medium text-mq-muted transition-colors hover:border-red-400/50 hover:text-red-200 disabled:opacity-50"
                            >
                              <span>Cancelar</span>
                            </button>
                          </>
                        )}

                        {isOverduePay && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openInlineSettle(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <Wallet size={14} aria-hidden="true" />
                              <span>Quitar Pagamento</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !item.paymentId}
                              onClick={() => void handleSendPaymentReminder(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 py-1.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/15 disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Send size={13} aria-hidden="true" />
                              )}
                              <span>Enviar Lembrete</span>
                            </button>
                          </>
                        )}

                        {isRenewal && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openInlineRenewalApprove(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <CalendarClock size={14} aria-hidden="true" />
                              <span>
                                {isMissedTimeReschedulePendency(item.pendencyType) ||
                                isLateReschedulePendency(item.pendencyType)
                                  ? 'Aprovar Reagendamento'
                                  : 'Aprovar e Reagendar com Atraso'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleDecideRenewal(item, 'require_new_booking')
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-1.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
                            >
                              <span>
                                {isMissedTimeReschedulePendency(item.pendencyType) ||
                                isLateReschedulePendency(item.pendencyType)
                                  ? 'Recusar Reagendamento'
                                  : 'Pedir Novo Agendamento'}
                              </span>
                            </button>
                            {(isMissedTimeReschedulePendency(item.pendencyType) ||
                              isLateReschedulePendency(item.pendencyType)) && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleStrictRescheduleDecision(
                                      item,
                                      'mark_no_show',
                                    )
                                  }
                                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-1.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                                >
                                  <span>Marcar Falta</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleStrictRescheduleDecision(
                                      item,
                                      'cancel_appointment',
                                    )
                                  }
                                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-1.5 text-xs font-medium text-mq-muted transition-colors hover:border-red-400/50 hover:text-red-200 disabled:opacity-50"
                                >
                                  <span>Cancelar</span>
                                </button>
                              </>
                            )}
                          </>
                        )}

                        {isLateCancel && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleLateCancellationDecision(
                                  item,
                                  'cancel_appointment',
                                )
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-red-500/90 px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <XCircle size={13} aria-hidden="true" />
                              )}
                              <span>Cancelar Atendimento</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleLateCancellationDecision(item, 'dismiss')
                              }
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-1.5 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white disabled:opacity-50"
                            >
                              <span>Manter Agendamento</span>
                            </button>
                          </>
                        )}

                        {isClientResched && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openInlineReschedule(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <RefreshCw size={13} aria-hidden="true" />
                              <span>Reagendar Agora</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAckPendency(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 py-1.5 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white disabled:opacity-50"
                            >
                              <Check size={13} aria-hidden="true" />
                              <span>Ciente</span>
                            </button>
                          </>
                        )}

                        {isReschedReview && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAckPendency(item)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 py-1.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <Check size={14} aria-hidden="true" />
                            )}
                            <span>Ciente</span>
                          </button>
                        )}
                      </div>

                      {/* FORMULÁRIO INLINE: REAGENDAR */}
                      {showRescheduleBox && (
                        <div className="mt-3 space-y-2.5 rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3">
                          <p className="text-xs font-semibold text-mq-gold">
                            Escolher nova data e horário
                          </p>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">Nova data</span>
                              <input
                                type="date"
                                value={newDate}
                                onChange={(e) => setNewDate(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">Novo horário</span>
                              <input
                                type="time"
                                value={newTime}
                                onChange={(e) => setNewTime(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                          </div>
                          <input
                            type="text"
                            value={actionNote}
                            onChange={(e) => setActionNote(e.target.value)}
                            placeholder="Motivo ou observação opcional"
                            className="w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white placeholder:text-mq-muted/70 outline-none focus:border-mq-gold"
                          />
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setInlineAction(null)}
                              className="rounded-lg border border-mq-border px-3 py-1.5 text-xs font-medium text-mq-muted hover:text-mq-white"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleConfirmReschedule(item)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              )}
                              <span>Confirmar Reagendamento</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* FORMULÁRIO INLINE: QUITAR PAGAMENTO */}
                      {showSettleBox && (
                        <div className="mt-3 space-y-2.5 rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3">
                          <p className="text-xs font-semibold text-mq-gold">
                            Quitar ou reagendar data do pagamento
                          </p>
                          <div className="grid grid-cols-3 gap-1.5">
                            {PAYMENT_METHODS.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => setSettleMethod(m.id)}
                                className={`rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors ${
                                  settleMethod === m.id
                                    ? 'border-mq-gold bg-mq-gold/20 text-mq-gold'
                                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                                }`}
                              >
                                {m.label}
                              </button>
                            ))}
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">
                                Valor recebido (R$)
                              </span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={settleAmount}
                                onChange={(e) => setSettleAmount(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">
                                Ou nova data combinada
                              </span>
                              <input
                                type="date"
                                value={settleNewDueDate}
                                onChange={(e) => setSettleNewDueDate(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                          </div>
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setInlineAction(null)}
                              className="rounded-lg border border-mq-border px-3 py-1.5 text-xs font-medium text-mq-muted hover:text-mq-white"
                            >
                              Voltar
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleConfirmSettlePayment(
                                  item,
                                  'reschedule_date',
                                )
                              }
                              className="rounded-lg border border-mq-border bg-mq-black px-3 py-1.5 text-xs font-semibold text-mq-white hover:border-mq-gold/60 disabled:opacity-50"
                            >
                              Adiar Data
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleConfirmSettlePayment(item, 'pay')
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              )}
                              <span>Confirmar Quitação</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* FORMULÁRIO INLINE: APROVAR RENOVAÇÃO COM ATRASO */}
                      {showRenewalApproveBox && (
                        <div className="mt-3 space-y-2.5 rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3">
                          <p className="text-xs font-semibold text-mq-gold">
                            Novo horário de encaixe para aprovação
                          </p>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">Nova data</span>
                              <input
                                type="date"
                                value={newDate}
                                onChange={(e) => setNewDate(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                            <label className="block">
                              <span className="text-[11px] text-mq-muted">Novo horário</span>
                              <input
                                type="time"
                                value={newTime}
                                onChange={(e) => setNewTime(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white outline-none focus:border-mq-gold"
                              />
                            </label>
                          </div>
                          <input
                            type="text"
                            value={actionNote}
                            onChange={(e) => setActionNote(e.target.value)}
                            placeholder="Observação opcional para a cliente"
                            className="w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-1.5 text-xs text-mq-white placeholder:text-mq-muted/70 outline-none focus:border-mq-gold"
                          />
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setInlineAction(null)}
                              className="rounded-lg border border-mq-border px-3 py-1.5 text-xs font-medium text-mq-muted hover:text-mq-white"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleDecideRenewal(item, 'reschedule_late')
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-mq-gold px-3 py-1.5 text-xs font-semibold text-mq-black disabled:opacity-50"
                            >
                              {isBusy && (
                                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                              )}
                              <span>Aprovar e Notificar</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })
              )}
            </div>

            {/* Rodapé com "Resolver depois (24h)" */}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-mq-border bg-mq-black/80 px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={snoozingAll || visibleItems.length === 0}
                onClick={() => void handleSnoozeAll24h()}
                data-testid="pendencies-snooze-24h-btn"
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-45"
              >
                {snoozingAll ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Clock size={14} className="text-mq-gold" aria-hidden="true" />
                )}
                <span>Resolver depois (24h)</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-mq-gold/50 bg-mq-gold/15 px-4 py-2 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
              >
                Fechar
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Conclusão Rígida integrado */}
      {completeTarget && (
        <CompleteAppointmentModal
          open={true}
          target={
            {
              id: completeTarget.appointment.id,
              clientId: completeTarget.appointment.clientId,
              preRegisteredClientId:
                completeTarget.appointment.preRegisteredClientId ?? null,
              clientName: completeTarget.appointment.clientName ?? 'Cliente',
              clientPhone: completeTarget.appointment.clientPhone ?? null,
              clientContactChannel:
                completeTarget.appointment.clientContactChannel ?? null,
              serviceName: completeTarget.appointment.serviceName,
              serviceCategory: null,
              scheduledDate: completeTarget.appointment.scheduledDate,
              startTime: completeTarget.appointment.startTime,
              price: completeTarget.appointment.price,
              bookingCode: completeTarget.appointment.bookingCode ?? null,
            } satisfies CompleteAppointmentTarget
          }
          sessionToken={sessionToken}
          onClose={() => setCompleteTarget(null)}
          onCompleted={() => {
            markOptimisticallyResolved(completeTarget.pendencyId);
            markPreviewPendencyResolved(completeTarget.pendencyId);
            setCompleteTarget(null);
            onResolved();
          }}
        />
      )}

      {/* Modal de Recibo Oficial PNG após quitação */}
      {receiptModal && (
        <PaymentReceiptModal
          open={true}
          paymentId={receiptModal.receipt.paymentId}
          fallback={{
            paymentId: receiptModal.receipt.paymentId,
            appointmentId: receiptModal.receipt.appointmentId,
            clientId: receiptModal.receipt.clientId,
            studioName: receiptModal.receipt.studioName,
            studioWhatsapp: receiptModal.receipt.studioPhone,
            clientName: receiptModal.receipt.clientName,
            clientPhone: receiptModal.receipt.clientPhone ?? null,
            contactChannel: receiptModal.receipt.clientContactChannel,
            serviceName: receiptModal.receipt.serviceName,
            appointmentDate: receiptModal.receipt.appointmentDate,
            appointmentTime: receiptModal.receipt.appointmentTime,
            amountPaid: receiptModal.receipt.amountPaid,
            totalServiceValue: receiptModal.receipt.totalAmount,
            amountPending: receiptModal.receipt.amountPending,
            paymentMethod: receiptModal.receipt.paymentMethod,
            paymentType: receiptModal.receipt.paymentType,
            paymentStatus: receiptModal.receipt.paymentStatus,
            paidAt: receiptModal.receipt.paidAt,
            notes: receiptModal.receipt.notes ?? null,
          }}
          sessionToken={sessionToken}
          audience="admin"
          onClose={() => setReceiptModal(null)}
        />
      )}

      {/* Modal de envio exclusivo para clientes pré-cadastradas (WhatsApp / Instagram) */}
      {preRegShareModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="safe-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setPreRegShareModal(null);
            }
          }}
        >
          <div className="safe-modal-panel w-full max-w-md overflow-hidden rounded-2xl border border-mq-gold/50 bg-mq-charcoal p-5 text-mq-white shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                {preRegShareModal.channel === 'instagram' ? (
                  <Instagram size={18} className="text-mq-gold" aria-hidden="true" />
                ) : (
                  <MessageCircle size={18} className="text-emerald-400" aria-hidden="true" />
                )}
                <h3 className="font-display text-base font-semibold text-mq-white">
                  {preRegShareModal.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreRegShareModal(null)}
                aria-label="Fechar janela de envio"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border text-mq-muted hover:text-mq-gold"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <p className="mt-2 text-xs text-mq-muted">
              Cliente pré-cadastrada: <strong className="text-mq-white">{preRegShareModal.clientName}</strong>
            </p>

            <pre className="mt-3 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-mq-border bg-mq-black p-3 font-sans text-xs leading-relaxed text-mq-white">
              {preRegShareModal.message}
            </pre>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleCopyShareMessage()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-3.5 py-2 text-xs font-semibold text-mq-gold hover:bg-mq-gold/15"
              >
                {copiedShare ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                <span>{copiedShare ? 'Copiado!' : 'Copiar Mensagem'}</span>
              </button>

              {preRegShareModal.channel === 'whatsapp' &&
                preRegShareModal.clientPhone &&
                (() => {
                  const waHref = buildWhatsappUrl(
                    preRegShareModal.clientPhone,
                    preRegShareModal.message,
                  );
                  if (!waHref) return null;
                  return (
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 py-2 text-xs font-semibold text-mq-black hover:opacity-90"
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>Abrir WhatsApp</span>
                    </a>
                  );
                })()}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
