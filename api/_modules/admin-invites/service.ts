import { createHash, randomBytes } from 'node:crypto';
import {
  maskPhoneDisplay,
  stripDigits,
  validatePasswordStrength,
} from '../../../src/utils/validators.ts';
import {
  extractRequestIp,
  getAdminPortalSlug,
  getAppBaseUrl,
} from '../../../server/lib/adminAuth.ts';
import { getSupabaseAdmin } from '../../../server/lib/supabaseAdmin.ts';
import type { Json } from '../../../src/types/database.ts';
import {
  canManageTeam,
  effectiveAdminAccessLevel,
  effectiveAdminPermissions,
  normalizeAdminPermissions,
  type AdminAccessLevel,
  type AdminPermissions,
} from '../../../src/types/adminPermissions.ts';
import { sendAdminInviteEmail } from './email.ts';
import type { TeamActorProfile } from './permissions.ts';
import {
  administratorLabel,
  inferGenderFromName,
  normalizeGenderCode,
  resolveGender,
  roleLabelFor,
  type GenderCode,
} from '../../_utils/genderLabels.ts';

/**
 * Mensagem oficial do bloqueio preventivo rigido (somente por e-mail).
 * Nenhuma tentativa bloqueada cria convite, link ou e-mail.
 */
export const BLOCKED_CLIENT_EMAIL_MESSAGE =
  'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.';

export class AdminInviteServiceError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AdminInviteServiceError';
    this.status = status;
  }
}

type HeaderMap = Record<string, string | string[] | undefined>;

interface InvitePreview {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  readonly accessLevel: string;
  readonly permissions: AdminPermissions;
  readonly expiresAt: string | null;
  readonly gender: GenderCode | null;
  readonly resolvedGender: GenderCode;
  readonly roleLabel: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function strValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function sha256Hex(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Telefones placeholder internos (convite sem telefone informado). */
function realPhoneOrNull(raw: unknown): string | null {
  const digits = stripDigits(strValue(raw));
  if (!digits || /^0{6}\d+$/.test(digits)) return null;
  return digits;
}

function placeholderPhoneForCode(code: string): string {
  const digits = code.replace(/\D/g, '');
  return `000000${digits || '0000'}`;
}

function requireSupabaseAdmin() {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    throw new AdminInviteServiceError(
      503,
      'Serviço administrativo não configurado no servidor.',
    );
  }
  return supabaseAdmin;
}

function mapRpcError(error: { readonly code?: string; readonly message?: string }): AdminInviteServiceError {
  const message = error?.message?.trim() || 'Não foi possível concluir a operação.';
  switch (error?.code) {
    case '42501':
      return new AdminInviteServiceError(403, message);
    case '23505':
      return new AdminInviteServiceError(409, message);
    case '22023':
      return new AdminInviteServiceError(400, message);
    case 'P0002':
      return new AdminInviteServiceError(404, message);
    case '28000':
      return new AdminInviteServiceError(401, message);
    default:
      return new AdminInviteServiceError(500, message);
  }
}

async function audit(
  userId: string | null,
  action: string,
  details: Record<string, unknown>,
  headers: HeaderMap,
): Promise<void> {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) return;
    await supabaseAdmin.from('audit_logs').insert({
      user_id: userId,
      action,
      resource: 'admin_invitations',
      details: details as unknown as Json,
      ip_address: extractRequestIp(headers ?? {}),
    });
  } catch {
    // Auditoria nunca bloqueia a operacao principal.
  }
}

function buildInviteLink(
  headers: HeaderMap,
  token: string,
): { readonly link: string; readonly baseUrl: string } {
  const hostHeader = headers?.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = headers?.['x-forwarded-proto'];
  const protocol =
    typeof protoHeader === 'string'
      ? protoHeader.split(',')[0]?.trim() || 'https'
      : 'http';
  const baseUrl = getAppBaseUrl(host, protocol);
  const slug = getAdminPortalSlug();
  const path = slug ? `/${slug}/aceitar-convite` : '/aceitar-convite';
  return {
    link: `${baseUrl}${path}?token=${encodeURIComponent(token)}`,
    baseUrl,
  };
}

