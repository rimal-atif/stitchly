import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDeleteReviewMutation, useReviewStatusMutation } from '../../hooks/useAdminMutations.js';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import Pagination from '../../components/admin/Pagination.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import { Stars } from '../../components/store/Stars.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { getAdminReviews, getErrorMessage, getReviewedProducts } from '../../services/api.js';
import { formatDate } from '../../utils/format.js';

const PAGE_SIZE = 10;
const EMPTY_LIST = { reviews: [], pagination: { page: 1, pages: 1, total: 0, limit: PAGE_SIZE }, counts: { approved: 0, hidden: 0 } };
const NO_PRODUCTS = [];

// /admin/reviews — moderate customer reviews
function AdminReviews() {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 400);
  const [product, setProduct] = useState('');
  const [rating, setRating] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const [notice, setNotice] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  // Moderation actions (TanStack Query mutations)
  const statusMutation = useReviewStatusMutation();
  const deleteMutation = useDeleteReviewMutation();
  const busyId = statusMutation.isPending ? statusMutation.variables?._id : null; // row whose Hide/Approve is running
  const deleting = deleteMutation.isPending;

  // Review list via TanStack Query — every filter and the page are part of the query key
  const params = { page, limit: PAGE_SIZE };
  if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
  if (product) params.product = product;
  if (rating) params.rating = rating;
  if (status) params.status = status;
  const reviewsQuery = useQuery({
    queryKey: ['admin', 'reviews', params],
    queryFn: () => getAdminReviews(params),
    placeholderData: keepPreviousData,
  });
  const data = reviewsQuery.data || EMPTY_LIST;
  const loading = reviewsQuery.isFetching;
  const error = reviewsQuery.isError && !reviewsQuery.isFetching ? getErrorMessage(reviewsQuery.error, 'Could not load reviews.') : '';
  const load = () => reviewsQuery.refetch();

  // If the current page became empty (e.g. after deleting), step back a page
  // (adjusted while rendering; the next page's request starts straight away)
  const pageIsEmpty = reviewsQuery.isSuccess && !reviewsQuery.isPlaceholderData && data.reviews.length === 0 && page > 1;
  if (pageIsEmpty) setPage(page - 1);

  // Product filter options (only products that have reviews); a failure just leaves the list empty
  const productsQuery = useQuery({ queryKey: ['admin', 'reviewed-products'], queryFn: getReviewedProducts });
  const products = productsQuery.data || NO_PRODUCTS;

  // Any filter change goes back to page 1
  const changeFilter = (setter) => (e) => {
    setter(e.target.value);
    setPage(1);
  };

  // On success the review list reloads (see useReviewStatusMutation)
  const toggleStatus = (review) => {
    if (statusMutation.isPending) return; // (the mutation itself also ignores repeat clicks)
    statusMutation.mutate(review, {
      onSuccess: (res) => setNotice({ type: 'success', message: res.message }),
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err) }),
    });
  };

  // On success the list and the product filter options reload (see useDeleteReviewMutation)
  const confirmDelete = () => {
    if (deleteMutation.isPending) return;
    setDeleteError('');
    deleteMutation.mutate(toDelete, {
      onSuccess: (res) => {
        setNotice({ type: 'success', message: res.message });
        setToDelete(null);
      },
      onError: (err) => setDeleteError(getErrorMessage(err, 'Could not delete the review.')),
    });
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
