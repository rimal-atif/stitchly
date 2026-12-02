import { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useAuth } from '../context/AuthContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import { getErrorMessage, getFieldErrors, imageUrl, placeOrderRequest } from '../services/api.js';
import { formatPKR, formatVariant } from '../utils/format.js';
import { SITE } from '../config/site.js';
import CartSummary from '../components/store/CartSummary.jsx';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Pakistani mobile: 03XXXXXXXXX / +923XXXXXXXXX (same rule as the server)
const isPakistaniMobile = (v) => /^(?:\+92|0092|0)3\d{9}$/.test(v.replace(/[\s-]/g, ''));

const validate = (f) => {
  const e = {};
  if (!f.fullName.trim()) e.fullName = 'Full name is required';
  else if (f.fullName.trim().length < 2) e.fullName = 'Name must be at least 2 characters';
  if (!f.phone.trim()) e.phone = 'Phone number is required';
  else if (!isPakistaniMobile(f.phone)) e.phone = 'Enter a valid Pakistani mobile number, e.g. 0300 1234567';
  if (!f.email.trim()) e.email = 'Email is required';
  else if (!EMAIL_REGEX.test(f.email.trim())) e.email = 'Please enter a valid email address';
  if (!f.street.trim()) e.street = 'Delivery address is required';
  else if (f.street.trim().length < 5) e.street = 'Please enter your complete address (house, street, area)';
  if (!f.city.trim()) e.city = 'City is required';
  if (f.postalCode.trim() && !/^\d{4,10}$/.test(f.postalCode.trim())) e.postalCode = 'Postal code should contain digits only';
  if (f.customerNotes.length > 500) e.customerNotes = 'Instructions cannot exceed 500 characters';
  return e;
};

