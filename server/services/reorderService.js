import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Cart from '../models/Cart.js';
import { MAX_QTY_PER_ITEM } from '../config/orders.js';
import { sellingPrice } from '../utils/pricing.js';
import { findVisibleProduct, getVisibleCategories, withDescendants } from './catalogService.js';
import { matchOption } from './cartService.js';

/*
 * Reorder (AI Shopping Agent, Milestone 4) — business rules, no chat wording.
 *
 * Historical orders are a record of what the customer bought and are never changed here. Everything current —
 * whether the product still exists and is visible, its sizes/colours, stock and selling price — is read from the
 * live catalogue every time (findVisibleProduct + sellingPrice). The cart is only changed by cartService.
 */

export const HISTORY_ORDERS = 5; // orders shown in the purchase history
const SEARCH_ORDERS = 20; // orders searched for "the black suit I bought"

/** The customer's own orders, newest first. Cancelled orders were never purchased and are left out. */
export const recentPurchases = (customerId, { limit = HISTORY_ORDERS } = {}) =>
  Order.find({ customer: customerId, orderStatus: { $ne: 'Cancelled' } }).sort({ createdAt: -1 }).limit(limit).lean();

/** One order of this customer by number (any status), or null. Never reveals other customers' orders. */
export const ownOrder = (customerId, orderNumber) =>
  Order.findOne({ customer: customerId, orderNumber: String(orderNumber || '').toUpperCase() }).lean();

/** Quantity of a product already in the customer's cart (all variants) — the cart's own stock rule counts it. */
const inCartQty = async (customerId, productId) => {
  if (!customerId || !mongoose.isValidObjectId(productId)) return 0;
  const cart = await Cart.findOne({ customer: customerId }).select('items.product items.quantity').lean();
  return (cart?.items || []).filter((i) => String(i.product) === String(productId)).reduce((s, i) => s + i.quantity, 0);
};

/**
 * The live state of one historical line for a reorder.
 * `want` overrides the historical size / colour / quantity (the customer asked for something else).
 * status: available | short (fewer in stock than wanted) | out_of_stock | variant (size/colour no longer offered)
 *         | unavailable (inactive / hidden / deleted / no valid product reference)
 */
export const checkLine = async (line, { customerId, want = {} } = {}) => {
  const base = {
    name: line.name,
    image: line.image || '',
    originalPrice: line.price,
    size: want.size ?? line.size ?? '',
    color: want.color ?? line.color ?? '',
    quantity: Math.min(Math.max(Number(want.quantity ?? line.quantity) || 1, 1), MAX_QTY_PER_ITEM),
    historicalQuantity: line.quantity,
  };
  const product = mongoose.isValidObjectId(line.product) ? await findVisibleProduct(line.product) : null;
  if (!product) return { ...base, status: 'unavailable', productId: null };
  const out = {
    ...base,
    productId: String(product._id),
    name: product.name,
    image: product.images?.[0] || base.image,
    currentPrice: sellingPrice(product),
    sizes: product.sizes,
    colors: product.colors,
    categoryId: String(product.category?._id || ''),
  };
  out.priceChanged = out.currentPrice !== line.price;
  // the product's own spelling of the variant; a variant it no longer offers is reported, never swapped
  if (product.sizes.length) {
    const s = matchOption(product.sizes, out.size);
    if (!s) return { ...out, status: 'variant', missing: 'size' };
    out.size = s;
  } else out.size = '';
  if (product.colors.length) {
    const c = matchOption(product.colors, out.color);
    if (!c) return { ...out, status: 'variant', missing: 'color' };
    out.color = c;
  } else out.color = '';
  if (product.stock <= 0) return { ...out, status: 'out_of_stock', canAdd: 0 };
  const canAdd = Math.max(0, product.stock - (await inCartQty(customerId, product._id)));
  out.canAdd = Math.min(canAdd, MAX_QTY_PER_ITEM);
  if (canAdd <= 0) return { ...out, status: 'out_of_stock' };
  if (canAdd < out.quantity) return { ...out, status: 'short' };
  return { ...out, status: 'available' };
};

/** Every line of an order checked independently, plus the estimate for the lines that can be added as they are. */
export const reorderPreview = async (order, { customerId, quantities = {} } = {}) => {
  const lines = [];
  for (const [index, item] of order.items.entries()) {
    const want = quantities[index] !== undefined ? { quantity: quantities[index] } : {};
    lines.push({ index, ...(await checkLine(item, { customerId, want })) });
  }
  // the same product twice (two variants): the stock check must hold for both together
  const byProduct = new Map();
  for (const l of lines.filter((x) => x.status === 'available')) {
    const used = (byProduct.get(l.productId) || 0) + l.quantity;
    byProduct.set(l.productId, used);
    if (used > l.canAdd) Object.assign(l, { status: 'short', canAdd: Math.max(0, l.canAdd - (used - l.quantity)) });
  }
  const addable = lines.filter((l) => l.status === 'available');
  return {
    orderNumber: order.orderNumber,
    placedAt: order.createdAt,
    lines,
    estimate: addable.reduce((s, l) => s + l.currentPrice * l.quantity, 0),
    originalTotal: order.items.reduce((s, i) => s + i.lineTotal, 0),
    addableCount: addable.length,
  };
};

