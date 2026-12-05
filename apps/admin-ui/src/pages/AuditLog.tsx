import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { type AuditLogEntry } from '../api';
import { CopyCode, EmptyState, LoadMore, Notice, PageHeader, TableWrap } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { usePagedList } from '../hooks';

const BLANK = { action: '', actor: '', targetId: '', from: '', to: '' };

/** `datetime-local` value (local time) → ISO; invalid input is ignored. */
function isoValue(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Local `YYYY-MM-DDTHH:mm` for a datetime-local input. */
function localInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** From the start of the first day to now for a preset spanning `days` days. */
function presetRange(days: number): { from: string; to: string } {
  const to = new Date();
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - (days - 1));
  return { from: localInput(from), to: localInput(to) };
}

function readFilters(params: URLSearchParams): typeof BLANK {
  return {
    action: params.get('action') ?? '',
    actor: params.get('actor') ?? '',
    targetId: params.get('targetId') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
}

export default function AuditLog() {
  const [params, setParams] = useSearchParams();
  // The filter form fills a phone screen, so start it collapsed there.
  const [filtersOpen, setFiltersOpen] = useState(() => !window.matchMedia?.('(max-width: 640px)').matches);
  const applied = readFilters(params);
  const appliedKey = JSON.stringify(applied);
  const [filters, setFilters] = useState(applied);
  // Keep the draft in sync when the URL changes (back/forward, shared link, clear).
  useEffect(() => { setFilters(readFilters(params)); }, [appliedKey, params]);
  const list = usePagedList<AuditLogEntry>('/audit', {
    limit: '100',
    action: applied.action || undefined,
    actor: applied.actor || undefined,
    targetId: applied.targetId || undefined,
    from: isoValue(applied.from),
    to: isoValue(applied.to),
  });

  const activeFilterCount = Object.values(applied).filter(Boolean).length;
  const exportCsv = () => downloadCsv(
    `audit-${csvStamp()}.csv`,
    ['日時', '実行者', '操作', '対象 ID'],
    list.items.map((entry) => [formatDateTime(entry.created_at), entry.actor_email, entry.action, entry.target_id ?? '']),
  );
  /** Applies filters and mirrors them into the URL so the view can be shared or reloaded. */
  const applyFilters = (next: typeof BLANK) => {
    setFilters(next);
    setParams((current) => {
      const updated = new URLSearchParams(current);
      for (const [key, value] of Object.entries(next)) {
        if (value) updated.set(key, value);
        else updated.delete(key);
      }
      return updated;
    });
  };
  const apply = (e: FormEvent) => {
    e.preventDefault();
    applyFilters(filters);
  };
  const submitAndCollapse = (e: FormEvent) => {
    apply(e);
    if (window.matchMedia?.('(max-width: 640px)').matches) setFiltersOpen(false);
  };
  const clear = () => applyFilters(BLANK);
  const applyRange = (days: number) => applyFilters({ ...filters, ...presetRange(days) });
  const clearRange = () => applyFilters({ ...filters, from: '', to: '' });
  const filterBy = (patch: { actor?: string; action?: string }) => applyFilters({ ...applied, ...patch });

  return (
    <section>
      <PageHeader
        title="監査ログ"
        description="管理操作（作成・変更・削除）の履歴を新しい順に表示します。絞り込み条件は URL に残ります。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
        </>}
      />
      <button
        type="button"
        className="filter-toggle"
        aria-expanded={filtersOpen}
        aria-controls="audit-filters"
        onClick={() => setFiltersOpen((value) => !value)}
      >
        <span>絞り込み</span>
        {activeFilterCount > 0 && <span className="filter-count">{activeFilterCount}</span>}
        <span aria-hidden="true">{filtersOpen ? '閉じる' : '開く'}</span>
      </button>
      <form id="audit-filters" className={`inline-form audit-filters${filtersOpen ? '' : ' collapsed'}`} onSubmit={submitAndCollapse}>
        <label>操作（前方一致）<input value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })} placeholder="例: user." /></label>
        <label>実行者（部分一致）<input value={filters.actor} onChange={(e) => setFilters({ ...filters, actor: e.target.value })} placeholder="例: kigawa" /></label>
        <label>対象 ID（完全一致）<input value={filters.targetId} onChange={(e) => setFilters({ ...filters, targetId: e.target.value })} /></label>
        <div className="range-presets" role="group" aria-label="期間プリセット">
          <button type="button" onClick={() => applyRange(1)}>今日</button>
          <button type="button" onClick={() => applyRange(7)}>直近7日</button>
          <button type="button" onClick={() => applyRange(30)}>直近30日</button>
          <button type="button" onClick={clearRange}>期間なし</button>
        </div>
        <label>開始日時<input type="datetime-local" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></label>
        <label>終了日時<input type="datetime-local" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></label>
        <button className="primary" type="submit">適用</button>
        <button type="button" onClick={clear}>クリア</button>
      </form>
      <Notice error={list.error} />
      <TableWrap>
        <table className="stack-table">
          <thead><tr><th>日時</th><th>実行者</th><th>操作</th><th>対象 ID</th></tr></thead>
          <tbody>
            {list.items.map((e) => (
              <tr key={e.id}>
                <td data-label="日時">{formatDateTime(e.created_at)}</td>
                <td data-label="実行者"><button type="button" className="filter-link" title="この実行者で絞り込む" onClick={() => filterBy({ actor: e.actor_email })}>{e.actor_email}</button></td>
                <td data-label="操作"><button type="button" className="filter-link" title="この操作で絞り込む" onClick={() => filterBy({ action: e.action })}><code>{e.action}</code></button></td>
                <td data-label="対象 ID">{e.target_id ? <CopyCode value={e.target_id} /> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && (
        <EmptyState icon="audit" title="該当する記録がありません。">
          {Object.values(applied).some(Boolean) && <button type="button" onClick={() => applyFilters(BLANK)}>絞り込みを解除</button>}
        </EmptyState>
      )}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
