/*
 * Order e-mail routing for automatically confirmed orders (Milestone 5 follow-up).
 *
 * Goal: an order that is confirmed automatically right after checkout produces ONE customer e-mail ("Your Stitchly
 * order is confirmed", which also acknowledges the order) instead of "order received" + "order confirmed". Orders
 * that go to admin review, and all orders while automatic confirmation is off, keep the two separate e-mails.
 *
 * The decision is stored on the ORDER (order.notificationPlan) and is made exactly once, by atomic compare-and-set:
 *
 *   pending   set at checkout when automatic confirmation is on. The order.created event is stored with a GATE and is
 *             not offered to n8n while the plan is pending.
 *   combined  set by the automatic confirmation itself, in the SAME atomic update that moves the order
 *             Pending -> Confirmed (only from "pending"). The order.status_changed event for that change carries
 *             data.notification.template = "order_received_and_confirmed"; the gated order.created event is marked
 *             "superseded" and never sent.
 *   separate  set (only from "pending") when the verification ends without confirming, fails, crashes, or has not
 *             finished within GATE_SECONDS. The gated order.created event is released and sent as the normal
 *             "order received" e-mail; a later confirmation (admin or automatic re-run) sends the normal
 *             "order confirmed" e-mail.
 *   (absent)  orders placed while automatic confirmation was off, and all older orders: no gate, existing behaviour.
 *
 * Because "combined" can only be written while the plan is still "pending", and the gated event is only released
 * once the plan has left "pending", a customer can never receive both the received e-mail and the combined one.
 * Every step is idempotent and re-derivable from the order: the gate is resolved by the verification right away and
 * again by every n8n poll (GET /api/automation/events/pending), so a crash at any point only delays the e-mail.
 * No MongoDB transactions, timers or queues are used. Plan writes go through the native driver so they do not touch
 * the order's updatedAt (the automatic confirmation compares it).
 */
import Order from '../models/Order.js';
import AutomationEvent from '../models/AutomationEvent.js';
import { orderStatusEvent } from './automationEvents.js';
import { getAutomationSettings } from './automationSettingsService.js';
import { getEventStoreConfig } from '../config/automation.js';

export const GATE_SECONDS = 120; // same as the verification's stale-run timeout

const log = (...args) => {
  if (process.env.NODE_ENV !== 'test') console.log('[order e-mail]', ...args);
};

/** The gate stored on an order.created event (see AutomationEvent.gate). */
export const gateFor = (order) => ({ order: order._id, until: new Date(new Date(order.createdAt || Date.now()).getTime() + GATE_SECONDS * 1000) });

/**
 * Checkout: when automatic confirmation is on, mark the new order "pending" and return the gate for its
 * order.created event. Never throws — on any problem the order simply keeps the existing two-e-mail behaviour.
 * @returns gate object for emitEvent(..., { gate }) or null
 */
export const prepareOrderNotification = async (order) => {
  try {
    const settings = await getAutomationSettings();
    if (!settings?.autoConfirm?.enabled) return null;
    const r = await Order.collection.updateOne({ _id: order._id, notificationPlan: { $exists: false } }, { $set: { notificationPlan: 'pending' } });
    return r.modifiedCount ? gateFor(order) : null;
  } catch (err) {
    log(`could not prepare order ${order?.orderNumber}: ${err.message}`);
    return null;
  }
};

/** pending -> separate (no-op for any other plan). Returns the order's plan afterwards. */
export const decideSeparate = async (orderId) => {
  await Order.collection.updateOne({ _id: orderId, notificationPlan: 'pending' }, { $set: { notificationPlan: 'separate' } });
  const o = await Order.collection.findOne({ _id: orderId }, { projection: { notificationPlan: 1 } });
  return o ? o.notificationPlan || null : null;
};

/**
 * Resolves the gate of ONE order.created event (a pending event whose gate has no resolution yet):
 *   plan combined          -> event "superseded" (final, never offered; the combined e-mail replaces it)
 *   plan separate / none   -> gate released, event offered at once (normal "order received" e-mail)
 *   plan pending           -> wait, unless the gate time has passed: then pending -> separate and release
 * Every write is conditional on the event still being pending and unresolved, so concurrent callers are safe.
 * @returns 'superseded' | 'released' | 'waiting' | 'unchanged'
 */
