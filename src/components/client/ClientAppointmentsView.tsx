import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  cancelClientAppointment,
  fetchClientAppointments,
} from '../../services/appointmentsService';
import { formatDuration, formatPriceBRL } from '../../utils/catalog';
import {
  APPOINTMENT_STATUS_LABELS,
  canClientCancelAppointment,
  DEFAULT_BUSINESS_SETTINGS,
  formatDateBR,
  getLocalIsoDate,
  type AppointmentRecord,
  type AppointmentStatus,
  type BusinessSettingsData,
} from '../../utils/scheduling';

interface ClientAppointmentsViewProps {
  readonly onNewBooking: () => void;
  readonly refreshKey?: number;
}

function statusStyleClass(status: AppointmentStatus): string {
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

export function ClientAppointmentsView({
  onNewBooking,
  refreshKey = 0,
}: ClientAppointmentsViewProps) {
  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [filterTab, setFilterTab] = useState<'upcoming' | 'history'>('upcoming');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await fetchClientAppointments();
      setAppointments(res.appointments);
      setSettings(res.settings);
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
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshKey]);

  const today = getLocalIsoDate();

  const { upcoming, history, totalUpcomingValue } = useMemo(() => {
    const up: AppointmentRecord[] = [];
    const hist: AppointmentRecord[] = [];

    for (const item of appointments) {
      const isUpcomingActive =
        (item.status === 'pending' || item.status === 'confirmed') &&
        item.scheduledDate >= today;
      if (isUpcomingActive) {
        up.push(item);
      } else {
        hist.push(item);
      }
    }

    up.sort((a, b) =>
      `${a.scheduledDate} ${a.startTime}`.localeCompare(
        `${b.scheduledDate} ${b.startTime}`,
      ),
    );

    const total = up.reduce((sum, item) => sum + item.price, 0);
    return { upcoming: up, history: hist, totalUpcomingValue: total };
  }, [appointments, today]);

  const visibleList = filterTab === 'upcoming' ? upcoming : history;

  const handleCancel = async (appointment: AppointmentRecord) => {
    setBusyId(appointment.id);
    setFeedback(null);
    try {
      const updated = await cancelClientAppointment(
        appointment.id,
        'Cancelado pela cliente pelo aplicativo',
      );
      setAppointments((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setFeedback({
        type: 'success',
        message: `Reserva de "${appointment.serviceName}" cancelada com sucesso.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível cancelar esta reserva.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      data-testid="client-appointments-view"
      aria-label="Minhas Reservas e Agendamentos"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Cabeçalho fixo com resumo transparente e filtro Próximos / Histórico */}
      <div className="shrink-0 border-b border-mq-border bg-mq-black px-4 py-3.5 lg:px-6">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="font-display text-xl font-semibold text-mq-white">
              Minhas Reservas
            </h1>
            <p className="text-xs text-mq-muted tabular-nums">
              {upcoming.length}{' '}
              {upcoming.length === 1 ? 'reserva ativa' : 'reservas ativas'}
              {upcoming.length > 0
                ? ` · Total previsto ${formatPriceBRL(totalUpcomingValue)}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filtrar reservas"
              className="flex items-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'upcoming'}
                onClick={() => setFilterTab('upcoming')}
                className={`min-h-[36px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filterTab === 'upcoming'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Próximos ({upcoming.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'history'}
                onClick={() => setFilterTab('history')}
                className={`min-h-[36px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filterTab === 'history'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                Histórico ({history.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                void loadData();
              }}
              disabled={loading}
              aria-label="Atualizar minhas reservas"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
            >
              <RefreshCw
                size={15}
                className={loading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={onNewBooking}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
            >
              <CalendarPlus size={14} aria-hidden="true" />
              <span>Novo agendamento</span>
            </button>
          </div>
        </div>

        {feedback && (
          <div className="mx-auto mt-3 w-full max-w-5xl">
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
          </div>
        )}
      </div>

      {/* Lista com scroll interno isolado */}
      <div className="mq-scroll-isolated min-h-0 flex-1 px-4 py-4 lg:px-6 lg:py-5">
        <div className="mx-auto w-full max-w-5xl space-y-3">
          {loading ? (
            <p className="py-12 text-center text-sm text-mq-muted">
              Carregando suas reservas...
            </p>
          ) : visibleList.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-mq-border bg-mq-charcoal px-6 py-12 text-center">
              <Calendar
                size={24}
                className="text-mq-gold/80"
                aria-hidden="true"
              />
              <p className="mt-3 font-display text-lg font-semibold text-mq-white">
                {filterTab === 'upcoming'
                  ? 'Você ainda não possui reservas futuras'
                  : 'Nenhum atendimento registrado no histórico'}
              </p>
              <p className="mt-1 max-w-sm text-xs text-mq-muted">
                Escolha um serviço na vitrine para reservar seu próximo horário
                com preço transparente.
              </p>
              <button
                type="button"
                onClick={onNewBooking}
                className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <CalendarPlus size={15} aria-hidden="true" />
                <span>Agendar atendimento</span>
              </button>
            </div>
          ) : (
            visibleList.map((appointment) => {
              const cancelCheck = canClientCancelAppointment(
                appointment,
                settings.cancellationLimitHours,
              );
              const isBusy = busyId === appointment.id;

              return (
                <article
                  key={appointment.id}
                  data-testid="client-appointment-card"
                  className="rounded-xl border border-mq-border bg-mq-charcoal p-4 transition-colors hover:border-mq-gold/45 sm:p-5"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`font-semibold ${statusStyleClass(appointment.status)}`}
                        >
                          {APPOINTMENT_STATUS_LABELS[appointment.status]}
                        </span>
                        <span aria-hidden="true" className="text-mq-muted">
                          ·
                        </span>
                        <span className="font-mono text-mq-white tabular-nums">
                          {formatDateBR(appointment.scheduledDate)}
                        </span>
                        <span aria-hidden="true" className="text-mq-muted">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-mq-muted tabular-nums">
                          <Clock size={12} aria-hidden="true" />
                          {appointment.startTime} – {appointment.endTime} (
                          {formatDuration(appointment.durationMinutes)})
                        </span>
                      </div>

                      <h2 className="mt-1.5 font-display text-lg font-semibold text-mq-white">
                        {appointment.serviceName}
                      </h2>

                      {appointment.notes && (
                        <p className="mt-1 text-xs text-mq-muted">
                          Observação: {appointment.notes}
                        </p>
                      )}
                      {appointment.cancellationReason && (
                        <p className="mt-1 text-xs text-red-300/90">
                          Motivo: {appointment.cancellationReason}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-mq-border pt-3 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0">
                      <span className="font-mono text-lg font-semibold text-mq-gold tabular-nums whitespace-nowrap">
                        {formatPriceBRL(appointment.price)}
                      </span>

                      {(appointment.status === 'pending' ||
                        appointment.status === 'confirmed') && (
                        <button
                          type="button"
                          disabled={isBusy || !cancelCheck.allowed}
                          title={cancelCheck.reason}
                          onClick={() => {
                            void handleCancel(appointment);
                          }}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-400/40 bg-mq-black px-3 text-xs font-medium text-red-300 transition-colors hover:bg-red-950/60 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
                        >
                          <XCircle size={13} aria-hidden="true" />
                          <span>
                            {isBusy ? 'Cancelando...' : 'Cancelar reserva'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
