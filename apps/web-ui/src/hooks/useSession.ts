import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type User } from '../api/client';
import { loginRedirectUrl } from '../api/login';

/** Send the browser to the server-side login flow; it returns here once authenticated. */
function redirectToLogin(options?: { forceLogin?: boolean }) {
  window.location.assign(loginRedirectUrl(window.location, options));
}

/**
 * "/" is a public landing page: a visitor without a session sees it instead of
 * being bounced straight to the identity provider. Every other path still
 * redirects, so deep links and expired sessions keep working as before.
 */
export function showsPublicLanding(pathname: string): boolean {
  return pathname === '/' || pathname === '';
}

export function useSession() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setUser(await api.me()); }
    catch (err) {
      setUser(null);
      const unauthorized = err instanceof ApiError && err.status === 401;
      if (unauthorized && !showsPublicLanding(window.location.pathname)) {
        redirectToLogin();
        return;
      }
      if (!unauthorized) setError('セッションを確認できません。通信状態を確認してください。');
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    void refresh();
    const expire = () => { setUser(null); redirectToLogin(); };
    window.addEventListener('mivra:unauthorized', expire);
    return () => window.removeEventListener('mivra:unauthorized', expire);
  }, [refresh]);
  const logout = async () => {
    try { await api.logout(); setUser(null); redirectToLogin({ forceLogin: true }); }
    catch { setError('ログアウトに失敗しました。もう一度お試しください。'); }
  };
  return { user, loading, error, refresh, logout };
}
