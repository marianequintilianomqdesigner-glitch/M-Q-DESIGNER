import { useEffect, useState, type FormEvent } from 'react';
import {
  BellRing,
  CalendarCheck,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Pencil,
  ShieldCheck,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { useAdaptiveDeviceShell } from '../../hooks/useAdaptiveDeviceShell';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { AuthenticatedUserSummary } from '../../layouts/MobileShell';
import { bootstrapSupabaseClient } from '../../lib/supabase';
import { deleteMyAccount } from '../../services/archivesService';
import {
  anonymizeMyAccountRpc,
  exportClientUserDataRpc,
  exportOwnerOperationalBackupRpc,
} from '../../services/clientExperienceService';
import {
  fetchClientPrivacyData,
  fetchOwnerOperationalBackup,
} from '../../services/loyaltyPrivacyService';
import {
  getAccountInitials,
  resolveAccountDisplayName,
} from '../../utils/accountDisplay';
import { buildClientUserDataCsv } from '../../utils/clientExperienceConfig';
import type { ClientPrivacyExportPayload } from '../../utils/loyaltyPrivacy';
import {
  buildClientLgpdPdfSpec,
  buildOwnerBackupPdfSpec,
} from '../../utils/pdfDocumentSpecs';
import { downloadStudioPdf } from '../../utils/pdfStudioEngine';
import { formatRoleLabel, isStaffRole } from '../../utils/scheduling';
import { toast } from '../../utils/toastBus';
import { invalidateSmartCache } from '../../store/smartDataCache';
import {
  cleanCpf,
  formatCpf,
  isMaskedCpfValue,
  normalizeEditableCpfInput,
  resolveAdminOwnProfilePayload,
  resolveProfileCpfUpdate,
} from '../../utils/cpf';
import {
  formatPhone,
  isValidPhone,
  maskCpfDisplay,
  maskPhoneDisplay,
  stripDigits,
} from '../../utils/validators';
import {
  FALLBACK_LGPD_TERMS,
  type ActiveTermsVersion,
} from '../auth/TermsModal';
import { DeviceNotificationsCard } from '../common/DeviceNotificationsCard';
import {
  LegalDocumentsModal,
  type LegalDocumentTab,
} from '../legal/LegalDocumentsModal';

interface AccountProfileViewProps {
  readonly user: AuthenticatedUserSummary;
  readonly terms: ActiveTermsVersion;
  readonly termsLoading: boolean;
  readonly adminSessionToken?: string | null;
  readonly embeddedSection?: 'profile' | 'privacy';
  readonly onSignOut: () => void;
  readonly onOpenReservations?: () => void;
  readonly onOpenTeamInvites?: () => void;
  readonly onOpenBackup?: () => void;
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
  embeddedSection,
  onSignOut,
  onOpenReservations,
  onOpenTeamInvites,
  onOpenBackup,
}: AccountProfileViewProps) {
  const { shellMode } = useAdaptiveDeviceShell();
  const isDesktop = shellMode === 'desktop';
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState<LegalDocumentTab>('lgpd');
  const [activeTab, setActiveTab] = useState<AccountSectionTab>(
    embeddedSection ?? 'profile',
  );

  useEffect(() => {
    if (embeddedSection) {
      setActiveTab(embeddedSection);
    }
  }, [embeddedSection]);

  // Estado local espelhado para refletir edições de perfil imediatamente sem reload
  const [localFullName, setLocalFullName] = useState(user.fullName);
  const [localCpf, setLocalCpf] = useState(user.cpf ?? '');
  const [localPhone, setLocalPhone] = useState(user.phone ?? '');

  useEffect(() => {
    setLocalFullName(user.fullName);
    setLocalCpf(user.cpf ?? '');
    setLocalPhone(user.phone ?? '');
  }, [user.fullName, user.cpf, user.phone]);

  // Modal Editar Dados Cadastrais (Administrador e Cliente)
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [editNameInput, setEditNameInput] = useState('');
  const [editCpfInput, setEditCpfInput] = useState('');
  const [initialEditCpfDigits, setInitialEditCpfDigits] = useState('');
  const [editPhoneInput, setEditPhoneInput] = useState('');
  const [initialEditPhoneDigits, setInitialEditPhoneDigits] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Modal Alterar Senha (Cliente)
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  // Modal Exclusão de Conta LGPD (2 etapas)
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmedCheck, setDeleteConfirmedCheck] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(
    null,
  );

  // Central de Privacidade LGPD (Cliente) e Backup Seguro (Proprietária)
  const [privacyData, setPrivacyData] =
    useState<ClientPrivacyExportPayload | null>(null);
  const [privacyLoading, setPrivacyLoading] = useState(false);
  const [downloadingLgpdPdf, setDownloadingLgpdPdf] = useState(false);
  const [downloadingLgpdJson, setDownloadingLgpdJson] = useState(false);
  const [downloadingLgpdCsv, setDownloadingLgpdCsv] = useState(false);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [downloadingBackupJson, setDownloadingBackupJson] = useState(false);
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

  // Resolve SEMPRE o nome real (nunca exibe e-mail cortado como título principal)
  const displayName = resolveAccountDisplayName(
    localFullName,
    user.email,
    user.role,
  );
  const displayInitials = getAccountInitials(displayName);
  const effectiveCpf = localCpf;
  const effectivePhone = localPhone;

  const openLegalDoc = (tab: LegalDocumentTab) => {
    setLegalModalTab(tab);
    setLegalModalOpen(true);
  };

  useEffect(() => {
    if (activeTab !== 'privacy' || isStaff) return;
    let active = true;
    const loadPrivacy = async () => {
      setPrivacyLoading(true);
      setPrivacyError(null);
      try {
        const res = await fetchClientPrivacyData(
          { ...user, fullName: displayName, phone: effectivePhone },
          {
            version: terms?.version ?? FALLBACK_LGPD_TERMS.version,
            title: 'Termos de Uso e Política de Privacidade LGPD',
          },
        );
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
  }, [activeTab, isStaff, user, displayName, effectivePhone, terms?.version]);

  const handleDownloadClientDataPdf = async () => {
    setDownloadingLgpdPdf(true);
    setPrivacyError(null);
    setPrivacyNotice(null);
    try {
      const payload =
        privacyData ??
        (await fetchClientPrivacyData(
          { ...user, fullName: displayName, phone: effectivePhone },
          {
            version: terms?.version ?? FALLBACK_LGPD_TERMS.version,
            title: 'Termos de Uso e Política de Privacidade LGPD',
          },
        ));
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
    } finally {
      setDownloadingLgpdPdf(false);
    }
  };

  const handleDownloadOwnerBackupPdf = async () => {
    if (!isOwner) return;
    setBackupBusy(true);
    setPrivacyError(null);
    setPrivacyNotice(null);
    try {
      const backup = await fetchOwnerOperationalBackup(
        { ...user, fullName: displayName, phone: effectivePhone },
        adminSessionToken,
      );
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

  const openEditProfileModal = () => {
    const editableCpf = normalizeEditableCpfInput(effectiveCpf);
    const editablePhone =
      effectivePhone && !/^(PENDENTE|BAN)-/i.test(effectivePhone.trim())
        ? formatPhone(effectivePhone)
        : '';
    setEditNameInput(displayName);
    setEditCpfInput(editableCpf);
    setInitialEditCpfDigits(cleanCpf(editableCpf));
    setEditPhoneInput(editablePhone);
    setInitialEditPhoneDigits(stripDigits(editablePhone));
    setEditProfileOpen(true);
  };

  const handleSaveProfile = async (event: FormEvent) => {
    event.preventDefault();
    const cleanedName = editNameInput.trim().replace(/\s+/g, ' ');
    const phoneDigits = stripDigits(editPhoneInput);
    const phoneChanged = phoneDigits !== initialEditPhoneDigits;

    if (cleanedName.length < 3 || cleanedName.includes('@')) {
      toast.error('Informe seu nome completo válido (sem e-mail).');
      return;
    }

    if (phoneChanged && phoneDigits.length > 0 && !isValidPhone(phoneDigits)) {
      toast.error('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }

    const formattedPhone = phoneDigits ? formatPhone(phoneDigits) : '';

    // Fluxo exclusivo do Administrador (admin/owner) alinhado à RPC oficial public.admin_update_own_profile
    if (isStaff) {
      const adminResolution = resolveAdminOwnProfilePayload({
        fullName: cleanedName,
        inputCpf: editCpfInput,
        initialCpfDigits: initialEditCpfDigits,
        storedCpf: effectiveCpf,
        phoneDigits,
        phoneChanged,
        email: null,
      });

      if (!adminResolution.ok || !adminResolution.rpcParams) {
        toast.error(
          adminResolution.error ||
            'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores.',
        );
        return;
      }

      setSavingProfile(true);
      try {
        const supabase = await bootstrapSupabaseClient();
        let savedName = cleanedName;
        let savedCpf =
          adminResolution.displayCpf ||
          (adminResolution.cpfChanged ? '' : effectiveCpf);
        let savedPhone = phoneChanged ? formattedPhone : effectivePhone;

        if (!supabase) {
          throw new Error('Não foi possível conectar ao servidor. Tente novamente.');
        }
        if (supabase) {
          let rpcData: unknown = null;
          let rpcError: { code?: string; message?: string } | null = null;

          const primaryRes = await supabase.rpc(
            'admin_update_own_profile',
            adminResolution.rpcParams,
          );
          rpcData = primaryRes.data;
          rpcError = primaryRes.error;

          // Fallback seguro apenas caso o ambiente ainda não tenha a RPC admin_update_own_profile
          const isMissingAdminRpc =
            Boolean(rpcError) &&
            (rpcError?.code === 'PGRST202' ||
              rpcError?.code === '42883' ||
              String(rpcError?.message ?? '').includes(
                'Could not find the function',
              ));

          if (isMissingAdminRpc) {
            const fallbackRes = await supabase.rpc(
              'update_my_account_identity',
              {
                p_cpf: adminResolution.rpcParams.p_cpf,
                p_phone: phoneChanged && formattedPhone ? formattedPhone : null,
                p_full_name: cleanedName,
              },
            );
            rpcData = fallbackRes.data;
            rpcError = fallbackRes.error;
          }

          if (rpcError) {
            console.error('[admin_update_own_profile]', {
              code: rpcError.code,
              message: rpcError.message,
            });
            toast.error(
              rpcError.message ||
                'Não foi possível salvar os dados do administrador.',
            );
            return;
          }

          const payload =
            rpcData && typeof rpcData === 'object' && !Array.isArray(rpcData)
              ? (rpcData as {
                  success?: boolean;
                  ok?: boolean;
                  error?: string;
                  message?: string;
                  profile?: {
                    full_name?: string | null;
                    cpf?: string | null;
                    phone?: string | null;
                  } | null;
                  full_name?: string | null;
                  cpf?: string | null;
                  phone?: string | null;
                })
              : null;

          if (payload?.success === false || payload?.ok === false) {
            const realError =
              payload.error ||
              payload.message ||
              'Não foi possível atualizar os dados do administrador.';
            console.error('[admin_update_own_profile] rejected payload', {
              payload,
            });
            toast.error(realError);
            return;
          }

          const updatedProfile =
            payload?.profile && typeof payload.profile === 'object'
              ? payload.profile
              : payload;

          if (
            typeof updatedProfile?.full_name === 'string' &&
            updatedProfile.full_name.trim()
          ) {
            savedName = updatedProfile.full_name.trim();
          }
          if (updatedProfile && 'cpf' in updatedProfile) {
            if (updatedProfile.cpf === null) {
              savedCpf = '';
            } else if (typeof updatedProfile.cpf === 'string') {
              savedCpf = isMaskedCpfValue(updatedProfile.cpf)
                ? ''
                : normalizeEditableCpfInput(updatedProfile.cpf);
            }
          }
          if (updatedProfile && 'phone' in updatedProfile) {
            savedPhone =
              typeof updatedProfile.phone === 'string'
                ? updatedProfile.phone
                : '';
          }

          // Atualiza metadados do Supabase Auth em segundo plano sem travar o botão salvar
          void supabase.auth
            .updateUser({
              data: {
                full_name: savedName,
                cpf: savedCpf || null,
                phone: savedPhone || null,
              },
            })
            .catch(() => undefined);
        }

        setLocalFullName(savedName);
        setLocalCpf(savedCpf);
        setLocalPhone(savedPhone);
        invalidateSmartCache(
          [
            'profile',
            'admin_profile',
            'boot',
            'client:profile',
            'admin:crm',
            'admin:team',
          ],
          { backgroundRefresh: false },
        );
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('mq:user-profile-updated', {
              detail: {
                fullName: savedName,
                cpf: savedCpf,
                phone: savedPhone,
              },
            }),
          );
        }
        setEditProfileOpen(false);
        toast.success('Dados atualizados com sucesso.');
      } catch (err) {
        console.error('[admin_update_own_profile] unexpected error', err);
        toast.error(
          err instanceof Error
            ? err.message
            : 'Erro ao salvar as alterações dos dados cadastrais.',
        );
      } finally {
        setSavingProfile(false);
      }
      return;
    }

    // Fluxo do Cliente (preservado integralmente)
    const cpfResolution = resolveProfileCpfUpdate({
      inputCpf: editCpfInput,
      initialCpfDigits: initialEditCpfDigits,
      storedCpf: effectiveCpf,
      isStaff: false,
    });
    if (!cpfResolution.ok) {
      toast.error(
        cpfResolution.error ||
          'CPF inválido. Verifique os 11 dígitos e os dígitos verificadores.',
      );
      return;
    }

    setSavingProfile(true);
    try {
      const supabase = await bootstrapSupabaseClient();
      let savedName = cleanedName;
      let savedCpf =
        cpfResolution.displayCpf ||
        (cpfResolution.cpfChanged ? '' : effectiveCpf);
      let savedPhone = phoneChanged ? formattedPhone : effectivePhone;

      if (supabase) {
        const { data: rpcData, error: rpcError } = isStaff
          ? await supabase.rpc('admin_update_own_profile', {
              p_full_name: cleanedName,
              p_phone: phoneChanged && formattedPhone ? formattedPhone : null,
              p_cpf: cpfResolution.rpcCpf,
              p_email: null,
            })
          : await supabase.rpc('update_my_account_identity', {
              p_cpf: cpfResolution.rpcCpf,
              p_phone: phoneChanged && formattedPhone ? formattedPhone : null,
              p_full_name: cleanedName,
            });

        if (rpcError) {
          toast.error(
            rpcError.message ||
              'Não foi possível salvar os dados cadastrais. Verifique se o CPF ou telefone já está em uso.',
          );
          return;
        }

        const payload =
          rpcData && typeof rpcData === 'object' && !Array.isArray(rpcData)
            ? (rpcData as {
                ok?: boolean;
                success?: boolean;
                error?: string;
                full_name?: string | null;
                cpf?: string | null;
                phone?: string | null;
                profile?: { full_name?: string | null; cpf?: string | null; phone?: string | null };
              })
            : null;
        const profilePayload = payload?.profile ?? payload;

        if (payload?.ok === false || payload?.success === false) {
          toast.error(
            payload.error ||
              'Não foi possível atualizar seus dados cadastrais.',
          );
          return;
        }

        if (typeof profilePayload?.full_name === 'string' && profilePayload.full_name.trim()) {
          savedName = profilePayload.full_name.trim();
        }
        if (profilePayload && 'cpf' in profilePayload) {
          if (profilePayload.cpf === null) {
            savedCpf = '';
          } else if (typeof profilePayload.cpf === 'string') {
            savedCpf = isMaskedCpfValue(profilePayload.cpf)
              ? ''
              : normalizeEditableCpfInput(profilePayload.cpf);
          }
        }
        if (profilePayload && 'phone' in profilePayload) {
          savedPhone = typeof profilePayload.phone === 'string' ? profilePayload.phone : '';
        }

        // Atualiza metadados do Supabase Auth em segundo plano sem travar o botão salvar
        void supabase.auth
          .updateUser({
            data: {
              full_name: savedName,
              cpf: savedCpf || null,
              phone: savedPhone || null,
            },
          })
          .catch(() => undefined);
      }

      setLocalFullName(savedName);
      setLocalCpf(savedCpf);
      setLocalPhone(savedPhone);
      invalidateSmartCache(['client:profile', 'admin:crm', 'admin:team'], {
        backgroundRefresh: false,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mq:user-profile-updated', {
            detail: {
              fullName: savedName,
              cpf: savedCpf,
              phone: savedPhone,
            },
          }),
        );
      }
      setEditProfileOpen(false);
      toast.success('Dados cadastrais atualizados com sucesso.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Erro ao salvar as alterações dos dados cadastrais.',
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const openChangePasswordModal = () => {
    setNewPasswordInput('');
    setConfirmPasswordInput('');
    setShowNewPassword(false);
    setChangePasswordOpen(true);
  };

  const handleSavePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (newPasswordInput.length < 8) {
      toast.error('A nova senha precisa ter pelo menos 8 caracteres.');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      toast.error('As senhas digitadas não coincidem.');
      return;
    }

    setSavingPassword(true);
    try {
      const supabase = await bootstrapSupabaseClient();
      if (supabase) {
        const { error } = await supabase.auth.updateUser({
          password: newPasswordInput,
        });
        if (error) {
          toast.error(
            error.message || 'Não foi possível atualizar sua senha agora.',
          );
          return;
        }
      }

      setChangePasswordOpen(false);
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      toast.success('Senha atualizada com sucesso.');
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : 'Falha ao atualizar a senha. Tente novamente.',
      );
    } finally {
      setSavingPassword(false);
    }
  };

  // LGPD: arquiva o dossiê anonimizado e apaga os dados pessoais do perfil + Supabase Auth.
  const handleDeleteAccount = async () => {
    setDeletingAccount(true);
    setDeleteAccountError(null);
    try {
      let succeeded = false;
      try {
        const rpcRes = await anonymizeMyAccountRpc();
        succeeded = Boolean(rpcRes.ok);
      } catch {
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
        succeeded = true;
      }
      if (!succeeded) {
        setDeleteAccountError('Não foi possível concluir a anonimização agora.');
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

  const triggerTextDownload = (
    content: string,
    filename: string,
    mimeType: string,
  ) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleDownloadClientDataJson = async () => {
    setDownloadingLgpdJson(true);
    setPrivacyError(null);
    try {
      const rpcData = await exportClientUserDataRpc();
      const payload =
        rpcData ??
        privacyData ?? {
          exported_at: new Date().toISOString(),
          profile: {
            id: user.id,
            full_name: displayName,
            email: user.email,
            cpf: effectiveCpf,
            phone: effectivePhone,
          },
        };
      const stamp = new Date().toISOString().slice(0, 10);
      triggerTextDownload(
        JSON.stringify(payload, null, 2),
        `meus-dados-lgpd-${stamp}.json`,
        'application/json;charset=utf-8;',
      );
      toast.success('Cópia dos seus dados baixada em JSON (LGPD).');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível exportar seus dados em JSON.';
      setPrivacyError(msg);
      toast.error(msg);
    } finally {
      setDownloadingLgpdJson(false);
    }
  };

  const handleDownloadClientDataCsv = async () => {
    setDownloadingLgpdCsv(true);
    setPrivacyError(null);
    try {
      const rpcData = await exportClientUserDataRpc();
      const source =
        rpcData ??
        ({
          profile: {
            full_name: displayName,
            email: user.email,
            phone: effectivePhone,
          },
          appointments: privacyData?.appointments ?? [],
          payments: privacyData?.receipts ?? [],
          reviews: privacyData?.reviews ?? [],
          consents: privacyData?.consents ?? [],
        } as Record<string, unknown>);
      const csv = buildClientUserDataCsv(source);
      const stamp = new Date().toISOString().slice(0, 10);
      triggerTextDownload(
        `\uFEFF${csv}`,
        `meus-dados-lgpd-${stamp}.csv`,
        'text/csv;charset=utf-8;',
      );
      toast.success('Cópia dos seus dados baixada em CSV (LGPD).');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível exportar seus dados em CSV.';
      setPrivacyError(msg);
      toast.error(msg);
    } finally {
      setDownloadingLgpdCsv(false);
    }
  };

  const handleDownloadOwnerBackupJson = async () => {
    setDownloadingBackupJson(true);
    setPrivacyError(null);
    try {
      const payload = await exportOwnerOperationalBackupRpc();
      if (!payload) {
        throw new Error('Não foi possível montar o backup operacional JSON.');
      }
      const stamp = new Date().toISOString().slice(0, 10);
      triggerTextDownload(
        JSON.stringify(payload, null, 2),
        `backup-operacional-mq-${stamp}.json`,
        'application/json;charset=utf-8;',
      );
      toast.success('Backup operacional completo baixado em JSON.');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o backup operacional em JSON.';
      setPrivacyError(msg);
      toast.error(msg);
    } finally {
      setDownloadingBackupJson(false);
    }
  };

  const openDeleteModal = () => {
    setDeleteAccountError(null);
    setDeleteStep(1);
    setDeleteConfirmedCheck(false);
    setDeleteConfirmText('');
    setDeleteReason('');
    setDeleteAccountOpen(true);
  };

  return (
    <div
      data-testid="account-profile-view"
      className="flex min-h-0 w-full max-w-full flex-1 flex-col overflow-hidden bg-mq-black text-mq-white"
    >
      <div
        className={`flex min-h-0 w-full max-w-full flex-1 flex-col items-center overflow-hidden ${
          embeddedSection
            ? ''
            : isDesktop
              ? 'px-6 py-5'
              : 'px-3 py-3'
        }`}
      >
        <div
          className={`flex min-h-0 w-full max-w-full flex-1 overflow-x-hidden ${
            embeddedSection
              ? 'flex-col'
              : isDesktop
                ? 'max-w-5xl flex-row gap-5'
                : 'max-w-2xl flex-col gap-3'
          }`}
        >
          {/* Navegação de abas (ocultada quando embutido na Central de Configurações) */}
          {!embeddedSection && (
          <div
            role="tablist"
            aria-label="Seções da conta"
            className={
              isDesktop
                ? 'flex w-64 shrink-0 flex-col gap-1.5 self-start rounded-xl border border-mq-border bg-mq-charcoal p-2.5'
                : `grid w-full max-w-full shrink-0 gap-1.5 rounded-xl border border-mq-border bg-mq-charcoal p-1.5 ${
                    showPrivacyTab ? 'grid-cols-3' : 'grid-cols-2'
                  }`
            }
          >
            {isDesktop && (
              <div className="mb-1 border-b border-mq-border px-2.5 pb-2.5">
                <p className="text-[11px] font-semibold text-mq-gold">
                  {isStaff ? 'Painel Administrativo' : 'Área da Cliente'}
                </p>
                <p className="mt-0.5 break-words font-display text-sm font-semibold leading-snug text-mq-white">
                  {displayName}
                </p>
              </div>
            )}

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              data-testid="account-tab-profile"
              onClick={() => setActiveTab('profile')}
              className={`flex min-h-[40px] min-w-0 items-center gap-1.5 rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                isDesktop
                  ? 'justify-start px-3 text-left'
                  : 'justify-center px-2'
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
              <span className="truncate">
                {isDesktop ? 'Dados da Conta' : 'Conta'}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notifications'}
              data-testid="account-tab-notifications"
              onClick={() => setActiveTab('notifications')}
              className={`flex min-h-[40px] min-w-0 items-center gap-1.5 rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                isDesktop
                  ? 'justify-start px-3 text-left'
                  : 'justify-center px-2'
              } ${
                activeTab === 'notifications'
                  ? 'bg-mq-gold text-mq-black'
                  : 'text-mq-muted hover:text-mq-white'
              }`}
            >
              <BellRing size={14} className="shrink-0" aria-hidden="true" />
              <span className="truncate">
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
                className={`flex min-h-[40px] min-w-0 items-center gap-1.5 rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                  isDesktop
                    ? 'justify-start px-3 text-left'
                    : 'justify-center px-2'
                } ${
                  activeTab === 'privacy'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                {isOwner ? (
                  <DatabaseBackup
                    size={14}
                    className="shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <Lock size={14} className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">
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
          )}

          {/* Área de rolagem isolada dentro de 100dvh */}
          <div className="mq-scroll-isolated min-h-0 min-w-0 w-full max-w-full flex-1 overflow-y-auto overflow-x-hidden pb-4">
            {activeTab === 'notifications' ? (
              <DeviceNotificationsCard
                userId={user.id}
                isStaff={isStaff}
                adminSessionToken={adminSessionToken}
              />
            ) : activeTab === 'privacy' && showPrivacyTab ? (
              <div
                data-testid="account-privacy-panel"
                className="w-full max-w-full space-y-3 overflow-x-hidden"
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
                    <span className="break-words">{privacyNotice}</span>
                  </div>
                )}

                {isOwner ? (
                  /* PAINEL EXCLUSIVO DA PROPRIETÁRIA: SALVAGUARDA E BACKUP SEGURO */
                  <section
                    aria-label="Backup seguro do estúdio"
                    data-testid="owner-backup-card"
                    className="w-full max-w-full overflow-x-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal p-4 sm:p-5"
                  >
                    <div className="flex items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-mq-gold/50 bg-mq-gold/15 text-mq-gold">
                        <DatabaseBackup size={18} aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold tracking-wider text-mq-gold uppercase">
                          Salvaguarda Exclusiva da Proprietária
                        </p>
                        <h2 className="mt-0.5 break-words font-display text-base font-semibold leading-tight text-mq-white sm:text-lg">
                          Salvaguarda Operacional em PDF
                        </h2>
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
                        {backupBusy ? (
                          <Loader2
                            size={15}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText size={15} aria-hidden="true" />
                        )}
                        <span>
                          {backupBusy
                            ? 'Gerando PDF...'
                            : 'Baixar Salvaguarda (PDF)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        data-testid="owner-download-backup-json-btn"
                        disabled={downloadingBackupJson}
                        onClick={() => {
                          void handleDownloadOwnerBackupJson();
                        }}
                        className="inline-flex min-h-[42px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 sm:w-auto sm:whitespace-nowrap"
                      >
                        {downloadingBackupJson ? (
                          <Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Download size={14} aria-hidden="true" />
                        )}
                        <span>
                          {downloadingBackupJson
                            ? 'Exportando JSON...'
                            : 'Baixar Backup JSON'}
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
                    <section
                      aria-label="Consentimentos LGPD aceitos"
                      data-testid="client-lgpd-consents"
                      className="w-full max-w-full overflow-x-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <h2 className="text-xs font-semibold tracking-wide text-mq-gold uppercase">
                            Consentimentos Aceitos (LGPD e Privacidade)
                          </h2>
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
                                  {c.termsTitle} (
                                  {formatVersionTag(c.termsVersion)})
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-mq-muted tabular-nums">
                                  Aceito em{' '}
                                  {formatConsentTimestamp(c.consentedAt)}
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

                    <section
                      aria-label="Download dos meus dados"
                      data-testid="client-lgpd-download-card"
                      className="w-full max-w-full overflow-x-hidden rounded-xl border border-mq-gold/45 bg-mq-charcoal p-4"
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
                          disabled={downloadingLgpdPdf}
                          onClick={() => {
                            void handleDownloadClientDataPdf();
                          }}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:w-auto sm:whitespace-nowrap"
                        >
                          {downloadingLgpdPdf ? (
                            <Loader2
                              size={15}
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <FileText size={15} aria-hidden="true" />
                          )}
                          <span>
                            {downloadingLgpdPdf
                              ? 'Gerando PDF...'
                              : 'Baixar em PDF'}
                          </span>
                        </button>

                        <button
                          type="button"
                          data-testid="privacy-download-json-btn"
                          disabled={downloadingLgpdJson}
                          onClick={() => {
                            void handleDownloadClientDataJson();
                          }}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-mq-gold/55 bg-mq-black px-4 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold hover:text-mq-black disabled:opacity-50 sm:w-auto sm:whitespace-nowrap"
                        >
                          {downloadingLgpdJson ? (
                            <Loader2
                              size={15}
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Download size={15} aria-hidden="true" />
                          )}
                          <span>
                            {downloadingLgpdJson
                              ? 'Exportando JSON...'
                              : 'Baixar JSON'}
                          </span>
                        </button>

                        <button
                          type="button"
                          data-testid="privacy-download-csv-btn"
                          disabled={downloadingLgpdCsv}
                          onClick={() => {
                            void handleDownloadClientDataCsv();
                          }}
                          className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50 sm:w-auto sm:whitespace-nowrap"
                        >
                          {downloadingLgpdCsv ? (
                            <Loader2
                              size={15}
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Download size={15} aria-hidden="true" />
                          )}
                          <span>
                            {downloadingLgpdCsv
                              ? 'Exportando CSV...'
                              : 'Baixar CSV'}
                          </span>
                        </button>
                      </div>
                    </section>

                    <section
                      aria-label="Solicitar anonimização ou exclusão"
                      className="w-full max-w-full overflow-x-hidden rounded-xl border border-red-400/40 bg-red-950/20 p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <h2 className="text-xs font-semibold text-red-200">
                            Solicitar Anonimização e Exclusão de Conta
                          </h2>
                          <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                            Remove seus dados pessoais identificáveis e todo o
                            histórico de mensagens com a administração de forma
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
                          <Trash2
                            size={14}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                          <span>Excluir Minha Conta (LGPD)</span>
                        </button>
                      </div>
                    </section>
                  </>
                )}
              </div>
            ) : (
              /* ABA PRINCIPAL: DADOS DA CONTA (ADMIN E CLIENTE — MOBILE & DESKTOP) */
              <div
                data-testid="account-main-card"
                className="w-full max-w-full overflow-x-hidden rounded-xl border border-mq-border bg-mq-charcoal p-4 sm:p-6"
              >
                {/* Cabeçalho do Card: Nome completo real (NUNCA e-mail cortado) + Sair shrink-0 */}
                <div className="flex items-start justify-between gap-3 border-b border-mq-border pb-3.5">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    {isStaff ? (
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-mq-gold/60 bg-mq-gold/10 text-mq-gold">
                        <ShieldCheck size={20} aria-hidden="true" />
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        data-testid="client-account-avatar"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-mq-gold/55 bg-mq-gold/15 font-display text-sm font-bold tracking-wide text-mq-gold"
                      >
                        {displayInitials}
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <p
                        data-testid="account-role-label"
                        className="text-[11px] font-semibold leading-snug text-mq-gold sm:text-xs"
                      >
                        {isStaff
                          ? `Conta Administrativa · ${roleLabel}`
                          : 'Minha Conta · Cliente'}
                      </p>

                      <h1
                        data-testid="account-display-name"
                        className="mt-0.5 break-words font-display text-base font-semibold leading-tight text-mq-white sm:text-xl"
                      >
                        {displayName}
                      </h1>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid="account-signout-btn"
                    onClick={onSignOut}
                    className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold whitespace-nowrap sm:px-3.5"
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Sair</span>
                  </button>
                </div>

                {/* Lista de Informações: campos longos empilhados no mobile, curtos em linha; 2 colunas no desktop */}
                <dl className="mt-2 divide-y divide-mq-border text-xs sm:mt-3 sm:text-sm">
                  {isStaff ? (
                    <div className="flex items-center justify-between gap-2 py-2.5 sm:gap-4">
                      <dt className="shrink-0 text-mq-muted">Tipo de acesso</dt>
                      <dd
                        data-testid="account-role-value"
                        className="min-w-0 text-right font-mono text-xs font-semibold text-mq-gold"
                      >
                        {isOwner
                          ? 'Proprietária (Controle Total)'
                          : 'Administradora (Gestão)'}
                      </dd>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <dt className="shrink-0 text-mq-muted">Nome completo</dt>
                      <dd className="min-w-0 break-words text-xs font-medium text-mq-white sm:text-right sm:text-sm">
                        {displayName}
                      </dd>
                    </div>
                  )}

                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <dt className="shrink-0 text-mq-muted">E-mail</dt>
                    <dd
                      data-testid="account-email-value"
                      className="min-w-0 break-all font-mono text-xs text-mq-white sm:text-right"
                    >
                      {user.email}
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-2 py-2.5 sm:gap-4">
                    <dt className="shrink-0 text-mq-muted">CPF</dt>
                    <dd className="flex min-w-0 items-center justify-end gap-2 text-right font-mono text-xs text-mq-white tabular-nums">
                      <span data-testid="account-cpf-value" className="truncate">
                        {effectiveCpf
                          ? maskCpfDisplay(effectiveCpf)
                          : 'Não informado'}
                      </span>
                      <button
                        type="button"
                        data-testid="account-edit-cpf-inline-btn"
                        aria-label="Editar CPF"
                        onClick={openEditProfileModal}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-mq-gold/40 bg-mq-black text-mq-gold transition-colors hover:bg-mq-gold/15"
                      >
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-2 py-2.5 sm:gap-4">
                    <dt className="shrink-0 text-mq-muted">Telefone</dt>
                    <dd className="flex min-w-0 items-center justify-end gap-2 text-right font-mono text-xs text-mq-white tabular-nums">
                      <span data-testid="account-phone-value" className="truncate">
                        {effectivePhone
                          ? maskPhoneDisplay(effectivePhone)
                          : 'Não informado'}
                      </span>
                      <button
                        type="button"
                        data-testid="account-edit-phone-inline-btn"
                        aria-label="Editar telefone"
                        onClick={openEditProfileModal}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-mq-gold/40 bg-mq-black text-mq-gold transition-colors hover:bg-mq-gold/15"
                      >
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                    </dd>
                  </div>

                  {isStaff && (
                    <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <dt className="shrink-0 text-mq-muted">
                        Permissões ativas
                      </dt>
                      <dd className="min-w-0 break-words text-xs leading-relaxed text-mq-white/90 sm:text-right">
                        Agenda, Relatórios, Estoque, Serviços, Horários
                        {isOwner ? ', Convites e Backup' : ''}
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Ações do Rodapé — Admin vs Cliente (100% sem corte em 360px e limpo no Desktop) */}
                {isStaff ? (
                  <div
                    data-testid="account-actions-bar"
                    className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
                  >
                    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2.5">
                      <button
                        type="button"
                        data-testid="account-edit-profile-btn"
                        onClick={openEditProfileModal}
                        className={`inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/60 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 sm:w-auto sm:px-3.5 sm:whitespace-nowrap ${
                          isOwner && onOpenTeamInvites ? '' : 'col-span-2 sm:col-span-1'
                        }`}
                      >
                        <Pencil size={14} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">Editar Dados</span>
                      </button>

                      {isOwner && onOpenTeamInvites && (
                        <button
                          type="button"
                          data-testid="admin-manage-team-btn"
                          onClick={onOpenTeamInvites}
                          className="inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-3 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:w-auto sm:px-4 sm:whitespace-nowrap"
                        >
                          <Users size={14} className="shrink-0" aria-hidden="true" />
                          <span className="truncate">Equipe</span>
                        </button>
                      )}
                    </div>

                    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2.5">
                      {isOwner && (
                        <button
                          type="button"
                          data-testid="admin-open-backup-btn"
                          onClick={() => {
                            if (onOpenBackup) {
                              onOpenBackup();
                            } else {
                              setActiveTab('privacy');
                            }
                          }}
                          className="inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 px-2.5 text-xs font-semibold text-mq-gold transition-colors duration-150 hover:bg-mq-gold/10 sm:w-auto sm:px-3.5 sm:whitespace-nowrap"
                        >
                          <DatabaseBackup
                            size={14}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">Backup Seguro</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="account-open-lgpd-btn"
                        onClick={() => openLegalDoc('lgpd')}
                        className={`inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:w-auto sm:px-3.5 sm:whitespace-nowrap ${
                          isOwner ? '' : 'col-span-2 sm:col-span-1'
                        }`}
                      >
                        <ShieldCheck
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">Termos LGPD</span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-open-privacy-policy-btn"
                        onClick={() => openLegalDoc('privacy')}
                        className="col-span-2 inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors duration-150 hover:border-mq-gold/60 hover:text-mq-gold sm:col-span-1 sm:w-auto sm:px-3.5 sm:whitespace-nowrap"
                      >
                        <FileText
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Política de Privacidade</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="account-actions-bar"
                    className="mt-4 space-y-3"
                  >
                    {onOpenReservations && (
                      <button
                        type="button"
                        data-testid="client-open-reservations-btn"
                        onClick={onOpenReservations}
                        className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 sm:w-auto sm:whitespace-nowrap"
                      >
                        <CalendarCheck
                          size={15}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Minhas Reservas</span>
                      </button>
                    )}

                    {/* Grade responsiva de ações da cliente: zero corte lateral em 360px e 3 colunas no desktop */}
                    <div className="grid w-full grid-cols-2 gap-2 lg:grid-cols-3">
                      <button
                        type="button"
                        data-testid="account-edit-profile-btn"
                        onClick={openEditProfileModal}
                        className="inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/50 bg-mq-black px-2.5 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10"
                      >
                        <Pencil
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Editar Dados</span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-change-password-btn"
                        onClick={openChangePasswordModal}
                        className="inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold"
                      >
                        <KeyRound
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Alterar Senha</span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-open-notifications-btn"
                        onClick={() => setActiveTab('notifications')}
                        className="col-span-2 inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:col-span-1"
                      >
                        <BellRing
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Notificações deste Dispositivo</span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-download-lgpd-btn"
                        disabled={downloadingLgpdPdf}
                        onClick={() => {
                          void handleDownloadClientDataPdf();
                        }}
                        className="col-span-2 inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-black px-3 text-xs font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 disabled:opacity-50 sm:col-span-1"
                      >
                        {downloadingLgpdPdf ? (
                          <Loader2
                            size={14}
                            className="shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Download
                            size={14}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {downloadingLgpdPdf
                            ? 'Gerando PDF...'
                            : 'Baixar Meus Dados (LGPD)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-open-lgpd-btn"
                        onClick={() => openLegalDoc('lgpd')}
                        className="col-span-2 inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:col-span-1"
                      >
                        <ShieldCheck
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Termos LGPD</span>
                      </button>

                      <button
                        type="button"
                        data-testid="account-open-privacy-policy-btn"
                        onClick={() => openLegalDoc('privacy')}
                        className="col-span-2 inline-flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-3 text-xs font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold sm:col-span-1"
                      >
                        <FileText
                          size={14}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span>Política de Privacidade</span>
                      </button>
                    </div>

                    {/* Bloco discreto full-width de Exclusão de Conta (LGPD) */}
                    <div className="rounded-lg border border-red-400/35 bg-red-950/20 p-3.5">
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-red-200">
                            Exclusão de Conta e Dados Pessoais (LGPD)
                          </p>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-mq-muted">
                            Apague definitivamente seus dados pessoais e todo o
                            histórico de mensagens com a administração,
                            mantendo apenas registros anônimos exigidos por lei.
                          </p>
                        </div>
                        <button
                          type="button"
                          data-testid="open-delete-account-btn"
                          onClick={openDeleteModal}
                          className="inline-flex min-h-[42px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-red-400/50 bg-mq-black px-3.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-950/60 sm:w-auto sm:whitespace-nowrap"
                        >
                          <Trash2
                            size={14}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                          <span>Excluir Minha Conta (LGPD)</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modal Compacto: Editar Dados Cadastrais (Administrador e Cliente) */}
      {editProfileOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3"
          onClick={() => {
            if (!savingProfile) setEditProfileOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-profile-modal-title"
            data-testid="edit-profile-modal"
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-mq-gold/45 bg-mq-charcoal text-mq-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                  Dados Cadastrais
                </p>
                <h2
                  id="edit-profile-modal-title"
                  className="mt-0.5 font-display text-base font-semibold text-mq-white"
                >
                  Editar Dados da Conta
                </h2>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                disabled={savingProfile}
                onClick={() => setEditProfileOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(event) => {
                void handleSaveProfile(event);
              }}
              className="space-y-3.5 p-4"
            >
              <div>
                <label
                  htmlFor="edit-profile-name"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Nome completo
                </label>
                <input
                  id="edit-profile-name"
                  data-testid="edit-profile-name-input"
                  type="text"
                  required
                  maxLength={120}
                  value={editNameInput}
                  onChange={(e) => setEditNameInput(e.target.value)}
                  placeholder="Seu nome completo"
                  className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="edit-profile-cpf"
                    className="block text-[11px] font-medium text-mq-muted"
                  >
                    CPF
                  </label>
                  <input
                    id="edit-profile-cpf"
                    data-testid="edit-profile-cpf-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={24}
                    value={editCpfInput}
                    onChange={(e) =>
                      setEditCpfInput(formatCpf(e.target.value))
                    }
                    placeholder="000.000.000-00"
                    className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                  {isStaff && isMaskedCpfValue(effectiveCpf) && (
                    <p className="mt-1 text-[11px] text-mq-muted">
                      Nenhum CPF completo disponível neste perfil. Deixe em branco para manter o cadastro atual ou informe um CPF válido para atualizá-lo.
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="edit-profile-phone"
                    className="block text-[11px] font-medium text-mq-muted"
                  >
                    Telefone / WhatsApp
                  </label>
                  <input
                    id="edit-profile-phone"
                    data-testid="edit-profile-phone-input"
                    type="tel"
                    inputMode="tel"
                    maxLength={16}
                    value={editPhoneInput}
                    onChange={(e) =>
                      setEditPhoneInput(formatPhone(e.target.value))
                    }
                    placeholder="(00) 00000-0000"
                    className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white tabular-nums placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  disabled={savingProfile}
                  onClick={() => setEditProfileOpen(false)}
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white disabled:opacity-50 sm:w-auto"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  data-testid="edit-profile-submit-btn"
                  disabled={savingProfile}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:w-auto"
                >
                  {savingProfile && (
                    <Loader2
                      size={14}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {savingProfile ? 'Salvando...' : 'Salvar alterações'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Compacto: Alterar Senha (Cliente) */}
      {changePasswordOpen && !isStaff && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3"
          onClick={() => {
            if (!savingPassword) setChangePasswordOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-password-modal-title"
            data-testid="change-password-modal"
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-mq-gold/45 bg-mq-charcoal text-mq-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3.5">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-mq-gold">
                  Segurança da Conta
                </p>
                <h2
                  id="change-password-modal-title"
                  className="mt-0.5 font-display text-base font-semibold text-mq-white"
                >
                  Alterar Senha
                </h2>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                disabled={savingPassword}
                onClick={() => setChangePasswordOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border bg-mq-charcoal text-mq-muted hover:text-mq-white"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(event) => {
                void handleSavePassword(event);
              }}
              className="space-y-3.5 p-4"
            >
              <div>
                <label
                  htmlFor="account-new-password"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Nova senha (mínimo 8 caracteres)
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="account-new-password"
                    data-testid="change-password-new-input"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPasswordInput}
                    onChange={(e) => setNewPasswordInput(e.target.value)}
                    placeholder="Digite sua nova senha"
                    className="h-10 w-full rounded-lg border border-mq-border bg-mq-black pr-10 pl-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={
                      showNewPassword ? 'Ocultar senha' : 'Mostrar senha'
                    }
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 text-mq-muted hover:text-mq-white"
                  >
                    {showNewPassword ? (
                      <EyeOff size={15} aria-hidden="true" />
                    ) : (
                      <Eye size={15} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="account-confirm-password"
                  className="block text-[11px] font-medium text-mq-muted"
                >
                  Confirmar nova senha
                </label>
                <input
                  id="account-confirm-password"
                  data-testid="change-password-confirm-input"
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  placeholder="Repita a nova senha"
                  className="mt-1.5 h-10 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none"
                />
              </div>

              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  disabled={savingPassword}
                  onClick={() => setChangePasswordOpen(false)}
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-lg border border-mq-border bg-mq-black px-4 text-xs font-semibold text-mq-white disabled:opacity-50 sm:w-auto"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  data-testid="change-password-submit-btn"
                  disabled={savingPassword}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50 sm:w-auto"
                >
                  {savingPassword && (
                    <Loader2
                      size={14}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {savingPassword ? 'Atualizando...' : 'Atualizar senha'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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

                  <div>
                    <label
                      htmlFor="lgpd-delete-confirm-word"
                      className="block text-[11px] font-medium text-mq-muted"
                    >
                      Digite <strong className="font-mono text-red-300">ANONIMIZAR</strong> para confirmar
                    </label>
                    <input
                      id="lgpd-delete-confirm-word"
                      data-testid="lgpd-delete-confirm-word"
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder="ANONIMIZAR"
                      className="mt-1.5 h-10 w-full rounded-lg border border-red-400/40 bg-mq-black px-3 font-mono text-xs text-mq-white uppercase placeholder:text-mq-muted/60 focus:border-red-400 focus:outline-none"
                    />
                  </div>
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
                  disabled={
                    deletingAccount ||
                    !deleteConfirmedCheck ||
                    deleteConfirmText.trim().toUpperCase() !== 'ANONIMIZAR'
                  }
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
