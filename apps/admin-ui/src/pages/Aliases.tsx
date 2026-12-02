import { useState, type FormEvent } from 'react';
import { api, type Alias, type Mailbox } from '../api';
import { EmptyState, LoadMore, Notice, PageHeader, TableWrap, TenantSelect } from '../components';
import { formatDateTime } from '../format';
import { errorText, usePagedList, useTenantContext } from '../hooks';

export default function Aliases() {
  const { tenants, tenantId, setTenantId } = useTenantContext();
  const list = usePagedList<Alias>('/aliases', { tenantId, limit: '50' }, tenantId !== '');
  const mailboxes = usePagedList<Mailbox>('/mailboxes', { tenantId, limit: '100' }, tenantId !== '');
  const [source, setSource] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [showCreate, setShowCreate] = useState(false);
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
      setShowCreate(false);
      await list.reload();
    });
  };

  const remove = (id: string) => {
    void run(async () => { await api('DELETE', `/aliases/${id}`); await list.reload(); });
  };

  return (
    <section>
      <PageHeader
        title="エイリアス"
        description="別アドレス宛のメールを、既存のメールボックスに届けます。"
        actions={<button className="primary" onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>}
      />
      <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setShowCreate(false); }} />
      {tenantId && showCreate && (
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
        <TableWrap>
          <table>
            <thead><tr><th>受け取るアドレス</th><th>届け先</th><th>作成日時</th><th /></tr></thead>
            <tbody>
              {list.items.map((a) => (
                <tr key={a.id}>
                  <td>{a.source_address}</td>
                  <td>{a.mailbox_address}</td>
                  <td>{formatDateTime(a.created_at)}</td>
                  <td><div className="row-actions"><button className="danger" onClick={() => remove(a.id)}>削除</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : <EmptyState icon="tenants" title="テナントを選択してください。" />}
      {tenantId && !list.loading && list.items.length === 0 && <EmptyState icon="aliases" title="エイリアスがありません。" />}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
