import SupportSession from '../models/SupportSession.js';
import Cart from '../models/Cart.js';
import ApiError from '../utils/ApiError.js';
import { createRateLimiter } from '../utils/rateLimit.js';
import { MAX_QTY_PER_ITEM } from '../config/orders.js';
import { REORDER_ACTIONS } from '../config/support.js';
import { addCartItem, addCartItems, buildCartView } from './cartService.js';
import { cartCard } from './supportCartService.js';
import { parseColor, parseSize, productCard } from './supportCheckoutService.js';
import { checkLine, findAlternatives, matchPurchased, ownOrder, purchasedLines, recentPurchases, reorderPreview } from './reorderService.js';
import { findVisibleProduct } from './catalogService.js';
import { say } from './supportLanguage.js';

/*
 * Reorder in the support chat (AI Shopping Agent, Milestone 4).
 *
 *   - Only the verified login (JWT, role customer) — purchases are read with { customer: user._id }; an order
 *     number typed in the chat is looked up inside that filter, so another customer's order is simply "not found".
 *   - Historical lines are what the customer bought; today's product, variants, stock and selling price are read
 *     from the live catalogue for every preview AND again when the customer confirms (reorderService).
 *   - Nothing is added before an explicit confirmation. The pending reorder (session.reorderAction) holds the exact
 *     lines, variants, quantities and the price/availability snapshot that was shown; it expires after 10 minutes,
 *     is claimed atomically (open → running by version) so a double click, a repeated "haan" or a second tab
 *     cannot add twice, and is closed by "nahi / rehne do", by a new request and by a human handover.
 *     If anything material changed between the preview and the confirmation, nothing is added and a fresh
 *     preview is shown.
 *   - The cart is only changed through cartService (the website's cart: same lines, merge and stock rules).
 *     No order is created here: the customer checks out on the website as usual.
 *   - Gemini may only say "this is a reorder request"; it never names products, prices or orders.
 */

const ACTION_TTL_MS = 10 * 60 * 1000;
const NEG = /\b(?:no|not|don'?t|do not|never|nope|cancel)\b/i;
const YES = /\b(?:yes|yeah|yep|ok(?:ay)?|sure|confirm(?:ed)?|go ahead|do it|proceed|add(?: it| them| karo)?|theek)\b/i;
const ITEM_WORDS = /\b(?:suits?|dress(?:es)?|outfits?|kurtas?|kurtis?|dupattas?|shirts?|tops?|trousers?|pants?|shalwar|lehenga|sarees?|abayas?|bags?|clutch(?:es)?|earrings?|jewell?ery|shawls?|products?|items?|pieces?|it|that|those|them)\b/i;
const CHEAPER = /\b(?:cheaper|less expensive|lower price|budget)\b/i;
const ALT_WORDS = /\b(?:another|similar|alternatives?|other options?|any options?|options?|something else|cheaper)\b/i;
const ORDINAL = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4 };
const DESCRIBES = /\b(?:suits?|dress(?:es)?|outfits?|kurtas?|kurtis?|dupattas?|shirts?|tops?|trousers?|lehenga|sarees?|abayas?|bags?|clutch(?:es)?|shawls?|products?|orders?)\b/i;

export const reorderLimiter = createRateLimiter(() => ({ limit: 20, windowMs: 60 * 60 * 1000 }), () => 'Too many reorders');

const customerOf = (user) => (user?._id && user.role === 'customer' ? user : null);
const numberIn = (text) => String(text).match(/\bSTL-\d{6}-[A-Z0-9]{5}\b/i)?.[0]?.toUpperCase() || null;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const ru = (lang) => lang === 'roman_ur';

/**
 * What a message asks for (normalised English keywords). null = not a reorder message.
 *   history          "show products I bought", "maine pehle kya kya order kiya"
 *   order            "repeat my last order", "STL-… wala order dobara"
 *   item (strong)    "wohi suit dobara", "the same dress again", "last order ka pehla product add kar do"
 *   item (weak)      "wohi black wala suit chahiye", "add the same black suit" — only if a purchase matches
 */
