import { type AuditLogEntry } from '../api';
import { LoadMore, Notice } from '../components';
import { usePagedList } from '../hooks';

export default function AuditLog() {
  const list = usePagedList<AuditLogEntry>('/audit', { limit: '100' });

  return (
    <section>
      <h2>監査ログ</h2>
      <p className="muted">管理操作（作成・変更・削除）の履歴です。新しい順に表示します。</p>
      <Notice error={list.error} />
      <table>
        <thead><tr><th>日時</th><th>実行者</th><th>操作</th><th>対象 ID</th></tr></thead>
        <tbody>
          {list.items.map((e) => (
            <tr key={e.id}>
              <td>{e.created_at}</td>
              <td>{e.actor_email}</td>
              <td><code>{e.action}</code></td>
              <td>{e.target_id ? <code>{e.target_id}</code> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.loading && list.items.length === 0 && <p className="empty">まだ記録がありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
