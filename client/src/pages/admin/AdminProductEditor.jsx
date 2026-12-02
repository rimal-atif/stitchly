import { useMemo } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import Icon from '../../components/admin/Icon.jsx';
import ProductForm from '../../components/admin/ProductForm.jsx';
import { getCategories, getErrorMessage, getProduct } from '../../services/api.js';
import { useSaveProductMutation } from '../../hooks/useAdminMutations.js';
import { buildCategoryLabels } from '../../utils/format.js';

// Used for both /admin/products/new and /admin/products/:id/edit
function AdminProductEditor() {
  const { id } = useParams({ strict: false });
  const isEdit = Boolean(id);
  const navigate = useNavigate();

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

  // Create / update via a TanStack Query mutation. ProductForm awaits this function: it disables the
  // submit button while saving and, if the server refuses, shows the errors and keeps everything typed.
  const saveMutation = useSaveProductMutation();
  const handleSubmit = async (formData) => {
    const res = await saveMutation.mutateAsync({ id, formData });
    if (isEdit) {
      // The saved product is already in the cache, so the details page shows it straight away
      navigate({ to: `/admin/products/${id}`, state: { flash: `"${res.product.name}" was updated.` } });
    } else {
      navigate({ to: '/admin/products', state: { flash: `"${res.product.name}" was added.` } });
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
