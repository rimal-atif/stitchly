import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Icon from '../../components/admin/Icon.jsx';
import ProductForm from '../../components/admin/ProductForm.jsx';
import { createProduct, getCategories, getErrorMessage, getProduct, updateProduct } from '../../services/api.js';
import { buildCategoryLabels } from '../../utils/format.js';

// Used for both /admin/products/new and /admin/products/:id/edit
function AdminProductEditor() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();

  const [product, setProduct] = useState(null);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([getCategories(), isEdit ? getProduct(id) : Promise.resolve(null)])
      .then(([cats, prod]) => {
        if (cancelled) return;
        setCategories(buildCategoryLabels(cats));
        setProduct(prod);
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err, 'Could not load the product.')))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id, isEdit]);

  const handleSubmit = async (formData) => {
    if (isEdit) {
      const res = await updateProduct(id, formData);
      navigate(`/admin/products/${id}`, { state: { flash: `"${res.product.name}" was updated.` } });
    } else {
      const res = await createProduct(formData);
      navigate('/admin/products', { state: { flash: `"${res.product.name}" was added.` } });
    }
  };

  return (
    <div>
      <Link to={isEdit ? `/admin/products/${id}` : '/admin/products'} className="back-link">
        <Icon name="back" size={16} /> {isEdit ? 'Back to product' : 'Back to products'}
      </Link>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Catalogue</p>
          <h1 className="admin-page-head__title">{isEdit ? 'Edit product' : 'Add product'}</h1>
          {isEdit && product && <p className="admin-page-head__lead">{product.name}</p>}
        </div>
      </div>

      {loading ? (
        <div className="list-loading" role="status">
          <span className="admin-spinner" />
          <p>Loading…</p>
        </div>
      ) : error ? (
        <div className="panel empty-state">
          <p className="form-alert">{error}</p>
          <Link to="/admin/products" className="btn btn--ghost btn--sm">
            Back to products
          </Link>
        </div>
      ) : (
        <ProductForm
          key={product?._id || 'new'}
          product={product}
          categories={categories}
          onSubmit={handleSubmit}
          submitLabel={isEdit ? 'Save changes' : 'Create product'}
        />
      )}
    </div>
  );
}

export default AdminProductEditor;
