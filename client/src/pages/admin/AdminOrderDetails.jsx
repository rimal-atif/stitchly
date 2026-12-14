import { useState } from 'react';
import { Link, useLocation, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useOrderRestockMutation, useOrderShippingMutation, useOrderStatusMutation } from '../../hooks/useAdminMutations.js';
import Icon from '../../components/admin/Icon.jsx';
import linkTo from '../../utils/linkTo.js';
import Modal from '../../components/admin/Modal.jsx';
import Notice from '../../components/admin/Notice.jsx';
import OrderVerificationPanel from '../../components/admin/OrderVerificationPanel.jsx';
import { OrderStatusBadge } from '../../components/store/OrderDetails.jsx';
import OrderTimeline, { OrderProgress } from '../../components/store/OrderTimeline.jsx';
import { STATUS_ACTION } from '../../config/orderStatus.js';
import { SITE } from '../../config/site.js';
import {
  getAdminOrder,
  getErrorMessage,
  getFieldErrors,
  imageUrl,
} from '../../services/api.js';
import { formatDateTime, formatPKR, formatVariant } from '../../utils/format.js';

const EMPTY_SHIPPING = { courier: '', trackingNumber: '', notes: '' };

// What happens when the admin moves the order to each status
const STATUS_EXPLAIN = {
  Confirmed: 'The customer will see that their order is confirmed.',
  Preparing: 'Use this while the items are being packed.',
  Shipped: 'The order is handed to the courier. You can add the courier and tracking number now or later.',
  Delivered: 'The order is complete and the Cash on Delivery payment is marked as paid. This cannot be undone.',
  Cancelled: 'The order stops here and every item is returned to stock. A cancelled order cannot be reopened.',
};

/** Courier / tracking / notes inputs (used in two places) */
function ShippingFields({ value, onChange, errors = {}, idPrefix }) {
  const set = (name) => (e) => onChange({ ...value, [name]: e.target.value });
  return (
    <>
      <div className="form-row">
        <div className={`field ${errors.courier ? 'field--error' : ''}`}>
          <label htmlFor={`${idPrefix}-courier`}>Courier (optional)</label>
          <input id={`${idPrefix}-courier`} value={value.courier} onChange={set('courier')} maxLength={80} placeholder="e.g. TCS, Leopards, M&P" />
          {errors.courier && <p className="field__error">{errors.courier}</p>}
        </div>
        <div className={`field ${errors.trackingNumber ? 'field--error' : ''}`}>
          <label htmlFor={`${idPrefix}-tracking`}>Tracking number (optional)</label>
          <input id={`${idPrefix}-tracking`} value={value.trackingNumber} onChange={set('trackingNumber')} maxLength={80} placeholder="e.g. 7012345678" />
          {errors.trackingNumber && <p className="field__error">{errors.trackingNumber}</p>}
        </div>
      </div>
      <div className={`field ${errors.notes ? 'field--error' : ''}`}>
        <label htmlFor={`${idPrefix}-notes`}>Shipping notes (optional, shown to the customer)</label>
        <textarea id={`${idPrefix}-notes`} rows={2} value={value.notes} onChange={set('notes')} maxLength={500} placeholder="e.g. Expected delivery in 2–3 working days" />
        {errors.notes && <p className="field__error">{errors.notes}</p>}
      </div>
    </>
  );
}

