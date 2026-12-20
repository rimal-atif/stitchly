import Order from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex } from '../utils/validators.js';

/*
 * Customer list and details for the admin (read only), independent of Express.
 *
 * Privacy: only safe profile fields are ever returned (never password hashes or tokens).
 * Spending: the total of the customer's orders that are NOT cancelled.
 */

// A customer who ordered on WhatsApp without an account is shown with the e-mail they gave, not the internal key
const shown = ({ contactEmail, ...c }) => (contactEmail ? { ...c, email: contactEmail, viaWhatsApp: true } : c);

const SAFE_FIELDS = { name: 1, email: 1, contactEmail: 1, phone: 1, address: 1, createdAt: 1, updatedAt: 1 };

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  spending: { totalSpending: -1, createdAt: -1, _id: -1 },
  orders: { totalOrders: -1, totalSpending: -1, _id: -1 },
};

// Order totals per customer, joined inside MongoDB (uses the { customer, createdAt } index on orders)
const orderStatsLookup = [
  {
    $lookup: {
      from: 'orders',
      let: { customerId: '$_id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$customer', '$$customerId'] } } },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            cancelledOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Cancelled'] }, 1, 0] } },
            totalSpending: { $sum: { $cond: [{ $ne: ['$orderStatus', 'Cancelled'] }, '$totalAmount', 0] } },
            lastOrderAt: { $max: '$createdAt' },
          },
        },
      ],
      as: 'orderStats',
    },
  },
  {
    $addFields: {
      totalOrders: { $ifNull: [{ $first: '$orderStats.totalOrders' }, 0] },
      cancelledOrders: { $ifNull: [{ $first: '$orderStats.cancelledOrders' }, 0] },
      totalSpending: { $ifNull: [{ $first: '$orderStats.totalSpending' }, 0] },
      lastOrderAt: { $ifNull: [{ $first: '$orderStats.lastOrderAt' }, null] },
    },
  },
];

// "0300 1234567" should be found by "03001234567", "0300-123" etc.
const phoneRegex = (term) => {
  const digits = term.replace(/\D/g, '');
  if (digits.length < 3) return null;
  return new RegExp(digits.split('').join('[\\s-]*'));
};

/** query: { search, orders: with|without, sort: newest|oldest|spending|orders, page, limit } */
export const listCustomers = async (query = {}) => {
  const { search = '', orders = '', sort = 'newest' } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));
  if (!SORTS[sort]) throw new ApiError(400, `Sort must be one of: ${Object.keys(SORTS).join(', ')}`);
  if (orders && !['with', 'without'].includes(orders)) throw new ApiError(400, 'Orders filter must be with or without');

  const match = { role: 'customer' };
  const term = String(search).trim().slice(0, 100);
  if (term) {
    const regex = new RegExp(escapeRegex(term), 'i');
    match.$or = [{ name: regex }, { email: regex }, { contactEmail: regex }, { phone: regex }];
    const phone = phoneRegex(term);
    if (phone) match.$or.push({ phone });
  }

  const [result] = await User.aggregate([
    { $match: match },
    ...orderStatsLookup,
    ...(orders === 'with' ? [{ $match: { totalOrders: { $gt: 0 } } }] : []),
    ...(orders === 'without' ? [{ $match: { totalOrders: 0 } }] : []),
    {
      $facet: {
        rows: [
          { $sort: SORTS[sort] },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          // Explicit allow-list: the password hash never leaves the database
          { $project: { name: 1, email: 1, contactEmail: 1, phone: 1, createdAt: 1, totalOrders: 1, cancelledOrders: 1, totalSpending: 1, lastOrderAt: 1 } },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ]);

  const total = result.total[0]?.count || 0;
  return {
    customers: result.rows.map(shown),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  };
};

export const customerStats = async () => {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const orderCustomerIds = await Order.distinct('customer');
  const [total, newCustomers, withOrders] = await Promise.all([
    User.countDocuments({ role: 'customer' }),
    User.countDocuments({ role: 'customer', createdAt: { $gte: since } }),
    User.countDocuments({ role: 'customer', _id: { $in: orderCustomerIds } }),
  ]);
  return { total, newLast30Days: newCustomers, withOrders, withoutOrders: total - withOrders };
};

/** Profile + purchase summary + complete order history */
export const getCustomerById = async (id) => {
  const customer = await User.findOne({ _id: id, role: 'customer' }).select(SAFE_FIELDS).lean();
  if (!customer) throw new ApiError(404, 'Customer not found');

  const orders = await Order.find({ customer: customer._id })
    .select('orderNumber items.quantity totalAmount orderStatus paymentMethod paymentStatus createdAt')
    .sort({ createdAt: -1 })
    .lean();

  const byStatus = {};
  let totalSpending = 0;
  let deliveredSpending = 0;
  let activeOrders = 0;
  orders.forEach((o) => {
    byStatus[o.orderStatus] = (byStatus[o.orderStatus] || 0) + 1;
    if (o.orderStatus !== 'Cancelled') {
      totalSpending += o.totalAmount;
      activeOrders += 1;
    }
    if (o.orderStatus === 'Delivered') deliveredSpending += o.totalAmount;
  });

  return {
    customer: shown(customer),
    summary: {
      totalOrders: orders.length,
      cancelledOrders: byStatus.Cancelled || 0,
      byStatus,
      totalSpending, // excludes cancelled orders
      deliveredSpending,
      averageOrderValue: activeOrders ? Math.round(totalSpending / activeOrders) : 0,
      firstOrderAt: orders.length ? orders[orders.length - 1].createdAt : null,
      lastOrderAt: orders.length ? orders[0].createdAt : null,
    },
    orders: orders.map((o) => ({
      _id: o._id,
      orderNumber: o.orderNumber,
      createdAt: o.createdAt,
      itemCount: o.items.reduce((s, i) => s + i.quantity, 0),
      totalAmount: o.totalAmount,
      orderStatus: o.orderStatus,
      paymentMethod: o.paymentMethod,
      paymentStatus: o.paymentStatus,
    })),
  };
};
