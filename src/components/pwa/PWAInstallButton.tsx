import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  readonly compact?: boolean;
  readonly fullWidth?: boolean;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg bg-mq-gold font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap shrink-0 ${
          compact
            ? `h-8 px-3 text-xs${fullWidth ? ' w-full' : ''}`
            : 'min-h-[44px] w-full px-4 text-sm'
        }`}
      >
        <Download size={14} aria-hidden="true" />
        <span>Instalar App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0 ${
            compact
              ? `h-8 px-3 text-xs${fullWidth ? ' w-full' : ''}`
              : 'min-h-[44px] w-full px-4 text-sm'
          }`}
        >
          <Share size={14} aria-hidden="true" />
          <span>Instalar no iOS</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-mq-gold/40 bg-mq-charcoal p-6 text-mq-white">
              <div className="flex items-start justify-between gap-4">
                <h2 id="ios-install-title" className="text-xl font-semibold text-mq-gold">
                  Instalar no iPhone / iPad
                </h2>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Fechar instruções de instalação"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-mq-muted hover:text-mq-white"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              <ol className="mt-4 space-y-2 text-sm leading-relaxed text-mq-white/90">
                <li>1. Toque no botão Compartilhar na barra do Safari.</li>
                <li>2. Role as opções e toque em Adicionar à Tela de Início.</li>
                <li>3. Confirme em Adicionar para abrir em tela cheia.</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 min-h-[44px] w-full rounded-lg bg-mq-gold text-sm font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
