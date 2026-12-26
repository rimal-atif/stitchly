import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { BRAND_BAND_PRODUCTS, HERO_PRODUCTS, SITE } from '../config/site.js';
import { getStoreProduct, getStoreProducts, imageUrl } from '../services/api.js';
import { formatPKR } from '../utils/format.js';
import linkTo from '../utils/linkTo.js';
import useStoreCategories from '../hooks/useStoreCategories.js';
import ProductGrid from '../components/store/ProductGrid.jsx';
import CategoryTile from '../components/store/CategoryTile.jsx';

const NO_PRODUCTS = [];

// Loads a product list from the public API (featured, new arrivals, ...) through TanStack Query.
// The params are part of the query key, so each list is cached separately.
function useProducts(params) {
  const { data, isPending, isError } = useQuery({
    queryKey: ['store', 'products', params],
    queryFn: () => getStoreProducts(params),
  });
  return {
    products: data?.products || NO_PRODUCTS,
    loading: isPending,
    error: isError ? 'Could not load products.' : '',
  };
}

// Hero photographs: for each slot, the first listed product that is still active in the store (never the same
// product twice). A missing product is skipped; if a slot has none left it stays a plain chocolate panel.
// A new installation has none of these products at all: it shows its own featured products instead.
async function loadProductSlots(config) {
  const used = new Set();
  const slots = [];
  for (const slot of config) {
    let product = null;
    for (const id of slot.ids) {
      if (used.has(id)) continue;
      try {
        const p = await getStoreProduct(id);
        if (p?.images?.length) { product = p; used.add(id); break; }
      } catch {
        // inactive or removed product: try the next one
      }
    }
    slots.push({ label: slot.label, product });
  }
  if (slots.every((slot) => !slot.product)) {
    const { products = [] } = await getStoreProducts({ featured: 'true', limit: slots.length }).catch(() => ({}));
    return slots.map((slot, i) => (products[i]?.images?.length ? { label: 'Featured', product: products[i] } : slot));
  }
  return slots;
}

function HeroPhoto({ slot, main }) {
  const p = slot?.product;
  if (!p) return <figure className={main ? 'hero-store__main' : 'hero-store__small'} aria-hidden="true" />;
  const price = p.sellingPrice ?? p.salePrice ?? p.price;
  return (
    <figure className={main ? 'hero-store__main' : 'hero-store__small'}>
      <Link to={`/products/${p._id}`} className="hero-store__photo">
        <img
          src={imageUrl(p.images[0])}
          alt={p.name}
          fetchPriority={main ? 'high' : undefined}
          decoding="async"
        />
        <figcaption className="hero-store__caption">
          <span className="hero-store__caption-label">{slot.label}</span>
          <span className="hero-store__caption-name">{p.name}</span>
          <span className="hero-store__caption-price">{formatPKR(price)}</span>
        </figcaption>
      </Link>
    </figure>
  );
}

// Photograph in the "About" band (links to its product; a plain panel while loading or if no product is left)
function BandPhoto({ slot, className }) {
  const p = slot?.product;
  if (!p) return <span className={`brand-band__photo ${className}`} aria-hidden="true" />;
  return (
    <Link to={`/products/${p._id}`} className={`brand-band__photo ${className}`} aria-label={p.name}>
      <img src={imageUrl(p.images[0])} alt="" loading="lazy" decoding="async" />
    </Link>
  );
}

function SectionHead({ eyebrow, title, link, linkLabel }) {
  return (
    <div className="section-head">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="section-head__title">{title}</h2>
      </div>
      {link && (
        <Link {...linkTo(link)} className="text-arrow">
          {linkLabel} <span aria-hidden="true">↗</span>
        </Link>
      )}
    </div>
  );
}

