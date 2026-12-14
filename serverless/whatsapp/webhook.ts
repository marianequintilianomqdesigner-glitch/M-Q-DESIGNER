import {
  applyApiSecurityHeaders,
  readJsonBody,
  readQueryParam,
  type ApiRequest,
  type ApiResponse,
} from '../../server/lib/http.ts';
import {
  finalizeBotOutboundDelivery,
  processInboundWhatsappMessage,
  safeSecretCompare,
  verifyMetaWebhookSignature,
} from '../utils/whatsappBotEngine.ts';

interface MetaWebhookText {
  readonly body?: string;
}

interface MetaWebhookMessage {
  readonly from?: string;
  readonly id?: string;
  readonly type?: string;
  readonly text?: MetaWebhookText;
  readonly button?: { readonly text?: string };
  readonly interactive?: {
    readonly button_reply?: { readonly title?: string };
    readonly list_reply?: { readonly title?: string };
  };
}

interface MetaWebhookValue {
  readonly messages?: MetaWebhookMessage[];
  readonly statuses?: unknown[];
}

interface MetaWebhookChange {
  readonly field?: string;
  readonly value?: MetaWebhookValue;
}

interface MetaWebhookEntry {
  readonly id?: string;
  readonly changes?: MetaWebhookChange[];
}

interface MetaWebhookPayload {
  readonly object?: string;
  readonly entry?: MetaWebhookEntry[];
}

function sendPlainText(res: ApiResponse, statusCode: number, text: string): void {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (typeof res.send === 'function') {
    const targeted = res.status(statusCode);
    targeted.send?.(text);
    return;
  }
  if (typeof res.end === 'function') {
    const targeted = res.status(statusCode);
    targeted.end?.(text);
    return;
  }
  res.status(statusCode).json({ challenge: text });
}

function extractInboundText(msg: MetaWebhookMessage): string {
  if (typeof msg.text?.body === 'string' && msg.text.body.trim()) {
    return msg.text.body.trim();
  }
  if (typeof msg.button?.text === 'string' && msg.button.text.trim()) {
    return msg.button.text.trim();
  }
  if (
    typeof msg.interactive?.button_reply?.title === 'string' &&
    msg.interactive.button_reply.title.trim()
  ) {
    return msg.interactive.button_reply.title.trim();
  }
  if (
    typeof msg.interactive?.list_reply?.title === 'string' &&
    msg.interactive.list_reply.title.trim()
  ) {
    return msg.interactive.list_reply.title.trim();
  }
  return 'olá';
}

function resolveMetaCredentials(): {
  readonly accessToken: string;
  readonly phoneNumberId: string;
  readonly apiVersion: string;
} {
  const accessToken = (
    process.env.META_WHATSAPP_ACCESS_TOKEN ??
    process.env.WHATSAPP_CLOUD_API_TOKEN ??
    ''
  ).trim();
  const phoneNumberId = (
    process.env.META_WHATSAPP_PHONE_NUMBER_ID ??
    process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID ??
    process.env.WHATSAPP_PHONE_NUMBER_ID ??
    ''
  ).trim();
  const apiVersion = (process.env.WHATSAPP_CLOUD_API_VERSION ?? 'v21.0').trim();
  return { accessToken, phoneNumberId, apiVersion };
}

/**
 * Envia EXCLUSIVAMENTE mensagem de texto livre (`type: "text"`) dentro da
 * janela gratuita de 24h iniciada pela cliente. NUNCA usa `type: "template"`.
 */
