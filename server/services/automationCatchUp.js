/*
 * Automation catch-up — rebuilds events that were LOST between a business write and the event insert.
 *
 * Why: MongoDB here runs standalone (no replica set), so the business write (user, order, status change) and the
 * AutomationEvent insert cannot share a transaction. A crash or a failed insert between the two would lose the
 * event silently. Catch-up closes that gap by deriving the events again from the business records themselves.
 *
 * How:
 *   - Runs only inside GET /api/automation/events/pending, before events are claimed. No timer, no scheduler.
 *     At most once per AUTOMATION_CATCHUP_INTERVAL_SECONDS per process; concurrent polls share one run.
 *   - Looks only at records from the last AUTOMATION_CATCHUP_WINDOW_HOURS (48) and older than
 *     AUTOMATION_CATCHUP_MIN_AGE_SECONDS (60) — younger records are still being handled by the live path.
 *   - Reads business records READ-ONLY, in pages of PAGE_SIZE sorted by (date, _id), at most
 *     AUTOMATION_CATCHUP_MAX_RECORDS per run; a run that hits the limit continues from that position next time.
 *   - Uses the SAME event builders and therefore the SAME deterministic event ids as the live path. It only inserts
 *     ids that do not exist yet, and the insert itself relies on the unique eventId index: an existing event is never
 *     overwritten, re-opened or duplicated, whether it is pending, accepted, sent or failed — even if several Stitchly
 *     processes run catch-up at the same moment.
 *   - Rebuilt events are stored with origin "catch-up" and then follow the normal lifecycle.
 *
 * What is rebuilt (only facts the live code would have emitted):
 *   customer.registered      users with role "customer" created in the window (registration is the only path that
 *                            creates customers)
 *   order.created            orders created in the window (with the order's e-mail gate when it has a
 *                            notificationPlan — see orderNotificationService.js)
 *   order.status_changed /   statusHistory entries with a non-empty "from" (written only by an admin status change,
 *   order.cancelled          which always emits) and changedAt in the window
 *
 * What is NOT rebuilt (documented in docs/EMAIL-AUTOMATION.md):
 *   order.shipping_updated   shipping.updatedAt is also written by a status change to "Shipped" (which emits a status
 *                            event, not a shipping event), and earlier courier/tracking values are not kept, so a
 *                            missing shipping event cannot be told apart from "nothing to send".
 *   inventory.low_stock /    a stock crossing depends on the stock level BEFORE the change, which is not recorded.
 *   inventory.out_of_stock
 *   anything for a deleted customer, or older than the window.
 * Payloads are built from the records as they are NOW (e.g. the current order total), not as they were when the
 * event was lost.
 */
import AutomationEvent from '../models/AutomationEvent.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { getCatchUpConfig } from '../config/automation.js';
import { customerRegisteredEvent, orderCreatedEvent, orderStatusEvent, toEventRecord } from './automationEvents.js';
import { gateFor } from './orderNotificationService.js';

const PAGE_SIZE = 100;
const CUSTOMER_FIELDS = 'name email contactEmail phone role communication createdAt';

// Per-process position for each source, so a run that hit the record limit continues where it stopped
const cursors = { users: null, orders: null };
const state = { inFlight: null, lastRunAt: 0 };

const log = (...args) => {
  if (process.env.NODE_ENV !== 'test') console.log('[automation catch-up]', ...args);
};

/**
 * Inserts the events whose ids do not exist yet. Never updates an existing record.
 * An item may be an event or { event, gate } (a rebuilt order.created whose e-mail is decided by the automatic
 * verification keeps its gate, so the pending endpoint resolves it exactly like the live one).
 */
const insertMissing = async (items, totals) => {
  if (!items.length) return;
  const gates = new Map(items.filter((i) => i.gate).map((i) => [i.event.id, i.gate]));
  const events = items.map((i) => (i.gate ? i.event : i));
  const existing = new Set(
    (await AutomationEvent.find({ eventId: { $in: events.map((e) => e.id) } }).select('eventId').lean()).map((d) => d.eventId)
  );
  const missing = events.filter((e) => !existing.has(e.id));
  totals.existing += events.length - missing.length;
  if (!missing.length) return;
  try {
    // ordered:false — a duplicate (another process inserted it a moment ago) does not stop the others
    const inserted = await AutomationEvent.insertMany(missing.map((e) => toEventRecord(e, { origin: 'catch-up', gate: gates.get(e.id) || null })), { ordered: false });
    totals.rebuilt += inserted.length;
  } catch (err) {
    const writeErrors = err?.writeErrors || [];
    const dupes = writeErrors.filter((w) => (w.code ?? w.err?.code) === 11000).length;
    const inserted = err?.insertedDocs?.length ?? err?.result?.insertedCount ?? Math.max(0, missing.length - writeErrors.length);
    totals.rebuilt += inserted;
    totals.existing += dupes;
    if (dupes !== writeErrors.length || !writeErrors.length) throw err;
  }
};

