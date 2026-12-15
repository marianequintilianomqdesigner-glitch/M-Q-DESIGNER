import { useEffect, useState, type ReactNode } from 'react';
import {
  Archive,
  Award,
  BarChart3,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  ContactRound,
  Home,
  LayoutDashboard,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Package,
  Scissors,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Target,
  User,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { BrandLogo } from '../components/brand/BrandLogo';
import { NotificationsButton } from '../components/navigation/NotificationsButton';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { useUnreadClientMessagesCount } from '../hooks/useUnreadClientMessagesCount';
import { useUnreadNotificationsCount } from '../hooks/useUnreadNotificationsCount';
import type { UserRole } from '../types/database';
import type { AppNavId, NavIconKey, NavSlot } from '../types/layout';
import { formatRoleLabel, isStaffRole } from '../utils/scheduling';

export interface AuthenticatedUserSummary {
  readonly id: string;
  readonly role: UserRole;
  readonly fullName: string;
  readonly email: string;
  readonly cpf: string;
  readonly phone: string;
}

/** Alias mantido para compatibilidade com importações existentes. */
export type AuthenticatedClientSummary = AuthenticatedUserSummary;

interface MobileShellProps {
  readonly slots: readonly NavSlot[];
  readonly activeSlotId: AppNavId;
  readonly onSelectSlot: (slotId: AppNavId) => void;
  readonly onOpenNotificationDetail?: (notificationId: string) => void;
  readonly onOpenAuth: (initialTab?: 'login' | 'signup') => void;
  readonly onSignOut: () => void;
  readonly user: AuthenticatedUserSummary | null;
  readonly adminSessionToken?: string | null;
  readonly children: ReactNode;
}

export const NAV_ICON_MAP: Record<NavIconKey, LucideIcon> = {
  home: Home,
  'layout-dashboard': LayoutDashboard,
  sparkles: Sparkles,
  'calendar-plus': CalendarPlus,
  'calendar-check': CalendarCheck,
  'calendar-clock': CalendarClock,
  contact: ContactRound,
  wallet: Wallet,
  'bar-chart': BarChart3,
  package: Package,
  award: Award,
  star: Star,
  target: Target,
  scissors: Scissors,
  sliders: SlidersHorizontal,
  mail: Mail,
  'message-square': MessageSquare,
  bell: Bell,
  archive: Archive,
  users: Users,
  user: User,
  shield: ShieldCheck,
  settings: Settings,
};

export function MobileShell({
  slots,
  activeSlotId,
  onSelectSlot,
  onOpenNotificationDetail,
  onOpenAuth,
  onSignOut,
  user,
  adminSessionToken = null,
  children,
}: MobileShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const unreadNotifications = useUnreadNotificationsCount(
    user,
    adminSessionToken,
  );
  const unreadClientMessages = useUnreadClientMessagesCount(
    user,
    adminSessionToken,
  );

  useEffect(() => {
    if (!drawerOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [drawerOpen]);

  const handleSelectFromDrawer = (slotId: AppNavId) => {
    onSelectSlot(slotId);
    setDrawerOpen(false);
  };

  const staff = user ? isStaffRole(user.role) : false;
  const roleLabel = user ? formatRoleLabel(user.role) : 'Nail Designer';
  const defaultSlotId = slots[0]?.id ?? 'servicos';
  const bottomSlots = slots.filter(
    (slot) => slot.showInMobileBottomBar !== false,
  );

  return (
    <div
      data-testid="mobile-shell"
      data-user-role={user?.role ?? 'guest'}
      className="relative flex h-full w-full flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Topbar fixa de 56px com botão de barra lateral, logo oficial e ícones adaptados ao papel */}
      <header className="flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-charcoal px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Abrir barra lateral"
            aria-expanded={drawerOpen}
            aria-controls="mobile-sidebar-drawer"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold"
          >
            <Menu size={20} aria-hidden="true" />
          </button>

          <a
            href={slots[0]?.path ?? '#servicos'}
            onClick={(event) => {
              event.preventDefault();
              onSelectSlot(defaultSlotId);
            }}
            className="flex min-w-0 items-center gap-2"
            aria-label="Mariane Quintiliano — Tela principal"
          >
            <BrandLogo size="sm" />
            <div className="min-w-0">
              <span className="block truncate font-display text-sm font-semibold leading-tight tracking-wide text-mq-white">
                Mariane Quintiliano
              </span>
              {staff && (
                <span className="block truncate text-[10px] font-semibold tracking-wider text-mq-gold">
                  {roleLabel}
                </span>
              )}
            </div>
          </a>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <NotificationsButton
            user={user}
            adminSessionToken={adminSessionToken}
            onOpenAgenda={staff ? () => onSelectSlot('admin-agenda') : undefined}
            onOpenNotificationsFull={() => onSelectSlot('notificacoes')}
            onOpenNotificationDetail={onOpenNotificationDetail}
          />

          {user ? (
            <button
              type="button"
              onClick={() => onSelectSlot('perfil')}
              aria-label="Abrir configurações"
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                activeSlotId === 'perfil'
                  ? 'border-mq-gold bg-mq-black text-mq-gold'
                  : staff
                    ? 'border-mq-gold/45 bg-mq-black text-mq-gold hover:border-mq-gold'
                    : 'border-mq-border bg-mq-black text-mq-white hover:border-mq-gold/60'
              }`}
            >
              {staff ? (
                <ShieldCheck size={16} aria-hidden="true" />
              ) : (
                <User size={16} aria-hidden="true" />
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              aria-label="Entrar na conta"
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold hover:text-mq-black whitespace-nowrap shrink-0"
            >
              <LogIn size={15} aria-hidden="true" />
              <span>Entrar</span>
            </button>
          )}
        </div>
      </header>

      {/* Barra lateral (Drawer) inteligente para Mobile */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/75 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setDrawerOpen(false);
            }
          }}
        >
          <aside
            id="mobile-sidebar-drawer"
            aria-label="Barra lateral de navegação"
            className="flex h-dvh w-[272px] max-w-[82vw] flex-col justify-between overflow-hidden border-r border-mq-border bg-mq-charcoal shadow-2xl"
          >
            <div className="flex h-[60px] shrink-0 items-center justify-between gap-2 border-b border-mq-border px-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <BrandLogo size="sm" />
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-semibold leading-tight text-mq-white">
                    Mariane Quintiliano
                  </p>
                  <p className="truncate text-[10px] font-medium tracking-wider text-mq-gold">
                    {staff ? `Gestão · ${roleLabel}` : 'Área do Cliente'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Fechar barra lateral"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-border bg-mq-black text-mq-muted transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-white"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <nav
              data-testid="mobile-drawer-nav"
              aria-label="Menu principal"
              className="flex min-h-0 flex-1 flex-col justify-start gap-1 overflow-hidden px-3 py-2"
            >
              {slots.map((slot) => {
                const Icon = NAV_ICON_MAP[slot.icon];
                const isSettingsAlias =
                  slot.id === 'perfil' &&
                  (activeSlotId === 'admin-equipe' ||
                    activeSlotId === 'admin-relatorios' ||
                    activeSlotId === 'admin-horarios' ||
                    activeSlotId === 'arquivos');
                const isActive = slot.id === activeSlotId || isSettingsAlias;
                const badgeCount =
                  slot.id === 'notificacoes'
                    ? unreadNotifications
                    : slot.id === 'mensagens'
                      ? unreadClientMessages
                      : 0;
                const showUnreadBadge = badgeCount > 0;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    data-testid={`mobile-drawer-nav-${slot.id}`}
                    onClick={() => handleSelectFromDrawer(slot.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex h-9 w-full shrink-0 items-center justify-between gap-2 rounded-lg border px-3 text-left text-[13px] font-medium transition-colors duration-150 whitespace-nowrap ${
                      isActive
                        ? 'border-mq-gold/50 bg-mq-black text-mq-gold'
                        : 'border-transparent text-mq-muted hover:bg-mq-black/50 hover:text-mq-white'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        size={16}
                        strokeWidth={isActive ? 2.1 : 1.75}
                        aria-hidden="true"
                      />
                      <span className="truncate">{slot.label}</span>
                    </span>
                    {showUnreadBadge && (
                      <span
                        data-testid={
                          slot.id === 'mensagens'
                            ? 'mobile-drawer-messages-badge'
                            : 'mobile-drawer-notifications-badge'
                        }
                        className="inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-mq-gold px-1.5 font-mono text-[10px] font-bold text-mq-black tabular-nums"
                      >
                        {badgeCount > 99 ? '99+' : badgeCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="shrink-0 space-y-2 border-t border-mq-border p-3">
              {user && (
                <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2">
                  <p className="truncate text-xs font-semibold text-mq-white">
                    {user.fullName}
                  </p>
                  <p className="text-[11px] font-medium text-mq-gold">
                    {staff ? `Administrador (${roleLabel})` : 'Cliente'}
                  </p>
                </div>
              )}

              <PWAInstallButton />

              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    onSignOut();
                  }}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
                >
                  <LogOut size={15} aria-hidden="true" />
                  <span>Sair da conta</span>
                </button>
              ) : (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onOpenAuth('login');
                    }}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
                  >
                    <LogIn size={15} aria-hidden="true" />
                    <span>Entrar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onOpenAuth('signup');
                    }}
                    className="flex min-h-[44px] w-full items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                  >
                    Criar conta
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Contêiner central dinâmico: calc(100dvh - 120px) sem rolagem global */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black">
        {children}
      </main>

      {/* Bottom Navigation Bar fixa de 64px com 4 alvos táteis adaptados ao perfil */}
      <nav
        aria-label="Navegação inferior mobile"
        className="grid h-[64px] shrink-0 grid-cols-4 items-center border-t border-mq-border bg-mq-charcoal px-2"
      >
        {bottomSlots.map((slot) => {
          const Icon = NAV_ICON_MAP[slot.icon];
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
              <Icon
                size={20}
                strokeWidth={isActive ? 2.2 : 1.75}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium leading-none tracking-tight">
                {slot.mobileLabel ?? slot.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
