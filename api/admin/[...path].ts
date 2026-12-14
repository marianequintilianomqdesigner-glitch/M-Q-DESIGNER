import adminActionHandler from '../../serverless/admin/[action].ts';
import financeHandler from '../../serverless/admin/finance.ts';
import servicesHandler from '../../serverless/admin/services.ts';
import prepareSendHandler from '../../serverless/admin/whatsapp-verifications/prepare-send.ts';
import manageHandler from '../../serverless/admin/whatsapp-verifications/manage.ts';
import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<void> | void;

/**
 * Rotas com caminho próprio. As demais ações de um só segmento continuam
 * atendidas por serverless/admin/[action].ts, que resolve a ação pela URL.
 */
const EXACT_ROUTES: Record<string, RouteHandler> = {
  finance: financeHandler,
  services: servicesHandler,
  'whatsapp-verifications/prepare-send': prepareSendHandler,
  'whatsapp-verifications/manage': manageHandler,
};

function resolveAdminPath(req: ApiRequest): string {
  const raw = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/admin\/(.*?)\/?$/i.exec(raw);
  const fromUrl = (match?.[1] ?? '').replace(/\/+$/, '').toLowerCase();
  if (fromUrl) return fromUrl;

  const fromQuery = req.query?.action;
  if (typeof fromQuery === 'string') return fromQuery.trim().toLowerCase();
  if (Array.isArray(fromQuery) && fromQuery[0]) {
    return String(fromQuery[0]).trim().toLowerCase();
  }
  return '';
}

/** 1 função para todo /api/admin/** (ações, financeiro, serviços e WhatsApp). */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const path = resolveAdminPath(req);
  const exact = EXACT_ROUTES[path];

  if (exact) {
    await exact(req, res);
    return;
  }

  // Ação de um segmento: o roteador existente faz o resto.
  if (path && !path.includes('/')) {
    await adminActionHandler(req, res);
    return;
  }

  applyApiSecurityHeaders(res, { noIndex: true });
  res.status(404).json({ error: 'Endpoint administrativo não encontrado.' });
}
