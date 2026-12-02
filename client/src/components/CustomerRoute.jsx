import { Outlet, useLocation } from '@tanstack/react-router';
import Redirect from './Redirect.jsx';
import { useAuth } from '../context/AuthContext.jsx';

/**
 * Wraps customer-only pages (e.g. /account).
 * Guests → /login (and back here afterwards). Admins → their dashboard, never the shopper account.
 */
function CustomerRoute() {
  const { status, isCustomer, isAdmin, retrying, retrySession } = useAuth();
  const location = useLocation();

  if (status === 'checking') {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading your account…</p>
      </div>
    );
  }

  // A saved login exists but the server cannot be reached: keep the login, show nothing private yet
  if (status === 'unavailable') {
    return (
      <div className="page-loading" role="alert">
        <p>We can't reach the server right now, so your account can't be loaded yet.</p>
        <button type="button" className="btn btn--ghost" onClick={retrySession} disabled={retrying}>
          {retrying ? 'Trying again…' : 'Try again'}
        </button>
      </div>
    );
  }

  if (isAdmin) return <Redirect to="/admin/dashboard" />;
  if (!isCustomer) return <Redirect to="/login" state={{ from: location.pathname + location.searchStr }} />;

  return <Outlet />;
}

export default CustomerRoute;
