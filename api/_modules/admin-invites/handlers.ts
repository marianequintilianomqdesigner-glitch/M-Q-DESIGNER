import {
  stripDigits,
  isValidEmail,
  isValidPhone,
} from '../../../src/utils/validators.ts';
import {
  applyApiSecurityHeaders,
  readJsonBody,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
  type VerifiedAdminContext,
} from '../../../server/lib/http.ts';
import {
  AdminInviteServiceError,
  acceptAdminInvite,
  checkTeamInviteEmail,
  createAndSendTeamInvite,
  listTeamAndInvites,
  resendTeamInvite,
  revokeTeamInvite,
  setTeamMemberStatus,
  updateInviteOrAdminPermissions,
  validateAdminInviteToken,
} from './service.ts';
import { canManageTeam, type TeamActorProfile } from './permissions.ts';

type BodyRecord = Record<string, unknown>;

function bodyString(body: BodyRecord, ...keys: string[]): string {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'string') return value;
  }
  return '';
}

function bodyNumber(body: BodyRecord, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function bodyBoolean(body: BodyRecord, ...keys: string[]): boolean | null {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'boolean') return value;
  }
  return null;
}

function bodyPermissions(
  body: BodyRecord,
): Record<string, unknown> | null {
  const value = body.permissions;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function sendServiceError(res: ApiResponse, error: unknown): void {
  if (error instanceof AdminInviteServiceError) {
    res.status(error.status).json({ ok: false, error: error.message });
    return;
  }
  res.status(500).json({
    ok: false,
    error: 'Não foi possível concluir a operação agora. Tente novamente em instantes.',
  });
}

function methodGuard(
  req: ApiRequest,
  res: ApiResponse,
  allowed: readonly string[],
): boolean {
  if (req.method && allowed.includes(req.method)) return true;
  res.setHeader('Allow', allowed.join(', '));
  res.status(405).json({ ok: false, error: 'Método não permitido.' });
  return false;
}

/**
 * Exige sessao administrativa valida e, para admins, o modulo
 * settings_team (owner e acesso total sempre passam).
 */
async function guardTeamActor(
  req: ApiRequest,
  res: ApiResponse,
): Promise<TeamActorProfile | null> {
  const authCheck = await requireAdminRole(req, ['owner', 'admin']);
  if (!authCheck.ok) {
    res.status(authCheck.status).json({ ok: false, error: authCheck.error });
    return null;
  }
  const profile: VerifiedAdminContext['profile'] = authCheck.context.profile;
  const actor: TeamActorProfile = {
    id: profile.id,
    role: profile.role,
    admin_access_level: profile.admin_access_level,
    admin_permissions: profile.admin_permissions,
  };
  if (
    !canManageTeam(
      actor.role,
      actor.admin_access_level,
      actor.admin_permissions,
    )
  ) {
    res.status(403).json({
      ok: false,
      error: 'Você não possui permissão para gerenciar a equipe.',
    });
    return null;
  }
  return actor;
}

/** POST /api/admin/admin_invite_create_and_send (legado: create-invite) */
export async function adminInviteCreateAndSendHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;

  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const invitedName = bodyString(body, 'invitedName', 'invited_name', 'fullName', 'name').trim();
    const invitedEmail = bodyString(body, 'invitedEmail', 'invited_email', 'email').trim().toLowerCase();
    const invitedPhoneRaw = bodyString(body, 'invitedPhone', 'invited_phone', 'phone');
    const invitedPhone = invitedPhoneRaw.trim() ? invitedPhoneRaw : null;
    const accessLevelRaw = bodyString(body, 'accessLevel', 'access_level').trim() || 'custom';
    const permissions = bodyPermissions(body);
    const expiresInHours = bodyNumber(body, 'expiresInHours', 'expires_in_hours') ?? 48;

    if (invitedName.length < 3) {
      res.status(400).json({ ok: false, error: 'Informe o nome completo da pessoa convidada.' });
      return;
    }
    if (!isValidEmail(invitedEmail)) {
      res.status(400).json({ ok: false, error: 'Informe um e-mail válido para o convite.' });
      return;
    }
    if (invitedPhone && !isValidPhone(invitedPhone)) {
      res.status(400).json({ ok: false, error: 'Telefone inválido. Inclua DDD ou DDI.' });
      return;
    }

    const result = await createAndSendTeamInvite(
      actor,
      {
        invitedName,
        invitedEmail,
        invitedPhone,
        accessLevel: accessLevelRaw,
        permissions,
        expiresInHours,
      },
      req.headers ?? {},
    );
    res.status(201).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_invite_check_email (legado: check-invite-email) */
export async function adminInviteCheckEmailHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;

  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const email = bodyString(body, 'email', 'invitedEmail', 'invited_email')
      .trim()
      .toLowerCase();
    if (!isValidEmail(email)) {
      res.status(400).json({ ok: false, error: 'Informe um e-mail válido.' });
      return;
    }
    const result = await checkTeamInviteEmail(actor, email);
    res.status(200).json({ ...result, ok: true });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** GET /api/admin/admin_team_list (legado: invites) */
export async function adminTeamListHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['GET', 'POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;
  try {
    const result = await listTeamAndInvites(actor);
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_invite_resend */
export async function adminInviteResendHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;
  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const inviteId = bodyString(body, 'inviteId', 'invite_id', 'id').trim();
    if (!inviteId) {
      res.status(400).json({ ok: false, error: 'Informe o convite que será reenviado.' });
      return;
    }
    const result = await resendTeamInvite(actor, inviteId, req.headers ?? {});
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_invite_revoke (legado: revoke-invite) */
export async function adminInviteRevokeHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;
  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const inviteId = bodyString(
      body,
      'inviteId',
      'invite_id',
      'invitationId',
      'invitation_id',
      'id',
    ).trim();
    if (!inviteId) {
      res.status(400).json({ ok: false, error: 'Informe o convite que será revogado.' });
      return;
    }
    const result = await revokeTeamInvite(actor, inviteId, req.headers ?? {});
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_team_update_permissions */
export async function adminTeamUpdatePermissionsHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;
  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const targetTypeRaw = bodyString(body, 'targetType', 'target_type').trim().toLowerCase();
    const targetType =
      targetTypeRaw === 'admin' || targetTypeRaw === 'invite' ? targetTypeRaw : null;
    const targetId = bodyString(body, 'targetId', 'target_id').trim();
    const accessLevel =
      bodyString(body, 'accessLevel', 'access_level').trim() || 'custom';

    if (!targetType || !targetId) {
      res.status(400).json({
        ok: false,
        error: 'Informe quem terá as permissões atualizadas.',
      });
      return;
    }

    const updated = await updateInviteOrAdminPermissions(
      actor,
      {
        targetType,
        targetId,
        accessLevel,
        permissions: bodyPermissions(body),
      },
      req.headers ?? {},
    );
    res.status(200).json({ ok: true, updated });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_team_toggle_status */
export async function adminTeamToggleStatusHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  const actor = await guardTeamActor(req, res);
  if (!actor) return;
  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const memberId = bodyString(body, 'memberId', 'member_id', 'userId', 'id').trim();
    const active = bodyBoolean(body, 'active', 'isActive', 'is_active');
    if (!memberId || active === null) {
      res.status(400).json({
        ok: false,
        error: 'Informe o membro e o estado desejado (ativar ou desativar).',
      });
      return;
    }
    const result = await setTeamMemberStatus(actor, memberId, active, req.headers ?? {});
    res.status(200).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}

function extractToken(req: ApiRequest): string {
  const queryToken = req.query?.token;
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }
  const body = readJsonBody<BodyRecord>(req) as BodyRecord;
  return bodyString(body, 'token').trim();
}

/** GET/POST /api/admin/admin_invite_validate (legado: verify-invite) */
export async function adminInviteValidateHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['GET', 'POST'])) return;
  const token = extractToken(req);
  if (!token || token.length < 16) {
    res.status(400).json({
      ok: false,
      valid: false,
      reason: 'invalid',
      error: 'Token de convite inválido.',
    });
    return;
  }
  try {
    const result = await validateAdminInviteToken(token);
    if (!result.valid) {
      const status = result.reason === 'invalid' ? 400 : 410;
      res.status(status).json({
        ok: false,
        valid: false,
        reason: result.reason,
        error: result.error,
      });
      return;
    }
    res.status(200).json({ ok: true, valid: true, invite: result.invite });
  } catch (error) {
    sendServiceError(res, error);
  }
}

/** POST /api/admin/admin_invite_accept (legado: accept-invite) */
export async function adminInviteAcceptHandler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });
  if (!methodGuard(req, res, ['POST'])) return;
  try {
    const body = readJsonBody<BodyRecord>(req) as BodyRecord;
    const token = bodyString(body, 'token').trim();
    const password = bodyString(body, 'password', 'senha');
    const phoneRaw = bodyString(body, 'phone', 'telefone');

    if (!token || token.length < 16) {
      res.status(400).json({ ok: false, error: 'Token de convite inválido.' });
      return;
    }
    if (phoneRaw.trim() && stripDigits(phoneRaw).length !== 0) {
      const digits = stripDigits(phoneRaw);
      if (digits.length !== 10 && digits.length !== 11) {
        res.status(400).json({
          ok: false,
          error: 'Telefone inválido. Inclua DDD ou DDI.',
        });
        return;
      }
    }

    const result = await acceptAdminInvite(
      {
        token,
        password,
        phone: phoneRaw.trim() ? phoneRaw : null,
      },
      req.headers ?? {},
    );
    res.status(201).json({ ok: true, ...result });
  } catch (error) {
    sendServiceError(res, error);
  }
}
