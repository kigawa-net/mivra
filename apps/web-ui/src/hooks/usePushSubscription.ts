import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';

/** Decode a base64url string into bytes for PushManager's applicationServerKey. */
function urlBase64ToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
  return out;
}

function pushSupported(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && typeof Notification !== 'undefined';
}

/**
 * Background (closed-tab) push subscription state. An empty push wakes the
 * service worker, which fetches the latest message over the API.
 */
export function usePushSubscription() {
  const supported = pushSupported();
  const [vapidKey, setVapidKey] = useState<string | null | undefined>(undefined);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    (async () => {
      try {
        const { publicKey } = await api.vapidPublicKey();
        if (cancelled) return;
        setVapidKey(publicKey);
        if (!publicKey) return; // Push is not configured on the server.
        const registration = await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        if (cancelled) return;
        if (existing) {
          // Re-register server-side so a pruned row (e.g. after a 410) comes back.
          try {
            const raw = existing.toJSON();
            if (raw.endpoint && raw.keys?.p256dh && raw.keys?.auth) {
              await api.subscribePush(raw.endpoint, { p256dh: raw.keys.p256dh, auth: raw.keys.auth });
              if (!cancelled) setSubscribed(true);
            }
          } catch {
            if (!cancelled) setSubscribed(true);
          }
        }
      } catch {
        if (!cancelled) setVapidKey(null);
      }
    })();
    return () => { cancelled = true; };
  }, [supported]);

  const enable = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      if (Notification.permission === 'default') {
        const result = await Notification.requestPermission();
        if (result !== 'granted') throw new Error('通知が許可されませんでした。');
      } else if (Notification.permission === 'denied') {
        throw new Error('ブラウザで通知がブロックされています。サイト設定から許可してください。');
      }
      const { publicKey } = await api.vapidPublicKey();
      if (!publicKey) throw new Error('サーバーでプッシュ通知が設定されていません。');
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(publicKey),
      });
      const raw = subscription.toJSON();
      if (!raw.endpoint || !raw.keys?.p256dh || !raw.keys?.auth) {
        throw new Error('購読情報の取得に失敗しました。');
      }
      await api.subscribePush(raw.endpoint, { p256dh: raw.keys.p256dh, auth: raw.keys.auth });
      setSubscribed(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'プッシュ通知の有効化に失敗しました。');
    } finally {
      setBusy(false);
    }
  }, []);

  const disable = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (existing?.endpoint) {
        try { await api.unsubscribePush(existing.endpoint); } catch { /* row may already be gone */ }
        await existing.unsubscribe();
      }
      setSubscribed(false);
    } catch {
      setError('プッシュ通知の解除に失敗しました。');
    } finally {
      setBusy(false);
    }
  }, []);

  return { supported, vapidKey, subscribed, busy, error, enable, disable };
}
