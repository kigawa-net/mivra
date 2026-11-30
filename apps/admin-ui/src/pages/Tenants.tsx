import { useState, type FormEvent } from 'react';
import { api, type Status, type Tenant } from '../api';
import { LoadMore, Notice, StatusSelect } from '../components';
import { errorText, usePagedList } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];

export default function Tenants() {
  const list = usePagedList<Tenant>('/tenants', {});
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  async function create(e: FormEvent) {
    e.preventDefault();
    setError('');
    try { await api('POST', '/tenants', { name }); setName(''); await list.reload(); } catch (err) { setError(errorText(err)); }
  }
  async function setStatus(id: string, status: Status) {
    setError('');
    try { await api('PATCH', `/tenants/${id}`, { status }); await list.reload(); } catch (err) { setError(errorText(err)); }
  }

  return (
    <section>
      <h2>テナント</h2>
      <form className="inline-form" onSubmit={create}>
        <label>テナント名<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <button className="primary" type="submit">作成</button>
      </form>
      <Notice error={error || list.error} />
      <table>
        <thead><tr><th>ID</th><th>名前</th><th>状態</th><th>作成日時</th></tr></thead>
        <tbody>
          {list.items.map((t) => (
            <tr key={t.id}>
              <td><code>{t.id}</code></td><td>{t.name}</td>
              <td><StatusSelect value={t.status} options={STATUSES} onChange={(s) => void setStatus(t.id, s)} /></td>
              <td>{t.created_at}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.loading && list.items.length === 0 && <p className="empty">テナントがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
