import { useRef, useState } from 'react';
import { useWishlist } from '../../context/WishlistContext.jsx';

// A second click on the same heart within this time is ignored (a double-click). This also covers
// a request that fails almost instantly (e.g. no connection), which releases the "saving" lock
// before the second click of a double-click arrives. A later, deliberate retry still works.
const REPEAT_CLICK_MS = 600;

/**
 * Heart button that saves / removes a product from the customer's wishlist.
 *   variant: 'icon' (round button on product cards) | 'full' (button with text on the product page)
 * Hidden for admins. Guests are redirected to login.
 */
function WishlistButton({ productId, productName = 'this product', variant = 'icon', onMessage }) {
  const { enabled, isInWishlist, isPending, toggle, notify } = useWishlist();
  const [error, setError] = useState('');
  const lastClickAt = useRef(0); // per button, so other products' hearts are not affected
  if (!enabled) return null;

  const saved = isInWishlist(productId);
  const busy = isPending(productId);
  const label = saved ? `Remove ${productName} from wishlist` : `Save ${productName} to wishlist`;

  const handleClick = async (e) => {
    e.preventDefault(); // cards are wrapped in links
    e.stopPropagation();
    const now = Date.now();
    if (now - lastClickAt.current < REPEAT_CLICK_MS) return; // second click of a double-click
    lastClickAt.current = now;
    setError('');
    const result = await toggle(productId);
    if (result.message) {
      if (result.ok) onMessage?.(result.message);
      // The product page button shows the problem under itself; small card hearts have no room,
      // so they use the shared floating toast (one message at a time, so never duplicated)
      else if (variant === 'full') setError(result.message);
      else notify('error', result.message);
    }
  };

  return (
    <>
      <button
        type="button"
        className={`wish-btn wish-btn--${variant} ${saved ? 'is-saved' : ''}`}
        onClick={handleClick}
        aria-pressed={saved}
        aria-label={label}
        title={label}
        disabled={busy}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.5 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.5 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" />
        </svg>
        {variant === 'full' && <span>{saved ? 'Saved to wishlist' : 'Add to wishlist'}</span>}
      </button>
      {error && variant === 'full' && (
        <p className="wish-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export default WishlistButton;
