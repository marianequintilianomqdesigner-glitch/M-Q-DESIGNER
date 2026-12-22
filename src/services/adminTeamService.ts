import { apiFetch } from '../lib/apiFetch';
import { getSupabaseClient } from '../lib/supabase';
import {
  buildAuthenticatedHeaders,
  notifyIfAdminUnauthorized,
} from '../utils/adminAuthHeaders';
import { extractApiErrorMessage, readApiJsonSafe } from '../utils/apiError';
import {
  ALL_ADMIN_PERMISSIONS,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissions,
} from '../utils/adminPermissions';

export type InviteGenderCode = 'M' | 'F';

/** Mensagem oficial do bloqueio preventivo rigido (somente por e-mail). */
export const BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE =
  'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.';

export interface AdminInviteItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly email: string;
  readonly phoneMasked: string | null;
  readonly accessLevel: 'full' | 'custom' | string;
  readonly permissions: AdminPermissions;
  readonly status:
    | 'pending'
    | 'accepted'
    | 'cancelled'
    | 'expired'
    | 'revoked'
    | string;
  readonly expiresAt: string | null;
  readonly createdAt: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly lastSentAt: string | null;
  readonly gender?: InviteGenderCode | null;
  readonly resolvedGender?: InviteGenderCode;
  readonly roleLabel?: string | null;
  readonly autoCancelled?: boolean;
  readonly cancelledAt?: string | null;
  readonly cancellationReason?: string | null;
  readonly archivedAt?: string | null;
}

export interface TeamAdminMember {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phoneMasked: string | null;
  readonly role: 'owner' | 'admin' | string;
  readonly accessLevel: AdminAccessLevel | string | null;
  readonly permissions: AdminPermissions;
  readonly isActive: boolean;
  readonly accountStatus: string;
  readonly createdAt: string | null;
  readonly gender?: InviteGenderCode | null;
  readonly resolvedGender?: InviteGenderCode;
  readonly roleLabel?: string | null;
}

/** Resultado da pre-validacao instantanea de e-mail para convite. */
export interface InviteEmailCheckResult {
  readonly ok: boolean;
  readonly isBlocked: boolean;
  readonly canInvite: boolean;
  readonly message: string;
  readonly normalizedEmail: string;
  readonly profileRole: string | null;
  readonly isClientEmail: boolean;
  readonly initialStatus: string;
  readonly hasPendingInvite: boolean;
  readonly pendingInviteCount: number;
  readonly pendingExpiresAt: string | null;
  readonly pendingInviteCode: string | null;
  readonly lastSentAt: string | null;
  readonly duplicates: readonly Record<string, unknown>[];
  readonly nextAction: {
    readonly action: string;
    readonly label: string;
    readonly url: string | null;
  };
}

export interface AdminTeamListPayload {
  readonly team: TeamAdminMember[];
  readonly invites: AdminInviteItem[];
}

export interface CreateAdminInviteInput {
  readonly invitedName: string;
  readonly invitedEmail: string;
  readonly invitedPhone?: string | null;
  readonly accessLevel: 'full' | 'custom';
  readonly permissions?: AdminPermissions;
  readonly expiresInHours?: number;
}

export interface CreateAdminInviteResult {
  readonly created: boolean;
  readonly emailSent: boolean;
  readonly warning: string | null;
  readonly inviteLink: string;
  readonly invite: AdminInviteItem;
}

export interface ResendAdminInviteResult {
  readonly emailSent: boolean;
  readonly warning: string | null;
  readonly inviteLink: string;
  readonly invite: {
    readonly id: string;
    readonly code: string;
    readonly status: string;
    readonly expiresAt: string | null;
  };
}

export interface ValidatedAdminInvitePayload {
  readonly valid: boolean;
  readonly reason?: string;
  readonly error?: string;
  readonly invite?: {
    readonly code: string;
    readonly name: string;
    readonly email: string;
    readonly phone: string | null;
    readonly accessLevel: string;
    readonly permissions: AdminPermissions;
    readonly expiresAt: string | null;
    readonly gender?: InviteGenderCode | null;
    readonly resolvedGender?: InviteGenderCode;
    readonly roleLabel?: string | null;
  };
}

export interface AcceptAdminInviteInput {
  readonly token: string;
  readonly password: string;
  readonly phone?: string | null;
  readonly fullName?: string | null;
}

