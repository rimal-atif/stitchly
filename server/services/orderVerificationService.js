import crypto from 'node:crypto';
import Order from '../models/Order.js';
import OrderAlert from '../models/OrderAlert.js';
import { resolveOrderGate, settleOrderNotification } from './orderNotificationService.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { deliveryFeeFor, MAX_QTY_PER_ITEM } from '../config/orders.js';
import { getVisibleCategories } from './catalogService.js';
import { matchOption } from './cartService.js';
import { sellingPrice } from '../utils/pricing.js';
import { isValidEmail, normalizePakistaniMobile } from '../utils/validators.js';
import { emitEvent, orderStatusEvent } from './automationEvents.js';
import { getAutomationSettings } from './automationSettingsService.js';
import { audit, actorOf, SYSTEM_ACTOR } from './auditService.js';
import { evaluateOrderRisk, findDuplicateOf, otherOrdersOf, syncAlertsForOrder } from './orderRiskService.js';

/*
 * Milestone 5 — smart order verification & automatic confirmation.
 *
 * Runs right after an order is created (website checkout and chat checkout), in the background — it can never
 * fail or delay the checkout. An admin can also re-run it for one order or for the Pending backlog.
 *
 * Checks (all against MongoDB, nothing is ever changed to make an order pass):
 *   customer    the account exists and is a customer account
 *   status      Pending, Cash on Delivery, payment Pending (not already handled)
 *   products    every product exists, is active and in a visible category
 *   variants    every size/colour is one the product offers (or none when it has none)
 *   quantities  whole numbers from 1 to MAX_QTY_PER_ITEM
 *   stock       the units were reserved atomically when the order was created (orderService deducts stock with
 *               a conditional update before saving, so two orders can never take the same last unit) and the
 *               product's stock is not negative. Stock is NOT deducted again here. An order without a recorded
 *               reservation is sent to review, never confirmed.
 *   prices      each unit price equals the product's current selling price
 *   totals      line totals, subtotal, delivery charge (config/orders.js) and total add up
 *   delivery    name, valid Pakistani mobile, e-mail, full street address and city
 *   duplicate   no identical earlier order by the same customer inside risk.duplicateWindowMinutes
 * Then the risk rules (orderRiskService) run; a HIGH-priority finding also stops automatic confirmation.
 *
 * Single-flight and idempotent: the run first CLAIMS the order (Pending, not verified yet → "running" with a
 * random runId) in one atomic update; a second run (retry, double trigger, second process) finds nothing to
 * claim. The confirmation is a compare-and-set on (Pending, runId, updatedAt from the claim): if the customer or
 * an admin changed the order in between, nothing is confirmed and the order goes to review. The status change
 * writes one statusHistory entry (role "system") and emits the existing order.status_changed event once —
 * its id is derived from that entry, so a retry or the catch-up can never create a second event or e-mail.
 */

const RUN_TIMEOUT_MS = 2 * 60e3; // a run that crashed is claimable again after this

const LABELS = {
  customer: 'Customer account',
  status: 'Order status',
  products: 'Products available',
  variants: 'Sizes and colours',
  quantities: 'Quantities',
  stock: 'Stock reserved',
  prices: 'Current prices',
  totals: 'Totals',
  delivery: 'Delivery details',
  duplicate: 'Not a duplicate',
};
const ACTIONS = {
  customer: 'Check the customer account; confirm manually only if the order is genuine.',
  status: 'No automatic action — the order is no longer waiting for confirmation.',
  products: 'Contact the customer about the unavailable item, then modify or cancel the order.',
  variants: 'Ask the customer to choose an available size/colour, then update or cancel the order.',
  quantities: 'Check the quantities with the customer before confirming.',
  stock: 'Check the physical stock; confirm manually only if the items are available.',
  prices: 'Compare the order price with the current price; confirm manually only if that price should be honoured.',
  totals: 'Do not confirm until the order amount has been checked and corrected.',
  delivery: 'Contact the customer to complete the delivery details before confirming.',
  duplicate: 'Ask the customer whether both orders are wanted; cancel this one if it was submitted twice.',
};

