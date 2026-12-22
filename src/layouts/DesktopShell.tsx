import type { ReactNode } from 'react';
import { LogIn, LogOut, ShieldCheck, User } from 'lucide-react';
import { BrandLogo } from '../components/brand/BrandLogo';
import { NotificationsButton } from '../components/navigation/NotificationsButton';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { LiveServerClock } from '../components/ui/LiveServerClock';
import { useClientPendenciesCount } from '../hooks/useClientPendenciesCount';
import { useUnreadClientMessagesCount } from '../hooks/useUnreadClientMessagesCount';
import { useUnreadNotificationsCount } from '../hooks/useUnreadNotificationsCount';
import { SECONDARY_STAGE_LABELS } from '../routes/slots';
import type { AppNavId, NavSlot } from '../types/layout';
import { hasAdminPermission } from '../utils/adminPermissions';
import { formatRoleLabel, isStaffRole } from '../utils/scheduling';
import {
  NAV_ICON_MAP,
  type AuthenticatedUserSummary,
} from './MobileShell';

interface DesktopShellProps {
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

export function DesktopShell({
  slots,
  activeSlotId,
  onSelectSlot,
  onOpenNotificationDetail,
  onOpenAuth,
  onSignOut,
  user,
  adminSessionToken = null,
  children,
}: DesktopShellProps) {
  const unreadNotifications = useUnreadNotificationsCount(
    user,
    adminSessionToken,
  );
  const unreadClientMessages = useUnreadClientMessagesCount(
    user,
    adminSessionToken,
  );
  const openClientPendencies = useClientPendenciesCount(user);
  const activeSlot =
    slots.find((slot) => slot.id === activeSlotId) ?? slots[0];
  const staff = user ? isStaffRole(user.role) : false;
  const canSeeNotifications = !staff || hasAdminPermission(user, 'notifications');
  const canSeeAgenda = staff && hasAdminPermission(user, 'appointments');
  const roleLabel = user ? formatRoleLabel(user.role, user) : 'Nail Designer';
  const defaultSlotId = slots[0]?.id ?? 'servicos';

  return (
    <div
      data-testid="desktop-shell"
      data-user-role={user?.role ?? 'guest'}
      className="flex h-full w-full overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Barra lateral Desktop adaptativa: todos os botões sempre visíveis sem cortes mesmo com Instalar App */}
      <aside
        data-testid="desktop-sidebar"
        aria-label="Barra lateral de navegação"
        className="flex h-[100dvh] w-[240px] shrink-0 flex-col overflow-hidden border-r border-white/10 bg-[#1C1C1C]"
      >
        {/* Header compacto */}
        <div className="shrink-0 border-b border-white/10 px-3.5 py-2.5">
          <a
            href={slots[0]?.path ?? '#servicos'}
            onClick={(event) => {
              event.preventDefault();
              onSelectSlot(defaultSlotId);
            }}
            className="flex min-w-0 items-center gap-2.5"
          >
            <BrandLogo size="sm" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-display text-[14.5px] font-semibold leading-tight tracking-[0.1px] text-[#F7F7F5]">
                Mariane Quintiliano
              </span>
              <span className="truncate text-[11px] font-medium leading-[14px] tracking-[0.2px] text-[#D4AF55]">
                {staff ? `Gestão · ${roleLabel}` : 'Área do Cliente'}
              </span>
            </span>
          </a>
        </div>

        {/* Lista de navegação adaptativa com fallback suave em telas muito baixas */}
        <nav
          data-testid="desktop-sidebar-nav"
          className={`flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-1.5 [scrollbar-width:thin] ${
            slots.length > 8 ? 'justify-between' : 'justify-start gap-1'
          }`}
          aria-label="Menu principal"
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
            return (
              <button
                key={slot.id}
                type="button"
                data-testid={`sidebar-nav-${slot.id}`}
                onClick={() => onSelectSlot(slot.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex w-full items-center justify-between gap-2.5 rounded-lg border px-2.5 text-left text-[12.5px] font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF55] whitespace-nowrap xl:text-[13px] ${
                  slots.length > 8
                    ? 'min-h-[26px] max-h-[36px] flex-1'
                    : 'h-9 shrink-0'
                } ${
                  isActive
                    ? 'border-[#D4AF55]/75 bg-[#2A2A2A] text-[#D4AF55]'
                    : 'border-transparent bg-transparent text-[#F7F7F5]/85 hover:bg-[#2A2A2A]/75 hover:text-[#F7F7F5]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    size={15}
                    strokeWidth={isActive ? 2.1 : 1.75}
                    className={`shrink-0 ${
                      isActive ? 'text-[#D4AF55]' : 'text-[#A8A298]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{slot.label}</span>
                </span>
                {showUnreadBadge ? (
                  <span
                    data-testid={
                      slot.id === 'mensagens'
                        ? 'sidebar-messages-badge'
                        : 'sidebar-notifications-badge'
                    }
                    className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-[#D4AF55] px-1 font-mono text-[10px] font-semibold text-[#1A1400] tabular-nums"
                  >
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                ) : showPendenciesDot ? (
                  <span
                    data-testid="sidebar-pendencies-dot"
                    aria-label="Há pendências abertas"
                    className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#D4AF55] ring-2 ring-[#D4AF55]/30"
                  />
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Footer compacto */}
        <footer className="flex shrink-0 flex-col gap-1 border-t border-white/10 px-2.5 py-2">
          {user && (
            <article className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#2A2A2A]/80 px-2.5 py-1">
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-semibold leading-tight text-[#F7F7F5]">
                  {user.fullName}
                </p>
                <p
                  data-testid="desktop-sidebar-role-label"
                  className="truncate text-[10px] font-medium leading-tight text-[#D4AF55]"
                >
                  {staff ? roleLabel : 'Cliente'}
                </p>
              </div>
            </article>
          )}

          <PWAInstallButton compact fullWidth />

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex h-8 w-full items-center justify-center gap-2 rounded-lg border border-white/10 bg-[#2A2A2A]/60 px-3 text-[12px] font-semibold text-[#F7F7F5] transition-colors duration-150 ease-out hover:border-[#D4AF55]/60 hover:bg-[#2A2A2A] hover:text-[#D4AF55] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF55] whitespace-nowrap"
            >
              <LogOut size={14} aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('signup')}
              className="inline-flex h-8 w-full items-center justify-center rounded-lg border border-[#D4AF55]/60 bg-[#2A2A2A]/60 px-3 text-[12px] font-semibold text-[#D4AF55] transition-colors duration-150 ease-out hover:bg-[#2A2A2A] whitespace-nowrap"
            >
              Criar conta
            </button>
          )}
        </footer>
      </aside>

      {/* Coluna principal: Header alinhado + Workspace 100% altura útil sem rolagem */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <header className="grid h-[68px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 border-b border-[#262626] bg-[#181818] px-6">
          <div className="flex min-w-0 items-baseline gap-3">
            {activeSlotId !== 'admin-dashboard' && activeSlotId !== 'inicio' && (
              <span className="truncate font-display text-xl font-semibold text-mq-white whitespace-nowrap">
                {SECONDARY_STAGE_LABELS[activeSlotId] ??
                  activeSlot?.stageLabel ??
                  activeSlot?.label}
              </span>
            )}
          </div>

          <div className="flex justify-center">
            {user && <LiveServerClock variant="desktop" user={user} />}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-3">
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
                className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-3.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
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
                <span>Conta</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="flex min-h-[44px] items-center gap-2 rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold hover:text-mq-black whitespace-nowrap shrink-0"
              >
                <LogIn size={16} aria-hidden="true" />
                <span>Entrar</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black">
          {children}
        </main>
      </div>
    </div>
  );
}
