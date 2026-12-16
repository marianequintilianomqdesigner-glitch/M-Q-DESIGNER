import type { ReactNode } from 'react';
import { LogIn, LogOut, ShieldCheck, User } from 'lucide-react';
import { BrandLogo } from '../components/brand/BrandLogo';
import { NotificationsButton } from '../components/navigation/NotificationsButton';
import { PWAInstallButton } from '../components/pwa/PWAInstallButton';
import { useUnreadClientMessagesCount } from '../hooks/useUnreadClientMessagesCount';
import { useUnreadNotificationsCount } from '../hooks/useUnreadNotificationsCount';
import { SECONDARY_STAGE_LABELS } from '../routes/slots';
import type { AppNavId, NavSlot } from '../types/layout';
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
  const activeSlot =
    slots.find((slot) => slot.id === activeSlotId) ?? slots[0];
  const firstName =
    (typeof user?.fullName === 'string' ? user.fullName : '')
      .trim()
      .split(/\s+/)[0] || 'Conta';
  const staff = user ? isStaffRole(user.role) : false;
  const roleLabel = user ? formatRoleLabel(user.role) : 'Nail Designer';
  const defaultSlotId = slots[0]?.id ?? 'servicos';

  return (
    <div
      data-testid="desktop-shell"
      data-user-role={user?.role ?? 'guest'}
      className="flex h-full w-full overflow-hidden bg-mq-black text-mq-white"
    >
      {/* Barra lateral Desktop conforme referência oficial (100dvh, cards uniformes #222222 / ativo #1E1B12) */}
      <aside
        aria-label="Barra lateral de navegação"
        className="flex h-full w-[280px] shrink-0 flex-col justify-between overflow-hidden border-r border-[#262626] bg-[#181818] xl:w-[300px]"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-[68px] shrink-0 items-center border-b border-[#262626] px-5">
            <a
              href={slots[0]?.path ?? '#servicos'}
              onClick={(event) => {
                event.preventDefault();
                onSelectSlot(defaultSlotId);
              }}
              className="flex min-w-0 items-center gap-3"
            >
              <BrandLogo size="sm" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-display text-[17px] font-semibold leading-tight tracking-[0.1px] text-[#F5F5F5]">
                  Mariane Quintiliano
                </span>
                <span className="truncate text-[12px] font-medium leading-[16px] tracking-[0.2px] text-[#D4AF37]">
                  {staff ? `Gestão · ${roleLabel}` : 'Área do Cliente'}
                </span>
              </span>
            </a>
          </div>

          <nav
            data-testid="desktop-sidebar-nav"
            className={`mq-scroll-isolated flex min-h-0 flex-1 flex-col px-4 ${
              slots.length > 8
                ? 'gap-1.5 py-3 xl:gap-2 xl:py-3.5'
                : 'gap-2.5 py-4'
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
              const isDenseMenu = slots.length > 8;
              return (
                <button
                  key={slot.id}
                  type="button"
                  data-testid={`sidebar-nav-${slot.id}`}
                  onClick={() => onSelectSlot(slot.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex w-full shrink-0 items-center justify-between gap-3 rounded-[12px] border px-4 text-left text-[14px] font-medium leading-[20px] tracking-[0.1px] transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37] whitespace-nowrap ${
                    isDenseMenu ? 'py-2 xl:py-2.5' : 'py-3.5'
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
                  {showUnreadBadge && (
                    <span
                      data-testid={
                        slot.id === 'mensagens'
                          ? 'sidebar-messages-badge'
                          : 'sidebar-notifications-badge'
                      }
                      className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-[#D4AF37] px-1.5 font-mono text-[11px] font-semibold text-[#1A1400] tabular-nums"
                    >
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <footer className="flex shrink-0 flex-col gap-2 border-t border-[#262626] px-4 py-3">
          {user && (
            <article className="flex flex-col gap-0.5 rounded-[12px] border border-[#303030] bg-[#222222] px-4 py-2.5">
              <p className="truncate text-[13px] font-semibold leading-[18px] text-[#F5F5F5]">
                {user.fullName}
              </p>
              <p className="truncate text-[12px] font-medium leading-[16px] text-[#D4AF37]">
                {staff ? `Administrador (${roleLabel})` : 'Cliente'}
              </p>
            </article>
          )}

          <PWAInstallButton />

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex w-full items-center justify-center gap-3 rounded-[12px] border border-[#303030] bg-[#222222] px-4 py-2.5 text-[14px] font-semibold leading-[20px] text-[#F5F5F5] transition-colors duration-150 ease-out hover:border-[#D4AF37]/60 hover:bg-[#2A2A2A] hover:text-[#D4AF37] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37] whitespace-nowrap"
            >
              <LogOut size={18} aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('signup')}
              className="inline-flex w-full items-center justify-center rounded-[12px] border border-[#D4AF37]/60 bg-[#222222] px-4 py-2.5 text-[14px] font-semibold text-[#D4AF37] transition-colors duration-150 ease-out hover:bg-[#1E1B12] whitespace-nowrap"
            >
              Criar conta
            </button>
          )}
        </footer>
      </aside>

      {/* Coluna principal: Header alinhado + Workspace 100% altura útil sem rolagem */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-[68px] shrink-0 items-center justify-between gap-6 border-b border-[#262626] bg-[#181818] px-6">
          <div className="flex min-w-0 items-baseline gap-3">
            <span className="truncate font-display text-xl font-semibold text-mq-white whitespace-nowrap">
              {SECONDARY_STAGE_LABELS[activeSlotId] ??
                activeSlot?.stageLabel ??
                activeSlot?.label}
            </span>
            {staff && (
              <span className="hidden text-xs font-medium text-mq-gold xl:inline">
                {roleLabel}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-3">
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
                <span>{firstName}</span>
                <span className="text-[11px] text-mq-muted">
                  · {roleLabel}
                </span>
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
