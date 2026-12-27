import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Archive,
  Award,
  BarChart3,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  ContactRound,
  History,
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
import { LiveServerClock } from '../components/ui/LiveServerClock';
import { useClientPendenciesCount } from '../hooks/useClientPendenciesCount';
import { useUnreadClientMessagesCount } from '../hooks/useUnreadClientMessagesCount';
import { useUnreadNotificationsCount } from '../hooks/useUnreadNotificationsCount';
import type { UserRole } from '../types/database';
import type {
  AdminAccessLevel,
  AdminPermissions,
} from '../types/adminPermissions';
import type { AppNavId, NavIconKey, NavSlot } from '../types/layout';
import { hasAdminPermission } from '../utils/adminPermissions';
import { formatRoleLabel, isStaffRole } from '../utils/scheduling';

export interface AuthenticatedUserSummary {
  readonly id: string;
  readonly role: UserRole;
  readonly fullName: string;
  readonly email: string;
  readonly cpf: string;
  readonly phone: string;
  readonly gender?: 'M' | 'F' | null;
  readonly resolvedGender?: 'M' | 'F' | null;
  readonly accessCodeVerified?: boolean;
  readonly adminAccessLevel?: AdminAccessLevel | null;
  readonly adminPermissions?: AdminPermissions;
  readonly canViewCopyrightContract?: boolean;
  readonly copyrightContractParty?: 'owner' | 'developer' | null;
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
  'alert-circle': AlertCircle,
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
  history: History,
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
  const openClientPendencies = useClientPendenciesCount(user);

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
  const canSeeNotifications = !staff || hasAdminPermission(user, 'notifications');
  const canSeeAgenda = staff && hasAdminPermission(user, 'appointments');
  const roleLabel = user ? formatRoleLabel(user.role, user) : 'Nail Designer';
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
      {/* Faixa superior contínua #1C1C1C atrás do notch / câmera (Android e iPhone XR+) */}
      <div aria-hidden="true" data-testid="mobile-safe-top-strip" className="safe-top-strip" />

      {/* Topbar fixa de 56px com botão de barra lateral, logo oficial e ícones adaptados ao papel */}
      <header
        data-testid="mobile-shell-header"
        className="flex min-h-[56px] shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-charcoal py-1.5 pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))]"
      >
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
            </div>
          </a>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {canSeeNotifications && (
            <NotificationsButton
              user={user}
              adminSessionToken={adminSessionToken}
              onOpenAgenda={
                canSeeAgenda ? () => onSelectSlot('admin-agenda') : undefined
              }
              onOpenNotificationsFull={() => onSelectSlot('notificacoes')}
              onOpenNotificationDetail={onOpenNotificationDetail}
            />
          )}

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

