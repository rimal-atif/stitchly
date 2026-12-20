import SupportSession from '../models/SupportSession.js';
import SupportMessage from '../models/SupportMessage.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { validateCheckoutInput } from '../utils/validators.js';
import { MAX_QTY_PER_ITEM } from '../config/orders.js';
import { supportSettings } from '../config/support.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';
import { buildCartView, matchOption } from './cartService.js';
import { findVisibleProduct, getVisibleCategories, stockStatus } from './catalogService.js';
import { findProducts, hasProductFilters, parseQuestion } from './assistantService.js';
import { placeDirectOrder } from './orderService.js';
import { emitEvent, orderCreatedEvent } from './automationEvents.js';
import { verifyNewOrder } from './orderVerificationService.js';
import { prepareOrderNotification } from './orderNotificationService.js';
import { updateProfile } from './customerProfileService.js';
import { guestCustomer, rememberGuestAddress } from './whatsappAccountService.js';
import { publicPriceFields } from '../utils/pricing.js';

/*
 * Conversational order placement in the support chat (AI Shopping Agent — Milestone 1).
 *
 * Everything that decides WHAT is ordered and WHETHER it may be ordered happens here, on the server, from MongoDB
 * and the draft stored on the SupportSession (session.checkout). Gemini is never asked: it only words product
 * recommendations elsewhere. The customer's text (or a button) can only move the draft forward one step at a time:
 *
 *   product → size → colour → quantity → (login) → delivery details → SUMMARY → explicit confirmation → order
 *
 * - The order is created by orderService.placeDirectOrder — the same validation, stock deduction (atomic,
 *   compensated on a standalone MongoDB), price rules and statusHistory as the website checkout — and the same
 *   order.created automation event, stored once (unique event id per order).
 * - A confirmation is accepted only while the draft is "confirming" and only for the CURRENT summary version.
 *   The switch to "placing" is one atomic update, so double clicks, retries, two tabs or a repeated "yes" can
 *   never create a second order.
 * - The price and total the customer confirmed are passed as expectedTotal: if anything changed in the meantime
 *   the order is refused and a fresh summary is shown.
 * - On the website only logged-in customers can order (it has no guest checkout). On WhatsApp a customer without a
 *   connected account gives the delivery details and an e-mail address in the chat; the order then belongs to a
 *   customer record of that WhatsApp contact alone (whatsappAccountService.guestCustomer). Saved details are read from the account of the
 *   verified login (never from anything in the message) and are never changed here.
 */

const MAX_TEXT_FIELD = 250;
const ACTIVE = ['collecting', 'confirming', 'placing'];
const ADDRESS_FIELDS = ['fullName', 'phone', 'street', 'city'];
const GUEST_FIELDS = [...ADDRESS_FIELDS, 'email'];
const FIELD_QUESTIONS = {
  email: 'Which email address should we send the order confirmation to?',
  fullName: 'Who should we deliver to? Please type the full name for the delivery.',
  phone: 'Which mobile number should the courier call? (e.g. 0300 1234567)',
  street: 'Please type the delivery address — house, street and area.',
  city: 'Which city should we deliver to?',
};
const FIELD_LABELS = { fullName: 'name', phone: 'mobile number', street: 'delivery address', city: 'city', email: 'email address' };

export const orderLimiter = createRateLimiter(
  () => ({ limit: supportSettings().orderRateLimit, windowMs: supportSettings().orderRateWindowMs }),
  (m) => `You have placed several orders in the chat in a short while. Please wait ${minutesText(m)} or use the checkout page.`,
);

const fmt = (n) => `Rs ${Math.round(n).toLocaleString('en-PK')}`;
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// ---------- understanding the customer ----------

const PLACE_RE = new RegExp(
  [
    String.raw`\b(?:want|wanna|like|love|would like|'d like|ready|going|need)\s+to\s+(?:order|buy|purchase|get)\b`,
    String.raw`\b(?:can|could|may|shall)\s+i\s+(?:order|buy|purchase|get)\b`,
    String.raw`\bi(?:'ll| will)\s+(?:take|buy|order|get)\s+(?:it|this|that|the|one|them)\b`,
    String.raw`^(?:please\s+)?(?:order|buy|purchase)\b`,
    String.raw`\b(?:order|buy|purchase)\s+(?:it|this|that|these|the|one|a|an|me|for me|\d)\b`,
    String.raw`\bplace\s+(?:an?\s+|the\s+|my\s+)?order\s+(?:for|of)\b`,
    String.raw`\b(?:proceed|go)\s+(?:to|with)\s+(?:the\s+)?(?:checkout|order|purchase)\b`,
    String.raw`\bcheck\s?out\b`,
    String.raw`\badd\b.{0,50}\b(?:proceed|checkout|check out|and order)\b`,
  ].join('|'),
  'i',
);
export const isPlaceOrderRequest = (text) => PLACE_RE.test(text);

const NEG = String.raw`(?:don'?t|do not|not|never)`;
const CONFIRM_RE = new RegExp(String.raw`^(?!.*\b${NEG}\b).*\b(?:yes|yeah|yep|yup|sure|ok(?:ay)?|confirm(?:ed)?|place (?:the |my |it|this )?(?:order)?|go ahead|proceed|do it|correct|looks good|sounds good|that'?s right|haan|ji)\b`, 'i');
const CANCEL_RE = /\b(?:cancel|never ?mind|forget (?:it|about it)|stop|don'?t (?:want|order|place)|do not (?:want|order|place)|no longer want|not (?:now|anymore|interested))\b/i;
const NO_RE = /^\s*(?:no|nope|nah|not really|no thanks?)\b/i;
const CHANGE_RE = /\b(?:change|switch|update|different|another|edit|modify|instead)\b/i;
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, single: 1, couple: 2, pair: 2 };
const ORDINAL = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, sixth: 6, '6th': 6 };
const SIZE_WORDS = { small: 'S', medium: 'M', large: 'L', 'extra large': 'XL', 'extra small': 'XS', 'x large': 'XL', 'double xl': 'XXL' };

