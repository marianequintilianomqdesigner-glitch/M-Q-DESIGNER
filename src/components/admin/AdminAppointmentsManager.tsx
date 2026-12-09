import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CalendarOff,
  Check,
  CheckCircle2,
  Clock,
  List,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Sun,
  Sunset,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useSyncOverdueAppointments } from '../../hooks/useSyncOverdueAppointments';
import {
  createAdminAppointment,
  createAdminPreRegisteredClient,
  createAdminPreRegistrationToken,
  decideAdminRenewalRequest,
  deleteAdminAppointment,
  deleteAdminPreRegisteredClient,
  fetchAdminAppointments,
  peekCachedAdminAppointments,
  updateAdminAppointment,
  updateAdminPreRegisteredClient,
  type AdminClientOption,
  type AdminServiceOption,
} from '../../services/appointmentsService';
import {
  whatsappService,
  type WhatsappMessageResult,
} from '../../services/whatsappService';
import {
  formatDuration,
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type ServicePeriod,
} from '../../utils/catalog';
import {
  addMinutesToTime,
  APPOINTMENT_STATUS_LABELS,
  APPOINTMENT_STATUS_ORDER,
  BOOKING_ORIGIN_LABELS,
  buildWeekDates,
  DEFAULT_BUSINESS_SETTINGS,
  derivePeriodFromTime,
  formatDateBR,
  getLocalIsoDate,
  type AppointmentRecord,
  type AppointmentRenewalRequestRecord,
  type AppointmentStatus,
  type BlockedTimeRecord,
  type BusinessSettingsData,
  type PreRegisteredClientRecord,
  type PreRegistrationContactChannel,
} from '../../utils/scheduling';
import { formatPhone, isValidPhone } from '../../utils/validators';
import { WhatsappConfirmationModal } from '../client/WhatsappConfirmationModal';
import {
  AdminPaymentModal,
  type PaymentModalTarget,
} from './AdminPaymentModal';
import { AdminQuickBlockModal } from './AdminQuickBlockModal';

type AgendaViewMode = 'day' | 'week' | 'shifts' | 'renewals';
type ManualBookingClientTab = 'registered' | 'pre_registered';

interface AdminAppointmentsManagerProps {
  readonly sessionToken: string | null;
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
    case 'cancelled_after_suspension':
    case 'missed_deadline':
    case 'no_show':
      return 'text-red-300';
  }
}

