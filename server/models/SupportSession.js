import mongoose from 'mongoose';
import { SUPPORT_STATES } from '../config/support.js';

/*
 * One customer support conversation on the website (AI first, then a human through Chatwoot if needed).
 *
 * The browser holds a random session token; only its SHA-256 hash is stored here. A session started by a
 * logged-in customer is tied to that account (`user`) and can only be used with that login.
 *
 * state:
 *   ai_active           the AI assistant answers
 *   handover_requested  the customer asked for a person; the Chatwoot conversation exists (or is queued), AI silent
 *   human_active        an agent has replied in Chatwoot; AI silent
 *   resolved            the agent resolved it in Chatwoot; the AI answers again from the customer's next message
 *
 * `chatwoot.contactToken` is the website-inbox widget token of this conversation's Chatwoot contact: it can only
 * post messages as that contact into its own conversation. It is never sent to the browser.
 */
const supportSessionSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    state: { type: String, enum: SUPPORT_STATES, default: 'ai_active' },
    nextSeq: { type: Number, default: 1 },
    visitor: {
      name: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
    },
    chatwoot: {
      contactToken: { type: String, default: '', select: false },
      conversationId: { type: Number, default: null },
      setupDone: { type: Boolean, default: false }, // transcript note, team/agent assignment and labels applied
    },
    handover: {
      requestedAt: { type: Date },
      reason: { type: String, default: '', maxlength: 300 },
      pending: { type: Boolean, default: false }, // Chatwoot could not be reached yet: retried automatically
      attempts: { type: Number, default: 0 },
      lastErrorAt: { type: Date },
      count: { type: Number, default: 0 },
      messageSent: { type: Boolean, default: false }, // the customer's request reached Chatwoot (this handover)
      lockUntil: { type: Date, default: null }, // one worker at a time talks to Chatwoot for this session
    },
    agentName: { type: String, default: '' },
    resolvedAt: { type: Date },
    lastActivityAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

supportSessionSchema.index({ 'chatwoot.conversationId': 1 }, { partialFilterExpression: { 'chatwoot.conversationId': { $type: 'number' } } });
supportSessionSchema.index({ 'handover.pending': 1 }, { partialFilterExpression: { 'handover.pending': true } });
supportSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const SupportSession = mongoose.model('SupportSession', supportSessionSchema);
export default SupportSession;
