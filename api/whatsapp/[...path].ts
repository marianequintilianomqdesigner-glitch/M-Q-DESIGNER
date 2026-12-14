// Router fino: /api/whatsapp/dispatch, /api/whatsapp/webhook, /api/whatsapp/bridge-reply e /api/whatsapp/health.
import type { ApiRequest, ApiResponse } from '../../server/lib/http.ts';
import dispatchHandler from '../../serverless/whatsapp/dispatch.ts';
import webhookHandler from '../../serverless/whatsapp/webhook.ts';
import bridgeReplyHandler from '../../serverless/whatsapp/bridge-reply.ts';
import healthHandler from '../../serverless/whatsapp/health.ts';

function resolveSegment(req: ApiRequest): string {
  const fromQuery = req.query?.path;
  if (typeof fromQuery === 'string' && fromQuery.trim()) {
    return fromQuery.replace(/^\/+|\/+$/g, '');
  }
  if (Array.isArray(fromQuery) && fromQuery.length > 0) {
    return fromQuery.map(String).join('/').replace(/^\/+|\/+$/g, '');
  }
  const urlPath = (req.url ?? '').split('?')[0] ?? '';
  const match = /\/api\/whatsapp\/(.+)$/.exec(urlPath);
  return match?.[1]?.replace(/^\/+|\/+$/g, '') ?? '';
}

export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  const segment = resolveSegment(req);
  if (segment === 'webhook') {
    await webhookHandler(req, res);
    return;
  }
  if (segment === 'bridge-reply') {
    await bridgeReplyHandler(req, res);
    return;
  }
  if (segment === 'health') {
    await healthHandler(req, res);
    return;
  }
  if (segment === 'dispatch' || !segment) {
    await dispatchHandler(req, res);
    return;
  }
  res.status(404).json({ ok: false, error: 'Rota de WhatsApp não encontrada.' });
}
