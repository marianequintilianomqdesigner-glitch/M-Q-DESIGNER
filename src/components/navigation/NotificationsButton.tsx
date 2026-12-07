import { useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';

export function NotificationsButton() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Notificações"
        aria-expanded={open}
        className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
      >
        <Bell size={18} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Central de notificações"
          className="absolute right-0 top-[52px] z-50 w-72 rounded-xl border border-mq-border bg-mq-charcoal p-4 shadow-2xl"
        >
          <p className="border-b border-mq-border pb-2.5 font-display text-base font-semibold text-mq-white">
            Notificações
          </p>
          <p className="py-5 text-center text-xs leading-relaxed text-mq-muted">
            Nenhuma notificação no momento.
          </p>
        </div>
      )}
    </div>
  );
}