export const detectReorderIntent = (norm, raw = norm) => {
  const t = ` ${String(norm).toLowerCase()} `;
  const number = numberIn(raw);
  if (/\b(?:refunds?|returns?|damaged|defective|wrong|missing|complain\w*|dispute)\b/.test(t)) return null; // the team
  if (/\b(?:cancel|track\w*|where|status|dispatched|deliver\w*|arrived|change|modify)\b/.test(t) && !/\b(?:again|repeat|reorder)\b/.test(t)) return null; // Milestone 3
  // "Are you sure? Check again": about the last answer, not about buying something again
  if (/\b(?:check|look|search)\b.{0,12}\bagain\b|\bagain\b.{0,12}\b(?:check|look|search)\b|\byou sure\b/.test(t) && !number && !/\b(?:orders?|ordered|bought|purchased|buy|reorder|repeat)\b/.test(t)) return null;
  const again = /\b(?:again|repeat|reorder|re-order|last time|bought|purchased|ordered)\b/.test(t);
  const pastOrder = /\b(?:last|previous|past|earlier|pichl\w*)\s+(?:\w+\s+)?(?:orders?|purchases?)\b/.test(t) || Boolean(number);

  if (/\b(?:what|which)\b.{0,20}\b(?:bought|ordered|purchased)\b/.test(t)
    || /\b(?:previous|past|earlier|last)\s+purchases\b/.test(t)
    || (/\bproducts?\b/.test(t) && /\b(?:bought|purchased|last time|previous order|last order|previous orders|last orders)\b/.test(t) && /\b(?:show|see|list|tell|which|what)\b/.test(t))
    || /\bpurchase history\b/.test(t)) {
    return { intent: 'history' };
  }
  const ordinal = t.match(/\b(first|second|third|fourth|fifth)\s+(?:product|item|piece|one)\b/)?.[1];
  const wantsIt = /\b(?:want|add|buy|get|need|again|repeat|reorder|same)\b/.test(t);
  if (/\b(?:repeat|reorder|re-order)\b/.test(t) && /\b(?:orders?|purchases?)\b/.test(t) && !ordinal && !/\b(?:suits?|dress(?:es)?|kurtas?|dupattas?|items?|products?)\b/.test(t)) {
    return { intent: 'order', number };
  }
  if ((number || pastOrder) && /\bagain\b/.test(t) && /\border\b/.test(t) && !ordinal && !ITEM_WORDS.test(t)) return { intent: 'order', number };
  if (ordinal && pastOrder && wantsIt) return { intent: 'item', strength: 'strong', ordinal: ORDINAL[ordinal], scope: 'last', number };
  if ((again || pastOrder) && wantsIt && (ITEM_WORDS.test(t) || /\bsize\b/.test(t))) return { intent: 'item', strength: 'strong', scope: pastOrder ? 'last' : 'all', number };
  if (again && wantsIt) return { intent: 'item', strength: 'strong', scope: 'all', number };
  if (/\bsame\b/.test(t) && /\b(?:want|add|buy|get|need)\b/.test(t) && ITEM_WORDS.test(t)) return { intent: 'item', strength: 'weak', scope: 'all' };
  return null;
};

// ---------- pending action ----------

const actionOf = (session) => {
  const a = session.reorderAction?.toObject ? session.reorderAction.toObject() : session.reorderAction;
  return a && a.status === 'open' ? a : null;
};
export const hasOpenReorderAction = (session) => {
  const a = actionOf(session);
  return Boolean(a && new Date(a.expiresAt) > new Date());
};
const saveAction = async (session, action) => {
  const version = (session.reorderAction?.version || 0) + 1;
  const next = action ? { ...action, status: 'open', version, expiresAt: new Date(Date.now() + ACTION_TTL_MS) } : { status: 'closed', version: session.reorderAction?.version || 0 };
  await SupportSession.updateOne({ _id: session._id }, { $set: { reorderAction: next, ...(action ? { focus: 'reorder' } : {}) } });
  session.reorderAction = next;
  return next;
};
const closeAction = (session) => saveAction(session, null);
const claimAction = (session, version) =>
  SupportSession.findOneAndUpdate(
    { _id: session._id, 'reorderAction.status': 'open', 'reorderAction.version': Number(version), 'reorderAction.expiresAt': { $gt: new Date() } },
    { $set: { 'reorderAction.status': 'running' } },
    { returnDocument: 'after' },
  ).lean();
const release = (session, version) =>
  SupportSession.updateOne({ _id: session._id, 'reorderAction.version': version, 'reorderAction.status': 'running' }, { $set: { 'reorderAction.status': 'open' } });

