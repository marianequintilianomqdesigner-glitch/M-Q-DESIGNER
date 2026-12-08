import {
  AlertTriangle,
  CheckCircle2,
  Download,
  PlusSquare,
  Share,
  X,
} from 'lucide-react';
import { usePwaInstallManager } from '../../hooks/usePwaInstallManager';
import type { InstallTargetPlatform } from '../../utils/pwa';

interface PwaInstallBarProps {
  /** Compacta em barra horizontal para encaixar acima da vitrine em 100dvh, ou em card central na tela Início. */
  readonly variant?: 'banner' | 'card';
}

function AndroidGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M17.523 15.341a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2m-11.046 0a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2m11.405-6.02 1.997-3.46a.416.416 0 0 0-.152-.567.416.416 0 0 0-.568.152L17.137 8.95a12.33 12.33 0 0 0-10.274 0L4.841 5.446a.416.416 0 0 0-.568-.152.416.416 0 0 0-.152.567l1.997 3.46C2.688 11.186.343 14.658 0 18.761h24c-.344-4.103-2.688-7.575-6.118-9.44" />
    </svg>
  );
}

function AppleGlyph() {
  return (
    <svg
      width="13"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.68-.83 1.14-1.98 1.01-3.13-.98.04-2.17.65-2.87 1.48-.63.73-1.18 1.9-1.03 3.02 1.1.08 2.21-.55 2.89-1.37" />
    </svg>
  );
}

function WindowsGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M2 3.5 10.8 2.3v8.8H2zm9.8-1.3L22 1v10.1H11.8zM2 12.1h8.8v8.8L2 19.7zm9.8 0H22V23l-10.2-1.4z" />
    </svg>
  );
}

const INSTALL_BUTTONS: readonly {
  readonly id: InstallTargetPlatform;
  readonly label: string;
}[] = [
  { id: 'android', label: 'Android' },
  { id: 'ios', label: 'iOS' },
  { id: 'windows', label: 'Windows' },
];

