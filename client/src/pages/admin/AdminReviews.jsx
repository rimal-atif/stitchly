import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import { Stars } from '../../components/store/Stars.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { deleteAdminReview, getAdminReviews, getErrorMessage, getReviewedProducts, setReviewStatus } from '../../services/api.js';
import { formatDate } from '../../utils/format.js';

const PAGE_SIZE = 10;

// /admin/reviews — moderate customer reviews
function AdminReviews() {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 400);
  const [product, setProduct] = useState('');
  const [rating, setRating] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState({ reviews: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE }, counts: { approved: 0, hidden: 0 } });
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = { page, limit: PAGE_SIZE };
      if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
      if (product) params.product = product;
      if (rating) params.rating = rating;
      if (status) params.status = status;
      const result = await getAdminReviews(params);
      if (result.reviews.length === 0 && page > 1) {
        setPage(page - 1);
        return;
      }
      setData(result);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load reviews.'));
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, product, rating, status, page]);

  useEffect(() => {
    load();
  }, [load]);

  // Product filter options (only products that have reviews)
  const loadProducts = useCallback(() => {
    getReviewedProducts()
      .then(setProducts)
      .catch(() => setProducts([]));
  }, []);
  useEffect(loadProducts, [loadProducts]);

  // Any filter change goes back to page 1
  const changeFilter = (setter) => (e) => {
    setter(e.target.value);
    setPage(1);
  };

  const toggleStatus = async (review) => {
    setBusyId(review._id);
    try {
      const res = await setReviewStatus(review._id, !review.isApproved);
      setNotice({ type: 'success', message: res.message });
      load();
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
      const res = await deleteAdminReview(toDelete._id);
      setNotice({ type: 'success', message: res.message });
      setToDelete(null);
      load();
      loadProducts();
    } catch (err) {
      setDeleteError(getErrorMessage(err, 'Could not delete the review.'));
    } finally {
      setDeleting(false);
    }
  };

  const isFiltered = Boolean(search || product || rating || status);
  const resetFilters = () => {
    setSearch('');
    setProduct('');
    setRating('');
    setStatus('');
    setPage(1);
  };
  const { reviews, pagination, counts } = data;

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Customers</p>
          <h1 className="admin-page-head__title">Reviews</h1>
          <p className="admin-page-head__lead">
            {counts.approved} visible · {counts.hidden} hidden
          </p>
        </div>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="panel panel--flush">
        <div className="filters">
          <div className="filters__search">
            <Icon name="search" size={18} />
            <input
              type="search"
              value={search}
              onChange={changeFilter(setSearch)}
              placeholder="Search comment, customer or product…"
              aria-label="Search reviews"
            />
          </div>
          <select value={product} onChange={changeFilter(setProduct)} aria-label="Filter by product">
            <option value="">All products</option>
            {products.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name} ({p.count})
              </option>
            ))}
          </select>
          <select value={rating} onChange={changeFilter(setRating)} aria-label="Filter by rating">
            <option value="">Any rating</option>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={n}>
                {n} star{n > 1 ? 's' : ''}
              </option>
            ))}
          </select>
          <select value={status} onChange={changeFilter(setStatus)} aria-label="Filter by status">
            <option value="">Any status</option>
            <option value="approved">Visible</option>
            <option value="hidden">Hidden</option>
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
        ) : loading && reviews.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading reviews…</p>
          </div>
        ) : reviews.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="reviews" size={28} />
            </span>
            <h2>{isFiltered ? 'No reviews match these filters' : 'No reviews yet'}</h2>
            <p>{isFiltered ? 'Try different filters.' : 'Customer reviews will appear here as soon as they are written.'}</p>
          </div>
        ) : (
          <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Product</th>
                  <th>Rating</th>
                  <th>Comment</th>
                  <th>Date</th>
                  <th>Status</th>
                  <th className="data-table__actions-head">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reviews.map((r) => (
                  <tr key={r._id} className={r.isApproved ? '' : 'is-inactive'}>
                    <td data-label="Customer">
                      <div className="review-customer">
                        <strong>{r.customer?.name || 'Deleted customer'}</strong>
                        {r.customer?.email && <small>{r.customer.email}</small>}
                      </div>
                    </td>
                    <td data-label="Product">
                      {r.product ? (
                        <div className="product-cell product-cell--compact">
                          <ProductThumb product={r.product} size="sm" />
                          <Link to={`/admin/products/${r.product._id}`} className="product-cell__name">
                            {r.product.name}
                          </Link>
                        </div>
                      ) : (
                        <span className="muted">Deleted product</span>
                      )}
                    </td>
                    <td data-label="Rating" className="nowrap">
                      <Stars value={r.rating} size={13} />
                    </td>
                    <td data-label="Comment" className="review-comment-cell">
                      {r.comment}
                    </td>
                    <td data-label="Date" className="nowrap">
                      {formatDate(r.createdAt)}
                    </td>
                    <td data-label="Status">
                      <span className={`status-badge ${r.isApproved ? 'status-badge--on' : 'status-badge--off'}`}>
                        {r.isApproved ? 'Visible' : 'Hidden'}
                      </span>
                    </td>
                    <td data-label="Actions">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => toggleStatus(r)}
                          disabled={busyId === r._id}
                        >
                          <Icon name={r.isApproved ? 'eye' : 'check'} size={14} />
                          {r.isApproved ? 'Hide' : 'Approve'}
                        </button>
                        <button
                          type="button"
                          className="icon-action icon-action--danger"
                          title="Delete review"
                          aria-label={`Delete review by ${r.customer?.name || 'customer'}`}
                          onClick={() => {
                            setDeleteError('');
                            setToDelete(r);
                          }}
                        >
                          <Icon name="trash" size={17} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination page={pagination.page} pages={pagination.pages} total={pagination.total} limit={pagination.limit} onChange={setPage} />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete review?"
        message={
          toDelete && (
            <>
              The {toDelete.rating}-star review by <strong>{toDelete.customer?.name || 'this customer'}</strong> will be permanently
              deleted and the product rating recalculated. To keep it but remove it from the store, use <em>Hide</em> instead.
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

export default AdminReviews;