// A collection band (Eastern / Western): the newest real products of one top-level category and its
// subcategories. Rendered only when the category exists and has products — never filled with anything else.
function CollectionSection({ category, eyebrow, title, tone }) {
  const { products, loading, error } = useProducts({ category: category._id, sort: 'newest', limit: 4 });
  if (!loading && (error || products.length === 0)) return null;
  return (
    <section className={`store-section${tone === 'white' ? ' store-section--white' : ''}`} aria-label={category.name}>
      <div className="container">
        <SectionHead
          eyebrow={eyebrow}
          title={title}
          link={`/shop?category=${category._id}`}
          linkLabel={`Shop ${category.name.toLowerCase()} (${category.productCount})`}
        />
        <ProductGrid products={products} loading={loading} skeletonCount={4} />
      </div>
    </section>
  );
}

// Top-level collection categories shown as their own homepage bands (matched by name, so a renamed or removed
// category simply hides its band)
const COLLECTIONS = [
  { match: /^eastern/i, eyebrow: 'Eastern collection', title: <>Shalwar kameez, lawn <em>&amp; festive.</em></>, tone: 'plain' },
  { match: /^western/i, eyebrow: 'Western collection', title: <>Dresses, tops <em>&amp; outerwear.</em></>, tone: 'white' },
];

// Words for the scrolling band under the hero (the fabrics and collections the shop carries)
const TICKER_WORDS = ['Everyday lawn', 'Chiffon & organza', 'Festive formals', 'Western wear', 'Unstitched suits', 'Finishing touches'];

