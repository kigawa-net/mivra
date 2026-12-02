import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Domain } from '../api';
import { CopyCode, EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap, TenantSelect } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, usePagedList, useTenantContext } from '../hooks';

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
  };
  const applyStatus = (value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set('status', value); else next.delete('status');
      return next;
    });
  };
  const list = usePagedList<Domain>('/domains', { tenantId: tenantId || undefined, q: search || undefined, status: statusFilter || undefined, limit: '50' });
  const [domain, setDomain] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState('');

  const tenantName = (id: string) => tenants.items.find((tenant) => tenant.id === id)?.name;
  const exportCsv = () => downloadCsv(
    `domains-${csvStamp()}.csv`,
    ['ドメイン', 'テナント', '状態', '確認トークン', 'DKIM', 'DMARC', '作成日時'],
    list.items.map((d) => [d.domain, tenantName(d.tenant_id) ?? d.tenant_id, d.status, d.verification_token ?? '', d.dkim_verified, d.dmarc_verified, formatDateTime(d.created_at)]),
  );
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await list.reload(); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/domains', { tenant_id: tenantId, domain }); setDomain(''); setShowCreate(false); });
  };
  const patch = (d: Domain, fields: Record<string, unknown>) => run(() => api('PATCH', `/domains/${d.id}`, fields));
  const remove = (d: Domain) => {
    if (!window.confirm(`${d.domain} を削除しますか?`)) return;
    void run(() => api('DELETE', `/domains/${d.id}`));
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
      <Notice error={error || list.error} />
      <TableWrap>
        <table>
          <thead><tr><th>ドメイン</th><th>テナント</th><th>状態</th><th>確認トークン (TXT)</th><th>DKIM</th><th>DMARC</th><th>作成日時</th><th /></tr></thead>
          <tbody>
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{d.domain}</td>
                <td>{tenantName(d.tenant_id) ?? d.tenant_id.slice(0, 8)}</td>
                <td><StatusSelect value={d.status} options={STATUSES} onChange={(status) => void patch(d, { status })} /></td>
                <td>{d.verification_token ? <CopyCode value={d.verification_token} /> : '—'}</td>
                <td><input type="checkbox" checked={d.dkim_verified === 1} onChange={(e) => void patch(d, { dkim_verified: e.target.checked ? 1 : 0 })} /></td>
                <td><input type="checkbox" checked={d.dmarc_verified === 1} onChange={(e) => void patch(d, { dmarc_verified: e.target.checked ? 1 : 0 })} /></td>
                <td>{formatDateTime(d.created_at)}</td>
                <td><div className="row-actions"><button className="danger" onClick={() => remove(d)}>削除</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && (search || statusFilter
        ? <EmptyState icon="domains" title="該当するドメインがありません。" />
        : <EmptyState icon="domains" title="ドメインがありません。">{tenantId && <button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button>}</EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
