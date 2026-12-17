import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import ImageUploader from './ImageUploader.jsx';
import TagInput from './TagInput.jsx';
import Toggle from './Toggle.jsx';
import DescriptionGenerator from './DescriptionGenerator.jsx';
import { getErrorMessage, getFieldErrors } from '../../services/api.js';
import {
  COLOR_SUGGESTIONS,
  FABRIC_SUGGESTIONS,
  MAX_PRODUCT_IMAGES,
  PRODUCT_OCCASIONS,
  PRODUCT_SEASONS,
  PRODUCT_STYLES,
  PRODUCT_TYPES,
  SIZE_SUGGESTIONS,
} from '../../config/productOptions.js';

const toFormState = (product) => ({
  name: product?.name || '',
  description: product?.description || '',
  category: product?.category?._id || product?.category || '',
  productType: product?.productType || 'Clothing',
  price: product?.price ?? '',
  salePrice: product?.salePrice ?? '', // empty = not on sale
  occasions: product?.occasions || [],
  seasons: product?.seasons || [],
  styles: product?.styles || [],
  stock: product?.stock ?? 0,
  sizes: product?.sizes || [],
  colors: product?.colors || [],
  fabric: product?.fabric || '',
  isFeatured: product?.isFeatured ?? false,
  isNewArrival: product?.isNewArrival ?? false,
  isActive: product?.isActive ?? true,
});

// Same rules as the backend, so most mistakes are caught before sending
const validate = (form) => {
  const errors = {};
  const name = form.name.trim();
  if (!name) errors.name = 'Product name is required';
  else if (name.length < 2) errors.name = 'Product name must be at least 2 characters';
  else if (name.length > 120) errors.name = 'Product name cannot exceed 120 characters';

  if (form.description.length > 3000) errors.description = 'Description cannot exceed 3000 characters';
  if (!form.category) errors.category = 'Please choose a category';
  if (!PRODUCT_TYPES.includes(form.productType)) errors.productType = 'Choose a valid product type';

  const price = Number(form.price);
  if (form.price === '' || !Number.isFinite(price)) errors.price = 'Price must be a valid number';
  else if (price <= 0) errors.price = 'Price must be greater than 0';

  if (String(form.salePrice).trim() !== '') {
    const sale = Number(form.salePrice);
    if (!Number.isFinite(sale)) errors.salePrice = 'Sale price must be a valid number';
    else if (sale <= 0) errors.salePrice = 'Sale price must be greater than 0';
    else if (!errors.price && sale >= price) errors.salePrice = 'Sale price must be lower than the regular price';
  }

  const stock = Number(form.stock);
  if (form.stock === '' || !Number.isInteger(stock)) errors.stock = 'Stock must be a whole number';
  else if (stock < 0) errors.stock = 'Stock cannot be negative';

  if (form.fabric.length > 60) errors.fabric = 'Fabric cannot exceed 60 characters';
  return errors;
};

// A row of on/off chips for one tag list (occasions, seasons or styles)
function TagChoices({ id, label, hint, options, values, onChange, error }) {
  const toggle = (option) => onChange(values.includes(option) ? values.filter((v) => v !== option) : [...values, option]);
  return (
    <fieldset className={`field tag-choices ${error ? 'field--error' : ''}`} id={id}>
      <legend>{label}</legend>
      <div className="tag-choices__list">
        {options.map((option) => (
          <label key={option} className={`tag-choice ${values.includes(option) ? 'is-on' : ''}`}>
            <input type="checkbox" checked={values.includes(option)} onChange={() => toggle(option)} />
            {option}
          </label>
        ))}
      </div>
      {hint && <p className="field__hint">{hint}</p>}
      {error && <p className="field__error">{error}</p>}
    </fieldset>
  );
}

/**
 * Add / edit product form. Calls `onSubmit(formData)` with multipart FormData.
 */
