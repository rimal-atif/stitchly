// Phase G (AI Shopping Agent, Milestone 2) — cart management in the support chat + Roman Urdu understanding
//
// Part A: language unit checks (detectLanguage / normalize / intents) — no server needed.
// Part B runs a SECOND copy of the API (port 5060, this checkout's code) and talks to it over HTTP exactly like the
// website: JWT logins, the X-Support-Session token, button actions, and the website's own /api/cart. No Gemini key
// (rules + catalogue only) and no n8n URL (automation events are stored, never pushed — no e-mail can be sent).
// Part C runs the services in this process to inject failures: a hanging AI, a cart write failing, a handover
// during a pending cart action (Chatwoot points at a closed port: nothing is contacted).
//
// CONTROLLED DATA: "PG …" products and category, "@pg.test" customers created directly with the model. Their carts,
// chat sessions and automation events are removed at the end by exact ids; real products, orders and users are
// fingerprinted before and after. Outfit suggestions may include real catalogue pieces: they are only placed in the
// TEST customer's cart (deleted afterwards); real products are never modified.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { idsOf, removeTestEvents } from './lib/testEvents.mjs';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const PORT = 5071; // (5060/5061 are SIP ports that fetch refuses)
const B = `http://127.0.0.1:${PORT}/api`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => crypto.randomBytes(9).toString('base64url');
const tokens = [];

// ================= Part A: language =================
console.log('\n--- Part A: language understanding (unit)');
const lang = await import(new URL('../../services/supportLanguage.js', import.meta.url));
const cartSvc = await import(new URL('../../services/supportCartService.js', import.meta.url));
const { detectCartIntent, parseQuantityChange } = cartSvc;
const N = (t) => lang.normalize(t);
const I = (t, o = { hasCart: true }) => detectCartIntent(lang.detectLanguage(t) === 'en' ? t : N(t), o);

for (const [t, want] of [
  ['Ye suit add krdo', 'roman_ur'], ['Mera cart dikhao', 'roman_ur'], ['Do pieces chahiye', 'roman_ur'], ['Nahi, rehny do', 'roman_ur'],
  ['Mujhe this dress in medium size chahiye.', 'roman_ur'], ['Show me lawn suits under Rs 5,000', 'en'], ['Add this suit to my cart', 'en'],
  ['میرا کارٹ دکھاؤ', 'ur'], ['haan', 'roman_ur'], ['What is the return policy?', 'en'],
]) check(`language: "${t}" → ${want}`, lang.detectLanguage(t) === want, lang.detectLanguage(t));
check('language: a neutral reply ("M") keeps the conversation language', lang.replyLanguage('M', 'roman_ur') === 'roman_ur' && lang.replyLanguage('2', 'en') === 'en');

// intents: English, Roman Urdu (with spelling variants) and mixed
const intentCases = [
  ['Add this suit to my cart', 'add'], ['Ye dress cart mein add kar do', 'add'], ['Mujhe ye wala pasand hai, cart mein daal do', 'add'],
  ['Ye suit add krdo', 'add'], ['Isko cart mein daal do', 'add'], ['Do black suits add kar do', 'add'], ['Add the second recommended product', 'add'],
  ['Haan, add krdo', 'add'],
  ['Remove the black dress', 'remove'], ['Ye wala hata do', 'remove'], ['Cart se second item delete kar do', 'remove'], ['Black wala remove krdo', 'remove'],
  ['Mujhe ab ye suit nahi chahiye', 'remove'], ['Black wala nikal do', 'remove'],
  ['Make quantity 2', 'quantity'], ['Do pieces kar do', 'quantity'], ['Quantity barha do', 'quantity'], ['Sirf ek rakhna', 'quantity'],
  ['Iski quantity 3 kar do', 'quantity'], ['Do pieces chahiye', 'quantity'],
  ['Size medium krdo', 'variant'], ['Change the size to L', 'variant'], ['Iska colour maroon kar do', 'variant'],
  ['Show my cart', 'view'], ['Mere cart mein kya kya hai?', 'view'], ['Cart ka total batao', 'view'], ['Mera total kitna ban raha hai?', 'view'],
  ['How much do I need to pay?', 'view'], ['Mera cart dikhao', 'view'], ['Total kitna ban raha hai?', 'view'],
  ['Mujhe wedding ke liye 20 hazar ke andar complete outfit bana do', 'outfit'], ['15 hazar sy kam mein outfit bna do', 'outfit'],
  ['Delivery charges kitne hain?', 'delivery'], ['Order abhi nahi karna', 'not_now'], ['Please mera cart update krdo.', 'cart_update_vague'],
  ['Cart khali kar do', 'clear'], ['Empty my cart', 'clear'],
  ['Mujhe ye wala pasand hai', 'interest'],
];
for (const [t, want] of intentCases) check(`intent: "${t}" → ${want}`, I(t) === want, `${I(t)} (norm: ${N(t)})`);
for (const t of ['Ye acha hai', 'Sasta wala suggest kro', 'Koi aur dikhao', 'Mujhe ye pasand nahi aya', 'Ye available hai?', 'Is outfit ke sath matching accessories suggest karo.', 'Show me lawn suits under Rs 5,000', 'What fabrics do you have?']) {
  check(`no cart change for "${t}"`, !['add', 'remove', 'quantity', 'variant', 'clear'].includes(I(t)), String(I(t)));
}
check('spelling variants: krdo / kardo / kar do all mean "do it"', ['Ye suit add krdo', 'Ye suit add kardo', 'Ye suit add kar do'].every((t) => I(t) === 'add'));
check('spelling variants: chahiye / chaheye; nhi / nahi / nai', N('do pieces chaheye') === N('do pieces chahiye') && N('nhi') === 'no' && N('nai') === 'no' && N('nahi') === 'no');
check('spelling variants: mjhe / mujhe, sy / se', N('mjhe') === N('mujhe') && /under 15 thousand/.test(N('15 hazar sy kam')) && /under 15 thousand/.test(N('15 hazar se kam')));
check('budgets: "20 hazar ke andar" → under 20 thousand', /under 20 thousand/.test(N('20 hazar ke andar')));
check('quantity: "Iski quantity 3 kar do" → set 3', parseQuantityChange(N('Iski quantity 3 kar do'))?.set === 3);
check('quantity: "Do pieces chahiye" → set 2', parseQuantityChange(N('Do pieces chahiye'))?.set === 2);
check('quantity: "Sirf ek rakhna" → set 1', parseQuantityChange(N('Sirf ek rakhna'))?.set === 1);
check('quantity: "Quantity barha do" → +1', parseQuantityChange(N('Quantity barha do'))?.delta === 1);
check('confirm / cancel words: "haan" → yes, "nahi, rehny do" → cancel', /\byes\b/.test(N('haan')) && /\bcancel\b/.test(N('Nahi, rehny do')) && /\byes\b/.test(N('ji')) && /\bok\b/.test(N('theek hai')));
check('"Ye order kar do" reaches the Milestone 1 order flow', (await import(new URL('../../services/supportCheckoutService.js', import.meta.url))).isPlaceOrderRequest(N('Ye order kar do')));
check('replies in Roman Urdu use simple Roman Urdu', /add ho gaya/.test(lang.say('roman_ur', 'added', { qty: 1, name: 'X', total: 100 })) && /Added/.test(lang.say('en', 'added', { qty: 1, name: 'X', total: 100 })));