function toInvitePreview(row: Record<string, unknown>): InvitePreview {
  const accessLevel = strValue(row.access_level) || 'custom';
  const name = strValue(row.invited_name ?? row.full_name);
  const explicitGender = normalizeGenderCode(
    row.invited_gender ?? row.resolved_gender ?? row.gender,
  );
  const resolvedGender = resolveGender(explicitGender, name);
  const roleLabel =
    strValue(row.role_label) || administratorLabel(resolvedGender);
  return {
    id: strValue(row.id),
    code: strValue(row.invite_code),
    name,
    email: strValue(row.invited_email ?? row.email),
    phone: realPhoneOrNull(row.invited_phone ?? row.phone),
    accessLevel,
    permissions: normalizeAdminPermissions(
      accessLevel,
      (row.permissions as Record<string, unknown> | null) ?? null,
    ),
    expiresAt: (row.expires_at as string | null) ?? null,
    gender: explicitGender,
    resolvedGender,
    roleLabel,
  };
}

export interface CreateInviteInput {
  readonly invitedName: string;
  readonly invitedEmail: string;
  readonly invitedPhone: string | null;
  readonly accessLevel: string;
  readonly permissions: Record<string, unknown> | null;
  readonly expiresInHours: number;
}

export interface TeamInviteEmailCheckResult {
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

/**
 * Pre-validacao instantanea do e-mail antes de criar convite, gerar link
 * ou enviar e-mail. Bloqueio somente pelo e-mail: mesmo nome/telefone de
 * um cliente continua permitido.
 */
export async function checkTeamInviteEmail(
  actor: TeamActorProfile,
  email: string,
): Promise<TeamInviteEmailCheckResult> {
  if (
    !canManageTeam(actor.role, actor.admin_access_level, actor.admin_permissions)
  ) {
    throw new AdminInviteServiceError(
      403,
      'Você não possui permissão para gerenciar a equipe.',
    );
  }
  const normalizedEmail = email.trim().toLowerCase();
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'admin_check_team_invite_email',
    { p_email: normalizedEmail },
  );
  if (error) throw mapRpcError(error);
  const rec = asRecord(data);
  const nextAction = asRecord(rec.next_action);
  return {
    ok: rec.ok === true,
    isBlocked: rec.is_blocked === true,
    canInvite: rec.can_invite === true,
    message: strValue(rec.message),
    normalizedEmail: strValue(rec.normalized_email) || normalizedEmail,
    profileRole: (rec.profile_role as string | null) ?? null,
    isClientEmail: rec.is_client_email === true,
    initialStatus: strValue(rec.initial_status),
    hasPendingInvite: rec.has_pending_invite === true,
    pendingInviteCount:
      typeof rec.pending_invite_count === 'number'
        ? rec.pending_invite_count
        : 0,
    pendingExpiresAt: (rec.pending_expires_at as string | null) ?? null,
    pendingInviteCode: (rec.pending_invite_code as string | null) ?? null,
    lastSentAt: (rec.last_sent_at as string | null) ?? null,
    duplicates: Array.isArray(rec.duplicates)
      ? (rec.duplicates as Record<string, unknown>[])
      : [],
    nextAction: {
      action: strValue(nextAction.action) || 'none',
      label: strValue(nextAction.label),
      url: (nextAction.url as string | null) ?? null,
    },
  };
}

/**
 * Cria o convite via RPC oficial, monta o link direto e dispara o
 * e-mail pelo Gmail existente. Se o e-mail falhar, o convite permanece
 * valido e o link copiavel e devolvido no fallback.
 */
