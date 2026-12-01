import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { HERO_IMAGES, SITE } from '../config/site.js';
import { getStoreProducts } from '../services/api.js';
import useStoreCategories from '../hooks/useStoreCategories.js';
import ProductGrid from '../components/store/ProductGrid.jsx';
import CategoryTile from '../components/store/CategoryTile.jsx';

// Loads a product list from the public API (featured, new arrivals, ...)
function useProducts(params) {
  const [state, setState] = useState({ products: [], loading: true, error: '' });
  const key = JSON.stringify(params);
  useEffect(() => {
    let cancelled = false;
    getStoreProducts(JSON.parse(key))
      .then((data) => !cancelled && setState({ products: data.products, loading: false, error: '' }))
      .catch(() => !cancelled && setState({ products: [], loading: false, error: 'Could not load products.' }));
    return () => {
      cancelled = true;
    };
  }, [key]);
  return state;
}

function SectionHead({ eyebrow, title, link, linkLabel }) {
  return (
    <div className="section-head">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="section-head__title">{title}</h2>
      </div>
      {link && (
        <Link to={link} className="text-arrow">
          {linkLabel} →
        </Link>
      )}
    </div>
  );
}

function Home() {
  const { categories, loading: catLoading } = useStoreCategories();
  const featured = useProducts({ featured: 'true', limit: 8 });
  const newArrivals = useProducts({ newArrival: 'true', limit: 8 });
  const latest = useProducts({ sort: 'newest', limit: 8 });

  // If nothing is marked "new arrival" yet, show the latest products instead (still real data)
  const showLatestInstead = !newArrivals.loading && newArrivals.products.length === 0;
  const arrivals = showLatestInstead ? latest : newArrivals;
  const storeIsEmpty = !latest.loading && latest.products.length === 0;

  // Homepage shows up to 8 categories: ones with an image first, then the fullest ones
  const homeCategories = [...categories]
    .sort((a, b) => Boolean(b.image) - Boolean(a.image) || b.productCount - a.productCount || a.name.localeCompare(b.name))
    .slice(0, 8);

  return (
    <>
      {/* ---------- Hero ---------- */}
      <section className="hero-store">
        <div className="container hero-store__inner">
          <div className="hero-store__copy">
            <p className="eyebrow">New season · Pakistani fashion</p>
            <h1 className="hero-store__title">
              Stitched with care,
              <br />
              <em>made to be worn.</em>
            </h1>
            <p className="hero-store__text">
              Welcome to {SITE.name} — lawn, chiffon, festive formals and finishing touches, chosen for everyday
              comfort and special occasions. All prices in Pakistani Rupees.
            </p>
            <div className="hero-store__actions">
              <Link to="/shop" className="btn btn--primary">
                Shop now
              </Link>
              <Link to="/shop?new=true" className="btn btn--ghost">
                New arrivals
              </Link>
            </div>
          </div>

          <div className="hero-store__gallery">
            <figure className="hero-store__main">
              <img src={HERO_IMAGES.main.src} alt={HERO_IMAGES.main.alt} />
            </figure>
            {HERO_IMAGES.secondary.map((img) => (
              <figure key={img.src} className="hero-store__small">
                <img src={img.src} alt={img.alt} />
              </figure>
            ))}
            <span className="hero-store__stamp" aria-hidden="true">
              All prices in
              <br />
              <strong>Rupees</strong>
            </span>
          </div>
        </div>
      </section>

      {/* ---------- Categories ---------- */}
      <section className="store-section" id="categories">
        <div className="container">
          <SectionHead eyebrow="Explore" title="Shop by category" link="/categories" linkLabel="All categories" />
          {catLoading ? (
            <div className="category-grid">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="category-tile category-tile--skeleton" />
              ))}
            </div>
          ) : categories.length ? (
            <div className="category-grid">
              {homeCategories.map((c) => (
                <CategoryTile key={c._id} category={c} />
              ))}
            </div>
          ) : (
            <p className="store-empty">Categories will appear here soon.</p>
          )}
        </div>
      </section>

      {/* ---------- Featured ---------- */}
      {(featured.loading || featured.products.length > 0) && (
        <section className="store-section store-section--white">
          <div className="container">
            <SectionHead eyebrow="Handpicked" title="Featured pieces" link="/shop?featured=true" linkLabel="View all" />
            <ProductGrid products={featured.products} loading={featured.loading} skeletonCount={4} />
          </div>
        </section>
      )}

      {/* ---------- New arrivals ---------- */}
      <section className="store-section">
        <div className="container">
          <SectionHead
            eyebrow="Just in"
            title={showLatestInstead ? 'Latest additions' : 'New arrivals'}
            link={showLatestInstead ? '/shop' : '/shop?new=true'}
            linkLabel="Shop all"
          />
          {storeIsEmpty ? (
            <div className="store-empty store-empty--panel">
              <h3>Our collection is being stitched together</h3>
              <p>Products will appear here as soon as they are added to the store.</p>
            </div>
          ) : arrivals.error ? (
            <p className="store-empty">{arrivals.error}</p>
          ) : (
            <ProductGrid products={arrivals.products} loading={arrivals.loading} skeletonCount={4} />
          )}
        </div>
      </section>

      {/* ---------- Brand introduction ---------- */}
      <section className="brand-band">
        <div className="container brand-band__inner">
          <div>
            <p className="eyebrow eyebrow--light">About {SITE.name}</p>
            <h2 className="brand-band__title">Pakistani style, from our rack to your door.</h2>
          </div>
          <div className="brand-band__points">
            <div>
              <h3>Curated collections</h3>
              <p>Eastern, western and festive wear alongside bags, footwear and jewellery — organised so you can find pieces quickly.</p>
            </div>
            <div>
              <h3>Clear, honest details</h3>
              <p>Every product shows its fabric, available sizes, colours and stock status, with prices in Rupees.</p>
            </div>
            <div>
              <h3>Simple shopping</h3>
              <p>Create a free account to manage your details now — ordering and delivery tracking are on the way.</p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

export default Home;
