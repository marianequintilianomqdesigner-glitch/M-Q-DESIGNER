import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
} from 'lucide-react';
import {
  APPOINTMENT_STATUS_LABELS,
  formatDateBR,
  formatTimeShort,
  getLocalIsoDate,
  isOccupyingAppointmentStatus,
  isValidIsoDate,
  type AppointmentRecord,
  type BlockedTimeRecord,
} from '../../utils/scheduling';
import { SERVICE_PERIOD_LABELS } from '../../utils/catalog';
import {
  filterActiveScheduleBlocks,
  getStudioTodayYmd,
} from '../../utils/scheduleBlockRules';
import { useWorkingDaysConfig } from '../../hooks/useWorkingDaysConfig';
import type { WorkingDaysConfigData } from '../../utils/workingDays';
import { evaluateWorkingDate } from '../../utils/workingDaysRules';

interface AdminBookingCalendarPanelProps {
  readonly selectedDate: string;
  readonly appointments: readonly AppointmentRecord[];
  readonly blocks?: readonly BlockedTimeRecord[];
  readonly workingDaysConfig?: WorkingDaysConfigData;
  readonly excludeAppointmentId?: string | null;
  readonly conflictingIds?: ReadonlySet<string>;
  readonly onSelectDate: (isoDate: string) => void;
  readonly onPickStartAfter?: (endTimeHHMM: string) => void;
  readonly onOpenWorkingDays?: () => void;
}

const WEEKDAY_HEADERS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;

const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

function parseMonthYear(isoDate: string): { year: number; monthIndex: number } {
  if (isValidIsoDate(isoDate)) {
    const [y, m] = isoDate.split('-').map(Number);
    return { year: y, monthIndex: m - 1 };
  }
  const fallback = getLocalIsoDate();
  const [y, m] = fallback.split('-').map(Number);
  return { year: y, monthIndex: m - 1 };
}