export async function createAndSendTeamInvite(
  actor: TeamActorProfile,
  input: CreateInviteInput,
  headers: HeaderMap,
) {
  const supabaseAdmin = requireSupabaseAdmin();

  // BLOQUEIO PREVENTIVO RIGIDO: nenhum convite/link/e-mail nasce daqui
  // para e-mail ja cadastrado como cliente (regra somente pelo e-mail).
  const preCheck = await checkTeamInviteEmail(actor, input.invitedEmail);
  if (preCheck.isClientEmail) {
    await audit(
      actor.id,
      'admin_team_invite_blocked_client_email',
      {
        invited_email: preCheck.normalizedEmail,
        initial_status: preCheck.initialStatus,
        profile_role: preCheck.profileRole,
      },
      headers,
    );
    throw new AdminInviteServiceError(409, BLOCKED_CLIENT_EMAIL_MESSAGE);
  }
  if (
    preCheck.initialStatus === 'blocked_pending_duplicate' ||
    preCheck.initialStatus === 'blocked_accepted_duplicate' ||
    preCheck.initialStatus === 'existing_team_profile'
  ) {
    throw new AdminInviteServiceError(
      409,
      preCheck.message || 'Este e-mail nao pode receber um novo convite agora.',
    );
  }
  const { data, error } = await supabaseAdmin.rpc('admin_create_team_invite', {
    p_actor_id: actor.id,
    p_invited_name: input.invitedName,
    p_invited_email: input.invitedEmail,
    p_invited_phone: input.invitedPhone,
    p_access_level: input.accessLevel,
    p_permissions: input.permissions as never,
    p_expires_in_hours: input.expiresInHours,
  });
  if (error) throw mapRpcError(error);

  const created = asRecord(data);
  const token = strValue(created.token);
  const preview = toInvitePreview(created);
  const { link, baseUrl } = buildInviteLink(headers, token);
  const hours = Math.max(
    1,
    Math.min(input.expiresInHours || 48, 168),
  );

  const mail = await sendAdminInviteEmail({
    to: preview.email,
    invitedName: preview.name,
    inviteCode: preview.code,
    expiresInHours: hours,
    inviteLink: link,
    baseUrl,
    gender: preview.resolvedGender,
    roleLabel: preview.roleLabel,
  });

  await audit(
    actor.id,
    'admin_team_invite_created',
    {
      invitation_id: preview.id,
      invite_code: preview.code,
      invited_email: preview.email,
      access_level: preview.accessLevel,
      email_sent: mail.sent,
    },
    headers,
  );

  return {
    created: true as const,
    emailSent: mail.sent,
    warning: mail.sent
      ? null
      : 'Convite criado, mas o e-mail não pôde ser enviado agora. Copie o link direto abaixo e entregue à pessoa convidada.',
    invite: {
      id: preview.id,
      code: preview.code,
      name: preview.name,
      email: preview.email,
      phone: preview.phone,
      accessLevel: preview.accessLevel,
      permissions: preview.permissions,
      status: strValue(created.status) || 'pending',
      expiresAt: preview.expiresAt,
      createdAt: (created.created_at as string | null) ?? null,
    },
    inviteLink: link,
  };
}

