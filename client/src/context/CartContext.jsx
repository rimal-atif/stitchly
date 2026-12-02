import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext.jsx';
import {
  addToCartRequest,
  clearCartRequest,
  getCart,
  getErrorMessage,
  removeCartItemRequest,
  updateCartItemRequest,
} from '../services/api.js';

const CartContext = createContext(null);

const EMPTY = { items: [], summary: { itemCount: 0, lineCount: 0, subtotal: 0, deliveryFee: 0, total: 0, hasIssues: false, canCheckout: false }, delivery: null };

// A guest's "Add to bag" is remembered here while they log in, then added automatically
const PENDING_KEY = 'stitchly_pending_bag_item';
// Shared by React's development double-run, so the item is added exactly once
let pendingBagRequest = null;

// Starts adding the item a guest chose before logging in (once); returns the running request, if any
const takePendingBagItem = () => {
  if (!pendingBagRequest) {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (raw) {
      sessionStorage.removeItem(PENDING_KEY);
      let item = null;
      try {
        item = JSON.parse(raw);
      } catch {
        item = null;
      }
      if (item?.productId) {
        pendingBagRequest = addToCartRequest(item).then(
          (data) => ({ ok: true, message: data.message || 'Added to your bag' }),
          (err) => ({ ok: false, message: `${item.productName || 'The item'} could not be added: ${getErrorMessage(err)}` })
        );
      }
    }
  }
  return pendingBagRequest;
};

/**
 * The customer's shopping bag. The real cart lives in MongoDB; TanStack Query keeps the latest
 * server response (key ['customer', userId, 'cart']) so the navbar count, cart page and checkout
 * all update instantly. Every action returns the server's validated cart — the browser never
 * calculates prices. Guests have no bag: "Add to bag" sends them to log in first.
 */
export function CartProvider({ children }) {
  const { isCustomer, isAdmin, status, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState(null); // { type: 'success' | 'error', message } — shown by <CartToast>

  const userId = isCustomer ? user?._id || null : null;
  const cartKey = useMemo(() => ['customer', userId, 'cart'], [userId]);

  // Load the customer's saved cart. An item chosen as a guest is added FIRST, so the cart loaded afterwards includes it.
  const cartQuery = useQuery({
    queryKey: cartKey,
    enabled: Boolean(userId),
    queryFn: async () => {
      const add = takePendingBagItem();
      if (add) {
        const result = await add;
        pendingBagRequest = null;
        setNotice({ type: result.ok ? 'success' : 'error', message: result.message });
      }
      return getCart();
    },
  });
  const cart = userId ? cartQuery.data || EMPTY : EMPTY;
  const { refetch } = cartQuery;

  // One mutation per cart action; each one answers with the full, server-validated cart
  // (mutateAsync keeps the same identity between renders, so the functions below stay stable)
  const { mutateAsync: addAsync } = useMutation({ mutationFn: (item) => addToCartRequest(item) });
  const { mutateAsync: updateAsync } = useMutation({ mutationFn: ({ itemId, quantity }) => updateCartItemRequest(itemId, quantity) });
  const { mutateAsync: removeAsync } = useMutation({ mutationFn: (itemId) => removeCartItemRequest(itemId) });
  const { mutateAsync: clearAsync } = useMutation({ mutationFn: () => clearCartRequest() });

  // Every action gets a number. Only the newest action's answer is stored, so an older, slower
  // answer can never overwrite a newer one.
  const latestAction = useRef(0);

  const run = useCallback(
    async (send, variables) => {
      const actionId = ++latestAction.current;
      await queryClient.cancelQueries({ queryKey: cartKey }); // a slower "load cart" must not overwrite this action
      try {
        const data = await send(variables);
        if (actionId === latestAction.current) queryClient.setQueryData(cartKey, data);
        return data;
      } catch (error) {
        queryClient.invalidateQueries({ queryKey: cartKey }); // nothing was changed here; show the real server state again
        throw error;
      }
    },
    [queryClient, cartKey]
  );

  // Loads the bag again from the server (e.g. when checkout opens); throws if it fails.
  // If a load is already running, its answer is used instead of starting another request.
  const refresh = useCallback(async () => {
    if (!userId) return EMPTY;
    const result = await refetch({ throwOnError: true, cancelRefetch: false });
    return result.data;
  }, [userId, refetch]);

  /**
   * Add a product to the bag.
   *  - customers: added immediately; resolves with the updated cart
   *  - guests: the item is remembered, they log in, and it is added automatically afterwards (resolves null)
   * Throws a readable error if it cannot be added.
   */
  const addItem = useCallback(
    async (item) => {
      if (isAdmin) throw new Error('Admin accounts cannot place orders.');
      if (status === 'checking') throw new Error('Still checking your login — please try again in a moment.');
      if (status === 'unavailable') throw new Error("We can't reach the server right now — please try again in a moment.");
      if (!isCustomer) {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify(item));
        navigate({
          to: '/login',
          state: {
            from: location.pathname + location.searchStr,
            message: `Log in or create an account to add ${item.productName || 'this item'} to your bag. It will be added automatically.`,
          },
        });
        return null;
      }
      return run(addAsync, item);
    },
    [isCustomer, isAdmin, status, navigate, location.pathname, location.searchStr, run, addAsync]
  );

  const updateQuantity = useCallback((itemId, quantity) => run(updateAsync, { itemId, quantity }), [run, updateAsync]);
  const removeItem = useCallback((itemId) => run(removeAsync, itemId), [run, removeAsync]);
  const clear = useCallback(() => run(clearAsync), [run, clearAsync]);
  // After an order is placed the server has emptied the bag: show it empty straight away
  const reset = useCallback(() => {
    latestAction.current += 1;
    if (userId) queryClient.setQueryData(cartKey, EMPTY);
  }, [queryClient, cartKey, userId]);
  const clearNotice = useCallback(() => setNotice(null), []);

  const loading = Boolean(userId) && cartQuery.isFetching;

  const value = useMemo(
    () => ({
      ...cart,
      count: cart.summary.itemCount,
      loading,
      enabled: !isAdmin, // admins never shop
      notice,
      clearNotice,
      refresh,
      addItem,
      updateQuantity,
      removeItem,
      clear,
      reset,
    }),
    [cart, loading, isAdmin, notice, clearNotice, refresh, addItem, updateQuantity, removeItem, clear, reset]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useCart = () => {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside <CartProvider>');
  return ctx;
};