/** Human handover: an unanswered reorder is never applied later. Returns a line for the agent's note. */
export const endReorderActionForHandover = async (session) => {
  const s = await SupportSession.findOneAndUpdate(
    { _id: session._id, 'reorderAction.status': 'open' },
    { $set: { 'reorderAction.status': 'closed', 'reorderAction.endedReason': 'handover' } },
    { returnDocument: 'before' },
  ).lean();
  return s?.reorderAction ? reorderNote(s.reorderAction) : '';
};
export const reorderNote = (a) => {
  if (!a) return '';
  if (a.kind === 'bulk') return `Unfinished reorder in the chat (NOT added): order ${a.orderNumber}, ${a.snapshot?.filter((l) => l.status === 'available').length || 0} available piece(s).`;
  if (a.kind === 'item') return `Unfinished reorder in the chat (NOT added): ${a.line?.name}${a.want?.size ? `, size ${a.want.size}` : ''}${a.want?.color ? `, ${a.want.color}` : ''}${a.want?.quantity ? `, qty ${a.want.quantity}` : ''} (from order ${a.orderNumber}).`;
  return '';
};

// "this one" for alternatives: the last historical piece the customer looked at
const setFocus = (session, focus) => SupportSession.updateOne({ _id: session._id }, { $set: { reorderFocus: focus, focus: 'reorder' } }).then(() => { session.reorderFocus = focus; session.focus = 'reorder'; });

// ---------- cards ----------

const WHY = {
  en: { unavailable: 'is no longer available', out_of_stock: 'is out of stock', variant: 'is no longer offered in that option' },
  roman_ur: { unavailable: 'ab available nahi', out_of_stock: 'out of stock hai', variant: 'us option mein ab available nahi' },
};
const whyText = (lang, l) => (l.status === 'variant'
  ? (ru(lang) ? `${l.missing === 'size' ? `size ${l.size}` : l.color} mein ab available nahi` : `is no longer offered in ${l.missing === 'size' ? `size ${l.size}` : l.color}`)
  : WHY[ru(lang) ? 'roman_ur' : 'en'][l.status] || '');
const lineView = (l) => ({
  index: l.index,
  name: l.name,
  image: l.image,
  size: l.size || undefined,
  color: l.color || undefined,
  quantity: l.quantity,
  originalPrice: l.originalPrice,
  ...(l.currentPrice !== undefined ? { currentPrice: l.currentPrice } : {}),
  status: l.status,
  ...(l.status === 'short' ? { canAdd: l.canAdd } : {}),
  ...(l.status === 'variant' ? { missing: l.missing } : {}),
});
const details = (lang, l, qty = l.quantity) => [l.size && `size ${l.size}`, l.color, `${qty} ${ru(lang) ? 'piece' : qty === 1 ? 'piece' : 'pieces'}`].filter(Boolean).join(', ');

// ---------- flows ----------

const showHistory = async ({ session, customer, lang, intro }) => {
  const orders = await recentPurchases(customer._id);
  if (!orders.length) return { text: say(lang, 'noPurchases') };
  const out = [];
  for (const o of orders) {
    const lines = [];
    for (const [index, item] of o.items.entries()) lines.push({ index, ...(await checkLine(item, { customerId: customer._id })) });
    out.push({ orderNumber: o.orderNumber, placedAt: o.createdAt, status: o.orderStatus, lines: lines.map(lineView) });
  }
  const version = (session.reorderList?.version || 0) + 1;
  await SupportSession.updateOne({ _id: session._id }, { $set: { reorderList: { version, numbers: orders.map((o) => o.orderNumber) } } });
  session.reorderList = { version, numbers: orders.map((o) => o.orderNumber) };
  return { text: intro || say(lang, 'historyIntro', { n: orders.length }), reorder: { step: 'history', list: version, orders: out } };
};

