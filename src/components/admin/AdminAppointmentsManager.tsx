import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CalendarOff,
  Check,
  CheckCircle2,
  List,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Sunset,
  Trash2,
  X,
} from 'lucide-react';
import {
  createAdminAppointment,
  deleteAdminAppointment,
  fetchAdminAppointments,
  updateAdminAppointment,
  type AdminClientOption,
  type AdminServiceOption,
} from '../../services/appointmentsService';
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
  derivePeriodFromTime,
  formatDateBR,
  getLocalIsoDate,
  type AppointmentRecord,
  type AppointmentStatus,
  type BlockedTimeRecord,
} from '../../utils/scheduling';
import { AdminQuickBlockModal } from './AdminQuickBlockModal';

type AgendaViewMode = 'day' | 'week' | 'shifts';

interface AdminAppointmentsManagerProps {
  readonly sessionToken: string | null;
}

interface AppointmentFormState {
  clientId: string;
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
    case 'cancelled':
    case 'cancelled_in_time':
    case 'missed_deadline':
    case 'no_show':
      return 'text-red-300';
  }
}

export function AdminAppointmentsManager({
  sessionToken,
}: AdminAppointmentsManagerProps) {
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [blocks, setBlocks] = useState<BlockedTimeRecord[]>([]);
  const [clients, setClients] = useState<AdminClientOption[]>([]);
  const [services, setServices] = useState<AdminServiceOption[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const [viewMode, setViewMode] = useState<AgendaViewMode>('day');
  const [statusFilter, setStatusFilter] = useState<string>('todos');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [blockModalOpen, setBlockModalOpen] = useState<boolean>(false);

  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingAppointment, setEditingAppointment] =
    useState<AppointmentRecord | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState<AppointmentFormState>({
    clientId: '',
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

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminAppointments(sessionToken);
      setAppointments(res.appointments);
      setBlocks(res.blocks);
      setClients(res.clients);
      setServices(res.services);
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
  }, [sessionToken]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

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

  const openCreateModal = () => {
    const firstClient = clients[0];
    const firstService = services[0];
    const dur = firstService?.durationMinutes ?? 60;
    setEditingAppointment(null);
    setFormError(null);
    setForm({
      clientId: firstClient?.id ?? '',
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
      clientId: item.clientId,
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
      } else {
        await createAdminAppointment(sessionToken, {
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
        setFeedback({
          type: 'success',
          message: 'Novo agendamento criado na agenda.',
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
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 lg:p-6"
    >
      {/* Cabeçalho fixo com resumo real da agenda + filtros */}
      <div className="mb-3 flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal p-3.5 sm:mb-4 sm:gap-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h1 className="font-display text-lg font-semibold text-mq-white sm:text-xl">
              Gestão de Agenda e Reservas
            </h1>
            <p className="mt-0.5 font-mono text-xs text-mq-muted tabular-nums">
              Hoje: {stats.todayCount} · Pendentes: {stats.pendingCount} ·
              Confirmados: {stats.confirmedCount} · Previsto:{' '}
              <span className="text-mq-gold">
                {formatPriceBRL(stats.activeRevenue)}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Alternador de visão: Diária, Semanal, Turnos */}
            <div
              role="group"
              aria-label="Modo de visualização da agenda"
              className="flex items-center rounded-lg border border-mq-border bg-mq-black p-0.5"
            >
              {(
                [
                  { id: 'day', label: 'Diária', icon: List },
                  { id: 'week', label: 'Semanal', icon: CalendarDays },
                  { id: 'shifts', label: 'Turnos', icon: Sun },
                ] as const
              ).map((mode) => {
                const Icon = mode.icon;
                const active = viewMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`agenda-view-${mode.id}`}
                    onClick={() => setViewMode(mode.id)}
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold transition-colors ${
                      active
                        ? 'bg-mq-gold text-mq-black'
                        : 'text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span>{mode.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setBlockModalOpen(true)}
              data-testid="open-quick-block-btn"
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black whitespace-nowrap shrink-0 sm:min-h-[44px]"
            >
              <CalendarOff size={15} aria-hidden="true" />
              <span>Bloqueios{blocks.length > 0 ? ` (${blocks.length})` : ''}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void loadData();
              }}
              disabled={loading}
              aria-label="Atualizar agendamentos"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:h-11 sm:w-11"
            >
              <RefreshCw
                size={15}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap shrink-0 sm:min-h-[44px] sm:px-4"
            >
              <Plus size={15} aria-hidden="true" />
              <span>Novo agendamento</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="tablist"
            aria-label="Filtrar agendamentos por status"
            className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={statusFilter === 'todos'}
              onClick={() => setStatusFilter('todos')}
              className={`inline-flex min-h-[36px] items-center rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === 'todos'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
              }`}
            >
              Todos ({appointments.length})
            </button>
            {APPOINTMENT_STATUS_ORDER.map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={statusFilter === status}
                onClick={() => setStatusFilter(status)}
                className={`inline-flex min-h-[36px] items-center rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === status
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                {APPOINTMENT_STATUS_LABELS[status]}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <input
              type="date"
              aria-label="Filtrar por data"
              value={dateFilter}
              onChange={(event) => setDateFilter(event.target.value)}
              className="h-10 min-w-0 rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none sm:px-3"
            />
            <div className="relative min-w-0 sm:w-56">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-mq-muted sm:left-3"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Buscar..."
                aria-label="Buscar agendamento"
                className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-2.5 pl-8 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none sm:pr-3"
              />
            </div>
          </div>
        </div>

        {feedback && (
          <div
            role="alert"
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertCircle
                size={15}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                size={15}
                className="mt-0.5 shrink-0 text-mq-gold"
                aria-hidden="true"
              />
            )}
            <span>{feedback.message}</span>
          </div>
        )}
      </div>

      {/* Conteúdo principal da agenda (Diária, Semanal ou por Turnos) com scroll interno isolado */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal">
        <div className="mq-scroll-isolated min-h-0 flex-1">
          {loading ? (
            <p className="py-12 text-center text-sm text-mq-muted">
              Carregando agenda do estúdio...
            </p>
          ) : viewMode === 'week' ? (
            <div
              data-testid="admin-agenda-week-view"
              className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2 lg:grid-cols-7"
            >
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
                    className={`flex flex-col rounded-xl border p-2.5 ${
                      isToday
                        ? 'border-mq-gold/65 bg-mq-black'
                        : 'border-mq-border bg-mq-black/60'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between border-b border-mq-border pb-1.5">
                      <div>
                        <p className="text-[11px] font-semibold uppercase text-mq-gold">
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
                      <p className="mb-2 rounded border border-amber-400/40 bg-amber-950/35 px-2 py-1 text-[10px] font-medium text-amber-200">
                        {dayBlocks.length} bloqueio(s) ativo(s)
                      </p>
                    )}

                    {dayItems.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-mq-muted/70">
                        Livre
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {dayItems.map((apt) => (
                          <button
                            key={apt.id}
                            type="button"
                            onClick={() => openEditModal(apt)}
                            className="w-full rounded-lg border border-mq-border bg-mq-charcoal p-2 text-left transition-colors hover:border-mq-gold/60"
                          >
                            <p className="font-mono text-[11px] font-semibold text-mq-gold tabular-nums">
                              {apt.startTime}–{apt.endTime}
                            </p>
                            <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                              {apt.clientName ?? 'Cliente'}
                            </p>
                            <p className="truncate text-[11px] text-mq-muted">
                              {apt.serviceName}
                            </p>
                            <p className={`mt-0.5 text-[10px] font-semibold ${statusTextColor(apt.status)}`}>
                              {APPOINTMENT_STATUS_LABELS[apt.status]}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'shifts' ? (
            <div
              data-testid="admin-agenda-shifts-view"
              className="grid grid-cols-1 gap-3 p-3 lg:grid-cols-3"
            >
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
                    className="flex flex-col rounded-xl border border-mq-border bg-mq-black/70 p-3"
                  >
                    <div className="mb-2.5 flex items-center justify-between border-b border-mq-border pb-2">
                      <span className="flex items-center gap-2 font-display text-sm font-semibold text-mq-gold">
                        <Icon size={15} aria-hidden="true" />
                        {shift.label}
                      </span>
                      <span className="font-mono text-xs text-mq-muted tabular-nums">
                        {shiftItems.length} reserva(s)
                      </span>
                    </div>

                    {shiftItems.length === 0 ? (
                      <p className="py-8 text-center text-xs text-mq-muted/75">
                        Nenhum atendimento neste turno.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {shiftItems.map((apt) => (
                          <div
                            key={apt.id}
                            className="rounded-lg border border-mq-border bg-mq-charcoal p-3 transition-colors hover:border-mq-gold/55"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-mono text-xs font-semibold text-mq-gold tabular-nums">
                                  {formatDateBR(apt.scheduledDate)} · {apt.startTime}–{apt.endTime}
                                </p>
                                <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                                  {apt.clientName ?? 'Cliente'} · {apt.serviceName}
                                </p>
                                {apt.bookingCode && (
                                  <p className="font-mono text-[10px] text-mq-muted tabular-nums">
                                    {apt.bookingCode}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => openEditModal(apt)}
                                aria-label={`Editar reserva ${apt.serviceName}`}
                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold hover:text-mq-gold"
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                            </div>
                            <div className="mt-2 flex items-center justify-between text-[11px]">
                              <span className={`font-semibold ${statusTextColor(apt.status)}`}>
                                {APPOINTMENT_STATUS_LABELS[apt.status]}
                              </span>
                              <span className="font-mono font-semibold text-mq-gold tabular-nums">
                                {formatPriceBRL(apt.price)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : filteredAppointments.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
              <p className="text-sm font-medium text-mq-white">
                Nenhum agendamento encontrado para este filtro.
              </p>
              <p className="mt-1 text-xs text-mq-muted">
                Ajuste os filtros acima ou clique em &ldquo;Novo agendamento&rdquo;.
              </p>
            </div>
          ) : (
            <>
              <table className="hidden w-full border-collapse text-left text-xs lg:table">
                <thead className="sticky top-0 z-10 border-b border-mq-border bg-mq-black text-[11px] font-semibold text-mq-muted">
                  <tr>
                    <th className="px-4 py-3">Data / Horário</th>
                    <th className="px-4 py-3">Cliente</th>
                    <th className="px-4 py-3">Serviço</th>
                    <th className="px-4 py-3">Valor</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Ações</th>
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
                        <td className="px-4 py-3 font-mono tabular-nums whitespace-nowrap">
                          <p className="font-semibold text-mq-white">
                            {formatDateBR(item.scheduledDate)}
                          </p>
                          <p className="text-[11px] text-mq-muted">
                            {item.startTime} – {item.endTime} (
                            {formatDuration(item.durationMinutes)})
                          </p>
                        </td>

                        <td className="px-4 py-3">
                          <p className="font-medium text-mq-white">
                            {item.clientName ?? 'Cliente'}
                          </p>
                          {item.clientPhone && (
                            <p className="font-mono text-[11px] text-mq-muted tabular-nums">
                              {item.clientPhone}
                            </p>
                          )}
                        </td>

                        <td className="px-4 py-3">
                          <p className="font-medium text-mq-white">
                            {item.serviceName}
                          </p>
                          <p className="font-mono text-[10px] text-mq-muted tabular-nums">
                            {SERVICE_PERIOD_LABELS[item.period ?? derivePeriodFromTime(item.startTime)]}
                            {item.bookingCode ? ` · ${item.bookingCode}` : ''}
                            {item.bookingOrigin && item.bookingOrigin !== 'standard'
                              ? ` · ${BOOKING_ORIGIN_LABELS[item.bookingOrigin]}`
                              : ''}
                          </p>
                          {item.notes && (
                            <p className="line-clamp-1 max-w-xs text-[11px] text-mq-muted">
                              {item.notes}
                            </p>
                          )}
                        </td>

                        <td className="px-4 py-3 font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                          {formatPriceBRL(item.price)}
                        </td>

                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${statusTextColor(item.status)}`}
                          >
                            {APPOINTMENT_STATUS_LABELS[item.status]}
                          </span>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {item.status === 'pending' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  void handleQuickStatus(item, 'confirmed');
                                }}
                                aria-label={`Confirmar reserva de ${item.clientName ?? 'cliente'}`}
                                className="inline-flex h-9 items-center gap-1 rounded-lg border border-emerald-400/40 bg-mq-black px-2.5 text-[11px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-950/60"
                              >
                                <Check size={13} aria-hidden="true" />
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
                                className="inline-flex h-9 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                              >
                                <CheckCircle2 size={13} aria-hidden="true" />
                                <span>Concluir</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditModal(item)}
                              aria-label={`Editar reserva ${item.serviceName}`}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
                            >
                              <Pencil size={14} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                void handleDelete(item);
                              }}
                              aria-label={`Excluir reserva ${item.serviceName}`}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Mobile cards */}
              <div className="divide-y divide-mq-border lg:hidden">
                {filteredAppointments.map((item) => {
                  const isBusy = busyRowId === item.id;
                  return (
                    <div
                      key={item.id}
                      data-testid="admin-appointment-card"
                      className="space-y-2.5 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[11px]">
                            <span
                              className={`font-semibold ${statusTextColor(item.status)}`}
                            >
                              {APPOINTMENT_STATUS_LABELS[item.status]}
                            </span>
                            <span className="text-mq-muted">
                              {' '}
                              · {formatDateBR(item.scheduledDate)} ·{' '}
                              {item.startTime}–{item.endTime}
                            </span>
                          </p>
                          <h3 className="mt-0.5 truncate text-sm font-semibold text-mq-white">
                            {item.serviceName}
                          </h3>
                          <p className="text-xs text-mq-muted">
                            {item.clientName ?? 'Cliente'}
                            {item.clientPhone ? ` · ${item.clientPhone}` : ''}
                          </p>
                        </div>
                        <span className="font-mono text-sm font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                          {formatPriceBRL(item.price)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        {item.status === 'pending' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              void handleQuickStatus(item, 'confirmed');
                            }}
                            className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-emerald-400/40 bg-mq-black px-3 text-xs font-semibold text-emerald-300"
                          >
                            <Check size={13} aria-hidden="true" />
                            <span>Confirmar</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-white"
                        >
                          <Pencil size={13} aria-hidden="true" />
                          <span>Editar</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            void handleDelete(item);
                          }}
                          aria-label={`Excluir reserva ${item.serviceName}`}
                          className="inline-flex h-[38px] w-[38px] items-center justify-center rounded-lg border border-red-400/35 bg-mq-black text-red-300"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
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
                <div>
                  <label
                    htmlFor="adm-apt-client"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Cliente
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
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.fullName} ({c.email})
                      </option>
                    ))}
                  </select>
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
    </div>
  );
}
