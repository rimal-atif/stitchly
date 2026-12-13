import Cart from '../models/Cart.js';
import {
  addCartItem, buildCartView, clearCartItems, removeCartItem as removeLine, setCartItemQuantity,
} from '../services/cartService.js';
import { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD } from '../config/orders.js';

/*
 * Shopping cart — logged-in customers only (see routes/cartRoutes.js).
 * Every call uses req.user._id, so customers can only ever touch their own cart.
 * The rules themselves live in services/cartService.js, shared with the AI assistant's cart actions.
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

// Internal codes in error details are for the chat assistant; the website keeps its existing error shape
const publicError = (err) => {
  if (err?.details && typeof err.details === 'object') {
    const { code, canAdd, max, productName, ...rest } = err.details; // eslint-disable-line no-unused-vars
    err.details = Object.keys(rest).length ? rest : undefined;
  }
  return err;
};
const run = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    throw publicError(err);
  }
};

// GET /api/cart
export const getCart = async (req, res) => {
  const cart = await Cart.findOne({ customer: req.user._id });
  await sendCart(res, cart);
};

// POST /api/cart  body: { productId, size, color, quantity }
export const addToCart = async (req, res) => {
  const body = req.body || {};
  const { cart, existed, product } = await run(() =>
    addCartItem(req.user._id, { productId: body.productId, size: body.size, color: body.color, quantity: body.quantity }));
  await sendCart(res, cart, { status: existed ? 200 : 201, message: `${product.name} added to your bag` });
};

// PATCH /api/cart/:itemId  body: { quantity }
export const updateCartItem = async (req, res) => {
  const { cart } = await run(() => setCartItemQuantity(req.user._id, req.params.itemId, req.body?.quantity));
  await sendCart(res, cart, { message: 'Bag updated' });
};

// DELETE /api/cart/:itemId
export const removeCartItem = async (req, res) => {
  const { cart } = await run(() => removeLine(req.user._id, req.params.itemId));
  await sendCart(res, cart, { message: 'Item removed from your bag' });
};

// DELETE /api/cart
export const clearCart = async (req, res) => {
  const { cart } = await clearCartItems(req.user._id);
  await sendCart(res, cart, { message: 'Your bag is now empty' });
};
