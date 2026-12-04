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

/* PWA installability: browsers expect a fetch handler. We deliberately do not
 * cache the app shell yet, so every request simply goes to the network. */
self.addEventListener('fetch', () => {
  // No respondWith(): the browser falls back to its normal network handling.
});
