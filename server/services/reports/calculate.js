import AutomationEvent from '../../models/AutomationEvent.js';
import MonitoringState from '../../models/MonitoringState.js';
import Order, { ORDER_STATUSES } from '../../models/Order.js';
import OrderAlert from '../../models/OrderAlert.js';
import Product from '../../models/Product.js';
import SystemAlert from '../../models/SystemAlert.js';
import User from '../../models/User.js';
import { monitoringEnabled } from '../../config/monitoring.js';
import { showDateTime } from '../../utils/pakistanTime.js';
import { LOW_STOCK_THRESHOLD } from '../catalogService.js';
import { getInventoryInsights } from '../inventoryInsightsService.js';
import { DELIVERED_AT } from '../salesAnalyticsService.js';
import { dayKeys, dayLabel, periodLabel, weekBefore } from './period.js';

/*
 * All figures of a business report, straight from MongoDB. Read-only. docs/BUSINESS-REPORTS.md gives every formula; the definitions
 * are those of salesAnalyticsService.js (the Admin Assistant), so both give the same numbers.
 *
 *   orders placed     by createdAt, with the status they have when the report is made
 *   completed sales   Delivered orders by their delivery date; revenue = those that are also Paid
 *   money             added up as whole paisa (1/100 rupee) inside MongoDB, so no rounding error can build up
 *
 * Old records can lack a field or hold text: such a value counts as 0, the order itself still counts, and `dataIssues` says how many.
 */
const TOP = 10;
const LIST = 20;
const MAX_AMOUNT = 1e10; // rupees; anything above is a broken record
const MAX_UNITS = 1e6;
const rupees = (paisa) => paisa / 100;
const rate = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const within = ({ from, to }) => ({ $gte: from, $lt: to });
const dayOf = (date) => ({ $dateToString: { date, format: '%Y-%m-%d', timezone: '+05:00' } });

// A usable number from 0 to max, changed by `then` ('$$v'), or null
const usable = (expr, max, then = '$$v') => ({
  $let: {
    vars: { v: { $convert: { input: expr, to: 'double', onError: null, onNull: null } } },
    in: { $cond: [{ $and: [{ $gte: ['$$v', 0] }, { $lte: ['$$v', max] }] }, then, null] },
  },
});
const paisa = (expr) => usable(expr, MAX_AMOUNT, { $toLong: { $round: [{ $multiply: ['$$v', 100] }, 0] } });
const missing = (field) => ({ $sum: { $cond: [{ $eq: [field, null] }, 1, 0] } });

// ---------------------------------------------------------------- orders
const placedOrders = (p) =>
  Order.aggregate([
    { $match: { createdAt: within(p) } },
    { $project: { orderStatus: 1, paymentStatus: 1, paymentMethod: 1, day: dayOf('$createdAt'), total: paisa('$totalAmount'), delivery: paisa({ $ifNull: ['$deliveryCharges', 0] }) } },
    {
      $group: {
        _id: { status: '$orderStatus', payment: '$paymentStatus', method: '$paymentMethod', day: '$day' },
        count: { $sum: 1 },
        amount: { $sum: '$total' },
        delivery: { $sum: '$delivery' },
        bad: missing('$total'),
      },
    },
  ]);

// The date is also looked up in the status history, for orders saved before the field existed
const CANCELLED_AT = {
  $ifNull: [
    '$cancelledAt',
    { $max: { $map: { input: { $filter: { input: { $ifNull: ['$statusHistory', []] }, as: 'h', cond: { $eq: ['$$h.to', 'Cancelled'] } } }, as: 'h', in: '$$h.changedAt' } } },
  ],
};
const reachedStatus = (p, status, at) =>
  Order.aggregate([
    { $match: { orderStatus: status } },
    { $project: { paymentStatus: 1, at, total: paisa('$totalAmount') } },
    { $match: { at: within(p) } },
    { $group: { _id: { payment: '$paymentStatus', day: dayOf('$at') }, count: { $sum: 1 }, amount: { $sum: '$total' }, bad: missing('$total') } },
  ]);

