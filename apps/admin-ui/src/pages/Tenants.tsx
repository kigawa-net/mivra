import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Status, type Tenant } from '../api';
import { BulkBar, CopyCode, EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, runBatched, useFlash, usePagedList, useStoredTenant } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];

export default function Tenants() {
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const statusFilter = params.get('status') ?? '';
  const [query, setQuery] = useState(search);
  useEffect(() => { setQuery(search); }, [search]);
  const applySearch = (value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set('q', value); else next.delete('q');
      return next;
    });
    setChecked(new Set());
  };
  const applyStatus = (value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set('status', value); else next.delete('status');
      return next;
    });
    setChecked(new Set());
  };
  const list = usePagedList<Tenant>('/tenants', { q: search || undefined, status: statusFilter || undefined });
  const navigate = useNavigate();
  const [, setStoredTenant] = useStoredTenant();
  const [name, setName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const clearFilters = () => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('q');
      next.delete('status');
      return next;
    });
    setChecked(new Set());
  };
  const [status, flash] = useFlash();

  const openRelated = (tenantId: string, path: string) => {
    setStoredTenant(tenantId);
    navigate(`${path}?tenant=${encodeURIComponent(tenantId)}`);
  };
  const exportCsv = () => downloadCsv(
    `tenants-${csvStamp()}.csv`,
    ['ID', '名前', '状態', '作成日時'],
    list.items.map((t) => [t.id, t.name, t.status, formatDateTime(t.created_at)]),
  );
  function toggleCheck(id: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleCheckAll() {
    setChecked((previous) => list.items.length > 0 && list.items.every((tenant) => previous.has(tenant.id))
      ? new Set()
      : new Set(list.items.map((tenant) => tenant.id)));
  }
  async function bulkStatus(next: 'active' | 'suspended') {
    if (checked.size === 0) return;
    if (next === 'suspended' && !window.confirm(`${checked.size} 件のテナントを停止しますか？`)) return;
    setBulkBusy(true);
    setError('');
    flash('');
    try {
      const ids = [...checked];
      await runBatched(ids, (id) => api('PATCH', `/tenants/${id}`, { status: next }));
      setChecked(new Set());
      await list.reload();
      flash(next === 'active' ? `${ids.length}件のテナントを有効化しました` : `${ids.length}件のテナントを停止しました`);
    } catch (err) {
      setError(errorText(err));
      await list.reload();
    } finally {
      setBulkBusy(false);
    }
  }

  const run = async (action: () => Promise<unknown>, message?: string) => {
    setError('');
    flash('');
    try { await action(); setChecked(new Set()); await list.reload(); if (message) flash(message); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/tenants', { name }); setName(''); setShowCreate(false); }, 'テナントを作成しました');
  };
  const setStatus = (id: string, next: Status) => run(() => api('PATCH', `/tenants/${id}`, { status: next }), 'テナントの状態を変更しました');
  const saveName = () => {
    if (!editing) return;
    void run(async () => { await api('PATCH', `/tenants/${editing}`, { name: draftName }); setEditing(null); }, 'テナント名を変更しました');
  };

  return (
    <section>
      <PageHeader
        title="テナント"
        description="組織（テナント）の作成と状態を管理します。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
          <button className="primary" onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>
        </>}
      />
      {showCreate && <form className="inline-form" onSubmit={create}>
        <label>テナント名<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <button className="primary" type="submit">作成</button>
      </form>}
      <Notice error={error || list.error} status={status} />
      {checked.size > 0 && <BulkBar count={checked.size}>
        <button type="button" onClick={() => void bulkStatus('active')} disabled={bulkBusy}>有効化</button>
        <button type="button" className="danger" onClick={() => void bulkStatus('suspended')} disabled={bulkBusy}>停止</button>
        <button type="button" onClick={() => setChecked(new Set())} disabled={bulkBusy}>解除</button>
      </BulkBar>}
      <div className="list-filters">
        <SearchBox value={query} onChange={setQuery} onSearch={applySearch} placeholder="テナント名・IDで検索" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={applyStatus} />
      </div>
      <TableWrap>
        <table className="stack-table has-check">
          <thead><tr>
            <th className="check-col"><input type="checkbox" checked={list.items.length > 0 && list.items.every((t) => checked.has(t.id))} onChange={toggleCheckAll} disabled={list.loading || list.items.length === 0} aria-label="表示中のテナントをすべて選択" /></th>
            <th>ID</th><th>名前</th><th>状態</th><th>作成日時</th><th /></tr></thead>
          <tbody>
            {list.items.map((t) => (
              <tr key={t.id}>
                <td className="check-col"><input type="checkbox" checked={checked.has(t.id)} onChange={() => toggleCheck(t.id)} aria-label={`${t.name}を選択`} /></td>
                <td data-label="ID"><CopyCode value={t.id} /></td>
                <td data-label="名前">
                  {editing === t.id
                    ? <input autoFocus value={draftName} title="Enter で保存、Esc でキャンセル" onChange={(e) => setDraftName(e.target.value)} onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); saveName(); }
                      else if (e.key === 'Escape') setEditing(null);
                    }} />
                    : t.name}
                </td>
                <td data-label="状態"><StatusSelect label={`${t.name} の状態`} value={t.status} options={STATUSES} onChange={(s) => void setStatus(t.id, s)} /></td>
                <td data-label="作成日時">{formatDateTime(t.created_at)}</td>
                <td className="actions-col">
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
      {!list.loading && list.items.length === 0 && (search || statusFilter
        ? <EmptyState icon="tenants" title="該当するテナントがありません。"><button type="button" onClick={clearFilters}>絞り込みを解除</button></EmptyState>
        : <EmptyState icon="tenants" title="テナントがありません。"><button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button></EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
