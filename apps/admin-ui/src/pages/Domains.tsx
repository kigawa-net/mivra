import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Domain } from '../api';
import { BulkBar, CopyCode, EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap, TenantSelect } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, runBatched, useFlash, usePagedList, useTenantContext } from '../hooks';

const STATUSES = ['pending', 'verified', 'failed', 'disabled'] as const;

export default function Domains() {
  const { tenants, tenantId, setTenantId } = useTenantContext();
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
  const list = usePagedList<Domain>('/domains', { tenantId: tenantId || undefined, q: search || undefined, status: statusFilter || undefined, limit: '50' });
  const [domain, setDomain] = useState('');
  const [showCreate, setShowCreate] = useState(false);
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

  const tenantName = (id: string) => tenants.items.find((tenant) => tenant.id === id)?.name;
  const exportCsv = () => downloadCsv(
    `domains-${csvStamp()}.csv`,
    ['ドメイン', 'テナント', '状態', '確認トークン', 'DKIM', 'DMARC', '作成日時'],
    list.items.map((d) => [d.domain, tenantName(d.tenant_id) ?? d.tenant_id, d.status, d.verification_token ?? '', d.dkim_verified, d.dmarc_verified, formatDateTime(d.created_at)]),
  );
  const run = async (action: () => Promise<unknown>, message?: string) => {
    setError('');
    flash('');
    try { await action(); setChecked(new Set()); await list.reload(); if (message) flash(message); } catch (err) { setError(errorText(err)); }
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
    setChecked((previous) => list.items.length > 0 && list.items.every((domain) => previous.has(domain.id))
      ? new Set()
      : new Set(list.items.map((domain) => domain.id)));
  }
  async function bulkStatus(next: 'verified' | 'disabled') {
    if (checked.size === 0) return;
    if (next === 'disabled' && !window.confirm(`${checked.size} 件のドメインを無効化しますか？`)) return;
    setBulkBusy(true);
    setError('');
    flash('');
    try {
      const ids = [...checked];
      await runBatched(ids, (id) => api('PATCH', `/domains/${id}`, { status: next }));
      setChecked(new Set());
      await list.reload();
      flash(next === 'verified' ? `${ids.length}件のドメインを検証済みにしました` : `${ids.length}件のドメインを無効化しました`);
    } catch (err) {
      setError(errorText(err));
      await list.reload();
    } finally {
      setBulkBusy(false);
    }
  }
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/domains', { tenant_id: tenantId, domain }); setDomain(''); setShowCreate(false); }, 'ドメインを作成しました');
  };
  const patch = (d: Domain, fields: Record<string, unknown>) => run(() => api('PATCH', `/domains/${d.id}`, fields), 'ドメインを更新しました');
  const remove = (d: Domain) => {
    if (!window.confirm(`${d.domain} を削除しますか?`)) return;
    void run(() => api('DELETE', `/domains/${d.id}`), 'ドメインを削除しました');
  };

  return (
    <section>
      <PageHeader
        title="ドメイン"
        description="テナントが利用する独自ドメインと、検証状態を管理します。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
          <button className="primary" disabled={!tenantId} title={tenantId ? undefined : 'テナントを選択すると作成できます'} onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>
        </>}
      />
      <div className="list-filters">
        <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setShowCreate(false); }} placeholder="すべてのテナント" />
        <SearchBox value={query} onChange={setQuery} onSearch={applySearch} placeholder="ドメインで検索（全テナント）" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={applyStatus} />
      </div>
      {tenantId && showCreate && (
        <form className="inline-form" onSubmit={create}>
          <label>ドメイン<input value={domain} onChange={(e) => setDomain(e.target.value)} required placeholder="example.com" /></label>
          <button className="primary" type="submit">作成</button>
        </form>
      )}
      <Notice error={error || list.error} status={status} />
      {checked.size > 0 && <BulkBar count={checked.size}>
        <button type="button" onClick={() => void bulkStatus('verified')} disabled={bulkBusy}>検証済み</button>
        <button type="button" className="danger" onClick={() => void bulkStatus('disabled')} disabled={bulkBusy}>無効化</button>
        <button type="button" onClick={() => setChecked(new Set())} disabled={bulkBusy}>解除</button>
      </BulkBar>}
      <TableWrap>
        <table className="stack-table has-check">
          <thead><tr>
            <th className="check-col"><input type="checkbox" checked={list.items.length > 0 && list.items.every((d) => checked.has(d.id))} onChange={toggleCheckAll} disabled={list.loading || list.items.length === 0} aria-label="表示中のドメインをすべて選択" /></th>
            <th>ドメイン</th><th>テナント</th><th>状態</th><th>確認トークン (TXT)</th><th>DKIM</th><th>DMARC</th><th>作成日時</th><th /></tr></thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td className="check-col"><input type="checkbox" checked={checked.has(d.id)} onChange={() => toggleCheck(d.id)} aria-label={`${d.domain}を選択`} /></td>
                <td data-label="ドメイン">{d.domain}</td>
                <td data-label="テナント">{tenantName(d.tenant_id) ?? d.tenant_id.slice(0, 8)}</td>
                <td data-label="状態"><StatusSelect label={`${d.domain} の状態`} value={d.status} options={STATUSES} onChange={(next) => void patch(d, { status: next })} /></td>
                <td data-label="確認トークン (TXT)">{d.verification_token ? <CopyCode value={d.verification_token} /> : '—'}</td>
                <td data-label="DKIM"><input type="checkbox" checked={d.dkim_verified === 1} aria-label={`${d.domain} の DKIM を検証済みにする`} onChange={(e) => void patch(d, { dkim_verified: e.target.checked ? 1 : 0 })} /></td>
                <td data-label="DMARC"><input type="checkbox" checked={d.dmarc_verified === 1} aria-label={`${d.domain} の DMARC を検証済みにする`} onChange={(e) => void patch(d, { dmarc_verified: e.target.checked ? 1 : 0 })} /></td>
                <td data-label="作成日時">{formatDateTime(d.created_at)}</td>
                <td className="actions-col"><div className="row-actions"><button className="danger" onClick={() => remove(d)}>削除</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && (search || statusFilter
        ? <EmptyState icon="domains" title="該当するドメインがありません。"><button type="button" onClick={clearFilters}>絞り込みを解除</button></EmptyState>
        : <EmptyState icon="domains" title="ドメインがありません。">{tenantId && <button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button>}</EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