export function AdminAppointmentsManager({
  sessionToken,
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
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedWeekIso, setSelectedWeekIso] = useState<string>(
    () => getLocalIsoDate(),
  );
  const [activeShiftMobile, setActiveShiftMobile] =
    useState<ServicePeriod>('morning');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [blockModalOpen, setBlockModalOpen] = useState<boolean>(false);

  // Modal WhatsApp Business após agendamento manual ou decisão de renovação
  const [whatsappModal, setWhatsappModal] = useState<{
    readonly result: WhatsappMessageResult;
    readonly bookingCode?: string;
  } | null>(null);

  // Modal de pré-cadastro rápido (Clientes) + edição/exclusão inline sem dialogs nativos
  const [preRegModalOpen, setPreRegModalOpen] = useState<boolean>(false);
  const [preRegFirstName, setPreRegFirstName] = useState<string>('');
  const [preRegPhone, setPreRegPhone] = useState<string>('');
  const [preRegChannel, setPreRegChannel] =
    useState<PreRegistrationContactChannel>('whatsapp');
  const [preRegSaving, setPreRegSaving] = useState<boolean>(false);
  const [preRegError, setPreRegError] = useState<string | null>(null);
  const [editingPreRegId, setEditingPreRegId] = useState<string | null>(null);
  const [editingPreRegName, setEditingPreRegName] = useState<string>('');
  const [editingPreRegPhone, setEditingPreRegPhone] = useState<string>('');
  const [confirmDeletePreRegId, setConfirmDeletePreRegId] = useState<
    string | null
  >(null);

  // Modal rápido de pagamento (Etapa 4/5)
  const [paymentModalTarget, setPaymentModalTarget] =
    useState<PaymentModalTarget | null>(null);

  // Modal de reagendamento com atraso para solicitação de renovação
  const [rescheduleRenewalTarget, setRescheduleRenewalTarget] =
    useState<AppointmentRenewalRequestRecord | null>(null);
  const [renewalDate, setRenewalDate] = useState<string>(getLocalIsoDate());
  const [renewalTime, setRenewalTime] = useState<string>('14:00');
  const [renewalNote, setRenewalNote] = useState<string>('');
  const [renewalBusy, setRenewalBusy] = useState<boolean>(false);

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

  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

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
    void loadData({ silent: Boolean(initialCache) });
  }, [loadData, initialCache]);

  // Sincronização gratuita automática de atrasos após carregamento inicial
  useSyncOverdueAppointments({
    enabled: true,
    sessionToken,
    onSynced: () => {
      void loadData({ forceRefresh: true, silent: true });
    },
  });

  const pendingRenewalsCount = useMemo(
    () => renewalRequests.filter((r) => r.status === 'pending').length,
    [renewalRequests],
  );

  const stats = useMemo(() => {
    const today = getLocalIsoDate();
    let pendingCount = 0;
    let confirmedCount = 0;
    let todayCount = 0;
    let activeRevenue = 0;

    for (const item of appointments) {
      if (item.status === 'pending') pendingCount += 1;
      if (item.status === 'confirmed') confirmedCount += 1;
      if (
        item.scheduledDate === today &&
        ['pending', 'confirmed', 'completed'].includes(item.status)
      ) {
        todayCount += 1;
      }
      if (['pending', 'confirmed', 'completed'].includes(item.status)) {
        activeRevenue += item.price;
      }
    }

    return { pendingCount, confirmedCount, todayCount, activeRevenue };
  }, [appointments]);

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return appointments.filter((item) => {
      if (statusFilter !== 'todos' && item.status !== statusFilter) {
        return false;
      }
      if (viewMode !== 'week' && dateFilter && item.scheduledDate !== dateFilter) {
        return false;
      }
      if (q) {
        const hay =
          `${item.serviceName} ${item.clientName ?? ''} ${item.clientPhone ?? ''} ${item.bookingCode ?? ''} ${item.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, statusFilter, dateFilter, searchQuery, viewMode]);

  const weekDays = useMemo(
    () => buildWeekDates(dateFilter || getLocalIsoDate()),
    [dateFilter],
  );

  useEffect(() => {
    if (
      weekDays.length > 0 &&
      !weekDays.some((day) => day.iso === selectedWeekIso)
    ) {
      setSelectedWeekIso(weekDays[0].iso);
    }
  }, [weekDays, selectedWeekIso]);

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

  const selectedWeekDayAppointments = useMemo(
    () =>
      filteredAppointments
        .filter((apt) => apt.scheduledDate === selectedWeekIso)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [filteredAppointments, selectedWeekIso],
  );

  const openCreateModal = (presetPreRegisteredId?: string) => {
    const firstClient = clients[0];
    const firstUnclaimedPre = preRegisteredClients.find((p) => !p.claimedUserId);
    const firstService = services[0];
    const dur = firstService?.durationMinutes ?? 60;
    setEditingAppointment(null);
    setFormError(null);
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
      scheduledDate: dateFilter || getLocalIsoDate(),
      startTime: '09:00',
      endTime: addMinutesToTime('09:00', dur),
      status: 'confirmed',
      notes: '',
      cancellationReason: '',
    });
    setModalOpen(true);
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

  const handleQuickPreRegistrationSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setPreRegError(null);
    const name = preRegFirstName.trim();
    if (name.length < 2) {
      setPreRegError('Informe o primeiro nome da cliente.');
      return;
    }
    if (preRegChannel === 'whatsapp' && !isValidPhone(preRegPhone)) {
      setPreRegError('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }

    setPreRegSaving(true);
    try {
      const created = await createAdminPreRegisteredClient(sessionToken, {
        firstName: name,
        contactChannel: preRegChannel,
        phone: preRegChannel === 'whatsapp' ? preRegPhone : null,
      });
      setPreRegisteredClients((prev) => [created, ...prev]);
      setPreRegFirstName('');
      setPreRegPhone('');
      setPreRegChannel('whatsapp');
      setFeedback({
        type: 'success',
        message: `Pré-cadastro rápido de ${created.firstName} criado com sucesso.`,
      });
    } catch (err) {
      setPreRegError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar o pré-cadastro.',
      );
    } finally {
      setPreRegSaving(false);
    }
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

      const waResult = whatsappService.buildAdminRenewalRescheduled({
        clientPhone: rescheduleRenewalTarget.clientPhone ?? '',
        clientName: rescheduleRenewalTarget.clientName ?? 'Cliente',
        serviceName: rescheduleRenewalTarget.serviceName ?? 'Serviço',
        newDate: renewalDate,
        newStartTime: renewalTime,
        bookingCode:
          decisionRes.newBookingCode ?? rescheduleRenewalTarget.bookingCode,
        adminNote: renewalNote.trim() || undefined,
        lateToleranceMinutes: settings.lateToleranceMinutes,
      });

      setRescheduleRenewalTarget(null);
      setRenewalNote('');
      setWhatsappModal({
        result: waResult,
        bookingCode:
          decisionRes.newBookingCode ?? rescheduleRenewalTarget.bookingCode,
      });
      setFeedback({
        type: 'success',
        message: `Renovação aprovada com novo horário para ${rescheduleRenewalTarget.clientName ?? 'a cliente'}.`,
      });
      await loadData();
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

      const waResult = whatsappService.buildAdminRenewalRequireNew({
        clientPhone: reqItem.clientPhone ?? '',
        clientName: reqItem.clientName ?? 'Cliente',
        serviceName: reqItem.serviceName ?? 'Serviço',
        scheduledDate: reqItem.scheduledDate ?? getLocalIsoDate(),
        startTime: reqItem.startTime ?? '09:00',
        bookingCode: reqItem.bookingCode,
        adminNote:
          'Sem encaixe imediato; solicitamos novo agendamento pelo aplicativo.',
        portalUrl:
          typeof window !== 'undefined' ? window.location.origin : undefined,
      });

      setWhatsappModal({
        result: waResult,
        bookingCode: reqItem.bookingCode,
      });
      setFeedback({
        type: 'success',
        message: `Solicitação atualizada: cliente orientada a realizar novo agendamento.`,
      });
      await loadData();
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

  const handleQuickStatus = async (
    item: AppointmentRecord,
    nextStatus: AppointmentStatus,
  ) => {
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

  const handleDelete = async (item: AppointmentRecord) => {
    setBusyRowId(item.id);
    setFeedback(null);
    try {
      await deleteAdminAppointment(sessionToken, item.id);
      setAppointments((prev) => prev.filter((row) => row.id !== item.id));
      setFeedback({
        type: 'success',
        message: `Agendamento "${item.serviceName}" removido.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Falha ao excluir agendamento.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const startInlineEditPreRegistered = (pre: PreRegisteredClientRecord) => {
    if (!pre || pre.claimedUserId) return;
    setConfirmDeletePreRegId(null);
    setPreRegError(null);
    setEditingPreRegId(pre.id);
    setEditingPreRegName(pre.firstName);
    setEditingPreRegPhone(pre.phone ?? '');
  };

  const handleSaveInlinePreRegistered = async (
    pre: PreRegisteredClientRecord,
  ) => {
    if (!pre || pre.claimedUserId) return;
    const cleanName = editingPreRegName.trim();
    const cleanPhone = formatPhone(editingPreRegPhone);
    if (cleanName.length < 2) {
      setPreRegError('Informe o primeiro nome da cliente (mínimo 2 letras).');
      return;
    }
    if (pre.contactChannel === 'whatsapp' && !isValidPhone(cleanPhone)) {
      setPreRegError('Informe um WhatsApp válido com DDD.');
      return;
    }

    setBusyRowId(pre.id);
    setPreRegError(null);
    setFeedback(null);
    try {
      await updateAdminPreRegisteredClient(sessionToken, {
        preRegisteredClientId: pre.id,
        firstName: cleanName,
        contactChannel: pre.contactChannel,
        phone: pre.contactChannel === 'whatsapp' ? cleanPhone : null,
      });
      setEditingPreRegId(null);
      setFeedback({ type: 'success', message: 'Pré-cadastro atualizado.' });
      await loadData({ forceRefresh: true });
    } catch (err) {
      setPreRegError(
        err instanceof Error ? err.message : 'Falha ao editar pré-cadastro.',
      );
    } finally {
      setBusyRowId(null);
    }
  };

  const handleDeletePreRegistered = async (pre: PreRegisteredClientRecord) => {
    if (!pre || pre.claimedUserId) return;
    setBusyRowId(pre.id);
    setPreRegError(null);
    setFeedback(null);
    try {
      await deleteAdminPreRegisteredClient(sessionToken, pre.id);
      setConfirmDeletePreRegId(null);
      if (editingPreRegId === pre.id) {
        setEditingPreRegId(null);
      }
      setFeedback({ type: 'success', message: 'Pré-cadastro excluído.' });
      await loadData({ forceRefresh: true });
    } catch (err) {
      setPreRegError(
        err instanceof Error ? err.message : 'Falha ao excluir pré-cadastro.',
      );
    } finally {
      setBusyRowId(null);
    }
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSaving(true);

    const parsedPrice = Number(form.price.replace(',', '.'));
    const parsedDuration = Math.round(Number(form.durationMinutes));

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

        if (targetChannel === 'whatsapp') {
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
        } else {
          // Instagram não tem telefone: o link vai no aviso do painel.
          setWhatsappModal(null);
          setFeedback({
            type: 'success',
            message: `Agendamento criado para ${targetFirstName} (Instagram). Envie o link de cadastro: ${registrationLink}`,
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
        const waResult = whatsappService.buildAdminRegisteredBooking({
          clientPhone: selectedClient?.phone ?? createdApt.clientPhone ?? '',
          clientName: selectedClient?.fullName ?? createdApt.clientName ?? 'Cliente',
          serviceName: createdApt.serviceName,
          scheduledDate: createdApt.scheduledDate,
          period: createdApt.period,
          startTime: createdApt.startTime,
          endTime: createdApt.endTime,
          price: createdApt.price,
          bookingCode: createdApt.bookingCode,
          lateToleranceMinutes: settings.lateToleranceMinutes,
        });

        setWhatsappModal({
          result: waResult,
          bookingCode: createdApt.bookingCode,
        });
        setFeedback({
          type: 'success',
          message: 'Novo agendamento criado na agenda com confirmação pronta no WhatsApp.',
        });
      }

      setModalOpen(false);
      setEditingAppointment(null);
      await loadData();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Erro ao salvar agendamento.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="admin-appointments-manager"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4 lg:gap-4 lg:p-5"
    >
      {/* Cabeçalho executivo em 2 faixas organizadas e zero overflow */}
      <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-3 lg:px-4 lg:py-3.5">
        {/* Linha 1: Título + KPIs à esquerda | Ações rápidas à direita */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2.5">
          <div className="flex min-w-0 items-center justify-between gap-2 sm:block">
            <div className="min-w-0">
              <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
                Gestão de Agenda e Reservas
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
          </div>

          <div className="flex shrink-0 items-center justify-between gap-1.5 sm:justify-end sm:gap-2">
            <button
              type="button"
              onClick={() => {
                setPreRegError(null);
                setPreRegModalOpen(true);
              }}
              data-testid="open-prereg-modal-btn"
              aria-label="Pré-cadastro rápido"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold whitespace-nowrap lg:h-10 lg:px-3"
            >
              <UserPlus size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Pré-cadastro</span>
            </button>

            <button
              type="button"
              onClick={() => setBlockModalOpen(true)}
              data-testid="open-quick-block-btn"
              aria-label="Bloqueios de agenda"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap lg:h-10 lg:px-3"
            >
              <CalendarOff size={14} aria-hidden="true" />
              <span className="hidden sm:inline">
                Bloqueios{blocks.length > 0 ? ` (${blocks.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadData({ forceRefresh: true });
              }}
              disabled={loading}
              aria-label="Atualizar agendamentos"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold lg:h-10 lg:w-10"
            >
              <RefreshCw
                size={14}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              data-testid="open-create-appointment-btn"
              onClick={() => openCreateModal()}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap lg:h-10 lg:px-3.5"
            >
              <Plus size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Novo agendamento</span>
              <span className="sm:hidden">Novo</span>
            </button>
          </div>
        </div>

        {/* Linha 2: Modo de visão + filtros compactos sem overflow */}
        <div className="flex flex-col gap-2 border-t border-mq-border/70 pt-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="group"
            aria-label="Modo de visualização da agenda"
            className="grid grid-cols-4 items-center gap-0.5 rounded-lg border border-mq-border bg-mq-black p-0.5 lg:inline-flex"
          >
            {(
              [
                { id: 'day', label: 'Diária', icon: List },
                { id: 'week', label: 'Semanal', icon: CalendarDays },
                { id: 'shifts', label: 'Turnos', icon: Sun },
                { id: 'renewals', label: 'Renovações', icon: AlertTriangle },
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
                  className={`inline-flex h-8 items-center justify-center gap-1 rounded-md px-2 text-[11px] font-semibold transition-colors whitespace-nowrap lg:px-3 ${
                    active
                      ? 'bg-mq-gold text-mq-black'
                      : 'text-mq-muted hover:text-mq-white'
                  }`}
                >
                  <Icon size={12} aria-hidden="true" className="hidden sm:block" />
                  <span className="truncate">{mode.label}</span>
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

          <div className="grid grid-cols-3 gap-1.5 lg:flex lg:items-center lg:gap-2">
            <select
              aria-label="Filtrar agendamentos por status"
              data-testid="agenda-status-select"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 min-w-0 rounded-lg border border-mq-border bg-mq-black px-2 text-[11px] font-medium text-mq-white focus:border-mq-gold focus:outline-none lg:w-44 lg:px-2.5 lg:text-xs"
            >
              <option value="todos">Todos ({appointments.length})</option>
              {APPOINTMENT_STATUS_ORDER.map((status) => (
                <option key={status} value={status}>
                  {APPOINTMENT_STATUS_LABELS[status]}
                </option>
              ))}
            </select>

            <input
              type="date"
              aria-label="Filtrar por data"
              value={dateFilter}
              onChange={(event) => setDateFilter(event.target.value)}
              className="h-9 min-w-0 rounded-lg border border-mq-border bg-mq-black px-2 font-mono text-[11px] text-mq-white focus:border-mq-gold focus:outline-none lg:w-36 lg:px-2.5 lg:text-xs"
            />

            <div className="relative min-w-0 lg:w-48">
              <Search
                size={13}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mq-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Buscar..."
                aria-label="Buscar agendamento"
                className="h-9 w-full rounded-lg border border-mq-border bg-mq-black pr-2 pl-7 text-[11px] text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:pr-2.5 lg:pl-8 lg:text-xs"
              />
            </div>
          </div>
        </div>

        {feedback && (
          <div
            role="alert"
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

            <div className="min-h-0 flex-1 overflow-y-auto p-3 lg:p-4">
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
        ) : viewMode === 'week' ? (
          <div
            data-testid="admin-agenda-week-view"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {isDesktop ? (
              <div className="grid min-h-0 flex-1 grid-cols-7 gap-2 overflow-hidden p-3">
                {weekDays.map((day) => {
                  const dayItems = filteredAppointments
                    .filter((apt) => apt.scheduledDate === day.iso)
                    .sort((a, b) => a.startTime.localeCompare(b.startTime));
                  const dayBlocks = blocks.filter(
                    (blk) => day.iso >= blk.startDate && day.iso <= blk.endDate,
                  );
                  const isToday = day.iso === getLocalIsoDate();
                  return (
                    <div
                      key={day.iso}
                      className={`flex min-h-0 flex-col overflow-hidden rounded-xl border p-2.5 ${
                        isToday
                          ? 'border-mq-gold/65 bg-mq-black'
                          : 'border-mq-border bg-mq-black/60'
                      }`}
                    >
                      <div className="mb-2 flex shrink-0 items-center justify-between border-b border-mq-border pb-1.5">
                        <div>
                          <p className="text-[10px] font-semibold uppercase text-mq-gold">
                            {day.weekday}
                          </p>
                          <p className="font-mono text-xs font-bold text-mq-white tabular-nums">
                            {day.shortDate}
                          </p>
                        </div>
                        <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                          {dayItems.length}
                        </span>
                      </div>

                      {dayBlocks.length > 0 && (
                        <p className="mb-1.5 shrink-0 truncate rounded border border-amber-400/40 bg-amber-950/35 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                          {dayBlocks.length} bloqueio(s)
                        </p>
                      )}

                      {dayItems.length === 0 ? (
                        <div className="flex flex-1 items-center justify-center">
                          <p className="text-[11px] text-mq-muted/70">Livre</p>
                        </div>
                      ) : (
                        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
                          {dayItems.map((apt) => (
                            <button
                              key={apt.id}
                              type="button"
                              onClick={() => openEditModal(apt)}
                              className="w-full shrink-0 rounded-lg border border-mq-border bg-mq-charcoal p-2 text-left transition-colors hover:border-mq-gold/60"
                            >
                              <p className="font-mono text-[10px] font-semibold text-mq-gold tabular-nums">
                                {apt.startTime}–{apt.endTime}
                              </p>
                              <p className="mt-0.5 truncate text-[11px] font-semibold text-mq-white">
                                {apt.clientName ?? 'Cliente'}
                              </p>
                              <p className="truncate text-[10px] text-mq-muted">
                                {apt.serviceName}
                              </p>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="grid shrink-0 grid-cols-7 gap-1 border-b border-mq-border bg-mq-black/70 p-2">
                  {weekDays.map((day) => {
                    const selected = day.iso === selectedWeekIso;
                    const count = filteredAppointments.filter(
                      (apt) => apt.scheduledDate === day.iso,
                    ).length;
                    return (
                      <button
                        key={day.iso}
                        type="button"
                        onClick={() => setSelectedWeekIso(day.iso)}
                        className={`flex flex-col items-center justify-center rounded-lg border py-1.5 text-center transition-colors ${
                          selected
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-charcoal text-mq-white'
                        }`}
                      >
                        <span className="text-[9px] font-semibold uppercase">
                          {day.weekday.slice(0, 3)}
                        </span>
                        <span className="font-mono text-[11px] font-bold tabular-nums">
                          {day.shortDate.slice(0, 2)}
                        </span>
                        <span
                          className={`font-mono text-[9px] tabular-nums ${
                            selected ? 'text-mq-black/80' : 'text-mq-gold'
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                  {selectedWeekDayAppointments.length === 0 ? (
                    <div className="flex h-full min-h-[140px] items-center justify-center">
                      <p className="text-xs text-mq-muted">
                        Nenhum atendimento em {formatDateBR(selectedWeekIso)}.
                      </p>
                    </div>
                  ) : (
                    selectedWeekDayAppointments.map((apt) => (
                      <button
                        key={apt.id}
                        type="button"
                        onClick={() => openEditModal(apt)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-mq-border bg-mq-black p-3 text-left transition-colors hover:border-mq-gold/60"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                            {apt.startTime}–{apt.endTime}
                          </p>
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {apt.clientName ?? 'Cliente'}
                          </p>
                          <p className="truncate text-[11px] text-mq-muted">
                            {apt.serviceName}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                            {formatPriceBRL(apt.price)}
                          </p>
                          <p className={`text-[10px] font-semibold ${statusTextColor(apt.status)}`}>
                            {APPOINTMENT_STATUS_LABELS[apt.status]}
                          </p>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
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

                      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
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

                <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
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
          <div className="min-h-0 flex-1 overflow-y-auto">
              {isDesktop ? (
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-mq-border bg-mq-black text-[11px] font-semibold text-mq-muted">
                    <tr>
                      <th className="px-4 py-2.5">Data / Horário</th>
                      <th className="px-4 py-2.5">Cliente</th>
                      <th className="px-4 py-2.5">Serviço</th>
                      <th className="px-4 py-2.5">Valor</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Ações</th>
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
                          <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                            <p className="font-semibold text-mq-white">
                              {formatDateBR(item.scheduledDate)}
                            </p>
                            <p className="text-[11px] text-mq-muted">
                              {item.startTime}–{item.endTime} ({formatDuration(item.durationMinutes)})
                            </p>
                          </td>

                          <td className="max-w-[180px] px-4 py-2.5">
                            <p className="truncate font-medium text-mq-white">
                              {item.clientName ?? 'Cliente'}
                            </p>
                            {item.clientPhone && (
                              <p className="truncate font-mono text-[11px] text-mq-muted tabular-nums">
                                {item.clientPhone}
                              </p>
                            )}
                          </td>

                          <td className="max-w-[240px] px-4 py-2.5">
                            <p className="truncate font-medium text-mq-white">
                              {item.serviceName}
                            </p>
                            <p className="truncate font-mono text-[10px] text-mq-muted tabular-nums">
                              {SERVICE_PERIOD_LABELS[item.period ?? derivePeriodFromTime(item.startTime)]}
                              {item.bookingCode ? ` · ${item.bookingCode}` : ''}
                              {item.bookingOrigin && item.bookingOrigin !== 'standard'
                                ? ` · ${BOOKING_ORIGIN_LABELS[item.bookingOrigin]}`
                                : ''}
                            </p>
                          </td>

                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                            {formatPriceBRL(item.price)}
                          </td>

                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <span
                              className={`text-[11px] font-semibold ${statusTextColor(item.status)}`}
                            >
                              {APPOINTMENT_STATUS_LABELS[item.status]}
                            </span>
                          </td>

                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {item.status === 'pending' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    void handleQuickStatus(item, 'confirmed');
                                  }}
                                  aria-label={`Confirmar reserva de ${item.clientName ?? 'cliente'}`}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-400/40 bg-mq-black px-2 text-[11px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-950/60"
                                >
                                  <Check size={12} aria-hidden="true" />
                                  <span>Confirmar</span>
                                </button>
                              )}
                              {item.status === 'confirmed' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    void handleQuickStatus(item, 'completed');
                                  }}
                                  aria-label={`Concluir atendimento de ${item.clientName ?? 'cliente'}`}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-black px-2 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                                >
                                  <CheckCircle2 size={12} aria-hidden="true" />
                                  <span>Concluir</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setPaymentModalTarget({
                                    appointmentId: item.id,
                                    clientId: item.clientId,
                                    clientName: item.clientName ?? 'Cliente',
                                    clientPhone: item.clientPhone,
                                    serviceName: item.serviceName,
                                    scheduledDate: item.scheduledDate,
                                    startTime: item.startTime,
                                    bookingCode: item.bookingCode,
                                    totalPrice: item.price,
                                  })
                                }
                                aria-label={`Lançar pagamento de ${item.clientName ?? 'cliente'}`}
                                title="Lançar pagamento"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                              >
                                <ReceiptText size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                aria-label={`Editar reserva ${item.serviceName}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  void handleDelete(item);
                                }}
                                aria-label={`Excluir reserva ${item.serviceName}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                              >
                                <Trash2 size={13} aria-hidden="true" />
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
                            <p className="truncate text-xs text-mq-muted">
                              {item.clientName ?? 'Cliente'}
                              {item.clientPhone ? ` · ${item.clientPhone}` : ''}
                            </p>
                          </div>
                          <span className="shrink-0 font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                            {formatPriceBRL(item.price)}
                          </span>
                        </div>

                        <div className="flex items-center justify-end gap-1.5">
                          {item.status === 'pending' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                void handleQuickStatus(item, 'confirmed');
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-400/40 bg-mq-black px-2.5 text-[11px] font-semibold text-emerald-300"
                            >
                              <Check size={12} aria-hidden="true" />
                              <span>Confirmar</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-medium text-mq-white"
                          >
                            <Pencil size={12} aria-hidden="true" />
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              void handleDelete(item);
                            }}
                            aria-label={`Excluir reserva ${item.serviceName}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300"
                          >
                            <Trash2 size={13} aria-hidden="true" />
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-6"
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
            className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-5 py-4">
              <div>
                <p className="text-xs font-medium text-mq-gold">
                  Agenda do Estúdio
                </p>
                <h2 className="font-display text-lg font-semibold text-mq-white">
                  {editingAppointment
                    ? 'Editar Reserva e Valores'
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
                            preRegisteredClients.find((p) => !p.claimedUserId)?.id ||
                            '__new__',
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
                    <div>
                      <label
                        htmlFor="adm-apt-client"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Selecionar cliente cadastrada
                      </label>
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
                        className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                      >
                        {clients.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.fullName} ({c.email})
                          </option>
                        ))}
                      </select>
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
                            + Novo pré-cadastro rápido agora
                          </option>
                          {preRegisteredClients
                            .filter((p) => !p.claimedUserId)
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
                            <label
                              htmlFor="adm-inline-pre-channel"
                              className="block text-[11px] font-medium text-mq-gold"
                            >
                              Canal de contato
                            </label>
                            <select
                              id="adm-inline-pre-channel"
                              data-testid="inline-prereg-channel-select"
                              value={form.inlinePreChannel}
                              onChange={(event) =>
                                setForm((prev) => ({
                                  ...prev,
                                  inlinePreChannel: event.target
                                    .value as PreRegistrationContactChannel,
                                }))
                              }
                              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                            >
                              <option value="whatsapp">WhatsApp (com telefone)</option>
                              <option value="instagram">
                                Instagram (só o primeiro nome)
                              </option>
                            </select>
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <div>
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
                        </div>
                      )}
                      <p className="text-[11px] text-mq-muted">
                        Ao salvar, o sistema gera automaticamente um link único para
                        a cliente concluir o cadastro e o botão de envio no WhatsApp.
                      </p>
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
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={form.price}
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, price: event.target.value }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-gold tabular-nums focus:border-mq-gold focus:outline-none"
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
                    type="number"
                    min="15"
                    max="720"
                    required
                    value={form.durationMinutes}
                    onChange={(event) => {
                      const val = event.target.value;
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
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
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
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        status: event.target.value as AppointmentStatus,
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    {APPOINTMENT_STATUS_ORDER.map((st) => (
                      <option key={st} value={st}>
                        {APPOINTMENT_STATUS_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="adm-apt-date"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Data
                  </label>
                  <input
                    id="adm-apt-date"
                    type="date"
                    required
                    value={form.scheduledDate}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        scheduledDate: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adm-apt-start"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Início
                  </label>
                  <input
                    id="adm-apt-start"
                    type="time"
                    required
                    value={form.startTime}
                    onChange={(event) => {
                      const st = event.target.value;
                      const mins = Number(form.durationMinutes) || 60;
                      setForm((prev) => ({
                        ...prev,
                        startTime: st,
                        endTime: st ? addMinutesToTime(st, mins) : prev.endTime,
                      }));
                    }}
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="adm-apt-end"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Término
                  </label>
                  <input
                    id="adm-apt-end"
                    type="time"
                    required
                    value={form.endTime}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        endTime: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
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

            <footer className="flex shrink-0 items-center justify-end gap-2.5 border-t border-mq-border bg-mq-black px-5 py-3.5">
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
                disabled={saving}
                className="inline-flex min-h-[42px] items-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
              >
                {saving
                  ? 'Salvando...'
                  : editingAppointment
                    ? 'Salvar alterações'
                    : 'Criar agendamento'}
              </button>
            </footer>
          </form>
        </div>
      )}

      {blockModalOpen && (
        <AdminQuickBlockModal
          sessionToken={sessionToken}
          defaultDate={dateFilter || getLocalIsoDate()}
          appointments={appointments}
          blocks={blocks}
          onBlocksChanged={(nextBlocks) => setBlocks(nextBlocks)}
          onClose={() => setBlockModalOpen(false)}
        />
      )}

      {/* Modal de Pré-cadastro Rápido (Módulo 3 — apenas Primeiro Nome + Telefone) */}
      {preRegModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pré-cadastro rápido de cliente"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-5"
          onClick={(event) => {
            if (event.target === event.currentTarget && !preRegSaving) {
              setPreRegModalOpen(false);
            }
          }}
        >
          <div className="flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl">
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border bg-mq-black px-5 py-3.5">
              <div>
                <p className="text-[11px] font-semibold text-mq-gold">
                  Clientes · Pré-cadastro Rápido
                </p>
                <h2 className="font-display text-base font-semibold text-mq-white">
                  Cadastrar Pré-cadastro Rápido
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPreRegModalOpen(false)}
                aria-label="Fechar pré-cadastro rápido"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 p-5">
              <form
                onSubmit={(event) => {
                  void handleQuickPreRegistrationSubmit(event);
                }}
                className="space-y-3"
              >
                {preRegError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                  >
                    {preRegError}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="prereg-channel"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Canal de contato
                  </label>
                  <select
                    id="prereg-channel"
                    data-testid="prereg-channel-select"
                    value={preRegChannel}
                    onChange={(event) =>
                      setPreRegChannel(
                        event.target.value as PreRegistrationContactChannel,
                      )
                    }
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    <option value="whatsapp">WhatsApp (com telefone)</option>
                    <option value="instagram">
                      Instagram (só o primeiro nome)
                    </option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="prereg-first-name"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Primeiro Nome
                  </label>
                  <input
                    id="prereg-first-name"
                    data-testid="prereg-first-name-input"
                    type="text"
                    required
                    placeholder="Ex.: Mariana"
                    value={preRegFirstName}
                    onChange={(event) => setPreRegFirstName(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>

                {preRegChannel === 'whatsapp' && (
                  <div>
                    <label
                      htmlFor="prereg-phone"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Telefone / WhatsApp
                    </label>
                    <input
                      id="prereg-phone"
                      data-testid="prereg-phone-input"
                      type="tel"
                      required
                      placeholder="(69) 99999-0000"
                      value={preRegPhone}
                      onChange={(event) =>
                        setPreRegPhone(formatPhone(event.target.value))
                      }
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={preRegSaving}
                  data-testid="prereg-submit-btn"
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
                >
                  <UserPlus size={15} aria-hidden="true" />
                  <span>{preRegSaving ? 'Salvando...' : 'Salvar pré-cadastro rápido'}</span>
                </button>
              </form>

              <div className="border-t border-mq-border pt-3">
                <p className="mb-2 text-[11px] font-semibold text-mq-muted">
                  Pré-cadastros aguardando ativação ({preRegisteredClients.filter((p) => !p.claimedUserId).length})
                </p>
                <div className="space-y-1.5">
                  {preRegisteredClients.length === 0 ? (
                    <p className="text-xs text-mq-muted">
                      Nenhum pré-cadastro criado ainda.
                    </p>
                  ) : (
                    preRegisteredClients.slice(0, 8).map((pre) => {
                      const isEditing = editingPreRegId === pre.id;
                      const isConfirmingDelete = confirmDeletePreRegId === pre.id;
                      return (
                        <div
                          key={pre.id}
                          data-testid={`prereg-row-${pre.id}`}
                          className="rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <input
                                  type="text"
                                  data-testid={`prereg-edit-name-${pre.id}`}
                                  value={editingPreRegName}
                                  onChange={(e) =>
                                    setEditingPreRegName(e.target.value)
                                  }
                                  placeholder="Primeiro nome"
                                  className="h-9 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                                />
                                {pre.contactChannel === 'whatsapp' && (
                                  <input
                                    type="tel"
                                    data-testid={`prereg-edit-phone-${pre.id}`}
                                    value={editingPreRegPhone}
                                    onChange={(e) =>
                                      setEditingPreRegPhone(
                                        formatPhone(e.target.value),
                                      )
                                    }
                                    placeholder="(69) 99999-0000"
                                    className="h-9 rounded-md border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                                  />
                                )}
                              </div>
                              <div className="flex justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setEditingPreRegId(null)}
                                  className="rounded-md border border-mq-border px-2.5 py-1 text-[11px] text-mq-muted hover:text-mq-white"
                                >
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  data-testid={`prereg-save-edit-${pre.id}`}
                                  disabled={busyRowId === pre.id}
                                  onClick={() => {
                                    void handleSaveInlinePreRegistered(pre);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-mq-gold px-2.5 py-1 text-[11px] font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                                >
                                  <Check size={12} aria-hidden="true" />
                                  <span>Salvar</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-mq-white">
                                  {pre.firstName}
                                </p>
                                <p className="font-mono text-[11px] text-mq-muted">
                                  {pre.contactChannel === 'instagram'
                                    ? 'Instagram'
                                    : pre.phone ?? 'WhatsApp'}
                                </p>
                              </div>
                              {pre.claimedUserId ? (
                                <span className="text-[10px] font-semibold text-emerald-300">
                                  Ativada
                                </span>
                              ) : isConfirmingDelete ? (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    data-testid={`prereg-confirm-delete-${pre.id}`}
                                    disabled={busyRowId === pre.id}
                                    onClick={() => {
                                      void handleDeletePreRegistered(pre);
                                    }}
                                    className="rounded-md border border-red-400/60 bg-red-950/60 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/70 disabled:opacity-50"
                                  >
                                    Confirmar exclusão
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDeletePreRegId(null)
                                    }
                                    className="rounded-md border border-mq-border px-2 py-1 text-[11px] text-mq-muted hover:text-mq-white"
                                  >
                                    Não
                                  </button>
                                </div>
                              ) : (
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busyRowId === pre.id}
                                    onClick={() => {
                                      setPreRegModalOpen(false);
                                      openCreateModal(pre.id);
                                    }}
                                    className="rounded-md border border-mq-gold/55 bg-mq-charcoal px-2.5 py-1 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black"
                                  >
                                    Agendar
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`prereg-edit-btn-${pre.id}`}
                                    disabled={busyRowId === pre.id}
                                    onClick={() =>
                                      startInlineEditPreRegistered(pre)
                                    }
                                    aria-label={`Editar pré-cadastro de ${pre.firstName}`}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-border bg-mq-black text-mq-white hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
                                  >
                                    <Pencil size={12} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`prereg-delete-btn-${pre.id}`}
                                    disabled={busyRowId === pre.id}
                                    onClick={() => {
                                      setEditingPreRegId(null);
                                      setConfirmDeletePreRegId(pre.id);
                                    }}
                                    aria-label={`Excluir pré-cadastro de ${pre.firstName}`}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-red-400/35 bg-mq-black text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Reagendamento com Atraso para Solicitação de Renovação */}
      {rescheduleRenewalTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reagendar com atraso"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-5"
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
            className="w-full max-w-md overflow-hidden rounded-xl border border-mq-gold/50 bg-mq-charcoal shadow-2xl"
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
                    className="block text-xs font-medium text-mq-white"
                  >
                    Nova Data
                  </label>
                  <input
                    id="renewal-new-date"
                    type="date"
                    required
                    value={renewalDate}
                    onChange={(event) => setRenewalDate(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="renewal-new-time"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Novo Horário
                  </label>
                  <input
                    id="renewal-new-time"
                    type="time"
                    required
                    value={renewalTime}
                    onChange={(event) => setRenewalTime(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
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
                {renewalBusy ? 'Confirmando...' : 'Confirmar e abrir WhatsApp'}
              </button>
            </footer>
          </form>
        </div>
      )}

      {whatsappModal && (
        <WhatsappConfirmationModal
          result={whatsappModal.result}
          bookingCode={whatsappModal.bookingCode}
          onClose={() => setWhatsappModal(null)}
        />
      )}

      <AdminPaymentModal
        open={Boolean(paymentModalTarget)}
        target={paymentModalTarget}
        sessionToken={sessionToken}
        onClose={() => setPaymentModalTarget(null)}
      />
    </div>
  );
}
