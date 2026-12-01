import { formatPKR } from '../../utils/format.js';

/**
 * Subtotal / delivery / total box used by the cart and checkout pages.
 * All numbers come from the server (they are recalculated from MongoDB on every request).
 */
function CartSummary({ summary, delivery, title = 'Order summary', children }) {
  const freeAbove = delivery?.freeAbove || 0;
  const remaining = freeAbove > 0 ? freeAbove - summary.subtotal : 0;

  return (
    <aside className="cart-summary" aria-label={title}>
      <h2 className="cart-summary__title">{title}</h2>
      <dl>
        <div>
          <dt>
            Subtotal ({summary.itemCount} item{summary.itemCount === 1 ? '' : 's'})
          </dt>
          <dd>{formatPKR(summary.subtotal)}</dd>
        </div>
        <div>
          <dt>Delivery</dt>
          <dd>{summary.subtotal > 0 && summary.deliveryFee === 0 ? <span className="cart-summary__free">Free</span> : formatPKR(summary.deliveryFee)}</dd>
        </div>
        <div className="cart-summary__total">
          <dt>Total</dt>
          <dd>{formatPKR(summary.total)}</dd>
        </div>
      </dl>
      {summary.subtotal > 0 && remaining > 0 && (
        <p className="cart-summary__hint">Add {formatPKR(remaining)} more for free delivery.</p>
      )}
      {children}
    </aside>
  );
}

export default CartSummary;
