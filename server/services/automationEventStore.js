/*
 * Operations n8n performs on stored automation events (through the signed /api/automation API).
 *
 *   claimPendingEvents  hand out events n8n may have missed, each reserved for a while (a "claim") so two n8n
 *                       runs never process the same event at the same time
 *   acknowledgeEvent    n8n confirms its workflow COMPLETED -> "sent" (or only RECEIVED it -> "accepted")
 *   recordDelivery      n8n reports a per-channel result (email / whatsapp), kept separate per channel; this never
 *                       changes the event status
 *
 * Every update is a single conditional MongoDB write, so concurrent calls cannot corrupt a record.
 * Nothing here sends anything or retries anything — n8n decides that.
 */
import crypto from 'node:crypto';
import AutomationEvent, { DELIVERY_CHANNELS, DELIVERY_STATUSES } from '../models/AutomationEvent.js';
import { getEventStoreConfig } from '../config/automation.js';
import { runCatchUp } from './automationCatchUp.js';
import { resolveGatedEvents } from './orderNotificationService.js';
import ApiError from '../utils/ApiError.js';

export const MAX_BATCH = 100;
export const DEFAULT_BATCH = 25;
export const EVENT_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The envelope as pushed to n8n. A rebuilt event says so: origin "catch-up" plus recoveredAt (when it was rebuilt),
 * so n8n can apply the recovered-event policy (docs/EMAIL-AUTOMATION.md section 3c). Records written before the
 * origin field existed are live events.
 */
export const toEnvelope = (doc) => {
  const origin = doc.origin === 'catch-up' ? 'catch-up' : 'live';
  return {
    id: doc.eventId,
    type: doc.type,
    version: doc.version,
    source: 'stitchly',
    origin,
    ...(origin === 'catch-up' ? { recoveredAt: new Date(doc.createdAt).toISOString() } : {}),
    occurredAt: doc.occurredAt ? new Date(doc.occurredAt).toISOString() : null,
    data: doc.payload,
  };
};

/**
 * Claims up to `limit` events that are due:
 *   - pending events whose nextAttemptAt has passed (the live push failed, timed out or n8n was not configured)
 *   - accepted events whose nextAttemptAt has passed (n8n received them but never confirmed completion within
 *     AUTOMATION_CONFIRM_TIMEOUT_SECONDS)
 *   - processing events whose claim expired (an earlier n8n run never confirmed them)
 * Missing events are first rebuilt by the catch-up (services/automationCatchUp.js).
 * Each event is claimed with its own atomic findOneAndUpdate, so two simultaneous callers never get the same one.
 * Events already offered AUTOMATION_MAX_ATTEMPTS times are marked failed instead of being handed out again.
 * Sent events are never matched.
 */
export const claimPendingEvents = async ({ limit = DEFAULT_BATCH } = {}) => {
  const catchUp = await runCatchUp();
  // Gated order.created events (automatic confirmation in progress) are resolved first: released ones are offered
  // below, superseded ones never (services/orderNotificationService.js). A failure only delays them.
  await resolveGatedEvents().catch(() => {});
  const { claimSeconds, maxAttempts } = getEventStoreConfig();
  const now = new Date();
  const due = {
    $or: [
      { status: { $in: ['pending', 'accepted'] }, nextAttemptAt: { $lte: now } },
      { status: 'processing', 'claim.expiresAt': { $lte: now } },
    ],
    // never an event whose gate is still unresolved
    $nor: [{ 'gate.until': { $exists: true }, 'gate.resolution': null }],
  };

  const gaveUp = await AutomationEvent.updateMany(
    { ...due, attempts: { $gte: maxAttempts } },
    { $set: { status: 'failed', lastError: `n8n did not confirm this event after ${maxAttempts} attempts` }, $unset: { claim: '', expiresAt: '' } }
  );

  const token = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + claimSeconds * 1000);
  const events = [];
  for (let i = 0; i < limit; i += 1) {
    const doc = await AutomationEvent.findOneAndUpdate(
      { ...due, attempts: { $lt: maxAttempts } },
      { $set: { status: 'processing', claim: { token, expiresAt }, lastAttemptAt: now }, $inc: { attempts: 1 }, $unset: { expiresAt: '' } },
      { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: 'after' }
    ).lean();
    if (!doc) break;
    events.push(doc);
  }

  return {
    claimToken: events.length ? token : null,
    claimExpiresAt: events.length ? expiresAt : null,
    markedFailed: gaveUp.modifiedCount || 0,
    rebuilt: catchUp?.rebuilt || 0,
    events: events.map((doc) => ({
      eventId: doc.eventId,
      type: doc.type,
      origin: doc.origin || 'live',
      occurredAt: doc.occurredAt,
      createdAt: doc.createdAt,
      attempts: doc.attempts,
      event: toEnvelope(doc),
    })),
  };
};

/*
 * Confirmations from n8n (POST /events/:id/ack, body { "status": "completed" | "received" }):
 *   completed  n8n's workflow for this event FINISHED -> "sent" (final). Allowed from every other status, so a late
 *              confirmation still resolves an event that was re-offered or marked failed. Sets the retention expiry.
 *   received   n8n has the event (e.g. it collected it from the pending endpoint) but has not finished yet ->
 *              "accepted"; offered again if no completion follows within AUTOMATION_CONFIRM_TIMEOUT_SECONDS.
 *              Only from pending/processing; never from sent or failed.
 * Both are idempotent; a sent event is never changed.
 */