// ================= Part B: over HTTP =================
const call = async (method, url, { token, session, json } = {}) => {
  const init = { method, headers: {} };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (session) init.headers['X-Support-Session'] = session;
  if (json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  const r = await fetch(B + url, init);
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (data?.sessionToken) tokens.push(data.sessionToken);
  return { status: r.status, data, text };
};
const chat = (token) => {
  const c = { session: null, token, last: null };
  c.say = async (text, extra = {}) => {
    const r = await call('POST', '/support/messages', { token: c.token, session: c.session, json: { text, ...extra, clientId: extra.clientId || cid() } });
    if (r.data?.sessionToken) c.session = r.data.sessionToken;
    c.last = r;
    return r;
  };
  c.act = (type, value, label = `${type} ${value ?? ''}`.trim(), extra = {}) => c.say(label, { ...extra, action: { type, value: value === undefined ? '' : String(value) } });
  c.ai = () => [...(c.last?.data?.messages || [])].reverse().find((m) => m.role === 'ai');
  c.card = () => c.ai()?.cart;
  return c;
};

const api = spawn(process.execPath, ['server.js'], {
  cwd: SERVER,
  env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '', SUPPORT_MESSAGE_RATE_LIMIT: '600', SUPPORT_ORDER_RATE_LIMIT: '50' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (d) => { apiLog += d; });
api.stderr.on('data', (d) => { apiLog += d; });
let apiUp = false;
for (let i = 0; i < 180 && !apiUp; i++) {
  try { apiUp = (await fetch(`${B}/health`)).ok; } catch { /* starting */ }
  if (!apiUp) await sleep(500);
}
check('second API started', apiUp);

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const { default: Category } = await import(new URL('../../models/Category.js', import.meta.url));
const { default: Product } = await import(new URL('../../models/Product.js', import.meta.url));
const { default: Cart } = await import(new URL('../../models/Cart.js', import.meta.url));
const { default: SupportSession } = await import(new URL('../../models/SupportSession.js', import.meta.url));

const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');
const testUserIds = () => idsOf(db, 'users', { email: /@pg\.test$/ });
const cleanup = async () => {
  const userIds = await testUserIds();
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^PG / }) });
  const sessions = await db.collection('supportsessions').find({ $or: [{ tokenHash: { $in: tokens.map(hashOf) } }, { user: { $in: oids } }] }).project({ _id: 1 }).toArray();
  await db.collection('supportmessages').deleteMany({ session: { $in: sessions.map((s) => s._id) } });
  await db.collection('supportsessions').deleteMany({ _id: { $in: sessions.map((s) => s._id) } });
  await db.collection('orders').deleteMany({ customer: { $in: oids } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^PG / });
  await db.collection('categories').deleteMany({ name: /^PG / });
  await db.collection('users').deleteMany({ email: /@pg\.test$/ });
};
await cleanup();

