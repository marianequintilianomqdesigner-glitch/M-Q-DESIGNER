import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Archive,
  Ban,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  Crown,
  Loader2,
  Mail,
  Pencil,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { UserRole } from '../../types/database';
import {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  ADMIN_PERMISSION_MODULES,
  ALL_ADMIN_PERMISSIONS,
  NO_ADMIN_PERMISSIONS,
  canManageAdminTeam,
  countEnabledAdminPermissions,
  getEnabledPermissionModules,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissionKey,
  type AdminPermissions,
} from '../../utils/adminPermissions';
import {
  BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE,
  checkAdminInviteEmail,
  createAndSendAdminInvite,
  fetchAdminTeamAndInvites,
  resendAdminInvite,
  revokeAdminInvite,
  toggleAdminTeamMemberStatus,
  updateAdminOrInvitePermissions,
  type AdminInviteItem,
  type InviteEmailCheckResult,
  type TeamAdminMember,
} from '../../services/adminTeamService';
import {
  formatPhone,
  isValidEmail,
  isValidPhone,
  stripDigits,
} from '../../utils/validators';
import { normalizeDisplayRoleLabel } from '../../utils/genderLabels';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';
import { toast } from '../../utils/toastBus';

const ADMIN_TEAM_CACHE_KEY = 'admin:team:invites';

/** Contrato de rotas da API de Equipe e Convites (Vercel Hobby, sem funções extras). */
const ADMIN_INVITE_ENDPOINTS = {
  list: '/api/admin/admin_team_list',
  create: '/api/admin/admin_invite_create_and_send',
  resend: '/api/admin/admin_invite_resend',
  revoke: '/api/admin/admin_invite_revoke',
  updatePermissions: '/api/admin/admin_team_update_permissions',
  toggleStatus: '/api/admin/admin_team_toggle_status',
} as const;
void ADMIN_INVITE_ENDPOINTS;

export interface AdminUserInfo {
  readonly id: string;
  readonly role: Extract<UserRole, 'owner' | 'admin'>;
  readonly fullName: string;
  readonly email: string;
  readonly accessLevel?: AdminAccessLevel | null;
  readonly permissions?: AdminPermissions | null;
}

interface TeamCachePayload {
  readonly team: TeamAdminMember[];
  readonly invites: AdminInviteItem[];
  readonly [key: string]: unknown;
}

interface PermissionEditorState {
  readonly kind: 'invite' | 'admin';
  readonly id: string;
  readonly label: string;
  readonly level: 'full' | 'custom';
  readonly permissions: AdminPermissions;
}

interface ConfirmActionState {
  readonly kind: 'revoke_invite' | 'deactivate_member';
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly invite?: AdminInviteItem;
  readonly member?: TeamAdminMember;
}

interface AdminInvitesManagerProps {
  readonly admin: AdminUserInfo;
  readonly sessionToken: string | null;
  readonly onOpenArchivedInvites?: () => void;
}

const EXPIRATION_OPTIONS = [
  { hours: 24, label: '24 horas' },
  { hours: 48, label: '48 horas (padrão)' },
  { hours: 72, label: '72 horas' },
] as const;

function resolveInviteStatusBadge(invite: AdminInviteItem): {
  readonly label: string;
  readonly className: string;
} {
  if (invite.status === 'pending') {
    return {
      label: 'Pendente',
      className: 'border-mq-gold/60 bg-mq-gold/10 text-mq-gold',
    };
  }
  if (invite.status === 'accepted') {
    return {
      label: 'Aceito',
      className: 'border-emerald-400/50 bg-emerald-950/35 text-emerald-300',
    };
  }
  if (invite.status === 'expired' || invite.autoCancelled === true) {
    return {
      label: 'Cancelado automaticamente (prazo expirado)',
      className: 'border-amber-400/55 bg-amber-950/40 text-amber-200',
    };
  }
  if (invite.status === 'revoked' || invite.status === 'cancelled') {
    return {
      label: 'Cancelado manualmente',
      className: 'border-red-400/50 bg-red-950/35 text-red-200',
    };
  }
  return {
    label: invite.status,
    className: 'border-mq-border bg-mq-black text-mq-muted',
  };
}

/** Rotulo profissional do banco (ASCII) convertido para exibicao acentuada com genero dinamico. */
function displayRoleLabel(
  roleLabel: string | null | undefined,
  role: string | null | undefined,
  subject: {
    readonly fullName?: string | null;
    readonly name?: string | null;
    readonly gender?: string | null;
    readonly resolvedGender?: string | null;
  },
): string {
  return normalizeDisplayRoleLabel(roleLabel, role, subject);
}

