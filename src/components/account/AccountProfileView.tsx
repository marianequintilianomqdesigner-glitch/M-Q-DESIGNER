import { useEffect, useState } from 'react';
import {
  BellRing,
  CalendarCheck,
  CheckCircle2,
  DatabaseBackup,
  FileText,
  Lock,
  LogOut,
  ShieldCheck,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { deleteMyAccount } from '../../services/archivesService';
import {
  fetchClientPrivacyData,
  fetchOwnerOperationalBackup,
} from '../../services/loyaltyPrivacyService';
import type { ClientPrivacyExportPayload } from '../../utils/loyaltyPrivacy';
import {
  buildClientLgpdPdfSpec,
  buildOwnerBackupPdfSpec,
} from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import { formatRoleLabel, isStaffRole } from '../../utils/scheduling';
import { maskCpfDisplay, maskPhoneDisplay } from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from '../auth/TermsModal';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';
import {
  LegalDocumentsModal,
  type LegalDocumentTab,
} from '../legal/LegalDocumentsModal';
import { toast } from '../../utils/toastBus';

interface AccountProfileViewProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly adminSessionToken?: string | null;
  readonly onSignOut: () => void;
  readonly onOpenReservations?: () => void;
  readonly onOpenTeamInvites?: () => void;
}

type AccountSectionTab = 'profile' | 'notifications' | 'privacy';

function formatConsentTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'America/Manaus',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function formatVersionTag(version: string): string {
  const cleaned = String(version || '').trim().replace(/^v/i, '');
  return cleaned ? `v${cleaned}` : 'v1.0';
}

