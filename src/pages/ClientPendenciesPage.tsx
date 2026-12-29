import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  Clock,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ClientPendenciesSkeleton,
  SmartScreenGate,
} from '../components/ui/ScreenSkeleton';
import { useSmartQuery } from '../hooks/useSmartQuery';
import {
  cancelClientAppointmentWithPolicy,
  fetchServiceAvailableSlots,
  requestClientRescheduleStrict,
} from '../services/appointmentsService';
import { triggerBotWorker } from '../services/botService';
import {
  CLIENT_PENDENCIES_CACHE_KEY,
  deleteExpiredClientPendency,
  fetchClientPendenciesFast,
  isClientPendencySnoozedNow,
  snoozeClientPendency,
  markClientPendencyRescheduleRequestedOptimistically,
  removeClientPendencyOptimistically,
  type ClientPendenciesFastResult,
  type ClientPendencyFastItem,
} from '../services/clientPendenciesService';
import { fetchDayScheduleSlotsDetailed } from '../services/schedulingEngineService';
import { invalidateSmartCache } from '../store/smartDataCache';
import type { AppNavId } from '../types/layout';
import { resolveAppointmentTimeRange } from '../utils/appointmentTimeRange';
import { CLOSED_DAY_REASON } from '../utils/workingDays';
import {
  buildUpcomingDates,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  getManausMinutesNow,
  timeToMinutes,
} from '../utils/scheduling';
import { toast } from '../utils/toastBus';

interface ClientPendenciesPageProps {
  readonly onNavigateSlot: (slotId: AppNavId) => void;
}

interface RescheduleSlotOption {
  readonly startTime: string;
  readonly endTime: string | null;
}

function formatRemainingDeadline(remainingSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(remainingSeconds));
  if (safeSeconds <= 0) return 'Prazo encerrado';
  const totalMinutes = Math.ceil(safeSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) {
    return `${minutes} min restantes`;
  }
  if (minutes === 0) {
    return `${hours}h restantes`;
  }
  return `${hours}h ${minutes}min restantes`;
}

function formatTimeRange(
  startTime: string | null,
  endTime: string | null,
  durationMinutes?: number | null,
): string {
  return (
    resolveAppointmentTimeRange({
      startTime,
      endTime,
      durationMinutes,
    }).label || 'Horário não informado'
  );
}