function ProductForm({ product, categories, onSubmit, submitLabel = 'Save product' }) {
  const [form, setForm] = useState(() => toFormState(product));
  const [openedStock] = useState(product?.stock); // stays the same even if the product is refreshed behind the form
  const [openedPrices] = useState(() => product && { price: product.price, salePrice: product.salePrice ?? '' });
  const [images, setImages] = useState(() => (product?.images || []).map((path) => ({ kind: 'existing', path })));
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState(null); // the server's last refusal
  const alertRef = useRef(null);

  // The message is at the top of a long form and the button at the end, so a refused save brings the message into view
  useEffect(() => {
    if (refusal) alertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [refusal]);

  const set = (name, value) => {
    setForm((f) => ({ ...f, [name]: value }));
    if (errors[name]) setErrors((e) => ({ ...e, [name]: undefined }));
  };

  const field = (name) => ({
    id: `product-${name}`,
    name,
    value: form[name],
    onChange: (e) => set(name, e.target.value),
    'aria-invalid': Boolean(errors[name]),
  });

  const handleSubmit = async (e) => {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) {
      setFormError('Please correct the highlighted fields.');
      document.querySelector('.field--error, [aria-invalid="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const data = new FormData();
    Object.entries(form).forEach(([key, value]) => {
      data.append(key, Array.isArray(value) ? JSON.stringify(value) : typeof value === 'string' ? value.trim() : String(value));
    });
    // The stock this form was opened with: the server only changes the stock if the admin changed it here, and refuses
    // when it moved meanwhile (a sale) — an old number never overwrites the real one
    if (openedStock !== undefined) data.append('expectedStock', String(openedStock));
    // The same for the prices: an untouched price is not written, and a changed one is refused when it moved meanwhile
    if (openedPrices) {
      data.append('expectedPrice', String(openedPrices.price));
      data.append('expectedSalePrice', String(openedPrices.salePrice));
    }
    data.append('existingImages', JSON.stringify(images.filter((i) => i.kind === 'existing').map((i) => i.path)));
    images.filter((i) => i.kind === 'new').forEach((i) => data.append('images', i.file));

    setSaving(true);
    setFormError('');
    try {
      await onSubmit(data);
    } catch (err) {
      setErrors(getFieldErrors(err));
      setFormError(getErrorMessage(err, 'Could not save the product.'));
      setRefusal(err);
      setSaving(false);
    }
  };

  const err = (name) => errors[name] && <p className="field__error">{errors[name]}</p>;
  const cls = (name) => `field ${errors[name] ? 'field--error' : ''}`;

  return (
    <form className="product-form" onSubmit={handleSubmit} noValidate>
      {formError && (
        <div className="form-alert" role="alert" ref={alertRef}>
          {formError}
        </div>
      )}

      <div className="product-form__grid">
        <div className="product-form__main">
          <section className="panel form-section">
            <h2 className="form-section__title">Basic information</h2>
            <div className={cls('name')}>
              <label htmlFor="product-name">Product name *</label>
              <input {...field('name')} placeholder="e.g. Embroidered Lawn 3-Piece" maxLength={120} />
              {err('name')}
            </div>
            <div className={cls('description')}>
              <label htmlFor="product-description">Description</label>
              <textarea {...field('description')} rows={5} placeholder="Design, embroidery, what's included, care instructions…" />
              <p className="field__hint">{form.description.length}/3000</p>
              {err('description')}
              <DescriptionGenerator
                form={form}
                categoryName={(categories.find((c) => c._id === form.category)?.label || '').slice(0, 80)}
                onUse={(text) => set('description', text)}
              />
            </div>
            <div className="form-row">
              <div className={cls('category')}>
                <label htmlFor="product-category">Category *</label>
                <select {...field('category')}>
                  <option value="">Choose a category…</option>
                  {categories.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.label}
                      {c.isActive ? '' : ' (inactive)'}
                    </option>
                  ))}
                </select>
                {categories.length === 0 && (
                  <p className="field__hint">
                    No categories yet — <Link to="/admin/categories">create one first</Link>.
                  </p>
                )}
                {err('category')}
              </div>
              <div className={cls('productType')}>
                <label htmlFor="product-productType">Product type *</label>
                <select {...field('productType')}>
                  {PRODUCT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                {err('productType')}
              </div>
            </div>
          </section>

          <section className="panel form-section">
            <h2 className="form-section__title">Images</h2>
            <ImageUploader images={images} onChange={setImages} max={MAX_PRODUCT_IMAGES} error={errors.images} label="Product photos" />
          </section>

          <section className="panel form-section">
            <h2 className="form-section__title">Variants</h2>
            <TagInput
              id="product-sizes"
              label="Available sizes"
              values={form.sizes}
              onChange={(v) => set('sizes', v)}
              suggestions={SIZE_SUGGESTIONS}
              placeholder="Type a size and press Enter (e.g. M, 38, Free Size)"
              error={errors.sizes}
            />
            <TagInput
              id="product-colors"
              label="Available colours"
              values={form.colors}
              onChange={(v) => set('colors', v)}
              suggestions={COLOR_SUGGESTIONS}
              placeholder="Type a colour and press Enter"
              error={errors.colors}
            />
            <div className={cls('fabric')}>
              <label htmlFor="product-fabric">Fabric</label>
              <input {...field('fabric')} list="fabric-options" placeholder="e.g. Lawn, Chiffon (leave empty if not relevant)" maxLength={60} />
              <datalist id="fabric-options">
                {FABRIC_SUGGESTIONS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
              {err('fabric')}
            </div>
          </section>

          <section className="panel form-section">
            <h2 className="form-section__title">Occasion, season &amp; style</h2>
            <p className="field__hint">Optional tags. They power collections (Wedding, Summer, …) and help the AI Stylist pick the right pieces.</p>
            <TagChoices id="product-occasions" label="Occasions" options={PRODUCT_OCCASIONS} values={form.occasions} onChange={(v) => set('occasions', v)} error={errors.occasions} />
            <TagChoices id="product-seasons" label="Seasons" options={PRODUCT_SEASONS} values={form.seasons} onChange={(v) => set('seasons', v)} error={errors.seasons} />
            <TagChoices id="product-styles" label="Styles" options={PRODUCT_STYLES} values={form.styles} onChange={(v) => set('styles', v)} error={errors.styles} />
          </section>
        </div>

        <aside className="product-form__side">
          <section className="panel form-section">
            <h2 className="form-section__title">Pricing &amp; stock</h2>
            <div className={cls('price')}>
              <label htmlFor="product-price">Price (PKR) *</label>
              <div className="input-prefix">
                <span>Rs</span>
                <input {...field('price')} type="number" min="1" step="1" inputMode="numeric" placeholder="0" />
              </div>
              {err('price')}
            </div>
            <div className={cls('salePrice')}>
              <label htmlFor="product-salePrice">Sale price (PKR)</label>
              <div className="input-prefix">
                <span>Rs</span>
                <input {...field('salePrice')} type="number" min="1" step="1" inputMode="numeric" placeholder="Not on sale" />
              </div>
              <p className="field__hint">Optional. Customers pay this price everywhere (shop, bag, checkout, AI Stylist). Leave empty to end a sale.</p>
              {err('salePrice')}
            </div>
            <div className={cls('stock')}>
              <label htmlFor="product-stock">Stock quantity *</label>
              <input {...field('stock')} type="number" min="0" step="1" inputMode="numeric" />
              {err('stock')}
            </div>
          </section>

          <section className="panel form-section">
            <h2 className="form-section__title">Visibility</h2>
            <Toggle id="product-active" label="Active" description="Visible to customers once the shop opens" checked={form.isActive} onChange={(v) => set('isActive', v)} />
            <Toggle id="product-featured" label="Featured" description="Highlight on the homepage" checked={form.isFeatured} onChange={(v) => set('isFeatured', v)} />
            <Toggle id="product-new" label="New arrival" description="Show in New Arrivals" checked={form.isNewArrival} onChange={(v) => set('isNewArrival', v)} />
          </section>

          <div className="form-actions">
            <button type="submit" className="btn btn--primary btn--block" disabled={saving}>
              {saving ? 'Saving…' : submitLabel}
            </button>
            <Link to="/admin/products" className="btn btn--ghost btn--block">
              Cancel
            </Link>
          </div>
        </aside>
      </div>
    </form>
  );
}

export default ProductForm;
