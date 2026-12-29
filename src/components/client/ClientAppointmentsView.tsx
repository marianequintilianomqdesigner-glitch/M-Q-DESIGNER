import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgendaSkeleton, SmartScreenGate } from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Moon,
  RefreshCw,
  Send,
  Star,
  Sun,
  Sunset,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { useClientExperienceConfig } from '../../hooks/useClientExperienceConfig';
import { useSyncOverdueAppointments } from '../../hooks/useSyncOverdueAppointments';
import { isManualBookingOrigin } from '../../utils/clientExperienceConfig';
import { CLOSED_DAY_REASON } from '../../utils/workingDays';
import {
  cancelClientAppointmentWithPolicy,
  evaluateAppointmentPolicy,
  fetchClientAppointments,
  fetchServiceAvailableSlots,
  fetchStudioSchedulePolicies,
  peekCachedClientAppointments,
  rebookMissedDeadlineQueue,
  requestClientRescheduleStrict,
  requestClientSuspendedRenewal,
  rescheduleClientAppointment,
  SchedulingApiError,
} from '../../services/appointmentsService';
import { getPreviewDeferredDueDatesByAppointment } from '../../services/pendenciesService';
import {
  deleteExpiredClientPendency,
  fetchClientPendenciesFast,
  type ClientPendencyFastItem,
} from '../../services/clientPendenciesService';
import { toast } from '../../utils/toastBus';
import { formatDeferredPaymentBadge } from '../../utils/adminPendencies';
import {
  formatDuration,
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type ServicePeriod,
} from '../../utils/catalog';
import {
  APPOINTMENT_STATUS_LABELS,
  BOOKING_ORIGIN_LABELS,
  buildUpcomingDates,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  formatDateBR,
  getLocalIsoDate,
  getManausMinutesNow,
  timeToMinutes,
  type AppointmentRecord,
  type AppointmentStatus,
  type AvailableTimeSlot,
  type BusinessSettingsData,
} from '../../utils/scheduling';
import {
  evaluateLocalAppointmentPolicy,
  formatDeadlineHoursLabel,
  formatToleranceMinutesLabel,
  isAppointmentMissedTimeClientView,
  type AppointmentPolicyEvaluation,
  type StudioSchedulePolicies,
} from '../../utils/studioPolicies';
import { fetchClientLoyaltyAndReviews } from '../../services/loyaltyPrivacyService';
import {
  fetchClientWaitlistEntries,
  leaveClientWaitlist,
  respondClientAttendanceConfirmation,
  triggerBotWorkerSilently,
  WAITLIST_PERIOD_LABELS,
  type WaitlistEntryRecord,
} from '../../services/studioRetentionService';
import type { ClientReviewRecord } from '../../utils/loyaltyPrivacy';
import { PostAppointmentReviewModal } from './PostAppointmentReviewModal';

interface ClientAppointmentsViewProps {
  readonly clientName?: string;
  readonly refreshKey: number;
  readonly focusConfirmAppointmentId?: string | null;
  readonly onConsumeFocusConfirmAppointmentId?: () => void;
  readonly onNewBooking: () => void;
}

type ClientFilterTab = 'proximas' | 'historico' | 'todas';

type SlotPickerMode =
  | { readonly kind: 'reschedule'; readonly appointment: AppointmentRecord }
  | {
      readonly kind: 'missed_time_reschedule';
      readonly appointment: AppointmentRecord;
    }
  | {
      readonly kind: 'late_reschedule';
      readonly appointment: AppointmentRecord;
    }
  | {
      readonly kind: 'queue';
      readonly appointment: AppointmentRecord;
      readonly deadlineNotice?: string;
    };

const PERIOD_TABS: readonly { readonly id: ServicePeriod; readonly label: string }[] = [
  { id: 'morning', label: 'Manhã' },
  { id: 'afternoon', label: 'Tarde' },
  { id: 'night', label: 'Noite' },
];

function statusStyle(status: AppointmentStatus): string {
  switch (status) {
    case 'confirmed':
    case 'in_progress':
      return 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300';
    case 'pending':
      return 'border-mq-gold/50 bg-mq-gold/10 text-mq-gold';
    case 'completed':
      return 'border-mq-border bg-mq-black text-mq-white';
    case 'rescheduled':
      return 'border-sky-400/40 bg-sky-950/35 text-sky-300';
    case 'suspended':
      return 'border-amber-400/60 bg-amber-950/45 text-amber-200';
    case 'missed_deadline':
      return 'border-amber-400/50 bg-amber-950/40 text-amber-200';
    case 'cancelled':
    case 'cancelled_in_time':
    case 'cancelled_after_suspension':
    case 'cancelled_by_admin':
    case 'no_show':
    default:
      return 'border-red-400/40 bg-red-950/35 text-red-300';
  }
}

