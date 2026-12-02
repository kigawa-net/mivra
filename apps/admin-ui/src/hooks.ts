import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, listPath, type Page, type Tenant } from './api';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs an async action over ids in small batches so large selections stay responsive. */
export async function runBatched(ids: string[], action: (id: string) => Promise<unknown>, batchSize = 10): Promise<void> {
  for (let index = 0; index < ids.length; index += batchSize) {
    await Promise.all(ids.slice(index, index + batchSize).map(action));
  }
}

/** Transient success message that clears itself after `duration` ms. */
export function useFlash(duration = 4000) {
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), duration);
    return () => window.clearTimeout(timer);
  }, [message, duration]);
  return [message, setMessage] as const;
}

/** Cursor-paginated list. `path === null` disables loading (e.g. no tenant selected yet). */
export function usePagedList<T>(base: string, params: Record<string, string | undefined>, enabled = true) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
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

const TENANT_KEY = 'mivra.admin.tenant';

/** Tenant filter shared by the admin pages; the choice survives tab moves and reloads. */
export function useStoredTenant() {
  const [tenantId, setTenantId] = useState(() => {
    try { return window.localStorage.getItem(TENANT_KEY) ?? ''; } catch { return ''; }
  });
  const update = useCallback((id: string) => {
    setTenantId(id);
    try {
      if (id) window.localStorage.setItem(TENANT_KEY, id);
      else window.localStorage.removeItem(TENANT_KEY);
    } catch { /* storage can be unavailable in private modes */ }
  }, []);
  return [tenantId, update] as const;
}

/** Stored tenant plus the tenant list, dropping a stale id that is no longer returned by the API. */
export function useTenantContext() {
  const tenants = useTenants();
  const [params, setParams] = useSearchParams();
  const urlTenantId = params.get('tenant') ?? '';
  const [storedTenantId, setStoredTenantId] = useStoredTenant();
  const tenantId = urlTenantId || storedTenantId;

  const setTenantId = useCallback((id: string) => {
    setStoredTenantId(id);
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('tenant', id);
      else next.delete('tenant');
      return next;
    });
  }, [setStoredTenantId, setParams]);

  // Adopt a shared link's tenant once, so later navigation keeps the same tenant.
  const adopted = useRef(false);
  useEffect(() => {
    if (adopted.current) return;
    adopted.current = true;
    if (urlTenantId && urlTenantId !== storedTenantId) setStoredTenantId(urlTenantId);
  }, [urlTenantId, storedTenantId, setStoredTenantId]);

  useEffect(() => {
    if (!tenantId || tenants.loading || tenants.error || tenants.hasMore) return;
    if (tenants.items.some((tenant) => tenant.id === tenantId)) return;
    setStoredTenantId('');
    if (urlTenantId) {
      setParams((current) => {
        const next = new URLSearchParams(current);
        next.delete('tenant');
        return next;
      });
    }
  }, [tenantId, urlTenantId, tenants.loading, tenants.error, tenants.hasMore, tenants.items, setStoredTenantId, setParams]);

  return { tenants, tenantId, setTenantId };
}