function formatDateTimePt(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatAccessLevelBadge(
  role: string | null,
  level: string | null,
  permissions: AdminPermissions,
): string {
  if (role === 'owner' || level === 'owner') {
    return 'Acesso total blindado';
  }
  if (level === 'full' || !level) {
    return 'Acesso total';
  }
  const count = countEnabledAdminPermissions(permissions);
  return `Personalizado · ${count} ${count === 1 ? 'módulo' : 'módulos'}`;
}

function defaultCustomPermissionDraft(): AdminPermissions {
  return normalizeAdminPermissions('custom', {
    dashboard: true,
    appointments: true,
    clients: true,
  });
}

export function AdminInvitesManager({
  admin,
  sessionToken,
  onOpenArchivedInvites,
}: AdminInvitesManagerProps) {
  const canManage = canManageAdminTeam({
    role: admin.role,
    adminAccessLevel: admin.accessLevel ?? null,
    adminPermissions: admin.permissions ?? null,
  });
  const isOwner = admin.role === 'owner';
  const [mobilePane, setMobilePane] = useState<'create' | 'list'>('create');
  const [listTab, setListTab] = useState<'invites' | 'team'>('invites');

  const [fullName, setFullName] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [accessLevel, setAccessLevel] = useState<'custom' | 'full'>(
    isOwner ? 'full' : 'custom',
  );
  const [permissionDraft, setPermissionDraft] = useState<AdminPermissions>(
    defaultCustomPermissionDraft,
  );
  const [expiresInHours, setExpiresInHours] = useState<number>(48);

  const initialCache = getSmartCacheEntry<TeamCachePayload>(ADMIN_TEAM_CACHE_KEY);
  const [team, setTeam] = useState<TeamAdminMember[]>(
    () => initialCache?.data.team ?? [],
  );
  const [invitations, setInvitations] = useState<AdminInviteItem[]>(
    () => initialCache?.data.invites ?? [],
  );
  const [loadingList, setLoadingList] = useState<boolean>(
    () => !initialCache && canManage,
  );
  const [emailCheck, setEmailCheck] =
    useState<InviteEmailCheckResult | null>(null);
  const [emailChecking, setEmailChecking] = useState<boolean>(false);
  const emailCheckSeqRef = useRef<number>(0);
  const lastToastedBlockedEmailRef = useRef<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'info';
    readonly message: string;
  } | null>(null);
  const [lastLink, setLastLink] = useState<{
    readonly inviteId: string;
    readonly code: string;
    readonly link: string;
    readonly emailSent: boolean;
  } | null>(null);
  const [sessionInviteLinks, setSessionInviteLinks] = useState<
    Record<string, string>
  >({});
  const [editor, setEditor] = useState<PermissionEditorState | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState | null>(
    null,
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const runEmailPreCheck = useCallback(
    async (rawEmail: string): Promise<InviteEmailCheckResult | null> => {
      const trimmed = rawEmail.trim().toLowerCase();
      if (!trimmed || !isValidEmail(trimmed)) {
        emailCheckSeqRef.current += 1;
        setEmailCheck(null);
        setEmailChecking(false);
        return null;
      }
      setEmailChecking(true);
      const seq = ++emailCheckSeqRef.current;
      try {
        const result = await checkAdminInviteEmail(trimmed, sessionToken);
        if (emailCheckSeqRef.current === seq) {
          setEmailCheck(result);
          if (
            result.isClientEmail &&
            lastToastedBlockedEmailRef.current !== trimmed
          ) {
            lastToastedBlockedEmailRef.current = trimmed;
            toast.error(BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE);
          } else if (!result.isClientEmail) {
            lastToastedBlockedEmailRef.current = null;
          }
        }
        return result;
      } catch {
        if (emailCheckSeqRef.current === seq) {
          setEmailCheck(null);
        }
        return null;
      } finally {
        if (emailCheckSeqRef.current === seq) {
          setEmailChecking(false);
        }
      }
    },
    [sessionToken],
  );

  // Pre-validacao instantanea do e-mail do convite (debounce curto + onBlur):
  // bloqueia e-mail de cliente antes de criar convite, gerar link ou enviar e-mail.
  useEffect(() => {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !isValidEmail(trimmed)) {
      emailCheckSeqRef.current += 1;
      lastToastedBlockedEmailRef.current = null;
      setEmailCheck(null);
      setEmailChecking(false);
      return;
    }
    if (emailCheck?.normalizedEmail === trimmed) {
      return;
    }
    setEmailChecking(true);
    const timer = window.setTimeout(() => {
      void runEmailPreCheck(trimmed);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [email, emailCheck?.normalizedEmail, runEmailPreCheck]);

  useAutoDismiss(feedback, () => setFeedback(null), 7000);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!canManage) return;
      if (!silent) setLoadingList(true);
      try {
        const data = await fetchAdminTeamAndInvites(sessionToken);
        setTeam(data.team);
        // Convites arquivados (apos 24h) saem da lista e vivem em Arquivos.
        setInvitations(data.invites.filter((item) => !item.archivedAt));
        setSmartCache(
          ADMIN_TEAM_CACHE_KEY,
          { team: data.team, invites: data.invites },
          { scope: 'user' },
        );
      } catch (loadError) {
        setFeedback({
          type: 'error',
          message:
            loadError instanceof Error
              ? loadError.message
              : 'Não foi possível carregar a equipe e os convites.',
        });
      } finally {
        setLoadingList(false);
      }
    },
    [canManage, sessionToken],
  );

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success('Link do convite copiado para a área de transferência.');
      window.setTimeout(() => setCopiedKey(null), 2200);
      return true;
    } catch {
      toast.info('Selecione e copie o link exibido na tela.');
      return false;
    }
  }, []);

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    const phoneDigits = stripDigits(phone);

    if (trimmedName.length < 3) {
      setFeedback({
        type: 'error',
        message: 'Informe o nome completo do administrador convidado.',
      });
      return;
    }
    if (!isValidEmail(trimmedEmail)) {
      setFeedback({
        type: 'error',
        message: 'Informe um e-mail válido para o convite.',
      });
      return;
    }
    if (phoneDigits && !isValidPhone(phone)) {
      setFeedback({
        type: 'error',
        message: 'Telefone inválido. Inclua DDD ou DDI.',
      });
      return;
    }
    // Bloqueio preventivo rigido (somente pelo e-mail): garante execucao da
    // pre-validacao antes de criar convite, gerar link ou enviar e-mail.
    const verifiedCheck =
      emailCheck && emailCheck.normalizedEmail === trimmedEmail
        ? emailCheck
        : await runEmailPreCheck(trimmedEmail);

    if (verifiedCheck?.isClientEmail) {
      setFeedback({
        type: 'error',
        message: BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE,
      });
      toast.error(BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE);
      return;
    }
    if (verifiedCheck?.initialStatus === 'blocked_pending_duplicate') {
      const dupMsg =
        verifiedCheck.message ||
        'Já existe um convite pendente ativo para este e-mail. Reenvie o convite existente.';
      setFeedback({
        type: 'info',
        message: dupMsg,
      });
      toast.info(dupMsg);
      return;
    }
    if (verifiedCheck && !verifiedCheck.canInvite) {
      const blockedMsg =
        verifiedCheck.message ||
        'Este e-mail não pode receber um novo convite.';
      setFeedback({
        type: 'error',
        message: blockedMsg,
      });
      toast.error(blockedMsg);
      return;
    }
    if (
      accessLevel === 'custom' &&
      !ADMIN_PERMISSION_KEYS.some((key) => permissionDraft[key])
    ) {
      setFeedback({
        type: 'error',
        message:
          'Marque ao menos 1 módulo em Acesso personalizado ou selecione Acesso total.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await createAndSendAdminInvite(
        {
          invitedName: trimmedName,
          invitedEmail: trimmedEmail,
          invitedPhone: phoneDigits || null,
          accessLevel,
          permissions: accessLevel === 'custom' ? permissionDraft : undefined,
          expiresInHours,
        },
        sessionToken,
      );

      const inviteId = result.invite.id;
      if (result.inviteLink) {
        setLastLink({
          inviteId,
          code: result.invite.code,
          link: result.inviteLink,
          emailSent: result.emailSent,
        });
        setSessionInviteLinks((prev) => ({
          ...prev,
          [inviteId]: result.inviteLink,
        }));
      }

      const successMessage = result.emailSent
        ? 'Convite de administrador criado e enviado com sucesso.'
        : (result.warning ??
          'Convite criado. Copie o link direto abaixo para compartilhar.');
      setFeedback({
        type: result.emailSent ? 'success' : 'info',
        message: successMessage,
      });
      if (result.emailSent) {
        toast.success('Convite de administrador criado e enviado com sucesso.');
      } else {
        toast.info(successMessage);
      }

      setFullName('');
      setEmail('');
      setPhone('');
      setListTab('invites');
      setMobilePane('list');
      await loadAll(true);
    } catch (createError) {
      const errMsg =
        createError instanceof Error
          ? createError.message
          : 'Não foi possível criar o convite.';
      // Preserva todos os campos preenchidos em caso de erro (ex.: e-mail já cadastrado como cliente)
      setFeedback({ type: 'error', message: errMsg });
      toast.error(errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async (invite: AdminInviteItem) => {
    setBusyId(invite.id);
    try {
      const result = await resendAdminInvite(invite.id, sessionToken);
      if (result.inviteLink) {
        setLastLink({
          inviteId: invite.id,
          code: result.invite.code || invite.code,
          link: result.inviteLink,
          emailSent: result.emailSent,
        });
        setSessionInviteLinks((prev) => ({
          ...prev,
          [invite.id]: result.inviteLink,
        }));
        void copyText(result.inviteLink, `resend-${invite.id}`);
      }
      const msg = result.emailSent
        ? `Convite ${result.invite.code || invite.code} reenviado por e-mail com novo link válido por 48 horas.`
        : (result.warning ?? 'Novo link gerado e pronto para copiar.');
      setFeedback({ type: 'success', message: msg });
      toast.success(msg);
      await loadAll(true);
    } catch (resendError) {
      const errMsg =
        resendError instanceof Error
          ? resendError.message
          : 'Não foi possível reenviar o convite.';
      setFeedback({ type: 'error', message: errMsg });
      toast.error(errMsg);
    } finally {
      setBusyId(null);
    }
  };

  const executeRevoke = async (invite: AdminInviteItem) => {
    setBusyId(invite.id);
    try {
      await revokeAdminInvite(invite.id, sessionToken);
      const msg = `Convite ${invite.code} cancelado com sucesso.`;
      setFeedback({ type: 'success', message: msg });
      toast.success(msg);
      await loadAll(true);
    } catch (revokeError) {
      const errMsg =
        revokeError instanceof Error
          ? revokeError.message
          : 'Não foi possível cancelar o convite.';
      setFeedback({ type: 'error', message: errMsg });
      toast.error(errMsg);
    } finally {
      setBusyId(null);
    }
  };

  const executeToggleMember = async (member: TeamAdminMember) => {
    const nextActive = !member.isActive;
    setBusyId(member.id);
    try {
      const res = await toggleAdminTeamMemberStatus(
        { memberId: member.id, active: nextActive },
        sessionToken,
      );
      const msg = nextActive
        ? `${member.fullName} teve o acesso reativado com sucesso.`
        : `${member.fullName} teve o acesso desativado${res.authWarning ? ' (a sessão ativa será encerrada em instantes)' : ''}.`;
      setFeedback({ type: 'success', message: msg });
      toast.success(msg);
      await loadAll(true);
    } catch (toggleError) {
      const errMsg =
        toggleError instanceof Error
          ? toggleError.message
          : 'Não foi possível atualizar o acesso.';
      setFeedback({ type: 'error', message: errMsg });
      toast.error(errMsg);
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestRevoke = (invite: AdminInviteItem) => {
    setConfirmAction({
      kind: 'revoke_invite',
      id: invite.id,
      title: `Cancelar convite ${invite.code}?`,
      description: `O link atual enviado para ${invite.name} (${invite.email}) será invalidado imediatamente.`,
      confirmLabel: 'Cancelar convite',
      invite,
    });
  };

  const handleRequestToggleMember = (member: TeamAdminMember) => {
    if (!member.isActive) {
      void executeToggleMember(member);
      return;
    }
    setConfirmAction({
      kind: 'deactivate_member',
      id: member.id,
      title: `Desativar acesso de ${member.fullName}?`,
      description:
        'Esta pessoa perderá o acesso ao painel administrativo imediatamente até que seja reativada.',
      confirmLabel: 'Desativar acesso',
      member,
    });
  };

  const openEditor = (
    kind: 'invite' | 'admin',
    id: string,
    label: string,
    level: string | null,
    permissions: AdminPermissions,
  ) => {
    setEditor({
      kind,
      id,
      label,
      level: level === 'full' && isOwner ? 'full' : 'custom',
      permissions: normalizeAdminPermissions('custom', permissions),
    });
  };

  const handleSaveEditor = async () => {
    if (!editor) return;
    if (
      editor.level === 'custom' &&
      !ADMIN_PERMISSION_KEYS.some((key) => editor.permissions[key])
    ) {
      setFeedback({
        type: 'error',
        message:
          'Marque ao menos 1 módulo em Acesso personalizado ou selecione Acesso total.',
      });
      return;
    }
    setBusyId(editor.id);
    try {
      await updateAdminOrInvitePermissions(
        {
          targetType: editor.kind,
          targetId: editor.id,
          accessLevel: editor.level,
          permissions:
            editor.level === 'custom' ? editor.permissions : undefined,
        },
        sessionToken,
      );
      const msg = 'Permissões atualizadas com sucesso.';
      setFeedback({ type: 'success', message: msg });
      toast.success(msg);
      setEditor(null);
      await loadAll(true);
    } catch (saveError) {
      const errMsg =
        saveError instanceof Error
          ? saveError.message
          : 'Não foi possível salvar as permissões.';
      setFeedback({ type: 'error', message: errMsg });
      toast.error(errMsg);
    } finally {
      setBusyId(null);
    }
  };

  const renderPermissionPicker = (
    level: 'full' | 'custom',
    permissions: AdminPermissions,
    onLevelChange: (level: 'full' | 'custom') => void,
    onToggle: (key: AdminPermissionKey) => void,
    onSetAll: (next: AdminPermissions) => void,
    idPrefix: string,
  ) => {
    const enabledCount = countEnabledAdminPermissions(permissions);
    return (
      <div className="space-y-2.5">
        <span className="block text-xs font-semibold text-mq-white">
          Liberação de acessos
        </span>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            data-testid={`${idPrefix}-level-full`}
            aria-pressed={level === 'full'}
            disabled={!isOwner}
            title={
              isOwner
                ? undefined
                : 'Acesso total é reservado ao Proprietário'
            }
            onClick={() => onLevelChange('full')}
            className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors ${
              level === 'full'
                ? 'border-mq-gold bg-mq-gold/12 text-mq-white'
                : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/40'
            } ${isOwner ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
              <ShieldCheck
                size={14}
                className={level === 'full' ? 'text-mq-gold' : 'text-mq-muted'}
                aria-hidden="true"
              />
              Acesso total
            </span>
            <span className="mt-1 text-[11px] leading-snug text-mq-muted">
              Libera visualização e gerenciamento de todos os módulos do sistema
              (preservando a conta do Proprietário).
            </span>
          </button>

          <button
            type="button"
            data-testid={`${idPrefix}-level-custom`}
            aria-pressed={level === 'custom'}
            onClick={() => onLevelChange('custom')}
            className={`flex cursor-pointer flex-col items-start rounded-lg border p-2.5 text-left transition-colors ${
              level === 'custom'
                ? 'border-mq-gold bg-mq-gold/12 text-mq-white'
                : 'border-mq-border bg-mq-black text-mq-muted hover:border-mq-gold/40'
            }`}
          >
            <span className="flex items-center gap-1.5 text-xs font-semibold text-mq-white">
              <Pencil
                size={14}
                className={
                  level === 'custom' ? 'text-mq-gold' : 'text-mq-muted'
                }
                aria-hidden="true"
              />
              Acesso personalizado
            </span>
            <span className="mt-1 text-[11px] leading-snug text-mq-muted">
              Escolha exatamente quais módulos e telas este administrador poderá
              ver e acessar.
            </span>
          </button>
        </div>

        {!isOwner && (
          <p className="text-[11px] text-mq-muted">
            O Acesso total é reservado ao Proprietário. Você pode conceder
            somente os módulos que já possui.
          </p>
        )}

        {level === 'custom' && (
          <div className="space-y-2 rounded-lg border border-mq-border bg-mq-black/70 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-mq-muted">
                {enabledCount} de {ADMIN_PERMISSION_KEYS.length} módulos
                selecionados
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid={`${idPrefix}-select-all`}
                  onClick={() => onSetAll({ ...ALL_ADMIN_PERMISSIONS })}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-mq-gold/50 bg-mq-gold/10 px-2 text-[10.5px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/20"
                >
                  <CheckSquare size={12} aria-hidden="true" />
                  Marcar todos
                </button>
                <button
                  type="button"
                  data-testid={`${idPrefix}-clear-all`}
                  onClick={() => onSetAll({ ...NO_ADMIN_PERMISSIONS })}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2 text-[10.5px] font-semibold text-mq-muted transition-colors hover:text-mq-white"
                >
                  <Square size={12} aria-hidden="true" />
                  Desmarcar todos
                </button>
              </div>
            </div>

            <div
              className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
              role="group"
              aria-label="Módulos liberados"
            >
              {ADMIN_PERMISSION_MODULES.map((mod) => {
                const checked = permissions[mod.key] === true;
                const lockedByActor =
                  !isOwner && admin.permissions?.[mod.key] !== true;
                return (
                  <label
                    key={mod.key}
                    htmlFor={`${idPrefix}-${mod.key}`}
                    className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                      checked
                        ? 'border-mq-gold/70 bg-mq-gold/10 text-mq-white'
                        : 'border-mq-border bg-mq-black text-mq-muted'
                    } ${lockedByActor ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'}`}
                  >
                    <input
                      id={`${idPrefix}-${mod.key}`}
                      type="checkbox"
                      checked={checked}
                      disabled={lockedByActor}
                      onChange={() => onToggle(mod.key)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#D4AF55]"
                    />
                    <span className="min-w-0">
                      <span className="block text-[11.5px] font-semibold leading-tight text-mq-white">
                        {mod.title}
                      </span>
                      <span className="mt-0.5 block text-[10px] leading-snug text-mq-muted">
                        {mod.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!canManage) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <div className="max-w-sm rounded-xl border border-mq-border bg-mq-charcoal p-5 text-center">
          <ShieldAlert
            size={28}
            className="mx-auto text-mq-gold"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-sm font-semibold text-mq-white">
            Você não possui permissão para acessar este módulo
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-mq-muted">
            Somente o Proprietário ou administradores com o módulo Configurações,
            Arquivos e Equipe liberado podem convidar e gerenciar permissões.
          </p>
        </div>
      </div>
    );
  }

  const pendingCount = invitations.filter(
    (invite) => invite.status === 'pending',
  ).length;

  return (
    <div
      data-testid="admin-invites-manager"
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4 lg:p-5"
    >
      {/* Alternador Mobile (Novo Convite vs Equipe e Convites) */}
      <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2 lg:hidden">
        <div
          role="tablist"
          aria-label="Seções de equipe e convites"
          className="flex flex-1 rounded-lg border border-mq-border bg-mq-charcoal p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'create'}
            onClick={() => setMobilePane('create')}
            className={`h-9 flex-1 rounded-md px-3 text-xs font-semibold whitespace-nowrap ${
              mobilePane === 'create'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted'
            }`}
          >
            Novo Convite
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'list'}
            onClick={() => setMobilePane('list')}
            className={`h-9 flex-1 rounded-md px-3 text-xs font-semibold whitespace-nowrap ${
              mobilePane === 'list'
                ? 'bg-mq-gold text-mq-black'
                : 'text-mq-muted'
            }`}
          >
            Equipe e Convites
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
        {/* Coluna Esquerda: Formulário Convidar Novo Administrador */}
        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-5 lg:flex ${
            mobilePane === 'create' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 items-center gap-2.5 border-b border-mq-border px-4 py-3">
            <UserPlus size={16} className="shrink-0 text-mq-gold" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                Convidar Novo Administrador
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                Defina o e-mail exclusivo e os módulos liberados para a equipe.
              </p>
            </div>
          </header>

          <form
            onSubmit={(event) => {
              void handleCreateInvite(event);
            }}
            noValidate
            className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-4 py-3"
          >
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
              {feedback && (
                <div
                  role="alert"
                  data-testid="invite-feedback-alert"
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-snug ${
                    feedback.type === 'error'
                      ? 'border-red-400/60 bg-red-950/50 text-red-100'
                      : feedback.type === 'success'
                        ? 'border-mq-gold/60 bg-mq-gold/12 text-mq-white'
                        : 'border-mq-border bg-mq-black text-mq-white/90'
                  }`}
                >
                  {feedback.type === 'error' ? (
                    <AlertCircle
                      size={15}
                      className="mt-0.5 shrink-0 text-red-300"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      size={15}
                      className="mt-0.5 shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 break-words">{feedback.message}</span>
                </div>
              )}

              {lastLink && (
                <div
                  data-testid="invite-created-link-card"
                  className="rounded-lg border border-mq-gold/60 bg-mq-black px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-mq-white">
                      Convite {lastLink.code}{' '}
                      {lastLink.emailSent
                        ? 'enviado por e-mail'
                        : 'pronto para compartilhamento'}
                    </p>
                    <Mail
                      size={14}
                      className="shrink-0 text-mq-gold"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="mt-1 break-all font-mono text-[11px] leading-relaxed text-mq-gold">
                    {lastLink.link}
                  </p>
                  <button
                    type="button"
                    data-testid="invite-copy-direct-link-btn"
                    onClick={() => void copyText(lastLink.link, 'last-link')}
                    className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-gold/70 bg-mq-gold/15 px-3 text-[11px] font-semibold text-mq-white transition-colors hover:bg-mq-gold/25"
                  >
                    {copiedKey === 'last-link' ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                    {copiedKey === 'last-link'
                      ? 'Link copiado'
                      : 'Copiar link direto'}
                  </button>
                </div>
              )}

              <div>
                <label
                  htmlFor="invite-fullname"
                  className="block text-xs font-medium text-mq-white"
                >
                  Nome completo
                </label>
                <input
                  id="invite-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  placeholder="Nome e sobrenome"
                  className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-email"
                  className="block text-xs font-medium text-mq-white"
                >
                  E-mail de acesso do administrador
                </label>
                <input
                  id="invite-email"
                  type="email"
                  required
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (
                      emailCheck &&
                      emailCheck.normalizedEmail !==
                        event.target.value.trim().toLowerCase()
                    ) {
                      setEmailCheck(null);
                    }
                  }}
                  onBlur={() => {
                    const trimmed = email.trim().toLowerCase();
                    if (
                      trimmed &&
                      isValidEmail(trimmed) &&
                      emailCheck?.normalizedEmail !== trimmed
                    ) {
                      void runEmailPreCheck(trimmed);
                    }
                  }}
                  placeholder="equipe@estudio.com"
                  aria-invalid={
                    Boolean(emailCheck?.isClientEmail) ||
                    (emailCheck ? !emailCheck.canInvite : false)
                  }
                  className={`mt-1 h-9 w-full rounded-lg border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:outline-none lg:h-10 lg:text-sm ${
                    emailCheck?.isClientEmail ||
                    (emailCheck && !emailCheck.canInvite)
                      ? 'border-red-400/75 focus:border-red-400'
                      : 'border-mq-border focus:border-mq-gold'
                  }`}
                />

                {emailChecking && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-mq-gold">
                    <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    Verificando disponibilidade do e-mail...
                  </p>
                )}

                {!emailChecking &&
                  emailCheck &&
                  (emailCheck.isClientEmail || !emailCheck.canInvite) && (
                    <div
                      role="alert"
                      data-testid="invite-email-check-alert"
                      className={`mt-1.5 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${
                        emailCheck.isClientEmail
                          ? 'border-red-400/65 bg-red-950/50 text-red-100'
                          : 'border-amber-400/60 bg-amber-950/40 text-amber-100'
                      }`}
                    >
                      <AlertCircle
                        size={14}
                        className={`mt-0.5 shrink-0 ${
                          emailCheck.isClientEmail
                            ? 'text-red-300'
                            : 'text-amber-300'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 break-words">
                        {emailCheck.isClientEmail
                          ? BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE
                          : emailCheck.message ||
                            'Este e-mail não pode receber um novo convite.'}
                      </span>
                    </div>
                  )}

                <p className="mt-1 text-[11px] leading-snug text-mq-muted">
                  Utilize um e-mail exclusivo. E-mails já cadastrados como
                  cliente não podem receber convite de administrador. Mesmo nome
                  ou telefone de cliente é aceito normalmente.
                </p>
              </div>

              <div>
                <label
                  htmlFor="invite-phone"
                  className="block text-xs font-medium text-mq-white"
                >
                  Telefone ou WhatsApp (opcional)
                </label>
                <input
                  id="invite-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(event) => setPhone(formatPhone(event.target.value))}
                  placeholder="(69) 99999-9999"
                  className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 font-mono text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:text-sm"
                />
              </div>

              {renderPermissionPicker(
                accessLevel,
                permissionDraft,
                setAccessLevel,
                (key) =>
                  setPermissionDraft((prev) => ({
                    ...prev,
                    [key]: !prev[key],
                  })),
                setPermissionDraft,
                'new-invite',
              )}

              <div>
                <span className="block text-xs font-medium text-mq-white">
                  Validade do convite
                </span>
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {EXPIRATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.hours}
                      type="button"
                      aria-pressed={expiresInHours === opt.hours}
                      onClick={() => setExpiresInHours(opt.hours)}
                      className={`h-9 rounded-lg border px-2 text-xs font-semibold transition-colors ${
                        expiresInHours === opt.hours
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-muted hover:text-mq-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="submit"
              data-testid="invite-submit-btn"
              disabled={
                submitting ||
                emailChecking ||
                Boolean(emailCheck?.isClientEmail) ||
                (emailCheck ? !emailCheck.canInvite : false) ||
                emailCheck?.initialStatus === 'blocked_pending_duplicate'
              }
              className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-sm font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send size={15} aria-hidden="true" />
              {submitting ? 'Enviando convite...' : 'Criar e enviar convite'}
            </button>
          </form>
        </section>

        {/* Coluna Direita: Abas Convites Enviados e Administradores da Equipe */}
        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-7 lg:flex ${
            mobilePane === 'list' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 flex-col gap-2.5 border-b border-mq-border px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                  Gestão de Equipe e Convites
                </h2>
                <p className="truncate text-[11px] text-mq-muted">
                  {pendingCount} convite(s) pendente(s) · {team.length}{' '}
                  administrador(es) na equipe
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {onOpenArchivedInvites && (
                  <button
                    type="button"
                    data-testid="open-archived-invites-btn"
                    onClick={onOpenArchivedInvites}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-gold/45 bg-mq-black px-2.5 text-[11px] font-semibold text-mq-gold transition-colors hover:bg-mq-gold/10 whitespace-nowrap"
                  >
                    <Archive size={12} aria-hidden="true" />
                    <span>Ver convites arquivados</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadAll(true)}
                  disabled={loadingList}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 hover:text-mq-gold disabled:opacity-50"
                >
                  <RefreshCw
                    size={12}
                    className={loadingList ? 'animate-spin' : ''}
                    aria-hidden="true"
                  />
                  Atualizar
                </button>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Listas de convites e equipe"
              className="grid grid-cols-2 gap-1.5 rounded-lg border border-mq-border bg-mq-black p-1"
            >
              <button
                type="button"
                role="tab"
                data-testid="tab-sent-invites"
                aria-selected={listTab === 'invites'}
                onClick={() => setListTab('invites')}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors ${
                  listTab === 'invites'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                <Mail size={13} aria-hidden="true" />
                <span className="truncate">Convites Enviados</span>
              </button>
              <button
                type="button"
                role="tab"
                data-testid="tab-team-admins"
                aria-selected={listTab === 'team'}
                onClick={() => setListTab('team')}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors ${
                  listTab === 'team'
                    ? 'bg-mq-gold text-mq-black'
                    : 'text-mq-muted hover:text-mq-white'
                }`}
              >
                <Users size={13} aria-hidden="true" />
                <span className="truncate">Administradores da Equipe</span>
              </button>
            </div>
          </header>

          <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
            {loadingList ? (
              <div className="space-y-2.5">
                <div className="h-24 animate-pulse rounded-lg border border-mq-border bg-mq-black/70" />
                <div className="h-24 animate-pulse rounded-lg border border-mq-border bg-mq-black/70" />
              </div>
            ) : listTab === 'invites' ? (
              invitations.length === 0 ? (
                <div className="rounded-lg border border-mq-border bg-mq-black px-4 py-6 text-center text-xs text-mq-muted">
                  Nenhum convite enviado ainda. Preencha o formulário para
                  convidar o primeiro administrador.
                </div>
              ) : (
                invitations.map((invite) => {
                  const statusMeta = resolveInviteStatusBadge(invite);
                  const isPending = invite.status === 'pending';
                  const isAccepted = invite.status === 'accepted';
                  const isAutoCancelled =
                    invite.status === 'expired' || invite.autoCancelled === true;
                  const directLink = sessionInviteLinks[invite.id] ?? null;
                  const enabledModules = getEnabledPermissionModules(
                    invite.permissions,
                  );
                  const inviteRoleDisplay = displayRoleLabel(
                    invite.roleLabel,
                    'admin',
                    invite,
                  );

                  return (
                    <article
                      key={invite.id}
                      data-testid={`invite-row-${invite.code || invite.id}`}
                      className="rounded-lg border border-mq-border bg-mq-black p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded border border-mq-gold/50 bg-mq-gold/10 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-mq-gold">
                              {invite.code || 'ADM-——'}
                            </span>
                            <p className="truncate text-sm font-semibold text-mq-white">
                              {invite.name}
                            </p>
                          </div>
                          <p className="mt-0.5 break-words text-xs leading-relaxed text-mq-muted">
                            {invite.email}
                            {invite.phoneMasked
                              ? ` · ${invite.phoneMasked}`
                              : ''}
                            {` · ${inviteRoleDisplay}`}
                          </p>
                          {(invite.status === 'cancelled' ||
                            invite.status === 'revoked') &&
                          invite.cancellationReason ? (
                            <p className="mt-0.5 text-[11px] text-amber-200/85">
                              {invite.cancellationReason}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <span className="rounded-md border border-mq-gold/35 bg-mq-charcoal px-2 py-0.5 text-[10.5px] font-semibold text-mq-gold">
                            {formatAccessLevelBadge(
                              null,
                              invite.accessLevel,
                              invite.permissions,
                            )}
                          </span>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-bold ${statusMeta.className}`}
                          >
                            {statusMeta.label}
                          </span>
                        </div>
                      </div>

                      {invite.accessLevel === 'custom' &&
                        enabledModules.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {enabledModules.map((mod) => (
                              <span
                                key={mod.key}
                                className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-white/85"
                              >
                                {ADMIN_PERMISSION_LABELS[mod.key]}
                              </span>
                            ))}
                          </div>
                        )}

                      <p className="mt-2 text-[11px] text-mq-muted">
                        {isPending ? (
                          <>
                            Válido até {formatDateTimePt(invite.expiresAt)} ·
                            será cancelado automaticamente após o prazo
                            {invite.lastSentAt
                              ? ` · último envio em ${formatDateTimePt(invite.lastSentAt)}`
                              : ''}
                          </>
                        ) : isAccepted ? (
                          <>
                            Aceito em{' '}
                            {formatDateTimePt(
                              invite.acceptedAt ?? invite.createdAt,
                            )}{' '}
                            · será arquivado automaticamente em Arquivos após 24h
                          </>
                        ) : isAutoCancelled ? (
                          <>
                            Expirou em{' '}
                            {formatDateTimePt(
                              invite.cancelledAt ?? invite.expiresAt,
                            )}{' '}
                            · será arquivado automaticamente em Arquivos após 24h
                          </>
                        ) : (
                          <>
                            Cancelado em{' '}
                            {formatDateTimePt(
                              invite.cancelledAt ??
                                invite.revokedAt ??
                                invite.createdAt,
                            )}{' '}
                            · será arquivado automaticamente em Arquivos após 24h
                          </>
                        )}
                      </p>

                      {isPending && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {directLink && (
                            <button
                              type="button"
                              onClick={() =>
                                void copyText(directLink, `copy-${invite.id}`)
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-gold/70 bg-mq-gold/15 px-2.5 text-[11px] font-semibold text-mq-white"
                            >
                              {copiedKey === `copy-${invite.id}` ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                              {copiedKey === `copy-${invite.id}`
                                ? 'Link copiado'
                                : 'Copiar link'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() =>
                              openEditor(
                                'invite',
                                invite.id,
                                `${invite.name} (${invite.code})`,
                                invite.accessLevel,
                                invite.permissions,
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 disabled:opacity-50"
                          >
                            <Pencil size={12} aria-hidden="true" />
                            Editar permissões
                          </button>
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() => void handleResend(invite)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-gold/70 bg-mq-gold/10 px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:bg-mq-gold/20 disabled:opacity-50"
                          >
                            <Send size={12} aria-hidden="true" />
                            Reenviar e-mail
                          </button>
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() => handleRequestRevoke(invite)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-red-400/60 bg-red-950/30 px-2.5 text-[11px] font-semibold text-red-200 transition-colors hover:bg-red-950/55 disabled:opacity-50"
                          >
                            <Ban size={12} aria-hidden="true" />
                            Cancelar convite
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })
              )
            ) : team.length === 0 ? (
              <div className="rounded-lg border border-mq-border bg-mq-black px-4 py-6 text-center text-xs text-mq-muted">
                Nenhum administrador carregado ainda.
              </div>
            ) : (
              team.map((member) => {
                const isSelf = member.id === admin.id;
                const isOwnerRow = member.role === 'owner';
                const enabledModules = getEnabledPermissionModules(
                  member.permissions,
                );

                return (
                  <article
                    key={member.id}
                    data-testid={`team-member-row-${member.id}`}
                    className="rounded-lg border border-mq-border bg-mq-black p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                              isOwnerRow
                                ? 'border-mq-gold bg-mq-gold/15 text-mq-gold'
                                : 'border-mq-border bg-mq-charcoal text-mq-white/90'
                            }`}
                          >
                            {isOwnerRow ? (
                              <Crown size={11} aria-hidden="true" />
                            ) : (
                              <UserCheck size={11} aria-hidden="true" />
                            )}
                            {displayRoleLabel(
                              member.roleLabel,
                              member.role,
                              member,
                            )}
                          </span>
                          <p className="truncate text-sm font-semibold text-mq-white">
                            {member.fullName}
                            {isSelf ? (
                              <span className="ml-1.5 text-[11px] font-medium text-mq-gold">
                                (você)
                              </span>
                            ) : null}
                          </p>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-mq-muted">
                          {member.email}
                          {member.phoneMasked ? ` · ${member.phoneMasked}` : ''}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <span className="rounded-md border border-mq-gold/35 bg-mq-charcoal px-2 py-0.5 text-[10.5px] font-semibold text-mq-gold">
                          {formatAccessLevelBadge(
                            member.role,
                            member.accessLevel,
                            member.permissions,
                          )}
                        </span>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${
                            member.isActive
                              ? 'border-emerald-400/50 bg-emerald-950/35 text-emerald-300'
                              : 'border-red-400/50 bg-red-950/35 text-red-200'
                          }`}
                        >
                          {member.isActive ? 'Ativo' : 'Desativado'}
                        </span>
                      </div>
                    </div>

                    {!isOwnerRow &&
                      member.accessLevel === 'custom' &&
                      enabledModules.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {enabledModules.map((mod) => (
                            <span
                              key={mod.key}
                              className="rounded border border-mq-border bg-mq-charcoal px-1.5 py-0.5 text-[10px] text-mq-white/85"
                            >
                              {ADMIN_PERMISSION_LABELS[mod.key]}
                            </span>
                          ))}
                        </div>
                      )}

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-mq-muted">
                        Desde {formatDateTimePt(member.createdAt)}
                      </p>

                      {!isOwnerRow && (
                        <div className="flex shrink-0 flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={isSelf || busyId === member.id}
                            title={
                              isSelf
                                ? 'Você não pode alterar suas próprias permissões'
                                : undefined
                            }
                            onClick={() =>
                              openEditor(
                                'admin',
                                member.id,
                                member.fullName,
                                member.accessLevel,
                                member.permissions,
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white transition-colors hover:border-mq-gold/60 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Pencil size={12} aria-hidden="true" />
                            Editar acessos
                          </button>
                          <button
                            type="button"
                            disabled={isSelf || busyId === member.id}
                            title={
                              isSelf
                                ? 'Você não pode desativar sua própria conta'
                                : undefined
                            }
                            onClick={() => handleRequestToggleMember(member)}
                            className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                              member.isActive
                                ? 'border-red-400/60 bg-red-950/30 text-red-200 hover:bg-red-950/55'
                                : 'border-emerald-400/60 bg-emerald-950/30 text-emerald-200 hover:bg-emerald-950/55'
                            }`}
                          >
                            <Ban size={12} aria-hidden="true" />
                            {member.isActive
                              ? 'Desativar acesso'
                              : 'Reativar acesso'}
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Modal de Edição de Acessos (Convite pendente ou Administrador convidado) */}
      {editor && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Editar acessos administrativos"
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-5"
          onClick={(event) => {
            if (event.target === event.currentTarget) setEditor(null);
          }}
        >
          <div className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-mq-gold/55 bg-mq-charcoal shadow-2xl">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border bg-mq-black px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-mq-white">
                  Editar acessos · {editor.label}
                </h3>
                <p className="truncate text-[11px] text-mq-muted">
                  As alterações entram em vigor imediatamente ao salvar.
                </p>
              </div>
              <button
                type="button"
                aria-label="Fechar editor de acessos"
                onClick={() => setEditor(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-mq-border text-mq-muted hover:border-mq-gold hover:text-mq-white"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </header>

            <div className="mq-scroll-isolated min-h-0 flex-1 overflow-y-auto p-4">
              {renderPermissionPicker(
                editor.level,
                editor.permissions,
                (level) => setEditor({ ...editor, level }),
                (key) =>
                  setEditor({
                    ...editor,
                    permissions: {
                      ...editor.permissions,
                      [key]: !editor.permissions[key],
                    },
                  }),
                (next) => setEditor({ ...editor, permissions: next }),
                `editor-${editor.id}`,
              )}
            </div>

            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-mq-border bg-mq-black px-4 py-3">
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="inline-flex h-9 items-center gap-1 rounded-lg border border-mq-border bg-mq-charcoal px-3.5 text-xs font-semibold text-mq-white hover:border-mq-gold/60"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busyId === editor.id}
                onClick={() => void handleSaveEditor()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-mq-gold px-4 text-xs font-bold text-mq-black transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Check size={14} aria-hidden="true" />
                {busyId === editor.id ? 'Salvando...' : 'Salvar acessos'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Modal de Confirmação Elegante (substitui window.confirm) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={confirmAction.title}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmAction(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-red-400/45 bg-mq-charcoal p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-red-400/40 bg-red-950/40 text-red-300">
                <ShieldAlert size={18} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-mq-white">
                  {confirmAction.title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-mq-muted">
                  {confirmAction.description}
                </p>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="inline-flex h-9 items-center rounded-lg border border-mq-border bg-mq-black px-3.5 text-xs font-semibold text-mq-white"
              >
                Voltar
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = confirmAction;
                  setConfirmAction(null);
                  if (action.kind === 'revoke_invite' && action.invite) {
                    void executeRevoke(action.invite);
                  } else if (
                    action.kind === 'deactivate_member' &&
                    action.member
                  ) {
                    void executeToggleMember(action.member);
                  }
                }}
                className="inline-flex h-9 items-center rounded-lg border border-red-400/70 bg-red-950/60 px-4 text-xs font-semibold text-red-100 hover:bg-red-900/70"
              >
                {confirmAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
