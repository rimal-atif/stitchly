import mongoose from 'mongoose';
import Order, { ORDER_STATUSES } from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, validateOrderStatusInput, validateShippingInput } from '../utils/validators.js';
import { allowedNextStatuses, changeOrderStatus, restoreStock, saveShipping } from './orderFulfilmentService.js';
import { emitEvent, orderShippingUpdatedEvent, orderStatusEvent } from './automationEvents.js';
import { settleOrderNotification } from './orderNotificationService.js';
import { audit, actorOf, auditFailures, changesBetween, describeChanges } from './auditService.js';
import { toVerificationView } from './orderVerificationService.js';

/*
 * Admin order management, independent of Express: the order list and details, and every admin change together with
 * its customer event and audit record. The order workflow itself is in orderFulfilmentService.js.
 */

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// "2026-11-28" → Date at the start (or end) of that day, local server time. Invalid → error.
const parseDay = (value, endOfDay, field) => {
  if (!DATE_REGEX.test(value)) throw new ApiError(400, `${field} must be a date like 2026-11-28`);
  const d = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, `${field} is not a valid date`);
  return d;
};

// Shape used by the admin list
const toListRow = (o) => ({
  _id: o._id,
  orderNumber: o.orderNumber,
  customer: {
    _id: o.customer?._id || null,
    name: o.customer?.name || o.deliveryAddress?.fullName || 'Deleted customer',
    email: o.customer?.contactEmail || o.customer?.email || o.deliveryAddress?.email || '',
    exists: Boolean(o.customer?._id),
  },
  itemCount: o.items.reduce((sum, i) => sum + i.quantity, 0),
  totalAmount: o.totalAmount,
  paymentMethod: o.paymentMethod,
  paymentStatus: o.paymentStatus,
  orderStatus: o.orderStatus,
  createdAt: o.createdAt,
});

// Full details for the admin page (+ which actions are allowed right now)
const toAdminOrder = (o) => {
  const order = typeof o.toObject === 'function' ? o.toObject() : o;
  // The customer's consent block is loaded for the automation events only — not part of the admin view
  let customer = order.customer;
  if (customer && customer.communication !== undefined) {
    const { communication, ...rest } = customer; // eslint-disable-line no-unused-vars
    customer = rest;
  }
  if (customer?.contactEmail) {
    const { contactEmail, ...rest } = customer; // a WhatsApp guest: the address they gave, not the internal key
    customer = { ...rest, email: contactEmail };
  }
  return {
    ...order,
    customer,
    statusHistory: order.statusHistory || [],
    verification: toVerificationView(order.verification),
    allowedStatuses: allowedNextStatuses(order.orderStatus),
  };
};

/**
 * query: { search, status, from, to, sort: newest|oldest, page, limit }. from/to are dates like 2026-11-28, or Date objects
 * (inclusive, used as they are) from code that works with exact times: a query string can never contain those.
 */
export const listOrders = async (query = {}) => {
  const { search = '', status = '', from = '', to = '', sort = 'newest' } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));

  const filter = {};
  if (status) {
    if (!ORDER_STATUSES.includes(status)) throw new ApiError(400, `Status filter must be one of: ${ORDER_STATUSES.join(', ')}`);
    filter.orderStatus = status;
  }
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from instanceof Date ? from : parseDay(String(from), false, 'From date');
    if (to) filter.createdAt.$lte = to instanceof Date ? to : parseDay(String(to), true, 'To date');
    if (from && to && filter.createdAt.$gte > filter.createdAt.$lte) throw new ApiError(400, 'From date must be before To date');
  }
  if (!['newest', 'oldest'].includes(sort)) throw new ApiError(400, 'Sort must be newest or oldest');

  // Search: order number, order id, customer name/email (account or delivery details)
  const term = String(search).trim().slice(0, 100);
  if (term) {
    const regex = new RegExp(escapeRegex(term), 'i');
    const users = await User.find({ role: 'customer', $or: [{ name: regex }, { email: regex }] }).select('_id').lean();
    filter.$or = [
      { orderNumber: regex },
      { 'deliveryAddress.fullName': regex },
      { 'deliveryAddress.email': regex },
      { customer: { $in: users.map((u) => u._id) } },
    ];
    if (mongoose.isValidObjectId(term) && term.length === 24) filter.$or.push({ _id: term });
  }

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .populate('customer', 'name email contactEmail')
      .sort({ createdAt: sort === 'oldest' ? 1 : -1, _id: sort === 'oldest' ? 1 : -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  return {
    orders: orders.map(toListRow),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  };
};

/** Live counts per status + sales from delivered orders */
export const orderStats = async () => {
  const rows = await Order.aggregate([
    { $group: { _id: '$orderStatus', count: { $sum: 1 }, amount: { $sum: '$totalAmount' } } },
  ]);
  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]));
  let total = 0;
  let deliveredSales = 0;
  rows.forEach((r) => {
    if (r._id in byStatus) byStatus[r._id] = r.count;
    total += r.count;
    if (r._id === 'Delivered') deliveredSales = r.amount;
  });
  return { total, byStatus, deliveredSales };
};

