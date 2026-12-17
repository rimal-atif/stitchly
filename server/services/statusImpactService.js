import crypto from 'node:crypto';
import Category from '../models/Category.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import { visibleCategories, withDescendants } from './catalogService.js';
import { categoryStatusVersion, productStatusVersion } from './fieldVersions.js';

/*
 * What switching one product or category on or off would do. Only reads.
 *
 * A status is stored on that one record only: switching a category never writes to its subcategories or products. What
 * customers see follows from the rule in catalogService.js (active, and every category above it active), so this compares
 * that rule's answer with the status as it is and with the status switched. Whatever was inactive on its own stays so.
 *
 * `version`: what a decision based on these figures relies on. It names the affected products and orders (as a hash), so
 * one product replaced by another is noticed although the count is the same.
 */
const idsOf = (list) => list.map((x) => String(x._id)).sort();
const fingerprint = (...lists) => crypto.createHash('sha256').update(JSON.stringify(lists)).digest('hex').slice(0, 32);
const visibleIds = (categories) => new Set(idsOf(visibleCategories(categories)));
const allCategories = () => Category.find().select('name parentCategory isActive').lean();
const mapOf = (categories) => new Map(categories.map((c) => [String(c._id), c]));
/** How many Pending orders contain this product */
export const countPendingOrdersWith = (productId) => Order.countDocuments({ orderStatus: 'Pending', 'items.product': productId });
const pendingOrdersWith = async (productIds) => (productIds.length ? idsOf(await Order.find({ orderStatus: 'Pending', 'items.product': { $in: productIds } }).select('_id').lean()) : []);

/** The categories above one, nearest first; `broken`: a parent is missing or they form a loop, so nobody can say what is visible */
const parentsOf = (own, byId) => {
  const above = [];
  for (let c = own; c.parentCategory;) {
    c = byId.get(String(c.parentCategory));
    if (!c || c === own || above.includes(c)) return { above, broken: true };
    above.push(c);
  }
  return { above, broken: false };
};

/** → null when the product does not exist */
export const getProductStatusImpact = async (id) => {
  const product = await Product.findById(id).select('name price salePrice stock isActive category').lean();
  if (!product) return null;
  const categories = await allCategories();
  const byId = mapOf(categories);
  const category = byId.get(String(product.category)) || null;
  const { above, broken } = category ? parentsOf(category, byId) : { above: [], broken: false };
  const categoryVisible = Boolean(category) && visibleIds(categories).has(String(category._id));
  const orders = await pendingOrdersWith([product._id]);
  return {
    product,
    category,
    broken,
    hiddenBy: category ? [category, ...above].filter((c) => !c.isActive).map((c) => c.name) : [],
    visible: product.isActive && categoryVisible,
    visibleAfter: !product.isActive && categoryVisible,
    pendingOrders: orders.length,
    version: { ...productStatusVersion(product), categoryVisible, pendingOrders: orders.length, orders: fingerprint(orders) },
  };
};

/** → null when the category does not exist */
export const getCategoryStatusImpact = async (id) => {
  const categories = await allCategories();
  const byId = mapOf(categories);
  const category = byId.get(String(id));
  if (!category) return null;
  const { above, broken } = parentsOf(category, byId);
  const before = visibleIds(categories);
  const after = visibleIds(categories.map((c) => (c === category ? { ...c, isActive: !c.isActive } : c)));
  const changes = (c) => before.has(String(c)) !== after.has(String(c));

  const below = withDescendants(category._id, categories).filter((x) => x !== String(category._id)).map((x) => byId.get(x));
  const products = await Product.find({ category: { $in: [category._id, ...below.map((c) => c._id)] } }).select('name isActive category').sort({ name: 1, _id: 1 }).lean();
  const affected = products.filter((p) => p.isActive && changes(p.category));
  const orders = await pendingOrdersWith(affected.map((p) => p._id));
  const counts = {
    subcategories: below.length,
    inactiveSubcategories: below.filter((c) => !c.isActive).length,
    affectedSubcategories: below.filter((c) => changes(c._id)).length,
    products: products.length,
    inactiveProducts: products.filter((p) => !p.isActive).length,
    affectedProducts: affected.length,
    pendingOrders: orders.length,
  };
  return {
    category,
    broken,
    parents: above.map((c) => c.name),
    hiddenBy: above.filter((c) => !c.isActive).map((c) => c.name),
    visible: before.has(String(category._id)),
    visibleAfter: after.has(String(category._id)),
    counts,
    affected: affected.map((p) => ({ _id: p._id, name: p.name, category: byId.get(String(p.category)).name })),
    version: { tree: categoryStatusVersion(category._id, categories), counts, records: fingerprint(idsOf(products), idsOf(affected), orders) },
  };
};
