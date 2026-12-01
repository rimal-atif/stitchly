import Icon from './Icon.jsx';
import { PRODUCT_SORTS } from '../../config/productOptions.js';

/**
 * Search, filter and sort controls for the product list.
 * `values` = { search, category, status, stock, sort }; `onChange(name, value)`
 */
function ProductFilters({ values, categories, onChange, onReset }) {
  const isFiltered = values.search || values.category || values.status || values.stock || values.sort !== 'newest';

  return (
    <div className="filters">
      <div className="filters__search">
        <Icon name="search" size={18} />
        <input
          type="search"
          value={values.search}
          onChange={(e) => onChange('search', e.target.value)}
          placeholder="Search by name, description or fabric…"
          aria-label="Search products"
        />
      </div>

      <select value={values.category} onChange={(e) => onChange('category', e.target.value)} aria-label="Filter by category">
        <option value="">All categories</option>
        {categories.map((c) => (
          <option key={c._id} value={c._id}>
            {c.label}
            {c.isActive ? '' : ' (inactive)'}
          </option>
        ))}
      </select>

      <select value={values.status} onChange={(e) => onChange('status', e.target.value)} aria-label="Filter by status">
        <option value="">Any status</option>
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
      </select>

      <select value={values.stock} onChange={(e) => onChange('stock', e.target.value)} aria-label="Filter by stock">
        <option value="">Any stock</option>
        <option value="in">In stock</option>
        <option value="low">Low stock</option>
        <option value="out">Out of stock</option>
      </select>

      <select value={values.sort} onChange={(e) => onChange('sort', e.target.value)} aria-label="Sort products">
        {PRODUCT_SORTS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>

      {isFiltered && (
        <button type="button" className="filters__reset" onClick={onReset}>
          Clear
        </button>
      )}
    </div>
  );
}

export default ProductFilters;
