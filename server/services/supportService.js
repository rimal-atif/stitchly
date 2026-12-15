import crypto from 'node:crypto';
import mongoose from 'mongoose';
import SupportSession from '../models/SupportSession.js';
import SupportMessage from '../models/SupportMessage.js';
import SupportWebhookDelivery from '../models/SupportWebhookDelivery.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { isValidEmail } from '../utils/validators.js';
import { SUPPORT_LIMITS, isHandoverConfigured, supportSettings } from '../config/support.js';
import { answerQuestion } from './assistantService.js';
import { answerOrderQuestion, isOrderQuestion, isPolicyQuestion, orderContextForAgent, wantsHuman } from './supportOrderService.js';
import * as chatwoot from './chatwootService.js';
import { checkoutReminder, endDraftForHandover, handleCheckoutTurn, hasActiveCheckout, isPlaceOrderRequest } from './supportCheckoutService.js';
import { endCartActionForHandover, handleCartTurn, hasOpenCartAction } from './supportCartService.js';
import { detectOrderIntent, endOrderActionForHandover, handleOrderTurn, hasOpenOrderAction } from './supportOrderActionService.js';
import { detectLanguage, normalize, replyLanguage, say } from './supportLanguage.js';
import { CART_ACTIONS, CHECKOUT_ACTIONS, ORDER_ACTIONS, REORDER_ACTIONS } from '../config/support.js';
import { endReorderActionForHandover, handleReorderTurn, hasOpenReorderAction, reorderNote } from './supportReorderService.js';
import { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD } from '../config/orders.js';

/*
 * Website customer support: the AI assistant first, a human (Chatwoot) when needed.
 *
 *   ai_active ──(customer accepts handover)──► handover_requested ──(agent replies)──► human_active
 *        ▲                                                                                  │
 *        └──────────── customer's next message ◄── resolved ◄──(agent resolves in Chatwoot)─┘
 *
 * - The AI answers ONLY in ai_active (and from the first new message after "resolved"). While a person handles the
 *   conversation, customer messages are forwarded to Chatwoot and the AI stays silent: it can never answer over
 *   an agent.
 * - The state changes to human_active/resolved only through signed Chatwoot webhooks (applyWebhook).
 * - Every Chatwoot call is made here (via chatwootService) — the browser only talks to /api/support.
 * - If Chatwoot cannot be reached, nothing is lost: the handover and the customer's messages are kept and
 *   re-sent by retryPendingSupport (every minute, see server.js).
 * - No message text, e-mail address or token is ever logged.
 */

const DAY = 24 * 60 * 60 * 1000;
const expiry = () => new Date(Date.now() + SUPPORT_LIMITS.retentionDays * DAY);
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const TOKEN_RE = /^[A-Za-z0-9_-]{40,60}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// eslint-disable-next-line no-control-regex
const clean = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/[ \t]+/g, ' ').trim();
const short = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const log = (msg) => console.log(`[support] ${msg}`);

// ---------- input ----------

export const validateMessageInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Request body is missing');
  const errors = {};
  const text = typeof body.text === 'string' ? clean(body.text) : '';
  if (!text) errors.text = 'Please type a message';
  else if (text.length > SUPPORT_LIMITS.text) errors.text = `Messages must be ${SUPPORT_LIMITS.text} characters or fewer`;
  if (typeof body.clientId !== 'string' || !CLIENT_ID_RE.test(body.clientId)) errors.clientId = 'clientId is missing or invalid';
  let productId = null;
  if (body.productId !== undefined && body.productId !== null && body.productId !== '') {
    if (typeof body.productId !== 'string' || !mongoose.isValidObjectId(body.productId)) errors.productId = 'productId is not a valid id';
    else productId = body.productId;
  }
  // A tap on an ordering button: { type, value } — only names a choice, never a price, a customer or an order
  let action = null;
  if (body.action !== undefined && body.action !== null) {
    const a = body.action;
    const value = typeof a?.value === 'string' || typeof a?.value === 'number' ? String(a.value).slice(0, 40) : '';
    if (typeof a !== 'object' || (!CHECKOUT_ACTIONS.includes(a.type) && !CART_ACTIONS.includes(a.type) && !ORDER_ACTIONS.includes(a.type) && !REORDER_ACTIONS.includes(a.type))) errors.action = 'action is not valid';
    else if (a.type === 'reorder_order' && !/^\d{1,6}:\d{1,2}$/.test(value)) errors.action = 'action is not valid';
    else if (a.type === 'reorder_item' && !/^\d{1,6}:\d{1,2}:\d{1,2}$/.test(value)) errors.action = 'action is not valid';
    else if (['reorder_pick', 'reorder_confirm', 'reorder_cancel', 'reorder_use_available', 'reorder_alternatives'].includes(a.type) && !/^\d{1,6}$/.test(value)) errors.action = 'action is not valid';
    else if (a.type === 'reorder_set' && !/^(?:size|color|qty):[\p{L}\d .\/-]{1,30}$/u.test(value)) errors.action = 'action is not valid';
    else if (a.type === 'order_view' && !/^\d{1,6}:\d{1,2}$/.test(value)) errors.action = 'action is not valid';
    else if (['order_confirm', 'order_cancel_action', 'order_pick', 'order_pick_item'].includes(a.type) && !/^\d{1,6}$/.test(value)) errors.action = 'action is not valid';
    else if (a.type === 'order_change' && !['address', 'phone', 'size', 'color', 'quantity', 'remove_item'].includes(value)) errors.action = 'action is not valid';
    else if (['order_product', 'cart_add_product'].includes(a.type) && !mongoose.isValidObjectId(value)) errors.action = 'action is not valid';
    else if (['cart_remove', 'cart_inc', 'cart_dec'].includes(a.type) && !/^\d{1,6}:\d{1,3}$/.test(value)) errors.action = 'action is not valid';
    else if (['cart_confirm', 'cart_qty', 'cart_pick'].includes(a.type) && !/^\d{1,6}$/.test(value)) errors.action = 'action is not valid';
    else action = { type: a.type, value };
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'Please check your message', errors);
  return { text, clientId: body.clientId, productId, action };
};

