import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Loader2, Save } from 'lucide-react';
import {
  fetchWorkingDaysConfig,
  saveWorkingDaysConfig,
} from '../../services/workingDaysService';
import {
  validateWorkingDaysForSave,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from '../../utils/workingDays';

function cloneDays(days: readonly WorkingDayEntry[]): WorkingDayEntry[] {
  return days.map((day) => ({ ...day }));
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
          : 'Nao foi possivel carregar os Dias de Atendimento agora.',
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
      setDraft((current) =>
        current.map((day) =>
          day.dayOfWeek === dayOfWeek ? { ...day, ...patch } : day,
        ),
      );
    },
    [],
  );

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
      setSuccessMessage(
        'Dias de Atendimento salvos. A disponibilidade, a criacao e o reagendamento passam a respeitar a nova configuracao imediatamente.',
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Nao foi possivel salvar os Dias de Atendimento.',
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
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/40 bg-mq-black text-mq-gold">
          <CalendarDays size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-sm font-semibold text-mq-white">
            Dias de Atendimento
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-mq-muted">
            Escolha quais dias da semana o estudio atende e o horario de
            abertura e encerramento de cada dia. Dias fechados nao oferecem
            horarios e nao aceitam novos agendamentos em nenhuma tela.
            Agendamentos ja registrados nao sao apagados nem alterados.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {draft.map((day) => (
          <div
            key={day.dayOfWeek}
            data-testid={`working-day-row-${day.dayOfWeek}`}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
          >
            <span className="w-24 shrink-0 text-xs font-semibold text-mq-white">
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
                  ? 'justify-end border-mq-gold bg-mq-gold'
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
                day.isOpen ? 'text-mq-gold' : 'text-mq-muted'
              }`}
            >
              {day.isOpen ? 'Aberto' : 'Fechado'}
            </span>

            <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
              Abre
              <input
                type="time"
                data-testid={`working-day-open-${day.dayOfWeek}`}
                value={day.openTime}
                disabled={!day.isOpen || saving}
                onChange={(event) =>
                  updateDay(day.dayOfWeek, { openTime: event.target.value })
                }
                className="h-8 rounded-lg border border-mq-border bg-mq-charcoal px-2 text-xs text-mq-white outline-none disabled:opacity-40"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
              Encerra
              <input
                type="time"
                data-testid={`working-day-close-${day.dayOfWeek}`}
                value={day.closeTime}
                disabled={!day.isOpen || saving}
                onChange={(event) =>
                  updateDay(day.dayOfWeek, { closeTime: event.target.value })
                }
                className="h-8 rounded-lg border border-mq-border bg-mq-charcoal px-2 text-xs text-mq-white outline-none disabled:opacity-40"
              />
            </label>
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
            Fuso de referencia: {config.timezone}
          </span>
        ) : null}
      </div>
    </div>
  );
}
