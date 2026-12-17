import Product, { PRODUCT_TYPES } from '../models/Product.js';
import Category from '../models/Category.js';
import Review from '../models/Review.js';
import WishlistItem from '../models/WishlistItem.js';
import Cart from '../models/Cart.js';
import { PRODUCT_ATTRIBUTE_OPTIONS } from '../config/productAttributes.js';
import { MAX_PRODUCT_IMAGES } from '../config/uploads.js';
import ApiError from '../utils/ApiError.js';
import { deleteUploadedFiles } from '../utils/fileStorage.js';
import { escapeRegex, toStringList, validatePriceInput, validateProductInput } from '../utils/validators.js';
import { sellingPrice } from '../utils/pricing.js';
import { priceVersion, productStatusVersion, sameVersion } from './fieldVersions.js';
import { LOW_STOCK_THRESHOLD } from './catalogService.js';
import { saveProductWithStock, setProductStock } from './inventoryService.js';
import { audit, actorOf, auditFailures, changesBetween, describeChanges } from './auditService.js';

/*
 * Admin product management, independent of Express. Every function that changes something takes the signed-in admin
 * and writes one audit record. The stock of an existing product is only ever changed by services/inventoryService.js.
 */

const SORT_OPTIONS = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  price_asc: { price: 1, createdAt: -1 },
  price_desc: { price: -1, createdAt: -1 },
  name_asc: { name: 1 },
  stock_asc: { stock: 1, createdAt: -1 },
};

// Validates the body, checks the category exists, and throws a 400 with field errors if anything is wrong
const parseProduct = async (body) => {
  const { errors, data } = validateProductInput(body, PRODUCT_TYPES, PRODUCT_ATTRIBUTE_OPTIONS);
  if (!errors.category && data.category && !(await Category.exists({ _id: data.category }))) {
    errors.category = 'Selected category does not exist';
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);
  return data;
};

/** Admin product list. query: { search, category, status, stock, featured, sort, page, limit } */
export const listProducts = async (query = {}) => {
  const { search = '', category, status, stock, sort = 'newest' } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));

  const filter = {};
  if (search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: regex }, { description: regex }, { fabric: regex }];
  }
  if (category) {
    if (!/^[a-f\d]{24}$/i.test(category)) throw new ApiError(400, 'Invalid category filter');
    filter.category = category;
  }
  if (status === 'active') filter.isActive = true;
  if (status === 'inactive') filter.isActive = false;
  if (stock === 'in') filter.stock = { $gt: 0 };
  if (stock === 'low') filter.stock = { $gt: 0, $lte: LOW_STOCK_THRESHOLD };
  if (stock === 'out') filter.stock = 0;
  if (query.featured === 'true') filter.isFeatured = true;

  const [products, total] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name isActive')
      .sort(SORT_OPTIONS[sort] || SORT_OPTIONS.newest)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  return {
    products,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  };
};

/** Options used by the product form */
export const productMeta = () => ({
  productTypes: PRODUCT_TYPES,
  ...PRODUCT_ATTRIBUTE_OPTIONS, // occasions, seasons, styles
  maxImages: MAX_PRODUCT_IMAGES,
  lowStockThreshold: LOW_STOCK_THRESHOLD,
});

export const getProductById = async (id) => {
  const product = await Product.findById(id).populate({
    path: 'category',
    select: 'name isActive parentCategory',
    populate: { path: 'parentCategory', select: 'name' },
  });
  if (!product) throw new ApiError(404, 'Product not found');
  return product;
};

const withCategory = async (id) => {
  const product = await Product.findById(id).populate('category', 'name isActive');
  if (!product) throw new ApiError(404, 'Product not found');
  return product;
};

const entryFor = (action, admin, product) => ({
  action,
  actor: actorOf(admin),
  targetType: 'product',
  targetId: product?._id || '',
  targetLabel: product?.name || '',
});

// Stock is not listed: a stock change has its own audit record (inventory.stock_changed)
const AUDITED_FIELDS = ['name', 'description', 'category', 'productType', 'price', 'salePrice', 'sizes', 'colors', 'fabric', 'occasions', 'seasons', 'styles', 'isFeatured', 'isNewArrival', 'isActive'];
const snapshotOf = (p) => ({ price: p.price, salePrice: p.salePrice ?? null, stock: p.stock, isActive: p.isActive });

/** @param images  public paths of the files already uploaded for this product (removed again if the creation fails) */
export const createProduct = async (admin, body, images = []) => {
  try {
    const data = await parseProduct(body);
    return await auditFailures(entryFor('product.created', admin, { name: data.name }), async () => {
      const product = await Product.create({ ...data, images });
      await audit({ ...entryFor('product.created', admin, product), summary: `Created (price Rs ${product.price}, stock ${product.stock})`, details: snapshotOf(product) });
      return product.populate('category', 'name isActive');
    });
  } catch (error) {
    await deleteUploadedFiles(images);
    throw error;
  }
};

