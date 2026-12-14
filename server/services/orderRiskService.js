import mongoose from 'mongoose';
import Order from '../models/Order.js';
import OrderAlert from '../models/OrderAlert.js';
import ApiError from '../utils/ApiError.js';
import { getAutomationSettings } from './automationSettingsService.js';
import { audit, actorOf } from './auditService.js';
import { requestAiJson } from './aiJson.js';

/*
 * Milestone 5 — order exception & risk detection.
 *
 * Deterministic rules only (thresholds from automationSettingsService). Every rule looks at real MongoDB data:
 * the order itself and the same customer's other orders. Nothing here changes an order, cancels it, rejects it or
 * contacts the customer — it only raises "needs attention" alerts for the admin, with a neutral explanation and a
 * recommended action. Customers are never labelled fraudulent; titles describe the pattern, not the person.
 *
 * Rules (open orders = Pending / Confirmed / Preparing):
 *   duplicate_order            HIGH    identical items, same customer, within risk.duplicateWindowMinutes of an
 *                                      earlier order that is not cancelled (the later order is flagged)
 *   similar_orders             MEDIUM  overlapping products within the same window (not identical)
 *   verification_failed        HIGH/MEDIUM  a Pending order failed automatic verification (HIGH for product,
 *                                      variant, stock, price, total, customer or duplicate problems)
 *   repeated_verification_failures MEDIUM  3+ of the customer's orders failed verification in 7 days
 *   repeated_cancellations     MEDIUM (HIGH at 2× threshold)  cancelled orders in the last 30 days
 *   unusual_amount             MEDIUM  ≥ 3 earlier orders and this total > 3× their average and ≥ Rs 15,000
 *   large_first_order          LOW     first order with total ≥ risk.largeOrderAmount
 *   unusual_quantity           LOW     20 or more pieces in one order
 *   pending_too_long           LOW (MEDIUM at 3×)  Pending longer than risk.pendingAlertHours
 *   confirmed_not_progressed   LOW     Confirmed for more than 5 days without moving on
 *   restock_incomplete         MEDIUM  a cancelled order whose stock was not fully returned (10+ minutes)
 *
 * One alert per (order, rule) — repeated scans update it, never duplicate it. A dismissed or resolved alert is
 * not reopened. When the condition no longer holds (order confirmed, cancelled, delivered …) an open alert is
 * closed automatically ("auto_resolved") and audited.
 */

const OPEN_STATUSES = ['Pending', 'Confirmed', 'Preparing'];
const HIGH_FAILURES = ['customer', 'products', 'variants', 'stock', 'prices', 'totals', 'duplicate', 'quantities'];
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const rs = (n) => `Rs ${Math.round(n).toLocaleString('en-US')}`;

export const lineSignature = (items = []) =>
  items
    .map((i) => `${i.product}|${String(i.size || '').toLowerCase()}|${String(i.color || '').toLowerCase()}|${i.quantity}`)
    .sort()
    .join(';');

/** The customer's other orders (newest first), only the fields the rules need. */
export const otherOrdersOf = (order) =>
  Order.find({ customer: order.customer, _id: { $ne: order._id } })
    .select('orderNumber orderStatus totalAmount items createdAt cancelledAt verification.status verification.checkedAt')
    .sort({ createdAt: -1 })
    .limit(300)
    .lean();

/** Earlier non-cancelled order with exactly the same lines inside the window, or null. */
export const findDuplicateOf = (order, others, windowMinutes) => {
  const sig = lineSignature(order.items);
  const created = new Date(order.createdAt).getTime();
  return (
    others.find((o) => {
      if (o.orderStatus === 'Cancelled') return false;
      const t = new Date(o.createdAt).getTime();
      const earlier = t < created || (t === created && String(o._id) < String(order._id));
      return earlier && created - t <= windowMinutes * 60e3 && lineSignature(o.items) === sig;
    }) || null
  );
};

/**
 * All findings for one order (no writes). `options.skip` leaves out rules (verification uses this to look only
 * at the risk rules before it decides about confirming).
 */