const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const parseQuantity = (text, { bare = false } = {}) => {
  const t = text.toLowerCase();
  let m = t.match(/\b(?:qty|quantity|pieces?|pcs|units?)\s*(?:to|of|=|:|is)?\s*(\d{1,3})\b/) || t.match(/\b(\d{1,3})\s*(?:pieces?|pcs|units?|items?|of (?:them|these|it)|suits?|dresses?)\b/) || t.match(/\b(?:x|×)\s*(\d{1,2})\b/);
  if (m) return Number(m[1]);
  m = t.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|single|couple|pair)\b\s*(?:pieces?|pcs|units?|items?|of (?:them|these|it)|suits?|dresses?)?/);
  if (m && (bare || /\b(?:pieces?|pcs|units?|items?|of (?:them|these|it)|quantity|qty)\b/.test(t) || /\b(?:a couple|a pair)\b/.test(t))) return WORD_NUM[m[1]];
  if (bare) {
    m = t.match(/^\s*(?:just\s+|only\s+)?(\d{1,3})\s*$/) || t.match(/\b(?:quantity|qty|make it|change (?:it )?to|to)\s*(\d{1,3})\b/);
    if (m) return Number(m[1]);
  }
  return null;
};

// The product's own spelling of a size the customer mentioned ("size m", "medium", "XL") or null
export const parseSize = (text, sizes = [], { bare = false } = {}) => {
  if (!sizes.length) return null;
  const t = ` ${text.toLowerCase()} `;
  for (const [word, code] of Object.entries(SIZE_WORDS)) if (new RegExp(String.raw`(?:^|[\s,(])${word}(?=$|[\s,.!?)])`).test(t) && matchOption(sizes, code)) return matchOption(sizes, code);
  const explicit = t.match(/\bsize\s*(?:to|is|:|=)?\s*([a-z0-9-]{1,10})\b/);
  if (explicit) return matchOption(sizes, explicit[1]) || '__invalid__:' + explicit[1].toUpperCase();
  // a size code on its own ("M", "in L"), compared as a whole word against the product's sizes
  const hits = sizes.filter((s) => new RegExp(String.raw`(?:^|[\s,(])${escape(s.toLowerCase())}(?=$|[\s,.!?)])`).test(t));
  if (hits.length === 1 && (bare || hits[0].length > 1 || /\b(?:in|size|sized)\s+\w{1,4}\b/.test(t))) return hits[0];
  if (bare) {
    const lone = text.trim().match(/^([a-z0-9-]{1,6})$/i);
    if (lone) return matchOption(sizes, lone[1]) || '__invalid__:' + lone[1].toUpperCase();
  }
  return null;
};

export const parseColor = (text, colors = []) => {
  if (!colors.length) return null;
  const t = text.toLowerCase();
  const hits = colors.filter((c) => new RegExp(String.raw`\b${escape(c.toLowerCase())}\b`).test(t));
  return hits.length === 1 ? hits[0] : null;
};

export const ordinalIn = (text) => {
  const t = text.toLowerCase();
  if (/\b(?:last|final)\s+(?:one|item|product|option|dress|suit|outfit|piece)\b/.test(t)) return -1;
  const m = t.match(/\b(first|second|third|fourth|fifth|sixth|1st|2nd|3rd|4th|5th|6th)\b/) || t.match(/\b(?:number|no\.?|#|option|item)\s*([1-6])\b/);
  if (!m) return null;
  return ORDINAL[m[1]] || Number(m[1]);
};

const STOP = new Set('i want to order buy purchase get the a an this that it me for please can could would like love one ready proceed with and checkout check out add of in size my me some piece pieces'.split(' '));
const words = (s) => s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));

// ---------- loading what the draft points at ----------

export const lastShownProducts = async (session, { list = false } = {}) => {
  const shown = await SupportMessage.find({ session: session._id, role: 'ai', 'productIds.0': { $exists: true } })
    .sort({ seq: -1 }).limit(list ? 10 : 1).select('+productIds').lean();
  // "the second one" means the last LIST, also after one of its pieces was looked at on its own
  return ((list && shown.find((m) => m.productIds.length > 1)) || shown[0])?.productIds || [];
};

/**
 * Which product the customer means. Returns { product } (a visible, active product), { choices } (several
 * candidates to pick from), { gone } (it no longer exists / is hidden) or {} (no idea).
 */
export const resolveProduct = async ({ text, session, pageProductId, actionProductId }) => {
  if (actionProductId) {
    const product = await findVisibleProduct(actionProductId);
    return product ? { product } : { gone: true };
  }
  const shown = await lastShownProducts(session);
  const ord = ordinalIn(text);
  if (ord && shown.length) {
    const list = await lastShownProducts(session, { list: true });
    const id = ord === -1 ? list.at(-1) : list[ord - 1];
    if (!id) return { invalidChoice: true, count: list.length };
    const product = await findVisibleProduct(id);
    return product ? { product } : { gone: true };
  }
  // A name the customer typed, matched against what was just shown
  const ws = words(text);
  if (shown.length && ws.length) {
    const candidates = await Product.find({ _id: { $in: shown } }, { name: 1 }).lean();
    const scored = candidates.map((p) => {
      const nameWords = new Set(words(p.name));
      return { p, score: ws.filter((w) => nameWords.has(w)).length };
    }).filter((x) => x.score >= 2).sort((a, b) => b.score - a.score);
    if (scored.length && (scored.length === 1 || scored[0].score > scored[1].score)) {
      const product = await findVisibleProduct(scored[0].p._id);
      return product ? { product } : { gone: true };
    }
  }
  const pointing = /\b(?:this|it|that|these|this one|that one|the one)\b/i.test(text);
  if (pointing && pageProductId) {
    const product = await findVisibleProduct(pageProductId);
    return product ? { product } : { gone: true };
  }
  if (pointing && shown.length === 1) {
    const product = await findVisibleProduct(shown[0]);
    return product ? { product } : { gone: true };
  }
  // A description ("the black lawn suit"): search the live catalogue like the assistant does
  const filters = parseQuestion(text, await getVisibleCategories());
  if (hasProductFilters(filters)) {
    const found = await findProducts(filters);
    if (found.matches.length === 1) return { product: await findVisibleProduct(found.matches[0]._id) };
    if (found.matches.length > 1) return { choices: found.matches.slice(0, 4) };
  }
  if (pointing && shown.length > 1) {
    const products = await Product.find({ _id: { $in: shown }, isActive: true, stock: { $gt: 0 } }).lean();
    if (products.length) return { choices: products.slice(0, 4) };
  }
  return {};
};

export const productCard = (p) => ({
  _id: p._id,
  name: p.name,
  images: p.images,
  ...publicPriceFields(p),
  fabric: p.fabric,
  stockStatus: stockStatus(p.stock),
  orderable: p.stock > 0,
  sizes: p.sizes,
  colors: p.colors,
});

