import { useState } from 'react';
import {
  BellRing,
  CalendarCheck,
  LogOut,
  ShieldCheck,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { deleteMyAccount } from '../../services/archivesService';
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
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmedCheck, setDeleteConfirmedCheck] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(
    null,
  );

  // LGPD: arquiva o dossiê anonimizado e apaga os dados pessoais do perfil + Supabase Auth.
  const handleDeleteAccount = async () => {
    setDeletingAccount(true);
    setDeleteAccountError(null);
    try {
      const result = await deleteMyAccount(
        user.id,
        deleteReason.trim() || 'Solicitação da própria cliente (LGPD)',
      );
      if (!result.ok) {
        setDeleteAccountError(
          result.message ?? 'Não foi possível excluir a conta agora.',
        );
        setDeletingAccount(false);
        return;
      }
      setDeleteAccountOpen(false);
      onSignOut();
    } catch (err) {
      setDeleteAccountError(
        err instanceof Error ? err.message : 'Não foi possível excluir a conta.',
      );
      setDeletingAccount(false);
    }
  };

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

              {!isStaff && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-400/35 bg-red-950/20 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-red-200">
                      Privacidade e Exclusão de Conta (LGPD)
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-mq-muted">
                      Apague definitivamente seus dados pessoais preservando o
                      histórico anonimizado.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="open-delete-account-btn"
                    onClick={() => {
                      setDeleteAccountError(null);
                      setDeleteStep(1);
                      setDeleteConfirmedCheck(false);
                      setDeleteReason('');
                      setDeleteAccountOpen(true);
                    }}
                    className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-400/50 bg-mq-black px-3 text-[11px] font-semibold text-red-200 transition-colors hover:bg-red-950/60"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Excluir minha conta e apagar meus dados</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal de confirmação em 2 etapas para exclusão definitiva LGPD */}
      {deleteAccountOpen && !isStaff && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs"
          onClick={() => {
            if (!deletingAccount) setDeleteAccountOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="lgpd-delete-modal-title"
            data-testid="lgpd-delete-account-modal"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-2xl border border-red-400/45 bg-mq-charcoal text-mq-white shadow-2xl"
          >
            <div className="border-b border-mq-border bg-mq-black px-5 py-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-red-300">
                Etapa {deleteStep} de 2 · Conformidade LGPD
              </p>
              <h2
                id="lgpd-delete-modal-title"
                className="mt-1 font-display text-lg font-semibold text-mq-white"
              >
                Excluir minha conta e apagar meus dados
              </h2>
            </div>

            <div className="space-y-3 px-5 py-4 text-xs leading-relaxed">
              {deleteAccountError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-400/50 bg-red-950/50 px-3 py-2 text-red-200"
                >
                  {deleteAccountError}
                </div>
              )}

              {deleteStep === 1 ? (
                <>
                  <p className="text-mq-white/90">
                    Ao confirmar a exclusão definitiva, todos os seus dados
                    pessoais identificáveis (nome, e-mail, CPF, telefone e
                    credenciais de acesso) serão apagados de forma irreversível.
                  </p>
                  <p className="rounded-lg border border-mq-gold/40 bg-mq-gold/10 px-3 py-2 text-mq-white/90">
                    Para fins fiscais e operacionais previstos na LGPD, o
                    estúdio manterá apenas um registro anônimo dos atendimentos
                    realizados, sem qualquer vínculo com sua identidade.
                  </p>
                  <div>
                    <label
                      htmlFor="lgpd-delete-reason"
                      className="block text-[11px] font-medium text-mq-muted"
                    >
                      Motivo da solicitação (opcional)
                    </label>
                    <input
                      id="lgpd-delete-reason"
                      type="text"
                      maxLength={180}
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Ex.: Não utilizo mais o aplicativo"
                      className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                    />
                  </div>
                </>
              ) : (
                <>
                  <p className="text-mq-white/90">
                    Esta ação não pode ser desfeita. Sua sessão será encerrada
                    imediatamente e será necessário criar uma nova conta caso
                    deseje agendar novamente no futuro.
                  </p>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-red-400/40 bg-mq-black p-3">
                    <input
                      type="checkbox"
                      data-testid="lgpd-delete-confirm-checkbox"
                      checked={deleteConfirmedCheck}
                      onChange={(e) =>
                        setDeleteConfirmedCheck(e.target.checked)
                      }
                      className="mt-0.5 h-4 w-4 shrink-0 accent-red-500"
                    />
                    <span className="text-xs text-mq-white">
                      Confirmo que desejo excluir definitivamente minha conta e
                      apagar todos os meus dados pessoais.
                    </span>
                  </label>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-5 py-3">
              <button
                type="button"
                disabled={deletingAccount}
                onClick={() => {
                  if (deleteStep === 2) {
                    setDeleteStep(1);
                  } else {
                    setDeleteAccountOpen(false);
                  }
                }}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-3.5 text-xs font-semibold text-mq-white disabled:opacity-50"
              >
                {deleteStep === 2 ? 'Voltar' : 'Cancelar'}
              </button>

              {deleteStep === 1 ? (
                <button
                  type="button"
                  data-testid="lgpd-delete-next-step-btn"
                  onClick={() => setDeleteStep(2)}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                >
                  Continuar para confirmação
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="confirm-delete-account-btn"
                  disabled={deletingAccount || !deleteConfirmedCheck}
                  onClick={() => {
                    void handleDeleteAccount();
                  }}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>
                    {deletingAccount
                      ? 'Excluindo...'
                      : 'Confirmar exclusão definitiva'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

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