export async function listTeamAndInvites(actor: TeamActorProfile) {
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'admin_list_team_and_invites_fast',
    { p_actor_id: actor.id },
  );
  if (error) throw mapRpcError(error);

  const payload = asRecord(data);
  const teamRows = Array.isArray(payload.team) ? (payload.team as unknown[]) : [];
  const inviteRows = Array.isArray(payload.invites)
    ? (payload.invites as unknown[])
    : [];

  return {
    team: teamRows.map((entry) => {
      const row = asRecord(entry);
      const role = strValue(row.role);
      const level = effectiveAdminAccessLevel(
        role,
        (row.admin_access_level as string | null) ?? null,
      );
      const fullName = strValue(row.full_name);
      const explicitGender = normalizeGenderCode(
        row.gender ?? row.resolved_gender,
      );
      const resolvedGender = resolveGender(explicitGender, fullName);
      return {
        id: strValue(row.id),
        fullName,
        email: strValue(row.email),
        phoneMasked: row.phone ? maskPhoneDisplay(strValue(row.phone)) : null,
        role,
        accessLevel: level,
        permissions: effectiveAdminPermissions(
          role,
          (row.admin_access_level as string | null) ?? null,
          (row.admin_permissions as Record<string, unknown> | null) ?? null,
        ),
        isActive: row.is_active === true,
        accountStatus: strValue(row.account_status) || 'active',
        createdAt: (row.created_at as string | null) ?? null,
        gender: explicitGender,
        resolvedGender,
        roleLabel:
          strValue(row.role_label) ?? roleLabelFor(role, resolvedGender),
      };
    }),
    invites: inviteRows.map((entry) => {
      const row = asRecord(entry);
      const preview = toInvitePreview(row);
      return {
        id: preview.id,
        code: preview.code,
        name: preview.name,
        email: preview.email,
        phoneMasked: preview.phone ? maskPhoneDisplay(preview.phone) : null,
        accessLevel: preview.accessLevel,
        permissions: preview.permissions,
        status: strValue(row.status),
        expiresAt: preview.expiresAt,
        createdAt: (row.created_at as string | null) ?? null,
        acceptedAt: (row.accepted_at as string | null) ?? null,
        revokedAt: (row.revoked_at as string | null) ?? null,
        lastSentAt: (row.last_sent_at as string | null) ?? null,
        acceptedBy: (row.accepted_by as string | null) ?? null,
        gender: preview.gender,
        resolvedGender: preview.resolvedGender,
        roleLabel: preview.roleLabel,
        autoCancelled: row.auto_cancelled === true,
        cancelledAt: (row.cancelled_at as string | null) ?? null,
        cancellationReason:
          (row.cancellation_reason as string | null) ?? null,
        archivedAt: (row.archived_at as string | null) ?? null,
      };
    }),
  };
}

/** Reenvio: rotaciona o token, renova 48h e reenvia o e-mail Gmail. */
export async function resendTeamInvite(
  actor: TeamActorProfile,
  inviteId: string,
  headers: HeaderMap,
) {
  if (
    !canManageTeam(actor.role, actor.admin_access_level, actor.admin_permissions)
  ) {
    throw new AdminInviteServiceError(
      403,
      'Você não possui permissão para gerenciar a equipe.',
    );
  }
  const supabaseAdmin = requireSupabaseAdmin();
  // Ciclo de vida primeiro: pendentes vencidos viram cancelled antes do reenvio.
  await supabaseAdmin.rpc('sync_and_archive_admin_invites').then(
    () => undefined,
    () => undefined,
  );
  const { data: row, error: readError } = await supabaseAdmin
    .from('admin_invitations')
    .select(
      'id, invite_code, full_name, email, phone, status, expires_at, invited_gender, archived_at, auto_cancelled',
    )
    .eq('id', inviteId)
    .maybeSingle();
  if (readError || !row) {
    throw new AdminInviteServiceError(404, 'Convite não encontrado.');
  }
  if (row.status === 'accepted') {
    throw new AdminInviteServiceError(
      409,
      'Este convite já foi aceito e não precisa ser reenviado.',
    );
  }
  if (row.status === 'revoked') {
    throw new AdminInviteServiceError(
      409,
      'Este convite foi revogado. Crie um novo convite para este e-mail.',
    );
  }
  if (row.status === 'cancelled' || row.status === 'expired' || row.archived_at) {
    throw new AdminInviteServiceError(
      409,
      'Este convite foi cancelado automaticamente por expiração do prazo. Crie um novo convite para este e-mail.',
    );
  }

  const rawToken = `mqt_${randomBytes(32).toString('hex')}`;
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(
    Date.now() + 48 * 60 * 60 * 1000,
  ).toISOString();

  const { error: updateError } = await supabaseAdmin
    .from('admin_invitations')
    .update({
      token_hash: sha256Hex(rawToken),
      status: 'pending',
      expires_at: expiresIso,
      last_sent_at: nowIso,
      revoked_at: null,
      auto_cancelled: false,
      cancelled_at: null,
      cancellation_reason: null,
      updated_at: nowIso,
    })
    .eq('id', inviteId);
  if (updateError) {
    throw new AdminInviteServiceError(
      500,
      'Não foi possível reenviar o convite agora.',
    );
  }

  const code = row.invite_code ?? '';
  const { link, baseUrl } = buildInviteLink(headers, rawToken);
  const mail = await sendAdminInviteEmail({
    to: row.email.toLowerCase(),
    invitedName: row.full_name,
    inviteCode: code,
    expiresInHours: 48,
    inviteLink: link,
    baseUrl,
  });

  await audit(
    actor.id,
    'admin_team_invite_resent',
    { invitation_id: inviteId, invite_code: code, email_sent: mail.sent },
    headers,
  );

  return {
    emailSent: mail.sent,
    warning: mail.sent
      ? null
      : 'Novo link gerado, mas o e-mail não pôde ser enviado agora. Copie o link direto abaixo.',
    invite: {
      id: inviteId,
      code,
      status: 'pending',
      expiresAt: expiresIso,
    },
    inviteLink: link,
  };
}

