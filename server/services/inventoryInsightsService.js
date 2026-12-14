import Order from '../models/Order.js';
import Product from '../models/Product.js';
import { LOW_STOCK_THRESHOLD } from './catalogService.js';
import { getAutomationSettings } from './automationSettingsService.js';

/*
 * Milestone 5 — inventory insights & restocking recommendations. Read-only: nothing here changes stock or
 * places supplier orders. All numbers come from MongoDB; no supplier lead times, costs or suppliers are invented.
 *
 * Data used:
 *   stock   Product.stock — ONE number per product, shared by all its sizes and colours (the schema has no
 *           variant-level stock), so coverage is per product; units sold per size/colour are shown for context.
 *   sales   order lines from the last `periodDays` days (inventory.periodDays):
 *             - Cancelled orders are excluded completely (their stock was given back).
 *             - Pending orders ARE counted, separately labelled "reserved": checkout already deducted their stock,
 *               so leaving them out would overstate how long the remaining stock lasts.
 *             - Lines removed or changed by an order modification are counted as they are now (the order's
 *               items are rewritten in place), so nothing is counted twice.
 *
 * Formulas (per product):
 *   days observed      = min(periodDays, days since the product was added), but at least MIN_DAYS (7) — so a
 *                        product added yesterday with one busy day does not produce a huge recommendation
 *   daily velocity     = units (confirmed/shipped/delivered + pending reserved) / days observed
 *   days of stock left = stock / daily velocity                     (none when there were no sales)
 *   recommended restock = ceil(daily velocity × targetCoverageDays − stock), at least 0
 *   out of stock with no sales → "minimum level" of LOW_STOCK_THRESHOLD + 1, clearly marked as not sales-based
 *
 * Flags and priority:
 *   out of stock   stock ≤ 0             low stock  1 … LOW_STOCK_THRESHOLD
 *   running out    days left ≤ lowCoverageDays
 *   fast-selling   ≥ 5 units and velocity ≥ fastSellingPerDay
 *   slow-moving    only with enough history: product older than the period, ≥ 20 store orders in the period,
 *                  no sales and more than LOW_STOCK_THRESHOLD in stock
 *   HIGH    out of stock with sales, or running out      MEDIUM  out of stock without sales, low stock with sales,
 *                                                                  or ≤ 2 × lowCoverageDays left
 *   LOW     low stock without sales, slow-moving
 *   confidence "limited" when fewer than 14 days were observed or fewer than 3 units sold.
 */
const DAY = 86400e3;
const MIN_DAYS = 7;
const CONFIRMED = ['Confirmed', 'Preparing', 'Shipped', 'Delivered'];
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2, none: 3 };

/** Pure calculation for one product — exported for unit tests. */
export const productInsight = ({ stock, isActive = true, createdAt, units = 0, confirmedUnits = 0, pendingUnits = 0 }, { periodDays, targetCoverageDays, lowCoverageDays, fastSellingPerDay }, { now = Date.now(), storeOrders = 0 } = {}) => {
  const ageDays = createdAt ? Math.floor((now - new Date(createdAt).getTime()) / DAY) : periodDays;
  const daysObserved = Math.max(Math.min(MIN_DAYS, periodDays), Math.min(periodDays, ageDays));
  const velocity = units / daysObserved;
  const safeStock = Number.isFinite(stock) ? stock : 0;
  const coverageDays = velocity > 0 ? round(Math.max(0, safeStock) / velocity, 1) : null;
  const out = safeStock <= 0;
  const low = !out && safeStock <= LOW_STOCK_THRESHOLD;
  const fast = units >= 5 && velocity >= fastSellingPerDay;
  const runningOut = coverageDays !== null && coverageDays <= lowCoverageDays;
  const enoughHistory = ageDays >= periodDays && storeOrders >= 20;
  const slow = isActive && enoughHistory && units === 0 && safeStock > LOW_STOCK_THRESHOLD;
  const confidence = units === 0 ? 'none' : daysObserved < 14 || units < 3 ? 'limited' : 'normal';

  let recommended = 0;
  let basis = 'none';
  if (velocity > 0) {
    recommended = Math.max(0, Math.ceil(velocity * targetCoverageDays - Math.max(0, safeStock)));
    basis = 'sales';
  } else if (out) {
    recommended = LOW_STOCK_THRESHOLD + 1;
    basis = 'minimum_level';
  }

  let priority = 'none';
  if ((out && units > 0) || runningOut) priority = 'high';
  else if (out || (low && units > 0) || (coverageDays !== null && coverageDays <= lowCoverageDays * 2)) priority = 'medium';
  else if (low || slow) priority = 'low';

  const reasons = [];
  if (out) reasons.push(units > 0 ? `Out of stock — ${units} sold in the last ${daysObserved} days.` : 'Out of stock with no sales in the period.');
  else if (low) reasons.push(`Only ${safeStock} left (low-stock level ${LOW_STOCK_THRESHOLD}).`);
  if (velocity > 0) reasons.push(`Sells about ${round(velocity)} per day (${units} in ${daysObserved} days${pendingUnits ? `, ${pendingUnits} of them in Pending orders` : ''}).`);
  if (coverageDays !== null && !out) reasons.push(`Current stock lasts about ${coverageDays} days.`);
  if (basis === 'sales' && recommended > 0) reasons.push(`Restock ${recommended} for about ${targetCoverageDays} days of sales.`);
  if (basis === 'minimum_level') reasons.push(`No sales data — ${recommended} brings it back to the minimum stock level (not a sales forecast).`);
  if (slow) reasons.push(`No sales in ${periodDays} days while ${safeStock} are in stock — consider promoting it.`);
  if (confidence === 'limited') reasons.push('Based on limited sales data.');

  return {
    daysObserved,
    unitsSold: units,
    confirmedUnits,
    pendingUnits,
    dailyVelocity: round(velocity),
    coverageDays,
    recommendedRestock: recommended,
    recommendationBasis: basis,
    flags: { outOfStock: out, lowStock: low, fastSelling: fast, runningOut, slowMoving: slow },
    priority,
    confidence,
    reason: reasons.join(' '),
  };
};

