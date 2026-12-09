/* eslint-disable no-restricted-globals */
/**
 * Service Worker Push & Notification Click Handler — Mariane Quintiliano Nail Designer.
 * Importado automaticamente pelo Service Worker gerado pelo vite-plugin-pwa (`importScripts`),
 * mantendo `skipWaiting` + `clientsClaim` para auto-atualização silenciosa.
 */

self.addEventListener('push', (event) => {
  if (!event) return;

  let payload = {
    title: 'Mariane Quintiliano — Nail Designer',
    body: 'Você tem uma atualização na agenda.',
    url: '/',
    sound_enabled: true,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'mq-notification',
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title:
            typeof parsed.title === 'string' && parsed.title.trim()
              ? parsed.title.trim()
              : payload.title,
          body:
            typeof parsed.body === 'string' && parsed.body.trim()
              ? parsed.body.trim()
              : payload.body,
          url:
            typeof parsed.url === 'string' &&
            (parsed.url.startsWith('/') || parsed.url.startsWith('#'))
              ? parsed.url
              : '/',
          sound_enabled: parsed.sound_enabled !== false,
          icon:
            typeof parsed.icon === 'string' && parsed.icon.startsWith('/')
              ? parsed.icon
              : '/pwa-192x192.png',
          badge:
            typeof parsed.badge === 'string' && parsed.badge.startsWith('/')
              ? parsed.badge
              : '/pwa-192x192.png',
          tag:
            typeof parsed.tag === 'string' && parsed.tag.trim()
              ? parsed.tag.trim()
              : 'mq-notification',
        };
      }
    }
  } catch {
    try {
      const text = event.data ? event.data.text() : '';
      if (text) payload.body = text;
    } catch {
      // mantém fallback seguro
    }
  }

  const options = {
    body: payload.body,
    icon: payload.icon,
    badge: payload.badge,
    tag: payload.tag,
    renotify: true,
    silent: !payload.sound_enabled,
    vibrate: payload.sound_enabled ? [180, 80, 180] : undefined,
    data: { url: payload.url },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  if (!event || !event.notification) return;
  event.notification.close();

  const rawUrl =
    event.notification.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/';

  const safePath =
    rawUrl.startsWith('/') && !rawUrl.startsWith('//')
      ? rawUrl
      : rawUrl.startsWith('#')
        ? `/${rawUrl}`
        : '/';

  const targetUrl = new URL(safePath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && 'focus' in client) {
            if ('navigate' in client && typeof client.navigate === 'function') {
              return client
                .navigate(targetUrl)
                .then((navigated) => (navigated ? navigated.focus() : client.focus()))
                .catch(() => client.focus());
            }
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      }),
  );
});
