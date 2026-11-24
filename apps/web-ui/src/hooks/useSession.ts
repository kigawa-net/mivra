import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type User } from '../api/client';
import { loginRedirectUrl } from '../api/login';

/** Send the browser to the server-side login flow; it returns here once authenticated. */
function redirectToLogin(options?: { forceLogin?: boolean }) {
  window.location.assign(loginRedirectUrl(window.location, options));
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
      if (err instanceof ApiError && err.status === 401) { redirectToLogin(); return; }
      setError('セッションを確認できません。通信状態を確認してください。');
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
