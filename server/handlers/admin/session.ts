import {
  applyApiSecurityHeaders,
  buildAdminSessionCookie,
  requireAdminRole,
  type ApiRequest,
  type ApiResponse,
} from '../../lib/http.ts';

/**
 * Serverless Function: GET / DELETE /api/admin/session
 * GET: valida sessão administrativa vigente (Bearer ou Cookie HttpOnly).
 * DELETE: encerra a sessão removendo o Cookie HttpOnly.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', buildAdminSessionCookie('', req.headers, 0));
    res.status(200).json({ ok: true });
    return;
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, DELETE');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const authCheck = await requireAdminRole(req, ['owner', 'admin'], {
    allowSupabaseJwt: false,
  });
  if (!authCheck.ok) {
    res.status(200).json({ authenticated: false });
    return;
  }

  res.status(200).json({
    authenticated: true,
    admin: {
      id: authCheck.context.profile.id,
      role: authCheck.context.profile.role,
      fullName: authCheck.context.profile.full_name,
      email: authCheck.context.profile.email,
      accessLevel: authCheck.context.profile.admin_access_level,
      permissions: authCheck.context.profile.admin_permissions,
    },
    expiresAt: new Date(authCheck.context.session.exp * 1000).toISOString(),
  });
}
