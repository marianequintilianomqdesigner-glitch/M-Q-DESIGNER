import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Loader2, Save, Sparkles } from 'lucide-react';
import {
  fetchWorkingDaysConfig,
  saveWorkingDaysConfig,
} from '../../services/workingDaysService';
import { toast } from '../../utils/toastBus';
import {
  validateWorkingDaysForSave,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from '../../utils/workingDays';
import {
  buildWeekendOnlyWorkingDaysDraft,
  FULL_WEEKDAY_LABELS_PT,
  MODAL_WEEKDAY_ORDER,
} from '../../utils/workingDaysRules';

function cloneDays(days: readonly WorkingDayEntry[]): WorkingDayEntry[] {
  const byDow = new Map<number, WorkingDayEntry>();
  for (const day of days) {
    byDow.set(day.dayOfWeek, day);
  }
  return MODAL_WEEKDAY_ORDER.map((dow) => {
    const found = byDow.get(dow);
    return {
      dayOfWeek: dow,
      dayLabel: FULL_WEEKDAY_LABELS_PT[dow],
      isOpen: found?.isOpen === true,
      openTime: found?.openTime || '06:30',
      closeTime: found?.closeTime || '23:50',
      updatedAt: found?.updatedAt ?? null,
      updatedBy: found?.updatedBy ?? null,
    };
  });
}

export function AdminWorkingDaysPanel() {
  const [config, setConfig] = useState<WorkingDaysConfigData | null>(null);
  const [draft, setDraft] = useState<WorkingDayEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await fetchWorkingDaysConfig({ forceRefresh: true });
      setConfig(loaded);
      setDraft(cloneDays(loaded.days));
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os Dias de Atendimento agora.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDay = useCallback(
    (dayOfWeek: number, patch: Partial<WorkingDayEntry>) => {
      setSuccessMessage(null);
      setErrorMessage(null);
      setDraft((current) =>
        current.map((day) =>
          day.dayOfWeek === dayOfWeek ? { ...day, ...patch } : day,
        ),
      );
    },
    [],
  );

  const handleApplyWeekendPreset = useCallback(() => {
    setSuccessMessage(null);
    setErrorMessage(null);
    setDraft((current) => buildWeekendOnlyWorkingDaysDraft(current));
  }, []);

  const handleSave = useCallback(async () => {
    const validationError = validateWorkingDaysForSave(draft);
    if (validationError) {
      setErrorMessage(validationError);
      setSuccessMessage(null);
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const saved = await saveWorkingDaysConfig(draft);
      setConfig(saved);
      setDraft(cloneDays(saved.days));
      const msg =
        'Dias de Atendimento salvos. A disponibilidade, a criação e o reagendamento passam a respeitar a nova configuração imediatamente.';
      setSuccessMessage(msg);
      toast.success('Dias de Atendimento salvos com sucesso!');
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar os Dias de Atendimento.',
      );
    } finally {
      setSaving(false);
    }
  }, [draft]);

  if (loading && !config) {
    return (
      <div
        data-testid="admin-working-days-panel"
        className="flex h-full min-h-[180px] items-center justify-center gap-2 text-xs text-mq-muted"
      >
        <Loader2 size={15} className="animate-spin text-mq-gold" />
        <span>Carregando Dias de Atendimento...</span>
      </div>
    );
  }

  return (
    <div
      data-testid="admin-working-days-panel"
      className="flex flex-col gap-4 rounded-xl border border-mq-border bg-mq-charcoal p-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-black text-mq-gold">
            <CalendarDays size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-mq-white">
              Dias de Atendimento
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-mq-muted">
              Escolha quais dias da semana o estúdio atende e o horário de
              abertura e encerramento de cada dia. Dias fechados não oferecem
              horários e não aceitam novos agendamentos em nenhuma tela.
              Agendamentos já registrados não são apagados nem alterados.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={saving || loading}
          onClick={handleApplyWeekendPreset}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45 whitespace-nowrap"
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>Somente Finais de Semana (Sáb e Dom)</span>
        </button>
      </div>

      <div className="flex flex-col gap-2">
        {draft.map((day) => (
          <div
            key={day.dayOfWeek}
            data-testid={`working-day-row-${day.dayOfWeek}`}
            className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
              day.isOpen
                ? 'border-mq-gold/40 bg-mq-black'
                : 'border-mq-border bg-mq-black/60'
            }`}
          >
            <div className="flex items-center gap-3">
              <span className="w-28 shrink-0 text-xs font-semibold text-mq-white">
                {day.dayLabel}
              </span>

              <button
                type="button"
                role="switch"
                aria-checked={day.isOpen}
                data-testid={`working-day-toggle-${day.dayOfWeek}`}
                onClick={() => updateDay(day.dayOfWeek, { isOpen: !day.isOpen })}
                className={`flex h-7 w-12 shrink-0 items-center rounded-full border px-0.5 transition-colors ${
                  day.isOpen
                    ? 'justify-end border-emerald-400/80 bg-emerald-500/85'
                    : 'justify-start border-mq-border bg-mq-charcoal'
                }`}
              >
                <span
                  className={`h-5 w-5 rounded-full ${
                    day.isOpen ? 'bg-mq-black' : 'bg-mq-muted'
                  }`}
                />
              </button>
              <span
                className={`w-16 shrink-0 text-xs font-semibold ${
                  day.isOpen ? 'text-emerald-300' : 'text-mq-muted'
                }`}
              >
                {day.isOpen ? 'Aberto' : 'Fechado'}
              </span>
            </div>

            {day.isOpen ? (
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                  Início
                  <input
                    type="time"
                    data-testid={`working-day-open-${day.dayOfWeek}`}
                    value={day.openTime}
                    disabled={saving}
                    onChange={(event) =>
                      updateDay(day.dayOfWeek, { openTime: event.target.value })
                    }
                    className="h-8 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] outline-none focus:border-mq-gold"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                  Fim
                  <input
                    type="time"
                    data-testid={`working-day-close-${day.dayOfWeek}`}
                    value={day.closeTime}
                    disabled={saving}
                    onChange={(event) =>
                      updateDay(day.dayOfWeek, { closeTime: event.target.value })
                    }
                    className="h-8 rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] outline-none focus:border-mq-gold"
                  />
                </label>
              </div>
            ) : (
              <span className="text-xs text-mq-muted">
                Fechado para agendamentos
              </span>
            )}
          </div>
        ))}
      </div>

      {errorMessage ? (
        <p
          data-testid="working-days-error"
          className="rounded-lg border border-red-500/60 bg-red-950/50 px-3 py-2 text-xs text-red-100"
        >
          {errorMessage}
        </p>
      ) : null}
      {successMessage ? (
        <p
          data-testid="working-days-success"
          className="rounded-lg border border-mq-gold/50 bg-mq-gold/10 px-3 py-2 text-xs text-mq-gold"
        >
          {successMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="working-days-save"
          onClick={() => void handleSave()}
          disabled={saving || loading}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity disabled:opacity-50"
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <Save size={14} aria-hidden="true" />
          )}
          Salvar Dias de Atendimento
        </button>
        <button
          type="button"
          onClick={() => void load()}
          disabled={saving || loading}
          className="inline-flex h-9 items-center justify-center rounded-lg border border-mq-border px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 disabled:opacity-50"
        >
          Recarregar
        </button>
        {config ? (
          <span className="text-[11px] text-mq-muted">
            Fuso de referência: {config.timezone}
          </span>
        ) : null}
      </div>
    </div>
  );
}
