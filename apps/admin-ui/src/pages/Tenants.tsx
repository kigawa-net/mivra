import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Status, type Tenant } from '../api';
import { EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap } from '../components';
import { formatDateTime } from '../format';
import { errorText, usePagedList, useStoredTenant } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];

export default function Tenants() {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const list = usePagedList<Tenant>('/tenants', { q: search || undefined, status: statusFilter || undefined });
  const navigate = useNavigate();
  const [, setStoredTenant] = useStoredTenant();
  const [name, setName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [error, setError] = useState('');

  const openRelated = (tenantId: string, path: string) => {
    setStoredTenant(tenantId);
    navigate(path);
  };

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await list.reload(); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/tenants', { name }); setName(''); setShowCreate(false); });
  };
  const setStatus = (id: string, status: Status) => run(() => api('PATCH', `/tenants/${id}`, { status }));
  const saveName = () => {
    if (!editing) return;
    void run(async () => { await api('PATCH', `/tenants/${editing}`, { name: draftName }); setEditing(null); });
  };

  return (
    <section>
      <PageHeader
        title="テナント"
        description="組織（テナント）の作成と状態を管理します。"
        actions={<button className="primary" onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>}
      />
      {showCreate && <form className="inline-form" onSubmit={create}>
        <label>テナント名<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <button className="primary" type="submit">作成</button>
      </form>}
      <Notice error={error || list.error} />
      <div className="list-filters">
        <SearchBox value={query} onChange={setQuery} onSearch={setSearch} placeholder="テナント名・IDで検索" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={setStatusFilter} />
      </div>
      <TableWrap>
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
                <td>{formatDateTime(t.created_at)}</td>
                <td>
                  <div className="row-actions">
                    {editing === t.id ? (
                      <>
                        <button className="primary" onClick={saveName}>保存</button>
                        <button onClick={() => setEditing(null)}>キャンセル</button>
                      </>
                    ) : (
                      <>
                        <span className="row-links">
                          <button type="button" className="link-button" title="このテナントのユーザー" onClick={() => openRelated(t.id, '/users')}>ユーザー</button>
                          <button type="button" className="link-button" title="このテナントのメールボックス" onClick={() => openRelated(t.id, '/mailboxes')}>メールボックス</button>
                          <button type="button" className="link-button" title="このテナントのドメイン" onClick={() => openRelated(t.id, '/domains')}>ドメイン</button>
                        </span>
                        <button onClick={() => { setEditing(t.id); setDraftName(t.name); }}>名前を変更</button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && <EmptyState icon="tenants" title={search || statusFilter ? '該当するテナントがありません。' : 'テナントがありません。'} />}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
