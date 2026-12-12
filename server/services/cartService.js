import Product from '../models/Product.js';
import { getVisibleCategories, stockStatus } from './catalogService.js';
import { deliveryFeeFor } from '../config/orders.js';
import { publicPriceFields, sellingPrice } from '../utils/pricing.js';

/*
 * Turns a saved cart into what the customer sees, checking every line against the LIVE product:
 *   - product still exists, is active and its category is visible
 *   - the chosen size / colour is still offered
 *   - enough stock (all variants of the same product together)
 * Prices always come from MongoDB. Nothing sent by the browser is trusted.
 */

const STATUS_MESSAGES = {
  unavailable: 'This product is no longer available. Please remove it from your bag.',
  out_of_stock: 'This product is now out of stock. Please remove it from your bag.',
  option_unavailable: 'The selected size or colour is no longer offered. Please remove this item and choose again.',
};

// Finds the product's own spelling of an option ("m" → "M"), or null if it is not offered
export const matchOption = (options = [], value = '') =>
  options.find((o) => o.toLowerCase() === String(value).trim().toLowerCase()) ?? null;

export const buildCartView = async (cart) => {
  const lines = cart?.items || [];
  const productIds = [...new Set(lines.map((l) => l.product.toString()))];

  const [products, visible] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).populate('category', 'name').lean(),
    getVisibleCategories(),
  ]);
  const productById = new Map(products.map((p) => [p._id.toString(), p]));
  const visibleIds = new Set(visible.map((c) => c._id.toString()));

  // Total quantity requested per product (different sizes/colours share the same stock)
  const qtyByProduct = {};
  lines.forEach((l) => {
    const id = l.product.toString();
    qtyByProduct[id] = (qtyByProduct[id] || 0) + l.quantity;
  });

  const items = lines.map((line) => {
    const id = line.product.toString();
    const p = productById.get(id);
    const isAvailable = p && p.isActive && p.category && visibleIds.has(p.category._id.toString());

    const base = {
      _id: line._id,
      size: line.size,
      color: line.color,
      quantity: line.quantity,
      priceWhenAdded: line.priceWhenAdded ?? null,
    };

    if (!isAvailable) {
      return {
        ...base,
        product: p ? { _id: p._id, name: p.name, image: p.images?.[0] || '' } : { _id: id, name: 'Product removed', image: '' },
        unitPrice: 0,
        lineTotal: 0,
        maxQuantity: 0,
        status: 'unavailable',
        message: STATUS_MESSAGES.unavailable,
      };
    }

    const product = {
      _id: p._id,
      name: p.name,
      image: p.images?.[0] || '',
      ...publicPriceFields(p), // price = selling price, originalPrice/onSale for display
      stock: p.stock,
      stockStatus: stockStatus(p.stock),
      category: { _id: p.category._id, name: p.category.name },
    };

    let status = 'ok';
    let message = '';
    const sizeOk = p.sizes.length ? Boolean(matchOption(p.sizes, line.size)) : !line.size;
    const colorOk = p.colors.length ? Boolean(matchOption(p.colors, line.color)) : !line.color;
    const otherVariantsQty = qtyByProduct[id] - line.quantity;
    const maxQuantity = Math.max(0, p.stock - otherVariantsQty);

    if (!sizeOk || !colorOk) {
      status = 'option_unavailable';
      message = STATUS_MESSAGES.option_unavailable;
    } else if (p.stock <= 0) {
      status = 'out_of_stock';
      message = STATUS_MESSAGES.out_of_stock;
    } else if (qtyByProduct[id] > p.stock) {
      status = 'insufficient_stock';
      message =
        otherVariantsQty > 0
          ? `Only ${p.stock} left in total for this product (including your other sizes/colours). Please reduce the quantity.`
          : `Only ${p.stock} left in stock. Please reduce the quantity to ${p.stock} or less.`;
    }

    const unitPrice = sellingPrice(p); // sale price when on sale — the same rule as the store and checkout
    return {
      ...base,
      product,
      unitPrice,
      lineTotal: unitPrice * line.quantity,
      maxQuantity,
      priceChanged: line.priceWhenAdded != null && line.priceWhenAdded !== unitPrice,
      status,
      message,
    };
  });

  const okItems = items.filter((i) => i.status === 'ok');
  const subtotal = okItems.reduce((sum, i) => sum + i.lineTotal, 0);
  const deliveryFee = deliveryFeeFor(subtotal);

  return {
    items,
    summary: {
      itemCount: items.reduce((sum, i) => sum + i.quantity, 0), // shown on the navbar bag
      lineCount: items.length,
      subtotal,
      deliveryFee,
      total: subtotal + deliveryFee,
      hasIssues: items.some((i) => i.status !== 'ok'),
      canCheckout: items.length > 0 && okItems.length === items.length,
    },
  };
};
