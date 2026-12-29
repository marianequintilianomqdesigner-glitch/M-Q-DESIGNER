import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Clock,
  Loader2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  cancelClientAppointmentWithPolicy,
  fetchServiceAvailableSlots,
  requestClientRescheduleStrict,
} from '../../services/appointmentsService';
import { triggerBotWorker } from '../../services/botService';
import {
  deleteExpiredClientPendency,
  markClientPendencyRescheduleRequestedOptimistically,
  removeClientPendencyOptimistically,
  snoozeClientPendencies24h,
  type ClientPendencyFastItem,
} from '../../services/clientPendenciesService';
import { fetchDayScheduleSlotsDetailed } from '../../services/schedulingEngineService';
import { invalidateSmartCache } from '../../store/smartDataCache';
import type { AppNavId } from '../../types/layout';
import { resolveAppointmentTimeRange } from '../../utils/appointmentTimeRange';
import { CLOSED_DAY_REASON } from '../../utils/workingDays';
import {
  buildUpcomingDates,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  getManausMinutesNow,
  timeToMinutes,
} from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';

export interface ClientPendencyModalProps {
  readonly open: boolean;
  readonly items: readonly ClientPendencyFastItem[];
  readonly onClose: () => void;
  readonly onNavigateSlot: (slotId: AppNavId) => void;
  readonly onUpdated: () => void;
}

interface RescheduleSlotOption {
  readonly startTime: string;
  readonly endTime: string | null;
}

type InlinePanelState =
  | null
  | { readonly kind: 'reschedule'; readonly item: ClientPendencyFastItem }
  | { readonly kind: 'cancel'; readonly item: ClientPendencyFastItem }
  | { readonly kind: 'delete'; readonly item: ClientPendencyFastItem };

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

function formatDeadlinePtBr(deadlineAt: string | null): string | null {
  if (!deadlineAt) return null;
  const dateObj = new Date(deadlineAt);
  if (Number.isNaN(dateObj.getTime())) return null;
  try {
    const formatted = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Porto_Velho',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dateObj);
    return formatted.replace(', ', ' às ');
  } catch {
    return null;
  }
}

