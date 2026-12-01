import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import ProductFilters from '../../components/admin/ProductFilters.jsx';
import ProductTable from '../../components/admin/ProductTable.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { deleteProduct, getCategories, getErrorMessage, getProducts, setProductStatus } from '../../services/api.js';
import { buildCategoryLabels } from '../../utils/format.js';

const PAGE_SIZE = 10;
const FILTER_KEYS = ['search', 'category', 'status', 'stock', 'sort'];

function AdminProducts() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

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

  const [data, setData] = useState({ products: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE } });
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(location.state?.flash ? { type: 'success', message: location.state.flash } : null);
  const [busyId, setBusyId] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Clear the one-time flash message from history so it doesn't reappear on refresh
  useEffect(() => {
    if (location.state?.flash) navigate(location.pathname + location.search, { replace: true, state: null });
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

  const queryKey = params.toString();

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const query = Object.fromEntries(FILTER_KEYS.map((k) => [k, filters[k]]).filter(([, v]) => v));
      const result = await getProducts({ ...query, page, limit: PAGE_SIZE });
      // If the current page became empty (e.g. after deleting), step back a page
      if (result.products.length === 0 && page > 1) {
        updateParams({ page: page - 1 });
        return;
      }
      setData(result);
    } catch (err) {
      setLoadError(getErrorMessage(err, 'Could not load products.'));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  useEffect(() => {
    getCategories()
      .then((list) => setCategories(buildCategoryLabels(list)))
      .catch(() => setCategories([]));
  }, []);

  const handleFilterChange = (name, value) => {
    if (name === 'search') setSearchInput(value);
    else updateParams({ [name]: value, page: 1 });
  };

  const handleReset = () => {
    setSearchInput('');
    setParams({}, { replace: true });
  };

  const handleToggleActive = async (product) => {
    setBusyId(product._id);
    try {
      const res = await setProductStatus(product._id, !product.isActive);
      setData((d) => ({ ...d, products: d.products.map((p) => (p._id === product._id ? res.product : p)) }));
      setNotice({ type: 'success', message: `"${product.name}" ${res.product.isActive ? 'activated' : 'deactivated'}.` });
    } catch (err) {
      setNotice({ type: 'error', message: getErrorMessage(err) });
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError('');
    try {
      const res = await deleteProduct(toDelete._id);
      setNotice({ type: 'success', message: res.message });
      setToDelete(null);
      loadProducts();
    } catch (err) {
      setDeleteError(getErrorMessage(err, 'Could not delete the product.'));
    } finally {
      setDeleting(false);
    }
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