export async function revokeTeamInvite(
  actor: TeamActorProfile,
  inviteId: string,
  headers: HeaderMap,
) {
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc('admin_revoke_team_invite', {
    p_actor_id: actor.id,
    p_invite_id: inviteId,
  });
  if (error) throw mapRpcError(error);
  const result = asRecord(data);
  await audit(
    actor.id,
    'admin_team_invite_revoked',
    { invitation_id: inviteId, invite_code: strValue(result.invite_code) },
    headers,
  );
  return {
    id: strValue(result.id) || inviteId,
    code: strValue(result.invite_code),
    status: strValue(result.status) || 'revoked',
    revokedAt: (result.revoked_at as string | null) ?? null,
  };
}

export async function updateInviteOrAdminPermissions(
  actor: TeamActorProfile,
  input: {
    readonly targetType: 'invite' | 'admin';
    readonly targetId: string;
    readonly accessLevel: string;
    readonly permissions: Record<string, unknown> | null;
  },
  headers: HeaderMap,
) {
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'admin_update_invite_or_admin_permissions',
    {
      p_actor_id: actor.id,
      p_target_type: input.targetType,
      p_target_id: input.targetId,
      p_access_level: input.accessLevel,
      p_permissions: input.permissions as never,
    },
  );
  if (error) throw mapRpcError(error);
  const result = asRecord(data);

  await audit(
    actor.id,
    'admin_team_permissions_updated',
    {
      target_type: input.targetType,
      target_id: input.targetId,
      access_level: input.accessLevel,
    },
    headers,
  );

  if (input.targetType === 'admin') {
    const level = (result.admin_access_level as AdminAccessLevel | null) ?? null;
    return {
      targetType: 'admin' as const,
      id: strValue(result.id),
      email: strValue(result.email),
      accessLevel: level,
      permissions: effectiveAdminPermissions(
        'admin',
        level,
        (result.admin_permissions as Record<string, unknown> | null) ?? null,
      ),
    };
  }
  return {
    targetType: 'invite' as const,
    id: strValue(result.id),
    code: strValue(result.invite_code),
    accessLevel: strValue(result.access_level),
    permissions: normalizeAdminPermissions(
      strValue(result.access_level),
      (result.permissions as Record<string, unknown> | null) ?? null,
    ),
    status: strValue(result.status),
  };
}

/**
 * Liga/desliga membro no banco (RPC oficial) e espelha no Supabase Auth:
 * desativar revoga sessoes e aplica banimento; reativar remove o ban.
 */