const previewOrder = async ({ session, customer, lang, order, quantities = {}, intro = '' }) => {
  const p = await reorderPreview(order, { customerId: customer._id, quantities });
  const bad = p.lines.filter((l) => l.status !== 'available');
  const first = p.lines[0];
  await setFocus(session, { orderNumber: order.orderNumber, index: 0, productId: first?.productId || String(order.items[0]?.product || ''), price: first?.currentPrice || first?.originalPrice, color: first?.color, size: first?.size, shown: [] });
  if (!p.addableCount) {
    await closeAction(session);
    return { text: `${intro}${say(lang, 'reorderNoneAvailable', { number: order.orderNumber })}`, reorder: { step: 'bulk', orderNumber: p.orderNumber, placedAt: p.placedAt, lines: p.lines.map(lineView), estimate: 0, addableCount: 0 }, handoverOffered: bad.some((l) => l.status === 'unavailable') };
  }
  const snapshot = p.lines.map((l) => ({ index: l.index, productId: l.productId, size: l.size, color: l.color, quantity: l.quantity, price: l.currentPrice, status: l.status, name: l.name }));
  const a = await saveAction(session, { kind: 'bulk', orderId: String(order._id), orderNumber: order.orderNumber, quantities, snapshot, lang });
  const priceNotes = p.lines.filter((l) => l.status === 'available' && l.priceChanged);
  return {
    text: `${intro}${say(lang, 'reorderOrderAsk', { number: order.orderNumber, date: fmtDate(order.createdAt), ok: p.addableCount, total: p.estimate, bad: bad.length })}${priceNotes.length ? (ru(lang) ? ` ${priceNotes.length} piece ki price badal gayi hai — current price par add hongi.` : ` ${priceNotes.length} price${priceNotes.length === 1 ? ' has' : 's have'} changed since then — the current price is used.`) : ''}`,
    reorder: { step: 'bulk', version: a.version, orderNumber: p.orderNumber, placedAt: p.placedAt, lines: p.lines.map(lineView), estimate: p.estimate, addableCount: p.addableCount, hasShort: p.lines.some((l) => l.status === 'short') },
  };
};

const alternativesReply = async ({ session, lang, focus, cheaper = false, intro = '' }) => {
  const shown = focus?.shown || [];
  const alts = await findAlternatives({ productId: focus?.productId, price: focus?.price || 0, color: focus?.color, size: focus?.size, excludeIds: cheaper ? [] : shown, cheaper }); // "cheaper" is a new filter
  if (!alts.length) return { text: `${intro}${say(lang, 'noAlternatives')}`, handoverOffered: true };
  await setFocus(session, { ...focus, shown: [...shown, ...alts.map((p) => String(p._id))].slice(-30) });
  return { text: `${intro}${say(lang, 'alternativesIntro')}`, products: alts.map(productCard), productIds: alts.map((p) => String(p._id)) };
};

/** Preview for one historical line (want = the customer's size/colour/quantity, else what they bought). */
const previewItem = async ({ session, customer, lang, entry, want = {}, intro = '' }) => {
  const l = await checkLine(entry.item, { customerId: customer._id, want });
  const focus = { orderNumber: entry.orderNumber, index: entry.index, productId: l.productId || String(entry.item.product || ''), price: l.currentPrice || l.originalPrice, color: l.color, size: l.size, shown: [] };
  await setFocus(session, focus);
  if (['unavailable', 'out_of_stock'].includes(l.status) || (l.status === 'variant' && !want.size && !want.color && !(l.sizes?.length || l.colors?.length))) {
    await closeAction(session);
    const why = say(lang, 'reorderUnavailable', { name: l.name, why: whyText(lang, l) });
    return alternativesReply({ session, lang, focus, intro: `${intro}${why} ` });
  }
  const card = {
    step: 'item', orderNumber: entry.orderNumber, placedAt: entry.placedAt,
    product: { name: l.name, image: l.image }, ...lineView({ ...l, index: entry.index }),
    sizes: l.sizes || [], colors: l.colors || [], historical: { size: entry.item.size || undefined, color: entry.item.color || undefined, quantity: entry.item.quantity },
  };
  const a = await saveAction(session, {
    kind: 'item', orderNumber: entry.orderNumber, index: entry.index, placedAt: entry.placedAt,
    line: { product: String(entry.item.product), name: entry.item.name, image: entry.item.image, price: entry.item.price, size: entry.item.size, color: entry.item.color, quantity: entry.item.quantity },
    want: { size: l.size, color: l.color, quantity: l.quantity },
    snapshot: { productId: l.productId, price: l.currentPrice, size: l.size, color: l.color, quantity: l.quantity, status: l.status },
    lang,
  });
  card.version = a.version;
  if (l.status === 'variant') {
    const opts = l.missing === 'size' ? l.sizes : l.colors;
    return { text: `${intro}${say(lang, 'reorderUnavailable', { name: l.name, why: whyText(lang, l) })} ${ru(lang) ? `Available: ${opts.join(', ')} — koi aur chunein ya "Similar options" dabayein.` : `Available: ${opts.join(', ')} — pick another, or tap "Similar options".`}`, reorder: card };
  }
  if (l.status === 'short') {
    return { text: `${intro}${say(lang, 'reorderShort', { name: l.name, have: l.canAdd, want: l.quantity })}`, reorder: card };
  }
  const changedFromHistory = want.size || want.color || want.quantity;
  return {
    text: `${intro}${say(lang, 'reorderItemAsk', { name: l.name, details: details(lang, { size: entry.item.size, color: entry.item.color }, entry.item.quantity), price: l.currentPrice, was: entry.item.price })}${changedFromHistory ? (ru(lang) ? ` Is dafa: ${details(lang, l)}.` : ` This time: ${details(lang, l)}.`) : ''}${l.priceChanged ? say(lang, 'reorderPriceChanged', { now: l.currentPrice, was: entry.item.price }) : ''}`,
    reorder: card,
  };
};

