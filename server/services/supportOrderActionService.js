import SupportSession from '../models/SupportSession.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { createRateLimiter } from '../utils/rateLimit.js';
import { answerOrderQuestion, isOrderQuestion, LOOSE_NUMBER_RE, ORDER_NUMBER_RE, toOrderCard } from './supportOrderService.js';
import { cancelOrderAsCustomer, customerCancelBlock } from './orderFulfilmentService.js';
import { applyModification, modificationBlock, planModification, validateCity, validatePhone, validateStreet } from './orderModificationService.js';
import { emitEvent, orderStatusEvent } from './automationEvents.js';
import { settleOrderNotification } from './orderNotificationService.js';
import { findVisibleProduct } from './catalogService.js';
import { parseColor, parseSize } from './supportCheckoutService.js';
import { parseQuantityChange } from './supportCartService.js';
import { matchOption } from './cartService.js';
import { say } from './supportLanguage.js';
import { ORDER_ACTIONS } from '../config/support.js';

/*
 * Order tracking, cancellation and modification in the support chat (AI Shopping Agent, Milestone 3).
 *
 *   - Who: only the verified login (JWT → req.user, role customer). Every order is loaded with
 *     { customer: user._id }; an order number typed in the chat (or suggested by Gemini) is only ever looked up
 *     inside that filter, so another customer's order cannot be found, read or changed.
 *   - Reading: answers and cards are built from the database fields only (supportOrderService). Nothing is
 *     invented: no tracking number, courier or delivery date that the order does not have.
 *   - Changing: only through the shared order services — cancelOrderAsCustomer (same compare-and-set and one-time
 *     stock restore as the admin cancel) and applyModification (orderModificationService). Gemini never changes
 *     anything; it may only name an intent.
 *   - Pending actions live in session.orderAction: the exact order (id kept on the server), the exact change,
 *     a version and a 10-minute expiry. A "haan" confirms only the open question of THIS conversation; the
 *     action is claimed atomically (open → running) before anything runs, so a double click, a repeated message
 *     or a second tab cannot cancel or change an order twice. Ownership and eligibility are checked again inside
 *     the write itself. A human handover closes it.
 */

