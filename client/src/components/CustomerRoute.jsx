import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

/**
 * Wraps customer-only pages (e.g. /account).
 * Guests → /login (and back here afterwards). Admins → their dashboard, never the shopper account.
 */
function CustomerRoute() {
  const { status, isCustomer, isAdmin } = useAuth();
  const location = useLocation();

  if (status === 'checking') {
    return (
      <div className="page-loading" role="status">
        <span className="admin-spinner" />
        <p>Loading your account…</p>
      </div>
    );
  }

  if (isAdmin) return <Navigate to="/admin/dashboard" replace />;
  if (!isCustomer) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;

  return <Outlet />;
}

export default CustomerRoute;
