import { Link } from '@tanstack/react-router';
import Icon from './Icon.jsx';
import { ActiveBadge, StockBadge } from './StatusBadge.jsx';
import { imageUrl } from '../../services/api.js';
import { formatPKR } from '../../utils/format.js';

// Shows up to `max` values then "+N"
const ListPreview = ({ items, max = 3 }) => {
  if (!items?.length) return <span className="muted">—</span>;
  return (
    <span className="mini-list">
      {items.slice(0, max).join(', ')}
      {items.length > max && <em> +{items.length - max}</em>}
    </span>
  );
};

export const ProductThumb = ({ product, size = 'md' }) =>
  product.images?.[0] ? (
    <img className={`thumb thumb--${size}`} src={imageUrl(product.images[0])} alt={product.name} loading="lazy" />
  ) : (
    <span className={`thumb thumb--${size} thumb--empty`} aria-label="No image">
      <Icon name="image" size={size === 'lg' ? 28 : 18} />
    </span>
  );

/**
 * Product list. Renders as a table on desktop and stacked cards on small screens (via CSS).
 */
function ProductTable({ products, busyId, onToggleActive, onDelete }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Product</th>
            <th>Category</th>
            <th>Price</th>
            <th>Stock</th>
            <th>Sizes</th>
            <th>Colours</th>
            <th>Status</th>
            <th className="data-table__actions-head">Actions</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p._id} className={p.isActive ? '' : 'is-inactive'}>
              <td data-label="Product">
                <div className="product-cell">
                  <ProductThumb product={p} />
                  <div>
                    <Link to={`/admin/products/${p._id}`} className="product-cell__name">
                      {p.name}
                    </Link>
                    <div className="product-cell__meta">
                      {p.productType}
                      {p.fabric && ` · ${p.fabric}`}
                      {p.isFeatured && <span className="flag flag--featured">★ Featured</span>}
                      {p.isNewArrival && <span className="flag">New</span>}
                      {p.isDemo && (
                        <span className="flag flag--demo" title="Demo product with a placeholder image — replace or delete when real products are ready">
                          Demo
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </td>
              <td data-label="Category">
                {p.category ? (
                  <>
                    {p.category.name}
                    {!p.category.isActive && <small className="muted"> (inactive)</small>}
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td data-label="Price" className="nowrap">
                {formatPKR(p.price)}
              </td>
              <td data-label="Stock">
                <StockBadge stock={p.stock} />
              </td>
              <td data-label="Sizes">
                <ListPreview items={p.sizes} />
              </td>
              <td data-label="Colours">
                <ListPreview items={p.colors} />
              </td>
              <td data-label="Status">
                <ActiveBadge active={p.isActive} />
              </td>
              <td data-label="Actions">
                <div className="row-actions">
                  <Link to={`/admin/products/${p._id}`} className="icon-action" title="View" aria-label={`View ${p.name}`}>
                    <Icon name="eye" size={17} />
                  </Link>
                  <Link to={`/admin/products/${p._id}/edit`} className="icon-action" title="Edit" aria-label={`Edit ${p.name}`}>
                    <Icon name="edit" size={17} />
                  </Link>
                  <button
                    type="button"
                    className="icon-action"
                    title={p.isActive ? 'Deactivate' : 'Activate'}
                    aria-label={`${p.isActive ? 'Deactivate' : 'Activate'} ${p.name}`}
                    onClick={() => onToggleActive(p)}
                    disabled={busyId === p._id}
                  >
                    <Icon name="power" size={17} />
                  </button>
                  <button
                    type="button"
                    className="icon-action icon-action--danger"
                    title="Delete"
                    aria-label={`Delete ${p.name}`}
                    onClick={() => onDelete(p)}
                    disabled={busyId === p._id}
                  >
                    <Icon name="trash" size={17} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default ProductTable;
