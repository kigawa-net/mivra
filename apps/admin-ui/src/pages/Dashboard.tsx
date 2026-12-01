import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Stats } from '../api';
import { Notice, PageHeader } from '../components';
import { errorText } from '../hooks';
import { Icon, type IconName } from '../Icon';

const CARDS: { key: keyof Stats; label: string; icon: IconName; to: string }[] = [
  { key: 'tenants', label: 'テナント', icon: 'tenants', to: '/tenants' },
  { key: 'users', label: 'ユーザー', icon: 'users', to: '/users' },
  { key: 'suspendedUsers', label: '停止ユーザー', icon: 'alert', to: '/users' },
  { key: 'domains', label: 'ドメイン', icon: 'domains', to: '/domains' },
  { key: 'mailboxes', label: 'メールボックス', icon: 'mailboxes', to: '/mailboxes' },
  { key: 'messages', label: 'メッセージ', icon: 'inbox', to: '/mailboxes' },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Stats>('GET', '/stats').then(setStats, (err) => setError(errorText(err)));
  }, []);

  return (
    <section>
      <PageHeader title="概要" description="プラットフォーム全体の登録状況をまとめています。カードから各画面へ移動できます。" />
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
    </section>
  );
}
