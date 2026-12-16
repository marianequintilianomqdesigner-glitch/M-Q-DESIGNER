import clientActionHandler from '../../../serverless/client/[action].ts';
import type { ApiRequest, ApiResponse } from '../../../server/lib/http.ts';

/**
 * Roteador modular do portal do cliente (/api/client/*).
 */
export default async function clientDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  await clientActionHandler(req, res);
}
