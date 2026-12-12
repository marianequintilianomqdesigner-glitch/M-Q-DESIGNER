import acceptInviteHandler from '../../server/handlers/admin/accept-invite.ts';
import banClientHandler from '../../server/handlers/admin/ban-client.ts';
import blockClientHandler from '../../server/handlers/admin/block-client.ts';
import createInviteHandler from '../../server/handlers/admin/create-invite.ts';
import invitesHandler from '../../server/handlers/admin/invites.ts';
import portalCheckHandler from '../../server/handlers/admin/portal-check.ts';
import revokeInviteHandler from '../../server/handlers/admin/revoke-invite.ts';
import sendLoginCodeHandler from '../../server/handlers/admin/send-login-code.ts';
import adminSessionHandler from '../../server/handlers/admin/session.ts';
import unblockClientHandler from '../../server/handlers/admin/unblock-client.ts';
import verifyInviteHandler from '../../server/handlers/admin/verify-invite.ts';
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
  'create-invite': createInviteHandler,
  invites: invitesHandler,
  'revoke-invite': revokeInviteHandler,
  'verify-invite': verifyInviteHandler,
  'accept-invite': acceptInviteHandler,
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
