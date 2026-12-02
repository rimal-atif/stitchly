import { Link } from '@tanstack/react-router';

function NotFound() {
  return (
    <section className="section placeholder">
      <div className="container">
        <p className="eyebrow eyebrow--center">404</p>
        <h1 className="section__title">Page not found</h1>
        <Link to="/" className="btn btn--primary">
          Return Home
        </Link>
      </div>
    </section>
  );
}

export default NotFound;