/** Size / colour / quantity the customer named in this message, checked against the live product's options. */
const wantedFrom = async (norm, line, { bare = false } = {}) => {
  const product = line?.product ? await findVisibleProduct(line.product) : null;
  const want = {};
  if (product) {
    const s = parseSize(norm, product.sizes, { bare });
    if (s && !s.startsWith('__invalid__')) want.size = s;
    const c = parseColor(norm, product.colors);
    if (c) want.color = c;
  }
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const q = String(norm).toLowerCase().match(/\b(\d{1,2}|one|two|three|four|five|six)\s+(?:pieces?|pcs|suits?|dress(?:es)?|items?)\b/)
    || String(norm).toLowerCase().match(/\b(?:quantity|qty)\s*(?:to|=|:)?\s*(\d{1,2})\b/)
    || (bare ? String(norm).trim().match(/^(\d{1,2})$/) : null);
  if (q) {
    const n = Number(q[1]) || words[q[1]];
    if (n >= 1 && n <= MAX_QTY_PER_ITEM) want.quantity = n;
  }
  return want;
};

const startItem = async ({ session, customer, lang, detected, norm, raw }) => {
  let entries;
  if (detected.number) {
    const order = await ownOrder(customer._id, detected.number);
    if (!order) return { text: say(lang, 'orderNotFound', { number: detected.number }) };
    entries = await purchasedLines(customer._id, { orders: [order] });
  } else if (detected.scope === 'last') {
    const [latest] = await recentPurchases(customer._id, { limit: 1 });
    entries = latest ? await purchasedLines(customer._id, { orders: [latest] }) : [];
  } else entries = await purchasedLines(customer._id);
  if (!entries.length) return detected.strength === 'weak' ? null : { text: say(lang, 'noPurchases') };

  let matches;
  if (detected.ordinal !== undefined) matches = entries[detected.ordinal] ? [entries[detected.ordinal]] : [];
  else {
    // the item words of the message, without the size code (that is a wish for this time, not a filter)
    const words = String(norm).replace(/\bsize\s+\w{1,4}\b/gi, ' ');
    matches = matchPurchased(entries, words);
    // "wohi dobara chahiye" with no description: the latest order's pieces
    if (!matches.length && !/\b(?:suits?|dress(?:es)?|kurtas?|dupattas?|outfits?|black|white|red|blue|green|pink|maroon|beige|ivory|navy)\b/i.test(words)) {
      const latest = entries.filter((e) => e.orderNumber === entries[0].orderNumber);
      matches = latest;
    }
  }
  if (!matches.length) {
    if (detected.strength === 'weak') return null;
    return showHistory({ session, customer, lang, intro: say(lang, 'purchaseNotFound') });
  }
  if (matches.length > 1) {
    const options = matches.slice(0, 6);
    const a = await saveAction(session, { kind: 'pick', options: options.map((m) => ({ orderNumber: m.orderNumber, index: m.index })), want: await wantedFrom(norm, null), lang, normText: String(norm).slice(0, 200) });
    return {
      text: say(lang, 'whichPurchase'),
      reorder: { step: 'pick', version: a.version, options: options.map((m, i) => ({ index: i, label: `${m.item.name}${[m.item.size, m.item.color].filter(Boolean).length ? ` (${[m.item.size, m.item.color].filter(Boolean).join(', ')})` : ''} × ${m.item.quantity}`, image: m.item.image || '', orderNumber: m.orderNumber, placedAt: m.placedAt })) },
    };
  }
  const want = await wantedFrom(norm, matches[0].item);
  return previewItem({ session, customer, lang, entry: matches[0], want });
};

