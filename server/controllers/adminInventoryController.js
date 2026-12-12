import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, validateStockInput } from '../utils/validators.js';
import { LOW_STOCK_THRESHOLD } from '../services/catalogService.js';
import { emitEvents, stockAlertEvents } from '../services/automationEvents.js';

/*
 * Inventory — mounted at /api/admin/inventory (admin token required, see adminRoutes.js).
 *
 * Stock levels (same rule as the rest of the store):
 *   out of stock = 0,  low stock = 1–LOW_STOCK_THRESHOLD,  in stock = more than LOW_STOCK_THRESHOLD
 */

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

export const stockStatus = (stock) => (stock <= 0 ? 'out' : stock <= LOW_STOCK_THRESHOLD ? 'low' : 'in');

const toRow = (p) => ({
  _id: p._id,
  name: p.name,
  image: p.images?.[0] || '',
  images: p.images?.slice(0, 1) || [],
  category: p.category ? { _id: p.category._id, name: p.category.name } : null,
  price: p.price,
  salePrice: p.salePrice ?? null,
  stock: p.stock,
  stockStatus: stockStatus(p.stock),
  isActive: p.isActive,
  isDemo: p.isDemo,
  updatedAt: p.updatedAt,
});

// Whole-catalogue numbers for the summary cards (one aggregation)
const getSummary = async () => {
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

// GET /api/admin/inventory?search=&category=&stock=in|low|out&sort=&page=&limit=
export const getInventory = async (req, res) => {
  const { search = '', category = '', stock = '', sort = 'stock_asc' } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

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
    getSummary(),
  ]);

  res.json({
    success: true,
    products: products.map(toRow),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    summary,
  });
};

/**
 * PATCH /api/admin/inventory/:id/stock   body: { stock, expectedStock? }
 *
 * Sets the stock to a new whole number (0 or more).
 * expectedStock is the number the admin was looking at. The update only applies if the stock
 * is STILL that number — so a sale (checkout) or a cancellation restock that happened in the
 * meantime is never silently overwritten. If it changed, the admin gets a 409 with the latest value.
 */
export const updateInventoryStock = async (req, res) => {
  const { stock, error } = validateStockInput(req.body?.stock);
  if (error) throw new ApiError(400, error, { stock: error });
  if (stock > 100000) throw new ApiError(400, 'Stock cannot exceed 100,000', { stock: 'Stock cannot exceed 100,000' });

  const condition = { _id: req.params.id };
  const expected = req.body?.expectedStock;
  if (expected !== undefined && expected !== null) {
    const check = validateStockInput(expected);
    if (check.error) throw new ApiError(400, 'expectedStock must be a whole number of 0 or more');
    condition.stock = check.stock;
  }

  // Atomic write that also tells us the stock just before it (needed to detect a low-stock crossing)
  const before = await Product.findOneAndUpdate(condition, { $set: { stock } }, { returnDocument: 'before', runValidators: true })
    .select('name stock')
    .lean();
  const updated = before
    ? await Product.findById(req.params.id)
      .select('name images category price salePrice stock isActive isDemo updatedAt')
      .populate('category', 'name')
      .lean()
    : null;

  if (!updated) {
    const current = await Product.findById(req.params.id).select('name stock').lean();
    if (!current) throw new ApiError(404, 'Product not found');
    throw new ApiError(409, `The stock of "${current.name}" changed to ${current.stock} while you were editing (an order or another admin). Please check and try again.`, {
      code: 'STOCK_CHANGED',
      currentStock: current.stock,
    });
  }

  // Automation: inventory.low_stock / inventory.out_of_stock only when this change crossed the line
  await emitEvents(stockAlertEvents(before, before.stock, stock));
  res.json({
    success: true,
    message: `Stock for "${updated.name}" set to ${updated.stock}`,
    product: toRow(updated),
    summary: await getSummary(),
  });
};
