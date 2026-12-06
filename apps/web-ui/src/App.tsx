import { useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes, useParams, useSearchParams } from 'react-router-dom';
import { api, type User, type Mailbox as MailboxInfo } from './api/client';
import { Mailbox } from './components/Mailbox';
import { Icon } from './components/Icon';
import { ContactBook } from './components/ContactBook';
import { ThemeToggle } from './components/ThemeToggle';
import { initialOf } from './format';
import { useResource } from './hooks/useResource';
import { useSession } from './hooks/useSession';

function Workspace({ user }: { user: User }) {
  const load = useCallback((signal: AbortSignal) => api.mailboxes(signal), []);
  const { data, loading, error } = useResource(load);
  if (loading) return <main className="welcome" role="status">メールボックスを読み込み中…</main>;
  if (error) return <main className="welcome"><p role="alert" className="error">{error}</p><button onClick={() => window.location.reload()}>再読み込み</button></main>;
  if (!data?.length) return <main className="welcome"><span className="welcome-badge"><Icon name="mail" size={26} /></span><h1>メールボックスがありません</h1><p>管理者にメールボックスへのアクセス権を確認してください。</p></main>;
  return <Routes>
    <Route path="/" element={<MailboxRoute mailboxes={data} user={user} />} />
    <Route path="/mailboxes/:mailboxId" element={<MailboxRoute mailboxes={data} user={user} />} />
    <Route path="/mailboxes/:mailboxId/messages/:messageId" element={<MailboxRoute mailboxes={data} user={user} />} />
    <Route path="*" element={<main className="welcome"><h1>ページが見つかりません</h1><Link to="/">メールボックスへ</Link></main>} />
  </Routes>;
}

// Remount list and compose state when the mailbox or folder changes.
function MailboxRoute({ mailboxes, user }: { mailboxes: MailboxInfo[]; user: User }) {
  const { mailboxId } = useParams();
  const [params] = useSearchParams();
  if (mailboxId && !mailboxes.some(mailbox => mailbox.id === mailboxId)) return <main className="welcome"><h1>メールボックスが見つかりません</h1><Link to="/">メールボックスへ</Link></main>;
  return <Mailbox key={`${mailboxId}:${params.get('folder') ?? 'inbox'}`} mailboxes={mailboxes} user={user} />;
}

export default function App() {
  const { user, loading, error, refresh, logout } = useSession();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const displayName = user?.name || user?.email || '';
  // Escape closes the panel; Mailbox's own Escape handler does not cover it.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);
  return <div className="app">
    {user && <a className="skip-link" href="#mail-content">メール本文へスキップ</a>}
    <header className="app-header">
      <Link to="/" className="brand"><span className="brand-mark">m</span>mivra<span className="brand-caption">MAIL WORKSPACE</span></Link>
      <div className="header-actions">
        <ThemeToggle />
        {user && <div className="account">
          <span className="account-name"><strong>{displayName}</strong>{user.name && <small>{user.email}</small>}</span>
          <button type="button" className="icon-button" onClick={() => setSettingsOpen((open) => !open)} aria-expanded={settingsOpen} title="設定" aria-label="設定"><Icon name="settings" size={15} /></button>
          <span className="avatar" aria-hidden="true">{initialOf(displayName)}</span>
          <button onClick={() => void logout()} title="ログアウト"><Icon name="logout" size={15} /><span className="sr-only">ログアウト</span></button>
        </div>}
      </div>
    </header>

    {settingsOpen && user && <section className="settings-panel" aria-label="設定">
      <div className="settings-head"><h2>設定</h2><button type="button" onClick={() => setSettingsOpen(false)} aria-label="閉じる"><Icon name="close" size={15} /></button></div>
      <form onSubmit={(event) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get('signature') ?? '').trim();
        void api.updateMe(value ? value : null).then(() => refresh());
      }}>
        <label>署名<textarea name="signature" rows={4} maxLength={2000} defaultValue={user.signature ?? ''} /></label>
        <button className="primary" type="submit">保存</button>
      </form>
      <ContactBook />
    </section>}
    {error && <p className="error" role="alert">{error}</p>}
    {loading ? <main className="welcome" role="status">セッションを確認中…</main> : user ? <div className="workspace"><Workspace user={user} /></div> :
      <main className="welcome">
        <span className="welcome-badge"><Icon name="mail" size={28} /></span>
        <p className="eyebrow">WELCOME TO MIVRA</p>
        <h1>メールを、ひとつの場所に。</h1>
        <p>メールボックスの閲覧・送信には、有効なセッションが必要です。</p>
        <p className="muted">組織の認証手順でログインしてから、セッションを再確認してください。</p>
        <button className="primary" onClick={() => void refresh()}>セッションを再確認</button>
      </main>}
  </div>;
}