const startOrder = async ({ session, customer, lang, number }) => {
  const order = number ? await ownOrder(customer._id, number) : (await recentPurchases(customer._id, { limit: 1 }))[0];
  if (!order) return { text: number ? say(lang, 'orderNotFound', { number }) : say(lang, 'noPurchases') };
  return previewOrder({ session, customer, lang, order });
};

// ---------- confirmation ----------

const limited = (customer, lang) => {
  try {
    reorderLimiter.hit(String(customer._id));
    return null;
  } catch {
    return { text: say(lang, 'reorderLimit') };
  }
};

const cartReply = async (session, cart, lang, text) => {
  const view = await buildCartView(cart);
  return { text: text(view.summary.total), cart: await cartCard(session, view), cartChanged: true };
};

const confirmItem = async ({ session, customer, lang, action }) => {
  const entry = { orderNumber: action.orderNumber, index: action.index, placedAt: action.placedAt, item: action.line };
  const l = await checkLine(action.line, { customerId: customer._id, want: action.want });
  const s = action.snapshot;
  if (l.status !== 'available' || s.status !== 'available' || l.currentPrice !== s.price || l.productId !== s.productId || l.size !== s.size || l.color !== s.color || l.quantity !== s.quantity) {
    return previewItem({ session, customer, lang, entry, want: action.want, intro: `${say(lang, 'reorderChanged')} ` });
  }
  const stop = limited(customer, lang);
  if (stop) return stop;
  try {
    const { cart } = await addCartItem(customer._id, { productId: l.productId, size: l.size, color: l.color, quantity: l.quantity });
    await closeAction(session);
    return cartReply(session, cart, lang, (total) => say(lang, 'reorderAdded', { n: l.quantity, total }));
  } catch (err) {
    if (err instanceof ApiError && err.statusCode < 500) return previewItem({ session, customer, lang, entry, want: action.want, intro: `${say(lang, 'reorderChanged')} ` });
    await closeAction(session);
    console.warn(`[support] reorder add failed: ${String(err?.message || err).slice(0, 160)}`);
    return { text: say(lang, 'failed') };
  }
};

const confirmBulk = async ({ session, customer, lang, action }) => {
  const order = await ownOrder(customer._id, action.orderNumber); // ownership again
  if (!order) { await closeAction(session); return { text: say(lang, 'orderNotFound', { number: action.orderNumber }) }; }
  const p = await reorderPreview(order, { customerId: customer._id, quantities: action.quantities || {} });
  const same = p.lines.length === action.snapshot.length && p.lines.every((l, i) => {
    const s = action.snapshot[i];
    return l.status === s.status && (l.status !== 'available' || (l.currentPrice === s.price && l.productId === s.productId && l.size === s.size && l.color === s.color && l.quantity === s.quantity));
  });
  if (!same) return previewOrder({ session, customer, lang, order, quantities: action.quantities || {}, intro: `${say(lang, 'reorderChanged')} ` });
  const stop = limited(customer, lang);
  if (stop) return stop;
  const addable = p.lines.filter((l) => l.status === 'available');
  try {
    // all-or-nothing: every line is checked again by the cart service before anything is saved
    const { cart } = await addCartItems(customer._id, addable.map((l) => ({ productId: l.productId, size: l.size, color: l.color, quantity: l.quantity })));
    await closeAction(session);
    const skipped = p.lines.filter((l) => l.status !== 'available').map((l) => `${l.name} (${l.status === 'short' ? (ru(lang) ? `sirf ${l.canAdd} available` : `only ${l.canAdd} available`) : whyText(lang, l)})`);
    const n = addable.reduce((sum, l) => sum + l.quantity, 0);
    return cartReply(session, cart, lang, (total) => `${say(lang, 'reorderAdded', { n, total })}${skipped.length ? say(lang, 'reorderSkipped', { skipped: skipped.join('; ') }) : ''}`);
  } catch (err) {
    if (err instanceof ApiError && err.statusCode < 500) return previewOrder({ session, customer, lang, order, quantities: action.quantities || {}, intro: `${say(lang, 'reorderChanged')} ` });
    await closeAction(session);
    console.warn(`[support] reorder add failed: ${String(err?.message || err).slice(0, 160)}`);
    return { text: say(lang, 'failed') };
  }
};

// ---------- answering the open action ----------