export const ACK_STATUSES = ['completed', 'received'];
const COMPLETABLE = ['pending', 'accepted', 'processing', 'failed'];
const RECEIVABLE = ['pending', 'processing'];

export const acknowledgeEvent = async (eventId, { status = 'completed' } = {}) => {
  const now = new Date();
  const { retentionDays, confirmTimeoutSeconds } = getEventStoreConfig();
  let updated;
  if (status === 'completed') {
    updated = await AutomationEvent.findOneAndUpdate(
      { eventId, status: { $in: COMPLETABLE } },
      { $set: { status: 'sent', acknowledgedAt: now, lastError: '', expiresAt: new Date(now.getTime() + retentionDays * 86400 * 1000) }, $unset: { claim: '' } },
      { returnDocument: 'after' }
    ).lean();
  } else {
    updated = await AutomationEvent.findOneAndUpdate(
      { eventId, status: { $in: RECEIVABLE } },
      { $set: { status: 'accepted', acceptedAt: now, lastError: '', nextAttemptAt: new Date(now.getTime() + confirmTimeoutSeconds * 1000) }, $unset: { claim: '', expiresAt: '' } },
      { returnDocument: 'after' }
    ).lean();
  }
  if (updated) return { eventId, status: updated.status, changed: true, alreadyAcknowledged: false };
  const existing = await AutomationEvent.findOne({ eventId }).select('status').lean();
  if (!existing) throw new ApiError(404, 'Event not found');
  return { eventId, status: existing.status, changed: false, alreadyAcknowledged: existing.status === 'sent' };
};

/*
 * Which per-channel state may replace which (null = nothing reported yet).
 * A success is never downgraded by an older or weaker report: once "delivered" or "read" is recorded, a late
 * "sent" or "failed" for the SAME channel is ignored. "failed" may follow "sent" (e.g. an email bounce).
 * Channels are independent: a WhatsApp report never touches the email result.
 */
const ALLOWED_FROM = {
  skipped: [null, 'skipped'],
  failed: [null, 'skipped', 'failed', 'sent'],
  sent: [null, 'skipped', 'failed', 'sent'],
  delivered: [null, 'skipped', 'failed', 'sent', 'delivered'],
  read: [null, 'skipped', 'failed', 'sent', 'delivered', 'read'],
};

const cleanText = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** Validates a delivery report body. Returns { errors, data }. */
export const validateDeliveryReport = (body = {}) => {
  const errors = {};
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const channel = typeof b.channel === 'string' ? b.channel.trim().toLowerCase() : '';
  const status = typeof b.status === 'string' ? b.status.trim().toLowerCase() : '';
  if (!DELIVERY_CHANNELS.includes(channel)) errors.channel = `channel must be one of: ${DELIVERY_CHANNELS.join(', ')}`;
  if (!DELIVERY_STATUSES.includes(status)) errors.status = `status must be one of: ${DELIVERY_STATUSES.join(', ')}`;

  let providerMessageId = '';
  if (b.providerMessageId !== undefined && b.providerMessageId !== null && b.providerMessageId !== '') {
    providerMessageId = String(b.providerMessageId).trim();
    if (providerMessageId.length > 200 || !/^[A-Za-z0-9<>@._:+=/-]+$/.test(providerMessageId)) {
      errors.providerMessageId = 'providerMessageId must be up to 200 letters, digits or <>@._:+=/-';
    }
  }
  if (b.error !== undefined && b.error !== null && typeof b.error !== 'string') errors.error = 'error must be text';

  return { errors, data: { channel, status, providerMessageId, error: status === 'failed' ? cleanText(b.error, 300) : '' } };
};

/**
 * Records one channel result. The write only applies when the transition is allowed (ALLOWED_FROM), checked
 * inside the same atomic update. A delivery report is NOT a completion confirmation: it never changes the event
 * status (only POST .../ack with "completed" does), and a "failed" report is never recorded as delivered.
 * @returns { applied, eventId, channel, delivery }
 */
export const recordDelivery = async (eventId, { channel, status, providerMessageId, error }) => {
  const path = `deliveries.${channel}`;
  const allowed = ALLOWED_FROM[status];
  const states = allowed.filter(Boolean);
  const conditions = [{ [`${path}.status`]: { $in: states } }];
  if (allowed.includes(null)) conditions.push({ [path]: null });

  const set = { [`${path}.status`]: status, [`${path}.error`]: error, [`${path}.updatedAt`]: new Date() };
  if (providerMessageId) set[`${path}.providerMessageId`] = providerMessageId;

  const updated = await AutomationEvent.findOneAndUpdate(
    { eventId, $or: conditions },
    { $set: set, $inc: { [`${path}.reports`]: 1 } },
    { returnDocument: 'after' }
  ).lean();

  if (!updated) {
    const existing = await AutomationEvent.findOne({ eventId }).select('deliveries').lean();
    if (!existing) throw new ApiError(404, 'Event not found');
    return { applied: false, eventId, channel, delivery: existing.deliveries?.[channel] || null, reason: `a later "${existing.deliveries?.[channel]?.status}" result is already recorded for ${channel}` };
  }

  return { applied: true, eventId, channel, delivery: updated.deliveries[channel] };
};
