import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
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
// Shared by React's development double-run of effects, so the item is added exactly once
let pendingBagRequest = null;

/**
 * The customer's shopping bag. The real cart lives in MongoDB; this context keeps the latest
 * server response so the navbar count, cart page and checkout all update instantly.
 * Every action returns the server's validated cart — the browser never calculates prices.
 */
export function CartProvider({ children }) {
  const { isCustomer, isAdmin, status, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [cart, setCart] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(null); // { type: 'success' | 'error', message } — shown by <CartToast>

  // Every request gets a number. Only the newest response is applied, so a slow
  // "load cart" request can never overwrite the result of a newer "add to bag".
  const latestRequest = useRef(0);

  const apply = (requestId, data) => {
    if (requestId === latestRequest.current) setCart(data);
  };

  const refresh = useCallback(async () => {
    if (!isCustomer) return EMPTY;
    const requestId = ++latestRequest.current;
    setLoading(true);
    try {
      const data = await getCart();
      apply(requestId, data);
      return data;
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, [isCustomer]);

  // Each action applies the server's response (which already contains the new totals)
  const run = useCallback(
    async (request) => {
      const requestId = ++latestRequest.current;
      try {
        const data = await request();
        apply(requestId, data);
        return data;
      } catch (error) {
        refresh().catch(() => {}); // make sure the screen shows the real server state
        throw error;
      } finally {
        if (requestId === latestRequest.current) setLoading(false);
      }
    },
    [refresh]
  );

  // When a customer logs in: finish any "Add to bag" they started as a guest, then load their saved cart
  useEffect(() => {
    if (!isCustomer) {
      latestRequest.current += 1; // ignore responses that belonged to the previous user
      setCart(EMPTY);
      return undefined;
    }

    const raw = sessionStorage.getItem(PENDING_KEY);
    if (raw && !pendingBagRequest) {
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

    let cancelled = false;
    (async () => {
      const result = pendingBagRequest ? await pendingBagRequest : null;
      if (cancelled) return;
      pendingBagRequest = null;
      await refresh().catch(() => setCart(EMPTY)); // loaded AFTER the pending add, so it is included
      if (result) setNotice({ type: result.ok ? 'success' : 'error', message: result.message });
    })();
    return () => {
      cancelled = true;
    };
  }, [isCustomer, user?._id, refresh]);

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
      if (!isCustomer) {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify(item));
        navigate('/login', {
          state: {
            from: location.pathname + location.search,
            message: `Log in or create an account to add ${item.productName || 'this item'} to your bag. It will be added automatically.`,
          },
        });
        return null;
      }
      return run(() => addToCartRequest(item));
    },
    [isCustomer, isAdmin, status, navigate, location.pathname, location.search, run]
  );

  const updateQuantity = useCallback((itemId, quantity) => run(() => updateCartItemRequest(itemId, quantity)), [run]);
  const removeItem = useCallback((itemId) => run(() => removeCartItemRequest(itemId)), [run]);
  const clear = useCallback(() => run(() => clearCartRequest()), [run]);
  const reset = useCallback(() => {
    latestRequest.current += 1;
    setCart(EMPTY);
  }, []);
  const clearNotice = useCallback(() => setNotice(null), []);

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