export function PwaInstallBar({ variant = 'banner' }: PwaInstallBarProps) {
  const {
    platform,
    isStandalone,
    isInstalled,
    installedAtFormatted,
    appVersion,
    mismatchWarning,
    installFeedback,
    iosGuideOpen,
    handleInstallClick,
    confirmManualInstall,
    dismissMismatch,
    closeIosGuide,
  } = usePwaInstallManager();

  const installedState = isInstalled || isStandalone;

  const renderGlyph = (target: InstallTargetPlatform) => {
    if (target === 'android') return <AndroidGlyph />;
    if (target === 'ios') return <AppleGlyph />;
    return <WindowsGlyph />;
  };

  return (
    <>
      <div
        data-testid="pwa-install-bar"
        data-installed={installedState ? 'true' : 'false'}
        className={
          variant === 'banner'
            ? 'shrink-0 border-b border-mq-border bg-mq-charcoal/95 px-4 py-2 lg:px-6'
            : 'w-full max-w-md rounded-xl border border-mq-border bg-mq-charcoal p-3.5 text-left'
        }
      >
        <div
          className={
            variant === 'banner'
              ? 'mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2'
              : 'flex flex-col gap-2.5'
          }
        >
          {installedState ? (
            <div
              data-testid="pwa-installed-card"
              className="flex w-full flex-wrap items-center justify-between gap-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-mq-gold/55 bg-mq-gold/15 text-mq-gold">
                  <CheckCircle2 size={14} aria-hidden="true" />
                </span>
                <span className="font-semibold text-mq-white">
                  Aplicativo Instalado
                </span>
                <span className="font-mono text-[11px] text-mq-muted tabular-nums">
                  {installedAtFormatted}
                </span>
              </div>

              <span className="shrink-0 rounded border border-mq-gold/45 bg-mq-black px-2 py-0.5 font-mono text-[11px] font-semibold text-mq-gold tabular-nums">
                v{appVersion}
              </span>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 text-xs">
                <Download
                  size={14}
                  className="shrink-0 text-mq-gold"
                  aria-hidden="true"
                />
                <span className="font-medium text-mq-white">
                  Instale o aplicativo
                </span>
                <span className="hidden font-mono text-[11px] text-mq-muted sm:inline">
                  · acesso rápido v{appVersion}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {INSTALL_BUTTONS.map((btn) => {
                  const isCurrentOs = platform === btn.id;
                  return (
                    <button
                      key={btn.id}
                      type="button"
                      data-testid={`pwa-install-btn-${btn.id}`}
                      onClick={() => {
                        void handleInstallClick(btn.id);
                      }}
                      className={`inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        isCurrentOs
                          ? 'border-mq-gold bg-mq-gold text-mq-black hover:opacity-90'
                          : 'border-mq-border bg-mq-black text-mq-white/90 hover:border-mq-gold/60 hover:text-mq-gold'
                      }`}
                    >
                      {renderGlyph(btn.id)}
                      <span>{btn.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {(mismatchWarning || installFeedback) && !installedState && (
          <div
            role="alert"
            data-testid="pwa-install-alert"
            className={`mx-auto mt-2 flex w-full max-w-6xl items-start justify-between gap-2 rounded-lg border px-3 py-2 text-[11px] leading-relaxed ${
              mismatchWarning
                ? 'border-amber-400/55 bg-amber-950/40 text-amber-100'
                : 'border-mq-gold/45 bg-mq-black text-mq-white/90'
            }`}
          >
            <div className="flex flex-1 flex-col gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle
                  size={14}
                  className={`mt-0.5 shrink-0 ${
                    mismatchWarning ? 'text-amber-300' : 'text-mq-gold'
                  }`}
                  aria-hidden="true"
                />
                <span>{mismatchWarning ?? installFeedback}</span>
              </div>
              {!mismatchWarning && installFeedback && (
                <div className="pl-5">
                  <button
                    type="button"
                    data-testid="pwa-confirm-manual-install"
                    onClick={confirmManualInstall}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-mq-gold bg-mq-gold px-3 text-[11px] font-semibold text-mq-black transition-opacity hover:opacity-90"
                  >
                    <CheckCircle2 size={13} aria-hidden="true" />
                    <span>Já instalei o aplicativo</span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={dismissMismatch}
              aria-label="Fechar aviso de instalação"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-mq-muted hover:text-mq-white"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Modal Ilustrado em 3 Passos para Instalação no iOS Safari */}
      {iosGuideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Como instalar no iPhone ou iPad (iOS Safari)"
          data-testid="pwa-ios-guide-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeIosGuide();
            }
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
            <header className="flex items-center justify-between border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                  Instalação no iOS Safari
                </p>
                <h2 className="mt-0.5 font-display text-lg font-semibold text-mq-white">
                  Adicionar à Tela de Início
                </h2>
              </div>
              <button
                type="button"
                onClick={closeIosGuide}
                aria-label="Fechar instruções do iOS"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:border-mq-gold/60 hover:text-mq-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <ol className="space-y-3 p-4 text-xs text-mq-white">
              <li className="flex items-start gap-3 rounded-lg border border-mq-border bg-mq-black p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                  <Share size={15} aria-hidden="true" />
                </span>
                <div>
                  <p className="font-semibold text-mq-white">
                    1. Toque no botão Compartilhar
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-mq-muted">
                    Na barra inferior do Safari, toque no ícone de compartilhamento
                    (quadrado com seta para cima).
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3 rounded-lg border border-mq-border bg-mq-black p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                  <PlusSquare size={15} aria-hidden="true" />
                </span>
                <div>
                  <p className="font-semibold text-mq-white">
                    2. Escolha &ldquo;Adicionar à Tela de Início&rdquo;
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-mq-muted">
                    Role as opções do menu e toque em Adicionar à Tela de Início.
                  </p>
                </div>
              </li>

              <li className="flex items-start gap-3 rounded-lg border border-mq-border bg-mq-black p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                  <CheckCircle2 size={15} aria-hidden="true" />
                </span>
                <div>
                  <p className="font-semibold text-mq-white">
                    3. Confirme tocando em &ldquo;Adicionar&rdquo;
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-mq-muted">
                    O ícone da plataforma Mariane Quintiliano aparecerá na sua tela
                    inicial pronto para abrir em tela cheia.
                  </p>
                </div>
              </li>
            </ol>

            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-mq-border bg-mq-black px-4 py-3">
              <button
                type="button"
                data-testid="pwa-ios-confirm-installed"
                onClick={confirmManualInstall}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-charcoal px-3.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/15"
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Já adicionei à Tela de Início</span>
              </button>
              <button
                type="button"
                onClick={closeIosGuide}
                className="inline-flex min-h-[40px] items-center rounded-lg bg-mq-gold px-5 text-xs font-bold text-mq-black transition-opacity hover:opacity-90"
              >
                Entendi
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