function formatRemainingShort(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(remainingSeconds));
  if (safe <= 0) return 'Prazo encerrado';
  const totalMinutes = Math.ceil(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} min restantes`;
  if (minutes === 0) return `${hours}h restantes`;
  return `${hours}h ${minutes}min restantes`;
}

/**
 * Modal automático de pendências do Portal do Cliente.
 * - Exibido em qualquer tela autenticada da cliente sempre que `modal_items` não estiver vazio.
 * - Estritamente livre de informações financeiras ou de caixa.
 * - Dentro do prazo do estúdio: "Agendamento Suspenso" + "Reagendar" + "Cancelar" + "Resolver depois".
 * - Prazo encerrado: "Prazo Encerrado" + oculta Reagendar/Cancelar + exibe apenas "Excluir" + "Resolver depois".
 */
export function ClientPendencyModal({
  open,
  items,
  onClose,
  onNavigateSlot,
  onUpdated,
}: ClientPendencyModalProps) {
  const [inlinePanel, setInlinePanel] = useState<InlinePanelState>(null);
  const [snoozing, setSnoozing] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Estado de reagendamento (somente datas e horários futuros livres)
  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);
  const [selectedDate, setSelectedDate] = useState<string>(
    () => upcomingDates[1]?.iso ?? getLocalIsoDate(),
  );
  const [availableSlots, setAvailableSlots] = useState<RescheduleSlotOption[]>(
    [],
  );
  const [slotsLoading, setSlotsLoading] = useState<boolean>(false);
  const [selectedStartTime, setSelectedStartTime] = useState<string>('');
  const [noteInput, setNoteInput] = useState<string>('');

  const [optimisticRemovedIds, setOptimisticRemovedIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const visibleItems = useMemo(
    () => items.filter((item) => !optimisticRemovedIds.has(item.appointmentId)),
    [items, optimisticRemovedIds],
  );

  useEffect(() => {
    if (!open) {
      setInlinePanel(null);
      setActionError(null);
      setBusyId(null);
      setOptimisticRemovedIds(new Set());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyId && !snoozing) {
        if (inlinePanel) {
          setInlinePanel(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busyId, inlinePanel, onClose, open, snoozing]);

  const loadFutureSlots = useCallback(
    async (dateIso: string, serviceId: string | null) => {
      setSlotsLoading(true);
      setActionError(null);
      setSelectedStartTime('');
      try {
        const todayIso = getLocalIsoDate();
        const nowMinutes = getManausMinutesNow();

        const detailed = await fetchDayScheduleSlotsDetailed(dateIso, serviceId);

        if (detailed?.isClosedDay) {
          setAvailableSlots([]);
          setActionError(detailed.closedReason ?? CLOSED_DAY_REASON);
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
        setActionError(
          'Não foi possível consultar os horários livres desta data agora.',
        );
      } finally {
        setSlotsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (inlinePanel?.kind !== 'reschedule') return;
    void loadFutureSlots(selectedDate, inlinePanel.item.serviceId);
  }, [inlinePanel, loadFutureSlots, selectedDate]);

  if (!open || visibleItems.length === 0) {
    return null;
  }

  const invalidateClientDomains = () => {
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
  };

  const handleSnoozeAll24h = async () => {
    setSnoozing(true);
    setActionError(null);
    try {
      const ids = visibleItems.map((item) => item.appointmentId);
      await snoozeClientPendencies24h(ids);
      toast.info(
        'Você pode resolver a qualquer momento na aba Pendências. Este lembrete voltará em 24 horas.',
      );
      onUpdated();
      onClose();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível adiar o aviso agora.',
      );
    } finally {
      setSnoozing(false);
    }
  };

  const handleConfirmReschedule = async (item: ClientPendencyFastItem) => {
    if (!selectedStartTime) return;
    setBusyId(item.appointmentId);
    setActionError(null);
    try {
      const result = await requestClientRescheduleStrict({
        appointmentId: item.appointmentId,
        newDate: selectedDate,
        newStartTime: selectedStartTime,
        clientNote: noteInput.trim() || undefined,
      });

      if (result.mode === 'direct_rescheduled') {
        removeClientPendencyOptimistically(item.appointmentId);
        setOptimisticRemovedIds((prev) => {
          const next = new Set(prev);
          next.add(item.appointmentId);
          return next;
        });
      } else {
        markClientPendencyRescheduleRequestedOptimistically(item.appointmentId);
      }

      invalidateClientDomains();
      triggerBotWorker();
      toast.success(
        result.message ||
          'Solicitação de reagendamento enviada com sucesso.',
      );
      setInlinePanel(null);
      setNoteInput('');
      onUpdated();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível processar o reagendamento agora.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmCancel = async (item: ClientPendencyFastItem) => {
    setBusyId(item.appointmentId);
    setActionError(null);
    try {
      const result = await cancelClientAppointmentWithPolicy(
        item.appointmentId,
        noteInput.trim() || undefined,
      );

      if (result.cancelled) {
        removeClientPendencyOptimistically(item.appointmentId);
        setOptimisticRemovedIds((prev) => {
          const next = new Set(prev);
          next.add(item.appointmentId);
          return next;
        });
      }

      invalidateClientDomains();
      triggerBotWorker();
      toast.success(result.message || 'Cancelamento registrado com sucesso.');
      setInlinePanel(null);
      setNoteInput('');
      onUpdated();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível cancelar este atendimento agora.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async (item: ClientPendencyFastItem) => {
    setBusyId(item.appointmentId);
    setActionError(null);
    try {
      const result = await deleteExpiredClientPendency(item.appointmentId);
      if (!result.deleted) {
        setActionError(result.message);
        return;
      }

      setOptimisticRemovedIds((prev) => {
        const next = new Set(prev);
        next.add(item.appointmentId);
        return next;
      });
      setInlinePanel(null);
      toast.success(
        'Pendência excluída. Você já pode fazer um novo agendamento.',
      );
      onUpdated();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível excluir esta pendência agora.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenPendenciesTab = () => {
    onClose();
    onNavigateSlot('pendencias');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="client-pendency-modal-title"
      data-testid="client-pendency-modal"
      className="safe-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busyId && !snoozing) {
          onClose();
        }
      }}
    >
      <div className="safe-modal-panel flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-mq-gold/45 bg-mq-charcoal text-mq-white shadow-2xl">
        {/* Cabeçalho */}
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-mq-border bg-mq-black/80 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
              <AlertCircle size={19} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="client-pendency-modal-title"
                className="truncate font-display text-base font-semibold text-mq-white sm:text-lg"
              >
                {visibleItems.length === 1
                  ? 'Pendência no seu atendimento'
                  : `Pendências nos seus atendimentos (${visibleItems.length})`}
              </h2>
              <p className="mt-0.5 text-xs text-mq-muted">
                Escolha como deseja prosseguir com cada horário abaixo.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(busyId) || snoozing}
            aria-label="Fechar aviso de pendências"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        {actionError && (
          <div
            role="alert"
            className="mx-4 mt-3 flex items-center gap-2 rounded-xl border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200 sm:mx-5"
          >
            <AlertCircle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Lista de cards com rolagem isolada */}
        <div className="mq-scroll-isolated flex-1 space-y-3 p-4 sm:p-5">
          {visibleItems.map((item) => {
            const isBusy = busyId === item.appointmentId;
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
            const formattedDeadline = formatDeadlinePtBr(item.deadlineAt);

            const showRescheduleBox =
              inlinePanel?.kind === 'reschedule' &&
              inlinePanel.item.appointmentId === item.appointmentId;
            const showCancelBox =
              inlinePanel?.kind === 'cancel' &&
              inlinePanel.item.appointmentId === item.appointmentId;
            const showDeleteBox =
              inlinePanel?.kind === 'delete' &&
              inlinePanel.item.appointmentId === item.appointmentId;

            return (
              <article
                key={item.appointmentId}
                data-testid={`client-modal-pendency-card-${item.appointmentId}`}
                data-pendency-expired={expired ? 'true' : 'false'}
                className={`rounded-xl border bg-mq-black/90 p-3.5 sm:p-4 ${
                  expired ? 'border-red-400/40' : 'border-mq-gold/45'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    data-testid={`client-modal-pendency-badge-${item.appointmentId}`}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-[11px] font-semibold ${
                      expired
                        ? 'border-red-400/45 bg-red-950/45 text-red-200'
                        : 'border-amber-400/55 bg-amber-950/45 text-amber-200'
                    }`}
                  >
                    <AlertCircle size={12} aria-hidden="true" />
                    <span>
                      {expired ? 'Prazo Encerrado' : 'Agendamento Suspenso'}
                    </span>
                  </span>

                  {!expired && (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-mq-gold tabular-nums">
                      <Clock size={12} aria-hidden="true" />
                      <span>{formatRemainingShort(item.remainingSeconds)}</span>
                    </span>
                  )}
                </div>

                <h3 className="mt-2 text-sm font-semibold text-mq-white sm:text-base">
                  {item.serviceName}
                </h3>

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

                {!expired && item.hasPendingRescheduleRequest && (
                  <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-950/35 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                    <CalendarClock size={12} aria-hidden="true" />
                    <span>
                      Reagendamento solicitado — aguardando confirmação
                    </span>
                  </div>
                )}

                <div
                  className={`mt-2.5 rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                    expired
                      ? 'border-red-400/25 bg-red-950/20 text-red-100/90'
                      : 'border-mq-border bg-mq-charcoal/80 text-mq-muted'
                  }`}
                >
                  {expired ? (
                    <span>
                      Você perdeu o prazo de {item.deadlineHours}h configurado pelo
                      estúdio
                      {formattedDeadline ? ` (encerrado em ${formattedDeadline})` : ''}.
                      Exclua esta pendência e solicite um novo agendamento.
                    </span>
                  ) : (
                    <span>
                      Seu atendimento foi suspenso após o horário marcado. Você
                      ainda está dentro do prazo de {item.deadlineHours}h
                      {formattedDeadline ? ` (até ${formattedDeadline})` : ''} para
                      reagendar ou cancelar.
                    </span>
                  )}
                </div>

                {/* Ações estritamente controladas pelo prazo */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {canReschedule && (
                    <button
                      type="button"
                      data-testid={`client-modal-reschedule-${item.appointmentId}`}
                      disabled={isBusy || item.hasPendingRescheduleRequest}
                      onClick={() => {
                        setActionError(null);
                        setNoteInput('');
                        setSelectedDate(
                          upcomingDates[1]?.iso ?? getLocalIsoDate(),
                        );
                        setInlinePanel({ kind: 'reschedule', item });
                      }}
                      className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
                    >
                      <CalendarClock size={14} aria-hidden="true" />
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
                      data-testid={`client-modal-cancel-${item.appointmentId}`}
                      disabled={isBusy}
                      onClick={() => {
                        setActionError(null);
                        setNoteInput('');
                        setInlinePanel({ kind: 'cancel', item });
                      }}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3.5 text-xs font-semibold text-mq-white transition-colors hover:border-red-400/60 hover:text-red-300 disabled:opacity-55"
                    >
                      <XCircle size={14} aria-hidden="true" />
                      <span>Cancelar</span>
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      data-testid={`client-modal-delete-${item.appointmentId}`}
                      disabled={isBusy}
                      onClick={() => {
                        setActionError(null);
                        setInlinePanel({ kind: 'delete', item });
                      }}
                      className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-red-400/55 bg-red-950/35 px-3.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 disabled:opacity-55"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Excluir</span>
                    </button>
                  )}
                </div>

                {/* Painel inline: Reagendar */}
                {showRescheduleBox && (
                  <div className="mt-3 space-y-3 rounded-xl border border-mq-gold/40 bg-mq-charcoal p-3">
                    <div>
                      <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                        1. Escolha uma nova data futura
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                        {upcomingDates.slice(0, 8).map((d) => {
                          const active = d.iso === selectedDate;
                          return (
                            <button
                              key={d.iso}
                              type="button"
                              onClick={() => setSelectedDate(d.iso)}
                              className={`rounded-lg border px-2 py-1.5 text-center text-xs transition-colors ${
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
                      <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                        2. Escolha um horário livre
                      </p>
                      {slotsLoading ? (
                        <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                          {Array.from({ length: 4 }).map((_, idx) => (
                            <div
                              key={idx}
                              className="h-9 animate-pulse rounded-lg bg-mq-black/80"
                            />
                          ))}
                        </div>
                      ) : availableSlots.length === 0 ? (
                        <p className="mt-2 rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2 text-xs text-mq-muted">
                          Nenhum horário livre nesta data. Escolha outro dia acima.
                        </p>
                      ) : (
                        <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                          {availableSlots.map((slot) => {
                            const selected =
                              selectedStartTime === slot.startTime;
                            return (
                              <button
                                key={slot.startTime}
                                type="button"
                                onClick={() =>
                                  setSelectedStartTime(slot.startTime)
                                }
                                className={`min-h-[38px] rounded-lg border px-2 font-mono text-xs font-semibold tabular-nums transition-colors ${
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

                    <textarea
                      rows={2}
                      maxLength={240}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="Observação opcional para o estúdio"
                      className="w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />

                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setInlinePanel(null)}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:text-mq-white"
                      >
                        Voltar
                      </button>
                      <button
                        type="button"
                        disabled={!selectedStartTime || isBusy}
                        onClick={() => void handleConfirmReschedule(item)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black hover:opacity-90 disabled:opacity-50"
                      >
                        {isBusy && (
                          <Loader2
                            size={13}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span>Confirmar reagendamento</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Painel inline: Cancelar */}
                {showCancelBox && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-red-400/35 bg-mq-charcoal p-3">
                    <p className="text-xs font-semibold text-mq-white">
                      Confirmar cancelamento deste atendimento?
                    </p>
                    <textarea
                      rows={2}
                      maxLength={240}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="Motivo opcional"
                      className="w-full rounded-lg border border-mq-border bg-mq-black px-2.5 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setInlinePanel(null)}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:text-mq-white"
                      >
                        Voltar
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmCancel(item)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/60 bg-red-950/60 px-3.5 text-xs font-semibold text-red-100 hover:bg-red-950/90 disabled:opacity-50"
                      >
                        {isBusy && (
                          <Loader2
                            size={13}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span>Confirmar cancelamento</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Painel inline: Excluir pendência expirada */}
                {showDeleteBox && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-red-400/40 bg-mq-charcoal p-3">
                    <p className="text-xs leading-relaxed text-mq-muted">
                      Ao excluir esta pendência, ela será removida da sua lista e
                      você poderá fazer um novo agendamento normalmente.
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setInlinePanel(null)}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-muted hover:text-mq-white"
                      >
                        Voltar
                      </button>
                      <button
                        type="button"
                        data-testid={`client-modal-delete-confirm-${item.appointmentId}`}
                        disabled={isBusy}
                        onClick={() => void handleConfirmDelete(item)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-400/60 bg-red-950/60 px-3.5 text-xs font-semibold text-red-100 hover:bg-red-950/90 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2
                            size={13}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 size={13} aria-hidden="true" />
                        )}
                        <span>Confirmar exclusão</span>
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>

        {/* Rodapé com "Resolver depois" (24h no banco) e atalho para aba Pendências */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-mq-border bg-mq-black/80 px-4 py-3 pb-[calc(0.75rem+var(--safe-bottom))] sm:px-5 sm:pb-3">
          <button
            type="button"
            disabled={snoozing || Boolean(busyId)}
            onClick={() => void handleSnoozeAll24h()}
            data-testid="client-pendency-modal-snooze-btn"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-mq-border bg-mq-charcoal px-3.5 py-2 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-45"
          >
            {snoozing ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Clock size={14} className="text-mq-gold" aria-hidden="true" />
            )}
            <span>Resolver depois</span>
          </button>

          <button
            type="button"
            disabled={snoozing || Boolean(busyId)}
            onClick={handleOpenPendenciesTab}
            data-testid="client-pendency-modal-open-tab-btn"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-mq-gold/50 bg-mq-gold/15 px-3.5 py-2 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45"
          >
            <CalendarPlus size={14} aria-hidden="true" />
            <span>Ver aba Pendências</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
