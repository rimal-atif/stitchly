import { Link, useLocation, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import linkTo from '../../utils/linkTo.js';
import { OrderStatusBadge } from '../../components/store/OrderDetails.jsx';
import { getAdminCustomer, getErrorMessage } from '../../services/api.js';
import { ORDER_STATUSES } from '../../config/orderStatus.js';
import { formatDate, formatDateTime, formatPKR } from '../../utils/format.js';

// /admin/customers/:id — profile, purchase summary and complete order history
function AdminCustomerDetails() {
  const { id } = useParams({ strict: false });
  const location = useLocation();
  const backTo = `/admin/customers${location.state?.back ? `?${location.state.back}` : ''}`;

  // Profile, purchase summary and order history via TanStack Query
  const customerQuery = useQuery({ queryKey: ['admin', 'customer', id], queryFn: () => getAdminCustomer(id) });
  const data = customerQuery.data || null;
  const loading = customerQuery.isFetching;
  const error = customerQuery.isError && !customerQuery.isFetching ? getErrorMessage(customerQuery.error, 'Customer not found') : '';
  const load = () => customerQuery.refetch();

  if (loading && !data) {
    return (
      <div className="list-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading customer…</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="panel empty-state">
        <p className="form-alert">{error || 'Customer not found'}</p>
        <Link {...linkTo(backTo)} className="btn btn--ghost btn--sm">
          Back to customers
        </Link>
      </div>
    );
  }

  const { customer, summary, orders } = data;
  const address = customer.address || {};
  const addressLine = [address.street, address.city, address.province, address.postalCode].filter(Boolean).join(', ');

  const summaryCards = [
    { label: 'Total spent', value: formatPKR(summary.totalSpending), note: 'Excludes cancelled orders' },
    { label: 'Orders', value: summary.totalOrders, note: summary.cancelledOrders ? `${summary.cancelledOrders} cancelled` : 'None cancelled' },
    { label: 'Average order', value: formatPKR(summary.averageOrderValue), note: 'Not counting cancelled' },
    { label: 'Delivered value', value: formatPKR(summary.deliveredSpending), note: 'Paid on delivery' },
  ];

  return (
    <div className="admin-customer">
      <Link {...linkTo(backTo)} className="back-link">
        <Icon name="back" size={16} /> Back to customers
      </Link>

      <div className="admin-page-head">
        <div className="customer-head">
          <span className="customer-cell__avatar customer-cell__avatar--lg" aria-hidden="true">
            {customer.name.charAt(0).toUpperCase()}
          </span>
          <div>
            <p className="admin-page-head__eyebrow">Customer</p>
            <h1 className="admin-page-head__title">{customer.name}</h1>
            <p className="admin-page-head__lead">Customer since {formatDate(customer.createdAt)}</p>
          </div>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={load} disabled={loading}>
          <Icon name="refresh" size={16} />
          Refresh
        </button>
      </div>

      <section className="stat-grid stat-grid--compact" aria-label="Purchase summary">
        {summaryCards.map((c) => (
          <div key={c.label} className="stat-card stat-card--static">
            <p className="stat-card__label">{c.label}</p>
            <p className="stat-card__value stat-card__value--sm">{c.value}</p>
            <p className="stat-card__note stat-card__note--muted">{c.note}</p>
          </div>
        ))}
      </section>

      <div className="admin-order__grid admin-customer__grid">
        <section className="panel panel--flush">
          <div className="panel__head-row">
            <h2 className="panel__title panel__title--sm">Order history</h2>
            <span className="muted">{orders.length} order{orders.length === 1 ? '' : 's'}</span>
          </div>
          {orders.length === 0 ? (
            <div className="empty-state empty-state--sm">
              <span className="empty-state__icon">
                <Icon name="orders" size={24} />
              </span>
              <h2>No orders yet</h2>
              <p>This customer has not placed an order.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Date</th>
                    <th>Items</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th className="data-table__actions-head">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={o._id} className={o.orderStatus === 'Cancelled' ? 'is-inactive' : ''}>
                      <td data-label="Order">
                        <Link to={`/admin/orders/${o._id}`} className="order-number">
                          {o.orderNumber}
                        </Link>
                      </td>
                      <td data-label="Date" className="nowrap">
                        {formatDateTime(o.createdAt)}
                      </td>
                      <td data-label="Items">{o.itemCount}</td>
                      <td data-label="Total" className="nowrap">
                        {o.orderStatus === 'Cancelled' ? <s className="muted">{formatPKR(o.totalAmount)}</s> : <strong>{formatPKR(o.totalAmount)}</strong>}
                      </td>
                      <td data-label="Status">
                        <OrderStatusBadge status={o.orderStatus} />
                      </td>
                      <td data-label="Action">
                        <div className="row-actions">
                          <Link to={`/admin/orders/${o._id}`} className="btn btn--ghost btn--sm">
                            <Icon name="eye" size={14} />
                            View
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="admin-order__side">
          <section className="panel">
            <h2 className="panel__title panel__title--sm">Profile</h2>
            <dl className="details details--compact">
              <div>
                <dt>Name</dt>
                <dd>{customer.name}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>{customer.email}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{customer.phone || '—'}</dd>
              </div>
              <div>
                <dt>Address</dt>
                <dd>{addressLine || '—'}</dd>
              </div>
              <div>
                <dt>Registered</dt>
                <dd>{formatDateTime(customer.createdAt)}</dd>
              </div>
            </dl>
          </section>

          <section className="panel">
            <h2 className="panel__title panel__title--sm">Purchase summary</h2>
            <dl className="details details--compact">
              <div>
                <dt>First order</dt>
                <dd>{summary.firstOrderAt ? formatDate(summary.firstOrderAt) : '—'}</dd>
              </div>
              <div>
                <dt>Latest order</dt>
                <dd>{summary.lastOrderAt ? formatDate(summary.lastOrderAt) : '—'}</dd>
              </div>
              {ORDER_STATUSES.filter((s) => summary.byStatus[s]).map((s) => (
                <div key={s}>
                  <dt>
                    <OrderStatusBadge status={s} />
                  </dt>
                  <dd>{summary.byStatus[s]}</dd>
                </div>
              ))}
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}

export default AdminCustomerDetails;
