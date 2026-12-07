import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Save,
} from 'lucide-react';
import {
  fetchAdminBusinessSettings,
  updateAdminBusinessSettings,
} from '../../services/appointmentsService';
import {
  DEFAULT_BUSINESS_SETTINGS,
  generateAvailableSlots,
  validateBusinessSettingsInput,
  type BusinessSettingsData,
} from '../../utils/scheduling';

interface AdminScheduleSettingsManagerProps {
  readonly sessionToken: string | null;
}

export function AdminScheduleSettingsManager({
  sessionToken,
}: AdminScheduleSettingsManagerProps) {
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminBusinessSettings(sessionToken);
      setSettings(data);
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao carregar configurações de horários.',
      });
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const previewSlots = useMemo(
    () =>
      generateAvailableSlots({
        settings,
        durationMinutes: 60,
        bufferMinutes: 0,
        allowedPeriods: ['morning', 'afternoon', 'night'],
        occupied: [],
      }),
    [settings],
  );

  const toggleShift = (
    shift: 'morning' | 'afternoon' | 'night',
    enabled: boolean,
  ) => {
    const defaults = {
      morning: { start: '09:00', end: '12:00' },
      afternoon: { start: '13:00', end: '18:00' },
      night: { start: '19:00', end: '21:00' },
    }[shift];

    setSettings((prev) => ({
      ...prev,
      [`${shift}Start`]: enabled ? defaults.start : null,
      [`${shift}End`]: enabled ? defaults.end : null,
    }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    const validated = validateBusinessSettingsInput(
      settings as unknown as Record<string, unknown>,
    );
    if (!validated.ok) {
      setFeedback({ type: 'error', message: validated.error });
      return;
    }

    setSaving(true);
    try {
      const saved = await updateAdminBusinessSettings(
        sessionToken,
        validated.data,
      );
      setSettings(saved);
      setFeedback({
        type: 'success',
        message:
          'Horários de funcionamento e regras da agenda atualizados com sucesso.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível salvar os horários.',
      });
    } finally {
      setSaving(false);
    }
  };

  const shifts: readonly {
    readonly key: 'morning' | 'afternoon' | 'night';
    readonly label: string;
    readonly start: string | null;
    readonly end: string | null;
  }[] = [
    {
      key: 'morning',
      label: 'Turno da Manhã',
      start: settings.morningStart,
      end: settings.morningEnd,
    },
    {
      key: 'afternoon',
      label: 'Turno da Tarde',
      start: settings.afternoonStart,
      end: settings.afternoonEnd,
    },
    {
      key: 'night',
      label: 'Turno da Noite',
      start: settings.nightStart,
      end: settings.nightEnd,
    },
  ];

  return (
    <div
      data-testid="admin-schedule-settings"
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 lg:p-6"
    >
      <div className="mq-scroll-isolated min-h-0 flex-1">
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="mx-auto w-full max-w-4xl space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
            <div>
              <h1 className="font-display text-xl font-semibold text-mq-white">
                Horários e Regras de Atendimento
              </h1>
              <p className="text-xs text-mq-muted">
                Defina os turnos abertos, intervalo entre horários e prazo de
                cancelamento.
              </p>
            </div>

            <button
              type="submit"
              disabled={saving || loading}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55 whitespace-nowrap"
            >
              <Save size={15} aria-hidden="true" />
              <span>{saving ? 'Salvando...' : 'Salvar horários'}</span>
            </button>
          </div>

          {feedback && (
            <div
              role="alert"
              className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-xs ${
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
          )}

          {loading ? (
            <p className="py-12 text-center text-sm text-mq-muted">
              Carregando horários do estúdio...
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Turnos de atendimento */}
              <div className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5 lg:col-span-7">
                <h2 className="font-display text-base font-semibold text-mq-white">
                  Turnos de Funcionamento
                </h2>

                {shifts.map((shift) => {
                  const enabled = Boolean(shift.start && shift.end);
                  return (
                    <div
                      key={shift.key}
                      className="rounded-lg border border-mq-border bg-mq-black p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-mq-white">
                          {shift.label}
                        </span>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-mq-muted">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(event) =>
                              toggleShift(shift.key, event.target.checked)
                            }
                            className="h-4 w-4 accent-[#D4AF55]"
                          />
                          <span>{enabled ? 'Ativo' : 'Fechado'}</span>
                        </label>
                      </div>

                      {enabled && (
                        <div className="mt-3 grid grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor={`shift-${shift.key}-start`}
                              className="block text-[11px] text-mq-muted"
                            >
                              Início
                            </label>
                            <input
                              id={`shift-${shift.key}-start`}
                              type="time"
                              value={shift.start ?? ''}
                              onChange={(event) =>
                                setSettings((prev) => ({
                                  ...prev,
                                  [`${shift.key}Start`]: event.target.value,
                                }))
                              }
                              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor={`shift-${shift.key}-end`}
                              className="block text-[11px] text-mq-muted"
                            >
                              Término
                            </label>
                            <input
                              id={`shift-${shift.key}-end`}
                              type="time"
                              value={shift.end ?? ''}
                              onChange={(event) =>
                                setSettings((prev) => ({
                                  ...prev,
                                  [`${shift.key}End`]: event.target.value,
                                }))
                              }
                              className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Regras gerais + prévia instantânea */}
              <div className="space-y-4 lg:col-span-5">
                <div className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Regras da Agenda
                  </h2>

                  <div>
                    <label
                      htmlFor="settings-studio-name"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Nome do estúdio
                    </label>
                    <input
                      id="settings-studio-name"
                      type="text"
                      value={settings.studioName}
                      onChange={(event) =>
                        setSettings((prev) => ({
                          ...prev,
                          studioName: event.target.value,
                        }))
                      }
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="settings-whatsapp"
                      className="block text-xs font-medium text-mq-white"
                    >
                      WhatsApp do estúdio
                    </label>
                    <input
                      id="settings-whatsapp"
                      type="tel"
                      value={settings.phoneWhatsapp}
                      onChange={(event) =>
                        setSettings((prev) => ({
                          ...prev,
                          phoneWhatsapp: event.target.value,
                        }))
                      }
                      placeholder="(11) 99999-0000"
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="settings-interval"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Intervalo (min)
                      </label>
                      <select
                        id="settings-interval"
                        value={settings.slotIntervalMinutes}
                        onChange={(event) =>
                          setSettings((prev) => ({
                            ...prev,
                            slotIntervalMinutes: Number(event.target.value),
                          }))
                        }
                        className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                      >
                        <option value={15}>15 min</option>
                        <option value={30}>30 min</option>
                        <option value={45}>45 min</option>
                        <option value={60}>60 min</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="settings-cancel-limit"
                        className="block text-xs font-medium text-mq-white"
                      >
                        Cancelamento (h)
                      </label>
                      <input
                        id="settings-cancel-limit"
                        type="number"
                        min={0}
                        max={168}
                        value={settings.cancellationLimitHours}
                        onChange={(event) =>
                          setSettings((prev) => ({
                            ...prev,
                            cancellationLimitHours: Number(event.target.value),
                          }))
                        }
                        className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-mq-gold">
                      Prévia de horários (serviço de 1h)
                    </h3>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-mq-muted tabular-nums">
                      <Clock size={12} aria-hidden="true" />
                      {previewSlots.length} opções
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {previewSlots.length === 0 ? (
                      <span className="text-xs text-mq-muted">
                        Nenhum horário gerado com os turnos atuais.
                      </span>
                    ) : (
                      previewSlots.slice(0, 18).map((slot) => (
                        <span
                          key={slot.startTime}
                          className="rounded-md border border-mq-border bg-mq-black px-2 py-1 font-mono text-[11px] text-mq-white tabular-nums"
                        >
                          {slot.startTime}
                        </span>
                      ))
                    )}
                    {previewSlots.length > 18 && (
                      <span className="px-1 py-1 font-mono text-[11px] text-mq-muted">
                        +{previewSlots.length - 18} horários
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
