/*
 * Business events for automation (n8n -> Brevo email now, WAHA WhatsApp in a later phase).
 *
 * Responsibilities (kept strictly apart):
 *   Stitchly  — runs the business logic and, AFTER a change has been saved, STORES one event describing it
 *               (models/AutomationEvent.js) and pushes it to n8n once.
 *   n8n       — receives the event, verifies the signature, de-duplicates by event id, runs the workflow and
 *               retries failed steps. It also collects events it missed (GET /api/automation/events/pending)
 *               and reports results back (POST .../ack and .../delivery).
 *   Brevo/WAHA — deliver the messages (called only by n8n, with credentials stored in n8n).
 *
 * Event lifecycle:
 *   1. emitEvent() builds the event and inserts it into MongoDB. The unique eventId makes a second insert of the
 *      same business fact a no-op ("duplicate") — this is the idempotency guarantee, it survives restarts.
 *   2. The push to n8n then runs in the background (never awaited by the request, never throws).
 *      HTTP 2xx -> status "accepted" (n8n RECEIVED it; its workflow has not confirmed completion yet). If n8n does
 *      not confirm completion within AUTOMATION_CONFIRM_TIMEOUT_SECONDS, the event is offered again.
 *      Failure or timeout -> stays "pending" and becomes available on the pending endpoint after
 *      AUTOMATION_PUSH_GRACE_SECONDS. "n8n not configured" (polling-only delivery) -> available at once.
 *   3. A timeout is AMBIGUOUS: n8n may have received the event. It stays pending, and n8n must de-duplicate by
 *      event id (it receives the same id again). Delivery is therefore "at least once", never "exactly once".
 *   4. Only n8n's explicit completion confirmation (POST /api/automation/events/:id/ack) makes an event "sent".
 *   Events lost before step 1 (crash between the business write and the insert) are rebuilt by the catch-up in
 *   services/automationCatchUp.js, with the same deterministic ids.
 *
 * There is no queue worker, scheduler or retry loop here — n8n owns retries.
 *
 * Payloads never contain passwords, password hashes, tokens, street addresses, admin notes, admin identities or
 * payment details. A phone number is included only for customers who explicitly opted in to WhatsApp updates.
 * Full schema and examples: server/docs/EMAIL-AUTOMATION.md
 */
import crypto from 'node:crypto';
import AutomationEvent from '../models/AutomationEvent.js';
import { getAutomationConfig, getEventStoreConfig } from '../config/automation.js';
import { whenAutomationSettled } from './automationReadiness.js';
import { LOW_STOCK_THRESHOLD } from './catalogService.js';

export const EVENT_TYPES = Object.freeze({
  CUSTOMER_REGISTERED: 'customer.registered',
  ORDER_CREATED: 'order.created',
  ORDER_STATUS_CHANGED: 'order.status_changed',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_SHIPPING_UPDATED: 'order.shipping_updated',
  INVENTORY_LOW_STOCK: 'inventory.low_stock',
  INVENTORY_OUT_OF_STOCK: 'inventory.out_of_stock',
});
export const EVENT_SCHEMA_VERSION = 1;
const SOURCE = 'stitchly';

