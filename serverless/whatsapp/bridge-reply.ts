import {
  applyApiSecurityHeaders,
  readJsonBody,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  finalizeBotOutboundDelivery,
  parseBridgeInboundPayload,
  processInboundWhatsappMessage,
  safeSecretCompare,
} from '../utils/whatsappBotEngine.ts';

function extractBridgeSecret(req: ApiRequest): string {
  const customHeader = req.headers?.['x-bot-secret'];
  const fromCustom = (
    Array.isArray(customHeader) ? customHeader[0] : customHeader
  )?.trim();
  if (fromCustom) return fromCustom;

  const authHeader = req.headers?.authorization;
  const fromAuth = (Array.isArray(authHeader) ? authHeader[0] : authHeader)?.trim();
  if (fromAuth && /^bearer\s+/i.test(fromAuth)) {
    return fromAuth.replace(/^bearer\s+/i, '').trim();
  }
  return '';
}

export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'Método não permitido.' });
    return;
  }

  const expectedSecret = (process.env.WHATSAPP_BRIDGE_SECRET ?? '').trim();
  if (!expectedSecret) {
    res.status(503).json({
      ok: false,
      error: 'WHATSAPP_BRIDGE_SECRET não configurado no servidor.',
    });
    return;
  }

  const providedSecret = extractBridgeSecret(req);
  if (!safeSecretCompare(providedSecret, expectedSecret)) {
    res.status(401).json({ ok: false, error: 'Segredo da ponte inválido.' });
    return;
  }

  const body = readJsonBody<Record<string, unknown>>(req);
  const parsed = parseBridgeInboundPayload(body);

  if (!parsed) {
    res.status(400).json({
      ok: false,
      error: 'Payload inválido. Envie { query: { sender, message } } ou { senderPhone, messageText }.',
    });
    return;
  }

  if (parsed.ignore) {
    if (parsed.format === 'autoresponder_wa') {
      res.status(200).json({ replies: [] });
      return;
    }
    res.status(200).json({
      ok: true,
      shouldReply: false,
      replyText: null,
      reason: 'ignored_event',
    });
    return;
  }

  const resolved = await processInboundWhatsappMessage({
    senderPhone: parsed.senderPhone,
    inboundText: parsed.inboundText,
    waMessageId: parsed.waMessageId,
    provider: 'universal_bridge',
  });

  if (resolved.shouldReply && resolved.replyText) {
    await finalizeBotOutboundDelivery({
      result: resolved,
      delivered: true,
      outboundWaMessageId: null,
    });
  }

  if (parsed.format === 'autoresponder_wa') {
    res.status(200).json({
      replies:
        resolved.shouldReply && resolved.replyText
          ? [{ message: resolved.replyText }]
          : [],
    });
    return;
  }

  res.status(200).json({
    ok: true,
    duplicate: resolved.duplicate,
    shouldReply: resolved.shouldReply,
    action: resolved.action,
    reason: resolved.reason,
    replyText: resolved.replyText,
  });
}
