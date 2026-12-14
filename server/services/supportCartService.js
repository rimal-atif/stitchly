import SupportSession from '../models/SupportSession.js';
import Cart from '../models/Cart.js';
import ApiError from '../utils/ApiError.js';
import {
  addCartItem, addCartItems, buildCartView, changeCartItemVariant, clearCartItems, matchOption, removeCartItem, setCartItemQuantity,
} from './cartService.js';
import { findVisibleProduct } from './catalogService.js';
import { parseColor, parseSize, productCard, resolveProduct } from './supportCheckoutService.js';
import { buildShortlist, recommendOutfits } from './stylistService.js';
import { isStylistConfigured, requestOutfits } from './stylistAI.js';
import { parseBudget } from './assistantService.js';
import { say, words } from './supportLanguage.js';
import { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD, MAX_QTY_PER_ITEM } from '../config/orders.js';
import { BUDGET_LIMITS } from '../config/stylist.js';
import { sellingPrice } from '../utils/pricing.js';

/*
 * AI cart management in the support chat (AI Shopping Agent — Milestone 2).
 *
 * The chat works on the customer's REAL Stitchly cart: every change goes through services/cartService.js, the
 * same code the website's /api/cart uses, so a change made here is in the website bag at once and the other way
 * round (the cart is re-read from MongoDB for every answer). There is no second cart.
 *
 *   - Who: the verified login only (JWT → req.user, customers only). Nothing typed in the chat can name another
 *     customer or cart. Guests are asked to log in (the website has no server-side guest cart either).
 *   - What: products are resolved on the server (page being viewed, cards shown earlier, catalogue search) and
 *     re-read from MongoDB; prices, stock and options are never taken from the browser or from Gemini.
 *   - Pending actions (a question was asked, or a confirmation is needed) live in session.cartAction: a version,
 *     an expiry (15 minutes) and the exact thing to do. A "yes" only confirms the CURRENT open action of THIS
 *     conversation; a button must name its version; the switch to "running" is atomic, so a double click or a
 *     repeated message cannot apply it twice.
 *   - Confirmation rules: a clear single add/remove/update runs after validation and says what it did; an
 *     ambiguous reference asks which item; clearing the cart and adding a complete outfit always ask first;
 *     placing an order stays with the Milestone 1 checkout (explicit summary confirmation).
 */

