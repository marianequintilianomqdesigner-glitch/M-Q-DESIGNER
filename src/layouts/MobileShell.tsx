import type { ReactNode } from 'react';
import {
  Calendar,
  Home,
  Sparkles,
  User,
  Wifi,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import type { AppNavId, NavSlot } from '../types/layout';

interface MobileShellProps {
  readonly slots: readonly NavSlot[];
  readonly activeSlotId: AppNavId;
  readonly onSelectSlot: (slotId: AppNavId) => void;
  readonly isOnline: boolean;
  readonly children: ReactNode;
}

const NAV_ICONS: Record<AppNavId, LucideIcon> = {
  inicio: Home,
  servicos: Sparkles,
  agendar: Calendar,
  perfil: User,
};

export function MobileShell({
  slots,
  activeSlotId,
  onSelectSlot,
  isOnline,
  children,
}: MobileShellProps) {
  return (
    <div
      data-testid="mobile-shell"
      className="flex h-dvh w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Topbar fixa de 56px */}
      <header className="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b border-mq-border bg-mq-charcoal px-4">
        <a
          href="#inicio"
          onClick={(event) => {
            event.preventDefault();
            onSelectSlot('inicio');
          }}
          className="flex items-center gap-2.5 whitespace-nowrap shrink-0"
          aria-label="Mariane Quintiliano — Início"
        >
          <span className="bg-mq-gold-metallic flex h-8 w-8 items-center justify-center rounded-md font-display text-sm font-bold tracking-wider text-mq-black">
            MQ
          </span>
          <span className="font-display text-lg font-semibold tracking-wide text-mq-white">
            Mariane Quintiliano
          </span>
        </a>

        <div className="flex items-center gap-3 shrink-0">
          <PWAInstallButton compact />
          <div
            aria-label={isOnline ? 'Conexão ativa' : 'Modo offline'}
            className="flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
          >
            {isOnline ? (
              <>
                <Wifi size={14} className="text-mq-gold" aria-hidden="true" />
                <span className="text-mq-muted">Online</span>
              </>
            ) : (
              <>
                <WifiOff size={14} className="text-amber-400" aria-hidden="true" />
                <span className="text-amber-300">Offline</span>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Contêiner central dinâmico: calc(100dvh - 120px) sem scroll global */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black">
        {children}
      </main>

      {/* Bottom Navigation Bar fixa de 64px com alvos táteis >= 44px */}
      <nav
        aria-label="Navegação principal mobile"
        className="grid h-[64px] shrink-0 grid-cols-4 items-center border-t border-mq-border bg-mq-charcoal px-2"
      >
        {slots.map((slot) => {
          const Icon = NAV_ICONS[slot.id];
          const isActive = slot.id === activeSlotId;
          return (
            <button
              key={slot.id}
              type="button"
              onClick={() => onSelectSlot(slot.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex min-h-[48px] min-w-[44px] flex-col items-center justify-center gap-1 rounded-lg transition-colors duration-150 whitespace-nowrap ${
                isActive ? 'text-mq-gold' : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 h-0.5 w-7 rounded-full bg-mq-gold"
                />
              )}
              <Icon size={20} strokeWidth={isActive ? 2.2 : 1.75} aria-hidden="true" />
              <span className="text-[11px] font-medium leading-none tracking-tight">
                {slot.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
