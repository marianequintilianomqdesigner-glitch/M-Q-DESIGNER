import adminActionHandler from '../../serverless/admin/[action].ts';
import financeDomainRouter from '../../api/_modules/finance/router.ts';
import appointmentsDomainRouter from '../../api/_modules/appointments/router.ts';
import backupDomainRouter from '../../api/_modules/backup/backupHandler.ts';
import copyrightDomainRouter from '../../api/_modules/copyright-contract/contractHandler.ts';
import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<void> | void;

const EXACT_ROUTES: Record<string, RouteHandler> = {
  finance: financeDomainRouter,
  services: appointmentsDomainRouter,
  backup: backupDomainRouter,
  copyright: copyrightDomainRouter,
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

/** 1 função para todo /api/admin/** (ações, financeiro e agenda/serviços). */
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

  if (path && !path.includes('/')) {
    await adminActionHandler(req, res);
    return;
  }

  applyApiSecurityHeaders(res, { noIndex: true });
  res.status(404).json({ error: 'Endpoint administrativo não encontrado.' });
}
