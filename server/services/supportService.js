import crypto from 'node:crypto';
import mongoose from 'mongoose';
import SupportSession from '../models/SupportSession.js';
import SupportMessage from '../models/SupportMessage.js';
import SupportWebhookDelivery from '../models/SupportWebhookDelivery.js';
import ApiError from '../utils/ApiError.js';
import { isValidEmail } from '../utils/validators.js';
import { HUMAN_STATES, SUPPORT_LIMITS, isHandoverConfigured, supportSettings } from '../config/support.js';
import { answerQuestion } from './assistantService.js';
import { answerOrderQuestion, isOrderQuestion, isPolicyQuestion, wantsHuman } from './supportOrderService.js';
import * as chatwoot from './chatwootService.js';
import { privateAnswer, syncChat } from './supportSyncService.js';
import { checkoutReminder, endDraftForHandover, handleCheckoutTurn, hasActiveCheckout, isPlaceOrderRequest, parseDelivery, saveAnswer } from './supportCheckoutService.js';
import { endCartActionForHandover, handleCartTurn, hasOpenCartAction } from './supportCartService.js';
import { detectOrderIntent, endOrderActionForHandover, handleOrderTurn, hasOpenOrderAction } from './supportOrderActionService.js';
import { detectLanguage, normalize, replyLanguage, say } from './supportLanguage.js';
import { CART_ACTIONS, CHECKOUT_ACTIONS, ORDER_ACTIONS, REORDER_ACTIONS } from '../config/support.js';
import { endReorderActionForHandover, handleReorderTurn, hasOpenReorderAction } from './supportReorderService.js';
import { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD } from '../config/orders.js';

/*
 * Website customer support: the AI assistant first, a human (Chatwoot) when needed.
 *
 *   ai_active ──(customer accepts handover)──► handover_requested ──(agent replies)──► human_active
 *        ▲                                                                                  │
 *        └──────────── customer's next message ◄── resolved ◄──(agent resolves in Chatwoot)─┘
 *
 * - Every chat is copied to Chatwoot from its first message (supportSyncService.js), so the team can read along.
 * - The AI answers ONLY in ai_active (and from the first new message after "resolved"). While a person handles the
 *   conversation it stays silent: it can never answer over an agent.
 * - An agent may also join an ai_active chat by simply replying in Chatwoot: it then goes straight to human_active.
 * - The state changes to human_active/resolved only through signed Chatwoot webhooks (applyWebhook).
 * - The browser only talks to /api/support, never to Chatwoot.
 * - If Chatwoot cannot be reached, nothing is lost: the handover and the customer's messages are kept and
 *   re-sent by retryPendingSupport (every minute, see supportSyncService.js).
 * - No message text, e-mail address or token is ever logged.
 */

