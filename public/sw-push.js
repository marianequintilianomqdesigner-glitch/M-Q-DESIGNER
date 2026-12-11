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
    icon: '/mq-logo-192-v4.png',
    badge: '/mq-logo-192-v4.png',
    tag: 'mq-notification',
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        const candidateUrl =
          typeof parsed.action_url === 'string' && parsed.action_url.trim()
            ? parsed.action_url.trim()
            : typeof parsed.url === 'string' && parsed.url.trim()
              ? parsed.url.trim()
              : '';
        const notificationId =
          typeof parsed.notification_id === 'string' &&
          parsed.notification_id.trim()
            ? parsed.notification_id.trim()
            : null;
        const resolvedUrl =
          candidateUrl &&
          ((candidateUrl.startsWith('/') && !candidateUrl.startsWith('//')) ||
            candidateUrl.startsWith('#'))
            ? candidateUrl
            : notificationId
              ? `/notificacoes/${encodeURIComponent(notificationId)}`
              : '/';

        payload = {
          title:
            typeof parsed.title === 'string' && parsed.title.trim()
              ? parsed.title.trim()
              : payload.title,
          body:
            typeof parsed.body === 'string' && parsed.body.trim()
              ? parsed.body.trim()
              : payload.body,
          url: resolvedUrl,
          notification_id: notificationId,
          sound_enabled: parsed.sound_enabled !== false,
          icon:
            typeof parsed.icon === 'string' && parsed.icon.startsWith('/')
              ? parsed.icon
              : '/mq-logo-192-v4.png',
          badge:
            typeof parsed.badge === 'string' && parsed.badge.startsWith('/')
              ? parsed.badge
              : '/mq-logo-192-v4.png',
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
    data: {
      url: payload.url,
      action_url: payload.url,
      notification_id: payload.notification_id || null,
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  if (!event || !event.notification) return;
  event.notification.close();

  const data = event.notification.data || {};
  const notificationId =
    typeof data.notification_id === 'string' && data.notification_id.trim()
      ? data.notification_id.trim()
      : null;

  const rawUrl =
    typeof data.action_url === 'string' && data.action_url.trim()
      ? data.action_url.trim()
      : typeof data.url === 'string' && data.url.trim()
        ? data.url.trim()
        : notificationId
          ? `/notificacoes/${encodeURIComponent(notificationId)}`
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
            try {
              client.postMessage({
                type: 'MQ_OPEN_NOTIFICATION_URL',
                url: safePath,
                notificationId,
              });
            } catch {
              // fallback para navigate abaixo
            }
            if ('navigate' in client && typeof client.navigate === 'function') {
              return client
                .navigate(targetUrl)
                .then((navigated) =>
                  navigated ? navigated.focus() : client.focus(),
                )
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