const add = (rows, test = () => true) =>
  rows.filter(test).reduce((a, r) => ({ count: a.count + r.count, amount: a.amount + r.amount, delivery: a.delivery + (r.delivery || 0) }), { count: 0, amount: 0, delivery: 0 });
const money = ({ count, amount }) => ({ count, value: rupees(amount) });
const groupBy = (rows, key) =>
  [...new Set(rows.map((r) => r._id[key] || ''))]
    .sort()
    .map((name) => ({ name: name || 'Not recorded', ...money(add(rows, (r) => (r._id[key] || '') === name)) }))
    .sort((a, b) => b.count - a.count);
const cancelled = (r) => r._id.status === 'Cancelled';
const kept = (r) => !cancelled(r);

const orderFigures = async (p) => {
  const [placed, delivered, cancelledNow] = await Promise.all([placedOrders(p), reachedStatus(p, 'Delivered', DELIVERED_AT), reachedStatus(p, 'Cancelled', CANCELLED_AT)]);
  const paid = (r) => r._id.payment === 'Paid';
  const all = add(placed);
  const net = add(placed, kept);
  const lost = add(placed, cancelled);
  return {
    rows: { placed, delivered },
    badAmounts: [...placed, ...delivered].reduce((s, r) => s + r.bad, 0),
    unknownStatus: add(placed, (r) => !ORDER_STATUSES.includes(r._id.status)).count,
    overview: {
      ordersPlaced: all.count,
      grossOrderValue: rupees(all.amount),
      netOrders: net.count,
      netOrderValue: rupees(net.amount),
      deliveryCharges: rupees(net.delivery), // included in the net value
      averageOrderValue: net.count ? rupees(Math.round(net.amount / net.count)) : null,
      completedSales: money(add(delivered)),
      revenue: money(add(delivered, paid)),
      deliveredNotPaid: money(add(delivered, (r) => !paid(r))),
    },
    byStatus: ORDER_STATUSES.map((status) => ({ status, ...money(add(placed, (r) => r._id.status === status)) })),
    cancellations: { ofOrdersPlaced: lost.count, value: rupees(lost.amount), rate: rate(lost.count, all.count), cancelledInPeriod: money(add(cancelledNow)) },
    byPaymentMethod: groupBy(placed, 'method'),
    byPaymentStatus: groupBy(placed, 'payment'),
  };
};

const byDay = (p, { placed, delivered }) =>
  dayKeys(p).map((day) => {
    const today = (r) => r._id.day === day;
    const done = add(delivered, today);
    return {
      day,
      label: dayLabel(day),
      ordersPlaced: add(placed, today).count,
      cancelled: add(placed, (r) => today(r) && cancelled(r)).count,
      netOrderValue: rupees(add(placed, (r) => today(r) && kept(r)).amount),
      completedOrders: done.count,
      completedSales: rupees(done.amount),
    };
  });

// ---------------------------------------------------------------- products and categories
// One row per order and product, so an order with two sizes of one product counts once. Cancelled orders are left out.
const soldLines = (p) => [
  { $match: { createdAt: within(p), orderStatus: { $ne: 'Cancelled' } } },
  { $sort: { createdAt: 1 } },
  { $project: { orderStatus: 1, items: 1 } },
  { $unwind: '$items' },
  {
    $set: {
      units: { $ifNull: [usable('$items.quantity', MAX_UNITS, { $toLong: { $floor: '$$v' } }), 0] },
      line: { $ifNull: [paisa('$items.lineTotal'), paisa({ $multiply: [usable('$items.price', MAX_AMOUNT), usable('$items.quantity', MAX_UNITS)] })] },
    },
  },
  {
    $group: {
      _id: { order: '$_id', product: { $ifNull: ['$items.product', { $concat: ['name:', { $convert: { input: '$items.name', to: 'string', onError: '', onNull: '' } }] }] } },
      name: { $last: '$items.name' },
      units: { $sum: '$units' },
      amount: { $sum: '$line' },
      bad: missing('$line'),
      delivered: { $max: { $eq: ['$orderStatus', 'Delivered'] } },
    },
  },
];

