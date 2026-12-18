import Order, { ORDER_STATUSES } from '../models/Order.js';

/*
 * Sales figures from the orders collection. Read-only. Two different questions are answered with two different sets of
 * orders, and the two are never added together:
 *
 *   ORDERS PLACED in a period (by createdAt)
 *     placed.count       orders that are not cancelled
 *     placed.grossSales  their totalAmount: products + delivery charges, as ordered. Money ordered, NOT money received.
 *     placed.average     grossSales / count (average order value)
 *     cancelled          cancelled orders placed in the period, always reported apart
 *
 *   DELIVERED REVENUE in a period (by delivery date)
 *     delivered.revenue  totalAmount of orders that are Delivered AND Paid (Cash on Delivery is marked Paid when the
 *                        order is delivered). An order counts once, in the period it was delivered, whenever it was placed.
 *     delivered.unpaid   Delivered orders whose payment is not Paid (Pending, Failed, Refunded): reported, never counted.
 *
 * The delivery date is deliveredAt, else the status history entry "Delivered". Delivered orders with neither can only be
 * counted for all time; `undatedDelivered` says how many there are.
 *
 * totalAmount and the line totals are the stored snapshots from checkout, so later price changes do not alter past sales.
 * A range is { from, to }: from included, to excluded, null = no limit (utils/pakistanTime.js).
 */

const inRange = ({ from, to }) => ({ ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) });
const dateFilter = (field, range) => (range.from || range.to ? { [field]: inRange(range) } : {});

// When an order was delivered (see above); null when unknown
export const DELIVERED_AT = {
  $ifNull: [
    '$deliveredAt',
    {
      $max: {
        $map: {
          input: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $eq: ['$$h.to', 'Delivered'] } } },
          as: 'h',
          in: '$$h.changedAt',
        },
      },
    },
  ],
};

/** Number and value of the orders PLACED in the range, per status. */
export const ordersByStatus = async (range = {}) => {
  const rows = await Order.aggregate([
    { $match: dateFilter('createdAt', range) },
    { $group: { _id: '$orderStatus', count: { $sum: 1 }, amount: { $sum: '$totalAmount' } } },
  ]);
  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, { count: 0, amount: 0 }]));
  rows.forEach((r) => { if (byStatus[r._id]) byStatus[r._id] = { count: r.count, amount: r.amount }; });
  return byStatus;
};

/** Placed orders and delivered revenue of one range (definitions above). */
export const getSalesReport = async (range = {}) => {
  const [byStatus, deliveredRows, undatedDelivered] = await Promise.all([
    ordersByStatus(range),
    Order.aggregate([
      { $match: { orderStatus: 'Delivered' } },
      { $set: { _deliveredAt: DELIVERED_AT } },
      { $match: dateFilter('_deliveredAt', range) },
      { $group: { _id: { $eq: ['$paymentStatus', 'Paid'] }, count: { $sum: 1 }, amount: { $sum: '$totalAmount' }, delivery: { $sum: { $ifNull: ['$deliveryCharges', 0] } } } },
    ]),
    Order.countDocuments({ orderStatus: 'Delivered', deliveredAt: null, 'statusHistory.to': { $ne: 'Delivered' } }),
  ]);

  let count = 0;
  let grossSales = 0;
  Object.entries(byStatus).forEach(([status, v]) => {
    if (status === 'Cancelled') return;
    count += v.count;
    grossSales += v.amount;
  });
  const paid = deliveredRows.find((r) => r._id === true) || { count: 0, amount: 0, delivery: 0 };
  const unpaid = deliveredRows.find((r) => r._id === false) || { count: 0, amount: 0 };
  return {
    placed: { count, grossSales, average: count ? Math.round(grossSales / count) : 0 },
    cancelled: byStatus.Cancelled,
    byStatus,
    delivered: {
      count: paid.count,
      revenue: paid.amount,
      deliveryCharges: paid.delivery, // included in revenue
      unpaid: { count: unpaid.count, amount: unpaid.amount },
    },
    undatedDelivered,
  };
};

const changeOf = (now, before) => ({ difference: now - before, percent: before ? Math.round(((now - before) / before) * 1000) / 10 : null });

/** Two ranges side by side. percent is null when the earlier figure is 0 (a percentage would be meaningless). */
export const compareSales = async (current, previous) => {
  const [a, b] = await Promise.all([getSalesReport(current), getSalesReport(previous)]);
  return {
    current: a,
    previous: b,
    change: {
      orders: changeOf(a.placed.count, b.placed.count),
      grossSales: changeOf(a.placed.grossSales, b.placed.grossSales),
      average: changeOf(a.placed.average, b.placed.average),
      revenue: changeOf(a.delivered.revenue, b.delivered.revenue),
    },
  };
};

/**
 * Best sellers among the orders PLACED in the range that are not cancelled. `amount` is the sum of the line totals
 * (products only, no delivery charges); `deliveredUnits` are the units in orders already delivered.
 */
export const getBestSellers = async (range = {}, { by = 'units', limit = 5 } = {}) => {
  const rows = await Order.aggregate([
    { $match: { orderStatus: { $ne: 'Cancelled' }, ...dateFilter('createdAt', range) } },
    { $sort: { createdAt: 1 } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.product',
        name: { $last: '$items.name' },
        units: { $sum: '$items.quantity' },
        amount: { $sum: '$items.lineTotal' },
        deliveredUnits: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Delivered'] }, '$items.quantity', 0] } },
        orders: { $addToSet: '$_id' },
      },
    },
    { $set: { orders: { $size: '$orders' } } },
    { $sort: by === 'revenue' ? { amount: -1, units: -1, _id: 1 } : { units: -1, amount: -1, _id: 1 } },
    { $limit: limit },
    { $lookup: { from: 'products', localField: '_id', foreignField: '_id', pipeline: [{ $project: { name: 1, stock: 1, isActive: 1 } }], as: 'product' } },
    { $set: { product: { $first: '$product' } } },
  ]);
  return rows.map((r) => ({
    productId: String(r._id),
    name: r.product?.name || r.name, // a deleted product keeps its name from the order
    exists: Boolean(r.product),
    stock: r.product?.stock ?? null,
    units: r.units,
    deliveredUnits: r.deliveredUnits,
    amount: r.amount,
    orders: r.orders,
  }));
};
