import createTokenHandler from '../../../serverless/pre-registration/create-token.ts';
import validateHandler from '../../../serverless/pre-registration/validate.ts';
import completeHandler from '../../../serverless/pre-registration/complete.ts';
import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<void> | void;

const ROUTES: Record<string, RouteHandler> = {
  'create-token': createTokenHandler,
  validate: validateHandler,
  complete: completeHandler,
};

function resolveSegment(req: ApiRequest): string {
  const raw = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/pre-registration\/([^/]+)\/?$/i.exec(raw);
  return (match?.[1] ?? '').trim().toLowerCase();
}

/**
 * Roteador modular do fluxo de Pré-Cadastro de clientes (/api/pre-registration/*).
 */
export default async function preRegistrationDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const target = ROUTES[resolveSegment(req)];

  if (!target) {
    applyApiSecurityHeaders(res, { noIndex: true });
    res.status(404).json({ error: 'Endpoint de pré-cadastro não encontrado.' });
    return;
  }

  await target(req, res);
}
