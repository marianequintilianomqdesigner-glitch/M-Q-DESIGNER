import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import {
  fetchAdminAgendaGrid,
  fetchClientAllergyMap,
  type AgendaGridAppointmentItem,
  type AgendaGridDay,
  type AgendaGridResponse,
} from '../../services/studioRetentionService';
import { formatDuration, formatPriceBRL, SERVICE_PERIOD_LABELS } from '../../utils/catalog';
import {
  computeFreeWindowsForDay,
  formatOccupancyLabel,
  type AttendanceStatus,
} from '../../utils/retentionAndClosing';
import {
  formatDateBR,
  shiftIsoDateByDays,
  type AppointmentRecord,
} from '../../utils/scheduling';
import {
  isStudioDateInPast,
  isStudioSlotTimeInPast,
} from '../../utils/studioChannelsAndSchedule';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import type { WorkingDaysConfigData } from '../../utils/workingDays';
import { evaluateWorkingDate } from '../../utils/workingDaysRules';

export interface QuickBookSlotPayload {
  readonly date: string;
  readonly startTime: string;
}

interface AdminAgendaGridViewProps {
  readonly mode: 'grid_day' | 'grid_week';
  readonly referenceDate: string;
  readonly todayIso: string;
  readonly isDesktop: boolean;
  readonly refreshKey: number;
  readonly previewAppointments?: readonly AppointmentRecord[];
  readonly workingDaysConfig?: WorkingDaysConfigData;
  readonly onChangeReferenceDate: (nextIso: string) => void;
  readonly onQuickBookSlot: (slot: QuickBookSlotPayload) => void;
  readonly onSelectAppointment: (item: AgendaGridAppointmentItem, dateIso: string) => void;
  readonly onOpenWorkingDays?: () => void;
}

const WEEKDAY_SHORT_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;

function getMondayOfIsoWeek(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dow = dt.getUTCDay(); // 0=Dom..6=Sáb
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  return shiftIsoDateByDays(isoDate, diffToMonday);
}

