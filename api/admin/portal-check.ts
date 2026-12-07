import { resolveAdminPortalRoute } from '../../server/lib/adminAuth.ts';
import {
  applyApiSecurityHeaders,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

/**
 * Serverless Function: GET /api/admin/portal-check?path=/...
 * Verifica no servidor se o pathname acessado corresponde à rota oculta
 * definida em ADMIN_PORTAL_SLUG, sem nunca expor o slug no bundle público.
 */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Método não permitido.' });
    return;
  }

  const pathParam = readQueryParam(req, 'path').trim();
  if (!pathParam || pathParam.length > 200 || !pathParam.startsWith('/')) {
    res.status(200).json({ isAdminPortal: false, subroute: null });
    return;
  }

  const resolution = resolveAdminPortalRoute(pathParam);
  res.status(200).json(resolution);
}
