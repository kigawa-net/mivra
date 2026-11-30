import { useState, type FormEvent } from 'react';
import { api, type Alias, type Mailbox } from '../api';
import { LoadMore, Notice, TenantSelect } from '../components';
import { errorText, usePagedList, useTenants } from '../hooks';

export default function Aliases() {
  const tenants = useTenants();
  const [tenantId, setTenantId] = useState('');
  const list = usePagedList<Alias>('/aliases', { tenantId, limit: '50' }, tenantId !== '');
  const mailboxes = usePagedList<Mailbox>('/mailboxes', { tenantId, limit: '100' }, tenantId !== '');
  const [source, setSource] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); } catch (err) { setError(errorText(err)); }
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('POST', '/aliases', { tenant_id: tenantId, source_address: source, mailbox_id: mailboxId });
      setSource('');
      await list.reload();
    });
  };

  const remove = (id: string) => {
    void run(async () => { await api('DELETE', `/aliases/${id}`); await list.reload(); });
  };

  return (
    <section>
      <h2>エイリアス</h2>
      <p className="muted">別アドレス宛のメールを、既存のメールボックスに届けます。</p>
      <TenantSelect tenants={tenants.items} value={tenantId} onChange={setTenantId} />
      {tenantId && (
        <form className="inline-form" onSubmit={create}>
          <label>受け取るアドレス<input value={source} onChange={(e) => setSource(e.target.value)} required placeholder="info@example.com" /></label>
          <label>届け先のメールボックス
            <select value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} required>
              <option value="">選択してください</option>
              {mailboxes.items.map((m) => <option key={m.id} value={m.id}>{m.address}</option>)}
            </select>
          </label>
          <button className="primary" type="submit">作成</button>
        </form>
      )}
      <Notice error={error || list.error} />
      {tenantId ? (
        <table>
          <thead><tr><th>受け取るアドレス</th><th>届け先</th><th>作成日時</th><th /></tr></thead>
          <tbody>
            {list.items.map((a) => (
              <tr key={a.id}>
                <td>{a.source_address}</td>
                <td>{a.mailbox_address}</td>
                <td>{a.created_at}</td>
                <td><button onClick={() => remove(a.id)}>削除</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="empty">テナントを選択してください。</p>}
      {tenantId && !list.loading && list.items.length === 0 && <p className="empty">エイリアスがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