// ---------- prices ----------
const rs = (n) => `Rs ${n.toLocaleString('en-US')}`;
const pricesText = ({ price, salePrice }) => (salePrice ? `${rs(price)}, on sale for ${rs(salePrice)}` : `${rs(price)}, no sale price`);
const priceChanged = (product, code = 'PRICE_CHANGED') => {
  const now = priceVersion(product);
  return new ApiError(409, `The price of "${product.name}" is now ${pricesText(now)}. It was changed after you opened it, so nothing was saved. Please reload the product before changing its price.`, {
    code,
    price: `It is now ${pricesText(now)}`, // shown next to the price field
    currentPrice: now.price,
    currentSalePrice: now.salePrice,
  });
};

/** The prices the admin was looking at ('' = no sale price); undefined when the request does not say. */
const asExpectedPrices = ({ expectedPrice, expectedSalePrice }) => {
  if (expectedPrice === undefined && expectedSalePrice === undefined) return undefined;
  const price = Number(expectedPrice);
  const salePrice = Number(expectedSalePrice ?? '');
  if (expectedSalePrice === undefined || !(price > 0) || !Number.isFinite(price) || !(salePrice >= 0) || !Number.isFinite(salePrice)) {
    throw new ApiError(400, 'expectedPrice and expectedSalePrice must be the prices the product was opened with');
  }
  return priceVersion({ price, salePrice });
};

/**
 * The product editor sends the whole form, so its prices can be older than the product's:
 *   prices as the form was opened with   → they are not part of the write, a newer price stays
 *   prices the product already has       → nothing to write either (the same save sent twice)
 *   prices changed by the admin          → saved only while the product still has the prices the form was opened with
 *   no expectedPrice (an old page)       → only accepted when they equal the current prices, otherwise 409
 * @returns the guard for saveProductWithStock, or null when the prices are not written
 */
const guardPrices = (product, data, body) => {
  const wanted = priceVersion(data);
  const current = priceVersion(product);
  const expected = asExpectedPrices(body);
  const rounded = ({ price, salePrice }) => ({ price: Math.round(price), salePrice: salePrice && Math.round(salePrice) });
  if (sameVersion(wanted, current) || (expected && sameVersion(wanted, rounded(expected)))) {
    delete data.price;
    delete data.salePrice;
    return null;
  }
  if (!expected) throw priceChanged(product, 'PRICE_NOT_CONFIRMED');
  if (!sameVersion(expected, current)) throw priceChanged(product);
  return {
    where: { price: product.price, salePrice: product.salePrice ?? null },
    conflict: (fresh) => (sameVersion(priceVersion(fresh), expected) ? null : priceChanged(fresh)),
  };
};

/**
 * Changes only the regular and sale price, in one atomic write (used by the Admin Assistant; the product form saves through updateProduct).
 * @param price, salePrice  whole rupees; leave one out to keep it, salePrice null ends the sale
 * @param expected          priceVersion() of what the admin saw; a different price now → 409 PRICE_CHANGED. Sales and other
 *                          edits do not matter.
 * @returns { before, after } as { price, salePrice }
 */
export const setProductPrice = async (id, admin, { price, salePrice } = {}, { expected } = {}) => {
  if (!expected) throw new ApiError(400, 'The price this change is based on is missing');
  if (price === undefined && salePrice === undefined) throw new ApiError(400, 'Enter a price or a sale price');
  for (const [field, value] of [['price', price], ['salePrice', salePrice]]) {
    if (value !== undefined && !(field === 'salePrice' && value === null) && !Number.isSafeInteger(value)) throw new ApiError(400, 'Prices must be whole numbers', { [field]: 'Must be a whole number' });
  }
  const seen = priceVersion(expected);
  return auditFailures(entryFor('product.price_changed', admin, { _id: id }), async () => {
    const current = await Product.findById(id).select('name price salePrice').lean();
    if (!current) throw new ApiError(404, 'Product not found');
    if (!sameVersion(priceVersion(current), seen)) throw priceChanged(current);

    const wanted = { price: price ?? seen.price, salePrice: salePrice === undefined ? seen.salePrice : salePrice };
    const { errors, data } = validatePriceInput({ price: wanted.price, salePrice: wanted.salePrice ?? '' });
    if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
    if (sameVersion(priceVersion(data), seen)) return { before: seen, after: seen };

    const saved = await Product.findOneAndUpdate(
      { _id: id, price: current.price, salePrice: current.salePrice ?? null },
      { $set: { ...data, sellingPrice: sellingPrice(data) } },
      { returnDocument: 'before' }
    ).select('name').lean();
    if (!saved) {
      const fresh = await Product.findById(id).select('name price salePrice').lean();
      if (!fresh) throw new ApiError(404, 'Product not found');
      throw priceChanged(fresh);
    }
    const changes = changesBetween(seen, data, ['price', 'salePrice']);
    await audit({ ...entryFor('product.price_changed', admin, { _id: id, name: saved.name }), summary: describeChanges(changes), details: { changes } });
    return { before: seen, after: priceVersion(data) };
  });
};