export const evaluateOrderRisk = (order, others, settings, { now = Date.now(), skip = [] } = {}) => {
  const r = settings.risk;
  const findings = [];
  const add = (f) => !skip.includes(f.rule) && findings.push(f);
  const created = new Date(order.createdAt).getTime();
  const open = OPEN_STATUSES.includes(order.orderStatus);

  if (open) {
    const dup = findDuplicateOf(order, others, r.duplicateWindowMinutes);
    if (dup) {
      const minutes = Math.max(0, Math.round((created - new Date(dup.createdAt).getTime()) / 60e3));
      add({
        rule: 'duplicate_order',
        priority: 'high',
        title: 'Possible duplicate order',
        reason: `Same items, sizes, colours and quantities as order ${dup.orderNumber}, placed ${minutes} minute${minutes === 1 ? '' : 's'} earlier by the same account.`,
        recommendedAction: 'Ask the customer whether both orders are wanted; cancel this one if it was submitted twice.',
        evidence: { otherOrder: dup.orderNumber, minutesApart: minutes },
      });
    } else {
      const products = new Set(order.items.map((i) => String(i.product)));
      const similar = others.filter((o) => {
        if (o.orderStatus === 'Cancelled') return false;
        const t = new Date(o.createdAt).getTime();
        return t <= created && created - t <= r.duplicateWindowMinutes * 60e3 && o.items.some((i) => products.has(String(i.product)));
      });
      if (similar.length) {
        add({
          rule: 'similar_orders',
          priority: 'medium',
          title: 'Several similar orders in a short time',
          reason: `${similar.length + 1} orders with some of the same products within ${r.duplicateWindowMinutes} minutes (${similar.map((o) => o.orderNumber).join(', ')}).`,
          recommendedAction: 'Check whether the customer meant to place separate orders before preparing them.',
          evidence: { otherOrders: similar.map((o) => o.orderNumber), windowMinutes: r.duplicateWindowMinutes },
        });
      }
    }

    const monthAgo = now - 30 * DAY;
    const cancelled = others.filter((o) => o.orderStatus === 'Cancelled' && new Date(o.cancelledAt || o.createdAt).getTime() >= monthAgo);
    if (cancelled.length >= r.cancellationThreshold) {
      add({
        rule: 'repeated_cancellations',
        priority: cancelled.length >= r.cancellationThreshold * 2 ? 'high' : 'medium',
        title: 'Several recent cancellations on this account',
        reason: `${cancelled.length} orders on this account were cancelled in the last 30 days.`,
        recommendedAction: 'Consider a quick confirmation call before preparing this order.',
        evidence: { cancelledLast30Days: cancelled.length, threshold: r.cancellationThreshold },
      });
    }

    const previous = others.filter((o) => o.orderStatus !== 'Cancelled' && new Date(o.createdAt).getTime() < created);
    if (previous.length >= 3) {
      const avg = previous.reduce((s, o) => s + o.totalAmount, 0) / previous.length;
      if (order.totalAmount > avg * 3 && order.totalAmount >= 15000) {
        add({
          rule: 'unusual_amount',
          priority: 'medium',
          title: 'Much larger than this customer\'s usual orders',
          reason: `Total ${rs(order.totalAmount)} is more than 3× this customer's average of ${rs(avg)} over ${previous.length} earlier orders.`,
          recommendedAction: 'Confirm the order details with the customer before preparing it.',
          evidence: { total: order.totalAmount, average: Math.round(avg), earlierOrders: previous.length },
        });
      }
    } else if (previous.length === 0 && order.totalAmount >= r.largeOrderAmount) {
      add({
        rule: 'large_first_order',
        priority: 'low',
        title: 'Large first order',
        reason: `First order on this account, total ${rs(order.totalAmount)} (alert level ${rs(r.largeOrderAmount)}).`,
        recommendedAction: 'A short confirmation call is recommended for a large Cash on Delivery order.',
        evidence: { total: order.totalAmount, threshold: r.largeOrderAmount },
      });
    }

    const units = order.items.reduce((s, i) => s + i.quantity, 0);
    if (units >= 20) {
      add({
        rule: 'unusual_quantity',
        priority: 'low',
        title: 'Unusually many pieces',
        reason: `${units} pieces in one order.`,
        recommendedAction: 'Check that the quantities are intended (e.g. a bulk or event order).',
        evidence: { units },
      });
    }

    const weekAgo = now - 7 * DAY;
    const failedRecently = others.filter((o) => o.verification?.status === 'failed' && new Date(o.createdAt).getTime() >= weekAgo).length + (order.verification?.status === 'failed' ? 1 : 0);
    if (failedRecently >= 3) {
      add({
        rule: 'repeated_verification_failures',
        priority: 'medium',
        title: 'Repeated orders that failed verification',
        reason: `${failedRecently} orders on this account failed the automatic checks in the last 7 days.`,
        recommendedAction: 'Review this account\'s recent orders together before confirming any of them.',
        evidence: { failedLast7Days: failedRecently },
      });
    }
  }

  // (a duplicate is already its own alert, so it is not repeated here)
  const failures = (order.verification?.failures || []).filter((f) => f.key !== 'duplicate');
  if (order.orderStatus === 'Pending' && order.verification?.status === 'failed' && failures.length) {
    add({
      rule: 'verification_failed',
      priority: failures.some((f) => HIGH_FAILURES.includes(f.key)) ? 'high' : 'medium',
      title: 'Order could not be confirmed automatically',
      reason: failures.map((f) => f.message).join(' ') || 'The automatic checks did not pass.',
      recommendedAction: failures[0]?.action || 'Review the order before confirming it.',
      evidence: { failedChecks: failures.map((f) => f.key) },
    });
  }

  const ageHours = (now - created) / HOUR;
  if (order.orderStatus === 'Pending' && ageHours >= r.pendingAlertHours) {
    add({
      rule: 'pending_too_long',
      priority: ageHours >= r.pendingAlertHours * 3 ? 'medium' : 'low',
      title: 'Waiting for confirmation',
      reason: `Pending for ${Math.floor(ageHours)} hours (alert after ${r.pendingAlertHours}).`,
      recommendedAction: 'Confirm or cancel the order so the customer knows what is happening.',
      evidence: { pendingHours: Math.floor(ageHours), threshold: r.pendingAlertHours },
    });
  }

  if (order.orderStatus === 'Confirmed') {
    const last = [...(order.statusHistory || [])].reverse().find((h) => h.to === 'Confirmed');
    const since = last ? new Date(last.changedAt).getTime() : new Date(order.updatedAt || order.createdAt).getTime();
    const days = (now - since) / DAY;
    if (days >= 5) {
      add({
        rule: 'confirmed_not_progressed',
        priority: 'low',
        title: 'Confirmed but not yet in preparation',
        reason: `Confirmed ${Math.floor(days)} days ago and not moved to Preparing.`,
        recommendedAction: 'Start preparing the order or update the customer.',
        evidence: { daysSinceConfirmed: Math.floor(days) },
      });
    }
  }

  if (order.orderStatus === 'Cancelled' && order.restock?.status === 'pending') {
    const at = new Date(order.cancelledAt || order.updatedAt).getTime();
    if (now - at >= 10 * 60e3) {
      add({
        rule: 'restock_incomplete',
        priority: 'medium',
        title: 'Stock not fully returned after cancellation',
        reason: 'This order was cancelled but some of its stock has not been returned to the inventory yet.',
        recommendedAction: 'Open the order and use "Retry restock".',
        evidence: { pendingLines: (order.restock.items || []).filter((l) => l.state === 'pending').length },
      });
    }
  }
  return findings;
};