/** Was the stock for this order deducted when it was created? */
export const stockWasReserved = (order) => {
  if (order.stockReserved === true) return true;
  // Orders placed before Milestone 5 have no flag; every checkout since Phase 7 starts its history with the
  // customer placing the order — and checkout always deducts stock before saving.
  const first = order.statusHistory?.[0];
  return Boolean(first && first.from === '' && first.to === 'Pending' && first.changedByRole === 'customer');
};

/** Runs every check. Pure reads. Returns { checks: [{ key, label, ok, detail }], failures: [{ key, message, action }] } */
export const runOrderChecks = async (order, settings, { others } = {}) => {
  const checks = [];
  const add = (key, ok, detail) => checks.push({ key, label: LABELS[key], ok, detail });

  const user = await User.findById(order.customer).select('role').lean();
  add('customer', Boolean(user && user.role === 'customer'), user ? (user.role === 'customer' ? 'Customer account found.' : 'The account is not a customer account.') : 'The customer account no longer exists.');

  const statusOk = order.orderStatus === 'Pending' && order.paymentMethod === 'Cash on Delivery' && (order.paymentStatus || 'Pending') === 'Pending';
  add('status', statusOk, statusOk ? 'Pending, Cash on Delivery, unpaid.' : `The order is ${order.orderStatus} (payment ${order.paymentStatus}).`);

  const ids = [...new Set(order.items.map((i) => String(i.product)))];
  const [products, visible] = await Promise.all([Product.find({ _id: { $in: ids } }).select('name isActive category sizes colors stock price salePrice sellingPrice').lean(), getVisibleCategories()]);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const visibleIds = new Set(visible.map((c) => String(c._id)));
  const missing = [];
  const usable = new Map();
  for (const id of ids) {
    const p = byId.get(id);
    const name = order.items.find((i) => String(i.product) === id)?.name || 'An item';
    if (!p) missing.push(`"${name}" no longer exists`);
    else if (!p.isActive) missing.push(`"${name}" is inactive`);
    else if (!p.category || !visibleIds.has(String(p.category))) missing.push(`"${name}" is in a hidden category`);
    else usable.set(id, p);
  }
  add('products', missing.length === 0, missing.length ? `${missing.join('; ')}.` : 'All products are active and visible.');

  const badVariants = [];
  for (const i of order.items) {
    const p = usable.get(String(i.product));
    if (!p) continue;
    const sizeOk = p.sizes?.length ? Boolean(matchOption(p.sizes, i.size)) : !i.size;
    const colorOk = p.colors?.length ? Boolean(matchOption(p.colors, i.color)) : !i.color;
    if (!sizeOk) badVariants.push(`size "${i.size || '—'}" of "${i.name}" is not offered`);
    if (!colorOk) badVariants.push(`colour "${i.color || '—'}" of "${i.name}" is not offered`);
  }
  add('variants', badVariants.length === 0 && missing.length === 0, badVariants.length ? `${badVariants.join('; ')}.` : missing.length ? 'Cannot be checked for unavailable products.' : 'All sizes and colours are offered.');

  const badQty = order.items.filter((i) => !Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > MAX_QTY_PER_ITEM);
  add('quantities', badQty.length === 0, badQty.length ? `${badQty.map((i) => `"${i.name}" × ${i.quantity}`).join(', ')} (allowed 1–${MAX_QTY_PER_ITEM}).` : 'All quantities are within 1–' + MAX_QTY_PER_ITEM + '.');

  const reserved = stockWasReserved(order);
  const negative = products.filter((p) => p.stock < 0).map((p) => `"${p.name}" shows ${p.stock}`);
  add(
    'stock',
    reserved && negative.length === 0,
    !reserved ? 'No stock reservation is recorded for this order (it was not placed through the checkout).' : negative.length ? `Inventory record is inconsistent: ${negative.join('; ')}.` : 'Units were reserved atomically when the order was placed.'
  );

  const priceDiffs = [];
  for (const i of order.items) {
    const p = usable.get(String(i.product));
    if (p && sellingPrice(p) !== i.price) priceDiffs.push(`"${i.name}" ordered at Rs ${i.price.toLocaleString('en-US')}, current price Rs ${sellingPrice(p).toLocaleString('en-US')}`);
  }
  add('prices', priceDiffs.length === 0 && missing.length === 0, priceDiffs.length ? `${priceDiffs.join('; ')}.` : missing.length ? 'Cannot be checked for unavailable products.' : 'All prices match the current prices.');

  const totalProblems = [];
  for (const i of order.items) if (i.lineTotal !== i.price * i.quantity) totalProblems.push(`line "${i.name}" is Rs ${i.lineTotal} instead of Rs ${i.price * i.quantity}`);
  const subtotal = order.items.reduce((s, i) => s + i.price * i.quantity, 0);
  if (order.subtotal !== subtotal) totalProblems.push(`subtotal is Rs ${order.subtotal} instead of Rs ${subtotal}`);
  const fee = deliveryFeeFor(subtotal);
  if (order.deliveryCharges !== fee) totalProblems.push(`delivery charge is Rs ${order.deliveryCharges} instead of Rs ${fee}`);
  if (order.totalAmount !== order.subtotal + order.deliveryCharges) totalProblems.push(`total is Rs ${order.totalAmount} instead of Rs ${order.subtotal + order.deliveryCharges}`);
  add('totals', totalProblems.length === 0, totalProblems.length ? `${totalProblems.join('; ')}.` : 'Line totals, subtotal, delivery and total are correct.');

  const d = order.deliveryAddress || {};
  const gaps = [];
  if (!d.fullName || d.fullName.trim().length < 2) gaps.push('name');
  if (!normalizePakistaniMobile(d.phone || '')) gaps.push('valid mobile number');
  if (!isValidEmail(d.email || '')) gaps.push('e-mail');
  if (!d.street || d.street.trim().length < 5) gaps.push('complete street address');
  if (!d.city || d.city.trim().length < 2) gaps.push('city');
  add('delivery', gaps.length === 0, gaps.length ? `Missing or invalid: ${gaps.join(', ')}.` : 'Delivery and contact details are complete.');

  const dup = findDuplicateOf(order, others || (await otherOrdersOf(order)), settings.risk.duplicateWindowMinutes);
  add('duplicate', !dup, dup ? `Identical to order ${dup.orderNumber} placed shortly before by the same account.` : 'No identical recent order by this customer.');

  const failures = checks.filter((c) => !c.ok).map((c) => ({ key: c.key, message: `${c.label}: ${c.detail}`, action: ACTIONS[c.key] }));
  return { checks, failures };
};

