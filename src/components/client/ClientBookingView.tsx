import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BellRing,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  Mail,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Sunset,
  X,
} from 'lucide-react';
import {
  fetchPublicCatalog,
  peekCachedPublicCatalog,
} from '../../services/catalogService';
import {
  createClientAppointment,
  fetchServiceAvailableSlots,
  SchedulingApiError,
} from '../../services/appointmentsService';
import { fetchDayScheduleSlotsDetailed } from '../../services/schedulingEngineService';
import {
  isStudioDateInPast,
  isStudioSlotTimeInPast,
  type DetailedScheduleSlot,
} from '../../utils/studioChannelsAndSchedule';
import {
  formatDuration,
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type CatalogServiceItem,
  type PendingBookingIntent,
  type ServicePeriod,
} from '../../utils/catalog';
import {
  buildMergedShiftSpans,
  buildUpcomingDates,
  DEFAULT_BUSINESS_SETTINGS,
  formatDateBR,
  getLocalIsoDate,
  timeToMinutes,
  type AppointmentRecord,
  type AvailableTimeSlot,
  type BusinessSettingsData,
} from '../../utils/scheduling';
import {
  joinClientWaitlist,
  triggerBotWorkerSilently,
  WAITLIST_PERIOD_LABELS,
} from '../../services/studioRetentionService';
import type {
  BookingDeepLinkParams,
  WaitlistPeriod,
} from '../../utils/retentionAndClosing';
import { toast } from '../../utils/toastBus';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import { isTimeOutsideWorkingWindow } from '../../utils/workingDays';
import {
  evaluateWorkingDate,
  findNextOpenWorkingDate,
} from '../../utils/workingDaysRules';
import { AgendaSkeleton } from '../ui/ScreenSkeleton';

interface ClientBookingViewProps {
  readonly clientName?: string;
  readonly selectedBookingIntent: PendingBookingIntent | null;
  readonly bookingDeepLink?: BookingDeepLinkParams | null;
  readonly onConsumeBookingDeepLink?: () => void;
  readonly onClearBookingIntent: () => void;
  readonly onBookingConfirmed: () => void;
  readonly onOpenServices: () => void;
  readonly onOpenReservations: () => void;
}

type BookingStep = 1 | 2 | 3;

const PERIOD_OPTIONS: readonly {
  readonly id: ServicePeriod;
  readonly label: string;
}[] = [
  { id: 'morning', label: 'Manhã' },
  { id: 'afternoon', label: 'Tarde' },
  { id: 'night', label: 'Noite' },
];