const ACTION_TTL_MS = 10 * 60 * 1000;
const POLICY_WORDS = /\b(refunds?|returns?|returning|exchanges?|damaged|defective|faulty|torn|broken|missing|wrong (?:item|size|colou?r|product|order)|complain\w*|dispute|never (?:arrived|received|got)|not (?:received|delivered)|fake|fraud)\b/i;
const NEG = /\b(?:no|not|don'?t|do not|never|nope)\b/i;
const YES = /\b(?:yes|yeah|yep|ok(?:ay)?|sure|confirm(?:ed)?|go ahead|do it|proceed|correct|theek)\b/i;
const ORDERISH = /\b(?:orders?|parcels?|packages?|shipments?)\b/i;
const TRACK_WORDS = /\b(?:where|when|status|track(?:ing)?|dispatch(?:ed)?|ship(?:ped|ping)?|deliver(?:ed|y)?|will deliver|arrived|reached|latest|last|newest|recent|previous|history|show|tell|see|check|all|what|kya|update|come)\b/i;
const ADDRESS_WORDS = /\b(?:address|location|ghar ka pata)\b/i;
const PHONE_WORDS = /\b(?:phone|mobile|contact|number|cell)\b/i;
const CHANGE_WORDS = /\b(?:change|update|edit|different|new|correct|wrong|replace|badal\w*|tabdeel)\b/i;

export const orderLimiter = createRateLimiter(() => ({ limit: 10, windowMs: 60 * 60 * 1000 }), () => 'Too many order changes');

const customerOf = (user) => (user?._id && user.role === 'customer' ? user : null);
const numberIn = (text) => (String(text).match(ORDER_NUMBER_RE) || String(text).match(LOOSE_NUMBER_RE))?.[0]?.toUpperCase() || null;

/**
 * What the message asks about orders. `norm` = English keywords (Roman Urdu normalised), `raw` = as typed.
 * Returns { intent: track | cancel | cancel_negated | modify, modType?, number? } or null.
 */
export const detectOrderIntent = (norm, raw = norm) => {
  const t = ` ${String(norm).toLowerCase()} `;
  const number = numberIn(raw);
  if (/\bcart\b|\bbag\b/.test(t)) return null; // cart requests belong to the cart (Milestone 2)
  if (POLICY_WORDS.test(t)) return null; // refunds, damage, disputes → the team (handover rules)
  const orderish = ORDERISH.test(t) || Boolean(number);
  // an order the customer already has: "my order", "this order", a number — not "can I order in size M?"
  const mine = Boolean(number) || /\b(?:my|mine|this|that|the|latest|last|previous|recent)\s+(?:\w+\s+)?(?:orders?|parcels?|packages?)\b/.test(t);

  // cancellation
  if (/\bcancel\w*\b/.test(t) && orderish) {
    // "cancel nahi karna" / "don't cancel" / "not now cancel" → explicitly NOT a cancellation
    if (NEG.test(t)) return { intent: 'cancel_negated', number };
    return { intent: 'cancel', number };
  }
  if (orderish && /\b(?:no|don'?t|do not)\b.{0,12}\bwant\b|\bno longer want\b/.test(t) && !/\bnot now\b/.test(t)) return { intent: 'cancel', number };

  // changes to an order
  if (CHANGE_WORDS.test(t) && ADDRESS_WORDS.test(t) && !/\b(?:account|profile|saved)\b/.test(t)) return { intent: 'modify', modType: 'address', number };
  if (CHANGE_WORDS.test(t) && PHONE_WORDS.test(t) && (orderish || /\b(?:phone|mobile|contact)\b/.test(t))) return { intent: 'modify', modType: 'phone', number };
  if (mine && /\b(?:size|colou?r|quantity|qty|pieces?|remove|increase|decrease|item)\b/.test(t) && /\b(?:change|make|update|remove|increase|decrease|keep|only|edit|want|to)\b|\b(?:size|colou?r) \w+/.test(t)) {
    const modType = /\bremove\b/.test(t) ? 'remove_item' : /\bsize\b/.test(t) ? 'size' : /\bcolou?r\b/.test(t) ? 'color' : 'quantity';
    return { intent: 'modify', modType, number };
  }
  if (mine && CHANGE_WORDS.test(t) && /\b(?:change|modify|edit|update)\b/.test(t) && !/\bstatus\b/.test(t)) return { intent: 'modify', modType: null, number };

  // tracking / history
  if (/\b(?:charges?|fee|cost|payment methods?|how (?:do|can|to) (?:i )?order)\b/.test(t) && !number) return null;
  if ((mine && TRACK_WORDS.test(t)) || (orderish && /\b(?:i|me|my)\b/.test(t) && /\b(?:where|when|status|track\w*|dispatched|arrived)\b/.test(t)) || (orderish && /\b(?:where|when)\b/.test(t) && /\b(?:will deliver|deliver(?:ed)?|arrive[ds]?|arrived|reach\w*|dispatched|ship(?:ped)?)\b/.test(t)) || isOrderQuestion(t) || (number && t.trim().length <= 40)) return { intent: 'track', number };
  return null;
};

// ---------- pending action state ----------

const actionOf = (session) => {
  const a = session.orderAction?.toObject ? session.orderAction.toObject() : session.orderAction;
  return a && a.status === 'open' ? a : null;
};
export const hasOpenOrderAction = (session) => {
  const a = actionOf(session);
  return Boolean(a && new Date(a.expiresAt) > new Date());
};
const saveAction = async (session, action) => {
  const version = (session.orderAction?.version || 0) + 1;
  const next = action ? { ...action, status: 'open', version, expiresAt: new Date(Date.now() + ACTION_TTL_MS) } : { status: 'closed', version: session.orderAction?.version || 0 };
  await SupportSession.updateOne({ _id: session._id }, { $set: { orderAction: next, ...(action ? { focus: 'order', orderFocus: action.orderNumber || session.orderFocus || null } : {}) } });
  session.orderAction = next;
  return next;
};
const closeAction = (session) => saveAction(session, null);
const claimAction = (session, version) =>
  SupportSession.findOneAndUpdate(
    { _id: session._id, 'orderAction.status': 'open', 'orderAction.version': Number(version), 'orderAction.expiresAt': { $gt: new Date() } },
    { $set: { 'orderAction.status': 'running' } },
    { returnDocument: 'after' },
  ).lean();
const release = (session, version) =>
  SupportSession.updateOne({ _id: session._id, 'orderAction.version': version, 'orderAction.status': 'running' }, { $set: { 'orderAction.status': 'open' } });

/** Human handover: an unanswered cancellation/change is never applied later. Returns a note for the agent. */
export const endOrderActionForHandover = async (session) => {
  const s = await SupportSession.findOneAndUpdate(
    { _id: session._id, 'orderAction.status': 'open' },
    { $set: { 'orderAction.status': 'closed', 'orderAction.endedReason': 'handover' } },
    { returnDocument: 'before' },
  ).lean();
  const a = s?.orderAction;
  if (!a) return '';
  return a.kind === 'cancel'
    ? `Unfinished request in the chat (NOT applied): cancel order ${a.orderNumber}.`
    : `Unfinished request in the chat (NOT applied): change order ${a.orderNumber}${a.summary ? ` — ${a.summary}` : a.change?.type ? ` (${a.change.type})` : ''}.`;
};

const setFocus = (session, orderNumber) => SupportSession.updateOne({ _id: session._id }, { $set: { orderFocus: orderNumber || null } });
const saveList = async (session, numbers) => {
  const version = (session.orderList?.version || 0) + 1;
  await SupportSession.updateOne({ _id: session._id }, { $set: { orderList: { version, numbers } } });
  session.orderList = { version, numbers };
  return version;
};

// ---------- loading the customer's order ----------

const OPEN = { orderStatus: { $nin: ['Delivered', 'Cancelled'] } };
const findMine = (customer, number) => Order.findOne({ customer: customer._id, orderNumber: number }).lean();

/** The order meant: { order } | { pick: [orders] } | { notFound: number } | { none: true, latest } */
const resolveOrder = async (session, customer, number, { open = true } = {}) => {
  if (number) {
    const order = await findMine(customer, number);
    return order ? { order } : { notFound: number };
  }
  const candidates = await Order.find({ customer: customer._id, ...(open ? OPEN : {}) }).sort({ createdAt: -1 }).limit(6).lean();
  if (session.orderFocus) {
    const focus = candidates.find((o) => o.orderNumber === session.orderFocus);
    if (focus) return { order: focus };
  }
  if (candidates.length === 1) return { order: candidates[0] };
  if (candidates.length > 1) return { pick: candidates };
  const latest = await Order.findOne({ customer: customer._id }).sort({ createdAt: -1 }).lean();
  return { none: true, latest };
};

const card = (o, lang) => toOrderCard(o, { detail: true, lang });
const STATUS_RU = { Pending: 'pending', Confirmed: 'confirm', Preparing: 'tayyar ho raha', Shipped: 'ship ho chuka', Delivered: 'deliver ho chuka', Cancelled: 'cancel ho chuka' };
const WHAT = {
  en: { address: 'delivery address', phone: 'contact number', size: 'size', color: 'colour', quantity: 'quantity', remove_item: 'items' },
  roman_ur: { address: 'delivery address', phone: 'contact number', size: 'size', color: 'colour', quantity: 'quantity', remove_item: 'items' },
};

const pickReply = async (session, orders, lang, purpose) => {
  const numbers = orders.map((o) => o.orderNumber);
  const a = await saveAction(session, { kind: 'pick', purpose, numbers, lang });
  return {
    text: say(lang, 'whichOrder'),
    orders: orders.map((o) => toOrderCard(o, { lang })),
    orderAction: { step: 'pick', version: a.version, options: orders.map((o, index) => ({ index, orderNumber: o.orderNumber, status: o.orderStatus, total: o.totalAmount })) },
  };
};

// ---------- cancellation ----------

const startCancel = async ({ session, customer, lang, order }) => {
  const block = customerCancelBlock(order);
  await setFocus(session, order.orderNumber);
  if (block === 'already_cancelled') return { text: say(lang, 'cancelAlready', { number: order.orderNumber }), orders: [card(order, lang)] };
  if (block) {
    return { text: say(lang, 'notCancellable', { number: order.orderNumber, reason: block }), orders: [card(order, lang)], handoverOffered: true };
  }
  const a = await saveAction(session, { kind: 'cancel', orderId: String(order._id), orderNumber: order.orderNumber, updatedAt: order.updatedAt, lang });
  return {
    text: say(lang, 'cancelAsk', { number: order.orderNumber }),
    orderAction: { step: 'cancel_confirm', version: a.version, order: card(order, lang) },
  };
};

const doCancel = async ({ session, customer, lang, action }) => {
  try {
    orderLimiter.hit(String(customer._id));
  } catch {
    return { text: say(lang, 'orderLimit'), handoverOffered: true };
  }
  try {
    const { order, already } = await cancelOrderAsCustomer(action.orderId, customer, { reason: 'Cancelled by the customer in the chat' });
    await closeAction(session);
    if (already) return { text: say(lang, 'cancelAlready', { number: order.orderNumber }), orders: [card(order, lang)] };
    // Automation: the same order.cancelled event as an admin cancellation (stored once; n8n sends the email)
    const full = await Order.findById(order._id).populate('customer', 'name email phone communication').lean();
    const change = [...(full.statusHistory || [])].reverse().find((h) => h.to === 'Cancelled');
    await settleOrderNotification(full._id); // a held "order received" e-mail is released first (never left waiting)
    if (full.customer && change) await emitEvent(() => orderStatusEvent(full, full.customer, change));
    return { text: say(lang, 'cancelDone', { number: order.orderNumber }), orders: [card(full, lang)], orderAction: { step: 'done', kind: 'cancel' }, orderChanged: true };
  } catch (err) {
    await closeAction(session);
    if (err instanceof ApiError && err.details?.code === 'NOT_CANCELLABLE') {
      const fresh = await findMine(customer, action.orderNumber);
      return { text: say(lang, 'notCancellable', { number: action.orderNumber, reason: err.details.reason }), ...(fresh ? { orders: [card(fresh, lang)] } : {}), handoverOffered: true };
    }
    if (err instanceof ApiError && err.details?.code === 'STATUS_CHANGED') {
      const fresh = await findMine(customer, action.orderNumber);
      return { text: say(lang, 'modifyChanged'), ...(fresh ? { orders: [card(fresh, lang)] } : {}), handoverOffered: true };
    }
    console.warn(`[support] chat cancellation failed: ${String(err?.message || err).slice(0, 160)}`);
    return { text: say(lang, 'orderActionFailed'), handoverOffered: true };
  }
};

// ---------- modification ----------

const ITEM_TYPES = ['size', 'color', 'quantity', 'remove_item'];
const blockedReply = (lang, order, type) => ({
  text: say(lang, 'notModifiable', { number: order.orderNumber, status: lang === 'roman_ur' ? STATUS_RU[order.orderStatus] || order.orderStatus : order.orderStatus.toLowerCase(), what: WHAT[lang === 'roman_ur' ? 'roman_ur' : 'en'][type] || 'details' }),
  orders: [card(order, lang)],
  handoverOffered: true,
});

/** Which order line the customer means (index), or null; several matches → list of indexes */
const resolveItem = (order, norm) => {
  const items = order.items;
  if (items.length === 1) return [0];
  const t = String(norm).toLowerCase();
  const ord = t.match(/\b(first|second|third|fourth|fifth)\b/);
  if (ord) {
    const i = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4 }[ord[1]];
    return items[i] ? [i] : [];
  }
  const stop = new Set('i my the a this that it order item change size colour color quantity qty remove to of in want make please'.split(' '));
  const words = t.replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !stop.has(w));
  if (!words.length) return items.map((_, i) => i);
  const scored = items.map((it, i) => ({ i, score: words.filter((w) => `${it.name} ${it.color} ${it.size}`.toLowerCase().split(/[\s,()-]+/).includes(w)).length }));
  const best = Math.max(...scored.map((x) => x.score));
  return best > 0 ? scored.filter((x) => x.score === best).map((x) => x.i) : items.map((_, i) => i);
};

const previewReply = async ({ session, lang, order, change, preview }) => {
  const diff = preview.difference
    ? (lang === 'roman_ur'
      ? ` Total ${preview.difference > 0 ? 'barh' : 'kam ho'} jayega: Rs ${preview.totalBefore.toLocaleString('en-PK')} → Rs ${preview.totalAfter.toLocaleString('en-PK')} (Cash on Delivery par pay karna hoga).`
      : ` The total will ${preview.difference > 0 ? 'increase' : 'decrease'}: Rs ${preview.totalBefore.toLocaleString('en-PK')} → Rs ${preview.totalAfter.toLocaleString('en-PK')} (paid on delivery).`)
    : '';
  const a = await saveAction(session, { kind: 'modify', awaiting: 'confirm', orderId: String(order._id), orderNumber: order.orderNumber, updatedAt: order.updatedAt, change, preview, lang });
  return {
    text: say(lang, 'modifyAsk', { number: order.orderNumber, diff }),
    orderAction: { step: 'modify_confirm', version: a.version, orderNumber: order.orderNumber, status: order.orderStatus, preview },
  };
};

const planOrExplain = async ({ session, lang, order, change }) => {
  try {
    const { preview } = await planModification(order, change);
    return previewReply({ session, lang, order, change, preview });
  } catch (err) {
    const code = err?.details?.code;
    if (code === 'NOT_MODIFIABLE') { await closeAction(session); return blockedReply(lang, order, change.type); }
    if (['INVALID', 'BAD_OPTION', 'BAD_QTY', 'UNCHANGED', 'STOCK', 'DUPLICATE_LINE', 'LAST_ITEM', 'NO_ITEM'].includes(code)) {
      // keep the question open so the customer can answer again
      return { text: err.message, ...(code === 'LAST_ITEM' ? {} : {}), orderAction: session.orderAction?.status === 'open' ? { step: 'hint', version: session.orderAction.version } : undefined };
    }
    if (['PRICE_CHANGED', 'UNAVAILABLE'].includes(code)) { await closeAction(session); return { text: `${err.message} ${lang === 'roman_ur' ? 'Hamari team help kar sakti hai.' : 'Our team can help with this.'}`, handoverOffered: true }; }
    throw err;
  }
};

/** Starts (or continues) a change: asks only for what is missing, then shows the preview. */
const continueModify = async ({ session, lang, order, modType, norm, raw, itemIndex }) => {
  if (!modType) {
    const a = await saveAction(session, { kind: 'modify', awaiting: 'type', orderId: String(order._id), orderNumber: order.orderNumber, lang });
    const items = order.orderStatus === 'Pending';
    return {
      text: say(lang, 'askWhatChange', { number: order.orderNumber }).replace('{items}', items ? (lang === 'roman_ur' ? ', ya items ka size, colour ya quantity' : ', or an item\'s size, colour or quantity') : ''),
      orderAction: { step: 'choose_change', version: a.version, orderNumber: order.orderNumber, options: ['address', 'phone', ...(items ? ['size', 'color', 'quantity', ...(order.items.length > 1 ? ['remove_item'] : [])] : [])] },
    };
  }
  if (modificationBlock(order, modType)) { await closeAction(session); return blockedReply(lang, order, modType); }
  const base = { kind: 'modify', orderId: String(order._id), orderNumber: order.orderNumber, lang, modType };

  if (modType === 'phone') {
    const typed = String(raw).match(/(?:\+92|0092|0)?\s*3\d{2}[\s-]?\d{7}/)?.[0];
    if (typed && validatePhone(typed).value) return planOrExplain({ session, lang, order, change: { type: 'phone', phone: typed } });
    const a = await saveAction(session, { ...base, awaiting: 'phone' });
    return { text: say(lang, 'askPhone', { number: order.orderNumber }), orderAction: { step: 'field', field: 'phone', version: a.version, orderNumber: order.orderNumber } };
  }
  if (modType === 'address') {
    const a = await saveAction(session, { ...base, awaiting: 'street' });
    return { text: say(lang, 'askStreet', { number: order.orderNumber }), orderAction: { step: 'field', field: 'street', version: a.version, orderNumber: order.orderNumber, current: { city: order.deliveryAddress?.city } } };
  }
  // item changes
  let idx = itemIndex;
  if (idx === undefined || idx === null) {
    const found = resolveItem(order, norm);
    if (found.length !== 1) {
      const a = await saveAction(session, { ...base, awaiting: 'item' });
      return {
        text: say(lang, 'askItem'),
        orderAction: { step: 'pick_item', version: a.version, orderNumber: order.orderNumber, options: order.items.map((it, index) => ({ index, label: `${it.name}${[it.size, it.color].filter(Boolean).length ? ` (${[it.size, it.color].filter(Boolean).join(', ')})` : ''} × ${it.quantity}`, image: it.image })) },
      };
    }
    [idx] = found;
  }
  const item = order.items[idx];
  if (modType === 'remove_item') return planOrExplain({ session, lang, order, change: { type: 'remove_item', itemIndex: idx } });
  const product = await findVisibleProduct(item.product);
  if (!product) { await closeAction(session); return { text: `${item.name} ${lang === 'roman_ur' ? 'ab available nahi, is liye yahan change nahi ho sakta. Hamari team help kar sakti hai.' : 'is no longer available, so it can\'t be changed here. Our team can help.'}`, handoverOffered: true }; }
  const target = String(norm).match(/\b(?:to|into|in)\s+([\p{L}\d-]+)\s*[.!?]?\s*$/iu)?.[1]; // "… to L"
  if (modType === 'size') {
    const direct = target && matchOption(product.sizes, target);
    if (direct) return planOrExplain({ session, lang, order, change: { type: 'size', itemIndex: idx, value: direct } });
    let s = parseSize(norm, product.sizes, { bare: itemIndex !== undefined });
    if (s?.startsWith('__invalid__') && !(target || itemIndex !== undefined)) s = null; // a stray word, not a size
    if (s && !s.startsWith('__invalid__')) return planOrExplain({ session, lang, order, change: { type: 'size', itemIndex: idx, value: s } });
    const a = await saveAction(session, { ...base, awaiting: 'value', itemIndex: idx });
    return { text: `${s ? `${lang === 'roman_ur' ? `Size ${s.split(':')[1]} available nahi.` : `Size ${s.split(':')[1]} isn't available.`} ` : ''}${say(lang, 'askOrderSize', { name: item.name, sizes: product.sizes })}`, orderAction: { step: 'value', field: 'size', options: product.sizes, version: a.version, orderNumber: order.orderNumber } };
  }
  if (modType === 'color') {
    const c = (target && matchOption(product.colors, target)) || parseColor(norm, product.colors);
    if (c) return planOrExplain({ session, lang, order, change: { type: 'color', itemIndex: idx, value: c } });
    const a = await saveAction(session, { ...base, awaiting: 'value', itemIndex: idx });
    return { text: say(lang, 'askOrderColor', { name: item.name, colors: product.colors }), orderAction: { step: 'value', field: 'color', options: product.colors, version: a.version, orderNumber: order.orderNumber } };
  }
  // "make the quantity of <item> in my order 3": the number at the end (the item name sits in between)
  const tail = String(norm).match(/\b(?:quantity|qty|pieces?)\b.*?\b(\d{1,2})\s*(?:pieces?|pcs)?\s*[.!?]?\s*$/i)?.[1];
  const q = tail ? { set: Number(tail) } : parseQuantityChange(norm, { bare: itemIndex !== undefined });
  if (q) {
    const quantity = q.set ?? item.quantity + (q.delta || 0);
    return planOrExplain({ session, lang, order, change: { type: 'quantity', itemIndex: idx, quantity } });
  }
  const a = await saveAction(session, { ...base, awaiting: 'value', itemIndex: idx });
  return { text: say(lang, 'askOrderQty', { name: item.name }), orderAction: { step: 'value', field: 'quantity', options: ['1', '2', '3', '4', '5'], version: a.version, orderNumber: order.orderNumber } };
};

const doModify = async ({ session, customer, lang, action }) => {
  try {
    orderLimiter.hit(String(customer._id));
  } catch {
    return { text: say(lang, 'orderLimit'), handoverOffered: true };
  }
  try {
    const { order } = await applyModification(action.orderId, customer, action.change, { updatedAt: action.updatedAt });
    await closeAction(session);
    return { text: say(lang, 'modifyDone', { number: order.orderNumber, total: order.totalAmount }), orders: [card(order, lang)], orderAction: { step: 'done', kind: 'modify' }, orderChanged: true };
  } catch (err) {
    await closeAction(session);
    const code = err?.details?.code;
    const fresh = await findMine(customer, action.orderNumber);
    if (code === 'NOT_MODIFIABLE') return fresh ? blockedReply(lang, fresh, action.change.type) : { text: say(lang, 'modifyChanged') };
    if (err instanceof ApiError && err.statusCode < 500) return { text: `${say(lang, 'modifyChanged')}${code && !['CHANGED'].includes(code) ? ` (${err.message})` : ''}`, ...(fresh ? { orders: [card(fresh, lang)] } : {}) };
    console.warn(`[support] chat order change failed: ${String(err?.message || err).slice(0, 160)}`);
    return { text: say(lang, 'orderActionFailed'), handoverOffered: true };
  }
};

// ---------- answering an open action ----------

const answerOpen = async ({ session, customer, lang, action, norm, raw, act }) => {
  const type = act?.type;
  const t = String(norm).toLowerCase();
  const isNo = type === 'order_cancel_action' || (!type && (NEG.test(t) || /\b(?:never ?mind|leave it|keep (?:it|my order)|forget it|stop)\b/.test(t)) && !(YES.test(t) && !NEG.test(t)));
  const isYes = type === 'order_confirm' || (!type && YES.test(t) && !NEG.test(t));

  if (['order_confirm', 'order_cancel_action'].includes(type) && Number(act.value) !== action.version) return { text: say(lang, 'staleButton') };
  if (isNo) {
    await closeAction(session);
    if (action.kind === 'cancel') return { text: say(lang, 'cancelKept', { number: action.orderNumber }), orderAction: { step: 'closed' } };
    return { text: action.orderNumber ? say(lang, 'modifyKept', { number: action.orderNumber }) : say(lang, 'cancelNegated'), orderAction: { step: 'closed' } };
  }

  if (action.kind === 'pick') {
    let index = type === 'order_pick' ? Number.parseInt(act.value, 10) : null;
    if (index === null) {
      const n = numberIn(raw);
      if (n) index = action.numbers.indexOf(n);
      const ord = t.match(/\b(first|second|third|fourth|fifth|sixth)\b/);
      if (index === null && ord) index = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5 }[ord[1]];
    }
    const number = Number.isInteger(index) ? action.numbers[index] : null;
    if (!number) return null;
    const order = await findMine(customer, number);
    if (!order) { await closeAction(session); return { text: say(lang, 'orderNotFound', { number }) }; }
    if (action.purpose === 'cancel') return startCancel({ session, customer, lang, order });
    return continueModify({ session, lang, order, modType: action.modType || null, norm: '', raw: '' });
  }

  const order = await Order.findOne({ _id: action.orderId, customer: customer._id }).lean(); // ownership again
  if (!order) { await closeAction(session); return { text: say(lang, 'orderNotFound', { number: action.orderNumber }) }; }

  if (action.kind === 'cancel') {
    if (!isYes) {
      if (/\bcancel\b/.test(t)) return { text: say(lang, 'cancelClarify', { number: action.orderNumber }), orderAction: { step: 'cancel_confirm', version: action.version, order: card(order, lang) } };
      return null;
    }
    return doCancel({ session, customer, lang, action });
  }

  // modify
  switch (action.awaiting) {
    case 'confirm':
      if (!isYes) return null;
      return doModify({ session, customer, lang, action });
    case 'type': {
      const choice = type === 'order_change' ? act.value : detectOrderIntent(`order ${norm}`, raw)?.modType || (ADDRESS_WORDS.test(t) ? 'address' : PHONE_WORDS.test(t) ? 'phone' : null);
      if (!choice) return null;
      return continueModify({ session, lang, order, modType: choice, norm: type ? '' : norm, raw: type ? '' : raw });
    }
    case 'phone': {
      const v = validatePhone(type === 'order_value' ? act.value : raw);
      if (v.error) return { text: v.error };
      return planOrExplain({ session, lang, order, change: { type: 'phone', phone: v.value } });
    }
    case 'street': {
      const v = validateStreet(raw);
      if (v.error) return { text: v.error };
      const a = await saveAction(session, { ...action, awaiting: 'city', street: v.value });
      return { text: say(lang, 'askCity', { city: order.deliveryAddress?.city }), orderAction: { step: 'field', field: 'city', version: a.version, orderNumber: order.orderNumber, options: order.deliveryAddress?.city ? [order.deliveryAddress.city] : [] } };
    }
    case 'city': {
      const v = validateCity(type === 'order_value' ? act.value : raw);
      if (v.error) return { text: v.error };
      return planOrExplain({ session, lang, order, change: { type: 'address', street: action.street, city: v.value } });
    }
    case 'item': {
      let idx = type === 'order_pick_item' ? Number.parseInt(act.value, 10) : null;
      if (idx === null) {
        const found = resolveItem(order, norm);
        if (found.length === 1 && order.items.length > 1) [idx] = found;
      }
      if (!Number.isInteger(idx) || !order.items[idx]) return null;
      return continueModify({ session, lang, order, modType: action.modType, norm: '', raw: '', itemIndex: idx });
    }
    case 'value': {
      const value = type === 'order_value' ? String(act.value) : null;
      const textIn = value ?? norm;
      if (action.modType === 'size') return continueModify({ session, lang, order, modType: 'size', norm: value ? value : textIn, raw, itemIndex: action.itemIndex });
      if (action.modType === 'color') return continueModify({ session, lang, order, modType: 'color', norm: textIn, raw, itemIndex: action.itemIndex });
      return continueModify({ session, lang, order, modType: 'quantity', norm: value ? value : textIn, raw, itemIndex: action.itemIndex });
    }
    default:
      return null;
  }
};