/**
 * Writes the findings for one order: new alerts are created (audited), existing ones refreshed, and open alerts
 * whose condition no longer holds are closed automatically (audited). Dismissed/resolved alerts stay closed.
 */
export const syncAlertsForOrder = async (order, findings, { now = new Date() } = {}) => {
  const created = [];
  for (const f of findings) {
    const res = await OrderAlert.updateOne(
      { order: order._id, rule: f.rule },
      {
        $setOnInsert: { order: order._id, orderNumber: order.orderNumber, customer: order.customer, rule: f.rule, status: 'open', firstDetectedAt: now },
        $set: { priority: f.priority, title: f.title, reason: f.reason, recommendedAction: f.recommendedAction, evidence: f.evidence, lastDetectedAt: now },
      },
      { upsert: true }
    ).catch((err) => (err?.code === 11000 ? { upsertedCount: 0 } : Promise.reject(err)));
    if (res.upsertedCount) {
      created.push(f.rule);
      await audit({
        action: 'alert.created',
        targetType: 'order',
        targetId: order._id,
        targetLabel: order.orderNumber,
        customer: order.customer,
        summary: `${f.priority.toUpperCase()}: ${f.title}`,
        details: { rule: f.rule, priority: f.priority },
      });
    }
  }
  const active = findings.map((f) => f.rule);
  const stale = await OrderAlert.find({ order: order._id, status: 'open', rule: { $nin: active } }).select('rule').lean();
  for (const a of stale) {
    const res = await OrderAlert.updateOne({ _id: a._id, status: 'open' }, { $set: { status: 'auto_resolved', closedAt: now, closingNote: `No longer applies (order is ${order.orderStatus}).` } });
    if (res.modifiedCount) {
      await audit({ action: 'alert.auto_resolved', targetType: 'order', targetId: order._id, targetLabel: order.orderNumber, customer: order.customer, summary: `${a.rule} no longer applies`, details: { rule: a.rule, orderStatus: order.orderStatus } });
    }
  }
  return created;
};

