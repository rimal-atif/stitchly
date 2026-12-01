import ProductCard from './ProductCard.jsx';

// Grid of product cards, with shimmering placeholders while loading
function ProductGrid({ products, loading = false, skeletonCount = 8, columns = 4 }) {
  if (loading && !products?.length) {
    return (
      <div className={`product-grid product-grid--${columns}`} aria-busy="true" aria-label="Loading products">
        {Array.from({ length: skeletonCount }, (_, i) => (
          <div key={i} className="product-card product-card--skeleton">
            <div className="product-card__media" />
            <div className="product-card__body">
              <span className="skeleton-line" />
              <span className="skeleton-line skeleton-line--short" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={`product-grid product-grid--${columns} ${loading ? 'is-refreshing' : ''}`}>
      {products.map((p) => (
        <ProductCard key={p._id} product={p} />
      ))}
    </div>
  );
}

export default ProductGrid;
