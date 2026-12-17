import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, validateStockInput } from '../utils/validators.js';
import { LOW_STOCK_THRESHOLD } from './catalogService.js';
import { emitEvents, stockAlertEvents } from './automationEvents.js';
import { audit, actorOf, auditFailures } from './auditService.js';

/*
 * Inventory: the stock list and EVERY admin stock change. The inventory screen, the product page's stock box and
 * the product editor all end up here, so there is one set of rules:
 *
 *   - Only whole numbers from 0 to MAX_STOCK.
 *   - A change is a compare-and-set: it applies only while the stock is STILL the number the admin was looking at
 *     (expectedStock). A sale or a restock in between gives a 409 STOCK_CHANGED with the current number; it is
 *     never silently overwritten.
 *   - A change that crosses the low-stock line emits one stock alert event, and is written to the audit log once.
 *
 * (Checkout, order changes and cancellations do not set stock: they add or take units with an atomic $inc.)
 *
 * Stock levels (same rule as the rest of the store):
 *   out of stock = 0,  low stock = 1–LOW_STOCK_THRESHOLD,  in stock = more than LOW_STOCK_THRESHOLD
 */
export const MAX_STOCK = 100000;

const STOCK_FILTERS = {
  in: { $gt: LOW_STOCK_THRESHOLD },
  low: { $gt: 0, $lte: LOW_STOCK_THRESHOLD },
  out: { $lte: 0 },
};

const SORTS = {
  stock_asc: { stock: 1, name: 1 },
  stock_desc: { stock: -1, name: 1 },
  name_asc: { name: 1 },
  name_desc: { name: -1 },
};

const adminStockStatus = (stock) => (stock <= 0 ? 'out' : stock <= LOW_STOCK_THRESHOLD ? 'low' : 'in');

const toInventoryRow = (p) => ({
  _id: p._id,
  name: p.name,
  image: p.images?.[0] || '',
  images: p.images?.slice(0, 1) || [],
  category: p.category ? { _id: p.category._id, name: p.category.name } : null,
  price: p.price,
  salePrice: p.salePrice ?? null,
  stock: p.stock,
  stockStatus: adminStockStatus(p.stock),
  isActive: p.isActive,
  isDemo: p.isDemo,
  updatedAt: p.updatedAt,
});

