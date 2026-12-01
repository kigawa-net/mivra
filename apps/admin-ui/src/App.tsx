import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api';
import Aliases from './pages/Aliases';
import AuditLog from './pages/AuditLog';
import Dashboard from './pages/Dashboard';
import Domains from './pages/Domains';
import Mailboxes from './pages/Mailboxes';
import Tenants from './pages/Tenants';
import Users from './pages/Users';

export default function App() {
  const [signedIn, setSignedIn] = useState(false);

  // Cheap authenticated probe; a 401 makes api() redirect to /auth/login?returnTo=<current path>.
  useEffect(() => { api('GET', '/tenants?limit=1').then(() => setSignedIn(true), () => setSignedIn(false)); }, []);

  return (
    <>
      <header className="app-header">
        <strong className="brand">Mivra 管理</strong>
        <nav className="tabs">
          {[['/dashboard', '概要'], ['/tenants', 'テナント'], ['/users', 'ユーザー'], ['/domains', 'ドメイン'], ['/mailboxes', 'メールボックス'], ['/aliases', 'エイリアス'], ['/audit', '監査ログ']].map(([to, label]) => (
            <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'active' : '')}>{label}</NavLink>
          ))}
        </nav>
        <form className="account" method="post" action="/auth/logout">
          <span className="muted">{signedIn ? 'ログイン中' : '確認中…'}</span>
          <button type="submit">ログアウト</button>
        </form>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/tenants" element={<Tenants />} />
          <Route path="/users" element={<Users />} />
          <Route path="/domains" element={<Domains />} />
          <Route path="/mailboxes" element={<Mailboxes />} />
          <Route path="/aliases" element={<Aliases />} />
          <Route path="/audit" element={<AuditLog />} />
          <Route path="*" element={<p className="empty">ページが見つかりません。</p>} />
        </Routes>
      </main>
    </>
  );
}
