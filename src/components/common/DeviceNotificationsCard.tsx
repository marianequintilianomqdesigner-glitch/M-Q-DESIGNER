import { useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Laptop,
  Send,
  Share,
  ShieldAlert,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { usePushNotifications } from '../../hooks/usePushNotifications';
import { isCategoryOptionEnabled } from '../../utils/pushNotifications';
import { saveIosChannelPreference } from '../../utils/iosPwaDetection';
import { IosPwaChoiceModal } from '../pwa/IosPwaChoiceModal';
import { toast } from '../../utils/toastBus';

interface DeviceNotificationsCardProps {
  readonly userId: string;
  readonly isStaff: boolean;
  readonly adminSessionToken?: string | null;
  readonly compact?: boolean;
}

interface SwitchRowProps {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly onChange: (next: boolean) => void;
}

function SwitchRow({
  label,
  description,
  checked,
  disabled = false,
  testId,
  onChange,
}: SwitchRowProps) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="text-xs leading-snug font-medium text-mq-white">{label}</p>
        {description && (
          <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">{description}</p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-mq-gold/60 disabled:opacity-50 ${
          checked
            ? 'border-mq-gold bg-mq-gold'
            : 'border-mq-border bg-mq-black'
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
            checked
              ? 'translate-x-5 bg-mq-black'
              : 'translate-x-1 bg-mq-muted'
          }`}
        />
      </button>
    </div>
  );
}

export function DeviceNotificationsCard({
  userId,
  isStaff,
  adminSessionToken = null,
  compact = false,
}: DeviceNotificationsCardProps) {
  const push = usePushNotifications({
    userId,
    isStaff,
    adminSessionToken,
  });
  const [iosGuideOpen, setIosGuideOpen] = useState(false);

  const isMobileDevice =
    push.deviceType.startsWith('android') || push.deviceType.startsWith('ios');
  const isIosStandalone = push.deviceType === 'ios_pwa';

  const statusText = push.loading
    ? 'Verificando...'
    : push.isSubscribed && push.isEnabled
      ? 'Ativas neste dispositivo'
      : push.isSubscribed
        ? 'Pausadas neste dispositivo'
        : 'Não ativadas';

  return (
    <section
      data-testid="device-notifications-card"
      className={`flex min-h-0 flex-col rounded-xl border border-mq-border bg-mq-charcoal ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      }`}
    >
      {/* Cabeçalho do dispositivo atual */}
      <div className="flex items-center justify-between gap-3 border-b border-mq-border pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-mq-gold/45 bg-mq-black text-mq-gold">
            {push.isSubscribed && push.isEnabled ? (
              <BellRing size={17} aria-hidden="true" />
            ) : (
              <Bell size={17} aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-base leading-snug font-semibold text-mq-white sm:text-lg">
              Notificações deste Dispositivo
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-mq-muted">
              {isMobileDevice ? (
                <Smartphone size={12} className="shrink-0 text-mq-gold" aria-hidden="true" />
              ) : (
                <Laptop size={12} className="shrink-0 text-mq-gold" aria-hidden="true" />
              )}
              <span className="truncate" data-testid="device-push-label">
                {push.deviceLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span
                data-testid="device-push-status"
                className={
                  push.isSubscribed && push.isEnabled
                    ? 'font-semibold text-emerald-400'
                    : 'text-mq-muted'
                }
              >
                {statusText}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Feedback / erro inline */}
      {push.error && (
        <div
          role="alert"
          data-testid="device-push-error"
          className="mt-2.5 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/35 px-3 py-2 text-xs text-red-200"
        >
          <ShieldAlert size={14} className="mt-0.5 shrink-0 text-red-300" aria-hidden="true" />
          <span>{push.error}</span>
        </div>
      )}

      {push.feedback && !push.error && (
        <div
          role="status"
          data-testid="device-push-feedback"
          className="mt-2.5 flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-200"
        >
          <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-300" aria-hidden="true" />
          <span>{push.feedback}</span>
        </div>
      )}

      {/* Conteúdo principal */}
      {push.loading ? (
        <div className="py-6 text-center text-xs text-mq-muted">
          Verificando configurações deste dispositivo...
        </div>
      ) : push.isIosSafariPromptRequired ? (
        <div
          data-testid="ios-pwa-push-guide"
          className="mt-3 space-y-2.5 rounded-lg border border-mq-gold/40 bg-mq-black/80 p-3.5 text-xs text-mq-white"
        >
          <div className="flex items-center gap-2 font-semibold text-mq-gold">
            <Share size={15} aria-hidden="true" />
            <span>Instale o aplicativo no iPhone para ativar alertas</span>
          </div>
          <p className="leading-relaxed text-mq-muted">
            Para receber notificações no iPhone, toque em{' '}
            <strong className="text-mq-white">Compartilhar</strong>, selecione{' '}
            <strong className="text-mq-white">Adicionar à Tela de Início</strong>{' '}
            e abra o aplicativo instalado.
          </p>
          <ol className="list-decimal space-y-1 pl-4 text-[11px] text-mq-muted">
            <li>Toque no ícone de compartilhar na barra inferior do Safari.</li>
            <li>Escolha Adicionar à Tela de Início e confirme em Adicionar.</li>
            <li>Abra o ícone Mariane Quintiliano na sua tela inicial e ative os alertas aqui.</li>
          </ol>
          <button
            type="button"
            data-testid="open-ios-visual-guide-btn"
            onClick={() => setIosGuideOpen(true)}
            className="mt-2 flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
          >
            <Smartphone size={14} aria-hidden="true" />
            <span>Ver Guia Ilustrado (3 Passos)</span>
          </button>
        </div>
      ) : push.permission === 'denied' ? (
        <div
          data-testid="push-permission-denied-guide"
          className="mt-3 space-y-2 rounded-lg border border-amber-500/40 bg-amber-950/25 p-3.5 text-xs"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-300">
            <BellOff size={15} aria-hidden="true" />
            <span>Notificações bloqueadas neste navegador</span>
          </div>
          <p className="leading-relaxed text-mq-muted">
            Para reativar, clique no ícone de cadeado ou ajustes ao lado do
            endereço do site nas configurações do navegador, mude{' '}
            <strong className="text-mq-white">Notificações</strong> para{' '}
            <strong className="text-mq-white">Permitir</strong> e recarregue a página.
          </p>
        </div>
      ) : !push.isSubscribed ? (
        <div className="mt-3 space-y-3">
          <div className="rounded-lg border border-mq-border bg-mq-black/70 p-3.5 text-xs leading-relaxed text-mq-muted">
            Ative para receber alertas instantâneos de agendamentos,
            reagendamentos, cancelamentos e recibos diretamente neste aparelho,
            mesmo com o aplicativo minimizado. Cada celular ou computador possui
            seu próprio controle independente.
          </div>

          <button
            type="button"
            data-testid="enable-device-push-btn"
            disabled={push.busy}
            onClick={() => {
              void push.enableOnThisDevice();
            }}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <BellRing size={15} aria-hidden="true" />
            <span>
              {push.busy
                ? 'Ativando neste dispositivo...'
                : isIosStandalone
                  ? 'Ativar Push Inteligente neste iPhone'
                  : 'Ativar notificações neste dispositivo'}
            </span>
          </button>

          <button
            type="button"
            data-testid="send-test-push-btn"
            disabled={push.busy}
            onClick={() => {
              void push.sendTestNotification();
            }}
            className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3 py-2 text-center text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
          >
            <Send size={13} className="shrink-0" aria-hidden="true" />
            <span>Enviar Notificação de Teste neste Dispositivo</span>
          </button>
        </div>
      ) : (
        <div className="mt-2.5 flex min-h-0 flex-1 flex-col gap-2.5">
          {/* Controles principais do dispositivo */}
          <div className="rounded-lg border border-mq-border bg-mq-black/75 px-3 py-1.5 divide-y divide-mq-border/70">
            <SwitchRow
              label="Notificações ativas neste dispositivo"
              description="Pausa ou retoma alertas apenas neste aparelho"
              checked={push.isEnabled}
              disabled={push.busy}
              testId="toggle-device-push-enabled"
              onChange={(next) => {
                void push.toggleEnabled(next);
              }}
            />
            <div className="flex items-center justify-between gap-3 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                {push.soundEnabled ? (
                  <Volume2 size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
                ) : (
                  <VolumeX size={14} className="shrink-0 text-mq-muted" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-mq-white">
                    Som e vibração
                  </p>
                  <p className="truncate text-[11px] text-mq-muted">
                    Alerta sonoro ao receber nova notificação
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={push.soundEnabled}
                aria-label="Som e vibração"
                data-testid="toggle-device-push-sound"
                disabled={push.busy || !push.isEnabled}
                onClick={() => {
                  void push.toggleSound(!push.soundEnabled);
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-mq-gold/60 disabled:opacity-50 ${
                  push.soundEnabled
                    ? 'border-mq-gold bg-mq-gold'
                    : 'border-mq-border bg-mq-black'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block h-4 w-4 rounded-full transition-transform duration-150 ${
                    push.soundEnabled
                      ? 'translate-x-5 bg-mq-black'
                      : 'translate-x-1 bg-mq-muted'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Categorias individuais */}
          <div className="mq-scroll-isolated max-h-[260px] rounded-lg border border-mq-border bg-mq-black/55 px-3 py-1 divide-y divide-mq-border/60">
            {push.categoryOptions.map((option) => (
              <SwitchRow
                key={option.id}
                label={option.label}
                description={option.description}
                checked={isCategoryOptionEnabled(push.preferences, option)}
                disabled={push.busy || !push.isEnabled}
                testId={`toggle-push-cat-${option.id}`}
                onChange={(next) => {
                  void push.toggleCategory(option, next);
                }}
              />
            ))}
          </div>

          {/* Ações de teste e remoção */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              data-testid="send-test-push-btn"
              disabled={push.busy || !push.isEnabled}
              onClick={() => {
                void push.sendTestNotification();
              }}
              className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-gold/10 px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50"
            >
              <Send size={13} aria-hidden="true" />
              <span>Enviar Notificação de Teste neste Dispositivo</span>
            </button>

            <button
              type="button"
              data-testid="remove-device-push-btn"
              disabled={push.busy}
              onClick={() => {
                void push.disableAndRemove();
              }}
              className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-medium text-mq-muted transition-colors hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Desconectar dispositivo</span>
            </button>
          </div>
        </div>
      )}

      {/* Diagnóstico compacto deste dispositivo */}
      {!push.loading && (
        <div
          data-testid="device-notifications-diagnostics"
          className="mt-3 rounded-lg border border-mq-border bg-mq-black/65 px-3 py-2.5"
        >
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
            Diagnóstico deste Dispositivo
          </p>
          <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2 sm:gap-2">
            <div className="flex items-center justify-between gap-2 rounded-md border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5">
              <span className="text-mq-muted">Service Worker</span>
              <span
                className={
                  push.swStatus === 'active'
                    ? 'font-semibold text-emerald-400'
                    : push.swStatus === 'registering'
                      ? 'font-semibold text-mq-gold'
                      : 'text-mq-muted'
                }
              >
                {push.swStatus === 'active'
                  ? 'Ativo'
                  : push.swStatus === 'registering'
                    ? 'Pronto (PWA)'
                    : 'Local'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5">
              <span className="text-mq-muted">Permissão</span>
              <span
                className={
                  push.permission === 'granted'
                    ? 'font-semibold text-emerald-400'
                    : push.permission === 'denied'
                      ? 'font-semibold text-red-300'
                      : 'text-mq-gold'
                }
              >
                {push.permission === 'granted'
                  ? 'Permitida'
                  : push.permission === 'denied'
                    ? 'Bloqueada'
                    : push.permission === 'default'
                      ? 'Pendente'
                      : 'Indisponível'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5">
              <span className="text-mq-muted">Tempo Real</span>
              <span
                className={
                  push.realtimeStatus === 'connected'
                    ? 'font-semibold text-emerald-400'
                    : 'text-mq-gold'
                }
              >
                {push.realtimeStatus === 'connected' ? 'Conectado' : 'Ativo'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-mq-border/70 bg-mq-charcoal/70 px-2.5 py-1.5">
              <span className="text-mq-muted">Push Web</span>
              <span
                className={
                  push.vapidStatus === 'configured'
                    ? 'font-semibold text-emerald-400'
                    : 'text-mq-gold'
                }
              >
                {push.vapidStatus === 'configured'
                  ? 'Configurado'
                  : push.vapidStatus === 'checking'
                    ? 'Verificando'
                    : 'Modo Local'}
              </span>
            </div>
          </div>
        </div>
      )}
      <IosPwaChoiceModal
        open={iosGuideOpen}
        initialStep="guide"
        onClose={() => setIosGuideOpen(false)}
        onChooseChannel={async (channel) => {
          await saveIosChannelPreference(channel, userId);
          if (channel === 'gmail') {
            toast.success('Preferência salva: avisos automáticos pelo Gmail.');
          }
        }}
      />
    </section>
  );
}