const loadAccount = (userId) => User.findById(userId).select('name email phone address role').lean();

// What the account already holds, in the checkout's own shape (read-only)
const savedDetails = (u) => ({
  fullName: clean(u?.name),
  phone: clean(u?.phone),
  email: clean(u?.email).toLowerCase(),
  street: clean(u?.address?.street),
  city: clean(u?.address?.city),
  province: clean(u?.address?.province),
  postalCode: clean(u?.address?.postalCode),
});

// The website checkout's own rules (validateCheckoutInput): returns { errors, address (normalised) }
const checkAddress = (address) => {
  const { errors, data } = validateCheckoutInput({ deliveryAddress: address, paymentMethod: 'Cash on Delivery' });
  return { errors, address: data.deliveryAddress };
};

// What a WhatsApp guest agreed to have remembered. Only for a limited time: a phone number can get a new owner.
const guestDetails = async (user) => {
  const kept = user && await User.findOne({ _id: user._id, guest: true }).select('address savedContact').lean();
  const since = Date.now() - supportSettings().whatsapp.linkDays * 24 * 60 * 60 * 1000;
  const c = kept?.savedContact?.savedAt > since ? kept.savedContact : null;
  return savedDetails(c && { name: c.fullName, phone: c.phone, email: c.email, address: kept.address });
};

/**
 * The answer to "shall I save this address?": 'yes', 'no' or ''. Wanting to go on with the order is no consent, so the
 * address is then simply not saved; the order itself always needs its own confirmation after the summary.
 */
