import { useState } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import Logo from './Logo.jsx';
import NavLink from './NavLink.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useWishlist } from '../context/WishlistContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import useSupportInbox from '../hooks/useSupportInbox.js';

const links = [
  { to: '/', label: 'Home', end: true },
  { to: '/shop', label: 'Shop', end: true },
  { to: '/categories', label: 'Categories' },
  { to: '/shop', search: { new: 'true' }, label: 'New Arrivals' },
  { to: '/stylist', label: 'AI Stylist' },
  { to: '/about', label: 'About' },
  { to: '/contact', label: 'Contact Us' },
];

function Navbar() {
  const { user, isCustomer, isAdmin, signOut } = useAuth();
  const { count: wishCount } = useWishlist();
  const { count: bagCount } = useCart();
  const { unread: newReplies } = useSupportInbox();
  const location = useLocation();

  // The mobile menu remembers the page it was opened on, so it is closed again on any other page
  const page = location.pathname + location.searchStr;
  const [openOn, setOpenOn] = useState(null);
  const open = openOn === page;
  const toggleMenu = () => setOpenOn((current) => (current === page ? null : page));

  // Menu links ignore the query string, so "Shop" and "New Arrivals" need a custom active check
  const isActive = (link) => {
    if (link.label === 'New Arrivals') return location.pathname === '/shop' && location.search.new === 'true';
    if (link.label === 'Shop') return location.pathname === '/shop' && location.search.new !== 'true';
    return undefined;
  };

  const handleLogout = () => signOut('/');

  return (
    <>
    <div className="announcement" role="note">
      <span>New season arrivals</span>
      <span className="announcement__sep announcement__extra" aria-hidden="true">✳</span>
      <span className="announcement__extra">Curated Pakistani fashion</span>
      <span className="announcement__sep" aria-hidden="true">✳</span>
      <span>Cash on Delivery available</span>
    </div>
    <header className="store-nav">
      <div className="container store-nav__inner">
        <Logo />

        {/* Wishlist + shopping bag — always visible for guests and customers (desktop AND mobile).
            Guests who open them are asked to log in and brought back. Hidden for admins. */}
        {!isAdmin && (
          <div className="store-nav__icons">
            <NavLink
              to="/wishlist"
              className={({ isActive: a }) => `store-nav__icon store-nav__wish ${a ? 'is-active' : ''}`}
              aria-label={`Wishlist, ${wishCount} saved`}
            >
              <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true">
                <path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.5 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.5 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" />
              </svg>
              <span className="store-nav__icon-label">Wishlist</span>
              {wishCount > 0 && (
                <span key={wishCount} className="store-nav__count store-nav__icon-count">
                  {wishCount}
                </span>
              )}
            </NavLink>
            <NavLink
              to="/cart"
              className={({ isActive: a }) => `store-nav__icon store-nav__bag ${a ? 'is-active' : ''}`}
              aria-label={`Shopping bag, ${bagCount} item${bagCount === 1 ? '' : 's'}`}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M5 8h14l-1.2 12.2a1 1 0 01-1 .8H7.2a1 1 0 01-1-.8z" />
                <path d="M9 8V6.5a3 3 0 016 0V8" />
              </svg>
              <span className="store-nav__icon-label">Bag</span>
              {bagCount > 0 && (
                <span key={bagCount} className="store-nav__count store-nav__icon-count">
                  {bagCount}
                </span>
              )}
            </NavLink>
          </div>
        )}

        <button
          className="store-nav__toggle"
          aria-label={`${open ? 'Close menu' : 'Open menu'}${newReplies ? ' (new reply from our team)' : ''}`}
          aria-expanded={open}
          onClick={toggleMenu}
        >
          <span />
          <span />
          <span />
          {newReplies > 0 && !open && <i className="store-nav__toggle-dot" aria-hidden="true" />}
        </button>

        <div className={`store-nav__panel ${open ? 'is-open' : ''}`}>
          <nav className="store-nav__links" aria-label="Main">
            {links.map((l) => {
              const custom = isActive(l);
              return (
                <NavLink
                  key={l.label}
                  to={l.to}
                  search={l.search}
                  end={l.end}
                  className={({ isActive: routerActive }) =>
                    `store-nav__link ${(custom ?? routerActive) ? 'is-active' : ''}`
                  }
                >
                  {l.label}
                  {l.to === '/contact' && newReplies > 0 && (
                    <span className="store-nav__count store-nav__replies" aria-label={`${newReplies} new ${newReplies === 1 ? 'reply' : 'replies'}`}>
                      {newReplies}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>

          <div className="store-nav__account">
            {isCustomer && (
              <>
                <NavLink to="/my-orders" className={({ isActive: a }) => `store-nav__link ${a ? 'is-active' : ''}`}>
                  My orders
                </NavLink>
                <NavLink to="/account" className={({ isActive: a }) => `store-nav__link store-nav__user ${a ? 'is-active' : ''}`}>
                  Account · {user.name.split(' ')[0]}
                </NavLink>
                <button type="button" className="store-nav__link store-nav__button" onClick={handleLogout}>
                  Logout
                </button>
              </>
            )}
            {isAdmin && (
              <>
                <Link to="/admin/dashboard" className="store-nav__link store-nav__user">
                  Admin dashboard
                </Link>
                <button type="button" className="store-nav__link store-nav__button" onClick={handleLogout}>
                  Logout
                </button>
              </>
            )}
            {!isCustomer && !isAdmin && (
              <>
                <Link to="/login" className="store-nav__link">
                  Login
                </Link>
                <Link to="/register" className="btn btn--primary btn--nav">
                  Register
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
    </>
  );
}

export default Navbar;
