import { useEffect, useRef, useState } from 'react';

/**
 * Abort previous reads when navigating so stale mail never replaces the current selection.
 *
 * The previous value stays visible while a reload is in flight. Refreshes happen after
 * every action (mark read, star, the one-minute poll) and blanking the view for each
 * one made the whole screen flash, so keep the last data until the new data arrives.
 *
 * Pass `resetKey` for the query the loader reads (folder, search, ...). When it changes
 * the data belongs to something else and must be dropped; ordinary reloads keep it.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, resetKey?: unknown) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const lastResetKey = useRef(resetKey);
  useEffect(() => {
    const reset = !Object.is(lastResetKey.current, resetKey);
    lastResetKey.current = resetKey;
    const controller = new AbortController();
    setState(previous => ({ data: reset ? undefined : previous.data, loading: true }));
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ data, loading: false });
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setState(previous => ({
        data: previous.data,
        error: err instanceof Error ? err.message : '読み込みに失敗しました。',
        loading: false,
      }));
    });
    return () => controller.abort();
  }, [load]);
  return state;
}
