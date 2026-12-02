import { useEffect } from 'react';
import { Link } from '@tanstack/react-router';
import { useCart } from '../../context/CartContext.jsx';
import { useWishlist } from '../../context/WishlistContext.jsx';

/**
 * Small floating message shown after logging in, when an item a guest tried to add
 * (to the bag or the wishlist) has been added automatically — or could not be.
 */
function CartToast() {
  const cart = useCart();
  const wishlist = useWishlist();
  const notice = cart.notice || wishlist.notice;
  const isBag = Boolean(cart.notice);
  const close = isBag ? cart.clearNotice : wishlist.clearNotice;

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(close, notice.type === 'success' ? 6000 : 10000);
    return () => clearTimeout(id);
  }, [notice, close]);

  if (!notice) return null;

  return (
    <div className={`cart-toast cart-toast--${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
      <span>{notice.message}</span>
      {notice.type === 'success' && (
        <Link to={isBag ? '/cart' : '/wishlist'} className="cart-toast__link" onClick={close}>
          {isBag ? `View bag (${cart.count})` : 'View wishlist'}
        </Link>
      )}
      <button type="button" className="cart-toast__close" onClick={close} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

export default CartToast;
