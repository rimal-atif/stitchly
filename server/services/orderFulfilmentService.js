import Order from '../models/Order.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';

/*
 * Phase 7 — order fulfilment (admin).
 *
 * Workflow:  Pending → Confirmed → Preparing → Shipped → Delivered
 *            Pending / Confirmed / Preparing → Cancelled
 *
 * - Only ONE step forward at a time (no skipping, no going back).
 * - Delivered and Cancelled are final.
 * - Shipped orders are already with the courier, so they can no longer be cancelled here.
 *
 * Every change is a "compare-and-set": the update only applies if the order is STILL in the
 * status the admin saw. Two admins clicking at the same time can never both change it.
 */
export const NEXT_STATUS = {
  Pending: 'Confirmed',
  Confirmed: 'Preparing',
  Preparing: 'Shipped',
  Shipped: 'Delivered',
};
export const CANCELLABLE = ['Pending', 'Confirmed', 'Preparing'];
export const FINAL_STATUSES = ['Delivered', 'Cancelled'];

// Statuses the admin may move this order to right now
export const allowedNextStatuses = (current) => {
  const list = [];
  if (NEXT_STATUS[current]) list.push(NEXT_STATUS[current]);
  if (CANCELLABLE.includes(current)) list.push('Cancelled');
  return list;
};

// Human-readable reason for a rejected change
const transitionError = (from, to) => {
  if (from === to) return `This order is already ${from}.`;
  if (from === 'Cancelled') return 'Cancelled orders cannot be reopened or processed further.';
  if (from === 'Delivered') return to === 'Cancelled' ? 'Delivered orders cannot be cancelled.' : 'Delivered orders cannot be changed.';
  if (to === 'Cancelled') return `${from} orders can no longer be cancelled.`;
  const next = NEXT_STATUS[from];
  return `A ${from} order can only move to ${next}${CANCELLABLE.includes(from) ? ' or Cancelled' : ''}.`;
};

// actor: the admin (default) or the customer cancelling their own order ({ ...user, role: 'customer' })
const historyEntry = (from, to, actor, note = '') => ({
  from,
  to,
  changedAt: new Date(),
  changedBy: actor._id,
  changedByName: actor.name,
  changedByRole: actor.role === 'customer' ? 'customer' : 'admin',
  note,
});

/*
 * Customer self-service (AI Shopping Agent, Milestone 3).
 * A customer may cancel their OWN order while it has not started being prepared: Pending or Confirmed.
 * From Preparing on, the boutique may already have cut/packed it, so only the team (admin) can cancel it —
 * the admin workflow above is unchanged. Shipped/Delivered/Cancelled can never be cancelled by anyone here.
 */
export const CUSTOMER_CANCELLABLE = ['Pending', 'Confirmed'];

/** Why this customer cannot cancel the order right now, or '' when they can. */
export const customerCancelBlock = (order) => {
  if (order.orderStatus === 'Cancelled') return 'already_cancelled';
  if (order.orderStatus === 'Delivered') return 'delivered';
  if (order.orderStatus === 'Shipped') return 'shipped';
  if (!CUSTOMER_CANCELLABLE.includes(order.orderStatus)) return 'preparing';
  if (order.paymentStatus && order.paymentStatus !== 'Pending') return 'payment';
  return '';
};

/*
 * A cancellation writes down which units go back to stock (restock.items), worked out from the order's items. The
 * items can change while the order is open (a customer changes a quantity or removes a piece in the chat), so the
 * cancellation applies only to the exact order it was worked out from: same status, same updatedAt and the same
 * number of recorded modifications (every item change adds one, so a change within the same millisecond counts too).
 * If the order changed in between, it is read again and the stock lines are worked out again.
 */
const sameOrderAs = (order) => ({
  orderStatus: order.orderStatus,
  ...(order.updatedAt ? { updatedAt: order.updatedAt } : {}),
  [`modifications.${order.modifications?.length || 0}`]: { $exists: false },
});
const MAX_CANCEL_ATTEMPTS = 5;

// For a decision made on an order as it was seen a moment ago (the Admin Assistant's confirmed actions)
const sameMoment = (a, b) => new Date(a).getTime() === new Date(b).getTime();
const changedSince = () => new ApiError(409, 'This order was changed in the meantime.', { code: 'CHANGED' });

