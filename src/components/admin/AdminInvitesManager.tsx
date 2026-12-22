import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Pencil,
  RefreshCw,
  Send,
  ShieldAlert,
  UserPlus,
  X,
} from 'lucide-react';
import {
  bootstrapSupabaseClient,
  getSupabaseClient,
  supabase,
} from '../../lib/supabase';
import { useAutoDismiss } from '../../hooks/useAutoDismiss';
import type { UserRole } from '../../types/database';
import {
  ADMIN_PERMISSION_KEYS,
  ADMIN_PERMISSION_LABELS,
  canManageTeam,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissionKey,
  type AdminPermissions,
} from '../../types/adminPermissions';
import { extractApiErrorMessage, readApiJsonSafe } from '../../utils/apiError';
import {
  formatPhone,
  isValidEmail,
  isValidPhone,
  stripDigits,
} from '../../utils/validators';
import { getSmartCacheEntry, setSmartCache } from '../../store/smartDataCache';

const ADMIN_TEAM_CACHE_KEY = 'admin:team:invites';

export interface AdminUserInfo {
  readonly id: string;
  readonly role: Extract<UserRole, 'owner' | 'admin'>;
  readonly fullName: string;
  readonly email: string;
  readonly accessLevel?: AdminAccessLevel | null;
  readonly permissions?: AdminPermissions | null;
}

interface TeamMemberItem {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phoneMasked: string | null;
  readonly role: string;
  readonly accessLevel: string | null;
  readonly permissions: AdminPermissions;
  readonly isActive: boolean;
  readonly accountStatus: string;
  readonly createdAt: string | null;
}

interface InviteItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly email: string;
  readonly phoneMasked: string | null;
  readonly accessLevel: string;
  readonly permissions: AdminPermissions;
  readonly status: string;
  readonly expiresAt: string | null;
  readonly createdAt: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly lastSentAt: string | null;
}

interface TeamCachePayload {
  readonly team: TeamMemberItem[];
  readonly invites: InviteItem[];
  readonly [key: string]: unknown;
}

interface PermissionEditorState {
  readonly kind: 'invite' | 'admin';
  readonly id: string;
  readonly level: 'full' | 'custom';
  readonly permissions: AdminPermissions;
}

interface AdminInvitesManagerProps {
  readonly admin: AdminUserInfo;
  readonly sessionToken: string | null;
}

const EXPIRATION_OPTIONS = [
  { hours: 24, label: '24 horas' },
  { hours: 48, label: '48 horas' },
  { hours: 72, label: '72 horas' },
] as const;

const STATUS_DISPLAY: Record<string, { readonly label: string; readonly className: string }> = {
  pending: { label: 'Pendente', className: 'text-mq-gold' },
  accepted: { label: 'Aceito', className: 'text-emerald-400' },
  expired: { label: 'Expirado', className: 'text-mq-muted' },
  revoked: { label: 'Revogado', className: 'text-red-300' },
};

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

function permissionSummary(level: string | null, permissions: AdminPermissions): string {
  if (level === 'owner') return 'Proprietária · acesso total blindado';
  if (level === 'full' || !level) return 'Acesso total';
  const enabled = ADMIN_PERMISSION_KEYS.filter((key) => permissions[key]);
  if (enabled.length === 0) return 'Nenhum módulo liberado';
  return enabled.map((key) => ADMIN_PERMISSION_LABELS[key]).join(' · ');
}

function emptyPermissionDraft(): AdminPermissions {
  return normalizeAdminPermissions('custom', {
    dashboard: true,
    appointments: true,
    clients: true,
  });
}

