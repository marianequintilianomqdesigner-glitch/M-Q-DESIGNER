import {
  applyApiSecurityHeaders,
  type ApiRequest,
  type ApiResponse,
} from '../../../server/lib/http.ts';
import {
  handleBotHealth,
  handleBotStatus,
  handleBotTest,
} from './diagnostics.ts';
import { handleBotEnqueue, handleBotWorker } from './worker.ts';

export { type ProcessBotBatchResult } from './config.ts';
export { processGmailPushBotBatch, handleBotEnqueue, handleBotWorker } from './worker.ts';
export { handleBotHealth, handleBotStatus, handleBotTest } from './diagnostics.ts';

export default async function botRouter(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  const rawUrl = req.url ?? '';
  const pathname = rawUrl.split('?')[0].replace(/\/+$/, '');

  if (pathname.endsWith('/health')) {
    await handleBotHealth(req, res);
    return;
  }
  if (pathname.endsWith('/enqueue')) {
    await handleBotEnqueue(req, res);
    return;
  }
  if (pathname.endsWith('/gmail-push-worker') || pathname.endsWith('/worker')) {
    await handleBotWorker(req, res);
    return;
  }
  if (pathname.endsWith('/status')) {
    await handleBotStatus(req, res);
    return;
  }
  if (pathname.endsWith('/test')) {
    await handleBotTest(req, res);
    return;
  }

  res
    .status(404)
    .json({ ok: false, error: 'Rota do robô Gmail e Push não encontrada.' });
}
