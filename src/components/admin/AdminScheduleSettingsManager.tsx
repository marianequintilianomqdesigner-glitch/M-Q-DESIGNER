import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  MessageCircle,
  Save,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import {
  fetchAdminBusinessSettings,
  updateAdminBusinessSettings,
} from '../../services/appointmentsService';
import {
  DEFAULT_BUSINESS_SETTINGS,
  generateAvailableSlots,
  LATE_TOLERANCE_PRESETS,
  validateBusinessSettingsInput,
  type BusinessSettingsData,
} from '../../utils/scheduling';
import {
  formatWhatsappBrazilianDisplay,
  normalizeWhatsappPhone,
} from '../../utils/whatsapp';

interface AdminScheduleSettingsManagerProps {
  readonly sessionToken: string | null;
}

type SettingsTab = 'schedule' | 'whatsapp';

export function AdminScheduleSettingsManager({
  sessionToken,
}: AdminScheduleSettingsManagerProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('schedule');
  const [settings, setSettings] = useState<BusinessSettingsData>(
    DEFAULT_BUSINESS_SETTINGS,
  );
  const [phoneInput, setPhoneInput] = useState<string>('');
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
      setPhoneInput(formatWhatsappBrazilianDisplay(data.phoneWhatsapp));
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha ao carregar configurações do estúdio.',
      });
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const normalizedWhatsappDigits = useMemo(
    () => normalizeWhatsappPhone(phoneInput),
    [phoneInput],
  );
  const whatsappConnected = normalizedWhatsappDigits.length >= 12;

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

    const payloadCandidate: BusinessSettingsData = {
      ...settings,
      phoneWhatsapp: phoneInput,
    };

    const validated = validateBusinessSettingsInput(
      payloadCandidate as unknown as Record<string, unknown>,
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
      setPhoneInput(formatWhatsappBrazilianDisplay(saved.phoneWhatsapp));
      setFeedback({
        type: 'success',
        message:
          activeTab === 'whatsapp'
            ? 'Número do WhatsApp Business salvo e propagado para todos os fluxos.'
            : 'Horários, tolerância de atraso e regras da agenda atualizados com sucesso.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível salvar as configurações.',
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
          {/* Cabeçalho com alternador entre Horários/Regras e WhatsApp Business */}
          <div className="flex flex-col gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-xl font-semibold text-mq-white">
                  Configurações do Estúdio
                </h1>
                <p className="text-xs text-mq-muted">
                  Gerencie horários, tolerância de atrasos e o WhatsApp Business
                  usado em todos os fluxos.
                </p>
              </div>

              <button
                type="submit"
                disabled={saving || loading}
                data-testid="settings-save-btn"
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-mq-gold px-5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55 whitespace-nowrap"
              >
                <Save size={15} aria-hidden="true" />
                <span>
                  {saving
                    ? 'Salvando...'
                    : activeTab === 'whatsapp'
                      ? 'Salvar WhatsApp'
                      : 'Salvar configurações'}
                </span>
              </button>
            </div>

            <div
              role="tablist"
              aria-label="Seções de configuração"
              className="flex items-center gap-2 border-t border-mq-border pt-3"
            >
              <button
                type="button"
                role="tab"
                data-testid="settings-tab-schedule"
                aria-selected={activeTab === 'schedule'}
                onClick={() => {
                  setActiveTab('schedule');
                  setFeedback(null);
                }}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg border px-3.5 text-xs font-semibold transition-colors ${
                  activeTab === 'schedule'
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                <Sliders size={14} aria-hidden="true" />
                <span>Horários e Regras</span>
              </button>

              <button
                type="button"
                role="tab"
                data-testid="settings-tab-whatsapp"
                aria-selected={activeTab === 'whatsapp'}
                onClick={() => {
                  setActiveTab('whatsapp');
                  setFeedback(null);
                }}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg border px-3.5 text-xs font-semibold transition-colors ${
                  activeTab === 'whatsapp'
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                <MessageCircle size={14} aria-hidden="true" />
                <span>WhatsApp Business</span>
              </button>
            </div>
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
              Carregando configurações do estúdio...
            </p>
          ) : activeTab === 'whatsapp' ? (
            <div
              data-testid="admin-whatsapp-settings-panel"
              className="grid grid-cols-1 gap-4 lg:grid-cols-12"
            >
              <div className="space-y-4 rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-7">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold text-mq-white">
                      Central WhatsApp Business
                    </h2>
                    <p className="mt-0.5 text-xs text-mq-muted">
                      Número dinâmico usado automaticamente em novos agendamentos,
                      cancelamentos, reagendamentos, renovações e links de pré-cadastro.
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="settings-whatsapp-central"
                    className="block text-xs font-medium text-mq-white"
                  >
                    Número do WhatsApp Business (com DDD)
                  </label>
                  <input
                    id="settings-whatsapp-central"
                    data-testid="settings-whatsapp-input"
                    type="tel"
                    inputMode="tel"
                    value={phoneInput}
                    onChange={(event) => {
                      setPhoneInput(
                        formatWhatsappBrazilianDisplay(event.target.value),
                      );
                    }}
                    placeholder="+55 (69) 99999-0000"
                    className="mt-1.5 h-11 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-mq-muted">
                    <span>
                      Conversão automática DDI+DDD:{' '}
                      <strong className="font-mono text-mq-gold tabular-nums">
                        {normalizedWhatsappDigits || 'Aguardando número válido'}
                      </strong>
                    </span>
                    <span className="font-mono text-mq-muted">
                      Modo: wa.me gratuito
                    </span>
                  </div>
                </div>

                <div
                  data-testid="whatsapp-connection-status"
                  className={`flex items-start gap-2.5 rounded-lg border p-3.5 text-xs ${
                    whatsappConnected
                      ? 'border-emerald-400/45 bg-emerald-950/30 text-emerald-100'
                      : 'border-amber-400/45 bg-amber-950/30 text-amber-100'
                  }`}
                >
                  {whatsappConnected ? (
                    <CheckCircle2
                      size={16}
                      className="mt-0.5 shrink-0 text-emerald-300"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertCircle
                      size={16}
                      className="mt-0.5 shrink-0 text-amber-300"
                      aria-hidden="true"
                    />
                  )}
                  <div>
                    <p className="font-semibold">
                      {whatsappConnected
                        ? 'Conectado e ativo para todos os fluxos de mensagens'
                        : 'Configure o número do estúdio para ativar os botões de WhatsApp'}
                    </p>
                    <p className="mt-0.5 text-[11px] opacity-85">
                      {whatsappConnected
                        ? 'Ao clicar em "Salvar WhatsApp", todos os fluxos do cliente e da administração passam a usar este número imediatamente.'
                        : 'Informe DDD + número (10 ou 11 dígitos). O DDI 55 do Brasil é aplicado automaticamente.'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-mq-border bg-mq-charcoal p-5 lg:col-span-5">
                <div className="flex items-center gap-2 text-mq-gold">
                  <ShieldCheck size={16} aria-hidden="true" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide">
                    Fluxos sincronizados em tempo real
                  </h3>
                </div>
                <ul className="space-y-2 text-xs text-mq-muted">
                  <li className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-mq-white/90">
                    1. Confirmação de novo agendamento (Cliente e Admin)
                  </li>
                  <li className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-mq-white/90">
                    2. Cancelamento no prazo, reagendamento e fila de espera
                  </li>
                  <li className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-mq-white/90">
                    3. Solicitação e decisão de renovação por atraso
                  </li>
                  <li className="rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-mq-white/90">
                    4. Confirmação com link único de conclusão de pré-cadastro
                  </li>
                </ul>
              </div>
            </div>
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

              {/* Regras gerais + tolerância de atraso + prévia */}
              <div className="space-y-4 lg:col-span-5">
                <div className="space-y-3.5 rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5">
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Regras da Agenda e Atrasos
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

                  {/* Tolerância de atraso (Módulo 2) */}
                  <div className="rounded-lg border border-mq-gold/35 bg-mq-black p-3">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="settings-late-tolerance"
                        className="text-xs font-semibold text-mq-gold"
                      >
                        Tolerância de atraso (em minutos)
                      </label>
                      <span className="font-mono text-xs font-bold text-mq-white tabular-nums">
                        {settings.lateToleranceMinutes} min
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-mq-muted">
                      Após este limite, agendamentos não iniciados passam
                      automaticamente para <strong>Suspenso por Atraso</strong>.
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {LATE_TOLERANCE_PRESETS.map((minutes) => {
                        const selected = settings.lateToleranceMinutes === minutes;
                        return (
                          <button
                            key={minutes}
                            type="button"
                            data-testid={`late-tolerance-preset-${minutes}`}
                            onClick={() =>
                              setSettings((prev) => ({
                                ...prev,
                                lateToleranceMinutes: minutes,
                              }))
                            }
                            className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                              selected
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                            }`}
                          >
                            {minutes} min
                          </button>
                        );
                      })}
                    </div>
                    <input
                      id="settings-late-tolerance"
                      data-testid="settings-late-tolerance-input"
                      type="number"
                      min={0}
                      max={180}
                      value={settings.lateToleranceMinutes}
                      onChange={(event) =>
                        setSettings((prev) => ({
                          ...prev,
                          lateToleranceMinutes: Math.max(
                            0,
                            Math.min(180, Number(event.target.value) || 0),
                          ),
                        }))
                      }
                      className="mt-2 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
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

                <div
                  data-testid="settings-preview-slots"
                  className="rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-mq-gold">
                      Prévia de horários (serviço de 1h)
                    </h3>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-mq-muted tabular-nums">
                      <Clock size={12} aria-hidden="true" />
                      {previewSlots.length} opções
                    </span>
                  </div>

                  {previewSlots.length === 0 ? (
                    <p className="mt-3 text-xs text-mq-muted">
                      Nenhum horário gerado com os turnos atuais.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-2.5">
                      {(
                        [
                          { key: 'morning', label: 'Manhã' },
                          { key: 'afternoon', label: 'Tarde' },
                          { key: 'night', label: 'Noite' },
                        ] as const
                      ).map((group) => {
                        const groupSlots = previewSlots.filter(
                          (slot) => slot.period === group.key,
                        );
                        if (groupSlots.length === 0) return null;
                        return (
                          <div
                            key={group.key}
                            data-testid={`settings-preview-${group.key}`}
                          >
                            <div className="mb-1 flex items-center justify-between text-[11px]">
                              <span className="font-semibold text-mq-white">
                                {group.label}
                              </span>
                              <span className="font-mono text-mq-muted tabular-nums">
                                {groupSlots.length}{' '}
                                {groupSlots.length === 1 ? 'horário' : 'horários'}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {groupSlots.map((slot) => (
                                <span
                                  key={`${group.key}-${slot.startTime}`}
                                  className="rounded-md border border-mq-border bg-mq-black px-2 py-1 font-mono text-[11px] text-mq-white tabular-nums"
                                >
                                  {slot.startTime}
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