export const saveAnswer = (text) => {
  const t = String(text).toLowerCase();
  if (/\?\s*$/.test(t) && !/\b(?:save|remember)\b/.test(t)) return '';
  if (/\bcancel\b|\b(?:agent|human|person)\b/.test(t)) return '';
  if (/\b(?:no|nope|nah|not|don'?t|never|skip|later)\b|\b(?:only|just)\b.{0,12}\b(?:this|once|order|now)\b|\b(?:keep|leave)\b.{0,12}\b(?:old|existing|current|saved)\b/.test(t)) return /\b(?:address|street|city|phone|name|size|colou?r|quantity)\b/.test(t) && /\b(?:change|different|another|wrong)\b/.test(t) ? '' : 'no';
  if (/\b(?:save|remember|replace)\b/.test(t) || /\b(?:update|keep)\b.{0,20}\b(?:it|this|saved|profile)\b/.test(t)) return 'yes';
  if (/\b(?:change|different|another|wrong|size|colou?r|quantity)\b/.test(t)) return '';
  if (/\b(?:order|confirm|place)\b/.test(t)) return 'no';
  return /^\W*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|please|go ahead|haan|ji)\b/.test(t) && t.split(/\s+/).length <= 6 ? 'yes' : '';
};

/** Several details in one message ("Sara Khan, 0300 1234567, House 5 Street 2, Lahore, sara@…"). {} when it is one answer. */
export const parseDelivery = (text) => {
  const raw = String(text);
  const email = raw.match(/[^\s,;<>]+@[^\s,;<>]+\.[a-z]{2,}/i)?.[0] || '';
  const phone = raw.match(/(?<!\d)(?:\+?92|0092|0)[ -]?3\d{2}[ -]?\d{3}[ -]?\d{4}(?!\d)/)?.[0] || '';
  const labels = /^\W*(?:full name|name|naam|phone(?: number)?|mobile(?: number)?|number|contact|email(?: address)?|e-mail|delivery address|address|pata|city|shehar)\s*[:=-]\s*/i;
  const parts = raw.replace(email, '\n').replace(phone, '\n').split(/[\n,;]+/).map((p) => clean(p.replace(labels, ''))).filter((p) => /[\p{L}\d]/u.test(p) && !labels.test(`${p}:`));
  if (!phone || parts.length < 3 || /\d/.test(parts[0]) || /\d/.test(parts.at(-1))) return {};
  return { fullName: parts[0], phone, street: parts.slice(1, -1).join(', '), city: parts.at(-1), ...(email ? { email } : {}) };
};

const describeAddress = (a) => [a.fullName, a.phone, [a.street, a.city, a.province, a.postalCode].filter(Boolean).join(', ')].filter(Boolean).join(' · ');

// ---------- the draft ----------

const freshDraft = (product) => ({
  status: 'collecting',
  product: product._id,
  productName: product.name,
  size: '',
  color: '',
  quantity: 0,
  awaiting: '',
  addressSource: '',
  guest: false,
  address: {},
  saveChoice: '',
  saveFor: '',
  quote: undefined,
  version: 0,
  prompt: null,
  placingAt: null,
  orderNumber: '',
  placedAt: null,
  endedReason: '',
});

const saveDraft = async (session, draft) => {
  draft.updatedAt = new Date();
  await SupportSession.updateOne({ _id: session._id }, { $set: { checkout: draft } });
  session.checkout = draft;
};

const draftOf = (session) => {
  const c = session.checkout?.toObject ? session.checkout.toObject() : session.checkout;
  return c && c.status ? { ...c, address: { ...(c.address || {}) } } : { status: 'none' };
};

export const hasActiveCheckout = (session) => ACTIVE.includes(session.checkout?.status);

/** What the chat shows for one product line: price/total come from the live product via buildCartView. */
const quoteLine = async (draft) => {
  const view = await buildCartView({ items: [{ product: draft.product, size: draft.size, color: draft.color, quantity: draft.quantity }] });
  return { item: view.items[0], summary: view.summary };
};

/**
 * Moves the draft to the next missing piece of information and returns the reply.
 * Nothing here creates an order.
 */
const advance = async ({ session, draft, user, product, intro = '' }) => {
  const say = (text, checkout, extra = {}) => ({ text: [intro, text].filter(Boolean).join(' '), checkout, ...extra });

  if (!product || !product.isActive) {
    draft.status = 'cancelled';
    draft.endedReason = 'unavailable';
    await saveDraft(session, draft);
    return say(`Sorry — "${draft.productName}" is no longer available, so I can't order it. Would you like me to suggest something similar?`, { step: 'ended', reason: 'unavailable' });
  }
  if (product.stock <= 0) {
    draft.status = 'cancelled';
    draft.endedReason = 'out_of_stock';
    await saveDraft(session, draft);
    return say(`Sorry — "${product.name}" has just sold out, so it can't be ordered. Would you like me to suggest something similar?`, { step: 'ended', reason: 'out_of_stock' });
  }
  const card = productCard(product);
  const maxQty = Math.min(product.stock, MAX_QTY_PER_ITEM);

  if (product.sizes?.length === 1 && !draft.size) draft.size = product.sizes[0]; // one size only: nothing to ask
  if (product.sizes?.length && !draft.size) {
    draft.awaiting = 'size';
    draft.prompt = { step: 'size', product: card, options: product.sizes };
    await saveDraft(session, draft);
    return say(`Lovely choice — ${product.name} (${fmt(card.price)}). Which size would you like? Available: ${product.sizes.join(', ')}.`, draft.prompt);
  }
  if (product.colors?.length > 1 && !draft.color) {
    draft.awaiting = 'color';
    draft.prompt = { step: 'color', product: card, options: product.colors };
    await saveDraft(session, draft);
    return say(`Which colour would you like? Available: ${product.colors.join(', ')}.`, draft.prompt);
  }
  if (product.colors?.length === 1 && !draft.color) draft.color = product.colors[0];
  if (!draft.quantity) {
    draft.awaiting = 'quantity';
    draft.prompt = { step: 'quantity', product: card, options: Array.from({ length: Math.min(maxQty, 5) }, (_, i) => i + 1), max: maxQty };
    await saveDraft(session, draft);
    return say(`How many would you like?${product.stock <= 5 ? ` Only ${product.stock} left.` : ''}`, draft.prompt);
  }
  if (draft.quantity > maxQty) {
    const asked = draft.quantity;
    draft.quantity = 0;
    draft.awaiting = 'quantity';
    draft.prompt = { step: 'quantity', product: card, options: Array.from({ length: Math.min(maxQty, 5) }, (_, i) => i + 1), max: maxQty };
    await saveDraft(session, draft);
    return say(`I can't order ${asked} — ${product.stock < asked ? `only ${product.stock} ${product.stock === 1 ? 'is' : 'are'} in stock` : `the most per order is ${MAX_QTY_PER_ITEM}`}. How many would you like (up to ${maxQty})?`, draft.prompt);
  }

  // Ordering needs an account on the website (it has no guest checkout); on WhatsApp the details are asked for here
  const guest = session.channel === 'whatsapp' && (!user?._id || user.guest);
  if (!user?._id && !guest) {
    draft.awaiting = 'login';
    draft.prompt = { step: 'login', product: card };
    await saveDraft(session, draft);
    return say(`To place the order, please log in or create a free account — I've kept your choice (${[draft.size && `size ${draft.size}`, draft.color, `qty ${draft.quantity}`].filter(Boolean).join(', ')}). After logging in, open this chat and tap "Continue my order".`, draft.prompt, { loginRequired: true });
  }

  // Delivery details: from the account of the verified login, used only after the customer agrees
  const saved = guest ? await guestDetails(user) : savedDetails(await loadAccount(user._id));
  const fields = guest ? GUEST_FIELDS : ADDRESS_FIELDS;
  const withEmail = (a) => (guest ? a : { ...a, email: saved.email });
  if (!draft.addressSource) {
    const { errors, address } = checkAddress(saved);
    const blocking = fields.filter((f) => errors[f]);
    if (!blocking.length) {
      const shown = { ...address, ...(errors.postalCode ? { postalCode: '' } : {}), ...(errors.province ? { province: '' } : {}) };
      draft.awaiting = 'use_saved';
      draft.prompt = { step: 'use_saved', product: card, delivery: shown };
      await saveDraft(session, draft);
      return say(`I have your saved delivery details: ${describeAddress(shown)}. Shall I deliver this order there?`, draft.prompt);
    }
    // Use what is valid, ask only for what is missing or invalid
    draft.addressSource = 'custom';
    // (and what was typed in this chat before the account was connected)
    const typed = session.channel === 'whatsapp' ? checkAddress({ ...draft.address, email: draft.address.email || 'placeholder@example.com' }) : { errors: {}, address: {} };
    const valid = (c) => Object.fromEntries(Object.entries(c.address).filter(([k, v]) => v && !c.errors[k]));
    const own = valid({ errors, address });
    const before = draft.address.street && draft.address.city ? valid(typed) : {};
    draft.address = before.street && before.city ? { ...own, ...before } : own;
    if (!guest) draft.address.email = saved.email;
    else if (!own.email) draft.address.email = '';
    const first = fields.find((f) => !draft.address[f]);
    if (!first) return advance({ session, draft, user, product, intro });
    const why = saved[first] ? `the ${FIELD_LABELS[first]} saved on your account doesn't look valid` : `your account has no ${FIELD_LABELS[first]} saved`;
    draft.awaiting = first;
    draft.prompt = { step: 'field', field: first, product: card };
    await saveDraft(session, draft);
    if (session.channel === 'whatsapp' && !guest) return say(`To deliver this order I need a few details — ${why}. ${FIELD_QUESTIONS[first]}`, draft.prompt);
    if (guest) return say(`To deliver this order I need a few details. ${FIELD_QUESTIONS[first]} (If you have a Stitchly account, you can get a code at ${supportSettings().whatsapp.storeUrl}/whatsapp and send it here to use your saved details.)`, draft.prompt);
    return say(`To deliver this order I need a few details — ${why}. ${FIELD_QUESTIONS[first]} (This is used for this order only; your saved profile is not changed.)`, draft.prompt);
  }
  if (draft.addressSource === 'custom') {
    const { errors } = checkAddress(withEmail(draft.address));
    const missing = fields.find((f) => !draft.address[f] || errors[f]);
    if (missing) {
      draft.awaiting = missing;
      draft.prompt = { step: 'field', field: missing, product: card };
      await saveDraft(session, draft);
      return say(FIELD_QUESTIONS[missing], draft.prompt);
    }
  }

  // WhatsApp: may the address just given be kept for the next orders? Asked once per address, never assumed.
  if (session.channel === 'whatsapp' && draft.addressSource === 'custom') {
    const given = checkAddress(withEmail(draft.address)).address;
    const kept = checkAddress(saved).address;
    const key = describeAddress(given);
    if (describeAddress(kept) !== key && draft.saveFor !== key) {
      const current = [kept.street, kept.city, kept.province, kept.postalCode].filter(Boolean).join(', ');
      draft.status = 'collecting';
      draft.awaiting = 'save_address';
      draft.prompt = { step: 'save_address', product: card, delivery: given, current, key, savedKey: describeAddress(kept) };
      await saveDraft(session, draft);
      if (guest) {
        return say(`Would you like me to ${current ? `replace the address I remember (${current}) with this one` : 'remember this delivery address'} for your next orders in this WhatsApp chat? To save it to a Stitchly profile, connect your account first: get a code at ${supportSettings().whatsapp.storeUrl}/whatsapp and send it here.`, draft.prompt);
      }
      return say(current
        ? `Your Stitchly profile already has this delivery address: ${current}. Would you like me to replace it with the new one for future orders?`
        : 'Would you like me to save this delivery address to your Stitchly profile for future orders?', draft.prompt);
    }
  }

  // Everything is known: price it from MongoDB and show the summary
  const address = draft.addressSource === 'saved' ? checkAddress(saved).address : checkAddress(withEmail(draft.address)).address;
  if (draft.addressSource === 'saved') {
    const { errors } = checkAddress(saved);
    if (fields.some((f) => errors[f])) {
      draft.addressSource = '';
      return advance({ session, draft, user, product, intro: 'Your saved details have changed.' });
    }
  }
  if (checkAddress(address).errors.postalCode) address.postalCode = '';
  if (checkAddress(address).errors.province) address.province = '';
  const { item, summary } = await quoteLine(draft);
  if (item.status !== 'ok') {
    draft.quantity = item.status === 'insufficient_stock' ? 0 : draft.quantity;
    if (item.status === 'option_unavailable') draft.size = '';
    return advance({ session, draft, user, product: await findVisibleProduct(draft.product), intro: item.message });
  }
  draft.address = address;
  draft.status = 'confirming';
  draft.awaiting = 'confirm';
  draft.version = (draft.version || 0) + 1;
  draft.quote = { unitPrice: item.unitPrice, subtotal: summary.subtotal, deliveryFee: summary.deliveryFee, total: summary.total, at: new Date() };
  draft.prompt = {
    step: 'summary',
    version: draft.version,
    product: card,
    ...(draft.size ? { size: draft.size } : {}),
    ...(draft.color ? { color: draft.color } : {}),
    quantity: draft.quantity,
    unitPrice: item.unitPrice,
    subtotal: summary.subtotal,
    deliveryFee: summary.deliveryFee,
    total: summary.total,
    paymentMethod: 'Cash on Delivery',
    delivery: address,
    canChangeSize: Boolean(product.sizes?.length > 1),
    canChangeColor: Boolean(product.colors?.length > 1),
  };
  await saveDraft(session, draft);
  return say(
    `Here is your order summary: ${draft.quantity} × ${product.name}${draft.size ? `, size ${draft.size}` : ''}${draft.color ? `, ${draft.color}` : ''} at ${fmt(item.unitPrice)} = ${fmt(summary.subtotal)}; delivery ${summary.deliveryFee ? fmt(summary.deliveryFee) : 'free'}; total ${fmt(summary.total)}, Cash on Delivery. Please check the details and tap "Confirm order" (or tell me what to change).`,
    draft.prompt,
  );
};

// ---------- placing the order ----------

/** A "placing" draft left behind by a crash: finds the order if it was created, otherwise allows a new try. */
const orderOfAttempt = (draft, customer, since) =>
  Order.findOne({ customer, createdAt: { $gte: since }, 'items.product': draft.product }).sort({ createdAt: 1 }).lean();
const isPlaced = (draft, order) => Object.assign(draft, { status: 'placed', orderNumber: order.orderNumber, placedAt: order.createdAt, awaiting: '', placingAt: null, prompt: null });

// A guest's yes is kept with the order: before it there is no customer record
const keepGuestAddress = async (draft, userId) => {
  if (!draft.guest || !(draft.addressSource === 'saved' || (draft.saveChoice === 'yes' && draft.saveFor === describeAddress(draft.address)))) return;
  await rememberGuestAddress(userId, draft.address).catch((err) => console.warn(`[support] guest address not kept: ${String(err?.name || 'error')}`));
};

/** The customer answered the save question: writes the account's profile (or notes the guest's choice) and goes on. */
const answerSave = async ({ session, draft, user, guest, product, answer }) => {
  const asked = draft.prompt || {};
  const done = async (choice, intro) => {
    Object.assign(draft, { saveChoice: choice, saveFor: asked.key });
    return advance({ session, draft, user, product, intro });
  };
  if (answer === 'no') return done('no', 'OK — I\'ll use this address for this order only.');
  if (guest) return done('yes', 'OK — I\'ll remember this address for your next WhatsApp orders as soon as you have confirmed this order.');
  // Only the account this chat is securely connected to, and only over the address the customer was shown
  if (!user?._id || String(session.user) !== String(user._id)) return advance({ session, draft, user, product });
  const now = checkAddress(savedDetails(await loadAccount(user._id))).address;
  if (describeAddress(now) !== asked.savedKey) return advance({ session, draft, user, product, intro: 'Your saved details have changed in the meantime.' });
  const { fullName, phone, street, city, province, postalCode } = asked.delivery;
  try {
    await updateProfile(user._id, { name: fullName, phone, address: { street, city, province, postalCode } });
  } catch (err) {
    console.warn(`[support] address could not be saved: ${String(err?.name || 'error')}`);
    return done('no', 'Sorry — I couldn\'t save the address to your profile just now. I\'ll use it for this order.');
  }
  return done('yes', 'Done — I\'ve saved this delivery address to your Stitchly profile.');
};

const recoverPlacing = async (session, draft, { now = false } = {}) => {
  if (draft.status !== 'placing' || !draft.placingAt || (!now && Date.now() - new Date(draft.placingAt).getTime() < 2 * 60 * 1000)) return draft;
  const order = session.user && await orderOfAttempt(draft, session.user, draft.placingAt);
  if (order) {
    isPlaced(draft, order);
    await keepGuestAddress(draft, session.user);
  }
  else Object.assign(draft, { status: 'confirming', awaiting: 'confirm' });
  await saveDraft(session, draft);
  return draft;
};

/**
 * WhatsApp, after a restart in the middle of a message: the answer for an order that this message placed, or null.
 * Nobody else works on this chat then, so an attempt that created no order is opened again at once.
 */
export const interruptedOrder = async (session, since) => {
  const draft = await recoverPlacing(session, draftOf(session), { now: true });
  return draft.status === 'placed' && new Date(draft.placedAt) >= new Date(since) ? placedReply(draft) : null;
};

const placedReply = (draft, already = false) => ({
  text: already
    ? `Your order ${draft.orderNumber} has already been placed — I haven't created another one. ${draft.guest ? 'You can ask me about it here at any time.' : 'You can follow it under My Orders.'}`
    : `Your order is placed! 🎉 Order number ${draft.orderNumber} — total ${fmt(draft.quote.total)}, Cash on Delivery. You'll receive a confirmation email, and you can ${draft.guest ? 'ask me about it here at any time' : 'follow it under My Orders'}.`,
  checkout: {
    step: 'placed', orderNumber: draft.orderNumber, total: draft.quote?.total, product: draft.prompt?.product,
    name: draft.productName, size: draft.size, color: draft.color, quantity: draft.quantity, paymentMethod: 'Cash on Delivery',
    ...(already ? { already: true } : {}), ...(draft.guest ? {} : { link: '/my-orders' }),
  },
});

const confirm = async ({ session, draft, user: viewer, version, placer }) => {
  let user = viewer;
  if (draft.status === 'placed') return placedReply(draft, true);
  if (draft.status === 'placing') return { text: 'Your order is being placed right now — one moment, please.', checkout: { step: 'placing' } };
  if (draft.status !== 'confirming') return null;
  const guest = session.channel === 'whatsapp' && (!user?._id || user.guest);
  if (!guest && (!session.user || String(session.user) !== String(user._id))) {
    return { text: 'This chat was started before you logged in, so I can\'t place the order from it. Please tap "New conversation" and ask me again — it only takes a moment.' };
  }
  if (version !== undefined && Number(version) !== draft.version) {
    return { text: 'That summary is out of date — here is the current one. Please confirm this one.', checkout: draft.prompt };
  }
  const product = await findVisibleProduct(draft.product);
  // An old summary is checked again (price, stock) before anything is created
  if (!product || Date.now() - new Date(draft.quote?.at || 0).getTime() > supportSettings().quoteValidityMs) {
    draft.status = 'collecting';
    return advance({ session, draft, user, product, intro: 'Some time has passed since the summary, so I checked everything again.' });
  }

  orderLimiter.hit(guest ? `whatsapp:${session._id}` : String(user._id)); // throws 429 (shown to the customer) before anything is reserved
  if (guest) user = await guestCustomer(session, draft.address); // found again for the next order of this contact
  draft.guest = guest;
  // The one atomic step that turns a summary into an order attempt: only one request can win it
  const claimed = await SupportSession.findOneAndUpdate(
    { _id: session._id, user: user._id, 'checkout.status': 'confirming', 'checkout.version': draft.version },
    { $set: { 'checkout.status': 'placing', 'checkout.placingAt': new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) {
    const now = draftOf(await SupportSession.findById(session._id).lean());
    if (now.status === 'placed') return placedReply(now, true);
    return { text: 'Your order is being placed right now — one moment, please.', checkout: { step: 'placing' } };
  }

  const line = { product: draft.product, size: draft.size, color: draft.color, quantity: draft.quantity };
  const checkout = { deliveryAddress: draft.address, customerNotes: '', paymentMethod: 'Cash on Delivery' };
  const startedAt = claimed.checkout.placingAt;
  let order;
  try {
    order = await (placer || placeDirectOrder)(user, [line], checkout, draft.quote.total, { note: 'Order placed through the Stitchly AI assistant' });
  } catch (err) {
    const code = err?.details?.code;
    const itemStatus = err?.details?.items?.[0]?.status;
    draft.status = 'collecting';
    draft.placingAt = null;
    if (err instanceof ApiError && err.statusCode === 409 && code === 'TOTAL_CHANGED') {
      return advance({ session, draft, user, product: await findVisibleProduct(draft.product), intro: `The price has changed since your summary (it was ${fmt(draft.quote.total)}). No order was placed — here is the updated summary.` });
    }
    if (err instanceof ApiError && err.statusCode === 409 && (code === 'OUT_OF_STOCK' || itemStatus)) {
      const fresh = await findVisibleProduct(draft.product);
      if (fresh && fresh.stock > 0 && itemStatus !== 'option_unavailable') draft.quantity = 0;
      if (itemStatus === 'option_unavailable') draft.size = '';
      return advance({ session, draft, user, product: fresh, intro: 'The stock changed just now, so no order was placed.' });
    }
    if (err instanceof ApiError && err.statusCode === 400 && err.details) {
      const field = ADDRESS_FIELDS.find((f) => err.details[f]);
      if (field) {
        draft.addressSource = 'custom';
        draft.address[field] = '';
        return advance({ session, draft, user, product, intro: `${err.details[field]}.` });
      }
    }
    console.warn(`[support] chat order could not be placed: ${err?.statusCode || ''} ${String(err?.message || '').slice(0, 120)}`);
    // Anything else (database, network): when the order was saved although the answer got lost, it counts
    const saved = await orderOfAttempt(draft, user._id, startedAt).catch(() => undefined);
    if (saved === undefined) {
      // Not even that can be read now: stays "placing" and is looked up again before anything else happens
      return { text: 'Sorry — there was a technical problem and I can\'t see yet whether your order went through. Please don\'t order again now; ask me about it in a few minutes.', notice: 'Order not confirmed yet' };
    }
    if (saved) order = saved;
  }
  if (!order) {
    // Nothing was created; the same summary can be confirmed again
    draft.status = 'confirming';
    await saveDraft(session, draft);
    return {
      text: 'Sorry — I couldn\'t place your order because of a technical problem. No order was created and nothing was reserved. You can tap "Confirm order" to try again, use the checkout page, or ask to talk to our team.',
      checkout: draft.prompt,
      notice: 'Order not placed',
    };
  }

  // The order exists: record it before anything else can go wrong, then the usual automation event (once)
  Object.assign(draft, { status: 'placed', orderNumber: order.orderNumber, placedAt: order.createdAt, awaiting: '', placingAt: null });
  const reply = placedReply(draft);
  draft.prompt = null;
  await saveDraft(session, draft);
  await keepGuestAddress(draft, user._id);
  const gate = await prepareOrderNotification(order); // one combined e-mail if confirmed automatically
  await emitEvent(() => orderCreatedEvent(order, user), { gate });
  verifyNewOrder(order._id); // Milestone 5: background verification / automatic confirmation
  return reply;
};

// ---------- one customer turn ----------

/**
 * Handles a message (or button) that belongs to ordering. Returns a reply, or null when the message is not
 * about ordering (the normal assistant then answers; an active draft is shown again as a reminder).
 * @param action  { type, value } from a chat button (validated by the caller)
 * @param strictConfirm  only the confirm action places the order, not a sentence that contains "yes"
 * @param placer  tests only: stand-in for placeDirectOrder
 */
export const handleCheckoutTurn = async ({ session, user: viewer, text, action, pageProductId, placer, strictConfirm = false }) => {
  // Only a customer login can order (an admin browsing the shop is treated like a guest)
  const user = viewer?._id && viewer.role === 'customer' ? viewer : null;
  const guest = session.channel === 'whatsapp' && (!user || user.guest);
  let draft = draftOf(session);
  if (draft.status === 'placing') draft = await recoverPlacing(session, draft);
  const active = ACTIVE.includes(draft.status);
  const type = action?.type;

  // ----- starting (or switching to) a product -----
  // ("proceed with the order" while a summary is waiting is a confirmation, not a new order)
  const startRequested = type === 'order_product' || (!type && isPlaceOrderRequest(text) && !CANCEL_RE.test(text) && !(draft.status === 'confirming' && CONFIRM_RE.test(text)));
  if (startRequested) {
    const found = await resolveProduct({ text, session, pageProductId, actionProductId: type === 'order_product' ? action.value : null });
    if (found.gone) return { text: 'Sorry — that product is no longer available, so it can\'t be ordered. Would you like me to suggest something similar?', checkout: { step: 'ended', reason: 'unavailable' } };
    if (found.invalidChoice) return { text: `I only showed ${found.count} option${found.count === 1 ? '' : 's'} — which one would you like to order?` };
    if (found.choices) {
      return {
        text: `I found ${found.choices.length} pieces that match. Which one would you like to order? Tap "Order this" on your choice.`,
        products: found.choices.map(productCard),
        productIds: found.choices.map((p) => String(p._id)),
      };
    }
    if (!found.product) {
      if (active) return null;
      return { text: 'Which piece would you like to order? Tell me its name, or ask me for suggestions and tap "Order this" on the one you like.' };
    }
    const product = found.product;
    const switching = active && String(draft.product) !== String(product._id);
    if (active && !switching && draft.status !== 'placed') {
      const wanted = parseQuantity(text);
      if (wanted) draft.quantity = wanted;
      // Same product again: keep what was chosen, carry on
      return advance({ session, draft: { ...draft, status: 'collecting' }, user, product, intro: '' });
    }
    const next = freshDraft(product);
    // Choices typed in the same message ("order it in size M, 2 pieces")
    const size = parseSize(text, product.sizes);
    if (size && !size.startsWith('__invalid__')) next.size = size;
    const color = parseColor(text, product.colors);
    if (color) next.color = color;
    const qty = parseQuantity(text);
    if (qty) next.quantity = qty;
    const intro = switching ? `OK — I've replaced ${draft.productName} with this one (nothing was ordered).` : '';
    const reply = await advance({ session, draft: next, user, product, intro: [intro, size?.startsWith('__invalid__') ? `Size ${size.split(':')[1]} isn't available for this piece.` : ''].filter(Boolean).join(' ') });
    return reply;
  }

  if (!active) {
    if (type === 'continue' || type === 'confirm' || type === 'cancel' || type === 'change' || type) {
      if (draft.status === 'placed') return placedReply(draft, true);
      return { text: 'There is no order in progress in this chat. Tell me what you would like to order.' };
    }
    return null;
  }

  const product = await findVisibleProduct(draft.product);

  // ----- keeping the address for later (WhatsApp) -----
  if (draft.awaiting === 'save_address' && draft.status === 'collecting' && (type === 'save_address' || !type)) {
    const answer = type ? (action.value === 'yes' ? 'yes' : 'no') : saveAnswer(text);
    if (answer) return answerSave({ session, draft, user, guest, product, answer });
  }

  // ----- cancelling -----
  if (type === 'cancel' || (!type && ((CANCEL_RE.test(text) && !(GUEST_FIELDS.includes(draft.awaiting) && text.trim().split(/\s+/).length > 5)) || (draft.awaiting === 'confirm' && NO_RE.test(text) && !CHANGE_RE.test(text))))) {
    if (draft.status === 'placing') return { text: 'Your order is being placed right now — one moment, please.', checkout: { step: 'placing' } };
    Object.assign(draft, { status: 'cancelled', endedReason: 'customer', awaiting: '', prompt: null });
    await saveDraft(session, draft);
    return { text: `No problem — I've cancelled that. No order was placed for ${draft.productName}. Is there anything else I can help you find?`, checkout: { step: 'cancelled' } };
  }

  // ----- confirming -----
  const confirmWanted = type === 'confirm' || (!type && !strictConfirm && draft.awaiting === 'confirm' && CONFIRM_RE.test(text) && !CHANGE_RE.test(text));
  if (confirmWanted) {
    if (!user?._id && !guest) return advance({ session, draft, user, product });
    return confirm({ session, draft, user, version: type === 'confirm' ? action.value : undefined, placer });
  }

  // ----- changes and answers -----
  if (draft.status === 'placing') return { text: 'Your order is being placed right now — one moment, please.', checkout: { step: 'placing' } };
  const sizes = product?.sizes || [];
  const colors = product?.colors || [];
  // While the customer types a name or an address, only explicit words change the size / colour / quantity
  // ("House 2, Block L" is an address, not quantity 2 in size L)
  const freeForm = GUEST_FIELDS.includes(draft.awaiting) && !/\b(?:size|qty|quantity|colou?r|change)\b/i.test(text);
  // An unrelated question while an order waits ("do you have black suits in M?") never edits the draft:
  // a choice is taken from free text only when it was asked for, or the customer clearly asks for a change
  const question = /\?|^\s*(?:do|does|what|which|show|any|is|are|have|how|can you|could you|tell me)\b/i.test(text);
  const editing = !question && (CHANGE_RE.test(text) || /\b(?:size|qty|quantity|colou?r|make it|pieces?)\b/i.test(text));
  const allow = (field) => !freeForm && ((draft.awaiting === field && !question) || editing);
  let changed = false;
  let note = '';
  const reopen = () => {
    if (draft.status === 'confirming') draft.status = 'collecting';
    changed = true;
  };

  if (type === 'change') {
    if (action.value === 'size') { draft.size = ''; reopen(); }
    else if (action.value === 'color') { draft.color = ''; reopen(); }
    else if (action.value === 'quantity') { draft.quantity = 0; reopen(); }
    else if (action.value === 'address') { draft.addressSource = 'custom'; draft.address = { fullName: draft.address.fullName, phone: draft.address.phone, email: draft.address.email }; draft.address.street = ''; draft.address.city = ''; reopen(); }
  }
  if (type === 'size' || (!type && allow('size') && sizes.length)) {
    const s = type === 'size' ? (matchOption(sizes, action.value) || `__invalid__:${String(action.value).toUpperCase()}`) : parseSize(text, sizes, { bare: draft.awaiting === 'size' });
    if (s?.startsWith('__invalid__')) note = `Size ${s.split(':')[1]} isn't available for this piece — available sizes are ${sizes.join(', ')}.`;
    else if (s && s !== draft.size) { draft.size = s; reopen(); }
    else if (s) changed = true;
  }
  if (type === 'color' || (!type && allow('color') && colors.length > 1)) {
    const c = type === 'color' ? matchOption(colors, action.value) : parseColor(text, colors);
    if (type === 'color' && !c) note = `That colour isn't available — available colours are ${colors.join(', ')}.`;
    if (c && c !== draft.color) { draft.color = c; reopen(); }
    else if (c) changed = true;
  }
  if (type === 'quantity' || (!type && allow('quantity'))) {
    const q = type === 'quantity' ? Number.parseInt(action.value, 10) : parseQuantity(text, { bare: draft.awaiting === 'quantity' });
    if (q !== null && q !== undefined && !Number.isNaN(q)) {
      if (q < 1) note = 'The quantity must be at least 1.';
      else if (q !== draft.quantity) { draft.quantity = q; reopen(); }
      else changed = true;
    }
  }
  if (!type && CHANGE_RE.test(text) && !changed) {
    if (/\b(?:address|deliver(?:y)?|ship(?:ping)?|city|location)\b/i.test(text)) { draft.addressSource = 'custom'; draft.address = { fullName: draft.address.fullName, phone: draft.address.phone, email: draft.address.email }; reopen(); }
    else if (guest && /\be-?mail\b/i.test(text)) { draft.addressSource = 'custom'; draft.address.email = ''; reopen(); }
    else if (/\bname\b/i.test(text)) { draft.addressSource = 'custom'; draft.address.fullName = ''; reopen(); }
    else if (/\b(?:phone|mobile|number)\b/i.test(text) && !parseQuantity(text)) { draft.addressSource = 'custom'; draft.address.phone = ''; reopen(); }
    else if (/\bsize\b/i.test(text)) { draft.size = ''; reopen(); }
    else if (/\b(?:quantity|qty)\b/i.test(text)) { draft.quantity = 0; reopen(); }
    else if (/\bcolou?r\b/i.test(text)) { draft.color = ''; reopen(); }
  }
  if (type === 'use_saved' || (!type && draft.awaiting === 'use_saved')) {
    const yes = type === 'use_saved' ? action.value === 'yes' : CONFIRM_RE.test(text) && !CHANGE_RE.test(text);
    const no = type === 'use_saved' ? action.value === 'no' : NO_RE.test(text) || CHANGE_RE.test(text) || /\b(?:other|new) address\b/i.test(text);
    if (yes) { draft.addressSource = 'saved'; changed = true; }
    else if (no) {
      const saved = guest ? await guestDetails(user) : savedDetails(await loadAccount(user._id));
      const { errors, address } = checkAddress(saved);
      draft.addressSource = 'custom';
      draft.address = { fullName: errors.fullName ? '' : address.fullName, phone: errors.phone ? '' : address.phone, email: saved.email, street: '', city: '' };
      changed = true;
    }
  }
  const several = !type && freeForm ? parseDelivery(text) : {};
  if (several.phone && !changed) {
    const { errors, address } = checkAddress({ email: 'placeholder@example.com', ...draft.address, ...several });
    for (const f of Object.keys(several)) if (!errors[f] && (guest || f !== 'email')) draft.address[f] = address[f];
    changed = true;
  } else if (!type && GUEST_FIELDS.includes(draft.awaiting) && !changed && !/\?\s*$/.test(text)) { // (a question is not an address)
    const value = clean(text).slice(0, MAX_TEXT_FIELD + 1);
    const field = draft.awaiting;
    const attempt = { ...draft.address, email: draft.address.email || 'placeholder@example.com', [field]: value };
    const { errors, address } = checkAddress(attempt);
    if (errors[field]) note = `${errors[field]}.`;
    else { draft.address[field] = address[field]; changed = true; }
  }
  if (type === 'continue' || (!type && draft.awaiting === 'login' && /\b(?:continue|resume|go on|carry on|proceed|yes|ok(?:ay)?|done|logged in)\b/i.test(text))) changed = true;

  if (!changed && !note) return null; // not about the order: the assistant answers normally
  if (!changed && note) {
    return { text: `${note} ${draft.prompt?.step === 'size' || draft.awaiting === 'size' ? 'Which size would you like?' : ''}`.trim(), checkout: draft.prompt };
  }
  return advance({ session, draft, user, product, intro: note });
};

/** The pending question of an active draft, shown again under an unrelated answer. */
export const checkoutReminder = (session) => {
  const draft = draftOf(session);
  if (!ACTIVE.includes(draft.status) || !draft.prompt) return null;
  return { notice: `Your order for ${draft.productName} is still waiting — ${draft.status === 'confirming' ? 'confirm it or tell me what to change' : 'just answer the question above to continue'}.`, checkout: draft.prompt };
};

/** Ends an unfinished draft (e.g. when the customer asks for a person). Returns a line for the agent, or ''. */
export const endDraftForHandover = async (session) => {
  const draft = draftOf(await SupportSession.findById(session._id).lean());
  if (!['collecting', 'confirming'].includes(draft.status)) return '';
  const line = `Customer was ordering (not placed): ${draft.productName}${draft.size ? `, size ${draft.size}` : ''}${draft.color ? `, ${draft.color}` : ''}${draft.quantity ? `, qty ${draft.quantity}` : ''}${draft.quote?.total ? `, total ${fmt(draft.quote.total)}` : ''}.`;
  await SupportSession.updateOne({ _id: session._id, 'checkout.status': { $in: ['collecting', 'confirming'] } }, { $set: { 'checkout.status': 'cancelled', 'checkout.endedReason': 'handover', 'checkout.prompt': null, 'checkout.awaiting': '' } });
  return line;
};

