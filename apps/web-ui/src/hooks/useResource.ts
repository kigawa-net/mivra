import { useEffect, useRef, useState } from 'react';

export interface ResourceState<T> {
  data?: T;
  error?: string;
  loading: boolean;
}

/**
 * Keep the last value on a plain refresh, but drop it when the query changed.
 * Showing the old data while the same query reloads avoids the blank flash that
 * every action (mark read, star, the one-minute poll) used to cause.
 */
export function beginReload<T>(previous: ResourceState<T>, reset: boolean): ResourceState<T> {
  return { data: reset ? undefined : previous.data, loading: true };
}

/**
 * Abort previous reads when navigating so stale mail never replaces the current selection.
 *
 * The previous value stays visible while a reload is in flight. Refreshes happen after
 * every action (mark read, star, the one-minute poll) and blanking the view for each
 * one made the whole screen flash, so keep the last data until the new data arrives.
 *
 * Pass `resetKey` for the query the loader reads (folder, search, ...). When it changes
 * the data belongs to something else and must be dropped; ordinary reloads keep it.
 * It has to change together with `load`, which is the effect dependency.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, resetKey?: string | number | boolean) {
  const [state, setState] = useState<ResourceState<T>>({ loading: true });
  const lastResetKey = useRef(resetKey);
  useEffect(() => {
    const reset = !Object.is(lastResetKey.current, resetKey);
    lastResetKey.current = resetKey;
    const controller = new AbortController();
    setState(previous => beginReload(previous, reset));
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
