import financeHandler from '../../../serverless/admin/finance.ts';
import type { ApiRequest, ApiResponse } from '../../../server/lib/http.ts';

/**
 * Roteador modular do domínio Financeiro, Caixa, Pendências e Fidelidade (/api/admin/finance).
 */
export default async function financeDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  await financeHandler(req, res);
}
