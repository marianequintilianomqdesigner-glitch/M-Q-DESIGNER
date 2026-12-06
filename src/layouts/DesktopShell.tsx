import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bell,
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

export interface HealthSummary {
  readonly status: 'idle' | 'loading' | 'ok' | 'degraded' | 'error';
  readonly api: string;
  readonly database: string;
  readonly smtp: string;
  readonly checkedAt: string | null;
}

interface DesktopShellProps {
  readonly slots: readonly NavSlot[];
  readonly activeSlotId: AppNavId;
  readonly onSelectSlot: (slotId: AppNavId) => void;
  readonly isOnline: boolean;
  readonly health: HealthSummary;
  readonly onCheckHealth: () => void;
  readonly children: ReactNode;
}

const NAV_ICONS: Record<AppNavId, LucideIcon> = {
  inicio: Home,
  servicos: Sparkles,
  agendar: Calendar,
  perfil: User,
};

export function DesktopShell({
  slots,
  activeSlotId,
  onSelectSlot,
  isOnline,
  health,
  onCheckHealth,
  children,
}: DesktopShellProps) {
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertsRef = useRef<HTMLDivElement>(null);

  const activeSlot = slots.find((slot) => slot.id === activeSlotId) ?? slots[0];

  useEffect(() => {
    if (!alertsOpen) {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (
        alertsRef.current &&
        !alertsRef.current.contains(event.target as Node)
      ) {
        setAlertsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAlertsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [alertsOpen]);

  return (
    <div
      data-testid="desktop-shell"
      className="flex h-dvh w-full overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Sidebar fixa de 240px com identidade visual completa */}
      <aside
        aria-label="Navegação principal desktop"
        className="flex h-full w-[240px] shrink-0 flex-col border-r border-mq-border bg-mq-charcoal"
      >
        <div className="flex h-[60px] shrink-0 items-center gap-3 border-b border-mq-border px-5">
          <a
            href="#inicio"
            onClick={(event) => {
              event.preventDefault();
              onSelectSlot('inicio');
            }}
            className="flex items-center gap-3 whitespace-nowrap shrink-0"
          >
            <span className="bg-mq-gold-metallic flex h-9 w-9 items-center justify-center rounded-md font-display text-base font-bold tracking-wider text-mq-black">
              MQ
            </span>
            <span className="flex flex-col">
              <span className="font-display text-base font-semibold leading-tight tracking-wide text-mq-white">
                Mariane Quintiliano
              </span>
              <span className="text-[11px] font-medium tracking-wider text-mq-gold">
                Nail Designer
              </span>
            </span>
          </a>
        </div>

        <nav className="flex flex-1 flex-col gap-1.5 p-4" aria-label="Módulos estruturais">
          {slots.map((slot) => {
            const Icon = NAV_ICONS[slot.id];
            const isActive = slot.id === activeSlotId;
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => onSelectSlot(slot.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-[44px] w-full items-center gap-3 rounded-lg border px-3.5 text-left text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-mq-gold/50 bg-mq-black text-mq-gold'
                    : 'border-transparent text-mq-muted hover:bg-mq-black/50 hover:text-mq-white'
                }`}
              >
                <Icon size={18} strokeWidth={isActive ? 2.1 : 1.75} aria-hidden="true" />
                <span>{slot.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="shrink-0 space-y-3 border-t border-mq-border p-4">
          <PWAInstallButton />
          <div className="space-y-0.5 text-xs text-mq-muted">
            <p className="font-medium text-mq-white">Etapa 0 · Fundação</p>
            <p className="font-mono text-[11px] tabular-nums">100dvh · Zero Scroll</p>
          </div>
        </div>
      </aside>

      {/* Coluna principal: Header 60px + Workspace 100% altura útil */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-6 border-b border-mq-border bg-mq-charcoal px-6">
          <div className="flex min-w-0 items-baseline gap-3">
            <span className="font-display text-xl font-semibold text-mq-white whitespace-nowrap">
              {activeSlot?.label}
            </span>
            <span className="truncate text-xs text-mq-muted">
              {activeSlot?.stageLabel}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              aria-label={isOnline ? 'Conexão ativa' : 'Modo offline'}
              className="flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"
            >
              {isOnline ? (
                <>
                  <Wifi size={15} className="text-mq-gold" aria-hidden="true" />
                  <span className="text-mq-muted">Online</span>
                </>
              ) : (
                <>
                  <WifiOff size={15} className="text-amber-400" aria-hidden="true" />
                  <span className="text-amber-300">Offline</span>
                </>
              )}
            </div>

            <div ref={alertsRef} className="relative">
              <button
                type="button"
                onClick={() => setAlertsOpen((prev) => !prev)}
                aria-label="Alertas da fundação"
                aria-expanded={alertsOpen}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors duration-150 hover:border-mq-gold/50 hover:text-mq-gold"
              >
                <Bell size={18} aria-hidden="true" />
              </button>

              {alertsOpen && (
                <div
                  role="dialog"
                  aria-label="Painel de alertas"
                  className="absolute right-0 top-[52px] z-40 w-80 rounded-xl border border-mq-border bg-mq-charcoal p-4 shadow-xl"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-mq-border pb-3">
                    <span className="font-display text-base font-semibold text-mq-white">
                      Avisos da Etapa 0
                    </span>
                    <button
                      type="button"
                      onClick={onCheckHealth}
                      className="text-xs font-medium text-mq-gold hover:underline whitespace-nowrap"
                    >
                      Atualizar /api/health
                    </button>
                  </div>
                  <div className="mt-3 space-y-2.5 text-xs text-mq-muted">
                    <p className="leading-relaxed">
                      API Serverless:{' '}
                      <span className="font-mono text-mq-white">{health.api}</span>
                    </p>
                    <p className="leading-relaxed">
                      Banco Supabase:{' '}
                      <span className="font-mono text-mq-white">{health.database}</span>
                    </p>
                    <p className="leading-relaxed">
                      Gmail SMTP:{' '}
                      <span className="font-mono text-mq-white">{health.smtp}</span>
                    </p>
                    {health.checkedAt && (
                      <p className="border-t border-mq-border pt-2 font-mono text-[11px] tabular-nums">
                        Última verificação: {health.checkedAt}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onSelectSlot('perfil')}
              aria-label="Abrir slot de Perfil"
              className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                activeSlotId === 'perfil'
                  ? 'border-mq-gold bg-mq-black text-mq-gold'
                  : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/50'
              }`}
            >
              <User size={16} aria-hidden="true" />
              <span>Perfil</span>
            </button>
          </div>
        </header>

        {/* Workspace modular preenchendo 100% da área útil restante */}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black">
          {children}
        </main>
      </div>
    </div>
  );
}
