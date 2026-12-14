import requestCodeHandler from '../../serverless/whatsapp-auth/request-code.ts';
import verifyCodeHandler from '../../serverless/whatsapp-auth/verify-code.ts';
import requestPasswordResetHandler from '../../serverless/whatsapp-auth/request-password-reset.ts';
import verifyPasswordResetHandler from '../../serverless/whatsapp-auth/verify-password-reset.ts';
import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<void> | void;

const ROUTES: Record<string, RouteHandler> = {
  'request-code': requestCodeHandler,
  'verify-code': verifyCodeHandler,
  'request-password-reset': requestPasswordResetHandler,
  'verify-password-reset': verifyPasswordResetHandler,
};

function resolveSegment(req: ApiRequest): string {
  const raw = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/whatsapp-auth\/([^/]+)\/?$/i.exec(raw);
  return (match?.[1] ?? '').trim().toLowerCase();
}

/** 1 função para /api/whatsapp-auth/{request-code,verify-code,request-password-reset,verify-password-reset}. */
export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const target = ROUTES[resolveSegment(req)];

  if (!target) {
    applyApiSecurityHeaders(res, { noIndex: true });
    res.status(404).json({ error: 'Endpoint de autenticação por WhatsApp não encontrado.' });
    return;
  }

  await target(req, res);
}
