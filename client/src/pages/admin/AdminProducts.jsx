import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import useUrlSearchParams from '../../hooks/useUrlSearchParams.js';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import ProductFilters from '../../components/admin/ProductFilters.jsx';
import ProductTable from '../../components/admin/ProductTable.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { useDeleteProductMutation, useProductStatusMutation } from '../../hooks/useAdminMutations.js';
import { getCategories, getErrorMessage, getProducts } from '../../services/api.js';
import { buildCategoryLabels } from '../../utils/format.js';

const PAGE_SIZE = 10;
const FILTER_KEYS = ['search', 'category', 'status', 'stock', 'sort'];
const EMPTY_LIST = { products: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE } };
const NO_CATEGORIES = [];

function AdminProducts() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useUrlSearchParams();

  // Filters live in the URL so they survive refreshes and the back button
  const filters = {
    search: params.get('search') || '',
    category: params.get('category') || '',
    status: params.get('status') || '',
    stock: params.get('stock') || '',
    sort: params.get('sort') || 'newest',
  };
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [searchInput, setSearchInput] = useState(filters.search);
  const debouncedSearch = useDebounce(searchInput, 400);

  const [notice, setNotice] = useState(location.state?.flash ? { type: 'success', message: location.state.flash } : null);
  const [toDelete, setToDelete] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  // Actions (TanStack Query mutations — they also keep the cached lists correct)
  const statusMutation = useProductStatusMutation();
  const deleteMutation = useDeleteProductMutation();
  const busyId = statusMutation.isPending ? statusMutation.variables?._id : null; // row whose toggle is running
  const deleting = deleteMutation.isPending;

  // Clear the one-time flash message from history so it doesn't reappear on refresh
  useEffect(() => {
    if (location.state?.flash) navigate({ href: location.pathname + location.searchStr, replace: true, state: {}, resetScroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateParams = useCallback(
    (changes) => {
      // Start from the real current URL (not the last rendered one) so quick consecutive
      // changes — e.g. picking a category then a sort order — never overwrite each other.
      const next = new URLSearchParams(window.location.search);
      Object.entries(changes).forEach(([key, value]) => {
        if (value === '' || value === null || value === undefined || (key === 'sort' && value === 'newest') || (key === 'page' && value === 1)) {
          next.delete(key);
        } else next.set(key, String(value));
      });
      setParams(next, { replace: true });
    },
    [setParams]
  );

  // Push the debounced search text into the URL (and go back to page 1)
  useEffect(() => {
    if (debouncedSearch !== filters.search) updateParams({ search: debouncedSearch.trim(), page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  // Product list via TanStack Query — the query key holds every filter + the page,
  // so each combination is cached on its own. The previous list stays visible while the next one loads.
  const query = { ...Object.fromEntries(FILTER_KEYS.map((k) => [k, filters[k]]).filter(([, v]) => v)), page, limit: PAGE_SIZE };
  const productsQuery = useQuery({
    queryKey: ['admin', 'products', query],
    queryFn: () => getProducts(query),
    placeholderData: keepPreviousData,
  });
  const data = productsQuery.data || EMPTY_LIST;
  const loading = productsQuery.isFetching;
  const loadError = productsQuery.isError && !productsQuery.isFetching ? getErrorMessage(productsQuery.error, 'Could not load products.') : '';
  const loadProducts = () => productsQuery.refetch();

  // If the current page became empty (e.g. after deleting), step back a page
  const pageIsEmpty = productsQuery.isSuccess && !productsQuery.isPlaceholderData && data.products.length === 0 && page > 1;
  useEffect(() => {
    if (pageIsEmpty) updateParams({ page: page - 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIsEmpty]);

  // All categories (for the category filter). Shared cache key with the other admin pages that need the full list.
  const categoriesQuery = useQuery({ queryKey: ['admin', 'categories', 'all'], queryFn: () => getCategories() });
  const categories = useMemo(() => (categoriesQuery.data ? buildCategoryLabels(categoriesQuery.data) : NO_CATEGORIES), [categoriesQuery.data]);

  const handleFilterChange = (name, value) => {
    if (name === 'search') setSearchInput(value);
    else updateParams({ [name]: value, page: 1 });
  };

  const handleReset = () => {
    setSearchInput('');
    setParams({}, { replace: true });
  };

  // The row is updated in the cache from the server's answer (see useProductStatusMutation)
  const handleToggleActive = (product) => {
    if (statusMutation.isPending) return; // (the mutation itself also ignores repeat clicks)
    statusMutation.mutate(product, {
      onSuccess: (res) =>
        setNotice({ type: 'success', message: `"${product.name}" ${res.product.isActive ? 'activated' : 'deactivated'}.` }),
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err) }),
    });
  };

  // On success the product list reloads (see useDeleteProductMutation)
  const confirmDelete = () => {
    if (deleteMutation.isPending) return;
    setDeleteError('');
    deleteMutation.mutate(toDelete, {
      onSuccess: (res) => {
        setNotice({ type: 'success', message: res.message });
        setToDelete(null);
      },
      onError: (err) => setDeleteError(getErrorMessage(err, 'Could not delete the product.')),
    });
  };

  const isFiltered = useMemo(
    () => Boolean(filters.search || filters.category || filters.status || filters.stock),
    [filters.search, filters.category, filters.status, filters.stock]
  );

  const { products, pagination } = data;

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Catalogue</p>
          <h1 className="admin-page-head__title">Products</h1>
          <p className="admin-page-head__lead">
            {pagination.total} product{pagination.total === 1 ? '' : 's'}
            {isFiltered ? ' match your filters' : ' in your boutique'}
          </p>
        </div>
        <Link to="/admin/products/new" className="btn btn--primary btn--sm btn--solid">
          <Icon name="plus" size={16} /> Add product
        </Link>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="panel panel--flush">
        <ProductFilters
          values={{ ...filters, search: searchInput }}
          categories={categories}
          onChange={handleFilterChange}
          onReset={handleReset}
        />

        {loadError ? (
          <div className="empty-state">
            <p className="form-alert">{loadError}</p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={loadProducts}>
              Try again
            </button>
          </div>
        ) : loading && products.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading products…</p>
          </div>
        ) : products.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="products" size={28} />
            </span>
            {isFiltered ? (
              <>
                <h2>No products match your filters</h2>
                <p>Try a different search or clear the filters.</p>
                <button type="button" className="btn btn--ghost btn--sm empty-state__action" onClick={handleReset}>
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <h2>No products yet</h2>
                <p>Add your first product to start building the catalogue.</p>
                <Link to="/admin/products/new" className="btn btn--primary btn--sm btn--solid empty-state__action">
                  <Icon name="plus" size={16} /> Add product
                </Link>
              </>
            )}
          </div>
        ) : (
          <div className={loading ? 'is-refreshing' : ''}>
            <ProductTable
              products={products}
              busyId={busyId}
              onToggleActive={handleToggleActive}
              onDelete={(p) => {
                setDeleteError('');
                setToDelete(p);
              }}
            />
            <Pagination
              page={pagination.page}
              pages={pagination.pages}
              total={pagination.total}
              limit={pagination.limit}
              onChange={(p) => updateParams({ page: p })}
            />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete product?"
        message={
          toDelete && (
            <>
              <strong>{toDelete.name}</strong> and its images will be permanently deleted. This cannot be undone.
            </>
          )
        }
        loading={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

export default AdminProducts;
