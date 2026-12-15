import Product, { PRODUCT_TYPES } from '../models/Product.js';
import Category from '../models/Category.js';
import Review from '../models/Review.js';
import WishlistItem from '../models/WishlistItem.js';
import Cart from '../models/Cart.js';
import { PRODUCT_ATTRIBUTE_OPTIONS } from '../config/productAttributes.js';
import { MAX_PRODUCT_IMAGES } from '../config/uploads.js';
import ApiError from '../utils/ApiError.js';
import { deleteUploadedFiles } from '../utils/fileStorage.js';
import { escapeRegex, toStringList, validateProductInput } from '../utils/validators.js';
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

/**
 * Edits a product. body.existingImages = JSON list of current image paths to keep (in display order); new files are
 * appended. body.stock / body.expectedStock: see saveProductWithStock — an untouched stock field never writes stock.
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
    const removed = before.images.filter((img) => !keep.includes(img));
    product.set({ ...data, images });
    await auditFailures(entryFor('product.updated', admin, before), () => saveProductWithStock(product, admin, body));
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

export const setProductStatus = async (id, admin, isActive) => {
  if (typeof isActive !== 'boolean') {
    throw new ApiError(400, 'isActive must be true or false', { isActive: 'isActive must be true or false' });
  }
  await auditFailures(entryFor('product.status_changed', admin, { _id: id }), async () => {
    const before = await Product.findByIdAndUpdate(id, { isActive }, { returnDocument: 'before' }).select('name isActive').lean();
    if (!before) throw new ApiError(404, 'Product not found');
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
