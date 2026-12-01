import { useEffect, useState } from 'react';
import { api, type Stats } from '../api';
import { Notice, PageHeader } from '../components';
import { errorText } from '../hooks';
import { Icon, type IconName } from '../Icon';

const CARDS: { key: keyof Stats; label: string; icon: IconName }[] = [
  { key: 'tenants', label: 'テナント', icon: 'tenants' },
  { key: 'users', label: 'ユーザー', icon: 'users' },
  { key: 'suspendedUsers', label: '停止ユーザー', icon: 'alert' },
  { key: 'domains', label: 'ドメイン', icon: 'domains' },
  { key: 'mailboxes', label: 'メールボックス', icon: 'mailboxes' },
  { key: 'messages', label: 'メッセージ', icon: 'inbox' },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Stats>('GET', '/stats').then(setStats, (err) => setError(errorText(err)));
  }, []);

  return (
    <section>
      <PageHeader title="概要" description="プラットフォーム全体の登録状況をまとめています。" />
      <Notice error={error} />
      <div className="stat-grid">
        {CARDS.map((card) => (
          <div className="stat" key={card.key}>
            <span className="stat-icon"><Icon name={card.icon} size={19} /></span>
            <div className="stat-body">
              <span className="stat-value">{stats ? stats[card.key] : '—'}</span>
              <span className="stat-label">{card.label}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
