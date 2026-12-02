import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useAuth } from '../context/AuthContext.jsx';
import { getErrorMessage, getFieldErrors } from '../services/api.js';
import Notice from '../components/admin/Notice.jsx';
import { formatDate } from '../utils/format.js';

const PHONE_REGEX = /^\+?[\d\s-]{7,20}$/;

const toForm = (user) => ({
  name: user?.name || '',
  phone: user?.phone || '',
  street: user?.address?.street || '',
  city: user?.address?.city || '',
  province: user?.address?.province || '',
  postalCode: user?.address?.postalCode || '',
});

// /account — customer profile (protected by CustomerRoute)
function Account() {
  const { user, updateProfile, signOut } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(() => toForm(user));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(
    location.state?.welcome ? { type: 'success', message: `Welcome, ${user?.name?.split(' ')[0]}! Your account has been created.` } : null
  );

  // Remove the one-time welcome flag from history
  useEffect(() => {
    if (location.state?.welcome) navigate({ to: '/account', replace: true, state: {}, resetScroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (name) => (e) => {
    setForm((f) => ({ ...f, [name]: e.target.value }));
    if (errors[name]) setErrors((x) => ({ ...x, [name]: undefined }));
  };

  const startEdit = () => {
    setForm(toForm(user));
    setErrors({});
    setEditing(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const found = {};
    const name = form.name.trim();
    if (!name) found.name = 'Full name is required';
    else if (name.length < 2) found.name = 'Name must be at least 2 characters';
    if (form.phone.trim() && !PHONE_REGEX.test(form.phone.trim())) found.phone = 'Please enter a valid phone number';
    if (form.postalCode.trim() && !/^\d{4,10}$/.test(form.postalCode.trim())) found.postalCode = 'Postal code should contain digits only';
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    try {
      // Only name, phone and address are sent — email and role cannot be changed here
      await updateProfile({
        name,
        phone: form.phone.trim(),
        address: { street: form.street, city: form.city, province: form.province, postalCode: form.postalCode },
      });
      setEditing(false);
      setNotice({ type: 'success', message: 'Your profile has been updated.' });
    } catch (err) {
      setErrors(getFieldErrors(err));
      setNotice({ type: 'error', message: getErrorMessage(err, 'Could not update your profile.') });
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = () => signOut('/');

  const address = [user.address?.street, user.address?.city, user.address?.province, user.address?.postalCode]
    .filter(Boolean)
    .join(', ');

  const field = (name, label, props = {}) => (
    <div className={`field ${errors[name] ? 'field--error' : ''}`}>
      <label htmlFor={`acc-${name}`}>{label}</label>
      <input id={`acc-${name}`} value={form[name]} onChange={set(name)} aria-invalid={Boolean(errors[name])} {...props} />
      {errors[name] && <p className="field__error">{errors[name]}</p>}
    </div>
  );

  return (
    <section className="store-section">
      <div className="container account">
        <div className="account__head">
          <div>
            <p className="eyebrow">My account</p>
            <h1 className="account__title">Hello, {user.name.split(' ')[0]}</h1>
          </div>
          <button type="button" className="btn btn--ghost" onClick={handleLogout}>
            Log out
          </button>
        </div>

        <Notice notice={notice} onClose={() => setNotice(null)} />

        <div className="account__grid">
          <div className="account-card">
            <div className="account-card__head">
              <h2>Profile details</h2>
              {!editing && (
                <button type="button" className="text-arrow" onClick={startEdit}>
                  Edit
                </button>
              )}
            </div>

            {!editing ? (
              <dl className="account-details">
                <div>
                  <dt>Name</dt>
                  <dd>{user.name}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd>{user.email}</dd>
                </div>
                <div>
                  <dt>Phone</dt>
                  <dd>{user.phone || <span className="muted">Not added</span>}</dd>
                </div>
                <div>
                  <dt>Delivery address</dt>
                  <dd>{address || <span className="muted">Not added</span>}</dd>
                </div>
                <div>
                  <dt>Account type</dt>
                  <dd>
                    <span className="pill pill--static">{user.role === 'customer' ? 'Customer' : user.role}</span>
                  </dd>
                </div>
                <div>
                  <dt>Member since</dt>
                  <dd>{formatDate(user.createdAt)}</dd>
                </div>
              </dl>
            ) : (
              <form onSubmit={handleSave} noValidate>
                {field('name', 'Full name', { autoComplete: 'name' })}
                <div className="field">
                  <label htmlFor="acc-email">Email</label>
                  <input id="acc-email" value={user.email} disabled />
                  <p className="field__hint">Email cannot be changed here.</p>
                </div>
                {field('phone', 'Phone', { type: 'tel', autoComplete: 'tel', placeholder: '03XX XXXXXXX' })}
                {field('street', 'Street address', { autoComplete: 'street-address' })}
                <div className="form-row">
                  {field('city', 'City', { autoComplete: 'address-level2' })}
                  {field('province', 'Province', { autoComplete: 'address-level1' })}
                </div>
                {field('postalCode', 'Postal code', { inputMode: 'numeric', autoComplete: 'postal-code' })}
                <div className="account-actions">
                  <button type="button" className="btn btn--ghost" onClick={() => setEditing(false)} disabled={saving}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn--primary" disabled={saving}>
                    {saving ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </form>
            )}
          </div>

          <aside className="account-card account-card--soft">
            <h2>Shopping</h2>
            <p>See your orders and their status, your saved products and your bag.</p>
            <nav className="account-links" aria-label="Account shortcuts">
              <Link to="/my-orders" className="btn btn--primary btn--block">
                My orders
              </Link>
              <Link to="/wishlist" className="btn btn--ghost btn--block">
                My wishlist
              </Link>
              <Link to="/cart" className="btn btn--ghost btn--block">
                Shopping bag
              </Link>
            </nav>
          </aside>
        </div>
      </div>
    </section>
  );
}

export default Account;