export function ClientPendenciesPage({
  onNavigateSlot,
}: ClientPendenciesPageProps) {
  const {
    data,
    isInitialLoading,
    isRefreshing,
    refetch,
  } = useSmartQuery<ClientPendenciesFastResult>(
    CLIENT_PENDENCIES_CACHE_KEY,
    () => fetchClientPendenciesFast(),
    {
      realtimeTables: [
        'appointments',
        'admin_pendencies',
        'appointment_renewal_requests',
      ],
    },
  );

  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [loadedAtMs, setLoadedAtMs] = useState<number>(() => Date.now());
  const [recentDeletedNotice, setRecentDeletedNotice] = useState<boolean>(false);

  // Modal de Reagendamento (somente datas e horários futuros livres)
  const [rescheduleTarget, setRescheduleTarget] =
    useState<ClientPendencyFastItem | null>(null);
  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);
  const [selectedDate, setSelectedDate] = useState<string>(
    () => upcomingDates[1]?.iso ?? getLocalIsoDate(),
  );
  const [availableSlots, setAvailableSlots] = useState<RescheduleSlotOption[]>(
    [],
  );
  const [slotsLoading, setSlotsLoading] = useState<boolean>(false);
  const [selectedStartTime, setSelectedStartTime] = useState<string>('');
  const [rescheduleNote, setRescheduleNote] = useState<string>('');
  const [rescheduleBusy, setRescheduleBusy] = useState<boolean>(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);

  // Modal de Cancelamento (dentro do prazo)
  const [cancelTarget, setCancelTarget] =
    useState<ClientPendencyFastItem | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelBusy, setCancelBusy] = useState<boolean>(false);

  // Modal de Exclusão (prazo encerrado)
  const [deleteTarget, setDeleteTarget] =
    useState<ClientPendencyFastItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<boolean>(false);
  const [snoozingId, setSnoozingId] = useState<string | null>(null);

  useEffect(() => {
    setLoadedAtMs(Date.now());
  }, [data]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const items = data?.items ?? [];

  const loadFutureSlotsForDate = useCallback(
    async (dateIso: string, serviceId: string | null) => {
      setSlotsLoading(true);
      setRescheduleError(null);
      setSelectedStartTime('');
      try {
        const todayIso = getLocalIsoDate();
        const nowMinutes = getManausMinutesNow();

        const detailed = await fetchDayScheduleSlotsDetailed(dateIso, serviceId);

        if (detailed?.isClosedDay) {
          setAvailableSlots([]);
          setRescheduleError(detailed.closedReason ?? CLOSED_DAY_REASON);
          return;
        }

        let options: RescheduleSlotOption[] = [];

        if (detailed && !detailed.isFullDayBlocked && detailed.slots.length > 0) {
          options = detailed.slots
            .filter((slot) => slot.status === 'available')
            .filter((slot) =>
              dateIso === todayIso
                ? timeToMinutes(slot.startTime) > nowMinutes
                : true,
            )
            .map((slot) => ({
              startTime: formatTimeShort(slot.startTime),
              endTime: slot.endTime ? formatTimeShort(slot.endTime) : null,
            }));
        }

        if (options.length === 0 && serviceId) {
          const fallback = await fetchServiceAvailableSlots({
            date: dateIso,
            serviceId,
          });
          options = fallback.slots
            .filter((slot) =>
              dateIso === todayIso
                ? timeToMinutes(slot.startTime) > nowMinutes
                : true,
            )
            .map((slot) => ({
              startTime: formatTimeShort(slot.startTime),
              endTime: slot.endTime ? formatTimeShort(slot.endTime) : null,
            }));
        }

        setAvailableSlots(options);
      } catch {
        setAvailableSlots([]);
        setRescheduleError(
          'Não foi possível consultar os horários livres desta data agora.',
        );
      } finally {
        setSlotsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!rescheduleTarget) return;
    void loadFutureSlotsForDate(selectedDate, rescheduleTarget.serviceId);
  }, [loadFutureSlotsForDate, rescheduleTarget, selectedDate]);

  const handleOpenReschedule = (item: ClientPendencyFastItem) => {
    const defaultDate = upcomingDates[1]?.iso ?? getLocalIsoDate();
    setRescheduleTarget(item);
    setSelectedDate(defaultDate);
    setSelectedStartTime('');
    setRescheduleNote('');
    setRescheduleError(null);
  };

  const handleConfirmReschedule = async () => {
    if (!rescheduleTarget || !selectedStartTime) return;
    setRescheduleBusy(true);
    setRescheduleError(null);
    try {
      const result = await requestClientRescheduleStrict({
        appointmentId: rescheduleTarget.appointmentId,
        newDate: selectedDate,
        newStartTime: selectedStartTime,
        clientNote: rescheduleNote.trim() || undefined,
      });

      if (result.mode === 'direct_rescheduled') {
        removeClientPendencyOptimistically(rescheduleTarget.appointmentId);
      } else {
        markClientPendencyRescheduleRequestedOptimistically(
          rescheduleTarget.appointmentId,
        );
      }

      invalidateSmartCache(
        [
          'client_pendencies',
          'appointments',
          'client:appointments',
          'history',
          'client:dashboard',
          'notifications',
          'client_notifications',
          'boot',
        ],
        { backgroundRefresh: true },
      );
      triggerBotWorker();

      toast.success(
        result.message ||
          'Solicitação de reagendamento enviada. Aguarde a confirmação do estúdio.',
      );
      setRescheduleTarget(null);
      void refetch({ force: true });
    } catch (err) {
      setRescheduleError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o reagendamento.',
      );
    } finally {
      setRescheduleBusy(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setCancelBusy(true);
    try {
      const result = await cancelClientAppointmentWithPolicy(
        cancelTarget.appointmentId,
        cancelReason.trim() || undefined,
      );

      if (result.cancelled) {
        removeClientPendencyOptimistically(cancelTarget.appointmentId);
      }

      invalidateSmartCache(
        [
          'client_pendencies',
          'appointments',
          'client:appointments',
          'history',
          'client:dashboard',
          'notifications',
          'client_notifications',
          'boot',
        ],
        { backgroundRefresh: true },
      );
      triggerBotWorker();

      toast.success(
        result.message || 'Cancelamento registrado com sucesso.',
      );
      setCancelTarget(null);
      setCancelReason('');
      void refetch({ force: true });
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível processar o cancelamento agora.',
      );
    } finally {
      setCancelBusy(false);
    }
  };

  const handleConfirmDeleteExpired = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const result = await deleteExpiredClientPendency(
        deleteTarget.appointmentId,
      );
      if (!result.deleted) {
        toast.error(result.message);
        return;
      }

      setDeleteTarget(null);
      setRecentDeletedNotice(true);
      toast.success(
        'Pendência excluída. Você já pode solicitar um novo agendamento.',
      );
      void refetch({ force: true });
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir esta pendência agora.',
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSnoozePendency = async (item: ClientPendencyFastItem) => {
    setSnoozingId(item.appointmentId);
    try {
      await snoozeClientPendency(item.appointmentId);
      toast.info(
        'Você pode resolver a qualquer momento na aba Pendências. Este lembrete voltará em 24 horas.',
      );
      void refetch({ force: true });
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Não foi possível adiar este aviso agora.',
      );
    } finally {
      setSnoozingId(null);
    }
  };

  return (
    <SmartScreenGate
      isInitialLoading={isInitialLoading}
      skeleton={<ClientPendenciesSkeleton />}
    >
      <div
        data-testid="client-pendencies-page"
        className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-mq-black px-3 pt-3 sm:px-5 sm:pt-4 lg:px-6 lg:pt-5"
      >
        {/* Cabeçalho limpo com botões na linha de ação abaixo do título (Mobile e Desktop) */}
        <header className="shrink-0 border-b border-mq-border pb-3">
          <h1 className="font-display text-lg font-semibold text-mq-white sm:text-xl lg:text-2xl">
            Pendências
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-mq-muted sm:text-sm">
            Acompanhe atendimentos suspensos após o horário marcado e escolha a
            melhor ação disponível dentro do prazo do estúdio.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="client-pendencies-sync-button"
              onClick={() => void refetch({ force: true })}
              disabled={isRefreshing}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-60"
            >
              <RefreshCw
                size={14}
                className={isRefreshing ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>{isRefreshing ? 'Sincronizando...' : 'Sincronizar'}</span>
            </button>

            <button
              type="button"
              data-testid="client-pendencies-new-booking-button"
              onClick={() => onNavigateSlot('agendar')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
            >
              <CalendarPlus size={14} aria-hidden="true" />
              <span>Novo agendamento</span>
            </button>
          </div>
        </header>

        {/* Aviso pós-exclusão com atalho opcional para Agendar */}
        {recentDeletedNotice && (
          <div
            data-testid="client-pendency-deleted-banner"
            className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2 text-xs text-emerald-200">
              <CheckCircle2 size={15} className="shrink-0 text-emerald-400" />
              <span>
                Pendência excluída. Você já pode solicitar um novo agendamento.
              </span>
            </div>
            <button
              type="button"
              data-testid="client-pendency-deleted-book-btn"
              onClick={() => onNavigateSlot('agendar')}
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black hover:opacity-90"
            >
              <CalendarPlus size={13} aria-hidden="true" />
              <span>Fazer novo agendamento</span>
            </button>
          </div>
        )}

        {/* Lista de pendências ou estado vazio */}
        <div className="mq-scroll-isolated mt-3 min-h-0 flex-1 overflow-y-auto pb-[calc(1.25rem+var(--safe-bottom))]">
          {items.length === 0 ? (
            <section
              data-testid="client-pendencies-empty-state"
              className="flex flex-col items-center justify-center rounded-2xl border border-mq-border bg-mq-charcoal/80 px-5 py-12 text-center"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/35 bg-mq-black text-mq-gold">
                <CheckCircle2 size={22} aria-hidden="true" />
              </span>
              <h2 className="mt-3 font-display text-base font-semibold text-mq-white sm:text-lg">
                Você não possui nenhuma pendência no momento.
              </h2>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-mq-muted sm:text-sm">
                Todos os seus agendamentos estão em dia. Quando desejar, você
                pode escolher um novo horário disponível no estúdio.
              </p>
              <button
                type="button"
                onClick={() => onNavigateSlot('agendar')}
                className="mt-5 inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90"
              >
                <CalendarPlus size={15} aria-hidden="true" />
                <span>Escolher novo horário</span>
              </button>
            </section>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {items.map((item) => {
                const elapsedSeconds = Math.max(
                  0,
                  Math.floor((nowTick - loadedAtMs) / 1000),
                );
                const liveRemaining = Math.max(
                  0,
                  item.remainingSeconds - elapsedSeconds,
                );
                const expired =
                  item.isDeadlineExpired ||
                  (item.allowedActions.includes('delete') &&
                    !item.allowedActions.includes('reschedule') &&
                    !item.allowedActions.includes('cancel'));

                const canReschedule =
                  !expired && item.allowedActions.includes('reschedule');
                const canCancel =
                  !expired && item.allowedActions.includes('cancel');
                const canDelete =
                  expired && item.allowedActions.includes('delete');

                return (
                  <article
                    key={item.appointmentId}
                    data-testid={`client-pendency-card-${item.appointmentId}`}
                    data-pendency-expired={expired ? 'true' : 'false'}
                    className={`flex flex-col justify-between gap-3 rounded-2xl border bg-mq-charcoal p-4 transition-colors ${
                      expired
                        ? 'border-red-400/35'
                        : 'border-mq-gold/45'
                    }`}
                  >
                    <div className="space-y-2.5">
                      {/* Status badge + contador */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          data-testid={`client-pendency-badge-${item.appointmentId}`}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold ${
                            expired
                              ? 'border-red-400/45 bg-red-950/40 text-red-200'
                              : 'border-amber-400/55 bg-amber-950/45 text-amber-200'
                          }`}
                        >
                          <AlertCircle size={13} aria-hidden="true" />
                          <span>
                            {expired ? 'Prazo Encerrado' : 'Agendamento Suspenso'}
                          </span>
                        </span>

                        {!expired && (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-mq-gold tabular-nums">
                            <Clock size={12} aria-hidden="true" />
                            <span>{formatRemainingDeadline(liveRemaining)}</span>
                          </span>
                        )}
                      </div>

                      {/* Nome do serviço e data/faixa de horário */}
                      <div>
                        <h2 className="text-sm font-semibold text-mq-white sm:text-base">
                          {item.serviceName}
                        </h2>
                        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-mq-muted">
                          <CalendarDays
                            size={13}
                            className="shrink-0 text-mq-gold"
                            aria-hidden="true"
                          />
                          <span>
                            {item.appointmentDate
                              ? formatDateBR(item.appointmentDate)
                              : 'Data não informada'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-medium text-mq-white tabular-nums">
                            {formatTimeRange(item.startTime, item.endTime, item.durationMinutes)}
                          </span>
                        </p>
                      </div>

                      {/* Badge de reagendamento já solicitado */}
                      {!expired && item.hasPendingRescheduleRequest && (
                        <div
                          data-testid={`client-pendency-reschedule-pending-${item.appointmentId}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-950/35 px-2.5 py-1.5 text-[11px] font-medium text-sky-200"
                        >
                          <CalendarClock size={13} aria-hidden="true" />
                          <span>
                            Reagendamento solicitado — aguardando confirmação
                          </span>
                        </div>
                      )}

                      {/* Aviso adiado pela cliente (Resolver depois, 24h) */}
                      {isClientPendencySnoozedNow(item, nowTick) && (
                        <p
                          data-testid={`client-pendency-snoozed-${item.appointmentId}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 py-1 text-[11px] text-mq-muted"
                        >
                          <Clock size={12} aria-hidden="true" />
                          <span>Lembrete adiado por 24h</span>
                        </p>
                      )}

                      {/* Mensagem dinâmica sobre o prazo */}
                      <div
                        className={`rounded-xl border px-3 py-2.5 text-xs leading-relaxed ${
                          expired
                            ? 'border-red-400/25 bg-red-950/20 text-red-100/90'
                            : 'border-mq-border bg-mq-black/70 text-mq-muted'
                        }`}
                      >
                        {expired
                          ? 'Você perdeu o prazo configurado pelo estúdio. Exclua esta pendência e solicite um novo agendamento.'
                          : item.statusMessage ||
                            `Você está dentro do prazo de ${item.deadlineHours}h configurado pelo estúdio para reagendar ou cancelar este atendimento.`}
                      </div>
                    </div>

                    {/* Ações estritamente controladas por allowed_actions */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {canReschedule && (
                        <button
                          type="button"
                          data-testid={`client-pendency-reschedule-${item.appointmentId}`}
                          disabled={item.hasPendingRescheduleRequest}
                          onClick={() => handleOpenReschedule(item)}
                          className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55"
                        >
                          <CalendarClock size={15} aria-hidden="true" />
                          <span>
                            {item.hasPendingRescheduleRequest
                              ? 'Aguardando confirmação'
                              : 'Reagendar'}
                          </span>
                        </button>
                      )}

                      {canCancel && (
                        <button
                          type="button"
                          data-testid={`client-pendency-cancel-${item.appointmentId}`}
                          onClick={() => {
                            setCancelTarget(item);
                            setCancelReason('');
                          }}
                          className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white transition-colors hover:border-red-400/60 hover:text-red-300"
                        >
                          <XCircle size={15} aria-hidden="true" />
                          <span>Cancelar</span>
                        </button>
                      )}

                      {!expired && (
                        <button
                          type="button"
                          data-testid={`client-pendency-snooze-${item.appointmentId}`}
                          disabled={snoozingId === item.appointmentId}
                          onClick={() => void handleSnoozePendency(item)}
                          className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-60"
                        >
                          <Clock size={15} aria-hidden="true" />
                          <span>
                            {snoozingId === item.appointmentId
                              ? 'Adiando...'
                              : 'Resolver depois'}
                          </span>
                        </button>
                      )}

                      {canDelete && (
                        <button
                          type="button"
                          data-testid={`client-pendency-delete-${item.appointmentId}`}
                          onClick={() => setDeleteTarget(item)}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-red-400/55 bg-red-950/35 px-3.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60"
                        >
                          <Trash2 size={15} aria-hidden="true" />
                          <span>Excluir</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Modal de Reagendamento (apenas datas e horários futuros livres) */}
        {rescheduleTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Solicitar reagendamento"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs"
            onClick={(event) => {
              if (event.target === event.currentTarget && !rescheduleBusy) {
                setRescheduleTarget(null);
              }
            }}
          >
            <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-mq-gold/45 bg-mq-charcoal shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-mq-border px-4 py-3.5">
                <div className="min-w-0">
                  <h2 className="truncate font-display text-base font-semibold text-mq-white">
                    Reagendar atendimento
                  </h2>
                  <p className="truncate text-xs text-mq-muted">
                    {rescheduleTarget.serviceName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  disabled={rescheduleBusy}
                  aria-label="Fechar modal de reagendamento"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold hover:text-mq-gold"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <div className="mq-scroll-isolated space-y-4 overflow-y-auto px-4 py-4">
                <div>
                  <p className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
                    1. Escolha uma nova data futura
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {upcomingDates.slice(0, 12).map((d) => {
                      const active = d.iso === selectedDate;
                      return (
                        <button
                          key={d.iso}
                          type="button"
                          onClick={() => setSelectedDate(d.iso)}
                          className={`rounded-lg border px-2 py-2 text-center text-xs transition-colors ${
                            active
                              ? 'border-mq-gold bg-mq-gold/15 font-semibold text-mq-gold'
                              : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
                          }`}
                        >
                          <span className="block text-[10px] uppercase opacity-75">
                            {d.weekday}
                          </span>
                          <span className="font-mono text-xs tabular-nums">
                            {d.dayLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
                    2. Escolha um horário livre
                  </p>
                  {slotsLoading ? (
                    <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {Array.from({ length: 6 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-10 animate-pulse rounded-lg bg-mq-black/80"
                        />
                      ))}
                    </div>
                  ) : availableSlots.length === 0 ? (
                    <p className="mt-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-3 text-xs text-mq-muted">
                      Nenhum horário livre disponível nesta data. Selecione
                      outro dia acima.
                    </p>
                  ) : (
                    <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {availableSlots.map((slot) => {
                        const selected = selectedStartTime === slot.startTime;
                        return (
                          <button
                            key={slot.startTime}
                            type="button"
                            onClick={() => setSelectedStartTime(slot.startTime)}
                            className={`min-h-[40px] rounded-lg border px-2 font-mono text-xs font-semibold tabular-nums transition-colors ${
                              selected
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60'
                            }`}
                          >
                            {slot.startTime}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="pendency-reschedule-note"
                    className="block text-xs font-medium text-mq-muted"
                  >
                    Observação opcional para o estúdio
                  </label>
                  <textarea
                    id="pendency-reschedule-note"
                    rows={2}
                    maxLength={240}
                    value={rescheduleNote}
                    onChange={(event) => setRescheduleNote(event.target.value)}
                    placeholder="Ex.: tive um imprevisto e gostaria deste novo horário."
                    className="mt-1.5 w-full rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>

                {rescheduleError && (
                  <p className="rounded-lg border border-red-400/45 bg-red-950/35 px-3 py-2 text-xs text-red-200">
                    {rescheduleError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-mq-border px-4 py-3">
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  disabled={rescheduleBusy}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white hover:border-mq-gold/50"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={!selectedStartTime || rescheduleBusy}
                  onClick={() => void handleConfirmReschedule()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                >
                  <CalendarClock size={14} aria-hidden="true" />
                  <span>
                    {rescheduleBusy
                      ? 'Enviando...'
                      : 'Confirmar reagendamento'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal de confirmação de cancelamento */}
        {cancelTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirmar cancelamento"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs"
            onClick={(event) => {
              if (event.target === event.currentTarget && !cancelBusy) {
                setCancelTarget(null);
              }
            }}
          >
            <div className="w-full max-w-md rounded-2xl border border-mq-border bg-mq-charcoal p-4 shadow-2xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Cancelar agendamento suspenso
                  </h2>
                  <p className="mt-1 text-xs text-mq-muted">
                    {cancelTarget.serviceName} ·{' '}
                    {cancelTarget.appointmentDate
                      ? formatDateBR(cancelTarget.appointmentDate)
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  disabled={cancelBusy}
                  aria-label="Fechar modal de cancelamento"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:text-mq-white"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="mt-3">
                <label
                  htmlFor="pendency-cancel-reason"
                  className="block text-xs font-medium text-mq-muted"
                >
                  Motivo opcional
                </label>
                <textarea
                  id="pendency-cancel-reason"
                  rows={2}
                  maxLength={240}
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder="Informe se desejar registrar um motivo."
                  className="mt-1.5 w-full rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  disabled={cancelBusy}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={cancelBusy}
                  onClick={() => void handleConfirmCancel()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-400/60 bg-red-950/50 px-4 text-xs font-semibold text-red-100 hover:bg-red-950/80 disabled:opacity-55"
                >
                  <XCircle size={14} aria-hidden="true" />
                  <span>
                    {cancelBusy ? 'Cancelando...' : 'Confirmar cancelamento'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal de confirmação de exclusão de pendência expirada */}
        {deleteTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Excluir pendência expirada"
            data-testid="client-pendency-delete-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs"
            onClick={(event) => {
              if (event.target === event.currentTarget && !deleteBusy) {
                setDeleteTarget(null);
              }
            }}
          >
            <div className="w-full max-w-md rounded-2xl border border-red-400/40 bg-mq-charcoal p-4 shadow-2xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Excluir pendência
                  </h2>
                  <p className="mt-1 text-xs text-mq-muted">
                    {deleteTarget.serviceName} ·{' '}
                    {deleteTarget.appointmentDate
                      ? formatDateBR(deleteTarget.appointmentDate)
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleteBusy}
                  aria-label="Fechar confirmação de exclusão"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:text-mq-white"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <p className="mt-3 text-xs leading-relaxed text-mq-muted">
                O prazo configurado pelo estúdio foi encerrado. Ao excluir esta
                pendência, ela será removida da sua lista e você poderá
                solicitar um novo agendamento normalmente.
              </p>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleteBusy}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  data-testid="client-pendency-delete-confirm"
                  disabled={deleteBusy}
                  onClick={() => void handleConfirmDeleteExpired()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-400/60 bg-red-950/60 px-4 text-xs font-semibold text-red-100 hover:bg-red-950/90 disabled:opacity-55"
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>{deleteBusy ? 'Excluindo...' : 'Confirmar exclusão'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </SmartScreenGate>
  );
}