export function ClientAppointmentsView({
  clientName: _clientName = 'Cliente',
  refreshKey,
  focusConfirmAppointmentId = null,
  onConsumeFocusConfirmAppointmentId,
  onNewBooking,
}: ClientAppointmentsViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const { config: experienceConfig } = useClientExperienceConfig();
  const missedQueueCfg =
    experienceConfig.retention_and_booking_config.missed_deadline_queue;
  const manualBookingCfg =
    experienceConfig.retention_and_booking_config.manual_booking_display;
  const loyaltyAuthorizedFlag =
    experienceConfig.loyalty_config.is_authorized_for_clients;
  const initialCached = useMemo(() => peekCachedClientAppointments(), []);

  const [appointments, setAppointments] = useState<AppointmentRecord[]>(
    () => initialCached?.appointments ?? [],
  );
  const [settings, setSettings] = useState<BusinessSettingsData>(
    () => initialCached?.settings ?? DEFAULT_BUSINESS_SETTINGS,
  );
  const [studioPolicies, setStudioPolicies] =
    useState<StudioSchedulePolicies | null>(null);
  const [clientPendencies, setClientPendencies] = useState<
    ReadonlyMap<string, ClientPendencyFastItem>
  >(() => new Map());
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [filterTab, setFilterTab] = useState<ClientFilterTab>('proximas');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [attendanceBusyId, setAttendanceBusyId] = useState<string | null>(null);
  const [waitlistEntries, setWaitlistEntries] = useState<WaitlistEntryRecord[]>(
    [],
  );
  const [leavingWaitlistId, setLeavingWaitlistId] = useState<string | null>(
    null,
  );
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'warning';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  // Estado local imediato para pedidos pendentes de análise administrativa (cancelamento tardio e reagendamento)
  const [pendingLateCancelIds, setPendingLateCancelIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [pendingRescheduleByApt, setPendingRescheduleByApt] = useState<
    Readonly<Record<string, { readonly date: string; readonly startTime: string }>>
  >({});

  // Modal transparente de confirmação de cancelamento com avaliação dinâmica de política
  const [cancelModalApt, setCancelModalApt] =
    useState<AppointmentRecord | null>(null);
  const [cancelPolicyEval, setCancelPolicyEval] =
    useState<AppointmentPolicyEvaluation | null>(null);
  const [cancelPolicyLoading, setCancelPolicyLoading] =
    useState<boolean>(false);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelSubmitting, setCancelSubmitting] = useState<boolean>(false);

  // Modal de Solicitação de Renovação para agendamento suspenso por atraso
  const [renewalModalApt, setRenewalModalApt] =
    useState<AppointmentRecord | null>(null);
  const [renewalJustification, setRenewalJustification] = useState<string>('');
  const [renewalSubmitting, setRenewalSubmitting] = useState<boolean>(false);

  // Avaliações pós-atendimento concluído
  const [reviews, setReviews] = useState<ClientReviewRecord[]>([]);
  const [reviewModalApt, setReviewModalApt] =
    useState<AppointmentRecord | null>(null);

  // Modal unificado para Reagendamento no Prazo, Reagendamento por Perda de Tempo / Fora do Prazo e Fila
  const [pickerMode, setPickerMode] = useState<SlotPickerMode | null>(null);
  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);
  const [pickerWeekIndex, setPickerWeekIndex] = useState<0 | 1>(0);
  const [pickerDate, setPickerDate] = useState<string>(
    () => upcomingDates[1]?.iso ?? getLocalIsoDate(),
  );
  const [pickerPeriod, setPickerPeriod] = useState<ServicePeriod>('morning');
  const [pickerSlots, setPickerSlots] = useState<AvailableTimeSlot[]>([]);
  const [pickerLoading, setPickerLoading] = useState<boolean>(false);
  const [pickerSelectedSlot, setPickerSelectedSlot] =
    useState<AvailableTimeSlot | null>(null);
  const [pickerClientNote, setPickerClientNote] = useState<string>('');
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [pickerSubmitting, setPickerSubmitting] = useState<boolean>(false);

  const effectiveCancelHours =
    studioPolicies?.cancellationDeadlineHours ?? settings.cancellationLimitHours;
  const effectiveToleranceMinutes =
    studioPolicies?.delayToleranceMinutes ?? settings.lateToleranceMinutes;

  const loadAppointments = useCallback(
    async (options: { forceRefresh?: boolean; silent?: boolean } = {}) => {
      if (!options.silent) setLoading(true);
      try {
        const [res, policies] = await Promise.all([
          fetchClientAppointments({
            forceRefresh: options.forceRefresh,
          }),
          fetchStudioSchedulePolicies({
            forceRefresh: options.forceRefresh,
          }).catch(() => null),
        ]);
        setAppointments(res.appointments);
        setSettings(res.settings);
        if (policies) {
          setStudioPolicies(policies);
        }
      } catch (err) {
        setFeedback({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar suas reservas.',
        });
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const loadClientPendencies = useCallback(async () => {
    try {
      const res = await fetchClientPendenciesFast();
      setClientPendencies(
        new Map(res.items.map((item) => [item.appointmentId, item])),
      );
    } catch {
      // Portal defensivo: sem dados ricos, a agenda continua utilizável.
    }
  }, []);

  const hasLoadedOnceRef = useRef<boolean>(Boolean(initialCached));

  useEffect(() => {
    const needFetch =
      refreshKey > 0 ||
      !hasLoadedOnceRef.current ||
      !isCachedValueFresh('appointments:client');
    if (needFetch) {
      void loadAppointments({
        silent: hasLoadedOnceRef.current && refreshKey === 0,
        forceRefresh: refreshKey > 0,
      }).then(() => {
        hasLoadedOnceRef.current = true;
      });
    } else {
      void fetchStudioSchedulePolicies()
        .then((policies) => setStudioPolicies(policies))
        .catch(() => undefined);
    }
    void fetchClientLoyaltyAndReviews()
      .then((res) => setReviews(res.reviews))
      .catch(() => undefined);
    void fetchClientWaitlistEntries()
      .then((entries) => setWaitlistEntries(entries))
      .catch(() => undefined);
    void loadClientPendencies();

    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('client:appointments') ||
            k.startsWith('appointments:client') ||
            k === 'studio_policies' ||
            k === 'settings' ||
            k.startsWith('settings:'),
        )
      ) {
        void loadAppointments({ forceRefresh: true, silent: true });
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadAppointments, loadClientPendencies, refreshKey]);

  useEffect(() => {
    if (!focusConfirmAppointmentId || appointments.length === 0) return;
    const matched = appointments.find((a) => a.id === focusConfirmAppointmentId);
    if (matched) {
      setFilterTab('proximas');
      onConsumeFocusConfirmAppointmentId?.();
    }
  }, [focusConfirmAppointmentId, appointments, onConsumeFocusConfirmAppointmentId]);

  // Verificação automática e gratuita de atrasos (montagem + 60s enquanto visível)
  useSyncOverdueAppointments({
    enabled: true,
    onSynced: () => {
      void loadAppointments({ forceRefresh: true, silent: true });
    },
  });

  const loadPickerSlots = useCallback(
    async (mode: SlotPickerMode, dateIso: string) => {
      const apt = mode.appointment;
      if (!apt.serviceId) {
        setPickerSlots([]);
        setPickerError(
          'Este agendamento não possui serviço vinculado no catálogo.',
        );
        return;
      }
      setPickerLoading(true);
      setPickerSelectedSlot(null);
      setPickerError(null);
      try {
        const res = await fetchServiceAvailableSlots({
          date: dateIso,
          serviceId: apt.serviceId,
          durationMinutes: apt.durationMinutes,
          excludeAppointmentId: mode.kind === 'reschedule' ? apt.id : undefined,
        });
        setSettings(res.settings);
        const nowIso = getLocalIsoDate();
        const nowMin = getManausMinutesNow();
        const strictlyFutureSlots =
          dateIso === nowIso
            ? res.slots.filter((slot) => timeToMinutes(slot.startTime) > nowMin)
            : res.slots;
        if (res.isClosedDay) {
          setPickerSlots([]);
          setPickerError(res.closedReason ?? CLOSED_DAY_REASON);
          return;
        }
        setPickerSlots(strictlyFutureSlots);
        const firstAvailable = PERIOD_TABS.find((p) =>
          strictlyFutureSlots.some((slot) => slot.period === p.id),
        );
        if (firstAvailable) {
          setPickerPeriod((current) =>
            strictlyFutureSlots.some((slot) => slot.period === current)
              ? current
              : firstAvailable.id,
          );
        }
      } catch (err) {
        setPickerError(
          err instanceof Error
            ? err.message
            : 'Falha ao consultar horários livres.',
        );
        setPickerSlots([]);
      } finally {
        setPickerLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (pickerMode) {
      void loadPickerSlots(pickerMode, pickerDate);
    }
  }, [pickerMode, pickerDate, loadPickerSlots]);

  const openSlotPicker = (mode: SlotPickerMode) => {
    const defaultDate = upcomingDates[1]?.iso ?? getLocalIsoDate();
    setPickerDate(defaultDate);
    setPickerSelectedSlot(null);
    setPickerClientNote('');
    setPickerError(null);
    setPickerMode(mode);
  };

  const todayIso = getLocalIsoDate();

  const summary = useMemo(() => {
    let upcomingCount = 0;
    let totalUpcomingPrice = 0;
    let totalHistoryCount = 0;
    let missedDeadlineCount = 0;
    let suspendedCount = 0;

    for (const item of appointments) {
      if (item.status === 'suspended') {
        suspendedCount += 1;
        upcomingCount += 1;
      } else if (item.status === 'missed_deadline') {
        missedDeadlineCount += 1;
        upcomingCount += 1;
      } else if (
        (item.status === 'pending' ||
          item.status === 'confirmed' ||
          item.status === 'in_progress') &&
        item.scheduledDate >= todayIso
      ) {
        upcomingCount += 1;
        totalUpcomingPrice += item.price;
      } else {
        totalHistoryCount += 1;
      }
    }

    return {
      upcomingCount,
      totalUpcomingPrice,
      totalHistoryCount,
      missedDeadlineCount,
      suspendedCount,
    };
  }, [appointments, todayIso]);

  const filteredAppointments = useMemo(() => {
    return appointments.filter((item) => {
      const missedNow = isAppointmentMissedTimeClientView({
        scheduledDate: item.scheduledDate,
        startTime: item.startTime,
        status: item.status,
        delayToleranceMinutes: effectiveToleranceMinutes,
      });
      const isActiveUpcoming =
        item.status === 'suspended' ||
        item.status === 'missed_deadline' ||
        missedNow ||
        ((item.status === 'pending' ||
          item.status === 'confirmed' ||
          item.status === 'in_progress') &&
          item.scheduledDate >= todayIso);
      if (filterTab === 'proximas') return isActiveUpcoming;
      if (filterTab === 'historico') return !isActiveUpcoming;
      return true;
    });
  }, [appointments, effectiveToleranceMinutes, filterTab, todayIso]);

  const pickerWeekDates = useMemo(
    () => upcomingDates.slice(pickerWeekIndex * 7, pickerWeekIndex * 7 + 7),
    [upcomingDates, pickerWeekIndex],
  );

  const pickerSlotsByPeriod = useMemo(() => {
    const grouped: Record<ServicePeriod, AvailableTimeSlot[]> = {
      morning: [],
      afternoon: [],
      night: [],
    };
    for (const slot of pickerSlots) {
      grouped[slot.period].push(slot);
    }
    return grouped;
  }, [pickerSlots]);

  // Abre modal transparente de cancelamento pré-avaliando a política dinâmica no servidor
  const openCancelPolicyModal = (appointment: AppointmentRecord) => {
    setCancelModalApt(appointment);
    setCancelReason('');
    setCancelPolicyLoading(true);
    setCancelPolicyEval(
      evaluateLocalAppointmentPolicy({
        appointmentId: appointment.id,
        scheduledDate: appointment.scheduledDate,
        startTime: appointment.startTime,
        status: appointment.status,
        policies: studioPolicies ?? {
          timezone: 'America/Manaus',
          cancellationDeadlineHours: effectiveCancelHours,
          delayToleranceMinutes: effectiveToleranceMinutes,
          slotIntervalMinutes: settings.slotIntervalMinutes,
          serverNowLocal: null,
          serverNow: null,
        },
      }),
    );

    void evaluateAppointmentPolicy(appointment.id, appointment)
      .then((evaluated) => {
        setCancelPolicyEval(evaluated);
        setStudioPolicies(evaluated.studioPolicies);
      })
      .catch(() => undefined)
      .finally(() => {
        setCancelPolicyLoading(false);
      });
  };

  // Cancelamento 100% conectado à política dinâmica configurada no Admin
  const handleConfirmCancelWithPolicy = async () => {
    if (!cancelModalApt) return;
    const appointment = cancelModalApt;
    setCancelSubmitting(true);
    setBusyId(appointment.id);
    setFeedback(null);
    try {
      const result = await cancelClientAppointmentWithPolicy(
        appointment.id,
        cancelReason.trim() || 'Cancelamento solicitado pela cliente pelo aplicativo',
      );

      void triggerBotWorkerSilently();
      setCancelModalApt(null);
      setCancelPolicyEval(null);
      setCancelReason('');

      if (result.mode === 'direct_within_deadline' && result.cancelled) {
        setAppointments((prev) =>
          prev.map((row) =>
            row.id === appointment.id
              ? {
                  ...row,
                  status: result.status,
                  cancellationReason:
                    cancelReason.trim() || 'Cancelado dentro do prazo configurado',
                }
              : row,
          ),
        );
        toast.success(
          result.message ||
            `Reserva "${appointment.serviceName}" cancelada dentro do prazo configurado.`,
        );
        setFeedback({
          type: 'success',
          message:
            result.message ||
            `Reserva "${appointment.serviceName}" cancelada dentro do prazo configurado.`,
        });
      } else {
        // Fora do prazo configurado -> mantém o agendamento e aguarda decisão administrativa
        setPendingLateCancelIds((prev) => {
          const next = new Set(prev);
          next.add(appointment.id);
          return next;
        });
        toast.info(result.message);
        setFeedback({
          type: 'warning',
          message: result.message,
        });
      }
      void loadAppointments({ forceRefresh: true, silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível processar o cancelamento da reserva.',
      });
    } finally {
      setCancelSubmitting(false);
      setBusyId(null);
    }
  };

  const handleDeleteExpiredPendency = async (
    appointment: AppointmentRecord,
  ) => {
    setBusyId(appointment.id);
    setFeedback(null);
    try {
      const result = await deleteExpiredClientPendency(appointment.id);
      if (result.deleted) {
        setAppointments((prev) =>
          prev.filter((row) => row.id !== appointment.id),
        );
        void triggerBotWorkerSilently();
        toast.success(result.message);
        setFeedback({ type: 'success', message: result.message });
        void loadAppointments({ forceRefresh: true, silent: true });
        void loadClientPendencies();
      } else {
        setFeedback({
          type: result.code === 'within_deadline' ? 'warning' : 'error',
          message: result.message,
        });
        void loadClientPendencies();
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível excluir esta pendência.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleAttendanceAction = async (
    appointment: AppointmentRecord,
    action: 'confirm' | 'request_reschedule',
  ) => {
    setAttendanceBusyId(appointment.id);
    try {
      const res = await respondClientAttendanceConfirmation(
        appointment.id,
        action,
      );
      setAppointments((prev) =>
        prev.map((row) =>
          row.id === appointment.id
            ? {
                ...row,
                attendanceStatus: res.attendanceStatus,
                attendanceConfirmedAt: res.attendanceConfirmedAt,
              }
            : row,
        ),
      );
      if (action === 'confirm') {
        toast.success(
          `Presença confirmada para ${formatDateBR(appointment.scheduledDate)} às ${appointment.startTime}!`,
        );
      } else {
        toast.info(
          'Solicitação de reagendamento registrada. Escolha o novo horário abaixo.',
        );
        openSlotPicker({ kind: 'reschedule', appointment });
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível registrar sua resposta de presença.',
      );
    } finally {
      setAttendanceBusyId(null);
    }
  };

  const handleLeaveWaitlist = async (entry: WaitlistEntryRecord) => {
    setLeavingWaitlistId(entry.id);
    try {
      await leaveClientWaitlist(entry.id);
      setWaitlistEntries((prev) => prev.filter((item) => item.id !== entry.id));
      toast.success('Você saiu da lista de espera para esta data.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível sair da lista de espera.',
      );
    } finally {
      setLeavingWaitlistId(null);
    }
  };

  // Confirmação do Modal (Fluxo 3: Reagendamento no Prazo OU Fluxo 4: Fila de Prazo Perdido)
  const handleConfirmSlotPicker = async () => {
    if (!pickerMode || !pickerSelectedSlot) return;
    setPickerSubmitting(true);
    setPickerError(null);

    try {
      if (
        pickerMode.kind === 'missed_time_reschedule' ||
        pickerMode.kind === 'late_reschedule'
      ) {
        const res = await requestClientRescheduleStrict({
          appointmentId: pickerMode.appointment.id,
          newDate: pickerDate,
          newStartTime: pickerSelectedSlot.startTime,
          reason:
            pickerMode.kind === 'missed_time_reschedule'
              ? 'Reagendamento solicitado após horário ultrapassado'
              : 'Reagendamento solicitado fora do prazo de antecedência',
          clientNote: pickerClientNote.trim() || undefined,
        });

        void triggerBotWorkerSilently();
        setPickerMode(null);

        if (res.mode === 'direct_rescheduled') {
          toast.success(
            res.message ||
              `Agendamento reagendado para ${formatDateBR(res.requestedDate)} às ${res.requestedStartTime}.`,
          );
          setFeedback({
            type: 'success',
            message:
              res.message ||
              `Agendamento reagendado para ${formatDateBR(res.requestedDate)} às ${res.requestedStartTime}.`,
          });
        } else {
          setPendingRescheduleByApt((prev) => ({
            ...prev,
            [pickerMode.appointment.id]: {
              date: res.requestedDate,
              startTime: res.requestedStartTime,
            },
          }));
          toast.info(res.message);
          setFeedback({
            type: 'warning',
            message: res.message,
          });
        }

        void loadAppointments({ forceRefresh: true, silent: true });
      } else if (pickerMode.kind === 'reschedule') {
        const res = await rescheduleClientAppointment({
          appointmentId: pickerMode.appointment.id,
          serviceId: pickerMode.appointment.serviceId,
          scheduledDate: pickerDate,
          startTime: pickerSelectedSlot.startTime,
          notes: pickerMode.appointment.notes,
        });

        setAppointments((prev) => [
          res.appointment,
          ...prev.map((row) =>
            row.id === res.previousAppointment.id ? res.previousAppointment : row,
          ),
        ]);

        void triggerBotWorkerSilently();

        setPickerMode(null);
        toast.success(
          `Reserva reagendada para ${formatDateBR(res.appointment.scheduledDate)} às ${res.appointment.startTime}. Confirmação enviada via Gmail e Push.`,
        );
        setFeedback({
          type: 'success',
          message: `Reserva reagendada para ${formatDateBR(res.appointment.scheduledDate)} às ${res.appointment.startTime}.`,
        });
      } else {
        const res = await rebookMissedDeadlineQueue({
          previousAppointmentId: pickerMode.appointment.id,
          serviceId: pickerMode.appointment.serviceId,
          scheduledDate: pickerDate,
          startTime: pickerSelectedSlot.startTime,
          notes: pickerMode.appointment.notes,
        });

        setAppointments((prev) => [
          res.appointment,
          ...prev.map((row) =>
            row.id === res.previousAppointment.id ? res.previousAppointment : row,
          ),
        ]);

        void triggerBotWorkerSilently();

        setPickerMode(null);
        toast.success(
          `Nova marcação pela fila confirmada para ${formatDateBR(res.appointment.scheduledDate)} às ${res.appointment.startTime}. Confirmação enviada via Gmail e Push.`,
        );
        setFeedback({
          type: 'success',
          message: `Nova marcação pela fila confirmada para ${formatDateBR(res.appointment.scheduledDate)} às ${res.appointment.startTime}.`,
        });
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir a remarcação.';
      setPickerError(msg);
      if (
        err instanceof SchedulingApiError &&
        (err.code === 'slot_taken' || err.code === 'blocked')
      ) {
        void loadPickerSlots(pickerMode, pickerDate);
      }
    } finally {
      setPickerSubmitting(false);
    }
  };

  const handleSubmitRenewalRequest = async () => {
    if (!renewalModalApt) return;
    setRenewalSubmitting(true);
    setFeedback(null);
    try {
      const createdReq = await requestClientSuspendedRenewal(
        renewalModalApt.id,
        renewalJustification.trim(),
      );

      setAppointments((prev) =>
        prev.map((row) =>
          row.id === renewalModalApt.id
            ? { ...row, renewalRequest: createdReq }
            : row,
        ),
      );

      void triggerBotWorkerSilently();

      setRenewalModalApt(null);
      setRenewalJustification('');
      toast.success(
        'Solicitação de renovação enviada ao estúdio via Gmail e Push!',
      );
      setFeedback({
        type: 'success',
        message:
          'Solicitação de renovação enviada! O estúdio foi notificado via Gmail e Push.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível enviar a solicitação de renovação.',
      });
    } finally {
      setRenewalSubmitting(false);
    }
  };

  if (loading && !hasLoadedOnceRef.current && appointments.length === 0) {
    return (
      <SmartScreenGate isInitialLoading={true} skeleton={<AgendaSkeleton />}>
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="client-appointments-view"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4 lg:p-5"
    >
      {/* Cabeçalho compacto com resumo + filtros sem overflow */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 lg:px-4">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-2.5">
          <div className="w-full min-w-0 md:w-auto">
            <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
              Meus Agendamentos e Reservas
            </h1>
            <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted tabular-nums">
              Ativos: {summary.upcomingCount} · Previsto:{' '}
              <span className="font-semibold text-mq-gold">
                {formatPriceBRL(summary.totalUpcomingPrice)}
              </span>
              {summary.suspendedCount > 0 && (
                <>
                  {' '}
                  ·{' '}
                  <span className="font-semibold text-amber-300">
                    Suspensos: {summary.suspendedCount}
                  </span>
                </>
              )}
              {summary.missedDeadlineCount > 0 && (
                <>
                  {' '}
                  ·{' '}
                  <span className="font-semibold text-amber-300">
                    Fila: {summary.missedDeadlineCount}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex w-full shrink-0 flex-nowrap items-center gap-2 md:w-auto">
            <button
              type="button"
              onClick={() => {
                void loadAppointments({ forceRefresh: true });
              }}
              disabled={loading}
              aria-label="Atualizar reservas"
              className="order-last inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 md:order-first lg:h-10 lg:w-10"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={onNewBooking}
              className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap md:flex-none md:shrink-0 lg:h-10 lg:px-4"
            >
              <CalendarPlus size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Novo agendamento</span>
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Filtrar minhas reservas"
          className="grid grid-cols-3 gap-1.5 sm:inline-flex"
        >
          {(
            [
              { id: 'proximas', label: `Próximas (${summary.upcomingCount})` },
              {
                id: 'historico',
                label: `Histórico (${summary.totalHistoryCount})`,
              },
              { id: 'todas', label: `Todas (${appointments.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filterTab === tab.id}
              onClick={() => setFilterTab(tab.id)}
              className={`inline-flex h-9 items-center justify-center rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                filterTab === tab.id
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {feedback && (
          <div
            role="alert"
            className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : feedback.type === 'warning'
                  ? 'border-amber-400/50 bg-amber-950/40 text-amber-100'
                  : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertCircle
                size={14}
                className="shrink-0 text-red-300"
                aria-hidden="true"
              />
            ) : feedback.type === 'warning' ? (
              <AlertTriangle
                size={14}
                className="shrink-0 text-amber-300"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                size={14}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{feedback.message}</span>
          </div>
        )}
      </div>

      {/* Lista de agendamentos com rolagem interna isolada */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal/40">
        <div className="mq-scroll-isolated min-h-0 flex-1 p-3 lg:p-4">
          {waitlistEntries.length > 0 && (
            <section
              data-testid="client-waitlist-section"
              className="mb-3 rounded-xl border border-mq-gold/45 bg-mq-charcoal p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold tracking-wider text-mq-gold uppercase">
                  Lista de Espera Inteligente ({waitlistEntries.length})
                </p>
                <span className="text-[11px] text-mq-muted">
                  Aviso automático por Gmail e Push
                </span>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {waitlistEntries.map((entry) => (
                  <div
                    key={entry.id}
                    data-testid={`client-waitlist-entry-${entry.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-mq-white">
                        {entry.serviceName}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                        {formatDateBR(entry.desiredDate)} ·{' '}
                        {WAITLIST_PERIOD_LABELS[entry.desiredPeriod]}
                        {entry.status === 'notified' ? ' · Vaga avisada' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={leavingWaitlistId === entry.id}
                      data-testid={`leave-waitlist-btn-${entry.id}`}
                      onClick={() => {
                        void handleLeaveWaitlist(entry);
                      }}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg border border-red-400/40 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-red-300 transition-colors hover:bg-red-950/40 disabled:opacity-50"
                    >
                      {leavingWaitlistId === entry.id
                        ? 'Saindo...'
                        : 'Sair da lista'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {loading ? (
            <div className="flex h-full min-h-[160px] items-center justify-center">
              <p className="text-center text-sm text-mq-muted">
                Carregando suas reservas...
              </p>
            </div>
          ) : filteredAppointments.length === 0 ? (
            <div className="flex h-full min-h-[180px] flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 text-center">
              <p className="font-display text-lg font-semibold text-mq-white">
                Nenhuma reserva encontrada nesta aba.
              </p>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-mq-muted">
                Escolha um serviço e reserve o horário ideal na agenda do estúdio.
              </p>
              <button
                type="button"
                onClick={onNewBooking}
                className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
              >
                <CalendarPlus size={15} aria-hidden="true" />
                <span>Agendar atendimento</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {filteredAppointments.map((item) => {
              const cancelCheck = canClientCancelAppointment(
                item,
                effectiveCancelHours,
              );
              const isMissedTimeNow = isAppointmentMissedTimeClientView({
                scheduledDate: item.scheduledDate,
                startTime: item.startTime,
                status: item.status,
                delayToleranceMinutes: effectiveToleranceMinutes,
              });
              const isActive =
                (item.status === 'pending' || item.status === 'confirmed') &&
                !isMissedTimeNow;
              const isSuspended = item.status === 'suspended';
              const pendency = clientPendencies.get(item.id) ?? null;
              const pendencyActions = pendency?.allowedActions ?? [];
              const isMissedDeadline = item.status === 'missed_deadline';
              const isOverdueActive =
                (item.status === 'pending' || item.status === 'confirmed') &&
                isMissedTimeNow;
              const hasPendingLateCancel = pendingLateCancelIds.has(item.id);
              const pendingResched = pendingRescheduleByApt[item.id] ?? null;
              const isBusy = busyId === item.id;
              const periodLabel =
                SERVICE_PERIOD_LABELS[
                  item.period ?? derivePeriodFromTime(item.startTime)
                ];

              return (
                <article
                  key={item.id}
                  data-testid={`client-appointment-${item.id}`}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 transition-colors hover:border-mq-gold/45"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h2 className="truncate font-display text-base font-semibold text-mq-white">
                            {item.serviceName}
                          </h2>
                          {item.bookingOrigin && item.bookingOrigin !== 'standard' && (
                            isManualBookingOrigin(item.bookingOrigin) ? (
                              manualBookingCfg.show_origin_badge_to_client ? (
                                <span
                                  data-testid={`client-manual-origin-badge-${item.id}`}
                                  className="rounded border border-mq-gold/40 bg-mq-black px-1.5 py-0.5 text-[10px] font-medium text-mq-gold"
                                >
                                  {manualBookingCfg.badge_label ||
                                    BOOKING_ORIGIN_LABELS[item.bookingOrigin]}
                                </span>
                              ) : null
                            ) : (
                              <span className="rounded border border-mq-gold/40 bg-mq-black px-1.5 py-0.5 text-[10px] font-medium text-mq-gold">
                                {BOOKING_ORIGIN_LABELS[item.bookingOrigin]}
                              </span>
                            )
                          )}
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-mq-muted tabular-nums">
                          <span>{formatDateBR(item.scheduledDate)}</span>
                          <span>·</span>
                          <span>{periodLabel}</span>
                          <span>·</span>
                          <span className="text-mq-white">
                            {item.startTime}–{item.endTime}
                          </span>
                        </p>
                        {item.bookingCode && (
                          <p className="mt-0.5 font-mono text-[11px] text-mq-gold/85 tabular-nums">
                            Código: {item.bookingCode}
                          </p>
                        )}
                        {item.rescheduledFromId && (
                          <p
                            data-testid={`client-rescheduled-badge-${item.id}`}
                            className="mt-1 inline-flex items-center gap-1 rounded border border-sky-400/45 bg-sky-950/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-200 tabular-nums"
                          >
                            <CalendarClock size={11} aria-hidden="true" />
                            <span>
                              {item.previousAppointmentDate &&
                              item.previousStartTime
                                ? `Reagendado de ${formatDateBR(item.previousAppointmentDate)} às ${item.previousStartTime.slice(0, 5)}`
                                : 'Reagendado'}
                            </span>
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span
                          className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${statusStyle(item.status)}`}
                        >
                          {APPOINTMENT_STATUS_LABELS[item.status]}
                        </span>
                        {isActive &&
                          item.attendanceStatus === 'confirmed_by_client' && (
                            <span
                              data-testid={`attendance-confirmed-badge-${item.id}`}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/45 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                            >
                              <CheckCircle2 size={11} aria-hidden="true" />
                              <span>Presença Confirmada</span>
                            </span>
                          )}
                        {isActive &&
                          item.attendanceStatus === 'reschedule_requested' && (
                            <span
                              data-testid={`attendance-reschedule-badge-${item.id}`}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-950/40 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                            >
                              <AlertTriangle size={11} aria-hidden="true" />
                              <span>Reagendamento Solicitado</span>
                            </span>
                          )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-mono text-mq-muted tabular-nums">
                        <Clock size={12} aria-hidden="true" />
                        {formatDuration(item.durationMinutes)}
                      </span>
                      <span className="font-mono text-sm font-bold text-mq-gold tabular-nums">
                        {formatPriceBRL(item.price)}
                      </span>
                    </div>

                    {(() => {
                      const deferredDue =
                        item.paymentDueDate ??
                        (import.meta.env.DEV
                          ? getPreviewDeferredDueDatesByAppointment().get(item.id)
                              ?.dueDate ?? null
                          : null);
                      const badge = formatDeferredPaymentBadge(deferredDue);
                      return badge ? (
                        <div
                          data-testid={`client-deferred-badge-${item.id}`}
                          className="flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-950/35 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200"
                        >
                          <Clock size={12} className="shrink-0 text-amber-300" aria-hidden="true" />
                          <span>{badge}</span>
                        </div>
                      ) : null;
                    })()}

                    {isManualBookingOrigin(item.bookingOrigin) &&
                      (manualBookingCfg.show_late_tolerance_notice ||
                        manualBookingCfg.custom_notice_text.trim().length > 0) && (
                        <div
                          data-testid={`client-manual-notice-${item.id}`}
                          className="rounded-lg border border-mq-gold/35 bg-mq-black/80 px-2.5 py-1.5 text-[11px] leading-relaxed text-mq-muted"
                        >
                          {manualBookingCfg.custom_notice_text.trim() ? (
                            <p className="text-mq-white/85">
                              {manualBookingCfg.custom_notice_text}
                            </p>
                          ) : null}
                          {manualBookingCfg.show_late_tolerance_notice && (
                            <p className="mt-0.5 text-[10px] text-mq-gold/90">
                              Tolerância máxima de atraso: {formatToleranceMinutesLabel(effectiveToleranceMinutes)}.
                            </p>
                          )}
                        </div>
                      )}

                    {item.notes && (
                      <p className="text-xs leading-relaxed text-mq-muted">
                        Obs.: {item.notes}
                      </p>
                    )}

                    {item.cancellationReason && (
                      <p className="text-[11px] leading-relaxed text-red-200/85">
                        Registro: {item.cancellationReason}
                      </p>
                    )}
                  </div>

                  {/* Ações dinâmicas conforme a política configurada no Admin */}
                  {isActive && (
                    <div className="space-y-2 border-t border-mq-border pt-3">
                      {hasPendingLateCancel && (
                        <p
                          data-testid={`pending-late-cancel-badge-${item.id}`}
                          className="flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-950/40 px-2.5 py-1.5 text-[11px] font-medium leading-relaxed text-amber-100"
                        >
                          <Clock
                            size={13}
                            className="mt-0.5 shrink-0 text-amber-300"
                            aria-hidden="true"
                          />
                          <span>
                            Solicitação de cancelamento fora do prazo enviada — aguardando decisão da administração.
                          </span>
                        </p>
                      )}

                      {pendingResched && (
                        <p
                          data-testid={`pending-reschedule-badge-${item.id}`}
                          className="flex items-start gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-gold/10 px-2.5 py-1.5 text-[11px] font-medium leading-relaxed text-mq-gold"
                        >
                          <CalendarClock
                            size={13}
                            className="mt-0.5 shrink-0 text-mq-gold"
                            aria-hidden="true"
                          />
                          <span>
                            Reagendamento solicitado para {formatDateBR(pendingResched.date)} às {pendingResched.startTime} — aguardando aprovação da administração.
                          </span>
                        </p>
                      )}

                      {!cancelCheck.allowed && !hasPendingLateCancel && (
                        <p
                          data-testid={`outside-deadline-policy-notice-${item.id}`}
                          className="flex items-start gap-1.5 rounded-lg border border-amber-400/35 bg-amber-950/30 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200"
                        >
                          <AlertTriangle
                            size={13}
                            className="mt-0.5 shrink-0 text-amber-300"
                            aria-hidden="true"
                          />
                          <span>
                            Prazo configurado de {formatDeadlineHoursLabel(effectiveCancelHours)} de antecedência encerrado. Cancelamentos ou reagendamentos agora passam pela análise da administração.
                          </span>
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {item.attendanceStatus !== 'confirmed_by_client' && (
                          <button
                            type="button"
                            disabled={
                              isBusy || attendanceBusyId === item.id
                            }
                            data-testid={`confirm-attendance-btn-${item.id}`}
                            onClick={() => {
                              void handleAttendanceAction(item, 'confirm');
                            }}
                            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/60 bg-emerald-950/35 px-3 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-900/55 disabled:opacity-45"
                          >
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>
                              {attendanceBusyId === item.id
                                ? 'Confirmando...'
                                : 'Confirmar presença'}
                            </span>
                          </button>
                        )}

                        {cancelCheck.allowed ? (
                          <button
                            type="button"
                            disabled={
                              isBusy || attendanceBusyId === item.id
                            }
                            data-testid={`reschedule-btn-${item.id}`}
                            onClick={() => {
                              if (
                                item.attendanceStatus !== 'reschedule_requested'
                              ) {
                                void handleAttendanceAction(
                                  item,
                                  'request_reschedule',
                                );
                              } else {
                                openSlotPicker({
                                  kind: 'reschedule',
                                  appointment: item,
                                });
                              }
                            }}
                            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
                          >
                            <CalendarClock size={14} aria-hidden="true" />
                            <span>Preciso reagendar</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`request-late-reschedule-btn-${item.id}`}
                            onClick={() =>
                              openSlotPicker({
                                kind: 'late_reschedule',
                                appointment: item,
                              })
                            }
                            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
                          >
                            <CalendarClock size={14} aria-hidden="true" />
                            <span>Solicitar Reagendamento</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid={`cancel-btn-${item.id}`}
                          onClick={() => {
                            openCancelPolicyModal(item);
                          }}
                          className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:opacity-45 ${
                            cancelCheck.allowed
                              ? 'border-red-400/45 bg-mq-black text-red-300 hover:border-red-400 hover:bg-red-950/40'
                              : 'border-amber-400/55 bg-amber-950/35 text-amber-200 hover:border-amber-300 hover:bg-amber-950/60'
                          }`}
                        >
                          <XCircle size={14} aria-hidden="true" />
                          <span>
                            {isBusy
                              ? 'Processando...'
                              : cancelCheck.allowed
                                ? 'Cancelar reserva'
                                : 'Cancelar (fora do prazo)'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Horário ultrapassado para agendamento confirmado/pendente (tolerância excedida) */}
                  {isOverdueActive && (
                    <div
                      data-testid={`missed-time-section-${item.id}`}
                      className="space-y-2.5 border-t border-amber-400/45 pt-3"
                    >
                      <div
                        data-testid={`missed-time-badge-${item.id}`}
                        className="rounded-lg border border-amber-400/50 bg-amber-950/35 px-3 py-2.5 text-xs leading-relaxed text-amber-100"
                      >
                        <p className="flex items-center gap-1.5 font-semibold text-amber-200">
                          <AlertTriangle
                            size={14}
                            className="shrink-0 text-amber-300"
                            aria-hidden="true"
                          />
                          <span>
                            Horário ultrapassado - disponível para solicitar reagendamento
                          </span>
                        </p>
                        {pendingResched ? (
                          <p className="mt-1 text-[11px] text-mq-gold">
                            Solicitação enviada para {formatDateBR(pendingResched.date)} às {pendingResched.startTime} — aguardando aprovação da administração.
                          </p>
                        ) : (
                          <p className="mt-1 text-[11px] text-amber-100/90">
                            A tolerância de{' '}
                            <strong className="text-mq-gold">
                              {formatToleranceMinutesLabel(effectiveToleranceMinutes)}
                            </strong>{' '}
                            foi ultrapassada. Escolha uma nova data e horário futuros para análise da administração.
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          data-testid={`request-missed-reschedule-btn-${item.id}`}
                          onClick={() =>
                            openSlotPicker({
                              kind: 'missed_time_reschedule',
                              appointment: item,
                            })
                          }
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
                        >
                          <CalendarClock size={14} aria-hidden="true" />
                          <span>Solicitar Reagendamento</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {isSuspended && (
                    <div
                      data-testid={`suspended-banner-${item.id}`}
                      className="space-y-2.5 border-t border-amber-400/45 pt-3"
                    >
                      <div
                        data-testid={`missed-time-badge-${item.id}`}
                        className="rounded-lg border border-amber-400/50 bg-amber-950/35 px-3 py-2.5 text-xs leading-relaxed text-amber-100"
                      >
                        <p className="flex items-center gap-1.5 font-semibold text-amber-200">
                          <AlertTriangle
                            size={14}
                            className="shrink-0 text-amber-300"
                            aria-hidden="true"
                          />
                          <span>
                            Horário ultrapassado - disponível para solicitar reagendamento
                          </span>
                        </p>
                        {pendingResched ? (
                          <p className="mt-1 text-[11px] text-mq-gold">
                            Reagendamento solicitado para {formatDateBR(pendingResched.date)} às {pendingResched.startTime} — aguardando aprovação da administração.
                          </p>
                        ) : item.renewalRequest?.status === 'require_new_booking' ? (
                          <p className="mt-1 text-[11px] text-amber-100/90">
                            O estúdio solicitou que você faça um novo agendamento em
                            outro horário disponível. Ao confirmar o novo horário, esta
                            reserva suspensa será encerrada automaticamente.
                            {item.renewalRequest.adminNote
                              ? ` Observação: ${item.renewalRequest.adminNote}`
                              : ''}
                          </p>
                        ) : item.renewalRequest?.status === 'pending' ? (
                          <p className="mt-1 text-[11px] text-amber-100/90">
                            Solicitação em análise pela administração — você receberá o
                            retorno automaticamente via Gmail e Push.
                          </p>
                        ) : (
                          <p className="mt-1 text-[11px] text-amber-100/90">
                            A tolerância configurada de{' '}
                            <strong className="text-mq-gold">
                              {formatToleranceMinutesLabel(effectiveToleranceMinutes)}
                            </strong>{' '}
                            foi excedida. Você pode solicitar reagendamento escolhendo
                            uma nova data e horário futuros.
                          </p>
                        )}
                      </div>

                      {pendency && (
                        <div
                          data-testid={`suspended-pendency-panel-${item.id}`}
                          className="space-y-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 text-xs leading-relaxed text-mq-muted"
                        >
                          <p>{pendency.statusMessage}</p>
                          {pendencyActions.includes('delete') &&
                            !pendencyActions.includes('reschedule') &&
                            !pendencyActions.includes('cancel') && (
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`suspended-delete-expired-btn-${item.id}`}
                                  onClick={() => {
                                    void handleDeleteExpiredPendency(item);
                                  }}
                                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-red-400/55 bg-red-950/35 px-3.5 text-xs font-semibold text-red-200 transition-colors hover:border-red-400 hover:bg-red-950/60 disabled:opacity-45"
                                >
                                  <Trash2 size={14} aria-hidden="true" />
                                  <span>
                                    {isBusy
                                      ? 'Excluindo...'
                                      : 'Excluir pendência expirada'}
                                  </span>
                                </button>
                              </div>
                            )}
                          {(pendencyActions.includes('reschedule') ||
                            pendencyActions.includes('cancel')) && (
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              {pendencyActions.includes('reschedule') && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`suspended-reschedule-btn-${item.id}`}
                                  onClick={() =>
                                    openSlotPicker({
                                      kind: 'reschedule',
                                      appointment: item,
                                    })
                                  }
                                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
                                >
                                  <CalendarClock size={14} aria-hidden="true" />
                                  <span>Reagendar no prazo</span>
                                </button>
                              )}
                              {pendencyActions.includes('cancel') && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`suspended-cancel-btn-${item.id}`}
                                  onClick={() => {
                                    openCancelPolicyModal(item);
                                  }}
                                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-red-400/45 bg-mq-black px-3 text-xs font-semibold text-red-300 transition-colors hover:border-red-400 hover:bg-red-950/40 disabled:opacity-45"
                                >
                                  <XCircle size={14} aria-hidden="true" />
                                  <span>Cancelar no prazo</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {item.renewalRequest?.status === 'require_new_booking' ? (
                          <button
                            type="button"
                            data-testid={`suspended-new-booking-btn-${item.id}`}
                            onClick={onNewBooking}
                            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                          >
                            <CalendarPlus size={14} aria-hidden="true" />
                            <span>Fazer Novo Agendamento</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={onNewBooking}
                              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
                            >
                              <CalendarPlus size={14} aria-hidden="true" />
                              <span>Fazer Novo Agendamento</span>
                            </button>
                            <button
                              type="button"
                              data-testid={`request-missed-reschedule-btn-${item.id}`}
                              onClick={() =>
                                openSlotPicker({
                                  kind: 'missed_time_reschedule',
                                  appointment: item,
                                })
                              }
                              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                            >
                              <CalendarClock size={14} aria-hidden="true" />
                              <span>Solicitar Reagendamento</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {isMissedDeadline && (
                    <div className="space-y-2 border-t border-amber-400/35 pt-3">
                      <div
                        data-testid={`missed-time-badge-${item.id}`}
                        className="rounded-lg border border-amber-400/40 bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-100"
                      >
                        <p className="font-semibold text-amber-200">
                          Horário ultrapassado - disponível para solicitar reagendamento
                        </p>
                        <p className="mt-0.5 text-amber-100/90">
                          {pendingResched
                            ? `Reagendamento solicitado para ${formatDateBR(pendingResched.date)} às ${pendingResched.startTime} — aguardando aprovação da administração.`
                            : missedQueueCfg.banner_message ||
                              'Selecione uma nova data e horário futuros para solicitar seu reagendamento.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={onNewBooking}
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
                        >
                          <CalendarPlus size={14} aria-hidden="true" />
                          <span>Novo agendamento</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`request-missed-reschedule-btn-${item.id}`}
                          onClick={() =>
                            openSlotPicker({
                              kind: 'missed_time_reschedule',
                              appointment: item,
                            })
                          }
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                        >
                          <CalendarClock size={14} aria-hidden="true" />
                          <span>Solicitar Reagendamento</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {item.status === 'completed' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mq-gold/30 pt-3">
                      <span className="text-[11px] text-mq-muted">
                        {loyaltyAuthorizedFlag
                          ? 'Atendimento concluído · Carimbo fidelidade contabilizado'
                          : 'Atendimento concluído · Avalie sua experiência no estúdio'}
                      </span>
                      <button
                        type="button"
                        data-testid={`appointments-rate-btn-${item.id}`}
                        onClick={() => setReviewModalApt(item)}
                        className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                      >
                        <Star
                          size={14}
                          className={
                            reviews.some((r) => r.appointmentId === item.id)
                              ? 'fill-mq-gold'
                              : ''
                          }
                          aria-hidden="true"
                        />
                        <span>
                          {reviews.some((r) => r.appointmentId === item.id)
                            ? `Avaliado (${reviews.find((r) => r.appointmentId === item.id)?.rating}/5)`
                            : 'Avaliar atendimento'}
                        </span>
                      </button>
                    </div>
                  )}

                  {(item.status === 'cancelled' ||
                    item.status === 'cancelled_in_time' ||
                    item.status === 'cancelled_by_admin' ||
                    item.status === 'cancelled_after_suspension' ||
                    item.status === 'no_show' ||
                    item.status === 'rescheduled') && (
                    <div
                      data-testid={`client-status-actions-${item.id}`}
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-mq-border pt-3"
                    >
                      <span className="text-[11px] text-mq-muted">
                        Status atualizado pelo estúdio · Nova marcação liberada
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid={`request-new-booking-btn-${item.id}`}
                          onClick={onNewBooking}
                          className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                        >
                          <CalendarPlus size={14} aria-hidden="true" />
                          <span>Solicitar Novo Agendamento</span>
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
            </div>
          )}
        </div>
      </div>

      {/* Modal de Reagendamento no Prazo (Fluxo 3) / Nova Reserva pela Fila (Fluxo 4) */}
      {pickerMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            pickerMode.kind === 'reschedule'
              ? 'Reagendar atendimento no prazo'
              : 'Perda de prazo e nova reserva na fila'
          }
          data-testid={`slot-picker-modal-${pickerMode.kind}`}
          className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs ${
            isDesktop ? 'lg:p-6' : ''
          }`}
          onClick={(event) => {
            if (event.target === event.currentTarget && !pickerSubmitting) {
              setPickerMode(null);
            }
          }}
        >
          <div
            className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-3xl' : 'max-w-lg'
            }`}
          >
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                  {pickerMode.kind === 'reschedule'
                    ? 'Reagendamento no prazo'
                    : pickerMode.kind === 'missed_time_reschedule'
                      ? 'Solicitar Reagendamento · Horário ultrapassado'
                      : pickerMode.kind === 'late_reschedule'
                        ? `Solicitar Reagendamento · Fora do prazo (${formatDeadlineHoursLabel(effectiveCancelHours)})`
                        : 'Perda de prazo · Fila de reagendamento'}
                </p>
                <h2 className="mt-0.5 truncate font-display text-lg font-semibold text-mq-white">
                  {pickerMode.appointment.serviceName}
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                  Horário anterior: {formatDateBR(pickerMode.appointment.scheduledDate)} às{' '}
                  {pickerMode.appointment.startTime}
                  {pickerMode.appointment.bookingCode
                    ? ` · ${pickerMode.appointment.bookingCode}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                disabled={pickerSubmitting}
                onClick={() => setPickerMode(null)}
                aria-label="Fechar modal"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4">
              {(pickerMode.kind === 'missed_time_reschedule' ||
                pickerMode.kind === 'late_reschedule') && (
                <div className="rounded-lg border border-amber-400/45 bg-amber-950/35 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
                  <p className="flex items-center gap-1.5 font-semibold text-amber-200">
                    <AlertTriangle size={14} aria-hidden="true" />
                    {pickerMode.kind === 'missed_time_reschedule'
                      ? 'Escolha uma nova data e horário futuros'
                      : `Fora do prazo de ${formatDeadlineHoursLabel(effectiveCancelHours)}`}
                  </p>
                  <p className="mt-1">
                    {pickerMode.kind === 'missed_time_reschedule'
                      ? `O horário original já ultrapassou a tolerância de ${formatToleranceMinutesLabel(effectiveToleranceMinutes)}. Sua solicitação de reagendamento será enviada para análise e aprovação da administração.`
                      : `Como faltam menos de ${formatDeadlineHoursLabel(effectiveCancelHours)} para o atendimento, sua solicitação de reagendamento será enviada para aprovação da administração.`}
                  </p>
                </div>
              )}

              {pickerMode.kind === 'queue' && (
                <div className="rounded-lg border border-amber-400/45 bg-amber-950/35 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
                  <p className="flex items-center gap-1.5 font-semibold text-amber-200">
                    <AlertTriangle size={14} aria-hidden="true" />
                    {missedQueueCfg.banner_title ||
                      `Prazo configurado encerrado (${formatDeadlineHoursLabel(effectiveCancelHours)})`}
                  </p>
                  <p className="mt-1">
                    {pickerMode.deadlineNotice ??
                      missedQueueCfg.banner_message ??
                      'Selecione abaixo uma nova data e horário livres para formalizar sua remarcação.'}
                  </p>
                </div>
              )}

              {pickerError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{pickerError}</span>
                </div>
              )}

              {/* Data */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
                    <CalendarDays size={14} className="text-mq-gold" aria-hidden="true" />
                    Escolha a nova data
                  </span>
                  <input
                    type="date"
                    aria-label="Nova data"
                    min={getLocalIsoDate()}
                    value={pickerDate}
                    onChange={(event) => {
                      if (event.target.value) setPickerDate(event.target.value);
                    }}
                    className="h-9 rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={pickerWeekIndex === 0}
                    onClick={() => setPickerWeekIndex(0)}
                    aria-label="Semana anterior"
                    className="flex h-11 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                  <div className="grid flex-1 grid-cols-7 gap-1">
                    {pickerWeekDates.map((d) => (
                      <button
                        key={d.iso}
                        type="button"
                        onClick={() => setPickerDate(d.iso)}
                        className={`flex h-11 flex-col items-center justify-center rounded-lg border px-1 text-center transition-colors ${
                          d.iso === pickerDate
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/55 hover:text-mq-white'
                        }`}
                      >
                        <span className="text-[9px] font-semibold uppercase">
                          {d.weekday.slice(0, 3)}
                        </span>
                        <span className="font-mono text-[11px] font-bold tabular-nums">
                          {d.dayLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={pickerWeekIndex === 1}
                    onClick={() => setPickerWeekIndex(1)}
                    aria-label="Próxima semana"
                    className="flex h-11 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Turnos */}
              <div className="grid grid-cols-3 gap-2">
                {PERIOD_TABS.map((p) => {
                  const count = pickerSlotsByPeriod[p.id].length;
                  const active = pickerPeriod === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPickerPeriod(p.id)}
                      className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors ${
                        active
                          ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      {p.id === 'morning' && <Sun size={13} aria-hidden="true" />}
                      {p.id === 'afternoon' && <Sunset size={13} aria-hidden="true" />}
                      {p.id === 'night' && <Moon size={13} aria-hidden="true" />}
                      <span>{p.label}</span>
                      <span className="font-mono text-[10px] opacity-80">({count})</span>
                    </button>
                  );
                })}
              </div>

              {/* Slots livres */}
              <div>
                {pickerLoading ? (
                  <p className="py-6 text-center text-xs text-mq-muted">
                    Buscando horários disponíveis...
                  </p>
                ) : pickerSlotsByPeriod[pickerPeriod].length === 0 ? (
                  <p className="rounded-lg border border-dashed border-mq-border bg-mq-black/50 py-6 text-center text-xs text-mq-muted">
                    Nenhum horário livre neste turno em {formatDateBR(pickerDate)}.
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {pickerSlotsByPeriod[pickerPeriod].map((slot) => {
                      const selected =
                        pickerSelectedSlot?.startTime === slot.startTime;
                      return (
                        <button
                          key={`${slot.period}-${slot.startTime}`}
                          type="button"
                          data-testid={`picker-slot-${slot.startTime}`}
                          onClick={() => setPickerSelectedSlot(slot)}
                          className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border px-2 font-mono transition-colors tabular-nums ${
                            selected
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60'
                          }`}
                        >
                          <span className="text-xs font-bold">{slot.startTime}</span>
                          <span className="text-[10px] opacity-80">
                            até {slot.endTime}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {(pickerMode.kind === 'missed_time_reschedule' ||
                pickerMode.kind === 'late_reschedule') && (
                <div>
                  <label
                    htmlFor="picker-reschedule-note"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Observação ou justificativa (opcional)
                  </label>
                  <textarea
                    id="picker-reschedule-note"
                    rows={2}
                    maxLength={260}
                    value={pickerClientNote}
                    onChange={(event) => setPickerClientNote(event.target.value)}
                    placeholder="Ex.: Tive um imprevisto no horário e gostaria de remarcar..."
                    className="mt-1 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>
              )}
            </div>

            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3">
              <button
                type="button"
                disabled={pickerSubmitting}
                onClick={() => setPickerMode(null)}
                className="inline-flex min-h-[42px] items-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!pickerSelectedSlot || pickerSubmitting}
                data-testid="confirm-slot-picker-btn"
                onClick={() => {
                  void handleConfirmSlotPicker();
                }}
                className="inline-flex min-h-[42px] items-center rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
              >
                {pickerSubmitting
                  ? 'Enviando...'
                  : pickerMode.kind === 'reschedule'
                    ? 'Confirmar reagendamento'
                    : pickerMode.kind === 'missed_time_reschedule' ||
                        pickerMode.kind === 'late_reschedule'
                      ? 'Enviar solicitação de reagendamento'
                      : 'Confirmar nova marcação na fila'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal Transparente de Confirmação de Cancelamento (Política Dinâmica do Admin) */}
      {cancelModalApt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar cancelamento do agendamento"
          data-testid="cancel-policy-modal"
          className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs ${
            isDesktop ? 'lg:p-6' : ''
          }`}
          onClick={(event) => {
            if (event.target === event.currentTarget && !cancelSubmitting) {
              setCancelModalApt(null);
            }
          }}
        >
          <div
            className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-lg' : 'max-w-md'
            }`}
          >
            <header className="flex items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                  Política de Cancelamento ({formatDeadlineHoursLabel(cancelPolicyEval?.cancellationDeadlineHours ?? effectiveCancelHours)})
                </p>
                <h2 className="mt-0.5 truncate font-display text-lg font-semibold text-mq-white">
                  {cancelPolicyEval?.canClientCancelDirectly
                    ? 'Cancelar Agendamento'
                    : 'Solicitar Cancelamento'}
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                  {cancelModalApt.serviceName} ·{' '}
                  {formatDateBR(cancelModalApt.scheduledDate)} às{' '}
                  {cancelModalApt.startTime}
                </p>
              </div>
              <button
                type="button"
                disabled={cancelSubmitting}
                onClick={() => setCancelModalApt(null)}
                aria-label="Fechar modal de cancelamento"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="space-y-3 p-4">
              {cancelPolicyLoading ? (
                <p className="py-2 text-xs text-mq-muted">
                  Verificando prazo configurado pelo estúdio...
                </p>
              ) : (
                <div
                  data-testid="cancel-policy-evaluation-box"
                  className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                    cancelPolicyEval?.canClientCancelDirectly
                      ? 'border-emerald-500/45 bg-emerald-950/30 text-emerald-100'
                      : 'border-amber-400/50 bg-amber-950/35 text-amber-100'
                  }`}
                >
                  <p className="flex items-center gap-1.5 font-semibold">
                    {cancelPolicyEval?.canClientCancelDirectly ? (
                      <CheckCircle2 size={14} className="shrink-0 text-emerald-300" aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={14} className="shrink-0 text-amber-300" aria-hidden="true" />
                    )}
                    <span>
                      {cancelPolicyEval?.canClientCancelDirectly
                        ? 'Cancelamento direto liberado'
                        : 'Fora do prazo configurado — análise da administração'}
                    </span>
                  </p>
                  <p className="mt-1 opacity-90">
                    {cancelPolicyEval?.policySummaryMessage}
                  </p>
                </div>
              )}

              <div>
                <label
                  htmlFor="cancel-policy-reason-input"
                  className="block text-xs font-medium text-mq-white"
                >
                  Motivo do cancelamento (opcional)
                </label>
                <textarea
                  id="cancel-policy-reason-input"
                  rows={2}
                  maxLength={260}
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder="Informe brevemente o motivo, se desejar..."
                  className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>
            </div>

            <footer className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3">
              <button
                type="button"
                disabled={cancelSubmitting}
                onClick={() => setCancelModalApt(null)}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={cancelSubmitting || cancelPolicyLoading}
                data-testid="confirm-cancel-policy-btn"
                onClick={() => {
                  void handleConfirmCancelWithPolicy();
                }}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-4 text-xs font-bold transition-opacity hover:opacity-90 disabled:opacity-50 ${
                  cancelPolicyEval?.canClientCancelDirectly
                    ? 'bg-red-500 text-white'
                    : 'bg-mq-gold text-mq-black'
                }`}
              >
                <XCircle size={14} aria-hidden="true" />
                <span>
                  {cancelSubmitting
                    ? 'Processando...'
                    : cancelPolicyEval?.canClientCancelDirectly
                      ? 'Confirmar cancelamento'
                      : 'Enviar para análise'}
                </span>
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Solicitação de Renovação de Agendamento Suspenso */}
      {renewalModalApt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Solicitar renovação de agendamento suspenso"
          data-testid="renewal-request-modal"
          className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs ${
            isDesktop ? 'lg:p-6' : ''
          }`}
          onClick={(event) => {
            if (event.target === event.currentTarget && !renewalSubmitting) {
              setRenewalModalApt(null);
            }
          }}
        >
          <div
            className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-xl' : 'max-w-md'
            }`}
          >
            <header className="flex items-start justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-wider text-amber-300 uppercase">
                  Agendamento Suspenso por Atraso
                </p>
                <h2 className="mt-0.5 truncate font-display text-lg font-semibold text-mq-white">
                  Solicitar Renovação
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                  {renewalModalApt.serviceName} ·{' '}
                  {formatDateBR(renewalModalApt.scheduledDate)} às{' '}
                  {renewalModalApt.startTime}
                </p>
              </div>
              <button
                type="button"
                disabled={renewalSubmitting}
                onClick={() => setRenewalModalApt(null)}
                aria-label="Fechar modal de renovação"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="space-y-3 p-4">
              <p className="text-xs leading-relaxed text-mq-muted">
                Explique brevemente o ocorrido (opcional). A equipe avaliará a
                possibilidade de reagendar ainda hoje ou liberar um novo agendamento.
              </p>

              <div>
                <label
                  htmlFor="renewal-justification-input"
                  className="block text-xs font-medium text-mq-white"
                >
                  Justificativa do atraso (opcional)
                </label>
                <textarea
                  id="renewal-justification-input"
                  rows={3}
                  maxLength={300}
                  value={renewalJustification}
                  onChange={(event) => setRenewalJustification(event.target.value)}
                  placeholder="Ex.: Trânsito intenso na avenida, chego em 10 minutos..."
                  className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>
            </div>

            <footer className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3">
              <button
                type="button"
                disabled={renewalSubmitting}
                onClick={() => setRenewalModalApt(null)}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border bg-mq-charcoal px-4 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={renewalSubmitting}
                data-testid="confirm-renewal-request-btn"
                onClick={() => {
                  void handleSubmitRenewalRequest();
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Send size={13} aria-hidden="true" />
                <span>
                  {renewalSubmitting ? 'Enviando...' : 'Enviar solicitação'}
                </span>
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Avaliação Pós-Atendimento (1 a 5 estrelas + depoimento opcional) */}
      <PostAppointmentReviewModal
        key={reviewModalApt?.id ?? 'closed'}
        open={Boolean(reviewModalApt)}
        appointment={
          reviewModalApt
            ? {
                id: reviewModalApt.id,
                serviceName: reviewModalApt.serviceName,
                scheduledDate: reviewModalApt.scheduledDate,
              }
            : null
        }
        existingReview={
          reviewModalApt
            ? reviews.find((r) => r.appointmentId === reviewModalApt.id) ?? null
            : null
        }
        onSubmitted={(savedReview) => {
          setReviews((prev) => [
            savedReview,
            ...prev.filter((r) => r.appointmentId !== savedReview.appointmentId),
          ]);
        }}
        onClose={() => setReviewModalApt(null)}
      />
    </div>
  );
}