export const VIEWS = ['attention', 'restock', 'low', 'out', 'fast', 'slow', 'all'];

/** Whole-catalogue insights. view filters the list; the summary always counts everything. */
export const getInventoryInsights = async ({ view = 'attention', periodDays: periodOverride, search = '' } = {}) => {
  const settings = await getAutomationSettings();
  const inv = { ...settings.inventory, ...(periodOverride ? { periodDays: periodOverride } : {}) };
  const now = Date.now();
  const from = new Date(now - inv.periodDays * DAY);

  const [products, sales, storeOrders] = await Promise.all([
    Product.find({}).select('name images stock isActive category createdAt sizes colors price salePrice sellingPrice').populate('category', 'name').lean(),
    Order.aggregate([
      { $match: { createdAt: { $gte: from }, orderStatus: { $ne: 'Cancelled' } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: { product: '$items.product', size: '$items.size', color: '$items.color' },
          units: { $sum: '$items.quantity' },
          confirmedUnits: { $sum: { $cond: [{ $in: ['$orderStatus', CONFIRMED] }, '$items.quantity', 0] } },
          pendingUnits: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Pending'] }, '$items.quantity', 0] } },
        },
      },
    ]),
    Order.countDocuments({ createdAt: { $gte: from }, orderStatus: { $ne: 'Cancelled' } }),
  ]);

  const byProduct = new Map();
  for (const row of sales) {
    const key = String(row._id.product);
    const agg = byProduct.get(key) || { units: 0, confirmedUnits: 0, pendingUnits: 0, variants: [] };
    agg.units += row.units;
    agg.confirmedUnits += row.confirmedUnits;
    agg.pendingUnits += row.pendingUnits;
    agg.variants.push({ size: row._id.size || '', color: row._id.color || '', units: row.units });
    byProduct.set(key, agg);
  }

  const items = [];
  const dataIssues = [];
  for (const p of products) {
    const agg = byProduct.get(String(p._id)) || { units: 0, confirmedUnits: 0, pendingUnits: 0, variants: [] };
    if (!Number.isFinite(p.stock)) dataIssues.push(`"${p.name}" has no valid stock number`);
    const insight = productInsight({ stock: p.stock, isActive: p.isActive, createdAt: p.createdAt, ...agg }, inv, { now, storeOrders });
    items.push({
      productId: String(p._id),
      name: p.name,
      image: p.images?.[0] || '',
      category: p.category?.name || '',
      isActive: p.isActive,
      stock: Number.isFinite(p.stock) ? p.stock : null,
      price: p.sellingPrice ?? p.price,
      variants: agg.variants.sort((a, b) => b.units - a.units).slice(0, 8),
      ...insight,
      // inactive products are listed for information only (not offered for sale → no recommendation)
      ...(p.isActive ? {} : { priority: 'none', recommendedRestock: 0, recommendationBasis: 'inactive', reason: `Inactive product. ${insight.reason}`.trim() }),
    });
  }

  const active = items.filter((i) => i.isActive);
  const summary = {
    products: items.length,
    activeProducts: active.length,
    lowStock: active.filter((i) => i.flags.lowStock).length,
    outOfStock: active.filter((i) => i.flags.outOfStock).length,
    fastSelling: active.filter((i) => i.flags.fastSelling).length,
    runningOut: active.filter((i) => i.flags.runningOut).length,
    slowMoving: active.filter((i) => i.flags.slowMoving).length,
    restockRecommendations: active.filter((i) => i.recommendedRestock > 0).length,
    unitsSold: items.reduce((s, i) => s + i.unitsSold, 0),
    storeOrders,
  };

  const term = String(search).trim().toLowerCase().slice(0, 80);
  const pick = {
    attention: (i) => i.isActive && i.priority !== 'none',
    restock: (i) => i.isActive && i.recommendedRestock > 0,
    low: (i) => i.isActive && i.flags.lowStock,
    out: (i) => i.isActive && i.flags.outOfStock,
    fast: (i) => i.isActive && i.flags.fastSelling,
    slow: (i) => i.isActive && i.flags.slowMoving,
    all: () => true,
  }[view];
  const list = items
    .filter((i) => pick(i) && (!term || i.name.toLowerCase().includes(term)))
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || (a.coverageDays ?? 1e9) - (b.coverageDays ?? 1e9) || b.dailyVelocity - a.dailyVelocity || a.name.localeCompare(b.name));

  return {
    period: { days: inv.periodDays, from: from.toISOString(), to: new Date(now).toISOString() },
    generatedAt: new Date(now).toISOString(),
    settings: inv,
    lowStockThreshold: LOW_STOCK_THRESHOLD,
    variantStock: false, // stock is stored per product, shared by its sizes and colours
    enoughHistoryForSlowMoving: storeOrders >= 20,
    summary,
    dataIssues,
    items: list,
  };
};
