import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthContext.jsx';
import { addToWishlist, getErrorMessage, getWishlistIds, removeFromWishlist } from '../services/api.js';

const WishlistContext = createContext(null);

// A heart clicked as a guest is remembered while they log in, then saved automatically
const PENDING_WISH_KEY = 'stitchly_pending_wish';
let pendingWishRequest = null; // shared by React's development double-run of effects

/**
 * Keeps the logged-in customer's wishlist product ids in memory so every heart
 * button on the site can show the right state and update instantly (no page reload).
 * Admins and guests have an empty wishlist.
 */
export function WishlistProvider({ children }) {
  const { isCustomer, isAdmin, status, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [ids, setIds] = useState(() => new Set());
  const [pending, setPending] = useState(() => new Set());

  const [notice, setNotice] = useState(null); // shown by <CartToast>

  // Load ids whenever a customer logs in (and save a heart clicked as a guest); clear them on logout
  useEffect(() => {
    if (!isCustomer) {
      setIds(new Set());
      return undefined;
    }
    let cancelled = false;
    const pendingId = sessionStorage.getItem(PENDING_WISH_KEY);
    if (pendingId && !pendingWishRequest) {
      sessionStorage.removeItem(PENDING_WISH_KEY);
      pendingWishRequest = addToWishlist(pendingId).then(
        () => ({ ok: true, message: 'Saved to your wishlist' }),
        // 409 = it was already saved, which is fine
        (err) => (err.response?.status === 409 ? { ok: true, message: 'Saved to your wishlist' } : { ok: false, message: `Could not save to your wishlist: ${getErrorMessage(err)}` })
      );
    }

    const load = async () => {
      const result = pendingWishRequest ? await pendingWishRequest : null;
      const list = await getWishlistIds(); // loaded AFTER the pending save, so it is included
      if (cancelled) return;
      pendingWishRequest = null;
      setIds(new Set(list.map(String)));
      if (result) setNotice({ type: result.ok ? 'success' : 'error', message: result.message });
    };
    load().catch(() => !cancelled && setIds(new Set()));
    return () => {
      cancelled = true;
    };
  }, [isCustomer, user?._id]);

  const isInWishlist = useCallback((productId) => ids.has(String(productId)), [ids]);
  const clearNotice = useCallback(() => setNotice(null), []);

  /**
   * Add or remove a product. Guests are sent to /login and brought back afterwards.
   * Returns { ok, inWishlist, message }.
   */
  const toggle = useCallback(
    async (productId) => {
      const id = String(productId);
      if (status === 'checking') return { ok: false, message: 'Still checking your login — please try again in a moment.' };
      if (!isCustomer) {
        if (!isAdmin) {
          // Remember the heart, log in, and it is saved automatically afterwards
          sessionStorage.setItem(PENDING_WISH_KEY, id);
          navigate('/login', {
            state: { from: location.pathname + location.search, message: 'Log in or create an account to save this to your wishlist. It will be saved automatically.' },
          });
        }
        return { ok: false };
      }
      if (pending.has(id)) return { ok: false };

      const wasIn = ids.has(id);
      // Optimistic update — the heart changes immediately
      setIds((prev) => {
        const next = new Set(prev);
        wasIn ? next.delete(id) : next.add(id);
        return next;
      });
      setPending((prev) => new Set(prev).add(id));

      try {
        if (wasIn) await removeFromWishlist(id);
        else await addToWishlist(id);
        return { ok: true, inWishlist: !wasIn, message: wasIn ? 'Removed from your wishlist' : 'Saved to your wishlist' };
      } catch (err) {
        const code = err.response?.status;
        // 409 = already saved, 404 on remove = already gone: the server state is what we wanted anyway
        if ((code === 409 && !wasIn) || (code === 404 && wasIn)) return { ok: true, inWishlist: !wasIn };
        setIds((prev) => {
          const next = new Set(prev);
          wasIn ? next.add(id) : next.delete(id);
          return next;
        });
        return { ok: false, message: getErrorMessage(err, 'Could not update your wishlist') };
      } finally {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [ids, pending, isCustomer, isAdmin, status, navigate, location.pathname, location.search]
  );

  // Used by the wishlist page after removing items there
  const forget = useCallback((productId) => {
    setIds((prev) => {
      const next = new Set(prev);
      next.delete(String(productId));
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      count: ids.size,
      isInWishlist,
      isPending: (productId) => pending.has(String(productId)),
      toggle,
      forget,
      clearLocal: () => setIds(new Set()),
      enabled: !isAdmin, // hearts are hidden for admins
      notice,
      clearNotice,
    }),
    [ids, isInWishlist, pending, toggle, forget, isAdmin, notice, clearNotice]
  );

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useWishlist = () => {
  const ctx = useContext(WishlistContext);
  if (!ctx) throw new Error('useWishlist must be used inside <WishlistProvider>');
  return ctx;
};
