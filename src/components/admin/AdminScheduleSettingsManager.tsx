import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  SettingsAccountSkeleton,
  SmartScreenGate,
} from '../ui/ScreenSkeleton';
import { isCachedValueFresh } from '../../utils/queryCache';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  Bot,
  CheckCircle2,
  Clock,
  Save,
  Sliders,
  Timer,
  AlertCircle,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import {
  fetchAdminBusinessSettings,
  peekCachedAdminBusinessSettings,
  updateAdminBusinessSettings,
} from '../../services/appointmentsService';
import {
  DEFAULT_BUSINESS_SETTINGS,
  generateAvailableSlots,
  getContiguousShiftLinks,
  LATE_TOLERANCE_PRESETS,
  validateBusinessSettingsInput,
  type BusinessSettingsData,
} from '../../utils/scheduling';
import {
  parseClampedInteger,
  sanitizeIntegerInput,
} from '../../utils/numericInput';
import { AdminGmailPushBotPanel } from './AdminGmailPushBotPanel';

interface AdminScheduleSettingsManagerProps {
  readonly sessionToken: string | null;
  readonly hideBotTab?: boolean;
}

type SettingsTab = 'schedule' | 'rules' | 'bot';
type MobileTurnosSubView = 'edit' | 'preview';

export function AdminScheduleSettingsManager({
  sessionToken,
  hideBotTab = false,
}: AdminScheduleSettingsManagerProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const initialCached = useMemo(
    () => peekCachedAdminBusinessSettings(sessionToken),
    [sessionToken],
  );

  const [activeTab, setActiveTab] = useState<SettingsTab>('schedule');
  const [mobileTurnosView, setMobileTurnosView] =
    useState<MobileTurnosSubView>('edit');
  const [settings, setSettings] = useState<BusinessSettingsData>(
    () => initialCached ?? DEFAULT_BUSINESS_SETTINGS,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [saving, setSaving] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success';
    readonly message: string;
  } | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  const loadSettings = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await fetchAdminBusinessSettings(sessionToken);
        setSettings(data);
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
    },
    [sessionToken],
  );

  const hasLoadedOnceRef = useRef<boolean>(Boolean(initialCached));

  useEffect(() => {
    if (!hasLoadedOnceRef.current || !isCachedValueFresh('settings:admin')) {
      void loadSettings(hasLoadedOnceRef.current).then(() => {
        hasLoadedOnceRef.current = true;
      });
    }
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

  const contiguousLinks = useMemo(
    () => getContiguousShiftLinks(settings),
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
      invalidateSmartCache(
        ['studio_policies', 'settings', 'appointments', 'pendencies', 'boot'],
        { backgroundRefresh: true },
      );
      setFeedback({
        type: 'success',
        message:
          'Horários, tolerância de atraso e regras da agenda atualizados com sucesso.',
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

  const renderPreviewPanel = () => (
    <div
      data-testid="settings-preview-slots"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border pb-2.5">
        <h3 className="text-xs font-semibold text-mq-gold">
          Prévia de horários (serviço de 1h)
        </h3>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-mq-muted tabular-nums">
          <Clock size={12} aria-hidden="true" />
          {previewSlots.length} opções
        </span>
      </div>

      {previewSlots.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-xs text-mq-muted">
            Nenhum horário gerado com os turnos atuais.
          </p>
        </div>
      ) : (
        <div className="mq-scroll-isolated mt-3 flex min-h-0 flex-1 flex-col gap-2.5 pr-0.5">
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
            const maxVisible = isDesktop ? 8 : 6;
            const shown = groupSlots.slice(0, maxVisible);
            const extra = Math.max(0, groupSlots.length - shown.length);
            return (
              <div
                key={group.key}
                data-testid={`settings-preview-${group.key}`}
                className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5"
              >
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-mq-white">
                    {group.label}
                  </span>
                  <span className="font-mono text-mq-muted tabular-nums">
                    {groupSlots.length}{' '}
                    {groupSlots.length === 1 ? 'horário' : 'horários'}
                  </span>
                </div>
                {groupSlots.length === 0 ? (
                  <p className="text-[11px] text-mq-muted/70">Turno fechado</p>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {shown.map((slot) => (
                      <span
                        key={`${group.key}-${slot.startTime}`}
                        className="rounded border border-mq-border bg-mq-charcoal px-2 py-0.5 font-mono text-[11px] text-mq-white tabular-nums"
                      >
                        {slot.startTime}
                      </span>
                    ))}
                    {extra > 0 && (
                      <span className="rounded border border-mq-gold/40 bg-mq-gold/10 px-2 py-0.5 font-mono text-[11px] text-mq-gold tabular-nums">
                        +{extra}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  if (loading && !hasLoadedOnceRef.current) {
    return (
      <SmartScreenGate
        isInitialLoading={true}
        skeleton={<SettingsAccountSkeleton />}
      >
        {null}
      </SmartScreenGate>
    );
  }

  return (
    <div
      data-testid="admin-schedule-settings"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
        hideBotTab ? '' : 'p-3 sm:p-4 lg:p-5'
      }`}
    >
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 overflow-hidden"
      >
        {/* Cabeçalho fixo com abas zero-scroll */}
        <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
          <div className="flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
                Horários e Regras do Estúdio
              </h1>
            </div>

            {activeTab !== 'bot' && (
              <button
                type="submit"
                disabled={saving || loading}
                data-testid="settings-save-btn"
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55 whitespace-nowrap lg:h-10 lg:px-4"
              >
                <Save size={14} aria-hidden="true" />
                <span>{saving ? 'Salvando...' : 'Salvar'}</span>
              </button>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Seções de configuração"
            className={`grid gap-1.5 border-t border-mq-border pt-2.5 sm:inline-flex ${
              hideBotTab ? 'grid-cols-2' : 'grid-cols-3'
            }`}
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
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3.5 sm:text-xs ${
                activeTab === 'schedule'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
              }`}
            >
              <Clock size={13} aria-hidden="true" />
              <span>Turnos</span>
            </button>

            <button
              type="button"
              role="tab"
              data-testid="settings-tab-rules"
              aria-selected={activeTab === 'rules'}
              onClick={() => {
                setActiveTab('rules');
                setFeedback(null);
              }}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3.5 sm:text-xs ${
                activeTab === 'rules'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
              }`}
            >
              <Sliders size={13} aria-hidden="true" />
              <span>Regras</span>
            </button>

            {!hideBotTab && (
              <button
                type="button"
                role="tab"
                data-testid="settings-tab-bot"
                aria-selected={activeTab === 'bot'}
                onClick={() => {
                  setActiveTab('bot');
                  setFeedback(null);
                }}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3.5 sm:text-xs ${
                  activeTab === 'bot'
                    ? 'border-mq-gold bg-mq-gold text-mq-black'
                    : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                }`}
              >
                <Bot size={13} aria-hidden="true" />
                <span className="sm:hidden">Gmail e Push</span>
                <span className="hidden sm:inline">Robô Gmail e Push PWA</span>
              </button>
            )}
          </div>
        </div>

        {feedback && (
          <div
            role="alert"
            className={`flex shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2 text-xs ${
              feedback.type === 'error'
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-mq-gold/50 bg-mq-gold/10 text-mq-white'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertCircle
                size={14}
                className="shrink-0 text-red-300"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                size={14}
                className="shrink-0 text-mq-gold"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{feedback.message}</span>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {loading ? (
            <div className="flex flex-1 items-center justify-center">
              <p className="text-sm text-mq-muted">
                Carregando configurações do estúdio...
              </p>
            </div>
          ) : activeTab === 'bot' ? (
            <AdminGmailPushBotPanel sessionToken={sessionToken} />
          ) : activeTab === 'rules' ? (
            <div className="mq-scroll-isolated grid min-h-0 flex-1 grid-cols-1 content-start gap-3 pr-0.5 lg:grid-cols-12 lg:content-stretch">
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-7">
                <div className="flex items-center gap-2">
                  <Timer size={16} className="text-mq-gold" aria-hidden="true" />
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Tolerância de Atraso
                  </h2>
                </div>

                <div className="rounded-lg border border-mq-gold/35 bg-mq-black p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="settings-late-tolerance"
                      className="text-xs font-semibold text-mq-gold"
                    >
                      Tolerância de atraso (referência)
                    </label>
                    <span className="font-mono text-xs font-bold text-mq-white tabular-nums">
                      {settings.lateToleranceMinutes} min
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-mq-muted">
                    Exibido nas regras da cliente. A alteração de status para{' '}
                    <strong>Suspenso por Atraso</strong> é feita manualmente pela
                    administradora na Agenda.
                  </p>
                  <div className="mt-2.5 grid grid-cols-5 gap-1.5">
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
                          className={`rounded-md border py-1.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                            selected
                              ? 'border-mq-gold bg-mq-gold text-mq-black'
                              : 'border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white'
                          }`}
                        >
                          {minutes}m
                        </button>
                      );
                    })}
                  </div>
                  <input
                    id="settings-late-tolerance"
                    data-testid="settings-late-tolerance-input"
                    type="text"
                    inputMode="numeric"
                    value={String(settings.lateToleranceMinutes)}
                    onChange={(event) => {
                      const sanitized = sanitizeIntegerInput(event.target.value, 3);
                      setSettings((prev) => ({
                        ...prev,
                        lateToleranceMinutes: parseClampedInteger(sanitized, {
                          min: 0,
                          max: 180,
                          fallback: 0,
                        }),
                      }));
                    }}
                    placeholder="15"
                    className="mt-2.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-5">
                <h2 className="font-display text-base font-semibold text-mq-white">
                  Identificação e Prazos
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
                    className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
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
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    >
                      <option value={0}>0 min (sem intervalo)</option>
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
                      type="text"
                      inputMode="numeric"
                      value={String(settings.cancellationLimitHours)}
                      onChange={(event) => {
                        const sanitized = sanitizeIntegerInput(event.target.value, 3);
                        setSettings((prev) => ({
                          ...prev,
                          cancellationLimitHours: parseClampedInteger(sanitized, {
                            min: 0,
                            max: 168,
                            fallback: 0,
                          }),
                        }));
                      }}
                      placeholder="24"
                      className="mt-1 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>
          ) : isDesktop ? (
            <div className="grid min-h-0 flex-1 grid-cols-12 gap-4 overflow-hidden">
              {/* Esquerda: Turnos */}
              <div className="col-span-7 flex min-h-0 flex-col justify-between gap-2.5 overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Turnos de Funcionamento
                  </h2>
                  {(contiguousLinks.morningToAfternoon ||
                    contiguousLinks.afternoonToNight) && (
                    <span
                      data-testid="contiguous-shifts-badge"
                      className="rounded-md border border-mq-gold/50 bg-mq-gold/10 px-2 py-0.5 text-[10px] font-semibold text-mq-gold"
                    >
                      {contiguousLinks.morningToAfternoon &&
                      contiguousLinks.afternoonToNight
                        ? 'Turnos contínuos: Manhã → Tarde → Noite'
                        : contiguousLinks.morningToAfternoon
                          ? 'Turnos contínuos: Manhã → Tarde'
                          : 'Turnos contínuos: Tarde → Noite'}
                    </span>
                  )}
                </div>
                <p className="shrink-0 text-[11px] text-mq-muted">
                  Dica: para permitir atendimentos que atravessam turnos (ex.: 10:00 às 14:00), defina o término de um turno igual ao início do próximo (ex.: 12:50 e 12:50).
                </p>

                <div className="flex min-h-0 flex-1 flex-col justify-between gap-2.5">
                  {shifts.map((shift) => {
                    const enabled = Boolean(shift.start && shift.end);
                    return (
                      <div
                        key={shift.key}
                        className="rounded-lg border border-mq-border bg-mq-black px-3.5 py-2.5"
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
                          <div className="mt-2 grid grid-cols-2 gap-3">
                            <div>
                              <label
                                htmlFor={`shift-${shift.key}-start`}
                                className="block text-[10px] text-mq-muted"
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
                                className="mt-0.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`shift-${shift.key}-end`}
                                className="block text-[10px] text-mq-muted"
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
                                className="mt-0.5 h-9 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2.5 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Direita: Prévia de horários */}
              <div className="col-span-5 flex min-h-0 flex-col overflow-hidden">
                {renderPreviewPanel()}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
              <div className="grid shrink-0 grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-black p-1">
                <button
                  type="button"
                  onClick={() => setMobileTurnosView('edit')}
                  className={`h-8 rounded-md text-xs font-semibold transition-colors ${
                    mobileTurnosView === 'edit'
                      ? 'bg-mq-gold text-mq-black'
                      : 'text-mq-muted'
                  }`}
                >
                  Configurar Turnos
                </button>
                <button
                  type="button"
                  onClick={() => setMobileTurnosView('preview')}
                  className={`h-8 rounded-md text-xs font-semibold transition-colors ${
                    mobileTurnosView === 'preview'
                      ? 'bg-mq-gold text-mq-black'
                      : 'text-mq-muted'
                  }`}
                >
                  Prévia ({previewSlots.length})
                </button>
              </div>

              {mobileTurnosView === 'preview' ? (
                renderPreviewPanel()
              ) : (
                <div className="mq-scroll-isolated flex min-h-0 flex-1 flex-col justify-start gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-3.5">
                  {shifts.map((shift) => {
                    const enabled = Boolean(shift.start && shift.end);
                    return (
                      <div
                        key={shift.key}
                        className="rounded-lg border border-mq-border bg-mq-black px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-mq-white">
                            {shift.label}
                          </span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-mq-muted">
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
                          <div className="mt-1.5 grid grid-cols-2 gap-2">
                            <input
                              aria-label={`${shift.label} início`}
                              type="time"
                              value={shift.start ?? ''}
                              onChange={(event) =>
                                setSettings((prev) => ({
                                  ...prev,
                                  [`${shift.key}Start`]: event.target.value,
                                }))
                              }
                              className="h-8 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                            />
                            <input
                              aria-label={`${shift.label} término`}
                              type="time"
                              value={shift.end ?? ''}
                              onChange={(event) =>
                                setSettings((prev) => ({
                                  ...prev,
                                  [`${shift.key}End`]: event.target.value,
                                }))
                              }
                              className="h-8 w-full rounded-lg border border-mq-border bg-mq-charcoal px-2 font-mono text-xs text-mq-white [color-scheme:dark] focus:border-mq-gold focus:outline-none"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </form>
    </div>
  );
}

