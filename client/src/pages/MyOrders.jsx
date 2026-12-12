import { useEffect, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { getErrorMessage, getMyOrder, getMyOrders, imageUrl } from '../services/api.js';
import { formatDateTime, formatPKR } from '../utils/format.js';
import { SITE } from '../config/site.js';
import OrderDetails, { OrderStatusBadge } from '../components/store/OrderDetails.jsx';

const PAGE_SIZE = 10;

// /my-orders/:orderId — one of the customer's own orders
export function MyOrderDetails() {
  const { orderId } = useParams({ strict: false });
  // The answer is stored with the order it belongs to: while another order loads, nothing old is shown
  const [result, setResult] = useState({ orderId: null, order: null, error: '' });

  useEffect(() => {
    let cancelled = false;
    getMyOrder(orderId)
      .then((o) => !cancelled && setResult({ orderId, order: o, error: '' }))
      .catch((err) => !cancelled && setResult({ orderId, order: null, error: getErrorMessage(err, 'Order not found') }));
    return () => {
      cancelled = true;
    };
  }, [orderId]);
  const { order, error } = result.orderId === orderId ? result : { order: null, error: '' };

  return (
    <section className="store-section">
      <div className="container">
        <Link to="/my-orders" className="back-link">
          ← All my orders
        </Link>
        {error ? (
          <div className="store-empty store-empty--panel">
            <h3>Order not found</h3>
            <p>We could not find this order in your account.</p>
          </div>
        ) : !order ? (
          <div className="page-loading" role="status">
            <span className="admin-spinner" />
          </div>
        ) : (
          <>
            <h1 className="account__title order-page-title">Order {order.orderNumber}</h1>
            <OrderDetails order={order} />
          </>
        )}
      </div>
    </section>
  );
}

// /my-orders — list of the customer's orders (newest first)
function MyOrders() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getMyOrders({ page, limit: PAGE_SIZE })
      .then((d) => !cancelled && setData(d))
      .catch((err) => !cancelled && setError(getErrorMessage(err, 'Could not load your orders.')));
    return () => {
      cancelled = true;
    };
  }, [page]);

  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">My account</p>
          <h1 className="shop-banner__title">My orders</h1>
        </div>
      </div>
      <section className="store-section">
        <div className="container">
          {error ? (
            <p className="form-alert">{error}</p>
          ) : !data ? (
            <div className="page-loading" role="status">
              <span className="admin-spinner" />
              <p>Loading your orders…</p>
            </div>
          ) : data.orders.length === 0 ? (
            <div className="store-empty store-empty--panel">
              <h3>No orders yet</h3>
              <p>When you place an order it will appear here.</p>
              <Link to="/shop" className="btn btn--primary">
                Start shopping
              </Link>
            </div>
          ) : (
            <>
              <ul className="order-list">
                {data.orders.map((o) => (
                  <li key={o._id}>
                    <Link to={`/my-orders/${o._id}`} className="order-row">
                      <span className="order-row__thumbs" aria-hidden="true">
                        {o.items.slice(0, 3).map((item, i) => (
                          <span key={i} className="order-row__thumb">
                            {item.image ? <img src={imageUrl(item.image)} alt="" /> : SITE.name.charAt(0)}
                          </span>
                        ))}
                      </span>
                      <span className="order-row__main">
                        <strong>{o.orderNumber}</strong>
                        <small>
                          {formatDateTime(o.createdAt)} · {o.items.reduce((s, i) => s + i.quantity, 0)} item(s) · {o.paymentMethod}
                        </small>
                      </span>
                      <OrderStatusBadge status={o.orderStatus} />
                      <span className="order-row__total">{formatPKR(o.totalAmount)}</span>
                      <span className="order-row__arrow" aria-hidden="true">
                        →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {data.pagination.pages > 1 && (
                <nav className="store-pagination" aria-label="Pagination">
                  <button type="button" onClick={() => setPage(page - 1)} disabled={page <= 1}>
                    ← Previous
                  </button>
                  <span>
                    Page <strong>{data.pagination.page}</strong> of <strong>{data.pagination.pages}</strong>
                  </span>
                  <button type="button" onClick={() => setPage(page + 1)} disabled={page >= data.pagination.pages}>
                    Next →
                  </button>
                </nav>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

export default MyOrders;