export const validateHandoverInput = (body = {}, user) => {
  const errors = {};
  const out = { name: '', email: '', reason: '' };
  if (!user) {
    // Guests may leave a name and an e-mail address so the team can follow up (both optional)
    if (body.name !== undefined && body.name !== '') {
      if (typeof body.name !== 'string' || clean(body.name).length > SUPPORT_LIMITS.name) errors.name = `Name must be ${SUPPORT_LIMITS.name} characters or fewer`;
      else out.name = clean(body.name);
    }
    if (body.email !== undefined && body.email !== '') {
      if (!isValidEmail(body.email)) errors.email = 'Please enter a valid email address';
      else out.email = body.email.trim().toLowerCase();
    }
  }
  if (body.reason !== undefined && body.reason !== '') {
    if (typeof body.reason !== 'string' || clean(body.reason).length > 300) errors.reason = 'Please keep the reason to 300 characters';
    else out.reason = clean(body.reason);
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'Please check the details', errors);
  return out;
};

// ---------- sessions ----------

const mismatch = () => new ApiError(403, 'This chat belongs to a different login. A new chat has been started.', { session: 'mismatch' });

/** The session for a browser token, checked against the current login. Returns null when there is no token. */
export const findSession = async (token, user) => {
  if (!token) return null;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new ApiError(403, 'This chat is no longer available. A new chat has been started.', { session: 'invalid' });
  const session = await SupportSession.findOne({ tokenHash: hash(token) });
  if (!session) throw new ApiError(403, 'This chat is no longer available. A new chat has been started.', { session: 'invalid' });
  if (session.user && (!user?._id || !session.user.equals(user._id))) throw mismatch();
  // A guest who logs in before talking to a person: the chat continues under their account
  if (!session.user && user?._id && !session.chatwoot.conversationId && session.state === 'ai_active') {
    session.user = user._id;
    await session.save();
  }
  return session;
};

const createSession = async (user) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const session = await SupportSession.create({ tokenHash: hash(token), user: user?._id || null, expiresAt: expiry() });
  return { token, session };
};

const touch = (session) => SupportSession.updateOne({ _id: session._id }, { $set: { lastActivityAt: new Date(), expiresAt: expiry() } });

/** Adds a message with the next sequence number of its session. */
const addMessage = async (session, fields) => {
  const before = await SupportSession.findOneAndUpdate({ _id: session._id }, { $inc: { nextSeq: 1 } }, { projection: { nextSeq: 1 } });
  return SupportMessage.create({ ...fields, session: session._id, seq: before.nextSeq, expiresAt: expiry() });
};

// What the browser receives: no database ids, no Chatwoot ids, no tokens
const toView = (m) => ({
  seq: m.seq,
  role: m.role,
  text: m.text,
  at: m.createdAt,
  ...(m.products?.length ? { products: m.products } : {}),
  ...(m.orders?.length ? { orders: m.orders } : {}),
  ...(m.suggestions?.length ? { suggestions: m.suggestions } : {}),
  ...(m.handoverOffered ? { handoverOffered: true } : {}),
  ...(m.notice ? { notice: m.notice } : {}),
  ...(m.loginRequired ? { loginRequired: true } : {}),
  ...(m.agentName ? { agentName: m.agentName } : {}),
  ...(m.attachments?.length ? { attachments: m.attachments } : {}),
  ...(m.forward?.status === 'pending' ? { pending: true } : {}),
  ...(m.checkout ? { checkout: m.checkout } : {}),
  ...(m.cart ? { cart: m.cart } : {}),
  ...(m.cartChanged ? { cartChanged: true } : {}),
  ...(m.orderAction ? { orderAction: m.orderAction } : {}),
  ...(m.orderList ? { orderList: m.orderList } : {}),
  ...(m.orderChanged ? { orderChanged: true } : {}),
  ...(m.reorder ? { reorder: m.reorder } : {}),
});

// The ordering draft as the browser may see it: which summary is current (buttons on older ones are disabled)
const checkoutView = (c) => (c?.status && c.status !== 'none' ? { status: c.status, version: c.version || 0 } : undefined);

export const sessionView = async (session, after = 0) => {
  const fresh = await SupportSession.findById(session._id).lean();
  const query = { session: session._id, ...(after > 0 ? { seq: { $gt: after } } : {}) };
  let messages = await SupportMessage.find(query).sort({ seq: after > 0 ? 1 : -1 }).limit(SUPPORT_LIMITS.pageSize).lean();
  if (!(after > 0)) messages = messages.reverse();
  return {
    state: fresh.state,
    agentName: fresh.agentName || undefined,
    handoverAvailable: isHandoverConfigured(),
    handoverQueued: Boolean(fresh.handover?.pending) || undefined,
    checkout: checkoutView(fresh.checkout),
    cartAction: hasOpenCartAction(fresh) ? { version: fresh.cartAction.version } : undefined,
    orderAction: hasOpenOrderAction(fresh) ? { version: fresh.orderAction.version } : undefined,
    reorderAction: hasOpenReorderAction(fresh) ? { version: fresh.reorderAction.version } : undefined,
    messages: messages.map(toView),
  };
};

