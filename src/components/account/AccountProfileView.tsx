import { useState } from 'react';
import {
  BellRing,
  CalendarCheck,
  LogOut,
  ShieldCheck,
  User,
  Users,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { formatRoleLabel, isStaffRole } from '../../utils/scheduling';
import { maskCpfDisplay, maskPhoneDisplay } from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  TermsModal,
  type ActiveTermsVersion,
} from '../auth/TermsModal';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';

interface AccountProfileViewProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly adminSessionToken?: string | null;
  readonly onSignOut: () => void;
  readonly onOpenReservations?: () => void;
  readonly onOpenTeamInvites?: () => void;
}

type AccountSectionTab = 'profile' | 'notifications';

export function AccountProfileView({
  user,
  terms,
  termsLoading,
  adminSessionToken = null,
  onSignOut,
  onOpenReservations,
  onOpenTeamInvites,
}: AccountProfileViewProps) {
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<AccountSectionTab>('profile');

  const isStaff = isStaffRole(user.role);
  const isOwner = user.role === 'owner';
  const roleLabel = formatRoleLabel(user.role);

  return (
    <div
      data-testid="account-profile-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-3 py-3 sm:px-6">
        <div className="flex w-full max-w-xl flex-col gap-3">
          {/* Seletor compacto de abas para manter 100dvh sem rolagem global */}
          <div
            role="tablist"
            aria-label="Seções da conta"
            className="grid grid-cols-2 gap-1.5 rounded-xl border border-mq-border bg-mq-charcoal p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              data-testid="account-tab-profile"
              onClick={() => setActiveTab('profile')}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                activeTab === 'profile'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              {isStaff ? (
                <ShieldCheck size={14} aria-hidden="true" />
              ) : (
                <User size={14} aria-hidden="true" />
              )}
              <span>Dados da Conta</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notifications'}
              data-testid="account-tab-notifications"
              onClick={() => setActiveTab('notifications')}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                activeTab === 'notifications'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              <BellRing size={14} aria-hidden="true" />
              <span>Notificações</span>
            </button>
          </div>

          {activeTab === 'notifications' ? (
            <DeviceNotificationsCard
              userId={user.id}
              isStaff={isStaff}
              adminSessionToken={adminSessionToken}
            />
          ) : (
            <div className="w-full rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-6">
              {/* Cabeçalho com identificação clara de Cliente vs Administrador */}
              <div className="flex items-start justify-between gap-3 border-b border-mq-border pb-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                      isStaff
                        ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-gold'
                        : 'border-mq-border bg-mq-black text-mq-gold'
                    }`}
                  >
                    {isStaff ? (
                      <ShieldCheck size={18} aria-hidden="true" />
                    ) : (
                      <User size={18} aria-hidden="true" />
                    )}
                  </span>

                  <div className="min-w-0">
                    <p
                      data-testid="account-role-label"
                      className="text-xs font-semibold text-mq-gold"
                    >
                      {isStaff
                        ? `Conta Administrativa · ${roleLabel}`
                        : 'Conta de Cliente'}
                    </p>
                    <h1 className="mt-0.5 truncate font-display text-xl font-semibold text-mq-white sm:text-2xl">
                      {user.fullName}
                    </h1>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap shrink-0"
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>Sair</span>
                </button>
              </div>

              <dl className="mt-3 divide-y divide-mq-border text-xs sm:text-sm">
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-mq-muted">Tipo de acesso</dt>
                  <dd
                    data-testid="account-role-value"
                    className="font-mono text-xs font-semibold text-mq-gold"
                  >
                    {isOwner
                      ? 'Proprietária (Controle Total)'
                      : isStaff
                        ? 'Administradora (Gestão)'
                        : 'Cliente'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-mq-muted">E-mail</dt>
                  <dd className="truncate font-mono text-xs text-mq-white">
                    {user.email}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-mq-muted">CPF</dt>
                  <dd className="font-mono text-xs text-mq-white tabular-nums">
                    {user.cpf ? maskCpfDisplay(user.cpf) : 'Não informado'}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-mq-muted">Telefone</dt>
                  <dd className="font-mono text-xs text-mq-white tabular-nums">
                    {user.phone ? maskPhoneDisplay(user.phone) : 'Não informado'}
                  </dd>
                </div>
                {isStaff && (
                  <div className="flex items-center justify-between gap-4 py-2.5">
                    <dt className="text-mq-muted">Permissões ativas</dt>
                    <dd className="text-right text-xs text-mq-white/90">
                      Agenda, Serviços, Preços, Fotos/Vídeos, Horários
                      {isOwner ? ' e Convites' : ''}
                    </dd>
                  </div>
                )}
              </dl>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                {isOwner && onOpenTeamInvites ? (
                  <button
                    type="button"
                    onClick={onOpenTeamInvites}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                  >
                    <Users size={14} aria-hidden="true" />
                    <span>Gerenciar Equipe</span>
                  </button>
                ) : !isStaff && onOpenReservations ? (
                  <button
                    type="button"
                    onClick={onOpenReservations}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 whitespace-nowrap"
                  >
                    <CalendarCheck size={14} aria-hidden="true" />
                    <span>Minhas Reservas</span>
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={() => setTermsModalOpen(true)}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 px-3.5 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 whitespace-nowrap"
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>Termos LGPD</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <TermsModal
        isOpen={termsModalOpen}
        terms={terms ?? FALLBACK_LGPD_TERMS}
        loading={termsLoading}
        onClose={() => setTermsModalOpen(false)}
        onAccept={() => setTermsModalOpen(false)}
      />
    </div>
  );
}