function toIso(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function AdminBookingCalendarPanel({
  selectedDate,
  appointments,
  blocks = [],
  workingDaysConfig: workingDaysConfigProp,
  excludeAppointmentId = null,
  conflictingIds,
  onSelectDate,
  onPickStartAfter,
  onOpenWorkingDays,
}: AdminBookingCalendarPanelProps) {
  const { config: hookWorkingDaysConfig } = useWorkingDaysConfig();
  const workingDaysConfig = workingDaysConfigProp ?? hookWorkingDaysConfig;
  const initialMonth = useMemo(() => parseMonthYear(selectedDate), [selectedDate]);
  const [viewYear, setViewYear] = useState<number>(initialMonth.year);
  const [viewMonth, setViewMonth] = useState<number>(initialMonth.monthIndex);
  const [inspectedBlock, setInspectedBlock] = useState<BlockedTimeRecord | null>(
    null,
  );

  useEffect(() => {
    const parsed = parseMonthYear(selectedDate);
    setViewYear(parsed.year);
    setViewMonth(parsed.monthIndex);
    setInspectedBlock(null);
  }, [selectedDate]);

  const todayIso = useMemo(() => getStudioTodayYmd(), []);

  const activeBlocks = useMemo(
    () => filterActiveScheduleBlocks(blocks, todayIso),
    [blocks, todayIso],
  );

  // Mapa de agendamentos ativos por data (YYYY-MM-DD)
  const activeByDate = useMemo(() => {
    const map = new Map<string, AppointmentRecord[]>();
    for (const apt of appointments) {
      if (excludeAppointmentId && apt.id === excludeAppointmentId) continue;
      if (!isOccupyingAppointmentStatus(apt.status)) continue;
      const list = map.get(apt.scheduledDate) ?? [];
      list.push(apt);
      map.set(apt.scheduledDate, list);
    }
    for (const [, list] of map) {
      list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return map;
  }, [appointments, excludeAppointmentId]);

  const calendarCells = useMemo(() => {
    const firstDow = new Date(Date.UTC(viewYear, viewMonth, 1, 12, 0, 0)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0, 12, 0, 0)).getUTCDate();
    const cells: (number | null)[] = [];
    for (let i = 0; i < firstDow; i += 1) cells.push(null);
    for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [viewYear, viewMonth]);

  const selectedDayAppointments = useMemo(
    () => activeByDate.get(selectedDate) ?? [],
    [activeByDate, selectedDate],
  );

  const selectedDayBlocks = useMemo(
    () =>
      activeBlocks.filter(
        (b) => selectedDate >= b.startDate && selectedDate <= b.endDate,
      ),
    [activeBlocks, selectedDate],
  );

  const fullDayBlock = useMemo(
    () => selectedDayBlocks.find((b) => b.blockType === 'full_day') ?? null,
    [selectedDayBlocks],
  );

  const selectedDateEval = useMemo(
    () => evaluateWorkingDate(workingDaysConfig, selectedDate),
    [workingDaysConfig, selectedDate],
  );

  const isDateBlocked = (iso: string): boolean =>
    activeBlocks.some((b) => iso >= b.startDate && iso <= b.endDate);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  return (
    <div
      data-testid="admin-booking-calendar-panel"
      className="grid grid-cols-1 gap-3 rounded-xl border border-mq-border bg-mq-black/80 p-3 md:grid-cols-12"
    >
      {/* Calendário mensal interativo com dias ocupados em vermelho */}
      <div className="md:col-span-6">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <CalendarDays size={14} className="text-mq-gold" aria-hidden="true" />
            <span className="text-xs font-semibold text-mq-white">
              {MONTH_NAMES[viewMonth]} {viewYear}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={goPrevMonth}
              aria-label="Mês anterior"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold"
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={goNextMonth}
              aria-label="Próximo mês"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold hover:text-mq-gold"
            >
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-mq-muted">
          {WEEKDAY_HEADERS.map((wd) => (
            <span key={wd} className="py-0.5">
              {wd}
            </span>
          ))}
        </div>

        <div className="mt-1 grid grid-cols-7 gap-1">
          {calendarCells.map((day, idx) => {
            if (day === null) {
              return <span key={`empty-${idx}`} className="h-7" aria-hidden="true" />;
            }
            const iso = toIso(viewYear, viewMonth, day);
            const bookedCount = activeByDate.get(iso)?.length ?? 0;
            const hasBookings = bookedCount > 0;
            const hasBlock = isDateBlocked(iso);
            const isClosedWeekday = evaluateWorkingDate(
              workingDaysConfig,
              iso,
            ).isClosed;
            const isSelected = iso === selectedDate;
            const isToday = iso === todayIso;
            const isPast = iso < todayIso;

            return (
              <button
                key={iso}
                type="button"
                data-testid={
                  isClosedWeekday
                    ? 'calendar-closed-weekday'
                    : hasBlock
                      ? 'calendar-blocked-day'
                      : hasBookings
                        ? 'calendar-booked-day'
                        : 'calendar-free-day'
                }
                data-date={iso}
                data-booked={hasBookings ? 'true' : 'false'}
                data-blocked={hasBlock ? 'true' : 'false'}
                data-closed-weekday={isClosedWeekday ? 'true' : 'false'}
                title={
                  isClosedWeekday
                    ? 'Fechado — dia da semana sem atendimento'
                    : undefined
                }
                aria-pressed={isSelected}
                aria-label={`${formatDateBR(iso)}${
                  isClosedWeekday
                    ? ', fechado para agendamentos'
                    : hasBlock
                      ? ', com bloqueio'
                      : hasBookings
                        ? `, ${bookedCount} agendamento${bookedCount > 1 ? 's' : ''}`
                        : ', livre'
                }`}
                onClick={() => onSelectDate(iso)}
                className={`relative flex h-7 w-full items-center justify-center rounded-md border font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                  isPast && !isSelected ? 'opacity-45' : ''
                } ${
                  isClosedWeekday && !hasBookings
                    ? isSelected
                      ? 'border-zinc-400 bg-zinc-700 text-zinc-100 ring-2 ring-mq-gold/70'
                      : 'border-mq-border/40 bg-mq-black/70 text-mq-muted/55 opacity-60 hover:border-zinc-500 hover:text-zinc-200'
                    : hasBlock
                      ? isSelected
                        ? 'border-red-400 bg-red-600/90 text-white ring-2 ring-[#D4AF55]/80'
                        : 'border-red-500/80 bg-red-950/85 text-red-200 hover:border-red-400 hover:bg-red-900/85'
                      : hasBookings
                        ? isSelected
                          ? 'border-mq-gold bg-red-600/85 text-white ring-2 ring-mq-gold/80'
                          : 'border-red-500/70 bg-red-950/75 text-red-200 hover:border-red-400 hover:bg-red-900/80'
                        : isSelected
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : isToday
                            ? 'border-mq-gold/55 bg-mq-charcoal text-mq-gold hover:border-mq-gold'
                            : 'border-mq-border/70 bg-mq-charcoal/70 text-mq-white hover:border-mq-gold/60 hover:text-mq-gold'
                }`}
              >
                <span className={isClosedWeekday && !hasBookings ? 'line-through decoration-mq-muted/60' : ''}>
                  {day}
                </span>
                {(hasBookings || hasBlock) && (
                  <span
                    aria-hidden="true"
                    className={`absolute right-0.5 bottom-0.5 h-1.5 w-1.5 rounded-full ${
                      hasBlock ? 'bg-red-400' : 'bg-red-300'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-3 text-[10px] text-mq-muted">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-xs border border-red-500/80 bg-red-900/80" />
            Bloqueado ou ocupado
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-xs border border-mq-border/60 bg-mq-black opacity-60" />
            Fechado
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-xs border border-mq-gold bg-mq-gold" />
            Selecionado
          </span>
        </div>
      </div>

      {/* Lista compacta dos horários já marcados na data selecionada */}
      <div className="flex min-h-0 flex-col border-t border-mq-border/70 pt-2.5 md:col-span-6 md:border-t-0 md:border-l md:pt-0 md:pl-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
            <Clock size={13} className="text-mq-gold" aria-hidden="true" />
            <span>Agenda de {formatDateBR(selectedDate)}</span>
          </span>
          <span
            className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
              selectedDateEval.isClosed
                ? 'border border-zinc-500/60 bg-zinc-900 text-zinc-300'
                : selectedDayAppointments.length > 0
                  ? 'border border-red-500/45 bg-red-950/50 text-red-200'
                  : 'border border-emerald-500/35 bg-emerald-950/40 text-emerald-300'
            }`}
          >
            {selectedDateEval.isClosed
              ? selectedDayAppointments.length > 0
                ? `Fechado · ${selectedDayAppointments.length} marc.`
                : 'Fechado'
              : selectedDayAppointments.length > 0
                ? `${selectedDayAppointments.length} marcado${selectedDayAppointments.length > 1 ? 's' : ''}`
                : 'Dia livre'}
          </span>
        </div>

        <div
          data-testid="selected-date-appointments-list"
          className="mt-2 space-y-1.5"
        >
          {selectedDateEval.isClosed && (
            <div
              data-testid="calendar-closed-weekday-notice"
              className="rounded-lg border border-amber-400/50 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-100"
            >
              <p className="font-semibold text-amber-200">
                {selectedDateEval.fullDayLabel} — Fechado
              </p>
              <p className="mt-0.5 leading-relaxed text-amber-100/90">
                {selectedDateEval.warningMessage}
              </p>
              {onOpenWorkingDays && (
                <button
                  type="button"
                  onClick={onOpenWorkingDays}
                  className="mt-1.5 inline-flex items-center text-[11px] font-semibold text-mq-gold underline hover:opacity-85"
                >
                  Alterar em Dias de Atendimento
                </button>
              )}
            </div>
          )}

          {selectedDayBlocks.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap gap-1.5">
                {selectedDayBlocks.map((blk) => {
                  const isActiveBlock = inspectedBlock?.id === blk.id;
                  const label =
                    blk.blockType === 'full_day'
                      ? 'Dia Inteiro Bloqueado'
                      : blk.blockType === 'period' && blk.periodName
                        ? `Bloqueado · ${SERVICE_PERIOD_LABELS[blk.periodName]}`
                        : `Bloqueado · ${formatTimeShort(blk.startTime ?? '')} às ${formatTimeShort(blk.endTime ?? '')}`;
                  return (
                    <button
                      key={blk.id}
                      type="button"
                      data-testid={`modal-blocked-slot-${blk.id}`}
                      onClick={() =>
                        setInspectedBlock((prev) =>
                          prev?.id === blk.id ? null : blk,
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        isActiveBlock
                          ? 'border-red-400 bg-red-600/80 text-white'
                          : 'border-red-500/70 bg-red-950/60 text-red-200 hover:border-red-400'
                      }`}
                    >
                      <Lock size={11} className="shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              {(inspectedBlock ?? fullDayBlock) && (() => {
                const target = inspectedBlock ?? fullDayBlock!;
                const intervalLabel =
                  target.blockType === 'full_day'
                    ? 'Dia inteiro'
                    : target.blockType === 'period' && target.periodName
                      ? `Turno ${SERVICE_PERIOD_LABELS[target.periodName]}`
                      : `${formatTimeShort(target.startTime ?? '')} às ${formatTimeShort(target.endTime ?? '')}`;
                return (
                  <div
                    role="status"
                    data-testid="modal-blocked-detail-panel"
                    className="rounded-lg border border-red-500/70 bg-red-950/60 px-3 py-2 text-[11px] text-red-100"
                  >
                    <p className="flex items-center gap-1.5 font-semibold text-red-200">
                      <Lock size={12} className="shrink-0 text-red-400" aria-hidden="true" />
                      <span>
                        {target.blockType === 'full_day'
                          ? 'Dia Inteiro Bloqueado'
                          : 'Horário Bloqueado'}
                      </span>
                    </p>
                    <p className="mt-1 text-red-100/90">
                      <strong className="text-red-200">Intervalo:</strong>{' '}
                      {intervalLabel}
                    </p>
                    <p className="mt-0.5 text-red-100/90">
                      <strong className="text-red-200">Motivo:</strong>{' '}
                      {target.reason?.trim() || 'Indisponível na agenda do estúdio'}
                    </p>
                  </div>
                );
              })()}
            </div>
          )}

          {selectedDayAppointments.length === 0 ? (
            selectedDayBlocks.length === 0 && !selectedDateEval.isClosed ? (
              <div className="flex h-full min-h-24 flex-col items-center justify-center rounded-lg border border-dashed border-mq-border/80 bg-mq-charcoal/40 px-3 py-4 text-center">
                <p className="text-xs font-medium text-mq-white">
                  Nenhum agendamento nesta data
                </p>
                <p className="mt-0.5 text-[11px] text-mq-muted">
                  Todos os turnos configurados estão livres para marcação.
                </p>
              </div>
            ) : null
          ) : (
            selectedDayAppointments.map((apt) => {
              const isConflict = conflictingIds?.has(apt.id) ?? false;
              const startLabel = formatTimeShort(apt.startTime);
              const endLabel = formatTimeShort(apt.endTime);

              return (
                <div
                  key={apt.id}
                  data-testid="modal-day-appointment-item"
                  data-conflict={isConflict ? 'true' : 'false'}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                    isConflict
                      ? 'border-red-500 bg-red-950/60 text-red-100'
                      : 'border-mq-border bg-mq-charcoal/80 text-mq-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1 font-mono font-semibold tabular-nums ${
                        isConflict ? 'text-red-300' : 'text-mq-gold'
                      }`}
                    >
                      {isConflict && (
                        <AlertTriangle size={11} className="shrink-0 text-red-400" aria-hidden="true" />
                      )}
                      {startLabel}–{endLabel}
                    </span>
                    <span className="truncate text-[10px] text-mq-muted">
                      {APPOINTMENT_STATUS_LABELS[apt.status]}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p className="truncate text-[11px] text-mq-white/90">
                      <span className="font-medium">{apt.clientName ?? 'Cliente'}</span>
                      <span className="text-mq-muted"> · {apt.serviceName}</span>
                    </p>
                    {onPickStartAfter && (
                      <button
                        type="button"
                        onClick={() => onPickStartAfter(endLabel)}
                        className="shrink-0 rounded border border-mq-gold/45 bg-mq-black px-1.5 py-0.5 font-mono text-[10px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                        title={`Iniciar próximo atendimento imediatamente às ${endLabel}`}
                      >
                        Após {endLabel}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
