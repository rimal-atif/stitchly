import { imageUrl } from '../../services/api.js';
import { formatDateTime, formatPKR, formatVariant } from '../../utils/format.js';
import { SITE } from '../../config/site.js';
import { STATUS_HELP } from '../../config/orderStatus.js';
import OrderTimeline, { OrderProgress } from './OrderTimeline.jsx';

// Kept here too because other pages import it from this file
export { formatDateTime };

export function OrderStatusBadge({ status }) {
  return <span className={`order-status order-status--${status.toLowerCase()}`}>{status}</span>;
}

/**
 * Full details of one order (used on the confirmation page and in My Orders).
 * Everything shown is the snapshot saved when the order was placed.
 */
function OrderDetails({ order, showTracking = true }) {
  const a = order.deliveryAddress;
  return (
    <div className="order-details">
      <div className="order-meta">
        <div>
          <span>Order number</span>
          <strong>{order.orderNumber}</strong>
        </div>
        <div>
          <span>Placed on</span>
          <strong>{formatDateTime(order.createdAt)}</strong>
        </div>
        <div>
          <span>Status</span>
          <OrderStatusBadge status={order.orderStatus} />
        </div>
        <div>
          <span>Payment</span>
          <strong>{order.paymentMethod}</strong>
        </div>
      </div>

      {showTracking && (
        <section className="checkout-card order-tracking">
          <div className="order-tracking__head">
            <h2 className="checkout-card__title">Order tracking</h2>
            <p className="order-tracking__help">{STATUS_HELP[order.orderStatus]}</p>
          </div>
          <OrderProgress status={order.orderStatus} />
          {order.orderStatus === 'Cancelled' && order.cancelReason && (
            <p className="order-notes order-tracking__reason">
              <strong>Reason:</strong> {order.cancelReason}
            </p>
          )}
          <div className="order-tracking__grid">
            <div>
              <h3 className="order-subtitle">Status history</h3>
              <OrderTimeline order={order} />
            </div>
            <div>
              <h3 className="order-subtitle">Shipping</h3>
              {order.shipping ? (
                <dl className="shipping-info">
                  {order.shipping.courier && (
                    <div>
                      <dt>Courier</dt>
                      <dd>{order.shipping.courier}</dd>
                    </div>
                  )}
                  {order.shipping.trackingNumber && (
                    <div>
                      <dt>Tracking number</dt>
                      <dd className="shipping-info__tracking">{order.shipping.trackingNumber}</dd>
                    </div>
                  )}
                  {order.shipping.notes && (
                    <div>
                      <dt>Notes</dt>
                      <dd>{order.shipping.notes}</dd>
                    </div>
                  )}
                </dl>
              ) : (
                <p className="order-notes">
                  {order.orderStatus === 'Cancelled'
                    ? 'This order will not be shipped.'
                    : 'Courier and tracking details will appear here once your order is shipped.'}
                </p>
              )}
              {order.deliveredAt && <p className="order-notes">Delivered on {formatDateTime(order.deliveredAt)}.</p>}
            </div>
          </div>
        </section>
      )}

      <div className="order-grid">
        <section className="checkout-card">
          <h2 className="checkout-card__title">Items ordered</h2>
          <ul className="checkout-items checkout-items--order">
            {order.items.map((item, i) => (
              <li key={`${item.product}-${item.size}-${item.color}-${i}`}>
                <span className="checkout-items__img">
                  {item.image ? <img src={imageUrl(item.image)} alt="" /> : SITE.name.charAt(0)}
                  <span className="checkout-items__qty">{item.quantity}</span>
                </span>
                <span className="checkout-items__info">
                  <strong>{item.name}</strong>
                  <small>
                    {formatVariant(item.size, item.color)} · {formatPKR(item.price)} × {item.quantity}
                  </small>
                </span>
                <span className="checkout-items__total">{formatPKR(item.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <dl className="order-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{formatPKR(order.subtotal)}</dd>
            </div>
            <div>
              <dt>Delivery</dt>
              <dd>{order.deliveryCharges ? formatPKR(order.deliveryCharges) : 'Free'}</dd>
            </div>
            <div className="order-totals__total">
              <dt>Total payable on delivery</dt>
              <dd>{formatPKR(order.totalAmount)}</dd>
            </div>
          </dl>
        </section>

        <section className="checkout-card">
          <h2 className="checkout-card__title">Delivery address</h2>
          <address className="order-address">
            <strong>{a.fullName}</strong>
            <span>{a.street}</span>
            <span>{[a.city, a.province, a.postalCode].filter(Boolean).join(', ')}</span>
            <span>{a.phone}</span>
            {a.email && <span>{a.email}</span>}
          </address>
          {order.customerNotes && (
            <>
              <h3 className="order-subtitle">Delivery instructions</h3>
              <p className="order-notes">{order.customerNotes}</p>
            </>
          )}
          <h3 className="order-subtitle">Payment</h3>
          <p className="order-notes">
            {order.orderStatus === 'Cancelled'
              ? 'Cash on Delivery — nothing to pay, this order was cancelled.'
              : order.paymentStatus === 'Paid'
                ? `Cash on Delivery — ${formatPKR(order.totalAmount)} paid. Thank you!`
                : `Cash on Delivery — please keep ${formatPKR(order.totalAmount)} ready when your order arrives.`}
          </p>
        </section>
      </div>
    </div>
  );
}

export default OrderDetails;
