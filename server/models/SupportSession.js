import mongoose from 'mongoose';
import { CHECKOUT_STATUSES, SUPPORT_STATES } from '../config/support.js';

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
 * `chatwoot`: this chat's conversation in Chatwoot's chatbot inbox (supportSyncService.js). `sourceId` is the random
 * id of its contact there; it is never sent to the browser.
 */
const supportSessionSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // whatsapp: one session per WhatsApp conversation in Chatwoot (whatsappService.js). Its tokenHash is
    // "whatsapp:<conversation id>", which no browser token can produce, so it can never be opened on the website.
    channel: { type: String, enum: ['website', 'whatsapp'], default: 'website' },
    whatsapp: {
      checked: { type: Boolean, default: false }, // looked whether an agent was already talking to this customer
      greeted: { type: Boolean, default: false }, // told that an automatic assistant answers (again after a person did)
      linkedUntil: { type: Date, default: null }, // the connection to `user` ends then
      reply: { type: mongoose.Schema.Types.Mixed, default: null }, // what "1", "YES" and "NO" mean for the last answer (server only)
      noticeAt: { type: Date, default: null }, // last "please slow down" / "text only" notice
    },
    state: { type: String, enum: SUPPORT_STATES, default: 'ai_active' },
    nextSeq: { type: Number, default: 1 },
    visitor: {
      name: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
    },
    chatwoot: {
      sourceId: { type: String, default: '', select: false },
      contactDone: { type: Boolean, default: false },
      conversationId: { type: Number, default: null },
      seenSeq: { type: Number, default: 0 }, // newest agent reply Chatwoot knows the customer has read (then it sends no e-mail)
      setupDone: { type: Boolean, default: false }, // note, team/agent assignment and labels of this handover applied
      describedAs: { type: String, default: '' }, // guest or customer, as the agents see it
      seenPending: { type: Boolean, default: false }, // an AI answer is not marked as read yet (Chatwoot would e-mail it)
      release: { type: Boolean, default: false }, // back with the AI: take it off the agent's list
      joinedBy: { type: Number, default: null }, // the agent who answered without being asked: assign it to them
      syncPending: { type: Boolean, default: false }, // something still has to be copied: retried automatically
      syncAttempts: { type: Number, default: 0 },
    },
    handover: {
      requestedAt: { type: Date },
      reason: { type: String, default: '', maxlength: 300 },
      pending: { type: Boolean, default: false }, // Chatwoot could not be reached yet: retried automatically
      fromSeq: { type: Number, default: 0 }, // messages before this one were written to the AI
      lastErrorAt: { type: Date },
      count: { type: Number, default: 0 },
      messageSent: { type: Boolean, default: false }, // the customer's request reached Chatwoot (this handover)
      lockUntil: { type: Date, default: null }, // one worker at a time talks to Chatwoot for this session
    },
    // Conversational checkout (Milestone 1). The ONLY source of truth for what may be ordered and whether the
    // customer confirmed it: never the chat text or the AI. One draft per conversation; see supportCheckoutService.js.
    checkout: {
      status: { type: String, enum: CHECKOUT_STATUSES, default: 'none' },
      product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
      productName: { type: String, default: '' },
      size: { type: String, default: '' },
      color: { type: String, default: '' },
      quantity: { type: Number, default: 0 },
      awaiting: { type: String, default: '' }, // the question the customer was last asked
      addressSource: { type: String, enum: ['', 'saved', 'custom'], default: '' },
      address: {
        fullName: { type: String, default: '' },
        phone: { type: String, default: '' },
        email: { type: String, default: '' },
        street: { type: String, default: '' },
        city: { type: String, default: '' },
        province: { type: String, default: '' },
        postalCode: { type: String, default: '' },
      },
      // WhatsApp: "shall I save this address?" was answered for exactly these details (another address is asked again)
      saveChoice: { type: String, enum: ['', 'yes', 'no'], default: '' },
      saveFor: { type: String, default: '' },
      quote: { unitPrice: Number, subtotal: Number, deliveryFee: Number, total: Number, at: Date },
      guest: { type: Boolean, default: false }, // ordered on WhatsApp without an account
      version: { type: Number, default: 0 }, // bumped on every change: a confirmation must name the current summary
      prompt: { type: mongoose.Schema.Types.Mixed, default: null }, // the pending question, shown again as a reminder
      placingAt: { type: Date, default: null },
      orderNumber: { type: String, default: '' },
      placedAt: { type: Date, default: null },
      endedReason: { type: String, default: '' },
      updatedAt: { type: Date, default: null },
    },
    // AI cart management (Milestone 2, supportCartService.js). The cart itself is the customer's real Cart
    // document; these only remember the open question/confirmation of this conversation:
    //   cartAction   { status open|running|closed, kind, version, expiresAt, awaiting, … } — never trusted from the browser
    //   cartSnapshot { version, itemIds } — what the last cart card showed (buttons name an index, not an id)
    //   cartFocus    the cart line the customer last worked on ("this one", "its quantity")
    cartAction: { type: mongoose.Schema.Types.Mixed, default: null },
    cartSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    cartFocus: { type: String, default: null },
    focus: { type: String, enum: ['', 'checkout', 'cart', 'order', 'reorder'], default: '' }, // which flow asked the last question
    // Order tracking / cancellation / changes (Milestone 3, supportOrderActionService.js):
    //   orderAction  { status open|running|closed, kind cancel|modify|pick, version, expiresAt, orderId, … } (server only)
    //   orderList    { version, numbers } — the orders the last list showed ("View details" buttons name an index)
    //   orderFocus   the order number the customer is talking about ("this order")
    orderAction: { type: mongoose.Schema.Types.Mixed, default: null },
    orderList: { type: mongoose.Schema.Types.Mixed, default: null },
    orderFocus: { type: String, default: null },
    // Reorder (Milestone 4, supportReorderService.js), server only:
    //   reorderAction { status open|running|closed, kind item|bulk|pick, version, expiresAt, line/snapshot, … }
    //   reorderList   { version, numbers } — orders shown in the purchase history (buttons name indexes)
    //   reorderFocus  the historical piece last discussed (for "koi aur option dikhao") + alternatives shown
    reorderAction: { type: mongoose.Schema.Types.Mixed, default: null },
    reorderList: { type: mongoose.Schema.Types.Mixed, default: null },
    reorderFocus: { type: mongoose.Schema.Types.Mixed, default: null },
    // The last catalogue search of this conversation and its result ({ filters, status, at }): what "are you sure?" and
    // "under 5000?" refer to. No names, addresses or other personal details.
    memory: { type: mongoose.Schema.Types.Mixed, default: null },
    lang: { type: String, enum: ['en', 'roman_ur'], default: 'en' }, // the language the customer writes in
    agentName: { type: String, default: '' },
    resolvedAt: { type: Date },
    lastActivityAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

supportSessionSchema.index({ 'chatwoot.conversationId': 1 }, { partialFilterExpression: { 'chatwoot.conversationId': { $type: 'number' } } });
supportSessionSchema.index({ 'handover.pending': 1 }, { partialFilterExpression: { 'handover.pending': true } });
supportSessionSchema.index({ 'chatwoot.syncPending': 1 }, { partialFilterExpression: { 'chatwoot.syncPending': true } });
supportSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const SupportSession = mongoose.model('SupportSession', supportSessionSchema);
export default SupportSession;