export async function setTeamMemberStatus(
  actor: TeamActorProfile,
  memberId: string,
  active: boolean,
  headers: HeaderMap,
) {
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'admin_set_team_member_status',
    {
      p_actor_id: actor.id,
      p_member_id: memberId,
      p_active: active,
    },
  );
  if (error) throw mapRpcError(error);
  const result = asRecord(data);

  let authWarning: string | null = null;
  try {
    if (!active) {
      await supabaseAdmin.auth.admin
        .signOut(memberId, 'global')
        .catch(() => undefined);
      const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(
        memberId,
        { ban_duration: '876000h' },
      );
      if (banError) authWarning = banError.message;
    } else {
      const { error: unbanError } =
        await supabaseAdmin.auth.admin.updateUserById(memberId, {
          ban_duration: 'none',
        });
      if (unbanError) authWarning = unbanError.message;
    }
  } catch (authError) {
    authWarning =
      authError instanceof Error ? authError.message : 'Falha na sincronização com o Auth.';
  }

  await audit(
    actor.id,
    'admin_team_member_status_changed',
    { member_id: memberId, active, auth_warning: authWarning },
    headers,
  );

  return {
    member: {
      id: strValue(result.id) || memberId,
      email: strValue(result.email),
      role: strValue(result.role),
      isActive: result.is_active === true,
      accountStatus: strValue(result.account_status),
      accessLevel: (result.admin_access_level as AdminAccessLevel | null) ?? null,
      permissions: effectiveAdminPermissions(
        strValue(result.role) || 'admin',
        (result.admin_access_level as string | null) ?? null,
        (result.admin_permissions as Record<string, unknown> | null) ?? null,
      ),
    },
    authWarning,
  };
}

const INVITE_REASON_MESSAGES: Record<string, { readonly status: number; readonly message: string }> = {
  invalid: {
    status: 400,
    message: 'Convite inválido ou não localizado. Confira o link recebido ou solicite um novo convite.',
  },
  expired: {
    status: 410,
    message: 'Este convite expirou. Solicite um novo convite à proprietária.',
  },
  revoked: {
    status: 410,
    message: 'Este convite foi revogado. Solicite um novo convite à proprietária.',
  },
  already_accepted: {
    status: 409,
    message: 'Este convite já foi utilizado. Faça login com o e-mail e a senha criados.',
  },
};

export type InviteValidationResult =
  | { readonly valid: true; readonly invite: InvitePreview }
  | { readonly valid: false; readonly reason: string; readonly error: string };

export async function validateAdminInviteToken(
  token: string,
): Promise<InviteValidationResult> {
  const supabaseAdmin = requireSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'public_validate_admin_invite_token',
    { p_token: token },
  );
  if (error) {
    throw new AdminInviteServiceError(
      500,
      'Não foi possível validar o convite agora. Tente novamente em instantes.',
    );
  }
  const result = asRecord(data);
  if (result.valid === true) {
    return { valid: true, invite: toInvitePreview(asRecord(result.invite)) };
  }
  const reason = strValue(result.reason) || 'invalid';
  return {
    valid: false,
    reason,
    error:
      INVITE_REASON_MESSAGES[reason]?.message ??
      INVITE_REASON_MESSAGES.invalid.message,
  };
}

/**
 * Aceite do convite: cria a conta no Supabase Auth via service_role com
 * e-mail ja confirmado (sem cair em travas de cliente), grava role admin
 * + permissoes exatas, marca o convite como aceito e notifica a equipe.
 * A regra de bloqueio e revalidada somente pelo E-MAIL neste servidor.
 */
