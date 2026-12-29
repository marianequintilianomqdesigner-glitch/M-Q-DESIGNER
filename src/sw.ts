/// <reference lib="webworker" />

declare let self: ServiceWorkerGlobalScope;

// Blindagem anti ERR_FAILED (2026-12-29): este Service Worker nunca
// intercepta requisições. Sem listener de fetch e sem sequestro de resposta, o
// navegador usa a rede nativa para navegações, redirects, chunks e APIs,
// o que elimina a tela de erro após deploys e na troca de domínio com
// redirect. As únicas responsabilidades são push, clique em notificação
// e atualização imediata via SKIP_WAITING.
const SW_VERSION = 'mq-safe-2026-12-29-v1';
const DEFAULT_NOTIFICATION_ICON = '/mq-logo-192-v4.png';
const DEFAULT_NOTIFICATION_BADGE = '/mq-favicon-64-v4.png';
const MQ_OTP_BROADCAST_CHANNEL = 'mq-otp-channel';

(self as unknown as { __MQ_SW_VERSION?: string }).__MQ_SW_VERSION =
  SW_VERSION;

// Ponto de injeção do vite-plugin-pwa mantido apenas para o build gerar
// este arquivo em /sw.js. O manifesto injetado não é roteado nem servido
// pelo SW: nenhum ativo passa por interceptação de fetch.
const injectedPrecacheManifest = (
  self as unknown as { __WB_MANIFEST?: unknown }
).__WB_MANIFEST;
void injectedPrecacheManifest;

self.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

interface IncomingPushPayload {
  readonly type?: string;
  readonly otpCode?: string | null;
  readonly targetUserId?: string | null;
  readonly title?: string;
  readonly body?: string;
  readonly url?: string;
  readonly action_url?: string;
  readonly notification_id?: string | null;
  readonly tag?: string;
  readonly sound_enabled?: boolean;
  readonly icon?: string;
  readonly badge?: string;
  readonly timestamp?: number;
}

function sanitizeSafeTargetUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed) return '/';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.slice(0, 240);
  }
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`.slice(0, 240);
    }
  } catch {
    // Fallback seguro para raiz
  }
  return '/';
}

// 5. Recebimento de Web Push (VAPID) — estilo WhatsApp/Facebook + auto-broadcast de OTP
self.addEventListener('push', (event: PushEvent) => {
  event.waitUntil(
    (async () => {
      try {
        let payload: IncomingPushPayload = {};
        if (event.data) {
          try {
            payload = event.data.json() as IncomingPushPayload;
          } catch {
            try {
              payload = { body: event.data.text() };
            } catch {
              payload = {};
            }
          }
        }

        const title =
          typeof payload.title === 'string' && payload.title.trim()
            ? payload.title.trim()
            : 'Mariane Quintiliano — Nail Designer';

        const body =
          typeof payload.body === 'string' && payload.body.trim()
            ? payload.body.trim()
            : 'Você recebeu uma nova atualização no aplicativo.';

        const targetUrl = sanitizeSafeTargetUrl(payload.action_url ?? payload.url);
        const soundEnabled = payload.sound_enabled !== false;
        const otpCode =
          typeof payload.otpCode === 'string' && /^\d{6}$/.test(payload.otpCode.trim())
            ? payload.otpCode.trim()
            : null;
        const targetUserId =
          typeof payload.targetUserId === 'string' && payload.targetUserId.trim()
            ? payload.targetUserId.trim()
            : null;
        const payloadType =
          typeof payload.type === 'string' && payload.type.trim()
            ? payload.type.trim()
            : 'notification';

        // Quando for código de acesso (1º login), transmite imediatamente para todas as abas abertas
        // para auto-preencher e entrar automaticamente sem a cliente precisar digitar!
        if (payloadType === 'access_code_otp' && otpCode) {
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              const channel = new BroadcastChannel(MQ_OTP_BROADCAST_CHANNEL);
              channel.postMessage({
                type: 'access_code_otp',
                otpCode,
                targetUserId,
                url: targetUrl,
              });
              channel.close();
            }
          } catch {
            // Segue com postMessage direto para os clients
          }

          try {
            const windowClients = await self.clients.matchAll({
              type: 'window',
              includeUncontrolled: true,
            });
            for (const client of windowClients) {
              client.postMessage({
                type: 'access_code_otp',
                otpCode,
                targetUserId,
                url: targetUrl,
              });
            }
          } catch {
            // Não impede a exibição da notificação nativa
          }
        }

        const options: NotificationOptions & {
          renotify?: boolean;
          vibrate?: number[];
          timestamp?: number;
          actions?: Array<{ action: string; title: string }>;
        } = {
          body,
          icon: payload.icon || DEFAULT_NOTIFICATION_ICON,
          badge: payload.badge || DEFAULT_NOTIFICATION_BADGE,
          tag: payload.tag || `mq-notif-${Date.now()}`,
          renotify: true,
          silent: !soundEnabled,
          timestamp:
            typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
              ? payload.timestamp
              : Date.now(),
          actions: [
            {
              action: 'open',
              title: payloadType === 'access_code_otp' ? 'Confirmar agora' : 'Abrir agora',
            },
          ],
          data: {
            url: targetUrl,
            type: payloadType,
            otpCode,
            targetUserId,
            notificationId: payload.notification_id ?? null,
          },
        };

        if (soundEnabled) {
          options.vibrate = [200, 100, 200];
        }

        await self.registration.showNotification(title, options);
      } catch {
        // Garante que o Service Worker nunca falhe silenciosamente sem cumprir waitUntil
      }
    })(),
  );
});

function normalizeNotificationTargetUrl(raw: unknown): string {
  const sanitized = sanitizeSafeTargetUrl(raw);
  const normalizedLower = sanitized.toLowerCase();
  if (
    normalizedLower === '/cliente/pendencias' ||
    normalizedLower.startsWith('/cliente/pendencias?') ||
    normalizedLower === '/pendencias'
  ) {
    return '/cliente/pendencias';
  }
  if (
    normalizedLower === '/admin/pendencias' ||
    normalizedLower.startsWith('/admin/pendencias?')
  ) {
    return '/admin/pendencias';
  }
  if (
    normalizedLower === '/admin/notificacoes' ||
    normalizedLower.startsWith('/admin/notificacoes?')
  ) {
    return '/admin/notificacoes';
  }
  if (
    normalizedLower === '/admin/equipe' ||
    normalizedLower.startsWith('/admin/equipe?')
  ) {
    return '/admin/equipe';
  }
  if (
    normalizedLower === '/cliente/historico' ||
    normalizedLower.startsWith('/cliente/historico?')
  ) {
    return '/cliente/historico';
  }
  if (
    normalizedLower === '/cliente/agendamentos' ||
    normalizedLower.startsWith('/cliente/agendamentos?')
  ) {
    return '/cliente/agendamentos';
  }
  if (
    normalizedLower === '/admin/agendamentos' ||
    normalizedLower.startsWith('/admin/agendamentos?')
  ) {
    return '/admin/agendamentos';
  }
  return sanitized;
}

// 6. Clique na notificação — foca janela existente ou abre exatamente a rota de destino
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();

  const data = (event.notification.data ?? {}) as {
    url?: string;
    action_url?: string;
    type?: string;
    otpCode?: string | null;
    targetUserId?: string | null;
    notificationId?: string | null;
  };
  const targetUrl = normalizeNotificationTargetUrl(data.action_url ?? data.url);
  const notificationId =
    typeof data.notificationId === 'string' ? data.notificationId : null;
  const otpCode =
    typeof data.otpCode === 'string' && /^\d{6}$/.test(data.otpCode)
      ? data.otpCode
      : null;
  const targetUserId =
    typeof data.targetUserId === 'string' ? data.targetUserId : null;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        const sameOriginClients = clientList.filter(
          (client) =>
            client.url.startsWith(self.location.origin) && 'focus' in client,
        );
        const preferredClient =
          sameOriginClients.find((client) => client.focused) ??
          sameOriginClients[0];

        if (preferredClient) {
          await preferredClient.focus();
          if (otpCode) {
            preferredClient.postMessage({
              type: 'access_code_otp',
              otpCode,
              targetUserId,
              url: targetUrl,
            });
          }
          preferredClient.postMessage({
            type: 'MQ_OPEN_NOTIFICATION_URL',
            url: targetUrl,
            otpCode,
            targetUserId,
            notificationId,
          });
          return;
        }
        if (self.clients.openWindow) {
          await self.clients.openWindow(targetUrl);
        }
      }),
  );
});

// 7. Mensagem para atualização imediata do Service Worker
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const payload = event.data as { type?: string } | null;
  if (payload?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});
