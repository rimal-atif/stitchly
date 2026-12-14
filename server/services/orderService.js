import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { buildCartView } from './cartService.js';
import { emitEvents, stockAlertEvents } from './automationEvents.js';

/*
 * Order placement — the important part of Phase 6.
 *
 * Stock safety:
 *   Stock is deducted with a CONDITIONAL atomic update:
 *     Product.updateOne({ _id, isActive: true, stock: { $gte: qty } }, { $inc: { stock: -qty } })
 *   MongoDB only applies it if enough stock is left at that exact moment, so two customers
 *   ordering the last item at the same time can never both succeed.
 *
 * All-or-nothing:
 *   - If MongoDB runs as a replica set, everything (stock, order, cart) happens in one TRANSACTION.
 *   - On a standalone server (the default local install) transactions are not available, so we use
 *     COMPENSATION: if any step fails, every stock deduction already made is added back and the
 *     order is not kept. The customer's cart is only cleared after the order is saved.
 */

let transactionSupport = null;
const supportsTransactions = async () => {
  if (transactionSupport === null) {
    try {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      transactionSupport = Boolean(hello.setName || hello.msg === 'isdbgrid');
    } catch {
      transactionSupport = false;
    }
  }
  return transactionSupport;
};

// e.g. STL-261128-7K3QD
const newOrderNumber = () => {
  const d = new Date();
  const date = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const code = crypto.randomBytes(4).readUInt32BE(0).toString(36).toUpperCase().padStart(6, '0').slice(-5);
  return `STL-${date}-${code}`;
};

class StockError extends Error {}

/**
 * Validates the customer's cart against MongoDB and creates the order (the website checkout).
 * @param user           the logged-in customer (req.user)
 * @param checkout       validated { deliveryAddress, customerNotes, paymentMethod }
 * @param expectedTotal  optional total the customer saw — used only to detect price changes, never trusted
 */
export const placeOrder = async (user, checkout, expectedTotal) => {
  const cart = await Cart.findOne({ customer: user._id });
  if (!cart || cart.items.length === 0) throw new ApiError(400, 'Your bag is empty');
  return createOrderFromLines(user, cart.items, checkout, expectedTotal, { clearCart: true });
};

/**
 * The same order placement for items chosen outside the bag — the AI assistant's conversational checkout.
 * Lines are { product, size, color, quantity }; everything is re-checked against MongoDB exactly like the bag.
 * The customer's bag is not touched.
 */
export const placeDirectOrder = (user, lines, checkout, expectedTotal, { note } = {}) =>
  createOrderFromLines(user, lines, checkout, expectedTotal, { clearCart: false, note });

