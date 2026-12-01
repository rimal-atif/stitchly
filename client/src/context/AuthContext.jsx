import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import api, { TOKEN_KEY, getCurrentUser, loginRequest, registerRequest, updateProfileRequest } from '../services/api.js';

const AuthContext = createContext(null);

/**
 * One authentication context for the whole app — admins and customers.
 * The logged-in user's role always comes from the server (never from the browser).
 *   status: 'checking' (verifying a saved token on load) | 'authenticated' | 'guest'
 */
export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState(() => (localStorage.getItem(TOKEN_KEY) ? 'checking' : 'guest'));

  const saveSession = useCallback((newToken, newUser) => {
    localStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(newUser);
    setStatus('authenticated');
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
    setStatus('guest');
  }, []);

  /**
   * signOut(to): go to `to` first, THEN clear the session.
   * Logging out first would make protected pages (e.g. /account) redirect to /login
   * before the navigation to the homepage happens.
   */
  const navigate = useNavigate();
  const location = useLocation();
  const [pendingSignOut, setPendingSignOut] = useState(null);

  const signOut = useCallback(
    (to = '/') => {
      setPendingSignOut(to);
      navigate(to, { replace: true });
    },
    [navigate]
  );

  useEffect(() => {
    if (pendingSignOut && location.pathname === pendingSignOut) {
      logout();
      setPendingSignOut(null);
    }
  }, [location.key, location.pathname, pendingSignOut, logout]);

  // On app load: if a token was saved, ask the backend who it belongs to
  useEffect(() => {
    if (!token || user) return;
    let cancelled = false;
    getCurrentUser()
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        setStatus('authenticated');
      })
      .catch(() => {
        if (!cancelled) logout(); // expired, invalid, or user removed
      });
    return () => {
      cancelled = true;
    };
  }, [token, user, logout]);

  // If any request comes back 401 while logged in (e.g. token expired), log out
  useEffect(() => {
    const id = api.interceptors.response.use(
      (response) => response,
      (error) => {
        const url = error.config?.url || '';
        const isAuthForm = url.includes('/auth/login') || url.includes('/auth/register');
        if (error.response?.status === 401 && !isAuthForm && localStorage.getItem(TOKEN_KEY)) {
          logout();
        }
        return Promise.reject(error);
      }
    );
    return () => api.interceptors.response.eject(id);
  }, [logout]);

  /**
   * Log in with email + password.
   * Pass { role: 'admin' } from the admin login page: a non-admin account is then
   * rejected WITHOUT starting a session.
   */
  const login = useCallback(
    async (email, password, { role } = {}) => {
      const data = await loginRequest(email, password);
      if (role && data.user.role !== role) {
        const err = new Error(
          role === 'admin' ? 'This account does not have admin access.' : 'Please use the correct login page for this account.'
        );
        err.isRoleError = true;
        throw err;
      }
      saveSession(data.token, data.user);
      return data.user;
    },
    [saveSession]
  );

  // Customer sign-up (the server always creates a "customer")
  const register = useCallback(
    async (form) => {
      const data = await registerRequest(form);
      saveSession(data.token, data.user);
      return data.user;
    },
    [saveSession]
  );

  const updateProfile = useCallback(async (profile) => {
    const updated = await updateProfileRequest(profile);
    setUser(updated);
    return updated;
  }, []);

  const value = useMemo(
    () => ({
      user,
      token,
      status,
      isAuthenticated: status === 'authenticated',
      isAdmin: status === 'authenticated' && user?.role === 'admin',
      isCustomer: status === 'authenticated' && user?.role === 'customer',
      login,
      register,
      updateProfile,
      logout,
      signOut,
    }),
    [user, token, status, login, register, updateProfile, logout, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};
