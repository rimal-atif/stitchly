import mongoose from 'mongoose';
import Order from '../models/Order.js';
import ApiError from '../utils/ApiError.js';
import { validateCheckoutInput } from '../utils/validators.js';
import { placeOrder, toCustomerOrder } from '../services/orderService.js';
import { emitEvent, orderCreatedEvent } from '../services/automationEvents.js';
import { verifyNewOrder } from '../services/orderVerificationService.js';
import { prepareOrderNotification } from '../services/orderNotificationService.js';

/*
 * Customer orders — logged-in customers only (see routes/orderRoutes.js).
 * Customers can only ever read their OWN orders: every query includes customer: req.user._id.
 */

// POST /api/orders  body: { deliveryAddress, customerNotes, paymentMethod, expectedTotal }
export const createOrder = async (req, res) => {
  const { errors, data } = validateCheckoutInput(req.body);
  if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);

  const order = await placeOrder(req.user, data, req.body?.expectedTotal);
  // Automation: stored only after the order (and its stock changes) are saved; the push to n8n runs in the
  // background and can never fail or delay the checkout.
  // With automatic confirmation on, the "order received" e-mail is held until the verification has decided whether
  // the order is confirmed at once (then ONE combined e-mail is sent) — see services/orderNotificationService.js
  const gate = await prepareOrderNotification(order);
  await emitEvent(() => orderCreatedEvent(order, req.user), { gate });
  // Milestone 5: automatic verification (and confirmation when enabled) runs in the background
  verifyNewOrder(order._id);
  res.status(201).json({ success: true, message: 'Your order has been placed', order: toCustomerOrder(order) });
};

// GET /api/orders/my-orders?page=&limit=
export const getMyOrders = async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const filter = { customer: req.user._id };

  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  res.json({
    success: true,
    orders: orders.map(toCustomerOrder),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
};

// GET /api/orders/:orderId — 404 (not 403) for other people's orders, so ids reveal nothing
export const getMyOrder = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw new ApiError(400, 'Invalid order id');
  const order = await Order.findOne({ _id: req.params.orderId, customer: req.user._id }).lean();
  if (!order) throw new ApiError(404, 'Order not found');
  res.json({ success: true, order: toCustomerOrder(order) });
};
