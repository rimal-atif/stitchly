import { formatPKR } from '../../utils/format.js';

/**
 * Customer-facing price. `price` from the API is always what the customer pays (the sale price when a
 * product is on sale); `originalPrice` is only set while it is on sale and is shown struck through.
 */
function Price({ price, originalPrice, className = '' }) {
  const onSale = Number.isFinite(originalPrice) && originalPrice > price;
  return (
    <span className={`price ${onSale ? 'price--sale' : ''} ${className}`.trim()}>
      <span className="price__now">{formatPKR(price)}</span>
      {onSale && (
        <>
          <s className="price__was" aria-label={`Regular price ${formatPKR(originalPrice)}`}>
            {formatPKR(originalPrice)}
          </s>
          <span className="price__badge">Sale</span>
        </>
      )}
    </span>
  );
}

export default Price;
