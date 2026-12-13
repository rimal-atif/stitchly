import Order from '../models/Order.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { normalizePakistaniMobile } from '../utils/validators.js';
import { deliveryFeeFor, MAX_QTY_PER_ITEM } from '../config/orders.js';
import { findVisibleProduct } from './catalogService.js';
import { matchOption } from './cartService.js';
import { emitEvents, stockAlertEvents } from './automationEvents.js';
import { sellingPrice } from '../utils/pricing.js';

/*
 * Customer changes to their own order (AI Shopping Agent, Milestone 3). Used by the support chat.
 *
 * Eligibility (explicit policy, documented in docs/MILESTONE3-ORDER-TRACKING-MODIFICATION.md):
 *   delivery address / contact number   Pending or Confirmed (nothing has been packed or handed to a courier)
 *   size / colour / quantity / remove   Pending only (stock and totals change; once confirmed the team may
 *                                       already be working on it)
 *   anything else, or a later status    the team (human handover) — never changed automatically
 * Payment is Cash on Delivery and unpaid until delivery, so a changed total is simply the new amount to pay on
 * delivery; nothing is refunded or charged. An order whose payment status is not "Pending" is never changed here.
 *
 * Every change is planned first (preview with old/new values and the total difference, shown to the customer),
 * then applied only after confirmation with a compare-and-set on (id, customer, status, updatedAt): if the order
 * changed in between (status moved, another change, a second tab), nothing is applied and the customer gets a
 * fresh preview. Stock is reserved with a conditional atomic update before the order is written and given back
 * if the write does not happen, so stock can never be lost or counted twice.
 */

export const ADDRESS_STATUSES = ['Pending', 'Confirmed'];
export const ITEM_STATUSES = ['Pending'];
export const MODIFICATION_TYPES = ['address', 'phone', 'size', 'color', 'quantity', 'remove_item'];
const ITEM_TYPES = ['size', 'color', 'quantity', 'remove_item'];

/** '' when allowed, else a reason code: shipped | delivered | cancelled | preparing | confirmed | payment */
export const modificationBlock = (order, type) => {
  if (order.orderStatus === 'Cancelled') return 'cancelled';
  if (order.orderStatus === 'Delivered') return 'delivered';
  if (order.orderStatus === 'Shipped') return 'shipped';
  if (order.paymentStatus && order.paymentStatus !== 'Pending') return 'payment';
  const allowed = ITEM_TYPES.includes(type) ? ITEM_STATUSES : ADDRESS_STATUSES;
  if (!allowed.includes(order.orderStatus)) return order.orderStatus === 'Confirmed' ? 'confirmed' : 'preparing';
  return '';
};

const fail = (status, message, code, extra = {}) => new ApiError(status, message, { code, ...extra });

