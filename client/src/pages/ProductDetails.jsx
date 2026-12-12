import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { getErrorMessage, getRelatedProducts, getStoreProduct, imageUrl } from '../services/api.js';
import { SITE } from '../config/site.js';
import ProductGrid from '../components/store/ProductGrid.jsx';
import WishlistButton from '../components/store/WishlistButton.jsx';
import ReviewsSection from '../components/store/ReviewsSection.jsx';
import { Stars } from '../components/store/Stars.jsx';
import { useCart } from '../context/CartContext.jsx';
import Price from '../components/store/Price.jsx';

const STOCK_TEXT = {
  in_stock: 'In stock',
  low_stock: 'Only a few left',
  out_of_stock: 'Out of stock',
};

// Colour names like "Ivory" or "Maroon" are valid CSS colours — use them for the swatch when possible
const swatchColor = (name) => {
  const value = name.trim().toLowerCase().replace(/\s+/g, '');
  return typeof CSS !== 'undefined' && CSS.supports('color', value) ? value : null;
};

/**
 * /products/:id — full product page: gallery, details, size/colour/quantity selection,
 * add to bag, wishlist, related products and reviews.
 */
function ProductDetails() {
  const { id } = useParams({ strict: false });

  // Product data comes from TanStack Query. staleTime 0: stock and price are always re-checked
  // when the page opens (a cached copy is shown instantly while that happens).
  const productQuery = useQuery({
    queryKey: ['store', 'product', id],
    queryFn: () => getStoreProduct(id),
    staleTime: 0,
  });
  const product = productQuery.data;
  const loading = productQuery.isPending;
  const error = productQuery.isError;

  // Related products load only once the product itself has loaded; failures just hide the section
  const relatedQuery = useQuery({
    queryKey: ['store', 'related', id],
    queryFn: () => getRelatedProducts(id, 4),
    enabled: Boolean(product),
  });
  const related = relatedQuery.data || [];

  const [active, setActive] = useState(0);
  const [size, setSize] = useState('');
  const [color, setColor] = useState('');
  const [qty, setQty] = useState(1);
  const [selectionErrors, setSelectionErrors] = useState({});
  const [selectionNote, setSelectionNote] = useState('');
  const [wishNote, setWishNote] = useState('');
  const [rating, setRating] = useState(null);
  const [adding, setAdding] = useState(false);
  const [bagError, setBagError] = useState('');
  const cart = useCart();

  // When a different product is shown (e.g. a related product was clicked), reset the selection.
  // A background re-check of the same product does not reset what the customer already chose.
  const loadedId = product?._id;
  const singleColor = product?.colors.length === 1 ? product.colors[0] : '';
  // (adjusted while rendering, React's pattern for state that follows newer data)
  const [selectionFor, setSelectionFor] = useState(undefined); // the product the selection belongs to
  if (loadedId && loadedId !== selectionFor) {
    setSelectionFor(loadedId);
    setActive(0);
    setSize('');
    setColor(singleColor); // a single colour is pre-selected
    setQty(1);
    setSelectionErrors({});
    setSelectionNote('');
    setRating(null); // back to the product's own rating until the reviews section reports newer numbers
  }
  // A different product starts at the top of the page
  useEffect(() => {
    if (loadedId) window.scrollTo({ top: 0 });
  }, [loadedId]);

  // Reviews section reports the latest numbers (after adding/editing/deleting a review)
  const handleSummary = useCallback((summary) => setRating({ average: summary.average, count: summary.count }), []);
  const shownRating = rating || (product && { average: product.ratingAverage, count: product.ratingCount });

  // Keyboard navigation for the gallery
  const images = product?.images || [];
  const showImage = (i) => setActive((i + images.length) % images.length);

  if (loading) {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading product…</p>
      </div>
    );
  }

  if (error || !product) {
    return (
      <section className="store-section">
        <div className="container store-empty store-empty--panel">
          <h3>This product is not available</h3>
          <p>It may have been removed or is no longer on sale.</p>
          <Link to="/shop" className="btn btn--ghost">
            Continue shopping
          </Link>
        </div>
      </section>
    );
  }

  const soldOut = product.stockStatus === 'out_of_stock';
  const needsSize = product.sizes.length > 0;
  const needsColor = product.colors.length > 0;
  const maxQty = Math.max(1, product.stock);

  const changeQty = (next) => {
    const value = Math.min(maxQty, Math.max(1, Number(next) || 1));
    setQty(value);
    setSelectionNote('');
  };

  // Validates the selection in the browser, then asks the server to add it (the server checks everything again)
  const handleAddToBag = async () => {
    if (soldOut || adding) return;
    const found = {};
    if (needsSize && !size) found.size = 'Please select a size';
    if (needsColor && !color) found.color = 'Please select a colour';
    if (qty > product.stock) found.qty = `Only ${product.stock} available`;
    setSelectionErrors(found);
    if (Object.keys(found).length) {
      setSelectionNote('');
      return;
    }
    setAdding(true);
    setSelectionNote('');
    setBagError('');
    try {
      const result = await cart.addItem({ productId: product._id, size, color, quantity: qty, productName: product.name });
      if (!result) return; // guest → sent to login; the item is added automatically after logging in
      const parts = [size && `Size ${size}`, color, `Qty ${qty}`].filter(Boolean).join(' · ');
      setSelectionNote(`Added to your bag — ${parts}.`);
      setQty(1);
      // make sure the confirmation is visible, even on small screens
      requestAnimationFrame(() => document.querySelector('.pd-note--added')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    } catch (err) {
      setBagError(getErrorMessage(err, 'Could not add this item to your bag.'));
    } finally {
      setAdding(false);
    }
  };

  return (
    <>
      <section className="store-section pd-section">
        <div className="container">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <Link to="/">Home</Link> / <Link to="/shop">Shop</Link>
            {product.category && (
              <>
                {product.category.parent && (
                  <>
                    {' '}
                    / <Link to="/shop" search={{ category: product.category.parent._id }}>{product.category.parent.name}</Link>
                  </>
                )}{' '}
                / <Link to="/shop" search={{ category: product.category._id }}>{product.category.name}</Link>
              </>
            )}
          </nav>

          <div className="pd-layout">
            {/* ---------- Gallery ---------- */}
            <div className="pd-gallery">
              <div
                className="pd-gallery__main"
                tabIndex={images.length > 1 ? 0 : -1}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') showImage(active + 1);
                  if (e.key === 'ArrowLeft') showImage(active - 1);
                }}
                aria-label={images.length > 1 ? 'Product images — use the arrow keys to browse' : undefined}
              >
                {images.length ? (
                  <img src={imageUrl(images[active])} alt={`${product.name} — image ${active + 1} of ${images.length}`} />
                ) : (
                  <span className="product-card__noimage" aria-label="No image available">
                    {SITE.name.charAt(0)}
                  </span>
                )}
                <span className="product-card__badges">
                  {product.isNewArrival && <span className="tag tag--new">New arrival</span>}
                  {product.isFeatured && <span className="tag tag--featured">Featured</span>}
                  {soldOut && <span className="tag tag--soldout">Sold out</span>}
                </span>
                {images.length > 1 && (
                  <>
                    <button type="button" className="pd-gallery__arrow pd-gallery__arrow--prev" onClick={() => showImage(active - 1)} aria-label="Previous image">
                      ‹
                    </button>
                    <button type="button" className="pd-gallery__arrow pd-gallery__arrow--next" onClick={() => showImage(active + 1)} aria-label="Next image">
                      ›
                    </button>
                  </>
                )}
              </div>
              {images.length > 1 && (
                <div className="pd-gallery__thumbs">
                  {images.map((img, i) => (
                    <button
                      key={img}
                      type="button"
                      className={i === active ? 'is-active' : ''}
                      onClick={() => setActive(i)}
                      aria-label={`Show image ${i + 1}`}
                      aria-current={i === active}
                    >
                      <img src={imageUrl(img)} alt="" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* ---------- Details ---------- */}
            <div className="pd-info">
              {product.category && <p className="eyebrow">{product.category.name}</p>}
              <h1 className="pd-info__title">{product.name}</h1>

              <a href="#reviews" className="pd-rating">
                {shownRating?.count ? (
                  <>
                    <Stars value={shownRating.average} />
                    <span>
                      {shownRating.average.toFixed(1)} · {shownRating.count} review{shownRating.count === 1 ? '' : 's'}
                    </span>
                  </>
                ) : (
                  <span className="muted">No reviews yet</span>
                )}
              </a>

              <p className="pd-info__price">
                <Price price={product.price} originalPrice={product.originalPrice} />
              </p>
              <p className={`stock-dot stock-dot--${product.stockStatus}`}>
                {STOCK_TEXT[product.stockStatus]}
                {product.stockStatus === 'low_stock' && ` — ${product.stock} left`}
              </p>

              {/* Size */}
              {needsSize && (
                <fieldset className="pd-option" aria-describedby={selectionErrors.size ? 'size-error' : undefined}>
                  <legend>
                    Size{size && <span className="pd-option__value">: {size}</span>}
                  </legend>
                  <div className="pd-sizes">
                    {product.sizes.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={`pd-size ${size === s ? 'is-selected' : ''}`}
                        onClick={() => {
                          setSize(s);
                          setSelectionErrors((x) => ({ ...x, size: undefined }));
                          setSelectionNote('');
                        }}
                        disabled={soldOut}
                        aria-pressed={size === s}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  {selectionErrors.size && (
                    <p className="field__error" id="size-error">
                      {selectionErrors.size}
                    </p>
                  )}
                </fieldset>
              )}

              {/* Colour */}
              {needsColor && (
                <fieldset className="pd-option">
                  <legend>
                    Colour{color && <span className="pd-option__value">: {color}</span>}
                  </legend>
                  <div className="pd-colors">
                    {product.colors.map((c) => {
                      const swatch = swatchColor(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          className={`pd-color ${color === c ? 'is-selected' : ''}`}
                          onClick={() => {
                            setColor(c);
                            setSelectionErrors((x) => ({ ...x, color: undefined }));
                            setSelectionNote('');
                          }}
                          disabled={soldOut}
                          aria-pressed={color === c}
                        >
                          {swatch && <span className="pd-color__swatch" style={{ background: swatch }} aria-hidden="true" />}
                          {c}
                        </button>
                      );
                    })}
                  </div>
                  {selectionErrors.color && <p className="field__error">{selectionErrors.color}</p>}
                </fieldset>
              )}

              {/* Quantity + actions */}
              <div className="pd-buy">
                <div className="qty" aria-label="Quantity">
                  <button type="button" onClick={() => changeQty(qty - 1)} disabled={soldOut || qty <= 1} aria-label="Decrease quantity">
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    max={maxQty}
                    value={soldOut ? 0 : qty}
                    onChange={(e) => changeQty(e.target.value)}
                    disabled={soldOut}
                    aria-label="Quantity"
                  />
                  <button type="button" onClick={() => changeQty(qty + 1)} disabled={soldOut || qty >= product.stock} aria-label="Increase quantity">
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn--primary pd-buy__main"
                  onClick={handleAddToBag}
                  disabled={soldOut || adding || !cart.enabled}
                >
                  {soldOut ? 'Out of stock' : adding ? 'Adding…' : 'Add to bag'}
                </button>
              </div>
              {!cart.enabled && <p className="field__hint">Admin accounts cannot place orders.</p>}
              {!soldOut && qty >= product.stock && product.stock > 1 && (
                <p className="field__hint">Maximum available quantity selected.</p>
              )}
              {selectionErrors.qty && <p className="field__error">{selectionErrors.qty}</p>}
              {selectionNote && (
                <div className="pd-note pd-note--added" role="status">
                  <span>{selectionNote}</span>
                  <Link to="/cart" className="pd-note__link">
                    View bag ({cart.count}) →
                  </Link>
                </div>
              )}
              {bagError && (
                <p className="form-alert pd-bag-error" role="alert">
                  {bagError}
                </p>
              )}

              <div className="pd-wish">
                <WishlistButton productId={product._id} productName={product.name} variant="full" onMessage={setWishNote} />
                {wishNote && (
                  <span className="pd-wish__note" role="status">
                    {wishNote}
                  </span>
                )}
              </div>

              {product.description && (
                <div className="pd-block">
                  <h2>Description</h2>
                  <p className="pd-info__desc">{product.description}</p>
                </div>
              )}

              <dl className="pd-specs">
                {product.fabric && (
                  <div>
                    <dt>Fabric</dt>
                    <dd>{product.fabric}</dd>
                  </div>
                )}
                {product.category && (
                  <div>
                    <dt>Category</dt>
                    <dd>
                      <Link to="/shop" search={{ category: product.category._id }}>{product.category.name}</Link>
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Type</dt>
                  <dd>{product.productType}</dd>
                </div>
                {needsSize && (
                  <div>
                    <dt>Available sizes</dt>
                    <dd>{product.sizes.join(', ')}</dd>
                  </div>
                )}
                {needsColor && (
                  <div>
                    <dt>Available colours</dt>
                    <dd>{product.colors.join(', ')}</dd>
                  </div>
                )}
              </dl>
            </div>
          </div>
        </div>
      </section>

      {/* ---------- Reviews ---------- */}
      <section className="store-section store-section--white">
        <div className="container">
          <ReviewsSection productId={product._id} onSummaryChange={handleSummary} />
        </div>
      </section>

      {/* ---------- Related ---------- */}
      {related.length > 0 && (
        <section className="store-section">
          <div className="container">
            <div className="section-head">
              <div>
                <p className="eyebrow">You may also like</p>
                <h2 className="section-head__title">Related products</h2>
              </div>
            </div>
            <ProductGrid products={related} columns={4} />
          </div>
        </section>
      )}
    </>
  );
}

export default ProductDetails;