const ACTION_TTL_MS = 15 * 60 * 1000;
const CART_WORD = /\b(cart|bag|basket)\b/i;
const YES_RE = /^(?!.*\b(?:no|not|cancel|don'?t)\b).*\b(?:yes|yeah|yep|ok(?:ay)?|sure|confirm(?:ed)?|go ahead|do it|please do|add (?:it|them|all|everything)|sounds good|perfect)\b/i;
const NO_RE = /\b(?:no|nope|cancel|stop|never ?mind|not now|leave it|forget it)\b/i;

const customerOf = (user) => (user?._id && user.role === 'customer' ? user : null);
const now = () => new Date();

// ---------- understanding ----------

/** Cart intent of a message (English keywords — Roman Urdu is normalised first). null = not about the cart. */
export const detectCartIntent = (norm, { hasCart = false, checkoutActive = false } = {}) => {
  const t = ` ${String(norm).toLowerCase()} `;
  // delivery charges come from config/orders.js; a question that also asks about returns/refunds goes to the team
  if (/\bdelivery (?:charges?|fee)\b|\bshipping (?:charges?|cost|fee)\b|\bhow much (?:is )?delivery\b/.test(t) && !/\b(?:return|refund|exchange|cancel)/.test(t)) return 'delivery';
  if (/\bnot now\b/.test(t) && /\border\b/.test(t)) return 'not_now';
  if (/\boutfit\b|\bcomplete look\b|\bfull look\b/.test(t) && !/\bthis outfit\b/.test(t) && (/\b(?:make|suggest|create|build|put together|recommend|show|want|need|plan)\b/.test(t) || parseBudget(t))) return 'outfit';
  if (/\b(?:clear|empty)\b.{0,20}\b(?:cart|bag)\b|\b(?:cart|bag)\b.{0,20}\b(?:clear|empty|khali)\b|\bremove (?:all|everything)\b/.test(t)) return 'clear';
  if (CART_WORD.test(t) && /\b(?:check ?out|place (?:the |my )?order|order (?:it|them|everything|all))\b/.test(t)) return 'checkout_cart';
  if (/\b(?:remove|take (?:it |this |that )?out|take off)\b/.test(t)) return 'remove';
  if (/\badd\b/.test(t) || /\b(?:put|keep)\b.{0,30}\b(?:in|into|to) (?:my )?(?:cart|bag)\b/.test(t)) return 'add';
  const cartish = CART_WORD.test(t);
  if (cartish && /\bupdate\b/.test(t) && !/\b(?:show|see|total|what|how much|quantity|qty|size|colou?r)\b/.test(t)) return 'cart_update_vague';
  if ((cartish && /\b(?:show|see|view|open|check|tell|what|how much|total|items?|have)\b/.test(t)) || /^\s*(?:my )?(?:cart|bag)\s*\??\s*$/.test(t)
    || /\b(?:my )?total\b.{0,25}\bhow much\b|\bhow much\b.{0,30}\b(?:pay|total)\b|\b(?:cart|bag|order) total\b|\btotal (?:tell|show)\b/.test(t)) return 'view';
  // edits of something already in the cart
  const cartContext = cartish || (!checkoutActive && hasCart);
  if (cartContext && /\b(?:quantity|qty|increase|decrease)\b|\bonly (?:one|\d+) keep\b|\bkeep only\b|\b(?:\d+|one|two|three|four|five) (?:pieces?|pcs)\b/.test(t)) return 'quantity';
  if (cartContext && /\b(?:size|colou?r)\b/.test(t) && /\b(?:change|make|switch|to|instead|update|in)\b|\b(?:size|colou?r) \w+\s*[.!?]?\s*$/.test(t)) return 'variant';
  if (hasCart && !checkoutActive && /\b(?:no|don'?t|do not|no longer)\b.{0,20}\bwant\b/.test(t)) return 'remove';
  if (/\b(?:want|like)\b/.test(t) && /\b(?:this|that|it|one)\b/.test(t) && !/\b(?:no|not|don'?t)\b.{0,15}\b(?:want|like)\b/.test(t)
    && !/\b(?:order|buy|purchase|show|suggest|find|cheaper|another|similar|dislike|outfit|accessor)/.test(t)) return 'interest';
  return null;
};

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** A quantity in an edit request: { set } or { delta }. */
export const parseQuantityChange = (norm, { bare = false } = {}) => {
  const t = String(norm).toLowerCase();
  const n = (w) => (/^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w]);
  let m = t.match(/\b(?:increase|more|add)\b.{0,12}\bby (\d+|one|two|three)\b/);
  if (m) return { delta: n(m[1]) };
  m = t.match(/\b(?:decrease|reduce|less)\b.{0,12}\bby (\d+|one|two|three)\b/);
  if (m) return { delta: -n(m[1]) };
  m = t.match(/\b(?:quantity|qty)\b\D{0,12}?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\b/)
    || t.match(/\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten) (?:pieces?|pcs|items?|of (?:them|these|this|it))\b/)
    || t.match(/\bonly (\d{1,3}|one|two|three) keep\b|\bkeep only (\d{1,3}|one|two|three)\b/)
    || t.match(/\b(?:make it|to|set to|change to) (\d{1,3}|one|two|three|four|five)\b/);
  if (m) return { set: n(m[1] || m[2]) };
  if (/\bincrease\b/.test(t)) return { delta: 1 };
  if (/\bdecrease\b/.test(t)) return { delta: -1 };
  if (bare) {
    m = t.match(/^\s*(?:only |just )?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:keep|want|pieces?|pcs)?\s*[.!]?\s*$/);
    if (m) return { set: n(m[1]) };
  }
  return null;
};

// ---------- state ----------

const actionOf = (session) => {
  const a = session.cartAction?.toObject ? session.cartAction.toObject() : session.cartAction;
  return a && a.status === 'open' ? a : null;
};
export const hasOpenCartAction = (session) => {
  const a = actionOf(session);
  return Boolean(a && new Date(a.expiresAt) > now());
};

const saveAction = async (session, action) => {
  const next = action
    ? { ...action, status: 'open', version: (actionOf(session)?.version || session.cartAction?.version || 0) + 1, expiresAt: new Date(Date.now() + ACTION_TTL_MS), lang: action.lang }
    : { status: 'closed', version: session.cartAction?.version || 0 };
  await SupportSession.updateOne({ _id: session._id }, { $set: { cartAction: next, ...(action ? { focus: 'cart' } : {}) } });
  session.cartAction = next;
  return next;
};
const closeAction = (session) => saveAction(session, null);

/** Atomically takes the open action with this version (two clicks / two tabs: only one wins). */
const claimAction = async (session, version) => {
  const claimed = await SupportSession.findOneAndUpdate(
    { _id: session._id, 'cartAction.status': 'open', 'cartAction.version': Number(version), 'cartAction.expiresAt': { $gt: now() } },
    { $set: { 'cartAction.status': 'running' } },
    { returnDocument: 'after' },
  );
  return claimed ? claimed.cartAction : null;
};

const setFocus = (session, itemId) => SupportSession.updateOne({ _id: session._id }, { $set: { cartFocus: itemId ? String(itemId) : null } });

/** Ends an unfinished cart action (human handover): nothing pending can be applied later. */
export const endCartActionForHandover = (session) =>
  SupportSession.updateOne({ _id: session._id, 'cartAction.status': 'open' }, { $set: { 'cartAction.status': 'closed', 'cartAction.endedReason': 'handover' } });

// ---------- cart card ----------

const loadView = async (customer) => buildCartView(await Cart.findOne({ customer: customer._id }));

const variantText = (size, color) => [size && `size ${size}`, color].filter(Boolean).join(', ');

/** What the chat shows for the cart (values from buildCartView = MongoDB). Item ids stay on the server. */
export const cartCard = async (session, view, { highlight } = {}) => {
  const version = (session.cartSnapshot?.version || 0) + 1;
  const itemIds = view.items.map((i) => String(i._id));
  await SupportSession.updateOne({ _id: session._id }, { $set: { cartSnapshot: { version, itemIds } } });
  session.cartSnapshot = { version, itemIds };
  return {
    step: 'cart',
    snapshot: version,
    items: view.items.map((i, index) => ({
      index,
      product: { _id: i.product._id, name: i.product.name, image: i.product.image },
      size: i.size || undefined,
      color: i.color || undefined,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
      maxQuantity: Math.min(i.maxQuantity, MAX_QTY_PER_ITEM),
      status: i.status,
      ...(i.status !== 'ok' ? { message: i.message } : {}),
      ...(highlight && String(i._id) === String(highlight) ? { highlight: true } : {}),
    })),
    itemCount: view.summary.itemCount,
    subtotal: view.summary.subtotal,
    deliveryFee: view.summary.deliveryFee,
    total: view.summary.total,
    freeAbove: FREE_DELIVERY_THRESHOLD || undefined,
    hasIssues: view.summary.hasIssues,
    paymentMethod: 'Cash on Delivery',
  };
};

const showCart = async (session, customer, lang, { intro = '', highlight, changed = false } = {}) => {
  const view = await loadView(customer);
  if (!view.items.length) return { text: [intro, say(lang, 'emptyCart')].filter(Boolean).join(' '), cart: { step: 'cart', items: [], itemCount: 0, total: 0 }, ...(changed ? { cartChanged: true } : {}) };
  const text = [intro || say(lang, 'cartView', { count: view.summary.itemCount, total: view.summary.total, fee: view.summary.deliveryFee }), view.summary.hasIssues ? say(lang, 'cartIssues') : ''].filter(Boolean).join(' ');
  return { text, cart: await cartCard(session, view, { highlight }), ...(changed ? { cartChanged: true } : {}) };
};

// ---------- errors from the cart service, in the customer's language ----------

const failure = async (err, { session, customer, lang, product }) => {
  const code = err?.details?.code;
  if (err instanceof ApiError) {
    if (code === 'STOCK_LIMIT') return { text: say(lang, 'stockLimit', { max: err.details.canAdd ?? err.details.max ?? 0 }) };
    if (code === 'LINE_LIMIT') return { text: say(lang, 'lineLimit', { max: MAX_QTY_PER_ITEM }) };
    if (code === 'OUT_OF_STOCK') return { text: say(lang, 'soldOut', { name: product?.name || 'This piece' }) };
    if (code === 'NOT_IN_CART') return showCart(session, customer, lang, { intro: say(lang, 'notInCart') });
    if (code === 'UNAVAILABLE' || err.statusCode === 404) return { text: say(lang, 'productGone') };
    if (err.statusCode === 400 && err.details?.size && product) return { text: say(lang, 'badSize', { size: '', sizes: product.sizes }) };
    if (err.statusCode === 400 && err.details?.color && product) return { text: say(lang, 'badColor', { colors: product.colors }) };
    if (err.statusCode === 400) return { text: err.message };
  }
  console.warn(`[support] cart change failed: ${String(err?.message || err).slice(0, 160)}`);
  return { text: say(lang, 'failed'), notice: lang === 'roman_ur' ? 'Cart update nahi hua' : 'Cart not updated' };
};

// ---------- which cart item does the customer mean? ----------

const ORDINALS = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5 };
const STOP = new Set('i the a an my this that it one in to from of cart bag item items piece pieces remove add quantity qty size colour color change make please want no not do keep only increase decrease delete take out off now ab'.split(' '));

export const resolveCartItems = (norm, view, { focusId, pageProductId } = {}) => {
  const items = view.items;
  if (!items.length) return [];
  const t = ` ${String(norm).toLowerCase()} `;
  const ord = t.match(/\b(first|second|third|fourth|fifth|sixth)\b/) || t.match(/\b(?:item|number|no\.?|#)\s*([1-6])\b/);
  if (ord) {
    const i = ORDINALS[ord[1]] ?? Number(ord[1]) - 1;
    return items[i] ? [items[i]] : [];
  }
  if (/\blast\b/.test(t)) return [items.at(-1)];
  // words that describe the item: name words, colour, size
  const tokens = t.replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (tokens.length) {
    const scored = items.map((i) => {
      const hay = new Set(`${i.product.name} ${i.color} ${i.size}`.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean));
      return { i, score: tokens.filter((w) => hay.has(w)).length };
    });
    const best = Math.max(...scored.map((s) => s.score));
    if (best > 0) return scored.filter((s) => s.score === best).map((s) => s.i);
  }
  if (/\b(?:this|it|that|its)\b/.test(t)) {
    const focus = items.find((i) => String(i._id) === String(focusId));
    if (focus) return [focus];
    const onPage = pageProductId && items.filter((i) => String(i.product._id) === String(pageProductId));
    if (onPage?.length) return onPage;
  }
  return items.length === 1 ? [items[0]] : items;
};

const labelOf = (i) => `${i.product.name}${variantText(i.size, i.color) ? ` (${variantText(i.size, i.color)})` : ''} × ${i.quantity}`;

// ---------- operations ----------

const doAdd = async ({ session, customer, lang, product, size, color, quantity = 1 }) => {
  try {
    const { cart, item } = await addCartItem(customer._id, { productId: product._id, size, color, quantity });
    await setFocus(session, item._id);
    await closeAction(session);
    const view = await buildCartView(cart);
    return {
      text: say(lang, 'added', { qty: quantity, name: product.name, variant: variantText(size, color), total: view.summary.total }),
      cart: await cartCard(session, view, { highlight: item._id }),
      cartChanged: true,
    };
  } catch (err) {
    await closeAction(session);
    return failure(err, { session, customer, lang, product });
  }
};

/** Starts or continues adding one product: asks only for what is missing, then adds. */
const continueAdd = async ({ session, customer, lang, draft }) => {
  const product = await findVisibleProduct(draft.product);
  if (!product) { await closeAction(session); return { text: say(lang, 'productGone') }; }
  if (product.stock <= 0) { await closeAction(session); return { text: say(lang, 'soldOut', { name: product.name }) }; }
  const card = productCard(product);
  if (product.sizes.length === 1 && !draft.size) draft.size = product.sizes[0];
  if (product.colors.length === 1 && !draft.color) draft.color = product.colors[0];
  if (!customer) {
    const a = await saveAction(session, { kind: 'add', awaiting: 'login', draft, lang });
    return { text: say(lang, 'cartLogin'), cart: { step: 'login', product: card, version: a.version }, loginRequired: true };
  }
  if (product.sizes.length > 1 && !draft.size) {
    const a = await saveAction(session, { kind: 'add', awaiting: 'size', draft, lang });
    return { text: say(lang, 'askSize', { name: product.name, sizes: product.sizes }), cart: { step: 'size', product: card, options: product.sizes, version: a.version } };
  }
  if (product.colors.length > 1 && !draft.color) {
    const a = await saveAction(session, { kind: 'add', awaiting: 'color', draft, lang });
    return { text: say(lang, 'askColor', { name: product.name, colors: product.colors }), cart: { step: 'color', product: card, options: product.colors, version: a.version } };
  }
  return doAdd({ session, customer, lang, product, size: draft.size, color: draft.color, quantity: draft.quantity || 1 });
};

const startAdd = async ({ session, customer, lang, norm, pageProductId, productId, quantity, size, color }) => {
  const found = await resolveProduct({ text: norm, session, pageProductId, actionProductId: productId || null });
  if (found.gone) return { text: say(lang, 'productGone') };
  if (found.choices) {
    const a = await saveAction(session, { kind: 'choose_product', options: found.choices.map((p) => String(p._id)), draft: { quantity }, lang });
    return {
      text: say(lang, 'chooseFromMatches', { n: found.choices.length }),
      products: found.choices.map(productCard),
      productIds: found.choices.map((p) => String(p._id)),
      cart: { step: 'choose', version: a.version },
    };
  }
  if (!found.product) return { text: say(lang, 'whichProduct') };
  const product = found.product;
  const draft = { product: String(product._id), name: product.name, quantity: quantity || 1 };
  const s = size || parseSize(norm, product.sizes);
  if (s?.startsWith?.('__invalid__')) {
    const a = await saveAction(session, { kind: 'add', awaiting: 'size', draft, lang });
    return { text: `${say(lang, 'badSize', { size: s.split(':')[1], sizes: product.sizes })}`, cart: { step: 'size', product: productCard(product), options: product.sizes, version: a.version } };
  }
  if (s) draft.size = s;
  const c = color ? matchOption(product.colors, color) : parseColor(norm, product.colors);
  if (c) draft.color = c;
  return continueAdd({ session, customer, lang, draft });
};

/** Applies an edit to one cart line (already identified). */
const applyEdit = async ({ session, customer, lang, item, op }) => {
  try {
    if (op.type === 'remove') {
      const { cart } = await removeCartItem(customer._id, item._id);
      await closeAction(session);
      await setFocus(session, null);
      const view = await buildCartView(cart);
      const intro = say(lang, 'removed', { name: item.product.name });
      if (!view.items.length) return { text: `${intro} ${say(lang, 'emptyCart')}`, cart: { step: 'cart', items: [], itemCount: 0, total: 0 }, cartChanged: true };
      return { text: `${intro} ${say(lang, 'cartView', { count: view.summary.itemCount, total: view.summary.total, fee: view.summary.deliveryFee })}`, cart: await cartCard(session, view), cartChanged: true };
    }
    if (op.type === 'quantity') {
      const target = op.set ?? Math.max(1, item.quantity + (op.delta || 0));
      if (target < 1) return { text: lang === 'roman_ur' ? 'Quantity kam se kam 1 honi chahiye — hatana ho to "remove" likhein.' : 'The quantity must be at least 1 — say "remove" to take it out.' };
      const { cart, unchanged } = await setCartItemQuantity(customer._id, item._id, target);
      await closeAction(session);
      await setFocus(session, item._id);
      if (unchanged) return { text: say(lang, 'qtySame', { name: item.product.name, qty: target }) };
      const view = await buildCartView(cart);
      return { text: say(lang, 'qtyUpdated', { name: item.product.name, qty: target }), cart: await cartCard(session, view, { highlight: item._id }), cartChanged: true };
    }
    if (op.type === 'variant') {
      const { cart, unchanged, item: line, merged } = await changeCartItemVariant(customer._id, item._id, { size: op.size, color: op.color });
      await closeAction(session);
      await setFocus(session, line._id);
      if (unchanged) return { text: say(lang, 'variantSame', { name: item.product.name }) };
      const view = await buildCartView(cart);
      const v = variantText(line.size, line.color);
      return { text: `${say(lang, 'variantUpdated', { name: item.product.name, variant: v })}${merged ? (lang === 'roman_ur' ? ' (Same selection wali line ke sath mila diya.)' : ' (Merged with the matching line already in your cart.)') : ''}`, cart: await cartCard(session, view, { highlight: line._id }), cartChanged: true };
    }
  } catch (err) {
    await closeAction(session);
    return failure(err, { session, customer, lang, product: op.product });
  }
  return null;
};

/** An edit request (remove / quantity / size / colour) — identifies the line or asks which one. */
const startEdit = async ({ session, customer, lang, norm, pageProductId, type }) => {
  const view = await loadView(customer);
  if (!view.items.length) return { text: say(lang, 'emptyCart'), cart: { step: 'cart', items: [], itemCount: 0, total: 0 } };
  const candidates = resolveCartItems(norm, view, { focusId: session.cartFocus, pageProductId });
  const op = { type };
  if (type === 'quantity') {
    const q = parseQuantityChange(norm);
    if (q) Object.assign(op, q);
  }
  if (type === 'variant' && candidates.length === 1) {
    const product = await findVisibleProduct(candidates[0].product._id);
    if (!product) return { text: say(lang, 'productGone') };
    const s = parseSize(norm, product.sizes, { bare: false });
    if (s?.startsWith?.('__invalid__')) return { text: say(lang, 'badSize', { size: s.split(':')[1], sizes: product.sizes }) };
    const sizeWord = !s && /\bsize\b/.test(norm) && product.sizes.length ? parseSize(norm.replace(/.*\bsize\b/i, 'size'), product.sizes, { bare: true }) : null;
    const finalSize = s || (sizeWord && !sizeWord.startsWith('__invalid__') ? sizeWord : null);
    const c = parseColor(norm, product.colors);
    if (/\bcolou?r\b/.test(norm) && !c && product.colors.length > 1 && !finalSize) {
      const mentioned = norm.match(/\bcolou?r\b\s*(?:to\s+)?([a-z]+)/i)?.[1];
      if (mentioned && !['change', 'update', 'to'].includes(mentioned)) return { text: say(lang, 'badColor', { colors: product.colors }) };
    }
    if (finalSize) op.size = finalSize;
    if (c) op.color = c;
    if (!op.size && !op.color) {
      const wantsColor = /\bcolou?r\b/.test(norm) && product.colors.length > 1;
      const options = wantsColor ? product.colors : product.sizes;
      if (!options.length) return { text: lang === 'roman_ur' ? 'Is piece mein ye option change nahi ho sakta.' : 'This piece has no other options to change to.' };
      const a = await saveAction(session, { kind: 'item', awaiting: wantsColor ? 'color' : 'size', itemId: String(candidates[0]._id), op: { type: 'variant' }, lang });
      return {
        text: wantsColor ? say(lang, 'askColor', { name: product.name, colors: options }) : say(lang, 'askNewSize', { name: product.name, sizes: options }),
        cart: { step: wantsColor ? 'color' : 'size', product: productCard(product), options, version: a.version },
      };
    }
  }
  if (candidates.length > 1) {
    const a = await saveAction(session, { kind: 'pick_item', itemIds: candidates.map((i) => String(i._id)), op, lang });
    return {
      text: say(lang, 'whichItem', { action: words(lang, 'whichItemAction')[type] }),
      cart: { step: 'pick', version: a.version, options: candidates.map((i, n) => ({ index: n, label: labelOf(i), image: i.product.image })) },
    };
  }
  if (!candidates.length) return showCart(session, customer, lang, { intro: say(lang, 'notInCart') });
  const item = candidates[0];
  if (type === 'quantity' && op.set === undefined && op.delta === undefined) {
    const a = await saveAction(session, { kind: 'item', awaiting: 'quantity', itemId: String(item._id), op: { type: 'quantity' }, lang });
    const max = Math.max(1, Math.min(item.maxQuantity, MAX_QTY_PER_ITEM));
    return { text: say(lang, 'askQty', { name: item.product.name }), cart: { step: 'quantity', product: { _id: item.product._id, name: item.product.name, images: item.product.image ? [item.product.image] : [], price: item.unitPrice }, options: Array.from({ length: Math.min(max, 5) }, (_, k) => k + 1), max, version: a.version } };
  }
  return applyEdit({ session, customer, lang, item, op });
};

// ---------- outfits (reuses the AI Stylist: same shortlist, same validation; never adds by itself) ----------

const OCCASION_MAP = [
  [/\bwedding|bridal|barat|walima|mehndi|nikah/, 'Wedding'], [/\bparty|dinner\b/, 'Party'], [/\boffice|work\b/, 'Office'],
  [/\buniversity|college|campus/, 'University'], [/\beid|festive|festival/, 'Festive Occasion'], [/\bformal\b/, 'Formal Event'], [/\bcasual|everyday|daily\b/, 'Casual'],
];
const isAccessory = (p) => /accessor/i.test(`${p.category?.parentCategory?.name || ''} ${p.category?.name || ''}`) || (p.productType && p.productType !== 'Clothing');

const stylistInput = (norm, budget) => {
  const t = norm.toLowerCase();
  const occasion = OCCASION_MAP.find(([re]) => re.test(t))?.[1] || 'Other';
  const weather = /\bhot|summer|garmi\b/.test(t) ? 'Hot' : /\bcold|winter|sardi\b/.test(t) ? 'Cold' : /\brain/.test(t) ? 'Rainy' : 'Moderate';
  const style = /\bwestern\b/.test(t) ? 'Western' : /\bmodern\b/.test(t) ? 'Modern' : /\bcasual\b/.test(t) ? 'Casual' : occasion === 'Wedding' ? 'Traditional' : occasion === 'Office' ? 'Formal' : 'Eastern';
  return { occasion, weather, style, budgetMin: 0, budgetMax: budget, color: '', clothingType: '', look: '', instructions: '', avoidIds: [] };
};

/** Catalogue-only outfit (AI unavailable): best-ranked clothing piece + an accessory that still fits the budget. */
const fallbackOutfit = async (input) => {
  const shortlist = await buildShortlist(input);
  const main = shortlist.find((p) => !isAccessory(p));
  if (!main) return [];
  const rest = input.budgetMax - sellingPrice(main);
  const accessory = shortlist.find((p) => isAccessory(p) && sellingPrice(p) <= rest);
  return [main, accessory].filter(Boolean);
};

const outfitCard = (items, { budget, occasion, version, step = 'outfit', notice }) => {
  const total = items.reduce((s, i) => s + i.price, 0);
  return {
    step, version, budget, occasion, total, remaining: budget - total,
    items: items.map((i) => ({ product: i.card, price: i.price, ...(i.size ? { size: i.size } : {}), ...(i.color ? { color: i.color } : {}) })),
    ...(notice ? { notice } : {}),
  };
};

const startOutfit = async ({ session, lang, norm, budgetFromAction, outfitProvider, beforeProvider }) => {
  const budget = budgetFromAction || parseBudget(norm)?.max;
  if (!budget) {
    await saveAction(session, { kind: 'outfit_budget', norm, lang });
    return { text: say(lang, 'outfitAskBudget') };
  }
  if (budget < BUDGET_LIMITS.min) return { text: say(lang, 'outfitNone', { budget }) };
  const input = stylistInput(norm, Math.min(budget, BUDGET_LIMITS.max));
  let picked = [];
  let notice;
  const provider = outfitProvider || (isStylistConfigured() ? requestOutfits : null);
  if (provider) {
    try {
      const result = await recommendOutfits(input, { provider, beforeProvider });
      const best = result.outfits?.[0];
      if (best) picked = best.items.map((x) => x.product._id);
    } catch (err) {
      if (err?.statusCode === 429) throw err;
      console.warn(`[support] stylist unavailable for a chat outfit (${String(err?.message || '').slice(0, 100)}); using the catalogue`);
      notice = say(lang, 'aiNotice');
    }
  } else notice = say(lang, 'aiNotice');
  if (!picked.length) picked = (await fallbackOutfit(input)).map((p) => p._id);

  // Re-read every piece: live price, live stock, still visible; the total must fit the budget
  const items = [];
  for (const id of picked) {
    const p = await findVisibleProduct(id);
    if (p && p.stock > 0) items.push({ product: String(p._id), name: p.name, price: sellingPrice(p), sizes: p.sizes, colors: p.colors, card: productCard(p) });
  }
  const total = items.reduce((s, i) => s + i.price, 0);
  if (!items.length || total > budget) {
    await closeAction(session);
    return { text: say(lang, 'outfitNone', { budget }) };
  }
  const a = await saveAction(session, { kind: 'outfit', items, budget, occasion: input.occasion === 'Other' ? '' : input.occasion, lang });
  return {
    text: say(lang, 'outfit', { occasion: a.occasion, total, budget, n: items.length }),
    cart: outfitCard(items, { budget, occasion: a.occasion, version: a.version, notice }),
    ...(notice ? { notice } : {}),
  };
};

/** Next outfit piece that still needs a size or colour, or the final summary. */
const continueOutfit = async ({ session, customer, lang, action }) => {
  if (!customer) {
    const a = await saveAction(session, { ...action, kind: 'outfit', awaiting: 'login' });
    return { text: say(lang, 'cartLogin'), cart: { step: 'login', version: a.version }, loginRequired: true };
  }
  const items = action.items;
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (it.sizes.length === 1 && !it.size) it.size = it.sizes[0];
    if (it.colors.length === 1 && !it.color) it.color = it.colors[0];
    if (it.sizes.length > 1 && !it.size) {
      const a = await saveAction(session, { ...action, kind: 'outfit_select', index: i, awaiting: 'size', items });
      return { text: say(lang, 'outfitSize', { name: it.name, sizes: it.sizes, i: i + 1, n: items.length }), cart: { step: 'size', product: it.card, options: it.sizes, version: a.version } };
    }
    if (it.colors.length > 1 && !it.color) {
      const a = await saveAction(session, { ...action, kind: 'outfit_select', index: i, awaiting: 'color', items });
      return { text: say(lang, 'outfitColor', { name: it.name, colors: it.colors, i: i + 1, n: items.length }), cart: { step: 'color', product: it.card, options: it.colors, version: a.version } };
    }
  }
  const a = await saveAction(session, { ...action, kind: 'outfit_final', items, awaiting: 'confirm' });
  const total = items.reduce((s, i) => s + i.price, 0);
  return { text: say(lang, 'outfitFinal', { total, n: items.length }), cart: outfitCard(items, { budget: action.budget, occasion: action.occasion, version: a.version, step: 'outfit_final' }) };
};

/** Adds the whole outfit (all-or-nothing), after checking that nothing changed since the customer saw it. */
const addOutfit = async ({ session, customer, lang, action }) => {
  const changed = [];
  const fresh = [];
  for (const it of action.items) {
    const p = await findVisibleProduct(it.product);
    if (!p || p.stock <= 0) { changed.push(lang === 'roman_ur' ? `${it.name} ab available nahi` : `${it.name} is no longer available`); continue; }
    if (sellingPrice(p) !== it.price) changed.push(lang === 'roman_ur' ? `${it.name} ki price ab Rs ${sellingPrice(p).toLocaleString('en-PK')}` : `${it.name} is now Rs ${sellingPrice(p).toLocaleString('en-PK')}`);
    fresh.push({ ...it, price: sellingPrice(p), card: productCard(p) });
  }
  if (changed.length) {
    const total = fresh.reduce((s, i) => s + i.price, 0);
    if (!fresh.length || total > action.budget) {
      await closeAction(session);
      return { text: `${say(lang, 'outfitChanged', { what: changed.join('; ') })} ${say(lang, 'outfitNone', { budget: action.budget })}` };
    }
    const a = await saveAction(session, { ...action, kind: 'outfit_final', items: fresh, awaiting: 'confirm' });
    return { text: `${say(lang, 'outfitChanged', { what: changed.join('; ') })} ${say(lang, 'outfitFinal', { total, n: fresh.length })}`, cart: outfitCard(fresh, { budget: action.budget, occasion: action.occasion, version: a.version, step: 'outfit_final' }) };
  }
  try {
    const { cart, items } = await addCartItems(customer._id, action.items.map((i) => ({ productId: i.product, size: i.size || '', color: i.color || '', quantity: 1 })));
    await closeAction(session);
    await setFocus(session, items.at(-1)?._id);
    const view = await buildCartView(cart);
    return { text: say(lang, 'addedMany', { n: action.items.length, total: view.summary.total }), cart: await cartCard(session, view), cartChanged: true };
  } catch (err) {
    await closeAction(session);
    return failure(err, { session, customer, lang });
  }
};

// ---------- answering an open action ----------

/**
 * The customer's answer to the open action. The action is claimed atomically first (open → running, by version),
 * so two tabs, a double click or a repeated message cannot apply it twice; an answer that changes nothing
 * releases it again.
 */
const answerAction = async (args) => {
  const { session, lang, action, act } = args;
  const type = act?.type;
  // A confirmation button must name the action it was shown with
  if (type === 'cart_confirm' && Number(act.value) !== action.version) return { text: say(lang, 'staleButton') };
  const claimed = await claimAction(session, action.version);
  if (!claimed) return { text: lang === 'roman_ur' ? 'Ye request pehle hi handle ho chuki hai.' : 'That request has already been handled.' };
  try {
    return await answerClaimed(args);
  } finally {
    // nothing saved a new step or closed it (e.g. "that size isn't available"): the same question stays open
    await SupportSession.updateOne({ _id: session._id, 'cartAction.version': action.version, 'cartAction.status': 'running' }, { $set: { 'cartAction.status': 'open' } });
  }
};

const answerClaimed = async ({ session, customer, lang, action, norm, act, pageProductId, outfitProvider, beforeProvider }) => {
  const type = act?.type;
  const isYes = type === 'cart_confirm' || (!type && YES_RE.test(norm));
  const isNo = type === 'cart_cancel' || (!type && NO_RE.test(norm) && !YES_RE.test(norm));
  if (isNo) { await closeAction(session); return { text: say(lang, 'cancelled'), cart: { step: 'cancelled' } }; }

  switch (action.kind) {
    case 'add': {
      const draft = { ...action.draft };
      if (action.awaiting === 'login') {
        if (type === 'cart_continue' || /\b(?:continue|yes|ok|done|logged in)\b/i.test(norm)) return continueAdd({ session, customer, lang, draft });
        return null;
      }
      const product = await findVisibleProduct(draft.product);
      if (!product) { await closeAction(session); return { text: say(lang, 'productGone') }; }
      if (action.awaiting === 'size') {
        const s = type === 'cart_size' ? (matchOption(product.sizes, act.value) || `__invalid__:${String(act.value).toUpperCase()}`) : parseSize(norm, product.sizes, { bare: true });
        if (!s) return null;
        if (s.startsWith('__invalid__')) return { text: say(lang, 'badSize', { size: s.split(':')[1], sizes: product.sizes }), cart: { step: 'size', product: productCard(product), options: product.sizes, version: action.version } };
        draft.size = s;
      } else if (action.awaiting === 'color') {
        const c = type === 'cart_color' ? matchOption(product.colors, act.value) : parseColor(norm, product.colors);
        if (!c) return type === 'cart_color' ? { text: say(lang, 'badColor', { colors: product.colors }) } : null;
        draft.color = c;
      }
      const q = type === 'cart_qty' ? { set: Number.parseInt(act.value, 10) } : parseQuantityChange(norm);
      if (q?.set) draft.quantity = q.set;
      return continueAdd({ session, customer, lang, draft });
    }
    case 'choose_product': {
      if (type === 'cart_add_product' && !action.options.includes(String(act.value))) return null;
      const ord = norm.match(/\b(first|second|third|fourth)\b/)?.[1];
      const id = type === 'cart_add_product' ? act.value : ord ? action.options[ORDINALS[ord]] : null;
      if (!id) return null;
      return startAdd({ session, customer, lang, norm, pageProductId, productId: id, quantity: action.draft?.quantity });
    }
    case 'pick_item': {
      let index = type === 'cart_pick' ? Number.parseInt(act.value, 10) : null;
      if (index === null) {
        const ord = norm.match(/\b(first|second|third|fourth|fifth|sixth)\b/)?.[1];
        if (ord) index = ORDINALS[ord];
      }
      const view = await loadView(customer);
      let item = Number.isInteger(index) ? view.items.find((i) => String(i._id) === action.itemIds[index]) : null;
      if (!item && !type) {
        const options = view.items.filter((i) => action.itemIds.includes(String(i._id)));
        const narrowed = resolveCartItems(norm, { items: options }, {});
        if (narrowed.length === 1 && narrowed.length < options.length) [item] = narrowed;
      }
      if (!item) {
        if (Number.isInteger(index)) { await closeAction(session); return showCart(session, customer, lang, { intro: say(lang, 'notInCart') }); }
        return null;
      }
      if (action.op.type === 'quantity' && action.op.set === undefined && action.op.delta === undefined) {
        const a = await saveAction(session, { kind: 'item', awaiting: 'quantity', itemId: String(item._id), op: { type: 'quantity' }, lang });
        return { text: say(lang, 'askQty', { name: item.product.name }), cart: { step: 'quantity', product: { _id: item.product._id, name: item.product.name, images: item.product.image ? [item.product.image] : [], price: item.unitPrice }, options: [1, 2, 3, 4, 5].filter((n) => n <= Math.max(1, item.maxQuantity)), version: a.version } };
      }
      if (action.op.type === 'variant' && !action.op.size && !action.op.color) {
        await closeAction(session);
        await setFocus(session, item._id);
        return startEdit({ session, customer, lang, norm: `${item.product.name} size`, pageProductId, type: 'variant' });
      }
      return applyEdit({ session, customer, lang, item, op: action.op });
    }
    case 'item': {
      const view = await loadView(customer);
      const item = view.items.find((i) => String(i._id) === action.itemId);
      if (!item) { await closeAction(session); return showCart(session, customer, lang, { intro: say(lang, 'notInCart') }); }
      if (action.awaiting === 'quantity') {
        const q = type === 'cart_qty' ? { set: Number.parseInt(act.value, 10) } : parseQuantityChange(norm, { bare: true });
        if (!q || (q.set !== undefined && !(q.set >= 1))) return q ? { text: say(lang, 'askQty', { name: item.product.name }) } : null;
        return applyEdit({ session, customer, lang, item, op: { type: 'quantity', ...q } });
      }
      const product = await findVisibleProduct(item.product._id);
      if (!product) { await closeAction(session); return { text: say(lang, 'productGone') }; }
      if (action.awaiting === 'size') {
        const s = type === 'cart_size' ? (matchOption(product.sizes, act.value) || `__invalid__:${String(act.value).toUpperCase()}`) : parseSize(norm, product.sizes, { bare: true });
        if (!s) return null;
        if (s.startsWith('__invalid__')) return { text: say(lang, 'badSize', { size: s.split(':')[1], sizes: product.sizes }), cart: { step: 'size', product: productCard(product), options: product.sizes, version: action.version } };
        return applyEdit({ session, customer, lang, item, op: { type: 'variant', size: s, product } });
      }
      const c = type === 'cart_color' ? matchOption(product.colors, act.value) : parseColor(norm, product.colors);
      if (!c) return type === 'cart_color' ? { text: say(lang, 'badColor', { colors: product.colors }) } : null;
      return applyEdit({ session, customer, lang, item, op: { type: 'variant', color: c, product } });
    }
    case 'clear': {
      if (!isYes) return null;
      try {
        await clearCartItems(customer._id);
      } catch (err) {
        await closeAction(session);
        return failure(err, { session, customer, lang });
      }
      await closeAction(session);
      await setFocus(session, null);
      return { text: say(lang, 'cleared'), cart: { step: 'cart', items: [], itemCount: 0, total: 0 }, cartChanged: true };
    }
    case 'interest': {
      if (!isYes) return null;
      return continueAdd({ session, customer, lang, draft: { ...action.draft } });
    }
    case 'outfit_budget': {
      const budget = parseBudget(norm)?.max || parseBudget(`under ${norm}`)?.max;
      if (!budget) return null;
      return startOutfit({ session, lang, norm: `${action.norm} ${norm}`, budgetFromAction: budget, outfitProvider, beforeProvider });
    }
    case 'outfit': {
      if (action.awaiting === 'login') {
        if (type === 'cart_continue' || /\b(?:continue|yes|ok|done|logged in)\b/i.test(norm)) return continueOutfit({ session, customer, lang, action });
        return null;
      }
      if (!isYes) return null;
      return continueOutfit({ session, customer, lang, action });
    }
    case 'outfit_select': {
      const it = action.items[action.index];
      if (action.awaiting === 'size') {
        const s = type === 'cart_size' ? (matchOption(it.sizes, act.value) || `__invalid__:${String(act.value).toUpperCase()}`) : parseSize(norm, it.sizes, { bare: true });
        if (!s) return null;
        if (s.startsWith('__invalid__')) return { text: say(lang, 'badSize', { size: s.split(':')[1], sizes: it.sizes }), cart: { step: 'size', product: it.card, options: it.sizes, version: action.version } };
        it.size = s;
      } else {
        const c = type === 'cart_color' ? matchOption(it.colors, act.value) : parseColor(norm, it.colors);
        if (!c) return type === 'cart_color' ? { text: say(lang, 'badColor', { colors: it.colors }) } : null;
        it.color = c;
      }
      return continueOutfit({ session, customer, lang, action });
    }
    case 'outfit_final': {
      if (!isYes) return null;
      return addOutfit({ session, customer, lang, action });
    }
    default:
      return null;
  }
};

// ---------- one customer turn ----------

/**
 * @param norm      the message normalised to English keywords (supportLanguage.normalize)
 * @param action    a validated button action ({ type: 'cart_…', value })
 * @param aiIntent  a validated intent from Gemini ({ intent, productId, quantity, size, color }) or null
 * Returns a reply, or null when the message is not about the cart.
 */
export const handleCartTurn = async ({ session, user, norm, lang, action: act, pageProductId, aiIntent, checkoutActive = false, onlyClearIntent = false, outfitProvider, beforeProvider }) => {
  const customer = customerOf(user);
  const type = act?.type;
  let open = actionOf(session);
  if (open && new Date(open.expiresAt) <= now()) {
    await closeAction(session);
    if (type === 'cart_confirm' || (!type && YES_RE.test(norm) && norm.split(/\s+/).length <= 4)) return { text: say(lang, 'expired') };
    open = null;
  }

  // ---- buttons on the cart card (snapshot "version:index"; the ids stay on the server) ----
  if (['cart_remove', 'cart_inc', 'cart_dec'].includes(type)) {
    if (!customer) return { text: say(lang, 'cartLogin'), loginRequired: true, cart: { step: 'login' } };
    const [v, i] = String(act.value).split(':').map((x) => Number.parseInt(x, 10));
    // one change per card: the snapshot is taken atomically (a double click finds it gone)
    const took = await SupportSession.findOneAndUpdate({ _id: session._id, 'cartSnapshot.version': v }, { $inc: { 'cartSnapshot.version': 1 } }, { returnDocument: 'before' }).lean();
    const snap = took?.cartSnapshot;
    session.cartSnapshot = snap ? { ...snap, version: v + 1 } : session.cartSnapshot;
    if (!snap || !snap.itemIds?.[i]) return showCart(session, customer, lang, { intro: say(lang, 'staleButton') });
    const view = await loadView(customer);
    const item = view.items.find((x) => String(x._id) === snap.itemIds[i]);
    if (!item) return showCart(session, customer, lang, { intro: say(lang, 'notInCart') });
    const op = type === 'cart_remove' ? { type: 'remove' } : { type: 'quantity', delta: type === 'cart_inc' ? 1 : -1 };
    if (type === 'cart_dec' && item.quantity <= 1) return { text: lang === 'roman_ur' ? 'Quantity 1 se kam nahi ho sakti — hatane ke liye "Remove" dabayein.' : 'The quantity can\'t go below 1 — tap "Remove" to take it out.' };
    return applyEdit({ session, customer, lang, item, op });
  }
  if (type === 'cart_view') {
    if (!customer) return { text: say(lang, 'cartLogin'), loginRequired: true, cart: { step: 'login' } };
    return showCart(session, customer, lang);
  }
  if (type === 'cart_add_product' && !(open?.kind === 'choose_product')) {
    return startAdd({ session, customer, lang, norm, pageProductId, productId: act.value });
  }
  if (type && open) {
    const r = await answerAction({ session, customer, lang, action: open, norm, act, pageProductId, outfitProvider, beforeProvider });
    return r || { text: say(lang, 'staleButton') };
  }
  if (type) return { text: say(lang, 'expired') };

  // ---- what does the message ask for? (rules first; Gemini's structured intent when the rules found nothing) ----
  const view = customer ? await loadView(customer) : null;
  let intent = detectCartIntent(norm, { hasCart: Boolean(view?.items.length), checkoutActive });
  let fromAi = null;
  if (!intent && aiIntent) {
    fromAi = aiIntent;
    intent = { add_to_cart: 'add', remove_from_cart: 'remove', update_quantity: 'quantity', update_variant: 'variant', view_cart: 'view', calculate_cart_total: 'view', create_outfit: 'outfit' }[aiIntent.intent] || null;
  }

  // While an order is being collected, only an explicit cart request is taken here ("mera cart dikhao")
  if (onlyClearIntent && !(intent && (CART_WORD.test(norm) || ['outfit', 'delivery', 'not_now'].includes(intent)))) return null;
  if (onlyClearIntent) open = null;

  // An open question gets the answer first, unless the customer clearly started something else
  if (open && (!intent || intent === 'interest' || (intent === 'quantity' && open.awaiting === 'quantity') || (intent === 'add' && YES_RE.test(norm) && !pageProductId))) {
    const r = await answerAction({ session, customer, lang, action: open, norm, pageProductId, outfitProvider, beforeProvider });
    if (r) return r;
    if (!intent) return null;
  }
  if (!intent) return null;
  if (open) await closeAction(session); // a new request replaces an unanswered one

  switch (intent) {
    case 'delivery':
      return { text: say(lang, 'delivery', { fee: DELIVERY_FEE, freeAbove: FREE_DELIVERY_THRESHOLD }) };
    case 'not_now':
      return { text: say(lang, 'notNow'), endCheckout: true };
    case 'outfit':
      return startOutfit({ session, lang, norm, outfitProvider, beforeProvider });
    case 'add':
      return startAdd({ session, customer, lang, norm, pageProductId, productId: fromAi?.productId, quantity: fromAi?.quantity || parseQuantityChange(norm)?.set, size: fromAi?.size, color: fromAi?.color });
    case 'interest': {
      const found = await resolveProduct({ text: norm, session, pageProductId });
      if (!found.product) return null;
      const p = found.product;
      const draft = { product: String(p._id), name: p.name, quantity: parseQuantityChange(norm)?.set || 1 };
      const s = parseSize(norm, p.sizes);
      if (s && !s.startsWith('__invalid__')) draft.size = s;
      const a = await saveAction(session, { kind: 'interest', draft, lang });
      return { text: say(lang, 'interest', { name: p.name }), cart: { step: 'interest', product: productCard(p), size: draft.size, version: a.version } };
    }
    default:
      break;
  }
  if (!customer) {
    if (intent === 'view' || intent === 'checkout_cart' || intent === 'cart_update_vague' || intent === 'clear') return { text: say(lang, 'cartLogin'), loginRequired: true, cart: { step: 'login' } };
    return { text: say(lang, 'cartLogin'), loginRequired: true, cart: { step: 'login' } };
  }
  switch (intent) {
    case 'view':
      return showCart(session, customer, lang);
    case 'cart_update_vague': {
      const r = await showCart(session, customer, lang);
      return { ...r, text: `${r.text} ${lang === 'roman_ur' ? 'Kya change karna hai — quantity, size ya koi item hatana hai?' : 'What would you like to change — a quantity, a size, or remove an item?'}` };
    }
    case 'checkout_cart': {
      if (!view.items.length) return { text: say(lang, 'emptyCart') };
      return { text: say(lang, 'checkoutCart', { total: view.summary.total }), cart: { step: 'checkout_link', total: view.summary.total } };
    }
    case 'clear': {
      if (!view.items.length) return { text: say(lang, 'emptyCart') };
      const a = await saveAction(session, { kind: 'clear', lang });
      return { text: say(lang, 'confirmClear', { count: view.summary.itemCount }), cart: { step: 'confirm_clear', version: a.version, count: view.summary.itemCount } };
    }
    case 'remove':
    case 'quantity':
    case 'variant':
      return startEdit({ session, customer, lang, norm, pageProductId, type: intent });
    default:
      return null;
  }
};
