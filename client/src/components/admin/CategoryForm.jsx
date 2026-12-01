import { useMemo, useState } from 'react';
import ImageUploader from './ImageUploader.jsx';
import Toggle from './Toggle.jsx';
import { getErrorMessage, getFieldErrors } from '../../services/api.js';

// IDs of a category and all categories below it (they cannot be chosen as its parent)
const descendantsOf = (id, categories) => {
  const result = new Set([id]);
  let added = true;
  while (added) {
    added = false;
    categories.forEach((c) => {
      const parentId = c.parentCategory?._id || c.parentCategory;
      if (parentId && result.has(parentId) && !result.has(c._id)) {
        result.add(c._id);
        added = true;
      }
    });
  }
  return result;
};

/**
 * Add / edit category form (shown inside a modal). Calls `onSubmit(formData)`.
 */
function CategoryForm({ category, categories, onSubmit, onCancel }) {
  const [form, setForm] = useState({
    name: category?.name || '',
    description: category?.description || '',
    parentCategory: category?.parentCategory?._id || category?.parentCategory || '',
    isActive: category?.isActive ?? true,
  });
  const [images, setImages] = useState(category?.image ? [{ kind: 'existing', path: category.image }] : []);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const parentOptions = useMemo(() => {
    const blocked = category ? descendantsOf(category._id, categories) : new Set();
    return categories.filter((c) => !blocked.has(c._id));
  }, [category, categories]);

  const set = (name, value) => {
    setForm((f) => ({ ...f, [name]: value }));
    if (errors[name]) setErrors((e) => ({ ...e, [name]: undefined }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = {};
    const name = form.name.trim();
    if (!name) found.name = 'Category name is required';
    else if (name.length < 2) found.name = 'Category name must be at least 2 characters';
    else if (name.length > 60) found.name = 'Category name cannot exceed 60 characters';
    if (form.description.length > 500) found.description = 'Description cannot exceed 500 characters';
    setErrors(found);
    if (Object.keys(found).length) return;

    const data = new FormData();
    data.append('name', name);
    data.append('description', form.description.trim());
    data.append('parentCategory', form.parentCategory);
    data.append('isActive', String(form.isActive));
    const newImage = images.find((i) => i.kind === 'new');
    if (newImage) data.append('image', newImage.file);
    if (category?.image && images.length === 0) data.append('removeImage', 'true');

    setSaving(true);
    setFormError('');
    try {
      await onSubmit(data);
    } catch (err) {
      setErrors(getFieldErrors(err));
      setFormError(getErrorMessage(err, 'Could not save the category.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="category-form">
      {formError && (
        <div className="form-alert" role="alert">
          {formError}
        </div>
      )}

      <div className={`field ${errors.name ? 'field--error' : ''}`}>
        <label htmlFor="category-name">Category name *</label>
        <input
          id="category-name"
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
          placeholder="e.g. Eastern Wear"
          maxLength={60}
          autoFocus
          aria-invalid={Boolean(errors.name)}
        />
        {errors.name && <p className="field__error">{errors.name}</p>}
      </div>

      <div className={`field ${errors.description ? 'field--error' : ''}`}>
        <label htmlFor="category-description">Description</label>
        <textarea
          id="category-description"
          rows={3}
          value={form.description}
          onChange={(e) => set('description', e.target.value)}
          placeholder="A short description of this category"
        />
        <p className="field__hint">{form.description.length}/500</p>
        {errors.description && <p className="field__error">{errors.description}</p>}
      </div>

      <div className={`field ${errors.parentCategory ? 'field--error' : ''}`}>
        <label htmlFor="category-parent">Parent category</label>
        <select id="category-parent" value={form.parentCategory} onChange={(e) => set('parentCategory', e.target.value)}>
          <option value="">None — this is a main category</option>
          {parentOptions.map((c) => (
            <option key={c._id} value={c._id}>
              {c.label}
            </option>
          ))}
        </select>
        <p className="field__hint">Choose a parent to make this a subcategory (e.g. "Kurtas" under "Eastern Wear").</p>
        {errors.parentCategory && <p className="field__error">{errors.parentCategory}</p>}
      </div>

      <ImageUploader images={images} onChange={setImages} max={1} label="Category image (optional)" error={errors.image} />

      <Toggle
        id="category-active"
        label="Active"
        description="Inactive categories are hidden from customers"
        checked={form.isActive}
        onChange={(v) => set('isActive', v)}
      />

      <div className="modal__actions">
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary btn--sm" disabled={saving}>
          {saving ? 'Saving…' : category ? 'Save changes' : 'Create category'}
        </button>
      </div>
    </form>
  );
}

export default CategoryForm;