function pluralizePt(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function AccountProfileView({
  user,
  terms,
  termsLoading,
  adminSessionToken = null,
  onSignOut,
  onOpenReservations,
  onOpenTeamInvites,
}: AccountProfileViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');
  const [activeTab, setActiveTab] = useState<AccountSectionTab>('profile');

  const openLegalDoc = (tab: LegalDocumentTab) => {
    setLegalModalTab(tab);
    setLegalModalOpen(true);
  };
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmedCheck, setDeleteConfirmedCheck] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(
    null,
  );

  // Central de Privacidade LGPD (Cliente) e Backup Seguro (Proprietária)
  const [privacyData, setPrivacyData] =
    useState<ClientPrivacyExportPayload | null>(null);
  const [privacyLoading, setPrivacyLoading] = useState(false);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [lastBackupInfo, setLastBackupInfo] = useState<{
    readonly exportedAt: string;
    readonly totalRecords: number;
  } | null>(null);

  useAutoDismiss(privacyNotice, () => setPrivacyNotice(null));
  useAutoDismiss(privacyError, () => setPrivacyError(null), 6000);
  useAutoDismiss(deleteAccountError, () => setDeleteAccountError(null), 6000);

  const isStaff = isStaffRole(user.role);
  const isOwner = user.role === 'owner';
  const showPrivacyTab = !isStaff || isOwner;
  const roleLabel = formatRoleLabel(user.role);

  useEffect(() => {
    if (activeTab !== 'privacy' || isStaff) return;
    let active = true;
    const loadPrivacy = async () => {
      setPrivacyLoading(true);
      setPrivacyError(null);
      try {
        const res = await fetchClientPrivacyData(user, {
          version: terms?.version ?? FALLBACK_LGPD_TERMS.version,
          title: 'Termos de Uso e Política de Privacidade LGPD',
        });
        if (active) setPrivacyData(res);
      } catch (err) {
        if (active) {
          setPrivacyError(
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar seus registros de privacidade.',
          );
        }
      } finally {
        if (active) setPrivacyLoading(false);
      }
    };
    void loadPrivacy();
    return () => {
      active = false;
    };
  }, [activeTab, isStaff, user, terms?.version]);

  const handleDownloadClientDataPdf = async () => {
    setPrivacyError(null);
    setPrivacyNotice(null);
    try {
      const payload =
        privacyData ??
        (await fetchClientPrivacyData(user, {
          version: terms?.version ?? FALLBACK_LGPD_TERMS.version,
          title: 'Termos de Uso e Política de Privacidade LGPD',
        }));
      setPrivacyData(payload);

      const spec = buildClientLgpdPdfSpec(payload);
      const result = downloadStudioPdf(spec);
      const msg = `Dossiê LGPD com seus dados pessoais, consentimentos e histórico baixado em PDF (${result.filename}).`;
      setPrivacyNotice(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o PDF dos seus dados agora.';
      setPrivacyError(msg);
      toast.error(msg);
    }
  };

  const handleDownloadOwnerBackupPdf = async () => {
    if (!isOwner) return;
    setBackupBusy(true);
    setPrivacyError(null);
    setPrivacyNotice(null);
    try {
      const backup = await fetchOwnerOperationalBackup(user, adminSessionToken);
      const spec = buildOwnerBackupPdfSpec(backup);
      const result = downloadStudioPdf(spec);
      const totalRecords = Object.values(backup.tableCounts).reduce(
        (acc, count) => acc + (Number(count) || 0),
        0,
      );
      setLastBackupInfo({
        exportedAt: backup.exportedAt,
        totalRecords,
      });
      const msg = `Salvaguarda concluída (${totalRecords} registros operacionais emitidos em PDF: ${result.filename}).`;
      setPrivacyNotice(msg);
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o PDF de salvaguarda operacional.';
      setPrivacyError(msg);
      toast.error(msg);
    } finally {
      setBackupBusy(false);
    }
  };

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

  const openDeleteModal = () => {
    setDeleteAccountError(null);
    setDeleteStep(1);
    setDeleteConfirmedCheck(false);
    setDeleteReason('');
    setDeleteAccountOpen(true);
  };

  return (
    <div
      data-testid="account-profile-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <div
        className={`flex min-h-0 flex-1 flex-col items-center overflow-hidden ${
          isDesktop ? 'px-6 py-5' : 'px-3 py-3'
        }`}
      >
        <div
          className={`flex min-h-0 w-full flex-1 ${
            isDesktop
              ? 'max-w-5xl flex-row gap-5'
              : 'max-w-2xl flex-col gap-3'
          }`}
        >
          {/* Navegação de abas: barra lateral vertical no desktop, abas compactas sem truncamento no mobile */}
          <div
            role="tablist"
            aria-label="Seções da conta"
            className={
              isDesktop
                ? 'flex w-64 shrink-0 flex-col gap-1.5 self-start rounded-xl border border-mq-border bg-mq-charcoal p-2.5'
                : `grid shrink-0 gap-1 rounded-xl border border-mq-border bg-mq-charcoal p-1 ${
                    showPrivacyTab ? 'grid-cols-3' : 'grid-cols-2'
                  }`
            }
          >
            {isDesktop && (
              <div className="mb-1 border-b border-mq-border px-2.5 pb-2.5">
                <p className="text-[11px] font-semibold text-mq-gold">
                  {isStaff ? 'Painel Administrativo' : 'Área da Cliente'}
                </p>
                <p className="mt-0.5 truncate font-display text-sm font-semibold text-mq-white">
                  {user.fullName}
                </p>
              </div>
            )}

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              data-testid="account-tab-profile"
              onClick={() => setActiveTab('profile')}
              className={`flex min-h-[40px] items-center gap-2 rounded-lg px-3 text-xs font-semibold transition-colors ${
                isDesktop ? 'justify-start text-left' : 'justify-center px-1.5'
              } ${
                activeTab === 'profile'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              {isStaff ? (
                <ShieldCheck size={14} className="shrink-0" aria-hidden="true" />
              ) : (
                <User size={14} className="shrink-0" aria-hidden="true" />
              )}
              <span className="whitespace-nowrap">
                {isDesktop ? 'Dados da Conta' : 'Conta'}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notifications'}
              data-testid="account-tab-notifications"
              onClick={() => setActiveTab('notifications')}
              className={`flex min-h-[40px] items-center gap-2 rounded-lg px-3 text-xs font-semibold transition-colors ${
                isDesktop ? 'justify-start text-left' : 'justify-center px-1.5'
              } ${
                activeTab === 'notifications'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              <BellRing size={14} className="shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">
                {isDesktop ? 'Notificações' : 'Alertas'}
              </span>
            </button>

            {showPrivacyTab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'privacy'}
                data-testid="account-tab-privacy"
                onClick={() => setActiveTab('privacy')}
                className={`flex min-h-[40px] items-center gap-2 rounded-lg px-3 text-xs font-semibold transition-colors ${
                  isDesktop ? 'justify-start text-left' : 'justify-center px-1.5'
                } ${
                  activeTab === 'privacy'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                {isOwner ? (
                  <DatabaseBackup size={14} className="shrink-0" aria-hidden="true" />
                ) : (
                  <Lock size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="whitespace-nowrap">
                  {isDesktop
                    ? isOwner
                      ? 'Backup e LGPD'
                      : 'Privacidade e LGPD'
                    : isOwner
                      ? 'Backup'
                      : 'LGPD'}
                </span>
              </button>
            )}
          </div>

          <div className="mq-scroll-isolated min-h-0 min-w-0 flex-1 pr-0.5">
            {activeTab === 'notifications' ? (
              <DeviceNotificationsCard
                userId={user.id}
                isStaff={isStaff}
                adminSessionToken={adminSessionToken}
              />
            ) : activeTab === 'privacy' && showPrivacyTab ? (
              <div
                data-testid="account-privacy-panel"
                className="space-y-3 pb-2"
              >
                {privacyError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-400/50 bg-red-950/40 px-3.5 py-2 text-xs text-red-200"
                  >
                    {privacyError}
                  </div>
                )}

                {privacyNotice && (
                  <div
                    role="status"
                    data-testid="privacy-action-notice"
                    className="flex items-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-gold/10 px-3.5 py-2 text-xs text-mq-white"
                  >
                    <CheckCircle2
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                    <span>{privacyNotice}</span>
                  </div>
                )}

                {isOwner ? (
                  /* PAINEL EXCLUSIVO DA PROPRIETÁRIA: SALVAGUARDA E BACKUP SEGURO */
                  <section
                    aria-label="Backup seguro do estúdio"
                    data-testid="owner-backup-card"
                    className="rounded-xl border border-mq-gold/55 bg-mq-charcoal p-4 sm:p-5"
                  >
                    <div className="flex items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                        <DatabaseBackup size={18} aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                          Salvaguarda Exclusiva da Proprietária
                        </p>
                        <h2 className="mt-0.5 font-display text-lg font-semibold text-mq-white">
                          Salvaguarda Operacional em PDF
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                          Emita o dossiê completo em PDF profissional das
                          tabelas operacionais do estúdio (clientes,
                          pré-cadastros, serviços, agendamentos, pagamentos,
                          livro caixa, estoque, avaliações e arquivos).
                          Credenciais, senhas e chaves privadas nunca entram no
                          documento.
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-col gap-3 rounded-lg border border-mq-border bg-mq-black px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 text-xs text-mq-muted">
                        <p className="font-semibold text-mq-white">
                          Documento oficial PDF · Auditoria registrada
                        </p>
                        {lastBackupInfo ? (
                          <p className="mt-0.5 font-mono text-[11px] text-mq-gold tabular-nums">
                            Último download:{' '}
                            {formatConsentTimestamp(lastBackupInfo.exportedAt)}{' '}
                            · {lastBackupInfo.totalRecords} registros
                          </p>
                        ) : (
                          <p className="mt-0.5 text-[11px]">
                            Recomendado emitir cópia semanal em PDF para guarda
                            segura.
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        data-testid="owner-download-backup-btn"
                        disabled={backupBusy}
                        onClick={() => {
                          void handleDownloadOwnerBackupPdf();
                        }}
                        className="inline-flex min-h-[42px] w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:w-auto sm:whitespace-nowrap"
                      >
                        <FileText size={15} aria-hidden="true" />
                        <span>
                          {backupBusy
                            ? 'Gerando PDF...'
                            : 'Baixar Salvaguarda (PDF)'}
                        </span>
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:justify-end">
                      <button
                        type="button"
                        onClick={() => openLegalDoc('lgpd')}
                        className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/45 px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold/10 sm:w-auto"
                      >
                        <ShieldCheck size={14} aria-hidden="true" />
                        <span>Termos LGPD Vigentes</span>
                      </button>
                      <button
                        type="button"
                        data-testid="owner-open-privacy-policy-btn"
                        onClick={() => openLegalDoc('privacy')}
                        className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white hover:border-mq-gold/60 hover:text-mq-gold sm:w-auto"
                      >
                        <FileText size={14} aria-hidden="true" />
                        <span>Política de Privacidade</span>
                      </button>
                    </div>
                  </section>
                ) : (
                  /* ÁREA DO CLIENTE: CENTRAL DE PRIVACIDADE E MEUS DADOS (LGPD) */
                  <>
                    {/* 1. Consentimentos Aceitos */}
                    <section
                      aria-label="Consentimentos LGPD aceitos"
                      data-testid="client-lgpd-consents"
                      className="rounded-xl border border-mq-border bg-mq-charcoal p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <h2 className="text-xs font-semibold tracking-wide text-mq-gold uppercase">
                            Consentimentos Aceitos (LGPD e Privacidade)
                          </h2>
                          <p className="mt-0.5 text-xs text-mq-muted">
                            Registro transparente das versões dos termos e da
                            Política de Privacidade aceitas pela sua conta.
                          </p>
                        </div>
                        <div className="grid w-full grid-cols-1 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
                          <button
                            type="button"
                            onClick={() => openLegalDoc('lgpd')}
                            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-black px-3 text-xs font-semibold text-mq-gold hover:bg-mq-gold/10 sm:w-auto"
                          >
                            <ShieldCheck size={13} aria-hidden="true" />
                            <span>Termos LGPD</span>
                          </button>
                          <button
                            type="button"
                            data-testid="privacy-tab-open-policy-btn"
                            onClick={() => openLegalDoc('privacy')}
                            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white hover:border-mq-gold/60 hover:text-mq-gold sm:w-auto"
                          >
                            <FileText size={13} aria-hidden="true" />
                            <span>Política de Privacidade</span>
                          </button>
                        </div>
                      </div>

                      <div className="mt-3 space-y-2">
                        {privacyLoading ? (
                          <p className="text-xs text-mq-muted">
                            Consultando registros de consentimento...
                          </p>
                        ) : (privacyData?.consents ?? []).length === 0 ? (
                          <div className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5 text-xs text-mq-muted">
                            Versão vigente:{' '}
                            <strong className="text-mq-white">
                              {formatVersionTag(
                                terms?.version ?? FALLBACK_LGPD_TERMS.version,
                              )}
                            </strong>{' '}
                            — Consentimento ativo vinculado ao cadastro.
                          </div>
                        ) : (
                          privacyData?.consents.map((c) => (
                            <div
                              key={c.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-mq-border bg-mq-black px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="leading-snug font-semibold text-mq-white">
                                  {c.termsTitle} ({formatVersionTag(c.termsVersion)})
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                                  Aceito em {formatConsentTimestamp(c.consentedAt)}
                                </p>
                              </div>
                              <span className="shrink-0 font-semibold text-emerald-400">
                                {c.consentGiven ? 'Ativo' : 'Revogado'}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </section>

                    {/* 2. Portabilidade: Download Direto em PDF */}
                    <section
                      aria-label="Download dos meus dados"
                      data-testid="client-lgpd-download-card"
                      className="rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4"
                    >
                      <h2 className="text-xs font-semibold tracking-wide text-mq-gold uppercase">
                        Baixar Meus Dados (Portabilidade LGPD)
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                        Exporte imediatamente uma cópia completa dos seus dados
                        cadastrais, consentimentos, histórico de agendamentos,
                        recibos pagos, cartão fidelidade e avaliações.
                      </p>

                      {privacyData && (
                        <p className="mt-2 font-mono text-[11px] leading-relaxed text-mq-muted tabular-nums">
                          Incluídos:{' '}
                          {pluralizePt(
                            privacyData.appointments.length,
                            'agendamento',
                            'agendamentos',
                          )}{' '}
                          ·{' '}
                          {pluralizePt(
                            privacyData.receipts.length,
                            'recibo',
                            'recibos',
                          )}{' '}
                          ·{' '}
                          {pluralizePt(
                            privacyData.reviews.length,
                            'avaliação',
                            'avaliações',
                          )}{' '}
                          ·{' '}
                          {pluralizePt(
                            privacyData.consents.length,
                            'consentimento',
                            'consentimentos',
                          )}
                        </p>
                      )}

                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          data-testid="privacy-download-pdf-btn"
                          onClick={() => {
                            void handleDownloadClientDataPdf();
                          }}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:w-auto sm:whitespace-nowrap"
                        >
                          <FileText size={15} aria-hidden="true" />
                          <span>Baixar Meus Dados em PDF</span>
                        </button>
                      </div>
                    </section>

                    {/* 3. Solicitar Anonimização / Exclusão de Conta */}
                    <section
                      aria-label="Solicitar anonimização ou exclusão"
                      className="rounded-xl border border-red-400/40 bg-red-950/20 p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <h2 className="text-xs font-semibold text-red-200">
                            Solicitar Anonimização e Exclusão de Conta
                          </h2>
                          <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                            Remove seus dados pessoais identificáveis de forma
                            irreversível, preservando apenas registros anônimos
                            para obrigação legal do estúdio.
                          </p>
                        </div>

                        <button
                          type="button"
                          data-testid="privacy-request-anonymization-btn"
                          onClick={openDeleteModal}
                          className="inline-flex min-h-[42px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-400/55 bg-mq-black px-3.5 py-2 text-center text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 sm:w-auto"
                        >
                          <Trash2 size={14} className="shrink-0" aria-hidden="true" />
                          <span>Solicitar Anonimização / Exclusão</span>
                        </button>
                      </div>
                    </section>
                  </>
                )}
              </div>
            ) : (
              <div className="w-full overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-6">
                {/* Cabeçalho com identificação clara de Cliente vs Administrador */}
                <div className="flex items-center justify-between gap-2.5 border-b border-mq-border pb-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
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

                    <div className="min-w-0 flex-1">
                      <p
                        data-testid="account-role-label"
                        className="text-[11px] font-semibold leading-snug text-mq-gold sm:text-xs"
                      >
                        {isStaff
                          ? `Conta Administrativa · ${roleLabel}`
                          : 'Conta de Cliente'}
                      </p>
                      <h1 className="mt-0.5 truncate font-display text-lg font-semibold text-mq-white sm:text-2xl">
                        {user.fullName}
                      </h1>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onSignOut}
                    className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap sm:px-3.5"
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Sair</span>
                  </button>
                </div>

                <dl className="mt-2 divide-y divide-mq-border text-xs sm:mt-3 sm:text-sm">
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <dt className="shrink-0 text-mq-muted">Tipo de acesso</dt>
                    <dd
                      data-testid="account-role-value"
                      className="font-mono text-xs font-semibold text-mq-gold sm:text-right"
                    >
                      {isOwner
                        ? 'Proprietária (Controle Total)'
                        : isStaff
                          ? 'Administradora (Gestão)'
                          : 'Cliente'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <dt className="shrink-0 text-mq-muted">E-mail</dt>
                    <dd className="break-all font-mono text-xs text-mq-white sm:break-normal sm:text-right">
                      {user.email}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-mq-muted">CPF</dt>
                    <dd className="font-mono text-xs text-mq-white tabular-nums">
                      {user.cpf ? maskCpfDisplay(user.cpf) : 'Não informado'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-mq-muted">Telefone</dt>
                    <dd className="font-mono text-xs text-mq-white tabular-nums">
                      {user.phone ? maskPhoneDisplay(user.phone) : 'Não informado'}
                    </dd>
                  </div>
                  {isStaff && (
                    <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <dt className="shrink-0 text-mq-muted">Permissões ativas</dt>
                      <dd className="text-xs leading-relaxed text-mq-white/90 sm:text-right">
                        Agenda, Relatórios, Estoque, Serviços, Horários
                        {isOwner ? ', Convites e Backup' : ''}
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Ações da conta: 100% adaptadas para toque no Mobile (zero corte lateral) e alinhadas no Desktop */}
                <div
                  data-testid="account-actions-bar"
                  className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
                >
                  {isOwner && onOpenTeamInvites ? (
                    <button
                      type="button"
                      onClick={onOpenTeamInvites}
                      className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:min-h-[40px] sm:w-auto sm:whitespace-nowrap"
                    >
                      <Users size={14} aria-hidden="true" />
                      <span>Gerenciar Equipe</span>
                    </button>
                  ) : !isStaff && onOpenReservations ? (
                    <button
                      type="button"
                      onClick={onOpenReservations}
                      className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3.5 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:min-h-[40px] sm:w-auto sm:whitespace-nowrap"
                    >
                      <CalendarCheck size={14} aria-hidden="true" />
                      <span>Minhas Reservas</span>
                    </button>
                  ) : null}

                  <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
                    {showPrivacyTab && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('privacy')}
                        className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 px-2 text-[11px] font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 sm:min-h-[40px] sm:w-auto sm:px-3.5 sm:text-xs sm:whitespace-nowrap"
                      >
                        {isOwner ? (
                          <DatabaseBackup size={14} className="shrink-0" aria-hidden="true" />
                        ) : (
                          <Lock size={14} className="shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {isOwner ? 'Backup Seguro' : 'Dados LGPD'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => openLegalDoc('lgpd')}
                      className={`inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2 text-[11px] font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:min-h-[40px] sm:w-auto sm:px-3.5 sm:text-xs sm:whitespace-nowrap ${
                        showPrivacyTab ? '' : 'col-span-2 sm:col-span-1'
                      }`}
                    >
                      <ShieldCheck size={14} className="shrink-0" aria-hidden="true" />
                      <span>Termos LGPD</span>
                    </button>

                    <button
                      type="button"
                      data-testid="account-open-privacy-policy-btn"
                      onClick={() => openLegalDoc('privacy')}
                      className="col-span-2 inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:col-span-1 sm:min-h-[40px] sm:w-auto sm:px-3.5 sm:whitespace-nowrap"
                    >
                      <FileText size={14} className="shrink-0" aria-hidden="true" />
                      <span>Política de Privacidade</span>
                    </button>
                  </div>
                </div>

                {!isStaff && (
                  <div className="mt-3.5 flex flex-col gap-2.5 rounded-lg border border-red-400/35 bg-red-950/20 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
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
                      onClick={openDeleteModal}
                      className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-400/50 bg-mq-black px-3 py-2 text-center text-[11px] font-semibold text-red-200 transition-colors hover:bg-red-950/60 sm:w-auto"
                    >
                      <Trash2 size={13} className="shrink-0" aria-hidden="true" />
                      <span>Excluir minha conta e apagar meus dados</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modal de confirmação em 2 etapas para exclusão definitiva LGPD */}
      {deleteAccountOpen && !isStaff && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3"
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
            className={`flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-2xl border border-red-400/45 bg-mq-charcoal text-mq-white shadow-2xl ${
              isDesktop ? 'max-w-xl' : 'max-w-md'
            }`}
          >
            <div className="shrink-0 border-b border-mq-border bg-mq-black px-4 py-3.5 sm:px-5 sm:py-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-red-300">
                Etapa {deleteStep} de 2 · Conformidade LGPD
              </p>
              <h2
                id="lgpd-delete-modal-title"
                className="mt-1 font-display text-base font-semibold text-mq-white sm:text-lg"
              >
                Excluir minha conta e apagar meus dados
              </h2>
            </div>

            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 px-4 py-4 text-xs leading-relaxed sm:px-5">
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
                    credenciais de acesso) e{' '}
                    <strong className="text-red-200">
                      todo o histórico de mensagens trocadas com a administração
                      também será excluído
                    </strong>{' '}
                    de forma irreversível.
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
                    imediatamente,{' '}
                    <strong className="text-red-200">
                      todo o histórico de mensagens com a administração será
                      excluído definitivamente
                    </strong>{' '}
                    e será necessário criar uma nova conta caso deseje agendar
                    novamente no futuro.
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
                      Confirmo que desejo excluir definitivamente minha conta,
                      apagar todos os meus dados pessoais e excluir todo o meu
                      histórico de mensagens com a administração.
                    </span>
                  </label>
                </>
              )}
            </div>

            <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-mq-border bg-mq-black px-4 py-3 sm:flex-row sm:items-center sm:justify-end sm:px-5">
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
                className="inline-flex min-h-[40px] w-full items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal px-3.5 text-xs font-semibold text-mq-white disabled:opacity-50 sm:w-auto"
              >
                {deleteStep === 2 ? 'Voltar' : 'Cancelar'}
              </button>

              {deleteStep === 1 ? (
                <button
                  type="button"
                  data-testid="lgpd-delete-next-step-btn"
                  onClick={() => setDeleteStep(2)}
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 sm:w-auto"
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
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 sm:w-auto"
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

      <LegalDocumentsModal
        isOpen={legalModalOpen}
        initialTab={legalModalTab}
        legacyTerms={terms ?? FALLBACK_LGPD_TERMS}
        legacyLoading={termsLoading}
        onClose={() => setLegalModalOpen(false)}
      />
    </div>
  );
}
