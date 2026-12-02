import { Link } from '@tanstack/react-router';
import { imageUrl } from '../../services/api.js';

// Category card used on the homepage and the Categories page
function CategoryTile({ category, showSubcategories = false }) {
  return (
    <article className="category-tile">
      <Link to="/shop" search={{ category: category._id }} className="category-tile__link">
        <span className="category-tile__media">
          {category.image ? (
            <img src={imageUrl(category.image)} alt="" loading="lazy" />
          ) : (
            <span className="category-tile__monogram" aria-hidden="true">
              {category.name.charAt(0)}
            </span>
          )}
        </span>
        <span className="category-tile__text">
          <span className="category-tile__name">{category.name}</span>
          <span className="category-tile__count">
            {category.productCount} {category.productCount === 1 ? 'piece' : 'pieces'}
          </span>
        </span>
      </Link>
      {showSubcategories && category.subcategories?.length > 0 && (
        <div className="category-tile__subs">
          {category.subcategories.map((s) => (
            <Link key={s._id} to="/shop" search={{ category: s._id }} className="pill">
              {s.name}
            </Link>
          ))}
        </div>
      )}
      {showSubcategories && category.description && <p className="category-tile__desc">{category.description}</p>}
    </article>
  );
}

export default CategoryTile;
