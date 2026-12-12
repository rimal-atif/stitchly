import { Link } from '@tanstack/react-router';
import { imageUrl } from '../../services/api.js';
import { SITE } from '../../config/site.js';
import WishlistButton from './WishlistButton.jsx';
import { Stars } from './Stars.jsx';
import Price from './Price.jsx';

const STOCK_LABELS = {
  in_stock: 'In stock',
  low_stock: 'Few left',
  out_of_stock: 'Out of stock',
};

/**
 * Storefront product card. Links to /products/:id and has a wishlist heart.
 */
function ProductCard({ product, showCategory = true }) {
  const cover = product.images?.[0];
  const soldOut = product.stockStatus === 'out_of_stock';

  return (
    <article className={`product-card ${soldOut ? 'product-card--soldout' : ''}`}>
      <div className="product-card__mediawrap">
        <Link to={`/products/${product._id}`} className="product-card__media">
          {cover ? (
            <img src={imageUrl(cover)} alt={product.name} loading="lazy" />
          ) : (
            <span className="product-card__noimage" aria-label="No image available">
              {SITE.name.charAt(0)}
            </span>
          )}
          <span className="product-card__badges">
            {product.isNewArrival && <span className="tag tag--new">New</span>}
            {product.isFeatured && <span className="tag tag--featured">Featured</span>}
            {soldOut && <span className="tag tag--soldout">Sold out</span>}
          </span>
          <span className="product-card__go" aria-hidden="true">
            ↗
          </span>
        </Link>
        <WishlistButton productId={product._id} productName={product.name} />
      </div>
      <div className="product-card__body">
        <div className="product-card__head">
          <div>
            {showCategory && product.category && <p className="product-card__category">{product.category.name}</p>}
            <h3 className="product-card__name">
              <Link to={`/products/${product._id}`}>{product.name}</Link>
            </h3>
          </div>
          <Price className="product-card__price" price={product.price} originalPrice={product.originalPrice} />
        </div>
        <div className="product-card__foot">
          {product.ratingCount > 0 ? (
            <p className="product-card__rating">
              <Stars value={product.ratingAverage} size={12} />
              <span>({product.ratingCount})</span>
            </p>
          ) : (
            <span />
          )}
          <span className={`stock-dot stock-dot--${product.stockStatus}`}>{STOCK_LABELS[product.stockStatus]}</span>
        </div>
        <Link to={`/products/${product._id}`} className="product-card__cta" tabIndex={-1} aria-hidden="true">
          <span>View details</span>
          <span aria-hidden="true">+</span>
        </Link>
      </div>
    </article>
  );
}

export default ProductCard;