function formatShortDayMonth(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function renderAttendanceBadge(status: AttendanceStatus, compact = false) {
  if (status === 'confirmed_by_client') {
    return (
      <span
        data-testid="grid-attendance-confirmed"
        className={`inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-950/45 font-semibold text-emerald-300 ${
          compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
        }`}
      >
        <CheckCircle2 size={compact ? 10 : 11} aria-hidden="true" />
        <span>{compact ? 'Confirmada' : 'Presença Confirmada'}</span>
      </span>
    );
  }
  if (status === 'reschedule_requested') {
    return (
      <span
        data-testid="grid-attendance-reschedule"
        className={`inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-950/45 font-semibold text-amber-200 ${
          compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
        }`}
      >
        <CalendarClock size={compact ? 10 : 11} aria-hidden="true" />
        <span>{compact ? 'Pediu Reagend.' : 'Pediu Reagendamento'}</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border border-mq-border bg-mq-black/70 font-medium text-mq-muted ${
        compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
      }`}
    >
      <Clock size={compact ? 9 : 10} aria-hidden="true" />
      <span>{compact ? 'Aguardando' : 'Aguardando confirmação'}</span>
    </span>
  );
}

function occupancyBarColor(percent: number): string {
  if (percent >= 80) return 'bg-emerald-400';
  if (percent >= 40) return 'bg-mq-gold';
  return 'bg-mq-gold/60';
}

export function AdminAgendaGridView({
  mode,
  referenceDate,
  todayIso,
  isDesktop,
  refreshKey,
  previewAppointments,
  workingDaysConfig: workingDaysConfigProp,
  onChangeReferenceDate,
  onQuickBookSlot,
  onSelectAppointment,
  onOpenWorkingDays,
}: AdminAgendaGridViewProps) {
  const { config: hookWorkingDaysConfig } = useWorkingDaysConfig();
  const workingDaysConfig = workingDaysConfigProp ?? hookWorkingDaysConfig;
  const [grid, setGrid] = useState<AgendaGridResponse | null>(null);
  const [allergyMap, setAllergyMap] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mobileFocusIso, setMobileFocusIso] = useState<string | 'all'>('all');
  const [inspectedGridBlock, setInspectedGridBlock] = useState<{
    readonly date: string;
    readonly title: string;
    readonly interval: string;
    readonly reason: string;
  } | null>(null);

  const { startDate, endDate } = useMemo(() => {
    if (mode === 'grid_day') {
      return { startDate: referenceDate, endDate: referenceDate };
    }
    const start = getMondayOfIsoWeek(referenceDate);
    return { startDate: start, endDate: shiftIsoDateByDays(start, 6) };
  }, [mode, referenceDate]);

  const loadGrid = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const response = await fetchAdminAgendaGrid(
        startDate,
        endDate,
        previewAppointments,
      );
      setGrid(response);

      const clientIds: string[] = [];
      for (const day of response.days) {
        for (const apt of day.appointments) {
          if (apt.client_id) clientIds.push(apt.client_id);
        }
      }
      const nextAllergies = await fetchClientAllergyMap(clientIds);
      setAllergyMap(nextAllergies);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar a grade de horários.',
      );
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, previewAppointments]);

  useEffect(() => {
    void loadGrid();
  }, [loadGrid, refreshKey]);

  useEffect(() => {
    setMobileFocusIso('all');
  }, [startDate, mode]);

  const days = grid?.days ?? [];

  const summaryMetrics = useMemo(() => {
    let totalAppointments = 0;
    let totalWaitlist = 0;
    let totalAvailable = 0;
    let totalOccupied = 0;

    for (const day of days) {
      totalAppointments += day.appointments_count;
      totalWaitlist += day.waitlist_count;
      totalAvailable += day.available_minutes;
      totalOccupied += day.occupied_minutes;
    }

    const avgOccupancy =
      totalAvailable > 0
        ? Math.min(100, Math.round((totalOccupied / totalAvailable) * 100))
        : 0;

    return {
      totalAppointments,
      totalWaitlist,
      avgOccupancy,
    };
  }, [days]);

  const visibleMobileWeekDays = useMemo(() => {
    if (mobileFocusIso === 'all') return days;
    const filtered = days.filter((d) => d.date === mobileFocusIso);
    return filtered.length > 0 ? filtered : days;
  }, [days, mobileFocusIso]);

  const handleStep = (direction: -1 | 1) => {
    const delta = mode === 'grid_day' ? direction : direction * 7;
    onChangeReferenceDate(shiftIsoDateByDays(referenceDate, delta));
  };

  const computeActiveFreeWindows = (day: AgendaGridDay, minWindowMinutes: number) => {
    if (isStudioDateInPast(day.date, todayIso)) {
      return [];
    }
    if (evaluateWorkingDate(workingDaysConfig, day.date).isClosed) {
      return [];
    }
    const raw = computeFreeWindowsForDay({
      availabilityPeriods: day.availability_periods,
      blockedTimes: day.blocked_times,
      appointments: day.appointments,
      minWindowMinutes,
    });
    if (day.date === todayIso) {
      return raw.filter((win) => !isStudioSlotTimeInPast(day.date, win.endTime));
    }
    return raw;
  };

  const describeBlockedItem = (
    dayDate: string,
    blk: AgendaGridDay['blocked_times'][number],
  ) => {
    const title =
      blk.block_type === 'full_day'
        ? 'Dia Inteiro Bloqueado'
        : blk.block_type === 'period' && blk.period_name
          ? `Turno Bloqueado (${SERVICE_PERIOD_LABELS[blk.period_name]})`
          : 'Horário Bloqueado';
    const interval =
      blk.block_type === 'full_day'
        ? `Dia inteiro (${formatDateBR(dayDate)})`
        : blk.block_type === 'period' && blk.period_name
          ? `Turno da ${SERVICE_PERIOD_LABELS[blk.period_name].toLowerCase()} (${formatDateBR(dayDate)})`
          : `${blk.start_time ?? '--:--'} às ${blk.end_time ?? '--:--'} (${formatDateBR(dayDate)})`;
    return {
      date: dayDate,
      title,
      interval,
      reason: blk.reason?.trim() || 'Indisponível na agenda do estúdio',
    };
  };

  const renderDayDetail = (day: AgendaGridDay) => {
    const isPastDay = isStudioDateInPast(day.date, todayIso);
    const workingEval = evaluateWorkingDate(workingDaysConfig, day.date);
    const isClosedWeekday = workingEval.isClosed;
    const freeWindows = computeActiveFreeWindows(day, 30);
    const isToday = day.date === todayIso;
    const weekday = WEEKDAY_SHORT_PT[day.day_of_week] ?? '';

    return (
      <div
        key={day.date}
        data-testid={`agenda-grid-day-detail-${day.date}`}
        className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:p-4"
      >
        {/* Cabeçalho de ocupação e lista de espera do dia */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 ${
            isToday
              ? 'border-mq-gold/60 bg-mq-black'
              : 'border-mq-border bg-mq-black/80'
          }`}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-mq-gold">
                {weekday}
              </span>
              <span className="font-mono text-sm font-semibold text-mq-white tabular-nums">
                {formatDateBR(day.date)}
              </span>
              {isToday && (
                <span className="rounded bg-mq-gold px-1.5 py-0.5 text-[9px] font-bold uppercase text-mq-black">
                  Hoje
                </span>
              )}
              {isClosedWeekday && (
                <span
                  data-testid={`grid-day-working-closed-${day.date}`}
                  className="rounded border border-zinc-500/60 bg-zinc-900 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-zinc-300"
                >
                  Fechado
                </span>
              )}
              {isPastDay && (
                <span
                  data-testid={`grid-day-closed-${day.date}`}
                  className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[9px] font-semibold uppercase text-mq-muted"
                >
                  Data encerrada
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-mq-muted">
              {day.appointments_count}{' '}
              {day.appointments_count === 1 ? 'atendimento' : 'atendimentos'}
              {isPastDay
                ? ' · Somente histórico'
                : isClosedWeekday
                  ? ' · Dia fechado para novos agendamentos'
                  : ` · ${freeWindows.length} ${freeWindows.length === 1 ? 'janela livre' : 'janelas livres'}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {day.waitlist_count > 0 && (
              <span
                data-testid={`grid-waitlist-badge-${day.date}`}
                className="inline-flex items-center gap-1 rounded-md border border-mq-gold/50 bg-mq-gold/10 px-2.5 py-1 text-[11px] font-semibold text-mq-gold"
              >
                <Users size={12} aria-hidden="true" />
                <span>{day.waitlist_count} na espera</span>
              </span>
            )}

            <div className="min-w-[132px] rounded-lg border border-mq-border bg-mq-charcoal px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="text-mq-muted">Ocupação</span>
                <span
                  data-testid={`grid-occupancy-label-${day.date}`}
                  className="font-mono font-semibold text-mq-gold tabular-nums"
                >
                  {formatOccupancyLabel(day.occupancy_percent)}
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-mq-black">
                <div
                  className={`h-full rounded-full transition-all ${occupancyBarColor(day.occupancy_percent)}`}
                  style={{ width: `${Math.min(100, Math.max(0, day.occupancy_percent))}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Grade em 2 colunas no Desktop (Atendimentos + Janelas Livres/Bloqueios) */}
        <div
          className={`grid min-h-0 flex-1 gap-3 ${
            isDesktop ? 'grid-cols-12' : 'grid-cols-1'
          }`}
        >
          {/* Coluna Esquerda: Atendimentos Ocupados */}
          <section
            aria-label="Atendimentos agendados no dia"
            className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-black/75 ${
              isDesktop ? 'col-span-7' : ''
            }`}
          >
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border px-3 py-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-mq-gold">
                Atendimentos Agendados ({day.appointments.length})
              </h3>
              <span className="font-mono text-[10px] text-mq-muted tabular-nums">
                {day.occupied_minutes} min ocupados
              </span>
            </header>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
              {day.appointments.length === 0 ? (
                <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center text-center">
                  <p className="text-xs font-medium text-mq-white">
                    Nenhum atendimento marcado para este dia.
                  </p>
                  <p className="mt-0.5 text-[11px] text-mq-muted">
                    Clique em qualquer janela livre ao lado para agendar em 1 toque.
                  </p>
                </div>
              ) : (
                day.appointments.map((apt) => {
                  const allergy = apt.client_id
                    ? allergyMap.get(apt.client_id)
                    : undefined;
                  return (
                    <button
                      key={apt.id}
                      type="button"
                      data-testid={`grid-appointment-card-${apt.id}`}
                      onClick={() => onSelectAppointment(apt, day.date)}
                      className="w-full shrink-0 rounded-xl border border-mq-border bg-mq-charcoal p-3 text-left transition-colors hover:border-mq-gold/65"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-mq-gold tabular-nums">
                              {apt.start_time}–{apt.end_time}
                            </span>
                            <span className="font-mono text-[10px] text-mq-muted">
                              ({formatDuration(apt.duration_minutes)})
                            </span>
                            {renderAttendanceBadge(apt.attendance_status)}
                            {apt.rescheduled_from_id && (
                              <span
                                data-testid={`grid-rescheduled-badge-${apt.id}`}
                                className="inline-flex items-center gap-1 rounded border border-sky-400/45 bg-sky-950/40 px-2 py-0.5 text-[10px] font-semibold text-sky-200"
                              >
                                <CalendarClock size={11} aria-hidden="true" />
                                <span>Reagendado</span>
                              </span>
                            )}
                          </div>
                          {apt.rescheduled_from_id &&
                            apt.previous_appointment_date &&
                            apt.previous_start_time && (
                              <p className="mt-1 font-mono text-[10px] text-sky-200/90 tabular-nums">
                                Antes: {formatDateBR(apt.previous_appointment_date)} às{' '}
                                {apt.previous_start_time.slice(0, 5)}
                              </p>
                            )}
                          <p className="mt-1 truncate text-sm font-semibold text-mq-white">
                            {apt.client_name}
                          </p>
                          <p className="truncate text-xs text-mq-muted">
                            {apt.service_name}
                            {apt.booking_code ? ` · ${apt.booking_code}` : ''}
                          </p>
                        </div>

                        <span className="shrink-0 font-mono text-xs font-semibold text-mq-gold tabular-nums">
                          {formatPriceBRL(apt.price)}
                        </span>
                      </div>

                      {allergy && (
                        <div
                          data-testid={`grid-allergy-badge-${apt.id}`}
                          className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-950/35 px-2.5 py-1.5 text-[11px] text-amber-200"
                        >
                          <AlertTriangle
                            size={13}
                            className="mt-0.5 shrink-0 text-amber-300"
                            aria-hidden="true"
                          />
                          <span className="line-clamp-2">
                            <strong className="font-semibold text-amber-100">
                              Alergia / Sensibilidade:
                            </strong>{' '}
                            {allergy}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* Coluna Direita: Janelas Livres Clicáveis + Bloqueios */}
          <section
            aria-label="Janelas livres e bloqueios"
            className={`flex min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-black/75 ${
              isDesktop ? 'col-span-5' : ''
            }`}
          >
            <header className="flex shrink-0 items-center justify-between border-b border-mq-border px-3 py-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-mq-gold">
                Janelas Livres ({freeWindows.length})
              </h3>
              <span className="text-[10px] text-mq-muted">
                Clique para agendar
              </span>
            </header>

            <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-2 p-2.5">
              {day.blocked_times.length > 0 && (
                <div className="space-y-1.5">
                  {day.blocked_times.map((blk) => {
                    const details = describeBlockedItem(day.date, blk);
                    return (
                      <button
                        key={blk.id}
                        type="button"
                        data-testid={`grid-blocked-btn-${blk.id}`}
                        onClick={() => setInspectedGridBlock(details)}
                        className="flex w-full items-start gap-2 rounded-lg border border-red-500/70 bg-red-950/60 px-2.5 py-2 text-left text-[11px] text-red-200 transition-colors hover:border-red-400 hover:bg-red-950/80"
                      >
                        <Lock
                          size={13}
                          className="mt-0.5 shrink-0 text-red-300"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-red-100">
                            {blk.block_type === 'full_day'
                              ? 'Dia inteiro bloqueado'
                              : blk.block_type === 'period' && blk.period_name
                                ? `Turno bloqueado: ${SERVICE_PERIOD_LABELS[blk.period_name]}`
                                : `Bloqueio ${blk.start_time ?? ''}–${blk.end_time ?? ''}`}
                          </p>
                          {blk.reason && (
                            <p className="truncate text-[10px] text-red-200/85">
                              {blk.reason}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {inspectedGridBlock && inspectedGridBlock.date === day.date && (
                <div
                  data-testid="grid-blocked-detail-panel"
                  className="rounded-lg border border-red-500/75 bg-red-950/70 p-2.5 text-[11px] text-red-100"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold uppercase tracking-wide text-red-200">
                        {inspectedGridBlock.title}
                      </p>
                      <p className="mt-1 text-red-100/95">
                        <strong className="font-semibold text-white">Intervalo:</strong>{' '}
                        {inspectedGridBlock.interval}
                      </p>
                      <p className="mt-0.5 text-red-100/95">
                        <strong className="font-semibold text-white">Motivo:</strong>{' '}
                        {inspectedGridBlock.reason}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInspectedGridBlock(null)}
                      aria-label="Fechar detalhes do bloqueio"
                      className="rounded p-0.5 text-red-200 hover:bg-red-900/60 hover:text-white"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {isPastDay ? (
                <div
                  data-testid={`grid-day-closed-notice-${day.date}`}
                  className="flex min-h-[100px] flex-1 items-center justify-center rounded-lg border border-dashed border-mq-border p-3 text-center"
                >
                  <p className="text-xs text-mq-muted">
                    Data encerrada. Não há horários livres disponíveis para agendamento retroativo.
                  </p>
                </div>
              ) : isClosedWeekday ? (
                <div
                  data-testid={`grid-day-working-closed-notice-${day.date}`}
                  className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-amber-400/45 bg-amber-950/20 p-3 text-center"
                >
                  <p className="text-xs font-semibold text-amber-200">
                    {workingEval.fullDayLabel} — Fechado
                  </p>
                  <p className="text-[11px] leading-relaxed text-mq-muted">
                    {workingEval.warningMessage}
                  </p>
                  {onOpenWorkingDays && (
                    <button
                      type="button"
                      onClick={onOpenWorkingDays}
                      className="inline-flex h-8 items-center rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                    >
                      Alterar em Dias de Atendimento
                    </button>
                  )}
                </div>
              ) : freeWindows.length === 0 ? (
                <div className="flex min-h-[100px] flex-1 items-center justify-center rounded-lg border border-dashed border-mq-border p-3 text-center">
                  <p className="text-xs text-mq-muted">
                    {day.availability_periods.length === 0
                      ? 'Estúdio fechado neste dia da semana.'
                      : 'Sem janelas livres disponíveis neste dia.'}
                  </p>
                </div>
              ) : (
                freeWindows.map((win) => (
                  <button
                    key={`${win.period}-${win.startTime}-${win.endTime}`}
                    type="button"
                    data-testid={`grid-free-slot-${day.date}-${win.startTime}`}
                    onClick={() =>
                      onQuickBookSlot({
                        date: day.date,
                        startTime: win.startTime,
                      })
                    }
                    className="flex w-full shrink-0 items-center justify-between gap-2 rounded-lg border border-dashed border-mq-gold/45 bg-mq-charcoal/80 px-3 py-2.5 text-left transition-colors hover:border-mq-gold hover:bg-mq-gold/10"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-semibold text-mq-white tabular-nums">
                        {win.startTime}–{win.endTime}
                      </p>
                      <p className="text-[10px] text-mq-muted">
                        {SERVICE_PERIOD_LABELS[win.period]} ·{' '}
                        {formatDuration(win.durationMinutes)} livre
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-mq-gold px-2 py-1 text-[10px] font-bold text-mq-black">
                      <Plus size={11} aria-hidden="true" />
                      <span>Agendar</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid={
        mode === 'grid_day'
          ? 'admin-agenda-grid-day-view'
          : 'admin-agenda-grid-week-view'
      }
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Barra de navegação e KPIs da Grade */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-mq-border bg-mq-black/80 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="grid-prev-btn"
            aria-label={mode === 'grid_day' ? 'Dia anterior' : 'Semana anterior'}
            onClick={() => handleStep(-1)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="grid-next-btn"
            aria-label={mode === 'grid_day' ? 'Próximo dia' : 'Próxima semana'}
            onClick={() => handleStep(1)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-white transition-colors hover:border-mq-gold hover:text-mq-gold"
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
          {referenceDate !== todayIso && (
            <button
              type="button"
              data-testid="grid-today-btn"
              onClick={() => onChangeReferenceDate(todayIso)}
              className="inline-flex h-8 items-center rounded-lg border border-mq-gold/55 bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-gold hover:bg-mq-gold hover:text-mq-black whitespace-nowrap"
            >
              Hoje
            </button>
          )}
        </div>

        <div className="min-w-0 text-center">
          <p
            data-testid="grid-range-label"
            className="truncate font-mono text-xs font-semibold text-mq-white tabular-nums"
          >
            {mode === 'grid_day'
              ? formatDateBR(startDate)
              : `${formatShortDayMonth(startDate)} – ${formatShortDayMonth(endDate)}`}
          </p>
          <p className="truncate font-mono text-[10px] text-mq-gold tabular-nums">
            {summaryMetrics.totalAppointments} agend. ·{' '}
            {formatOccupancyLabel(summaryMetrics.avgOccupancy)}
            {summaryMetrics.totalWaitlist > 0
              ? ` · ${summaryMetrics.totalWaitlist} na espera`
              : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void loadGrid();
          }}
          disabled={loading}
          aria-label="Atualizar grade da agenda"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold disabled:opacity-50"
        >
          <RefreshCw
            size={13}
            className={loading ? 'animate-spin text-mq-gold' : ''}
            aria-hidden="true"
          />
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="m-3 shrink-0 rounded-lg border border-red-400/50 bg-red-950/40 px-3 py-2 text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 p-6 text-xs text-mq-muted">
          <Loader2 size={16} className="animate-spin text-mq-gold" aria-hidden="true" />
          <span>Calculando grade, ocupação e janelas livres...</span>
        </div>
      ) : mode === 'grid_day' ? (
        days[0] ? (
          <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col">
            {renderDayDetail(days[0])}
          </div>
        ) : null
      ) : isDesktop ? (
        /* GRADE SEMANAL DESKTOP: 7 colunas lado a lado com rolagem interna isolada por dia */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="grid min-h-0 flex-1 grid-cols-7 gap-2 overflow-hidden p-2.5">
            {days.map((day) => {
              const isToday = day.date === todayIso;
              const isPastDay = isStudioDateInPast(day.date, todayIso);
              const isClosedWeekday = evaluateWorkingDate(
                workingDaysConfig,
                day.date,
              ).isClosed;
              const weekday = WEEKDAY_SHORT_PT[day.day_of_week] ?? '';
              const freeWindows = computeActiveFreeWindows(day, 45);

              return (
                <section
                  key={day.date}
                  data-testid={`grid-week-col-${day.date}`}
                  data-closed-weekday={isClosedWeekday ? 'true' : 'false'}
                  className={`flex min-h-0 flex-col overflow-hidden rounded-xl border p-2 ${
                    isToday
                      ? 'border-mq-gold/70 bg-mq-black'
                      : isClosedWeekday || isPastDay
                        ? 'border-mq-border/60 bg-mq-black/40 opacity-85'
                        : 'border-mq-border bg-mq-black/65'
                  }`}
                >
                  <header className="mb-1.5 shrink-0 border-b border-mq-border pb-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="flex items-center gap-1 text-[10px] font-bold uppercase text-mq-gold">
                        <span>{weekday}</span>
                        {isToday && (
                          <span className="rounded bg-mq-gold px-1 py-0.5 text-[8px] font-bold text-mq-black">
                            HOJE
                          </span>
                        )}
                        {isClosedWeekday && (
                          <span className="rounded border border-zinc-500/60 bg-zinc-900 px-1 py-0.5 text-[8px] font-semibold text-zinc-300">
                            Fechado
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[11px] font-bold text-mq-white tabular-nums">
                        {formatShortDayMonth(day.date)}
                      </span>
                    </div>

                    {/* Barra de ocupação diária */}
                    <div className="mt-1.5">
                      <div className="flex items-center justify-between text-[9px]">
                        <span
                          data-testid={`grid-occupancy-label-${day.date}`}
                          className="font-mono font-semibold text-mq-gold tabular-nums"
                        >
                          {formatOccupancyLabel(day.occupancy_percent)}
                        </span>
                        {day.waitlist_count > 0 && (
                          <span
                            data-testid={`grid-waitlist-badge-${day.date}`}
                            className="rounded border border-mq-gold/45 bg-mq-gold/10 px-1 py-0.5 font-mono text-[9px] font-semibold text-mq-gold"
                          >
                            {day.waitlist_count} esp.
                          </span>
                        )}
                      </div>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-mq-charcoal">
                        <div
                          className={`h-full rounded-full ${occupancyBarColor(day.occupancy_percent)}`}
                          style={{
                            width: `${Math.min(100, Math.max(0, day.occupancy_percent))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </header>

                  <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col gap-1.5">
                    {day.blocked_times.map((blk) => (
                      <button
                        key={blk.id}
                        type="button"
                        data-testid={`grid-blocked-btn-${blk.id}`}
                        onClick={() => setInspectedGridBlock(describeBlockedItem(day.date, blk))}
                        className="flex w-full shrink-0 items-center gap-1 rounded-md border border-red-500/70 bg-red-950/60 px-1.5 py-1 text-left text-[9px] font-semibold text-red-200 transition-colors hover:border-red-400"
                      >
                        <Lock size={9} className="shrink-0 text-red-300" aria-hidden="true" />
                        <span className="truncate">
                          {blk.block_type === 'full_day'
                            ? 'Dia bloqueado'
                            : blk.start_time && blk.end_time
                              ? `Bloq. ${blk.start_time}–${blk.end_time}`
                              : 'Turno bloqueado'}
                        </span>
                      </button>
                    ))}

                  {day.appointments.map((apt) => {
                    const allergy = apt.client_id
                      ? allergyMap.get(apt.client_id)
                      : undefined;
                    return (
                      <button
                        key={apt.id}
                        type="button"
                        data-testid={`grid-appointment-card-${apt.id}`}
                        onClick={() => onSelectAppointment(apt, day.date)}
                        className="w-full shrink-0 rounded-lg border border-mq-border bg-mq-charcoal p-1.5 text-left transition-colors hover:border-mq-gold/65"
                      >
                        <p className="font-mono text-[10px] font-bold text-mq-gold tabular-nums">
                          {apt.start_time}–{apt.end_time}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] font-semibold text-mq-white">
                          {apt.client_name}
                        </p>
                        <p className="truncate text-[9px] text-mq-muted">
                          {apt.service_name}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {renderAttendanceBadge(apt.attendance_status, true)}
                          {apt.rescheduled_from_id && (
                            <span
                              data-testid={`grid-rescheduled-badge-${apt.id}`}
                              title={
                                apt.previous_appointment_date &&
                                apt.previous_start_time
                                  ? `Antes: ${formatDateBR(apt.previous_appointment_date)} às ${apt.previous_start_time.slice(0, 5)}`
                                  : 'Atendimento reagendado'
                              }
                              className="inline-flex items-center gap-0.5 rounded border border-sky-400/45 bg-sky-950/40 px-1 py-0.5 text-[9px] font-semibold text-sky-200"
                            >
                              <CalendarClock size={9} aria-hidden="true" />
                              <span>Reagendado</span>
                            </span>
                          )}
                          {allergy && (
                            <span
                              data-testid={`grid-allergy-badge-${apt.id}`}
                              title={`Alergia / Sensibilidade: ${allergy}`}
                              className="inline-flex items-center gap-0.5 rounded border border-amber-400/55 bg-amber-950/45 px-1 py-0.5 text-[9px] font-semibold text-amber-200"
                            >
                              <AlertTriangle size={9} aria-hidden="true" />
                              <span>Alergia</span>
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {freeWindows.length > 0 ? (
                    <div className="space-y-1 pt-1">
                      {freeWindows.slice(0, 3).map((win) => (
                        <button
                          key={`${win.period}-${win.startTime}`}
                          type="button"
                          data-testid={`grid-free-slot-${day.date}-${win.startTime}`}
                          onClick={() =>
                            onQuickBookSlot({
                              date: day.date,
                              startTime: win.startTime,
                            })
                          }
                          className="flex w-full items-center justify-between gap-1 rounded-md border border-dashed border-mq-gold/40 bg-mq-black/70 px-1.5 py-1 text-[9px] font-semibold text-mq-gold transition-colors hover:border-mq-gold hover:bg-mq-gold/15"
                        >
                          <span className="truncate font-mono tabular-nums">
                            {win.startTime}–{win.endTime}
                          </span>
                          <Plus size={10} className="shrink-0" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  ) : isPastDay && day.appointments.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center">
                      <p
                        data-testid={`grid-day-closed-${day.date}`}
                        className="text-[10px] text-mq-muted/75"
                      >
                        Data encerrada
                      </p>
                    </div>
                  ) : day.appointments.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center">
                      <p className="text-[10px] text-mq-muted/70">Fechado</p>
                    </div>
                  ) : null}
                </div>
              </section>
            );
          })}
          </div>

          {inspectedGridBlock && (
            <div
              data-testid="grid-blocked-detail-panel"
              className="mx-2.5 mb-2.5 shrink-0 rounded-xl border border-red-500/75 bg-red-950/70 px-3 py-2 text-xs text-red-100"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <Lock size={14} className="mt-0.5 shrink-0 text-red-300" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-bold uppercase tracking-wide text-red-200">
                      {inspectedGridBlock.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-red-100/95">
                      <strong className="font-semibold text-white">Intervalo:</strong>{' '}
                      {inspectedGridBlock.interval} ·{' '}
                      <strong className="font-semibold text-white">Motivo:</strong>{' '}
                      {inspectedGridBlock.reason}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedGridBlock(null)}
                  aria-label="Fechar detalhes do bloqueio"
                  className="rounded p-0.5 text-red-200 hover:bg-red-900/60 hover:text-white"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* GRADE SEMANAL MOBILE: Faixa de 7 dias + cards verticais sem vazamento horizontal */
        <>
          <div className="grid shrink-0 grid-cols-7 gap-1 border-b border-mq-border bg-mq-black/60 px-2 py-1.5">
            {days.map((day) => {
              const focused = mobileFocusIso === day.date;
              const isToday = day.date === todayIso;
              const weekday = WEEKDAY_SHORT_PT[day.day_of_week] ?? '';
              return (
                <button
                  key={day.date}
                  type="button"
                  onClick={() =>
                    setMobileFocusIso((prev) =>
                      prev === day.date ? 'all' : day.date,
                    )
                  }
                  aria-pressed={focused}
                  className={`flex flex-col items-center justify-center rounded-lg border py-1 text-center transition-colors ${
                    focused
                      ? 'border-mq-gold bg-mq-gold text-mq-black'
                      : isToday
                        ? 'border-mq-gold/70 bg-mq-charcoal text-mq-white'
                        : 'border-mq-border bg-mq-charcoal/80 text-mq-white'
                  }`}
                >
                  <span
                    className={`text-[9px] font-semibold uppercase ${
                      focused
                        ? 'text-mq-black'
                        : isToday
                          ? 'text-mq-gold'
                          : 'text-mq-muted'
                    }`}
                  >
                    {weekday}
                  </span>
                  <span className="font-mono text-[11px] font-bold tabular-nums">
                    {day.date.slice(8, 10)}
                  </span>
                  <span
                    className={`font-mono text-[8px] font-bold tabular-nums ${
                      focused ? 'text-mq-black' : 'text-mq-gold'
                    }`}
                  >
                    {day.occupancy_percent}%
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2.5 p-2.5">
            {visibleMobileWeekDays.map((day) => {
              const isToday = day.date === todayIso;
              const isPastDay = isStudioDateInPast(day.date, todayIso);
              const weekday = WEEKDAY_SHORT_PT[day.day_of_week] ?? '';
              const freeWindows = computeActiveFreeWindows(day, 45);

              return (
                <section
                  key={day.date}
                  data-testid={`grid-mobile-day-${day.date}`}
                  className={`overflow-hidden rounded-xl border ${
                    isToday
                      ? 'border-mq-gold/70 bg-mq-black'
                      : 'border-mq-border bg-mq-black/80'
                  }`}
                >
                  <header className="flex items-center justify-between gap-2 border-b border-mq-border/70 bg-mq-charcoal/60 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-xs font-bold uppercase text-mq-gold">
                        {weekday}
                      </span>
                      <span className="font-mono text-xs font-semibold text-mq-white tabular-nums">
                        {formatShortDayMonth(day.date)}
                      </span>
                      {isPastDay && (
                        <span
                          data-testid={`grid-day-closed-${day.date}`}
                          className="rounded border border-mq-border bg-mq-black px-1.5 py-0.5 text-[9px] font-semibold text-mq-muted"
                        >
                          Data encerrada
                        </span>
                      )}
                      {day.waitlist_count > 0 && (
                        <span className="rounded border border-mq-gold/45 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-mq-gold">
                          {day.waitlist_count} na espera
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[10px] font-semibold text-mq-gold tabular-nums">
                      {formatOccupancyLabel(day.occupancy_percent)}
                    </span>
                  </header>

                  <div className="space-y-2 p-2.5">
                    {day.blocked_times.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {day.blocked_times.map((blk) => (
                          <button
                            key={blk.id}
                            type="button"
                            onClick={() =>
                              setInspectedGridBlock(describeBlockedItem(day.date, blk))
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-red-500/70 bg-red-950/60 px-2 py-1 text-[10px] font-semibold text-red-200"
                          >
                            <Lock size={10} className="text-red-300" aria-hidden="true" />
                            <span>
                              {blk.block_type === 'full_day'
                                ? 'Dia bloqueado'
                                : blk.start_time && blk.end_time
                                  ? `Bloq. ${blk.start_time}–${blk.end_time}`
                                  : 'Turno bloqueado'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {inspectedGridBlock && inspectedGridBlock.date === day.date && (
                      <div
                        data-testid="grid-blocked-detail-panel"
                        className="rounded-lg border border-red-500/75 bg-red-950/70 p-2 text-[11px] text-red-100"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-bold uppercase text-red-200">
                              {inspectedGridBlock.title}
                            </p>
                            <p className="mt-0.5 text-[10px]">
                              <strong className="text-white">Intervalo:</strong>{' '}
                              {inspectedGridBlock.interval}
                            </p>
                            <p className="text-[10px]">
                              <strong className="text-white">Motivo:</strong>{' '}
                              {inspectedGridBlock.reason}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setInspectedGridBlock(null)}
                            aria-label="Fechar detalhes do bloqueio"
                            className="rounded p-0.5 text-red-200"
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )}
                    {day.appointments.map((apt) => {
                      const allergy = apt.client_id
                        ? allergyMap.get(apt.client_id)
                        : undefined;
                      return (
                        <button
                          key={apt.id}
                          type="button"
                          onClick={() => onSelectAppointment(apt, day.date)}
                          className="w-full rounded-lg border border-mq-border bg-mq-charcoal p-2.5 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-bold text-mq-gold tabular-nums">
                              {apt.start_time}–{apt.end_time}
                            </span>
                            <span className="font-mono text-xs font-semibold text-mq-white tabular-nums">
                              {formatPriceBRL(apt.price)}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-semibold text-mq-white">
                            {apt.client_name} · {apt.service_name}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {renderAttendanceBadge(apt.attendance_status, true)}
                            {apt.rescheduled_from_id && (
                              <span
                                data-testid={`grid-rescheduled-badge-${apt.id}`}
                                className="inline-flex items-center gap-1 rounded border border-sky-400/45 bg-sky-950/40 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200"
                              >
                                <CalendarClock size={9} aria-hidden="true" />
                                <span>
                                  Reagendado
                                  {apt.previous_appointment_date &&
                                  apt.previous_start_time
                                    ? ` · Antes: ${formatDateBR(apt.previous_appointment_date)} ${apt.previous_start_time.slice(0, 5)}`
                                    : ''}
                                </span>
                              </span>
                            )}
                            {allergy && (
                              <span
                                title={`Alergia / Sensibilidade: ${allergy}`}
                                className="inline-flex items-center gap-1 rounded border border-amber-400/55 bg-amber-950/45 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
                              >
                                <AlertTriangle size={9} aria-hidden="true" />
                                <span>Alergia</span>
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}

                    {freeWindows.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {freeWindows.slice(0, 3).map((win) => (
                          <button
                            key={`${win.period}-${win.startTime}`}
                            type="button"
                            data-testid={`grid-free-slot-${day.date}-${win.startTime}`}
                            onClick={() =>
                              onQuickBookSlot({
                                date: day.date,
                                startTime: win.startTime,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-dashed border-mq-gold/50 bg-mq-black px-2 py-1 font-mono text-[10px] font-semibold text-mq-gold"
                          >
                            <Plus size={10} aria-hidden="true" />
                            <span>
                              Livre {win.startTime}–{win.endTime}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