export const getOrderById = async (id) => {
  const order = await Order.findById(id).populate('customer', 'name email contactEmail phone').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  return toAdminOrder(order);
};

// communication = the customer's WhatsApp/marketing consent (read by the automation events; never sent to the admin UI)
const reload = (id) => Order.findById(id).populate('customer', 'name email contactEmail phone communication').lean();

const entryFor = (action, admin, order) => ({
  action,
  actor: actorOf(admin),
  targetType: 'order',
  targetId: order._id,
  targetLabel: order.orderNumber,
  customer: order.customer?._id || order.customer,
});

/**
 * Moves an order to a new status. input: { status, note?, cancelReason?, shipping? }
 * unchangedSince (optional): the order's updatedAt the admin decided on; refused (409 CHANGED) if it was changed since.
 * @returns { order, message }
 */
export const updateStatus = async (id, admin, input, { unchangedSince } = {}) => {
  const { errors, data } = validateOrderStatusInput(input, ORDER_STATUSES);
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);

  await changeOrderStatus(id, admin, { ...data, unchangedSince });
  const order = await reload(id);

  // Email automation: one event for the change that was just saved (order.cancelled for cancellations,
  // order.status_changed otherwise). Fire-and-forget — the status change has already succeeded.
  const change = [...(order.statusHistory || [])].reverse().find((h) => h.to === data.status);
  // An admin decided before the automatic verification did: the held "order received" e-mail is released first
  await settleOrderNotification(order._id);
  if (order.customer && change) await emitEvent(() => orderStatusEvent(order, order.customer, change));
  await audit({ ...entryFor('order.status_changed', admin, order), summary: `${change?.from || '?'} → ${data.status} (manual)` });

  let message = `Order ${order.orderNumber} is now ${order.orderStatus}`;
  if (data.status === 'Cancelled') {
    const lines = order.restock?.items || [];
    const restored = lines.filter((l) => l.state === 'restored').reduce((s, l) => s + l.quantity, 0);
    message += order.restock?.status === 'done' ? ` — ${restored} item(s) returned to stock` : ' — some stock could not be restored yet, please retry';
  }
  return { message, order: toAdminOrder(order) };
};

/** Adds or changes the courier details. input: { courier, trackingNumber, notes }; unchangedSince as in updateStatus. */
export const updateShipping = async (id, admin, input, { unchangedSince } = {}) => {
  const { errors, data } = validateShippingInput(input);
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
  if (!data.courier && !data.trackingNumber && !data.notes) throw new ApiError(400, 'Enter at least a courier, tracking number or note');

  const target = await Order.findById(id).select('orderNumber customer').lean();
  if (!target) throw new ApiError(404, 'Order not found');
  const previous = await auditFailures(entryFor('order.shipping_updated', admin, target), async () => {
    const result = await saveShipping(id, data, { unchangedSince });
    if (!result.saved) throw new ApiError(409, 'This order was cancelled — shipping details cannot be added');
    return result.previous;
  });
  const order = await reload(id);

  // The notes are free text (they may mention the customer), so only the fact that they changed is recorded
  const changes = changesBetween(previous, data, ['courier', 'trackingNumber', 'notes'], { opaque: ['notes'] });
  if (changes.length) await audit({ ...entryFor('order.shipping_updated', admin, order), summary: describeChanges(changes), details: { changes } });

  // Automation: only when the customer-relevant part (courier / tracking number) actually changed.
  // Internal shipping notes never trigger a message.
  const changedFields = ['courier', 'trackingNumber'].filter((f) => (previous?.[f] || '') !== (order.shipping?.[f] || ''));
  if (order.customer && changedFields.length && (order.shipping?.courier || order.shipping?.trackingNumber)) {
    await emitEvent(() => orderShippingUpdatedEvent(order, order.customer, changedFields));
  }
  return { order: toAdminOrder(order) };
};

/** Finishes a stock restore that was interrupted (safe to repeat). */
export const finishRestock = async (id, admin) => {
  const order = await Order.findById(id).select('orderNumber customer orderStatus restock').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  if (order.orderStatus !== 'Cancelled' || !order.restock) throw new ApiError(409, 'Only cancelled orders have stock to restore');
  if (order.restock.status === 'done') throw new ApiError(409, 'Stock for this order has already been restored', { code: 'ALREADY_RESTORED' });

  await restoreStock(id);
  const fresh = await reload(id);
  const done = fresh.restock?.status === 'done';
  await audit({
    ...entryFor('order.restock_retried', admin, order),
    outcome: done ? 'success' : 'failed',
    summary: done ? 'Remaining stock of the cancelled order returned' : 'Some stock could not be returned yet',
    details: { restock: { from: order.restock.status, to: fresh.restock?.status } },
  });
  return { message: done ? 'Stock restored' : 'Some stock could not be restored — please try again', order: toAdminOrder(fresh) };
};
