import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { HelpCenterView } from './HelpCenterView';

export interface LoginHelpModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

/**
 * Modal da Central de Ajuda para a tela de Login (scope="login").
 * Renderizado via Portal no document.body com Safe Area para nunca sofrer corte.
 */
export function LoginHelpModal({ open, onClose }: LoginHelpModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Central de Ajuda do Login"
      data-testid="login-help-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 px-3 pt-[calc(var(--safe-top)+12px)] pb-[calc(var(--safe-bottom)+12px)] backdrop-blur-xs sm:px-5 sm:py-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex h-full max-h-[88dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#D4AF55]/35 bg-[#1C1C1C] shadow-2xl">
        <HelpCenterView scope="login" embedded onCloseModal={onClose} />
      </div>
    </div>,
    document.body,
  );
}
