import mongoose from 'mongoose';
import Order, { ORDER_STATUSES } from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, validateOrderStatusInput, validateShippingInput } from '../utils/validators.js';
import { allowedNextStatuses, changeOrderStatus, restoreStock, saveShipping } from '../services/orderFulfilmentService.js';
import { emitEvent, orderShippingUpdatedEvent, orderStatusEvent } from '../services/automationEvents.js';
import { settleOrderNotification } from '../services/orderNotificationService.js';
import { audit, actorOf } from '../services/auditService.js';
import { toVerificationView } from '../services/orderVerificationService.js';

/*
 * Admin order management — mounted at /api/admin/orders (admin token required, see adminRoutes.js).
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
    email: o.customer?.email || o.deliveryAddress?.email || '',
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
  return {
    ...order,
    customer,
    statusHistory: order.statusHistory || [],
    verification: toVerificationView(order.verification),
    allowedStatuses: allowedNextStatuses(order.orderStatus),
  };
};

// GET /api/admin/orders?search=&status=&from=&to=&sort=newest|oldest&page=&limit=
export const getAdminOrders = async (req, res) => {
  const { search = '', status = '', from = '', to = '', sort = 'newest' } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

  const filter = {};
  if (status) {
    if (!ORDER_STATUSES.includes(status)) throw new ApiError(400, `Status filter must be one of: ${ORDER_STATUSES.join(', ')}`);
    filter.orderStatus = status;
  }
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = parseDay(String(from), false, 'From date');
    if (to) filter.createdAt.$lte = parseDay(String(to), true, 'To date');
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
      .populate('customer', 'name email')
      .sort({ createdAt: sort === 'oldest' ? 1 : -1, _id: sort === 'oldest' ? 1 : -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  res.json({
    success: true,
    orders: orders.map(toListRow),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
};

// GET /api/admin/orders/stats — live counts per status + sales from delivered orders
export const getOrderStats = async (req, res) => {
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
  res.json({ success: true, stats: { total, byStatus, deliveredSales } });
};

// GET /api/admin/orders/:id
export const getAdminOrder = async (req, res) => {
  const order = await Order.findById(req.params.id).populate('customer', 'name email phone').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  res.json({ success: true, order: toAdminOrder(order) });
};

// communication = the customer's WhatsApp/marketing consent (read by the automation events; never sent to the admin UI)
const reload = (id) => Order.findById(id).populate('customer', 'name email phone communication').lean();

// PATCH /api/admin/orders/:id/status  body: { status, note?, cancelReason?, shipping? }
export const updateOrderStatus = async (req, res) => {
  const { errors, data } = validateOrderStatusInput(req.body, ORDER_STATUSES);
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);

  await changeOrderStatus(req.params.id, req.user, data);
  const order = await reload(req.params.id);

  // Email automation: one event for the change that was just saved (order.cancelled for cancellations,
  // order.status_changed otherwise). Fire-and-forget — the status change has already succeeded.
  const change = [...(order.statusHistory || [])].reverse().find((h) => h.to === data.status);
  // An admin decided before the automatic verification did: the held "order received" e-mail is released first
  await settleOrderNotification(order._id);
  if (order.customer && change) await emitEvent(() => orderStatusEvent(order, order.customer, change));
  await audit({ action: 'order.status_changed', actor: actorOf(req.user), targetType: 'order', targetId: order._id, targetLabel: order.orderNumber, customer: order.customer?._id, summary: `${change?.from || '?'} → ${data.status} (manual)` });

  let message = `Order ${order.orderNumber} is now ${order.orderStatus}`;
  if (data.status === 'Cancelled') {
    const lines = order.restock?.items || [];
    const restored = lines.filter((l) => l.state === 'restored').reduce((s, l) => s + l.quantity, 0);
    message += order.restock?.status === 'done' ? ` — ${restored} item(s) returned to stock` : ' — some stock could not be restored yet, please retry';
  }
  res.json({ success: true, message, order: toAdminOrder(order) });
};

// PATCH /api/admin/orders/:id/shipping  body: { courier, trackingNumber, notes }
export const updateOrderShipping = async (req, res) => {
  const { errors, data } = validateShippingInput(req.body);
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
  if (!data.courier && !data.trackingNumber && !data.notes) throw new ApiError(400, 'Enter at least a courier, tracking number or note');

  const { order: saved, previous } = await saveShipping(req.params.id, data);
  if (!saved) throw new ApiError(409, 'This order was cancelled — shipping details cannot be added');
  const order = await reload(req.params.id);

  // Automation: only when the customer-relevant part (courier / tracking number) actually changed.
  // Internal shipping notes never trigger a message.
  const changedFields = ['courier', 'trackingNumber'].filter((f) => (previous?.[f] || '') !== (order.shipping?.[f] || ''));
  if (order.customer && changedFields.length && (order.shipping?.courier || order.shipping?.trackingNumber)) {
    await emitEvent(() => orderShippingUpdatedEvent(order, order.customer, changedFields));
  }
  res.json({ success: true, message: 'Shipping details saved', order: toAdminOrder(order) });
};

// POST /api/admin/orders/:id/restock — finishes a stock restore that was interrupted (safe to repeat)
export const retryRestock = async (req, res) => {
  const order = await Order.findById(req.params.id).select('orderStatus restock').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  if (order.orderStatus !== 'Cancelled' || !order.restock) throw new ApiError(409, 'Only cancelled orders have stock to restore');
  if (order.restock.status === 'done') throw new ApiError(409, 'Stock for this order has already been restored', { code: 'ALREADY_RESTORED' });

  await restoreStock(req.params.id);
  const fresh = await reload(req.params.id);
  res.json({
    success: true,
    message: fresh.restock?.status === 'done' ? 'Stock restored' : 'Some stock could not be restored — please try again',
    order: toAdminOrder(fresh),
  });
};