// /checkout — delivery details, order summary and Cash on Delivery (customers only)
function Checkout() {
  const { user } = useAuth();
  const cart = useCart();
  const navigate = useNavigate();

  // Prefilled from the customer's profile, editable for this order
  const [form, setForm] = useState({
    fullName: user?.name || '',
    phone: user?.phone || '',
    email: user?.email || '',
    street: user?.address?.street || '',
    city: user?.address?.city || '',
    province: user?.address?.province || '',
    postalCode: user?.address?.postalCode || '',
    customerNotes: '',
  });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [placing, setPlacing] = useState(false);

  // Always start from fresh, server-validated numbers
  useEffect(() => {
    cart.refresh().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (name) => (e) => {
    setForm((f) => ({ ...f, [name]: e.target.value }));
    if (errors[name]) setErrors((x) => ({ ...x, [name]: undefined }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) {
      setFormError('Please correct the highlighted fields.');
      document.querySelector('.checkout-form .field--error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    setPlacing(true);
    setFormError('');
    try {
      const { customerNotes, ...address } = form;
      const res = await placeOrderRequest({
        deliveryAddress: address,
        customerNotes,
        paymentMethod: 'Cash on Delivery',
        expectedTotal: cart.summary.total, // only used by the server to detect price changes
      });
      cart.reset(); // the server has emptied the cart
      navigate({ to: `/order-success/${res.order._id}`, replace: true });
    } catch (err) {
      const details = getFieldErrors(err);
      setFormError(getErrorMessage(err, 'Your order could not be placed. Please try again.'));
      if (details.items || details.code) await cart.refresh().catch(() => {}); // show the latest stock / prices
      else setErrors(details);
      setPlacing(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const { items, summary, delivery } = cart;

  if (cart.loading && items.length === 0) {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Preparing checkout…</p>
      </div>
    );
  }

  if (!placing && items.length === 0) {
    return (
      <section className="store-section">
        <div className="container store-empty store-empty--panel">
          <h3>Your bag is empty</h3>
          <p>Add something you love before checking out.</p>
          <Link to="/shop" className="btn btn--primary">
            Browse products
          </Link>
        </div>
      </section>
    );
  }

  const field = (name, label, props = {}, wide = false) => (
    <div className={`field ${errors[name] ? 'field--error' : ''} ${wide ? 'field--wide' : ''}`}>
      <label htmlFor={`co-${name}`}>{label}</label>
      <input id={`co-${name}`} value={form[name]} onChange={set(name)} aria-invalid={Boolean(errors[name])} {...props} />
      {errors[name] && <p className="field__error">{errors[name]}</p>}
    </div>
  );

  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Almost there</p>
          <h1 className="shop-banner__title">Checkout</h1>
        </div>
      </div>

      <section className="store-section">
        <div className="container">
          {formError && (
            <div className="form-alert" role="alert">
              {formError}
              {summary.hasIssues && (
                <>
                  {' '}
                  <Link to="/cart">Review your bag →</Link>
                </>
              )}
            </div>
          )}

          <form className="checkout-layout checkout-form" onSubmit={handleSubmit} noValidate>
            <div className="checkout-main">
              <section className="checkout-card">
                <h2 className="checkout-card__title">
                  <span>1</span> Delivery details
                </h2>
                <div className="checkout-grid">
                  {field('fullName', 'Full name *', { autoComplete: 'name' })}
                  {field('phone', 'Mobile number *', { type: 'tel', autoComplete: 'tel', placeholder: '03XX XXXXXXX' })}
                  {field('email', 'Email *', { type: 'email', autoComplete: 'email' }, true)}
                  {field('street', 'Complete address *', { autoComplete: 'street-address', placeholder: 'House #, street, area / sector' }, true)}
                  {field('city', 'City *', { autoComplete: 'address-level2', placeholder: 'e.g. Lahore' })}
                  {field('province', 'Province', { autoComplete: 'address-level1', placeholder: 'e.g. Punjab' })}
                  {field('postalCode', 'Postal code', { inputMode: 'numeric', autoComplete: 'postal-code' })}
                  <div className={`field field--wide ${errors.customerNotes ? 'field--error' : ''}`}>
                    <label htmlFor="co-notes">Delivery instructions (optional)</label>
                    <textarea
                      id="co-notes"
                      rows={3}
                      maxLength={500}
                      value={form.customerNotes}
                      onChange={set('customerNotes')}
                      placeholder="e.g. Please call before arriving, nearest landmark…"
                    />
                    {errors.customerNotes && <p className="field__error">{errors.customerNotes}</p>}
                  </div>
                </div>
              </section>

              <section className="checkout-card">
                <h2 className="checkout-card__title">
                  <span>2</span> Payment method
                </h2>
                <label className="payment-option is-selected">
                  <input type="radio" name="payment" value="Cash on Delivery" checked readOnly />
                  <span>
                    <strong>Cash on Delivery</strong>
                    <small>Pay in cash when your order is delivered. No online payment needed.</small>
                  </span>
                </label>
              </section>
            </div>

            <CartSummary summary={summary} delivery={delivery} title="Your order">
              <ul className="checkout-items">
                {items.map((item) => (
                  <li key={item._id} className={item.status !== 'ok' ? 'has-issue' : ''}>
                    <span className="checkout-items__img">
                      {item.product.image ? <img src={imageUrl(item.product.image)} alt="" /> : SITE.name.charAt(0)}
                      <span className="checkout-items__qty">{item.quantity}</span>
                    </span>
                    <span className="checkout-items__info">
                      <strong>{item.product.name}</strong>
                      <small>
                        {formatVariant(item.size, item.color)} · {formatPKR(item.unitPrice)} × {item.quantity}
                      </small>
                      {item.status !== 'ok' && <small className="cart-item__issue">{item.message}</small>}
                    </span>
                    <span className="checkout-items__total">{formatPKR(item.lineTotal)}</span>
                  </li>
                ))}
              </ul>
              <button type="submit" className="btn btn--primary btn--block cart-summary__checkout" disabled={placing || !summary.canCheckout}>
                {placing ? 'Placing your order…' : `Place order · ${formatPKR(summary.total)}`}
              </button>
              {!summary.canCheckout && (
                <p className="field__hint">
                  Some items need attention. <Link to="/cart">Go back to your bag</Link>
                </p>
              )}
              <p className="cart-summary__cod">You will pay {formatPKR(summary.total)} in cash on delivery.</p>
              <Link to="/cart" className="text-arrow checkout-back">
                ← Edit bag
              </Link>
            </CartSummary>
          </form>
        </div>
      </section>
    </div>
  );
}

export default Checkout;
