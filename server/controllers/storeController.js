import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex } from '../utils/validators.js';
import { PRODUCT_OCCASIONS, PRODUCT_SEASONS, PRODUCT_STYLES } from '../config/productAttributes.js';
import {
  findVisibleProduct,
  getVisibleCategories,
  toPublicProduct,
  withDescendants,
} from '../services/catalogService.js';

/*
 * Public storefront API — no login required.
 * Customers only ever see ACTIVE products in VISIBLE categories
 * (a category is visible when it and every parent above it are active).
 */

const SORTS = {
  newest: { createdAt: -1 },
  // by the price the customer actually pays (sale price when on sale)
  price_asc: { sellingPrice: 1, createdAt: -1 },
  price_desc: { sellingPrice: -1, createdAt: -1 },
  name_asc: { name: 1 },
  rating: { ratingAverage: -1, ratingCount: -1, createdAt: -1 },
};

// Reads a non-negative whole-rupee amount from the query string ('' / invalid → null)
const priceParam = (value, label) => {
  if (value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ApiError(400, `${label} must be a positive number`);
  return Math.floor(n);
};

// GET /api/store/categories
// Returns a tree: top-level categories, each with a "subcategories" array.
export const getStoreCategories = async (req, res) => {
  const categories = await getVisibleCategories();

  // Count active products per category
  const counts = await Product.aggregate([
    { $match: { isActive: true, category: { $in: categories.map((c) => c._id) } } },
    { $group: { _id: '$category', count: { $sum: 1 } } },
  ]);
  const countById = Object.fromEntries(counts.map((c) => [c._id.toString(), c.count]));

  const nodes = new Map(
    categories.map((c) => [
      c._id.toString(),
      {
        _id: c._id,
        name: c.name,
        description: c.description,
        image: c.image,
        parentCategory: c.parentCategory || null,
        ownProductCount: countById[c._id.toString()] || 0,
        subcategories: [],
      },
    ])
  );

  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parentCategory && nodes.get(node.parentCategory.toString());
    if (parent) parent.subcategories.push(node);
    else roots.push(node);
  }

  // productCount = products in this category + all its subcategories
  const finish = (node) => {
    node.subcategories.sort((a, b) => a.name.localeCompare(b.name));
    node.productCount = node.ownProductCount + node.subcategories.reduce((sum, child) => sum + finish(child), 0);
    delete node.ownProductCount;
    return node.productCount;
  };
  roots.forEach(finish);
  roots.sort((a, b) => a.name.localeCompare(b.name));

  res.json({ success: true, count: categories.length, categories: roots });
};

// GET /api/store/products
//   ?search=&category=&minPrice=&maxPrice=&availability=in|out&featured=true&newArrival=true
//   &onSale=true&occasion=&season=&style=   (collections such as Sale, Wedding, Summer, Eid)
//   &sort=newest|price_asc|price_desc|name_asc|rating&page=&limit=
export const getStoreProducts = async (req, res) => {
  const { search = '', category, availability, sort = 'newest' } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 12));
  const minPrice = priceParam(req.query.minPrice, 'Minimum price');
  const maxPrice = priceParam(req.query.maxPrice, 'Maximum price');
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    throw new ApiError(400, 'Minimum price cannot be higher than maximum price');
  }

  const visible = await getVisibleCategories();
  const allVisibleIds = visible.map((c) => c._id.toString());
  let categoryIds = allVisibleIds;

  if (category) {
    if (!/^[a-f\d]{24}$/i.test(category) || !allVisibleIds.includes(category)) {
      throw new ApiError(404, 'This category is not available');
    }
    categoryIds = withDescendants(category, visible); // include subcategories
  }

  const filter = { isActive: true, category: { $in: categoryIds } };

  if (search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim().slice(0, 100)), 'i');
    // Searching "bridal" also finds products in the "Bridal Wear" category (and its subcategories)
    const matchingCategories = withDescendants(
      visible.filter((c) => regex.test(c.name)).map((c) => c._id.toString()),
      visible
    );
    // (the top-level "category" condition from baseFilter still applies, so a chosen category is respected)
    filter.$or = [{ name: regex }, { description: regex }, { fabric: regex }, { category: { $in: matchingCategories } }];
  }
  if (minPrice !== null || maxPrice !== null) {
    filter.sellingPrice = {};
    if (minPrice !== null) filter.sellingPrice.$gte = minPrice;
    if (maxPrice !== null) filter.sellingPrice.$lte = maxPrice;
  }
  if (availability === 'in') filter.stock = { $gt: 0 };
  if (availability === 'out') filter.stock = 0;
  if (req.query.featured === 'true') filter.isFeatured = true;
  if (req.query.newArrival === 'true') filter.isNewArrival = true;
  if (req.query.onSale === 'true') filter.salePrice = { $gt: 0 }; // salePrice is always below price (validated)
  for (const [param, field, allowed] of [
    ['occasion', 'occasions', PRODUCT_OCCASIONS],
    ['season', 'seasons', PRODUCT_SEASONS],
    ['style', 'styles', PRODUCT_STYLES],
  ]) {
    const value = req.query[param];
    if (value === undefined || value === '') continue;
    const match = allowed.find((a) => a.toLowerCase() === String(value).toLowerCase());
    if (!match) throw new ApiError(400, `Unknown ${param}. Choose from: ${allowed.join(', ')}`);
    filter[field] = match;
  }

  const [products, total, priceStats] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name')
      .sort(SORTS[sort] || SORTS.newest)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
    // aggregate() does not convert strings to ObjectIds automatically, so do it here
    Product.aggregate([
      { $match: { isActive: true, category: { $in: categoryIds.map((id) => new mongoose.Types.ObjectId(id)) } } },
      { $group: { _id: null, min: { $min: '$sellingPrice' }, max: { $max: '$sellingPrice' } } },
    ]),
  ]);

  res.json({
    success: true,
    products: products.map((p) => toPublicProduct(p)),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    priceRange: { min: priceStats[0]?.min ?? 0, max: priceStats[0]?.max ?? 0 },
  });
};

// GET /api/store/products/:id
export const getStoreProduct = async (req, res) => {
  const product = await findVisibleProduct(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');
  res.json({ success: true, product: toPublicProduct(product, { withDetails: true }) });
};

// GET /api/store/products/:id/related?limit=4
// Same category first, then sibling categories (same parent), then the same product type.
export const getRelatedProducts = async (req, res) => {
  const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 4));
  const product = await findVisibleProduct(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');

  const visible = await getVisibleCategories();
  const visibleIds = visible.map((c) => c._id.toString());
  const current = visible.find((c) => c._id.toString() === product.category._id.toString());
  const parentId = current?.parentCategory?.toString();

  const sameCategory = withDescendants(product.category._id.toString(), visible);
  const siblings = parentId ? withDescendants(parentId, visible) : [];

  const steps = [
    { category: { $in: sameCategory } },
    ...(siblings.length ? [{ category: { $in: siblings } }] : []),
    { productType: product.productType, category: { $in: visibleIds } },
  ];

  const found = [];
  const seen = new Set([product._id.toString()]);
  for (const condition of steps) {
    if (found.length >= limit) break;
    const batch = await Product.find({ ...condition, isActive: true, _id: { $nin: [...seen] } })
      .populate('category', 'name')
      .sort({ isFeatured: -1, ratingAverage: -1, createdAt: -1 })
      .limit(limit - found.length)
      .lean();
    batch.forEach((p) => {
      seen.add(p._id.toString());
      found.push(p);
    });
  }

  res.json({ success: true, products: found.map((p) => toPublicProduct(p)) });
};