/**
 * Verifies one order and, when everything passes and automatic confirmation is on, confirms it.
 * @param trigger  order_created | admin_rerun | admin_backlog
 * @param admin    the admin who asked for a re-run (audit only; the confirmation itself is by the system)
 * @param unchangedSince  (optional) the order's updatedAt the re-run was based on; any later change skips it
 * @returns { outcome: confirmed | passed | failed | skipped, reason?, failures?, blockedBy?, order? }
 */
export const verifyOrder = async (orderId, { trigger = 'order_created', admin = null, unchangedSince = null } = {}) => {
  const settings = await getAutomationSettings();
  const runId = crypto.randomBytes(8).toString('hex');
  const now = new Date();
  const claimable = [{ 'verification.status': { $exists: false } }, { 'verification.status': 'running', 'verification.startedAt': { $lt: new Date(now.getTime() - RUN_TIMEOUT_MS) } }];
  if (trigger !== 'order_created') claimable.push({ 'verification.status': { $in: ['passed', 'failed'] } });

  const claimed = await Order.findOneAndUpdate(
    { _id: orderId, orderStatus: 'Pending', ...(unchangedSince ? { updatedAt: unchangedSince } : {}), $or: claimable },
    { $set: { 'verification.status': 'running', 'verification.runId': runId, 'verification.trigger': trigger, 'verification.startedAt': now }, $inc: { 'verification.attempts': 1 } },
    { returnDocument: 'after' }
  ).lean();
  if (!claimed) {
    const current = await Order.findById(orderId).select('orderStatus verification.status').lean();
    const reason = !current ? 'not_found' : current.orderStatus !== 'Pending' ? 'not_pending' : current.verification?.status === 'running' ? 'in_progress' : unchangedSince ? 'changed' : 'already_verified';
    return { outcome: 'skipped', reason };
  }

  let result;
  try {
    const others = await otherOrdersOf(claimed);
    const { checks, failures } = await runOrderChecks(claimed, settings, { others });
    const risk = failures.length ? [] : evaluateOrderRisk(claimed, others, settings, { skip: ['verification_failed', 'pending_too_long', 'duplicate_order'] });
    const blockingRisk = risk.filter((f) => f.priority === 'high');
    const base = {
      'verification.checks': checks,
      'verification.failures': failures,
      'verification.checkedAt': new Date(),
      'verification.autoConfirmEnabled': settings.autoConfirm.enabled,
    };

    if (!failures.length && settings.autoConfirm.enabled && !blockingRisk.length) {
      const change = {
        from: 'Pending',
        to: 'Confirmed',
        changedAt: new Date(),
        changedByName: 'Stitchly automation',
        changedByRole: 'system',
        note: 'Confirmed automatically — all order checks passed',
      };
      const cas = { _id: orderId, orderStatus: 'Pending', 'verification.runId': runId, 'verification.status': 'running', updatedAt: claimed.updatedAt };
      const confirmSet = { ...base, orderStatus: 'Confirmed', 'verification.status': 'confirmed', 'verification.autoConfirmed': true, 'verification.blockedBy': '' };
      // E-mail routing (orderNotificationService.js): while the order's "order received" e-mail is still held
      // (plan "pending"), this SAME atomic update records the combined e-mail; otherwise the received e-mail is
      // already decided and the normal "order confirmed" e-mail follows.
      let confirmed = await Order.findOneAndUpdate(
        { ...cas, notificationPlan: 'pending' },
        { $set: { ...confirmSet, notificationPlan: 'combined' }, $push: { statusHistory: change } },
        { returnDocument: 'after', runValidators: true }
      ).lean();
      if (!confirmed) {
        confirmed = await Order.findOneAndUpdate(
          { ...cas, notificationPlan: { $ne: 'pending' } },
          { $set: confirmSet, $push: { statusHistory: change } },
          { returnDocument: 'after', runValidators: true }
        ).lean();
      }
      if (confirmed) {
        const full = await Order.findById(orderId).populate('customer', 'name email contactEmail phone communication').lean();
        const entry = [...(full.statusHistory || [])].reverse().find((h) => h.to === 'Confirmed' && h.changedByRole === 'system');
        if (full.customer && entry) await emitEvent(() => orderStatusEvent(full, full.customer, entry));
        if (confirmed.notificationPlan === 'combined') await resolveOrderGate(orderId).catch(() => {});
        await audit({
          action: 'order.auto_confirmed',
          actor: SYSTEM_ACTOR,
          targetType: 'order',
          targetId: orderId,
          targetLabel: confirmed.orderNumber,
          customer: claimed.customer,
          summary: `Confirmed automatically after ${checks.length} checks passed${admin ? ` (re-run requested by ${admin.name})` : ''}.`,
          details: { trigger, checks: checks.length, requestedBy: admin ? String(admin._id) : null },
        });
        result = { outcome: 'confirmed', order: confirmed };
      } else {
        failures.push({ key: 'changed', message: 'The order changed while it was being verified, so it was not confirmed automatically.', action: 'Re-run the verification or confirm manually after checking the order.' });
      }
    }

    if (!result) {
      const failed = failures.length > 0;
      const blockedBy = failed ? '' : !settings.autoConfirm.enabled ? 'auto_confirm_disabled' : blockingRisk.length ? `alert:${blockingRisk.map((f) => f.rule).join(',')}` : '';
      const saved = await Order.findOneAndUpdate(
        { _id: orderId, 'verification.runId': runId, 'verification.status': 'running' },
        { $set: { ...base, 'verification.failures': failures, 'verification.status': failed ? 'failed' : 'passed', 'verification.blockedBy': blockedBy } },
        { returnDocument: 'after' }
      ).lean();
      if (failed) {
        await audit({
          action: 'order.verification_failed',
          actor: admin ? actorOf(admin) : SYSTEM_ACTOR,
          targetType: 'order',
          targetId: orderId,
          targetLabel: claimed.orderNumber,
          customer: claimed.customer,
          summary: `Not confirmed automatically: ${failures.map((f) => LABELS[f.key] || f.key).join(', ')}.`,
          details: { trigger, failedChecks: failures.map((f) => f.key) },
        });
      } else {
        await audit({
          action: 'order.verification_passed',
          actor: admin ? actorOf(admin) : SYSTEM_ACTOR,
          targetType: 'order',
          targetId: orderId,
          targetLabel: claimed.orderNumber,
          customer: claimed.customer,
          summary: blockedBy === 'auto_confirm_disabled' ? 'All checks passed; automatic confirmation is off — waiting for an admin.' : `All checks passed; held for review because of a high-priority alert (${blockingRisk.map((f) => f.title).join(', ')}).`,
          details: { trigger, blockedBy },
        });
      }
      result = { outcome: failed ? 'failed' : 'passed', failures, blockedBy, order: saved };
    }
  } catch (err) {
    // give the claim back so a later run (or an admin re-run) can verify the order
    await Order.updateOne({ _id: orderId, 'verification.runId': runId, 'verification.status': 'running' }, { $unset: { verification: '' } }).catch(() => {});
    throw err;
  }

  try {
    const fresh = await Order.findById(orderId).lean();
    if (fresh) await syncAlertsForOrder(fresh, evaluateOrderRisk(fresh, await otherOrdersOf(fresh), settings));
  } catch (err) {
    console.error('[verification] alert update failed:', err.message);
  }
  return result;
};

