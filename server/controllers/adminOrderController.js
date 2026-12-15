import * as orders from '../services/orderAdminService.js';

/*
 * Admin order management — mounted at /api/admin/orders (admin token required, see adminRoutes.js).
 * Rules, events and audit: services/orderAdminService.js and services/orderFulfilmentService.js.
 */

// GET /api/admin/orders?search=&status=&from=&to=&sort=newest|oldest&page=&limit=
export const getAdminOrders = async (req, res) => {
  res.json({ success: true, ...(await orders.listOrders(req.query)) });
};

// GET /api/admin/orders/stats — live counts per status + sales from delivered orders
export const getOrderStats = async (req, res) => {
  res.json({ success: true, stats: await orders.orderStats() });
};

// GET /api/admin/orders/:id
export const getAdminOrder = async (req, res) => {
  res.json({ success: true, order: await orders.getOrderById(req.params.id) });
};

// PATCH /api/admin/orders/:id/status  body: { status, note?, cancelReason?, shipping? }
export const updateOrderStatus = async (req, res) => {
  const { message, order } = await orders.updateStatus(req.params.id, req.user, req.body);
  res.json({ success: true, message, order });
};

// PATCH /api/admin/orders/:id/shipping  body: { courier, trackingNumber, notes }
export const updateOrderShipping = async (req, res) => {
  const { order } = await orders.updateShipping(req.params.id, req.user, req.body);
  res.json({ success: true, message: 'Shipping details saved', order });
};

// POST /api/admin/orders/:id/restock — finishes a stock restore that was interrupted (safe to repeat)
export const retryRestock = async (req, res) => {
  const { message, order } = await orders.finishRestock(req.params.id, req.user);
  res.json({ success: true, message, order });
};