/** Evaluates and syncs one order (used right after its verification). */
export const refreshOrderAlerts = async (orderOrId, settings) => {
  const order = orderOrId?._id ? orderOrId : await Order.findById(orderOrId).lean();
  if (!order) return [];
  const s = settings || (await getAutomationSettings());
  const others = await otherOrdersOf(order);
  return syncAlertsForOrder(order, evaluateOrderRisk(order, others, s));
};

/*
 * Whole-store scan, run when an admin opens the automation pages (at most once a minute per process, unless
 * forced). No scheduler: the admin's request is the trigger. Looks at open orders from the last 90 days,
 * cancelled orders with stock still to return, and the orders of alerts that are still open.
 */
let lastScan = 0;
let running = null;
export const refreshAllAlerts = async ({ force = false } = {}) => {
  if (running) return running;
  if (!force && Date.now() - lastScan < 60e3) return { skipped: true };
  running = (async () => {
    const settings = await getAutomationSettings();
    const since = new Date(Date.now() - 90 * DAY);
    const openAlertOrders = await OrderAlert.distinct('order', { status: 'open' });
    const orders = await Order.find({
      $or: [
        { orderStatus: { $in: OPEN_STATUSES }, createdAt: { $gte: since } },
        { orderStatus: 'Cancelled', 'restock.status': 'pending' },
        { _id: { $in: openAlertOrders } },
      ],
    })
      .sort({ createdAt: -1 })
      .limit(1000)
      .lean();
    let created = 0;
    for (const order of orders) created += (await syncAlertsForOrder(order, evaluateOrderRisk(order, await otherOrdersOf(order), settings))).length;
    // alerts whose order no longer exists (deleted) are closed
    const found = new Set(orders.map((o) => String(o._id)));
    const orphanIds = openAlertOrders.filter((id) => !found.has(String(id)));
    if (orphanIds.length) {
      const existing = new Set((await Order.find({ _id: { $in: orphanIds } }).select('_id').lean()).map((o) => String(o._id)));
      const gone = orphanIds.filter((id) => !existing.has(String(id)));
      if (gone.length) await OrderAlert.updateMany({ order: { $in: gone }, status: 'open' }, { $set: { status: 'auto_resolved', closedAt: new Date(), closingNote: 'The order no longer exists.' } });
    }
    lastScan = Date.now();
    return { scanned: orders.length, created };
  })().finally(() => {
    running = null;
  });
  return running;
};

export const PRIORITY_LABEL = { high: 'High Priority', medium: 'Medium Priority', low: 'Low Priority' };

export const toAlertView = (a, order) => ({
  id: String(a._id),
  orderId: String(a.order),
  orderNumber: a.orderNumber,
  customerName: order?.customer?.name || order?.deliveryAddress?.fullName || 'Deleted customer',
  orderDate: order?.createdAt || null,
  orderAmount: order?.totalAmount ?? null,
  orderStatus: order?.orderStatus || 'Deleted',
  rule: a.rule,
  priority: a.priority,
  priorityLabel: PRIORITY_LABEL[a.priority],
  title: a.title,
  reason: a.reason,
  recommendedAction: a.recommendedAction,
  evidence: a.evidence ?? null,
  status: a.status,
  firstDetectedAt: a.firstDetectedAt,
  lastDetectedAt: a.lastDetectedAt,
  closedAt: a.closedAt || null,
  closedByName: a.closedByName || '',
  closingNote: a.closingNote || '',
});

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

/** Alert list for the admin (filters validated). */
export const listAlerts = async ({ status = 'open', priority = '', rule = '', from = null, to = null, page = 1, limit = 20 } = {}) => {
  const filter = {};
  if (status !== 'all') filter.status = status === 'closed' ? { $in: ['resolved', 'dismissed', 'auto_resolved'] } : status;
  if (priority) filter.priority = priority;
  if (rule) filter.rule = rule;
  if (from || to) filter.firstDetectedAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const [all, total] = await Promise.all([OrderAlert.find(filter).sort({ lastDetectedAt: -1 }).limit(1000).lean(), OrderAlert.countDocuments(filter)]);
  all.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || new Date(b.lastDetectedAt) - new Date(a.lastDetectedAt));
  const slice = all.slice((page - 1) * limit, page * limit);
  const orders = await Order.find({ _id: { $in: slice.map((a) => a.order) } }).select('orderNumber totalAmount orderStatus createdAt customer deliveryAddress.fullName').populate('customer', 'name').lean();
  const byId = new Map(orders.map((o) => [String(o._id), o]));
  return { alerts: slice.map((a) => toAlertView(a, byId.get(String(a.order)))), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } };
};