export const validateStreet = (value) => {
  const v = String(value || '').trim().replace(/\s+/g, ' ');
  if (v.length < 5) return { error: 'Please type the complete address (house, street and area).' };
  if (v.length > 250) return { error: 'The address cannot be longer than 250 characters.' };
  return { value: v };
};
export const validateCity = (value) => {
  const v = String(value || '').trim().replace(/\s+/g, ' ');
  if (v.length < 2 || v.length > 60 || !/^[\p{L} .'-]+$/u.test(v)) return { error: 'Please type a valid city name.' };
  return { value: v.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) };
};
export const validatePhone = (value) => {
  const v = normalizePakistaniMobile(value);
  return v ? { value: v } : { error: 'Please type a valid Pakistani mobile number, e.g. 0300 1234567.' };
};

const recalc = (items) => {
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const deliveryCharges = deliveryFeeFor(subtotal);
  return { subtotal, deliveryCharges, totalAmount: subtotal + deliveryCharges };
};

/**
 * Works out a change without saving it. `change`:
 *   { type: 'address', street, city }   { type: 'phone', phone }
 *   { type: 'size'|'color', itemIndex, value }   { type: 'quantity', itemIndex, quantity }   { type: 'remove_item', itemIndex }
 * Returns { preview, apply } where preview is what the customer sees and apply is what will be written.
 */
export const planModification = async (order, change) => {
  if (!MODIFICATION_TYPES.includes(change?.type)) throw fail(400, 'This change is not supported.', 'UNSUPPORTED');
  const block = modificationBlock(order, change.type);
  if (block) throw fail(409, 'This order can no longer be changed automatically.', 'NOT_MODIFIABLE', { reason: block, current: order.orderStatus });
  const totalBefore = order.totalAmount;

  if (change.type === 'address' || change.type === 'phone') {
    const old = order.deliveryAddress;
    const next = { ...old };
    if (change.type === 'address') {
      const street = validateStreet(change.street);
      const city = validateCity(change.city);
      if (street.error) throw fail(400, street.error, 'INVALID', { field: 'street' });
      if (city.error) throw fail(400, city.error, 'INVALID', { field: 'city' });
      next.street = street.value;
      next.city = city.value;
      if (next.city.toLowerCase() !== String(old.city || '').toLowerCase()) next.province = ''; // the old province may not apply
      if (next.street === old.street && next.city === old.city) throw fail(400, 'That is already the delivery address of this order.', 'UNCHANGED');
    } else {
      const phone = validatePhone(change.phone);
      if (phone.error) throw fail(400, phone.error, 'INVALID', { field: 'phone' });
      if (phone.value === old.phone) throw fail(400, 'That is already the contact number of this order.', 'UNCHANGED');
      next.phone = phone.value;
    }
    const summary = change.type === 'address'
      ? `Delivery address: ${[old.street, old.city].filter(Boolean).join(', ')} → ${[next.street, next.city].join(', ')}`
      : `Contact number: ${old.phone} → ${next.phone}`;
    return {
      preview: {
        type: change.type,
        before: change.type === 'address' ? { street: old.street, city: old.city } : { phone: old.phone },
        after: change.type === 'address' ? { street: next.street, city: next.city } : { phone: next.phone },
        totalBefore, totalAfter: totalBefore, difference: 0,
      },
      apply: { set: { deliveryAddress: next }, stock: [], summary },
    };
  }

  // ---- product changes: re-read the live product (active, options, stock) ----
  const idx = Number(change.itemIndex);
  const item = order.items[idx];
  if (!item) throw fail(400, 'That item is not in this order.', 'NO_ITEM');
  const items = order.items.map((i) => ({ ...i }));
  const stock = []; // [{ product, delta }] delta < 0 takes stock, > 0 gives it back
  let summary = '';

  if (change.type === 'remove_item') {
    if (items.length < 2) throw fail(400, 'This is the only item in the order — to remove it, cancel the order instead.', 'LAST_ITEM');
    items.splice(idx, 1);
    stock.push({ product: item.product, delta: item.quantity });
    summary = `Removed ${item.quantity} × ${item.name}${item.size ? ` (${item.size}${item.color ? `, ${item.color}` : ''})` : item.color ? ` (${item.color})` : ''}`;
  } else {
    const product = await findVisibleProduct(item.product);
    if (!product) throw fail(409, `${item.name} is no longer available, so it can't be changed here.`, 'UNAVAILABLE');
    if (change.type === 'size' || change.type === 'color') {
      const options = change.type === 'size' ? product.sizes : product.colors;
      const value = matchOption(options, change.value);
      if (!value) throw fail(400, `That ${change.type === 'size' ? 'size' : 'colour'} is not available. Available: ${options.join(', ') || 'none'}.`, 'BAD_OPTION', { options });
      if (value === item[change.type]) throw fail(400, `This item is already ${value}.`, 'UNCHANGED');
      // Same product, so the shared stock does not change; the price agreed at order time is kept
      const twin = items.findIndex((i, n) => n !== idx && String(i.product) === String(item.product) && (change.type === 'size' ? i.size === value && i.color === item.color : i.color === value && i.size === item.size));
      if (twin >= 0) throw fail(400, 'The order already has this product in that option — change its quantity instead.', 'DUPLICATE_LINE');
      summary = `${item.name}: ${change.type === 'size' ? 'size' : 'colour'} ${item[change.type] || '—'} → ${value}`;
      items[idx][change.type] = value;
    } else if (change.type === 'quantity') {
      const q = Number.parseInt(change.quantity, 10);
      if (!(q >= 1 && q <= MAX_QTY_PER_ITEM)) throw fail(400, `The quantity must be between 1 and ${MAX_QTY_PER_ITEM}.`, 'BAD_QTY');
      if (q === item.quantity) throw fail(400, `This item is already quantity ${q}.`, 'UNCHANGED');
      const delta = q - item.quantity;
      if (delta > 0) {
        if (product.stock < delta) throw fail(409, `Only ${product.stock} more ${product.stock === 1 ? 'is' : 'are'} in stock.`, 'STOCK', { canAdd: product.stock });
        // More pieces at the price agreed for this order would be a silent discount if the price went up since:
        // in that case the team handles it
        const live = sellingPrice(product);
        if (live !== item.price) {
          throw fail(409, 'The price of this item has changed since you ordered it, so more pieces can\'t be added automatically.', 'PRICE_CHANGED', { livePrice: live });
        }
      }
      stock.push({ product: item.product, delta: -delta });
      summary = `${item.name}: quantity ${item.quantity} → ${q}`;
      items[idx].quantity = q;
      items[idx].lineTotal = item.price * q;
    }
  }
  const totals = recalc(items);
  return {
    preview: {
      type: change.type,
      itemName: item.name,
      before: { size: item.size, color: item.color, quantity: item.quantity, lineTotal: item.lineTotal },
      after: change.type === 'remove_item' ? null : { size: items[idx].size, color: items[idx].color, quantity: items[idx].quantity, lineTotal: items[idx].lineTotal },
      subtotalBefore: order.subtotal, subtotalAfter: totals.subtotal,
      deliveryBefore: order.deliveryCharges, deliveryAfter: totals.deliveryCharges,
      totalBefore, totalAfter: totals.totalAmount, difference: totals.totalAmount - totalBefore,
    },
    apply: { set: { items, ...totals }, stock, summary },
  };
};

/**
 * Applies a planned change. `expected` = { updatedAt } of the order the preview was built from.
 * Returns the updated order. Throws 409 CHANGED when the order is no longer what the customer saw.
 */
export const applyModification = async (orderId, customer, change, expected) => {
  const order = await Order.findOne({ _id: orderId, customer: customer._id }).lean();
  if (!order) throw fail(404, 'Order not found', 'NOT_FOUND');
  if (expected?.updatedAt && new Date(order.updatedAt).getTime() !== new Date(expected.updatedAt).getTime()) {
    throw fail(409, 'This order has changed since you saw the summary.', 'CHANGED', { current: order.orderStatus });
  }
  const { preview, apply } = await planModification(order, change); // eligibility, validation and stock checked again

  // 1) reserve stock (only for increases), conditionally and atomically
  const taken = [];
  const alerts = [];
  try {
    for (const s of apply.stock.filter((x) => x.delta < 0)) {
      const qty = -s.delta;
      const res = await Product.findOneAndUpdate({ _id: s.product, isActive: true, stock: { $gte: qty } }, { $inc: { stock: -qty } }, { returnDocument: 'after' }).lean();
      if (!res) throw fail(409, 'There is not enough stock for this change any more.', 'STOCK');
      taken.push(s);
      alerts.push(...stockAlertEvents(res, res.stock + qty, res.stock));
    }
    // 2) write the order only if it is still exactly what was checked (status, owner, last update)
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, customer: customer._id, orderStatus: order.orderStatus, updatedAt: order.updatedAt },
      {
        $set: apply.set,
        $push: { modifications: { at: new Date(), by: customer._id, byRole: 'customer', type: change.type, summary: apply.summary.slice(0, 500), totalBefore: preview.totalBefore, totalAfter: preview.totalAfter } },
      },
      { returnDocument: 'after', runValidators: true }
    ).lean();
    if (!updated) throw fail(409, 'This order has just been changed, so nothing was applied.', 'CHANGED');
    // 3) stock given back by a decrease / removed item (after the order is saved, so it can't be given twice)
    for (const s of apply.stock.filter((x) => x.delta > 0)) await Product.updateOne({ _id: s.product }, { $inc: { stock: s.delta } });
    if (alerts.length) await emitEvents(alerts);
    return { order: updated, preview };
  } catch (err) {
    for (const s of taken) await Product.updateOne({ _id: s.product }, { $inc: { stock: -s.delta } }).catch(() => {});
    throw err;
  }
};
