import servicesHandler from '../../../serverless/admin/services.ts';
import type { ApiRequest, ApiResponse } from '../../../server/lib/http.ts';

/**
 * Roteador modular do domínio de Agenda, Serviços e Bloqueios (/api/admin/services).
 */
export default async function appointmentsDomainRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  await servicesHandler(req, res);
}