export const resolveGate = async (event, now = new Date()) => {
  const orderId = event.gate?.order;
  let order = orderId ? await Order.collection.findOne({ _id: orderId }, { projection: { notificationPlan: 1 } }) : null;
  let plan = order ? order.notificationPlan || null : null;
  if (plan === 'pending') {
    if (new Date(event.gate.until) > now) return 'waiting';
    plan = await decideSeparate(orderId);
    log(`verification did not finish in time for order ${orderId}; sending the normal "order received" e-mail.`);
  }
  const open = { _id: event._id, status: 'pending', 'gate.until': { $exists: true }, 'gate.resolution': null };
  if (plan === 'combined') {
    const { retentionDays } = getEventStoreConfig();
    const r = await AutomationEvent.updateOne(open, {
      $set: { status: 'superseded', 'gate.resolution': 'superseded', 'gate.resolvedAt': now, lastError: '', expiresAt: new Date(now.getTime() + retentionDays * 86400e3) },
      $unset: { claim: '' },
    });
    return r.modifiedCount ? 'superseded' : 'unchanged';
  }
  // separate, no plan (older order) or order deleted: the event is delivered as before
  const r = await AutomationEvent.updateOne(open, { $set: { 'gate.resolution': 'released', 'gate.resolvedAt': now, nextAttemptAt: now } });
  return r.modifiedCount ? 'released' : 'unchanged';
};

/** Resolves the gated order.created event of one order (called by the verification as soon as it has decided). */
export const resolveOrderGate = async (orderId) => {
  const event = await AutomationEvent.findOne({ type: 'order.created', status: 'pending', 'gate.order': orderId, 'gate.resolution': null }).lean();
  return event ? resolveGate(event) : 'none';
};

/** Called before n8n claims events: resolves every gated order.created event that can be resolved now. */
export const resolveGatedEvents = async ({ limit = 100, now = new Date() } = {}) => {
  const events = await AutomationEvent.find({ type: 'order.created', status: 'pending', 'gate.until': { $exists: true }, 'gate.resolution': null })
    .sort({ 'gate.until': 1 })
    .limit(limit)
    .lean();
  const totals = { superseded: 0, released: 0, waiting: 0 };
  for (const e of events) {
    try {
      const r = await resolveGate(e, now);
      if (totals[r] !== undefined) totals[r] += 1;
    } catch (err) {
      log(`gate of event ${e.eventId} could not be resolved: ${err.message}`);
    }
  }
  return totals;
};

/**
 * What is known about the cancellation e-mail of an order (loaded with its customer), from its stored order.cancelled event:
 *   none     not cancelled, or no customer account to write to
 *   missing  the event could not be stored; the catch-up rebuilds it from the order's status history
 *   queued   stored, and no delivery reported yet
 *   sent | failed  as reported by n8n (failed also: given up after the last attempt)
 */
export const cancellationNotice = async (order) => {
  const change = order.orderStatus === 'Cancelled' && [...(order.statusHistory || [])].reverse().find((h) => h.to === 'Cancelled');
  if (!change || !order.customer?._id) return 'none';
  const event = await AutomationEvent.findOne({ eventId: orderStatusEvent(order, order.customer, change).id }).select('status deliveries').lean();
  if (!event) return 'missing';
  const email = event.deliveries?.email?.status;
  if (['sent', 'delivered', 'read'].includes(email)) return 'sent';
  return event.status === 'failed' || ['failed', 'skipped'].includes(email) ? 'failed' : 'queued';
};

/**
 * After the checkout's background verification: if it did not confirm the order (failed, held, automatic
 * confirmation switched off meanwhile, or an error), the plan becomes "separate"; then the gate is resolved.
 * Never throws.
 */
export const settleOrderNotification = async (orderId) => {
  try {
    await decideSeparate(orderId);
    return await resolveOrderGate(orderId);
  } catch (err) {
    log(`order ${orderId}: e-mail routing not settled yet (${err.message}); the next poll settles it.`);
    return 'error';
  }
};
