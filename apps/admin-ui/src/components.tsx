import type { Tenant } from './api';

export function TenantSelect({ tenants, value, onChange }: { tenants: Tenant[]; value: string; onChange: (id: string) => void }) {
  return (
    <label>テナント
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">選択してください</option>
        {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.id.slice(0, 8)})</option>)}
      </select>
    </label>
  );
}

export function StatusSelect<S extends string>({ value, options, onChange }: { value: S; options: readonly S[]; onChange: (status: S) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as S)}>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

export function Notice({ error }: { error: string }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  if (loading) return <p className="muted">読み込み中…</p>;
  return hasMore ? <button className="load-more" onClick={onClick}>さらに読み込む</button> : null;
}
