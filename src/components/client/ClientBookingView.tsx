import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Sparkles,
} from 'lucide-react';
import {
  createClientAppointment,
  fetchDateAvailability,
} from '../../services/appointmentsService';
import { fetchPublicCatalog } from '../../services/catalogService';
import {
  formatDuration,
  formatPriceBRL,
  PERIOD_LABELS,
  type CatalogServiceItem,
  type PendingBookingIntent,
} from '../../utils/catalog';
import {
  buildUpcomingDates,
  DEFAULT_BUSINESS_SETTINGS,
  formatDateBR,
  generateAvailableSlots,
  getLocalIsoDate,
  type AppointmentRecord,
  type BusinessSettingsData,
  type OccupiedSlotWindow,
} from '../../utils/scheduling';

interface ClientBookingViewProps {
  readonly selectedBookingIntent: PendingBookingIntent | null;
  readonly onClearBookingIntent: () => void;
  readonly onBookingConfirmed: (appointment: AppointmentRecord) => void;
  readonly onOpenServices: () => void;
  readonly onOpenReservations: () => void;
}

export function ClientBookingView({
  selectedBookingIntent,
  onClearBookingIntent,
  onBookingConfirmed,
  onOpenServices,
  onOpenReservations,
}: ClientBookingViewProps) {
  const upcomingDates = useMemo(() => buildUpcomingDates(14), []);

  const [services, setServices] = useState<CatalogServiceItem[]>([]);
  const [loadingServices, setLoadingServices] = useState<boolean>(true);
  const [selectedServiceId, setSelectedServiceId] = useState<string>(
    selectedBookingIntent?.serviceId ?? '',
  );

  const [selectedDate, setSelectedDate] = useState<string>(
    upcomingDates[1]?.iso ?? getLocalIsoDate(),
  );
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [occupied, setOccupied] = useState<OccupiedSlotWindow[]>([]);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(false);

  const [selectedStartTime, setSelectedStartTime] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedAppointment, setConfirmedAppointment] =
    useState<AppointmentRecord | null>(null);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      setLoadingServices(true);
      try {
        const res = await fetchPublicCatalog();
        if (!active) return;
        setServices(res.services);
        if (!selectedBookingIntent?.serviceId && res.services.length > 0) {
          setSelectedServiceId((prev) => prev || res.services[0].id);
        }
      } finally {
        if (active) setLoadingServices(false);
      }
    };
    void loadCatalog();
    return () => {
      active = false;
    };
  }, [selectedBookingIntent?.serviceId]);

  useEffect(() => {
    if (selectedBookingIntent?.serviceId) {
      setSelectedServiceId(selectedBookingIntent.serviceId);
    }
  }, [selectedBookingIntent?.serviceId]);

  const activeService = useMemo(() => {
    const fromCatalog = services.find((s) => s.id === selectedServiceId);
    if (fromCatalog) return fromCatalog;
    if (selectedBookingIntent) {
      return {
        id: selectedBookingIntent.serviceId,
        categoryId: null,
        categorySlug: 'manicure',
        categoryName: selectedBookingIntent.categoryName,
        name: selectedBookingIntent.serviceName,
        description: '',
        price: selectedBookingIntent.price,
        durationMinutes: selectedBookingIntent.durationMinutes,
        bufferMinutes: 15,
        allowedPeriods: selectedBookingIntent.allowedPeriods,
        isPublished: true,
        isFeatured: false,
        media: [],
      } satisfies CatalogServiceItem;
    }
    return null;
  }, [services, selectedServiceId, selectedBookingIntent]);

  useEffect(() => {
    let active = true;
    const loadAvailability = async () => {
      setLoadingSlots(true);
      setError(null);
      try {
        const res = await fetchDateAvailability(selectedDate);
        if (!active) return;
        setSettings(res.settings);
        setOccupied(res.occupied);
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'Falha ao consultar horários disponíveis.',
          );
        }
      } finally {
        if (active) setLoadingSlots(false);
      }
    };
    void loadAvailability();
    return () => {
      active = false;
    };
  }, [selectedDate]);

  const availableSlots = useMemo(() => {
    if (!activeService) return [];
    const now = new Date();
    const isToday = selectedDate === getLocalIsoDate(now);
    const minStartMinutes = isToday
      ? now.getHours() * 60 + now.getMinutes() + 30
      : undefined;

    return generateAvailableSlots({
      settings,
      durationMinutes: activeService.durationMinutes,
      bufferMinutes: activeService.bufferMinutes,
      allowedPeriods: activeService.allowedPeriods,
      occupied,
      minStartMinutes,
    });
  }, [activeService, settings, occupied, selectedDate]);

  useEffect(() => {
    if (
      selectedStartTime &&
      !availableSlots.some((slot) => slot.startTime === selectedStartTime)
    ) {
      setSelectedStartTime('');
    }
  }, [availableSlots, selectedStartTime]);

  const handleConfirmBooking = async () => {
    if (!activeService || !selectedStartTime) {
      setError('Selecione o serviço, a data e um horário disponível.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const created = await createClientAppointment({
        serviceId: activeService.id,
        serviceName: activeService.name,
        price: activeService.price,
        durationMinutes: activeService.durationMinutes,
        scheduledDate: selectedDate,
        startTime: selectedStartTime,
        notes,
      });
      setConfirmedAppointment(created);
      onClearBookingIntent();
      onBookingConfirmed(created);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir seu agendamento.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (confirmedAppointment) {
    return (
      <div
        data-testid="booking-confirmed-card"
        className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 py-6"
      >
        <div className="w-full max-w-lg rounded-xl border border-mq-gold/55 bg-mq-charcoal p-6 text-center shadow-2xl">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/50 bg-mq-black text-mq-gold">
            <CheckCircle2 size={24} aria-hidden="true" />
          </span>
          <h1 className="mt-4 font-display text-2xl font-semibold text-mq-white">
            Reserva solicitada com sucesso
          </h1>
          <p className="mt-1.5 text-xs text-mq-muted">
            Seu horário foi reservado e já aparece em Minhas Reservas.
          </p>

          <dl className="mt-5 divide-y divide-mq-border rounded-lg border border-mq-border bg-mq-black px-4 text-left text-xs">
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-mq-muted">Serviço</dt>
              <dd className="font-medium text-mq-white">
                {confirmedAppointment.serviceName}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-mq-muted">Data e horário</dt>
              <dd className="font-mono text-mq-white tabular-nums">
                {formatDateBR(confirmedAppointment.scheduledDate)} ·{' '}
                {confirmedAppointment.startTime} às {confirmedAppointment.endTime}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-mq-muted">Valor</dt>
              <dd className="font-mono text-sm font-semibold text-mq-gold tabular-nums">
                {formatPriceBRL(confirmedAppointment.price)}
              </dd>
            </div>
          </dl>

          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={onOpenReservations}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
            >
              <CalendarCheck size={15} aria-hidden="true" />
              <span>Ver minhas reservas</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmedAppointment(null);
                setSelectedStartTime('');
                setNotes('');
              }}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black px-5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
            >
              Novo agendamento
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="client-booking-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <div className="mq-scroll-isolated min-h-0 flex-1 px-4 py-4 lg:px-6 lg:py-6">
        <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Coluna principal: seleção de serviço, data e horário */}
          <div className="space-y-5 lg:col-span-8">
            {/* Passo 1: Serviço */}
            <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-mq-gold">Passo 1</p>
                  <h1 className="font-display text-lg font-semibold text-mq-white">
                    Serviço selecionado
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={onOpenServices}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Ver vitrine</span>
                </button>
              </div>

              {loadingServices ? (
                <p className="mt-3 text-xs text-mq-muted">
                  Carregando serviços disponíveis...
                </p>
              ) : (
                <div className="mt-3 space-y-3">
                  <label htmlFor="booking-service-select" className="sr-only">
                    Escolher serviço
                  </label>
                  <select
                    id="booking-service-select"
                    value={selectedServiceId}
                    onChange={(event) => {
                      setSelectedServiceId(event.target.value);
                      setSelectedStartTime('');
                    }}
                    className="h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  >
                    {services.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} — {formatPriceBRL(svc.price)} (
                        {formatDuration(svc.durationMinutes)})
                      </option>
                    ))}
                  </select>

                  {activeService && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-mono text-mq-white tabular-nums">
                        <Clock
                          size={13}
                          className="text-mq-gold"
                          aria-hidden="true"
                        />
                        {formatDuration(activeService.durationMinutes)}
                      </span>
                      <span className="text-mq-muted">
                        Turnos:{' '}
                        {activeService.allowedPeriods
                          .map((p) => PERIOD_LABELS[p])
                          .join(' · ')}
                      </span>
                      <span className="font-mono text-sm font-semibold text-mq-gold tabular-nums">
                        {formatPriceBRL(activeService.price)}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Passo 2: Data e Horário */}
            <section className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-mq-gold">Passo 2</p>
                  <h2 className="font-display text-lg font-semibold text-mq-white">
                    Escolha a data e o horário
                  </h2>
                </div>
                <input
                  type="date"
                  aria-label="Selecionar data no calendário"
                  min={getLocalIsoDate()}
                  value={selectedDate}
                  onChange={(event) => {
                    if (event.target.value) {
                      setSelectedDate(event.target.value);
                      setSelectedStartTime('');
                    }
                  }}
                  className="h-10 rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                />
              </div>

              {/* Dias próximos em faixa horizontal tátil */}
              <div className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {upcomingDates.map((item) => {
                  const isSelected = selectedDate === item.iso;
                  return (
                    <button
                      key={item.iso}
                      type="button"
                      onClick={() => {
                        setSelectedDate(item.iso);
                        setSelectedStartTime('');
                      }}
                      className={`flex min-h-[54px] min-w-[74px] shrink-0 flex-col items-center justify-center rounded-lg border px-2.5 text-xs transition-colors ${
                        isSelected
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60'
                      }`}
                    >
                      <span
                        className={`text-[10px] font-medium ${
                          isSelected ? 'text-mq-black/80' : 'text-mq-muted'
                        }`}
                      >
                        {item.weekday}
                      </span>
                      <span className="mt-0.5 font-mono font-semibold tabular-nums">
                        {item.dayLabel}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Grade de horários livres */}
              <div className="mt-4">
                <p className="mb-2 text-xs text-mq-muted">
                  Horários livres em {formatDateBR(selectedDate)}
                </p>

                {loadingSlots ? (
                  <p className="py-4 text-xs text-mq-muted">
                    Consultando agenda disponível...
                  </p>
                ) : availableSlots.length === 0 ? (
                  <div className="rounded-lg border border-mq-border bg-mq-black px-4 py-5 text-center text-xs text-mq-muted">
                    Nenhum horário disponível nesta data para a duração deste
                    serviço. Escolha outro dia acima.
                  </div>
                ) : (
                  <div
                    data-testid="available-slots-grid"
                    className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5"
                  >
                    {availableSlots.map((slot) => {
                      const active = selectedStartTime === slot.startTime;
                      return (
                        <button
                          key={slot.startTime}
                          type="button"
                          onClick={() => setSelectedStartTime(slot.startTime)}
                          className={`flex min-h-[44px] items-center justify-center rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                            active
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60 hover:text-mq-gold'
                          }`}
                        >
                          {slot.startTime}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Coluna lateral: resumo do investimento, observações e confirmação */}
          <aside className="lg:col-span-4">
            <div className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4 sm:p-5">
              <p className="text-xs font-medium text-mq-gold">Passo 3</p>
              <h2 className="font-display text-lg font-semibold text-mq-white">
                Resumo da reserva
              </h2>

              <dl className="mt-4 divide-y divide-mq-border text-xs">
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-mq-muted">Serviço</dt>
                  <dd className="truncate font-medium text-mq-white">
                    {activeService?.name ?? '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-mq-muted">Data</dt>
                  <dd className="font-mono text-mq-white tabular-nums">
                    {formatDateBR(selectedDate)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-mq-muted">Horário</dt>
                  <dd className="font-mono text-mq-white tabular-nums">
                    {selectedStartTime || 'Selecione um horário'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-mq-muted">Investimento</dt>
                  <dd className="font-mono text-base font-semibold text-mq-gold tabular-nums">
                    {activeService ? formatPriceBRL(activeService.price) : '—'}
                  </dd>
                </div>
              </dl>

              <div className="mt-4">
                <label
                  htmlFor="booking-notes"
                  className="block text-xs font-medium text-mq-white"
                >
                  Observações (opcional)
                </label>
                <textarea
                  id="booking-notes"
                  rows={2}
                  maxLength={400}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Preferência de formato, cor ou detalhe..."
                  className="mt-1.5 w-full resize-none rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2.5 text-xs text-red-200"
                >
                  <AlertCircle
                    size={14}
                    className="mt-0.5 shrink-0 text-red-300"
                    aria-hidden="true"
                  />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                disabled={submitting || !activeService || !selectedStartTime}
                onClick={() => {
                  void handleConfirmBooking();
                }}
                className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45 whitespace-nowrap"
              >
                <Calendar size={15} aria-hidden="true" />
                <span>
                  {submitting ? 'Confirmando reserva...' : 'Confirmar Reserva'}
                </span>
              </button>

              <p className="mt-3 text-[11px] leading-relaxed text-mq-muted">
                Cancelamentos pelo aplicativo podem ser feitos com até{' '}
                {settings.cancellationLimitHours}h de antecedência.
              </p>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