/**
 * The customer cancels their own order. Compare-and-set on the customer and the exact order that was read: ownership
 * and eligibility are checked in the same atomic write, so a second request (double click, two tabs) finds nothing
 * to cancel. Stock goes back through restoreStock (claimed per line, never twice).
 * @returns { order } the cancelled order, or { already: true, order } when it was cancelled meanwhile
 */
export const cancelOrderAsCustomer = async (orderId, customer, { reason = '' } = {}, attempt = 1) => {
  const order = await Order.findOne({ _id: orderId, customer: customer._id }).lean();
  if (!order) throw new ApiError(404, 'Order not found');
  const block = customerCancelBlock(order);
  if (block === 'already_cancelled') return { already: true, order };
  if (block) throw new ApiError(409, transitionError(order.orderStatus, 'Cancelled'), { code: 'NOT_CANCELLABLE', reason: block, current: order.orderStatus });

  const from = order.orderStatus;
  const now = new Date();
  const actor = { _id: customer._id, name: customer.name || 'Customer', role: 'customer' };
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, customer: customer._id, ...sameOrderAs(order) },
    {
      $set: { orderStatus: 'Cancelled', cancelledAt: now, cancelReason: reason || 'Cancelled by the customer', restock: { status: 'pending', items: restockLinesFor(order) } },
      $push: { statusHistory: historyEntry(from, 'Cancelled', actor, reason || 'Cancelled by the customer in the chat') },
    },
    { returnDocument: 'after', runValidators: true }
  );
  if (!updated) {
    const fresh = await Order.findOne({ _id: orderId, customer: customer._id }).lean();
    if (fresh?.orderStatus === 'Cancelled') return { already: true, order: fresh };
    // Still in the same status: something else about the order changed (for example its items) — work it out again
    if (fresh?.orderStatus === from && attempt < MAX_CANCEL_ATTEMPTS) return cancelOrderAsCustomer(orderId, customer, { reason }, attempt + 1);
    throw new ApiError(409, `This order was just updated (it is now ${fresh?.orderStatus || 'unknown'}).`, { code: 'STATUS_CHANGED', current: fresh?.orderStatus });
  }
  return { order: await restoreStock(updated._id) };
};

/**
 * Moves an order to a new status.
 * @param orderId   validated ObjectId
 * @param admin     req.user (an admin)
 * @param input     validated { status, note, shipping, cancelReason }
 *                  unchangedSince (optional): the order's updatedAt the decision was based on; any later change refuses it
 */
export const changeOrderStatus = async (orderId, admin, input, attempt = 1) => {
  const { status, note, shipping, cancelReason, unchangedSince } = input;
  const order = await Order.findById(orderId).lean();
  if (!order) throw new ApiError(404, 'Order not found');

  const from = order.orderStatus;
  if (unchangedSince && !sameMoment(order.updatedAt, unchangedSince)) throw changedSince();
  if (!allowedNextStatuses(from).includes(status)) {
    throw new ApiError(409, transitionError(from, status), { code: 'INVALID_TRANSITION', current: from });
  }

  const now = new Date();
  const set = { orderStatus: status };
  if (status === 'Shipped' && shipping) set.shipping = { ...shipping, updatedAt: now };
  if (status === 'Delivered') {
    set.deliveredAt = now;
    set.paymentStatus = 'Paid'; // Cash on Delivery is collected on delivery
  }
  if (status === 'Cancelled') {
    set.cancelledAt = now;
    set.cancelReason = cancelReason || '';
    set.restock = { status: 'pending', items: restockLinesFor(order) };
  }

  // Compare-and-set: only applies if nobody changed the status in the meantime. A cancellation also needs the items it
  // returns to stock to be the order's current ones (see sameOrderAs).
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, ...(status === 'Cancelled' ? sameOrderAs(order) : { orderStatus: from }), ...(unchangedSince ? { updatedAt: unchangedSince } : {}) },
    { $set: set, $push: { statusHistory: historyEntry(from, status, admin, note || (status === 'Cancelled' ? cancelReason : '')) } },
    { returnDocument: 'after', runValidators: true }
  );
  if (!updated) {
    const fresh = await Order.findById(orderId).select('orderStatus').lean();
    if (status === 'Cancelled' && fresh?.orderStatus === from && attempt < MAX_CANCEL_ATTEMPTS) return changeOrderStatus(orderId, admin, input, attempt + 1);
    throw new ApiError(409, `This order was just updated by someone else (it is now ${fresh?.orderStatus || 'unknown'}). Please refresh.`, {
      code: 'STATUS_CHANGED',
      current: fresh?.orderStatus,
    });
  }

  if (status === 'Cancelled') return restoreStock(updated._id);
  return updated;
};

