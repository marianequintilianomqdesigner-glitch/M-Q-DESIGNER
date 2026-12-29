import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AgendaSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { MQ_REALTIME_DOMAIN_EVENT } from '../../hooks/useSmartRealtimeSync';
import { isCachedValueFresh } from '../../utils/queryCache';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  BellRing,
  CalendarClock,
  CalendarDays,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  LayoutGrid,
  List,
  Loader2,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sun,
  Sunset,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  triggerFinancialRefresh,
  useFinancialSync,
} from '../../hooks/useFinancialSync';
import { useStudioClock } from '../../hooks/useStudioClock';
import { useSyncOverdueAppointments } from '../../hooks/useSyncOverdueAppointments';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  createAdminAppointment,
  createAdminPreRegisteredClient,
  createAdminPreRegistrationToken,
  decideAdminRenewalRequest,
  deleteAdminAppointmentStrict,
  fetchAdminAppointmentReminderPayload,
  fetchAdminAppointments,
  peekCachedAdminAppointments,
  updateAdminAppointment,
  type AdminClientOption,
  type AdminServiceOption,
} from '../../services/appointmentsService';
import { triggerGmailPushBotEvent } from '../../services/gmailPushBotService';
import { getPreviewDeferredDueDatesByAppointment } from '../../services/pendenciesService';
import {
  fetchClientAllergyMap,
  triggerBotWorkerSilently,
  type AgendaGridAppointmentItem,
} from '../../services/studioRetentionService';
import {
  APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
  isActiveAppointmentPastDue,
  isAppointmentActiveInSchedule,
  isAppointmentFinalizedForArchive,
  sortAppointmentsByScheduledDateTime,
} from '../../utils/appointmentArchiveRules';
import {
  whatsappService,
  type WhatsappMessageResult,
} from '../../services/whatsappService';
import { toast } from '../../utils/toastBus';
import { formatDeferredPaymentBadge } from '../../utils/adminPendencies';
import {
  formatDuration,
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type ServicePeriod,
} from '../../utils/catalog';
import type { StudioDirectPortalMessagePayload } from '../../utils/clientAccountClassification';
import { computeForecastRevenueSummary } from '../../utils/crmFinance';
import { buildAgendaSchedulePdfSpec } from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import {
  addMinutesToTime,
  APPOINTMENT_STATUS_LABELS,
  APPOINTMENT_STATUS_ORDER,
  computeDurationFromTimes,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  findAppointmentTimeConflicts,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  type AppointmentRecord,
  type AppointmentRenewalRequestRecord,
  type AppointmentStatus,
  type BlockedTimeRecord,
  type BusinessSettingsData,
  type PreRegisteredClientRecord,
  type PreRegistrationContactChannel,
} from '../../utils/scheduling';
import {
  parseLocalizedNumber,
  sanitizeDecimalInput,
  sanitizeIntegerInput,
} from '../../utils/numericInput';
import { formatPhone, isValidPhone } from '../../utils/validators';
import { WhatsappConfirmationModal } from '../client/WhatsappConfirmationModal';
import { AdminBookingCalendarPanel } from './AdminBookingCalendarPanel';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';
import { AdminQuickBlockModal } from './AdminQuickBlockModal';
import { AdminWorkingDaysModal } from './AdminWorkingDaysModal';
import {
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
} from '../../utils/scheduleBlockRules';
import { isTimeOutsideWorkingWindow } from '../../utils/workingDays';
import {
  evaluateWorkingDate,
  findNextOpenWorkingDate,
} from '../../utils/workingDaysRules';
import {
  AdminCancelModal,
  AdminRescheduleModal,
} from './AdminRescheduleCancelModals';
import {
  AdminPreRegistrationModal,
  ContactChannelBadge,
  ContactChannelSelector,
  INSTAGRAM_PREREG_HELPER_TEXT,
} from './PreRegistrationChannelControls';
import {
  AdminAgendaGridView,
  type QuickBookSlotPayload,
} from './AdminAgendaGridView';
import {
  CompleteAppointmentModal,
  type CompleteAppointmentTarget,
} from './CompleteAppointmentModal';
import {
  RevertCompletionModal,
  type RevertCompletionTarget,
} from './RevertCompletionModal';

type AgendaViewMode = 'day' | 'grid_day' | 'grid_week' | 'shifts' | 'renewals';
type ManualBookingClientTab = 'registered' | 'pre_registered';

interface AdminAppointmentsManagerProps {
  readonly sessionToken: string | null;
  readonly openPendenciesCount?: number;
  readonly onOpenPendencies?: () => void;
}

interface AppointmentFormState {
  clientTab: ManualBookingClientTab;
  clientId: string;
  preRegisteredClientId: string;
  inlinePreFirstName: string;
  inlinePrePhone: string;
  inlinePreChannel: PreRegistrationContactChannel;
  serviceId: string;
  serviceName: string;
  price: string;
  durationMinutes: string;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  status: AppointmentStatus;
  notes: string;
  cancellationReason: string;
}

function statusTextColor(status: AppointmentStatus): string {
  switch (status) {
    case 'confirmed':
      return 'text-emerald-300';
    case 'in_progress':
      return 'text-sky-200';
    case 'pending':
      return 'text-mq-gold';
    case 'completed':
      return 'text-mq-white';
    case 'rescheduled':
      return 'text-sky-300';
    case 'suspended':
      return 'text-amber-300';
    case 'cancelled':
    case 'cancelled_in_time':
    case 'cancelled_by_admin':
    case 'cancelled_after_suspension':
    case 'missed_deadline':
    case 'no_show':
      return 'text-red-300';
  }
}

function isFinalizedArchiveStatus(status: string | null | undefined): boolean {
  return isAppointmentFinalizedForArchive(status);
}

function isActionableStatus(status: AppointmentStatus): boolean {
  return !isAppointmentFinalizedForArchive(status);
}