/** Fire-and-forget hook for the checkout paths: never throws, never delays the customer's response. */
export const verifyNewOrder = (orderId) => {
  const p = verifyOrder(orderId, { trigger: 'order_created' })
    .catch((err) => {
      console.error('[verification] order check failed (order stays Pending for the admin):', err.message);
      return { outcome: 'error' };
    })
    .then(async (result) => {
      // Not confirmed automatically -> the normal "order received" e-mail is released now (a run already in
      // progress elsewhere decides itself; the gate time limit covers everything else).
      if (result?.outcome !== 'confirmed' && result?.reason !== 'in_progress') await settleOrderNotification(orderId);
      return result;
    });
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
};
const pending = new Set();
/** Tests: wait until background verifications started in this process have finished. */
export const verificationsSettled = () => Promise.all([...pending]);

/** Admin: verify Pending orders that were never verified (e.g. placed while the feature was off). */
// `only` (tests): restrict the backlog to these order ids — the test suite must never touch other orders.
export const verifyBacklog = async (admin, { limit = 25, only = null } = {}) => {
  const orders = await Order.find({ orderStatus: 'Pending', 'verification.status': { $exists: false }, ...(only ? { _id: { $in: only } } : {}) }).sort({ createdAt: 1 }).limit(limit).select('_id').lean();
  const results = { confirmed: 0, passed: 0, failed: 0, skipped: 0 };
  for (const o of orders) {
    const r = await verifyOrder(o._id, { trigger: 'admin_backlog', admin });
    results[r.outcome] = (results[r.outcome] || 0) + 1;
  }
  return { processed: orders.length, ...results };
};

