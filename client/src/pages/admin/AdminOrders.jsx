import { useCallback, useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import useUrlSearchParams from '../../hooks/useUrlSearchParams.js';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import { OrderStatusBadge } from '../../components/store/OrderDetails.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { getAdminOrders, getAdminOrderStats, getErrorMessage } from '../../services/api.js';
import { ORDER_STATUSES } from '../../config/orderStatus.js';
import { formatDateTime, formatPKR } from '../../utils/format.js';

const PAGE_SIZE = 10;
const EMPTY_LIST = { orders: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE } };

// Summary cards — clicking one filters the table by that status
const STAT_CARDS = [
  { key: '', label: 'All orders', note: 'Every order placed' },
  { key: 'Pending', label: 'Pending', note: 'Waiting for confirmation' },
  { key: 'Confirmed', label: 'Confirmed', note: 'Ready to prepare' },
  { key: 'Preparing', label: 'Preparing', note: 'Being packed' },
  { key: 'Shipped', label: 'Shipped', note: 'With the courier' },
  { key: 'Delivered', label: 'Delivered', note: 'Completed' },
  { key: 'Cancelled', label: 'Cancelled', note: 'Stock returned' },
];

// /admin/orders — every order in the boutique
function AdminOrders() {
  // Filters live in the URL so "Back to orders" from the details page keeps them
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status') || '';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const sort = params.get('sort') || 'newest';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [search, setSearch] = useState(params.get('search') || '');
  const debouncedSearch = useDebounce(search, 400);

  // Update one or more URL filters (any filter change returns to page 1)
  const setFilters = useCallback(
    (changes, keepPage = false) => {
      setParams(
        () => {
          const next = new URLSearchParams(window.location.search); // always the current URL
          Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
          if (!keepPage) next.delete('page');
          if (next.get('sort') === 'newest') next.delete('sort');
          return next;
        },
        { replace: true }
      );
    },
    [setParams]
  );

  // Debounced search → URL
  useEffect(() => {
    if ((params.get('search') || '') !== debouncedSearch.trim()) setFilters({ search: debouncedSearch.trim() });
  }, [debouncedSearch, params, setFilters]);

  // Orders list via TanStack Query — the URL filters and page make up the query key
  const query = { page, limit: PAGE_SIZE, sort };
  const term = params.get('search');
  if (term) query.search = term;
  if (status) query.status = status;
  if (from) query.from = from;
  if (to) query.to = to;
  const ordersQuery = useQuery({
    queryKey: ['admin', 'orders', query],
    queryFn: () => getAdminOrders(query),
    placeholderData: keepPreviousData,
  });
  const data = ordersQuery.data || EMPTY_LIST;
  const loading = ordersQuery.isFetching;
  const error = ordersQuery.isError && !ordersQuery.isFetching ? getErrorMessage(ordersQuery.error, 'Could not load orders.') : '';
  const load = () => ordersQuery.refetch();

  // Summary numbers (sales + count per status)
  const statsQuery = useQuery({ queryKey: ['admin', 'order-stats'], queryFn: getAdminOrderStats });
  const stats = statsQuery.data || null;
  const statsError =
    statsQuery.isError && !statsQuery.isFetching ? getErrorMessage(statsQuery.error, 'Could not load order statistics.') : '';

  const refresh = () => {
    ordersQuery.refetch();
    statsQuery.refetch();
  };

  const isFiltered = Boolean(params.get('search') || status || from || to);
  const resetFilters = () => {
    setSearch('');
    setParams({}, { replace: true });
  };
  const { orders, pagination } = data;
  const countFor = (key) => (key ? stats?.byStatus?.[key] : stats?.total);

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Sales</p>
          <h1 className="admin-page-head__title">Orders</h1>
          <p className="admin-page-head__lead">Confirm, prepare, ship and deliver customer orders.</p>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={refresh} disabled={loading}>
          <Icon name="refresh" size={16} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {statsError && (
        <div className="form-alert" role="alert">
          {statsError}
        </div>
      )}

      {/* ---- Summary ---- */}
      <section className="order-stats" aria-label="Order statistics" aria-busy={!stats}>
        <div className="order-stats__sales">
          <p className="stat-card__label">Total sales</p>
          <p className="order-stats__sales-value">{stats ? formatPKR(stats.deliveredSales) : <span className="skeleton" />}</p>
          <p className="stat-card__note">From delivered orders only</p>
        </div>
        <div className="order-stats__grid">
          {STAT_CARDS.map((card) => (
            <button
              key={card.label}
              type="button"
              className={`order-stat order-stat--${(card.key || 'all').toLowerCase()} ${status === card.key ? 'is-active' : ''}`}
              onClick={() => setFilters({ status: card.key })}
              aria-pressed={status === card.key}
            >
              <span className="order-stat__label">{card.label}</span>
              <span className="order-stat__value">{stats ? (countFor(card.key) ?? 0).toLocaleString() : <span className="skeleton skeleton--sm" />}</span>
              <span className="order-stat__note">{card.note}</span>
            </button>
          ))}
        </div>
      </section>

      {/* ---- Filters + table ---- */}
      <div className="panel panel--flush">
        <div className="filters">
          <div className="filters__search">
            <Icon name="search" size={18} />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order number, customer name or email…"
              aria-label="Search orders"
            />
          </div>
          <select value={status} onChange={(e) => setFilters({ status: e.target.value })} aria-label="Filter by status">
            <option value="">All statuses</option>
            {ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <label className="filters__date">
            <span>From</span>
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFilters({ from: e.target.value })} aria-label="From date" />
          </label>
          <label className="filters__date">
            <span>To</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setFilters({ to: e.target.value })} aria-label="To date" />
          </label>
          <select value={sort} onChange={(e) => setFilters({ sort: e.target.value })} aria-label="Sort orders">
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
          {isFiltered && (
            <button type="button" className="filters__reset" onClick={resetFilters}>
              Clear
            </button>
          )}
        </div>

        {error ? (
          <div className="empty-state">
            <p className="form-alert">{error}</p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={load}>
              Try again
            </button>
          </div>
        ) : loading && orders.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading orders…</p>
          </div>
        ) : orders.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="orders" size={28} />
            </span>
            <h2>{isFiltered ? 'No orders match these filters' : 'No orders yet'}</h2>
            <p>{isFiltered ? 'Try a different search, status or date range.' : 'Orders will appear here as soon as customers check out.'}</p>
            {isFiltered && (
              <button type="button" className="btn btn--ghost btn--sm empty-state__action" onClick={resetFilters}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
            <table className="data-table orders-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Date</th>
                  <th>Items</th>
                  <th>Total</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th className="data-table__actions-head">Action</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o._id}>
                    <td data-label="Order">
                      <Link to={`/admin/orders/${o._id}`} state={{ back: params.toString() }} className="order-number">
                        {o.orderNumber}
                      </Link>
                    </td>
                    <td data-label="Customer">
                      <div className="review-customer">
                        <strong>{o.customer.name}</strong>
                        {o.customer.email && <small>{o.customer.email}</small>}
                      </div>
                    </td>
                    <td data-label="Date" className="nowrap">
                      {formatDateTime(o.createdAt)}
                    </td>
                    <td data-label="Items">{o.itemCount}</td>
                    <td data-label="Total" className="nowrap">
                      <strong>{formatPKR(o.totalAmount)}</strong>
                    </td>
                    <td data-label="Payment">
                      <div className="review-customer">
                        <span>{o.paymentMethod}</span>
                        <small>{o.paymentStatus}</small>
                      </div>
                    </td>
                    <td data-label="Status">
                      <OrderStatusBadge status={o.orderStatus} />
                    </td>
                    <td data-label="Action">
                      <div className="row-actions">
                        <Link to={`/admin/orders/${o._id}`} state={{ back: params.toString() }} className="btn btn--ghost btn--sm">
                          <Icon name="eye" size={14} />
                          View
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination
              page={pagination.page}
              pages={pagination.pages}
              total={pagination.total}
              limit={pagination.limit}
              onChange={(n) => setFilters({ page: n > 1 ? String(n) : '' }, true)}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default AdminOrders;
