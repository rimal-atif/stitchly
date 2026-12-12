import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCategoryStatusMutation,
  useDeleteCategoryMutation,
  useSaveCategoryMutation,
} from '../../hooks/useAdminMutations.js';
import Icon from '../../components/admin/Icon.jsx';
import Modal from '../../components/admin/Modal.jsx';
import Notice from '../../components/admin/Notice.jsx';
import ConfirmDialog from '../../components/admin/ConfirmDialog.jsx';
import CategoryForm from '../../components/admin/CategoryForm.jsx';
import { ActiveBadge, StockBadge } from '../../components/admin/StatusBadge.jsx';
import { ProductThumb } from '../../components/admin/ProductTable.jsx';
import useDebounce from '../../hooks/useDebounce.js';
import { getCategories, getCategory, getErrorMessage, imageUrl } from '../../services/api.js';
import { buildCategoryLabels, formatPKR } from '../../utils/format.js';

function AdminCategories() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const debouncedSearch = useDebounce(search, 350);

  const queryClient = useQueryClient();
  const [notice, setNotice] = useState(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const [viewingRow, setViewingRow] = useState(null); // the row whose details popup is open

  const [toDelete, setToDelete] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  // Actions (TanStack Query mutations — on success the category lists reload)
  const saveMutation = useSaveCategoryMutation();
  const statusMutation = useCategoryStatusMutation();
  const deleteMutation = useDeleteCategoryMutation();
  const busyId = statusMutation.isPending ? statusMutation.variables?._id : null; // row whose toggle is running
  const deleting = deleteMutation.isPending;

  // Every category (for the parent dropdown + "Parent › Child" labels) — shared cache key with other admin pages
  const allQuery = useQuery({ queryKey: ['admin', 'categories', 'all'], queryFn: () => getCategories() });

  // The filtered list shown in the table. Without filters it is the same list, so no second request is made.
  const params = {};
  if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
  if (status) params.status = status;
  const isFilteredQuery = Object.keys(params).length > 0;
  const filteredQuery = useQuery({
    queryKey: isFilteredQuery ? ['admin', 'categories', params] : ['admin', 'categories', 'all'],
    queryFn: () => getCategories(isFilteredQuery ? params : undefined),
    placeholderData: keepPreviousData,
  });

  const allCategories = useMemo(() => (allQuery.data ? buildCategoryLabels(allQuery.data) : []), [allQuery.data]);
  const categories = useMemo(() => {
    const labels = Object.fromEntries(allCategories.map((c) => [c._id, c.label]));
    return (filteredQuery.data || []).map((c) => ({ ...c, label: labels[c._id] || c.name })).sort((a, b) => a.label.localeCompare(b.label));
  }, [filteredQuery.data, allCategories]);
  const loading = allQuery.isFetching || filteredQuery.isFetching;
  const failedQuery = [allQuery, filteredQuery].find((q) => q.isError && !q.isFetching);
  const loadError = failedQuery ? getErrorMessage(failedQuery.error, 'Could not load categories.') : '';
  const load = () => {
    allQuery.refetch();
    if (isFilteredQuery) filteredQuery.refetch();
  };

  // Category details popup (with its products) — loaded only while the popup is open
  const viewQuery = useQuery({
    queryKey: ['admin', 'category', viewingRow?._id],
    queryFn: () => getCategory(viewingRow._id),
    enabled: Boolean(viewingRow),
  });
  const viewing = viewingRow ? viewQuery.data || { ...viewingRow, products: null, subcategories: null } : null;
  const viewLoading = Boolean(viewingRow) && viewQuery.isPending;
  const setViewing = (value) => setViewingRow(value);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (category) => {
    setEditing(category);
    setFormOpen(true);
  };

  // CategoryForm awaits this: it disables its buttons while saving and, if the server refuses,
  // shows the errors and keeps everything typed. On success the category lists reload.
  const handleSave = async (formData) => {
    const res = await saveMutation.mutateAsync({ id: editing?._id, formData });
    setFormOpen(false);
    setNotice({ type: 'success', message: `"${res.category.name}" was ${editing ? 'updated' : 'created'}.` });
    setEditing(null);
  };

  const handleToggle = (category) => {
    if (statusMutation.isPending) return; // (the mutation itself also ignores repeat clicks)
    statusMutation.mutate(category, {
      onSuccess: (res) =>
        setNotice({ type: 'success', message: `"${category.name}" ${res.category.isActive ? 'activated' : 'deactivated'}.` }),
      onError: (err) => setNotice({ type: 'error', message: getErrorMessage(err) }),
    });
  };

  // Opens the details popup. The popup and this call share one request (same query key). If the
  // category cannot be loaded (after the usual retry), the popup closes again with the reason.
  const openView = async (category) => {
    setViewingRow(category);
    const key = ['admin', 'category', category._id];
    try {
      await queryClient.fetchQuery({ queryKey: key, queryFn: () => getCategory(category._id) });
    } catch (err) {
      setNotice({ type: 'error', message: getErrorMessage(err) });
      queryClient.removeQueries({ queryKey: key }); // try again fresh next time
      setViewingRow((current) => (current?._id === category._id ? null : current));
    }
  };

  const confirmDelete = () => {
    if (deleteMutation.isPending) return;
    setDeleteError('');
    deleteMutation.mutate(toDelete, {
      onSuccess: (res) => {
        setNotice({ type: 'success', message: res.message });
        setToDelete(null);
      },
      onError: (err) => setDeleteError(getErrorMessage(err, 'Could not delete the category.')),
    });
  };

  const isFiltered = Boolean(search || status);

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <p className="admin-page-head__eyebrow">Catalogue</p>
          <h1 className="admin-page-head__title">Categories</h1>
          <p className="admin-page-head__lead">
            {allCategories.length} categor{allCategories.length === 1 ? 'y' : 'ies'} · organise collections and subcategories
          </p>
        </div>
        <button type="button" className="btn btn--primary btn--sm btn--solid" onClick={openCreate}>
          <Icon name="plus" size={16} /> Add category
        </button>
      </div>

      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="panel panel--flush">
        <div className="filters">
          <div className="filters__search">
            <Icon name="search" size={18} />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search categories…"
              aria-label="Search categories"
            />
          </div>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="">Any status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          {isFiltered && (
            <button
              type="button"
              className="filters__reset"
              onClick={() => {
                setSearch('');
                setStatus('');
              }}
            >
              Clear
            </button>
          )}
        </div>

        {loadError ? (
          <div className="empty-state">
            <p className="form-alert">{loadError}</p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={load}>
              Try again
            </button>
          </div>
        ) : loading && categories.length === 0 ? (
          <div className="list-loading" role="status">
            <span className="admin-spinner" />
            <p>Loading categories…</p>
          </div>
        ) : categories.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <Icon name="categories" size={28} />
            </span>
            <h2>{isFiltered ? 'No categories match your search' : 'No categories yet'}</h2>
            <p>{isFiltered ? 'Try a different search term.' : 'Create a category, or run the category seed script.'}</p>
            {!isFiltered && (
              <button type="button" className="btn btn--primary btn--sm btn--solid empty-state__action" onClick={openCreate}>
                <Icon name="plus" size={16} /> Add category
              </button>
            )}
          </div>
        ) : (
          <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Description</th>
                  <th>Products</th>
                  <th>Subcategories</th>
                  <th>Status</th>
                  <th className="data-table__actions-head">Actions</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((c) => (
                  <tr key={c._id} className={c.isActive ? '' : 'is-inactive'}>
                    <td data-label="Category">
                      <div className="product-cell">
                        {c.image ? (
                          <img className="thumb thumb--md" src={imageUrl(c.image)} alt="" loading="lazy" />
                        ) : (
                          <span className="thumb thumb--md thumb--empty">
                            <Icon name="categories" size={18} />
                          </span>
                        )}
                        <div>
                          <button type="button" className="product-cell__name link-button" onClick={() => openView(c)}>
                            {c.name}
                          </button>
                          {c.parentCategory && <div className="product-cell__meta">in {c.parentCategory.name}</div>}
                        </div>
                      </div>
                    </td>
                    <td data-label="Description" className="cell-description">
                      {c.description || <span className="muted">—</span>}
                    </td>
                    <td data-label="Products">{c.productCount}</td>
                    <td data-label="Subcategories">{c.subcategoryCount}</td>
                    <td data-label="Status">
                      <ActiveBadge active={c.isActive} />
                    </td>
                    <td data-label="Actions">
                      <div className="row-actions">
                        <button type="button" className="icon-action" title="View" aria-label={`View ${c.name}`} onClick={() => openView(c)}>
                          <Icon name="eye" size={17} />
                        </button>
                        <button type="button" className="icon-action" title="Edit" aria-label={`Edit ${c.name}`} onClick={() => openEdit(c)}>
                          <Icon name="edit" size={17} />
                        </button>
                        <button
                          type="button"
                          className="icon-action"
                          title={c.isActive ? 'Deactivate' : 'Activate'}
                          aria-label={`${c.isActive ? 'Deactivate' : 'Activate'} ${c.name}`}
                          onClick={() => handleToggle(c)}
                          disabled={busyId === c._id}
                        >
                          <Icon name="power" size={17} />
                        </button>
                        <button
                          type="button"
                          className="icon-action icon-action--danger"
                          title="Delete"
                          aria-label={`Delete ${c.name}`}
                          onClick={() => {
                            setDeleteError('');
                            setToDelete(c);
                          }}
                        >
                          <Icon name="trash" size={17} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / edit */}
      <Modal open={formOpen} title={editing ? 'Edit category' : 'Add category'} onClose={() => setFormOpen(false)}>
        <CategoryForm
          key={editing?._id || 'new'}
          category={editing}
          categories={allCategories}
          onSubmit={handleSave}
          onCancel={() => setFormOpen(false)}
        />
      </Modal>

      {/* Details */}
      <Modal open={Boolean(viewing)} title={viewing?.name || ''} onClose={() => setViewing(null)} size="lg">
        {viewing && (
          <div className="category-details">
            <div className="category-details__top">
              {viewing.image && <img className="category-details__image" src={imageUrl(viewing.image)} alt={viewing.name} />}
              <div>
                <p>
                  <ActiveBadge active={viewing.isActive} />
                  {viewing.parentCategory && <span className="muted"> · Subcategory of {viewing.parentCategory.name}</span>}
                </p>
                <p className="description-text">{viewing.description || <span className="muted">No description.</span>}</p>
                {viewing.subcategories?.length > 0 && (
                  <p className="chip-list">
                    <span className="muted">Subcategories: </span>
                    {viewing.subcategories.map((s) => (
                      <span key={s._id} className="chip chip--static">
                        {s.name}
                      </span>
                    ))}
                  </p>
                )}
              </div>
            </div>

            <h3 className="category-details__heading">
              Products in this category {viewing.productCount !== undefined && <span className="muted">({viewing.productCount})</span>}
            </h3>
            {viewLoading ? (
              <div className="list-loading">
                <span className="admin-spinner" />
              </div>
            ) : viewing.products?.length ? (
              <>
                <ul className="mini-products">
                  {viewing.products.map((p) => (
                    <li key={p._id}>
                      <ProductThumb product={p} size="sm" />
                      <Link to={`/admin/products/${p._id}`}>{p.name}</Link>
                      <span>{formatPKR(p.price)}</span>
                      <StockBadge stock={p.stock} />
                      {!p.isActive && <small className="muted">Inactive</small>}
                    </li>
                  ))}
                </ul>
                {viewing.productCount > viewing.products.length && (
                  <Link to="/admin/products" search={{ category: viewing._id }} className="text-link">
                    View all {viewing.productCount} products →
                  </Link>
                )}
              </>
            ) : (
              <p className="muted">No products in this category yet.</p>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete category?"
        message={
          toDelete && (
            <>
              <strong>{toDelete.name}</strong> will be permanently deleted. Categories that still contain products or
              subcategories cannot be deleted.
            </>
          )
        }
        loading={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

export default AdminCategories;
