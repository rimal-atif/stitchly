import { useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import Redirect from '../../components/Redirect.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { getErrorMessage } from '../../services/api.js';
import { SITE } from '../../config/site.js';
import Logo from '../../components/Logo.jsx';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const validate = ({ email, password }) => {
  const errors = {};
  if (!email.trim()) errors.email = 'Email is required';
  else if (!EMAIL_REGEX.test(email.trim())) errors.email = 'Please enter a valid email address';
  if (!password) errors.password = 'Password is required';
  return errors;
};

function AdminLogin() {
  const { login, isAdmin, status } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [form, setForm] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Already logged in as admin → go straight to the dashboard (or the page that asked for the login).
  // Not while this form is logging in: then the form itself navigates, and while that page loads the
  // router already reports the new address (without the saved "from"), which would end on the dashboard.
  if (status !== 'checking' && isAdmin && !submitting) {
    return <Redirect href={location.state?.from || '/admin/dashboard'} />;
  }

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((f) => ({ ...f, [name]: value }));
    if (fieldErrors[name]) setFieldErrors((errs) => ({ ...errs, [name]: undefined }));
    if (formError) setFormError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const errors = validate(form);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    setFormError('');
    try {
      // role: 'admin' → customer accounts are refused here and no session is started
      await login(form.email.trim(), form.password, { role: 'admin' });
      // (stays "submitting" until the new page is shown, like the customer login page)
      navigate({ href: location.state?.from || '/admin/dashboard', replace: true });
    } catch (err) {
      if (err.isRoleError) setFormError(err.message);
      else {
        setFormError(getErrorMessage(err, 'Login failed. Please try again.'));
        if (err.response?.data?.errors) setFieldErrors(err.response.data.errors);
      }
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <Logo variant="light" size="lg" />
        <div>
          <p className="auth-aside__eyebrow">Management Portal</p>
          <h2 className="auth-aside__title">
            Every collection,
            <br />
            <em>every order, in one place.</em>
          </h2>
        </div>
        <p className="auth-aside__foot">{SITE.tagline}</p>
      </aside>

      <main className="auth-main">
        <form className="auth-card" onSubmit={handleSubmit} noValidate>
          <p className="auth-card__eyebrow">Admin access</p>
          <h1 className="auth-card__title">Sign in</h1>
          <p className="auth-card__lead">Use your administrator account to manage the boutique.</p>

          {formError && (
            <div className="form-alert" role="alert">
              {formError}
            </div>
          )}

          <div className={`field ${fieldErrors.email ? 'field--error' : ''}`}>
            <label htmlFor="email">Email address</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              value={form.email}
              onChange={handleChange}
              placeholder="admin@boutique.com"
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'email-error' : undefined}
            />
            {fieldErrors.email && (
              <p className="field__error" id="email-error">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div className={`field ${fieldErrors.password ? 'field--error' : ''}`}>
            <label htmlFor="password">Password</label>
            <div className="field__password">
              <input
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={form.password}
                onChange={handleChange}
                placeholder="••••••••"
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={fieldErrors.password ? 'password-error' : undefined}
              />
              <button
                type="button"
                className="field__toggle"
                onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            {fieldErrors.password && (
              <p className="field__error" id="password-error">
                {fieldErrors.password}
              </p>
            )}
          </div>

          <button type="submit" className="btn btn--primary btn--block" disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>

          <Link to="/" className="auth-card__back">
            ← Back to the {SITE.name} store
          </Link>
        </form>
      </main>
    </div>
  );
}

export default AdminLogin;
