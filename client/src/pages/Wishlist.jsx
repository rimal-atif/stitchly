import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clearWishlist, getErrorMessage, getWishlist, imageUrl, removeFromWishlist } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useWishlist } from '../context/WishlistContext.jsx';
import { SITE } from '../config/site.js';
import Price from '../components/store/Price.jsx';

const STOCK_LABELS = { in_stock: 'In stock', low_stock: 'Few left', out_of_stock: 'Out of stock' };
const NO_ITEMS = [];

// /wishlist — the logged-in customer's saved products (protected by CustomerRoute)
function Wishlist() {
  const { user } = useAuth();
  const { forget, clearLocal } = useWishlist();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(null); // product id being removed, or 'all' — disables that button at once
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  // The full saved list via TanStack Query (one cache entry per account)
  const listKey = ['customer', user?._id, 'wishlist'];
  const listQuery = useQuery({ queryKey: listKey, queryFn: getWishlist });
  const items = listQuery.data || NO_ITEMS;
  const loading = listQuery.isPending;
  const loadError = listQuery.isError ? getErrorMessage(listQuery.error, 'Could not load your wishlist.') : '';
  const error = actionError || loadError;

  const removeMutation = useMutation({ mutationFn: (productId) => removeFromWishlist(productId) });
  const clearMutation = useMutation({ mutationFn: () => clearWishlist() });

  // The list and the heart buttons are only changed after the server confirms
  const remove = async (item) => {
    if (busy) return;
    setBusy(item.product._id);
    setActionError('');
    try {
      await removeMutation.mutateAsync(item.product._id);
      queryClient.setQueryData(listKey, (list = []) => list.filter((i) => i.product._id !== item.product._id));
      forget(item.product._id);
      setNotice(`"${item.product.name}" was removed from your wishlist.`);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const clearAll = async () => {
    if (busy) return;
    setBusy('all');
    try {
      await clearMutation.mutateAsync();
      queryClient.setQueryData(listKey, []);
      clearLocal();
      setConfirmClear(false);
      setNotice('Your wishlist has been cleared.');
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Saved for later</p>
          <h1 className="shop-banner__title">My wishlist</h1>
          {!loading && items.length > 0 && (
            <p className="shop-banner__text">
              {items.length} saved product{items.length === 1 ? '' : 's'}
            </p>
          )}
        </div>
      </div>

      <section className="store-section">
        <div className="container">
          {notice && (
            <div className="notice notice--success" role="status">
              <p>{notice}</p>
              <button type="button" className="notice__close" onClick={() => setNotice('')} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          {error && <p className="form-alert">{error}</p>}

          {loading ? (
            <div className="page-loading" role="status">
              <span className="admin-spinner" />
              <p>Loading your wishlist…</p>
            </div>
          ) : items.length === 0 ? (
            <div className="store-empty store-empty--panel">
              <h3>Your wishlist is empty</h3>
              <p>Tap the heart on any product to save it here for later.</p>
              <Link to="/shop" className="btn btn--primary">
                Browse the shop
              </Link>
            </div>
          ) : (
            <>
              <ul className="wishlist">
                {items.map((item) => {
                  const p = item.product;
                  return (
                    <li key={p._id} className={`wishlist-item ${item.available ? '' : 'wishlist-item--unavailable'}`}>
                      {item.available ? (
                        <Link to={`/products/${p._id}`} className="wishlist-item__media">
                          {p.images?.[0] ? <img src={imageUrl(p.images[0])} alt={p.name} /> : <span className="product-card__noimage">{SITE.name.charAt(0)}</span>}
                        </Link>
                      ) : (
                        <span className="wishlist-item__media">
                          {p.images?.[0] ? <img src={imageUrl(p.images[0])} alt="" /> : <span className="product-card__noimage">{SITE.name.charAt(0)}</span>}
                        </span>
                      )}
                      <div className="wishlist-item__info">
                        {item.available && p.category && <p className="product-card__category">{p.category.name}</p>}
                        <h3 className="product-card__name">
                          {item.available ? <Link to={`/products/${p._id}`}>{p.name}</Link> : p.name}
                        </h3>
                        <p className="product-card__price">
                          <Price price={p.price} originalPrice={p.originalPrice} />
                        </p>
                        {item.available ? (
                          <span className={`stock-dot stock-dot--${p.stockStatus}`}>{STOCK_LABELS[p.stockStatus]}</span>
                        ) : (
                          <span className="stock-dot stock-dot--out_of_stock">No longer available</span>
                        )}
                      </div>
                      <div className="wishlist-item__actions">
                        {item.available && (
                          <Link to={`/products/${p._id}`} className="btn btn--ghost btn--sm-store">
                            View product
                          </Link>
                        )}
                        <button type="button" className="text-arrow text-arrow--danger" onClick={() => remove(item)} disabled={busy === p._id}>
                          {busy === p._id ? 'Removing…' : 'Remove'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className="wishlist__footer">
                {confirmClear ? (
                  <div className="review-card__confirm" role="alert">
                    <span>Remove all {items.length} products from your wishlist?</span>
                    <button type="button" className="btn btn--ghost btn--sm-store" onClick={() => setConfirmClear(false)}>
                      Cancel
                    </button>
                    <button type="button" className="btn btn--danger btn--sm-store" onClick={clearAll} disabled={busy === 'all'}>
                      Clear wishlist
                    </button>
                  </div>
                ) : (
                  <button type="button" className="text-arrow text-arrow--danger" onClick={() => setConfirmClear(true)}>
                    Clear wishlist
                  </button>
                )}
                <Link to="/shop" className="text-arrow">
                  Continue shopping →
                </Link>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

export default Wishlist;