const createOrderFromLines = async (user, lines, checkout, expectedTotal, { clearCart, note = 'Order placed' }) => {
  // 1. Re-check every item against the live database (availability, options, stock, prices)
  const view = await buildCartView({ items: lines });
  if (!view.summary.canCheckout) {
    const problems = view.items.filter((i) => i.status !== 'ok').map((i) => ({ itemId: i._id, name: i.product.name, status: i.status, message: i.message }));
    throw new ApiError(409, 'Some items in your bag need attention before you can place your order', { items: problems });
  }

  // 2. If prices changed since the customer looked at the checkout page, ask them to review first
  if (expectedTotal !== undefined && expectedTotal !== null && Number(expectedTotal) !== view.summary.total) {
    throw new ApiError(409, 'Prices in your bag have changed. Please review the updated total before placing your order.', {
      code: 'TOTAL_CHANGED',
      total: view.summary.total,
    });
  }

  // 3. Snapshot the items with prices FROM MONGODB
  const items = view.items.map((i) => ({
    product: i.product._id,
    name: i.product.name,
    image: i.product.image,
    price: i.unitPrice,
    size: i.size,
    color: i.color,
    quantity: i.quantity,
    lineTotal: i.unitPrice * i.quantity,
  }));
  const { subtotal, deliveryFee, total } = view.summary;

  // Stock is shared by all variants of a product → deduct once per product
  const qtyByProduct = new Map();
  items.forEach((i) => qtyByProduct.set(i.product.toString(), (qtyByProduct.get(i.product.toString()) || 0) + i.quantity));

  const orderData = {
    customer: user._id,
    items,
    subtotal,
    deliveryCharges: deliveryFee,
    totalAmount: total,
    paymentMethod: 'Cash on Delivery',
    paymentStatus: 'Pending',
    orderStatus: 'Pending',
    deliveryAddress: checkout.deliveryAddress,
    customerNotes: checkout.customerNotes,
    stockReserved: true, // Milestone 5: the stock below is deducted before the order is saved
    // Phase 7: the timeline starts with the customer placing the order
    statusHistory: [{ from: '', to: 'Pending', changedAt: new Date(), changedBy: user._id, changedByName: user.name, changedByRole: 'customer', note }],
  };

  // Stock alerts (inventory.low_stock / inventory.out_of_stock) found while deducting. They are emitted only
  // once the order has really been placed; a failed or rolled-back attempt discards them.
  let stockAlerts = [];
  const deductStock = async (productId, qty, session) => {
    const result = await Product.findOneAndUpdate(
      { _id: productId, isActive: true, stock: { $gte: qty } },
      { $inc: { stock: -qty } },
      { returnDocument: 'after', projection: { name: 1, stock: 1 }, ...(session ? { session } : {}) }
    ).lean();
    if (result) stockAlerts.push(...stockAlertEvents(result, result.stock + qty, result.stock));
    if (!result) {
      const name = items.find((i) => i.product.toString() === productId)?.name || 'An item';
      throw new StockError(`Sorry, "${name}" no longer has enough stock for your order. Your bag has not been changed.`);
    }
  };

  // Retry a few times in the (very unlikely) case of a duplicate order number
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const orderNumber = newOrderNumber();
    try {
      if (await supportsTransactions()) {
        // ---- Replica set: one transaction for everything ----
        const session = await mongoose.startSession();
        let order;
        try {
          await session.withTransaction(async () => {
            stockAlerts = []; // the transaction callback may be retried
            for (const [productId, qty] of qtyByProduct) await deductStock(productId, qty, session);
            [order] = await Order.create([{ ...orderData, orderNumber }], { session });
            if (clearCart) await Cart.updateOne({ customer: user._id }, { $set: { items: [] }, $inc: { __v: 1 } }, { session });
          });
        } finally {
          await session.endSession();
        }
        await emitEvents(stockAlerts);
        return order;
      }

      // ---- Standalone server: deduct step by step, undo everything on failure ----
      const deducted = [];
      stockAlerts = [];
      try {
        for (const [productId, qty] of qtyByProduct) {
          await deductStock(productId, qty);
          deducted.push([productId, qty]);
        }
        const order = await Order.create({ ...orderData, orderNumber });
        // The order exists now — clearing the cart must not undo it
        if (clearCart) {
          await Cart.updateOne({ customer: user._id }, { $set: { items: [] }, $inc: { __v: 1 } }).catch((err) =>
            console.error('Order placed but cart could not be cleared:', err.message)
          );
        }
        await emitEvents(stockAlerts);
        return order;
      } catch (error) {
        // Compensation: give back every unit we took
        await Promise.all(deducted.map(([productId, qty]) => Product.updateOne({ _id: productId }, { $inc: { stock: qty } })));
        throw error;
      }
    } catch (error) {
      if (error instanceof StockError) throw new ApiError(409, error.message, { code: 'OUT_OF_STOCK' });
      const duplicateNumber = error.code === 11000 && error.keyPattern?.orderNumber;
      if (!duplicateNumber || attempt === 2) throw error;
    }
  }
  throw new ApiError(500, 'Could not create the order');
};

// What a customer may see about their own order
export const toCustomerOrder = (o) => ({
  _id: o._id,
  orderNumber: o.orderNumber,
  items: o.items,
  subtotal: o.subtotal,
  deliveryCharges: o.deliveryCharges,
  totalAmount: o.totalAmount,
  paymentMethod: o.paymentMethod,
  paymentStatus: o.paymentStatus,
  orderStatus: o.orderStatus,
  deliveryAddress: o.deliveryAddress,
  customerNotes: o.customerNotes,
  // Phase 7 — tracking. Admin names/ids are never sent to customers.
  statusHistory: (o.statusHistory || []).map((h) => ({ from: h.from, to: h.to, changedAt: h.changedAt, note: h.changedByRole === 'customer' ? h.note : '' })),
  shipping: o.shipping && (o.shipping.courier || o.shipping.trackingNumber || o.shipping.notes)
    ? { courier: o.shipping.courier, trackingNumber: o.shipping.trackingNumber, notes: o.shipping.notes, updatedAt: o.shipping.updatedAt }
    : null,
  deliveredAt: o.deliveredAt || null,
  cancelledAt: o.cancelledAt || null,
  cancelReason: o.cancelReason || '',
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
});