const salesByProduct = (p) =>
  Order.aggregate([
    ...soldLines(p),
    {
      $group: {
        _id: '$_id.product',
        name: { $last: '$name' },
        units: { $sum: '$units' },
        amount: { $sum: '$amount' },
        orders: { $sum: 1 },
        deliveredUnits: { $sum: { $cond: ['$delivered', '$units', 0] } },
        bad: { $sum: '$bad' },
      },
    },
    {
      $facet: {
        byUnits: [{ $sort: { units: -1, amount: -1, _id: 1 } }, { $limit: TOP }],
        byValue: [{ $sort: { amount: -1, units: -1, _id: 1 } }, { $limit: TOP }],
        all: [{ $group: { _id: null, products: { $sum: 1 }, units: { $sum: '$units' }, amount: { $sum: '$amount' }, bad: { $sum: '$bad' } } }],
      },
    },
  ]);

const salesByCategory = (p) =>
  Order.aggregate([
    ...soldLines(p),
    { $lookup: { from: 'products', localField: '_id.product', foreignField: '_id', pipeline: [{ $project: { category: 1 } }], as: 'product' } },
    // once per order and category, so an order with two products of one category counts once
    { $group: { _id: { order: '$_id.order', gone: { $eq: ['$product', []] }, category: { $first: '$product.category' } }, units: { $sum: '$units' }, amount: { $sum: '$amount' } } },
    { $group: { _id: { gone: '$_id.gone', category: '$_id.category' }, units: { $sum: '$units' }, amount: { $sum: '$amount' }, orders: { $sum: 1 } } },
    { $lookup: { from: 'categories', localField: '_id.category', foreignField: '_id', pipeline: [{ $project: { name: 1 } }], as: 'category' } },
    { $sort: { amount: -1, units: -1, _id: 1 } },
    { $limit: LIST },
  ]);

const productFigures = async (p) => {
  const [[r], categories] = await Promise.all([salesByProduct(p), salesByCategory(p)]);
  const total = r.all[0] || { products: 0, units: 0, amount: 0, bad: 0 };
  const ids = [...r.byUnits, ...r.byValue].map((x) => x._id).filter((id) => id?._bsontype === 'ObjectId');
  const existing = new Set((await Product.find({ _id: { $in: ids } }).select('_id').lean()).map((x) => String(x._id)));
  const row = (x) => ({
    name: String(x.name || '').trim() || 'Unnamed product', // as it was called in the last order of the period
    units: x.units,
    deliveredUnits: x.deliveredUnits,
    orders: x.orders,
    value: rupees(x.amount),
    inCatalogue: existing.has(String(x._id)),
  });
  return {
    badLines: total.bad,
    products: { sold: total.products, units: total.units, value: rupees(total.amount), byUnits: r.byUnits.map(row), byValue: r.byValue.map(row) },
    categories: categories.map((c) => ({
      name: c._id.gone ? 'Products no longer in the catalogue' : c.category[0]?.name || 'No category',
      units: c.units,
      orders: c.orders,
      value: rupees(c.amount),
      share: rate(c.amount, total.amount),
    })),
  };
};

// ---------------------------------------------------------------- stock at the time of the report
const inventoryFigures = async () => {
  const { items, summary, dataIssues } = await getInventoryInsights({ view: 'all' });
  const active = items.filter((i) => i.isActive);
  const some = (list, more = () => ({})) => ({ total: list.length, items: list.slice(0, LIST).map((i) => ({ name: i.name, category: i.category, stock: i.stock ?? 0, ...more(i) })) });
  return {
    badStock: dataIssues.length,
    inventory: {
      threshold: LOW_STOCK_THRESHOLD,
      activeProducts: summary.activeProducts,
      available: summary.activeProducts - summary.lowStock - summary.outOfStock,
      lowStock: summary.lowStock,
      outOfStock: summary.outOfStock,
      hiddenProducts: items.length - active.length,
      lowStockItems: some(active.filter((i) => i.flags.lowStock)),
      outOfStockItems: some(active.filter((i) => i.flags.outOfStock)),
      warnings: some(active.filter((i) => i.priority === 'high'), (i) => ({ reason: i.reason })),
    },
  };
};

