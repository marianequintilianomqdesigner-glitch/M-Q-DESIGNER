import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  BellRing,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Instagram,
  Loader2,
  Mail,
  MessageCircle,
  Moon,
  Sun,
  Sunset,
  X,
} from 'lucide-react';
import {
  adminCancelAppointment,
  adminRescheduleAppointment,
  fetchServiceAvailableSlots,
  type AdminCancelResult,
  type AdminRescheduleResult,
} from '../../services/appointmentsService';
import { triggerGmailPushBotEvent } from '../../services/gmailPushBotService';
import {
  resolveInstagramDirectHref,
  whatsappService,
} from '../../services/whatsappService';
import { toast } from '../../utils/toastBus';
import { CLOSED_DAY_REASON } from '../../utils/workingDays';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import {
  evaluateWorkingDate,
  findNextOpenWorkingDate,
} from '../../utils/workingDaysRules';
import {
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type ServicePeriod,
} from '../../utils/catalog';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  formatDateBR,
  getLocalIsoDate,
  type AppointmentRecord,
  type AvailableTimeSlot,
  type BusinessSettingsData,
  type PreRegistrationContactChannel,
} from '../../utils/scheduling';

interface AdminRescheduleModalProps {
  readonly appointment: AppointmentRecord;
  readonly sessionToken: string | null;
  readonly settings: BusinessSettingsData;
  readonly onClose: () => void;
  readonly onRescheduled: (result: AdminRescheduleResult) => void;
  readonly onOpenWorkingDays?: () => void;
}

const PERIOD_OPTIONS: readonly {
  readonly id: ServicePeriod;
  readonly label: string;
  readonly icon: typeof Sun;
}[] = [
  { id: 'morning', label: 'Manhã', icon: Sun },
  { id: 'afternoon', label: 'Tarde', icon: Sunset },
  { id: 'night', label: 'Noite', icon: Moon },
];

