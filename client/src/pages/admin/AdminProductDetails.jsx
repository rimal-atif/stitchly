import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import { ActiveBadge, StockBadge } from '../../components/admin/StatusBadge.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import { getErrorMessage, getProduct, imageUrl } from '../../services/api.js';
import { useDeleteProductMutation, useProductStatusMutation, useProductStockMutation } from '../../hooks/useAdminMutations.js';
import { formatDate, formatPKR } from '../../utils/format.js';

function AdminProductDetails() {
  const { id } = useParams({ strict: false });
  const navigate = useNavigate();
  const location = useLocation();

  const queryClient = useQueryClient();
  const productKey = ['admin', 'product', id];
  const productQuery = useQuery({ queryKey: productKey, queryFn: () => getProduct(id) });
  const product = productQuery.data || null;
  const loading = productQuery.isPending;
  const error = productQuery.isError ? getErrorMessage(productQuery.error, 'Could not load the product.') : '';

  const [activeImage, setActiveImage] = useState(0);
  const [notice, setNotice] = useState(location.state?.flash ? { type: 'success', message: location.state.flash } : null);
  const [stockInput, setStockInput] = useState('');
  const [stockError, setStockError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Actions (TanStack Query mutations — the cached product is updated from the server's answer)
  const statusMutation = useProductStatusMutation();
  const stockMutation = useProductStockMutation();
  const deleteMutation = useDeleteProductMutation();
  // While any action runs, all action buttons are disabled (no double submissions)
  const busy = statusMutation.isPending || stockMutation.isPending || deleteMutation.isPending || deleteMutation.isSuccess;

  // After a delete, the cached copy of this product is removed once this page has closed
  // (removing it while the page is still open would make the page ask the server for it again)
  const deletedRef = useRef(false);
  useEffect(
    () => () => {
      if (deletedRef.current) queryClient.removeQueries({ queryKey: ['admin', 'product', id] });
    },
    [id, queryClient]
  );

  useEffect(() => {
    if (location.state?.flash) navigate({ to: location.pathname, replace: true, state: {}, resetScroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A newly opened product starts on its first image, and the stock box follows the stock saved on
  // the server (on load and after every refresh). Adjusted while rendering, React's pattern for
  // state that follows newer data.
  const loadedId = product?._id;
  const serverStock = product?.stock;
  const [shown, setShown] = useState({ id: undefined, stock: undefined });
  if (loadedId && (loadedId !== shown.id || serverStock !== shown.stock)) {
    if (loadedId !== shown.id) setActiveImage(0);
    setStockInput(String(serverStock));
    setShown({ id: loadedId, stock: serverStock });
  }

  const toggleActive = () => {
    if (busy) return;
    statusMutation.mutate(product, {
      onSuccess: (res) => setNotice({ type: 'success', message: res.message }),
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err) }),
    });
  };

  const saveStock = (e) => {
    e.preventDefault();
    if (busy) return;
    const value = Number(stockInput);
    if (stockInput === '' || !Number.isInteger(value) || value < 0) {
      setStockError('Enter a whole number, 0 or more');
      return;
    }
    setStockError('');
    // On failure the typed number stays in the box so it can be corrected
    stockMutation.mutate(
      { id: product._id, stock: value, expectedStock: product.stock },
      {
        onSuccess: (res) => setNotice({ type: 'success', message: `Stock updated to ${res.product.stock}.` }),
        onError: (err) => setStockError(getErrorMessage(err)),
      }
    );
  };

  const handleDelete = () => {
    if (busy) return;
    setDeleteError('');
    deleteMutation.mutate(product, {
      onSuccess: (res) => {
        deletedRef.current = true; // the cached copy is dropped when this page closes (see above)
        navigate({ to: '/admin/products', state: { flash: res.message } });
      },
      onError: (err) => setDeleteError(getErrorMessage(err, 'Could not delete the product.')),
    });
  };

  if (loading) {
    return (
      <div className="list-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading product…</p>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="panel empty-state">
        <h2>Product not available</h2>
        <p className="form-alert">{error || 'Product not found'}</p>
        <Link to="/admin/products" className="btn btn--ghost btn--sm">
          Back to products
        </Link>
      </div>
    );
  }

  const category = product.category;
  const categoryName = category ? (category.parentCategory ? `${category.parentCategory.name} › ${category.name}` : category.name) : '—';

  return (
    <div>
      <Link to="/admin/products" className="back-link">
        <Icon name="back" size={16} /> Back to products
      </Link>

      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">{product.productType}</p>
          <h1 className="admin-page-head__title">{product.name}</h1>
          <p className="admin-page-head__lead">
            <ActiveBadge active={product.isActive} />
            {product.isFeatured && <span className="flag flag--featured">★ Featured</span>}
            {product.isNewArrival && <span className="flag">New arrival</span>}
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={toggleActive} disabled={busy}>
            <Icon name="power" size={16} /> {product.isActive ? 'Deactivate' : 'Activate'}
          </button>
          <Link to={`/admin/products/${product._id}/edit`} className="btn btn--primary btn--sm btn--solid">
            <Icon name="edit" size={16} /> Edit
          </Link>
          <button type="button" className="btn btn--danger btn--sm" onClick={() => setConfirmOpen(true)} disabled={busy}>
            <Icon name="trash" size={16} /> Delete
          </button>
        </div>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="details-grid">
        <section className="panel gallery">
          {product.images.length ? (
            <>
              <img className="gallery__main" src={imageUrl(product.images[activeImage])} alt={product.name} />
              {product.images.length > 1 && (
                <div className="gallery__thumbs">
                  {product.images.map((img, i) => (
                    <button
                      key={img}
                      type="button"
                      className={i === activeImage ? 'is-active' : ''}
                      onClick={() => setActiveImage(i)}
                      aria-label={`Show image ${i + 1}`}
                    >
                      <img src={imageUrl(img)} alt="" />
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="gallery__empty">
              <ProductThumb product={product} size="lg" />
              <p>No images uploaded</p>
            </div>
          )}
        </section>

        <div className="details-side">
          <section className="panel">
            <p className="price-tag">{formatPKR(product.price)}</p>
            <dl className="details">
              <div>
                <dt>Category</dt>
                <dd>
                  {categoryName}
                  {category && !category.isActive && <small className="muted"> (inactive)</small>}
                </dd>
              </div>
              <div>
                <dt>Product type</dt>
                <dd>{product.productType}</dd>
              </div>
              <div>
                <dt>Fabric</dt>
                <dd>{product.fabric || '—'}</dd>
              </div>
              <div>
                <dt>Sizes</dt>
                <dd className="chip-list">{product.sizes.length ? product.sizes.map((s) => <span key={s} className="chip chip--static">{s}</span>) : '—'}</dd>
              </div>
              <div>
                <dt>Colours</dt>
                <dd className="chip-list">{product.colors.length ? product.colors.map((c) => <span key={c} className="chip chip--static">{c}</span>) : '—'}</dd>
              </div>
              <div>
                <dt>Stock</dt>
                <dd>
                  <StockBadge stock={product.stock} />
                </dd>
              </div>
              <div>
                <dt>Added</dt>
                <dd>{formatDate(product.createdAt)}</dd>
              </div>
              <div>
                <dt>Last updated</dt>
                <dd>{formatDate(product.updatedAt)}</dd>
              </div>
            </dl>
          </section>

          <section className="panel">
            <h2 className="panel__title panel__title--sm">Update stock</h2>
            <form className="stock-form" onSubmit={saveStock} noValidate>
              <div className={`field ${stockError ? 'field--error' : ''}`}>
                <label htmlFor="stock-quick">Quantity in stock</label>
                <div className="stock-form__row">
                  <input
                    id="stock-quick"
                    type="number"
                    min="0"
                    step="1"
                    value={stockInput}
                    onChange={(e) => setStockInput(e.target.value)}
                  />
                  <button type="submit" className="btn btn--primary btn--sm btn--solid" disabled={busy}>
                    Save
                  </button>
                </div>
                {stockError && <p className="field__error">{stockError}</p>}
              </div>
            </form>
          </section>
        </div>
      </div>

      <section className="panel description-panel">
        <h2 className="panel__title panel__title--sm">Description</h2>
        <p className="description-text">{product.description || <span className="muted">No description provided.</span>}</p>
      </section>

      <ConfirmDialog
        open={confirmOpen}
        title="Delete product?"
        message={
          <>
            <strong>{product.name}</strong> and its images will be permanently deleted. This cannot be undone.
          </>
        }
        loading={busy}
        error={deleteError}
        onConfirm={handleDelete}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

export default AdminProductDetails;