async function sendMetaFreeWindowTextReply(params: {
  readonly to: string;
  readonly body: string;
}): Promise<{
  readonly delivered: boolean;
  readonly outboundWaMessageId: string | null;
  readonly errorDetail: string | null;
}> {
  const { accessToken, phoneNumberId, apiVersion } = resolveMetaCredentials();
  if (!accessToken || !phoneNumberId) {
    return {
      delivered: false,
      outboundWaMessageId: null,
      errorDetail: 'META_WHATSAPP_ACCESS_TOKEN ou META_WHATSAPP_PHONE_NUMBER_ID ausente',
    };
  }

  const recipient = params.to.replace(/\D/g, '');
  if (!recipient) {
    return {
      delivered: false,
      outboundWaMessageId: null,
      errorDetail: 'Destinatário sem dígitos válidos',
    };
  }

  const endpoint = `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: {
          preview_url: false,
          body: params.body,
        },
      }),
      signal: controller.signal,
    });

    const payload = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };

    if (!response.ok) {
      return {
        delivered: false,
        outboundWaMessageId: null,
        errorDetail:
          payload.error?.message ?? `Meta Graph API HTTP ${response.status}`,
      };
    }

    const outboundId =
      typeof payload.messages?.[0]?.id === 'string'
        ? payload.messages[0].id
        : null;

    return {
      delivered: true,
      outboundWaMessageId: outboundId,
      errorDetail: null,
    };
  } catch (err) {
    return {
      delivered: false,
      outboundWaMessageId: null,
      errorDetail: err instanceof Error ? err.message : 'network_error',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export default async function handler(
  req: ApiRequest,
  res: ApiResponse,
): Promise<void> {
  applyApiSecurityHeaders(res, { noIndex: true });

  // 1) Verificação oficial do Webhook pela Meta (GET)
  if (req.method === 'GET') {
    const mode = readQueryParam(req, 'hub.mode').trim();
    const token = readQueryParam(req, 'hub.verify_token').trim();
    const challenge = readQueryParam(req, 'hub.challenge');

    const expectedToken = (process.env.META_WHATSAPP_VERIFY_TOKEN ?? '').trim();
    if (!expectedToken) {
      res.status(503).json({
        ok: false,
        error: 'META_WHATSAPP_VERIFY_TOKEN não configurado no servidor.',
      });
      return;
    }

    if (mode === 'subscribe' && safeSecretCompare(token, expectedToken)) {
      sendPlainText(res, 200, challenge);
      return;
    }

    res.status(403).json({ ok: false, error: 'Token de verificação inválido.' });
    return;
  }

  // 2) Recebimento de mensagens da cliente via Meta Cloud API (POST)
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ ok: false, error: 'Método não permitido.' });
    return;
  }

  const appSecret = (process.env.META_WHATSAPP_APP_SECRET ?? '').trim();
  if (appSecret) {
    const rawPayload =
      req.rawBody !== undefined
        ? req.rawBody
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body ?? {});

    const sigHeader = req.headers?.['x-hub-signature-256'];
    if (!verifyMetaWebhookSignature(rawPayload, sigHeader, appSecret)) {
      res.status(401).json({ ok: false, error: 'Assinatura do webhook inválida.' });
      return;
    }
  }

  const body = readJsonBody<MetaWebhookPayload>(req);
  const entries = Array.isArray(body.entry) ? body.entry : [];

  let processedCount = 0;

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change.value;
      if (!value) continue;

      // Ignora completamente eventos de `statuses` (entregue/lido) para evitar loops.
      if (!Array.isArray(value.messages) || value.messages.length === 0) {
        continue;
      }

      for (const msg of value.messages) {
        const senderPhone = typeof msg.from === 'string' ? msg.from.trim() : '';
        const waMessageId = typeof msg.id === 'string' ? msg.id.trim() : null;
        if (!senderPhone) continue;

        const inboundText = extractInboundText(msg);

        const resolved = await processInboundWhatsappMessage({
          senderPhone,
          inboundText,
          waMessageId,
          provider: 'meta_cloud_free_window',
        });

        processedCount += 1;

        if (!resolved.shouldReply || !resolved.replyText) {
          continue;
        }

        const sendRes = await sendMetaFreeWindowTextReply({
          to: senderPhone,
          body: resolved.replyText,
        });

        await finalizeBotOutboundDelivery({
          result: resolved,
          delivered: sendRes.delivered,
          outboundWaMessageId: sendRes.outboundWaMessageId,
          errorDetail: sendRes.errorDetail,
        });
      }
    }
  }

  // A Meta exige resposta HTTP 200 rápida para confirmar recebimento
  res.status(200).json({ ok: true, received: processedCount });
}
