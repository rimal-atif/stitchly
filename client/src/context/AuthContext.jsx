import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api, { TOKEN_KEY, getCurrentUser, googleLoginRequest, loginRequest, registerRequest, updateProfileRequest } from '../services/api.js';
import { clearSessionData } from '../config/queryClient.js';
import { resetSupportChat } from '../services/supportChat.js';
import { EMPTY_INBOX, SUPPORT_INBOX_KEY } from '../hooks/useSupportInbox.js';

const AuthContext = createContext(null);

// The session check is cached under this key (the token itself is never put in the cache)
const ME_KEY = ['auth', 'me'];

// Only a 401 means "this login is no longer valid". No answer, a timeout or a 5xx is a
// temporary problem: the saved login is kept and checked again later.
const isSessionRejected = (error) => error?.response?.status === 401;

/**
 * One authentication context for the whole app — admins and customers.
 * The logged-in user's role always comes from the server (never from the browser).
 *   status: 'checking'    — a saved login is being verified with the server
 *           'unavailable' — a saved login exists, but the server cannot be reached right now
 *                           (the login is kept; protected pages wait and offer "Try again")
 *           'authenticated' | 'guest'
 * Admin/customer pages are only shown when status is 'authenticated' (the server confirmed the role).
 */
export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const tokenRef = useRef(token); // the token this tab is using (read by the cross-tab listener)
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  // Ends the session in this tab. Safe to call more than once (e.g. by the 401 interceptor and the
  // session check at the same time): it only removes the saved token and this person's cached data.
  const endSupportChat = useCallback(() => {
    resetSupportChat();
    queryClient.setQueryData(SUPPORT_INBOX_KEY, EMPTY_INBOX);
  }, [queryClient]);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    clearSessionData();
    endSupportChat();
    setToken(null);
  }, [endSupportChat]);

  // "Who am I?" — asked once per saved login (TanStack Query). Temporary failures are retried a few
  // times with growing pauses; after that, every 15 s while it still fails, when the connection
  // comes back, or when "Try again" is pressed. A 401 is never retried.
  const meQuery = useQuery({
    queryKey: ME_KEY,
    // The server said the saved login is invalid, expired or belongs to a removed user (401): sign out.
    // (This first check can start before the 401 interceptor below is registered, so it signs out itself.)
    queryFn: async () => {
      try {
        return await getCurrentUser();
      } catch (error) {
        if (isSessionRejected(error)) logout();
        throw error;
      }
    },
    enabled: Boolean(token),
    staleTime: Infinity, // only re-checked on purpose: on reconnect, on "Try again", or after a new login
    retry: (failureCount, error) => !isSessionRejected(error) && failureCount < 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    refetchOnReconnect: 'always', // re-check the session whenever the internet comes back, even if "fresh"
    refetchInterval: (query) =>
      query.state.data === undefined && query.state.error && !isSessionRejected(query.state.error) ? 15000 : false,
  });

  const user = token ? meQuery.data || null : null;
  const failure = meQuery.error || meQuery.failureReason;
  let status = 'checking';
  if (!token) status = 'guest';
  else if (user) status = 'authenticated';
  else if (failure && !isSessionRejected(failure)) status = 'unavailable';

  // Starts a new session. The previous person's cached data is removed BEFORE the new user is shown.
  const saveSession = useCallback(
    (newToken, newUser) => {
      clearSessionData();
      localStorage.setItem(TOKEN_KEY, newToken);
      queryClient.setQueryData(ME_KEY, newUser);
      setToken(newToken);
    },
    [queryClient]
  );

  /**
   * signOut(to): go to `to` first, THEN clear the session.
   * Logging out first would make protected pages (e.g. /account) redirect to /login
   * before the navigation to the homepage happens.
   */
  const navigate = useNavigate();

  // TanStack Router's navigate() resolves once the new page is shown, so the session is cleared after it
  const signOut = useCallback(
    async (to = '/') => {
      await navigate({ to, replace: true });
      logout();
    },
    [navigate, logout]
  );

  // If any request comes back 401 while logged in (e.g. token expired), log out
  useEffect(() => {
    const id = api.interceptors.response.use(
      (response) => response,
      (error) => {
        const url = error.config?.url || '';
        const isAuthForm = url.includes('/auth/login') || url.includes('/auth/register') || url.includes('/auth/google');
        if (error.response?.status === 401 && !isAuthForm && localStorage.getItem(TOKEN_KEY)) {
          logout();
        }
        return Promise.reject(error);
      }
    );
    return () => api.interceptors.response.eject(id);
  }, [logout]);

  // Another browser tab logged in, logged out or switched account: follow it, so this tab never
  // shows one account while its requests (which always read the saved token) act as another.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== null && event.key !== TOKEN_KEY) return; // null = all storage was cleared
      const newToken = localStorage.getItem(TOKEN_KEY);
      if (newToken === tokenRef.current) return;
      clearSessionData(); // the old account's data goes first; the new login is then checked fresh
      if (tokenRef.current) endSupportChat();
      setToken(newToken);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [endSupportChat]);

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

  // "Continue with Google" — the server checks Google's token and only ever signs in customers
  const loginWithGoogle = useCallback(
    async (credential, password) => {
      const data = await googleLoginRequest(credential, password);
      saveSession(data.token, data.user);
      return data.user;
    },
    [saveSession]
  );

  // Saves the profile and updates the one cached copy of the user, so every page shows the new details
  const updateProfile = useCallback(
    async (profile) => {
      const updated = await updateProfileRequest(profile);
      queryClient.setQueryData(ME_KEY, updated);
      return updated;
    },
    [queryClient]
  );

  // "Try again" on the "cannot reach the server" message
  const { refetch } = meQuery;
  const retrySession = useCallback(() => refetch(), [refetch]);
  const retrying = status === 'unavailable' && meQuery.isFetching;

  const value = useMemo(
    () => ({
      user,
      token,
      status,
      retrying,
      retrySession,
      isAuthenticated: status === 'authenticated',
      isAdmin: status === 'authenticated' && user?.role === 'admin',
      isCustomer: status === 'authenticated' && user?.role === 'customer',
      login,
      loginWithGoogle,
      register,
      updateProfile,
      logout,
      signOut,
    }),
    [user, token, status, retrying, retrySession, login, loginWithGoogle, register, updateProfile, logout, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};