// The customer has the chat open: let Chatwoot know they have read the agent's replies, otherwise it e-mails them too
const markRepliesSeen = async (sessionId) => {
  const last = await SupportMessage.findOne({ session: sessionId, role: 'agent' }).sort({ seq: -1 }).select('seq').lean();
  if (!last) return;
  const before = await SupportSession.findOneAndUpdate(
    { _id: sessionId, 'chatwoot.seenSeq': { $not: { $gte: last.seq } } },
    { $set: { 'chatwoot.seenSeq': last.seq } },
    { returnDocument: 'before' },
  ).select('+chatwoot.contactToken').lean();
  if (!before?.chatwoot?.contactToken) return;
  try {
    await chatwoot.markConversationSeen(before.chatwoot.contactToken);
  } catch (err) {
    await SupportSession.updateOne({ _id: sessionId, 'chatwoot.seenSeq': last.seq }, { $set: { 'chatwoot.seenSeq': before.chatwoot.seenSeq || 0 } });
    log(`read receipt not sent: ${err?.message || err}`);
  }
};

export const getSessionForBrowser = async ({ token, user, after, seen }) => {
  const session = await findSession(token, user);
  if (!session) return { state: 'ai_active', handoverAvailable: isHandoverConfigured(), messages: [] };
  const n = Number.parseInt(after, 10);
  if (seen && session.state === 'human_active') markRepliesSeen(session._id).catch((err) => log(`read receipt failed: ${err?.message || err}`));
  return sessionView(session, Number.isFinite(n) && n > 0 ? n : 0);
};

// ---------- the AI side ----------

// The last few turns, in the format the Boutique Assistant expects (server-side copy, not trusted from the browser)
const historyFor = async (session, beforeSeq) => {
  const turns = await SupportMessage.find({ session: session._id, role: { $in: ['customer', 'ai'] }, seq: { $lt: beforeSeq } })
    .sort({ seq: -1 }).limit(10).select('+productIds role text').lean();
  return turns.reverse().map((m) => ({ role: m.role === 'customer' ? 'user' : 'assistant', text: short(m.text || '', 1200), ...(m.role === 'ai' ? { productIds: m.productIds || [] } : {}) }));
};