const DAY = 24 * 60 * 60 * 1000;
export const expiry = () => new Date(Date.now() + SUPPORT_LIMITS.retentionDays * DAY);
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const TOKEN_RE = /^[A-Za-z0-9_-]{40,60}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// eslint-disable-next-line no-control-regex
export const clean = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/[ \t]+/g, ' ').trim();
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
  if (!session.user && user?._id && !session.handover.count && !session.agentName && session.state === 'ai_active') {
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

const touch = (session) => SupportSession.updateOne({ _id: session._id }, { $set: { lastActivityAt: new Date(), expiresAt: expiry(), ...(isHandoverConfigured() ? { 'chatwoot.syncPending': true } : {}) } });

// Customer and AI messages are copied to Chatwoot (`team`: the customer is writing to a person)
const toCopy = (extra = {}) => (isHandoverConfigured() ? { forward: { status: 'pending', attempts: 0, ...extra } } : {});

/** Adds a message with the next sequence number of its session. */
export const addMessage = async (session, fields) => {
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
  ...(m.forward?.status === 'pending' && m.forward.team ? { pending: true } : {}),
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
  ).select('+chatwoot.sourceId').lean();
  if (!before?.chatwoot?.conversationId) return;
  try {
    await chatwoot.markChatSeen(before.chatwoot.sourceId, before.chatwoot.conversationId);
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
  const turns = await SupportMessage.find({ session: session._id, role: { $in: ['customer', 'ai'] }, personal: { $ne: true }, seq: { $lt: beforeSeq } })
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
  [/To deliver this order I need a few details\./, 'Order deliver karne ke liye kuch details chahiye.'],
  [/\(If you have a Stitchly account, you can get a code at (\S+) and send it here to use your saved details\.\)/, '(Agar aap ka Stitchly account hai to $1 se code le kar yahan bhej dein, phir saved details use ho jayengi.)'],
  [/Which email address should we send the order confirmation to\?/, 'Order confirmation kis email address par bhejein?'],
  [/^Would you like me to save this delivery address to your Stitchly profile for future orders\?/, 'Kya main ye delivery address future orders ke liye aap ki Stitchly profile mein save kar dun?'],
  [/^Your Stitchly profile already has this delivery address: (.+)\. Would you like me to replace it with the new one for future orders\?/, 'Aap ki Stitchly profile mein pehle se ye address hai: $1. Kya future orders ke liye is ki jagah naya address save kar dun?'],
  [/^Would you like me to remember this delivery address for your next orders in this WhatsApp chat\?/, 'Kya main ye delivery address is WhatsApp chat ke agle orders ke liye yaad rakhun?'],
  [/^Would you like me to replace the address I remember \((.+)\) with this one for your next orders in this WhatsApp chat\?/, 'Mujhe ye address yaad hai: $1. Kya agle WhatsApp orders ke liye is ki jagah naya address yaad rakhun?'],
  [/To save it to a Stitchly profile, connect your account first: get a code at (\S+) and send it here\./, 'Stitchly profile mein save karne ke liye pehle account connect karein: $1 se code le kar yahan bhej dein.'],
  [/^OK — I'll use this address for this order only\./, 'Theek hai — ye address sirf is order ke liye use hoga.'],
  [/^OK — I'll remember this address for your next WhatsApp orders as soon as you have confirmed this order\./, 'Theek hai — is order ko confirm karne ke baad ye address agle WhatsApp orders ke liye yaad rakhunga.'],
  [/^Done — I've saved this delivery address to your Stitchly profile\./, 'Ho gaya — ye delivery address aap ki Stitchly profile mein save ho gaya hai.'],
  [/^Sorry — I couldn't save the address to your profile just now\. I'll use it for this order\./, 'Maazrat — address abhi profile mein save nahi ho saka. Is order ke liye yehi use hoga.'],
  [/Which city should we deliver to\?/, 'Kis city mein deliver karna hai?'],
  [/^Here is your order summary: (.+?); delivery (.+?); total (Rs [\d,]+), Cash on Delivery\. Please check the details and tap "Confirm order" \(or tell me what to change\)\.$/,
    'Aap ka order summary: $1; delivery $2; total $3, Cash on Delivery. Details check kar ke "Confirm order" dabayein (ya batayein kya change karna hai).'],
  [/^Your order is placed! 🎉 Order number (\S+) — total (Rs [\d,]+), Cash on Delivery\. .*here at any time\.$/, 'Aap ka order place ho gaya! 🎉 Order number $1 — total $2, Cash on Delivery. Confirmation email aa jayegi, aur order ke baare mein yahan kabhi bhi pooch sakte hain.'],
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

// The message itself answers the open delivery question (an address may contain words that mean something elsewhere)
const answersDelivery = (awaiting, text) => {
  if (/\?\s*$/.test(text)) return false;
  if (parseDelivery(text).phone) return ['fullName', 'phone', 'street', 'city', 'email'].includes(awaiting);
  if (awaiting === 'street') return /\d/.test(text) && text.trim().split(/\s+/).length > 2;
  if (awaiting === 'phone') return text.replace(/\D/g, '').length >= 10;
  return awaiting === 'email' && text.includes('@');
};

// `strictConfirm` (WhatsApp): an order is placed only by the explicit confirm action, never by a longer sentence
export const aiReply = async ({ session, customerMsg, input, user, beforeProvider, provider, placer, outfitProvider, strictConfirm = false }) => {
  const text = input.text;
  // A WhatsApp guest has orders, but no website account: cart and purchase history need one
  const account = user?.guest ? undefined : user;
  const asked = hasActiveCheckout(session) ? session.checkout.awaiting : '';
  const given = !input.action && answersDelivery(asked, text);
  if (given || (!input.action && (['fullName', 'phone', 'street', 'city', 'email'].includes(asked) || privateAnswer(session)))) {
    await SupportMessage.updateOne({ _id: customerMsg._id }, { $set: { personal: true } });
  }
  if (given) {
    const reply = await handleCheckoutTurn({ session, user, text, placer, strictConfirm });
    if (reply) return replyLanguage('ok', session.lang) === 'roman_ur' ? romanCheckout(reply) : reply;
  }
  if (!input.action && asked === 'save_address') {
    const english = detectLanguage(text) === 'en' ? text : normalize(text);
    const reply = saveAnswer(english) && await handleCheckoutTurn({ session, user, text: english, placer, strictConfirm });
    if (reply) return replyLanguage(text, session.lang) === 'roman_ur' ? romanCheckout(reply) : reply;
  }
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
    const reorder = await handleReorderTurn({ session, user: account, norm, raw: text, lang, action: isReorderAction ? input.action : null });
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
    const cart = await handleCartTurn({ session, user: account, norm, lang, action: input.action, pageProductId: input.productId, checkoutActive, outfitProvider, beforeProvider });
    if (cart) {
      if (cart.endCheckout && checkoutActive) await endDraftQuietly(session);
      return cart;
    }
  } else if (checkoutActive && !type && !placing) {
    // An order is being collected, but the customer may also be asking about the cart ("mera cart dikhao")
    const cart = await handleCartTurn({ session, user: account, norm, lang, pageProductId: input.productId, checkoutActive, outfitProvider, beforeProvider, onlyClearIntent: true });
    if (cart) return cart;
  }

  // Ordering comes before the policy/order rules: "No, cancel it" here means the draft, not a placed order.
  // Roman Urdu answers are read from the normalised text, except free-form address answers (kept as typed).
  const awaiting = session.checkout?.awaiting || '';
  const freeForm = ['fullName', 'phone', 'street', 'city', 'email'].includes(awaiting);
  const checkoutText = lang === 'roman_ur' && !freeForm ? norm : text;
  const checkout = await handleCheckoutTurn({ session, user, text: checkoutText, action: type.startsWith('cart_') ? null : input.action, pageProductId: input.productId, placer, strictConfirm });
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
  const result = await answerQuestion({ message: text, history, ...(input.productId ? { productId: input.productId } : {}) }, { beforeProvider, lang, memory: session.memory, normalized: norm === text ? undefined : norm, normalizer: (t) => (detectLanguage(t) === 'en' ? t : normalize(t)), ...(provider ? { provider, aiEnabled: true } : {}) });
  if (result.memory) {
    await SupportSession.updateOne({ _id: session._id }, { $set: { memory: result.memory } });
    session.memory = result.memory;
  }
  // "I'll go for the velvet one": starts the order steps for a product it was shown. Nothing is ordered without the summary and a yes.
  if (result.intent?.intent === 'place_order' && result.intent.productId && !type && !checkoutActive) {
    const started = await handleCheckoutTurn({ session, user, text: norm, action: { type: 'order_product', value: result.intent.productId }, strictConfirm });
    if (started) {
      await SupportSession.updateOne({ _id: session._id }, { $set: { focus: 'checkout' } });
      return lang === 'roman_ur' ? romanCheckout(started) : started;
    }
  }
  // Gemini may recognise a cart request the rules did not ("cart ko update kar dein, black wala nahi chahiye").
  // It only names the intent and one of the products it was shown; the cart service checks everything again.
  if (result.intent && !type && ['reorder', 'show_purchases'].includes(result.intent.intent)) {
    const reorder = await handleReorderTurn({ session, user: account, norm, raw: text, lang, aiIntent: result.intent });
    if (reorder) return reorder.handoverOffered && !canHandover ? { ...reorder, handoverOffered: false } : reorder;
  }
  if (result.intent && !type && ['track_order', 'cancel_order', 'modify_order'].includes(result.intent.intent)) {
    const orderReply = await handleOrderTurn({ session, user, norm, raw: text, lang, aiIntent: result.intent, otherPending: true });
    if (orderReply) return orderReply.handoverOffered && !canHandover ? { ...orderReply, handoverOffered: false } : orderReply;
  }
  if (result.intent && !type && result.intent.intent !== 'place_order') {
    const cart = await handleCartTurn({ session, user: account, norm, lang, pageProductId: input.productId, aiIntent: result.intent, checkoutActive, outfitProvider, beforeProvider });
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

// ---------- customer actions ----------

/**
 * A customer message. Creates the session on the first message (the new token is returned once).
 * Answered by the AI in ai_active; only delivered to the team while a person handles the conversation.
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
    if (answered || customerMsg.forward?.team) return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
  }

  if (session.state === 'resolved') {
    // The agent resolved the conversation: the AI takes over again from this message
    session = await SupportSession.findOneAndUpdate({ _id: session._id, state: 'resolved' }, { $set: { state: 'ai_active', 'chatwoot.release': true } }, { returnDocument: 'after' }) || await SupportSession.findById(session._id);
  }
  const humanMode = HUMAN_STATES.includes(session.state);

  if (!customerMsg) {
    try {
      customerMsg = await addMessage(session, {
        role: 'customer',
        text: input.text,
        clientId: input.clientId,
        ...toCopy(humanMode ? { team: true } : { mask: input.action ? undefined : privateAnswer(session) }),
      });
    } catch (err) {
      if (err?.code !== 11000) throw err;
      customerMsg = await SupportMessage.findOne({ session: session._id, clientId: input.clientId }); // concurrent duplicate
      return { ...(await sessionView(session, customerMsg.seq - 1)) };
    }
  }
  await touch(session);

  if (humanMode) {
    // A person is handling this conversation: the AI stays silent. Delivered now, or by the retry
    await syncChat(session._id);
    return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
  }

  syncChat(session._id); // the team sees the question at once; the customer does not wait for it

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
      ...toCopy(),
    });
    await touch(session);
    syncChat(session._id);
  }
  return { ...(newToken ? { sessionToken: newToken } : {}), ...(await sessionView(session, customerMsg.seq - 1)) };
};

/** A person takes over: nothing the AI was still collecting is ever applied later. */
export const endUnfinished = async (session) => {
  await endDraftForHandover(session); // a chat order
  await endCartActionForHandover(session); // an unanswered cart confirmation
  await endOrderActionForHandover(session); // an order cancellation / change
  await endReorderActionForHandover(session); // a reorder into the cart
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
        'handover.fromSeq': session.nextSeq,
        'chatwoot.setupDone': false,
        'chatwoot.release': false,
        'chatwoot.joinedBy': null,
        ...(details.name ? { 'visitor.name': details.name } : {}),
        ...(details.email ? { 'visitor.email': details.email } : {}),
      },
      $inc: { 'handover.count': 1 },
    },
    { returnDocument: 'after' },
  );
  if (!moved) return withToken(); // already with the team: nothing new is created
  await endUnfinished(session);

  await addMessage(session, { role: 'system', text: 'Connecting you with the Stitchly team. A person will reply here — you can keep typing your question.' });
  await touch(session);
  const result = await syncChat(session._id);
  if (!result.ok && !result.busy) {
    await addMessage(session, {
      role: 'system',
      text: 'Our support system is not reachable at the moment. Your request and messages are saved and will reach the team automatically as soon as it is back.',
    });
  }
  return withToken();
};

// ---------- Chatwoot webhooks ----------

/** True the first time a delivery is seen. Chatwoot may send the same webhook again. */
export const claimDelivery = async (deliveryId) => {
  if (!deliveryId) return true;
  try {
    await SupportWebhookDelivery.create({ deliveryId: String(deliveryId).slice(0, 100), expiresAt: new Date(Date.now() + DAY) });
    return true;
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
};

/** Processes one verified webhook payload. Returns a short status for the response/log. */
export const applyWebhook = async (payload, deliveryId) => {
  const settings = supportSettings().chatwoot;
  const event = payload?.event;
  const conversationId = Number(event === 'message_created' ? payload?.conversation?.id : payload?.id);
  const inboxId = Number(event === 'message_created' ? payload?.inbox?.id : payload?.inbox_id ?? payload?.inbox?.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) return 'ignored (no conversation)';
  if (Number.isInteger(inboxId) && inboxId > 0 && inboxId !== settings.chatInboxId) return 'ignored (other inbox)';
  if (Number(payload?.account?.id ?? settings.accountId) !== settings.accountId) return 'ignored (other account)';

  if (!(await claimDelivery(deliveryId))) return 'duplicate delivery';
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
    if (await SupportMessage.exists({ chatwootMessageId: Number(payload.id) })) return 'duplicate message';
    // An agent joined without being asked: the AI goes silent, and whatever it was collecting is dropped, not done later
    const joined = await SupportSession.updateOne({ _id: session._id, state: { $in: ['ai_active', 'resolved'] } }, {
      $set: {
        state: 'human_active', agentName, 'handover.messageSent': true, 'chatwoot.setupDone': true, 'chatwoot.release': false,
        'chatwoot.joinedBy': Number(payload.sender?.id) || null, 'chatwoot.syncPending': true,
      },
    });
    if (joined.modifiedCount) {
      await endUnfinished(session);
      await addMessage(session, { role: 'system', text: `${agentName} from the Stitchly team has joined this chat.` });
    }
    try {
      await addMessage(session, { role: 'agent', text, agentName, chatwootMessageId: Number(payload.id), ...(attachments.length ? { attachments } : {}) });
    } catch (err) {
      if (err?.code === 11000) return 'duplicate message';
      throw err;
    }
    // A person is now handling it: the AI stays silent from here on
    await SupportSession.updateOne({ _id: session._id }, { $set: { state: 'human_active', agentName, lastActivityAt: new Date(), expiresAt: expiry() } });
    if (joined.modifiedCount) syncChat(session._id);
    return 'agent reply delivered';
  }

  if (event === 'conversation_status_changed') {
    // Closing a chat that only the AI answered changes nothing for the customer
    if (payload.status === 'resolved' && HUMAN_STATES.includes(session.state)) {
      const changed = await SupportSession.updateOne({ _id: session._id, state: { $in: HUMAN_STATES } }, { $set: { state: 'resolved', resolvedAt: new Date() } });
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