// One restock line per PRODUCT (all sizes/colours of a product share one stock number)
const restockLinesFor = (order) => {
  const byProduct = new Map();
  for (const item of order.items) {
    const key = String(item.product);
    const line = byProduct.get(key) || { product: item.product, name: item.name, quantity: 0, state: 'pending' };
    line.quantity += item.quantity;
    byProduct.set(key, line);
  }
  return [...byProduct.values()];
};

/**
 * Gives the stock of a cancelled order back — safe to call any number of times.
 *
 * For every product line still "pending":
 *   1. CLAIM it: atomically switch the line from pending → restored on the order.
 *      Only one caller can win this switch, so stock is never added twice.
 *   2. Add the quantity back to the product.
 *      - product deleted → the line is marked "skipped" instead
 *      - database error  → the claim is undone (back to pending) so a retry can finish it
 * When no line is pending any more, restock.status becomes "done".
 */
export const restoreStock = async (orderId) => {
  const order = await Order.findById(orderId).lean();
  if (!order) throw new ApiError(404, 'Order not found');
  if (order.orderStatus !== 'Cancelled' || !order.restock?.items) return Order.findById(orderId);

  let failed = 0;
  for (const line of order.restock.items) {
    if (line.state !== 'pending') continue;

    const claimed = await Order.updateOne(
      { _id: orderId, orderStatus: 'Cancelled', restock: { $exists: true }, 'restock.items': { $elemMatch: { product: line.product, state: 'pending' } } },
      { $set: { 'restock.items.$.state': 'restored', 'restock.items.$.at': new Date() } }
    );
    if (claimed.modifiedCount !== 1) continue; // another request already handled this line

    try {
      const result = await Product.updateOne({ _id: line.product }, { $inc: { stock: line.quantity } });
      if (result.matchedCount === 0) {
        await Order.updateOne(
          { _id: orderId, 'restock.items.product': line.product },
          { $set: { 'restock.items.$.state': 'skipped', 'restock.items.$.note': 'Product no longer exists — nothing to restock' } }
        );
      }
    } catch (error) {
      failed += 1;
      console.error(`Restock failed for order ${orderId}, product ${line.product}:`, error.message);
      // Give the line back so "Retry restock" can finish it later
      await Order.updateOne(
        { _id: orderId, 'restock.items.product': line.product },
        // (and reopen the record: a parallel retry may have seen no pending line and marked it "done" meanwhile)
        { $set: { 'restock.items.$.state': 'pending', 'restock.status': 'pending' }, $unset: { 'restock.items.$.at': '', 'restock.completedAt': '' } }
      ).catch(() => {});
    }
  }

  if (!failed) {
    await Order.updateOne(
      { _id: orderId, 'restock.status': 'pending', 'restock.items.state': { $ne: 'pending' } },
      { $set: { 'restock.status': 'done', 'restock.completedAt': new Date() } }
    );
  }
  return Order.findById(orderId);
};

/**
 * Adds or updates courier details. Not allowed on cancelled orders.
 * @returns { saved, previous } — saved is false if the order was cancelled meanwhile; previous is the shipping block
 *          before this change (used to decide whether the customer-facing details changed).
 * unchangedSince (optional): the order's updatedAt this was based on; any later change refuses it.
 */
export const saveShipping = async (orderId, shipping, { unchangedSince } = {}) => {
  const order = await Order.findById(orderId).select('orderStatus').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  if (!['Preparing', 'Shipped', 'Delivered'].includes(order.orderStatus)) {
    throw new ApiError(409, 'Shipping details can be added once the order is being prepared, shipped or delivered.', {
      code: 'INVALID_STATUS',
    });
  }
  // Returns the order as it was just before this write, so two identical requests at once count as ONE change
  const before = await Order.findOneAndUpdate(
    { _id: orderId, orderStatus: { $ne: 'Cancelled' }, ...(unchangedSince ? { updatedAt: unchangedSince } : {}) },
    { $set: { shipping: { ...shipping, updatedAt: new Date() } } },
    { returnDocument: 'before', runValidators: true }
  ).lean();
  if (!before && unchangedSince) throw changedSince();
  return { saved: Boolean(before), previous: before?.shipping || null };
};