export interface AcceptAdminInviteResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly admin?: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly role: string;
    readonly accessLevel: string;
  };
}

export const ADMIN_TEAM_API_ROUTES = {
  list: '/api/admin/admin_team_list',
  checkEmail: '/api/admin/admin_invite_check_email',
  createAndSend: '/api/admin/admin_invite_create_and_send',
  resend: '/api/admin/admin_invite_resend',
  revoke: '/api/admin/admin_invite_revoke',
  updatePermissions: '/api/admin/admin_team_update_permissions',
  toggleStatus: '/api/admin/admin_team_toggle_status',
  validatePublic: '/api/admin/admin_invite_validate',
  acceptPublic: '/api/admin/admin_invite_accept',
} as const;

// Store determinístico para preview local (DEV sem Supabase configurado)
let previewInviteCounter = 1003;
const previewKnownClientEmails = new Set<string>([
  'camila@cliente.com',
  'beatriz.o@email.com',
  'larissa.m@email.com',
]);

const previewTeamStore: {
  team: TeamAdminMember[];
  invites: AdminInviteItem[];
} = {
  team: [
    {
      id: 'preview-owner-id',
      fullName: 'Mariane Quintiliano',
      email: 'mariane@mqdesigner.com',
      phoneMasked: '(69) *****-6777',
      role: 'owner',
      accessLevel: 'owner',
      permissions: { ...ALL_ADMIN_PERMISSIONS },
      isActive: true,
      accountStatus: 'active',
      createdAt: '2026-01-10T14:00:00.000Z',
      gender: 'F',
      resolvedGender: 'F',
      roleLabel: 'Proprietaria',
    },
    {
      id: 'preview-admin-2',
      fullName: 'Weslei Silva',
      email: 'weslei.equipe@mqdesigner.com',
      phoneMasked: '(69) *****-8841',
      role: 'admin',
      accessLevel: 'custom',
      permissions: normalizeAdminPermissions('custom', {
        dashboard: true,
        appointments: true,
        clients: true,
        notifications: true,
      }),
      isActive: true,
      accountStatus: 'active',
      createdAt: '2026-11-18T12:30:00.000Z',
      gender: 'M',
      resolvedGender: 'M',
      roleLabel: 'Administrador',
    },
  ],
  invites: [
    {
      id: 'preview-invite-1001',
      code: 'ADM-1001',
      name: 'Beatriz Oliveira',
      email: 'beatriz.admin@mqdesigner.com',
      phoneMasked: '(69) *****-4321',
      accessLevel: 'custom',
      permissions: normalizeAdminPermissions('custom', {
        dashboard: true,
        appointments: true,
        clients: true,
      }),
      status: 'pending',
      expiresAt: new Date(Date.now() + 44 * 3600_000).toISOString(),
      createdAt: new Date(Date.now() - 4 * 3600_000).toISOString(),
      acceptedAt: null,
      revokedAt: null,
      lastSentAt: new Date(Date.now() - 4 * 3600_000).toISOString(),
      gender: 'F',
      resolvedGender: 'F',
      roleLabel: 'Administradora',
    },
    {
      id: 'preview-invite-1002',
      code: 'ADM-1002',
      name: 'Weslei Silva',
      email: 'weslei.equipe@mqdesigner.com',
      phoneMasked: '(69) *****-8841',
      accessLevel: 'custom',
      permissions: normalizeAdminPermissions('custom', {
        dashboard: true,
        appointments: true,
        clients: true,
        notifications: true,
      }),
      status: 'accepted',
      expiresAt: new Date(Date.now() + 20 * 3600_000).toISOString(),
      createdAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
      acceptedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      revokedAt: null,
      lastSentAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
      gender: 'M',
      resolvedGender: 'M',
      roleLabel: 'Administrador',
    },
    {
      id: 'preview-invite-1003',
      code: 'ADM-1003',
      name: 'Lucas Ferreira',
      email: 'lucas.convite@mqdesigner.com',
      phoneMasked: '(69) *****-3190',
      accessLevel: 'custom',
      permissions: normalizeAdminPermissions('custom', {
        dashboard: true,
        cash_flow: true,
      }),
      status: 'cancelled',
      autoCancelled: true,
      cancelledAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      cancellationReason: 'Cancelado automaticamente por expiração do prazo',
      expiresAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      createdAt: new Date(Date.now() - 51 * 3600_000).toISOString(),
      acceptedAt: null,
      revokedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      lastSentAt: new Date(Date.now() - 51 * 3600_000).toISOString(),
      gender: 'M',
      resolvedGender: 'M',
      roleLabel: 'Administrador',
    },
  ],
};