// ---------- one customer turn ----------

/**
 * Returns a reply, or null when the message is not about orders (other handlers answer it).
 * @param aiIntent  { intent: 'track_order'|'cancel_order'|'modify_order' } from Gemini — only a hint
 */
export const handleOrderTurn = async ({ session, user, norm, raw, lang, action: act, aiIntent, otherPending = false }) => {
  const customer = customerOf(user);
  const type = act?.type || '';
  let open = actionOf(session);
  if (open && new Date(open.expiresAt) <= new Date()) {
    await closeAction(session);
    if (type === 'order_confirm' || (!type && YES.test(norm) && String(norm).split(/\s+/).length <= 4 && session.focus === 'order')) return { text: say(lang, 'expired') };
    open = null;
  }

  // buttons
  if (type === 'order_view') {
    if (!customer) return { text: say(lang, 'orderLogin'), loginRequired: true };
    const [v, i] = String(act.value).split(':').map((x) => Number.parseInt(x, 10));
    const number = session.orderList?.version === v ? session.orderList.numbers?.[i] : null;
    const order = number ? await findMine(customer, number) : null;
    if (!order) return { text: say(lang, 'staleButton') };
    await setFocus(session, order.orderNumber);
    return { text: (await import('./supportOrderService.js')).describeOrderStatus(order, lang), orders: [card(order, lang)] };
  }
  if (ORDER_ACTIONS.includes(type)) {
    if (!customer) return { text: say(lang, 'orderLogin'), loginRequired: true };
    if (!open) return { text: say(lang, 'expired') };
    const claimed = await claimAction(session, open.version);
    if (!claimed) return { text: lang === 'roman_ur' ? 'Ye request pehle hi handle ho chuki hai.' : 'That request has already been handled.' };
    try {
      return (await answerOpen({ session, customer, lang, action: open, norm, raw, act })) || { text: say(lang, 'staleButton') };
    } finally {
      await release(session, open.version);
    }
  }

  const detected = detectOrderIntent(norm, raw) || (aiIntent ? { intent: { track_order: 'track', cancel_order: 'cancel', modify_order: 'modify' }[aiIntent.intent], modType: null, number: numberIn(raw) } : null);

  // an open question of this conversation gets the answer first (unless a new order request was made)
  if (open && customer && (session.focus === 'order' || !otherPending) && (!detected || detected.intent === 'cancel_negated' || (open.kind === 'cancel' && detected.intent === 'cancel' && !detected.number))) {
    const claimed = await claimAction(session, open.version);
    if (!claimed) return { text: lang === 'roman_ur' ? 'Ye request pehle hi handle ho chuki hai.' : 'That request has already been handled.' };
    try {
      const r = await answerOpen({ session, customer, lang, action: open, norm, raw });
      if (r) return r;
    } finally {
      await release(session, open.version);
    }
  }
  if (!detected?.intent) return null;

  if (detected.intent === 'track') {
    const r = await answerOrderQuestion(raw && numberIn(raw) ? raw : norm, user, { lang });
    if (r.focus) await setFocus(session, r.focus);
    let list;
    if (r.list?.length) list = await saveList(session, r.list);
    return { ...r, ...(list ? { orderList: list } : {}) };
  }
  if (!customer) return { text: say(lang, 'orderLogin'), loginRequired: true };
  if (detected.intent === 'cancel_negated') {
    if (open && open.kind === 'cancel') await closeAction(session);
    return { text: say(lang, 'cancelNegated') };
  }
  if (open) await closeAction(session); // a new request replaces an unanswered one

  const found = await resolveOrder(session, customer, detected.number);
  if (found.notFound) return { text: say(lang, 'orderNotFound', { number: found.notFound }) };
  if (found.none) {
    if (!found.latest) return { text: say(lang, 'noOrders') };
    return { text: say(lang, 'noOpenOrders'), orders: [card(found.latest, lang)] };
  }
  if (found.pick) {
    const a = await pickReply(session, found.pick, lang, detected.intent);
    if (detected.intent === 'modify') {
      await SupportSession.updateOne({ _id: session._id }, { $set: { 'orderAction.modType': detected.modType || null } });
      session.orderAction.modType = detected.modType || null;
    }
    return a;
  }
  if (detected.intent === 'cancel') return startCancel({ session, customer, lang, order: found.order });
  return continueModify({ session, lang, order: found.order, modType: detected.modType, norm, raw });
};

// Used by the handover note: the customer's own account name for the agent (never sent to the browser)
export const accountName = async (user) => (user?._id ? (await User.findById(user._id).select('name').lean())?.name || '' : '');
