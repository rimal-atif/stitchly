import { useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import ProductForm from '../../components/admin/ProductForm.jsx';
import { createProduct, getCategories, getErrorMessage, getProduct, updateProduct } from '../../services/api.js';
import { buildCategoryLabels } from '../../utils/format.js';
import { refreshAfterAdminChange } from '../../config/queryClient.js';

// Used for both /admin/products/new and /admin/products/:id/edit
function AdminProductEditor() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const categoriesQuery = useQuery({ queryKey: ['admin', 'categories', 'all'], queryFn: () => getCategories() });
  const productQuery = useQuery({
    queryKey: ['admin', 'product', id],
    queryFn: () => getProduct(id),
    enabled: isEdit,
  });

  // The form is filled once from the product, so it waits for a FRESH copy from the server
  // (not an older cached one) before it is shown.
  const productReady = !isEdit || (productQuery.isSuccess && productQuery.isFetchedAfterMount && !productQuery.isFetching);
  const failed = categoriesQuery.isError || (isEdit && productQuery.isError && !productQuery.isFetching);
  const loading = !failed && (categoriesQuery.isPending || !productReady);
  const error = failed ? getErrorMessage(categoriesQuery.error || productQuery.error, 'Could not load the product.') : '';
  const product = isEdit ? productQuery.data || null : null;
  const categories = useMemo(() => (categoriesQuery.data ? buildCategoryLabels(categoriesQuery.data) : []), [categoriesQuery.data]);

  const handleSubmit = async (formData) => {
    if (isEdit) {
      const res = await updateProduct(id, formData);
      refreshAfterAdminChange({ reloadThisPage: false }); // the next page loads fresh data
      navigate(`/admin/products/${id}`, { state: { flash: `"${res.product.name}" was updated.` } });
      // Drop the old copy so the details page shows the saved version straight away (not the old one first)
      queryClient.removeQueries({ queryKey: ['admin', 'product', id] });
    } else {
      const res = await createProduct(formData);
      refreshAfterAdminChange({ reloadThisPage: false }); // the next page loads fresh data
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