const clientUrl = () => (process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
const iso = (d) => (d ? new Date(d).toISOString() : null);

// ---------------------------------------------------------------- event ids and envelope

/** Same business key -> same id (UUID-shaped, derived from SHA-256). */
export const eventIdFor = (type, businessKey) => {
  const h = crypto.createHash('sha256').update(`${SOURCE}:${type}:${businessKey}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export const buildEvent = (type, businessKey, data, occurredAt = new Date()) => ({
  id: eventIdFor(type, businessKey),
  type,
  version: EVENT_SCHEMA_VERSION,
  source: SOURCE,
  // "live": emitted by the request that made the change. "catch-up": rebuilt later from business records
  // (see automationCatchUp.js). n8n's notification policy depends on it — docs/EMAIL-AUTOMATION.md section 3c.
  origin: 'live',
  occurredAt: iso(occurredAt),
  data,
});

// ---------------------------------------------------------------- payload pieces (only what a message needs)

// 03XXXXXXXXX / +923XXXXXXXXX / 00923XXXXXXXXX -> 923XXXXXXXXX (digits only, as WhatsApp ids use)
const internationalPkMobile = (value = '') => {
  const m = String(value).replace(/[\s-]/g, '').match(/^(?:\+92|0092|92|0)(3\d{9})$/);
  return m ? `92${m[1]}` : null;
};

/**
 * WhatsApp contact for a customer — ONLY when they explicitly opted in (communication.whatsapp.optedIn, with a
 * recorded time and not opted out since). Having a phone number on the account is NOT consent.
 */
export const whatsappContactOf = (user) => {
  const w = user?.communication?.whatsapp;
  if (!w?.optedIn || !w.optedInAt) return null;
  if (w.optedOutAt && new Date(w.optedOutAt) >= new Date(w.optedInAt)) return null;
  const phone = internationalPkMobile(w.phone || '');
  return phone ? { phone, optedInAt: iso(w.optedInAt) } : null;
};

const customerOf = (user) => {
  const customer = { id: String(user._id), name: user.name, email: user.contactEmail || user.email };
  const whatsapp = whatsappContactOf(user);
  if (whatsapp) customer.whatsapp = whatsapp;
  return customer;
};

const orderSummaryOf = (order) => ({
  id: String(order._id),
  orderNumber: order.orderNumber,
  status: order.orderStatus,
  placedAt: iso(order.createdAt),
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentStatus,
  currency: 'PKR',
  items: (order.items || []).map((i) => ({
    name: i.name,
    size: i.size || '',
    color: i.color || '',
    quantity: i.quantity,
    unitPrice: i.price,
    lineTotal: i.lineTotal,
  })),
  itemCount: (order.items || []).reduce((n, i) => n + i.quantity, 0),
  subtotal: order.subtotal,
  deliveryCharges: order.deliveryCharges,
  totalAmount: order.totalAmount,
  // City/province only — enough for "delivering to Lahore"; street and phone stay in Stitchly
  deliveryCity: order.deliveryAddress?.city || '',
  deliveryProvince: order.deliveryAddress?.province || '',
});

// (a WhatsApp guest has no login, so "My Orders" would not open for them)
const orderLinks = (order, customer) => ({
  customerOrderUrl: customer?.contactEmail ? `${clientUrl()}/contact` : `${clientUrl()}/my-orders/${order._id}`,
  adminOrderUrl: `${clientUrl()}/admin/orders/${order._id}`,
});

const shippingOf = (order) =>
  order.shipping && (order.shipping.courier || order.shipping.trackingNumber)
    ? { courier: order.shipping.courier || '', trackingNumber: order.shipping.trackingNumber || '' }
    : null;

// ---------------------------------------------------------------- event builders

export const customerRegisteredEvent = (user) =>
  buildEvent(EVENT_TYPES.CUSTOMER_REGISTERED, String(user._id), {
    customer: { ...customerOf(user), registeredAt: iso(user.createdAt) },
    links: { shopUrl: `${clientUrl()}/shop`, accountUrl: `${clientUrl()}/account` },
  }, user.createdAt);

export const orderCreatedEvent = (order, customer) =>
  buildEvent(EVENT_TYPES.ORDER_CREATED, String(order._id), {
    customer: customerOf(customer),
    order: orderSummaryOf(order),
    links: orderLinks(order, customer),
  }, order.createdAt);

/**
 * One event per saved status change. Cancellations get their own event type (order.cancelled) INSTEAD of
 * order.status_changed, so a cancelled order produces exactly one message-worthy event.
 * @param change  the statusHistory entry written by the change ({ from, to, changedAt })
 */
export const isCombinedConfirmation = (order, change) =>
  order?.notificationPlan === 'combined' && change?.from === 'Pending' && change?.to === 'Confirmed' && change?.changedByRole === 'system';

export const orderStatusEvent = (order, customer, change) => {
  const cancelled = change.to === 'Cancelled';
  const type = cancelled ? EVENT_TYPES.ORDER_CANCELLED : EVENT_TYPES.ORDER_STATUS_CHANGED;
  const data = {
    customer: customerOf(customer),
    order: orderSummaryOf(order),
    change: { from: change.from, to: change.to, changedAt: iso(change.changedAt) },
    links: orderLinks(order, customer),
  };
  if (cancelled) data.cancellation = { reason: order.cancelReason || '', cancelledAt: iso(order.cancelledAt || change.changedAt) };
  else if (shippingOf(order)) data.shipping = shippingOf(order);
  // Automatic confirmation right after checkout: this ONE e-mail also acknowledges the order — its order.created
  // event is superseded (services/orderNotificationService.js). Derived from the order, so a rebuilt event is equal.
  if (isCombinedConfirmation(order, change)) data.notification = { template: 'order_received_and_confirmed', includesOrderReceived: true };
  return buildEvent(type, `${order._id}:${change.from}->${change.to}:${iso(change.changedAt)}`, data, change.changedAt);
};

/**
 * Courier / tracking number added or changed through PATCH /api/admin/orders/:id/shipping.
 * Shipping notes are internal and never part of the event; a notes-only edit emits nothing (see controller).
 * Stitchly has no tracking-URL field, so trackingUrl is always null (n8n may build one from the courier).
 */
export const orderShippingUpdatedEvent = (order, customer, changedFields) => {
  const updatedAt = order.shipping?.updatedAt || new Date();
  return buildEvent(EVENT_TYPES.ORDER_SHIPPING_UPDATED, `${order._id}:shipping:${iso(updatedAt)}`, {
    customer: customerOf(customer),
    order: { id: String(order._id), orderNumber: order.orderNumber, status: order.orderStatus },
    shipping: {
      courier: order.shipping?.courier || '',
      trackingNumber: order.shipping?.trackingNumber || '',
      trackingUrl: null,
      updatedAt: iso(updatedAt),
      changedFields,
    },
    links: orderLinks(order, customer),
  }, updatedAt);
};

/**
 * Stock alerts, based on ONE atomic stock write whose value before and after is known.
 *   - inventory.out_of_stock when stock goes from above 0 to 0
 *   - inventory.low_stock    when stock goes from above the threshold to 1..threshold
 * (A single drop from above the threshold straight to 0 produces only out_of_stock — the more urgent alert.)
 * Updates that stay below the threshold, or increases, produce nothing; after a refill above the threshold
 * the next crossing produces a new alert. Product has no SKU field, so sku is always null.
 * @returns array of events (0 or 1)
 */
export const stockAlertEvents = (product, before, after, at = new Date()) => {
  const b = Number(before);
  const a = Number(after);
  if (!Number.isFinite(b) || !Number.isFinite(a) || a >= b) return [];
  let type = null;
  if (a <= 0 && b > 0) type = EVENT_TYPES.INVENTORY_OUT_OF_STOCK;
  else if (a > 0 && a <= LOW_STOCK_THRESHOLD && b > LOW_STOCK_THRESHOLD) type = EVENT_TYPES.INVENTORY_LOW_STOCK;
  if (!type) return [];
  return [
    buildEvent(type, `${product._id}:${b}->${a}:${iso(at)}`, {
      product: { id: String(product._id), name: product.name, sku: null, stock: Math.max(0, a), previousStock: b, threshold: LOW_STOCK_THRESHOLD },
      links: { adminProductUrl: `${clientUrl()}/admin/products/${product._id}`, adminInventoryUrl: `${clientUrl()}/admin/inventory` },
    }, at),
  ];
};

// ---------------------------------------------------------------- signing (shared by both directions)

/** Stitchly -> n8n: HMAC-SHA256 over "<timestamp>.<raw JSON body>", hex encoded. */
export const signPayload = (secret, timestamp, rawBody) =>
  crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const fresh = (timestamp, maxAgeSeconds, now) => {
  if (!/^\d{1,12}$/.test(String(timestamp))) return false;
  return Math.abs(now / 1000 - Number(timestamp)) <= maxAgeSeconds;
};

/**
 * How a receiver (the n8n workflow) checks a Stitchly -> n8n request. Exported for the tests and documented in
 * docs/EMAIL-AUTOMATION.md. Rejects bad signatures and timestamps older than maxAgeSeconds.
 */
export const verifySignature = ({ secret, timestamp, signature, rawBody, maxAgeSeconds = 300, now = Date.now() }) => {
  if (!secret || !timestamp || !signature || typeof rawBody !== 'string') return false;
  if (!fresh(timestamp, maxAgeSeconds, now)) return false;
  return safeEqual(`sha256=${signPayload(secret, timestamp, rawBody)}`, signature);
};

/**
 * n8n -> Stitchly: HMAC-SHA256 over "<timestamp>.<nonce>.<METHOD>.<path with query>.<raw body>", hex encoded.
 * Binding method and path means a signature for one endpoint cannot be replayed against another.
 */
export const signRequest = (secret, { timestamp, nonce, method, path, rawBody = '' }) =>
  crypto.createHmac('sha256', secret).update(`${timestamp}.${nonce}.${String(method).toUpperCase()}.${path}.${rawBody}`).digest('hex');

export const verifyRequestSignature = ({ secret, timestamp, nonce, signature, method, path, rawBody = '', maxAgeSeconds = 300, now = Date.now() }) => {
  if (!secret || !timestamp || !nonce || !signature) return false;
  if (!fresh(timestamp, maxAgeSeconds, now)) return false;
  return safeEqual(`sha256=${signRequest(secret, { timestamp, nonce, method, path, rawBody })}`, signature);
};

// ---------------------------------------------------------------- logging (never URLs, secrets or headers)

let skipNoticeShown = false;
const log = (...args) => {
  if (process.env.NODE_ENV !== 'test') console.log('[events]', ...args);
};

// ---------------------------------------------------------------- persistence

const addSeconds = (date, s) => new Date(date.getTime() + s * 1000);

/** The stored form of an event (no expiresAt: only sent events expire). */
export const toEventRecord = (event, { origin = 'live', nextAttemptAt = new Date(), gate = null } = {}) => ({
  eventId: event.id,
  type: event.type,
  version: event.version,
  occurredAt: event.occurredAt ? new Date(event.occurredAt) : new Date(),
  payload: event.data,
  origin,
  status: 'pending',
  attempts: 0,
  nextAttemptAt,
  // order.created of an order whose e-mail is decided by the automatic verification: not offered until resolved
  ...(gate ? { gate: { order: gate.order, until: gate.until, resolution: null } } : {}),
});

/**
 * Inserts the event. The unique index on eventId makes this idempotent: storing the same business fact twice
 * returns { status: 'duplicate' } and changes nothing. Never throws.
 */
export const storeEvent = async (event, { gate = null } = {}) => {
  // The grace period only keeps the live push and n8n's polling from racing. When the push is not configured
  // (production delivers by polling only), nothing can race: the event is offered to the poller at once instead of
  // waiting the grace period for a push that never happens (that wait delayed every customer e-mail by 2–4 minutes).
  const pushGraceSeconds = getAutomationConfig().enabled ? getEventStoreConfig().pushGraceSeconds : 0;
  const now = new Date();
  try {
    // Right after start-up, give the explicit index build a moment so the unique index is in place
    await whenAutomationSettled(3000);
    await AutomationEvent.create(toEventRecord(event, { nextAttemptAt: addSeconds(now, pushGraceSeconds), gate }));
    return { status: 'stored', id: event.id };
  } catch (err) {
    if (err?.code === 11000) return { status: 'duplicate', id: event.id };
    log(`${event.type} ${event.id} could not be stored (${err?.message || 'unknown error'}).`);
    return { status: 'store_failed', id: event.id };
  }
};

/** Records the outcome of a push on the stored event. Never throws. */
const recordPushResult = async (event, result) => {
  if (result.status === 'skipped') return; // n8n not configured: nothing was attempted, the event simply stays pending
  const now = new Date();
  try {
    if (result.status === 'sent') {
      // n8n's webhook answered 2xx: it RECEIVED the event. That is acceptance, not completion — the event becomes
      // "sent" only when n8n confirms its workflow finished (ack). Unconfirmed, it is offered again after the
      // confirmation timeout. Only a pending event moves (a claimed, sent or failed one is left as it is).
      const { confirmTimeoutSeconds } = getEventStoreConfig();
      await AutomationEvent.updateOne(
        { eventId: event.id, status: 'pending' },
        { $set: { status: 'accepted', acceptedAt: now, lastAttemptAt: now, lastError: '', nextAttemptAt: addSeconds(now, confirmTimeoutSeconds) }, $inc: { attempts: 1 }, $unset: { expiresAt: '' } }
      );
      return;
    }
    const { pushGraceSeconds } = getEventStoreConfig();
    const why = result.error === 'timed out' ? 'push timed out (n8n may still have received it)' : result.httpStatus ? `push rejected (HTTP ${result.httpStatus})` : `push failed (${result.error || 'unknown error'})`;
    await AutomationEvent.updateOne(
      { eventId: event.id, status: 'pending' },
      { $set: { lastAttemptAt: now, lastError: why.slice(0, 300), nextAttemptAt: addSeconds(now, pushGraceSeconds) }, $inc: { attempts: 1 } }
    );
  } catch (err) {
    log(`${event.type} ${event.id}: push result could not be recorded (${err?.message || 'unknown error'}).`);
  }
};

// ---------------------------------------------------------------- delivery to n8n (one best-effort POST)

/**
 * Sends one event to n8n. Never throws; resolves to { status: 'sent' | 'skipped' | 'failed', ... }.
 * ('sent' here means "the HTTP request was answered 2xx"; the stored event then becomes "accepted".)
 * On a timeout the result also carries ambiguous: true — n8n may have received the event.
 * De-duplication is NOT done here: it happens when the event is stored (unique eventId) and in n8n.
 */
export const deliverEvent = async (event) => {
  try {
    const config = getAutomationConfig();
    if (!config.enabled) {
      if (!skipNoticeShown) {
        log(`n8n is not connected (${config.reason}) — events are stored as pending but not sent.`);
        skipNoticeShown = true;
      }
      if (process.env.NODE_ENV === 'development') log(`${event.type} ${event.id} (stored, not sent)`);
      return { status: 'skipped', id: event.id, reason: config.reason };
    }

    const rawBody = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const res = await fetch(config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Stitchly-Events/1',
          'X-Stitchly-Event': event.type,
          'X-Stitchly-Event-Id': event.id,
          'Idempotency-Key': event.id,
          'X-Stitchly-Timestamp': timestamp,
          'X-Stitchly-Signature': `sha256=${signPayload(config.secret, timestamp, rawBody)}`,
        },
        body: rawBody,
        signal: controller.signal,
        redirect: 'error',
      });
      // Drain the body so the connection is released
      await res.arrayBuffer().catch(() => {});
      if (!res.ok) {
        log(`${event.type} ${event.id} was not accepted by n8n (HTTP ${res.status}); it stays pending.`);
        return { status: 'failed', id: event.id, httpStatus: res.status };
      }
      return { status: 'sent', id: event.id, httpStatus: res.status };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // Network error, timeout or anything unexpected: logged (without URL or secret) and swallowed
    const timedOut = err?.name === 'AbortError';
    const why = timedOut ? 'timed out' : err?.cause?.code || err?.message || 'unknown error';
    log(`${event?.type} ${event?.id} could not be delivered to n8n (${why}); it stays pending.`);
    return { status: 'failed', id: event?.id, error: why, ...(timedOut ? { ambiguous: true } : {}) };
  }
};

/**
 * Entry point used by controllers and services, AFTER the business change is saved.
 *   1. builds the event (`build` is a function, so even a bug while building cannot break the request)
 *   2. stores it — awaited, so the event is durable before the response is sent (one small insert)
 *   3. pushes it to n8n in the background (`delivery` promise; request handlers ignore it)
 * Never throws. Resolves to { status: 'stored' | 'duplicate' | 'store_failed' | 'failed', id, delivery }.
 * A duplicate is not pushed again.
 */
export const emitEvent = async (build, { gate = null } = {}) => {
  let event;
  try {
    event = build();
  } catch (err) {
    log(`event could not be built: ${err.message}`);
    return { status: 'failed', error: 'build failed', delivery: Promise.resolve({ status: 'failed', error: 'build failed' }) };
  }
  if (!event) return { status: 'skipped', delivery: Promise.resolve({ status: 'skipped' }) };

  const stored = await storeEvent(event, { gate });
  if (stored.status === 'duplicate') return { ...stored, delivery: Promise.resolve({ status: 'duplicate', id: event.id }) };
  // A gated event is never pushed: it is offered through the pending endpoint once its gate is released
  if (gate && stored.status === 'stored') return { ...stored, gated: true, delivery: Promise.resolve({ status: 'gated', id: event.id }) };

  const delivery = new Promise((resolve) => {
    setImmediate(async () => {
      const result = await deliverEvent(event);
      if (stored.status === 'stored') await recordPushResult(event, result);
      resolve(result);
    });
  });
  return { ...stored, delivery };
};

/** Emits several events (e.g. stock alerts for several products). Never throws. */
export const emitEvents = async (events) => Promise.all((events || []).map((e) => emitEvent(() => e)));

/** Test helper: show the "not connected" notice again. */
export const _resetEmittedForTests = () => {
  skipNoticeShown = false;
};
