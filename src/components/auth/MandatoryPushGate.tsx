import { useState, type ReactNode } from 'react';
import {
  BellOff,
  BellRing,
  HelpCircle,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useMandatoryPushGate } from '../../hooks/useMandatoryPushGate';
import { BrandLogo } from '../brand/BrandLogo';
import { PwaInstallHelpModal } from '../PwaInstallHelpModal';

export interface MandatoryPushGateProps {
  /** Ativa a trava obrigatória (ex.: sessão real autenticada com Supabase). */
  readonly active?: boolean;
  readonly audienceLabel?: 'cliente' | 'administrador';
  readonly userName?: string;
  readonly onSignOut?: () => Promise<void> | void;
  readonly children: ReactNode;
}

/**
 * Trava obrigatória de Notificações Push PWA 100% real antes de liberar o painel
 * (Cliente e Administrador, Mobile e Desktop).
 * - Exige permissão nativa e assinatura Web Push ativa, sem atalhos ou pulos.
 * - iPhone fora do modo standalone: exibe automaticamente o guia ilustrado SVG
 *   ensinando a adicionar à Tela de Início e abrir pelo ícone instalado.
 * - Permissão negada: exibe instruções claras de desbloqueio + botão "Já liberei, verificar novamente".
 */
export function MandatoryPushGate({
  active = true,
  audienceLabel = 'cliente',
  userName,
  onSignOut,
  children,
}: MandatoryPushGateProps) {
  const gate = useMandatoryPushGate();
  const [helpModalOpen, setHelpModalOpen] = useState(false);

  if (!active || gate.isReady) {
    return <>{children}</>;
  }

  const firstName = userName?.trim().split(/\s+/)[0] || '';
  const isAdminAudience = audienceLabel === 'administrador';

  return (
    <div
      data-testid="mandatory-push-gate"
      data-push-status={gate.status}
      data-audience={audienceLabel}
      className="flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-mq-black pb-[var(--safe-bottom)] text-mq-white"
    >
      <div aria-hidden="true" className="safe-top-strip" />

      <header className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-charcoal px-4 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <BrandLogo size="sm" />
          <span className="truncate font-display text-sm font-semibold text-mq-white sm:text-base">
            Mariane Quintiliano
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="mandatory-gate-help-btn"
            onClick={() => setHelpModalOpen(true)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-mq-gold/50 bg-mq-black px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/15 whitespace-nowrap"
          >
            <HelpCircle size={13} aria-hidden="true" />
            <span>Ajuda / Instalar App</span>
          </button>

          {onSignOut && (
            <button
              type="button"
              onClick={() => {
                void onSignOut();
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-muted transition-colors hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
            >
              <LogOut size={13} aria-hidden="true" />
              <span>Sair</span>
            </button>
          )}
        </div>
      </header>

      <main className="mq-scroll-isolated flex min-h-0 flex-1 items-center justify-center p-4">
        {gate.status === 'ios_safari_required' ? (
          <div className="w-full max-w-[440px]">
            <PwaInstallHelpModal
              open
              embedded
              initialTab="iphone"
              requirePushNotice
            />
          </div>
        ) : (
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-mq-gold/55 bg-mq-charcoal p-5 shadow-2xl">
            <div className="flex flex-col items-center text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-mq-gold/60 bg-mq-gold/15 text-mq-gold">
                {gate.status === 'denied' ? (
                  <BellOff size={22} aria-hidden="true" />
                ) : (
                  <ShieldCheck size={24} aria-hidden="true" />
                )}
              </span>

              <h1 className="mt-3 font-display text-xl font-semibold leading-snug text-mq-white">
                {gate.status === 'denied'
                  ? 'Notificações Bloqueadas neste Aparelho'
                  : 'Ative as Notificações Push para Entrar'}
              </h1>

              <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
                {firstName ? (
                  <>
                    Olá, <strong className="text-mq-white">{firstName}</strong>!{' '}
                  </>
                ) : null}
                {isAdminAudience
                  ? 'Para acompanhar agendamentos, cancelamentos, mensagens e alertas do estúdio em tempo real, permita as notificações Push neste aparelho.'
                  : 'Para receber confirmações, lembretes e avisos da sua agenda diretamente neste aparelho, permita as notificações Push.'}
              </p>
            </div>

            {gate.status === 'denied' ? (
              <div className="space-y-3">
                <div className="space-y-2 rounded-xl border border-amber-400/50 bg-amber-950/30 p-3.5 text-xs text-amber-100">
                  <p className="font-semibold text-amber-200">
                    Como liberar agora:
                  </p>
                  <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-amber-100/90">
                    <li>
                      <strong>Chrome no Computador ou Android:</strong> toque no
                      ícone de cadeado ou configurações ao lado do endereço do
                      site e altere <strong>Notificações</strong> para{' '}
                      <strong>Permitir</strong>.
                    </li>
                    <li>
                      <strong>iPhone (App na Tela de Início):</strong> abra{' '}
                      <strong>Ajustes</strong>, localize{' '}
                      <strong>Mariane Quintiliano</strong> e ative{' '}
                      <strong>Notificações</strong>.
                    </li>
                  </ul>
                </div>

                <button
                  type="button"
                  data-testid="mandatory-gate-recheck-btn"
                  onClick={() => {
                    void gate.refreshStatus();
                  }}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  <span>Já liberei, verificar novamente</span>
                </button>
              </div>
            ) : gate.status === 'unsupported' ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-amber-400/45 bg-mq-black/80 p-3.5 text-xs leading-relaxed text-mq-muted">
                  Este navegador não oferece suporte completo a notificações Push
                  PWA. Abra a plataforma no{' '}
                  <strong className="text-mq-white">Google Chrome</strong>,{' '}
                  <strong className="text-mq-white">Microsoft Edge</strong> ou no{' '}
                  <strong className="text-mq-white">
                    Safari do iPhone instalado na Tela de Início
                  </strong>
                  .
                </div>
                <button
                  type="button"
                  onClick={() => setHelpModalOpen(true)}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  <HelpCircle size={15} aria-hidden="true" />
                  <span>Ver como instalar no meu aparelho</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="mandatory-gate-allow-btn"
                disabled={gate.isRequesting || gate.isChecking}
                onClick={() => {
                  void gate.activatePush();
                }}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-sm font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {gate.isRequesting || gate.isChecking ? (
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                ) : (
                  <BellRing size={16} aria-hidden="true" />
                )}
                <span>
                  {gate.isRequesting
                    ? 'Ativando notificações...'
                    : gate.isChecking
                      ? 'Verificando aparelho...'
                      : 'Permitir Notificações Agora'}
                </span>
              </button>
            )}
          </div>
        )}
      </main>

      <PwaInstallHelpModal
        open={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
      />
    </div>
  );
}