export function ClientBookingView({
  clientName = 'Cliente',
  selectedBookingIntent,
  bookingDeepLink = null,
  onConsumeBookingDeepLink,
  onClearBookingIntent,
  onBookingConfirmed,
  onOpenServices,
  onOpenReservations,
}: ClientBookingViewProps) {
  const initialCached = useMemo(() => peekCachedPublicCatalog(), []);
  const initialPublished = useMemo(
    () => (initialCached?.services ?? []).filter((svc) => svc.isPublished),
    [initialCached],
  );

  const [services, setServices] = useState<CatalogServiceItem[]>(
    () => initialPublished,
  );
  const [catalogLoading, setCatalogLoading] = useState<boolean>(
    () => initialPublished.length === 0,
  );
  const [selectedServiceId, setSelectedServiceId] = useState<string>(
    () =>
      bookingDeepLink?.serviceId ??
      selectedBookingIntent?.serviceId ??
      initialPublished[0]?.id ??
      '',
  );
  const [bookingOriginBanner, setBookingOriginBanner] = useState<
    'manutencao' | 'lista_espera' | null
  >(() => bookingDeepLink?.origin ?? null);
  const [step, setStep] = useState<BookingStep>(() =>
    bookingDeepLink?.serviceId && bookingDeepLink?.date ? 2 : 1,
  );
  const [dateWeekIndex, setDateWeekIndex] = useState<0 | 1>(0);

  const { config: workingDaysConfig, publicHoursSummary } = useWorkingDaysConfig();
  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);
  const [hasManuallyPickedDate, setHasManuallyPickedDate] = useState<boolean>(
    () => Boolean(bookingDeepLink?.date),
  );
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    if (bookingDeepLink?.date) return bookingDeepLink.date;
    const base = upcomingDates[0]?.iso ?? getLocalIsoDate();
    return findNextOpenWorkingDate(workingDaysConfig, base);
  });
  const selectedDateEval = useMemo(
    () => evaluateWorkingDate(workingDaysConfig, selectedDate),
    [workingDaysConfig, selectedDate],
  );
  const nextOpenDateSuggestion = useMemo(
    () => findNextOpenWorkingDate(workingDaysConfig, getLocalIsoDate()),
    [workingDaysConfig],
  );
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [slots, setSlots] = useState<AvailableTimeSlot[]>([]);
  const [detailedSlots, setDetailedSlots] = useState<DetailedScheduleSlot[]>([]);
  const [isFullDayBlocked, setIsFullDayBlocked] = useState<boolean>(false);
  const [fullDayBlockReason, setFullDayBlockReason] = useState<string | null>(null);
  const [isClosedDay, setIsClosedDay] = useState<boolean>(false);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [inspectedBlockedSlot, setInspectedBlockedSlot] =
    useState<DetailedScheduleSlot | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState<boolean>(false);
  const [activePeriod, setActivePeriod] = useState<ServicePeriod>('morning');
  const [selectedSlot, setSelectedSlot] = useState<AvailableTimeSlot | null>(null);
  const [notes, setNotes] = useState<string>('');
  const [acceptedRules, setAcceptedRules] = useState<boolean>(false);

  const [waitlistPeriod, setWaitlistPeriod] = useState<WaitlistPeriod>('any');
  const [joiningWaitlist, setJoiningWaitlist] = useState<boolean>(false);
  const [joinedWaitlistDate, setJoinedWaitlistDate] = useState<string | null>(
    null,
  );

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useAutoDismiss(errorMessage, () => setErrorMessage(null), 6000);
  const [confirmedAppointment, setConfirmedAppointment] =
    useState<AppointmentRecord | null>(null);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      if (initialPublished.length === 0) setCatalogLoading(true);
      try {
        const res = await fetchPublicCatalog();
        if (!active) return;
        const published = res.services.filter((svc) => svc.isPublished);
        setServices(published);
        if (bookingDeepLink?.serviceId) {
          const matched = published.find(
            (s) => s.id === bookingDeepLink.serviceId,
          );
          if (matched) {
            setSelectedServiceId(matched.id);
          }
          if (bookingDeepLink.date) {
            setSelectedDate(bookingDeepLink.date);
            setStep(2);
          }
          if (bookingDeepLink.origin) {
            setBookingOriginBanner(bookingDeepLink.origin);
          }
          onConsumeBookingDeepLink?.();
        } else if (selectedBookingIntent?.serviceId) {
          setSelectedServiceId(selectedBookingIntent.serviceId);
        } else if (published.length > 0) {
          setSelectedServiceId((prev) => prev || published[0].id);
        }
      } catch {
        if (active) {
          setErrorMessage('Não foi possível carregar os serviços disponíveis.');
        }
      } finally {
        if (active) setCatalogLoading(false);
      }
    };

    void loadCatalog();
    return () => {
      active = false;
    };
  }, [
    selectedBookingIntent?.serviceId,
    bookingDeepLink,
    onConsumeBookingDeepLink,
    initialPublished.length,
  ]);

  const activeService = useMemo(
    () => services.find((svc) => svc.id === selectedServiceId) ?? null,
    [services, selectedServiceId],
  );

  // Se a configuracao oficial atualizar em tempo real e a data inicial automatica for fechada,
  // avanca automaticamente para a proxima data aberta disponivel.
  useEffect(() => {
    if (hasManuallyPickedDate) return;
    if (!selectedDateEval.isClosed) return;
    const nextOpen = findNextOpenWorkingDate(workingDaysConfig, getLocalIsoDate());
    if (nextOpen && nextOpen !== selectedDate) {
      setSelectedDate(nextOpen);
      const idx = upcomingDates.findIndex((d) => d.iso === nextOpen);
      if (idx >= 7) {
        setDateWeekIndex(1);
      } else if (idx >= 0) {
        setDateWeekIndex(0);
      }
    }
  }, [
    hasManuallyPickedDate,
    selectedDateEval.isClosed,
    workingDaysConfig,
    selectedDate,
    upcomingDates,
  ]);

  const loadSlots = useCallback(async () => {
    if (!activeService) return;
    setSelectedSlot(null);
    setInspectedBlockedSlot(null);

    if (selectedDateEval.isClosed) {
      setAvailabilityLoading(false);
      setSlots([]);
      setDetailedSlots([]);
      setIsFullDayBlocked(false);
      setFullDayBlockReason(null);
      setIsClosedDay(true);
      setClosedReason(selectedDateEval.warningMessage);
      return;
    }

    setAvailabilityLoading(true);
    try {
      const [res, detailed] = await Promise.all([
        fetchServiceAvailableSlots({
          date: selectedDate,
          serviceId: activeService.id,
          durationMinutes: activeService.durationMinutes,
          bufferMinutes: activeService.bufferMinutes,
          allowedPeriods: activeService.allowedPeriods,
        }),
        fetchDayScheduleSlotsDetailed(selectedDate, activeService.id),
      ]);
      setSettings(res.settings);
      const workingDay = selectedDateEval.day;
      const filteredAvailable = isStudioDateInPast(selectedDate)
        ? []
        : res.slots.filter(
            (slot) =>
              !isStudioSlotTimeInPast(selectedDate, slot.startTime) &&
              !isTimeOutsideWorkingWindow(
                workingDay,
                slot.startTime,
                slot.endTime,
              ),
          );
      setSlots(filteredAvailable);
      setDetailedSlots([...(detailed?.slots ?? [])]);
      setIsFullDayBlocked(Boolean(detailed?.isFullDayBlocked));
      setFullDayBlockReason(detailed?.fullDayBlockReason ?? null);
      const serverClosed =
        Boolean(detailed?.isClosedDay) || res.isClosedDay === true;
      setIsClosedDay(serverClosed);
      setClosedReason(
        serverClosed
          ? selectedDateEval.warningMessage ??
              detailed?.closedReason ??
              res.closedReason ??
              null
          : null,
      );

      // Seleciona automaticamente o primeiro turno com horários disponíveis ou bloqueios visíveis
      const firstPeriodWithSlots = PERIOD_OPTIONS.find((p) =>
        filteredAvailable.some((slot) => slot.period === p.id),
      );
      const firstPeriodWithAny =
        firstPeriodWithSlots ??
        PERIOD_OPTIONS.find((p) =>
          (detailed?.slots ?? []).some((slot) => slot.period === p.id),
        );
      if (firstPeriodWithAny) {
        setActivePeriod((current) =>
          filteredAvailable.some((slot) => slot.period === current) ||
          (detailed?.slots ?? []).some((slot) => slot.period === current)
            ? current
            : firstPeriodWithAny.id,
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível consultar os horários livres desta data.',
      );
      setSlots([]);
      setDetailedSlots([]);
      setIsFullDayBlocked(false);
      setFullDayBlockReason(null);
      setIsClosedDay(false);
      setClosedReason(null);
    } finally {
      setAvailabilityLoading(false);
    }
  }, [activeService, selectedDate, selectedDateEval]);

  useEffect(() => {
    if (step === 2 && activeService) {
      void loadSlots();
    }
  }, [step, activeService, loadSlots]);

  const slotsByPeriod = useMemo(() => {
    const grouped: Record<ServicePeriod, AvailableTimeSlot[]> = {
      morning: [],
      afternoon: [],
      night: [],
    };
    for (const slot of slots) {
      grouped[slot.period].push(slot);
    }
    return grouped;
  }, [slots]);

  const combinedSlotsByPeriod = useMemo(() => {
    const grouped: Record<ServicePeriod, DetailedScheduleSlot[]> = {
      morning: [],
      afternoon: [],
      night: [],
    };
    const seenByPeriod: Record<ServicePeriod, Set<string>> = {
      morning: new Set<string>(),
      afternoon: new Set<string>(),
      night: new Set<string>(),
    };

    for (const slot of slots) {
      seenByPeriod[slot.period].add(slot.startTime);
      grouped[slot.period].push({
        startTime: slot.startTime,
        endTime: slot.endTime,
        period: slot.period,
        status: 'available',
        blockReason: null,
        blockType: null,
      });
    }

    for (const dSlot of detailedSlots) {
      if (dSlot.status === 'available') continue;
      if (seenByPeriod[dSlot.period].has(dSlot.startTime)) continue;
      seenByPeriod[dSlot.period].add(dSlot.startTime);
      grouped[dSlot.period].push(dSlot);
    }

    for (const period of ['morning', 'afternoon', 'night'] as const) {
      grouped[period].sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return grouped;
  }, [slots, detailedSlots]);

  const visibleCombinedSlots = combinedSlotsByPeriod[activePeriod];
  const hasAnyBlockedSlotsInDay = useMemo(
    () => detailedSlots.some((s) => s.status === 'blocked'),
    [detailedSlots],
  );

  const visibleWeekDates = useMemo(
    () => upcomingDates.slice(dateWeekIndex * 7, dateWeekIndex * 7 + 7),
    [upcomingDates, dateWeekIndex],
  );

  const emptyPeriodHint = useMemo(() => {
    if (!activeService) {
      return 'Experimente outro turno acima ou selecione outra data no calendário.';
    }
    const shiftBounds =
      activePeriod === 'morning'
        ? { start: settings.morningStart, end: settings.morningEnd }
        : activePeriod === 'afternoon'
          ? { start: settings.afternoonStart, end: settings.afternoonEnd }
          : { start: settings.nightStart, end: settings.nightEnd };

    if (!shiftBounds.start || !shiftBounds.end) {
      return 'Este turno está fechado nas configurações de atendimento do estúdio. Escolha outro turno acima.';
    }

    const mergedSpans = buildMergedShiftSpans(settings, activeService.allowedPeriods);
    const matchingSpan = mergedSpans.find((span) =>
      span.segments.some((seg) => seg.period === activePeriod),
    );
    const windowMinutes = matchingSpan
      ? matchingSpan.endMin - matchingSpan.startMin
      : (() => {
          const startMin = timeToMinutes(shiftBounds.start);
          const endMin = timeToMinutes(shiftBounds.end);
          return startMin >= 0 && endMin > startMin ? endMin - startMin : 0;
        })();

    if (windowMinutes > 0 && activeService.durationMinutes > windowMinutes) {
      return `Este serviço dura ${formatDuration(activeService.durationMinutes)} e ultrapassa a janela configurada deste turno (${shiftBounds.start} às ${shiftBounds.end}).`;
    }

    return 'Experimente outro turno acima ou selecione outra data no calendário.';
  }, [activePeriod, activeService, settings]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeService || !selectedSlot || !acceptedRules) return;
    if (selectedDateEval.isClosed || isClosedDay) {
      setErrorMessage(
        selectedDateEval.warningMessage ??
          'Estúdio fechado neste dia da semana.',
      );
      setStep(2);
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const created = await createClientAppointment({
        serviceId: activeService.id,
        serviceName: activeService.name,
        price: activeService.price,
        durationMinutes: activeService.durationMinutes,
        scheduledDate: selectedDate,
        startTime: selectedSlot.startTime,
        notes: notes.trim(),
      });

      void triggerBotWorkerSilently();

      setConfirmedAppointment(created);
      setNotes('');
      setAcceptedRules(false);
      onClearBookingIntent();
      onBookingConfirmed();
      toast.success(
        'Agendamento confirmado! Comprovante enviado via Gmail e Push.',
      );
    } catch (err) {
      const isConflict =
        err instanceof SchedulingApiError &&
        (err.code === 'slot_taken' || err.code === 'blocked');

      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir seu agendamento.',
      );

      if (isConflict) {
        setStep(2);
        void loadSlots();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const resetWizard = () => {
    setConfirmedAppointment(null);
    setSelectedSlot(null);
    setAcceptedRules(false);
    setErrorMessage(null);
    setStep(1);
  };

  const handleJoinWaitlist = async () => {
    if (!activeService || joiningWaitlist) return;
    setJoiningWaitlist(true);
    setErrorMessage(null);
    try {
      await joinClientWaitlist({
        serviceId: activeService.id,
        serviceName: activeService.name,
        desiredDate: selectedDate,
        desiredPeriod: waitlistPeriod,
      });
      setJoinedWaitlistDate(selectedDate);
      toast.success(
        `Você entrou na Lista de Espera para ${formatDateBR(selectedDate)}! Avisaremos por Gmail e Push assim que abrir uma vaga.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível entrar na lista de espera agora.';
      toast.error(msg);
      setErrorMessage(msg);
    } finally {
      setJoiningWaitlist(false);
    }
  };

  const renderPeriodIcon = (period: ServicePeriod) => {
    if (period === 'morning') return <Sun size={14} aria-hidden="true" />;
    if (period === 'afternoon') return <Sunset size={14} aria-hidden="true" />;
    return <Moon size={14} aria-hidden="true" />;
  };

  // Tela de Conclusão — Confirmação automática via Gmail + Web Push PWA
  if (confirmedAppointment) {
    return (
      <div
        data-testid="client-booking-confirmed"
        className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden p-4 lg:p-6"
      >
        <div className="flex w-full max-w-lg flex-col gap-4 rounded-2xl border border-mq-gold/55 bg-mq-charcoal p-5 shadow-2xl">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-400/45 bg-emerald-950/35 text-emerald-300">
              <CheckCircle2 size={22} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-mq-gold">
                Reserva Confirmada
              </p>
              <h2 className="mt-0.5 font-display text-lg font-semibold text-mq-white sm:text-xl">
                {confirmedAppointment.serviceName}
              </h2>
              {confirmedAppointment.bookingCode && (
                <p className="mt-0.5 font-mono text-xs text-mq-gold tabular-nums">
                  Código: {confirmedAppointment.bookingCode}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-mq-border bg-mq-black p-3.5 text-xs">
            <div>
              <span className="text-[10px] text-mq-muted">Data</span>
              <p className="mt-0.5 font-mono font-semibold text-mq-white tabular-nums">
                {formatDateBR(confirmedAppointment.scheduledDate)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-mq-muted">Horário</span>
              <p className="mt-0.5 font-mono font-semibold text-mq-gold tabular-nums">
                {confirmedAppointment.startTime}–{confirmedAppointment.endTime}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-mq-muted">Valor</span>
              <p className="mt-0.5 font-mono font-bold text-mq-gold tabular-nums">
                {formatPriceBRL(confirmedAppointment.price)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-mq-muted">Duração</span>
              <p className="mt-0.5 font-mono text-mq-white tabular-nums">
                {formatDuration(confirmedAppointment.durationMinutes)}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-mq-gold/35 bg-mq-black/70 px-3.5 py-2.5 text-xs leading-relaxed text-mq-white/90">
            <div className="mt-0.5 flex shrink-0 items-center gap-1 text-mq-gold">
              <Mail size={14} aria-hidden="true" />
              <BellRing size={14} aria-hidden="true" />
            </div>
            <p>
              Confirmação disparada automaticamente via{' '}
              <strong className="text-mq-gold">Gmail</strong> e{' '}
              <strong className="text-mq-gold">Push Inteligente</strong> para você e para o estúdio.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={onOpenReservations}
              data-testid="booking-confirmed-open-reservations"
              className="flex h-10 items-center justify-center rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
            >
              Ver minhas reservas
            </button>
            <button
              type="button"
              onClick={resetWizard}
              className="flex h-10 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
            >
              Novo agendamento
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (catalogLoading && services.length === 0) {
    return <AgendaSkeleton />;
  }

  return (
    <div
      data-testid="client-booking-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4 lg:p-6"
    >
      {/* Cabeçalho compacto com barra de 3 passos (fixo no topo, sem scroll global) */}
      <div className="mb-3 flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-semibold text-mq-white sm:text-xl">
              Agendar Atendimento
            </h1>
            <p className="truncate text-[11px] text-mq-muted">
              {step === 1 && 'Passo 1 de 3 · Confirme o serviço desejado'}
              {step === 2 && 'Passo 2 de 3 · Escolha a data, o turno e o horário livre'}
              {step === 3 && 'Passo 3 de 3 · Revise o resumo e confirme sua reserva'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenServices}
            className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
          >
            Ver vitrine
          </button>
        </div>

        {/* Indicador linear dos 3 passos */}
        <ol
          aria-label="Etapas do agendamento"
          className="grid grid-cols-3 gap-2"
        >
          {[
            { num: 1 as BookingStep, label: '1. Serviço' },
            { num: 2 as BookingStep, label: '2. Horário' },
            { num: 3 as BookingStep, label: '3. Confirmar' },
          ].map((item) => {
            const isCurrent = step === item.num;
            const isDone = step > item.num;
            const canJump =
              item.num === 1 ||
              (item.num === 2 && Boolean(activeService)) ||
              (item.num === 3 && Boolean(activeService && selectedSlot));
            return (
              <li key={item.num}>
                <button
                  type="button"
                  disabled={!canJump}
                  onClick={() => {
                    setErrorMessage(null);
                    setStep(item.num);
                  }}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                    isCurrent
                      ? 'border-mq-gold bg-mq-gold text-mq-black'
                      : isDone
                        ? 'border-mq-gold/45 bg-mq-black text-mq-gold'
                        : 'border-mq-border bg-mq-black text-mq-muted disabled:opacity-50'
                  }`}
                >
                  {isDone && <Check size={13} aria-hidden="true" />}
                  <span className="truncate">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {bookingOriginBanner === 'manutencao' && (
        <div
          data-testid="booking-maintenance-banner"
          className="mb-3 flex shrink-0 items-center justify-between gap-2 rounded-lg border border-mq-gold/50 bg-mq-gold/10 px-3.5 py-2 text-xs text-mq-white"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
            <span className="truncate">
              Lembrete de manutenção: seu procedimento foi pré-selecionado para retorno rápido.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setBookingOriginBanner(null)}
            className="shrink-0 text-[11px] font-semibold text-mq-gold hover:underline"
          >
            Fechar
          </button>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mb-3 flex shrink-0 items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200"
        >
          <AlertCircle
            size={15}
            className="mt-0.5 shrink-0 text-red-300"
            aria-hidden="true"
          />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* PASSO 1: Confirmação / Seleção do Serviço */}
      {step === 1 && (
        <div
          data-testid="booking-step-1"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4"
        >
          {catalogLoading ? (
            <p className="py-10 text-center text-xs text-mq-muted">
              Carregando catálogo de serviços...
            </p>
          ) : services.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <p className="text-sm font-medium text-mq-white">
                Nenhum serviço publicado no momento.
              </p>
              <button
                type="button"
                onClick={onOpenServices}
                className="mt-3 inline-flex min-h-[42px] items-center rounded-lg border border-mq-gold/60 px-4 text-xs font-semibold text-mq-gold"
              >
                Voltar à vitrine
              </button>
            </div>
          ) : (
            <>
              {activeService && (
                <div className="mb-2.5 shrink-0 rounded-xl border border-mq-gold/55 bg-mq-black p-2.5 sm:mb-3 sm:p-4">
                  <div className="flex items-start justify-between gap-2.5 sm:gap-3">
                    <div className="min-w-0">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-mq-gold uppercase sm:text-[11px]">
                        <Sparkles size={11} aria-hidden="true" />
                        Serviço selecionado
                      </span>
                      <h2 className="mt-0.5 truncate font-display text-base font-semibold text-mq-white sm:mt-1 sm:text-xl">
                        {activeService.name}
                      </h2>
                      {activeService.description && (
                        <p className="mt-1 hidden line-clamp-2 text-xs leading-relaxed text-mq-muted sm:block">
                          {activeService.description}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-sm font-bold text-mq-gold tabular-nums sm:text-lg">
                        {formatPriceBRL(activeService.price)}
                      </p>
                      <p className="mt-0.5 inline-flex items-center gap-1 font-mono text-[10px] text-mq-muted tabular-nums sm:text-[11px]">
                        <Clock size={11} aria-hidden="true" />
                        {formatDuration(activeService.durationMinutes)}
                      </p>
                    </div>
                  </div>
                  <p className="mt-1.5 text-[10px] text-mq-muted sm:mt-2.5 sm:text-[11px]">
                    Turnos permitidos:{' '}
                    <span className="font-medium text-mq-white">
                      {activeService.allowedPeriods
                        .map((p) => SERVICE_PERIOD_LABELS[p])
                        .join(' · ')}
                    </span>
                  </p>
                </div>
              )}

              <p className="mb-1.5 shrink-0 text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                Ou troque de procedimento
              </p>

              <div className="mq-scroll-isolated min-h-0 flex-1 pr-0.5">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {services.map((svc) => {
                    const isSelected = svc.id === selectedServiceId;
                    return (
                      <button
                        key={svc.id}
                        type="button"
                        onClick={() => {
                          setSelectedServiceId(svc.id);
                          setSelectedSlot(null);
                          setErrorMessage(null);
                        }}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'border-mq-gold bg-mq-black text-mq-white'
                            : 'border-mq-border bg-mq-black/50 text-mq-muted hover:border-mq-gold/45 hover:text-mq-white'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-mq-white">
                            {svc.name}
                          </p>
                          <p className="font-mono text-[10px] text-mq-muted tabular-nums">
                            {formatDuration(svc.durationMinutes)}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                          {formatPriceBRL(svc.price)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-2.5 flex shrink-0 justify-end border-t border-mq-border pt-2.5">
                <button
                  type="button"
                  disabled={!activeService}
                  onClick={() => {
                    setErrorMessage(null);
                    setStep(2);
                  }}
                  data-testid="booking-next-step-2"
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45 sm:w-auto"
                >
                  <span>Escolher data e horário</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* PASSO 2: Calendário Compacto + Turno (Manhã/Tarde/Noite) + Slots via RPC get_available_slots */}
      {step === 2 && activeService && (
        <div
          data-testid="booking-step-2"
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4"
        >
          {/* Resumo compacto do serviço + seletor de data */}
          <div className="shrink-0 space-y-2.5 border-b border-mq-border pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <CalendarDays size={15} className="shrink-0 text-mq-gold" aria-hidden="true" />
                <span className="truncate text-xs font-semibold text-mq-white">
                  {activeService.name}
                </span>
                <span className="font-mono text-[11px] text-mq-gold tabular-nums">
                  {formatDuration(activeService.durationMinutes)} ·{' '}
                  {formatPriceBRL(activeService.price)}
                </span>
              </div>

              <input
                type="date"
                aria-label="Selecionar data específica"
                min={getLocalIsoDate()}
                value={selectedDate}
                onChange={(event) => {
                  if (event.target.value) {
                    setHasManuallyPickedDate(true);
                    setSelectedDate(event.target.value);
                    setErrorMessage(null);
                  }
                }}
                className="h-9 rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
              />
            </div>

            <p className="text-[11px] text-mq-gold/90">
              {publicHoursSummary}
            </p>

            {/* Semana de 7 dias sem scroll horizontal + seletor Semana 1 / 2 */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={dateWeekIndex === 0}
                onClick={() => setDateWeekIndex(0)}
                aria-label="Semana anterior"
                className="flex h-12 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <div className="grid flex-1 grid-cols-7 gap-1">
                {visibleWeekDates.map((d) => {
                  const isSelected = d.iso === selectedDate;
                  const isClosedWeekday = evaluateWorkingDate(
                    workingDaysConfig,
                    d.iso,
                  ).isClosed;
                  const isSelectedBlockedDay =
                    isSelected && (isFullDayBlocked || isClosedDay);
                  return (
                    <button
                      key={d.iso}
                      type="button"
                      disabled={isClosedWeekday}
                      data-closed-weekday={isClosedWeekday ? 'true' : 'false'}
                      title={
                        isClosedWeekday
                          ? 'Fechado — estúdio sem atendimento neste dia da semana'
                          : undefined
                      }
                      aria-label={
                        isClosedWeekday
                          ? `${d.weekday} ${d.dayLabel}, fechado`
                          : `${d.weekday} ${d.dayLabel}`
                      }
                      onClick={() => {
                        if (isClosedWeekday) return;
                        setHasManuallyPickedDate(true);
                        setSelectedDate(d.iso);
                        setErrorMessage(null);
                      }}
                      className={`flex h-12 flex-col items-center justify-center rounded-lg border px-1 text-center transition-colors ${
                        isClosedWeekday
                          ? 'cursor-not-allowed border-mq-border/50 bg-mq-black/50 text-mq-muted/50 opacity-50'
                          : isSelectedBlockedDay
                            ? 'border-red-500 bg-red-600/85 text-white'
                            : isSelected
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/55 hover:text-mq-white'
                      }`}
                    >
                      <span className="text-[9px] font-semibold uppercase">
                        {d.weekday.slice(0, 3)}
                      </span>
                      <span className="font-mono text-[11px] font-bold leading-tight tabular-nums">
                        {d.dayLabel}
                      </span>
                      {isClosedWeekday && (
                        <span className="text-[8px] font-semibold uppercase leading-none text-mq-muted/80">
                          Fechado
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                disabled={dateWeekIndex === 1}
                onClick={() => setDateWeekIndex(1)}
                aria-label="Próxima semana"
                className="flex h-12 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>

            {/* Abas rápidas de turno (Manhã, Tarde, Noite) */}
            <div
              role="tablist"
              aria-label="Selecionar turno do atendimento"
              className="grid grid-cols-3 gap-1.5"
            >
              {PERIOD_OPTIONS.map((p) => {
                const count = slotsByPeriod[p.id].length;
                const isActive = activePeriod === p.id;
                const isAllowed = activeService.allowedPeriods.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    disabled={!isAllowed}
                    onClick={() => setActivePeriod(p.id)}
                    className={`flex h-9 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                      isActive
                        ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                        : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/45 hover:text-mq-white disabled:opacity-35'
                    }`}
                  >
                    {renderPeriodIcon(p.id)}
                    <span>{p.label}</span>
                    <span className="font-mono text-[10px] tabular-nums opacity-80">
                      ({count})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Grade responsiva de horários livres + bloqueios em vermelho com scroll interno isolado */}
          <div className="mq-scroll-isolated mt-2.5 min-h-0 flex-1 space-y-2.5 pr-0.5">
            {availabilityLoading ? (
              <div className="flex h-full min-h-[120px] items-center justify-center">
                <p className="text-center text-xs text-mq-muted">
                  Consultando horários livres para {formatDateBR(selectedDate)}...
                </p>
              </div>
            ) : isClosedDay || selectedDateEval.isClosed ? (
              <div
                data-testid="closed-day-panel"
                className="rounded-xl border border-amber-500/60 bg-amber-950/40 p-4 text-left text-amber-100"
              >
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/50 bg-amber-900/50 text-amber-200">
                    <Lock size={15} aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold uppercase tracking-wide text-amber-200">
                      Dia fechado · {selectedDateEval.fullDayLabel}
                    </p>
                    <p className="mt-1 text-xs text-amber-100/95">
                      <strong className="font-semibold text-white">Data:</strong>{' '}
                      {formatDateBR(selectedDate)}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-amber-100/95">
                      {selectedDateEval.warningMessage ??
                        closedReason?.trim() ??
                        'Estúdio fechado neste dia da semana.'}
                    </p>
                    {nextOpenDateSuggestion &&
                      nextOpenDateSuggestion !== selectedDate &&
                      !evaluateWorkingDate(
                        workingDaysConfig,
                        nextOpenDateSuggestion,
                      ).isClosed && (
                        <button
                          type="button"
                          data-testid="jump-next-open-date-btn"
                          onClick={() => {
                            setHasManuallyPickedDate(true);
                            setSelectedDate(nextOpenDateSuggestion);
                            const idx = upcomingDates.findIndex(
                              (d) => d.iso === nextOpenDateSuggestion,
                            );
                            if (idx >= 7) setDateWeekIndex(1);
                            else if (idx >= 0) setDateWeekIndex(0);
                          }}
                          className="mt-3 inline-flex h-9 items-center justify-center rounded-lg bg-mq-gold px-3.5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                        >
                          Ir para próxima data aberta ({formatDateBR(nextOpenDateSuggestion)})
                        </button>
                      )}
                  </div>
                </div>
              </div>
            ) : isFullDayBlocked ? (
              <div
                data-testid="blocked-slot-detail-panel"
                className="rounded-xl border border-red-500/70 bg-red-950/60 p-4 text-left text-red-100"
              >
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-400/50 bg-red-900/60 text-red-200">
                    <Lock size={15} aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold uppercase tracking-wide text-red-200">
                      Dia Inteiro Bloqueado
                    </p>
                    <p className="mt-1 text-xs text-red-100/90">
                      <strong className="font-semibold text-white">Intervalo:</strong> Dia inteiro ({formatDateBR(selectedDate)})
                    </p>
                    <p className="mt-1 text-xs text-red-100/90">
                      <strong className="font-semibold text-white">Motivo:</strong>{' '}
                      {fullDayBlockReason?.trim() || 'Indisponível na agenda do estúdio'}
                    </p>
                  </div>
                </div>
              </div>
            ) : slots.length === 0 && !hasAnyBlockedSlotsInDay ? (
              <div
                data-testid="booking-smart-waitlist-card"
                className="flex h-full min-h-[160px] flex-col items-center justify-center rounded-xl border border-mq-gold/45 bg-mq-black/80 px-4 py-5 text-center"
              >
                <div className="flex items-center gap-1.5 text-mq-gold">
                  <BellRing size={16} aria-hidden="true" />
                  <span className="text-[11px] font-bold tracking-wider uppercase">
                    Dia lotado
                  </span>
                </div>
                <h3 className="mt-1 font-display text-base font-semibold text-mq-white">
                  Entre na Lista de Espera Inteligente
                </h3>
                <p className="mt-1 max-w-md text-[11px] leading-relaxed text-mq-muted">
                  Todos os horários de {formatDateBR(selectedDate)} estão ocupados.
                  Se houver algum cancelamento, avisaremos você automaticamente por
                  Gmail e notificação Push.
                </p>

                {joinedWaitlistDate === selectedDate ? (
                  <div
                    data-testid="waitlist-joined-confirmation"
                    className="mt-3 flex flex-col items-center gap-2 rounded-lg border border-emerald-500/45 bg-emerald-950/35 px-4 py-2.5 text-xs text-emerald-200"
                  >
                    <p className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>Você está na lista de espera para {formatDateBR(selectedDate)}</span>
                    </p>
                    <button
                      type="button"
                      onClick={onOpenReservations}
                      className="text-[11px] font-semibold text-mq-gold underline hover:opacity-85"
                    >
                      Acompanhar em Meus Agendamentos
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 flex w-full max-w-md flex-col items-center gap-2.5">
                    <div
                      role="radiogroup"
                      aria-label="Turno desejado na lista de espera"
                      className="grid w-full grid-cols-2 gap-1.5 sm:grid-cols-4"
                    >
                      {(
                        ['any', 'morning', 'afternoon', 'night'] as const
                      ).map((p) => {
                        const active = waitlistPeriod === p;
                        return (
                          <button
                            key={p}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setWaitlistPeriod(p)}
                            className={`h-8 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                              active
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/55 hover:text-mq-white'
                            }`}
                          >
                            {WAITLIST_PERIOD_LABELS[p]}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={joiningWaitlist}
                      data-testid="join-waitlist-btn"
                      onClick={() => {
                        void handleJoinWaitlist();
                      }}
                      className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55"
                    >
                      <BellRing size={14} aria-hidden="true" />
                      <span>
                        {joiningWaitlist
                          ? 'Registrando...'
                          : 'Entrar na Lista de Espera'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : visibleCombinedSlots.length === 0 ? (
              <div className="flex h-full min-h-[120px] flex-col items-center justify-center rounded-xl border border-dashed border-mq-border bg-mq-black/50 px-4 py-6 text-center">
                <p className="text-xs font-semibold text-mq-white">
                  Sem horários disponíveis no turno da{' '}
                  {SERVICE_PERIOD_LABELS[activePeriod].toLowerCase()} em{' '}
                  {formatDateBR(selectedDate)}.
                </p>
                <p className="mt-1 max-w-md text-[11px] text-mq-muted">
                  {emptyPeriodHint}
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {visibleCombinedSlots.map((slot) => {
                    if (slot.status === 'blocked') {
                      const isInspected =
                        inspectedBlockedSlot?.startTime === slot.startTime &&
                        inspectedBlockedSlot?.period === slot.period;
                      return (
                        <button
                          key={`blocked-${slot.period}-${slot.startTime}`}
                          type="button"
                          data-testid={`slot-blocked-${slot.startTime}`}
                          onClick={() => {
                            setSelectedSlot(null);
                            setInspectedBlockedSlot(slot);
                            setErrorMessage(null);
                          }}
                          className={`flex min-h-[48px] flex-col items-center justify-center rounded-lg border px-2 py-1.5 font-mono transition-colors tabular-nums ${
                            isInspected
                              ? 'border-red-400 bg-red-900/75 text-white ring-1 ring-red-400/70'
                              : 'border-red-500/70 bg-red-950/60 text-red-200 hover:border-red-400 hover:bg-red-950/80'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1 text-xs font-bold lg:text-sm">
                            <Lock size={11} aria-hidden="true" />
                            <span>{slot.startTime}</span>
                          </span>
                          <span className="text-[10px] font-sans font-semibold text-red-200/90">
                            Bloqueado
                          </span>
                        </button>
                      );
                    }

                    if (slot.status === 'booked' || slot.status === 'past') {
                      return (
                        <button
                          key={`${slot.status}-${slot.period}-${slot.startTime}`}
                          type="button"
                          disabled
                          className="flex min-h-[48px] cursor-not-allowed flex-col items-center justify-center rounded-lg border border-mq-border bg-mq-black/50 px-2 py-1.5 font-mono text-mq-muted opacity-45 tabular-nums"
                        >
                          <span className="text-xs font-semibold lg:text-sm">
                            {slot.startTime}
                          </span>
                          <span className="text-[10px] font-sans">
                            {slot.status === 'booked' ? 'Ocupado' : 'Encerrado'}
                          </span>
                        </button>
                      );
                    }

                    const isSelected = selectedSlot?.startTime === slot.startTime;
                    return (
                      <button
                        key={`${slot.period}-${slot.startTime}`}
                        type="button"
                        data-testid={`slot-${slot.startTime}`}
                        onClick={() => {
                          setInspectedBlockedSlot(null);
                          setSelectedSlot({
                            startTime: slot.startTime,
                            endTime: slot.endTime,
                            period: slot.period,
                          });
                          setErrorMessage(null);
                        }}
                        className={`flex min-h-[48px] flex-col items-center justify-center rounded-lg border px-2 py-1.5 font-mono transition-colors tabular-nums ${
                          isSelected
                            ? 'border-mq-gold bg-mq-gold text-mq-black'
                            : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60 hover:text-mq-gold'
                        }`}
                      >
                        <span className="text-xs font-bold lg:text-sm">{slot.startTime}</span>
                        <span className="text-[10px] opacity-80">
                          até {slot.endTime}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Painel de detalhes do horário bloqueado clicado (vermelho, abaixo dos slots) */}
                {inspectedBlockedSlot && (
                  <div
                    data-testid="blocked-slot-detail-panel"
                    className="rounded-xl border border-red-500/70 bg-red-950/60 p-3 text-left text-red-100"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <Lock
                          size={14}
                          className="mt-0.5 shrink-0 text-red-300"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-bold uppercase tracking-wide text-red-200">
                            {inspectedBlockedSlot.blockType === 'full_day'
                              ? 'Dia Inteiro Bloqueado'
                              : 'Horário Bloqueado'}
                          </p>
                          <p className="mt-1 text-[11px] text-red-100/95">
                            <strong className="font-semibold text-white">Intervalo:</strong>{' '}
                            {inspectedBlockedSlot.startTime} às {inspectedBlockedSlot.endTime}
                          </p>
                          <p className="mt-0.5 text-[11px] text-red-100/95">
                            <strong className="font-semibold text-white">Motivo:</strong>{' '}
                            {inspectedBlockedSlot.blockReason?.trim() ||
                              'Indisponível na agenda do estúdio'}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setInspectedBlockedSlot(null)}
                        aria-label="Fechar detalhes do bloqueio"
                        className="rounded p-1 text-red-200 hover:bg-red-900/60 hover:text-white"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="mt-2.5 flex shrink-0 items-center justify-between gap-2 border-t border-mq-border pt-2.5">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Voltar</span>
            </button>

            <button
              type="button"
              disabled={!selectedSlot}
              onClick={() => {
                setErrorMessage(null);
                setStep(3);
              }}
              data-testid="booking-next-step-3"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
            >
              <span>Revisar reserva</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* PASSO 3: Resumo, Regras de Comparecimento e Confirmação sem rolagem */}
      {step === 3 && activeService && selectedSlot && (
        <form
          onSubmit={handleSubmit}
          data-testid="booking-step-3"
          className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-3.5 lg:p-4"
        >
          <div className="flex min-h-0 flex-1 flex-col justify-between gap-2.5 overflow-hidden">
            {/* Resumo estruturado */}
            <div className="rounded-xl border border-mq-gold/45 bg-mq-black p-3 lg:p-4">
              <p className="text-[10px] font-semibold tracking-wider text-mq-gold uppercase">
                Resumo do Agendamento
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <div className="col-span-2">
                  <span className="text-[10px] text-mq-muted">Serviço</span>
                  <p className="truncate font-semibold text-mq-white">
                    {activeService.name}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-mq-muted">Data</span>
                  <p className="font-mono font-semibold text-mq-white tabular-nums">
                    {formatDateBR(selectedDate)}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-mq-muted">Horário</span>
                  <p className="font-mono font-semibold text-mq-gold tabular-nums">
                    {selectedSlot.startTime}–{selectedSlot.endTime}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-mq-muted">Duração / Turno</span>
                  <p className="font-mono text-mq-white tabular-nums">
                    {formatDuration(activeService.durationMinutes)} · {SERVICE_PERIOD_LABELS[selectedSlot.period]}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-mq-muted">Valor</span>
                  <p className="font-mono text-sm font-bold text-mq-gold tabular-nums">
                    {formatPriceBRL(activeService.price)}
                  </p>
                </div>
                <div className="col-span-2 hidden sm:block">
                  <span className="text-[10px] text-mq-muted">Cliente</span>
                  <p className="truncate font-medium text-mq-white">
                    {clientName}
                  </p>
                </div>
              </div>
            </div>

            {/* Observações opcionais */}
            <div>
              <label
                htmlFor="booking-notes-input"
                className="block text-[11px] font-medium text-mq-muted"
              >
                Observações ou referências (opcional)
              </label>
              <input
                id="booking-notes-input"
                type="text"
                maxLength={400}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Ex.: preferência de formato, cor ou detalhe especial..."
                className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
              />
            </div>

            {/* Aceite explícito das regras */}
            <label
              htmlFor="booking-rules-checkbox"
              className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-mq-border bg-mq-black p-3 transition-colors hover:border-mq-gold/55"
            >
              <input
                id="booking-rules-checkbox"
                type="checkbox"
                checked={acceptedRules}
                onChange={(event) => setAcceptedRules(event.target.checked)}
                data-testid="booking-accept-rules"
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#D4AF55]"
              />
              <div className="text-[11px] leading-snug text-mq-muted">
                <p className="flex items-center gap-1 font-semibold text-mq-white">
                  <ShieldCheck size={13} className="text-mq-gold" aria-hidden="true" />
                  Concordo com as regras de comparecimento
                </p>
                <p className="mt-0.5">
                  Cancelamento sem perda de prazo com mínimo de{' '}
                  <strong className="text-mq-gold">{settings.cancellationLimitHours}h</strong>.
                  Tolerância de atraso:{' '}
                  <strong className="text-mq-gold">{settings.lateToleranceMinutes} min</strong>.
                </p>
              </div>
            </label>
          </div>

          <div className="mt-2.5 flex shrink-0 items-center justify-between gap-2 border-t border-mq-border pt-2.5">
            <button
              type="button"
              onClick={() => setStep(2)}
              disabled={submitting}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 disabled:opacity-50"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Trocar</span>
            </button>

            <button
              type="submit"
              disabled={!acceptedRules || submitting}
              data-testid="booking-confirm-submit"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Check size={15} aria-hidden="true" />
              <span>
                {submitting ? 'Confirmando...' : 'Confirmar agendamento'}
              </span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