function isDevPreview(sessionToken?: string | null): boolean {
  return Boolean(import.meta.env.DEV) && !getSupabaseClient() && !sessionToken;
}

function maskPreviewPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return null;
  const last4 = digits.slice(-4);
  const ddd = digits.length >= 10 ? digits.slice(0, 2) : '69';
  return `(${ddd}) *****-${last4}`;
}

export async function fetchAdminTeamAndInvites(
  sessionToken?: string | null,
): Promise<AdminTeamListPayload> {
  if (isDevPreview(sessionToken)) {
    return {
      team: previewTeamStore.team.map((m) => ({
        ...m,
        permissions: { ...m.permissions },
      })),
      invites: previewTeamStore.invites.map((i) => ({
        ...i,
        permissions: { ...i.permissions },
      })),
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, false);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.list, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<
    Partial<AdminTeamListPayload> & { error?: unknown }
  >(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível carregar a equipe e os convites.',
      ),
    );
  }
  return {
    team: Array.isArray(payload.team) ? payload.team : [],
    invites: Array.isArray(payload.invites) ? payload.invites : [],
  };
}

function previewEmailCheck(normalizedEmail: string): InviteEmailCheckResult {
  const base = {
    normalizedEmail,
    lastSentAt: null,
    duplicates: [] as readonly Record<string, unknown>[],
  };
  if (previewKnownClientEmails.has(normalizedEmail)) {
    return {
      ...base,
      ok: false,
      isBlocked: true,
      canInvite: false,
      message: BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE,
      profileRole: 'client',
      isClientEmail: true,
      initialStatus: 'blocked_client_email',
      hasPendingInvite: false,
      pendingInviteCount: 0,
      pendingExpiresAt: null,
      pendingInviteCode: null,
      nextAction: { action: 'none', label: 'Usar outro e-mail', url: null },
    };
  }
  const teamMember = previewTeamStore.team.find(
    (m) => m.email.toLowerCase() === normalizedEmail && m.isActive,
  );
  if (teamMember) {
    return {
      ...base,
      ok: false,
      isBlocked: true,
      canInvite: false,
      message:
        'Este e-mail ja esta cadastrado como equipe. Para liberar um novo convite, use outro e-mail.',
      profileRole: teamMember.role,
      isClientEmail: false,
      initialStatus: 'existing_team_profile',
      hasPendingInvite: false,
      pendingInviteCount: 0,
      pendingExpiresAt: null,
      pendingInviteCode: null,
      nextAction: {
        action: 'none',
        label: 'E-mail ja cadastrado como equipe',
        url: null,
      },
    };
  }
  const pending = previewTeamStore.invites.find(
    (i) => i.email.toLowerCase() === normalizedEmail && i.status === 'pending',
  );
  if (pending) {
    return {
      ...base,
      ok: false,
      isBlocked: true,
      canInvite: true,
      message: `Ja existe um convite pendente ativo para este e-mail (codigo ${pending.code}). Voce pode reenviar ou editar o convite existente em vez de criar um novo.`,
      profileRole: null,
      isClientEmail: false,
      initialStatus: 'blocked_pending_duplicate',
      hasPendingInvite: true,
      pendingInviteCount: 1,
      pendingExpiresAt: pending.expiresAt,
      pendingInviteCode: pending.code,
      lastSentAt: pending.lastSentAt,
      nextAction: { action: 'resend_invite', label: 'Reenviar convite', url: null },
    };
  }
  const accepted = previewTeamStore.invites.find(
    (i) => i.email.toLowerCase() === normalizedEmail && i.status === 'accepted',
  );
  if (accepted) {
    return {
      ...base,
      ok: false,
      isBlocked: true,
      canInvite: false,
      message:
        'Este e-mail ja aceitou um convite de administrador anteriormente. Use outro e-mail para um novo membro da equipe.',
      profileRole: null,
      isClientEmail: false,
      initialStatus: 'blocked_accepted_duplicate',
      hasPendingInvite: false,
      pendingInviteCount: 0,
      pendingExpiresAt: null,
      pendingInviteCode: null,
      nextAction: {
        action: 'none',
        label: 'E-mail ja cadastrado como administrador',
        url: null,
      },
    };
  }
  return {
    ...base,
    ok: true,
    isBlocked: false,
    canInvite: true,
    message: 'E-mail liberado. Pode criar o convite de administrador.',
    profileRole: null,
    isClientEmail: false,
    initialStatus: 'clean',
    hasPendingInvite: false,
    pendingInviteCount: 0,
    pendingExpiresAt: null,
    pendingInviteCode: null,
    nextAction: { action: 'create_invite', label: 'Criar convite', url: null },
  };
}

