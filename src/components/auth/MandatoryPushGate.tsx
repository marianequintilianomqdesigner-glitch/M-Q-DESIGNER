import { useCallback, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BellOff,
  BellRing,
  Check,
  Copy,
  ExternalLink,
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
 * - Navegadores internos (WhatsApp, Instagram, Facebook, TikTok): exibe aviso claro
 *   com botão "Copiar Link do Site" para abrir no Chrome (Android) ou Safari (iPhone).
 * - iPhone fora do modo standalone: exibe automaticamente o guia ilustrado SVG
 *   ensinando a adicionar à Tela de Início e abrir pelo ícone instalado.
 * - Permissão negada: exibe instruções claras por dispositivo + botão "Já liberei, verificar novamente".
 * - Erro real: exibe o motivo visivelmente + botão "Tentar novamente".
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
  const [linkCopied, setLinkCopied] = useState(false);

  const handleCopySiteUrl = useCallback(async () => {
    const url =
      typeof window !== 'undefined'
        ? window.location.href
        : 'https://www.marianemqnaildesigner.com.br';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const input = document.createElement('input');
        input.value = url;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 3000);
    } catch {
      setLinkCopied(false);
    }
  }, []);

  if (!active || gate.isReady) {
    return <>{children}</>;
  }

  const firstName = userName?.trim().split(/\s+/)[0] || '';
  const isAdminAudience = audienceLabel === 'administrador';
  const appLabel = gate.inAppBrowserName ?? 'navegador interno';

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
                ) : gate.status === 'in_app_browser' ? (
                  <ExternalLink size={22} aria-hidden="true" />
                ) : (
                  <ShieldCheck size={24} aria-hidden="true" />
                )}
              </span>

              <h1 className="mt-3 font-display text-xl font-semibold leading-snug text-mq-white">
                {gate.status === 'denied'
                  ? 'Notificações Bloqueadas neste Aparelho'
                  : gate.status === 'in_app_browser'
                    ? 'Abra no Chrome ou Safari para Ativar'
                    : 'Ative as Notificações Push para Entrar'}
              </h1>

              <p className="mt-1.5 text-xs leading-relaxed text-mq-muted">
                {firstName ? (
                  <>
                    Olá, <strong className="text-mq-white">{firstName}</strong>!{' '}
                  </>
                ) : null}
                {gate.status === 'in_app_browser'
                  ? `Você abriu o site dentro do ${appLabel}, que bloqueia notificações Push. Copie o link abaixo e abra no navegador oficial do celular.`
                  : isAdminAudience
                    ? 'Para acompanhar agendamentos, cancelamentos, mensagens e alertas do estúdio em tempo real, permita as notificações Push neste aparelho.'
                    : 'Para receber confirmações, lembretes e avisos da sua agenda diretamente neste aparelho, permita as notificações Push.'}
              </p>
            </div>

            {gate.status === 'in_app_browser' ? (
              <div
                data-testid="mandatory-gate-inapp-warning"
                className="space-y-3"
              >
                <div className="space-y-1.5 rounded-xl border border-amber-400/50 bg-amber-950/30 p-3.5 text-xs text-amber-100">
                  <p className="font-semibold text-amber-200">
                    Como abrir fora do {appLabel}:
                  </p>
                  <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-amber-100/90">
                    <li>
                      <strong>No Android:</strong> toque no botão abaixo para
                      copiar o link, abra o <strong>Google Chrome</strong> e
                      cole na barra de endereços (ou toque nos 3 pontinhos e em{' '}
                      <strong>Abrir no Chrome</strong>).
                    </li>
                    <li>
                      <strong>No iPhone:</strong> toque em{' '}
                      <strong>Abrir no Safari</strong> ou copie o link abaixo e
                      cole no <strong>Safari</strong>.
                    </li>
                  </ul>
                </div>

                <button
                  type="button"
                  data-testid="mandatory-gate-copy-link-btn"
                  onClick={() => {
                    void handleCopySiteUrl();
                  }}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
                >
                  {linkCopied ? (
                    <Check size={15} aria-hidden="true" />
                  ) : (
                    <Copy size={15} aria-hidden="true" />
                  )}
                  <span>
                    {linkCopied
                      ? 'Link copiado! Cole no Chrome ou Safari'
                      : 'Copiar Link do Site'}
                  </span>
                </button>
              </div>
            ) : gate.status === 'denied' ? (
              <div className="space-y-3">
                <div className="space-y-2 rounded-xl border border-amber-400/50 bg-amber-950/30 p-3.5 text-xs text-amber-100">
                  <p className="font-semibold text-amber-200">
                    Como liberar agora:
                  </p>
                  <ul className="list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-amber-100/90">
                    <li>
                      <strong>Android (Google Chrome):</strong> toque no ícone
                      de configurações/cadeado ao lado do endereço do site, entre
                      em <strong>Permissões</strong> e mude{' '}
                      <strong>Notificações</strong> para{' '}
                      <strong>Permitir</strong>.
                    </li>
                    <li>
                      <strong>iPhone (App na Tela de Início):</strong> abra{' '}
                      <strong>Ajustes</strong>, localize{' '}
                      <strong>Mariane Quintiliano</strong> e ative{' '}
                      <strong>Notificações</strong>.
                    </li>
                    <li>
                      <strong>Computador (Chrome ou Edge):</strong> clique no
                      cadeado ao lado do endereço do site e altere{' '}
                      <strong>Notificações</strong> para{' '}
                      <strong>Permitir</strong>.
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
                  onClick={() => {
                    void handleCopySiteUrl();
                  }}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-mq-gold/60 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                >
                  {linkCopied ? (
                    <Check size={15} aria-hidden="true" />
                  ) : (
                    <Copy size={15} aria-hidden="true" />
                  )}
                  <span>
                    {linkCopied ? 'Link copiado!' : 'Copiar Link do Site'}
                  </span>
                </button>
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
              <div className="space-y-3">
                {gate.lastError && (
                  <div
                    role="alert"
                    data-testid="mandatory-gate-error-box"
                    className="flex items-start gap-2 rounded-xl border border-rose-400/50 bg-rose-950/35 p-3 text-left text-[11px] leading-relaxed text-rose-100"
                  >
                    <AlertTriangle
                      size={15}
                      className="mt-0.5 shrink-0 text-rose-300"
                      aria-hidden="true"
                    />
                    <span>{gate.lastError}</span>
                  </div>
                )}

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
                        : gate.lastError || gate.status === 'needs_subscription'
                          ? 'Tentar novamente'
                          : 'Permitir Notificações Agora'}
                  </span>
                </button>
              </div>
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
