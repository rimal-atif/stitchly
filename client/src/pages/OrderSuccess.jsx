import { useEffect, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { getErrorMessage, getMyOrder } from '../services/api.js';
import OrderDetails from '../components/store/OrderDetails.jsx';

// /order-success/:orderId — shown right after checkout. The server only returns the order
// if it belongs to the logged-in customer (otherwise 404).
function OrderSuccess() {
  const { orderId } = useParams({ strict: false });
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getMyOrder(orderId)
      .then((o) => !cancelled && setOrder(o))
      .catch((err) => !cancelled && setError(getErrorMessage(err, 'Order not found')));
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  if (error) {
    return (
      <section className="store-section">
        <div className="container store-empty store-empty--panel">
          <h3>Order not found</h3>
          <p>We could not find this order in your account.</p>
          <Link to="/my-orders" className="btn btn--ghost">
            View my orders
          </Link>
        </div>
      </section>
    );
  }

  if (!order) {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading your order…</p>
      </div>
    );
  }

  return (
    <section className="store-section">
      <div className="container">
        <div className="order-success">
          <span className="order-success__icon" aria-hidden="true">
            ✓
          </span>
          <p className="eyebrow">Thank you, {order.deliveryAddress.fullName.split(' ')[0]}</p>
          <h1 className="order-success__title">Your order has been placed</h1>
          <p className="order-success__text">
            Order <strong>{order.orderNumber}</strong> is now <strong>{order.orderStatus.toLowerCase()}</strong>. We will contact you on{' '}
            {order.deliveryAddress.phone} to confirm delivery.
          </p>
          <div className="order-success__actions">
            <Link to="/my-orders" className="btn btn--primary">
              View my orders
            </Link>
            <Link to="/shop" className="btn btn--ghost">
              Continue shopping
            </Link>
          </div>
        </div>
        <OrderDetails order={order} showTracking={false} />
      </div>
    </section>
  );
}

export default OrderSuccess;
