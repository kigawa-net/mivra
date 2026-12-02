import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { EmptyState } from './components';
import { Icon, type IconName } from './Icon';
import Aliases from './pages/Aliases';
import AuditLog from './pages/AuditLog';
import Dashboard from './pages/Dashboard';
import Domains from './pages/Domains';
import Mailboxes from './pages/Mailboxes';
import Maintenance from './pages/Maintenance';
import Tenants from './pages/Tenants';
import Users from './pages/Users';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/dashboard', label: '概要', icon: 'dashboard' },
  { to: '/tenants', label: 'テナント', icon: 'tenants' },
  { to: '/users', label: 'ユーザー', icon: 'users' },
  { to: '/domains', label: 'ドメイン', icon: 'domains' },
  { to: '/mailboxes', label: 'メールボックス', icon: 'mailboxes' },
  { to: '/aliases', label: 'エイリアス', icon: 'aliases' },
  { to: '/audit', label: '監査ログ', icon: 'audit' },
  { to: '/maintenance', label: 'メンテナンス', icon: 'maintenance' },
];

export default function App() {
  const [signedIn, setSignedIn] = useState(false);

  // Cheap authenticated probe; a 401 makes api() redirect to /auth/login?returnTo=<current path>.
  useEffect(() => { api('GET', '/tenants?limit=1').then(() => setSignedIn(true), () => setSignedIn(false)); }, []);

  return (
    <div className="app">
      <a className="skip-link" href="#main">本文へ移動</a>
      <header className="app-header">
        <Link to="/dashboard" className="brand"><span className="brand-mark">m</span>mivra<span className="brand-caption">ADMIN CONSOLE</span></Link>
        <div className="account">
          <span className={`session ${signedIn ? 'on' : ''}`}><span className="session-dot" aria-hidden="true" />{signedIn ? 'ログイン中' : '確認中…'}</span>
          <form method="post" action="/auth/logout">
            <button type="submit" title="ログアウト" aria-label="ログアウト"><Icon name="logout" size={15} /></button>
          </form>
        </div>
      </header>
      <div className="shell">
        <aside className="sidebar">
          <p className="eyebrow">管理メニュー</p>
          <nav aria-label="管理メニュー">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive ? 'active' : '')}>
                <Icon name={item.icon} size={17} /><span>{item.label}</span>
              </NavLink>
            ))}
          </nav>
        </aside>
        <main className="content" id="main">
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/tenants" element={<Tenants />} />
            <Route path="/users" element={<Users />} />
            <Route path="/domains" element={<Domains />} />
            <Route path="/mailboxes" element={<Mailboxes />} />
            <Route path="/aliases" element={<Aliases />} />
            <Route path="/audit" element={<AuditLog />} />
            <Route path="/maintenance" element={<Maintenance />} />
            <Route path="*" element={<EmptyState title="ページが見つかりません。" />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
