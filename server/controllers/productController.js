import Product, { PRODUCT_TYPES } from '../models/Product.js';
import Category from '../models/Category.js';
import { PRODUCT_ATTRIBUTE_OPTIONS } from '../config/productAttributes.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, toStringList, validateProductInput, validateStockInput } from '../utils/validators.js';
import { deleteUploadedFiles, toPublicPath } from '../utils/fileStorage.js';
import { MAX_PRODUCT_IMAGES } from '../config/uploads.js';
import { LOW_STOCK_THRESHOLD } from '../services/catalogService.js';
import { emitEvents, stockAlertEvents } from '../services/automationEvents.js';
import Review from '../models/Review.js';
import WishlistItem from '../models/WishlistItem.js';
import Cart from '../models/Cart.js';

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

// GET /api/admin/products/meta — options used by the product form
export const getProductMeta = (req, res) => {
  res.json({
    success: true,
    productTypes: PRODUCT_TYPES,
    ...PRODUCT_ATTRIBUTE_OPTIONS, // occasions, seasons, styles
    maxImages: MAX_PRODUCT_IMAGES,
    lowStockThreshold: LOW_STOCK_THRESHOLD,
  });
};

// GET /api/admin/products?search=&category=&status=&stock=&sort=&page=&limit=
export const getProducts = async (req, res) => {
  const { search = '', category, status, stock, sort = 'newest' } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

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
  if (req.query.featured === 'true') filter.isFeatured = true;

  const [products, total] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name isActive')
      .sort(SORT_OPTIONS[sort] || SORT_OPTIONS.newest)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  res.json({
    success: true,
    products,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
};

// GET /api/admin/products/:id
export const getProduct = async (req, res) => {
  const product = await Product.findById(req.params.id).populate({
    path: 'category',
    select: 'name isActive parentCategory',
    populate: { path: 'parentCategory', select: 'name' },
  });
  if (!product) throw new ApiError(404, 'Product not found');
  res.json({ success: true, product });
};

// POST /api/admin/products  (multipart: fields + "images" files)
export const createProduct = async (req, res) => {
  const uploaded = (req.files || []).map(toPublicPath);
  try {
    const data = await parseProduct(req.body);
    const product = await Product.create({ ...data, images: uploaded });
    await product.populate('category', 'name isActive');
    res.status(201).json({ success: true, message: 'Product created', product });
  } catch (error) {
    await deleteUploadedFiles(uploaded);
    throw error;
  }
};

// PUT /api/admin/products/:id  (multipart)
// "existingImages" = JSON list of current image paths to keep (in display order); new files are appended.
export const updateProduct = async (req, res) => {
  const uploaded = (req.files || []).map(toPublicPath);
  try {
    const product = await Product.findById(req.params.id);
    if (!product) throw new ApiError(404, 'Product not found');

    const data = await parseProduct(req.body);

    // Only images that already belong to this product can be kept (prevents pointing at other files)
    const keep = toStringList(req.body.existingImages).filter((img) => product.images.includes(img));
    const images = [...keep, ...uploaded];
    if (images.length > MAX_PRODUCT_IMAGES) {
      throw new ApiError(400, `A product can have at most ${MAX_PRODUCT_IMAGES} images`, {
        images: `Remove some images — the maximum is ${MAX_PRODUCT_IMAGES}`,
      });
    }

    const removed = product.images.filter((img) => !keep.includes(img));
    const stockBefore = product.stock;
    product.set({ ...data, images });
    await product.save();
    // Automation: a stock change made in the product editor can cross the low-stock line too
    await emitEvents(stockAlertEvents(product, stockBefore, product.stock));
    await deleteUploadedFiles(removed);

    await product.populate('category', 'name isActive');
    res.json({ success: true, message: 'Product updated', product });
  } catch (error) {
    await deleteUploadedFiles(uploaded);
    throw error;
  }
};

// PATCH /api/admin/products/:id/status  body: { isActive: true|false }
export const setProductStatus = async (req, res) => {
  if (typeof req.body?.isActive !== 'boolean') {
    throw new ApiError(400, 'isActive must be true or false', { isActive: 'isActive must be true or false' });
  }
  const product = await Product.findByIdAndUpdate(
    req.params.id,
    { isActive: req.body.isActive },
    { returnDocument: 'after' }
  ).populate('category', 'name isActive');
  if (!product) throw new ApiError(404, 'Product not found');
  res.json({ success: true, message: `Product ${product.isActive ? 'activated' : 'deactivated'}`, product });
};

// PATCH /api/admin/products/:id/stock  body: { stock: number }
export const updateProductStock = async (req, res) => {
  const { stock, error } = validateStockInput(req.body?.stock);
  if (error) throw new ApiError(400, error, { stock: error });
  // Atomic write that also returns the stock just before it (needed to detect a low-stock crossing)
  const before = await Product.findByIdAndUpdate(req.params.id, { stock }, { returnDocument: 'before' }).select('name stock').lean();
  if (!before) throw new ApiError(404, 'Product not found');
  const product = await Product.findById(req.params.id).populate('category', 'name isActive');
  await emitEvents(stockAlertEvents(before, before.stock, stock));
  res.json({ success: true, message: 'Stock updated', product });
};

// DELETE /api/admin/products/:id  — also removes its image files
export const deleteProduct = async (req, res) => {
  const product = await Product.findById(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');
  await product.deleteOne();
  // Remove everything that pointed at this product
  await Promise.all([
    Review.deleteMany({ product: product._id }),
    WishlistItem.deleteMany({ product: product._id }),
    Cart.updateMany({ 'items.product': product._id }, { $pull: { items: { product: product._id } } }),
    deleteUploadedFiles(product.images),
  ]);
  res.json({ success: true, message: `Product "${product.name}" deleted` });
};
