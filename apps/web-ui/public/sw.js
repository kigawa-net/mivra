/* mivra service worker: wakes on empty Web Push and shows the latest mail.
 * The push itself carries no content; the worker fetches the newest inbox
 * message over the authenticated API (same-origin cookies are included). */

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush());
});

async function handlePush() {
  let latest = null;
  try {
    const response = await fetch('/api/v1/push/latest', { credentials: 'same-origin' });
    if (response.ok) {
      const body = await response.json();
      latest = body && body.data ? body.data.latest : null;
    }
  } catch {
    latest = null;
  }
  const title = (latest && latest.subject) || '新着メール';
  const from = latest && latest.from_address ? latest.from_address : '';
  const mailbox = latest && latest.mailbox_address ? latest.mailbox_address : '';
  const detail = [from, mailbox].filter(Boolean).join(' ・ ');
  const url = latest
    ? `/mailboxes/${encodeURIComponent(latest.mailbox_id)}/messages/${encodeURIComponent(latest.message_id)}?folder=inbox`
    : '/';
  await self.registration.showNotification(title, {
    body: detail || undefined,
    tag: (latest && latest.message_id) || 'mivra-new-mail',
    data: { url },
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url ? event.notification.data.url : '/';
  event.waitUntil(focusOrOpen(url));
});

async function focusOrOpen(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.pathname === '/' || clientUrl.pathname.startsWith('/mailboxes')) {
        await client.focus();
        if ('navigate' in client && typeof client.navigate === 'function') {
          await client.navigate(url);
        } else {
          client.postMessage({ type: 'mivra:open', url });
        }
        return;
      }
    } catch {
      // Fall through to opening a new window.
    }
  }
  if (self.clients.openWindow) {
    await self.clients.openWindow(url);
  }
}

/* PWA: cache the app shell and static assets so the UI opens offline.
 * API responses are never cached (they contain mail and are per-session). */
const SHELL_CACHE = 'mivra-shell-v1';
const SHELL_PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/theme-init.js',
  '/icon-192.png',
  '/icon-512.png',
];
const SHELL_STATIC = new Set([
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/favicon-16.png',
  '/favicon-32.png',
  '/favicon-48.png',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/og.png',
  '/theme-init.js',
]);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(SHELL_PRECACHE);
    } catch {
      // A single missing asset must not block the worker install.
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // never cache mail

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstShell(request));
    return;
  }
  if (url.pathname.startsWith('/assets/') || SHELL_STATIC.has(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});

async function networkFirstShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put('/', response.clone());
    return response;
  } catch {
    return (await cache.match('/'))
      || (await cache.match(request))
      || new Response('オフラインです', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then(async (response) => {
    if (response.ok) await cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || (await network) || new Response('', { status: 504 });
}

