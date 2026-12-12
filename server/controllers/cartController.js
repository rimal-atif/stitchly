import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import ApiError from '../utils/ApiError.js';
import { findVisibleProduct } from '../services/catalogService.js';
import { buildCartView, matchOption } from '../services/cartService.js';
import { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD, MAX_QTY_PER_ITEM } from '../config/orders.js';
import { sellingPrice } from '../utils/pricing.js';

/*
 * Shopping cart — logged-in customers only (see routes/cartRoutes.js).
 * Every query uses req.user._id, so customers can only ever touch their own cart.
 */

const sendCart = async (res, cart, { status = 200, message } = {}) => {
  const view = await buildCartView(cart);
  res.status(status).json({
    success: true,
    ...(message ? { message } : {}),
    ...view,
    delivery: { fee: DELIVERY_FEE, freeAbove: FREE_DELIVERY_THRESHOLD },
  });
};

const readQuantity = (value) => {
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

// GET /api/cart
export const getCart = async (req, res) => {
  const cart = await Cart.findOne({ customer: req.user._id });
  await sendCart(res, cart);
};

// POST /api/cart  body: { productId, size, color, quantity }
export const addToCart = async (req, res) => {
  const { productId } = req.body || {};
  if (!mongoose.isValidObjectId(productId)) throw new ApiError(400, 'Invalid product id');
  const quantity = readQuantity(req.body.quantity);

  const product = await findVisibleProduct(productId);
  if (!product) throw new ApiError(404, 'This product is not available');
  if (product.stock <= 0) throw new ApiError(409, 'Sorry, this product is out of stock');

  // Size and colour must be options the product really has
  let size = '';
  if (product.sizes.length) {
    size = matchOption(product.sizes, req.body.size);
    if (!size) throw new ApiError(400, req.body.size ? 'This size is not available' : 'Please select a size', { size: 'Please select a size' });
  } else if (req.body.size) {
    throw new ApiError(400, 'This product has no size options');
  }

  let color = '';
  if (product.colors.length) {
    color = matchOption(product.colors, req.body.color);
    if (!color) throw new ApiError(400, req.body.color ? 'This colour is not available' : 'Please select a colour', { color: 'Please select a colour' });
  } else if (req.body.color) {
    throw new ApiError(400, 'This product has no colour options');
  }

  const cart = (await Cart.findOne({ customer: req.user._id })) || new Cart({ customer: req.user._id, items: [] });
  const existing = cart.items.find((i) => i.product.equals(product._id) && i.size === size && i.color === color);

  // Stock is shared by every size/colour of the product
  const alreadyInCart = qtyInCart(cart, product._id);
  if (alreadyInCart + quantity > product.stock) {
    const canAdd = Math.max(0, product.stock - alreadyInCart);
    throw new ApiError(
      409,
      canAdd === 0
        ? `You already have all ${product.stock} available in your bag`
        : `Only ${product.stock} in stock — you can add ${canAdd} more`,
      { quantity: `Only ${canAdd} more available` }
    );
  }
  if (existing && existing.quantity + quantity > MAX_QTY_PER_ITEM) {
    throw new ApiError(400, `You can have up to ${MAX_QTY_PER_ITEM} of one item in your bag`);
  }

  if (existing) {
    existing.quantity += quantity; // same variant → increase quantity instead of a duplicate line
    existing.priceWhenAdded = sellingPrice(product);
  } else {
    cart.items.push({ product: product._id, size, color, quantity, priceWhenAdded: sellingPrice(product) });
  }
  await cart.save();

  await sendCart(res, cart, { status: existing ? 200 : 201, message: `${product.name} added to your bag` });
};

// PATCH /api/cart/:itemId  body: { quantity }
export const updateCartItem = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.itemId)) throw new ApiError(400, 'Invalid cart item id');
  const quantity = readQuantity(req.body?.quantity);

  const cart = await Cart.findOne({ customer: req.user._id });
  const item = cart?.items.id(req.params.itemId);
  if (!item) throw new ApiError(404, 'This item is not in your bag');

  // Lowering the quantity is always allowed (helps fix stock warnings); increasing is checked
  if (quantity > item.quantity) {
    const product = await findVisibleProduct(item.product);
    if (!product) throw new ApiError(409, 'This product is no longer available. Please remove it from your bag.');
    const others = qtyInCart(cart, item.product, item._id);
    if (others + quantity > product.stock) {
      const max = Math.max(0, product.stock - others);
      throw new ApiError(409, `Only ${max} available for this item`, { quantity: `Maximum ${max}` });
    }
  }

  item.quantity = quantity;
  await cart.save();
  await sendCart(res, cart, { message: 'Bag updated' });
};

// DELETE /api/cart/:itemId
export const removeCartItem = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.itemId)) throw new ApiError(400, 'Invalid cart item id');
  const cart = await Cart.findOne({ customer: req.user._id });
  const item = cart?.items.id(req.params.itemId);
  if (!item) throw new ApiError(404, 'This item is not in your bag');
  item.deleteOne();
  await cart.save();
  await sendCart(res, cart, { message: 'Item removed from your bag' });
};

// DELETE /api/cart
export const clearCart = async (req, res) => {
  const cart = await Cart.findOneAndUpdate({ customer: req.user._id }, { $set: { items: [] } }, { returnDocument: 'after' });
  await sendCart(res, cart, { message: 'Your bag is now empty' });
};
