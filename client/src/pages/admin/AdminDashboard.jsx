import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { getDashboardStats, getErrorMessage } from '../../services/api.js';
import Icon from '../../components/admin/Icon.jsx';

const CARDS = [
  { key: 'products', label: 'Total Products', icon: 'products', to: '/admin/products' },
  { key: 'categories', label: 'Total Categories', icon: 'categories', to: '/admin/categories' },
  { key: 'orders', label: 'Total Orders', icon: 'orders', to: '/admin/orders' },
  { key: 'customers', label: 'Total Customers', icon: 'customers', to: '/admin/customers' },
];

const greeting = () => {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
};

function AdminDashboard() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setStats(await getDashboardStats());
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load dashboard statistics.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const firstName = user?.name?.split(' ')[0] || 'Admin';
  const today = new Date().toLocaleDateString('en-PK', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="dashboard">
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">{today}</p>
          <h1 className="admin-page-head__title">
            {greeting()}, {firstName}
          </h1>
          <p className="admin-page-head__lead">Here is an overview of your boutique.</p>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={loadStats} disabled={loading}>
          <Icon name="refresh" size={16} />
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="form-alert" role="alert">
          {error}
        </div>
      )}

      <section className="stat-grid" aria-busy={loading}>
        {CARDS.map((card) => (
          <Link key={card.key} to={card.to} className="stat-card">
            <div className="stat-card__top">
              <p className="stat-card__label">{card.label}</p>
              <span className="stat-card__icon">
                <Icon name={card.icon} />
              </span>
            </div>
            <p className="stat-card__value">
              {loading && !stats ? <span className="skeleton" /> : (stats?.[card.key] ?? '—').toLocaleString()}
            </p>
            <p className="stat-card__note">Live from database</p>
          </Link>
        ))}
      </section>

      <section className="dash-panels">
        <article className="panel">
          <h2 className="panel__title">Getting started</h2>
          <p className="panel__lead">Set up your store in this order as each section becomes available.</p>
          <ol className="steps">
            <li>
              <span>1</span>
              <div>
                <strong>Create categories</strong>
                <p>Organise collections such as clothing, bags, footwear and jewelry.</p>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <strong>Add products</strong>
                <p>Upload images, sizes, colours, fabric, stock and prices in PKR.</p>
              </div>
            </li>
            <li>
              <span>3</span>
              <div>
                <strong>Receive orders</strong>
                <p>Track orders from Pending to Delivered with Cash on Delivery.</p>
              </div>
            </li>
          </ol>
        </article>

        <article className="panel">
          <h2 className="panel__title">Account</h2>
          <dl className="details">
            <div>
              <dt>Name</dt>
              <dd>{user?.name}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{user?.email}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>
                <span className="badge">{user?.role}</span>
              </dd>
            </div>
            <div>
              <dt>Reviews</dt>
              <dd>{stats ? stats.reviews.toLocaleString() : '—'}</dd>
            </div>
          </dl>
        </article>
      </section>
    </div>
  );
}

export default AdminDashboard;
