import { Link } from '@tanstack/react-router';
import { SITE } from '../config/site.js';

function About() {
  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">About</p>
          <h1 className="shop-banner__title">About {SITE.name}</h1>
        </div>
      </div>
      <section className="store-section">
        <div className="container about-copy">
          <p className="about-copy__lead">
            {SITE.name} is an online boutique for Pakistani fashion — a place to browse clothing, unstitched fabric and
            accessories, with clear details and prices in Rupees.
          </p>
          <p>
            Every product you see here is managed by the boutique team through the {SITE.name} management system: new
            pieces, categories, stock levels and images are updated directly, so the shop always reflects what is
            available.
          </p>
          <p>
            You can already browse the collection and create an account. Ordering with cash on delivery, order
            tracking and personalised recommendations are being added step by step.
          </p>
          <div className="about-copy__actions">
            <Link to="/shop" className="btn btn--primary">
              Browse the shop
            </Link>
            <Link to="/register" className="btn btn--ghost">
              Create an account
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

export default About;
