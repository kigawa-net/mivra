import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Alias, type Mailbox } from '../api';
import { BulkBar, EmptyState, LoadMore, Notice, PageHeader, SearchBox, TableWrap, TenantSelect } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, runBatched, useFlash, usePagedList, useTenantContext } from '../hooks';

export default function Aliases() {
  const { tenants, tenantId, setTenantId } = useTenantContext();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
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
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const clearFilters = () => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('q');
      return next;
    });
    setChecked(new Set());
  };
  const list = usePagedList<Alias>('/aliases', { tenantId, q: search || undefined, limit: '50' }, tenantId !== '');
  const mailboxes = usePagedList<Mailbox>('/mailboxes', { tenantId, limit: '100' }, tenantId !== '');
  const [source, setSource] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState('');
  const [status, flash] = useFlash();

  const exportCsv = () => downloadCsv(
    `aliases-${csvStamp()}.csv`,
    ['受け取るアドレス', '届け先', '作成日時'],
    list.items.map((a) => [a.source_address, a.mailbox_address, formatDateTime(a.created_at)]),
  );
  const run = async (action: () => Promise<unknown>, message?: string) => {
    setError('');
    flash('');
    try { await action(); setChecked(new Set()); if (message) flash(message); } catch (err) { setError(errorText(err)); }
  };
  function toggleCheck(id: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleCheckAll() {
    setChecked((previous) => list.items.length > 0 && list.items.every((alias) => previous.has(alias.id))
      ? new Set()
      : new Set(list.items.map((alias) => alias.id)));
  }
  async function bulkDelete() {
    if (checked.size === 0) return;
    if (!window.confirm(`${checked.size} 件のエイリアスを削除しますか？`)) return;
    setBulkBusy(true);
    setError('');
    flash('');
    try {
      const ids = [...checked];
      await runBatched(ids, (id) => api('DELETE', `/aliases/${id}`));
      setChecked(new Set());
      await list.reload();
      flash(`${ids.length}件のエイリアスを削除しました`);
    } catch (err) {
      setError(errorText(err));
      await list.reload();
    } finally {
      setBulkBusy(false);
    }
  }

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('POST', '/aliases', { tenant_id: tenantId, source_address: source, mailbox_id: mailboxId });
      setSource('');
      setShowCreate(false);
      await list.reload();
    }, 'エイリアスを作成しました');
  };

  const remove = (alias: Alias) => {
    if (!window.confirm(`${alias.source_address} を削除しますか？`)) return;
    void run(async () => { await api('DELETE', `/aliases/${alias.id}`); await list.reload(); }, 'エイリアスを削除しました');
  };

  return (
    <section>
      <PageHeader
        title="エイリアス"
        description="別アドレス宛のメールを、既存のメールボックスに届けます。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
          <button className="primary" onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>
        </>}
      />
      <div className="list-filters">
        <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setShowCreate(false); setChecked(new Set()); }} />
        <SearchBox value={query} onChange={setQuery} onSearch={applySearch} placeholder="受け取るアドレスで検索" busy={list.loading} />
      </div>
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
      <Notice error={error || list.error} status={status} />
      {checked.size > 0 && <BulkBar count={checked.size}>
        <button type="button" className="danger" onClick={() => void bulkDelete()} disabled={bulkBusy}>削除</button>
        <button type="button" onClick={() => setChecked(new Set())} disabled={bulkBusy}>解除</button>
      </BulkBar>}
      {tenantId ? (
      <TableWrap>
          <table className="stack-table has-check">
            <thead><tr>
              <th className="check-col"><input type="checkbox" checked={list.items.length > 0 && list.items.every((a) => checked.has(a.id))} onChange={toggleCheckAll} disabled={list.loading || list.items.length === 0} aria-label="表示中のエイリアスをすべて選択" /></th>
              <th>受け取るアドレス</th><th>届け先</th><th>作成日時</th><th /></tr></thead>
            <tbody>
              {list.items.map((a) => (
                <tr key={a.id}>
                  <td className="check-col"><input type="checkbox" checked={checked.has(a.id)} onChange={() => toggleCheck(a.id)} aria-label={`${a.source_address}を選択`} /></td>
                  <td data-label="受け取るアドレス">{a.source_address}</td>
                  <td data-label="届け先">{a.mailbox_address}</td>
                  <td data-label="作成日時">{formatDateTime(a.created_at)}</td>
                  <td className="actions-col"><div className="row-actions"><button className="danger" onClick={() => remove(a)}>削除</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : <EmptyState icon="tenants" title="テナントを選択してください。" />}
      {tenantId && !list.loading && list.items.length === 0 && (search
        ? <EmptyState icon="aliases" title="該当するエイリアスがありません。"><button type="button" onClick={clearFilters}>絞り込みを解除</button></EmptyState>
        : <EmptyState icon="aliases" title="エイリアスがありません。"><button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button></EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
