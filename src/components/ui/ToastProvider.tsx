import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  dismissToast,
  subscribeToasts,
  type ToastItem,
  type ToastTone,
} from '../../utils/toastBus';

function resolveToneVisuals(tone: ToastTone): {
  readonly borderClass: string;
  readonly iconClass: string;
  readonly Icon: typeof CheckCircle2;
} {
  switch (tone) {
    case 'success':
      return {
        borderClass: 'border-emerald-400/60',
        iconClass: 'text-emerald-400',
        Icon: CheckCircle2,
      };
    case 'error':
      return {
        borderClass: 'border-red-400/65',
        iconClass: 'text-red-400',
        Icon: AlertCircle,
      };
    case 'warning':
      return {
        borderClass: 'border-amber-400/65',
        iconClass: 'text-amber-300',
        Icon: AlertTriangle,
      };
    case 'info':
    default:
      return {
        borderClass: 'border-mq-gold/70',
        iconClass: 'text-mq-gold',
        Icon: Info,
      };
  }
}

interface ToastProviderProps {
  readonly children: ReactNode;
}

/**
 * Portal flutuante global de toasts (`position: fixed; z-index: 9999; pointer-events: none;`).
 * Zero layout shift em Desktop e Mobile (respeita safe-area-inset-top no PWA).
 */
export function ToastProvider({ children }: ToastProviderProps) {
  const [items, setItems] = useState<readonly ToastItem[]>([]);

  useEffect(() => subscribeToasts(setItems), []);

  const portalRoot = typeof document !== 'undefined' ? document.body : null;

  return (
    <>
      {children}
      {portalRoot &&
        createPortal(
          <div
            data-testid="global-toast-viewport"
            aria-live="polite"
            aria-atomic="false"
            className="pointer-events-none fixed left-[calc(0.75rem+var(--safe-left))] right-[calc(0.75rem+var(--safe-right))] top-[calc(var(--safe-top)+12px)] z-[9999] flex flex-col items-stretch gap-2 sm:left-auto sm:right-4 sm:top-4 sm:w-full sm:max-w-sm sm:items-end"
          >
            <AnimatePresence initial={false}>
              {items.map((item) => {
                const { borderClass, iconClass, Icon } = resolveToneVisuals(
                  item.tone,
                );
                return (
                  <motion.div
                    key={item.id}
                    data-testid={`mq-toast-${item.tone}`}
                    role={item.tone === 'error' ? 'alert' : 'status'}
                    initial={{ opacity: 0, y: -12 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className={`pointer-events-auto flex w-full items-start gap-2.5 rounded-xl border bg-[#2A2A2A]/95 px-3.5 py-2.5 text-[#F7F7F5] shadow-2xl backdrop-blur-md ${borderClass}`}
                  >
                    <Icon
                      size={16}
                      className={`mt-0.5 shrink-0 ${iconClass}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      {item.title && (
                        <p className="truncate text-xs font-semibold text-mq-gold">
                          {item.title}
                        </p>
                      )}
                      <p className="text-xs leading-snug text-[#F7F7F5]">
                        {item.message}
                      </p>
                      {item.actionLabel && item.onAction && (
                        <button
                          type="button"
                          onClick={() => {
                            item.onAction?.();
                            dismissToast(item.id);
                          }}
                          className="mt-1.5 inline-flex items-center rounded-md border border-mq-gold/55 bg-mq-black px-2 py-0.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black"
                        >
                          {item.actionLabel}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissToast(item.id)}
                      aria-label="Fechar aviso"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-mq-muted transition-colors hover:bg-mq-black/60 hover:text-mq-white"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>,
          portalRoot,
        )}
    </>
  );
}
