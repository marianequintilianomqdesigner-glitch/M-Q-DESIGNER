/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, NetworkOnly } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope;

const DEFAULT_NOTIFICATION_ICON = '/mq-logo-192-v4.png';
const DEFAULT_NOTIFICATION_BADGE = '/mq-logo-192-v4.png';

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();

// Precache gerado automaticamente pelo vite-plugin-pwa (injectManifest)
precacheAndRoute(self.__WB_MANIFEST);

// 1. version.json sempre da rede para detecção imediata de novas versões
registerRoute(
  ({ url }) => url.pathname === '/version.json',
  new NetworkOnly(),
);

// 2. manifest.webmanifest priorizando rede com fallback em cache
registerRoute(
  ({ url }) => url.pathname === '/manifest.webmanifest',
  new NetworkFirst({
    cacheName: 'mq-manifest-cache',
    networkTimeoutSeconds: 3,
  }),
);

// 3. Navegações de página (HTML) priorizando rede com fallback offline
registerRoute(
  ({ request }) => request.mode === 'navigate',
  new NetworkFirst({
    cacheName: 'mq-pages-cache',
    networkTimeoutSeconds: 4,
  }),
);

// 4. Fontes Google em CacheFirst duradouro
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  }),
);

interface IncomingPushPayload {
  readonly title?: string;
  readonly body?: string;
  readonly url?: string;
  readonly action_url?: string;
  readonly notification_id?: string | null;
  readonly tag?: string;
  readonly sound_enabled?: boolean;
  readonly icon?: string;
  readonly badge?: string;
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

// 5. Recebimento de Web Push (VAPID)
self.addEventListener('push', (event: PushEvent) => {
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

  const options: NotificationOptions & {
    renotify?: boolean;
    vibrate?: number[];
  } = {
    body,
    icon: payload.icon || DEFAULT_NOTIFICATION_ICON,
    badge: payload.badge || DEFAULT_NOTIFICATION_BADGE,
    tag: payload.tag || `mq-notif-${Date.now()}`,
    renotify: true,
    silent: !soundEnabled,
    data: {
      url: targetUrl,
      notificationId: payload.notification_id ?? null,
    },
  };

  if (soundEnabled) {
    options.vibrate = [140, 60, 140];
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

// 6. Clique na notificação — abre exatamente a rota da conversa/notificação
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();

  const data = (event.notification.data ?? {}) as {
    url?: string;
    notificationId?: string | null;
  };
  const targetUrl = sanitizeSafeTargetUrl(data.url);
  const notificationId =
    typeof data.notificationId === 'string' ? data.notificationId : null;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          if (
            client.url.startsWith(self.location.origin) &&
            'focus' in client
          ) {
            await client.focus();
            client.postMessage({
              type: 'MQ_OPEN_NOTIFICATION_URL',
              url: targetUrl,
              notificationId,
            });
            return;
          }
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