export async function acceptAdminInvite(
  input: {
    readonly token: string;
    readonly password: string;
    readonly phone: string | null;
  },
  headers: HeaderMap,
) {
  const pwdCheck = validatePasswordStrength(input.password);
  if (!pwdCheck.valid) {
    throw new AdminInviteServiceError(
      400,
      pwdCheck.reason ?? 'Senha pessoal inválida.',
    );
  }

  const validation = await validateAdminInviteToken(input.token);
  if (!validation.valid) {
    const mapped = INVITE_REASON_MESSAGES[validation.reason] ??
      INVITE_REASON_MESSAGES.invalid;
    throw new AdminInviteServiceError(mapped.status, validation.error);
  }

  const invite = validation.invite;
  const supabaseAdmin = requireSupabaseAdmin();
  const email = invite.email.toLowerCase();
  const level: AdminAccessLevel =
    invite.accessLevel === 'full' ? 'full' : 'custom';
  const permissions = normalizeAdminPermissions(level, invite.permissions);

  // Revalidacao estrita por e-mail (nunca por nome ou telefone)
  const { data: existingProfile } = await supabaseAdmin
    .from('profiles')
    .select('id, role')
    .eq('email', email)
    .maybeSingle();
  if (existingProfile?.role === 'client') {
    throw new AdminInviteServiceError(
      409,
      'Este e-mail já pertence a uma conta de cliente e não pode ser convertido em acesso administrativo.',
    );
  }
  if (existingProfile) {
    throw new AdminInviteServiceError(
      409,
      'Este e-mail já possui acesso administrativo. Faça login normalmente.',
    );
  }

  const submittedDigits = stripDigits(input.phone ?? '');
  const finalPhone =
    submittedDigits.length === 10 || submittedDigits.length === 11
      ? submittedDigits
      : invite.phone ?? placeholderPhoneForCode(invite.code);

  const { data: createdAuth, error: createError } =
    await supabaseAdmin.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
      user_metadata: {
        full_name: invite.name,
        cpf: `ADM-${invite.code.replace(/^ADM-/i, '')}`,
        phone: finalPhone,
      },
      app_metadata: { role: 'admin' },
    });

  if (createError || !createdAuth.user) {
    const rawMessage = (createError?.message ?? '').toLowerCase();
    if (rawMessage.includes('already') || rawMessage.includes('registered')) {
      throw new AdminInviteServiceError(
        409,
        'Este e-mail já possui uma conta cadastrada. Se você já tem acesso, faça login normalmente.',
      );
    }
    throw new AdminInviteServiceError(
      409,
      'Não foi possível concluir o cadastro administrativo. Verifique os dados e tente novamente.',
    );
  }

  const userId = createdAuth.user.id;
  const acceptedGender: GenderCode =
    invite.resolvedGender ?? inferGenderFromName(invite.name);
  const { error: profileError } = await supabaseAdmin
    .from('profiles')
    .update({
      role: 'admin',
      full_name: invite.name,
      phone: finalPhone,
      gender: acceptedGender,
      admin_access_level: level,
      admin_permissions: permissions,
      is_active: true,
      account_status: 'active',
    })
    .eq('id', userId);

  if (profileError) {
    await supabaseAdmin.auth.admin.deleteUser(userId).catch(() => undefined);
    throw new AdminInviteServiceError(
      500,
      'Conta criada, porém houve uma falha ao liberar o acesso administrativo. Tente novamente em instantes.',
    );
  }

  const acceptedAt = new Date().toISOString();
  const { error: markError } = await supabaseAdmin
    .from('admin_invitations')
    .update({
      status: 'accepted',
      accepted_at: acceptedAt,
      accepted_by: userId,
    })
    .eq('id', invite.id)
    .eq('status', 'pending');
  if (markError) {
    await audit(
      userId,
      'admin_invite_accept_mark_failed',
      { invitation_id: invite.id, invite_code: invite.code },
      headers,
    );
  }

  await audit(
    userId,
    'admin_invite_accepted_rbac',
    {
      invitation_id: invite.id,
      invite_code: invite.code,
      access_level: level,
      email_confirmed: true,
      gender: acceptedGender,
      role_label: administratorLabel(acceptedGender),
    },
    headers,
  );

  // Notificacao interna para a Proprietaria e toda a equipe
  try {
    await supabaseAdmin.from('notification_events').insert({
      recipient_role: 'admin',
      event_type: 'admin_invite_accepted',
      title: 'Novo administrador entrou para a equipe',
      message: `${invite.name} aceitou o convite ${invite.code} e já pode acessar o portal administrativo.`,
      category: 'accounts',
      severity: 'success',
      origin: 'admin_invites',
      related_entity_type: 'admin_invitation',
      related_entity_id: invite.id,
      metadata: {
        invite_code: invite.code,
        email,
        access_level: level,
      },
    });
  } catch {
    // Notificacao nunca bloqueia o aceite ja concluido.
  }

  return {
    admin: {
      id: userId,
      email,
      fullName: invite.name,
      role: 'admin' as const,
      accessLevel: level,
    },
    message:
      'Conta administrativa criada com sucesso. Faça login no portal com seu e-mail e sua senha.',
  };
}
