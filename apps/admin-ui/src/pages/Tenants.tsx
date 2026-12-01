import { useState, type FormEvent } from 'react';
import { api, type Status, type Tenant } from '../api';
import { LoadMore, Notice, StatusSelect } from '../components';
import { errorText, usePagedList } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];

export default function Tenants() {
  const list = usePagedList<Tenant>('/tenants', {});
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await list.reload(); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/tenants', { name }); setName(''); });
  };
  const setStatus = (id: string, status: Status) => run(() => api('PATCH', `/tenants/${id}`, { status }));
  const saveName = () => {
    if (!editing) return;
    void run(async () => { await api('PATCH', `/tenants/${editing}`, { name: draftName }); setEditing(null); });
  };

  return (
    <section>
      <h2>テナント</h2>
      <form className="inline-form" onSubmit={create}>
        <label>テナント名<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <button className="primary" type="submit">作成</button>
      </form>
      <Notice error={error || list.error} />
      <table>
        <thead><tr><th>ID</th><th>名前</th><th>状態</th><th>作成日時</th><th /></tr></thead>
        <tbody>
          {list.items.map((t) => (
            <tr key={t.id}>
              <td><code>{t.id}</code></td>
              <td>
                {editing === t.id
                  ? <input value={draftName} onChange={(e) => setDraftName(e.target.value)} />
                  : t.name}
              </td>
              <td><StatusSelect value={t.status} options={STATUSES} onChange={(s) => void setStatus(t.id, s)} /></td>
              <td>{t.created_at}</td>
              <td>
                {editing === t.id ? (
                  <>
                    <button className="primary" onClick={saveName}>保存</button>{' '}
                    <button onClick={() => setEditing(null)}>キャンセル</button>
                  </>
                ) : (
                  <button onClick={() => { setEditing(t.id); setDraftName(t.name); }}>名前を変更</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.loading && list.items.length === 0 && <p className="empty">テナントがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
