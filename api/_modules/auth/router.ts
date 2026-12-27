import type { ApiRequest, ApiResponse } from '../../../server/lib/http.ts';
import checkIdentityHandler from '../../../serverless/auth/check-identity.ts';
import sendAccessCodeHandler from '../../../serverless/auth/send-access-code.ts';
import verifyAccessCodeHandler from '../../../serverless/auth/verify-access-code.ts';
import handlePasswordRecoveryRequest from './passwordRecovery.ts';

/**
 * Roteador modular do domínio de Autenticação e Códigos de Acesso (/api/auth/*).
 * Mantém todas as rotas de auth consolidadas sob 1 única função Serverless Vercel.
 */
export default async function authDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const pathname = (req.url ?? '').split('?')[0].replace(/\/+$/, '');

  if (pathname.endsWith('/send-access-code')) {
    await sendAccessCodeHandler(req, res);
    return;
  }
  if (pathname.endsWith('/verify-access-code')) {
    await verifyAccessCodeHandler(req, res);
    return;
  }
  if (pathname.endsWith('/recovery-request')) {
    await handlePasswordRecoveryRequest(req, res);
    return;
  }
  await checkIdentityHandler(req, res);
}
