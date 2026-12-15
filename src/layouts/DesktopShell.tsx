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
      {/* Sidebar fixa de 240px sem rolagem interna (100dvh) */}
      <aside
        aria-label="Barra lateral de navegação"
        className="flex h-full w-[240px] shrink-0 flex-col justify-between overflow-hidden border-r border-mq-border bg-mq-charcoal"
      >
        <div className="flex h-[64px] shrink-0 items-center border-b border-mq-border px-4">
          <a
            href={slots[0]?.path ?? '#servicos'}
            onClick={(event) => {
              event.preventDefault();
              onSelectSlot(defaultSlotId);
            }}
            className="flex min-w-0 items-center gap-3"
          >
            <BrandLogo size="md" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-display text-base font-semibold leading-tight tracking-wide text-mq-white">
                Mariane Quintiliano
              </span>
              <span className="truncate text-[11px] font-medium tracking-wider text-mq-gold">
                {staff ? `Gestão · ${roleLabel}` : 'Área do Cliente'}
              </span>
            </span>
          </a>
        </div>

        <nav
          data-testid="desktop-sidebar-nav"
          className="flex min-h-0 flex-1 flex-col justify-start gap-1 overflow-hidden px-3 py-2.5"
          aria-label="Menu principal"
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
                data-testid={`sidebar-nav-${slot.id}`}
                onClick={() => onSelectSlot(slot.id)}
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
                        ? 'sidebar-messages-badge'
                        : 'sidebar-notifications-badge'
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
          <PWAInstallButton />

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap"
            >
              <LogOut size={15} aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('signup')}
              className="flex min-h-[42px] w-full items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
            >
              Criar conta
            </button>
          )}
        </div>
      </aside>

      {/* Coluna principal: Header 60px + Workspace 100% altura útil sem rolagem */}
      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-6 border-b border-mq-border bg-mq-charcoal px-6">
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
