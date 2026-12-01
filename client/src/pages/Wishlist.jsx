import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { clearWishlist, getErrorMessage, getWishlist, imageUrl, removeFromWishlist } from '../services/api.js';
import { useWishlist } from '../context/WishlistContext.jsx';
import { formatPKR } from '../utils/format.js';
import { SITE } from '../config/site.js';

const STOCK_LABELS = { in_stock: 'In stock', low_stock: 'Few left', out_of_stock: 'Out of stock' };

// /wishlist — the logged-in customer's saved products (protected by CustomerRoute)
function Wishlist() {
  const { forget, clearLocal } = useWishlist();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getWishlist()
      .then((list) => !cancelled && setItems(list))
      .catch((err) => !cancelled && setError(getErrorMessage(err, 'Could not load your wishlist.')))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const remove = async (item) => {
    setBusy(item.product._id);
    setError('');
    try {
      await removeFromWishlist(item.product._id);
      setItems((list) => list.filter((i) => i.product._id !== item.product._id));
      forget(item.product._id);
      setNotice(`"${item.product.name}" was removed from your wishlist.`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const clearAll = async () => {
    setBusy('all');
    try {
      await clearWishlist();
      setItems([]);
      clearLocal();
      setConfirmClear(false);
      setNotice('Your wishlist has been cleared.');
    } catch (err) {
      setError(getErrorMessage(err));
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
                        <p className="product-card__price">{formatPKR(p.price)}</p>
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
