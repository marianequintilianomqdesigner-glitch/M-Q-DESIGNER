import { useState } from 'react';
import { Download, HelpCircle, Share } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { PwaInstallHelpModal } from '../PwaInstallHelpModal';

interface PWAInstallButtonProps {
  readonly compact?: boolean;
  readonly fullWidth?: boolean;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showHelpModal, setShowHelpModal] = useState(false);

  if (isInstallable && !isInstalled) {
    return (
      <button
        type="button"
        data-testid="sidebar-pwa-install-btn"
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

  return (
    <>
      <button
        type="button"
        data-testid="sidebar-pwa-help-btn"
        onClick={() => setShowHelpModal(true)}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap shrink-0 ${
          compact
            ? `h-8 px-3 text-xs${fullWidth ? ' w-full' : ''}`
            : 'min-h-[44px] w-full px-4 text-sm'
        }`}
      >
        {isIOS && !isInstalled ? (
          <Share size={14} aria-hidden="true" />
        ) : (
          <HelpCircle size={14} aria-hidden="true" />
        )}
        <span>
          {isIOS && !isInstalled
            ? 'Instalar no iPhone'
            : 'Ajuda / Instalar App'}
        </span>
      </button>

      <PwaInstallHelpModal
        open={showHelpModal}
        initialTab={isIOS ? 'iphone' : undefined}
        onClose={() => setShowHelpModal(false)}
      />
    </>
  );
}