      {/* Faixa compacta de 1 linha do Relógio ao Vivo sincronizado com o servidor */}
      {user && <LiveServerClock variant="mobile" user={user} />}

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
            className="flex h-dvh w-[84%] max-w-[332px] flex-col justify-between overflow-hidden border-r border-[#262626] bg-[#181818] shadow-2xl"
          >
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#262626] pt-[calc(var(--safe-top)+14px)] pb-3.5 pl-[calc(1rem+var(--safe-left))] pr-4">
                <div className="flex min-w-0 items-center gap-3">
                  <BrandLogo size="sm" />
                  <div className="min-w-0 flex flex-col">
                    <p className="truncate font-display text-[17px] font-semibold leading-tight tracking-[0.1px] text-[#F5F5F5]">
                      Mariane Quintiliano
                    </p>
                    <p className="truncate text-[12px] font-medium leading-[16px] tracking-[0.2px] text-[#D4AF37]">
                      {staff ? `Gestão · ${roleLabel}` : 'Área do Cliente'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Fechar barra lateral"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[#303030] bg-[#2A2A2A] text-[#F5F5F5] transition-colors duration-150 ease-out hover:border-[#D4AF37] hover:text-[#D4AF37] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                >
                  <X size={19} aria-hidden="true" />
                </button>
              </div>

              <nav
                data-testid="mobile-drawer-nav"
                aria-label="Menu principal"
                className={`mq-scroll-isolated flex min-h-0 flex-1 flex-col px-4 ${
                  slots.length > 8 ? 'gap-1.5 py-2.5' : 'gap-3 py-4'
                }`}
              >
                {slots.map((slot) => {
                  const Icon = NAV_ICON_MAP[slot.icon];
                  const isSettingsAlias =
                    slot.id === 'perfil' && activeSlotId === 'arquivos';
                  const isActive = slot.id === activeSlotId || isSettingsAlias;
                  const badgeCount =
                    slot.id === 'notificacoes'
                      ? unreadNotifications
                      : slot.id === 'mensagens'
                        ? unreadClientMessages
                        : 0;
                  const showUnreadBadge = badgeCount > 0;
                  const showPendenciesDot =
                    slot.id === 'pendencias' && openClientPendencies > 0;
                  const isDenseMenu = slots.length > 8;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      data-testid={`mobile-drawer-nav-${slot.id}`}
                      onClick={() => handleSelectFromDrawer(slot.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`flex w-full shrink-0 items-center justify-between gap-3 rounded-[12px] border px-4 text-left text-[14px] font-medium leading-[20px] tracking-[0.1px] transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37] whitespace-nowrap ${
                        isDenseMenu ? 'py-2' : 'py-3.5'
                      } ${
                        isActive
                          ? 'border-[#D4AF37] bg-[#1E1B12] text-[#D4AF37]'
                          : 'border-[#303030] bg-[#222222] text-[#F5F5F5] hover:bg-[#2A2A2A]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <Icon
                          size={19}
                          strokeWidth={isActive ? 2.1 : 1.75}
                          className={`shrink-0 ${
                            isActive ? 'text-[#D4AF37]' : 'text-[#A8A298]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{slot.label}</span>
                      </span>
                      {showUnreadBadge ? (
                        <span
                          data-testid={
                            slot.id === 'mensagens'
                              ? 'mobile-drawer-messages-badge'
                              : 'mobile-drawer-notifications-badge'
                          }
                          className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[#D4AF37] px-1.5 font-mono text-[11px] font-semibold text-[#1A1400] tabular-nums"
                        >
                          {badgeCount > 99 ? '99+' : badgeCount}
                        </span>
                      ) : showPendenciesDot ? (
                        <span
                          data-testid="mobile-drawer-pendencies-dot"
                          aria-label="Há pendências abertas"
                          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-[#D4AF55] ring-2 ring-[#D4AF55]/30"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </nav>
            </div>

            <footer className="flex shrink-0 flex-col gap-2 border-t border-[#262626] pt-3 pb-[calc(var(--safe-bottom)+12px)] pl-[calc(1rem+var(--safe-left))] pr-4">
              {user && (
                <article className="flex flex-col gap-0.5 rounded-[12px] border border-[#303030] bg-[#222222] px-4 py-2.5">
                  <p className="truncate text-[14px] font-semibold leading-[20px] text-[#F5F5F5]">
                    {user.fullName}
                  </p>
                  <p
                    data-testid="mobile-sidebar-role-label"
                    className="truncate text-[12px] font-medium leading-[16px] text-[#D4AF37]"
                  >
                    {staff ? roleLabel : 'Cliente'}
                  </p>
                </article>
              )}

              <PWAInstallButton />

              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    onSignOut();
                  }}
                  className="inline-flex w-full items-center justify-center gap-3 rounded-[12px] border border-[#303030] bg-[#222222] px-4 py-2.5 text-[14px] font-semibold leading-[20px] text-[#F5F5F5] transition-colors duration-150 ease-out hover:border-[#D4AF37]/60 hover:bg-[#2A2A2A] hover:text-[#D4AF37] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37] whitespace-nowrap"
                >
                  <LogOut size={18} aria-hidden="true" />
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
                    className="inline-flex w-full items-center justify-center gap-2 rounded-[12px] bg-[#D4AF37] px-4 py-2.5 text-[14px] font-semibold text-[#1A1400] transition-opacity duration-150 hover:opacity-90 whitespace-nowrap"
                  >
                    <LogIn size={16} aria-hidden="true" />
                    <span>Entrar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      onOpenAuth('signup');
                    }}
                    className="inline-flex w-full items-center justify-center rounded-[12px] border border-[#D4AF37]/60 bg-[#222222] px-4 py-2.5 text-[14px] font-semibold text-[#D4AF37] transition-colors duration-150 hover:bg-[#1E1B12] whitespace-nowrap"
                  >
                    Criar conta
                  </button>
                </div>
              )}
            </footer>
          </aside>
        </div>
      )}

      {/* Contêiner central dinâmico: calc(100dvh - 120px) sem rolagem global */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black">
        {children}
      </main>

      {/* Bottom Navigation Bar adaptada com respiro seguro para barra de gestos / Home Indicator */}
      <nav
        data-testid="mobile-bottom-nav"
        aria-label="Navegação inferior mobile"
        className="safe-bottom-bar grid min-h-[64px] shrink-0 grid-cols-4 items-center border-t border-mq-border bg-mq-charcoal"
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