/** Historical lines (newest first, one per product+variant) across the customer's recent orders. */
export const purchasedLines = async (customerId, { orders } = {}) => {
  const list = orders || (await recentPurchases(customerId, { limit: SEARCH_ORDERS }));
  const seen = new Set();
  const out = [];
  for (const o of list) {
    for (const [index, item] of o.items.entries()) {
      const key = `${item.product}:${item.size}:${item.color}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ orderNumber: o.orderNumber, placedAt: o.createdAt, index, item });
    }
  }
  return out;
};

const STOP = new Set('i me my the a an this that it one same again want add cart in to of from bought last time previous order orders product products piece pieces please buy get repeat reorder show tell before also with for and wala wali size colour color quantity qty want'.split(' '));
const SIZE_CODE = /^(?:xxs|xs|s|m|l|xl|xxl|xxxl|\d{1,2})$/i;

/**
 * Which purchased lines the words describe ("the black suit", "large dress"). Words are compared with the
 * historical name, size and colour; no match → [] (the caller asks), several → all of them (the caller asks).
 */
export const matchPurchased = (lines, text) => {
  const words = String(text).toLowerCase().replace(/[^\p{L}\d\s-]/gu, ' ').split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w) && !SIZE_CODE.test(w));
  const generic = new Set(['suit', 'suits', 'dress', 'dresses', 'outfit', 'outfits', 'kurta', 'kurtas', 'dupatta', 'shirt', 'top']);
  if (!words.length) return lines;
  const score = (l) => {
    const hay = `${l.item.name} ${l.item.color} ${l.item.size}`.toLowerCase();
    let s = 0;
    for (const w of words) {
      const stem = w.replace(/e?s$/, '');
      if (new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(hay)) s += generic.has(w) ? 1 : 3;
      else if (!generic.has(w)) s -= 0; // unknown words neither help nor exclude
    }
    // "suit" vs "dress": an outfit word that is NOT in the name rules the line out
    const wantedTypes = words.filter((w) => generic.has(w)).map((w) => w.replace(/e?s$/, ''));
    if (wantedTypes.length && wantedTypes.every((t) => !hay.includes(t)) && !wantedTypes.includes('outfit')) s -= 10;
    return s;
  };
  const scored = lines.map((l) => ({ l, s: score(l) })).filter((x) => x.s > 0);
  if (!scored.length) return [];
  const best = Math.max(...scored.map((x) => x.s));
  return scored.filter((x) => x.s === best).map((x) => x.l);
};

/**
 * Similar products from the live catalogue for a product that can't be reordered.
 * Same category first, then the same family (e.g. Eastern Wear); in stock; price within ±40% (or cheaper when asked);
 * ranked by colour, fabric, the customer's size and price closeness. Only real visible products; nothing unrelated
 * is added to fill the list.
 */
export const findAlternatives = async ({ productId, name = '', price = 0, color = '', size = '', excludeIds = [], cheaper = false, limit = 4 }) => {
  const categories = await getVisibleCategories();
  const visible = categories.map((c) => c._id);
  const source = mongoose.isValidObjectId(productId)
    ? await Product.findById(productId).select('category fabric colors occasions styles productType').lean()
    : null;
  if (!source?.category) return [];
  const cat = categories.find((c) => String(c._id) === String(source.category));
  const family = cat?.parentCategory ? withDescendants([cat.parentCategory], categories) : [];
  const exclude = [productId, ...excludeIds].filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(String(id)));
  const priceQ = price > 0 ? (cheaper ? { sellingPrice: { $lt: price } } : { sellingPrice: { $gte: Math.floor(price * 0.6), $lte: Math.ceil(price * 1.4) } }) : {};
  const scopes = [[String(source.category)], family].filter((x) => x.length);
  const picked = [];
  for (const scope of scopes) {
    if (picked.length >= limit) break;
    const ids = scope.filter((id) => visible.some((v) => String(v) === String(id)));
    const list = await Product.find({ _id: { $nin: [...exclude, ...picked.map((p) => p._id)] }, isActive: true, stock: { $gt: 0 }, category: { $in: ids }, productType: source.productType, ...priceQ })
      .populate({ path: 'category', select: 'name parentCategory', populate: { path: 'parentCategory', select: 'name' } })
      .limit(40).lean();
    const c = String(color).toLowerCase();
    const rank = (p) => (c && p.colors.some((x) => x.toLowerCase() === c) ? 4 : 0)
      + (source.fabric && p.fabric === source.fabric ? 2 : 0)
      + (size && (!p.sizes.length || p.sizes.some((x) => x.toLowerCase() === String(size).toLowerCase())) ? 2 : 0)
      + ((p.occasions || []).some((o) => (source.occasions || []).includes(o)) ? 1 : 0)
      - (price ? Math.abs(sellingPrice(p) - price) / price : 0);
    picked.push(...list.sort((a, b) => rank(b) - rank(a)).slice(0, limit - picked.length));
  }
  return picked;
};
