import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Sunset,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  fetchPublicCatalog,
  peekCachedPublicCatalog,
} from '../../services/catalogService';
import {
  createClientAppointment,
  fetchServiceAvailableSlots,
  SchedulingApiError,
} from '../../services/appointmentsService';
import {
  formatDuration,
  formatPriceBRL,
  SERVICE_PERIOD_LABELS,
  type CatalogServiceItem,
  type PendingBookingIntent,
  type ServicePeriod,
} from '../../utils/catalog';
import { paginateItems } from '../../utils/pagination';
import {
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
  whatsappService,
  type WhatsappMessageResult,
} from '../../services/whatsappService';
import { ZeroScrollPager } from '../common/ZeroScrollPager';
import { WhatsappConfirmationCard } from './WhatsappConfirmationModal';

interface ClientBookingViewProps {
  readonly clientName?: string;
  readonly selectedBookingIntent: PendingBookingIntent | null;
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
  onClearBookingIntent,
  onBookingConfirmed,
  onOpenServices,
  onOpenReservations,
}: ClientBookingViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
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
    () => selectedBookingIntent?.serviceId ?? initialPublished[0]?.id ?? '',
  );
  const [step, setStep] = useState<BookingStep>(1);
  const [servicePage, setServicePage] = useState<number>(1);
  const [dateWeekIndex, setDateWeekIndex] = useState<0 | 1>(0);
  const [slotPage, setSlotPage] = useState<number>(1);

  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);
  const [selectedDate, setSelectedDate] = useState<string>(
    () => upcomingDates[0]?.iso ?? getLocalIsoDate(),
  );
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [slots, setSlots] = useState<AvailableTimeSlot[]>([]);
  const [availabilityLoading, setAvailabilityLoading] = useState<boolean>(false);
  const [activePeriod, setActivePeriod] = useState<ServicePeriod>('morning');
  const [selectedSlot, setSelectedSlot] = useState<AvailableTimeSlot | null>(null);
  const [notes, setNotes] = useState<string>('');
  const [acceptedRules, setAcceptedRules] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmedAppointment, setConfirmedAppointment] =
    useState<AppointmentRecord | null>(null);
  const [whatsappResult, setWhatsappResult] =
    useState<WhatsappMessageResult | null>(null);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      if (initialPublished.length === 0) setCatalogLoading(true);
      try {
        const res = await fetchPublicCatalog();
        if (!active) return;
        const published = res.services.filter((svc) => svc.isPublished);
        setServices(published);
        if (selectedBookingIntent?.serviceId) {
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
  }, [selectedBookingIntent?.serviceId, initialPublished.length]);

  const activeService = useMemo(
    () => services.find((svc) => svc.id === selectedServiceId) ?? null,
    [services, selectedServiceId],
  );

  const loadSlots = useCallback(async () => {
    if (!activeService) return;
    setAvailabilityLoading(true);
    setSelectedSlot(null);
    try {
      const res = await fetchServiceAvailableSlots({
        date: selectedDate,
        serviceId: activeService.id,
        durationMinutes: activeService.durationMinutes,
        bufferMinutes: activeService.bufferMinutes,
        allowedPeriods: activeService.allowedPeriods,
      });
      setSettings(res.settings);
      setSlots(res.slots);

      // Seleciona automaticamente o primeiro turno que possui horários livres
      const firstPeriodWithSlots = PERIOD_OPTIONS.find((p) =>
        res.slots.some((slot) => slot.period === p.id),
      );
      if (firstPeriodWithSlots) {
        setActivePeriod((current) =>
          res.slots.some((slot) => slot.period === current)
            ? current
            : firstPeriodWithSlots.id,
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível consultar os horários livres desta data.',
      );
      setSlots([]);
    } finally {
      setAvailabilityLoading(false);
    }
  }, [activeService, selectedDate]);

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

  const visibleSlots = slotsByPeriod[activePeriod];

  useEffect(() => {
    setSlotPage(1);
  }, [activePeriod, selectedDate]);

  const serviceListSlice = useMemo(
    () => paginateItems(services, servicePage, isDesktop ? 6 : 3),
    [services, servicePage, isDesktop],
  );

  const visibleWeekDates = useMemo(
    () => upcomingDates.slice(dateWeekIndex * 7, dateWeekIndex * 7 + 7),
    [upcomingDates, dateWeekIndex],
  );

  const slotSlice = useMemo(
    () => paginateItems(visibleSlots, slotPage, isDesktop ? 12 : 6),
    [visibleSlots, slotPage, isDesktop],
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

    const startMin = timeToMinutes(shiftBounds.start);
    const endMin = timeToMinutes(shiftBounds.end);
    const windowMinutes = startMin >= 0 && endMin > startMin ? endMin - startMin : 0;

    if (windowMinutes > 0 && activeService.durationMinutes > windowMinutes) {
      return `Este serviço dura ${formatDuration(activeService.durationMinutes)} e ultrapassa a janela configurada deste turno (${shiftBounds.start} às ${shiftBounds.end}).`;
    }

    return 'Experimente outro turno acima ou selecione outra data no calendário.';
  }, [activePeriod, activeService, settings]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeService || !selectedSlot || !acceptedRules) return;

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

      const wa = whatsappService.buildNewBooking({
        clientName,
        serviceName: created.serviceName,
        scheduledDate: created.scheduledDate,
        period: created.period ?? selectedSlot.period,
        startTime: created.startTime,
        endTime: created.endTime,
        price: created.price,
        bookingCode: created.bookingCode,
        notes: created.notes,
        studioPhone: settings.phoneWhatsapp,
      });

      setConfirmedAppointment(created);
      setWhatsappResult(wa);
      setNotes('');
      setAcceptedRules(false);
      onClearBookingIntent();
      onBookingConfirmed();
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
    setWhatsappResult(null);
    setSelectedSlot(null);
    setAcceptedRules(false);
    setErrorMessage(null);
    setStep(1);
  };

  const renderPeriodIcon = (period: ServicePeriod) => {
    if (period === 'morning') return <Sun size={14} aria-hidden="true" />;
    if (period === 'afternoon') return <Sunset size={14} aria-hidden="true" />;
    return <Moon size={14} aria-hidden="true" />;
  };

  // Tela de Conclusão — Fluxo 1 (Novo Agendamento + Botão WhatsApp Business)
  if (confirmedAppointment && whatsappResult) {
    return (
      <div
        data-testid="client-booking-confirmed"
        className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden p-4 lg:p-6"
      >
        <div className="flex max-h-full w-full max-w-xl flex-col overflow-hidden">
          <WhatsappConfirmationCard
            result={whatsappResult}
            bookingCode={confirmedAppointment.bookingCode}
            primaryActionLabel="Ver minhas reservas"
            onPrimaryAction={onOpenReservations}
            secondaryActionLabel="Novo agendamento"
            onSecondaryAction={resetWizard}
          />
        </div>
      </div>
    );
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
                <div className="mb-3 shrink-0 rounded-xl border border-mq-gold/55 bg-mq-black p-3.5 sm:p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                        <Sparkles size={12} aria-hidden="true" />
                        Serviço selecionado
                      </span>
                      <h2 className="mt-1 truncate font-display text-lg font-semibold text-mq-white sm:text-xl">
                        {activeService.name}
                      </h2>
                      {activeService.description && (
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-mq-muted">
                          {activeService.description}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-base font-bold text-mq-gold tabular-nums sm:text-lg">
                        {formatPriceBRL(activeService.price)}
                      </p>
                      <p className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-mq-muted tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        {formatDuration(activeService.durationMinutes)}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2.5 text-[11px] text-mq-muted">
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

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {serviceListSlice.items.map((svc) => {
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
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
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

              <div className="mt-2 flex shrink-0 flex-col gap-2 border-t border-mq-border pt-2">
                {serviceListSlice.totalPages > 1 && (
                  <ZeroScrollPager
                    page={serviceListSlice.page}
                    totalPages={serviceListSlice.totalPages}
                    totalItems={serviceListSlice.totalItems}
                    startIndex={serviceListSlice.startIndex}
                    endIndex={serviceListSlice.endIndex}
                    itemLabel="serviços"
                    onPageChange={setServicePage}
                    compact
                  />
                )}
                <div className="flex justify-end">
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
                    setSelectedDate(event.target.value);
                    setErrorMessage(null);
                  }
                }}
                className="h-9 rounded-lg border border-mq-border bg-mq-black px-2.5 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
              />
            </div>

            {/* Semana de 7 dias sem scroll horizontal + seletor Semana 1 / 2 */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={dateWeekIndex === 0}
                onClick={() => setDateWeekIndex(0)}
                aria-label="Semana anterior"
                className="flex h-11 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <div className="grid flex-1 grid-cols-7 gap-1">
                {visibleWeekDates.map((d) => {
                  const isSelected = d.iso === selectedDate;
                  return (
                    <button
                      key={d.iso}
                      type="button"
                      onClick={() => {
                        setSelectedDate(d.iso);
                        setErrorMessage(null);
                      }}
                      className={`flex h-11 flex-col items-center justify-center rounded-lg border px-1 text-center transition-colors ${
                        isSelected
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
                  );
                })}
              </div>
              <button
                type="button"
                disabled={dateWeekIndex === 1}
                onClick={() => setDateWeekIndex(1)}
                aria-label="Próxima semana"
                className="flex h-11 w-7 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white disabled:opacity-35"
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

          {/* Grade de horários livres sem rolagem + ZeroScrollPager */}
          <div className="mt-2.5 flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
            {availabilityLoading ? (
              <p className="text-center text-xs text-mq-muted">
                Consultando horários livres para {formatDateBR(selectedDate)}...
              </p>
            ) : visibleSlots.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-mq-border bg-mq-black/50 px-4 py-6 text-center">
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
              <div className="grid grid-cols-3 gap-2 lg:grid-cols-4">
                {slotSlice.items.map((slot) => {
                  const isSelected = selectedSlot?.startTime === slot.startTime;
                  return (
                    <button
                      key={`${slot.period}-${slot.startTime}`}
                      type="button"
                      data-testid={`slot-${slot.startTime}`}
                      onClick={() => {
                        setSelectedSlot(slot);
                        setErrorMessage(null);
                      }}
                      className={`flex h-12 flex-col items-center justify-center rounded-lg border px-2 font-mono transition-colors tabular-nums ${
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
            )}
          </div>

          {slotSlice.totalPages > 1 && (
            <div className="mt-2 shrink-0">
              <ZeroScrollPager
                page={slotSlice.page}
                totalPages={slotSlice.totalPages}
                totalItems={slotSlice.totalItems}
                startIndex={slotSlice.startIndex}
                endIndex={slotSlice.endIndex}
                itemLabel="horários"
                onPageChange={setSlotPage}
                compact
              />
            </div>
          )}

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