/** Pages through one source; returns how many records were examined. */
const scan = async ({ source, model, filter, dateField, select, populate, budget, handlePage, from }) => {
  let examined = 0;
  let cursor = cursors[source];
  if (cursor && cursor.date < from) cursor = null; // the saved position fell out of the window
  while (examined < budget) {
    const page = Math.min(PAGE_SIZE, budget - examined);
    const after = cursor ? { $or: [{ [dateField]: { $gt: cursor.date } }, { [dateField]: cursor.date, _id: { $gt: cursor.id } }] } : {};
    let query = model.find({ ...filter, ...after }).select(select).sort({ [dateField]: 1, _id: 1 }).limit(page);
    if (populate) query = query.populate(populate);
    const docs = await query.lean();
    if (!docs.length) { cursor = null; break; } // reached the end: next run starts at the beginning of the window
    examined += docs.length;
    await handlePage(docs);
    const last = docs[docs.length - 1];
    cursor = { date: last[dateField], id: last._id };
    if (docs.length < page) { cursor = null; break; }
  }
  cursors[source] = cursor;
  return examined;
};

const run = async ({ now = new Date() } = {}) => {
  const { windowHours, minAgeSeconds, maxRecords } = getCatchUpConfig();
  const from = new Date(now.getTime() - windowHours * 3600 * 1000);
  const until = new Date(now.getTime() - minAgeSeconds * 1000);
  const totals = { examined: 0, rebuilt: 0, existing: 0 };
  if (until <= from) return totals;
  const inWindow = (d) => d instanceof Date && d >= from && d <= until;

  // 1. Registrations
  totals.examined += await scan({
    source: 'users',
    model: User,
    filter: { role: 'customer', guest: { $ne: true }, createdAt: { $gte: from, $lte: until } },
    dateField: 'createdAt',
    select: CUSTOMER_FIELDS,
    budget: Math.ceil(maxRecords / 2),
    from,
    handlePage: (users) => insertMissing(users.filter((u) => u.email).map((u) => customerRegisteredEvent(u)), totals),
  });

  // 2. Orders: creation + status changes. Any order created or changed in the window has updatedAt in the window.
  totals.examined += await scan({
    source: 'orders',
    model: Order,
    filter: { updatedAt: { $gte: from } },
    dateField: 'updatedAt',
    select: '-deliveryAddress -restock',
    populate: { path: 'customer', select: CUSTOMER_FIELDS },
    budget: maxRecords - totals.examined,
    from,
    handlePage: async (orders) => {
      const events = [];
      for (const order of orders) {
        const customer = order.customer;
        if (!customer || !customer.email) continue; // deleted customer: nobody to notify
        if (inWindow(order.createdAt)) {
          const created = orderCreatedEvent(order, customer);
          events.push(order.notificationPlan ? { event: created, gate: gateFor(order) } : created);
        }
        for (const change of order.statusHistory || []) {
          // from === '' is the "order placed" entry (covered by order.created)
          if (change.from && change.to && change.from !== change.to && inWindow(change.changedAt)) {
            events.push(orderStatusEvent(order, customer, change));
          }
        }
      }
      await insertMissing(events, totals);
    },
  });

  if (totals.rebuilt) log(`rebuilt ${totals.rebuilt} missing event(s) from ${totals.examined} record(s).`);
  return totals;
};

/**
 * Runs catch-up unless it ran within AUTOMATION_CATCHUP_INTERVAL_SECONDS (or is switched off). Concurrent callers
 * share the same run. Never throws: a failure is logged and the pending endpoint still serves stored events.
 * @param force  ignore the interval (used by tests)
 */
export const runCatchUp = async ({ force = false, now } = {}) => {
  const { enabled, intervalSeconds } = getCatchUpConfig();
  if (!enabled) return { skipped: 'disabled' };
  if (state.inFlight) return state.inFlight;
  if (!force && Date.now() - state.lastRunAt < intervalSeconds * 1000) return { skipped: 'interval' };
  state.lastRunAt = Date.now();
  state.inFlight = run({ now })
    .catch((err) => {
      log(`failed: ${String(err?.message || err).slice(0, 200)}`);
      return { error: 'catch-up failed' };
    })
    .finally(() => { state.inFlight = null; });
  return state.inFlight;
};

/** Test helper: forget the interval and the saved positions. */
export const _resetCatchUpForTests = () => {
  cursors.users = null;
  cursors.orders = null;
  state.lastRunAt = 0;
};