const answerOpen = async ({ session, customer, lang, action, norm, raw, act }) => {
  const type = act?.type || '';
  const t = String(norm).toLowerCase();
  if (['reorder_confirm', 'reorder_cancel', 'reorder_use_available'].includes(type) && Number(act.value) !== action.version) return { text: say(lang, 'staleButton') };
  const negative = type === 'reorder_cancel' || (!type && NEG.test(t) && !/\b(?:another|similar|other)\b/.test(t));
  if (negative) { await closeAction(session); return { text: say(lang, 'reorderKept'), reorder: { step: 'closed' } }; }

  if (action.kind === 'pick') {
    let i = type === 'reorder_pick' ? Number.parseInt(act.value, 10) : null;
    if (i === null) i = ORDINAL[t.match(/\b(first|second|third|fourth|fifth)\b/)?.[1]] ?? null;
    if (i === null && !type) {
      const opts = await Promise.all(action.options.map(async (o) => ({ o, order: await ownOrder(customer._id, o.orderNumber) })));
      const entries = opts.filter((x) => x.order?.items[x.o.index]).map((x) => ({ orderNumber: x.o.orderNumber, index: x.o.index, placedAt: x.order.createdAt, item: x.order.items[x.o.index] }));
      const m = matchPurchased(entries, t);
      if (m.length === 1) i = entries.indexOf(m[0]);
    }
    const o = Number.isInteger(i) ? action.options[i] : null;
    if (!o) return null;
    const order = await ownOrder(customer._id, o.orderNumber);
    const item = order?.items[o.index];
    if (!item) { await closeAction(session); return { text: say(lang, 'staleButton') }; }
    const want = { ...(action.want || {}), ...(await wantedFrom(action.normText || '', item)) };
    return previewItem({ session, customer, lang, entry: { orderNumber: o.orderNumber, index: o.index, placedAt: order.createdAt, item }, want });
  }

  if (type === 'reorder_alternatives' || (!type && ALT_WORDS.test(t))) {
    await closeAction(session);
    return alternativesReply({ session, lang, focus: session.reorderFocus, cheaper: CHEAPER.test(t) });
  }

  if (action.kind === 'item') {
    const entry = { orderNumber: action.orderNumber, index: action.index, placedAt: action.placedAt, item: action.line };
    // a different size / colour / quantity → a new preview (the new details must be confirmed)
    let want = null;
    if (type === 'reorder_set') {
      const [field, ...rest] = String(act.value).split(':');
      const value = rest.join(':');
      want = { ...action.want, ...(field === 'qty' ? { quantity: Number.parseInt(value, 10) } : { [field]: value }) };
    } else if (type === 'reorder_use_available') {
      const l = await checkLine(action.line, { customerId: customer._id, want: action.want });
      want = { ...action.want, quantity: Math.max(1, l.canAdd || 1) };
    } else if (!type) {
      const named = await wantedFrom(t, action.line, { bare: true });
      if (Object.keys(named).length) want = { ...action.want, ...named };
    }
    if (want) {
      if (!(want.quantity >= 1 && want.quantity <= MAX_QTY_PER_ITEM)) return { text: ru(lang) ? `Quantity 1 se ${MAX_QTY_PER_ITEM} tak ho sakti hai.` : `The quantity must be between 1 and ${MAX_QTY_PER_ITEM}.` };
      return previewItem({ session, customer, lang, entry, want });
    }
    if (type === 'reorder_confirm' || (!type && YES.test(t))) {
      if (action.snapshot.status !== 'available') return { text: ru(lang) ? 'Pehle size, colour ya quantity theek kar dein — is tarah add nahi ho sakta.' : 'Please change the size, colour or quantity first — it can\'t be added like this.' };
      return confirmItem({ session, customer, lang, action });
    }
    return null;
  }

  if (action.kind === 'bulk') {
    if (type === 'reorder_use_available') {
      const order = await ownOrder(customer._id, action.orderNumber);
      if (!order) { await closeAction(session); return { text: say(lang, 'orderNotFound', { number: action.orderNumber }) }; }
      const quantities = { ...(action.quantities || {}) };
      for (const s of action.snapshot) if (s.status === 'short') {
        const l = await checkLine(order.items[s.index], { customerId: customer._id, want: { quantity: quantities[s.index] } });
        if (l.canAdd > 0) quantities[s.index] = l.canAdd;
      }
      return previewOrder({ session, customer, lang, order, quantities });
    }
    if (type === 'reorder_confirm' || (!type && YES.test(t))) return confirmBulk({ session, customer, lang, action });
    return null;
  }
  return null;
};