/** Admin resolves or dismisses an open alert. Compare-and-set on status 'open': a second click changes nothing. */
export const closeAlert = async (alertId, admin, { action, note = '' }) => {
  if (!['resolve', 'dismiss'].includes(action)) throw new ApiError(400, 'Action must be resolve or dismiss');
  const status = action === 'resolve' ? 'resolved' : 'dismissed';
  const updated = await OrderAlert.findOneAndUpdate(
    { _id: alertId, status: 'open' },
    { $set: { status, closedAt: new Date(), closedBy: admin._id, closedByName: String(admin.name || 'Admin').slice(0, 80), closingNote: note } },
    { returnDocument: 'after' }
  ).lean();
  if (!updated) {
    const existing = await OrderAlert.findById(alertId).lean();
    if (!existing) throw new ApiError(404, 'Alert not found');
    throw new ApiError(409, `This alert is already ${existing.status.replace('_', ' ')}.`, { code: 'ALERT_CLOSED', status: existing.status });
  }
  await audit({
    action: `alert.${status}`,
    actor: actorOf(admin),
    targetType: 'order',
    targetId: updated.order,
    targetLabel: updated.orderNumber,
    customer: updated.customer,
    summary: `${updated.title}${note ? ` — ${note}` : ''}`,
    details: { rule: updated.rule, priority: updated.priority },
  });
  const order = await Order.findById(updated.order).select('orderNumber totalAmount orderStatus createdAt customer deliveryAddress.fullName').populate('customer', 'name').lean();
  return toAlertView(updated, order);
};

/*
 * Optional plain-language explanation of an alert by Gemini. Gemini receives only the alert's own facts (rule,
 * priority, reason, numbers, order status/total/item count — no names, addresses or contact details) and may
 * only rephrase them. It never decides anything; without a key, or on any error/timeout, the standard text is used.
 */
const EXPLAIN_SCHEMA = { type: 'object', properties: { explanation: { type: 'string' } }, required: ['explanation'] };
const EXPLAIN_SYSTEM =
  'You help a boutique admin understand an automatic order alert. Rephrase ONLY the facts given, in 2-3 short, neutral sentences. ' +
  'Do not add facts, numbers, guesses about intent, or accusations (never say fraud or suspicious). Do not recommend cancelling. ' +
  'End with the recommended action given. Reply as JSON {"explanation": "..."}.';

export const standardExplanation = (a) => `${a.title}. ${a.reason} Recommended: ${a.recommendedAction}`;

export const explainAlert = async (alertId, { provider = (req) => requestAiJson('AI explanation', req) } = {}) => {
  const alert = await OrderAlert.findById(alertId).lean();
  if (!alert) throw new ApiError(404, 'Alert not found');
  const order = await Order.findById(alert.order).select('orderStatus totalAmount items').lean();
  const facts = {
    alert: alert.title,
    priority: PRIORITY_LABEL[alert.priority],
    reason: alert.reason,
    recommendedAction: alert.recommendedAction,
    evidence: alert.evidence || {},
    order: order ? { status: order.orderStatus, total: order.totalAmount, pieces: order.items.reduce((s, i) => s + i.quantity, 0) } : null,
  };
  const fallback = { explanation: standardExplanation(alert), source: 'standard' };
  if (!process.env.GEMINI_API_KEY && !provider.isTest) return fallback;
  try {
    const out = await provider({ system: EXPLAIN_SYSTEM, prompt: `Alert facts:\n${JSON.stringify(facts)}`, schema: EXPLAIN_SCHEMA });
    const text = String(out?.data?.explanation ?? out?.explanation ?? '').trim();
    if (!text || text.length > 800 || /fraud|scam|suspicious|criminal/i.test(text)) return fallback;
    // every number in the AI text must already be in the facts
    const known = JSON.stringify(facts).replace(/,/g, '');
    const nums = text.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || [];
    if (nums.some((n) => !known.includes(n))) return fallback;
    return { explanation: text, source: 'ai' };
  } catch {
    return fallback;
  }
};

export const isValidAlertId = (id) => mongoose.isValidObjectId(id);