// /admin/orders/:id — everything about one order + status actions
function AdminOrderDetails() {
  const { id } = useParams({ strict: false });
  const location = useLocation();
  const backTo = `/admin/orders${location.state?.back ? `?${location.state.back}` : ''}`;

  // The order via TanStack Query
  const orderQuery = useQuery({ queryKey: ['admin', 'order', id], queryFn: () => getAdminOrder(id) });
  const order = orderQuery.data || null;
  const loading = orderQuery.isFetching;
  const error = orderQuery.isError && !orderQuery.isFetching ? getErrorMessage(orderQuery.error, 'Order not found') : '';
  const load = () => orderQuery.refetch();
  const [notice, setNotice] = useState(null);

  // Status change dialog
  const [target, setTarget] = useState(null); // status being applied
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [shipDraft, setShipDraft] = useState(EMPTY_SHIPPING);
  const [dialogError, setDialogError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // Shipping form on the page
  const [shipping, setShipping] = useState(EMPTY_SHIPPING);
  const [shippingErrors, setShippingErrors] = useState({});

  // Actions (TanStack Query mutations). Each returns the updated order, which is stored in the cache;
  // the orders list, statistics, customers, inventory and dashboard reload when opened.
  const statusMutation = useOrderStatusMutation();
  const shippingMutation = useOrderShippingMutation();
  const restockMutation = useOrderRestockMutation();
  const saving = statusMutation.isPending;
  const savingShipping = shippingMutation.isPending;
  const restocking = restockMutation.isPending;

  // The shipping form is refilled from the server copy whenever a new copy of the order arrives
  // (page load, a "someone else changed it" reload, or the order returned after an action).
  // Adjusted while rendering, React's pattern for state that follows newer data.
  const [shippingFrom, setShippingFrom] = useState(null); // which server copy the form was filled from
  if (order && orderQuery.dataUpdatedAt !== shippingFrom) {
    setShippingFrom(orderQuery.dataUpdatedAt);
    setShipping({ ...EMPTY_SHIPPING, ...(order.shipping || {}) });
  }

  const openDialog = (status) => {
    setTarget(status);
    setNote('');
    setReason('');
    setShipDraft({ ...EMPTY_SHIPPING, ...(order.shipping || {}) });
    setDialogError('');
    setFieldErrors({});
  };

  const confirmStatus = () => {
    if (saving) return;
    setDialogError('');
    setFieldErrors({});
    const body = { status: target };
    if (target === 'Cancelled') body.cancelReason = reason.trim();
    else if (note.trim()) body.note = note.trim();
    if (target === 'Shipped') body.shipping = shipDraft;
    statusMutation.mutate(
      { id: order._id, body },
      {
        onSuccess: (res) => {
          setTarget(null);
          setNotice({ type: res.order.restock && res.order.restock.status !== 'done' ? 'error' : 'success', message: res.message });
        },
        // The dialog stays open with the typed note/reason. On 409 (someone else changed the order)
        // the mutation reloads the order so the latest state shows behind the dialog.
        onError: (err) => {
          setDialogError(getErrorMessage(err, 'Could not update the status.'));
          setFieldErrors(getFieldErrors(err));
        },
      }
    );
  };

  const saveShipping = (e) => {
    e.preventDefault();
    if (savingShipping) return;
    setShippingErrors({});
    shippingMutation.mutate(
      { id: order._id, shipping },
      {
        onSuccess: (res) => setNotice({ type: 'success', message: res.message }),
        onError: (err) => {
          setShippingErrors(getFieldErrors(err)); // the typed details stay in the form
          setNotice({ type: 'error', message: getErrorMessage(err, 'Could not save shipping details.') });
        },
      }
    );
  };

  const retryRestock = () => {
    if (restocking) return;
    restockMutation.mutate(
      { id: order._id },
      {
        onSuccess: (res) => setNotice({ type: res.order.restock?.status === 'done' ? 'success' : 'error', message: res.message }),
        onError: (err) => {
          setNotice({ type: 'error', message: getErrorMessage(err) });
          load(); // show the order's current restock state
        },
      }
    );
  };

  if (loading && !order) {
    return (
      <div className="list-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading order…</p>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="panel empty-state">
        <p className="form-alert">{error || 'Order not found'}</p>
        <Link {...linkTo(backTo)} className="btn btn--ghost btn--sm">
          Back to orders
        </Link>
      </div>
    );
  }

  const a = order.deliveryAddress || {};
  const customer = order.customer;
  const actions = order.allowedStatuses || [];
  const forward = actions.filter((s) => s !== 'Cancelled');
  const canCancel = actions.includes('Cancelled');
  const canEditShipping = ['Preparing', 'Shipped', 'Delivered'].includes(order.orderStatus);
  const itemCount = order.items.reduce((s, i) => s + i.quantity, 0);
  const restock = order.restock;

  return (
    <div className="admin-order">
      <Link {...linkTo(backTo)} className="back-link">
        <Icon name="back" size={16} /> Back to orders
      </Link>

      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Order</p>
          <h1 className="admin-page-head__title">{order.orderNumber}</h1>
          <p className="admin-page-head__lead">
            Placed {formatDateTime(order.createdAt)} · {itemCount} item{itemCount === 1 ? '' : 's'} · {formatPKR(order.totalAmount)}
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={load} disabled={loading}>
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        </div>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      {/* ---- Status + actions ---- */}
      <section className="panel order-status-panel">
        <div className="order-status-panel__top">
          <div>
            <p className="stat-card__label">Current status</p>
            <OrderStatusBadge status={order.orderStatus} />
          </div>
          <div className="order-status-panel__actions">
            {forward.map((s) => (
              <button key={s} type="button" className="btn btn--primary btn--sm btn--solid" onClick={() => openDialog(s)}>
                <Icon name="check" size={14} />
                {STATUS_ACTION[s]}
              </button>
            ))}
            {canCancel && (
              <button type="button" className="btn btn--danger btn--sm" onClick={() => openDialog('Cancelled')}>
                <Icon name="close" size={14} />
                Cancel order
              </button>
            )}
            {actions.length === 0 && (
              <p className="muted order-status-panel__final">
                {order.orderStatus === 'Delivered'
                  ? 'This order is complete.'
                  : order.orderStatus === 'Cancelled'
                    ? 'This order is cancelled and cannot be processed further.'
                    : 'Shipped orders can only be marked as delivered.'}
              </p>
            )}
          </div>
        </div>
        <OrderProgress status={order.orderStatus} />

        {order.orderStatus === 'Cancelled' && (
          <div className={`restock-box ${restock && restock.status !== 'done' ? 'restock-box--warn' : ''}`}>
            <p>
              <strong>Cancelled</strong> {order.cancelledAt && `on ${formatDateTime(order.cancelledAt)}`}
              {order.cancelReason && <> — {order.cancelReason}</>}
            </p>
            {restock?.items ? (
              <>
                <ul className="restock-box__list">
                  {restock.items.map((line) => (
                    <li key={line.product}>
                      <span>
                        {line.name} × {line.quantity}
                      </span>
                      <span className={`restock-state restock-state--${line.state}`}>
                        {line.state === 'restored' ? 'Returned to stock' : line.state === 'skipped' ? 'Product deleted — skipped' : 'Waiting'}
                      </span>
                    </li>
                  ))}
                </ul>
                {restock.status !== 'done' && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={retryRestock} disabled={restocking}>
                    <Icon name="refresh" size={14} />
                    {restocking ? 'Restoring…' : 'Retry stock restore'}
                  </button>
                )}
              </>
            ) : (
              <p className="muted">No stock record for this order.</p>
            )}
          </div>
        )}
      </section>

      <div className="admin-order__grid">
        <div className="admin-order__main">
          {/* ---- Milestone 5: automatic verification + alerts ---- */}
          <OrderVerificationPanel orderId={order._id} orderStatus={order.orderStatus} />
          {/* ---- Items (saved snapshots, not live product data) ---- */}
          <section className="panel">
            <h2 className="panel__title panel__title--sm">Ordered products</h2>
            <p className="panel__lead">Prices and details as they were when the order was placed.</p>
            <ul className="admin-order-items">
              {order.items.map((item, i) => (
                <li key={`${item.product}-${item.size}-${item.color}-${i}`}>
                  <span className="admin-order-items__img">
                    {item.image ? <img src={imageUrl(item.image)} alt="" /> : SITE.name.charAt(0)}
                  </span>
                  <span className="admin-order-items__info">
                    <strong>{item.name}</strong>
                    <small>{formatVariant(item.size, item.color)}</small>
                    <small>
                      {formatPKR(item.price)} × {item.quantity}
                    </small>
                  </span>
                  <span className="admin-order-items__total">{formatPKR(item.lineTotal)}</span>
                </li>
              ))}
            </ul>
            <dl className="order-totals">
              <div>
                <dt>Subtotal</dt>
                <dd>{formatPKR(order.subtotal)}</dd>
              </div>
              <div>
                <dt>Delivery fee</dt>
                <dd>{order.deliveryCharges ? formatPKR(order.deliveryCharges) : 'Free'}</dd>
              </div>
              {order.discount > 0 && (
                <div>
                  <dt>Discount</dt>
                  <dd>− {formatPKR(order.discount)}</dd>
                </div>
              )}
              <div className="order-totals__total">
                <dt>Grand total</dt>
                <dd>{formatPKR(order.totalAmount)}</dd>
              </div>
            </dl>
          </section>

          {/* ---- Shipping ---- */}
          <section className="panel">
            <h2 className="panel__title panel__title--sm">Shipping</h2>
            {canEditShipping ? (
              <form onSubmit={saveShipping} noValidate>
                <ShippingFields value={shipping} onChange={setShipping} errors={shippingErrors} idPrefix="ship" />
                <div className="admin-order__form-foot">
                  {order.shipping?.updatedAt && <small className="muted">Last updated {formatDateTime(order.shipping.updatedAt)}</small>}
                  <button type="submit" className="btn btn--primary btn--sm btn--solid" disabled={savingShipping}>
                    {savingShipping ? 'Saving…' : 'Save shipping details'}
                  </button>
                </div>
              </form>
            ) : (
              <p className="muted">
                {order.orderStatus === 'Cancelled'
                  ? 'Cancelled orders are not shipped.'
                  : 'Courier details can be added once the order is being prepared or marked as shipped.'}
              </p>
            )}
          </section>
        </div>

        <aside className="admin-order__side">
          <section className="panel">
            <h2 className="panel__title panel__title--sm">Customer</h2>
            <dl className="details details--compact">
              <div>
                <dt>Name</dt>
                <dd>{customer?.name || a.fullName}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>{customer?.email || a.email || '—'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{a.phone || customer?.phone || '—'}</dd>
              </div>
              {!customer && (
                <div>
                  <dt>Account</dt>
                  <dd className="muted">Deleted</dd>
                </div>
              )}
            </dl>
          </section>

          <section className="panel">
            <h2 className="panel__title panel__title--sm">Delivery</h2>
            <address className="order-address">
              <strong>{a.fullName}</strong>
              <span>{a.street}</span>
              <span>{[a.city, a.province].filter(Boolean).join(', ')}</span>
              {a.postalCode && <span>Postal code {a.postalCode}</span>}
              <span>{a.phone}</span>
            </address>
            <h3 className="order-subtitle">Delivery instructions</h3>
            <p className="order-notes">{order.customerNotes || <span className="muted">None</span>}</p>
          </section>

          <section className="panel">
            <h2 className="panel__title panel__title--sm">Payment</h2>
            <dl className="details details--compact">
              <div>
                <dt>Method</dt>
                <dd>{order.paymentMethod}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <span className={`pay-status pay-status--${(order.paymentStatus || 'Pending').toLowerCase()}`}>{order.paymentStatus || 'Pending'}</span>
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>
                  <strong>{formatPKR(order.totalAmount)}</strong>
                </dd>
              </div>
              <div>
                <dt>Order ID</dt>
                <dd className="mono">{order._id}</dd>
              </div>
            </dl>
          </section>

          <section className="panel">
            <h2 className="panel__title panel__title--sm">Status history</h2>
            <OrderTimeline order={order} showActor />
          </section>
        </aside>
      </div>

      {/* ---- Status change dialog ---- */}
      <Modal
        open={Boolean(target)}
        title={target === 'Cancelled' ? 'Cancel this order?' : `${STATUS_ACTION[target] || ''}?`}
        onClose={saving ? undefined : () => setTarget(null)}
        size={target === 'Shipped' ? 'md' : 'sm'}
        footer={
          <>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setTarget(null)} disabled={saving}>
              Go back
            </button>
            <button
              type="button"
              className={`btn btn--sm ${target === 'Cancelled' ? 'btn--danger' : 'btn--primary btn--solid'}`}
              onClick={confirmStatus}
              disabled={saving}
            >
              {saving ? 'Saving…' : target === 'Cancelled' ? 'Yes, cancel order' : STATUS_ACTION[target]}
            </button>
          </>
        }
      >
        {target && (
          <div className="status-dialog">
            <p className="confirm__message">
              <OrderStatusBadge status={order.orderStatus} /> → <OrderStatusBadge status={target} />
            </p>
            <p className="confirm__message">{STATUS_EXPLAIN[target]}</p>

            {target === 'Cancelled' && (
              <>
                <ul className="restock-box__list restock-box__list--preview">
                  {order.items.map((item, i) => (
                    <li key={i}>
                      <span>
                        {item.name} · {formatVariant(item.size, item.color)}
                      </span>
                      <span>+{item.quantity} to stock</span>
                    </li>
                  ))}
                </ul>
                <div className={`field ${fieldErrors.cancelReason ? 'field--error' : ''}`}>
                  <label htmlFor="cancel-reason">Reason (optional, shown to the customer)</label>
                  <textarea id="cancel-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Customer requested cancellation" />
                  {fieldErrors.cancelReason && <p className="field__error">{fieldErrors.cancelReason}</p>}
                </div>
              </>
            )}

            {target === 'Shipped' && <ShippingFields value={shipDraft} onChange={setShipDraft} errors={fieldErrors} idPrefix="dlg" />}

            {target !== 'Cancelled' && (
              <div className={`field ${fieldErrors.note ? 'field--error' : ''}`}>
                <label htmlFor="status-note">Internal note (optional, admins only)</label>
                <input id="status-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Confirmed by phone" />
                {fieldErrors.note && <p className="field__error">{fieldErrors.note}</p>}
              </div>
            )}

            {dialogError && (
              <div className="form-alert" role="alert">
                {dialogError}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

export default AdminOrderDetails;