// ---------------------------------------------------------------- customers
const newCustomers = (p) => User.countDocuments({ role: 'customer', createdAt: within(p) });
const buyers = async (p) => {
  const [r] = await Order.aggregate([
    { $match: { createdAt: within(p), orderStatus: { $ne: 'Cancelled' }, customer: { $ne: null } } },
    { $group: { _id: '$customer' } },
    {
      $lookup: {
        from: 'orders',
        localField: '_id',
        foreignField: 'customer',
        pipeline: [{ $match: { createdAt: { $lt: p.from }, orderStatus: { $ne: 'Cancelled' } } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: 'before',
      },
    },
    { $group: { _id: null, all: { $sum: 1 }, returning: { $sum: { $size: '$before' } } } },
  ]);
  const { all = 0, returning = 0 } = r || {};
  return { ordering: all, returning, firstTime: all - returning };
};
const customerFigures = async (p) => {
  const [newRegistrations, totalRegistered, b] = await Promise.all([newCustomers(p), User.countDocuments({ role: 'customer' }), buyers(p)]);
  return { newRegistrations, totalRegistered, ...b };
};

// ---------------------------------------------------------------- operations: existing records only, nothing is detected here
const operationFigures = async (p) => {
  const [failedNotifications, failedEmails, waitingOrders, openOrderAlerts, state] = await Promise.all([
    AutomationEvent.countDocuments({ createdAt: within(p), status: 'failed' }),
    AutomationEvent.countDocuments({ createdAt: within(p), 'deliveries.email.status': 'failed' }),
    Order.countDocuments({ orderStatus: 'Pending' }),
    OrderAlert.countDocuments({ status: 'open' }),
    MonitoringState.findById('main').select('createdAt').lean(),
  ]);
  const base = { failedNotifications, failedEmails, waitingOrders, openOrderAlerts };
  if (!monitoringEnabled() || !state) return { ...base, monitoring: null };
  const [found, open, openSerious] = await Promise.all([
    SystemAlert.aggregate([{ $match: { firstDetectedAt: within(p), status: { $ne: 'watching' } } }, { $group: { _id: { severity: '$severity', category: '$category' }, n: { $sum: 1 } } }]),
    SystemAlert.find({ status: 'open', severity: { $in: ['critical', 'high'] } }).sort({ rank: -1, lastDetectedAt: -1 }).limit(LIST).select('title severity').lean(),
    SystemAlert.countDocuments({ status: 'open', severity: { $in: ['critical', 'high'] } }),
  ]);
  const count = (test) => found.reduce((s, r) => s + (test(r._id) ? r.n : 0), 0);
  return {
    ...base,
    monitoring: {
      since: state.createdAt.toISOString(),
      partial: state.createdAt > p.from, // it was first switched on during or after the period
      problems: count(() => true),
      serious: count((x) => ['critical', 'high'].includes(x.severity)),
      automation: count((x) => ['automation', 'notifications', 'assistant'].includes(x.category)),
      openSerious,
      openList: open.map((a) => ({ title: a.title, severity: a.severity })),
    },
  };
};

// ---------------------------------------------------------------- comparison with the week before
/** percent is null when the earlier value is 0: a percentage would be meaningless */
export const change = (current, previous) => {
  if (current === null || previous === null) return { previous, current, difference: null, percent: null };
  const difference = Math.round((current - previous) * 100) / 100;
  return { previous, current, difference, percent: rate(difference, previous) };
};
const COMPARED = [
  ['ordersPlaced', 'Orders placed', 'count', (x) => x.overview.ordersPlaced],
  ['grossOrderValue', 'Gross order value', 'money', (x) => x.overview.grossOrderValue],
  ['netOrderValue', 'Net order value', 'money', (x) => x.overview.netOrderValue],
  ['averageOrderValue', 'Average order value', 'money', (x) => x.overview.averageOrderValue],
  ['completedOrders', 'Completed orders', 'count', (x) => x.overview.completedSales.count],
  ['completedSales', 'Completed sales value', 'money', (x) => x.overview.completedSales.value],
  ['revenue', 'Revenue (delivered and paid)', 'money', (x) => x.overview.revenue.value],
  ['cancelledOrders', 'Cancelled orders', 'count', (x) => x.cancellations.ofOrdersPlaced],
  ['cancellationRate', 'Cancellation rate', 'rate', (x) => x.cancellations.rate],
  ['newRegistrations', 'New customer accounts', 'count', (x) => x.customers.newRegistrations],
  ['orderingCustomers', 'Customers who ordered', 'count', (x) => x.customers.ordering],
  ['returningCustomers', 'Returning customers', 'count', (x) => x.customers.returning],
];
const compare = async (p, current) => {
  const before = weekBefore(p);
  const [orders, newRegistrations, b] = await Promise.all([orderFigures(before), newCustomers(before), buyers(before)]);
  const previous = { ...orders, customers: { newRegistrations, ...b } };
  return { period: before.key, label: periodLabel(before), metrics: COMPARED.map(([key, label, kind, get]) => ({ key, label, kind, ...change(get(current), get(previous)) })) };
};

/** Everything a report stores. @param p a period of period.js */
export const calculateReport = async (p) => {
  const [{ rows, badAmounts, unknownStatus, ...orders }, { badLines, ...sold }, { badStock, inventory }, customers, operations, undatedDelivered] = await Promise.all([
    orderFigures(p),
    productFigures(p),
    inventoryFigures(),
    customerFigures(p),
    operationFigures(p),
    Order.countDocuments({ orderStatus: 'Delivered', deliveredAt: null, 'statusHistory.to': { $ne: 'Delivered' } }),
  ]);
  const data = { ...orders, ...sold, inventory, customers, operations, dataIssues: { amounts: badAmounts + badLines, unknownStatus, undatedDelivered, stock: badStock } };
  return p.type === 'weekly' ? { ...data, days: byDay(p, rows), comparison: await compare(p, data) } : data;
};

/** What the figures do not cover, in plain words */
export const limitations = (p, data, generatedAt) => {
  const { amounts, unknownStatus, undatedDelivered, stock } = data.dataIssues;
  const m = data.operations.monitoring;
  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  return [
    `Order statuses, stock and open alerts are as they were when the report was made (${showDateTime(generatedAt)}).`,
    'Refund amounts are not recorded in Stitchly, so nothing is deducted for refunds.',
    'There are no guest orders: every order belongs to a customer account.',
    'Orders do not store their category, so products count for the category they have now.',
    p.type === 'weekly' && 'Orders of the week before had a week longer to be cancelled, so compare the cancellation figures with care. Completed sales count by delivery date and are not affected.',
    !m && 'System alerts are not available because monitoring was switched off or had not run yet.',
    m?.partial && `Monitoring started on ${showDateTime(m.since)}. Earlier problems of this period are not included.`,
    undatedDelivered > 0 && `${many(undatedDelivered, 'delivered order has', 'delivered orders have')} no recorded delivery date and cannot be counted as completed sales of any day.`,
    amounts > 0 && `${many(amounts, 'unusable amount was', 'unusable amounts were')} found in the order records and counted as 0.`,
    unknownStatus > 0 && `${many(unknownStatus, 'order has', 'orders have')} an unknown status and only ${unknownStatus === 1 ? 'counts' : 'count'} in the totals.`,
    stock > 0 && `${many(stock, 'product has', 'products have')} no valid stock number and ${stock === 1 ? 'counts' : 'count'} as out of stock.`,
  ].filter(Boolean);
};
