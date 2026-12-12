import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useInventoryStockMutation } from '../../hooks/useAdminMutations.js';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import { StockBadge } from '../../components/admin/StatusBadge.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import useUrlFilters from '../../hooks/useUrlFilters.js';
import { getCategories, getErrorMessage, getInventory } from '../../services/api.js';
import { LOW_STOCK_THRESHOLD } from '../../config/productOptions.js';
import { buildCategoryLabels, formatPKR } from '../../utils/format.js';

const PAGE_SIZE = 10;
const DEFAULTS = { sort: 'stock_asc' };
const MAX_STOCK = 100000;
const EMPTY_LIST = { products: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE }, summary: null };
const NO_CATEGORIES = [];

const SORTS = [
  { value: 'stock_asc', label: 'Stock: lowest first' },
  { value: 'stock_desc', label: 'Stock: highest first' },
  { value: 'name_asc', label: 'Name: A–Z' },
  { value: 'name_desc', label: 'Name: Z–A' },
];

// Same rule as the server: whole numbers from 0 to 100,000
const checkStock = (value) => {
  if (String(value).trim() === '') return 'Enter a stock quantity';
  if (!/^\d+$/.test(String(value).trim())) return 'Use a whole number of 0 or more';
  if (Number(value) > MAX_STOCK) return 'Stock cannot exceed 100,000';
  return '';
};

/** One table row's stock editor */
function StockEditor({ product, onSaved, onError }) {
  const [value, setValue] = useState(String(product.stock));
  const [error, setError] = useState('');
  // Each row has its own mutation, so saving one row only disables that row's Save button.
  // On success the cached inventory lists are updated from the server's answer (see useInventoryStockMutation).
  const stockMutation = useInventoryStockMutation();
  const saving = stockMutation.isPending;

  // When the list reloads with a new number, show it (adjusted while rendering, React's pattern for
  // "state that follows a prop")
  const [shownStock, setShownStock] = useState(product.stock);
  if (product.stock !== shownStock) {
    setShownStock(product.stock);
    setValue(String(product.stock));
    setError('');
  }

  const changed = value.trim() !== String(product.stock);

  const save = (e) => {
    e.preventDefault();
    if (!changed || saving) return;
    const problem = checkStock(value);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    // expectedStock = the number shown in the row; the server refuses if it changed meanwhile
    stockMutation.mutate(
      { id: product._id, stock: Number(value), expectedStock: product.stock },
      {
        onSuccess: (res) => onSaved(res),
        onError: (err) => {
          // The typed number stays in the box (unless the list reloads with a newer stock)
          setError(err.response?.data?.errors?.stock || '');
          onError(getErrorMessage(err, 'Could not update the stock.'));
        },
      }
    );
  };

  return (
    <form className="stock-editor" onSubmit={save} noValidate>
      <input
        type="number"
        min="0"
        max={MAX_STOCK}
        step="1"
        inputMode="numeric"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          if (error) setError('');
        }}
        aria-label={`Stock for ${product.name}`}
        aria-invalid={Boolean(error)}
        className={error ? 'is-invalid' : ''}
      />
      <button type="submit" className="btn btn--primary btn--sm btn--solid" disabled={!changed || saving}>
        {saving ? 'Saving…' : 'Save'}
      </button>
      {changed && !saving && (
        <button type="button" className="stock-editor__undo" onClick={() => setValue(String(product.stock))} aria-label="Undo change">
          Undo
        </button>
      )}
      {error && <p className="field__error stock-editor__error">{error}</p>}
    </form>
  );
}