export function AdminInvitesManager({
  admin,
  sessionToken,
}: AdminInvitesManagerProps) {
  const canManage = canManageTeam(admin.role, admin.accessLevel ?? null, admin.permissions ?? null);
  const isOwner = admin.role === 'owner';
  const [mobilePane, setMobilePane] = useState<'create' | 'list'>('create');

  const [fullName, setFullName] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [accessLevel, setAccessLevel] = useState<'custom' | 'full'>('custom');
  const [permissionDraft, setPermissionDraft] =
    useState<AdminPermissions>(emptyPermissionDraft);
  const [expiresInHours, setExpiresInHours] = useState<number>(48);

  const initialCache = getSmartCacheEntry<TeamCachePayload>(ADMIN_TEAM_CACHE_KEY);
  const [team, setTeam] = useState<TeamMemberItem[]>(() => initialCache?.data.team ?? []);
  const [invitations, setInvitations] = useState<InviteItem[]>(
    () => initialCache?.data.invites ?? [],
  );
  const [loadingList, setLoadingList] = useState<boolean>(
    () => !initialCache && canManage,
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly type: 'error' | 'success' | 'info';
    readonly message: string;
  } | null>(null);
  const [lastLink, setLastLink] = useState<{
    readonly code: string;
    readonly link: string;
    readonly emailSent: boolean;
  } | null>(null);
  const [editor, setEditor] = useState<PermissionEditorState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useAutoDismiss(feedback, () => setFeedback(null));

  const resolveAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (sessionToken) {
      headers.Authorization = `Bearer ${sessionToken}`;
      return headers;
    }
    const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
    if (client) {
      const { data } = await client.auth.getSession();
      let accessToken = data.session?.access_token ?? null;
      const expiresAt = data.session?.expires_at ?? 0;
      const nowSec = Math.floor(Date.now() / 1000);
      if (accessToken && expiresAt > 0 && expiresAt - nowSec < 60) {
        const refreshed = await client.auth.refreshSession().catch(() => null);
        if (refreshed?.data.session?.access_token) {
          accessToken = refreshed.data.session.access_token;
        }
      }
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }
    }
    return headers;
  }, [sessionToken]);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!canManage) return;
      if (!sessionToken && !supabase) {
        setTeam([]);
        setInvitations([]);
        setLoadingList(false);
        return;
      }
      if (!silent) setLoadingList(true);
      try {
        const headers = await resolveAuthHeaders();
        const response = await fetch('/api/admin/admin_team_list', {
          method: 'GET',
          headers,
          cache: 'no-store',
        });
        const payload = await readApiJsonSafe<TeamCachePayload & { error?: string }>(
          response,
        );
        if (!response.ok) {
          throw new Error(
            extractApiErrorMessage(payload, 'Não foi possível carregar a equipe e os convites.'),
          );
        }
        const nextTeam = payload.team ?? [];
        const nextInvites = payload.invites ?? [];
        setTeam(nextTeam);
        setInvitations(nextInvites);
        setSmartCache(ADMIN_TEAM_CACHE_KEY, { team: nextTeam, invites: nextInvites }, { scope: 'user' });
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
    [canManage, resolveAuthHeaders, sessionToken],
  );

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    const phoneDigits = stripDigits(phone);

    if (trimmedName.length < 3) {
      setFeedback({ type: 'error', message: 'Informe o nome completo da pessoa convidada.' });
      return;
    }
    if (!isValidEmail(trimmedEmail)) {
      setFeedback({ type: 'error', message: 'Informe um e-mail válido para o convite.' });
      return;
    }
    if (phoneDigits && !isValidPhone(phone)) {
      setFeedback({ type: 'error', message: 'Telefone inválido. Inclua DDD ou DDI.' });
      return;
    }
    if (accessLevel === 'custom' && !ADMIN_PERMISSION_KEYS.some((key) => permissionDraft[key])) {
      setFeedback({
        type: 'error',
        message: 'Selecione ao menos um módulo de acesso ou escolha Acesso total.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/admin_invite_create_and_send', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invitedName: trimmedName,
          invitedEmail: trimmedEmail,
          invitedPhone: phoneDigits || null,
          accessLevel,
          permissions: accessLevel === 'custom' ? permissionDraft : undefined,
          expiresInHours,
        }),
      });
      const payload = await readApiJsonSafe<{
        error?: string;
        warning?: string | null;
        emailSent?: boolean;
        inviteLink?: string;
        invite?: { code?: string };
      }>(response);
      if (!response.ok) {
        throw new Error(extractApiErrorMessage(payload, 'Não foi possível criar o convite.'));
      }
      setLastLink({
        code: payload.invite?.code ?? '',
        link: payload.inviteLink ?? '',
        emailSent: payload.emailSent === true,
      });
      setFeedback({
        type: 'success',
        message: payload.emailSent
          ? `Convite ${payload.invite?.code ?? ''} criado e enviado por e-mail.`
          : (payload.warning ?? 'Convite criado. Copie o link direto abaixo.'),
      });
      setFullName('');
      setEmail('');
      setPhone('');
      setMobilePane('list');
      await loadAll(true);
    } catch (createError) {
      setFeedback({
        type: 'error',
        message:
          createError instanceof Error
            ? createError.message
            : 'Não foi possível criar o convite.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async (invite: InviteItem) => {
    setBusyId(invite.id);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/admin_invite_resend', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteId: invite.id }),
      });
      const payload = await readApiJsonSafe<{
        error?: string;
        warning?: string | null;
        emailSent?: boolean;
        inviteLink?: string;
        invite?: { code?: string };
      }>(response);
      if (!response.ok) {
        throw new Error(extractApiErrorMessage(payload, 'Não foi possível reenviar o convite.'));
      }
      setLastLink({
        code: payload.invite?.code ?? invite.code,
        link: payload.inviteLink ?? '',
        emailSent: payload.emailSent === true,
      });
      setFeedback({
        type: 'success',
        message: payload.emailSent
          ? `Convite ${payload.invite?.code ?? invite.code} reenviado por e-mail com novo link válido por 48 horas.`
          : (payload.warning ?? 'Novo link gerado. Copie o link direto abaixo.'),
      });
      await loadAll(true);
    } catch (resendError) {
      setFeedback({
        type: 'error',
        message:
          resendError instanceof Error
            ? resendError.message
            : 'Não foi possível reenviar o convite.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (invite: InviteItem) => {
    if (!window.confirm(`Revogar o convite ${invite.code} de ${invite.name}? O link atual deixará de funcionar.`)) {
      return;
    }
    setBusyId(invite.id);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/admin_invite_revoke', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteId: invite.id }),
      });
      const payload = await readApiJsonSafe<{ error?: string }>(response);
      if (!response.ok) {
        throw new Error(extractApiErrorMessage(payload, 'Não foi possível revogar o convite.'));
      }
      setFeedback({ type: 'success', message: `Convite ${invite.code} revogado.` });
      await loadAll(true);
    } catch (revokeError) {
      setFeedback({
        type: 'error',
        message:
          revokeError instanceof Error
            ? revokeError.message
            : 'Não foi possível revogar o convite.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleMember = async (member: TeamMemberItem) => {
    const nextActive = !member.isActive;
    if (
      !nextActive &&
      !window.confirm(`Desativar o acesso de ${member.fullName}? Ela perderá o acesso ao portal até ser reativada.`)
    ) {
      return;
    }
    setBusyId(member.id);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/admin_team_toggle_status', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: member.id, active: nextActive }),
      });
      const payload = await readApiJsonSafe<{ error?: string; authWarning?: string | null }>(
        response,
      );
      if (!response.ok) {
        throw new Error(extractApiErrorMessage(payload, 'Não foi possível atualizar o acesso.'));
      }
      setFeedback({
        type: 'success',
        message: nextActive
          ? `${member.fullName} foi reativada e já pode acessar o portal.`
          : `${member.fullName} foi desativada${payload.authWarning ? ' (aviso: a sessão no Auth pode levar instantes para encerrar)' : ''}.`,
      });
      await loadAll(true);
    } catch (toggleError) {
      setFeedback({
        type: 'error',
        message:
          toggleError instanceof Error
            ? toggleError.message
            : 'Não foi possível atualizar o acesso.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const openEditor = (kind: 'invite' | 'admin', id: string, level: string | null, permissions: AdminPermissions) => {
    setEditor({
      kind,
      id,
      level: level === 'full' ? 'full' : 'custom',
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
        message: 'Selecione ao menos um módulo de acesso ou escolha Acesso total.',
      });
      return;
    }
    setBusyId(editor.id);
    try {
      const headers = await resolveAuthHeaders();
      const response = await fetch('/api/admin/admin_team_update_permissions', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetType: editor.kind,
          targetId: editor.id,
          accessLevel: editor.level,
          permissions: editor.level === 'custom' ? editor.permissions : undefined,
        }),
      });
      const payload = await readApiJsonSafe<{ error?: string }>(response);
      if (!response.ok) {
        throw new Error(
          extractApiErrorMessage(payload, 'Não foi possível salvar as permissões.'),
        );
      }
      setFeedback({ type: 'success', message: 'Permissões atualizadas com sucesso.' });
      setEditor(null);
      await loadAll(true);
    } catch (saveError) {
      setFeedback({
        type: 'error',
        message:
          saveError instanceof Error
            ? saveError.message
            : 'Não foi possível salvar as permissões.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const renderPermissionPicker = (
    level: 'full' | 'custom',
    permissions: AdminPermissions,
    onLevelChange: (level: 'full' | 'custom') => void,
    onToggle: (key: AdminPermissionKey) => void,
    idPrefix: string,
  ) => (
    <div className="space-y-2">
      <span className="block text-xs font-medium text-mq-white">Nível de acesso</span>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          aria-pressed={level === 'custom'}
          onClick={() => onLevelChange('custom')}
          className={`h-9 rounded-lg border px-2 text-xs font-semibold ${
            level === 'custom'
              ? 'border-mq-gold bg-mq-gold/15 text-mq-white'
              : 'border-mq-border bg-mq-black text-mq-muted'
          }`}
        >
          Personalizado
        </button>
        <button
          type="button"
          aria-pressed={level === 'full'}
          disabled={!isOwner}
          title={isOwner ? undefined : 'Acesso total é reservado à Proprietária'}
          onClick={() => onLevelChange('full')}
          className={`h-9 rounded-lg border px-2 text-xs font-semibold ${
            level === 'full'
              ? 'border-mq-gold bg-mq-gold/15 text-mq-white'
              : 'border-mq-border bg-mq-black text-mq-muted'
          } ${isOwner ? '' : 'cursor-not-allowed opacity-50'}`}
        >
          Acesso total
        </button>
      </div>
      {!isOwner && (
        <p className="text-[11px] text-mq-muted">
          O acesso total é reservado à Proprietária. Você pode conceder somente os módulos que já possui.
        </p>
      )}
      {level === 'custom' && (
        <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Módulos liberados">
          {ADMIN_PERMISSION_KEYS.map((key) => {
            const checked = permissions[key] === true;
            return (
              <label
                key={key}
                htmlFor={`${idPrefix}-${key}`}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                  checked
                    ? 'border-mq-gold/70 bg-mq-gold/10 text-mq-white'
                    : 'border-mq-border bg-mq-black text-mq-muted'
                }`}
              >
                <input
                  id={`${idPrefix}-${key}`}
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(key)}
                  className="h-3.5 w-3.5 shrink-0 accent-[#D4AF55]"
                />
                <span className="truncate">{ADMIN_PERMISSION_LABELS[key]}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );

  if (!canManage) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <div className="max-w-sm rounded-xl border border-mq-border bg-mq-charcoal p-5 text-center">
          <ShieldAlert size={28} className="mx-auto text-mq-gold" aria-hidden="true" />
          <h2 className="mt-3 text-sm font-semibold text-mq-white">Equipe sob gestão da Proprietária</h2>
          <p className="mt-2 text-xs leading-relaxed text-mq-muted">
            Somente a Proprietária, administradoras com acesso total ou administradoras com o módulo
            Equipe e Configurações liberado podem convidar e gerenciar permissões.
          </p>
        </div>
      </div>
    );
  }

  const pendingCount = invitations.filter((invite) => invite.status === 'pending').length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4 lg:p-5">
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
              mobilePane === 'create' ? 'bg-mq-gold text-mq-black' : 'text-mq-muted'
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
              mobilePane === 'list' ? 'bg-mq-gold text-mq-black' : 'text-mq-muted'
            }`}
          >
            Equipe e Convites ({invitations.length})
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-5 lg:flex ${
            mobilePane === 'create' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 items-center gap-2.5 border-b border-mq-border px-4 py-3">
            <UserPlus size={16} className="text-mq-gold" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                Convidar Nova Administradora
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                E-mail novo (que ainda não seja de cliente) gera conta no aceite, sem CPF obrigatório.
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
            <div className="mq-scroll-isolated min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
              {feedback && (
                <div
                  role="alert"
                  className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                    feedback.type === 'error'
                      ? 'border-red-400/50 bg-red-950/40 text-red-200'
                      : feedback.type === 'success'
                        ? 'border-mq-gold/60 bg-mq-gold/10 text-mq-white'
                        : 'border-mq-border bg-mq-black text-mq-white/90'
                  }`}
                >
                  {feedback.type === 'error' ? (
                    <AlertCircle size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={14} className="shrink-0 text-mq-gold" aria-hidden="true" />
                  )}
                  <span className="truncate">{feedback.message}</span>
                </div>
              )}

              {lastLink && (
                <div className="rounded-lg border border-mq-gold/50 bg-mq-black px-3 py-2.5">
                  <p className="text-xs font-semibold text-mq-white">
                    Convite {lastLink.code} {lastLink.emailSent ? 'enviado por e-mail' : 'criado sem envio de e-mail'}
                  </p>
                  <p className="mt-1 break-all font-mono text-[11px] leading-relaxed text-mq-gold">
                    {lastLink.link}
                  </p>
                  <button
                    type="button"
                    onClick={() => void copyText(lastLink.link, 'last-link')}
                    className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-gold/70 bg-mq-gold/10 px-3 text-[11px] font-semibold text-mq-white"
                  >
                    {copiedKey === 'last-link' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    {copiedKey === 'last-link' ? 'Link copiado' : 'Copiar link direto'}
                  </button>
                </div>
              )}

              <div>
                <label htmlFor="invite-fullname" className="block text-xs font-medium text-mq-white">
                  Nome completo da colaboradora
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
                <label htmlFor="invite-email" className="block text-xs font-medium text-mq-white">
                  E-mail corporativo
                </label>
                <input
                  id="invite-email"
                  type="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="colaboradora@estudio.com"
                  className="mt-1 h-9 w-full rounded-lg border border-mq-border bg-mq-black px-3 text-xs text-mq-white placeholder:text-mq-muted/60 focus:border-mq-gold focus:outline-none lg:h-10 lg:text-sm"
                />
                <p className="mt-1 text-[11px] leading-snug text-mq-muted">
                  Bloqueamos somente e-mails que já são de cliente ou de administradora ativa. Mesmo nome ou telefone de cliente não impede o convite.
                </p>
              </div>

              <div>
                <label htmlFor="invite-phone" className="block text-xs font-medium text-mq-white">
                  Telefone (opcional)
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
                  setPermissionDraft((prev) => ({ ...prev, [key]: !prev[key] })),
                'new-invite',
              )}

              <div>
                <span className="block text-xs font-medium text-mq-white">Validade do convite</span>
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {EXPIRATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.hours}
                      type="button"
                      aria-pressed={expiresInHours === opt.hours}
                      onClick={() => setExpiresInHours(opt.hours)}
                      className={`h-9 rounded-lg border px-2 text-xs font-semibold ${
                        expiresInHours === opt.hours
                          ? 'border-mq-gold bg-mq-gold text-mq-black'
                          : 'border-mq-border bg-mq-black text-mq-muted'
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
              disabled={submitting}
              className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-mq-gold px-4 text-sm font-semibold text-mq-black transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send size={15} aria-hidden="true" />
              {submitting ? 'Enviando convite...' : 'Criar e enviar convite'}
            </button>
          </form>
        </section>

        <section
          className={`min-h-0 flex-col overflow-hidden rounded-xl border border-mq-border bg-mq-charcoal lg:col-span-7 lg:flex ${
            mobilePane === 'list' ? 'flex' : 'hidden'
          }`}
        >
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-mq-border px-4 py-3">
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-mq-white lg:text-base">
                Equipe e Convites
              </h2>
              <p className="truncate text-[11px] text-mq-muted">
                {pendingCount} pendente(s) · {team.length} membro(s) na equipe
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAll(true)}
              disabled={loadingList}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-mq-border bg-mq-black px-2.5 text-[11px] font-semibold text-mq-white disabled:opacity-50"
            >
              <RefreshCw size={12} className={loadingList ? 'animate-spin' : ''} aria-hidden="true" />
              Atualizar
            </button>
          </header>

          <div className="mq-scroll-isolated min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
            <div>
              <h3 className="text-xs font-bold tracking-wide text-mq-white uppercase">Equipe atual</h3>
              <div className="mt-2 space-y-2">
                {team.map((member) => {
                  const isSelf = member.id === admin.id;
                  const isOwnerRow = member.role === 'owner';
                  const isEditing = editor?.kind === 'admin' && editor.id === member.id;
                  return (
                    <div key={member.id} className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-mq-white">
                            {member.fullName}
                            {isSelf ? <span className="ml-2 text-[11px] font-medium text-mq-gold">(você)</span> : null}
                          </p>
                          <p className="truncate text-xs text-mq-muted">
                            {member.email}
                            {member.phoneMasked ? ` · ${member.phoneMasked}` : ''}
                          </p>
                          <p className="mt-0.5 text-[11px] text-mq-gold">
                            {permissionSummary(member.accessLevel, member.permissions)}
                          </p>
                          <p className="text-[11px] text-mq-muted">
                            {member.isActive ? 'Acesso ativo' : 'Acesso desativado'} · desde {formatDateTimePt(member.createdAt)}
                          </p>
                        </div>
                        {!isOwnerRow && (
                          <div className="flex shrink-0 flex-wrap gap-1.5">
                            <button
                              type="button"
                              disabled={isSelf || busyId === member.id}
                              title={isSelf ? 'Você não pode alterar suas próprias permissões' : undefined}
                              onClick={() => openEditor('admin', member.id, member.accessLevel, member.permissions)}
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Pencil size={12} aria-hidden="true" />
                              Permissões
                            </button>
                            <button
                              type="button"
                              disabled={isSelf || busyId === member.id}
                              title={isSelf ? 'Você não pode desativar a si mesma' : undefined}
                              onClick={() => void handleToggleMember(member)}
                              className={`inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                                member.isActive
                                  ? 'border-red-400/60 bg-red-950/30 text-red-200'
                                  : 'border-emerald-400/60 bg-emerald-950/30 text-emerald-200'
                              }`}
                            >
                              <Ban size={12} aria-hidden="true" />
                              {member.isActive ? 'Desativar' : 'Ativar'}
                            </button>
                          </div>
                        )}
                      </div>
                      {isEditing && (
                        <div className="mt-3 space-y-2 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 py-3">
                          {renderPermissionPicker(
                            editor.level,
                            editor.permissions,
                            (level) => setEditor({ ...editor, level }),
                            (key) =>
                              setEditor({
                                ...editor,
                                permissions: { ...editor.permissions, [key]: !editor.permissions[key] },
                              }),
                            `admin-${member.id}`,
                          )}
                          <div className="flex gap-1.5 pt-1">
                            <button
                              type="button"
                              disabled={busyId === member.id}
                              onClick={() => void handleSaveEditor()}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-mq-gold px-3 text-[11px] font-bold text-mq-black disabled:opacity-50"
                            >
                              <Check size={12} aria-hidden="true" />
                              Salvar permissões
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditor(null)}
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-white"
                            >
                              <X size={12} aria-hidden="true" />
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {team.length === 0 && !loadingList && (
                  <p className="rounded-lg border border-mq-border bg-mq-black px-3 py-3 text-xs text-mq-muted">
                    Nenhum membro carregado ainda.
                  </p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold tracking-wide text-mq-white uppercase">Convites</h3>
              <div className="mt-2 space-y-2">
                {invitations.map((invite) => {
                  const statusMeta = STATUS_DISPLAY[invite.status] ?? {
                    label: invite.status,
                    className: 'text-mq-muted',
                  };
                  const isEditing = editor?.kind === 'invite' && editor.id === invite.id;
                  const isPending = invite.status === 'pending';
                  return (
                    <div key={invite.id} className="rounded-lg border border-mq-border bg-mq-black px-3 py-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-mq-white">
                            {invite.name}
                            <span className="ml-2 font-mono text-[11px] font-bold text-mq-gold">{invite.code || 'ADM-——'}</span>
                          </p>
                          <p className="truncate text-xs text-mq-muted">
                            {invite.email}
                            {invite.phoneMasked ? ` · ${invite.phoneMasked}` : ''}
                          </p>
                          <p className="mt-0.5 text-[11px] text-mq-gold">
                            {permissionSummary(invite.accessLevel, invite.permissions)}
                          </p>
                          <p className="text-[11px] text-mq-muted">
                            Criado em {formatDateTimePt(invite.createdAt)} · válido até {formatDateTimePt(invite.expiresAt)}
                            {invite.lastSentAt ? ` · último envio em ${formatDateTimePt(invite.lastSentAt)}` : ''}
                          </p>
                        </div>
                        <span className={`shrink-0 rounded-full border border-current px-2 py-0.5 text-[11px] font-bold ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                      </div>
                      {isPending && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() => openEditor('invite', invite.id, invite.accessLevel, invite.permissions)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-charcoal px-2.5 text-[11px] font-semibold text-mq-white disabled:opacity-50"
                          >
                            <Pencil size={12} aria-hidden="true" />
                            Editar permissões
                          </button>
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() => void handleResend(invite)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-gold/70 bg-mq-gold/10 px-2.5 text-[11px] font-semibold text-mq-white disabled:opacity-50"
                          >
                            <Send size={12} aria-hidden="true" />
                            Reenviar e copiar link
                          </button>
                          <button
                            type="button"
                            disabled={busyId === invite.id}
                            onClick={() => void handleRevoke(invite)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-red-400/60 bg-red-950/30 px-2.5 text-[11px] font-semibold text-red-200 disabled:opacity-50"
                          >
                            <Ban size={12} aria-hidden="true" />
                            Revogar
                          </button>
                        </div>
                      )}
                      {isEditing && (
                        <div className="mt-3 space-y-2 rounded-lg border border-mq-gold/50 bg-mq-charcoal px-3 py-3">
                          {renderPermissionPicker(
                            editor.level,
                            editor.permissions,
                            (level) => setEditor({ ...editor, level }),
                            (key) =>
                              setEditor({
                                ...editor,
                                permissions: { ...editor.permissions, [key]: !editor.permissions[key] },
                              }),
                            `invite-${invite.id}`,
                          )}
                          <div className="flex gap-1.5 pt-1">
                            <button
                              type="button"
                              disabled={busyId === invite.id}
                              onClick={() => void handleSaveEditor()}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-mq-gold px-3 text-[11px] font-bold text-mq-black disabled:opacity-50"
                            >
                              <Check size={12} aria-hidden="true" />
                              Salvar permissões
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditor(null)}
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-mq-border bg-mq-black px-3 text-[11px] font-semibold text-mq-white"
                            >
                              <X size={12} aria-hidden="true" />
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {invitations.length === 0 && !loadingList && (
                  <p className="rounded-lg border border-mq-border bg-mq-black px-3 py-3 text-xs text-mq-muted">
                    Nenhum convite criado ainda. Use o formulário ao lado para convidar a primeira administradora.
                  </p>
                )}
                {loadingList && (
                  <p className="rounded-lg border border-mq-border bg-mq-black px-3 py-3 text-xs text-mq-muted">
                    Carregando equipe e convites...
                  </p>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
