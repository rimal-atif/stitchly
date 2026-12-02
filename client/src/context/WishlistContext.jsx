import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext.jsx';
import { addToWishlist, getErrorMessage, getWishlistIds, removeFromWishlist } from '../services/api.js';
import { clearOtherCustomerData } from '../config/queryClient.js';

const WishlistContext = createContext(null);

// A heart clicked as a guest is remembered while they log in, then saved automatically
const PENDING_WISH_KEY = 'stitchly_pending_wish';
let pendingWishRequest = null; // shared by React's development double-run, so it is saved only once

// Starts saving the heart a guest clicked before logging in (once); returns the running request, if any
const takePendingWish = () => {
  if (!pendingWishRequest) {
    const pendingId = sessionStorage.getItem(PENDING_WISH_KEY);
    if (pendingId) {
      sessionStorage.removeItem(PENDING_WISH_KEY);
      pendingWishRequest = addToWishlist(pendingId).then(
        () => ({ ok: true, message: 'Saved to your wishlist' }),
        // 409 = it was already saved, which is fine
        (err) => (err.response?.status === 409 ? { ok: true, message: 'Saved to your wishlist' } : { ok: false, message: `Could not save to your wishlist: ${getErrorMessage(err)}` })
      );
    }
  }
  return pendingWishRequest;
};

const NO_IDS = [];

/**
 * Keeps the logged-in customer's wishlist product ids so every heart button on the site
 * shows the right state and updates instantly (no page reload). Admins and guests have an empty wishlist.
 *
 * The ids come from TanStack Query: ['customer', userId, 'wishlist-ids'] — one cache entry per account.
 */
export function WishlistProvider({ children }) {
  const { isCustomer, isAdmin, status, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(() => new Set()); // product ids whose heart is being saved
  const [notice, setNotice] = useState(null); // shown by <CartToast>

  const userId = isCustomer ? user?._id || null : null;
  const idsKey = useMemo(() => ['customer', userId, 'wishlist-ids'], [userId]);

  // Logout or a different account: drop every other account's cached bag and wishlist
  useEffect(() => {
    clearOtherCustomerData(userId);
  }, [userId]);

  const idsQuery = useQuery({
    queryKey: idsKey,
    enabled: Boolean(userId),
    // A heart clicked as a guest is saved FIRST, so the list loaded afterwards includes it
    queryFn: async () => {
      const save = takePendingWish();
      if (save) {
        const result = await save;
        pendingWishRequest = null;
        setNotice({ type: result.ok ? 'success' : 'error', message: result.message });
      }
      return (await getWishlistIds()).map(String);
    },
  });
  const idList = userId ? idsQuery.data || NO_IDS : NO_IDS;
  const ids = useMemo(() => new Set(idList), [idList]);

  // Small helpers that change the cached ids (used for the instant heart update, and to undo it)
  const addId = useCallback(
    (id) => queryClient.setQueryData(idsKey, (old = []) => (old.includes(id) ? old : [...old, id])),
    [queryClient, idsKey]
  );
  const removeId = useCallback(
    (id) => queryClient.setQueryData(idsKey, (old = []) => old.filter((x) => x !== id)),
    [queryClient, idsKey]
  );

  // Saves one heart (mutateAsync keeps the same identity between renders)
  const { mutateAsync: saveHeart } = useMutation({
    mutationFn: ({ id, add }) => (add ? addToWishlist(id) : removeFromWishlist(id)),
  });

  const isInWishlist = useCallback((productId) => ids.has(String(productId)), [ids]);
  const clearNotice = useCallback(() => setNotice(null), []);
  // Shows a message in the shared floating toast (<CartToast>); a newer message replaces the old one
  const notify = useCallback((type, message) => setNotice({ type, message }), []);

  /**
   * Add or remove a product. Guests are sent to /login and brought back afterwards.
   * Returns { ok, inWishlist, message }.
   */
  const toggle = useCallback(
    async (productId) => {
      const id = String(productId);
      if (status === 'checking') return { ok: false, message: 'Still checking your login — please try again in a moment.' };
      if (status === 'unavailable') return { ok: false, message: "We can't reach the server right now — please try again in a moment." };
      if (!isCustomer) {
        if (!isAdmin) {
          // Remember the heart, log in, and it is saved automatically afterwards
          sessionStorage.setItem(PENDING_WISH_KEY, id);
          navigate({
            to: '/login',
            state: { from: location.pathname + location.searchStr, message: 'Log in or create an account to save this to your wishlist. It will be saved automatically.' },
          });
        }
        return { ok: false };
      }
      if (pending.has(id)) return { ok: false }; // this heart is already being saved

      const wasIn = ids.has(id);
      setPending((prev) => new Set(prev).add(id));
      await queryClient.cancelQueries({ queryKey: idsKey }); // a slower list load must not undo the change below
      // The heart changes immediately (as before) and is changed back if the server refuses
      if (wasIn) removeId(id);
      else addId(id);

      try {
        await saveHeart({ id, add: !wasIn });
        queryClient.invalidateQueries({ queryKey: ['customer', userId, 'wishlist'] }); // the wishlist page reloads its list
        return { ok: true, inWishlist: !wasIn, message: wasIn ? 'Removed from your wishlist' : 'Saved to your wishlist' };
      } catch (err) {
        const code = err.response?.status;
        // 409 = already saved, 404 on remove = already gone: the server state is what we wanted anyway
        if ((code === 409 && !wasIn) || (code === 404 && wasIn)) return { ok: true, inWishlist: !wasIn };
        if (wasIn) addId(id);
        else removeId(id);
        // A short, friendly message (never the raw server error); no answer at all = connection problem
        const action = wasIn ? "Couldn't remove this item from your wishlist." : "Couldn't save this item to your wishlist.";
        const hint = err.response ? 'Please try again.' : 'Please check your connection and try again.';
        return { ok: false, message: `${action} ${hint}` };
      } finally {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [ids, pending, isCustomer, isAdmin, status, navigate, location.pathname, location.searchStr, queryClient, idsKey, addId, removeId, saveHeart, userId]
  );

  // Used by the wishlist page after removing items there
  const forget = useCallback((productId) => removeId(String(productId)), [removeId]);
  const clearLocal = useCallback(() => queryClient.setQueryData(idsKey, []), [queryClient, idsKey]);

  const value = useMemo(
    () => ({
      count: ids.size,
      isInWishlist,
      isPending: (productId) => pending.has(String(productId)),
      toggle,
      forget,
      clearLocal,
      enabled: !isAdmin, // hearts are hidden for admins
      notice,
      clearNotice,
      notify,
    }),
    [ids, isInWishlist, pending, toggle, forget, clearLocal, isAdmin, notice, clearNotice, notify]
  );

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useWishlist = () => {
  const ctx = useContext(WishlistContext);
  if (!ctx) throw new Error('useWishlist must be used inside <WishlistProvider>');
  return ctx;
};