// /admin/inventory — stock levels for every product
function AdminInventory() {
  const { params, get, page, setFilters, clear } = useUrlFilters(DEFAULTS);
  const category = get('category');
  const stock = get('stock');
  const sort = get('sort');

  const [search, setSearch] = useState(params.get('search') || '');
  const debouncedSearch = useDebounce(search, 400);

  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if ((params.get('search') || '') !== debouncedSearch.trim()) setFilters({ search: debouncedSearch.trim() });
  }, [debouncedSearch, params, setFilters]);

  // Inventory list + summary via TanStack Query — URL filters and page make up the query key
  const query = { page, limit: PAGE_SIZE, sort };
  const term = params.get('search');
  if (term) query.search = term;
  if (category) query.category = category;
  if (stock) query.stock = stock;
  const inventoryQuery = useQuery({
    queryKey: ['admin', 'inventory', query],
    queryFn: () => getInventory(query),
    placeholderData: keepPreviousData,
  });
  const data = inventoryQuery.data || EMPTY_LIST;
  const loading = inventoryQuery.isFetching;
  const error = inventoryQuery.isError && !inventoryQuery.isFetching ? getErrorMessage(inventoryQuery.error, 'Could not load the inventory.') : '';
  const load = () => inventoryQuery.refetch();

  // If the current page became empty, step back a page
  const pageIsEmpty = inventoryQuery.isSuccess && !inventoryQuery.isPlaceholderData && data.products.length === 0 && page > 1;
  useEffect(() => {
    if (pageIsEmpty) setFilters({ page: String(page - 1) }, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIsEmpty]);

  // All categories for the filter (shared cache key with the other admin pages)
  const categoriesQuery = useQuery({ queryKey: ['admin', 'categories', 'all'], queryFn: () => getCategories() });
  const categories = useMemo(() => (categoriesQuery.data ? buildCategoryLabels(categoriesQuery.data) : NO_CATEGORIES), [categoriesQuery.data]);

  // A saved row is updated in place by the mutation (it may now belong to a different stock filter —
  // that's fine until the next refresh). If the stock was changed meanwhile, the mutation reloads the list.
  const handleSaved = (res) => setNotice({ type: 'success', message: res.message });
  const handleError = (message) => setNotice({ type: 'error', message });

  const isFiltered = Boolean(params.get('search') || category || stock);
  const resetFilters = () => {
    setSearch('');
    clear();
  };
  const { products, pagination, summary } = data;

  const cards = [
    { key: '', label: 'Total products', value: summary?.totalProducts, note: 'Active and inactive', icon: 'products' },
    { key: 'total', label: 'Total stock', value: summary?.totalStock, note: 'Units across all products', icon: 'inventory' },
    { key: 'low', label: 'Low stock', value: summary?.lowStock, note: `1–${summary?.lowStockThreshold ?? LOW_STOCK_THRESHOLD} units left`, icon: 'alert' },
    { key: 'out', label: 'Out of stock', value: summary?.outOfStock, note: 'Cannot be ordered', icon: 'close' },
  ];

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Manage</p>
          <h1 className="admin-page-head__title">Inventory</h1>
          <p className="admin-page-head__lead">Check stock levels and update quantities. Low stock means {LOW_STOCK_THRESHOLD} units or fewer.</p>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={load} disabled={loading}>
          <Icon name="refresh" size={16} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <section className="stat-grid stat-grid--compact" aria-label="Inventory summary">
        {cards.map((card) => {
          const clickable = card.key !== 'total';
          const active = clickable && stock === card.key && (card.key !== '' || !stock);
          const content = (
            <>
              <div className="stat-card__top">
                <p className="stat-card__label">{card.label}</p>
                <span className={`stat-card__icon stat-card__icon--${card.key || 'all'}`}>
                  <Icon name={card.icon} />
                </span>
              </div>
              <p className="stat-card__value">{summary ? (card.value ?? 0).toLocaleString() : <span className="skeleton" />}</p>
              <p className="stat-card__note stat-card__note--muted">{card.note}</p>
            </>
          );
          return clickable ? (
            <button
              key={card.label}
              type="button"
              className={`stat-card stat-card--button ${active ? 'is-active' : ''}`}
              onClick={() => setFilters({ stock: card.key })}
              aria-pressed={active}
            >
              {content}
            </button>
          ) : (
            <div key={card.label} className="stat-card stat-card--static">
              {content}
            </div>
          );
        })}
      </section>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="panel panel--flush">
        <div className="filters">
          <div className="filters__search">
            <Icon name="search" size={18} />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search products by name…" aria-label="Search products" />
          </div>
          <select value={category} onChange={(e) => setFilters({ category: e.target.value })} aria-label="Filter by category">
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c._id} value={c._id}>
                {c.label}
              </option>
            ))}
          </select>
          <select value={stock} onChange={(e) => setFilters({ stock: e.target.value })} aria-label="Filter by stock level">
            <option value="">All stock levels</option>
            <option value="in">In stock (more than {LOW_STOCK_THRESHOLD})</option>
            <option value="low">Low stock (1–{LOW_STOCK_THRESHOLD})</option>
            <option value="out">Out of stock</option>
          </select>
          <select value={sort} onChange={(e) => setFilters({ sort: e.target.value })} aria-label="Sort products">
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
        ) : loading && products.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading inventory…</p>
          </div>
        ) : products.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="inventory" size={28} />
            </span>
            <h2>{isFiltered ? 'No products match these filters' : 'No products yet'}</h2>
            <p>{isFiltered ? 'Try a different search, category or stock level.' : 'Add products to start tracking stock.'}</p>
            {isFiltered && (
              <button type="button" className="btn btn--ghost btn--sm empty-state__action" onClick={resetFilters}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
            <table className="data-table inventory-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Category</th>
                  <th>Price</th>
                  <th>Status</th>
                  <th>Update stock</th>
                  <th className="data-table__actions-head">Actions</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p._id} className={p.isActive ? '' : 'is-inactive'}>
                    <td data-label="Product">
                      <div className="product-cell">
                        <ProductThumb product={p} size="sm" />
                        <div>
                          <Link to={`/admin/products/${p._id}`} className="product-cell__name">
                            {p.name}
                          </Link>
                          <div className="product-cell__meta">
                            {!p.isActive && <span className="flag">Inactive</span>}
                            {p.isDemo && <span className="flag">Demo</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td data-label="Category">{p.category?.name || <span className="muted">—</span>}</td>
                    <td data-label="Price" className="nowrap">
                      {formatPKR(p.price)}
                    </td>
                    <td data-label="Status" className="nowrap">
                      <StockBadge stock={p.stock} />
                    </td>
                    <td data-label="Stock">
                      <StockEditor product={p} onSaved={handleSaved} onError={handleError} />
                    </td>
                    <td data-label="Actions">
                      <div className="row-actions">
                        <Link to={`/admin/products/${p._id}`} className="icon-action" title="View product" aria-label={`View ${p.name}`}>
                          <Icon name="eye" size={17} />
                        </Link>
                        <Link to={`/admin/products/${p._id}/edit`} className="icon-action" title="Edit product" aria-label={`Edit ${p.name}`}>
                          <Icon name="edit" size={17} />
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

export default AdminInventory;