// Whole-catalogue numbers for the summary cards (one aggregation)
export const getInventorySummary = async () => {
  const [row] = await Product.aggregate([
    {
      $group: {
        _id: null,
        totalProducts: { $sum: 1 },
        totalStock: { $sum: '$stock' },
        lowStock: { $sum: { $cond: [{ $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', LOW_STOCK_THRESHOLD] }] }, 1, 0] } },
        outOfStock: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
      },
    },
  ]);
  return {
    totalProducts: row?.totalProducts || 0,
    totalStock: row?.totalStock || 0,
    lowStock: row?.lowStock || 0,
    outOfStock: row?.outOfStock || 0,
    lowStockThreshold: LOW_STOCK_THRESHOLD,
  };
};

/** One page of the inventory list + whole-catalogue summary. query: { search, category, stock: in|low|out, sort, page, limit } */
export const listInventory = async (query = {}) => {
  const { search = '', category = '', stock = '', sort = 'stock_asc' } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));

  const filter = {};
  const term = String(search).trim().slice(0, 100);
  if (term) filter.name = new RegExp(escapeRegex(term), 'i');
  if (category) {
    if (!mongoose.isValidObjectId(category)) throw new ApiError(400, 'Invalid category filter');
    filter.category = category;
  }
  if (stock) {
    if (!STOCK_FILTERS[stock]) throw new ApiError(400, 'Stock filter must be in, low or out');
    filter.stock = STOCK_FILTERS[stock];
  }
  if (!SORTS[sort]) throw new ApiError(400, `Sort must be one of: ${Object.keys(SORTS).join(', ')}`);

  const [products, total, summary] = await Promise.all([
    Product.find(filter)
      .select('name images category price salePrice stock isActive isDemo updatedAt')
      .populate('category', 'name')
      .sort({ ...SORTS[sort], _id: 1 })
      .collation({ locale: 'en', strength: 2 }) // A–Z ignoring upper/lower case
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
    getInventorySummary(),
  ]);

  return {
    products: products.map(toInventoryRow),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    summary,
  };
};

// ---------------------------------------------------------------- changing stock

const asStock = (value) => {
  const { stock, error } = validateStockInput(value);
  if (error) throw new ApiError(400, error, { stock: error });
  if (stock > MAX_STOCK) throw new ApiError(400, 'Stock cannot exceed 100,000', { stock: 'Stock cannot exceed 100,000' });
  return stock;
};

/** The stock number the admin was looking at; undefined when the request does not say. */
const asExpectedStock = (value) => {
  if (value === undefined || value === null) return undefined;
  const { stock, error } = validateStockInput(value);
  if (error) throw new ApiError(400, 'expectedStock must be a whole number of 0 or more');
  return stock;
};

const stockChanged = (name, currentStock) =>
  new ApiError(409, `The stock of "${name}" changed to ${currentStock} while you were editing (an order or another admin). Please check and try again.`, {
    code: 'STOCK_CHANGED',
    currentStock,
  });

// After a saved change: the alert event (only when the line was crossed) and one audit record (only for a real change)
const afterStockChange = async (product, before, after, admin, source) => {
  await emitEvents(stockAlertEvents(product, before, after));
  if (before === after) return;
  await audit({
    action: 'inventory.stock_changed',
    actor: actorOf(admin),
    targetType: 'product',
    targetId: product._id,
    targetLabel: product.name,
    summary: `Stock: ${before} → ${after}`,
    details: { from: before, to: after, source },
  });
};

/**
 * Sets a product's stock to a new whole number in one atomic write.
 * expectedStock is optional only for API callers that deliberately set an absolute number; every screen sends it.
 * @param source  where the change came from (audit only), e.g. "inventory" or "product_page"
 * @returns { before, after }
 */
export const setProductStock = async (productId, admin, { stock: rawStock, expectedStock: rawExpected, source = 'inventory' } = {}) => {
  const stock = asStock(rawStock);
  const expected = asExpectedStock(rawExpected);
  return auditFailures({ action: 'inventory.stock_changed', actor: actorOf(admin), targetType: 'product', targetId: productId }, async () => {
    // Returns the product as it was just before this write (needed for the audit and to detect a low-stock crossing)
    const before = await Product.findOneAndUpdate(
      { _id: productId, ...(expected === undefined ? {} : { stock: expected }) },
      { $set: { stock } },
      { returnDocument: 'before', runValidators: true }
    )
      .select('name stock')
      .lean();
    if (!before) {
      const current = await Product.findById(productId).select('name stock').lean();
      if (!current) throw new ApiError(404, 'Product not found');
      throw stockChanged(current.name, current.stock);
    }
    await afterStockChange(before, before.stock, stock, admin, source);
    return { before: before.stock, after: stock };
  });
};

/** The inventory screen's version: the updated row and the new summary. */
export const updateInventoryStock = async (productId, admin, { stock, expectedStock } = {}) => {
  await setProductStock(productId, admin, { stock, expectedStock, source: 'inventory' });
  const product = await Product.findById(productId)
    .select('name images category price salePrice stock isActive isDemo updatedAt')
    .populate('category', 'name')
    .lean();
  if (!product) throw new ApiError(404, 'Product not found');
  return { product: toInventoryRow(product), summary: await getInventorySummary() };
};

/**
 * Product editor: saves an edited product document, which may include a stock change, in ONE write.
 *
 * @param product  the loaded Mongoose document with its other fields already set (never its stock)
 * @param stock / expectedStock  form values: the number typed, and the number the form was opened with
 *
 *   stock not sent, or the same as expectedStock  → the stock is not part of the write at all, so units sold while
 *                                                   the form was open stay sold
 *   stock changed by the admin                    → compare-and-set on expectedStock; on a conflict NOTHING is saved
 *   stock sent without expectedStock              → only accepted when it equals the current stock. Otherwise an old
 *                                                   form value cannot be told apart from a real change → 409
 *
 * `guard` (optional) protects other fields in the same write: { where: the values they must still have, conflict: (fresh
 * product) → the error to throw when they do not }.
 */
export const saveProductWithStock = async (product, admin, { stock: rawStock, expectedStock: rawExpected } = {}, guard = null) => {
  const given = rawStock !== undefined && rawStock !== null && String(rawStock).trim() !== '';
  const stock = given ? validateStockInput(rawStock).stock : undefined;
  const expected = asExpectedStock(rawExpected);
  const current = product.stock;
  const changing = given && stock !== (expected ?? current);

  if (changing) {
    asStock(rawStock);
    if (expected === undefined) {
      throw new ApiError(409, `The stock of "${product.name}" is now ${current}. Please reload the product before changing its stock.`, {
        code: 'STOCK_NOT_CONFIRMED',
        currentStock: current,
      });
    }
    if (expected !== current) throw stockChanged(product.name, current);
    product.stock = stock;
  }
  // The write itself applies only while the stock (and whatever is guarded) is still what the admin saw
  if (changing || guard) product.$where = { ...guard?.where, ...(changing ? { stock: expected } : {}) };
  try {
    await product.save();
  } catch (err) {
    if (!['DocumentNotFoundError', 'VersionError'].includes(err?.name)) throw err;
    const fresh = await Product.findById(product._id).select('name stock price salePrice').lean();
    if (!fresh) throw new ApiError(404, 'Product not found');
    const conflict = guard?.conflict(fresh);
    if (conflict) throw conflict;
    if (changing && fresh.stock !== expected) throw stockChanged(fresh.name, fresh.stock);
    throw new ApiError(409, `"${fresh.name}" was just changed by someone else. Please reload it and try again.`, { code: 'PRODUCT_CHANGED' });
  } finally {
    product.$where = undefined;
  }
  if (changing) await afterStockChange(product, expected, stock, admin, 'product_editor');
};