// ---------- one customer turn ----------

/**
 * Returns a reply, or null when the message is not about reordering.
 * @param aiIntent  { intent: 'reorder' | 'show_purchases' } from Gemini — a hint only
 */
export const handleReorderTurn = async ({ session, user, norm, raw, lang, action: act, aiIntent }) => {
  const customer = customerOf(user);
  const type = REORDER_ACTIONS.includes(act?.type) ? act.type : '';
  let open = actionOf(session);
  if (open && new Date(open.expiresAt) <= new Date()) {
    await closeAction(session);
    if (type === 'reorder_confirm' || (!type && session.focus === 'reorder' && YES.test(norm) && String(norm).split(/\s+/).length <= 4)) return { text: say(lang, 'expired') };
    open = null;
  }

  if (type) {
    if (!customer) return { text: say(lang, 'reorderLogin'), loginRequired: true };
    if (type === 'reorder_order' || type === 'reorder_item') {
      const [v, i, j] = String(act.value).split(':').map((x) => Number.parseInt(x, 10));
      const number = session.reorderList?.version === v ? session.reorderList.numbers?.[i] : null;
      const order = number ? await ownOrder(customer._id, number) : null;
      if (!order) return { text: say(lang, 'staleButton') };
      if (open) await closeAction(session);
      if (type === 'reorder_order') return previewOrder({ session, customer, lang, order });
      const item = order.items[j];
      if (!item) return { text: say(lang, 'staleButton') };
      return previewItem({ session, customer, lang, entry: { orderNumber: order.orderNumber, index: j, placedAt: order.createdAt, item } });
    }
    if (type === 'reorder_alternatives' && !open) {
      if (Number(act.value) >= 0 && session.reorderFocus) return alternativesReply({ session, lang, focus: session.reorderFocus });
      return { text: say(lang, 'staleButton') };
    }
    if (!open) return { text: say(lang, 'expired') };
    const claimed = await claimAction(session, open.version);
    if (!claimed) return { text: ru(lang) ? 'Ye request pehle hi handle ho chuki hai.' : 'That request has already been handled.' };
    try {
      return (await answerOpen({ session, customer, lang, action: open, norm, raw, act })) || { text: say(lang, 'staleButton') };
    } finally {
      await release(session, open.version);
    }
  }

  let detected = detectReorderIntent(norm, raw);
  if (!detected && aiIntent?.intent === 'reorder') detected = { intent: 'item', strength: 'weak', scope: 'all' };
  if (!detected && aiIntent?.intent === 'show_purchases') detected = { intent: 'history' };

  // an open reorder question of this conversation gets the answer first
  // ("Size L mein dobara chahiye" while a piece is open only changes that piece)
  const describesOther = DESCRIBES.test(norm) || detected?.number || detected?.ordinal !== undefined || detected?.intent === 'order' || detected?.intent === 'history';
  if (open && customer && session.focus === 'reorder' && (!detected || detected.strength === 'weak' || (open.kind === 'item' && !describesOther))) {
    const claimed = await claimAction(session, open.version);
    if (!claimed) return { text: ru(lang) ? 'Ye request pehle hi handle ho chuki hai.' : 'That request has already been handled.' };
    try {
      const r = await answerOpen({ session, customer, lang, action: open, norm, raw });
      if (r) return r;
    } finally {
      await release(session, open.version);
    }
  }
  // "koi aur option dikhao" / "sasta wala" right after a reorder piece was discussed
  if (!detected && customer && session.focus === 'reorder' && session.reorderFocus?.productId && ALT_WORDS.test(norm) && !/\bcart\b/i.test(norm)) {
    return alternativesReply({ session, lang, focus: session.reorderFocus, cheaper: CHEAPER.test(norm) });
  }
  if (!detected) return null;
  if (!customer) return detected.strength === 'weak' ? null : { text: say(lang, 'reorderLogin'), loginRequired: true };
  if (open) await closeAction(session); // a new request replaces an unanswered one

  if (detected.intent === 'history') return showHistory({ session, customer, lang });
  if (detected.intent === 'order') return startOrder({ session, customer, lang, number: detected.number });
  return startItem({ session, customer, lang, detected, norm, raw });
};
