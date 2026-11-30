import { useState, type FormEvent } from 'react';
import { api, type Domain } from '../api';
import { LoadMore, Notice, StatusSelect, TenantSelect } from '../components';
import { errorText, usePagedList, useTenants } from '../hooks';

const STATUSES = ['pending', 'verified', 'failed', 'disabled'] as const;

export default function Domains() {
  const tenants = useTenants();
  const [tenantId, setTenantId] = useState('');
  const list = usePagedList<Domain>('/domains', { tenantId, limit: '50' }, tenantId !== '');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await list.reload(); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/domains', { tenant_id: tenantId, domain }); setDomain(''); });
  };
  const patch = (d: Domain, fields: Record<string, unknown>) => run(() => api('PATCH', `/domains/${d.id}`, fields));
  const remove = (d: Domain) => {
    if (!window.confirm(`${d.domain} を削除しますか?`)) return;
    void run(() => api('DELETE', `/domains/${d.id}`));
  };

  return (
    <section>
      <h2>ドメイン</h2>
      <TenantSelect tenants={tenants.items} value={tenantId} onChange={setTenantId} />
      {tenantId && (
        <form className="inline-form" onSubmit={create}>
          <label>ドメイン<input value={domain} onChange={(e) => setDomain(e.target.value)} required placeholder="example.com" /></label>
          <button className="primary" type="submit">作成</button>
        </form>
      )}
      <Notice error={error || list.error} />
      {tenantId ? (
        <table>
          <thead><tr><th>ドメイン</th><th>状態</th><th>確認トークン (TXT)</th><th>DKIM</th><th>DMARC</th><th>作成日時</th><th /></tr></thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{d.domain}</td>
                <td><StatusSelect value={d.status} options={STATUSES} onChange={(status) => void patch(d, { status })} /></td>
                <td><code>{d.verification_token ?? '—'}</code></td>
                <td><input type="checkbox" checked={d.dkim_verified === 1} onChange={(e) => void patch(d, { dkim_verified: e.target.checked ? 1 : 0 })} /></td>
                <td><input type="checkbox" checked={d.dmarc_verified === 1} onChange={(e) => void patch(d, { dmarc_verified: e.target.checked ? 1 : 0 })} /></td>
                <td>{d.created_at}</td>
                <td><button onClick={() => remove(d)}>削除</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="empty">テナントを選択してください。</p>}
      {tenantId && !list.loading && list.items.length === 0 && <p className="empty">ドメインがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
