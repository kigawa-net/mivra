import { useState, type FormEvent } from 'react';
import { type AuditLogEntry } from '../api';
import { EmptyState, LoadMore, Notice, PageHeader, TableWrap } from '../components';
import { formatDateTime } from '../format';
import { usePagedList } from '../hooks';

const BLANK = { action: '', actor: '', targetId: '' };

export default function AuditLog() {
  const [filters, setFilters] = useState(BLANK);
  const [applied, setApplied] = useState(BLANK);
  const list = usePagedList<AuditLogEntry>('/audit', {
    limit: '100',
    action: applied.action || undefined,
    actor: applied.actor || undefined,
    targetId: applied.targetId || undefined,
  });

  const apply = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ ...filters });
  };
  const clear = () => {
    setFilters(BLANK);
    setApplied(BLANK);
  };

  return (
    <section>
      <PageHeader title="監査ログ" description="管理操作（作成・変更・削除）の履歴を新しい順に表示します。" />
      <form className="inline-form" onSubmit={apply}>
        <label>操作（前方一致）<input value={filters.action} onChange={(e) => setFilters({ ...filters, action: e.target.value })} placeholder="例: user." /></label>
        <label>実行者（部分一致）<input value={filters.actor} onChange={(e) => setFilters({ ...filters, actor: e.target.value })} placeholder="例: kigawa" /></label>
        <label>対象 ID（完全一致）<input value={filters.targetId} onChange={(e) => setFilters({ ...filters, targetId: e.target.value })} /></label>
        <button className="primary" type="submit">適用</button>
        <button type="button" onClick={clear}>クリア</button>
      </form>
      <Notice error={list.error} />
      <TableWrap>
        <table>
          <thead><tr><th>日時</th><th>実行者</th><th>操作</th><th>対象 ID</th></tr></thead>
          <tbody>
            {list.items.map((e) => (
              <tr key={e.id}>
                <td>{formatDateTime(e.created_at)}</td>
                <td>{e.actor_email}</td>
                <td><code>{e.action}</code></td>
                <td>{e.target_id ? <code>{e.target_id}</code> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && <EmptyState icon="audit" title="該当する記録がありません。" />}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
