import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import useUrlSearchParams from '../hooks/useUrlSearchParams.js';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import ProductGrid from '../components/store/ProductGrid.jsx';
import useDebounce from '../hooks/useDebounce.js';
import useStoreCategories, { flattenCategories } from '../hooks/useStoreCategories.js';
import { getErrorMessage, getStoreProducts } from '../services/api.js';

const PAGE_SIZE = 12;

const SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'name_asc', label: 'Name: A–Z' },
  { value: 'rating', label: 'Highest rated' },
];

const formatRs = (n) => `Rs ${Number(n).toLocaleString('en-PK')}`;

// Shown before the first list arrives
const EMPTY_RESULT = { products: [], pagination: { page: 1, pages: 1, total: 0 }, priceRange: null };

function Shop() {
  const [params, setParams] = useUrlSearchParams();
  const { categories, loading: catLoading, error: catError } = useStoreCategories();
  const flatCategories = useMemo(() => flattenCategories(categories), [categories]);

  // All filters live in the URL (shareable, survive refresh)
  const filters = {
    search: params.get('q') || '',
    category: params.get('category') || '',
    availability: params.get('availability') || '',
    sort: params.get('sort') || 'newest',
    isNew: params.get('new') === 'true',
    featured: params.get('featured') === 'true',
    minPrice: params.get('minPrice') || '',
    maxPrice: params.get('maxPrice') || '',
  };
  const page = Math.max(1, Number(params.get('page')) || 1);

  // Price inputs are applied with a button (not on every keystroke)
  const [priceInput, setPriceInput] = useState({ min: filters.minPrice, max: filters.maxPrice });
  const [priceError, setPriceError] = useState('');
  // When the price filter in the URL changes (Back button, "Clear filters"), the boxes follow it
  // (adjusted while rendering, React's pattern for state that follows newer data)
  const [priceFrom, setPriceFrom] = useState({ min: filters.minPrice, max: filters.maxPrice });
  if (priceFrom.min !== filters.minPrice || priceFrom.max !== filters.maxPrice) {
    setPriceFrom({ min: filters.minPrice, max: filters.maxPrice });
    setPriceInput({ min: filters.minPrice, max: filters.maxPrice });
    setPriceError('');
  }

  const [searchInput, setSearchInput] = useState(filters.search);
  const debouncedSearch = useDebounce(searchInput, 400);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Build the next URL from the live address bar so quick consecutive changes never overwrite each other
  const updateParams = useCallback(
    (changes, { keepPage = false } = {}) => {
      const next = new URLSearchParams(window.location.search);
      Object.entries(changes).forEach(([key, value]) => {
        if (value === '' || value === false || value === null || (key === 'sort' && value === 'newest')) next.delete(key);
        else next.set(key, String(value));
      });
      if (!keepPage) next.delete('page');
      setParams(next);
    },
    [setParams]
  );

  // Keep the search box in sync when the URL changes from outside (back button, "Clear filters")
  const urlSearch = params.get('q') || '';
  const [searchFrom, setSearchFrom] = useState(urlSearch); // the URL search the box last followed
  if (urlSearch !== searchFrom) {
    setSearchFrom(urlSearch);
    if (urlSearch !== debouncedSearch.trim()) setSearchInput(urlSearch);
  }

  useEffect(() => {
    if (debouncedSearch.trim() !== filters.search) updateParams({ q: debouncedSearch.trim() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  // The API query is built from the URL filters. TanStack Query caches one result per query,
  // so going back to a filter combination you already saw shows it instantly.
  const query = { page, limit: PAGE_SIZE, sort: filters.sort };
  if (filters.search) query.search = filters.search;
  if (filters.category) query.category = filters.category;
  if (filters.availability) query.availability = filters.availability;
  if (filters.isNew) query.newArrival = 'true';
  if (filters.featured) query.featured = 'true';
  if (filters.minPrice) query.minPrice = filters.minPrice;
  if (filters.maxPrice) query.maxPrice = filters.maxPrice;

  const productsQuery = useQuery({
    queryKey: ['store', 'products', query],
    queryFn: () => getStoreProducts(query),
    placeholderData: keepPreviousData, // keep the old page numbers / price hints visible while the next list loads
  });
  const result = productsQuery.data || EMPTY_RESULT;
  // "Loading" = first load, a new filter/page still on its way, or "Try again" after an error
  const loading = productsQuery.isPending || productsQuery.isPlaceholderData || (productsQuery.isError && productsQuery.isFetching);
  const error =
    productsQuery.isError && !productsQuery.isFetching ? getErrorMessage(productsQuery.error, 'Could not load products.') : '';

  // Scroll to the top of the results when changing page
  const goToPage = (p) => {
    updateParams({ page: p }, { keepPage: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const activeCategory = flatCategories.find((c) => c._id === filters.category);
  const hasFilters = Boolean(
    filters.search || filters.category || filters.availability || filters.isNew || filters.featured || filters.minPrice || filters.maxPrice
  );
  const clearAll = () => {
    setSearchInput('');
    // keep the chosen sort order, clear everything else
    setParams(filters.sort !== 'newest' ? { sort: filters.sort } : {});
  };

  const applyPrice = (e) => {
    e?.preventDefault();
    const min = priceInput.min === '' ? '' : Math.max(0, Math.floor(Number(priceInput.min)));
    const max = priceInput.max === '' ? '' : Math.max(0, Math.floor(Number(priceInput.max)));
    if (Number.isNaN(min) || Number.isNaN(max)) return setPriceError('Enter prices as numbers');
    if (min !== '' && max !== '' && min > max) return setPriceError('Minimum cannot be higher than maximum');
    setPriceError('');
    updateParams({ minPrice: min, maxPrice: max });
  };

  // Chips showing every active filter, each removable on its own
  const chips = [
    filters.search && { key: 'q', label: `“${filters.search}”`, clear: () => { setSearchInput(''); updateParams({ q: '' }); } },
    activeCategory && { key: 'category', label: activeCategory.name, clear: () => updateParams({ category: '' }) },
    (filters.minPrice || filters.maxPrice) && {
      key: 'price',
      label: filters.minPrice && filters.maxPrice
        ? `${formatRs(filters.minPrice)} – ${formatRs(filters.maxPrice)}`
        : filters.minPrice ? `From ${formatRs(filters.minPrice)}` : `Up to ${formatRs(filters.maxPrice)}`,
      clear: () => updateParams({ minPrice: '', maxPrice: '' }),
    },
    filters.availability && {
      key: 'availability',
      label: filters.availability === 'in' ? 'In stock' : 'Out of stock',
      clear: () => updateParams({ availability: '' }),
    },
    filters.isNew && { key: 'new', label: 'New arrivals', clear: () => updateParams({ new: '' }) },
    filters.featured && { key: 'featured', label: 'Featured', clear: () => updateParams({ featured: '' }) },
  ].filter(Boolean);

  const title = filters.isNew ? 'New arrivals' : filters.featured ? 'Featured pieces' : activeCategory ? activeCategory.name : 'All products';
  const { products, pagination } = result;

  const filterPanel = (
    <>
      <div className="shop-filter">
        <h3>Categories</h3>
        {catLoading ? (
          <p className="muted">Loading…</p>
        ) : catError ? (
          <p className="muted">{catError}</p>
        ) : flatCategories.length === 0 ? (
          <p className="muted">No categories yet.</p>
        ) : (
          <ul className="shop-cats">
            <li>
              <button type="button" className={!filters.category ? 'is-active' : ''} onClick={() => updateParams({ category: '' })}>
                All products
              </button>
            </li>
            {flatCategories.map((c) => (
              <li key={c._id} style={{ paddingLeft: `${c.depth * 0.9}rem` }}>
                <button
                  type="button"
                  className={filters.category === c._id ? 'is-active' : ''}
                  onClick={() => updateParams({ category: c._id })}
                >
                  {c.depth > 0 && <span aria-hidden="true">– </span>}
                  {c.name}
                  <span className="shop-cats__count">{c.productCount}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form className="shop-filter" onSubmit={applyPrice} noValidate>
        <h3>Price (Rs)</h3>
        <div className="price-inputs">
          <label>
            <span className="sr-only">Minimum price</span>
            <input
              type="number"
              min="0"
              step="100"
              inputMode="numeric"
              placeholder={result.priceRange?.min ? `Min ${result.priceRange.min.toLocaleString('en-PK')}` : 'Min'}
              value={priceInput.min}
              onChange={(e) => setPriceInput((p) => ({ ...p, min: e.target.value }))}
            />
          </label>
          <span aria-hidden="true">–</span>
          <label>
            <span className="sr-only">Maximum price</span>
            <input
              type="number"
              min="0"
              step="100"
              inputMode="numeric"
              placeholder={result.priceRange?.max ? `Max ${result.priceRange.max.toLocaleString('en-PK')}` : 'Max'}
              value={priceInput.max}
              onChange={(e) => setPriceInput((p) => ({ ...p, max: e.target.value }))}
            />
          </label>
        </div>
        {priceError && <p className="field__error">{priceError}</p>}
        <button type="submit" className="btn btn--ghost btn--block price-apply">
          Apply price
        </button>
      </form>

      <div className="shop-filter">
        <h3>Availability</h3>
        {[
          ['', 'All'],
          ['in', 'In stock'],
          ['out', 'Out of stock'],
        ].map(([value, label]) => (
          <label key={value || 'all'} className="shop-radio">
            <input
              type="radio"
              name="availability"
              checked={filters.availability === value}
              onChange={() => updateParams({ availability: value })}
            />
            {label}
          </label>
        ))}
      </div>

      <div className="shop-filter">
        <h3>Collections</h3>
        <label className="shop-radio">
          <input type="checkbox" checked={filters.isNew} onChange={(e) => updateParams({ new: e.target.checked })} />
          New arrivals
        </label>
        <label className="shop-radio">
          <input type="checkbox" checked={filters.featured} onChange={(e) => updateParams({ featured: e.target.checked })} />
          Featured
        </label>
      </div>

      {hasFilters && (
        <button type="button" className="btn btn--ghost btn--block shop-clear" onClick={clearAll}>
          Clear all filters
        </button>
      )}
    </>
  );

  return (
    <div className="shop-page">
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Shop</p>
          <h1 className="shop-banner__title">{title}</h1>
          {activeCategory?.description && <p className="shop-banner__text">{activeCategory.description}</p>}
        </div>
      </div>

      <div className="container shop-layout">
        <aside className={`shop-sidebar ${filtersOpen ? 'is-open' : ''}`} aria-label="Filters">
          <div className="shop-sidebar__head">
            <h2>Filters</h2>
            <button type="button" className="shop-sidebar__close" onClick={() => setFiltersOpen(false)} aria-label="Close filters">
              ×
            </button>
          </div>
          {filterPanel}
          <button type="button" className="btn btn--primary btn--block shop-sidebar__done" onClick={() => setFiltersOpen(false)}>
            Show {pagination.total} result{pagination.total === 1 ? '' : 's'}
          </button>
        </aside>
        {filtersOpen && <div className="shop-backdrop" onClick={() => setFiltersOpen(false)} aria-hidden="true" />}

        <section className="shop-results">
          <div className="shop-toolbar">
            <div className="shop-search">
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search products…"
                aria-label="Search products"
              />
            </div>
            <button type="button" className="shop-filter-btn" onClick={() => setFiltersOpen(true)}>
              Filters{hasFilters ? ' •' : ''}
            </button>
            <select value={filters.sort} onChange={(e) => updateParams({ sort: e.target.value })} aria-label="Sort products">
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <p className="shop-count" aria-live="polite">
            {loading ? 'Loading…' : `${pagination.total} product${pagination.total === 1 ? '' : 's'}`}
            {filters.search && !loading && <> for “{filters.search}”</>}
          </p>

          {chips.length > 0 && (
            <div className="filter-chips" aria-label="Active filters">
              {chips.map((chip) => (
                <button key={chip.key} type="button" className="filter-chip" onClick={chip.clear} aria-label={`Remove filter ${chip.label}`}>
                  {chip.label} <span aria-hidden="true">×</span>
                </button>
              ))}
              {chips.length > 1 && (
                <button type="button" className="filter-chips__clear" onClick={clearAll}>
                  Clear all
                </button>
              )}
            </div>
          )}

          {error ? (
            <div className="store-empty store-empty--panel">
              <h3>{filters.category ? 'Category not available' : 'Something went wrong'}</h3>
              <p>{error}</p>
              {filters.category ? (
                <button type="button" className="btn btn--ghost" onClick={clearAll}>
                  Back to all products
                </button>
              ) : (
                <button type="button" className="btn btn--ghost" onClick={() => productsQuery.refetch()}>
                  Try again
                </button>
              )}
            </div>
          ) : !loading && products.length === 0 ? (
            <div className="store-empty store-empty--panel">
              {hasFilters ? (
                <>
                  <h3>No products found</h3>
                  <p>
                    {filters.search ? `Nothing matches “${filters.search}”.` : 'No products match these filters.'} Try another search or
                    clear the filters.
                  </p>
                  <button type="button" className="btn btn--ghost" onClick={clearAll}>
                    Clear filters
                  </button>
                </>
              ) : (
                <>
                  <h3>No products available yet</h3>
                  <p>Our collection is being prepared. Please check back soon.</p>
                  <Link to="/" className="btn btn--ghost">
                    Back to home
                  </Link>
                </>
              )}
            </div>
          ) : (
            <ProductGrid products={products} loading={loading} skeletonCount={6} columns={3} />
          )}

          {pagination.pages > 1 && !error && (
            <nav className="store-pagination" aria-label="Pagination">
              <button type="button" onClick={() => goToPage(page - 1)} disabled={page <= 1 || loading}>
                ← Previous
              </button>
              <span>
                Page <strong>{pagination.page}</strong> of <strong>{pagination.pages}</strong>
              </span>
              <button type="button" onClick={() => goToPage(page + 1)} disabled={page >= pagination.pages || loading}>
                Next →
              </button>
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}

export default Shop;
