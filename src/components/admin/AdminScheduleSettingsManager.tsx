import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  MessageCircle,
  Save,
  ShieldCheck,
  Sliders,
  Timer,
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
import {
  formatWhatsappBrazilianDisplay,
  normalizeWhatsappPhone,
} from '../../utils/whatsapp';
import {
  fetchWhatsappVerificationSettings,
  updateWhatsappVerificationSettings,
} from '../../services/whatsappVerificationService';
import { toast } from '../../utils/toastBus';
import type { WhatsappOtpDispatchMode } from '../../utils/whatsappVerification';

interface AdminScheduleSettingsManagerProps {
  readonly sessionToken: string | null;
}

type SettingsTab = 'schedule' | 'rules' | 'whatsapp';
type MobileTurnosSubView = 'edit' | 'preview';

export function AdminScheduleSettingsManager({
  sessionToken,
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
  const [phoneInput, setPhoneInput] = useState<string>(() =>
    formatWhatsappBrazilianDisplay(initialCached?.phoneWhatsapp ?? ''),
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [saving, setSaving] = useState<boolean>(false);
  const [requireWhatsappFirstLogin, setRequireWhatsappFirstLogin] =
    useState<boolean>(() => initialCached?.requireWhatsappFirstLogin ?? true);
  const [otpDispatchMode, setOtpDispatchMode] =
    useState<WhatsappOtpDispatchMode>(
      () => initialCached?.whatsappOtpDispatchMode ?? 'free_assisted',
    );
  const [otpExpiryMinutes, setOtpExpiryMinutes] = useState<number>(
    () => initialCached?.whatsappOtpExpiryMinutes ?? 15,
  );
  const [savingOtpSettings, setSavingOtpSettings] = useState<boolean>(false);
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
        setPhoneInput(formatWhatsappBrazilianDisplay(data.phoneWhatsapp));
        if (typeof data.requireWhatsappFirstLogin === 'boolean') {
          setRequireWhatsappFirstLogin(data.requireWhatsappFirstLogin);
        }
        if (data.whatsappOtpDispatchMode) {
          setOtpDispatchMode(data.whatsappOtpDispatchMode);
        }
        if (typeof data.whatsappOtpExpiryMinutes === 'number') {
          setOtpExpiryMinutes(data.whatsappOtpExpiryMinutes);
        }
        // Sincroniza diretamente as configurações de verificação de 1º login
        const otpSettings = await fetchWhatsappVerificationSettings(sessionToken);
        setRequireWhatsappFirstLogin(otpSettings.requireWhatsappFirstLogin);
        setOtpDispatchMode(otpSettings.dispatchMode);
        setOtpExpiryMinutes(otpSettings.expiryMinutes);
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

  useEffect(() => {
    void loadSettings(Boolean(initialCached));
  }, [loadSettings, initialCached]);

  const handleSaveOtpSettings = async () => {
    if (savingOtpSettings) return;
    setSavingOtpSettings(true);
    try {
      const result = await updateWhatsappVerificationSettings(
        {
          requireWhatsappFirstLogin,
          dispatchMode: otpDispatchMode,
          expiryMinutes: otpExpiryMinutes,
        },
        sessionToken,
      );
      if (!result.ok) {
        toast.error(
          result.error ||
            'Não foi possível salvar a configuração de verificação no primeiro login.',
        );
        return;
      }
      toast.success(
        'Configurações de confirmação no primeiro login salvas com sucesso!',
      );
    } finally {
      setSavingOtpSettings(false);
    }
  };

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

  return (
    <div
      data-testid="admin-schedule-settings"
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4 lg:p-5"
    >
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 overflow-hidden"
      >
        {/* Cabeçalho fixo com 3 abas zero-scroll */}
        <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-mq-border bg-mq-charcoal px-4 py-3">
          <div className="flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h1 className="truncate font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl">
                Configurações do Estúdio
              </h1>
              <p className="hidden truncate text-xs text-mq-muted sm:block">
                Gerencie turnos, tolerância de atrasos e o WhatsApp Business do estúdio.
              </p>
            </div>

            <button
              type="submit"
              disabled={saving || loading}
              data-testid="settings-save-btn"
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-55 whitespace-nowrap lg:h-10 lg:px-4"
            >
              <Save size={14} aria-hidden="true" />
              <span>
                {saving
                  ? 'Salvando...'
                  : activeTab === 'whatsapp'
                    ? 'Salvar WhatsApp'
                    : 'Salvar'}
              </span>
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Seções de configuração"
            className="grid grid-cols-3 gap-1.5 border-t border-mq-border pt-2.5 sm:inline-flex"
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

            <button
              type="button"
              role="tab"
              data-testid="settings-tab-whatsapp"
              aria-selected={activeTab === 'whatsapp'}
              onClick={() => {
                setActiveTab('whatsapp');
                setFeedback(null);
              }}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap sm:px-3.5 sm:text-xs ${
                activeTab === 'whatsapp'
                  ? 'border-mq-gold bg-mq-gold text-mq-black'
                  : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
              }`}
            >
              <MessageCircle size={13} aria-hidden="true" />
              <span>WhatsApp</span>
            </button>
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
          ) : activeTab === 'whatsapp' ? (
            <div
              data-testid="admin-whatsapp-settings-panel"
              className="mq-scroll-isolated grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto pr-0.5 lg:grid-cols-12 lg:content-stretch"
            >
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-mq-border bg-mq-charcoal p-4 lg:col-span-5">
                <div>
                  <h2 className="font-display text-base font-semibold text-mq-white">
                    Central WhatsApp Business
                  </h2>
                  <p className="mt-0.5 text-xs text-mq-muted">
                    Número usado automaticamente em novos agendamentos,
                    cancelamentos, reagendamentos e pré-cadastros.
                  </p>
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
                    className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3.5 font-mono text-sm text-mq-white focus:border-mq-gold focus:outline-none"
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-mq-muted">
                    <span className="truncate">
                      DDI+DDD:{' '}
                      <strong className="font-mono text-mq-gold tabular-nums">
                        {normalizedWhatsappDigits || 'Aguardando'}
                      </strong>
                    </span>
                    <span className="shrink-0 font-mono text-mq-muted">
                      wa.me gratuito
                    </span>
                  </div>
                </div>

                <div
                  data-testid="whatsapp-connection-status"
                  className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
                    whatsappConnected
                      ? 'border-emerald-400/45 bg-emerald-950/30 text-emerald-100'
                      : 'border-amber-400/45 bg-amber-950/30 text-amber-100'
                  }`}
                >
                  {whatsappConnected ? (
                    <CheckCircle2
                      size={15}
                      className="mt-0.5 shrink-0 text-emerald-300"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertCircle
                      size={15}
                      className="mt-0.5 shrink-0 text-amber-300"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {whatsappConnected
                        ? 'Conectado e ativo para todos os fluxos'
                        : 'Informe DDD + número para ativar os botões'}
                    </p>
                    <p className="mt-0.5 text-[11px] opacity-85">
                      {whatsappConnected
                        ? 'Ao salvar, todos os fluxos do cliente e da administração usam este número imediatamente.'
                        : 'O DDI 55 do Brasil é aplicado automaticamente.'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Nova seção: Confirmação de Código no Primeiro Login */}
              <div
                data-testid="whatsapp-first-login-settings-card"
                className="flex flex-col justify-between gap-3.5 rounded-xl border border-mq-gold/35 bg-mq-charcoal p-4 lg:col-span-7"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-mq-gold">
                        <ShieldCheck size={16} aria-hidden="true" />
                        <h3 className="font-display text-base font-semibold text-mq-white">
                          Confirmação de Código no Primeiro Login
                        </h3>
                      </div>
                      <p className="mt-0.5 text-xs text-mq-muted">
                        Protege o cadastro exigindo validação do WhatsApp Business
                        com código de 6 dígitos no primeiro acesso da cliente.
                      </p>
                    </div>
                  </div>

                  {/* Toggle liga/desliga */}
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-mq-border bg-mq-black px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-mq-white">
                        Exigir código via WhatsApp Business no primeiro login do cliente
                      </p>
                      <p className="mt-0.5 text-[11px] text-mq-muted">
                        {requireWhatsappFirstLogin
                          ? 'Ativado: novas clientes confirmam o WhatsApp antes de agendar.'
                          : 'Desativado: clientes entram direto sem código de 6 dígitos.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={requireWhatsappFirstLogin}
                      data-testid="toggle-require-whatsapp-first-login"
                      onClick={() =>
                        setRequireWhatsappFirstLogin((prev) => !prev)
                      }
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
                        requireWhatsappFirstLogin
                          ? 'border-mq-gold bg-mq-gold'
                          : 'border-mq-white/20 bg-mq-charcoal'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-mq-black transition-transform ${
                          requireWhatsappFirstLogin
                            ? 'translate-x-6'
                            : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Seletor de modo de disparo */}
                  <div>
                    <label
                      htmlFor="settings-whatsapp-otp-mode"
                      className="block text-xs font-medium text-mq-white"
                    >
                      Modo de envio do código de 6 dígitos
                    </label>
                    <select
                      id="settings-whatsapp-otp-mode"
                      data-testid="select-whatsapp-otp-mode"
                      value={otpDispatchMode}
                      onChange={(event) =>
                        setOtpDispatchMode(
                          event.target.value as WhatsappOtpDispatchMode,
                        )
                      }
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white focus:border-mq-gold focus:outline-none"
                    >
                      <option value="free_assisted">
                        WhatsApp Business Gratuito (Envio em 1 toque pelo Admin)
                      </option>
                      <option value="selfhosted_webhook">
                        Envio Automático via Webhook Próprio
                      </option>
                      <option value="meta_cloud_api">
                        WhatsApp Cloud API
                      </option>
                    </select>
                  </div>

                  {/* Seletor de validade do código */}
                  <div>
                    <p className="text-xs font-medium text-mq-white">
                      Validade do código de 6 dígitos
                    </p>
                    <div className="mt-1.5 grid grid-cols-3 gap-2">
                      {[10, 15, 30].map((minutes) => {
                        const selected = otpExpiryMinutes === minutes;
                        return (
                          <button
                            key={minutes}
                            type="button"
                            data-testid={`otp-expiry-${minutes}`}
                            onClick={() => setOtpExpiryMinutes(minutes)}
                            className={`min-h-[40px] rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                              selected
                                ? 'border-mq-gold bg-mq-gold text-mq-black'
                                : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                            }`}
                          >
                            {minutes} minutos
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end border-t border-mq-border/70 pt-3">
                  <button
                    type="button"
                    data-testid="save-whatsapp-otp-settings-btn"
                    onClick={() => void handleSaveOtpSettings()}
                    disabled={savingOtpSettings}
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:brightness-105 disabled:opacity-60"
                  >
                    {savingOtpSettings ? (
                      <>
                        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                        <span>Salvando...</span>
                      </>
                    ) : (
                      <>
                        <Save size={14} aria-hidden="true" />
                        <span>Salvar Confirmação de 1º Login</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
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

