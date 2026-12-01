import { useEffect, useState } from 'react';
import { api, type Stats } from '../api';
import { Notice } from '../components';
import { errorText } from '../hooks';

const CARDS: { key: keyof Stats; label: string }[] = [
  { key: 'tenants', label: 'テナント' },
  { key: 'users', label: 'ユーザー' },
  { key: 'suspendedUsers', label: '停止中のユーザー' },
  { key: 'domains', label: 'ドメイン' },
  { key: 'mailboxes', label: 'メールボックス' },
  { key: 'messages', label: 'メッセージ' },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<Stats>('GET', '/stats').then(setStats, (err) => setError(errorText(err)));
  }, []);

  return (
    <section>
      <h2>概要</h2>
      <Notice error={error} />
      <div className="stat-grid">
        {CARDS.map((card) => (
          <div className="stat" key={card.key}>
            <span className="stat-value">{stats ? stats[card.key] : '—'}</span>
            <span className="stat-label">{card.label}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