/**
 * Pre-validacao instantanea do e-mail de convite (bloqueio somente por
 * e-mail, antes de criar convite, gerar link ou enviar e-mail).
 */
export async function checkAdminInviteEmail(
  email: string,
  sessionToken?: string | null,
): Promise<InviteEmailCheckResult> {
  const normalizedEmail = email.trim().toLowerCase();
  if (isDevPreview(sessionToken)) {
    return previewEmailCheck(normalizedEmail);
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.checkEmail, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ invitedEmail: normalizedEmail }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<
    Partial<InviteEmailCheckResult> & { error?: unknown }
  >(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(
        payload,
        'Não foi possível verificar o e-mail agora.',
      ),
    );
  }
  return {
    ok: payload.ok === true,
    isBlocked: payload.isBlocked === true,
    canInvite: payload.canInvite === true,
    message: typeof payload.message === 'string' ? payload.message : '',
    normalizedEmail:
      typeof payload.normalizedEmail === 'string'
        ? payload.normalizedEmail
        : normalizedEmail,
    profileRole: payload.profileRole ?? null,
    isClientEmail: payload.isClientEmail === true,
    initialStatus:
      typeof payload.initialStatus === 'string' ? payload.initialStatus : '',
    hasPendingInvite: payload.hasPendingInvite === true,
    pendingInviteCount:
      typeof payload.pendingInviteCount === 'number'
        ? payload.pendingInviteCount
        : 0,
    pendingExpiresAt: payload.pendingExpiresAt ?? null,
    pendingInviteCode: payload.pendingInviteCode ?? null,
    lastSentAt: payload.lastSentAt ?? null,
    duplicates: Array.isArray(payload.duplicates) ? payload.duplicates : [],
    nextAction: payload.nextAction ?? {
      action: 'none',
      label: '',
      url: null,
    },
  };
}

export async function createAndSendAdminInvite(
  input: CreateAdminInviteInput,
  sessionToken?: string | null,
): Promise<CreateAdminInviteResult> {
  if (isDevPreview(sessionToken)) {
    const normalizedEmail = input.invitedEmail.trim().toLowerCase();
    if (previewKnownClientEmails.has(normalizedEmail)) {
      throw new Error(BLOCKED_CLIENT_INVITE_EMAIL_MESSAGE);
    }
    if (
      previewTeamStore.team.some(
        (m) => m.email.toLowerCase() === normalizedEmail && m.isActive,
      )
    ) {
      throw new Error('Este e-mail já pertence a um administrador ativo.');
    }
    const pendingPreview = previewTeamStore.invites.find(
      (item) =>
        item.email.toLowerCase() === normalizedEmail && item.status === 'pending',
    );
    if (pendingPreview) {
      throw new Error(
        `Ja existe um convite pendente ativo para este e-mail (codigo ${pendingPreview.code}). Reenvie ou edite o convite existente em vez de criar um novo.`,
      );
    }

    const code = `ADM-${previewInviteCounter}`;
    previewInviteCounter += 1;
    const now = new Date();
    const expiresInHours = input.expiresInHours ?? 48;
    const expiresAt = new Date(
      now.getTime() + expiresInHours * 3600_000,
    ).toISOString();
    const normalizedPermissions = normalizeAdminPermissions(
      input.accessLevel,
      input.permissions ?? null,
    );

    // Revoga pendentes anteriores do mesmo e-mail
    previewTeamStore.invites = previewTeamStore.invites.map((item) =>
      item.email.toLowerCase() === normalizedEmail && item.status === 'pending'
        ? { ...item, status: 'revoked', revokedAt: now.toISOString() }
        : item,
    );

    const createdInvite: AdminInviteItem = {
      id: `preview-invite-${code.toLowerCase()}`,
      code,
      name: input.invitedName.trim(),
      email: normalizedEmail,
      phoneMasked: maskPreviewPhone(input.invitedPhone),
      accessLevel: input.accessLevel,
      permissions: normalizedPermissions,
      status: 'pending',
      expiresAt,
      createdAt: now.toISOString(),
      acceptedAt: null,
      revokedAt: null,
      lastSentAt: now.toISOString(),
    };
    previewTeamStore.invites = [createdInvite, ...previewTeamStore.invites];
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://local';
    return {
      created: true,
      emailSent: true,
      warning: null,
      inviteLink: `${origin}/aceitar-convite-admin?token=preview-admin-invite`,
      invite: createdInvite,
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.createAndSend, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      invitedName: input.invitedName,
      invitedEmail: input.invitedEmail,
      invitedPhone: input.invitedPhone || null,
      accessLevel: input.accessLevel,
      permissions: input.accessLevel === 'custom' ? input.permissions : undefined,
      expiresInHours: input.expiresInHours ?? 48,
    }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    ok?: boolean;
    created?: boolean;
    emailSent?: boolean;
    warning?: string | null;
    inviteLink?: string;
    invite?: AdminInviteItem;
    error?: unknown;
  }>(response);
  if (!response.ok || !payload.invite) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível criar o convite.'),
    );
  }
  return {
    created: payload.created !== false,
    emailSent: payload.emailSent === true,
    warning: typeof payload.warning === 'string' ? payload.warning : null,
    inviteLink: typeof payload.inviteLink === 'string' ? payload.inviteLink : '',
    invite: payload.invite,
  };
}