export function AdminRescheduleModal({
  appointment,
  sessionToken,
  settings,
  onClose,
  onRescheduled,
  onOpenWorkingDays,
}: AdminRescheduleModalProps) {
  const { config: workingDaysConfig } = useWorkingDaysConfig();
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const todayIso = useMemo(() => getLocalIsoDate(), []);
  const [newDate, setNewDate] = useState<string>(() => {
    const base =
      appointment.scheduledDate >= todayIso ? appointment.scheduledDate : todayIso;
    return findNextOpenWorkingDate(workingDaysConfig, base);
  });
  const selectedDateEval = useMemo(
    () => evaluateWorkingDate(workingDaysConfig, newDate),
    [workingDaysConfig, newDate],
  );
  const [selectedPeriod, setSelectedPeriod] = useState<ServicePeriod>(
    appointment.period ?? 'morning',
  );
  const [slots, setSlots] = useState<AvailableTimeSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(true);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [slotsClosedReason, setSlotsClosedReason] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<AvailableTimeSlot | null>(null);
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useAutoDismiss(submitError, () => setSubmitError(null), 6000);
  useAutoDismiss(slotsError, () => setSlotsError(null), 6000);

  const [completed, setCompleted] = useState<AdminRescheduleResult | null>(null);
  const [activeChannel, setActiveChannel] =
    useState<PreRegistrationContactChannel>('whatsapp');
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    setSelectedSlot(null);
    setSlotsError(null);

    if (selectedDateEval.isClosed) {
      setSlots([]);
      setSlotsClosedReason(selectedDateEval.warningMessage ?? CLOSED_DAY_REASON);
      setLoadingSlots(false);
      return;
    }

    setLoadingSlots(true);
    setSlotsClosedReason(null);

    void fetchServiceAvailableSlots({
      date: newDate,
      serviceId: appointment.serviceId ?? 'custom-service',
      durationMinutes: appointment.durationMinutes,
      bufferMinutes: settings.slotIntervalMinutes === 0 ? 0 : 15,
      allowedPeriods: ['morning', 'afternoon', 'night'],
      excludeAppointmentId: appointment.id,
    })
      .then((res) => {
        if (!active) return;
        if (res.isClosedDay) {
          setSlots([]);
          setSlotsClosedReason(
            selectedDateEval.warningMessage ??
              res.closedReason ??
              CLOSED_DAY_REASON,
          );
          return;
        }
        setSlots(res.slots);
        // Ajusta automaticamente o turno se o turno atual não tiver horários livres mas outro tiver
        const hasInCurrent = res.slots.some((s) => s.period === selectedPeriod);
        if (!hasInCurrent && res.slots.length > 0) {
          setSelectedPeriod(res.slots[0].period);
        }
      })
      .catch((err) => {
        if (!active) return;
        setSlots([]);
        setSlotsError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os horários livres.',
        );
      })
      .finally(() => {
        if (active) setLoadingSlots(false);
      });

    return () => {
      active = false;
    };
  }, [
    newDate,
    selectedDateEval.isClosed,
    selectedDateEval.warningMessage,
    appointment.id,
    appointment.serviceId,
    appointment.durationMinutes,
  ]);

  const periodCounts = useMemo(() => {
    const counts: Record<ServicePeriod, number> = {
      morning: 0,
      afternoon: 0,
      night: 0,
    };
    for (const slot of slots) {
      counts[slot.period] += 1;
    }
    return counts;
  }, [slots]);

  const visibleSlots = useMemo(
    () => slots.filter((slot) => slot.period === selectedPeriod),
    [slots, selectedPeriod],
  );

  const waPrepared = useMemo(() => {
    if (!completed) return null;
    return whatsappService.buildAdminRescheduleWhatsapp({
      clientName: completed.clientName,
      clientPhone: completed.clientPhone,
      serviceName: completed.serviceName,
      oldDate: completed.oldDate,
      oldStartTime: completed.oldStartTime,
      newDate: completed.newDate,
      newPeriod: completed.newPeriod,
      newStartTime: completed.newStartTime,
      newEndTime: completed.newEndTime,
      price: completed.price,
      newBookingCode: completed.newBookingCode,
      lateToleranceMinutes:
        completed.lateToleranceMinutes || settings.lateToleranceMinutes,
      registrationLink: completed.registrationLink,
      reason: reason.trim() || null,
    });
  }, [completed, reason, settings.lateToleranceMinutes]);

  const igPrepared = useMemo(() => {
    if (!completed) return null;
    return whatsappService.buildAdminRescheduleInstagram({
      clientName: completed.clientName,
      serviceName: completed.serviceName,
      oldDate: completed.oldDate,
      oldStartTime: completed.oldStartTime,
      newDate: completed.newDate,
      newPeriod: completed.newPeriod,
      newStartTime: completed.newStartTime,
      newEndTime: completed.newEndTime,
      price: completed.price,
      newBookingCode: completed.newBookingCode,
      lateToleranceMinutes:
        completed.lateToleranceMinutes || settings.lateToleranceMinutes,
      registrationLink: completed.registrationLink,
      reason: reason.trim() || null,
    });
  }, [completed, reason, settings.lateToleranceMinutes]);

  const currentPrepared = activeChannel === 'instagram' ? igPrepared : waPrepared;

  const copyMessageToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2600);
    } catch {
      setCopied(false);
    }
  };

  useEffect(() => {
    if (completed && activeChannel === 'instagram' && igPrepared) {
      void copyMessageToClipboard(igPrepared.message);
    }
  }, [completed, activeChannel, igPrepared]);

  const handleConfirmReschedule = async () => {
    if (!selectedSlot) return;
    setSubmitting(true);
    setSubmitError(null);

    try {
      const result = await adminRescheduleAppointment(sessionToken, {
        appointment,
        newDate,
        newStartTime: selectedSlot.startTime,
        newPeriod: selectedSlot.period,
        reason: reason.trim() || undefined,
      });

      setCompleted(result);
      setActiveChannel(
        result.contactChannel === 'instagram' || !result.clientPhone
          ? 'instagram'
          : 'whatsapp',
      );
      if (!appointment.isPreRegistered && appointment.clientId) {
        void triggerGmailPushBotEvent({
          botFlow: 'booking_rescheduled',
          targetScope: 'client_user',
          targetUserId: appointment.clientId,
          pushCategory: 'reschedules',
          title: 'Seu horário foi reagendado pelo estúdio',
          body: `${result.serviceName}: novo horário em ${formatDateBR(result.newDate)} às ${result.newStartTime}–${result.newEndTime}.`,
          actionUrl: '/minhas-reservas',
          templatePayload: {
            clientName: result.clientName,
            serviceName: result.serviceName,
            oldDate: formatDateBR(result.oldDate),
            oldStartTime: result.oldStartTime,
            scheduledDate: formatDateBR(result.newDate),
            startTime: result.newStartTime,
            endTime: result.newEndTime,
            bookingCode: result.newBookingCode,
            reason: reason.trim() || null,
          },
          relatedEntityId: appointment.id,
          sessionToken,
        });
        toast.success(
          'Reagendamento salvo! Cliente notificada automaticamente via Gmail e Push.',
        );
      }
      onRescheduled(result);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o reagendamento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Reagendar atendimento"
      data-testid="admin-reschedule-modal"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'lg:p-6' : ''
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-4xl' : 'max-w-lg'
        }`}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-mq-gold">
              <CalendarClock size={13} aria-hidden="true" />
              <span>
                {completed
                  ? 'Reagendamento Concluído'
                  : 'Reagendar Atendimento na Agenda'}
              </span>
            </p>
            <h2 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
              {appointment.clientName ?? 'Cliente'} · {appointment.serviceName}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar modal de reagendamento"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {!completed ? (
          <>
            <div className="mq-scroll-isolated min-h-0 flex-1 px-4 py-4 sm:px-5">
              {submitError && (
                <div
                  role="alert"
                  className="mb-3.5 flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                {/* Coluna esquerda: Resumo atual, Nova Data e Turnos */}
                <div className="space-y-3.5 md:col-span-5">
                  <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-3 text-xs">
                    <p className="text-[11px] font-medium text-mq-muted">
                      Agendamento atual
                    </p>
                    <p className="mt-1 font-mono text-sm font-semibold text-mq-white tabular-nums">
                      {formatDateBR(appointment.scheduledDate)} · {appointment.startTime}–{appointment.endTime}
                    </p>
                    <p className="mt-0.5 text-[11px] text-mq-muted">
                      Duração: {appointment.durationMinutes} min
                    </p>
                    {appointment.isPreRegistered && (
                      <p className="mt-2 border-t border-mq-border/70 pt-2 text-[11px] leading-relaxed text-mq-gold">
                        Cliente pré-cadastrada: o link anterior será revogado e um
                        novo link individual será gerado ao confirmar.
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="reschedule-new-date"
                      className="flex items-center gap-1.5 text-xs font-medium text-mq-white"
                    >
                      <CalendarClock size={13} className="text-mq-gold" aria-hidden="true" />
                      <span>Nova Data</span>
                    </label>
                    <input
                      id="reschedule-new-date"
                      data-testid="reschedule-date-input"
                      type="date"
                      min={todayIso}
                      value={newDate}
                      onChange={(event) => setNewDate(event.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-mq-white">
                      Período de atendimento
                    </span>
                    <div className="mt-1.5 grid grid-cols-3 gap-1.5 md:grid-cols-1">
                      {PERIOD_OPTIONS.map((opt) => {
                        const Icon = opt.icon;
                        const active = selectedPeriod === opt.id;
                        const count = periodCounts[opt.id];
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSelectedPeriod(opt.id)}
                            className={`flex h-10 items-center justify-between gap-2 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                              active
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60'
                            }`}
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Icon size={13} aria-hidden="true" />
                              <span>{opt.label}</span>
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                                active
                                  ? 'bg-mq-black/15 text-mq-black'
                                  : 'bg-mq-charcoal text-mq-muted'
                              }`}
                            >
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Coluna direita: Grade espaçosa de horários livres + Motivo */}
                <div className="flex flex-col gap-3.5 md:col-span-7">
                  <div className="flex flex-1 flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-mq-white">
                        Horários livres em {formatDateBR(newDate)} ({SERVICE_PERIOD_LABELS[selectedPeriod]})
                      </span>
                      {selectedSlot && (
                        <span className="rounded-md border border-mq-gold/50 bg-mq-gold/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-mq-gold tabular-nums">
                          {selectedSlot.startTime}–{selectedSlot.endTime}
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex-1 rounded-lg border border-mq-border bg-mq-black p-3">
                      {loadingSlots ? (
                        <div className="flex h-36 items-center justify-center gap-2 text-xs text-mq-muted">
                          <Loader2 size={15} className="animate-spin text-mq-gold" />
                          <span>Buscando horários livres...</span>
                        </div>
                      ) : slotsClosedReason ? (
                        <div
                          data-testid="admin-closed-day-panel"
                          className="flex min-h-36 flex-col items-center justify-center gap-1.5 px-3 py-3 text-center"
                        >
                          <p className="text-xs font-bold uppercase tracking-wide text-red-200">
                            Dia fechado
                          </p>
                          <p className="text-xs leading-relaxed text-red-100/90">
                            {slotsClosedReason}
                          </p>
                          <p className="text-xs text-mq-muted">
                            Escolha outra data para reagendar.
                          </p>
                          {onOpenWorkingDays && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenWorkingDays();
                              }}
                              className="mt-1 inline-flex h-8 items-center rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                            >
                              Alterar em Dias de Atendimento
                            </button>
                          )}
                        </div>
                      ) : slotsError ? (
                        <p className="py-6 text-center text-xs text-red-300">
                          {slotsError}
                        </p>
                      ) : visibleSlots.length === 0 ? (
                        <p className="py-6 text-center text-xs text-mq-muted">
                          Nenhum horário disponível neste turno. Experimente outro
                          turno ou outra data.
                        </p>
                      ) : (
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                          {visibleSlots.map((slot) => {
                            const isSelected =
                              selectedSlot?.startTime === slot.startTime;
                            return (
                              <button
                                key={`${slot.period}-${slot.startTime}`}
                                type="button"
                                data-testid="reschedule-slot-btn"
                                onClick={() => setSelectedSlot(slot)}
                                className={`h-10 rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                                  isSelected
                                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                                    : 'border-mq-border bg-mq-charcoal text-mq-white hover:border-mq-gold/70 hover:text-mq-gold'
                                }`}
                              >
                                {slot.startTime}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Motivo opcional */}
                  <div>
                    <label
                      htmlFor="reschedule-reason"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Motivo ou observação (opcional)
                    </label>
                    <input
                      id="reschedule-reason"
                      type="text"
                      maxLength={200}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      placeholder="Ex.: Ajuste de agenda combinado com a cliente"
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="inline-flex h-10 items-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted hover:text-mq-white"
              >
                Voltar
              </button>
              <button
                type="button"
                data-testid="confirm-reschedule-btn"
                disabled={!selectedSlot || submitting}
                onClick={() => {
                  void handleConfirmReschedule();
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Reagendando...</span>
                  </>
                ) : (
                  <>
                    <CalendarClock size={14} aria-hidden="true" />
                    <span>Confirmar Reagendamento</span>
                  </>
                )}
              </button>
            </footer>
          </>
        ) : (
          /* Etapa B: Cliente cadastrada -> Gmail + Push automático | Pré-cadastrada -> WhatsApp/Instagram com link */
          <>
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 px-4 py-3.5 sm:px-5">
              <div
                data-testid="reschedule-success-banner"
                className="rounded-lg border border-emerald-400/45 bg-emerald-950/35 px-3.5 py-2.5 text-xs text-emerald-100"
              >
                <div className="flex items-start gap-2">
                  <CheckCircle2
                    size={15}
                    className="mt-0.5 shrink-0 text-emerald-300"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-mq-white">
                      Novo horário confirmado: {formatDateBR(completed.newDate)}{' '}
                      às {completed.newStartTime}–{completed.newEndTime}
                    </p>
                    <p className="font-mono text-[11px] text-emerald-200/90 tabular-nums">
                      Código #{completed.newBookingCode} ·{' '}
                      {formatPriceBRL(completed.price)}
                    </p>
                    {completed.registrationLink && (
                      <p className="text-[11px] text-mq-gold">
                        Novo link individual gerado com sucesso (link anterior
                        revogado automaticamente).
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {appointment.isPreRegistered ? (
                <>
                  {/* Seletor de Canal (exclusivo para Cliente em Pré-Cadastro) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-mq-muted">
                        Pré-cadastro · Escolha o canal para enviar o novo convite:
                      </span>
                      <span className="font-semibold text-mq-gold">
                        Canal original:{' '}
                        {completed.contactChannel === 'instagram'
                          ? 'Instagram'
                          : 'WhatsApp'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-black p-1">
                      <button
                        type="button"
                        data-testid="reschedule-channel-whatsapp"
                        onClick={() => setActiveChannel('whatsapp')}
                        className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors ${
                          activeChannel === 'whatsapp'
                            ? 'bg-emerald-500 text-mq-black'
                            : 'text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        <MessageCircle size={14} aria-hidden="true" />
                        <span>WhatsApp</span>
                      </button>
                      <button
                        type="button"
                        data-testid="reschedule-channel-instagram"
                        onClick={() => setActiveChannel('instagram')}
                        className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors ${
                          activeChannel === 'instagram'
                            ? 'bg-mq-gold text-mq-black'
                            : 'text-mq-muted hover:text-mq-white'
                        }`}
                      >
                        <Instagram size={14} aria-hidden="true" />
                        <span>Instagram Direct</span>
                      </button>
                    </div>
                  </div>

                  {activeChannel === 'instagram' && (
                    <p className="rounded-lg border border-mq-gold/35 bg-mq-gold/10 px-3 py-2 text-[11px] text-mq-white">
                      {copied
                        ? 'Mensagem copiada automaticamente! Abra o Direct do Instagram, selecione a cliente e cole na conversa.'
                        : 'Toque no botão abaixo para copiar a mensagem e abrir o Direct do Instagram.'}
                    </p>
                  )}

                  {currentPrepared && (
                    <div className="rounded-lg border border-mq-border bg-mq-black p-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-mq-gold">
                          Prévia da mensagem pronta
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void copyMessageToClipboard(currentPrepared.message);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-mq-muted hover:text-mq-gold"
                        >
                          {copied ? (
                            <>
                              <Check size={12} className="text-emerald-300" />
                              <span className="text-emerald-300">Copiado</span>
                            </>
                          ) : (
                            <>
                              <Copy size={12} />
                              <span>Copiar texto</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="mq-scroll-isolated max-h-36 whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-mq-white/90">
                        {currentPrepared.message}
                      </pre>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-start gap-2.5 rounded-xl border border-mq-gold/35 bg-mq-black p-3.5 text-xs leading-relaxed text-mq-white/90">
                  <div className="mt-0.5 flex shrink-0 items-center gap-1 text-mq-gold">
                    <Mail size={15} aria-hidden="true" />
                    <BellRing size={15} aria-hidden="true" />
                  </div>
                  <p>
                    Cliente cadastrada: o aviso de reagendamento foi disparado
                    automaticamente via <strong className="text-mq-gold">Gmail</strong>{' '}
                    e <strong className="text-mq-gold">Push PWA</strong> no
                    dispositivo dela.
                  </p>
                </div>
              )}
            </div>

            <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={onClose}
                className={`inline-flex h-10 items-center rounded-lg px-5 text-xs font-semibold ${
                  appointment.isPreRegistered
                    ? 'border border-mq-border text-mq-muted hover:text-mq-white'
                    : 'bg-mq-gold text-mq-black transition-opacity hover:opacity-90'
                }`}
              >
                Concluir
              </button>

              {appointment.isPreRegistered &&
                (activeChannel === 'whatsapp' ? (
                  waPrepared?.url ? (
                    <a
                      href={waPrepared.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="reschedule-send-whatsapp-link"
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-500 px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                    >
                      <MessageCircle size={14} aria-hidden="true" />
                      <span>Enviar no WhatsApp</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (waPrepared) void copyMessageToClipboard(waPrepared.message);
                      }}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black"
                    >
                      <Copy size={14} aria-hidden="true" />
                      <span>Copiar mensagem (sem telefone)</span>
                    </button>
                  )
                ) : (
                  <a
                    href={resolveInstagramDirectHref()}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="reschedule-send-instagram-link"
                    onClick={() => {
                      if (igPrepared) void copyMessageToClipboard(igPrepared.message);
                    }}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
                  >
                    <Instagram size={14} aria-hidden="true" />
                    <span>Abrir Direct do Instagram</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ))}
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

interface AdminCancelModalProps {
  readonly appointment: AppointmentRecord;
  readonly sessionToken: string | null;
  readonly onClose: () => void;
  readonly onCancelled: (result: AdminCancelResult) => void;
}

export function AdminCancelModal({
  appointment,
  sessionToken,
  onClose,
  onCancelled,
}: AdminCancelModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [cancelType, setCancelType] = useState<'cancelled_by_admin' | 'no_show'>(
    'cancelled_by_admin',
  );
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<AdminCancelResult | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<boolean>(false);

  useAutoDismiss(error, () => setError(null), 6000);

  const portalUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  const waNotice = useMemo(() => {
    if (!completed) return null;
    return whatsappService.buildAdminCancelWhatsapp({
      clientName: completed.clientName,
      clientPhone: completed.clientPhone,
      serviceName: completed.serviceName,
      scheduledDate: completed.appointmentDate,
      startTime: completed.startTime,
      bookingCode: completed.bookingCode,
      cancelType: completed.status,
      reason: reason.trim() || null,
      portalUrl,
    });
  }, [completed, reason, portalUrl]);

  const igNotice = useMemo(() => {
    if (!completed) return null;
    return whatsappService.buildAdminCancelInstagram({
      clientName: completed.clientName,
      serviceName: completed.serviceName,
      scheduledDate: completed.appointmentDate,
      startTime: completed.startTime,
      bookingCode: completed.bookingCode,
      cancelType: completed.status,
      reason: reason.trim() || null,
      portalUrl,
    });
  }, [completed, reason, portalUrl]);

  const handleConfirmCancel = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const result = await adminCancelAppointment(sessionToken, {
        appointment,
        cancelType,
        reason: reason.trim() || undefined,
      });
      setCompleted(result);
      if (!appointment.isPreRegistered && appointment.clientId) {
        void triggerGmailPushBotEvent({
          botFlow: 'booking_cancelled',
          targetScope: 'client_user',
          targetUserId: appointment.clientId,
          pushCategory: 'cancellations',
          title:
            result.status === 'no_show'
              ? 'Registro de ausência no atendimento'
              : 'Agendamento cancelado pelo estúdio',
          body: `${result.serviceName} (${formatDateBR(result.appointmentDate)} às ${result.startTime}) foi encerrado.`,
          actionUrl: '/minhas-reservas',
          templatePayload: {
            clientName: result.clientName,
            serviceName: result.serviceName,
            scheduledDate: formatDateBR(result.appointmentDate),
            startTime: result.startTime,
            bookingCode: result.bookingCode,
            reason: reason.trim() || null,
          },
          relatedEntityId: appointment.id,
          sessionToken,
        });
      }
      onCancelled(result);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível cancelar o agendamento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Cancelar agendamento"
      data-testid="admin-cancel-modal"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 ${
        isDesktop ? 'lg:p-6' : ''
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-xl border border-red-400/45 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-2xl' : 'max-w-md'
        }`}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-300">
              <Ban size={13} aria-hidden="true" />
              <span>
                {completed ? 'Cancelamento Registrado' : 'Cancelar Agendamento'}
              </span>
            </p>
            <h2 className="truncate font-display text-base font-semibold text-mq-white">
              {appointment.clientName ?? 'Cliente'} · {appointment.serviceName}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar modal de cancelamento"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        {!completed ? (
          <>
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 px-4 py-4 sm:px-5">
              <div className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5 text-xs">
                <span className="text-mq-muted">Reserva: </span>
                <span className="font-mono font-semibold text-mq-white tabular-nums">
                  {formatDateBR(appointment.scheduledDate)} às{' '}
                  {appointment.startTime}–{appointment.endTime}
                </span>
                {appointment.bookingCode && (
                  <span className="ml-1.5 font-mono text-[11px] text-mq-gold">
                    #{appointment.bookingCode}
                  </span>
                )}
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
                >
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-2">
                <p className="text-xs font-medium text-mq-white">
                  Selecione o motivo do encerramento:
                </p>

                <div className={isDesktop ? 'grid grid-cols-2 gap-3' : 'space-y-2'}>
                <button
                  type="button"
                  data-testid="cancel-option-admin"
                  onClick={() => setCancelType('cancelled_by_admin')}
                  className={`flex w-full items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
                    cancelType === 'cancelled_by_admin'
                      ? 'border-mq-gold bg-mq-gold/10'
                      : 'border-mq-border bg-mq-black hover:border-mq-gold/50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      cancelType === 'cancelled_by_admin'
                        ? 'border-mq-gold bg-mq-gold text-mq-black'
                        : 'border-mq-muted'
                    }`}
                  >
                    {cancelType === 'cancelled_by_admin' && <Check size={10} />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-mq-white">
                      Cliente avisou que não virá (sem nova data)
                    </p>
                    <p className="mt-0.5 text-[11px] text-mq-muted">
                      Cancela o agendamento e libera o horário imediatamente na
                      agenda se ainda for futuro.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="cancel-option-noshow"
                  onClick={() => setCancelType('no_show')}
                  className={`flex w-full items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${
                    cancelType === 'no_show'
                      ? 'border-red-400 bg-red-950/35'
                      : 'border-mq-border bg-mq-black hover:border-red-400/50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      cancelType === 'no_show'
                        ? 'border-red-400 bg-red-400 text-mq-black'
                        : 'border-mq-muted'
                    }`}
                  >
                    {cancelType === 'no_show' && <Check size={10} />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-mq-white">
                      Cliente não compareceu (Falta)
                    </p>
                    <p className="mt-0.5 text-[11px] text-mq-muted">
                      Registra ausência no histórico da cliente e libera o horário
                      caso ainda esteja disponível.
                    </p>
                  </div>
                </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="cancel-reason-input"
                  className="block text-xs font-medium text-mq-white"
                >
                  Observação interna ou motivo (opcional)
                </label>
                <input
                  id="cancel-reason-input"
                  type="text"
                  maxLength={240}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Ex.: Desmarcou pelo WhatsApp"
                  className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>
            </div>

            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="inline-flex h-10 items-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted hover:text-mq-white"
              >
                Voltar
              </button>
              <button
                type="button"
                data-testid="confirm-cancel-appointment-btn"
                disabled={submitting}
                onClick={() => {
                  void handleConfirmCancel();
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-red-500 px-4 text-xs font-semibold text-mq-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Cancelando...</span>
                  </>
                ) : (
                  <>
                    <Ban size={14} aria-hidden="true" />
                    <span>Confirmar Cancelamento</span>
                  </>
                )}
              </button>
            </footer>
          </>
        ) : (
          <>
            <div className="space-y-3.5 px-4 py-4 sm:px-5">
              <div
                data-testid="cancel-result-banner"
                className={`rounded-lg border px-3.5 py-3 text-xs ${
                  completed.slotReleased
                    ? 'border-emerald-400/50 bg-emerald-950/35 text-emerald-100'
                    : 'border-mq-gold/40 bg-mq-black text-mq-white'
                }`}
              >
                <div className="flex items-start gap-2">
                  <CheckCircle2
                    size={16}
                    className={`mt-0.5 shrink-0 ${
                      completed.slotReleased ? 'text-emerald-300' : 'text-mq-gold'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    <p className="font-semibold text-mq-white">
                      {completed.slotReleased
                        ? 'Agendamento cancelado — vaga liberada imediatamente na agenda!'
                        : 'Agendamento encerrado no histórico.'}
                    </p>
                    <p className="text-[11px] text-mq-muted">
                      {completed.serviceName} ·{' '}
                      {formatDateBR(completed.appointmentDate)} às{' '}
                      {completed.startTime}
                    </p>
                  </div>
                </div>
              </div>

              {appointment.isPreRegistered ? (
                <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black p-3">
                  <p className="text-[11px] font-semibold text-mq-gold">
                    Pré-cadastro · Avisar cliente (opcional):
                  </p>
                  {copiedNotice && (
                    <p className="text-[11px] text-emerald-300">
                      Mensagem copiada! Basta colar no Direct da cliente.
                    </p>
                  )}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {waNotice?.url ? (
                      <a
                        href={waNotice.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="cancel-notify-whatsapp-link"
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-950/35 px-3 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500 hover:text-mq-black"
                      >
                        <MessageCircle size={13} aria-hidden="true" />
                        <span>Avisar no WhatsApp</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-charcoal px-3 text-xs text-mq-muted opacity-60"
                      >
                        <MessageCircle size={13} aria-hidden="true" />
                        <span>Sem WhatsApp</span>
                      </button>
                    )}

                    <a
                      href={resolveInstagramDirectHref()}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="cancel-notify-instagram-link"
                      onClick={() => {
                        if (igNotice) {
                          void navigator.clipboard
                            .writeText(igNotice.message)
                            .then(() => {
                              setCopiedNotice(true);
                              window.setTimeout(() => setCopiedNotice(false), 2600);
                            })
                            .catch(() => undefined);
                        }
                      }}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-gold/10 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                    >
                      <Instagram size={13} aria-hidden="true" />
                      <span>Avisar no Instagram</span>
                    </a>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2.5 rounded-lg border border-mq-gold/35 bg-mq-black p-3 text-xs leading-relaxed text-mq-white/90">
                  <div className="mt-0.5 flex shrink-0 items-center gap-1 text-mq-gold">
                    <Mail size={14} aria-hidden="true" />
                    <BellRing size={14} aria-hidden="true" />
                  </div>
                  <p>
                    Cliente cadastrada: o aviso de cancelamento foi disparado
                    automaticamente via <strong className="text-mq-gold">Gmail</strong>{' '}
                    e <strong className="text-mq-gold">Push PWA</strong>.
                  </p>
                </div>
              )}
            </div>

            <footer className="flex shrink-0 items-center justify-end border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-10 items-center rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90"
              >
                Concluir
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