const fingerprint = async () => {
  const userIds = (await testUserIds()).map((id) => new mongoose.Types.ObjectId(id));
  const parts = await Promise.all([
    db.collection('products').find({ name: { $not: /^PG / } }, { projection: { name: 1, price: 1, salePrice: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('orders').find({ customer: { $nin: userIds } }, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('users').find({ email: { $not: /@pg\.test$/ } }, { projection: { email: 1, phone: 1, address: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('carts').find({ customer: { $nin: userIds } }, { projection: { customer: 1, items: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  ]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
};
const before = await fingerprint();
const realOrdersBefore = await db.collection('orders').countDocuments();
const PRIVATE = /"(__v|tokenHash|customer|user|productIds|itemIds|placingAt)"\s*:/;

try {
console.log('\n--- Part B: setup');
const cat = await Category.create({ name: 'PG Visible', isActive: true });
const mk = (f) => Product.create({ description: 'PG test item for the chat cart tests.', productType: 'Clothing', category: cat._id, isActive: true, fabric: 'Lawn', ...f });
const G1 = await mk({ name: 'PG Zarnab Black Lawn Suit', colors: ['Black', 'Maroon'], sizes: ['S', 'M', 'L'], price: 4200, stock: 8, images: ['/uploads/pg-test.jpg'] });
const G2 = await mk({ name: 'PG Meher Black Dress', colors: ['Black'], sizes: ['M', 'L'], price: 6000, stock: 2 });
const G3 = await mk({ name: 'PG Noor Dupatta', productType: 'Accessories', colors: [], sizes: [], price: 1500, salePrice: 1200, stock: 5 });
const pw = 'Tst-' + crypto.randomBytes(8).toString('hex');
const ua = await User.create({ name: 'PG Ayesha', email: 'ayesha@pg.test', password: pw, role: 'customer', phone: '0300 1112233', address: { street: 'House 1, PG Town', city: 'Lahore' } });
const ub = await User.create({ name: 'PG Bilal', email: 'bilal@pg.test', password: pw, role: 'customer' });
const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TA = tokenFor(ua), TB = tokenFor(ub);
const webCart = async (t = TA) => (await call('GET', '/cart', { token: t })).data;
const lines = async (u = ua) => ((await Cart.findOne({ customer: u._id }).lean())?.items || []);
const lineOf = async (p, u = ua) => (await lines(u)).find((l) => String(l.product) === String(p._id));

// ---------- guests ----------
console.log('\n--- guests');
const guest = chat(null);
await guest.say('Ye suit add krdo', { productId: String(G1._id) });
check('guest: asked to log in (Roman Urdu), nothing stored', guest.ai()?.loginRequired === true && /login/i.test(guest.ai()?.text) && /karne|kar lein/.test(guest.ai()?.text));
await guest.say('Mera cart dikhao');
check('guest: "Mera cart dikhao" → login explained', guest.ai()?.loginRequired === true);

// ---------- add (Roman Urdu) ----------
console.log('\n--- add, quantity, variant, remove (Roman Urdu + English)');
const A = chat(TA);
await A.say('Ye suit add krdo', { productId: String(G1._id) });
check('"Ye suit add krdo" on a product page → asks the size (Roman Urdu), nothing added yet', A.card()?.step === 'size' && /size/i.test(A.ai().text) && /select kar dein|bata dein/.test(A.ai().text) && (await lines()).length === 0, A.ai()?.text);
check('…size options are the product\'s own', JSON.stringify(A.card()?.options) === JSON.stringify(['S', 'M', 'L']));
await A.say('M');
check('"M" → asks the colour (two colours)', A.card()?.step === 'color' && JSON.stringify(A.card()?.options) === JSON.stringify(['Black', 'Maroon']));
await A.say('black');
let l1 = await lineOf(G1);
check('"black" → added to the REAL cart: 1 × G1, M, Black', l1?.size === 'M' && l1?.color === 'Black' && l1?.quantity === 1, JSON.stringify(l1));
check('…reply confirms in Roman Urdu with the backend total', /add ho gaya/.test(A.ai().text) && /Rs 4,450/.test(A.ai().text), A.ai().text);
check('…message marks the cart as changed (website refreshes its bag)', A.ai().cartChanged === true && A.card()?.step === 'cart');
let w = await webCart();
check('website /api/cart shows the same line at once', w.items?.length === 1 && w.items[0].product.name === G1.name && w.items[0].quantity === 1 && w.summary.total === 4450);
check('chat cart card has image, size, colour, qty, unit price, line total, delivery and total', (() => { const c = A.card(); const it = c?.items?.[0]; return it?.product?.image && it.size === 'M' && it.color === 'Black' && it.quantity === 1 && it.unitPrice === 4200 && it.lineTotal === 4200 && c.deliveryFee === 250 && c.total === 4450; })(), JSON.stringify(A.card()));
check('no private ids in the chat response (cart line ids, customer)', !PRIVATE.test(JSON.stringify(A.last.data.messages)) && !JSON.stringify(A.card()).includes(String(l1._id)));

await A.say('Iski quantity 3 kar do');
check('"Iski quantity 3 kar do" → quantity 3', (await lineOf(G1))?.quantity === 3 && /quantity ab 3/.test(A.ai().text), A.ai()?.text);
await A.say('Quantity barha do');
check('"Quantity barha do" → 4', (await lineOf(G1))?.quantity === 4);
await A.say('Sirf ek rakhna');
check('"Sirf ek rakhna" → 1', (await lineOf(G1))?.quantity === 1);
await A.say('Do pieces chahiye');
check('"Do pieces chahiye" → 2', (await lineOf(G1))?.quantity === 2, A.ai()?.text);
await A.say('Make quantity 9');
check('quantity over stock (9 > 8) → refused with the stock limit, unchanged', (await lineOf(G1))?.quantity === 2 && /8/.test(A.ai().text), A.ai()?.text);
await A.say('Size large krdo');
l1 = await lineOf(G1);
check('"Size large krdo" → size L (same line)', l1?.size === 'L' && l1?.quantity === 2, JSON.stringify(l1));
await A.say('size XXL kar do');
check('unavailable size → options shown, never substituted', (await lineOf(G1))?.size === 'L' && /S, M, L/.test(A.ai().text), A.ai()?.text);
await A.say('Iska colour maroon kar do');
check('"Iska colour maroon kar do" → Maroon', (await lineOf(G1))?.color === 'Maroon', A.ai()?.text);
await A.say('Change the colour to green');
check('unavailable colour (green) → options listed, unchanged', (await lineOf(G1))?.color === 'Maroon' && /Black, Maroon/.test(A.ai().text), A.ai()?.text);

// English add with a button (the "Add to cart" button on a product card)
await A.act('cart_add_product', String(G2._id), 'Add to cart');
check('"Add to cart" button → asks the size of the dress', A.card()?.step === 'size' && JSON.stringify(A.card()?.options) === JSON.stringify(['M', 'L']));
await A.act('cart_size', 'L', 'L');
check('size button → added (only colour chosen automatically), English reply', (await lineOf(G2))?.size === 'L' && /Added 1 × PG Meher Black Dress/.test(A.ai().text), A.ai()?.text);
await A.say('Change the colour of the dress to black');
// two items now: G1 Maroon L ×2, G2 Black L ×1

// ambiguous remove: set G1 back to Black so "the black one" matches two lines
await A.say('Make the PG Zarnab suit colour black');
await A.say('Remove the black one');
check('"Remove the black one" with two black items → asks which (no removal)', A.card()?.step === 'pick' && A.card()?.options?.length === 2 && (await lines()).length === 2, JSON.stringify(A.card()));
const pickIdx = A.card().options.findIndex((o) => /Meher/.test(o.label));
await A.act('cart_pick', String(pickIdx), 'that one');
check('pick → only the dress removed', !(await lineOf(G2)) && Boolean(await lineOf(G1)), A.ai()?.text);
await A.act('cart_pick', String(pickIdx), 'that one');
check('the old "pick" button again → nothing else removed', Boolean(await lineOf(G1)));

// view / totals
await A.say('Mera cart dikhao');
w = await webCart();
check('"Mera cart dikhao" → cart card with the same total as the website', A.card()?.step === 'cart' && A.card()?.total === w.summary.total && A.card()?.items?.length === w.items.length);
await A.say('Total kitna ban raha hai?');
check('"Total kitna ban raha hai?" → total from the backend', new RegExp(`Rs ${w.summary.total.toLocaleString('en-PK')}`).test(A.ai().text), A.ai()?.text);
await A.say('How much do I need to pay?');
check('"How much do I need to pay?" → English total', /Total Rs/.test(A.ai().text) && A.card()?.total === w.summary.total);
await A.say('Delivery charges kitne hain?');
check('"Delivery charges kitne hain?" → Rs 250 / free above Rs 10,000 (from settings)', /Rs 250/.test(A.ai().text) && /10,000/.test(A.ai().text));
await A.say('Please mera cart update krdo.');
check('vague "mera cart update krdo" → shows the cart and asks what to change', A.card()?.step === 'cart' && /change karna/.test(A.ai().text));

// interest is not an add; confirmations
console.log('\n--- interest, confirmations, cancel, expiry');
const before1 = JSON.stringify(await lines());
await A.say('Ye acha hai', { productId: String(G2._id) });
check('"Ye acha hai" → nothing added', JSON.stringify(await lines()) === before1);
await A.say('Mujhe ye wala pasand hai', { productId: String(G2._id) });
check('"Mujhe ye wala pasand hai" → offers to add, nothing added', A.card()?.step === 'interest' && JSON.stringify(await lines()) === before1);
await A.say('Nahi, rehny do');
check('"Nahi, rehny do" → cancelled, nothing added', /kuch change nahi/.test(A.ai().text) && JSON.stringify(await lines()) === before1, A.ai()?.text);
await A.say('haan');
check('"haan" with nothing pending → never adds anything', JSON.stringify(await lines()) === before1);
await A.say('Mujhe ye wala pasand hai', { productId: String(G2._id) });
await SupportSession.updateOne({ tokenHash: hashOf(A.session) }, { $set: { 'cartAction.expiresAt': new Date(Date.now() - 1000) } });
await A.say('haan');
check('"haan" for an EXPIRED offer → expired message, nothing added', /purani|expired/i.test(A.ai().text) && JSON.stringify(await lines()) === before1, A.ai()?.text);
await A.say('Mujhe ye wala pasand hai', { productId: String(G2._id) });
await A.say('Haan, add krdo');
check('"Haan, add krdo" after the offer → asks the size (2 sizes)', A.card()?.step === 'size');
await A.say('Order abhi nahi karna');
check('"Order abhi nahi karna" → no checkout started, no order', /order start nahi/.test(A.ai().text) && (await db.collection('orders').countDocuments({ customer: ua._id })) === 0, A.ai()?.text);
await A.say('M');
check('…a size given later (the question expired by the new request) does not add silently', !(await lineOf(G2)));

// clear cart: always confirmed
await A.say('Cart khali kar do');
const vClear = A.card()?.version;
check('"Cart khali kar do" → asks for confirmation, nothing removed', A.card()?.step === 'confirm_clear' && (await lines()).length === 1);
await A.say('nahi');
check('"nahi" → cancelled, cart kept', (await lines()).length === 1);
await A.act('cart_confirm', String(vClear), 'Yes, empty my cart');
check('the old confirmation button after a cancel → nothing removed', (await lines()).length === 1);
await A.say('Empty my cart');
const vClear2 = A.card()?.version;
await A.act('cart_confirm', String(vClear2 + 5), 'Yes');
check('confirmation with a wrong version → refused', (await lines()).length === 1);
const [c1, c2] = await Promise.all([A.act('cart_confirm', String(vClear2), 'Yes'), A.act('cart_confirm', String(vClear2), 'Yes')]);
check('confirmed (double click) → cart emptied once, no error', (await lines()).length === 0 && c1.status === 200 && c2.status === 200);
w = await webCart();
check('website cart empty too', w.items.length === 0);

// ---------- website ↔ chat ----------
console.log('\n--- website and chat on the same cart');
let r = await call('POST', '/cart', { token: TA, json: { productId: String(G3._id), quantity: 1 } });
check('website add (dupatta) still works (201)', r.status === 201 && r.data?.message === 'PG Noor Dupatta added to your bag');
await A.say('Show my cart');
check('chat shows the item added on the website (sale price)', A.card()?.items?.some((i) => i.product.name === G3.name && i.unitPrice === 1200));
const snap = A.card().snapshot;
const idx = A.card().items.findIndex((i) => i.product.name === G3.name);
await A.act('cart_inc', `${snap}:${idx}`, '+');
check('cart card "+" → quantity 2 (website sees it)', (await webCart()).items.find((i) => i.product.name === G3.name)?.quantity === 2);
await A.act('cart_inc', `${snap}:${idx}`, '+');
check('the same old card button again → stale, not applied twice', (await lineOf(G3))?.quantity === 2);
const snap2 = A.card().snapshot;
await A.act('cart_remove', `${snap2}:0`, 'Remove');
check('cart card "Remove" → removed on the website too', (await webCart()).items.length === 0);
r = await call('POST', '/support/messages', { token: TA, session: A.session, json: { text: 'x', clientId: cid(), action: { type: 'cart_remove', value: 'abc' } } });
check('malformed button value → 400', r.status === 400);
r = await call('POST', '/support/messages', { token: TA, session: A.session, json: { text: 'x', clientId: cid(), action: { type: 'cart_add_product', value: 'not-an-id' } } });
check('invalid product id → 400', r.status === 400);
await A.act('cart_add_product', new mongoose.Types.ObjectId().toString(), 'Add');
check('unknown product → "no longer available", nothing added', /no longer available|available nahi/.test(A.ai().text) && (await lines()).length === 0);

// website rules unchanged
r = await call('POST', '/cart', { token: TA, json: { productId: String(G2._id), size: 'XL', quantity: 1 } });
check('website: invalid size → 400 with the old message', r.status === 400 && r.data?.message === 'This size is not available' && r.data?.errors?.size === 'Please select a size', JSON.stringify(r.data));
r = await call('POST', '/cart', { token: TA, json: { productId: String(G2._id), size: 'M', quantity: 5 } });
check('website: over stock → 400, internal codes not exposed', r.status === 400 && !/STOCK_LIMIT|canAdd/.test(r.text), r.text);

// duplicate message (same clientId) → one change
const dupId = cid();
await Promise.all([A.say('Add to cart', { clientId: dupId, action: { type: 'cart_add_product', value: String(G3._id) } }), A.say('Add to cart', { clientId: dupId, action: { type: 'cart_add_product', value: String(G3._id) } })]);
check('the same message twice (same clientId, concurrent) → added once', (await lineOf(G3))?.quantity === 1, JSON.stringify(await lineOf(G3)));
// simultaneous website + chat updates
await Promise.all([
  call('POST', '/cart', { token: TA, json: { productId: String(G3._id), quantity: 1 } }),
  A.say('Add to cart', { action: { type: 'cart_add_product', value: String(G3._id) } }),
  call('POST', '/cart', { token: TA, json: { productId: String(G3._id), quantity: 1 } }),
]);
const g3 = await lineOf(G3);
check('simultaneous website + chat adds → every add counted once, one line (4)', g3?.quantity === 4 && (await lines()).filter((l) => String(l.product) === String(G3._id)).length === 1, JSON.stringify(g3));

// ---------- cross-customer ----------
console.log('\n--- other customers');
const Bc = chat(TB);
r = await call('POST', '/support/messages', { token: TB, session: A.session, json: { text: 'Mera cart dikhao', clientId: cid() } });
check('customer B cannot use A\'s chat (403)', r.status === 403);
await Bc.say('Mera cart dikhao');
check('B sees B\'s own (empty) cart, never A\'s', !JSON.stringify(Bc.last.data).includes('PG Noor') && /khali/.test(Bc.ai().text));
await Bc.act('cart_remove', `${A.card()?.snapshot || 1}:0`, 'Remove');
check('B pressing a cart button with A\'s card numbers → nothing removed from A', (await lineOf(G3))?.quantity === 4);
await Bc.say('Cart khali kar do');
check('B "clear" with an empty cart → nothing to clear; A untouched', (await lineOf(G3))?.quantity === 4);

// ---------- product changes during a pending action ----------
console.log('\n--- product changes while an action is pending');
await A.say('Add to cart', { action: { type: 'cart_add_product', value: String(G2._id) } });
await Product.updateOne({ _id: G2._id }, { $set: { isActive: false } });
await A.say('M');
check('product deactivated while the size was asked → not added, honest reply', !(await lineOf(G2)) && /no longer available|available nahi/.test(A.ai().text), A.ai()?.text);
await Product.updateOne({ _id: G2._id }, { $set: { isActive: true } });
await A.say('Add to cart', { action: { type: 'cart_add_product', value: String(G1._id) } });
await Product.updateOne({ _id: G1._id }, { $set: { price: 4500 } });
await A.say('S');
await A.say('Black');
w = await webCart();
check('price changed while pending → the LIVE price is used (Rs 4,500)', w.items.find((i) => i.product.name === G1.name)?.unitPrice === 4500, JSON.stringify(w.items.map((i) => [i.product.name, i.unitPrice])));
await Product.updateOne({ _id: G1._id }, { $set: { price: 4200 } });
await A.say('Add to cart', { action: { type: 'cart_add_product', value: String(G2._id) } });
await Product.updateOne({ _id: G2._id }, { $set: { stock: 0 } });
await A.say('M');
check('stock gone while pending → not added, sold-out reply', !(await lineOf(G2)) && /sold out/i.test(A.ai().text), A.ai()?.text);
await Product.updateOne({ _id: G2._id }, { $set: { stock: 2 } });

// ---------- outfit ----------
console.log('\n--- budget outfit (AI off → catalogue outfit)');
const linesBeforeOutfit = JSON.stringify(await lines());
await A.say('Mujhe wedding ke liye 20 hazar ke andar complete outfit bana do');
let oc = A.card();
const outfitOk = oc?.step === 'outfit';
check('"wedding ke liye 20 hazar ke andar complete outfit" → outfit card or honest "nothing fits"', outfitOk || /nahi ban saka/.test(A.ai().text), A.ai()?.text);
check('…nothing added before approval', JSON.stringify(await lines()) === linesBeforeOutfit);
if (outfitOk) {
  check('…real active pieces, total within Rs 20,000, breakdown shown', oc.total <= 20000 && oc.items.length >= 1 && oc.items.every((i) => i.product?.name && i.price > 0) && oc.remaining === 20000 - oc.total);
  check('…reply in Roman Urdu with a question before adding', /add kar dun\?/.test(A.ai().text));
  const ids = oc.items.map((i) => String(i.product._id));
  const live = await Product.find({ _id: { $in: ids } }).lean();
  check('…every piece is active, in stock, at its live price', live.length === ids.length && live.every((p) => p.isActive && p.stock > 0));
  await A.say('haan');
  for (let i = 0; i < 8 && ['size', 'color'].includes(A.card()?.step); i++) await A.act(A.card().step === 'size' ? 'cart_size' : 'cart_color', A.card().options[0], A.card().options[0]);
  check('…sizes/colours chosen per piece, then a final summary', A.card()?.step === 'outfit_final', JSON.stringify(A.card()));
  check('…still nothing added before the final approval', JSON.stringify(await lines()) === linesBeforeOutfit);
  const vFinal = A.card().version;
  await A.act('cart_confirm', String(vFinal), 'Add complete outfit');
  const after = await lines();
  check('…approved → every piece added at once', ids.every((id) => after.some((l) => String(l.product) === id)), A.ai()?.text);
  await A.act('cart_confirm', String(vFinal), 'Add complete outfit');
  check('…approving again → nothing added twice', (await lines()).length === after.length && JSON.stringify(await lines()) === JSON.stringify(after));
  for (const id of ids) { const l = after.find((x) => String(x.product) === id); if (l) await call('DELETE', `/cart/${l._id}`, { token: TA }); }
}
await A.say('Ek complete outfit bana do');
check('outfit without a budget → asks the budget', /budget/.test(A.ai().text) && !A.card());
await A.say('500');
check('Rs 500 budget → honest result (no outfit over budget)', (A.card()?.step === 'outfit' && A.card().total <= 500) || /nahi ban saka|couldn't put together/.test(A.ai().text), A.ai()?.text);

// outfit price changed between suggestion and approval (simulated on the pending action, real products untouched)
await A.say('Party ke liye 15 hazar ke andar outfit bana do');
if (A.card()?.step === 'outfit') {
  const s = await SupportSession.findOne({ tokenHash: hashOf(A.session) }).lean();
  const items = s.cartAction.items.map((it, n) => (n === 0 ? { ...it, price: it.price + 1 } : it));
  await SupportSession.updateOne({ _id: s._id }, { $set: { 'cartAction.items': items, 'cartAction.kind': 'outfit_final', 'cartAction.awaiting': 'confirm' } });
  const n0 = (await lines()).length;
  await A.act('cart_confirm', String(s.cartAction.version), 'Add');
  check('outfit price changed since it was shown → nothing added, updated summary shown', (await lines()).length === n0 && /change/.test(A.ai().text), A.ai()?.text);
  await A.say('nahi');
} else check('outfit price change test skipped (no outfit for this budget)', true);

// ---------- Milestone 1 still works ----------
console.log('\n--- Milestone 1 ordering unchanged');
await A.say('I want to order this', { productId: String(G1._id) });
check('"I want to order this" → Milestone 1 checkout (size step)', A.ai()?.checkout?.step === 'size', JSON.stringify(A.ai()?.checkout));
await A.say('M');
check('"M" answers the ORDER (not the cart)', A.ai()?.checkout?.step === 'color');
await A.say('Mera cart dikhao');
check('"Mera cart dikhao" during ordering → cart shown, order kept', A.card()?.step === 'cart');
await A.say('Black');
check('ordering continues after the cart question', ['quantity', 'use_saved', 'summary'].includes(A.ai()?.checkout?.step), JSON.stringify(A.ai()?.checkout));
await A.say('Nahi, rehny do');
check('"Nahi, rehny do" → order draft cancelled, no order', A.ai()?.checkout?.step === 'cancelled' && (await db.collection('orders').countDocuments({ customer: ua._id })) === 0, A.ai()?.text);
await A.say('Ye order kar do', { productId: String(G3._id) });
check('"Ye order kar do" → Milestone 1 checkout in Roman Urdu', Boolean(A.ai()?.checkout?.step) && /Kitne pieces|kis naam|saved delivery|deliver karun|order summary|Aap ka/i.test(A.ai().text), A.ai()?.text);
await A.say('cancel');
check('no order was placed by any of the above', (await db.collection('orders').countDocuments({ customer: ua._id })) === 0);

// ---------- switching conversations ----------
console.log('\n--- switching conversations');
await A.say('Cart khali kar do');
check('conversation 1: clear pending', A.card()?.step === 'confirm_clear');
const A2 = chat(TA);
await A2.say('haan');
check('"haan" in ANOTHER conversation does not confirm conversation 1\'s clear', (await lines()).length > 0);
await A.say('nahi');

// ================= Part C: in-process failures =================
console.log('\n--- Part C: AI timeout, cart write failure, handover (in-process)');
process.env.GEMINI_API_KEY = '';
process.env.N8N_WEBHOOK_BASE_URL = '';
process.env.CHATWOOT_BASE_URL = 'http://127.0.0.1:1';
process.env.CHATWOOT_ACCOUNT_ID = '1';
process.env.CHATWOOT_CHAT_INBOX_ID = '3';
process.env.CHATWOOT_CHAT_INBOX_IDENTIFIER = 'pg-chat-inbox';
process.env.CHATWOOT_BOT_TOKEN = 'pg-bot';
process.env.CHATWOOT_WEBHOOK_SECRET = 'pg-secret-' + crypto.randomBytes(8).toString('hex');
const support = await import(new URL('../../services/supportService.js', import.meta.url));
const userB = await User.findById(ub._id);
let tokC = null;
const sayC = async (text, extra = {}) => {
  const res = await support.handleCustomerMessage({ token: tokC, user: userB, body: { text, clientId: cid(), ...extra }, ...(extra.opts || {}) });
  if (res.sessionToken) { tokC = res.sessionToken; tokens.push(tokC); }
  return res;
};
const lastAi = (res) => [...res.messages].reverse().find((m) => m.role === 'ai');
const hanging = () => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 50));

let res = await sayC('Mera cart dikhao', { opts: { provider: hanging } });
check('Gemini timeout: cart questions still answered (rules, no AI)', /khali/.test(lastAi(res).text));
res = await sayC('Lawn suits dikhao', { opts: { provider: hanging } });
check('Gemini timeout on a product question → catalogue answer, cart unchanged', Boolean(lastAi(res)?.text) && (await lines(ub)).length === 0);
res = await sayC('Party ke liye 15 hazar ke andar outfit bana do', { opts: { outfitProvider: hanging } });
check('stylist (Gemini) timeout → catalogue outfit with a notice, or an honest "none"', Boolean(lastAi(res)?.cart?.notice || /busy|nahi ban saka/.test(lastAi(res).text)), lastAi(res)?.text);
await sayC('nahi');

// cart write failure (database problem): nothing changed, honest message
const origSave = Cart.prototype.save;
Cart.prototype.save = async function failingSave() { throw new Error('connection reset'); };
res = await sayC('Add to cart', { action: { type: 'cart_add_product', value: String(G3._id) } });
Cart.prototype.save = origSave;
check('database error while adding → "couldn\'t update", nothing added', /technical|couldn't update/i.test(lastAi(res).text) && !lastAi(res).cartChanged && (await lines(ub)).length === 0, lastAi(res)?.text);
res = await sayC('Add to cart', { action: { type: 'cart_add_product', value: String(G3._id) } });
check('retry after the failure → added once', (await lineOf(G3, ub))?.quantity === 1);

// Gemini-recognised cart intent is only a hint: the server re-checks it
const aiAdd = async () => ({ data: { answer: 'Main ne add kar diya!', productRefs: [], intent: 'add_to_cart', productRef: 'P99' } });
res = await sayC('ise bhi le lo please', { opts: { provider: aiAdd } });
check('AI intent with an unknown product ref → no add, server asks which product', (await lineOf(G3, ub))?.quantity === 1 && !/add kar diya/.test(lastAi(res).text), lastAi(res)?.text);

// handover while a cart confirmation is pending
res = await sayC('Cart khali kar do');
check('C: clear pending', lastAi(res)?.cart?.step === 'confirm_clear');
const vC = lastAi(res).cart.version;
res = await support.requestHandover({ token: tokC, user: userB, body: { reason: 'question' } });
check('handover during a pending cart action → AI paused', ['handover_requested', 'human_active'].includes(res.state));
const sessC = await SupportSession.findOne({ tokenHash: hashOf(tokC) }).lean();
check('…the pending cart action is closed (never applied later)', sessC.cartAction?.status === 'closed' && sessC.cartAction?.endedReason === 'handover');
await SupportSession.updateOne({ _id: sessC._id }, { $set: { state: 'resolved' } });
res = await sayC('Yes', { action: { type: 'cart_confirm', value: String(vC) } });
check('…confirming it after the handover → nothing cleared', (await lines(ub)).length === 1);

// "Sasta wala suggest kro" / "Koi aur dikhao": the earlier search, without the pieces already shown
const { answerQuestion } = await import(new URL('../../services/assistantService.js', import.meta.url));
const hist = [{ role: 'user', text: 'PG lawn suits dikhao' }, { role: 'assistant', text: 'Here you go.', productIds: [String(G1._id)] }];
const ask = (message) => answerQuestion({ message, history: hist }, { aiEnabled: false, lang: 'roman_ur', normalized: N(message), normalizer: N });
let ans = await ask('Sasta wala suggest kro');
// (A small catalogue may have none: then the closest pieces are shown, and each says that it misses the budget.)
check('"Sasta wala suggest kro" → only pieces cheaper than the one shown, never the same one', ans.products.every((p) => (p.price < 4200 || /budget/i.test(p.matchNote || '')) && String(p._id) !== String(G1._id)), JSON.stringify(ans.products.map((p) => [p.name, p.price])));
check('…catalogue reply in Roman Urdu', /mile|mila|nahi mila|dekhein/.test(ans.text), ans.text);
ans = await ask('Koi aur dikhao');
check('"Koi aur dikhao" → the piece already shown is not repeated', ans.products.length > 0 && ans.products.every((p) => String(p._id) !== String(G1._id)), JSON.stringify(ans.products.map((p) => p.name)));
ans = await ask('Mujhe ye pasand nahi aya');
check('"Mujhe ye pasand nahi aya" → other options, nothing added', ans.products.every((p) => String(p._id) !== String(G1._id)) && (await lines(ub)).length === 1);

check('no orders were created for the test customers', (await db.collection('orders').countDocuments({ customer: { $in: [ua._id, ub._id] } })) === 0);
check('real orders untouched (count)', (await db.collection('orders').countDocuments()) === realOrdersBefore);
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error:', err?.stack || err);
} finally {
  await cleanup();
  check('real products, orders, users and carts unchanged', (await fingerprint()) === before);
  const left = await Promise.all([
    db.collection('users').countDocuments({ email: /@pg\.test$/ }),
    db.collection('products').countDocuments({ name: /^PG / }),
    db.collection('supportsessions').countDocuments({ tokenHash: { $in: tokens.map(hashOf) } }),
  ]);
  check('test data removed', left.every((n) => n === 0), left.join(','));
  api.kill();
  await mongoose.disconnect();
  if (fail) console.log('\n--- API log (tail)\n' + apiLog.split('\n').slice(-25).join('\n'));
  console.log(`\nPhase G chat cart: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
