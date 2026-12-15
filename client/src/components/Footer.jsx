import { Link } from '@tanstack/react-router';
import Logo from './Logo.jsx';
import BackendStatus from './BackendStatus.jsx';
import { CONTACT, SITE, SOCIAL_LINKS } from '../config/site.js';
import { useAuth } from '../context/AuthContext.jsx';
import useStoreCategories from '../hooks/useStoreCategories.js';

// Small line icons (24px grid, stroke = currentColor). Mail, phone, clock and map pin follow Lucide (ISC);
// the brand marks are simplified outlines drawn for this footer.
const ICON_PATHS = {
  instagram: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" />
    </>
  ),
  facebook: <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />,
  tiktok: <path d="M14.5 3c.4 2.6 2.1 4.3 4.8 4.6v3.1a8 8 0 0 1-4.8-1.5v5.9A5.9 5.9 0 1 1 8.6 9.2v3.2a2.8 2.8 0 1 0 2.8 2.8V3z" />,
  whatsapp: (
    <>
      <path d="M3.5 20.5 5 16.2A8.5 8.5 0 1 1 8 19.1z" />
      <path d="M9.2 8.6c.2 2.5 2.3 4.9 5 5.7l1.1-1.2 1.6.8-.2 1.3c-3.6.4-7.6-3.2-7.7-7.1l1.3-.4.8 1.6z" />
    </>
  ),
  mail: (
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </>
  ),
  phone: <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  pin: (
    <>
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </>
  ),
};

function FooterIcon({ name, size = 18 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

function Footer() {
  const { isCustomer, isAdmin } = useAuth();
  const { categories } = useStoreCategories();

  return (
    <footer className="store-footer">
      <div className="container">
        <div className="store-footer__top">
          <Logo />
          <p className="store-footer__tagline">
            {SITE.tagline}.
            <br />
            <em>Stitched with care, made to be worn.</em>
          </p>
          <button type="button" className="store-footer__backtop" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            Back to the top <span aria-hidden="true">↑</span>
          </button>
        </div>

        <div className="store-footer__grid">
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

          <div className="store-footer__col">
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
          </div>

          <div className="store-footer__aside">
            <h4>About {SITE.name}</h4>
            <p>{SITE.description}</p>
            <ul className="store-footer__social" aria-label={`${SITE.name} on social media`}>
              {SOCIAL_LINKS.map((s) => (
                <li key={s.label}>
                  <a
                    href={s.href}
                    className="store-footer__social-link"
                    aria-label={s.label}
                    title={s.label}
                    {...(s.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  >
                    <FooterIcon name={s.icon} />
                  </a>
                </li>
              ))}
            </ul>
            <h4 className="store-footer__spaced">Contact</h4>
            <p>
              <Link to="/contact" className="store-footer__support">Contact us · chat with our support team</Link>
            </p>
            <ul className="store-footer__contact">
              <li>
                <FooterIcon name="whatsapp" size={16} />
                <a href={`https://wa.me/${CONTACT.whatsapp.number}`} target="_blank" rel="noopener noreferrer">
                  WhatsApp {CONTACT.whatsapp.display}
                </a>
              </li>
              <li>
                <FooterIcon name="mail" size={16} />
                <a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a>
              </li>
              <li>
                <FooterIcon name="phone" size={16} />
                <a href={CONTACT.phone.href}>{CONTACT.phone.display}</a>
              </li>
              <li>
                <FooterIcon name="clock" size={16} />
                <span>{CONTACT.hours}</span>
              </li>
              <li>
                <FooterIcon name="pin" size={16} />
                <span>{CONTACT.location}</span>
              </li>
            </ul>
          </div>
        </div>

        <div className="store-footer__bottom">
          <p>
            © {new Date().getFullYear()} {SITE.name}. All rights reserved.
          </p>
          <BackendStatus compact />
        </div>
      </div>
    </footer>
  );
}

export default Footer;
