import { ORDER_FLOW } from '../../config/orderStatus.js';
import { formatDateTime } from '../../utils/format.js';

/**
 * The history entries to show. Orders placed before Phase 7 have no history saved,
 * so we build a simple one from what we know (placed date + current status).
 */
export const timelineEntries = (order) => {
  const history = order.statusHistory || [];
  if (history.length) return history;
  const entries = [{ from: '', to: 'Pending', changedAt: order.createdAt, note: 'Order placed', inferred: true }];
  if (order.orderStatus !== 'Pending') {
    entries.push({ from: '', to: order.orderStatus, changedAt: order.updatedAt, inferred: true, note: 'Earlier status changes were not recorded' });
  }
  return entries;
};

/** Step tracker: Pending → Confirmed → Preparing → Shipped → Delivered */
export function OrderProgress({ status }) {
  if (status === 'Cancelled') {
    return (
      <div className="order-progress order-progress--cancelled" role="status">
        <span className="order-progress__cancel-dot" aria-hidden="true">×</span>
        <strong>Order cancelled</strong>
      </div>
    );
  }
  const current = ORDER_FLOW.indexOf(status);
  return (
    <ol className="order-progress" aria-label={`Order progress: ${status}`}>
      {ORDER_FLOW.map((step, i) => (
        <li key={step} className={i < current ? 'is-done' : i === current ? 'is-current' : ''} aria-current={i === current ? 'step' : undefined}>
          <span className="order-progress__dot" aria-hidden="true">
            {i < current ? '✓' : i + 1}
          </span>
          <span className="order-progress__label">{step}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Status history as a vertical timeline (oldest first).
 *   showActor — admin pages show who made each change; customers never see admin names.
 */
function OrderTimeline({ order, showActor = false }) {
  const entries = timelineEntries(order);
  return (
    <ol className="order-timeline">
      {entries.map((h, i) => (
        <li key={`${h.to}-${i}`} className={`order-timeline__item order-timeline__item--${h.to.toLowerCase()} ${i === entries.length - 1 ? 'is-latest' : ''}`}>
          <span className="order-timeline__dot" aria-hidden="true" />
          <div className="order-timeline__body">
            <p className="order-timeline__title">
              {h.from ? (
                <>
                  {h.from} → <strong>{h.to}</strong>
                </>
              ) : (
                <strong>{h.to === 'Pending' ? 'Order placed' : h.to}</strong>
              )}
            </p>
            <p className="order-timeline__meta">
              {h.changedAt ? formatDateTime(h.changedAt) : 'Date not recorded'}
              {showActor && !h.inferred && (
                <>
                  {' · '}
                  {h.changedByRole === 'customer' ? `Customer${h.changedByName ? ` (${h.changedByName})` : ''}` : h.changedByName || 'Admin'}
                </>
              )}
            </p>
            {h.note && h.note !== 'Order placed' && <p className="order-timeline__note">{h.note}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

export default OrderTimeline;