function Home() {
  const { categories, loading: catLoading } = useStoreCategories();
  const { data: heroSlots } = useQuery({ queryKey: ['store', 'hero'], queryFn: () => loadProductSlots(HERO_PRODUCTS), staleTime: 5 * 60 * 1000 });
  const { data: bandSlots } = useQuery({ queryKey: ['store', 'brand-band'], queryFn: () => loadProductSlots(BRAND_BAND_PRODUCTS), staleTime: 5 * 60 * 1000 });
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
      <section className="hero-store" aria-labelledby="hero-title">
        <div className="hero-store__panel">
          <p className="hero-store__eyebrow">
            <span className="hero-store__dot" aria-hidden="true" /> New season · Pakistani fashion
          </p>
          <h1 className="hero-store__title" id="hero-title">
            Pakistani fashion,
            <br />
            curated with <em>care.</em>
          </h1>
          <p className="hero-store__text">
            Lawn, chiffon, festive formals and finishing touches from {SITE.name} — chosen for everyday comfort and
            special occasions.
          </p>
          <div className="hero-store__actions">
            <Link to="/shop" className="btn btn--accent">
              Shop the collection <span className="btn__arrow" aria-hidden="true">↗</span>
            </Link>
            <Link to="/shop" search={{ new: 'true' }} className="hero-store__link">
              New arrivals
            </Link>
          </div>
          <p className="hero-store__footnote">
            <span className="hero-store__rule" aria-hidden="true" />
            Cash on Delivery
          </p>
        </div>

        <div className={`hero-store__gallery ${heroSlots ? '' : 'is-loading'}`}>
          <HeroPhoto slot={heroSlots?.[0]} main />
          <div className="hero-store__side">
            <HeroPhoto slot={heroSlots?.[1]} />
            <HeroPhoto slot={heroSlots?.[2]} />
          </div>
          <span className="hero-store__index" aria-hidden="true">
            Nº 01 — The season edit
          </span>
          <span className="hero-store__stamp" aria-hidden="true">
            <span className="hero-store__stamp-small">The</span>
            <strong>Stitchly</strong>
            <span className="hero-store__stamp-small">Edit</span>
          </span>
        </div>
      </section>

      {/* ---------- Scrolling band ---------- */}
      <section className="ticker" aria-label={`${SITE.name} collections`}>
        <div className="ticker__track" aria-hidden="true">
          {[...TICKER_WORDS, ...TICKER_WORDS].map((word, i) => (
            <span key={i} className="ticker__item">
              <span className="ticker__word">{word}</span>
              <span className="ticker__star">✳</span>
            </span>
          ))}
        </div>
      </section>

      {/* ---------- Categories ---------- */}
      <section className="store-section" id="categories">
        <div className="container">
          <SectionHead
            eyebrow="Explore"
            title={
              <>
                Shop by <em>category.</em>
              </>
            }
            link="/categories"
            linkLabel="All categories"
          />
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
            <SectionHead
              eyebrow="Handpicked"
              title={
                <>
                  Featured <em>pieces.</em>
                </>
              }
              link="/shop?featured=true"
              linkLabel="View all"
            />
            <ProductGrid products={featured.products} loading={featured.loading} skeletonCount={4} />
          </div>
        </section>
      )}

      {/* ---------- Eastern / Western collections ---------- */}
      {COLLECTIONS.map((c) => {
        const category = categories.find((cat) => c.match.test(cat.name) && cat.productCount > 0);
        return category ? <CollectionSection key={category._id} category={category} eyebrow={c.eyebrow} title={c.title} tone={c.tone} /> : null;
      })}

      {/* ---------- New arrivals ---------- */}
      <section className="store-section">
        <div className="container">
          <SectionHead
            eyebrow="Just in"
            title={
              showLatestInstead ? (
                <>
                  Latest <em>additions.</em>
                </>
              ) : (
                <>
                  New <em>arrivals.</em>
                </>
              )
            }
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

      {/* ---------- AI Outfit Stylist ---------- */}
      <section className="stylist-cta" aria-labelledby="stylist-cta-title">
        <div className="container stylist-cta__inner">
          <div>
            <p className="eyebrow">New · AI Outfit Stylist</p>
            <h2 id="stylist-cta-title" className="stylist-cta__title">
              Not sure what to wear? <em>Ask our stylist.</em>
            </h2>
            <p className="stylist-cta__text">
              Share the occasion, weather and your budget — get up to three complete looks from pieces in stock today.
            </p>
          </div>
          <Link to="/stylist" className="btn btn--primary">
            Style my look
          </Link>
        </div>
      </section>

      {/* ---------- Brand introduction ---------- */}
      <section className="brand-band">
        <div className="container brand-band__inner">
          <div className="brand-band__copy">
            <p className="eyebrow eyebrow--light">About {SITE.name}</p>
            <h2 className="brand-band__title">
              Pakistani style, from our rack <em>to your door.</em>
            </h2>
            <Link to="/about" className="text-arrow text-arrow--light">
              Our story <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <div className="brand-band__art">
            <BandPhoto slot={bandSlots?.[0]} className="brand-band__round" />
            <p className="brand-band__caption">
              Stitched with care,
              <br />
              made to be <em>worn.</em>
            </p>
          </div>
        </div>
      </section>

      {/* ---------- What shopping with Stitchly means ---------- */}
      <section className="values-strip" aria-label={`Shopping with ${SITE.name}`}>
        <div className="container values-strip__grid">
          <div className="value-card">
            <span className="value-card__number">01 /</span>
            <div>
              <h3>Curated collections</h3>
              <p>Eastern, western and festive wear with bags, footwear and jewellery — organised so you find pieces quickly.</p>
            </div>
            <span className="value-card__glyph" aria-hidden="true">↗</span>
          </div>
          <div className="value-card">
            <span className="value-card__number">02 /</span>
            <div>
              <h3>Clear, honest details</h3>
              <p>Every piece shows its fabric, sizes, colours and stock, with prices in Rupees.</p>
            </div>
            <span className="value-card__glyph" aria-hidden="true">✳</span>
          </div>
          <div className="value-card">
            <span className="value-card__number">03 /</span>
            <div>
              <h3>Simple, safe ordering</h3>
              <p>Pay with Cash on Delivery and follow every order from your account until it reaches you.</p>
            </div>
            <span className="value-card__glyph" aria-hidden="true">∞</span>
          </div>
        </div>
      </section>
    </>
  );
}

export default Home;
