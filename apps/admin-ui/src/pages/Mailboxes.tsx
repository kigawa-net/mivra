import { useState } from 'react';
import { api, type Mailbox } from '../api';
import { LoadMore, Notice, StatusSelect, TenantSelect } from '../components';
import { errorText, usePagedList, useTenants } from '../hooks';

const STATUSES = ['active', 'disabled'] as const;

export default function Mailboxes() {
  const tenants = useTenants();
  const [tenantId, setTenantId] = useState('');
  const list = usePagedList<Mailbox>('/mailboxes', { tenantId, limit: '50' }, tenantId !== '');
  const [error, setError] = useState('');

  async function setStatus(id: string, status: Mailbox['status']) {
    setError('');
    try { await api('PATCH', `/mailboxes/${id}`, { status }); await list.reload(); } catch (err) { setError(errorText(err)); }
  }

  return (
    <section>
      <h2>メールボックス</h2>
      <TenantSelect tenants={tenants.items} value={tenantId} onChange={setTenantId} />
      <Notice error={error || list.error} />
      {tenantId ? (
        <table>
          <thead><tr><th>ID</th><th>アドレス</th><th>状態</th></tr></thead>
          <tbody>
            {list.items.map((m) => (
              <tr key={m.id}>
                <td><code>{m.id}</code></td>
                <td>{String(m.address ?? m.email ?? m.local_part ?? '')}</td>
                <td><StatusSelect value={m.status} options={STATUSES} onChange={(s) => void setStatus(m.id, s)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="empty">テナントを選択してください。</p>}
      {tenantId && !list.loading && list.items.length === 0 && <p className="empty">メールボックスがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
