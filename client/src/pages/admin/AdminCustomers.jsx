import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import useUrlFilters from '../../hooks/useUrlFilters.js';
import { getAdminCustomers, getAdminCustomerStats, getErrorMessage } from '../../services/api.js';
import { formatDate, formatPKR } from '../../utils/format.js';

const PAGE_SIZE = 10;
const DEFAULTS = { sort: 'newest' };
const EMPTY_LIST = { customers: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE } };

const SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'spending', label: 'Highest spending' },
  { value: 'orders', label: 'Most orders' },
];

// /admin/customers — every customer account with their order totals
function AdminCustomers() {
  const { params, get, page, setFilters, clear } = useUrlFilters(DEFAULTS);
  const orders = get('orders');
  const sort = get('sort');

  const [search, setSearch] = useState(params.get('search') || '');
  const debouncedSearch = useDebounce(search, 400);

  useEffect(() => {
    if ((params.get('search') || '') !== debouncedSearch.trim()) setFilters({ search: debouncedSearch.trim() });
  }, [debouncedSearch, params, setFilters]);

  // Customer list via TanStack Query — URL filters and page make up the query key
  const query = { page, limit: PAGE_SIZE, sort };
  const term = params.get('search');
  if (term) query.search = term;
  if (orders) query.orders = orders;
  const customersQuery = useQuery({
    queryKey: ['admin', 'customers', query],
    queryFn: () => getAdminCustomers(query),
    placeholderData: keepPreviousData,
  });
  const data = customersQuery.data || EMPTY_LIST;
  const loading = customersQuery.isFetching;
  const error = customersQuery.isError && !customersQuery.isFetching ? getErrorMessage(customersQuery.error, 'Could not load customers.') : '';
  const load = () => customersQuery.refetch();

  // Summary cards (a failure just leaves the placeholders, as before)
  const statsQuery = useQuery({ queryKey: ['admin', 'customer-stats'], queryFn: getAdminCustomerStats });
  const stats = statsQuery.data || null;
  const loadStats = () => statsQuery.refetch();

  const isFiltered = Boolean(params.get('search') || orders);
  const resetFilters = () => {
    setSearch('');
    clear();
  };
  const { customers, pagination } = data;

  const cards = [
    { key: '', label: 'Total customers', value: stats?.total, note: 'Registered accounts', icon: 'customers', filter: true },
    { key: 'new', label: 'New customers', value: stats?.newLast30Days, note: 'Joined in the last 30 days', icon: 'plus' },
    { key: 'with', label: 'With orders', value: stats?.withOrders, note: 'Placed at least one order', icon: 'orders', filter: true },
    { key: 'without', label: 'Without orders', value: stats?.withoutOrders, note: 'Not ordered yet', icon: 'eye', filter: true },
  ];

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Manage</p>
          <h1 className="admin-page-head__title">Customers</h1>
          <p className="admin-page-head__lead">Customer accounts, their orders and how much they have spent.</p>
        </div>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            load();
            loadStats();
          }}
          disabled={loading}
        >
          <Icon name="refresh" size={16} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <section className="stat-grid stat-grid--compact" aria-label="Customer summary">
        {cards.map((card) => {
          const content = (
            <>
              <div className="stat-card__top">
                <p className="stat-card__label">{card.label}</p>
                <span className="stat-card__icon">
                  <Icon name={card.icon} />
                </span>
              </div>
              <p className="stat-card__value">{stats ? (card.value ?? 0).toLocaleString() : <span className="skeleton" />}</p>
              <p className="stat-card__note stat-card__note--muted">{card.note}</p>
            </>
          );
          if (!card.filter) {
            return (
              <div key={card.label} className="stat-card stat-card--static">
                {content}
              </div>
            );
          }
          const active = orders === card.key;
          return (
            <button
              key={card.label}
              type="button"
              className={`stat-card stat-card--button ${active ? 'is-active' : ''}`}
              onClick={() => setFilters({ orders: card.key })}
              aria-pressed={active}
            >
              {content}
            </button>
          );
        })}
      </section>

      <div className="panel panel--flush">
        <div className="filters">
          <div className="filters__search">
            <Icon name="search" size={18} />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email or phone…" aria-label="Search customers" />
          </div>
          <select value={orders} onChange={(e) => setFilters({ orders: e.target.value })} aria-label="Filter by orders">
            <option value="">All customers</option>
            <option value="with">With orders</option>
            <option value="without">Without orders</option>
          </select>
          <select value={sort} onChange={(e) => setFilters({ sort: e.target.value })} aria-label="Sort customers">
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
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
        ) : loading && customers.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading customers…</p>
          </div>
        ) : customers.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="customers" size={28} />
            </span>
            <h2>{isFiltered ? 'No customers match these filters' : 'No customers yet'}</h2>
            <p>{isFiltered ? 'Try a different search or filter.' : 'Customers appear here as soon as they create an account.'}</p>
            {isFiltered && (
              <button type="button" className="btn btn--ghost btn--sm empty-state__action" onClick={resetFilters}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
            <table className="data-table customers-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Phone</th>
                  <th>Registered</th>
                  <th>Orders</th>
                  <th>Total spent</th>
                  <th className="data-table__actions-head">Action</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c._id}>
                    <td data-label="Customer">
                      <div className="customer-cell">
                        <span className="customer-cell__avatar" aria-hidden="true">
                          {c.name.charAt(0).toUpperCase()}
                        </span>
                        <div className="review-customer">
                          <Link to={`/admin/customers/${c._id}`} state={{ back: params.toString() }} className="product-cell__name">
                            {c.name}
                          </Link>
                          <small>{c.email}</small>
                        </div>
                      </div>
                    </td>
                    <td data-label="Phone" className="nowrap">
                      {c.phone || <span className="muted">—</span>}
                    </td>
                    <td data-label="Registered" className="nowrap">
                      {formatDate(c.createdAt)}
                    </td>
                    <td data-label="Orders">
                      {c.totalOrders}
                      {c.cancelledOrders > 0 && <small className="muted"> ({c.cancelledOrders} cancelled)</small>}
                    </td>
                    <td data-label="Total spent" className="nowrap">
                      <strong>{formatPKR(c.totalSpending)}</strong>
                    </td>
                    <td data-label="Action">
                      <div className="row-actions">
                        <Link to={`/admin/customers/${c._id}`} state={{ back: params.toString() }} className="btn btn--ghost btn--sm">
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
      <p className="table-footnote">Total spent includes every order that is not cancelled.</p>
    </div>
  );
}

export default AdminCustomers;
