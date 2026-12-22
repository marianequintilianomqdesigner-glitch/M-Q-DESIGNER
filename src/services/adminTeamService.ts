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

export interface AdminInviteItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly email: string;
  readonly phoneMasked: string | null;
  readonly accessLevel: 'full' | 'custom' | string;
  readonly permissions: AdminPermissions;
  readonly status: 'pending' | 'accepted' | 'expired' | 'revoked' | string;
  readonly expiresAt: string | null;
  readonly createdAt: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly lastSentAt: string | null;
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
    },
    {
      id: 'preview-admin-2',
      fullName: 'Amanda Souza',
      email: 'amanda.equipe@mqdesigner.com',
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
    },
    {
      id: 'preview-invite-1002',
      code: 'ADM-1002',
      name: 'Amanda Souza',
      email: 'amanda.equipe@mqdesigner.com',
      phoneMasked: '(69) *****-8841',
      accessLevel: 'custom',
      permissions: normalizeAdminPermissions('custom', {
        dashboard: true,
        appointments: true,
        clients: true,
        notifications: true,
      }),
      status: 'accepted',
      expiresAt: '2026-11-20T12:30:00.000Z',
      createdAt: '2026-11-18T12:00:00.000Z',
      acceptedAt: '2026-11-18T12:30:00.000Z',
      revokedAt: null,
      lastSentAt: '2026-11-18T12:00:00.000Z',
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

export async function createAndSendAdminInvite(
  input: CreateAdminInviteInput,
  sessionToken?: string | null,
): Promise<CreateAdminInviteResult> {
  if (isDevPreview(sessionToken)) {
    const normalizedEmail = input.invitedEmail.trim().toLowerCase();
    if (previewKnownClientEmails.has(normalizedEmail)) {
      throw new Error(
        'Este e-mail já pertence a uma conta de cliente. Utilize um e-mail exclusivo para convidar como administrador.',
      );
    }
    if (
      previewTeamStore.team.some(
        (m) => m.email.toLowerCase() === normalizedEmail && m.isActive,
      )
    ) {
      throw new Error('Este e-mail já pertence a um administrador ativo.');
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
