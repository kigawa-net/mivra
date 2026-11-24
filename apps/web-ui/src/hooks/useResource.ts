import { useEffect, useState } from 'react';

/** Abort previous reads when navigating so stale mail never replaces the current selection. */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ data, loading: false });
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setState({ error: err instanceof Error ? err.message : '読み込みに失敗しました。', loading: false });
    });
    return () => controller.abort();
  }, [load]);
  return state;
}
