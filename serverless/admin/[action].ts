import {
  adminInviteAcceptHandler,
  adminInviteCheckEmailHandler,
  adminInviteCreateAndSendHandler,
  adminInviteResendHandler,
  adminInviteRevokeHandler,
  adminInviteValidateHandler,
  adminTeamListHandler,
  adminTeamToggleStatusHandler,
  adminTeamUpdatePermissionsHandler,
} from '../../api/_modules/admin-invites/index.ts';
import banClientHandler from '../../server/handlers/admin/ban-client.ts';
import blockClientHandler from '../../server/handlers/admin/block-client.ts';
import portalCheckHandler from '../../server/handlers/admin/portal-check.ts';
import sendLoginCodeHandler from '../../server/handlers/admin/send-login-code.ts';
import adminSessionHandler from '../../server/handlers/admin/session.ts';
import unblockClientHandler from '../../server/handlers/admin/unblock-client.ts';
import verifyLoginCodeHandler from '../../server/handlers/admin/verify-login-code.ts';
import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<void> | void;

const ADMIN_ACTION_HANDLERS: Record<string, RouteHandler> = {
  'portal-check': portalCheckHandler,
  'send-login-code': sendLoginCodeHandler,
  'verify-login-code': verifyLoginCodeHandler,
  session: adminSessionHandler,
  // Convites de equipe com RBAC (actions oficiais) + rotas legadas remapeadas
  admin_invite_create_and_send: adminInviteCreateAndSendHandler,
  admin_invite_check_email: adminInviteCheckEmailHandler,
  'check-invite-email': adminInviteCheckEmailHandler,
  admin_invite_resend: adminInviteResendHandler,
  admin_invite_revoke: adminInviteRevokeHandler,
  admin_team_list: adminTeamListHandler,
  admin_team_update_permissions: adminTeamUpdatePermissionsHandler,
  admin_team_toggle_status: adminTeamToggleStatusHandler,
  admin_invite_validate: adminInviteValidateHandler,
  admin_invite_accept: adminInviteAcceptHandler,
  'create-invite': adminInviteCreateAndSendHandler,
  invites: adminTeamListHandler,
  'revoke-invite': adminInviteRevokeHandler,
  'verify-invite': adminInviteValidateHandler,
  'accept-invite': adminInviteAcceptHandler,
  'block-client': blockClientHandler,
  'unblock-client': unblockClientHandler,
  'ban-client': banClientHandler,
};

function resolveAdminAction(req: ApiRequest): string {
  const fromQuery = req.query?.action;
  if (typeof fromQuery === 'string' && fromQuery.trim().length > 0) {
    return fromQuery.trim().toLowerCase();
  }
  if (Array.isArray(fromQuery) && fromQuery[0]) {
    return String(fromQuery[0]).trim().toLowerCase();
  }
  const urlPath = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/admin\/([^/]+)\/?$/i.exec(urlPath);
  return match?.[1]?.toLowerCase() ?? '';
}

/**
 * Rota dinâmica consolidada /api/admin/[action].
 * Mantém todas as URLs administrativas funcionando integralmente enquanto
 * preserva folga no limite de 12 Serverless Functions do plano Hobby da Vercel.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const action = resolveAdminAction(req);
  const target = ADMIN_ACTION_HANDLERS[action];

  if (!target) {
    applyApiSecurityHeaders(res, { noIndex: true });
    res.status(404).json({ error: 'Endpoint administrativo não encontrado.' });
    return;
  }

  await target(req, res);
}