/**
 * Edits a product. body.existingImages = JSON list of current image paths to keep (in display order); new files are
 * appended. body.stock / body.expectedStock: see saveProductWithStock — an untouched stock field never writes stock.
 * body.expectedPrice / body.expectedSalePrice: the same for the prices, see guardPrices.
 */
export const updateProduct = async (id, admin, body, uploaded = []) => {
  let saved = false;
  try {
    const product = await Product.findById(id);
    if (!product) throw new ApiError(404, 'Product not found');
    const data = await parseProduct(body);
    delete data.stock; // only inventoryService may write it

    // Only images that already belong to this product can be kept (prevents pointing at other files)
    const keep = toStringList(body.existingImages).filter((img) => product.images.includes(img));
    const images = [...keep, ...uploaded];
    if (images.length > MAX_PRODUCT_IMAGES) {
      throw new ApiError(400, `A product can have at most ${MAX_PRODUCT_IMAGES} images`, {
        images: `Remove some images — the maximum is ${MAX_PRODUCT_IMAGES}`,
      });
    }

    const before = product.toObject();
    let guard = null;
    await auditFailures(entryFor('product.updated', admin, before), async () => { guard = guardPrices(product, data, body); });
    const removed = before.images.filter((img) => !keep.includes(img));
    product.set({ ...data, images });
    await auditFailures(entryFor('product.updated', admin, before), () => saveProductWithStock(product, admin, body, guard));
    saved = true;

    const changes = changesBetween(before, product.toObject(), AUDITED_FIELDS, { opaque: ['description'] });
    if (before.images.join() !== images.join()) changes.push({ field: 'images', changed: true });
    if (changes.length) await audit({ ...entryFor('product.updated', admin, product), summary: describeChanges(changes), details: { changes } });
    await deleteUploadedFiles(removed);
    return await withCategory(id); // read again, so the answer shows the real stock
  } catch (error) {
    if (!saved) await deleteUploadedFiles(uploaded);
    throw error;
  }
};

/** expected (optional): productStatusVersion() the decision was based on; refused (409) when the status is different now. */
export const setProductStatus = async (id, admin, isActive, { expected } = {}) => {
  if (typeof isActive !== 'boolean') {
    throw new ApiError(400, 'isActive must be true or false', { isActive: 'isActive must be true or false' });
  }
  await auditFailures(entryFor('product.status_changed', admin, { _id: id }), async () => {
    const before = await Product.findOneAndUpdate({ _id: id, ...(expected ? productStatusVersion(expected) : {}) }, { isActive }, { returnDocument: 'before' }).select('name isActive').lean();
    if (!before) {
      const current = expected && (await Product.findById(id).select('name isActive').lean());
      if (!current) throw new ApiError(404, 'Product not found');
      throw new ApiError(409, `"${current.name}" is now ${current.isActive ? 'active' : 'inactive'}; it was changed meanwhile. Please check and try again.`, { code: 'PRODUCT_STATUS_CHANGED' });
    }
    if (before.isActive !== isActive) {
      await audit({
        ...entryFor('product.status_changed', admin, before),
        summary: isActive ? 'Activated' : 'Deactivated',
        details: { changes: [{ field: 'isActive', from: before.isActive, to: isActive }] },
      });
    }
  });
  return withCategory(id);
};

/** The product page's stock box: the same safe operation as the inventory screen, with the full product returned. */
export const updateProductStock = async (id, admin, { stock, expectedStock } = {}) => {
  await setProductStock(id, admin, { stock, expectedStock, source: 'product_page' });
  return withCategory(id);
};

/** Deletes the product, everything that pointed at it and its image files. Past orders keep their own snapshot. */
export const deleteProduct = async (id, admin) => {
  const product = await Product.findById(id);
  if (!product) throw new ApiError(404, 'Product not found');
  await auditFailures(entryFor('product.deleted', admin, product), async () => {
    const { deletedCount } = await Product.deleteOne({ _id: product._id });
    if (!deletedCount) throw new ApiError(404, 'Product not found'); // another request deleted it a moment ago
    await audit({ ...entryFor('product.deleted', admin, product), summary: `Deleted (price Rs ${product.price}, stock ${product.stock})`, details: snapshotOf(product) });
  });
  // Remove everything that pointed at this product
  await Promise.all([
    Review.deleteMany({ product: product._id }),
    WishlistItem.deleteMany({ product: product._id }),
    Cart.updateMany({ 'items.product': product._id }, { $pull: { items: { product: product._id } } }),
    deleteUploadedFiles(product.images),
  ]);
  return product;
};
