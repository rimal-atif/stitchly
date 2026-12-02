import { Link } from '@tanstack/react-router';
import Logo from './Logo.jsx';
import BackendStatus from './BackendStatus.jsx';
import { SITE, SOCIAL_LINKS } from '../config/site.js';
import { useAuth } from '../context/AuthContext.jsx';
import useStoreCategories from '../hooks/useStoreCategories.js';

function Footer() {
  const { isCustomer, isAdmin } = useAuth();
  const { categories } = useStoreCategories();

  return (
    <footer className="store-footer">
      <div className="container store-footer__grid">
        <div className="store-footer__brand">
          <Logo variant="light" />
          <p>{SITE.description}</p>
          <div className="store-footer__social" aria-label="Social media (links coming soon)">
            {SOCIAL_LINKS.map((s) => (
              <a key={s.label} href={s.href} onClick={(e) => s.href === '#' && e.preventDefault()} title={`${s.label} — coming soon`}>
                {s.label}
              </a>
            ))}
          </div>
        </div>

        <nav aria-label="Shop">
          <h4>Shop</h4>
          <Link to="/shop">All products</Link>
          <Link to="/shop" search={{ new: 'true' }}>New arrivals</Link>
          <Link to="/shop" search={{ featured: 'true' }}>Featured</Link>
          <Link to="/categories">All categories</Link>
        </nav>

        <nav aria-label="Categories">
          <h4>Categories</h4>
          {categories.length ? (
            categories.slice(0, 6).map((c) => (
              <Link key={c._id} to="/shop" search={{ category: c._id }}>
                {c.name}
              </Link>
            ))
          ) : (
            <span className="store-footer__muted">Coming soon</span>
          )}
        </nav>

        <div>
          <h4>Account</h4>
          {isCustomer ? (
            <>
              <Link to="/account">My account</Link>
              <Link to="/my-orders">My orders</Link>
              <Link to="/wishlist">My wishlist</Link>
              <Link to="/cart">Shopping bag</Link>
            </>
          ) : isAdmin ? (
            <Link to="/admin/dashboard">Admin dashboard</Link>
          ) : (
            <>
              <Link to="/login">Login</Link>
              <Link to="/register">Create an account</Link>
            </>
          )}
          <h4 className="store-footer__spaced">Contact</h4>
          <span className="store-footer__muted">Contact details will be added here.</span>
        </div>
      </div>

      <div className="container store-footer__bottom">
        <p>
          © {new Date().getFullYear()} {SITE.name}. All prices in {SITE.currency}.
        </p>
        <BackendStatus compact />
      </div>
    </footer>
  );
}

export default Footer;
