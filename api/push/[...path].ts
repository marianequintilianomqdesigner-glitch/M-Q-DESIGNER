// Router fino: /api/push/dispatch e /api/push/process-queue.
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import dispatchHandler from '../../serverless/push/dispatch.ts';
import processQueueHandler from '../../serverless/push/processQueue.ts';

function resolveSegment(req: ApiRequest): string {
  const fromQuery = req.query?.path;
  if (typeof fromQuery === 'string' && fromQuery.trim()) {
    return fromQuery.replace(/^\/+|\/+$/g, '');
  }
  if (Array.isArray(fromQuery) && fromQuery.length > 0) {
    return fromQuery.map(String).join('/').replace(/^\/+|\/+$/g, '');
  }
  const urlPath = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/push\/(.+)$/.exec(urlPath);
  return match?.[1]?.replace(/^\/+|\/+$/g, '') ?? '';
}

export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const segment = resolveSegment(req);
  if (segment === 'process-queue' || segment === 'queue') {
    await processQueueHandler(req, res);
    return;
  }
  if (segment === 'dispatch' || segment === 'push_test_self' || !segment) {
    await dispatchHandler(req, res);
    return;
  }
  res.status(404).json({ ok: false, error: 'Rota de push não encontrada.' });
}
