import mongoose from 'mongoose';

/*
 * AutomationEvent — the persistent record of every business event Stitchly hands to n8n.
 *
 * This collection is the SOURCE OF TRUTH for automation: an event is stored here first, then pushed to n8n.
 * If n8n is down, slow or not configured, the record stays unresolved and n8n collects it later through
 * GET /api/automation/events/pending. Stitchly itself never retries on a timer — n8n owns retries.
 *
 * Lifecycle (status):
 *   pending     stored; n8n has not received it yet (push failed, timed out, or n8n not configured).
 *               Offered on the pending endpoint once nextAttemptAt has passed.
 *   accepted    n8n's webhook answered 2xx: it RECEIVED the event, but has not confirmed that its workflow finished.
 *               If no confirmation arrives by nextAttemptAt (AUTOMATION_CONFIRM_TIMEOUT_SECONDS), it is offered again.
 *   processing  claimed by n8n through the pending endpoint; reserved until claim.expiresAt, then offered again.
 *   sent        n8n EXPLICITLY confirmed that its workflow completed (POST .../ack with status "completed").
 *               Final: no operation ever moves a sent event to another status.
 *   failed      offered AUTOMATION_MAX_ATTEMPTS times (pushes + claims) without a completion confirmation.
 *               Not offered again; a late completion confirmation still moves it to sent.
 *   superseded  an order.created event that is never sent because the order was confirmed automatically and its
 *               order.status_changed event carries the combined "received + confirmed" e-mail
 *               (services/orderNotificationService.js). Final, like sent; expires like sent.
 *
 * Gate (order.created only, Milestone 5 follow-up): an event stored with gate.until is NOT offered to n8n until
 * gate.resolution is set ("released" -> normal lifecycle, "superseded" -> final). See orderNotificationService.js.
 *
 * Per-channel results (deliveries.email / deliveries.whatsapp) are reported by n8n separately and never change the
 * event status: "workflow completed" and "message delivered" are different facts.
 *
 * Retention: ONLY sent events expire. expiresAt is set in the same atomic update that makes an event sent
 * (now + AUTOMATION_EVENT_RETENTION_DAYS) and is absent on every unresolved event, so the TTL index can never remove
 * a pending, accepted, processing or failed event. Legacy records are corrected at start-up (automationReadiness.js).
 *
 * Privacy: `payload` is the event's `data` block exactly as sent to n8n (see services/automationEvents.js):
 * customer name + email, order summary, product name/stock. No passwords, hashes, tokens, street addresses or
 * payment details; a phone number only when the customer has explicitly opted in to WhatsApp updates.
 */

export const AUTOMATION_STATUSES = ['pending', 'accepted', 'processing', 'sent', 'failed', 'superseded'];
export const FINAL_STATUSES = ['sent', 'superseded']; // never offered again; carry expiresAt
export const UNRESOLVED_STATUSES = ['pending', 'accepted', 'processing', 'failed'];
export const EVENT_ORIGINS = ['live', 'catch-up'];
export const DELIVERY_CHANNELS = ['email', 'whatsapp'];
export const DELIVERY_STATUSES = ['sent', 'delivered', 'read', 'failed', 'skipped'];

const channelDeliverySchema = new mongoose.Schema(
  {
    status: { type: String, enum: DELIVERY_STATUSES, required: true },
    providerMessageId: { type: String, default: '', maxlength: 200 }, // e.g. Brevo messageId, WAHA message id
    error: { type: String, default: '', maxlength: 300 },
    reports: { type: Number, default: 1 }, // how many reports n8n sent for this channel
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const automationEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true }, // deterministic, UUID-shaped (see eventIdFor)
    type: { type: String, required: true },
    version: { type: Number, default: 1 },
    occurredAt: { type: Date, required: true }, // when the business fact happened
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    origin: { type: String, enum: EVENT_ORIGINS, default: 'live' }, // 'catch-up' = rebuilt from business records

    status: { type: String, enum: AUTOMATION_STATUSES, default: 'pending' },
    attempts: { type: Number, default: 0 }, // pushes by Stitchly + claims by n8n
    lastAttemptAt: { type: Date },
    lastError: { type: String, default: '', maxlength: 300 }, // never contains URLs or secrets
    nextAttemptAt: { type: Date, default: Date.now }, // an unresolved event is offered to n8n from this time on
    claim: {
      token: { type: String },
      expiresAt: { type: Date },
    },
    acceptedAt: { type: Date }, // n8n's webhook answered 2xx
    acknowledgedAt: { type: Date }, // n8n confirmed its workflow completed
    gate: {
      type: new mongoose.Schema(
        {
          order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
          until: { type: Date }, // after this the gate is resolved even if the verification never finished
          resolution: { type: String, enum: ['released', 'superseded', null], default: null },
          resolvedAt: { type: Date },
        },
        { _id: false }
      ),
      default: undefined,
    },

    deliveries: {
      email: { type: channelDeliverySchema, default: undefined },
      whatsapp: { type: channelDeliverySchema, default: undefined },
    },

    expiresAt: { type: Date }, // set ONLY when the event becomes sent (TTL cleanup)
  },
  { timestamps: true, minimize: false }
);

// Efficient "what is due?" queries for the pending endpoint
automationEventSchema.index({ status: 1, nextAttemptAt: 1 });
automationEventSchema.index({ status: 1, 'claim.expiresAt': 1 });
automationEventSchema.index({ type: 1, createdAt: -1 });
automationEventSchema.index({ 'gate.order': 1 }, { sparse: true });
// MongoDB removes a record once expiresAt has passed; only sent events ever carry expiresAt
automationEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AutomationEvent = mongoose.model('AutomationEvent', automationEventSchema);
export default AutomationEvent;
