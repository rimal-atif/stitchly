import mongoose from 'mongoose';
import Product from '../models/Product.js';
import Cart from '../models/Cart.js';
import ApiError from '../utils/ApiError.js';
import { findVisibleProduct, getVisibleCategories, stockStatus } from './catalogService.js';
import { deliveryFeeFor, MAX_QTY_PER_ITEM } from '../config/orders.js';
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

// ======================================================================================================
// Cart changes — ONE implementation used by the website (controllers/cartController.js) and by the AI
// assistant in the support chat (services/supportCartService.js). Every function works on the cart of the
// customer id it is given (always the verified login), re-reads the product from MongoDB and enforces the
// same rules: visible + active product, real size/colour options, shared stock across variants, at most
// MAX_QTY_PER_ITEM per line. Saves use optimistic concurrency (Cart schema): if the same cart was changed at
// the same moment (two tabs, website + chat, a double click), the change is re-applied to the fresh cart.
// ======================================================================================================

export const readQuantity = (value) => {
  const quantity = Number(value ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new ApiError(400, 'Quantity must be a whole number of at least 1', { quantity: 'Choose a quantity of 1 or more' });
  }
  if (quantity > MAX_QTY_PER_ITEM) {
    throw new ApiError(400, `You can add up to ${MAX_QTY_PER_ITEM} of one item`, { quantity: `Maximum ${MAX_QTY_PER_ITEM} per item` });
  }
  return quantity;
};

// Total quantity of a product already in the cart (all sizes/colours), optionally ignoring one line
const qtyInCart = (cart, productId, ignoreItemId) =>
  cart.items
    .filter((i) => i.product.equals(productId) && (!ignoreItemId || !i._id.equals(ignoreItemId)))
    .reduce((sum, i) => sum + i.quantity, 0);

const isVersionError = (err) => err?.name === 'VersionError' || err instanceof mongoose.Error.VersionError;

/** Loads the customer's cart, applies `change(cart)` and saves; retried on a concurrent change. */
const withCart = async (customerId, change, { create = false } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    let cart = await Cart.findOne({ customer: customerId });
    if (!cart && create) cart = new Cart({ customer: customerId, items: [] });
    const result = await change(cart);
    if (!cart || result?.unchanged) return { cart, ...result };
    try {
      await cart.save();
      return { cart, ...result };
    } catch (err) {
      // two carts created at the same time (unique customer) or a concurrent edit: try again on the fresh cart
      if ((isVersionError(err) || (err?.code === 11000 && cart.isNew)) && attempt < 4) continue;
      throw err;
    }
  }
};

/** Product + validated options for a new line. Throws the website's own messages. */
export const checkOption = (product, field, value) => {
  const options = field === 'size' ? product.sizes : product.colors;
  const label = field === 'size' ? 'size' : 'colour';
  if (options.length) {
    const match = matchOption(options, value);
    if (!match) throw new ApiError(400, value ? `This ${label} is not available` : `Please select a ${label}`, { [field]: `Please select a ${label}` });
    return match;
  }
  if (value) throw new ApiError(400, `This product has no ${label} options`);
  return '';
};

const validatedLine = async ({ productId, size, color, quantity }) => {
  if (!mongoose.isValidObjectId(productId)) throw new ApiError(400, 'Invalid product id');
  const qty = readQuantity(quantity);
  const product = await findVisibleProduct(productId);
  if (!product) throw new ApiError(404, 'This product is not available');
  if (product.stock <= 0) throw new ApiError(409, 'Sorry, this product is out of stock', { code: 'OUT_OF_STOCK' });
  return { product, size: checkOption(product, 'size', size), color: checkOption(product, 'color', color), quantity: qty };
};

const addLineTo = (cart, { product, size, color, quantity }) => {
  const existing = cart.items.find((i) => i.product.equals(product._id) && i.size === size && i.color === color);
  const alreadyInCart = qtyInCart(cart, product._id);
  if (alreadyInCart + quantity > product.stock) {
    const canAdd = Math.max(0, product.stock - alreadyInCart);
    throw new ApiError(
      409,
      canAdd === 0 ? `You already have all ${product.stock} available in your bag` : `Only ${product.stock} in stock — you can add ${canAdd} more`,
      { quantity: `Only ${canAdd} more available`, code: 'STOCK_LIMIT', canAdd, productName: product.name }
    );
  }
  if (existing && existing.quantity + quantity > MAX_QTY_PER_ITEM) {
    throw new ApiError(400, `You can have up to ${MAX_QTY_PER_ITEM} of one item in your bag`, { code: 'LINE_LIMIT' });
  }
  if (existing) {
    existing.quantity += quantity; // same variant → increase quantity instead of a duplicate line
    existing.priceWhenAdded = sellingPrice(product);
    return existing;
  }
  cart.items.push({ product: product._id, size, color, quantity, priceWhenAdded: sellingPrice(product) });
  return cart.items[cart.items.length - 1];
};

