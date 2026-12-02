import { useEffect } from 'react';
import { Outlet, useLocation } from '@tanstack/react-router';
import Redirect from './Redirect.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { clearAdminQueries } from '../config/queryClient.js';

/**
 * Wraps admin pages. Guests are sent to /admin/login; signed-in customers back to the storefront.
 */
function AdminRoute() {
  const { status, isAdmin, isCustomer, retrying, retrySession } = useAuth();
  const location = useLocation();

  // If the admin session ends while an admin page is open (e.g. the token expired),
  // drop all cached admin data before redirecting.
  const signedOut = status !== 'checking' && !isAdmin;
  useEffect(() => {
    if (signedOut) clearAdminQueries();
  }, [signedOut]);

  if (status === 'checking') {
    return (
      <div className="admin-loading" role="status">
        <span className="admin-spinner" />
        <p>Verifying your session…</p>
      </div>
    );
  }

  // A saved login exists but the server cannot be reached: keep the login, show no admin data yet
  if (status === 'unavailable') {
    return (
      <div className="admin-loading" role="alert">
        <p>We can't reach the server right now, so your session can't be verified yet.</p>
        <button type="button" className="btn btn--ghost btn--sm" onClick={retrySession} disabled={retrying}>
          {retrying ? 'Trying again…' : 'Try again'}
        </button>
      </div>
    );
  }

  // A signed-in customer has no business here — send them back to the store
  if (isCustomer) return <Redirect to="/" />;

  if (!isAdmin) {
    return <Redirect to="/admin/login" state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}

export default AdminRoute;