// Milestone 1 ordering replies in simple Roman Urdu for customers who write Roman Urdu. Only the wording
// changes: names, sizes, prices and totals are copied from the English reply the checkout built from MongoDB.
const ROMAN_CHECKOUT = [
  [/^Lovely choice — (.+?) \((Rs [\d,]+)\)\. Which size would you like\? Available: (.+)\.$/, 'Zabardast choice — $1 ($2). Kaunsa size chahiye? Available: $3.'],
  [/Which size would you like\? Available: (.+?)\./, 'Kaunsa size chahiye? Available: $1.'],
  [/Which colour would you like\? Available: (.+?)\./, 'Kaunsa colour chahiye? Available: $1.'],
  [/How many would you like\?(?: Only (\d+) left\.)?/, (m, n) => `Kitne pieces chahiye?${n ? ` Sirf ${n} bache hain.` : ''}`],
  [/^I have your saved delivery details: (.+)\. Shall I deliver this order there\?$/, 'Aap ki saved delivery details ye hain: $1. Kya order yahin deliver karun?'],
  [/Who should we deliver to\? Please type the full name for the delivery\./, 'Order kis naam par deliver karna hai? Poora naam likh dein.'],
  [/Which mobile number should the courier call\? \(e\.g\. 0300 1234567\)/, 'Courier kis mobile number par call kare? (jaise 0300 1234567)'],
  [/Please type the delivery address — house, street and area\./, 'Delivery address likh dein — ghar, gali aur area.'],
  [/Which city should we deliver to\?/, 'Kis city mein deliver karna hai?'],
  [/^Here is your order summary: (.+?); delivery (.+?); total (Rs [\d,]+), Cash on Delivery\. Please check the details and tap "Confirm order" \(or tell me what to change\)\.$/,
    'Aap ka order summary: $1; delivery $2; total $3, Cash on Delivery. Details check kar ke "Confirm order" dabayein (ya batayein kya change karna hai).'],
  [/^Your order is placed! 🎉 Order number (\S+) — total (Rs [\d,]+), Cash on Delivery\. .+$/, 'Aap ka order place ho gaya! 🎉 Order number $1 — total $2, Cash on Delivery. Confirmation email aa jayegi, aur "My Orders" mein order dekh sakte hain.'],
  [/^No problem — I've cancelled that\. No order was placed for (.+?)\. .+$/, 'Theek hai — cancel kar diya. $1 ka koi order place nahi hua. Aur kuch dhoondne mein help chahiye?'],
  [/^To place the order, please log in or create a free account — I've kept your choice \((.+?)\)\..*$/, 'Order place karne ke liye login kar lein ya free account bana lein — aap ki choice ($1) save hai. Login ke baad yahan "Continue" dabayein.'],
];
const romanCheckout = (reply) => {
  let text = reply.text || '';
  for (const [re, to] of ROMAN_CHECKOUT) if (re.test(text)) { text = text.replace(re, to); }
  return { ...reply, text };
};

// "Order abhi nahi karna": an order being collected (not one being placed) is dropped; nothing was ordered.
const endDraftQuietly = (session) =>
  SupportSession.updateOne({ _id: session._id, 'checkout.status': { $in: ['collecting', 'confirming'] } }, { $set: { 'checkout.status': 'cancelled', 'checkout.endedReason': 'customer', 'checkout.awaiting': '', 'checkout.prompt': null } });

const HANDOVER_OFF_TEXT = 'Chat with our team is not available right now — I can still help you find products here.';

const aiReply = async ({ session, customerMsg, input, user, beforeProvider, provider, placer, outfitProvider }) => {
  const text = input.text;
  const canHandover = isHandoverConfigured();

  if (!input.action && wantsHuman(text)) {
    return {
      text: canHandover
        ? 'Of course — I can connect you with the Stitchly team. Tap "Talk to our team" below and a person will reply here in this chat.'
        : HANDOVER_OFF_TEXT,
      handoverOffered: canHandover,
    };
  }
  // Language: the customer may write English, Roman Urdu or Urdu. `norm` is only for understanding the message.
  const lang = replyLanguage(text, session.lang);
  if (lang !== session.lang) {
    await SupportSession.updateOne({ _id: session._id }, { $set: { lang } });
    session.lang = lang;
  }
  // English is parsed as typed; Roman Urdu / Urdu through English keywords
  const norm = detectLanguage(text) === 'en' ? text : normalize(text);
  const type = input.action?.type || '';
  const isOrderAction = ORDER_ACTIONS.includes(type); // (not 'order_product': that is the Milestone 1 "Order this" button)

  // Reorder (Milestone 4): buying again what the customer bought before → their real cart, after confirming.
  // Not while a chat order (Milestone 1) is being collected, unless the message clearly asks to buy again.
  const isReorderAction = REORDER_ACTIONS.includes(type);
  if (isReorderAction || (!type && (!hasActiveCheckout(session) || session.focus === 'reorder' || /\b(?:again|repeat|reorder|bought|last time)\b/i.test(norm)))) {
    const reorder = await handleReorderTurn({ session, user, norm, raw: text, lang, action: isReorderAction ? input.action : null });
    if (reorder) return reorder.handoverOffered && !canHandover ? { ...reorder, handoverOffered: false } : reorder;
  }

  // Orders (Milestone 3): tracking, cancellation and changes of the customer's OWN orders. Not while a chat order
  // (Milestone 1) is being collected — there "cancel it" means that draft — unless an order number is named.
  const checkoutBusy = hasActiveCheckout(session) && session.focus !== 'order';
  // ("Order number STL-… ka status?" starts with "order" but asks about an existing order)
  const aboutExisting = /\bSTL?-[A-Z0-9-]{3,20}\b/i.test(text) || /\b(?:status|where|when|track\w*|cancel\w*|dispatched|arrived|previous|latest)\b/i.test(norm)
    || ['modify', 'cancel'].includes(detectOrderIntent(norm, text)?.intent);
  if (!isPlaceOrderRequest(norm) || isOrderAction || aboutExisting) {
    if (isOrderAction || !checkoutBusy || /\bSTL-\d{6}-[A-Z0-9]{5}\b/i.test(text)) {
      const orderReply = await handleOrderTurn({
        session, user, norm, raw: text, lang, action: isOrderAction ? input.action : null,
        otherPending: hasOpenCartAction(session) || hasActiveCheckout(session),
      });
      if (orderReply) return orderReply.handoverOffered && !canHandover ? { ...orderReply, handoverOffered: false } : orderReply;
    }
  }

  // Cart (Milestone 2) — the customer's real cart. Unless they asked to place an order, or the order being
  // collected asked the last question, a cart request or an open cart question is answered first.
  const checkoutActive = hasActiveCheckout(session);
  const placing = isPlaceOrderRequest(norm) && !/\b(?:not now|don'?t|do not)\b/i.test(norm); // "order abhi nahi karna" is not an order
  const cartFirst = type.startsWith('cart_')
    || (!type && !placing && !(checkoutActive && session.focus !== 'cart'));
  if (cartFirst) {
    const cart = await handleCartTurn({ session, user, norm, lang, action: input.action, pageProductId: input.productId, checkoutActive, outfitProvider, beforeProvider });
    if (cart) {
      if (cart.endCheckout && checkoutActive) await endDraftQuietly(session);
      return cart;
    }
  } else if (checkoutActive && !type && !placing) {
    // An order is being collected, but the customer may also be asking about the cart ("mera cart dikhao")
    const cart = await handleCartTurn({ session, user, norm, lang, pageProductId: input.productId, checkoutActive, outfitProvider, beforeProvider, onlyClearIntent: true });
    if (cart) return cart;
  }

  // Ordering comes before the policy/order rules: "No, cancel it" here means the draft, not a placed order.
  // Roman Urdu answers are read from the normalised text, except free-form address answers (kept as typed).
  const awaiting = session.checkout?.awaiting || '';
  const freeForm = ['fullName', 'phone', 'street', 'city'].includes(awaiting);
  const checkoutText = lang === 'roman_ur' && !freeForm ? norm : text;
  const checkout = await handleCheckoutTurn({ session, user, text: checkoutText, action: type.startsWith('cart_') ? null : input.action, pageProductId: input.productId, placer });
  if (checkout) {
    await SupportSession.updateOne({ _id: session._id }, { $set: { focus: 'checkout' } });
    return lang === 'roman_ur' ? romanCheckout(checkout) : checkout;
  }
  if (input.action) return { text: 'Sorry, I couldn\'t do that. Please tell me what you would like to change.' };
  const reminder = checkoutReminder(session);

  // "Delivery charges kitne hain?" — answered from the shop's own delivery settings
  if (/\bdelivery charges?\b|\bdelivery fee\b|\bshipping (?:charges?|cost|fee)\b/i.test(norm) && !/\b(?:return|refund|exchange)\b/i.test(norm)) {
    return { text: say(lang, 'delivery', { fee: DELIVERY_FEE, freeAbove: FREE_DELIVERY_THRESHOLD }) };
  }

  if (isPolicyQuestion(text)) {
    const order = isOrderQuestion(text) && user ? await answerOrderQuestion(text, user) : null;
    return {
      text: `${order ? `${order.text} ` : ''}I can't answer questions about returns, exchanges, cancellations, delivery charges or payments myself — I don't want to give you wrong information. ${canHandover ? 'Our team can help: tap "Talk to our team" and a person will reply here.' : 'Please contact the Stitchly team.'}`,
      ...(order?.orders ? { orders: order.orders } : {}),
      handoverOffered: canHandover,
    };
  }
  if (isOrderQuestion(text)) {
    const order = await answerOrderQuestion(text, user);
    return { ...order, ...(canHandover && !order.loginRequired ? { suggestions: ['Talk to our team about this order'] } : {}) };
  }

  const history = await historyFor(session, customerMsg.seq);
  const result = await answerQuestion({ message: text, history, ...(input.productId ? { productId: input.productId } : {}) }, { beforeProvider, lang, normalized: norm === text ? undefined : norm, normalizer: (t) => (detectLanguage(t) === 'en' ? t : normalize(t)), ...(provider ? { provider, aiEnabled: true } : {}) });
  // Gemini may recognise a cart request the rules did not ("cart ko update kar dein, black wala nahi chahiye").
  // It only names the intent and one of the products it was shown; the cart service checks everything again.
  if (result.intent && !type && ['reorder', 'show_purchases'].includes(result.intent.intent)) {
    const reorder = await handleReorderTurn({ session, user, norm, raw: text, lang, aiIntent: result.intent });
    if (reorder) return reorder.handoverOffered && !canHandover ? { ...reorder, handoverOffered: false } : reorder;
  }
  if (result.intent && !type && ['track_order', 'cancel_order', 'modify_order'].includes(result.intent.intent)) {
    const orderReply = await handleOrderTurn({ session, user, norm, raw: text, lang, aiIntent: result.intent, otherPending: true });
    if (orderReply) return orderReply.handoverOffered && !canHandover ? { ...orderReply, handoverOffered: false } : orderReply;
  }
  if (result.intent && !type) {
    const cart = await handleCartTurn({ session, user, norm, lang, pageProductId: input.productId, aiIntent: result.intent, checkoutActive, outfitProvider, beforeProvider });
    if (cart) return cart;
  }
  return {
    text: result.text,
    products: result.products,
    productIds: (result.products || []).map((p) => String(p._id)),
    suggestions: result.suggestions,
    notice: reminder?.notice || result.notice,
    ...(reminder ? { checkout: reminder.checkout } : {}),
    handoverOffered: canHandover && Boolean(result.needsHuman),
  };
};

// ---------- forwarding to Chatwoot ----------

const acquireLock = (session) =>
  SupportSession.findOneAndUpdate(
    { _id: session._id, $or: [{ 'handover.lockUntil': null }, { 'handover.lockUntil': { $lt: new Date() } }] },
    { $set: { 'handover.lockUntil': new Date(Date.now() + 60 * 1000) } },
    { returnDocument: 'after' },
  ).select('+chatwoot.contactToken');
const releaseLock = (id) => SupportSession.updateOne({ _id: id }, { $set: { 'handover.lockUntil': null } });

const contactFor = async (session) => {
  if (session.user) {
    const u = await User.findById(session.user).select('name email role').lean();
    return { name: u?.name || '', email: u?.email || '', user: u, label: u ? `${u.name} (logged-in customer, ${u.email})` : 'Logged-in customer' };
  }
  const v = session.visitor || {};
  return { name: v.name || 'Website visitor', email: v.email || '', user: null, label: `${v.name || 'Website visitor'}${v.email ? ` (${v.email})` : ''} — guest, not logged in` };
};

// An order cancellation/change the customer was asked to confirm when they asked for a person (never applied)
const orderRequest = (session) => {
  const a = session.orderAction;
  if (!a || a.endedReason !== 'handover') return '';
  return a.kind === 'cancel'
    ? `Unfinished request in the chat (NOT applied): cancel order ${a.orderNumber}.`
    : `Unfinished request in the chat (NOT applied): change order ${a.orderNumber || ''}${a.change?.type ? ` — ${a.change.type}` : ''}${a.preview?.totalAfter !== undefined && a.preview.difference ? `, new total would be Rs ${a.preview.totalAfter}` : ''}.`;
};

const transcriptNote = async (session, contact) => {
  const msgs = await SupportMessage.find({ session: session._id, role: { $in: ['customer', 'ai'] } }).sort({ seq: -1 }).limit(SUPPORT_LIMITS.transcript).lean();
  const lines = msgs.reverse().map((m) => {
    const who = m.role === 'customer' ? 'Customer' : 'AI assistant';
    const extra = [
      m.products?.length ? `products shown: ${m.products.map((p) => p.name).join(', ')}` : '',
      m.orders?.length ? `orders shown: ${m.orders.map((o) => `${o.orderNumber} (${o.status})`).join(', ')}` : '',
    ].filter(Boolean).join('; ');
    return `${who}: ${short(m.text || '', 500)}${extra ? `\n   [${extra}]` : ''}`;
  });
  const orders = await orderContextForAgent(contact.user ? { _id: session.user } : null);
  const c = session.checkout;
  const draft = c?.status === 'cancelled' && c.endedReason === 'handover'
    ? `Unfinished order in the chat (NOT placed): ${c.productName}${c.size ? `, size ${c.size}` : ''}${c.color ? `, ${c.color}` : ''}${c.quantity ? `, qty ${c.quantity}` : ''}${c.quote?.total ? `, last quoted total Rs ${c.quote.total}` : ''}`
    : '';
  return short([
    'AI assistant handover — the customer asked to talk to the Stitchly team on the website.',
    `Customer: ${contact.label}`,
    session.handover?.reason ? `Reason given: ${session.handover.reason}` : '',
    orders ? `Recent orders on this account:\n${orders}` : '',
    draft,
    orderRequest(session),
    session.reorderAction?.endedReason === 'handover' ? reorderNote(session.reorderAction) : '',
    '',
    `Conversation with the AI assistant (oldest first${msgs.length === SUPPORT_LIMITS.transcript ? `, last ${SUPPORT_LIMITS.transcript} messages` : ''}):`,
    ...lines,
    '',
    'Reply in this conversation: your reply appears in the customer\'s chat on the website. Resolve the conversation when done — the AI assistant then helps the customer again.',
  ].filter((x) => x !== '').join('\n'), 9000);
};

// The customer's messages written while a person handles the conversation, in order
const flushForwards = async (session) => {
  if (!session.chatwoot?.conversationId || !session.chatwoot.contactToken) return;
  const queued = await SupportMessage.find({ session: session._id, 'forward.status': 'pending' }).sort({ seq: 1 }).limit(20);
  for (const m of queued) {
    try {
      const sent = await chatwoot.sendCustomerMessage(session.chatwoot.contactToken, m.text, `stitchly-${m.clientId || m.seq}`);
      m.forward = { status: 'sent', attempts: (m.forward?.attempts || 0) + 1 };
      if (sent.conversationId && sent.conversationId !== session.chatwoot.conversationId) {
        await SupportSession.updateOne({ _id: session._id }, { $set: { 'chatwoot.conversationId': sent.conversationId } });
      }
      await m.save();
    } catch (err) {
      m.forward = { status: 'pending', attempts: (m.forward?.attempts || 0) + 1 };
      await m.save();
      throw err;
    }
  }
};

/**
 * Makes sure the Chatwoot side of a handover exists: contact, conversation (created once, then reused),
 * the customer's request, a private transcript note, team + agent assignment and labels, then any queued
 * customer messages. Each step is recorded, so a retry after an outage continues where it stopped.
 */
export const performHandover = async (sessionId) => {
  const session = await acquireLock({ _id: sessionId });
  if (!session) return { busy: true };
  const settings = supportSettings().chatwoot;
  try {
    const contact = await contactFor(session);
    if (!session.chatwoot.contactToken) {
      session.chatwoot.contactToken = await chatwoot.createContact();
      await session.save();
    }
    if (!session.handover.messageSent) {
      const lastCustomer = await SupportMessage.findOne({ session: session._id, role: 'customer' }).sort({ seq: -1 }).lean();
      const request = session.handover.reason || (lastCustomer?.text ? `Requested a person after asking: ${short(lastCustomer.text, 600)}` : 'I would like to talk to the Stitchly team.');
      if (!session.chatwoot.conversationId) {
        session.chatwoot.conversationId = await chatwoot.createConversation(session.chatwoot.contactToken, {
          name: contact.name,
          email: contact.email,
          message: request,
          customAttributes: { source: 'stitchly_ai_assistant' },
        });
      } else {
        const sent = await chatwoot.sendCustomerMessage(session.chatwoot.contactToken, request, `stitchly-handover-${session.handover.count}`);
        if (sent.conversationId) session.chatwoot.conversationId = sent.conversationId; // reopened (or a new one after a long gap)
      }
      session.handover.messageSent = true;
      await session.save();
    }
    if (!session.chatwoot.setupDone) {
      const conversationId = session.chatwoot.conversationId;
      await chatwoot.addPrivateNote(conversationId, await transcriptNote(session, contact));
      await chatwoot.assignConversation(conversationId, { teamId: settings.teamId, assigneeId: settings.assigneeId });
      const lastAi = await SupportMessage.findOne({ session: session._id, role: 'ai' }).sort({ seq: -1 }).lean();
      await chatwoot.addLabels(conversationId, ['ai-handover', ...(lastAi?.orders?.length ? ['order'] : [])]);
      session.chatwoot.setupDone = true;
      await session.save();
    }
    await flushForwards(session);
    await SupportSession.updateOne({ _id: session._id }, { $set: { 'handover.pending': false } });
    log(`handover ready (conversation ${session.chatwoot.conversationId})`);
    return { ok: true };
  } catch (err) {
    await SupportSession.updateOne({ _id: session._id }, { $set: { 'handover.pending': true, 'handover.lastErrorAt': new Date() }, $inc: { 'handover.attempts': 1 } });
    log(`handover step failed, will retry: ${err?.message || err}`);
    return { ok: false, error: err };
  } finally {
    await releaseLock(session._id);
  }
};

// ---------- customer actions ----------

/**
 * A customer message. Creates the session on the first message (the new token is returned once).
 * Answered by the AI in ai_active; forwarded to Chatwoot while a person handles the conversation.
 */
// `provider` is only passed by the tests (a stand-in for Gemini); the API never sets it
export const handleCustomerMessage = async ({ token, user, body, beforeProvider, provider, placer, outfitProvider }) => {
  const input = validateMessageInput(body);
  let session = await findSession(token, user);
  let newToken;
  if (!session) ({ token: newToken, session } = await createSession(user));

  // The same message sent again (retry after a network error): never stored twice
  let customerMsg = await SupportMessage.findOne({ session: session._id, clientId: input.clientId });
  if (customerMsg) {
    const answered = await SupportMessage.exists({ session: session._id, seq: { $gt: customerMsg.seq } });
    if (answered || customerMsg.forward?.status) return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
  }

  if (session.state === 'resolved') {
    // The agent resolved the conversation: the AI takes over again from this message
    session = await SupportSession.findOneAndUpdate({ _id: session._id, state: 'resolved' }, { $set: { state: 'ai_active' } }, { returnDocument: 'after' }) || await SupportSession.findById(session._id);
  }
  const humanMode = ['handover_requested', 'human_active'].includes(session.state);

  if (!customerMsg) {
    try {
      customerMsg = await addMessage(session, {
        role: 'customer',
        text: input.text,
        clientId: input.clientId,
        ...(humanMode ? { forward: { status: 'pending', attempts: 0 } } : {}),
      });
    } catch (err) {
      if (err?.code !== 11000) throw err;
      customerMsg = await SupportMessage.findOne({ session: session._id, clientId: input.clientId }); // concurrent duplicate
      return { ...(await sessionView(session, customerMsg.seq - 1)) };
    }
  }
  await touch(session);

  if (humanMode) {
    // A person is handling this conversation: the AI stays silent. Deliver now, or keep it queued for the retry.
    const fresh = await SupportSession.findById(session._id).select('+chatwoot.contactToken');
    if (!fresh.handover.pending && fresh.chatwoot.conversationId) {
      const locked = await acquireLock(fresh);
      if (locked) {
        try {
          await flushForwards(locked);
        } catch (err) {
          await SupportSession.updateOne({ _id: session._id }, { $set: { 'handover.pending': true, 'handover.lastErrorAt': new Date() } });
          log(`could not forward a customer message, queued for retry: ${err?.message || err}`);
        } finally {
          await releaseLock(session._id);
        }
      }
    }
    return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
  }

  // One answer per customer message: a repeated request for the same message (double send, retry while the
  // first is still being answered) does not run the cart or order steps a second time
  const answering = await SupportMessage.findOneAndUpdate(
    { _id: customerMsg._id, $or: [{ answeringAt: { $exists: false } }, { answeringAt: null }, { answeringAt: { $lt: new Date(Date.now() - 60 * 1000) } }] },
    { $set: { answeringAt: new Date() } },
  );
  if (!answering) return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
  // re-read: another message of this conversation may have changed the pending cart or order step meanwhile
  session = (await SupportSession.findById(session._id)) || session;

  let reply;
  try {
    reply = await aiReply({ session, customerMsg, input, user, beforeProvider, provider, placer, outfitProvider });
  } catch (err) {
    if (!(err instanceof ApiError) || err.statusCode !== 429) throw err;
    reply = { text: err.message, notice: 'Please wait' }; // e.g. too many chat orders: nothing was created
  }
  // The state may have changed while the AI was thinking (e.g. the customer asked for a person in another tab)
  const now = await SupportSession.findById(session._id).select('state').lean();
  if (now.state === 'ai_active') {
    await addMessage(session, {
      role: 'ai',
      text: reply.text,
      ...(reply.products?.length ? { products: reply.products, productIds: reply.productIds } : {}),
      ...(reply.orders?.length ? { orders: reply.orders } : {}),
      ...(reply.suggestions?.length ? { suggestions: reply.suggestions } : {}),
      ...(reply.notice ? { notice: reply.notice } : {}),
      ...(reply.handoverOffered ? { handoverOffered: true } : {}),
      ...(reply.loginRequired ? { loginRequired: true } : {}),
      ...(reply.checkout ? { checkout: reply.checkout } : {}),
      ...(reply.cart ? { cart: reply.cart } : {}),
      ...(reply.cartChanged ? { cartChanged: true } : {}),
      ...(reply.orderAction ? { orderAction: reply.orderAction } : {}),
      ...(reply.orderList ? { orderList: reply.orderList } : {}),
      ...(reply.orderChanged ? { orderChanged: true } : {}),
      ...(reply.reorder ? { reorder: reply.reorder } : {}),
    });
  }
  return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
};

/** The customer accepted the handover. Never creates a second conversation for an ongoing one. */
export const requestHandover = async ({ token, user, body }) => {
  if (!isHandoverConfigured()) throw Object.assign(new ApiError(503, 'Chat with our team is not available right now. Please try again later.'), { expose: true });
  const details = validateHandoverInput(body, user);
  let session = await findSession(token, user);
  let newToken;
  if (!session) ({ token: newToken, session } = await createSession(user));
  const withToken = async (after = 0) => ({ ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, after)) });

  // Atomic: only one request moves the session into handover (double clicks, two tabs)
  const moved = await SupportSession.findOneAndUpdate(
    { _id: session._id, state: { $in: ['ai_active', 'resolved'] } },
    {
      $set: {
        state: 'handover_requested',
        'handover.requestedAt': new Date(),
        'handover.reason': details.reason,
        'handover.messageSent': false,
        'handover.pending': false,
        'chatwoot.setupDone': false,
        ...(details.name ? { 'visitor.name': details.name } : {}),
        ...(details.email ? { 'visitor.email': details.email } : {}),
      },
      $inc: { 'handover.count': 1 },
    },
    { returnDocument: 'after' },
  );
  if (!moved) return withToken(); // already with the team: nothing new is created
  await endDraftForHandover(session); // an unfinished chat order is never placed later by itself
  await endCartActionForHandover(session); // nor is an unanswered cart confirmation applied later
  await endOrderActionForHandover(session); // nor an order cancellation / change
  await endReorderActionForHandover(session); // nor a reorder into the cart

  await addMessage(session, { role: 'system', text: 'Connecting you with the Stitchly team. A person will reply here — you can keep typing your question.' });
  await touch(session);
  const result = await performHandover(session._id);
  if (!result.ok && !result.busy) {
    await addMessage(session, {
      role: 'system',
      text: 'Our support system is not reachable at the moment. Your request and messages are saved and will reach the team automatically as soon as it is back.',
    });
  }
  return withToken();
};

// ---------- Chatwoot webhooks ----------

/** Processes one verified webhook payload. Returns a short status for the response/log. */
export const applyWebhook = async (payload, deliveryId) => {
  const settings = supportSettings().chatwoot;
  if (deliveryId) {
    try {
      await SupportWebhookDelivery.create({ deliveryId: String(deliveryId).slice(0, 100), expiresAt: new Date(Date.now() + DAY) });
    } catch (err) {
      if (err?.code === 11000) return 'duplicate delivery';
      throw err;
    }
  }
  const event = payload?.event;
  const conversationId = Number(event === 'message_created' ? payload?.conversation?.id : payload?.id);
  const inboxId = Number(event === 'message_created' ? payload?.inbox?.id : payload?.inbox_id ?? payload?.inbox?.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) return 'ignored (no conversation)';
  if (Number.isInteger(inboxId) && inboxId > 0 && inboxId !== settings.inboxId) return 'ignored (other inbox)';
  if (Number(payload?.account?.id ?? settings.accountId) !== settings.accountId) return 'ignored (other account)';

  const session = await SupportSession.findOne({ 'chatwoot.conversationId': conversationId });
  if (!session) return 'ignored (not an assistant conversation)';

  if (event === 'message_created') {
    // Only a human agent's public reply reaches the customer: not the customer's own messages (no loop),
    // not private notes, not bot or system/activity messages.
    if (payload.message_type !== 'outgoing' || payload.private === true || payload.sender?.type !== 'user') return 'ignored (not an agent reply)';
    const text = clean(typeof payload.content === 'string' ? payload.content : '').slice(0, 5000);
    const attachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
      .filter((a) => typeof a?.data_url === 'string' && /^https:\/\//.test(a.data_url))
      .slice(0, 5)
      .map((a) => ({ name: a.file_type === 'image' ? 'Image' : 'Attachment', url: a.data_url }));
    if (!text && !attachments.length) return 'ignored (empty)';
    const agentName = clean(payload.sender?.available_name || payload.sender?.name || 'Stitchly team').slice(0, 40); // the agent's display name
    try {
      await addMessage(session, { role: 'agent', text, agentName, chatwootMessageId: Number(payload.id), ...(attachments.length ? { attachments } : {}) });
    } catch (err) {
      if (err?.code === 11000) return 'duplicate message';
      throw err;
    }
    // A person is now handling it: the AI stays silent from here on
    await SupportSession.updateOne({ _id: session._id }, { $set: { state: 'human_active', agentName, lastActivityAt: new Date(), expiresAt: expiry() } });
    return 'agent reply delivered';
  }

  if (event === 'conversation_status_changed') {
    if (payload.status === 'resolved' && session.state !== 'resolved') {
      const changed = await SupportSession.updateOne({ _id: session._id, state: { $ne: 'resolved' } }, { $set: { state: 'resolved', resolvedAt: new Date() } });
      if (changed.modifiedCount) {
        await addMessage(session, { role: 'system', text: 'The Stitchly team marked this conversation as resolved. If you need anything else, just type — the assistant is here again, and you can ask for a person at any time.' });
      }
      return 'resolved';
    }
    if (payload.status === 'open' && session.state === 'resolved') {
      await SupportSession.updateOne({ _id: session._id, state: 'resolved' }, { $set: { state: session.agentName ? 'human_active' : 'handover_requested' } });
      await addMessage(session, { role: 'system', text: 'The Stitchly team reopened this conversation.' });
      return 'reopened';
    }
    return 'status noted';
  }
  return 'ignored (event)';
};

// ---------- background retry (Chatwoot outages) ----------

let retryRunning = false;
export const retryPendingSupport = async () => {
  if (retryRunning || !isHandoverConfigured() || mongoose.connection.readyState !== 1) return;
  retryRunning = true;
  try {
    const sessions = await SupportSession.find({ 'handover.pending': true, 'handover.attempts': { $lt: 500 } }).select('_id').limit(20).lean();
    for (const s of sessions) await performHandover(s._id);
  } catch (err) {
    log(`retry pass failed: ${err?.message || err}`);
  } finally {
    retryRunning = false;
  }
};

export const startSupportRetry = () => {
  const timer = setInterval(retryPendingSupport, supportSettings().retryIntervalMs);
  timer.unref();
  return timer;
};