export function AdminAppointmentsManager({
  sessionToken,
  openPendenciesCount = 0,
  onOpenPendencies,
}: AdminAppointmentsManagerProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const initialCache = useMemo(
    () => peekCachedAdminAppointments(sessionToken),
    [sessionToken],
  );

  const [appointments, setAppointments] = useState<AppointmentRecord[]>(
    () => initialCache?.appointments ?? [],
  );
  const [blocks, setBlocks] = useState<BlockedTimeRecord[]>(
    () => initialCache?.blocks ?? [],
  );
  const [clients, setClients] = useState<AdminClientOption[]>(
    () => initialCache?.clients ?? [],
  );
  const [preRegisteredClients, setPreRegisteredClients] = useState<
    PreRegisteredClientRecord[]
  >(() => initialCache?.preRegisteredClients ?? []);
  const [renewalRequests, setRenewalRequests] = useState<
    AppointmentRenewalRequestRecord[]
  >(() => initialCache?.renewalRequests ?? []);
  const [deleteTarget, setDeleteTarget] = useState<AppointmentRecord | null>(
    null,
  );
  const [deleteReason, setDeleteReason] = useState<string>('');
  const [deletingAppointment, setDeletingAppointment] =
    useState<boolean>(false);
  const [services, setServices] = useState<AdminServiceOption[]>(
    () => initialCache?.services ?? [],
  );
  const [settings, setSettings] = useState<BusinessSettingsData>(
    () => initialCache?.settings ?? DEFAULT_BUSINESS_SETTINGS,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCache);

  const [viewMode, setViewMode] = useState<AgendaViewMode>('day');
  const [statusFilter, setStatusFilter] = useState<string>('todos');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [clientModalSearch, setClientModalSearch] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [gridReferenceDate, setGridReferenceDate] = useState<string>(() =>
    getLocalIsoDate(),
  );
  const [gridRefreshKey, setGridRefreshKey] = useState<number>(0);
  const [allergyMap, setAllergyMap] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState<boolean>(false);
  const [activeShiftMobile, setActiveShiftMobile] =
    useState<ServicePeriod>('morning');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [blockModalOpen, setBlockModalOpen] = useState<boolean>(false);
  const [workingDaysModalOpen, setWorkingDaysModalOpen] = useState<boolean>(false);
  const {
    config: workingDaysConfig,
    compactSummary: workingDaysCompactSummary,
  } = useWorkingDaysConfig();

  // Modal WhatsApp Business após agendamento manual ou decisão de renovação
  const [whatsappModal, setWhatsappModal] = useState<{
    readonly result: WhatsappMessageResult;
    readonly bookingCode?: string;
    readonly portalDelivery?: StudioDirectPortalMessagePayload | null;
  } | null>(null);

  // Modal de pré-cadastro rápido (WhatsApp ou Instagram)
  const [preRegModalOpen, setPreRegModalOpen] = useState<boolean>(false);

  // Modal rápido de pagamento (Etapa 4/5)
  const [paymentModalTarget, setPaymentModalTarget] =
    useState<PaymentModalTarget | null>(null);

  // Modais diretos de Reagendar e Cancelar Agendamento com liberação imediata
  const [rescheduleTarget, setRescheduleTarget] =
    useState<AppointmentRecord | null>(null);
  const [cancelTarget, setCancelTarget] =
    useState<AppointmentRecord | null>(null);
  const [completeTarget, setCompleteTarget] =
    useState<CompleteAppointmentTarget | null>(null);
  const [revertTarget, setRevertTarget] =
    useState<RevertCompletionTarget | null>(null);

  // Modal de reagendamento com atraso para solicitação de renovação
  const [rescheduleRenewalTarget, setRescheduleRenewalTarget] =
    useState<AppointmentRenewalRequestRecord | null>(null);
  const [renewalDate, setRenewalDate] = useState<string>(getLocalIsoDate());
  const [renewalTime, setRenewalTime] = useState<string>('14:00');
  const [renewalNote, setRenewalNote] = useState<string>('');
  const [renewalBusy, setRenewalBusy] = useState<boolean>(false);
  const [reminderBusyId, setReminderBusyId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingAppointment, setEditingAppointment] =
    useState<AppointmentRecord | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState<AppointmentFormState>({
    clientTab: 'registered',
    clientId: '',
    preRegisteredClientId: '',
    inlinePreFirstName: '',
    inlinePrePhone: '',
    inlinePreChannel: 'whatsapp',
    serviceId: '',
    serviceName: '',
    price: '0',
    durationMinutes: '60',
    scheduledDate: getLocalIsoDate(),
    startTime: '09:00',
    endTime: '10:00',
    status: 'confirmed',
    notes: '',
    cancellationReason: '',
  });

  // Detecta em tempo real qualquer sobreposição com agendamentos ativos na data escolhida
  const modalTimeConflicts = useMemo(
    () =>
      findAppointmentTimeConflicts({
        appointments,
        scheduledDate: form.scheduledDate,
        startTime: form.startTime,
        endTime: form.endTime,
        excludeAppointmentId: editingAppointment?.id ?? null,
      }),
    [
      appointments,
      form.scheduledDate,
      form.startTime,
      form.endTime,
      editingAppointment?.id,
    ],
  );

  const modalConflictIdSet = useMemo(
    () => new Set(modalTimeConflicts.map((item) => item.id)),
    [modalTimeConflicts],
  );

  const modalDateEvaluation = useMemo(
    () => evaluateWorkingDate(workingDaysConfig, form.scheduledDate),
    [workingDaysConfig, form.scheduledDate],
  );

  const modalOutsideWorkingHours = useMemo(() => {
    if (modalDateEvaluation.isClosed || !modalDateEvaluation.day) return false;
    return isTimeOutsideWorkingWindow(
      modalDateEvaluation.day,
      form.startTime,
      form.endTime,
    );
  }, [modalDateEvaluation, form.startTime, form.endTime]);

  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));
  useAutoDismiss(formError, () => setFormError(null));

  const loadData = useCallback(
    async (options: { forceRefresh?: boolean; silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoading(true);
      }
      try {
        const res = await fetchAdminAppointments(sessionToken, {
          forceRefresh: options.forceRefresh,
        });
        setAppointments(res.appointments);
        setBlocks(res.blocks);
        setClients(res.clients);
        setPreRegisteredClients(res.preRegisteredClients);
        setRenewalRequests(res.renewalRequests);
        setServices(res.services);
        setSettings(res.settings);
        setGridRefreshKey((prev) => prev + 1);
      } catch (err) {
        setFeedback({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Falha ao carregar agendamentos do estúdio.',
        });
      } finally {
        setLoading(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    const clientIds = appointments
      .map((item) => item.clientId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (clientIds.length === 0) {
      setAllergyMap(new Map());
      return;
    }
    let cancelled = false;
    void fetchClientAllergyMap(clientIds).then((map) => {
      if (!cancelled) setAllergyMap(map);
    });
    return () => {
      cancelled = true;
    };
  }, [appointments]);

  const hasLoadedOnceRef = useRef<boolean>(Boolean(initialCache));
  const prevTodayIsoRef = useRef<string | null>(null);

  useEffect(() => {
    if (!hasLoadedOnceRef.current || !isCachedValueFresh('appointments:admin')) {
      void loadData({ silent: hasLoadedOnceRef.current }).then(() => {
        hasLoadedOnceRef.current = true;
      });
    }
  }, [loadData]);

  useEffect(() => {
    const onRealtimeDomain = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: string[] }>).detail;
      if (
        !detail?.keys ||
        detail.keys.some(
          (k) =>
            k.startsWith('admin:agenda') ||
            k.startsWith('appointments:') ||
            k.startsWith('schedule_blocks') ||
            k.startsWith('agenda_grid') ||
            k.startsWith('day_slots') ||
            k.startsWith('admin:crm') ||
            k.startsWith('finance:crm'),
        )
      ) {
        void loadData({ forceRefresh: true, silent: true });
      }
    };
    window.addEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    return () => {
      window.removeEventListener(MQ_REALTIME_DOMAIN_EVENT, onRealtimeDomain);
    };
  }, [loadData]);

  // Sincronização gratuita automática de atrasos após carregamento inicial
  useSyncOverdueAppointments({
    enabled: true,
    sessionToken,
    onSynced: () => {
      void loadData({ forceRefresh: true, silent: true });
    },
  });

  useFinancialSync({
    enabled: true,
    onRefresh: () => {
      void loadData({ forceRefresh: true, silent: true });
    },
  });

  const pendingRenewalsCount = useMemo(
    () => renewalRequests.filter((r) => r.status === 'pending').length,
    [renewalRequests],
  );

  const clock = useStudioClock();
  const studioTodayYmd = useMemo(
    () => getStudioTodayYmd(clock.todayIso),
    [clock.todayIso],
  );
  const activeBlocks = useMemo(
    () => filterActiveScheduleBlocks(blocks, studioTodayYmd),
    [blocks, studioTodayYmd],
  );

  useEffect(() => {
    if (prevTodayIsoRef.current === null) {
      prevTodayIsoRef.current = clock.todayIso;
      return;
    }
    if (prevTodayIsoRef.current !== clock.todayIso) {
      prevTodayIsoRef.current = clock.todayIso;
      setBlocks((prev) => filterActiveScheduleBlocks(prev, studioTodayYmd));
      void loadData({ forceRefresh: true, silent: true });
    }
  }, [clock.todayIso, studioTodayYmd, loadData]);

  const activeAppointments = useMemo(
    () =>
      sortAppointmentsByScheduledDateTime(
        appointments.filter((item) => isAppointmentActiveInSchedule(item)),
      ),
    [appointments],
  );

  const stats = useMemo(() => {
    const today = clock.todayIso;
    let pendingCount = 0;
    let confirmedCount = 0;
    let todayCount = 0;

    for (const item of activeAppointments) {
      if (item.status === 'pending') pendingCount += 1;
      if (item.status === 'confirmed') confirmedCount += 1;
      if (
        item.scheduledDate === today &&
        ['pending', 'confirmed', 'in_progress', 'completed'].includes(item.status)
      ) {
        todayCount += 1;
      }
    }

    const forecastCandidates = activeAppointments.filter(
      (item) =>
        item.status === 'confirmed' &&
        String(item.paymentStatus ?? 'unpaid').toLowerCase() !== 'paid',
    );
    const forecast = computeForecastRevenueSummary(forecastCandidates);

    return {
      pendingCount,
      confirmedCount,
      todayCount,
      activeRevenue: forecast.forecastRevenue,
      lastAppointmentDate: forecast.lastAppointmentDate,
    };
  }, [activeAppointments, clock.todayIso]);

  const activeAgendaCount = activeAppointments.length;

  const pendingRenewalByAppointmentId = useMemo(() => {
    const map = new Map<string, AppointmentRenewalRequestRecord>();
    for (const req of renewalRequests) {
      if (req.status === 'pending') {
        map.set(req.appointmentId, req);
      }
    }
    return map;
  }, [renewalRequests]);

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = activeAppointments.filter((item) => {
      if (statusFilter === 'todos') {
        if (!isAppointmentActiveInSchedule(item)) return false;
      } else if (item.status !== statusFilter) {
        return false;
      }
      if (
        viewMode !== 'grid_week' &&
        viewMode !== 'grid_day' &&
        dateFilter &&
        item.scheduledDate !== dateFilter
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${item.serviceName} ${item.clientName ?? ''} ${item.clientPhone ?? ''} ${item.bookingCode ?? ''} ${item.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortAppointmentsByScheduledDateTime(list);
  }, [activeAppointments, statusFilter, dateFilter, searchQuery, viewMode]);

  const activeMobileFilterCount = useMemo(() => {
    let count = 0;
    if (statusFilter !== 'todos') count += 1;
    if (dateFilter) count += 1;
    if (searchQuery.trim()) count += 1;
    return count;
  }, [statusFilter, dateFilter, searchQuery]);

  const handleExportAgendaPdf = () => {
    const statusLabel =
      statusFilter === 'todos'
        ? 'Agenda ativa (exceto concluídos)'
        : APPOINTMENT_STATUS_LABELS[statusFilter as AppointmentStatus] ??
          statusFilter;
    const dateLabel = dateFilter
      ? `Data: ${formatDateBR(dateFilter)}`
      : `Semana de referência: ${formatDateBR(clock.todayIso)}`;
    const filterSummary = `${statusLabel} · ${dateLabel}`;
    const spec = buildAgendaSchedulePdfSpec(
      filteredAppointments,
      filterSummary,
      new Date(clock.nowMs),
    );
    downloadStudioPdf(spec);
  };

  const appointmentsByShift = useMemo(() => {
    const grouped: Record<ServicePeriod, AppointmentRecord[]> = {
      morning: [],
      afternoon: [],
      night: [],
    };
    for (const item of filteredAppointments) {
      const period = item.period ?? derivePeriodFromTime(item.startTime);
      grouped[period].push(item);
    }
    return grouped;
  }, [filteredAppointments]);

  const openCreateModal = (
    presetPreRegisteredId?: string,
    presetDate?: string,
    presetStartTime?: string,
  ) => {
    const firstClient = clients[0];
    const firstUnclaimedPre = preRegisteredClients.find(
      (p) => (p.status ?? 'pending') === 'pending' && !p.claimedUserId,
    );
    const firstService = services[0];
    const dur = firstService?.durationMinutes ?? 60;
    const initialStart = presetStartTime || '09:00';
    setEditingAppointment(null);
    setFormError(null);
    setClientModalSearch('');
    setForm({
      clientTab: presetPreRegisteredId ? 'pre_registered' : 'registered',
      clientId: firstClient?.id ?? '',
      preRegisteredClientId: presetPreRegisteredId ?? firstUnclaimedPre?.id ?? '',
      inlinePreFirstName: '',
      inlinePrePhone: '',
      inlinePreChannel: 'whatsapp',
      serviceId: firstService?.id ?? '',
      serviceName: firstService?.name ?? '',
      price: String(firstService?.price ?? 0),
      durationMinutes: String(dur),
      scheduledDate:
        presetDate ||
        findNextOpenWorkingDate(
          workingDaysConfig,
          dateFilter || clock.todayIso,
        ),
      startTime: initialStart,
      endTime: addMinutesToTime(initialStart, dur),
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
    });
    setModalOpen(true);
    // Atualiza clientes/pré-cadastros em segundo plano para garantir que recém-cadastrados apareçam
    void loadData({ forceRefresh: true, silent: true });
  };

  const handleQuickBookSlot = (slot: QuickBookSlotPayload) => {
    openCreateModal(undefined, slot.date, slot.startTime);
  };

  const handleSelectGridAppointment = (
    gridItem: AgendaGridAppointmentItem,
    dateIso: string,
  ) => {
    const existing = appointments.find((apt) => apt.id === gridItem.id);
    if (existing) {
      openEditModal(existing);
      return;
    }
    openCreateModal(undefined, dateIso, gridItem.start_time);
  };

  const openEditModal = (item: AppointmentRecord) => {
    setEditingAppointment(item);
    setFormError(null);
    setForm({
      clientTab: item.isPreRegistered ? 'pre_registered' : 'registered',
      clientId: item.clientId ?? '',
      preRegisteredClientId: item.preRegisteredClientId ?? '',
      inlinePreFirstName: '',
      inlinePrePhone: '',
      inlinePreChannel: 'whatsapp',
      serviceId: item.serviceId ?? '',
      serviceName: item.serviceName,
      price: String(item.price),
      durationMinutes: String(item.durationMinutes),
      scheduledDate: item.scheduledDate,
      startTime: item.startTime,
      endTime: item.endTime,
      status: item.status,
      notes: item.notes,
      cancellationReason: item.cancellationReason,
    });
    setModalOpen(true);
  };

  const handleDecideRenewalReschedule = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (!rescheduleRenewalTarget) return;
    setRenewalBusy(true);
    setFeedback(null);

    try {
      const decisionRes = await decideAdminRenewalRequest(sessionToken, {
        renewalRequestId: rescheduleRenewalTarget.id,
        decision: 'reschedule_late',
        newDate: renewalDate,
        newStartTime: renewalTime,
        adminNote: renewalNote,
      });

      void triggerGmailPushBotEvent({
        botFlow: 'renewal_decided',
        targetScope: 'client_user',
        targetUserId: rescheduleRenewalTarget.clientId ?? null,
        pushCategory: 'reschedules',
        title: 'Renovação de agendamento aprovada',
        body: `${rescheduleRenewalTarget.serviceName ?? 'Atendimento'} remarcado para ${formatDateBR(renewalDate)} às ${renewalTime}.`,
        actionUrl: '/minhas-reservas',
        templatePayload: {
          clientName: rescheduleRenewalTarget.clientName ?? 'Cliente',
          serviceName: rescheduleRenewalTarget.serviceName ?? 'Serviço',
          scheduledDate: formatDateBR(renewalDate),
          startTime: renewalTime,
          bookingCode:
            decisionRes.newBookingCode ?? rescheduleRenewalTarget.bookingCode,
          decisionLabel: 'Renovação aprovada com novo horário',
          adminNote: renewalNote.trim() || null,
        },
        relatedEntityId: rescheduleRenewalTarget.appointmentId ?? rescheduleRenewalTarget.id,
        sessionToken,
      });

      setRenewalRequests((prev) =>
        prev.filter((r) => r.id !== rescheduleRenewalTarget.id),
      );
      setRescheduleRenewalTarget(null);
      setRenewalNote('');
      toast.success(
        `Renovação aprovada! ${rescheduleRenewalTarget.clientName ?? 'Cliente'} notificada via Gmail e Push.`,
      );
      setFeedback({
        type: 'success',
        message: `Renovação aprovada com novo horário para ${rescheduleRenewalTarget.clientName ?? 'a cliente'} (notificação enviada via Gmail e Push).`,
      });
      void loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao reagendar com atraso.',
      });
    } finally {
      setRenewalBusy(false);
    }
  };

  const handleDecideRenewalRequireNew = async (
    reqItem: AppointmentRenewalRequestRecord,
  ) => {
    setRenewalBusy(true);
    setFeedback(null);
    try {
      await decideAdminRenewalRequest(sessionToken, {
        renewalRequestId: reqItem.id,
        decision: 'require_new_booking',
        adminNote: 'Sem encaixe imediato; solicitamos novo agendamento pelo aplicativo.',
      });

      void triggerGmailPushBotEvent({
        botFlow: 'renewal_decided',
        targetScope: 'client_user',
        targetUserId: reqItem.clientId ?? null,
        pushCategory: 'reschedules',
        title: 'Retorno sobre sua solicitação de renovação',
        body: `Sem encaixe imediato para ${reqItem.serviceName ?? 'seu atendimento'}. Escolha um novo horário disponível no app.`,
        actionUrl: '/agendar',
        templatePayload: {
          clientName: reqItem.clientName ?? 'Cliente',
          serviceName: reqItem.serviceName ?? 'Serviço',
          scheduledDate: formatDateBR(reqItem.scheduledDate ?? getLocalIsoDate()),
          startTime: reqItem.startTime ?? '09:00',
          bookingCode: reqItem.bookingCode,
          decisionLabel: 'Novo agendamento solicitado',
          adminNote:
            'Sem encaixe imediato; solicitamos novo agendamento pelo aplicativo.',
        },
        relatedEntityId: reqItem.appointmentId ?? reqItem.id,
        sessionToken,
      });

      setRenewalRequests((prev) => prev.filter((r) => r.id !== reqItem.id));
      toast.success(
        'Solicitação atualizada! Cliente notificada via Gmail e Push para escolher novo horário.',
      );
      setFeedback({
        type: 'success',
        message: `Solicitação atualizada: cliente orientada via Gmail e Push a realizar novo agendamento.`,
      });
      void loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao registrar decisão de novo agendamento.',
      });
    } finally {
      setRenewalBusy(false);
    }
  };

  const openCompleteModal = (item: AppointmentRecord) => {
    setCompleteTarget({
      id: item.id,
      clientId: item.clientId,
      preRegisteredClientId: item.preRegisteredClientId ?? null,
      clientName: item.clientName ?? 'Cliente',
      clientPhone: item.clientPhone ?? null,
      clientContactChannel: item.clientContactChannel ?? null,
      serviceName: item.serviceName,
      scheduledDate: item.scheduledDate,
      startTime: item.startTime,
      price: item.price,
      bookingCode: item.bookingCode ?? null,
    });
  };

  const openRevertModal = (item: AppointmentRecord) => {
    setRevertTarget({
      id: item.id,
      clientName: item.clientName ?? 'Cliente',
      serviceName: item.serviceName,
      scheduledDate: item.scheduledDate,
      startTime: item.startTime,
      actualCompletionDate: item.actualCompletionDate ?? null,
    });
  };

  const handleQuickStatus = async (
    item: AppointmentRecord,
    nextStatus: AppointmentStatus,
  ) => {
    if (nextStatus === 'completed') {
      openCompleteModal(item);
      return;
    }
    setBusyRowId(item.id);
    setFeedback(null);
    try {
      const updated = await updateAdminAppointment(sessionToken, item.id, {
        status: nextStatus,
      });
      setAppointments((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, ...updated } : row,
        ),
      );
      setGridRefreshKey((prev) => prev + 1);
      setFeedback({
        type: 'success',
        message: `Reserva de ${item.clientName ?? 'cliente'} marcada como ${APPOINTMENT_STATUS_LABELS[nextStatus].toLowerCase()}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao atualizar status da reserva.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const openDeleteAppointmentModal = (item: AppointmentRecord) => {
    setDeleteTarget(item);
    setDeleteReason('');
  };

  const handleConfirmDeleteAppointment = async () => {
    if (!deleteTarget || deletingAppointment) return;
    const target = deleteTarget;
    setDeletingAppointment(true);
    setBusyRowId(target.id);
    setFeedback(null);
    try {
      const result = await deleteAdminAppointmentStrict(
        sessionToken,
        target.id,
        deleteReason.trim() || null,
      );

      setAppointments((prev) => prev.filter((row) => row.id !== target.id));
      setDeleteTarget(null);
      setDeleteReason('');
      if (editingAppointment?.id === target.id) {
        setModalOpen(false);
        setEditingAppointment(null);
      }
      setGridRefreshKey((prev) => prev + 1);

      invalidateSmartCache(
        [
          'appointments',
          'agenda_grid',
          'cash',
          'dashboard',
          'pendencies',
          'archives',
          'admin:agenda',
          'admin:cash',
          'admin:dashboard',
          'admin:pendencies',
        ],
        { backgroundRefresh: true },
      );
      triggerFinancialRefresh(result.updatedCashOverview ?? undefined);

      toast.success('Agendamento excluído com sucesso.');
      void loadData({ forceRefresh: true, silent: true });
    } catch (err) {
      // Nunca engole erro nem fecha o modal caso falhe no banco
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir o agendamento.',
      );
    } finally {
      setDeletingAppointment(false);
      setBusyRowId(null);
    }
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const dateChangedOnEdit =
      !editingAppointment ||
      editingAppointment.scheduledDate !== form.scheduledDate ||
      editingAppointment.startTime !== form.startTime;

    if (dateChangedOnEdit && modalDateEvaluation.isClosed) {
      setFormError(
        modalDateEvaluation.warningMessage ??
          'Estúdio fechado neste dia da semana.',
      );
      return;
    }

    if (dateChangedOnEdit && modalOutsideWorkingHours && modalDateEvaluation.day) {
      setFormError(
        `Horário fora do funcionamento configurado para ${modalDateEvaluation.fullDayLabel} (${modalDateEvaluation.day.openTime} às ${modalDateEvaluation.day.closeTime}).`,
      );
      return;
    }

    setSaving(true);

    const parsedPrice = parseLocalizedNumber(form.price);
    const parsedDuration = Math.round(
      parseLocalizedNumber(form.durationMinutes),
    );

    try {
      if (editingAppointment) {
        await updateAdminAppointment(sessionToken, editingAppointment.id, {
          serviceId: form.serviceId || null,
          serviceName: form.serviceName.trim(),
          price: parsedPrice,
          durationMinutes: parsedDuration,
          scheduledDate: form.scheduledDate,
          startTime: form.startTime,
          endTime: form.endTime,
          status: form.status,
          notes: form.notes.trim(),
          cancellationReason: form.cancellationReason.trim(),
        });
        if (isAppointmentFinalizedForArchive(form.status)) {
          const finalizedId = editingAppointment.id;
          setAppointments((prev) =>
            prev.filter((row) => row.id !== finalizedId),
          );
          invalidateSmartCache(APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS, {
            backgroundRefresh: true,
          });
          triggerFinancialRefresh();
        }
        setGridRefreshKey((prev) => prev + 1);
        setFeedback({
          type: 'success',
          message: 'Agendamento atualizado com sucesso.',
        });
      } else if (form.clientTab === 'pre_registered') {
        let targetPreId = form.preRegisteredClientId;
        let targetFirstName = '';
        let targetPhone = '';
        let targetChannel: PreRegistrationContactChannel = 'whatsapp';

        if (!targetPreId || targetPreId === '__new__') {
          const cleanName = form.inlinePreFirstName.trim();
          if (cleanName.length < 2) {
            setFormError('Informe o primeiro nome para o pré-cadastro rápido.');
            setSaving(false);
            return;
          }
          if (
            form.inlinePreChannel === 'whatsapp' &&
            !isValidPhone(form.inlinePrePhone)
          ) {
            setFormError('Informe um telefone/WhatsApp válido com DDD.');
            setSaving(false);
            return;
          }
          const createdPre = await createAdminPreRegisteredClient(sessionToken, {
            firstName: cleanName,
            contactChannel: form.inlinePreChannel,
            phone:
              form.inlinePreChannel === 'whatsapp' ? form.inlinePrePhone : null,
          });
          targetPreId = createdPre.id;
          targetFirstName = createdPre.firstName;
          targetPhone = createdPre.phone ?? '';
          targetChannel = createdPre.contactChannel;
        } else {
          const existingPre = preRegisteredClients.find(
            (p) => p.id === targetPreId,
          );
          targetFirstName = existingPre?.firstName ?? 'Cliente';
          targetPhone = existingPre?.phone ?? '';
          targetChannel = existingPre?.contactChannel ?? 'whatsapp';
        }

        const createdApt = await createAdminAppointment(sessionToken, {
          preRegisteredClientId: targetPreId,
          serviceId: form.serviceId || null,
          serviceName: form.serviceName.trim(),
          price: parsedPrice,
          durationMinutes: parsedDuration,
          scheduledDate: form.scheduledDate,
          startTime: form.startTime,
          endTime: form.endTime,
          status: form.status,
          notes: form.notes.trim(),
        });

        const { registrationLink } = await createAdminPreRegistrationToken(
          sessionToken,
          {
            preRegisteredClientId: targetPreId,
            appointmentId: createdApt.id,
          },
        );

        if (targetChannel === 'instagram') {
          const igResult = whatsappService.buildPreRegisteredInstagramMessage({
            firstName: targetFirstName,
            serviceName: createdApt.serviceName,
            scheduledDate: createdApt.scheduledDate,
            period: createdApt.period,
            startTime: createdApt.startTime,
            price: createdApt.price,
            bookingCode: createdApt.bookingCode,
            registrationLink,
            lateToleranceMinutes: settings.lateToleranceMinutes,
          });

          setWhatsappModal({
            result: igResult,
            bookingCode: createdApt.bookingCode,
          });
          setFeedback({
            type: 'success',
            message: `Agendamento criado para ${targetFirstName} (Instagram). Mensagem com link único pronta para o Direct.`,
          });
        } else {
          const waResult = whatsappService.buildAdminPreRegisteredBooking({
            clientPhone: targetPhone,
            firstName: targetFirstName,
            serviceName: createdApt.serviceName,
            scheduledDate: createdApt.scheduledDate,
            period: createdApt.period,
            startTime: createdApt.startTime,
            endTime: createdApt.endTime,
            price: createdApt.price,
            bookingCode: createdApt.bookingCode,
            registrationLink,
            lateToleranceMinutes: settings.lateToleranceMinutes,
          });

          setWhatsappModal({
            result: waResult,
            bookingCode: createdApt.bookingCode,
          });
          setFeedback({
            type: 'success',
            message: `Agendamento e link único de pré-cadastro gerados para ${targetFirstName}.`,
          });
        }
      } else {
        const createdApt = await createAdminAppointment(sessionToken, {
          clientId: form.clientId,
          serviceId: form.serviceId || null,
          serviceName: form.serviceName.trim(),
          price: parsedPrice,
          durationMinutes: parsedDuration,
          scheduledDate: form.scheduledDate,
          startTime: form.startTime,
          endTime: form.endTime,
          status: form.status,
          notes: form.notes.trim(),
        });

        const selectedClient = clients.find((c) => c.id === form.clientId);
        if (form.clientId) {
          void triggerGmailPushBotEvent({
            botFlow: 'booking_confirmed',
            targetScope: 'client_user',
            targetUserId: form.clientId,
            pushCategory: 'new_booking',
            title: `Novo agendamento confirmado · ${createdApt.serviceName}`,
            body: `${formatDateBR(createdApt.scheduledDate)} às ${createdApt.startTime}–${createdApt.endTime} (${formatPriceBRL(createdApt.price)}).`,
            actionUrl: '/minhas-reservas',
            templatePayload: {
              clientName:
                selectedClient?.fullName ?? createdApt.clientName ?? 'Cliente',
              serviceName: createdApt.serviceName,
              scheduledDate: formatDateBR(createdApt.scheduledDate),
              startTime: createdApt.startTime,
              endTime: createdApt.endTime,
              periodLabel: createdApt.period
                ? SERVICE_PERIOD_LABELS[createdApt.period]
                : undefined,
              priceFormatted: formatPriceBRL(createdApt.price),
              bookingCode: createdApt.bookingCode,
              notes: createdApt.notes,
            },
            relatedEntityId: createdApt.id,
            sessionToken,
          });
        }
        toast.success(
          'Agendamento criado! Cliente cadastrada notificada automaticamente via Gmail e Push.',
        );
        setFeedback({
          type: 'success',
          message:
            'Novo agendamento criado na agenda e confirmação disparada via Gmail e Push.',
        });
      }

      setModalOpen(false);
      setEditingAppointment(null);
      void loadData();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Erro ao salvar agendamento.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSendAppointmentReminder = async (item: AppointmentRecord) => {
    setReminderBusyId(item.id);
    try {
      const payload = await fetchAdminAppointmentReminderPayload(
        sessionToken,
        item,
      );
      const isPreRegistered =
        payload.clientType === 'pre_registered' ||
        item.isPreRegistered ||
        Boolean(payload.preClientId ?? item.preRegisteredClientId);

      if (isPreRegistered) {
        const targetPreId = payload.preClientId ?? item.preRegisteredClientId;
        if (!targetPreId) {
          toast.error('Pré-cadastro vinculado não encontrado para este agendamento.');
          return;
        }
        const { registrationLink } = await createAdminPreRegistrationToken(
          sessionToken,
          {
            preRegisteredClientId: targetPreId,
            appointmentId: item.id,
          },
        );
        const channel =
          payload.contactChannel ??
          item.clientContactChannel ??
          (payload.clientPhone || item.clientPhone ? 'whatsapp' : 'instagram');

        if (channel === 'instagram') {
          const igResult = whatsappService.buildPreRegisteredInstagramMessage({
            firstName: payload.clientName,
            serviceName: payload.serviceName,
            scheduledDate: payload.appointmentDate,
            period: item.period ?? derivePeriodFromTime(payload.startTime),
            startTime: payload.startTime,
            price: payload.price,
            bookingCode: payload.bookingCode ?? item.bookingCode,
            registrationLink,
            lateToleranceMinutes: payload.lateToleranceMinutes,
          });
          setWhatsappModal({
            result: igResult,
            bookingCode: payload.bookingCode ?? item.bookingCode,
          });
          toast.success(
            `Lembrete com link único pronto para ${payload.clientName} via Instagram Direct.`,
          );
        } else {
          const waResult = whatsappService.buildAdminPreRegisteredBooking({
            clientPhone: payload.clientPhone ?? item.clientPhone ?? '',
            firstName: payload.clientName,
            serviceName: payload.serviceName,
            scheduledDate: payload.appointmentDate,
            period: item.period ?? derivePeriodFromTime(payload.startTime),
            startTime: payload.startTime,
            endTime: payload.endTime,
            price: payload.price,
            bookingCode: payload.bookingCode ?? item.bookingCode,
            registrationLink,
            lateToleranceMinutes: payload.lateToleranceMinutes,
          });
          setWhatsappModal({
            result: waResult,
            bookingCode: payload.bookingCode ?? item.bookingCode,
          });
          toast.success(
            `Lembrete com link único pronto para ${payload.clientName} via WhatsApp.`,
          );
        }
        return;
      }

      const targetUserId = payload.clientId ?? item.clientId;
      if (!targetUserId) {
        toast.error('Cliente vinculada não encontrada para envio do lembrete.');
        return;
      }

      const formattedDate = formatDateBR(payload.appointmentDate);
      const reminderTitle = `Lembrete de agendamento · ${payload.serviceName}`;
      const reminderBody = `Olá, ${payload.clientName}! Lembramos do seu atendimento de ${payload.serviceName} no dia ${formattedDate} às ${payload.startTime}–${payload.endTime} (${formatPriceBRL(payload.price)}). Tolerância máxima de atraso: ${payload.lateToleranceMinutes} min.`;

      const result = await triggerGmailPushBotEvent({
        botFlow: 'booking_reminder',
        targetScope: 'client_user',
        targetUserId,
        recipientEmail: payload.clientEmail,
        recipientName: payload.clientName,
        pushCategory: 'reminders',
        title: reminderTitle,
        body: reminderBody,
        actionUrl: '/minhas-reservas',
        templatePayload: {
          clientName: payload.clientName,
          serviceName: payload.serviceName,
          scheduledDate: formattedDate,
          startTime: payload.startTime,
          endTime: payload.endTime,
          priceFormatted: formatPriceBRL(payload.price),
          bookingCode: payload.bookingCode ?? item.bookingCode,
        },
        relatedEntityId: item.id,
        sessionToken,
      });

      if (!result.ok) {
        toast.error(
          result.error ?? 'Não foi possível enviar o lembrete agora.',
        );
        return;
      }

      toast.success(
        `Lembrete enviado via Gmail e Push PWA para ${payload.clientName}.`,
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Erro ao preparar lembrete do agendamento.',
      );
    } finally {
      setReminderBusyId(null);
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
      data-testid="admin-appointments-manager"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4 lg:gap-4 lg:p-5"
    >
      {/* Cabeçalho executivo em 2 faixas organizadas e zero overflow */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 lg:px-4 lg:py-3.5">
        {/* Linha 1: Título + KPIs à esquerda | Ações rápidas à direita */}
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-2.5">
          <div className="w-full min-w-0 md:w-auto">
            <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
              Gestão de Agendamentos
            </h1>
            <p className="mt-0.5 truncate font-mono text-[11px] text-mq-muted tabular-nums">
              Hoje: <strong className="text-mq-white">{stats.todayCount}</strong> · Pend:{' '}
              <strong className="text-mq-white">{stats.pendingCount}</strong> · Conf:{' '}
              <strong className="text-mq-white">{stats.confirmedCount}</strong> ·{' '}
              <strong className="text-mq-gold">
                {formatPriceBRL(stats.activeRevenue)}
              </strong>
            </p>
          </div>

          <div className="flex w-full shrink-0 flex-nowrap items-center gap-1.5 md:w-auto md:justify-end md:gap-2">
            {openPendenciesCount > 0 && onOpenPendencies && (
              <button
                type="button"
                onClick={onOpenPendencies}
                data-testid="agenda-pendencies-badge-btn"
                aria-label={`Abrir ${openPendenciesCount} pendências do estúdio`}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/70 bg-mq-gold/15 px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap lg:h-10 lg:px-3"
              >
                <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Pendências ({openPendenciesCount})</span>
                <span className="sm:hidden">{openPendenciesCount}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setPreRegModalOpen(true)}
              data-testid="open-prereg-modal-btn"
              aria-label="Pré-cadastro rápido"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold whitespace-nowrap sm:w-auto sm:px-2.5 lg:h-10 lg:px-3"
            >
              <UserPlus size={14} className="shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Pré-cadastro</span>
            </button>

            <button
              type="button"
              onClick={() => setWorkingDaysModalOpen(true)}
              data-testid="open-working-days-modal-btn"
              aria-label={`Dias de Atendimento (${workingDaysCompactSummary})`}
              title={`Dias de Atendimento · ${workingDaysCompactSummary}`}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap sm:w-auto sm:px-2.5 lg:h-10 lg:px-3"
            >
              <CalendarDays size={14} className="shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Dias de Atendimento</span>
              <span className="hidden rounded border border-mq-gold/35 bg-mq-gold/10 px-1.5 py-0.5 text-[10px] font-medium text-mq-gold xl:inline">
                {workingDaysCompactSummary}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setBlockModalOpen(true)}
              data-testid="open-quick-block-btn"
              aria-label="Bloqueios de agenda"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap sm:w-auto sm:px-2.5 lg:h-10 lg:px-3"
            >
              <CalendarOff size={14} className="shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">
                Bloqueios{activeBlocks.length > 0 ? ` (${activeBlocks.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={handleExportAgendaPdf}
              data-testid="agenda-export-pdf-btn"
              aria-label="Exportar agenda em PDF"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap sm:w-auto sm:px-2.5 lg:h-10 lg:px-3"
            >
              <FileText size={14} className="shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">PDF</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadData({ forceRefresh: true });
              }}
              disabled={loading}
              aria-label="Atualizar agendamentos"
              className="order-last inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 md:order-none lg:h-10 lg:w-10"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin text-mq-gold' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              data-testid="open-create-appointment-btn"
              onClick={() => openCreateModal()}
              className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-2.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap md:flex-none lg:h-10 lg:px-3.5"
            >
              <Plus size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Novo agendamento</span>
            </button>
          </div>
        </div>

        {/* Linha 2: Modo de visão + filtros compactos (retráteis no mobile para ampliar a agenda) */}
        <div
          className={`flex gap-2 border-t border-mq-border/70 pt-2 ${
            isDesktop ? 'flex-row items-center justify-between pt-2.5' : 'flex-col'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label="Modo de visualização da agenda"
              className={`items-center gap-0.5 rounded-lg border border-mq-border bg-mq-black p-0.5 ${
                isDesktop ? 'inline-flex' : 'grid flex-1 grid-cols-5'
              }`}
            >
              {(
                [
                  { id: 'day', label: 'Lista', mobileLabel: 'Lista', icon: List },
                  { id: 'grid_day', label: 'Grade Diária', mobileLabel: 'Dia', icon: LayoutGrid },
                  { id: 'grid_week', label: 'Grade Semanal', mobileLabel: 'Semana', icon: CalendarDays },
                  { id: 'shifts', label: 'Turnos', mobileLabel: 'Turnos', icon: Sun },
                  { id: 'renewals', label: 'Renovações', mobileLabel: 'Renov.', icon: AlertTriangle },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                const active = viewMode === mode.id;
                const showBadge =
                  mode.id === 'renewals' && pendingRenewalsCount > 0;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`agenda-view-${mode.id}`}
                    onClick={() => setViewMode(mode.id)}
                    className={`inline-flex h-8 items-center justify-center gap-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                      isDesktop ? 'px-2.5 text-[11px]' : 'px-1 text-[10px]'
                    } ${
                      active
                        ? 'bg-mq-gold text-mq-black'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    {isDesktop && <Icon size={12} aria-hidden="true" />}
                    <span>{isDesktop ? mode.label : mode.mobileLabel}</span>
                    {showBadge && (
                      <span
                        className={`inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-bold ${
                          active
                            ? 'bg-mq-black text-mq-gold'
                            : 'bg-amber-400 text-mq-black'
                        }`}
                      >
                        {pendingRenewalsCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {!isDesktop && (
              <button
                type="button"
                data-testid="agenda-mobile-filters-toggle"
                aria-expanded={mobileFiltersOpen}
                aria-label="Abrir ou ocultar filtros da agenda"
                onClick={() => setMobileFiltersOpen((prev) => !prev)}
                className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  mobileFiltersOpen || activeMobileFilterCount > 0
                    ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
                {activeMobileFilterCount > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-mq-gold px-1 font-mono text-[10px] font-bold text-mq-black">
                    {activeMobileFilterCount}
                  </span>
                )}
              </button>
            )}
          </div>

          {(isDesktop || mobileFiltersOpen) && (
            <div
              className={
                isDesktop
                  ? 'flex items-center gap-2'
                  : 'grid grid-cols-2 gap-1.5'
              }
            >
              <select
                aria-label="Filtrar agendamentos por status"
                data-testid="agenda-status-select"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className={`h-9 min-w-0 rounded-lg border border-mq-border bg-mq-black text-mq-white focus:border-mq-gold focus:outline-none ${
                  isDesktop ? 'w-44 px-2.5 text-xs' : 'px-2 text-[11px]'
                } font-medium`}
              >
                <option value="todos">Ativos ({activeAgendaCount})</option>
                {APPOINTMENT_STATUS_ORDER.filter(
                  (status) => !isFinalizedArchiveStatus(status),
                ).map((status) => (
                  <option key={status} value={status}>
                    {APPOINTMENT_STATUS_LABELS[status]}
                  </option>
                ))}
              </select>

              <input
                type="date"
                aria-label="Filtrar por data"
                value={dateFilter}
                onChange={(event) => {
                  setDateFilter(event.target.value);
                  if (event.target.value) {
                    setGridReferenceDate(event.target.value);
                  }
                }}
                className={`h-9 min-w-0 rounded-lg border border-mq-border bg-mq-black font-mono text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none ${
                  isDesktop ? 'w-36 px-2.5 text-xs' : 'px-2 text-[11px]'
                }`}
              />

              <div className={`relative min-w-0 ${isDesktop ? 'w-48' : 'col-span-2'}`}>
                <Search
                  size={13}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mq-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Buscar cliente, serviço ou código..."
                  aria-label="Buscar agendamento"
                  className={`h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-2.5 pl-8 text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none ${
                    isDesktop ? 'text-xs' : 'text-[11px]'
                  }`}
                />
              </div>
            </div>
          )}
        </div>

        {feedback && (
          <div
            role="alert"
            data-testid="admin-appointments-feedback"
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              {feedback.type === 'error' ? (
                <AlertCircle
                  size={14}
                  className="shrink-0 text-red-300"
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
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Fechar aviso"
              className="shrink-0 text-mq-muted hover:text-mq-white"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Área principal com rolagem interna isolada */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal">
        {loading ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <p className="text-sm text-mq-muted">
              Carregando agenda do estúdio...
            </p>
          </div>
        ) : viewMode === 'renewals' ? (
          <div
            data-testid="admin-renewals-view"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border px-4 py-2.5">
              <div className="min-w-0">
                <h2 className="truncate font-display text-sm font-semibold text-mq-white lg:text-base">
                  Solicitações de Renovação por Atraso
                </h2>
                <p className="truncate text-[11px] text-mq-muted">
                  Tolerância ativa: {settings.lateToleranceMinutes} min.
                </p>
              </div>
              <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                {pendingRenewalsCount} pendente(s)
              </span>
            </div>

            <div className="mq-scroll-isolated min-h-0 flex-1 p-3 lg:p-4">
              {renewalRequests.length === 0 ? (
                <div className="flex h-full min-h-[140px] items-center justify-center">
                  <p className="text-center text-xs text-mq-muted">
                    Nenhuma solicitação de renovação registrada até o momento.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {renewalRequests.map((reqItem) => {
                    const isPending = reqItem.status === 'pending';
                    return (
                      <div
                        key={reqItem.id}
                        data-testid="admin-renewal-card"
                        className={`rounded-xl border p-3.5 ${
                          isPending
                            ? 'border-amber-400/50 bg-mq-black'
                            : 'border-mq-border bg-mq-black/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-mq-white">
                              {reqItem.clientName ?? 'Cliente'}
                              {reqItem.clientPhone ? ` · ${reqItem.clientPhone}` : ''}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-mq-gold">
                              {reqItem.serviceName ?? 'Serviço'}
                            </p>
                            {reqItem.scheduledDate && (
                              <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                                Original: {formatDateBR(reqItem.scheduledDate)} às{' '}
                                {reqItem.startTime ?? '--:--'}
                                {reqItem.bookingCode ? ` · ${reqItem.bookingCode}` : ''}
                              </p>
                            )}
                          </div>
                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                              reqItem.status === 'pending'
                                ? 'border-amber-400/50 bg-amber-950/40 text-amber-200'
                                : reqItem.status === 'reschedule_late'
                                  ? 'border-emerald-400/40 bg-emerald-950/35 text-emerald-200'
                                  : 'border-mq-border bg-mq-charcoal text-mq-muted'
                            }`}
                          >
                            {reqItem.status === 'pending'
                              ? 'Aguardando'
                              : reqItem.status === 'reschedule_late'
                                ? 'Reagendado'
                                : 'Novo agend.'}
                          </span>
                        </div>

                        {reqItem.justification && (
                          <p className="mt-2 line-clamp-2 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 py-1.5 text-[11px] text-mq-white/90">
                            &ldquo;{reqItem.justification}&rdquo;
                          </p>
                        )}

                        {isPending ? (
                          <div className="mt-2.5 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={renewalBusy}
                              data-testid="renewal-reschedule-late-btn"
                              onClick={() => {
                                setRescheduleRenewalTarget(reqItem);
                                setRenewalDate(reqItem.scheduledDate || getLocalIsoDate());
                                setRenewalTime('14:00');
                                setRenewalNote('');
                              }}
                              className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-mq-gold px-2.5 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <Clock size={13} aria-hidden="true" />
                              <span className="truncate">Reagendar</span>
                            </button>
                            <button
                              type="button"
                              disabled={renewalBusy}
                              data-testid="renewal-require-new-btn"
                              onClick={() => {
                                void handleDecideRenewalRequireNew(reqItem);
                              }}
                              className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
                            >
                              <MessageCircle size={13} aria-hidden="true" />
                              <span className="truncate">Pedir Novo</span>
                            </button>
                          </div>
                        ) : (
                          reqItem.adminNote && (
                            <p className="mt-2 line-clamp-1 text-[11px] text-mq-muted">
                              Decisão: {reqItem.adminNote}
                            </p>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : viewMode === 'grid_day' || viewMode === 'grid_week' ? (
          <AdminAgendaGridView
            mode={viewMode}
            referenceDate={gridReferenceDate || clock.todayIso}
            todayIso={clock.todayIso}
            isDesktop={isDesktop}
            refreshKey={gridRefreshKey}
            previewAppointments={activeAppointments}
            workingDaysConfig={workingDaysConfig}
            onChangeReferenceDate={setGridReferenceDate}
            onQuickBookSlot={handleQuickBookSlot}
            onSelectAppointment={handleSelectGridAppointment}
            onOpenWorkingDays={() => setWorkingDaysModalOpen(true)}
          />
        ) : viewMode === 'shifts' ? (
          <div
            data-testid="admin-agenda-shifts-view"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {isDesktop ? (
              <div className="grid min-h-0 flex-1 grid-cols-3 gap-3 overflow-hidden p-3">
                {(
                  [
                    { id: 'morning', label: 'Manhã', icon: Sun },
                    { id: 'afternoon', label: 'Tarde', icon: Sunset },
                    { id: 'night', label: 'Noite', icon: Moon },
                  ] as const
                ).map((shift) => {
                  const Icon = shift.icon;
                  const shiftItems = appointmentsByShift[shift.id];
                  return (
                    <div
                      key={shift.id}
                      className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-black/70"
                    >
                      <div className="flex shrink-0 items-center justify-between border-b border-mq-border px-3 py-2.5">
                        <span className="flex items-center gap-2 font-display text-sm font-semibold text-mq-gold">
                          <Icon size={14} aria-hidden="true" />
                          {shift.label}
                        </span>
                        <span className="font-mono text-xs text-mq-muted tabular-nums">
                          {shiftItems.length} reserva(s)
                        </span>
                      </div>

                      <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-2.5">
                        {shiftItems.length === 0 ? (
                          <div className="flex h-full min-h-[120px] items-center justify-center">
                            <p className="text-center text-xs text-mq-muted/75">
                              Nenhum atendimento neste turno.
                            </p>
                          </div>
                        ) : (
                          shiftItems.map((apt) => (
                            <div
                              key={apt.id}
                              className="rounded-lg border border-mq-border bg-mq-charcoal p-2.5 transition-colors hover:border-mq-gold/55"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="font-mono text-[11px] font-semibold text-mq-gold tabular-nums">
                                    {formatDateBR(apt.scheduledDate)} · {apt.startTime}–{apt.endTime}
                                  </p>
                                  <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                                    {apt.clientName ?? 'Cliente'} · {apt.serviceName}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(apt)}
                                  aria-label={`Editar reserva ${apt.serviceName}`}
                                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold hover:text-mq-gold"
                                >
                                  <Pencil size={12} aria-hidden="true" />
                                </button>
                              </div>
                              <div className="mt-1.5 flex items-center justify-between text-[11px]">
                                <span className={`font-semibold ${statusTextColor(apt.status)}`}>
                                  {APPOINTMENT_STATUS_LABELS[apt.status]}
                                </span>
                                <span className="font-mono font-semibold text-mq-gold tabular-nums">
                                  {formatPriceBRL(apt.price)}
                                </span>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="grid shrink-0 grid-cols-3 gap-1.5 border-b border-mq-border bg-mq-black/70 p-2">
                  {(
                    [
                      { id: 'morning', label: 'Manhã', icon: Sun },
                      { id: 'afternoon', label: 'Tarde', icon: Sunset },
                      { id: 'night', label: 'Noite', icon: Moon },
                    ] as const
                  ).map((shift) => {
                    const Icon = shift.icon;
                    const active = activeShiftMobile === shift.id;
                    return (
                      <button
                        key={shift.id}
                        type="button"
                        onClick={() => setActiveShiftMobile(shift.id)}
                        className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                          active
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-charcoal text-mq-muted'
                        }`}
                      >
                        <Icon size={13} aria-hidden="true" />
                        <span>{shift.label}</span>
                        <span className="font-mono text-[10px]">
                          ({appointmentsByShift[shift.id].length})
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2 p-3">
                  {appointmentsByShift[activeShiftMobile].length === 0 ? (
                    <div className="flex h-full min-h-[140px] items-center justify-center">
                      <p className="text-xs text-mq-muted">
                        Nenhum atendimento neste turno.
                      </p>
                    </div>
                  ) : (
                    appointmentsByShift[activeShiftMobile].map((apt) => (
                      <div
                        key={apt.id}
                        className="rounded-xl border border-mq-border bg-mq-black p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-mono text-[11px] font-semibold text-mq-gold tabular-nums">
                              {formatDateBR(apt.scheduledDate)} · {apt.startTime}–{apt.endTime}
                            </p>
                            <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                              {apt.clientName ?? 'Cliente'} · {apt.serviceName}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => openEditModal(apt)}
                            aria-label={`Editar reserva ${apt.serviceName}`}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted"
                          >
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-[11px]">
                          <span className={`font-semibold ${statusTextColor(apt.status)}`}>
                            {APPOINTMENT_STATUS_LABELS[apt.status]}
                          </span>
                          <span className="font-mono font-semibold text-mq-gold tabular-nums">
                            {formatPriceBRL(apt.price)}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        ) : filteredAppointments.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-mq-white">
              Nenhum agendamento encontrado para este filtro.
            </p>
            <p className="mt-1 text-xs text-mq-muted">
              Ajuste os filtros acima ou clique em &ldquo;Novo agendamento&rdquo;.
            </p>
          </div>
        ) : (
          <div className="mq-scroll-isolated min-h-0 flex-1 overflow-x-auto">
              {isDesktop ? (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-mq-border bg-mq-black text-[11px] font-semibold text-mq-muted">
                    <tr>
                      <th className="px-2.5 py-2.5">Data / Horário</th>
                      <th className="px-2 py-2.5">Cliente</th>
                      <th className="px-2 py-2.5">Serviço</th>
                      <th className="px-2 py-2.5">Valor</th>
                      <th className="px-2 py-2.5">Status</th>
                      <th className="px-2.5 py-2.5 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-mq-border">
                    {filteredAppointments.map((item) => {
                      const isBusy = busyRowId === item.id;
                      return (
                        <tr
                          key={item.id}
                          data-testid="admin-appointment-row"
                          className="transition-colors hover:bg-mq-black/35"
                        >
                          <td className="px-2.5 py-2.5 font-mono text-[11px] tabular-nums whitespace-nowrap">
                            <p className="font-semibold text-mq-white">
                              {formatDateBR(item.scheduledDate)}
                            </p>
                            <p className="text-[10px] text-mq-muted">
                              {item.startTime}–{item.endTime} ({formatDuration(item.durationMinutes)})
                            </p>
                          </td>

                          <td className="max-w-[170px] px-2 py-2.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <p className="truncate font-medium text-mq-white">
                                {item.clientName ?? 'Cliente'}
                              </p>
                              {item.isPreRegistered && (
                                <ContactChannelBadge
                                  channel={
                                    item.clientContactChannel ??
                                    (item.clientPhone ? 'whatsapp' : 'instagram')
                                  }
                                />
                              )}
                              {item.clientId && allergyMap.has(item.clientId) && (
                                <span
                                  data-testid={`agenda-allergy-badge-${item.id}`}
                                  title={`Alergia / Sensibilidade: ${allergyMap.get(item.clientId)}`}
                                  className="inline-flex shrink-0 items-center gap-0.5 rounded border border-amber-400/55 bg-amber-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                                >
                                  <AlertTriangle size={9} aria-hidden="true" />
                                  <span>Alergia</span>
                                </span>
                              )}
                            </div>
                            {item.clientPhone ? (
                              <p className="truncate font-mono text-[10px] text-mq-muted tabular-nums">
                                {item.clientPhone}
                              </p>
                            ) : item.isPreRegistered ? (
                              <p className="truncate text-[10px] text-mq-muted">
                                Pré-cadastro pendente
                              </p>
                            ) : null}
                          </td>

                          <td className="max-w-[180px] px-2 py-2.5">
                            <p className="truncate font-medium text-mq-white">
                              {item.serviceName}
                            </p>
                            <p className="truncate font-mono text-[10px] text-mq-muted tabular-nums">
                              {SERVICE_PERIOD_LABELS[item.period ?? derivePeriodFromTime(item.startTime)]}
                              {item.bookingCode ? ` · ${item.bookingCode}` : ''}
                            </p>
                          </td>

                          <td className="px-2 py-2.5 font-mono text-[11px] font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                            {formatPriceBRL(item.price)}
                          </td>

                          <td className="px-2 py-2.5 whitespace-nowrap">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`text-[11px] font-semibold ${statusTextColor(item.status)}`}
                              >
                                {APPOINTMENT_STATUS_LABELS[item.status]}
                              </span>
                              {isActiveAppointmentPastDue(
                                item,
                                clock.todayIso,
                                clock.minutesNow,
                              ) && (
                                <span
                                  data-testid={`agenda-past-due-badge-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/55 bg-amber-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                                >
                                  <Clock size={10} aria-hidden="true" />
                                  <span>Aguardando decisão</span>
                                </span>
                              )}
                              {item.attendanceStatus === 'confirmed_by_client' && (
                                <span
                                  data-testid={`agenda-attendance-confirmed-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300"
                                >
                                  <CheckCircle2 size={10} aria-hidden="true" />
                                  <span>Presença Confirmada</span>
                                </span>
                              )}
                              {item.rescheduledFromId && (
                                <div
                                  data-testid={`agenda-rescheduled-badge-${item.id}`}
                                  className="inline-flex flex-col items-start rounded border border-sky-400/45 bg-sky-950/40 px-1.5 py-0.5 text-[9px] text-sky-200"
                                >
                                  <span className="inline-flex items-center gap-1 font-semibold">
                                    <CalendarClock size={10} aria-hidden="true" />
                                    <span>Reagendado</span>
                                  </span>
                                  {item.previousAppointmentDate &&
                                    item.previousStartTime && (
                                      <span className="font-mono text-[9px] text-sky-200/85 tabular-nums">
                                        Antes:{' '}
                                        {formatDateBR(item.previousAppointmentDate)} às{' '}
                                        {item.previousStartTime.slice(0, 5)}
                                      </span>
                                    )}
                                </div>
                              )}
                              {item.attendanceStatus === 'reschedule_requested' && (
                                <button
                                  type="button"
                                  data-testid={`agenda-attendance-reschedule-${item.id}`}
                                  onClick={() => setRescheduleTarget(item)}
                                  title="Clique para reagendar este atendimento agora"
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/55 bg-amber-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200 transition-colors hover:bg-amber-400 hover:text-mq-black"
                                >
                                  <CalendarClock size={10} aria-hidden="true" />
                                  <span>Pediu Reagendamento</span>
                                </button>
                              )}
                              {(item.renewalRequest?.status === 'pending' ||
                                pendingRenewalByAppointmentId.has(item.id)) && (
                                <button
                                  type="button"
                                  data-testid={`agenda-renewal-pending-badge-${item.id}`}
                                  onClick={() => setViewMode('renewals')}
                                  className="inline-flex items-center gap-1 rounded border border-mq-gold/60 bg-mq-gold/15 px-1.5 py-0.5 text-[9px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                                >
                                  <AlertTriangle size={10} aria-hidden="true" />
                                  <span>Renovação Pendente</span>
                                </button>
                              )}
                              {(() => {
                                const deferredDue =
                                  item.paymentDueDate ??
                                  (import.meta.env.DEV
                                    ? getPreviewDeferredDueDatesByAppointment().get(
                                        item.id,
                                      )?.dueDate ?? null
                                    : null);
                                const badge = formatDeferredPaymentBadge(deferredDue);
                                return badge ? (
                                  <p
                                    data-testid={`agenda-deferred-badge-${item.id}`}
                                    className="inline-flex items-center rounded border border-amber-400/50 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                                  >
                                    {badge}
                                  </p>
                                ) : null;
                              })()}
                                {item.status === 'completed' &&
                                  item.completedEarly &&
                                  item.actualCompletionDate && (
                                    <span
                                      data-testid={`agenda-early-completion-badge-${item.id}`}
                                      className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-950/40 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300"
                                    >
                                      Concluído em{' '}
                                      {formatDateBR(item.actualCompletionDate)}
                                    </span>
                                  )}
                            </div>
                          </td>

                          <td className="px-2.5 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {item.status === 'pending' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    void handleQuickStatus(item, 'confirmed');
                                  }}
                                  aria-label={`Confirmar reserva de ${item.clientName ?? 'cliente'}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-400/40 bg-mq-black px-1.5 text-[10px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-950/60"
                                >
                                  <Check size={11} aria-hidden="true" />
                                  <span>Confirmar</span>
                                </button>
                              )}
                              {isActionableStatus(item.status) && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`agenda-complete-btn-${item.id}`}
                                  onClick={() => openCompleteModal(item)}
                                  aria-label={`Concluir atendimento de ${item.clientName ?? 'cliente'}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-mq-gold/50 bg-mq-black px-1.5 text-[10px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                                >
                                  <CheckCircle2 size={11} aria-hidden="true" />
                                  <span>Concluir</span>
                                </button>
                              )}
                              {item.status === 'completed' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  data-testid={`agenda-revert-btn-${item.id}`}
                                  onClick={() => openRevertModal(item)}
                                  aria-label={`Reverter conclusão de ${item.clientName ?? 'cliente'}`}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-400/50 bg-amber-950/35 px-2 text-[10px] font-semibold text-amber-200 transition-colors hover:bg-amber-950/65"
                                >
                                  <RotateCcw size={11} aria-hidden="true" />
                                  <span>Reverter Conclusão</span>
                                </button>
                              )}
                                {isActionableStatus(item.status) && (
                                <>
                                  <button
                                    type="button"
                                    disabled={reminderBusyId === item.id}
                                    data-testid={
                                      item.isPreRegistered
                                        ? 'agenda-remind-prereg-btn'
                                        : 'agenda-remind-registered-btn'
                                    }
                                    onClick={() => {
                                      void handleSendAppointmentReminder(item);
                                    }}
                                    aria-label={
                                      item.isPreRegistered
                                        ? `Relembrar cliente pré-cadastrada ${item.clientName ?? 'cliente'}`
                                        : `Enviar lembrete agora para ${item.clientName ?? 'cliente'}`
                                    }
                                    title={
                                      item.isPreRegistered
                                        ? 'Relembrar cliente com link único (WhatsApp/Instagram)'
                                        : 'Enviar lembrete agora (Gmail e Push PWA)'
                                    }
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-mq-gold/55 bg-mq-black px-1.5 text-[10px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
                                  >
                                    {reminderBusyId === item.id ? (
                                      <Loader2
                                        size={11}
                                        className="animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <BellRing size={11} aria-hidden="true" />
                                    )}
                                    <span>
                                      {item.isPreRegistered
                                        ? 'Relembrar'
                                        : 'Lembrete'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="agenda-reschedule-btn"
                                    onClick={() => setRescheduleTarget(item)}
                                    aria-label={`Reagendar atendimento de ${item.clientName ?? 'cliente'}`}
                                    title="Reagendar"
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-sky-400/45 bg-mq-black px-1.5 text-[10px] font-semibold text-sky-200 transition-colors hover:bg-sky-950/60"
                                  >
                                    <CalendarClock size={11} aria-hidden="true" />
                                    <span>Reagendar</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="agenda-cancel-btn"
                                    onClick={() => setCancelTarget(item)}
                                    aria-label={`Cancelar agendamento de ${item.clientName ?? 'cliente'}`}
                                    title="Cancelar agendamento"
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-amber-400/45 bg-mq-black text-amber-200 transition-colors hover:bg-amber-950/55"
                                  >
                                    <Ban size={12} aria-hidden="true" />
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setPaymentModalTarget({
                                    appointmentId: item.id,
                                    clientId: item.clientId,
                                    preClientId: item.preRegisteredClientId ?? null,
                                    clientName: item.clientName ?? 'Cliente',
                                    clientPhone: item.clientPhone,
                                    contactChannel: item.clientContactChannel ?? null,
                                    serviceName: item.serviceName,
                                    scheduledDate: item.scheduledDate,
                                    startTime: item.startTime,
                                    bookingCode: item.bookingCode,
                                    totalPrice: item.price,
                                  })
                                }
                                aria-label={`Lançar pagamento de ${item.clientName ?? 'cliente'}`}
                                title="Lançar pagamento"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-gold/45 bg-mq-black text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                              >
                                <ReceiptText size={12} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                aria-label={`Editar reserva ${item.serviceName}`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                              >
                                <Pencil size={12} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                data-testid={`agenda-delete-btn-${item.id}`}
                                onClick={() => openDeleteAppointmentModal(item)}
                                title="Excluir agendamento"
                                aria-label={`Excluir agendamento ${item.serviceName}`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-red-400/35 bg-mq-black text-red-300 transition-colors hover:border-red-400/70 hover:bg-red-950/60 disabled:opacity-50"
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="space-y-2.5 p-2.5">
                  {filteredAppointments.map((item) => {
                    const isBusy = busyRowId === item.id;
                    return (
                      <div
                        key={item.id}
                        data-testid="admin-appointment-card"
                        className="flex flex-col gap-2 rounded-xl border border-mq-border bg-mq-black px-3 py-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-[11px]">
                              <span
                                className={`font-semibold ${statusTextColor(item.status)}`}
                              >
                                {APPOINTMENT_STATUS_LABELS[item.status]}
                              </span>
                              <span className="text-mq-muted">
                                {' '}
                                · {formatDateBR(item.scheduledDate)} · {item.startTime}–{item.endTime}
                              </span>
                            </p>
                            <h3 className="mt-0.5 truncate text-sm font-semibold text-mq-white">
                              {item.serviceName}
                            </h3>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-xs text-mq-muted">
                                {item.clientName ?? 'Cliente'}
                                {item.clientPhone ? ` · ${item.clientPhone}` : ''}
                              </p>
                              {item.isPreRegistered && (
                                <ContactChannelBadge
                                  channel={
                                    item.clientContactChannel ??
                                    (item.clientPhone ? 'whatsapp' : 'instagram')
                                  }
                                />
                              )}
                              {item.clientId && allergyMap.has(item.clientId) && (
                                <span
                                  data-testid={`agenda-allergy-badge-${item.id}`}
                                  title={`Alergia / Sensibilidade: ${allergyMap.get(item.clientId)}`}
                                  className="inline-flex shrink-0 items-center gap-0.5 rounded border border-amber-400/55 bg-amber-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                                >
                                  <AlertTriangle size={9} aria-hidden="true" />
                                  <span>Alergia</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              {isActiveAppointmentPastDue(
                                item,
                                clock.todayIso,
                                clock.minutesNow,
                              ) && (
                                <span
                                  data-testid={`agenda-past-due-badge-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/55 bg-amber-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                                >
                                  <Clock size={10} aria-hidden="true" />
                                  <span>Aguardando decisão</span>
                                </span>
                              )}
                              {item.attendanceStatus === 'confirmed_by_client' && (
                                <span
                                  data-testid={`agenda-attendance-confirmed-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300"
                                >
                                  <CheckCircle2 size={10} aria-hidden="true" />
                                  <span>Presença Confirmada</span>
                                </span>
                              )}
                              {item.rescheduledFromId && (
                                <span
                                  data-testid={`agenda-rescheduled-badge-${item.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-sky-400/45 bg-sky-950/40 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200"
                                >
                                  <CalendarClock size={10} aria-hidden="true" />
                                  <span>
                                    Reagendado
                                    {item.previousAppointmentDate &&
                                    item.previousStartTime
                                      ? ` · Antes: ${formatDateBR(item.previousAppointmentDate)} às ${item.previousStartTime.slice(0, 5)}`
                                      : ''}
                                  </span>
                                </span>
                              )}
                              {item.attendanceStatus === 'reschedule_requested' && (
                                <button
                                  type="button"
                                  data-testid={`agenda-attendance-reschedule-${item.id}`}
                                  onClick={() => setRescheduleTarget(item)}
                                  className="inline-flex items-center gap-1 rounded border border-amber-400/55 bg-amber-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                                >
                                  <CalendarClock size={10} aria-hidden="true" />
                                  <span>Pediu Reagendamento</span>
                                </button>
                              )}
                              {(item.renewalRequest?.status === 'pending' ||
                                pendingRenewalByAppointmentId.has(item.id)) && (
                                <button
                                  type="button"
                                  data-testid={`agenda-renewal-pending-badge-${item.id}`}
                                  onClick={() => setViewMode('renewals')}
                                  className="inline-flex items-center gap-1 rounded border border-mq-gold/60 bg-mq-gold/15 px-1.5 py-0.5 text-[9px] font-semibold text-mq-gold"
                                >
                                  <AlertTriangle size={10} aria-hidden="true" />
                                  <span>Renovação Pendente</span>
                                </button>
                              )}
                              {(() => {
                                const deferredDue =
                                  item.paymentDueDate ??
                                  (import.meta.env.DEV
                                    ? getPreviewDeferredDueDatesByAppointment().get(
                                        item.id,
                                      )?.dueDate ?? null
                                    : null);
                                const badge = formatDeferredPaymentBadge(deferredDue);
                                return badge ? (
                                  <p
                                    data-testid={`agenda-deferred-badge-${item.id}`}
                                    className="inline-flex items-center rounded border border-amber-400/50 bg-amber-950/40 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                                  >
                                    {badge}
                                  </p>
                                ) : null;
                              })()}
                              {item.status === 'completed' &&
                                item.completedEarly &&
                                item.actualCompletionDate && (
                                  <span
                                    data-testid={`agenda-early-completion-badge-${item.id}`}
                                    className="inline-flex items-center rounded border border-emerald-500/45 bg-emerald-950/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
                                  >
                                    Concluído em{' '}
                                    {formatDateBR(item.actualCompletionDate)}
                                  </span>
                                )}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                            {formatPriceBRL(item.price)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {item.status === 'pending' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                void handleQuickStatus(item, 'confirmed');
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-400/40 bg-mq-black px-2 text-[11px] font-semibold text-emerald-300"
                            >
                              <Check size={12} aria-hidden="true" />
                              <span>Confirmar</span>
                            </button>
                          )}
                          {isActionableStatus(item.status) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              data-testid={`agenda-complete-btn-${item.id}`}
                              onClick={() => openCompleteModal(item)}
                              aria-label={`Concluir atendimento de ${item.clientName ?? 'cliente'}`}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-black px-2 text-[11px] font-semibold text-mq-gold"
                            >
                              <CheckCircle2 size={12} aria-hidden="true" />
                              <span>Concluir</span>
                            </button>
                          )}
                          {item.status === 'completed' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              data-testid={`agenda-revert-btn-${item.id}`}
                              onClick={() => openRevertModal(item)}
                              aria-label={`Reverter conclusão de ${item.clientName ?? 'cliente'}`}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-950/35 px-2.5 text-[11px] font-semibold text-amber-200"
                            >
                              <RotateCcw size={12} aria-hidden="true" />
                              <span>Reverter Conclusão</span>
                            </button>
                          )}
                          {isActionableStatus(item.status) && (
                            <>
                              <button
                                type="button"
                                disabled={reminderBusyId === item.id}
                                data-testid={
                                  item.isPreRegistered
                                    ? 'agenda-remind-prereg-btn'
                                    : 'agenda-remind-registered-btn'
                                }
                                onClick={() => {
                                  void handleSendAppointmentReminder(item);
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/55 bg-mq-black px-2 text-[11px] font-semibold text-mq-gold disabled:opacity-50"
                              >
                                {reminderBusyId === item.id ? (
                                  <Loader2
                                    size={12}
                                    className="animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <BellRing size={12} aria-hidden="true" />
                                )}
                                <span>
                                  {item.isPreRegistered
                                    ? 'Relembrar Cliente'
                                    : 'Enviar Lembrete Agora'}
                                </span>
                              </button>
                              <button
                                type="button"
                                data-testid="agenda-reschedule-btn"
                                onClick={() => setRescheduleTarget(item)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-sky-400/45 bg-mq-black px-2 text-[11px] font-semibold text-sky-200"
                              >
                                <CalendarClock size={12} aria-hidden="true" />
                                <span>Reagendar</span>
                              </button>
                              <button
                                type="button"
                                data-testid="agenda-cancel-btn"
                                onClick={() => setCancelTarget(item)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-400/45 bg-mq-black px-2 text-[11px] font-semibold text-amber-200"
                              >
                                <Ban size={12} aria-hidden="true" />
                                <span>Cancelar</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setPaymentModalTarget({
                                appointmentId: item.id,
                                clientId: item.clientId,
                                preClientId: item.preRegisteredClientId ?? null,
                                clientName: item.clientName ?? 'Cliente',
                                clientPhone: item.clientPhone,
                                contactChannel: item.clientContactChannel ?? null,
                                serviceName: item.serviceName,
                                scheduledDate: item.scheduledDate,
                                startTime: item.startTime,
                                bookingCode: item.bookingCode,
                                totalPrice: item.price,
                              })
                            }
                            aria-label={`Lançar pagamento de ${item.clientName ?? 'cliente'}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold"
                          >
                            <ReceiptText size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            aria-label={`Editar reserva ${item.serviceName}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white"
                          >
                            <Pencil size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            data-testid={`agenda-delete-btn-${item.id}`}
                            onClick={() => openDeleteAppointmentModal(item)}
                            title="Excluir agendamento"
                            aria-label={`Excluir agendamento ${item.serviceName}`}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-400/40 bg-mq-black px-2 text-[11px] font-semibold text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            <span>Excluir</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
        )}
      </div>

      {/* Modal Completo de Criação e Edição de Agendamento/Reserva */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            editingAppointment ? 'Editar agendamento' : 'Novo agendamento'
          }
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
          onClick={(event) => {
            if (event.target === event.currentTarget && !saving) {
              setModalOpen(false);
            }
          }}
        >
          <form
            onSubmit={(event) => {
              void handleFormSubmit(event);
            }}
            data-testid="admin-appointment-modal-form"
            className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
              <div>
                <p className="text-xs font-medium text-mq-gold">
                  Agenda do Estúdio
                </p>
                <h2 className="font-display text-lg font-semibold text-mq-white">
                  {editingAppointment
                    ? 'Editar Agendamento e Valores'
                    : 'Novo Agendamento Manual'}
                </h2>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                aria-label="Fechar modal de agendamento"
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 px-5 py-4">
              {formError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  {formError}
                </div>
              )}

              {!editingAppointment && (
                <div className="space-y-3 rounded-lg border border-mq-border bg-mq-black p-3.5">
                  <div
                    role="tablist"
                    aria-label="Tipo de cliente para agendamento manual"
                    className="grid grid-cols-2 gap-1.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      data-testid="manual-booking-tab-registered"
                      aria-selected={form.clientTab === 'registered'}
                      onClick={() =>
                        setForm((prev) => ({ ...prev, clientTab: 'registered' }))
                      }
                      className={`min-h-[36px] rounded-md border px-2.5 text-xs font-semibold transition-colors ${
                        form.clientTab === 'registered'
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      Cliente Cadastrado
                    </button>
                    <button
                      type="button"
                      role="tab"
                      data-testid="manual-booking-tab-prereg"
                      aria-selected={form.clientTab === 'pre_registered'}
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          clientTab: 'pre_registered',
                          preRegisteredClientId:
                            prev.preRegisteredClientId ||
                            preRegisteredClients.find(
                              (p) =>
                                (p.status ?? 'pending') === 'pending' &&
                                !p.claimedUserId,
                            )?.id || '__new__',
                        }))
                      }
                      className={`min-h-[36px] rounded-md border px-2.5 text-xs font-semibold transition-colors ${
                        form.clientTab === 'pre_registered'
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      Cliente Pré-cadastrado
                    </button>
                  </div>

                  {form.clientTab === 'registered' ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="adm-apt-client"
                          className="block text-xs font-medium text-mq-white"
                        >
                          Selecionar cliente cadastrada ({clients.length})
                        </label>
                        <button
                          type="button"
                          onClick={() => void loadData({ forceRefresh: true, silent: true })}
                          className="text-[11px] font-medium text-mq-gold hover:underline"
                        >
                          Atualizar lista
                        </button>
                      </div>
                      <input
                        type="search"
                        aria-label="Filtrar cliente cadastrada por nome, telefone ou e-mail"
                        value={clientModalSearch}
                        onChange={(event) => {
                          const q = event.target.value;
                          setClientModalSearch(q);
                          const normQ = q.trim().toLowerCase();
                          if (normQ) {
                            const matched = clients.find((c) =>
                              `${c.fullName} ${c.phone} ${c.email}`
                                .toLowerCase()
                                .includes(normQ),
                            );
                            if (matched) {
                              setForm((prev) => ({
                                ...prev,
                                clientId: matched.id,
                              }));
                            }
                          }
                        }}
                        placeholder="Filtrar por nome, telefone ou e-mail..."
                        className="h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted focus:border-mq-gold focus:outline-none"
                      />
                      {(() => {
                        const normQ = clientModalSearch.trim().toLowerCase();
                        const filteredModalClients = normQ
                          ? clients.filter((c) =>
                              `${c.fullName} ${c.phone} ${c.email}`
                                .toLowerCase()
                                .includes(normQ),
                            )
                          : clients;
                        return (
                          <select
                            id="adm-apt-client"
                            required
                            value={form.clientId}
                            onChange={(event) =>
                              setForm((prev) => ({
                                ...prev,
                                clientId: event.target.value,
                              }))
                            }
                            className="h-11 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                          >
                            {filteredModalClients.length === 0 ? (
                              <option value="">
                                Nenhuma cliente encontrada com esse filtro
                              </option>
                            ) : (
                              filteredModalClients.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.fullName}
                                  {c.phone ? ` · ${c.phone}` : ''}
                                  {c.email ? ` (${c.email})` : ''}
                                </option>
                              ))
                            )}
                          </select>
                        );
                      })()}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <label
                          htmlFor="adm-apt-prereg-select"
                          className="block text-xs font-medium text-mq-white"
                        >
                          Pré-cadastro (WhatsApp ou Instagram)
                        </label>
                        <select
                          id="adm-apt-prereg-select"
                          data-testid="manual-booking-prereg-select"
                          value={form.preRegisteredClientId}
                          onChange={(event) =>
                            setForm((prev) => ({
                              ...prev,
                              preRegisteredClientId: event.target.value,
                            }))
                          }
                          className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                        >
                          <option value="__new__">
                            + Pré-cadastro rápido
                          </option>
                          {preRegisteredClients
                            .filter(
                              (p) =>
                                (p.status ?? 'pending') === 'pending' &&
                                !p.claimedUserId,
                            )
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.firstName} (
                                {p.contactChannel === 'instagram'
                                  ? 'Instagram'
                                  : p.phone ?? 'WhatsApp'}
                                )
                              </option>
                            ))}
                        </select>
                      </div>

                      {(!form.preRegisteredClientId ||
                        form.preRegisteredClientId === '__new__') && (
                        <div className="space-y-2.5">
                          <div>
                            <span className="mb-1 block text-[11px] font-medium text-mq-gold">
                              Canal de contato
                            </span>
                            <ContactChannelSelector
                              value={form.inlinePreChannel}
                              onChange={(next) =>
                                setForm((prev) => ({
                                  ...prev,
                                  inlinePreChannel: next,
                                  inlinePrePhone:
                                    next === 'instagram' ? '' : prev.inlinePrePhone,
                                }))
                              }
                              testIdPrefix="inline-prereg-channel"
                              compact
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <div
                              className={
                                form.inlinePreChannel === 'instagram'
                                  ? 'sm:col-span-2'
                                  : ''
                              }
                            >
                              <label
                                htmlFor="adm-inline-pre-name"
                                className="block text-[11px] font-medium text-mq-gold"
                              >
                                Primeiro Nome
                              </label>
                              <input
                                id="adm-inline-pre-name"
                                data-testid="inline-prereg-name-input"
                                type="text"
                                required
                                placeholder="Ex.: Juliana"
                                value={form.inlinePreFirstName}
                                onChange={(event) =>
                                  setForm((prev) => ({
                                    ...prev,
                                    inlinePreFirstName: event.target.value,
                                  }))
                                }
                                className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                              />
                            </div>
                            {form.inlinePreChannel === 'whatsapp' && (
                              <div>
                                <label
                                  htmlFor="adm-inline-pre-phone"
                                  className="block text-[11px] font-medium text-mq-gold"
                                >
                                  Telefone / WhatsApp
                                </label>
                                <input
                                  id="adm-inline-pre-phone"
                                  data-testid="inline-prereg-phone-input"
                                  type="tel"
                                  required
                                  placeholder="(69) 99999-0000"
                                  value={form.inlinePrePhone}
                                  onChange={(event) =>
                                    setForm((prev) => ({
                                      ...prev,
                                      inlinePrePhone: formatPhone(
                                        event.target.value,
                                      ),
                                    }))
                                  }
                                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                                />
                              </div>
                            )}
                          </div>
                          {form.inlinePreChannel === 'instagram' && (
                            <p
                              data-testid="inline-prereg-instagram-caption"
                              className="rounded-lg border border-mq-gold/30 bg-mq-charcoal px-3 py-2 text-[11px] leading-relaxed text-mq-muted"
                            >
                              {INSTAGRAM_PREREG_HELPER_TEXT}
                            </p>
                          )}
                        </div>
                      )}
                      {(() => {
                        const selectedPre = preRegisteredClients.find(
                          (p) => p.id === form.preRegisteredClientId,
                        );
                        const effectiveChannel =
                          !form.preRegisteredClientId ||
                          form.preRegisteredClientId === '__new__'
                            ? form.inlinePreChannel
                            : selectedPre?.contactChannel ?? 'whatsapp';
                        return (
                          <p className="text-[11px] text-mq-muted">
                            {effectiveChannel === 'instagram'
                              ? 'Ao salvar, o sistema gera o link único e abre a mensagem pronta para copiar e colar no Direct do Instagram.'
                              : 'Ao salvar, o sistema gera automaticamente um link único para a cliente concluir o cadastro e o botão de envio no WhatsApp.'}
                          </p>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="adm-apt-service-select"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Serviço do catálogo
                  </label>
                  <select
                    id="adm-apt-service-select"
                    value={form.serviceId}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      const match = services.find((s) => s.id === nextId);
                      setForm((prev) => ({
                        ...prev,
                        serviceId: nextId,
                        serviceName: match ? match.name : prev.serviceName,
                        price: match ? String(match.price) : prev.price,
                        durationMinutes: match
                          ? String(match.durationMinutes)
                          : prev.durationMinutes,
                        endTime: match
                          ? addMinutesToTime(
                              prev.startTime,
                              match.durationMinutes,
                            )
                          : prev.endTime,
                      }));
                    }}
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    <option value="">Personalizado</option>
                    {services.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} ({formatPriceBRL(svc.price)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="adm-apt-service-name"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Nome exibido na reserva
                  </label>
                  <input
                    id="adm-apt-service-name"
                    type="text"
                    required
                    value={form.serviceName}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        serviceName: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="adm-apt-price"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Preço (R$)
                  </label>
                  <input
                    id="adm-apt-price"
                    type="text"
                    inputMode="decimal"
                    required
                    placeholder="0,00"
                    value={form.price}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        price: sanitizeDecimalInput(event.target.value),
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-gold tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adm-apt-duration"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Duração (min)
                  </label>
                  <input
                    id="adm-apt-duration"
                    type="text"
                    inputMode="numeric"
                    required
                    placeholder="60"
                    value={form.durationMinutes}
                    onChange={(event) => {
                      const val = sanitizeIntegerInput(event.target.value);
                      const mins = Number(val);
                      setForm((prev) => ({
                        ...prev,
                        durationMinutes: val,
                        endTime:
                          Number.isFinite(mins) && mins > 0
                            ? addMinutesToTime(prev.startTime, mins)
                            : prev.endTime,
                      }));
                    }}
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div className="col-span-2 sm:col-span-1">
                  <label
                    htmlFor="adm-apt-status"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Status
                  </label>
                  <select
                    id="adm-apt-status"
                    value={form.status}
                    disabled={editingAppointment?.status === 'completed'}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        status: event.target.value as AppointmentStatus,
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none disabled:opacity-60"
                  >
                    {APPOINTMENT_STATUS_ORDER.filter(
                      (st) =>
                        st !== 'completed' ||
                        editingAppointment?.status === 'completed',
                    ).map((st) => (
                      <option key={st} value={st}>
                        {APPOINTMENT_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Data, Início e Término com ícones visíveis, cálculo automático de duração e alerta de conflito */}
              <div className="space-y-2.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="adm-apt-date"
                      className="flex items-center gap-1.5 text-xs font-medium text-mq-white"
                    >
                      <CalendarDays size={13} className="text-mq-gold" aria-hidden="true" />
                      <span>Data</span>
                    </label>
                    <input
                      id="adm-apt-date"
                      data-testid="adm-apt-date-input"
                      type="date"
                      required
                      value={form.scheduledDate}
                      onChange={(event) =>
                        setForm((prev) => ({
                          ...prev,
                          scheduledDate: event.target.value,
                        }))
                      }
                      className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="adm-apt-start"
                      className={`flex items-center gap-1.5 text-xs font-medium ${
                        modalTimeConflicts.length > 0 ? 'text-red-300' : 'text-mq-white'
                      }`}
                    >
                      <Clock
                        size={13}
                        className={modalTimeConflicts.length > 0 ? 'text-red-400' : 'text-mq-gold'}
                        aria-hidden="true"
                      />
                      <span>Início</span>
                    </label>
                    <input
                      id="adm-apt-start"
                      data-testid="adm-apt-start-input"
                      data-conflict={modalTimeConflicts.length > 0 ? 'true' : 'false'}
                      type="time"
                      required
                      value={form.startTime}
                      onChange={(event) => {
                        const nextStart = event.target.value;
                        setForm((prev) => {
                          if (!nextStart) {
                            return { ...prev, startTime: nextStart };
                          }
                          const computedDuration = computeDurationFromTimes(
                            nextStart,
                            prev.endTime,
                          );
                          if (computedDuration !== null) {
                            return {
                              ...prev,
                              startTime: nextStart,
                              durationMinutes: String(computedDuration),
                            };
                          }
                          const fallbackMins = Number(prev.durationMinutes) || 60;
                          return {
                            ...prev,
                            startTime: nextStart,
                            endTime: addMinutesToTime(nextStart, fallbackMins),
                          };
                        });
                      }}
                      className={`mt-1.5 h-11 w-full rounded-lg border px-3 font-mono text-xs tabular-nums [color-scheme:dark] focus:outline-none ${
                        modalTimeConflicts.length > 0
                          ? 'border-red-500 bg-red-950/40 font-semibold text-red-300 ring-1 ring-red-500/60 focus:border-red-400'
                          : 'border-mq-border bg-mq-black text-mq-white focus:border-mq-gold'
                      }`}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="adm-apt-end"
                      className={`flex items-center gap-1.5 text-xs font-medium ${
                        modalTimeConflicts.length > 0 ? 'text-red-300' : 'text-mq-white'
                      }`}
                    >
                      <Clock
                        size={13}
                        className={modalTimeConflicts.length > 0 ? 'text-red-400' : 'text-mq-gold'}
                        aria-hidden="true"
                      />
                      <span>Término</span>
                    </label>
                    <input
                      id="adm-apt-end"
                      data-testid="adm-apt-end-input"
                      data-conflict={modalTimeConflicts.length > 0 ? 'true' : 'false'}
                      type="time"
                      required
                      value={form.endTime}
                      onChange={(event) => {
                        const nextEnd = event.target.value;
                        setForm((prev) => {
                          const computedDuration = computeDurationFromTimes(
                            prev.startTime,
                            nextEnd,
                          );
                          return {
                            ...prev,
                            endTime: nextEnd,
                            durationMinutes:
                              computedDuration !== null
                                ? String(computedDuration)
                                : prev.durationMinutes,
                          };
                        });
                      }}
                      className={`mt-1.5 h-11 w-full rounded-lg border px-3 font-mono text-xs tabular-nums [color-scheme:dark] focus:outline-none ${
                        modalTimeConflicts.length > 0
                          ? 'border-red-500 bg-red-950/40 font-semibold text-red-300 ring-1 ring-red-500/60 focus:border-red-400'
                          : 'border-mq-border bg-mq-black text-mq-white focus:border-mq-gold'
                      }`}
                    />
                  </div>
                </div>

                {modalDateEvaluation.isClosed && (
                  <div
                    role="alert"
                    data-testid="adm-apt-closed-day-alert"
                    className="flex items-start justify-between gap-2.5 rounded-lg border border-amber-400/60 bg-amber-950/45 px-3 py-2.5 text-xs text-amber-100"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertTriangle
                        size={14}
                        className="mt-0.5 shrink-0 text-amber-300"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="font-semibold text-amber-200">
                          {modalDateEvaluation.fullDayLabel} — Dia fechado para agendamentos
                        </p>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-amber-100/90">
                          {modalDateEvaluation.warningMessage}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWorkingDaysModalOpen(true)}
                      className="shrink-0 rounded-md border border-mq-gold/55 bg-mq-gold/10 px-2.5 py-1 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
                    >
                      Alterar em Dias de Atendimento
                    </button>
                  </div>
                )}

                {!modalDateEvaluation.isClosed &&
                  modalOutsideWorkingHours &&
                  modalDateEvaluation.day && (
                    <div
                      role="alert"
                      data-testid="adm-apt-outside-hours-alert"
                      className="flex items-start gap-2 rounded-lg border border-amber-400/60 bg-amber-950/45 px-3 py-2 text-xs text-amber-100"
                    >
                      <AlertTriangle
                        size={14}
                        className="mt-0.5 shrink-0 text-amber-300"
                        aria-hidden="true"
                      />
                      <span>
                        Horário fora da janela configurada para{' '}
                        <strong>{modalDateEvaluation.fullDayLabel}</strong> (
                        {modalDateEvaluation.day.openTime} às{' '}
                        {modalDateEvaluation.day.closeTime}).
                      </span>
                    </div>
                  )}

                {modalTimeConflicts.length > 0 && (
                  <div
                    role="alert"
                    data-testid="adm-apt-conflict-alert"
                    className="flex items-start gap-2 rounded-lg border border-red-500/70 bg-red-950/50 px-3 py-2 text-xs text-red-200"
                  >
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-red-400" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-semibold text-red-200">
                        Horário em conflito com agendamento ativo:
                      </p>
                      <p className="mt-0.5 text-[11px] text-red-200/90">
                        {modalTimeConflicts
                          .map(
                            (c) =>
                              `${formatTimeShort(c.startTime)}–${formatTimeShort(c.endTime)} (${c.clientName ?? 'Cliente'} · ${c.serviceName})`,
                          )
                          .join(' | ')}
                      </p>
                    </div>
                  </div>
                )}

                <AdminBookingCalendarPanel
                  selectedDate={form.scheduledDate}
                  appointments={appointments}
                  blocks={activeBlocks}
                  workingDaysConfig={workingDaysConfig}
                  excludeAppointmentId={editingAppointment?.id ?? null}
                  conflictingIds={modalConflictIdSet}
                  onSelectDate={(iso) =>
                    setForm((prev) => ({ ...prev, scheduledDate: iso }))
                  }
                  onPickStartAfter={(endHHMM) => {
                    setForm((prev) => {
                      const mins = Number(prev.durationMinutes) || 60;
                      return {
                        ...prev,
                        startTime: endHHMM,
                        endTime: addMinutesToTime(endHHMM, mins),
                      };
                    });
                  }}
                  onOpenWorkingDays={() => setWorkingDaysModalOpen(true)}
                />
              </div>

              <div>
                <label
                  htmlFor="adm-apt-notes"
                  className="block text-xs font-medium text-mq-white"
                >
                  Observações
                </label>
                <textarea
                  id="adm-apt-notes"
                  rows={2}
                  value={form.notes}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, notes: event.target.value }))
                  }
                  placeholder="Detalhes do atendimento..."
                  className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              {form.status === 'cancelled' && (
                <div>
                  <label
                    htmlFor="adm-apt-cancel-reason"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Motivo do cancelamento
                  </label>
                  <input
                    id="adm-apt-cancel-reason"
                    type="text"
                    value={form.cancellationReason}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        cancellationReason: event.target.value,
                      }))
                    }
                    placeholder="Opcional..."
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
              )}
            </div>

            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-mq-border bg-mq-black px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {editingAppointment &&
                  (editingAppointment.status === 'confirmed' ||
                    editingAppointment.status === 'in_progress' ||
                    editingAppointment.status === 'pending') && (
                    <button
                      type="button"
                      disabled={saving}
                      data-testid="edit-modal-open-complete-btn"
                      onClick={() => {
                        const current = editingAppointment;
                        setModalOpen(false);
                        openCompleteModal(current);
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-gold/10 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                    >
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>Concluir Atendimento</span>
                    </button>
                  )}
                {editingAppointment?.status === 'completed' && (
                  <button
                    type="button"
                    disabled={saving}
                    data-testid="edit-modal-open-revert-btn"
                    onClick={() => {
                      const current = editingAppointment;
                      setModalOpen(false);
                      openRevertModal(current);
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/55 bg-amber-950/40 px-3 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-950/70"
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reverter Conclusão</span>
                  </button>
                )}
                {editingAppointment && (
                  <button
                    type="button"
                    disabled={saving || deletingAppointment}
                    data-testid="edit-modal-delete-btn"
                    onClick={() => openDeleteAppointmentModal(editingAppointment)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-400/50 bg-red-950/35 px-3 text-xs font-semibold text-red-200 transition-colors hover:bg-red-600/85 hover:text-mq-white disabled:opacity-50"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Excluir</span>
                  </button>
                )}
              </div>

              <div className="ml-auto flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="inline-flex min-h-[42px] items-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted hover:text-mq-white"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={
                    saving ||
                    (!editingAppointment &&
                      (modalDateEvaluation.isClosed || modalOutsideWorkingHours))
                  }
                  className="inline-flex min-h-[42px] items-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
                >
                  {saving
                    ? 'Salvando...'
                    : editingAppointment
                      ? 'Salvar alterações'
                      : 'Criar agendamento'}
                </button>
              </div>
            </footer>
          </form>
        </div>
      )}

      {blockModalOpen && (
        <AdminQuickBlockModal
          sessionToken={sessionToken}
          defaultDate={
            dateFilter && dateFilter >= studioTodayYmd
              ? dateFilter
              : studioTodayYmd
          }
          appointments={appointments}
          blocks={activeBlocks}
          workingDaysConfig={workingDaysConfig}
          onBlocksChanged={(nextBlocks) => {
            setBlocks(filterActiveScheduleBlocks(nextBlocks, studioTodayYmd));
            setGridRefreshKey((prev) => prev + 1);
          }}
          onOpenWorkingDays={() => setWorkingDaysModalOpen(true)}
          onClose={() => setBlockModalOpen(false)}
        />
      )}

      {workingDaysModalOpen && (
        <AdminWorkingDaysModal
          onClose={() => setWorkingDaysModalOpen(false)}
          onSaved={() => {
            setGridRefreshKey((prev) => prev + 1);
            void loadData({ forceRefresh: true, silent: true });
          }}
        />
      )}

      <AdminPreRegistrationModal
        open={preRegModalOpen}
        sessionToken={sessionToken}
        preRegisteredClients={preRegisteredClients}
        onClose={() => setPreRegModalOpen(false)}
        onChanged={(nextList, feedbackMessage) => {
          setPreRegisteredClients(nextList);
          if (feedbackMessage) {
            setFeedback({ type: 'success', message: feedbackMessage });
          }
          void loadData({ forceRefresh: true, silent: true });
        }}
        onSchedulePreClient={(preId) => openCreateModal(preId)}
      />

      {rescheduleTarget && (
        <AdminRescheduleModal
          appointment={rescheduleTarget}
          sessionToken={sessionToken}
          settings={settings}
          onOpenWorkingDays={() => setWorkingDaysModalOpen(true)}
          onClose={() => setRescheduleTarget(null)}
          onRescheduled={(result) => {
            setFeedback({
              type: 'success',
              message: `Atendimento de ${result.clientName} reagendado para ${formatDateBR(result.newDate)} às ${result.newStartTime}.`,
            });
            void triggerBotWorkerSilently(sessionToken);
            void loadData({ forceRefresh: true, silent: true });
          }}
        />
      )}

      {cancelTarget && (
        <AdminCancelModal
          appointment={cancelTarget}
          sessionToken={sessionToken}
          onClose={() => setCancelTarget(null)}
          onCancelled={(result) => {
            const cancelledId = cancelTarget.id;
            setAppointments((prev) =>
              prev.filter((row) => row.id !== cancelledId),
            );
            setGridRefreshKey((prev) => prev + 1);
            invalidateSmartCache(
              APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
              { backgroundRefresh: true },
            );
            triggerFinancialRefresh();
            toast.success(
              result.slotReleased
                ? 'Agendamento cancelado, removido da agenda ativa e vaga liberada.'
                : 'Agendamento cancelado e movido para Configurações > Arquivos.',
            );
            void triggerBotWorkerSilently(sessionToken);
            void loadData({ forceRefresh: true, silent: true });
          }}
        />
      )}

      {/* Modal de Confirmação de Exclusão Definitiva de Agendamento (RPC admin_delete_appointment) */}
      {deleteTarget && (
        <div
          data-testid="agenda-delete-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agenda-delete-confirm-title"
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/85 p-3 sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget && !deletingAppointment) {
              setDeleteTarget(null);
              setDeleteReason('');
            }
          }}
        >
          <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-red-400/55 bg-mq-charcoal shadow-2xl">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/45 bg-red-950/40 text-red-300">
                  <Trash2 size={15} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold tracking-wider text-red-300 uppercase">
                    Confirmar Exclusão
                  </p>
                  <h2
                    id="agenda-delete-confirm-title"
                    className="truncate font-display text-base font-semibold text-mq-white"
                  >
                    Excluir agendamento
                  </h2>
                </div>
              </div>
              <button
                type="button"
                disabled={deletingAppointment}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteReason('');
                }}
                aria-label="Fechar confirmação de exclusão"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white disabled:opacity-50"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 p-4">
              <div className="rounded-lg border border-mq-border bg-mq-black p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-mq-white">
                        {deleteTarget.clientName ?? 'Cliente'}
                      </span>
                      {deleteTarget.isPreRegistered && (
                        <span className="rounded border border-mq-gold/45 bg-mq-gold/15 px-1.5 py-0.5 text-[10px] font-semibold text-mq-gold">
                          Pré-cadastrado
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs font-medium text-mq-gold">
                      {deleteTarget.serviceName}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                      {formatDateBR(deleteTarget.scheduledDate)} às{' '}
                      {formatTimeShort(deleteTarget.startTime)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[10px] uppercase tracking-wider text-mq-muted">
                      Valor
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold text-red-300 tabular-nums whitespace-nowrap">
                      {formatPriceBRL(deleteTarget.price)}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-mq-muted">
                O agendamento será excluído permanentemente da agenda e o valor
                previsto ou financeiro vinculado será removido automaticamente
                do Caixa. Uma cópia de auditoria ficará preservada em
                Configurações &gt; Arquivos.
              </p>

              <div>
                <label
                  htmlFor="agenda-delete-reason"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Motivo da exclusão (opcional)
                </label>
                <input
                  id="agenda-delete-reason"
                  data-testid="agenda-delete-reason-input"
                  type="text"
                  maxLength={240}
                  disabled={deletingAppointment}
                  value={deleteReason}
                  onChange={(event) => setDeleteReason(event.target.value)}
                  placeholder="Ex.: Agendamento duplicado ou desistência confirmada"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none disabled:opacity-50"
                />
              </div>
            </div>

            <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black/70 px-4 py-3 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={deletingAppointment}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteReason('');
                }}
                className="min-h-[40px] w-full rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-muted hover:text-mq-white disabled:opacity-50 sm:w-auto"
              >
                Cancelar
              </button>
              <button
                type="button"
                data-testid="agenda-delete-confirm-btn"
                disabled={deletingAppointment}
                onClick={() => {
                  void handleConfirmDeleteAppointment();
                }}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-red-400/70 bg-red-600/85 px-4 text-xs font-semibold text-mq-white transition-colors hover:bg-red-600 disabled:opacity-60 sm:w-auto"
              >
                {deletingAppointment ? (
                  <>
                    <Loader2
                      size={14}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    <span>Excluindo...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Confirmar Exclusão</span>
                  </>
                )}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Reagendamento com Atraso para Solicitação de Renovação */}
      {rescheduleRenewalTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reagendar com atraso"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-5"
          onClick={(event) => {
            if (event.target === event.currentTarget && !renewalBusy) {
              setRescheduleRenewalTarget(null);
            }
          }}
        >
          <form
            onSubmit={(event) => {
              void handleDecideRenewalReschedule(event);
            }}
            className={`w-full overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl ${
              isDesktop ? 'max-w-xl' : 'max-w-md'
            }`}
          >
            <header className="flex items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
              <div>
                <p className="text-[11px] font-semibold text-mq-gold">
                  Renovação de Agendamento Suspenso
                </p>
                <h2 className="font-display text-base font-semibold text-mq-white">
                  Reagendar com Atraso
                </h2>
              </div>
              <button
                type="button"
                disabled={renewalBusy}
                onClick={() => setRescheduleRenewalTarget(null)}
                aria-label="Fechar modal de renovação"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="space-y-3 p-5">
              <p className="text-xs text-mq-muted">
                Cliente:{' '}
                <strong className="text-mq-white">
                  {rescheduleRenewalTarget.clientName}
                </strong>{' '}
                · {rescheduleRenewalTarget.serviceName}
              </p>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="renewal-new-date"
                    className="flex items-center gap-1.5 text-xs font-medium text-mq-white"
                  >
                    <CalendarDays size={13} className="text-mq-gold" aria-hidden="true" />
                    <span>Nova Data</span>
                  </label>
                  <input
                    id="renewal-new-date"
                    type="date"
                    required
                    value={renewalDate}
                    onChange={(event) => setRenewalDate(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="renewal-new-time"
                    className="flex items-center gap-1.5 text-xs font-medium text-mq-white"
                  >
                    <Clock size={13} className="text-mq-gold" aria-hidden="true" />
                    <span>Novo Horário</span>
                  </label>
                  <input
                    id="renewal-new-time"
                    type="time"
                    required
                    value={renewalTime}
                    onChange={(event) => setRenewalTime(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="renewal-admin-note"
                  className="block text-xs font-medium text-mq-white"
                >
                  Observação (opcional)
                </label>
                <input
                  id="renewal-admin-note"
                  type="text"
                  value={renewalNote}
                  onChange={(event) => setRenewalNote(event.target.value)}
                  placeholder="Ex.: Encaixe confirmado no mesmo dia"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>
            </div>

            <footer className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-5 py-3">
              <button
                type="button"
                disabled={renewalBusy}
                onClick={() => setRescheduleRenewalTarget(null)}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted hover:text-mq-white"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={renewalBusy}
                data-testid="confirm-renewal-reschedule-btn"
                className="inline-flex min-h-[40px] items-center rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {renewalBusy ? 'Confirmando...' : 'Confirmar e notificar (Gmail + Push)'}
              </button>
            </footer>
          </form>
        </div>
      )}

      {whatsappModal && (
        <WhatsappConfirmationModal
          result={whatsappModal.result}
          bookingCode={whatsappModal.bookingCode}
          portalDelivery={whatsappModal.portalDelivery ?? null}
          sessionToken={sessionToken}
          onClose={() => setWhatsappModal(null)}
        />
      )}

      <AdminPaymentModal
        open={Boolean(paymentModalTarget)}
        target={paymentModalTarget}
        sessionToken={sessionToken}
        onClose={() => setPaymentModalTarget(null)}
        onRecorded={() => {
          setFeedback({
            type: 'success',
            message: 'Pagamento registrado e recibo emitido com sucesso.',
          });
          setGridRefreshKey((prev) => prev + 1);
          void loadData({ forceRefresh: true, silent: true });
        }}
      />

      <CompleteAppointmentModal
        open={Boolean(completeTarget)}
        target={completeTarget}
        sessionToken={sessionToken}
        onClose={() => setCompleteTarget(null)}
        onCompleted={(result) => {
          setAppointments((prev) =>
            prev.filter((row) => row.id !== result.appointmentId),
          );
          setGridRefreshKey((prev) => prev + 1);
          invalidateSmartCache(
            APPOINTMENT_ARCHIVE_CACHE_INVALIDATION_KEYS,
            { backgroundRefresh: true },
          );
          triggerFinancialRefresh();
          void loadData({ forceRefresh: true, silent: true });
        }}
      />

      <RevertCompletionModal
        open={Boolean(revertTarget)}
        target={revertTarget}
        sessionToken={sessionToken}
        onClose={() => setRevertTarget(null)}
        onReverted={(result) => {
          setAppointments((prev) =>
            prev.map((row) =>
              row.id === result.appointmentId
                ? {
                    ...row,
                    status: 'confirmed',
                    actualCompletionDate: null,
                    completedEarly: false,
                    completionPaymentMethod: null,
                    paymentStatus: 'unpaid',
                    paymentDueDate: null,
                    paymentPendingAmount: 0,
                  }
                : row,
            ),
          );
          setGridRefreshKey((prev) => prev + 1);
          void loadData({ forceRefresh: true, silent: true });
        }}
      />
    </div>
  );
}
