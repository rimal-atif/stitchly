import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCart } from '../context/CartContext.jsx';
import { getErrorMessage, imageUrl } from '../services/api.js';
import { formatPKR } from '../utils/format.js';
import { SITE } from '../config/site.js';
import CartSummary from '../components/store/CartSummary.jsx';

// /cart — the customer's shopping bag (protected by CustomerRoute)
function Cart() {
  const cart = useCart();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(null); // item id being updated, or 'clear'
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const act = async (key, action, successMessage) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await action();
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not update your bag.'));
      cart.refresh().catch(() => {});
    } finally {
      setBusy(null);
    }
  };

  const { items, summary, delivery } = cart;

  if (cart.loading && items.length === 0) {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading your bag…</p>
      </div>
    );
  }

  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Your selection</p>
          <h1 className="shop-banner__title">Shopping bag</h1>
          {items.length > 0 && (
            <p className="shop-banner__text">
              {summary.itemCount} item{summary.itemCount === 1 ? '' : 's'} in your bag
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
          {error && (
            <p className="form-alert" role="alert">
              {error}
            </p>
          )}

          {items.length === 0 ? (
            <div className="cart-empty">
              <svg viewBox="0 0 64 64" width="72" height="72" aria-hidden="true">
                <path d="M14 22h36l-3 34H17z" />
                <path d="M24 22v-4a8 8 0 0116 0v4" />
                <path d="M20 40h24" strokeDasharray="3 3" />
              </svg>
              <h2>Your bag is empty</h2>
              <p>Discover lawn, chiffon, formals and finishing touches — your favourites will wait here.</p>
              <div className="cart-empty__actions">
                <Link to="/shop" className="btn btn--primary">
                  Browse products
                </Link>
                <Link to="/wishlist" className="btn btn--ghost">
                  View wishlist
                </Link>
              </div>
            </div>
          ) : (
            <div className="cart-layout">
              <div>
                {summary.hasIssues && (
                  <div className="cart-warning" role="alert">
                    Some items need your attention before checkout — please review the messages below.
                  </div>
                )}

                <ul className="cart-list">
                  {items.map((item) => {
                    const available = item.status !== 'unavailable';
                    const isBusy = busy === item._id;
                    return (
                      <li key={item._id} className={`cart-item ${item.status !== 'ok' ? 'cart-item--issue' : ''}`}>
                        <Link to={`/products/${item.product._id}`} disabled={!available} className="cart-item__media" tabIndex={available ? 0 : -1}>
                          {item.product.image ? (
                            <img src={imageUrl(item.product.image)} alt={item.product.name} />
                          ) : (
                            <span className="product-card__noimage">{SITE.name.charAt(0)}</span>
                          )}
                        </Link>

                        <div className="cart-item__info">
                          {item.product.category && <p className="product-card__category">{item.product.category.name}</p>}
                          <h3 className="cart-item__name">
                            {available ? <Link to={`/products/${item.product._id}`}>{item.product.name}</Link> : item.product.name}
                          </h3>
                          <p className="cart-item__variant">
                            {item.size && <span>Size: {item.size}</span>}
                            {item.color && <span>Colour: {item.color}</span>}
                          </p>
                          {available && (
                            <p className="cart-item__price">
                              {formatPKR(item.unitPrice)} each
                              {item.product?.onSale && (
                                <span className="cart-item__price-note">
                                  Sale · was <s>{formatPKR(item.product.originalPrice)}</s>
                                </span>
                              )}
                              {item.priceChanged && (
                                <span className="cart-item__price-note">
                                  {item.unitPrice > item.priceWhenAdded ? 'Price increased' : 'Price dropped'} from {formatPKR(item.priceWhenAdded)}
                                </span>
                              )}
                            </p>
                          )}
                          {item.message && <p className="cart-item__issue">{item.message}</p>}
                        </div>

                        <div className="cart-item__controls">
                          {available && item.status !== 'out_of_stock' && item.status !== 'option_unavailable' ? (
                            <div className="qty qty--small" aria-label={`Quantity for ${item.product.name}`}>
                              <button
                                type="button"
                                onClick={() => act(item._id, () => cart.updateQuantity(item._id, item.quantity - 1))}
                                disabled={isBusy || item.quantity <= 1}
                                aria-label="Decrease quantity"
                              >
                                −
                              </button>
                              <span className="qty__value" aria-live="polite">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                onClick={() => act(item._id, () => cart.updateQuantity(item._id, item.quantity + 1))}
                                disabled={isBusy || item.quantity >= item.maxQuantity || item.quantity >= 10}
                                aria-label="Increase quantity"
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <span className="muted cart-item__qty-static">Qty {item.quantity}</span>
                          )}
                          <p className="cart-item__total">{available ? formatPKR(item.lineTotal) : '—'}</p>
                          <button
                            type="button"
                            className="text-arrow text-arrow--danger"
                            onClick={() => act(item._id, () => cart.removeItem(item._id), `"${item.product.name}" was removed from your bag.`)}
                            disabled={isBusy}
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="cart-actions">
                  <Link to="/shop" className="text-arrow">
                    ← Continue shopping
                  </Link>
                  {confirmClear ? (
                    <div className="review-card__confirm" role="alert">
                      <span>Remove all items from your bag?</span>
                      <button type="button" className="btn btn--ghost btn--sm-store" onClick={() => setConfirmClear(false)}>
                        Keep them
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger btn--sm-store"
                        onClick={() => act('clear', () => cart.clear(), 'Your bag is now empty.').then(() => setConfirmClear(false))}
                        disabled={busy === 'clear'}
                      >
                        Clear bag
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="text-arrow text-arrow--danger" onClick={() => setConfirmClear(true)}>
                      Clear bag
                    </button>
                  )}
                </div>
              </div>

              <CartSummary summary={summary} delivery={delivery}>
                <button
                  type="button"
                  className="btn btn--primary btn--block cart-summary__checkout"
                  onClick={() => navigate({ to: '/checkout' })}
                  disabled={!summary.canCheckout}
                >
                  Proceed to checkout
                </button>
                {!summary.canCheckout && <p className="field__hint">Fix the highlighted items to continue.</p>}
                <p className="cart-summary__cod">Pay with Cash on Delivery when your order arrives.</p>
              </CartSummary>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default Cart;