/** Admin view of an order's verification (no runId). */
export const toVerificationView = (v) =>
  v
    ? {
        status: v.status,
        trigger: v.trigger || '',
        checkedAt: v.checkedAt || null,
        attempts: v.attempts || 0,
        checks: v.checks || [],
        failures: v.failures || [],
        autoConfirmed: Boolean(v.autoConfirmed),
        autoConfirmEnabled: v.autoConfirmEnabled ?? null,
        blockedBy: v.blockedBy || '',
      }
    : null;

export const assertPendingForRerun = async (orderId) => {
  const order = await Order.findById(orderId).select('orderStatus').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  if (order.orderStatus !== 'Pending') throw new ApiError(409, `Only Pending orders can be verified (this order is ${order.orderStatus}).`, { code: 'NOT_PENDING' });
};

const RERUN_MESSAGES = {
  confirmed: (n) => `Order ${n} passed every check and was confirmed automatically.`,
  passed: (n, blockedBy) => (blockedBy === 'auto_confirm_disabled' ? 'All checks passed. Automatic confirmation is off — confirm the order manually.' : 'All checks passed, but a high-priority alert needs your review first.'),
  failed: () => 'Some checks did not pass — see the details below.',
};

/** An admin re-runs the checks of one Pending order (it is confirmed only if automatic confirmation is on). */
export const rerunOrderVerification = async (orderId, admin, { unchangedSince } = {}) => {
  await assertPendingForRerun(orderId);
  const result = await verifyOrder(orderId, { trigger: 'admin_rerun', admin, unchangedSince });
  if (result.outcome === 'skipped') {
    if (result.reason === 'changed') throw new ApiError(409, 'This order was changed in the meantime.', { code: 'CHANGED' });
    throw new ApiError(409, result.reason === 'in_progress' ? 'This order is being verified right now. Try again in a moment.' : 'This order can no longer be verified.', { code: 'VERIFY_SKIPPED', reason: result.reason });
  }
  const order = await Order.findById(orderId).select('orderNumber orderStatus verification').lean();
  return { outcome: result.outcome, message: RERUN_MESSAGES[result.outcome](order.orderNumber, result.blockedBy), orderStatus: order.orderStatus, verification: toVerificationView(order.verification) };
};

