import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import checkIdentityHandler from '../../serverless/auth/check-identity.ts';
import sendAccessCodeHandler from '../../serverless/auth/send-access-code.ts';
import verifyAccessCodeHandler from '../../serverless/auth/verify-access-code.ts';

// Router fino unificado para /api/auth/* (preserva limite de 12 funções Vercel Hobby):
// - /api/auth/check-identity
// - /api/auth/send-access-code
// - /api/auth/verify-access-code
export default async function authRouter(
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
  await checkIdentityHandler(req, res);
}
