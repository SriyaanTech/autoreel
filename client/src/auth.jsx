import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null });

  const refresh = useCallback(async () => {
    try {
      const me = await api.get('/api/auth/me');
      setState({ loading: false, ...me });
      return me;
    } catch {
      setState({ loading: false, user: null, offline: true });
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
    const onAuth = () => setState((s) => ({ ...s, user: null }));
    const onBilling = () => refresh();
    window.addEventListener('auth:required', onAuth);
    window.addEventListener('billing:required', onBilling);
    return () => { window.removeEventListener('auth:required', onAuth); window.removeEventListener('billing:required', onBilling); };
  }, [refresh]);

  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    setState({ loading: false, user: null });
  };

  return <AuthCtx.Provider value={{ ...state, refresh, logout }}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);

export function daysLeft(date) {
  if (!date) return 0;
  return Math.max(0, Math.ceil((new Date(date).getTime() - Date.now()) / 86400000));
}
