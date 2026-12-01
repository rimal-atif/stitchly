import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { clearAdminQueries } from '../config/queryClient.js';

/**
 * Wraps admin pages. Guests are sent to /admin/login; signed-in customers back to the storefront.
 */
function AdminRoute() {
  const { status, isAdmin, isCustomer } = useAuth();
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

  // A signed-in customer has no business here — send them back to the store
  if (isCustomer) return <Navigate to="/" replace />;

  if (!isAdmin) {
    return <Navigate to="/admin/login" replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}

export default AdminRoute;
