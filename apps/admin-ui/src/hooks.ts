import { useCallback, useEffect, useState } from 'react';
import { api, listPath, type Page, type Tenant } from './api';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Cursor-paginated list. `path === null` disables loading (e.g. no tenant selected yet). */
export function usePagedList<T>(base: string, params: Record<string, string | undefined>, enabled = true) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const key = JSON.stringify(params);

  const load = useCallback(async (after: string | null, append: boolean) => {
    setLoading(true);
    setError('');
    try {
      const result = await api<Page<T>>('GET', listPath(base, JSON.parse(key) as Record<string, string | undefined>, after));
      setItems((current) => (append ? [...current, ...result.items] : result.items));
      setCursor(result.hasMore ? result.nextCursor : null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [base, key]);

  useEffect(() => {
    if (!enabled) { setItems([]); setCursor(null); return; }
    void load(null, false);
  }, [enabled, load]);

  return { items, loading, error, hasMore: cursor !== null, reload: () => load(null, false), more: () => load(cursor, true), setError };
}

export function useTenants() {
  return usePagedList<Tenant>('/tenants', { limit: '100' });
}