/** What decides whether, and with what effect, an order can be checked again; null when it does not exist. */
export const getRerunState = async (orderId) => {
  const [order, settings] = await Promise.all([Order.findById(orderId).select('orderNumber orderStatus updatedAt verification').lean(), getAutomationSettings()]);
  if (!order) return null;
  const v = order.verification;
  return {
    _id: order._id,
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    updatedAt: order.updatedAt,
    verification: toVerificationView(v),
    running: v?.status === 'running' && Date.now() - new Date(v.startedAt || 0).getTime() < RUN_TIMEOUT_MS, // a crashed run can be repeated
    autoConfirm: settings.autoConfirm.enabled,
  };
};

/** The stored verification result of one order with its alerts (read-only; nothing is checked again). */
export const getVerificationReport = async (orderId) => {
  const order = await Order.findById(orderId).select('orderNumber orderStatus verification').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  const alerts = await OrderAlert.find({ order: order._id }).sort({ lastDetectedAt: -1 }).lean();
  return {
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    verification: toVerificationView(order.verification),
    alerts: alerts.map((a) => ({ id: String(a._id), rule: a.rule, priority: a.priority, title: a.title, reason: a.reason, recommendedAction: a.recommendedAction, status: a.status, lastDetectedAt: a.lastDetectedAt })),
  };
};

// Pending orders by where their automatic check stands
export const VERIFICATION_QUEUES = {
  needs_review: { 'verification.status': 'failed' },
  verified_waiting: { 'verification.status': 'passed' },
  not_checked: { $or: [{ 'verification.status': { $exists: false } }, { 'verification.status': 'running' }] },
};

export const verificationQueueCounts = async () => {
  const keys = Object.keys(VERIFICATION_QUEUES);
  const counts = await Promise.all(keys.map((k) => Order.countDocuments({ orderStatus: 'Pending', ...VERIFICATION_QUEUES[k] })));
  return Object.fromEntries(keys.map((k, i) => [k, counts[i]]));
};

/** Pending orders waiting for a decision, oldest first. queue: one of VERIFICATION_QUEUES, or '' for all. */
export const listVerificationQueue = async ({ queue = '', limit = 10 } = {}) => {
  const rows = await Order.find({ orderStatus: 'Pending', ...(queue ? VERIFICATION_QUEUES[queue] : {}) })
    .sort({ createdAt: 1 })
    .limit(limit)
    .select('orderNumber totalAmount createdAt verification')
    .lean();
  return rows.map((o) => ({ _id: o._id, orderNumber: o.orderNumber, totalAmount: o.totalAmount, createdAt: o.createdAt, verification: toVerificationView(o.verification) }));
};