export async function resendAdminInvite(
  inviteId: string,
  sessionToken?: string | null,
): Promise<ResendAdminInviteResult> {
  if (isDevPreview(sessionToken)) {
    const found = previewTeamStore.invites.find((item) => item.id === inviteId);
    if (!found) {
      throw new Error('Convite não encontrado.');
    }
    const nextExpiry = new Date(Date.now() + 48 * 3600_000).toISOString();
    const nowIso = new Date().toISOString();
    previewTeamStore.invites = previewTeamStore.invites.map((item) =>
      item.id === inviteId
        ? { ...item, expiresAt: nextExpiry, lastSentAt: nowIso, status: 'pending' }
        : item,
    );
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://local';
    return {
      emailSent: true,
      warning: null,
      inviteLink: `${origin}/aceitar-convite-admin?token=preview-admin-invite`,
      invite: {
        id: found.id,
        code: found.code,
        status: 'pending',
        expiresAt: nextExpiry,
      },
    };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.resend, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ inviteId }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    emailSent?: boolean;
    warning?: string | null;
    inviteLink?: string;
    invite?: {
      id: string;
      code: string;
      status: string;
      expiresAt: string | null;
    };
    error?: unknown;
  }>(response);
  if (!response.ok || !payload.invite) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível reenviar o convite.'),
    );
  }
  return {
    emailSent: payload.emailSent === true,
    warning: typeof payload.warning === 'string' ? payload.warning : null,
    inviteLink: typeof payload.inviteLink === 'string' ? payload.inviteLink : '',
    invite: payload.invite,
  };
}

export async function revokeAdminInvite(
  inviteId: string,
  sessionToken?: string | null,
): Promise<void> {
  if (isDevPreview(sessionToken)) {
    const nowIso = new Date().toISOString();
    previewTeamStore.invites = previewTeamStore.invites.map((item) =>
      item.id === inviteId
        ? { ...item, status: 'revoked', revokedAt: nowIso }
        : item,
    );
    return;
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.revoke, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ inviteId }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{ error?: unknown }>(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível revogar o convite.'),
    );
  }
}

export async function updateAdminOrInvitePermissions(
  params: {
    readonly targetType: 'invite' | 'admin';
    readonly targetId: string;
    readonly accessLevel: 'full' | 'custom';
    readonly permissions?: AdminPermissions;
  },
  sessionToken?: string | null,
): Promise<void> {
  if (isDevPreview(sessionToken)) {
    const normalized = normalizeAdminPermissions(
      params.accessLevel,
      params.permissions ?? null,
    );
    if (params.targetType === 'invite') {
      previewTeamStore.invites = previewTeamStore.invites.map((item) =>
        item.id === params.targetId
          ? { ...item, accessLevel: params.accessLevel, permissions: normalized }
          : item,
      );
    } else {
      previewTeamStore.team = previewTeamStore.team.map((member) =>
        member.id === params.targetId && member.role !== 'owner'
          ? { ...member, accessLevel: params.accessLevel, permissions: normalized }
          : member,
      );
    }
    return;
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.updatePermissions, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      targetType: params.targetType,
      targetId: params.targetId,
      accessLevel: params.accessLevel,
      permissions:
        params.accessLevel === 'custom' ? params.permissions : undefined,
    }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{ error?: unknown }>(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível salvar as permissões.'),
    );
  }
}

