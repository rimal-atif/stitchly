import { Link } from '@tanstack/react-router';
import CategoryTile from '../components/store/CategoryTile.jsx';
import useStoreCategories from '../hooks/useStoreCategories.js';

// /categories — every active category (with its subcategories) from MongoDB
function Categories() {
  const { categories, loading, error } = useStoreCategories();

  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Browse</p>
          <h1 className="shop-banner__title">Categories</h1>
          <p className="shop-banner__text">Find exactly what you are looking for — choose a category to see its pieces.</p>
        </div>
      </div>

      <section className="store-section">
        <div className="container">
          {loading ? (
            <div className="category-grid category-grid--large">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="category-tile category-tile--skeleton" />
              ))}
            </div>
          ) : error ? (
            <div className="store-empty store-empty--panel">
              <h3>Categories could not be loaded</h3>
              <p>{error}</p>
            </div>
          ) : categories.length === 0 ? (
            <div className="store-empty store-empty--panel">
              <h3>No categories yet</h3>
              <p>Categories will appear here once they are added.</p>
              <Link to="/shop" className="btn btn--ghost">
                Browse the shop
              </Link>
            </div>
          ) : (
            <div className="category-grid category-grid--large">
              {categories.map((c) => (
                <CategoryTile key={c._id} category={c} showSubcategories />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default Categories;
