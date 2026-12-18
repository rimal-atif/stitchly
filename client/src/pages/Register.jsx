import { useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import Redirect from '../components/Redirect.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getErrorMessage, getFieldErrors } from '../services/api.js';
import GoogleSignIn from '../components/store/GoogleSignIn.jsx';
import PasswordField from '../components/store/PasswordField.jsx';
import { SITE } from '../config/site.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\+?[\d\s-]{7,20}$/;

// Same rules as the backend (server/utils/validators.js)
const validate = (form) => {
  const errors = {};
  const name = form.name.trim();
  if (!name) errors.name = 'Full name is required';
  else if (name.length < 2) errors.name = 'Name must be at least 2 characters';
  else if (name.length > 80) errors.name = 'Name cannot exceed 80 characters';

  if (!form.email.trim()) errors.email = 'Email is required';
  else if (!EMAIL_REGEX.test(form.email.trim())) errors.email = 'Please enter a valid email address';

  if (!form.password) errors.password = 'Password is required';
  else if (form.password.length < 8) errors.password = 'Password must be at least 8 characters';
  else if (!/[A-Za-z]/.test(form.password) || !/\d/.test(form.password)) {
    errors.password = 'Password must contain at least one letter and one number';
  }

  if (!form.confirmPassword) errors.confirmPassword = 'Please confirm your password';
  else if (form.confirmPassword !== form.password) errors.confirmPassword = 'Passwords do not match';

  if (form.phone.trim() && !PHONE_REGEX.test(form.phone.trim())) errors.phone = 'Please enter a valid phone number';
  return errors;
};

function Register() {
  const { register, status, isCustomer, isAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from;

  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', confirmPassword: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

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
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) return;

    setSubmitting(true);
    setFormError('');
    try {
      // No role is sent — the server always creates a customer account
      await register({
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        password: form.password,
      });
      navigate({ href: from || '/account', replace: true, state: { welcome: true } });
    } catch (err) {
      setFormError(getErrorMessage(err, 'Registration failed. Please try again.'));
      setErrors(getFieldErrors(err));
      setSubmitting(false);
    }
  };

  const field = (name, label, props = {}) => (
    <div className={`field ${errors[name] ? 'field--error' : ''}`}>
      <label htmlFor={`reg-${name}`}>{label}</label>
      <input id={`reg-${name}`} value={form[name]} onChange={set(name)} aria-invalid={Boolean(errors[name])} {...props} />
      {errors[name] && <p className="field__error">{errors[name]}</p>}
    </div>
  );

  return (
    <section className="auth-section">
      <div className="auth-box auth-box--wide">
        <p className="eyebrow">Join {SITE.name}</p>
        <h1 className="auth-box__title">Create your account</h1>
        <p className="auth-box__lead">Save your bag, wishlist and details for a faster checkout.</p>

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
          {field('name', 'Full name', { autoComplete: 'name', placeholder: 'e.g. Ayesha Khan' })}
          <div className="form-row">
            {field('email', 'Email address', { type: 'email', autoComplete: 'email', placeholder: 'you@example.com' })}
            {field('phone', 'Phone (optional)', { type: 'tel', autoComplete: 'tel', placeholder: '03XX XXXXXXX' })}
          </div>
          <div className="form-row">
            <PasswordField
              id="reg-password"
              label="Password"
              value={form.password}
              onChange={set('password')}
              error={errors.password}
              autoComplete="new-password"
              hint="At least 8 characters, with a letter and a number"
            />
            <PasswordField
              id="reg-confirm"
              label="Confirm password"
              value={form.confirmPassword}
              onChange={set('confirmPassword')}
              error={errors.confirmPassword}
              autoComplete="new-password"
            />
          </div>

          <button type="submit" className="btn btn--primary btn--block" disabled={submitting}>
            {submitting ? 'Creating account…' : 'Create account'}
          </button>
        </form>

        <GoogleSignIn />

        <p className="auth-box__switch">
          Already have an account?{' '}
          <Link to="/login" state={from ? { from, message: location.state?.message } : undefined}>
            Log in
          </Link>
        </p>
      </div>
    </section>
  );
}

export default Register;