export async function toggleAdminTeamMemberStatus(
  params: { readonly memberId: string; readonly active: boolean },
  sessionToken?: string | null,
): Promise<{ readonly authWarning: string | null }> {
  if (isDevPreview(sessionToken)) {
    previewTeamStore.team = previewTeamStore.team.map((member) =>
      member.id === params.memberId && member.role !== 'owner'
        ? {
            ...member,
            isActive: params.active,
            accountStatus: params.active ? 'active' : 'suspended',
          }
        : member,
    );
    return { authWarning: null };
  }

  const headers = await buildAuthenticatedHeaders(sessionToken, true);
  const response = await apiFetch(ADMIN_TEAM_API_ROUTES.toggleStatus, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({
      memberId: params.memberId,
      active: params.active,
    }),
  });
  notifyIfAdminUnauthorized(response);
  const payload = await readApiJsonSafe<{
    authWarning?: string | null;
    error?: unknown;
  }>(response);
  if (!response.ok) {
    throw new Error(
      extractApiErrorMessage(payload, 'Não foi possível atualizar o acesso.'),
    );
  }
  return {
    authWarning:
      typeof payload.authWarning === 'string' ? payload.authWarning : null,
  };
}

/** Validação pública do token de convite administrativo (sem Bearer). */
export async function validatePublicAdminInviteToken(
  token: string,
): Promise<ValidatedAdminInvitePayload> {
  const response = await fetch(
    `${ADMIN_TEAM_API_ROUTES.validatePublic}?token=${encodeURIComponent(token)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
  );
  const data = await readApiJsonSafe<{
    valid?: boolean;
    reason?: string;
    error?: string;
    invite?: {
      code?: string;
      name?: string;
      email?: string;
      phone?: string | null;
      accessLevel?: string;
      permissions?: AdminPermissions;
      expiresAt?: string | null;
      gender?: InviteGenderCode | null;
      resolvedGender?: InviteGenderCode;
      roleLabel?: string | null;
    };
  }>(response);

  if (!response.ok || !data.valid || !data.invite) {
    return {
      valid: false,
      reason: data.reason,
      error: extractApiErrorMessage(
        data,
        'Este link de convite não é válido. Solicite um novo convite à proprietária.',
      ),
    };
  }

  const accessLevel = data.invite.accessLevel ?? 'custom';
  return {
    valid: true,
    invite: {
      code: data.invite.code ?? '',
      name: data.invite.name ?? '',
      email: data.invite.email ?? '',
      phone: data.invite.phone ?? null,
      accessLevel,
      permissions: normalizeAdminPermissions(
        accessLevel,
        data.invite.permissions ?? null,
      ),
      expiresAt: data.invite.expiresAt ?? null,
      gender: data.invite.gender ?? null,
      resolvedGender: data.invite.resolvedGender,
      roleLabel: data.invite.roleLabel ?? null,
    },
  };
}

/** Aceite público do convite administrativo (cria conta já confirmada no servidor). */
export async function acceptPublicAdminInvite(
  input: AcceptAdminInviteInput,
): Promise<AcceptAdminInviteResult> {
  const response = await fetch(ADMIN_TEAM_API_ROUTES.acceptPublic, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      token: input.token,
      password: input.password,
      phone: input.phone || null,
      fullName: input.fullName || undefined,
    }),
  });
  const data = await readApiJsonSafe<{
    ok?: boolean;
    message?: string;
    admin?: {
      id: string;
      email: string;
      fullName: string;
      role: string;
      accessLevel: string;
    };
    error?: unknown;
  }>(response);

  if (!response.ok || data.ok !== true) {
    throw new Error(
      extractApiErrorMessage(
        data,
        'Não foi possível concluir o cadastro administrativo.',
      ),
    );
  }

  return {
    ok: true,
    message: data.message,
    admin: data.admin,
  };
}
