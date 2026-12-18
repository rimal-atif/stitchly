import { useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import Redirect from '../components/Redirect.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getErrorMessage, getFieldErrors } from '../services/api.js';
import GoogleSignIn from '../components/store/GoogleSignIn.jsx';
import PasswordField from '../components/store/PasswordField.jsx';
import { SITE } from '../config/site.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Customer login (admins use /admin/login, but if an admin signs in here they go to their dashboard)
function Login() {
  const { login, status, isCustomer, isAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from;

  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Already signed in → no need to see this page
  if (status !== 'checking' && !submitting) {
    if (isAdmin) return <Redirect to="/admin/dashboard" />;
    if (isCustomer) return <Redirect href={from || '/account'} />;
  }

  const set = (name) => (e) => {
    setForm((f) => ({ ...f, [name]: e.target.value }));
    if (errors[name]) setErrors((x) => ({ ...x, [name]: undefined }));
    if (formError) setFormError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = {};
    if (!form.email.trim()) found.email = 'Email is required';
    else if (!EMAIL_REGEX.test(form.email.trim())) found.email = 'Please enter a valid email address';
    if (!form.password) found.password = 'Password is required';
    setErrors(found);
    if (Object.keys(found).length) return;

    setSubmitting(true);
    setFormError('');
    try {
      const user = await login(form.email.trim(), form.password);
      // Role decides where to go — the role always comes from the server
      if (user.role === 'admin') navigate({ to: '/admin/dashboard', replace: true });
      else navigate({ href: from || '/', replace: true });
    } catch (err) {
      setFormError(getErrorMessage(err, 'Login failed. Please try again.'));
      setErrors(getFieldErrors(err));
      setSubmitting(false);
    }
  };

  return (
    <section className="auth-section">
      <div className="auth-box">
        <p className="eyebrow">Welcome back</p>
        <h1 className="auth-box__title">Log in to {SITE.name}</h1>
        <p className="auth-box__lead">Sign in to shop, track your orders and see your wishlist.</p>

        {location.state?.message && !formError && (
          <div className="notice notice--success auth-box__info" role="status">
            <p>{location.state.message}</p>
          </div>
        )}

        {formError && (
          <div className="form-alert" role="alert">
            {formError}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div className={`field ${errors.email ? 'field--error' : ''}`}>
            <label htmlFor="login-email">Email address</label>
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              value={form.email}
              onChange={set('email')}
              placeholder="you@example.com"
              aria-invalid={Boolean(errors.email)}
            />
            {errors.email && <p className="field__error">{errors.email}</p>}
          </div>

          <PasswordField id="login-password" label="Password" value={form.password} onChange={set('password')} error={errors.password} />

          <button type="submit" className="btn btn--primary btn--block" disabled={submitting}>
            {submitting ? 'Logging in…' : 'Log in'}
          </button>
        </form>

        <GoogleSignIn />

        <p className="auth-box__switch">
          New to {SITE.name}?{' '}
          <Link to="/register" state={from ? { from, message: location.state?.message } : undefined}>
            Create an account
          </Link>
        </p>
      </div>
    </section>
  );
}

export default Login;
