import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import { upsertAdminGoalRpc } from '../../services/clientExperienceService';
import {
  fetchAdminMonthlyGoals,
  saveAdminMonthlyGoal,
} from '../../services/loyaltyAdminService';
import { formatPriceBRL } from '../../utils/catalog';
import {
  formatMonthKeyLabelPT,
  type BusinessGoalRecord,
  type MonthlyGoalProgressSummary,
} from '../../utils/loyaltyCampaigns';
import { getManausIsoDate } from '../../utils/scheduling';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { CardsGridSkeleton } from '../ui/ScreenSkeleton';

interface CachedGoalsData {
  readonly goals: BusinessGoalRecord[];
  readonly progress: MonthlyGoalProgressSummary | null;
  readonly revenueGoalInput: string;
  readonly appointmentsGoalInput: string;
  readonly notesInput: string;
}

interface AdminGoalsViewProps {
  readonly sessionToken?: string | null;
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) return getManausIsoDate().slice(0, 7);
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const dt = new Date(Date.UTC(year, month + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function AdminGoalsView({ sessionToken = null }: AdminGoalsViewProps) {
  const [monthKey, setMonthKey] = useState<string>(() =>
    getManausIsoDate().slice(0, 7),
  );
  const initialCached = getSmartCacheEntry<CachedGoalsData>(
    `admin:goals:${monthKey}`,
  );
  const [loading, setLoading] = useState(() => !initialCached);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [goals, setGoals] = useState<BusinessGoalRecord[]>(
    () => initialCached?.data.goals ?? [],
  );
  const [progress, setProgress] = useState<MonthlyGoalProgressSummary | null>(
    () => initialCached?.data.progress ?? null,
  );

  const [revenueGoalInput, setRevenueGoalInput] = useState(
    () => initialCached?.data.revenueGoalInput ?? '',
  );
  const [appointmentsGoalInput, setAppointmentsGoalInput] = useState(
    () => initialCached?.data.appointmentsGoalInput ?? '',
  );
  const [notesInput, setNotesInput] = useState(
    () => initialCached?.data.notesInput ?? '',
  );

  useAutoDismiss(notice, () => setNotice(null), 4500);
  useAutoDismiss(error, () => setError(null), 6000);

  const loadMonth = useCallback(
    async (targetMonth: string, silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetchAdminMonthlyGoals(targetMonth, sessionToken);
        const revStr =
          res.goal && res.goal.revenueGoal > 0
            ? String(res.goal.revenueGoal)
            : '';
        const apptStr =
          res.goal && res.goal.appointmentsGoal > 0
            ? String(res.goal.appointmentsGoal)
            : '';
        const notesStr = res.goal?.notes ?? '';
        setGoals(res.goals);
        setProgress(res.progress);
        setRevenueGoalInput(revStr);
        setAppointmentsGoalInput(apptStr);
        setNotesInput(notesStr);
        setSmartCache<CachedGoalsData>(
          `admin:goals:${targetMonth}`,
          {
            goals: res.goals,
            progress: res.progress,
            revenueGoalInput: revStr,
            appointmentsGoalInput: apptStr,
            notesInput: notesStr,
          },
          { realtimeTables: ['appointments', 'payments', 'cash_transactions'] },
        );
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar as metas mensais.',
        );
      } finally {
        setLoading(false);
      }
    },
    [sessionToken],
  );

  useEffect(() => {
    const cached = getSmartCacheEntry<CachedGoalsData>(
      `admin:goals:${monthKey}`,
    );
    if (cached) {
      setGoals(cached.data.goals);
      setProgress(cached.data.progress);
      setRevenueGoalInput(cached.data.revenueGoalInput);
      setAppointmentsGoalInput(cached.data.appointmentsGoalInput);
      setNotesInput(cached.data.notesInput);
      setLoading(false);
      if (cached.stale) {
        void loadMonth(monthKey, true);
      }
      return;
    }
    void loadMonth(monthKey, false);
  }, [monthKey, loadMonth]);

  useEffect(() => {
    const onFinanceUpdated = () => {
      void loadMonth(monthKey);
    };
    window.addEventListener('mq:finance-updated', onFinanceUpdated);
    return () => {
      window.removeEventListener('mq:finance-updated', onFinanceUpdated);
    };
  }, [monthKey, loadMonth]);

  const handleSaveGoal = async (event: FormEvent) => {
    event.preventDefault();
    const revenueGoal = Math.max(
      0,
      Number(revenueGoalInput.replace(',', '.')) || 0,
    );
    const appointmentsGoal = Math.max(
      0,
      Math.trunc(Number(appointmentsGoalInput) || 0),
    );
    setSaving(true);
    setError(null);
    try {
      const [yearStr, monthStr] = monthKey.split('-');
      const parsedYear = Number(yearStr) || new Date().getFullYear();
      const parsedMonth = Number(monthStr) || new Date().getMonth() + 1;
      await Promise.allSettled([
        saveAdminMonthlyGoal(
          {
            monthKey,
            revenueGoal,
            appointmentsGoal,
            notes: notesInput,
          },
          sessionToken,
        ),
        upsertAdminGoalRpc({
          year: parsedYear,
          month: parsedMonth,
          revenueGoal,
          appointmentsGoal,
        }),
      ]);
      await loadMonth(monthKey);
      setNotice(
        `Metas de ${formatMonthKeyLabelPT(monthKey)} salvas e sincronizadas.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao salvar meta mensal.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading && !progress) {
    return <CardsGridSkeleton cards={4} />;
  }

  return (
    <div
      data-testid="admin-goals-view"
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden px-3 py-3 lg:px-6 lg:py-4"
    >
      {/* Cabeçalho fixo */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Target
              size={18}
              className="shrink-0 text-mq-gold"
              aria-hidden="true"
            />
            <h1 className="truncate font-display text-lg font-semibold text-mq-white lg:text-xl">
              Metas Mensais
            </h1>
          </div>
          <p className="mt-0.5 text-xs text-mq-muted">
            Defina objetivos de faturamento e atendimentos com acompanhamento em
            tempo real e comparativo mensal.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-mq-border bg-mq-black p-1">
            <button
              type="button"
              onClick={() => setMonthKey((m) => shiftMonthKey(m, -1))}
              aria-label="Mês anterior"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-mq-muted hover:text-mq-gold"
            >
              <ChevronLeft size={15} aria-hidden="true" />
            </button>
            <span className="min-w-[138px] px-2 text-center text-xs font-semibold text-mq-white">
              {formatMonthKeyLabelPT(monthKey)}
            </span>
            <button
              type="button"
              onClick={() => setMonthKey((m) => shiftMonthKey(m, 1))}
              aria-label="Próximo mês"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-mq-muted hover:text-mq-gold"
            >
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadMonth(monthKey)}
            disabled={loading}
            aria-label="Atualizar metas"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/60 hover:text-mq-gold"
          >
            <RefreshCw
              size={14}
              className={loading ? 'animate-spin' : ''}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300"
        >
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="shrink-0 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300"
        >
          {error}
        </div>
      )}

      {/* Conteúdo principal com scroll isolado */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto pb-2 lg:grid-cols-12">
        {/* Formulário de Definição de Metas */}
        <form
          onSubmit={handleSaveGoal}
          className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-5"
        >
          <div>
            <h2 className="text-sm font-semibold text-mq-white">
              Definir Metas de {formatMonthKeyLabelPT(monthKey)}
            </h2>
            <p className="mt-0.5 text-xs text-mq-muted">
              Ajuste os alvos sempre que precisar recalibrar o planejamento do
              estúdio.
            </p>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
              Meta de Faturamento Mensal (R$)
            </span>
            <input
              type="number"
              min={0}
              step="50"
              data-testid="goal-revenue-input"
              value={revenueGoalInput}
              onChange={(e) => setRevenueGoalInput(e.target.value)}
              placeholder="Ex.: 8500"
              className="min-h-[42px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white outline-none focus:border-mq-gold"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
              Meta de Atendimentos Concluídos
            </span>
            <input
              type="number"
              min={0}
              step="1"
              data-testid="goal-appointments-input"
              value={appointmentsGoalInput}
              onChange={(e) => setAppointmentsGoalInput(e.target.value)}
              placeholder="Ex.: 55"
              className="min-h-[42px] rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-sm text-mq-white outline-none focus:border-mq-gold"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
              Observações Estratégicas (opcional)
            </span>
            <textarea
              rows={3}
              maxLength={400}
              value={notesInput}
              onChange={(e) => setNotesInput(e.target.value)}
              placeholder="Ex.: Foco em pacotes de manutenção e horários estendidos às sextas."
              className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs text-mq-white outline-none focus:border-mq-gold"
            />
          </label>

          <button
            type="submit"
            data-testid="save-goal-btn"
            disabled={saving}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <Target size={15} aria-hidden="true" />
            <span>{saving ? 'Salvando...' : 'Salvar Metas do Mês'}</span>
          </button>

          {goals.length > 0 && (
            <div className="mt-2 border-t border-mq-border pt-3">
              <p className="text-[11px] font-semibold tracking-wider text-mq-muted uppercase">
                Meses com meta configurada
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {goals.slice(0, 6).map((g) => (
                  <button
                    key={g.monthKey}
                    type="button"
                    onClick={() => setMonthKey(g.monthKey)}
                    className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                      g.monthKey === monthKey
                        ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                        : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                    }`}
                  >
                    {g.monthKey}
                  </button>
                ))}
              </div>
            </div>
          )}
        </form>

        {/* Painel de Progresso e Comparativo */}
        <section className="flex flex-col gap-3 lg:col-span-7">
          {/* Card Faturamento */}
          <div className="rounded-xl border border-mq-gold/30 bg-mq-charcoal p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp
                  size={16}
                  className="text-mq-gold"
                  aria-hidden="true"
                />
                <h2 className="text-sm font-semibold text-mq-white">
                  Progresso de Faturamento
                </h2>
              </div>
              <span className="font-mono text-sm font-semibold text-mq-gold tabular-nums">
                {progress ? `${progress.revenueProgressPct}%` : '0%'}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">Realizado</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-white tabular-nums">
                  {formatPriceBRL(progress?.realizedRevenue ?? 0)}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">
                  Previsão (Agenda)
                </p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-gold tabular-nums">
                  {formatPriceBRL(progress?.projectedTotalRevenue ?? 0)}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">Meta</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-white tabular-nums">
                  {formatPriceBRL(progress?.revenueGoal ?? 0)}
                </p>
              </div>
            </div>

            <div className="mt-3 space-y-1.5">
              <div className="relative h-3 w-full overflow-hidden rounded-full bg-mq-black">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-mq-gold/30 transition-all"
                  style={{
                    width: `${Math.min(100, progress?.projectedRevenuePct ?? 0)}%`,
                  }}
                />
                <div
                  className="relative h-full rounded-full bg-mq-gold transition-all"
                  style={{
                    width: `${Math.min(100, progress?.revenueProgressPct ?? 0)}%`,
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-mq-muted">
                <span>
                  {progress && progress.revenueGoal > 0
                    ? progress.remainingRevenueToGoal > 0
                      ? `Faltam ${formatPriceBRL(progress.remainingRevenueToGoal)} para atingir a meta.`
                      : 'Meta de faturamento atingida!'
                    : 'Defina uma meta de faturamento ao lado para acompanhar.'}
                </span>
                {progress && progress.forecastedUpcomingRevenue > 0 && (
                  <span className="font-mono text-mq-gold">
                    +{formatPriceBRL(progress.forecastedUpcomingRevenue)} previstos
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Card Atendimentos */}
          <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck
                  size={16}
                  className="text-mq-gold"
                  aria-hidden="true"
                />
                <h2 className="text-sm font-semibold text-mq-white">
                  Progresso de Atendimentos
                </h2>
              </div>
              <span className="font-mono text-sm font-semibold text-mq-gold tabular-nums">
                {progress ? `${progress.appointmentsProgressPct}%` : '0%'}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">Concluídos</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-white tabular-nums">
                  {progress?.completedAppointments ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">
                  Previsto (c/ Agenda)
                </p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-gold tabular-nums">
                  {progress?.projectedTotalAppointments ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2">
                <p className="text-[10px] text-mq-muted uppercase">Meta</p>
                <p className="mt-0.5 font-mono text-base font-semibold text-mq-white tabular-nums">
                  {progress?.appointmentsGoal ?? 0}
                </p>
              </div>
            </div>

            <div className="mt-3 space-y-1.5">
              <div className="relative h-3 w-full overflow-hidden rounded-full bg-mq-black">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-emerald-400/30 transition-all"
                  style={{
                    width: `${Math.min(100, progress?.projectedAppointmentsPct ?? 0)}%`,
                  }}
                />
                <div
                  className="relative h-full rounded-full bg-emerald-400 transition-all"
                  style={{
                    width: `${Math.min(100, progress?.appointmentsProgressPct ?? 0)}%`,
                  }}
                />
              </div>
              <p className="text-[11px] text-mq-muted">
                {progress && progress.appointmentsGoal > 0
                  ? progress.remainingAppointmentsToGoal > 0
                    ? `Faltam ${progress.remainingAppointmentsToGoal} atendimento(s) concluído(s) para bater a meta.`
                    : 'Meta de atendimentos atingida!'
                  : 'Defina a meta de atendimentos ao lado para acompanhar.'}
              </p>
            </div>
          </div>

          {/* Comparativo com Mês Anterior */}
          <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4">
            <h2 className="text-xs font-semibold tracking-wider text-mq-gold uppercase">
              Comparativo vs.{' '}
              {progress
                ? formatMonthKeyLabelPT(progress.previousMonthKey)
                : 'Mês Anterior'}
            </h2>
            <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2.5">
                <div>
                  <p className="text-[10px] text-mq-muted uppercase">
                    Faturamento Mês Anterior
                  </p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-mq-white tabular-nums">
                    {formatPriceBRL(progress?.previousMonthRevenue ?? 0)}
                  </p>
                </div>
                {progress?.revenueDeltaVsPreviousPct !== null &&
                  progress?.revenueDeltaVsPreviousPct !== undefined && (
                    <span
                      className={`inline-flex items-center gap-0.5 rounded-md px-2 py-1 font-mono text-xs font-semibold ${
                        progress.revenueDeltaVsPreviousPct >= 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-red-500/15 text-red-300'
                      }`}
                    >
                      {progress.revenueDeltaVsPreviousPct >= 0 ? (
                        <ArrowUpRight size={13} aria-hidden="true" />
                      ) : (
                        <ArrowDownRight size={13} aria-hidden="true" />
                      )}
                      {progress.revenueDeltaVsPreviousPct >= 0 ? '+' : ''}
                      {progress.revenueDeltaVsPreviousPct}%
                    </span>
                  )}
              </div>

              <div className="flex items-center justify-between rounded-lg border border-mq-border bg-mq-black/70 px-3 py-2.5">
                <div>
                  <p className="text-[10px] text-mq-muted uppercase">
                    Atendimentos Mês Anterior
                  </p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-mq-white tabular-nums">
                    {progress?.previousMonthCompletedAppointments ?? 0}
                  </p>
                </div>
                {progress?.appointmentsDeltaVsPreviousPct !== null &&
                  progress?.appointmentsDeltaVsPreviousPct !== undefined && (
                    <span
                      className={`inline-flex items-center gap-0.5 rounded-md px-2 py-1 font-mono text-xs font-semibold ${
                        progress.appointmentsDeltaVsPreviousPct >= 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-red-500/15 text-red-300'
                      }`}
                    >
                      {progress.appointmentsDeltaVsPreviousPct >= 0 ? (
                        <ArrowUpRight size={13} aria-hidden="true" />
                      ) : (
                        <ArrowDownRight size={13} aria-hidden="true" />
                      )}
                      {progress.appointmentsDeltaVsPreviousPct >= 0 ? '+' : ''}
                      {progress.appointmentsDeltaVsPreviousPct}%
                    </span>
                  )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
