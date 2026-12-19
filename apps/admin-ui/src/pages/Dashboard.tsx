import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AuditLogEntry, type Page, type Stats } from '../api';
import { CopyCode, EmptyState, Notice, PageHeader, TableWrap } from '../components';
import { formatDateTime } from '../format';
import { errorText } from '../hooks';
import { Icon, type IconName } from '../Icon';

const CARDS: { key: keyof Stats; label: string; icon: IconName; to: string }[] = [
  { key: 'tenants', label: 'テナント', icon: 'tenants', to: '/tenants' },
  { key: 'users', label: 'ユーザー', icon: 'users', to: '/users' },
  { key: 'suspendedUsers', label: '停止ユーザー', icon: 'alert', to: '/users?status=suspended' },
  { key: 'domains', label: 'ドメイン', icon: 'domains', to: '/domains' },
  { key: 'mailboxes', label: 'メールボックス', icon: 'mailboxes', to: '/mailboxes' },
  { key: 'messages', label: 'メッセージ', icon: 'inbox', to: '/mailboxes' },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [recent, setRecent] = useState<AuditLogEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    setRefreshing(true);
    Promise.all([api<Stats>('GET', '/stats'), api<Page<AuditLogEntry>>('GET', '/audit?limit=5')])
      .then(([nextStats, audit]) => {
        setStats(nextStats);
        setRecent(audit.items);
      }, (err) => setError(errorText(err)))
      .finally(() => {
        setLoaded(true);
        setRefreshing(false);
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <section>
      <PageHeader
        title="概要"
        description="プラットフォーム全体の登録状況をまとめています。カードから各画面へ移動できます。"
        actions={<button onClick={load} disabled={refreshing}>{refreshing ? '更新中…' : '更新'}</button>}
      />
      <Notice error={error} />
      <div className="stat-grid">
        {CARDS.map((card) => (
          <Link className="stat" to={card.to} key={card.key} title={`${card.label}の一覧を開く`}>
            <span className="stat-icon"><Icon name={card.icon} size={19} /></span>
            <div className="stat-body">
              <span className="stat-value">{stats ? stats[card.key] : '—'}</span>
              <span className="stat-label">{card.label}</span>
            </div>
            <Icon name="chevronRight" size={15} className="stat-arrow" />
          </Link>
        ))}
      </div>

      <section className="panel">
        <div className="panel-heading">
          <h3>最近の操作</h3>
          <Link to="/audit">監査ログを開く</Link>
        </div>
        {!loaded
          ? <p className="muted">読み込み中…</p>
          : recent.length > 0
            ? <TableWrap>
              <table className="stack-table">
                <thead><tr><th>日時</th><th>実行者</th><th>操作</th><th>対象</th></tr></thead>
                <tbody>
                  {recent.map((entry) => (
                    <tr key={entry.id}>
                      <td data-label="日時">{formatDateTime(entry.created_at)}</td>
                      <td data-label="実行者"><Link className="filter-link" to={`/audit?${new URLSearchParams({ actor: entry.actor_email })}`} title="監査ログをこの実行者で絞り込む">{entry.actor_email}</Link></td>
                      <td data-label="操作"><Link className="filter-link" to={`/audit?${new URLSearchParams({ action: entry.action })}`} title="監査ログをこの操作で絞り込む"><code>{entry.action}</code></Link></td>
                      <td data-label="対象">{entry.target_id ? <CopyCode value={entry.target_id} label={`…${entry.target_id.slice(-8)}`} /> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            : <EmptyState icon="audit" title="まだ操作履歴がありません。" />
        }
      </section>
    </section>
  );
}
