import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Clock,
  Loader2,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import {
  fetchWorkingDaysConfig,
  peekCachedWorkingDaysConfig,
  saveWorkingDaysConfig,
} from '../../services/workingDaysService';
import { toast } from '../../utils/toastBus';
import {
  DEFAULT_WORKING_DAYS_CONFIG,
  validateWorkingDaysForSave,
  type WorkingDayEntry,
  type WorkingDaysConfigData,
} from '../../utils/workingDays';
import {
  buildWeekendOnlyWorkingDaysDraft,
  formatPublicOperatingHoursSummary,
  formatWorkingDaysCompactSummary,
  FULL_WEEKDAY_LABELS_PT,
  MODAL_WEEKDAY_ORDER,
} from '../../utils/workingDaysRules';

interface AdminWorkingDaysModalProps {
  readonly onClose: () => void;
  readonly onSaved?: (config: WorkingDaysConfigData) => void;
}

function normalizeDraftDays(
  days: readonly WorkingDayEntry[],
): WorkingDayEntry[] {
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

export function AdminWorkingDaysModal({
  onClose,
  onSaved,
}: AdminWorkingDaysModalProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const cached = peekCachedWorkingDaysConfig();

  const [draft, setDraft] = useState<WorkingDayEntry[]>(() =>
    normalizeDraftDays((cached ?? DEFAULT_WORKING_DAYS_CONFIG).days),
  );
  const [loading, setLoading] = useState<boolean>(() => !cached);
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchWorkingDaysConfig({ forceRefresh: true })
      .then((loaded) => {
        if (!active) return;
        setDraft(normalizeDraftDays(loaded.days));
      })
      .catch((err) => {
        if (!active) return;
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os Dias de Atendimento.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const previewConfig = useMemo<WorkingDaysConfigData>(
    () => ({
      timezone: cached?.timezone ?? DEFAULT_WORKING_DAYS_CONFIG.timezone,
      days: draft,
      openDays: draft.filter((d) => d.isOpen).map((d) => d.dayOfWeek),
      closedDays: draft.filter((d) => !d.isOpen).map((d) => d.dayOfWeek),
    }),
    [cached?.timezone, draft],
  );

  const previewCompact = useMemo(
    () => formatWorkingDaysCompactSummary(previewConfig),
    [previewConfig],
  );

  const previewPublicSummary = useMemo(
    () => formatPublicOperatingHoursSummary(previewConfig),
    [previewConfig],
  );

  const updateDay = useCallback(
    (dayOfWeek: number, patch: Partial<WorkingDayEntry>) => {
      setErrorMessage(null);
      setDraft((prev) =>
        prev.map((item) =>
          item.dayOfWeek === dayOfWeek ? { ...item, ...patch } : item,
        ),
      );
    },
    [],
  );

  const handleApplyWeekendPreset = useCallback(() => {
    setErrorMessage(null);
    setDraft((prev) => buildWeekendOnlyWorkingDaysDraft(prev));
  }, []);

  const handleSave = useCallback(async () => {
    const validationError = validateWorkingDaysForSave(draft);
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    setSaving(true);
    setErrorMessage(null);
    try {
      const saved = await saveWorkingDaysConfig(draft);
      toast.success(
        'Dias de Atendimento salvos! Calendários e horários atualizados imediatamente.',
      );
      onSaved?.(saved);
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar os Dias de Atendimento.';
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }, [draft, onClose, onSaved]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Configurar Dias de Atendimento"
      data-testid="admin-working-days-modal"
      className={`safe-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs ${
        isDesktop ? 'lg:p-6' : ''
      }`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        className={`safe-modal-panel flex w-full flex-col overflow-hidden rounded-2xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl ${
          isDesktop ? 'max-w-2xl' : 'max-w-lg'
        }`}
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-mq-gold/45 bg-mq-gold/10 text-mq-gold">
              <CalendarDays size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg">
                Dias de Atendimento
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {previewCompact} · Bloqueios manuais continuam funcionando normalmente
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Fechar modal de Dias de Atendimento"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-white"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3.5 px-4 py-4 sm:px-5">
          {/* Atalho rápido + prévia dinâmica */}
          <div className="flex flex-col gap-2.5 rounded-xl border border-mq-gold/30 bg-mq-black/80 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-mq-gold">
                Configuração ativa na vitrine e nos calendários
              </p>
              <p className="mt-0.5 text-xs text-mq-white/90">
                {previewPublicSummary}
              </p>
            </div>
            <button
              type="button"
              disabled={saving || loading}
              data-testid="working-days-weekend-preset-btn"
              onClick={handleApplyWeekendPreset}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-45 whitespace-nowrap"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>Somente Finais de Semana (Sáb e Dom)</span>
            </button>
          </div>

          {errorMessage && (
            <div
              role="alert"
              data-testid="modal-working-days-error"
              className="flex items-start gap-2 rounded-lg border border-red-400/55 bg-red-950/50 px-3 py-2.5 text-xs text-red-100"
            >
              <AlertCircle
                size={15}
                className="mt-0.5 shrink-0 text-red-300"
                aria-hidden="true"
              />
              <span>{errorMessage}</span>
            </div>
          )}

          {loading ? (
            <div className="flex min-h-[220px] items-center justify-center gap-2 text-xs text-mq-muted">
              <Loader2 size={16} className="animate-spin text-mq-gold" />
              <span>Carregando configuração semanal...</span>
            </div>
          ) : (
            <div className="space-y-2">
              {draft.map((day) => (
                <div
                  key={day.dayOfWeek}
                  data-testid={`modal-working-day-row-${day.dayOfWeek}`}
                  className={`flex flex-col gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                    day.isOpen
                      ? 'border-mq-gold/45 bg-mq-black'
                      : 'border-mq-border/80 bg-mq-black/55'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 sm:justify-start">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={day.isOpen}
                        aria-label={`${day.dayLabel}: ${day.isOpen ? 'Aberto' : 'Fechado'}`}
                        data-testid={`modal-working-day-toggle-${day.dayOfWeek}`}
                        disabled={saving}
                        onClick={() =>
                          updateDay(day.dayOfWeek, { isOpen: !day.isOpen })
                        }
                        className={`flex h-7 w-12 shrink-0 items-center rounded-full border px-0.5 transition-colors ${
                          day.isOpen
                            ? 'justify-end border-emerald-400/80 bg-emerald-500/85'
                            : 'justify-start border-mq-border bg-mq-charcoal'
                        }`}
                      >
                        <span
                          className={`h-5 w-5 rounded-full transition-colors ${
                            day.isOpen ? 'bg-mq-black' : 'bg-mq-muted'
                          }`}
                        />
                      </button>

                      <div className="min-w-[116px]">
                        <p className="text-xs font-semibold text-mq-white">
                          {day.dayLabel}
                        </p>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wide ${
                            day.isOpen ? 'text-emerald-300' : 'text-mq-muted'
                          }`}
                        >
                          {day.isOpen ? 'Aberto' : 'Fechado'}
                        </span>
                      </div>
                    </div>

                    {!day.isOpen && (
                      <span className="rounded-md border border-mq-border/70 bg-mq-charcoal/80 px-2 py-1 text-[11px] text-mq-muted sm:hidden">
                        Fechado
                      </span>
                    )}
                  </div>

                  {day.isOpen ? (
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                        <Clock
                          size={12}
                          className="text-mq-gold"
                          aria-hidden="true"
                        />
                        <span>Início</span>
                        <input
                          type="time"
                          data-testid={`modal-working-day-open-${day.dayOfWeek}`}
                          value={day.openTime}
                          disabled={saving}
                          onChange={(event) =>
                            updateDay(day.dayOfWeek, {
                              openTime: event.target.value,
                            })
                          }
                          className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-mq-muted">
                        <span>Fim</span>
                        <input
                          type="time"
                          data-testid={`modal-working-day-close-${day.dayOfWeek}`}
                          value={day.closeTime}
                          disabled={saving}
                          onChange={(event) =>
                            updateDay(day.dayOfWeek, {
                              closeTime: event.target.value,
                            })
                          }
                          className="h-9 rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="hidden text-xs text-mq-muted sm:block">
                      Fechado para agendamentos
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          <p className="rounded-lg border border-mq-border/70 bg-mq-black/50 px-3 py-2 text-[11px] leading-relaxed text-mq-muted">
            Dias fechados são bloqueados automaticamente para novas reservas na
            Vitrine Pública, no Portal do Cliente e no Portal do Administrador.
            Agendamentos históricos já registrados permanecem preservados.
          </p>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="inline-flex h-10 items-center justify-center rounded-lg border border-mq-border px-4 text-xs font-medium text-mq-muted transition-colors hover:border-mq-gold/50 hover:text-mq-white"
          >
            Cancelar
          </button>
          <button
            type="button"
            data-testid="modal-working-days-save-btn"
            disabled={saving || loading}
            onClick={() => {
              void handleSave();
            }}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-45"
          >
            {saving ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                <span>Salvando...</span>
              </>
            ) : (
              <>
                <Save size={14} aria-hidden="true" />
                <span>Salvar Dias de Atendimento</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}
