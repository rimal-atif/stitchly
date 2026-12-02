import { useState } from 'react';
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import NavLink from '../components/NavLink.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { ADMIN_NAV } from '../config/adminNav.js';
import Icon from '../components/admin/Icon.jsx';
import Logo from '../components/Logo.jsx';
import { clearAdminQueries } from '../config/queryClient.js';

function AdminLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const current = ADMIN_NAV.find((item) => location.pathname.startsWith(item.to));
  const initials = (user?.name || 'A')
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const handleLogout = () => {
    logout();
    clearAdminQueries(); // no admin data stays in memory after logging out
    navigate({ to: '/admin/login', replace: true });
  };

  return (
    <div className={`admin ${sidebarOpen ? 'admin--nav-open' : ''}`}>
      <aside className="admin-sidebar" aria-label="Admin navigation">
        <div className="admin-sidebar__head">
          <div className="admin-sidebar__brand">
            <Logo to="/admin/dashboard" variant="light" size="sm" onClick={() => setSidebarOpen(false)} />
            <span>Admin</span>
          </div>
          <button className="admin-icon-btn admin-sidebar__close" onClick={() => setSidebarOpen(false)} aria-label="Close menu">
            <Icon name="close" />
          </button>
        </div>

        <nav className="admin-nav">
          <p className="admin-nav__label">Manage</p>
          {ADMIN_NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `admin-nav__link ${isActive ? 'is-active' : ''}`}
              onClick={() => setSidebarOpen(false)}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="admin-sidebar__foot">
          <a href="/" target="_blank" rel="noreferrer" className="admin-nav__link">
            <Icon name="external" />
            <span>View storefront</span>
          </a>
        </div>
      </aside>

      <div className="admin-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden="true" />

      <div className="admin-body">
        <header className="admin-topbar">
          <div className="admin-topbar__left">
            <button className="admin-icon-btn admin-topbar__menu" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <Icon name="menu" />
            </button>
            <p className="admin-topbar__crumb">
              Admin <span>/</span> {current?.label || 'Dashboard'}
            </p>
          </div>

          <div className="admin-profile">
            <span className="admin-profile__avatar" aria-hidden="true">
              {initials}
            </span>
            <div className="admin-profile__info">
              <p className="admin-profile__name">{user?.name}</p>
              <p className="admin-profile__email">{user?.email}</p>
            </div>
            <button className="admin-logout" onClick={handleLogout}>
              <Icon name="logout" size={18} />
              <span>Log out</span>
            </button>
          </div>
        </header>

        <main className="admin-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export default AdminLayout;