/** Adds one line (website "Add to bag"). Returns { cart, item, existed, product }. */
export const addCartItem = async (customerId, input) => {
  const line = await validatedLine(input);
  return withCart(customerId, (cart) => {
    const existed = cart.items.some((i) => i.product.equals(line.product._id) && i.size === line.size && i.color === line.color);
    const item = addLineTo(cart, line);
    return { item, existed, product: line.product };
  }, { create: true });
};

/** Adds several lines all-or-nothing (e.g. a complete outfit): every line is checked before anything is saved. */
export const addCartItems = async (customerId, inputs) => {
  const lines = [];
  for (const input of inputs) lines.push(await validatedLine(input));
  return withCart(customerId, (cart) => ({ items: lines.map((l) => addLineTo(cart, l)), products: lines.map((l) => l.product) }), { create: true });
};

const findLine = (cart, itemId) => {
  if (!mongoose.isValidObjectId(itemId)) throw new ApiError(400, 'Invalid cart item id');
  const item = cart?.items.id(itemId);
  if (!item) throw new ApiError(404, 'This item is not in your bag', { code: 'NOT_IN_CART' });
  return item;
};

/** Sets a line's quantity. Lowering is always allowed (fixes stock warnings); increasing is checked. */
export const setCartItemQuantity = async (customerId, itemId, value) => {
  const quantity = readQuantity(value);
  return withCart(customerId, async (cart) => {
    const item = findLine(cart, itemId);
    if (quantity > item.quantity) {
      const product = await findVisibleProduct(item.product);
      if (!product) throw new ApiError(409, 'This product is no longer available. Please remove it from your bag.', { code: 'UNAVAILABLE' });
      const others = qtyInCart(cart, item.product, item._id);
      if (others + quantity > product.stock) {
        const max = Math.max(0, product.stock - others);
        throw new ApiError(409, `Only ${max} available for this item`, { quantity: `Maximum ${max}`, code: 'STOCK_LIMIT', max });
      }
    }
    if (item.quantity === quantity) return { item, unchanged: true };
    item.quantity = quantity;
    return { item };
  });
};

/**
 * Changes a line's size and/or colour. The new option must be offered by the product; if the customer already
 * has that variant, the two lines are merged (within MAX_QTY_PER_ITEM). Stock is shared by all variants, so the
 * total quantity of the product does not change.
 */
export const changeCartItemVariant = async (customerId, itemId, { size, color }) =>
  withCart(customerId, async (cart) => {
    const item = findLine(cart, itemId);
    const product = await findVisibleProduct(item.product);
    if (!product) throw new ApiError(409, 'This product is no longer available. Please remove it from your bag.', { code: 'UNAVAILABLE' });
    const newSize = size !== undefined && size !== null ? checkOption(product, 'size', size) : item.size;
    const newColor = color !== undefined && color !== null ? checkOption(product, 'color', color) : item.color;
    if (newSize === item.size && newColor === item.color) return { item, unchanged: true, product };
    const twin = cart.items.find((i) => !i._id.equals(item._id) && i.product.equals(item.product) && i.size === newSize && i.color === newColor);
    if (twin) {
      if (twin.quantity + item.quantity > MAX_QTY_PER_ITEM) throw new ApiError(400, `You can have up to ${MAX_QTY_PER_ITEM} of one item in your bag`, { code: 'LINE_LIMIT' });
      twin.quantity += item.quantity;
      item.deleteOne();
      return { item: twin, merged: true, product };
    }
    item.size = newSize;
    item.color = newColor;
    return { item, product };
  });

export const removeCartItem = async (customerId, itemId) =>
  withCart(customerId, (cart) => {
    const item = findLine(cart, itemId);
    const removed = { product: item.product, size: item.size, color: item.color, quantity: item.quantity };
    item.deleteOne();
    return { removed };
  });

export const clearCartItems = async (customerId) => {
  // __v is increased so a save that started before the clear cannot bring the old items back
  const cart = await Cart.findOneAndUpdate({ customer: customerId }, { $set: { items: [] }, $inc: { __v: 1 } }, { returnDocument: 'after' });
  return { cart };
};
