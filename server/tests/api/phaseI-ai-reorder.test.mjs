// Phase I (AI Shopping Agent, Milestone 4) — reorder from earlier purchases in the support chat
//
// Part A: language + intent unit checks (no server).
// Part B runs a SECOND copy of the API (port 5073, this checkout's code) and talks to it over HTTP like the website:
// JWT logins, the X-Support-Session token, button actions and the website's own /api/cart. No Gemini key, no n8n URL
// (events are only stored, never pushed — no e-mail can be sent), Chatwoot not configured.
// Part C runs the services in this process: simultaneous confirmations, expiry, handover, Gemini hint.
//
// CONTROLLED DATA: "RI …" products and categories, "@ri.test" customers and THEIR orders/carts, created here and
// removed at the end by exact ids (with automation events that refer to them by id). Real products, orders, users and
// carts are fingerprinted before and after.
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

const PORT = 5073;
const B = `http://127.0.0.1:${PORT}/api`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 400) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => crypto.randomBytes(9).toString('base64url');
const tokens = [];

// ================= Part A: language and intents =================
console.log('\n--- Part A: language and reorder intents (unit)');
const lang = await import(new URL('../../services/supportLanguage.js', import.meta.url));
const rs = await import(new URL('../../services/supportReorderService.js', import.meta.url));
const oas = await import(new URL('../../services/supportOrderActionService.js', import.meta.url));
const N = (t) => (lang.detectLanguage(t) === 'en' ? t : lang.normalize(t));
const D = (t) => rs.detectReorderIntent(N(t), t);
const cases = [
  ['Mujhe wohi suit dobara chahiye.', 'item'], ['Mera previous order repeat kar do.', 'order'], ['Pichli dafa wala black dress phir se order karna hai.', 'item'],
  ['Jo last time liya tha woh dobara add krdo.', 'item'], ['Mujhe apna last order repeat karna hai.', 'order'], ['Can I buy the same dress again?', 'item'],
  ['Reorder my previous purchase.', 'order'], ['Show me products I bought last time.', 'history'], ['Mujhe wohi size M wala suit chahiye.', 'item'],
  ['Last order mein jo 2 suits thay woh dobara chahiye.', 'item'], ['Maine pehle kya kya order kiya tha?', 'history'], ['Black wala dress jo last time liya tha woh chahiye.', 'item'],
  ['STL-261214-AB123 wala order dobara karna hai.', 'order'], ['Last order ka pehla product add kar do.', 'item'], ['Mujhe previous order wala large size dress chahiye.', 'item'],
  ['Repeat the blue outfit I purchased last month.', 'item'], ['Reorder my last purchase.', 'order'], ['Buy the same dress again.', 'item'], ['Show my previous purchases.', 'history'],
  ['Repeat my last order.', 'order'], ['Add the same black suit to my cart.', 'item'], ['Mera last order repeat kar do.', 'order'], ['Pichli dafa wala dress add krdo.', 'item'],
  ['Wohi black wala suit chahiye.', 'item'], ['Last order wala suit dobara add krdo.', 'item'], ['Same black dress cart mein daal do.', 'item'],
  ['Previous order ke products show kro.', 'history'], ['Wohi size M wala outfit chahiye.', 'item'], ['میرا پچھلا آرڈر دوبارہ کر دو', 'order'],
];
for (const [t, want] of cases) check(`intent: "${t}" → ${want}`, D(t)?.intent === want, `${JSON.stringify(D(t))} (norm: ${N(t)})`);
for (const t of ['Where is my order?', 'Cancel my order', 'Mera previous order dikhao', 'Mera last order dikhao', 'Add this suit to my cart', 'Show me red suits', 'Do you have the same in red?', 'I want to order this suit', 'Mera cart dikhao', 'Nahi rehny do', 'Haan ji', 'Order abhi nahi karna', 'I want a refund for my last order']) {
  check(`not a reorder: "${t}"`, D(t) === null, JSON.stringify(D(t)));
}
check('Milestone 3 still owns "Mera previous order dikhao" (tracking)', oas.detectOrderIntent(N('Mera previous order dikhao'), 'Mera previous order dikhao')?.intent === 'track');
check('ordinal: "Last order ka pehla product" → first line of the last order', D('Last order ka pehla product add kar do.')?.ordinal === 0 && D('Last order ka pehla product add kar do.')?.scope === 'last');
check('Roman Urdu normaliser: dobara/phir se → again, wohi → same, liya tha → bought, pichli dafa → last time',
  /\bagain\b/.test(N('dobara')) && /\bagain\b/.test(N('phir se')) && /\bsame\b/.test(N('wohi')) && /\bbought\b/.test(N('liya tha')) && /last time/.test(N('pichli dafa')));
check('"koi aur" still → another (Milestone 2)', N('Koi aur dikhao') === 'another show' && N('Iska koi aur option dikhao.').includes('another'));
check('reply texts in Roman Urdu: price change explained', /current price Rs 6,200 hai\. Last time aap ne Rs 5,500/.test(lang.say('roman_ur', 'reorderPriceChanged', { now: 6200, was: 5500 })));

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
  c.act = (type, value, label = `${type} ${value ?? ''}`.trim()) => c.say(label, { action: { type, value: value === undefined ? '' : String(value) } });
  c.ai = () => [...(c.last?.data?.messages || [])].reverse().find((m) => m.role === 'ai');
  c.ro = () => c.ai()?.reorder;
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
const { default: Order } = await import(new URL('../../models/Order.js', import.meta.url));
const { default: Cart } = await import(new URL('../../models/Cart.js', import.meta.url));
const { default: SupportSession } = await import(new URL('../../models/SupportSession.js', import.meta.url));

const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');
const testUserIds = () => idsOf(db, 'users', { email: /@ri\.test$/ });
const cleanup = async () => {
  const userIds = await testUserIds();
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^RI / }) });
  const sessions = await db.collection('supportsessions').find({ $or: [{ tokenHash: { $in: tokens.map(hashOf) } }, { user: { $in: oids } }] }).project({ _id: 1 }).toArray();
  await db.collection('supportmessages').deleteMany({ session: { $in: sessions.map((s) => s._id) } });
  await db.collection('supportsessions').deleteMany({ _id: { $in: sessions.map((s) => s._id) } });
  await db.collection('orders').deleteMany({ customer: { $in: oids } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^RI / });
  await db.collection('categories').deleteMany({ name: /^RI / });
  await db.collection('users').deleteMany({ email: /@ri\.test$/ });
};
await cleanup();

const fingerprint = async () => {
  const userIds = (await testUserIds()).map((id) => new mongoose.Types.ObjectId(id));
  const parts = await Promise.all([
    db.collection('products').find({ name: { $not: /^RI / } }, { projection: { name: 1, price: 1, salePrice: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('orders').find({ customer: { $nin: userIds } }, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, items: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('users').find({ email: { $not: /@ri\.test$/ } }, { projection: { email: 1, phone: 1, address: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('carts').find({ customer: { $nin: userIds } }, { projection: { customer: 1, items: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  ]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
};
const before = await fingerprint();
const realOrdersBefore = await db.collection('orders').countDocuments();
const PRIVATE = /"(__v|tokenHash|customer|user|productIds|orderId|productId)"\s*:/;

try {
console.log('\n--- Part B: setup');
const eastern = await Category.create({ name: 'RI Eastern', isActive: true });
const suits = await Category.create({ name: 'RI Suits', isActive: true, parentCategory: eastern._id });
const dresses = await Category.create({ name: 'RI Dresses', isActive: true, parentCategory: eastern._id });
const acc = await Category.create({ name: 'RI Accessories', isActive: true });
const mk = (f) => Product.create({ description: 'RI test item for the reorder tests.', productType: 'Clothing', isActive: true, fabric: 'Lawn', images: ['/uploads/ri.jpg'], ...f });
const R1 = await mk({ name: 'RI Zoya Black Lawn Suit', category: suits._id, sizes: ['S', 'M', 'L'], colors: ['Black', 'Ivory'], price: 4000, stock: 20 });
const R2 = await mk({ name: 'RI Mahi Black Silk Dress', category: dresses._id, sizes: ['M', 'L'], colors: ['Black'], price: 5000, stock: 10, fabric: 'Silk' });
const R3 = await mk({ name: 'RI Gul Ivory Dupatta', category: acc._id, productType: 'Accessories', sizes: [], colors: ['Ivory'], price: 1000, stock: 1, fabric: 'Chiffon' });
const R4 = await mk({ name: 'RI Rang Maroon Suit', category: suits._id, sizes: ['M'], colors: ['Maroon'], price: 4500, stock: 5, isActive: false });
const R5 = await mk({ name: 'RI Noor Navy Suit', category: suits._id, sizes: ['M'], colors: ['Navy'], price: 3800, stock: 0 });
const A1 = await mk({ name: 'RI Alt Maroon Lawn Suit', category: suits._id, sizes: ['M', 'L'], colors: ['Maroon'], price: 4400, stock: 6 });
const A2 = await mk({ name: 'RI Alt Rose Lawn Suit', category: suits._id, sizes: ['M'], colors: ['Rose'], price: 3200, stock: 6 });
const A3 = await mk({ name: 'RI Alt Ivory Dupatta', category: acc._id, productType: 'Accessories', sizes: [], colors: ['Ivory'], price: 1100, stock: 4, fabric: 'Chiffon' });
const AFAR = await mk({ name: 'RI Alt Bridal Suit', category: suits._id, sizes: ['M'], colors: ['Maroon'], price: 25000, stock: 3 });
const pw = 'Tst-' + crypto.randomBytes(8).toString('hex');
const ua = await User.create({ name: 'RI Sara', email: 'sara@ri.test', password: pw, role: 'customer' });
const ub = await User.create({ name: 'RI Ali', email: 'ali@ri.test', password: pw, role: 'customer' });
const ue = await User.create({ name: 'RI Empty', email: 'empty@ri.test', password: pw, role: 'customer' });
const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TA = tokenFor(ua), TB = tokenFor(ub), TE = tokenFor(ue);
let seq = 0;
const ln = (p, q, size, color, price = p.price) => ({ product: p._id, name: p.name, image: p.images[0], price, quantity: q, lineTotal: price * q, size, color });
const mkOrder = async (u, items, daysAgo, status = 'Delivered') => {
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const o = await Order.create({
    orderNumber: `STL-261214-RI${String(++seq).padStart(3, '0')}`, customer: u._id, items, subtotal, deliveryCharges: 250, totalAmount: subtotal + 250,
    paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: status,
    deliveryAddress: { fullName: u.name, phone: '03001234567', email: u.email, street: 'House 5, Street 2, RI Town', city: 'Lahore' },
  });
  await Order.collection.updateOne({ _id: o._id }, { $set: { createdAt: new Date(Date.now() - daysAgo * 864e5) } });
  return Order.findById(o._id).lean();
};
const oOld = await mkOrder(ua, [ln(R2, 1, 'M', 'Black', 5500), ln(R1, 1, 'XL', 'Black')], 40);
const oLast = await mkOrder(ua, [ln(R1, 2, 'M', 'Black'), ln(R3, 3, '', 'Ivory'), ln(R4, 1, 'M', 'Maroon'), ln(R5, 1, 'M', 'Navy')], 10);
const oCancelled = await mkOrder(ua, [ln(A2, 1, 'M', 'Rose')], 2, 'Cancelled');
const oB = await mkOrder(ub, [ln(R1, 1, 'S', 'Ivory')], 5);
const cartLines = async (u = ua) => ((await Cart.findOne({ customer: u._id }).lean())?.items || []);
const lineOf = async (p, size, u = ua) => (await cartLines(u)).find((l) => String(l.product) === String(p._id) && (size === undefined || l.size === size));
const eventsOf = (u) => db.collection('automationevents').countDocuments({ 'payload.customer.id': String(u._id) });
const ordersOf = (u) => db.collection('orders').countDocuments({ customer: u._id });

// ---------- guests and empty accounts ----------
console.log('\n--- guests, empty history');
const g = chat(null);
await g.say('Mera last order repeat kar do');
check('guest: reorder → log in first, no history', g.ai()?.loginRequired === true && /login/i.test(g.ai().text) && !g.ro(), g.ai()?.text);
await g.say('Show me products I bought last time');
check('guest: purchase history → log in first', g.ai()?.loginRequired === true && !g.ro());
const e = chat(TE);
await e.say('Reorder my last purchase');
check('empty history → honest "no purchases"', /couldn't find any earlier purchases/.test(e.ai()?.text) && !e.ro(), e.ai()?.text);

// ---------- purchase history ----------
console.log('\n--- purchase history');
const A = chat(TA);
await A.say('Maine pehle kya kya order kiya tha?');
let h = A.ro();
check('history (Roman Urdu): own non-cancelled orders, newest first', h?.step === 'history' && h.orders.length === 2 && h.orders[0].orderNumber === oLast.orderNumber && !h.orders.some((o) => o.orderNumber === oCancelled.orderNumber), JSON.stringify(h?.orders?.map((o) => o.orderNumber)));
const st = Object.fromEntries(h.orders[0].lines.map((l) => [l.name, l]));
check('history lines: name, image, size, colour, qty, paid price, current price', st[R1.name].size === 'M' && st[R1.name].color === 'Black' && st[R1.name].quantity === 2 && st[R1.name].originalPrice === 4000 && st[R1.name].currentPrice === 4000 && st[R1.name].image);
check('availability today: available / short / unavailable (inactive) / out of stock', st[R1.name].status === 'available' && st[R3.name].status === 'short' && st[R3.name].canAdd === 1 && st[R4.name].status === 'unavailable' && st[R5.name].status === 'out_of_stock', JSON.stringify(h.orders[0].lines.map((l) => [l.name, l.status])));
check('old order: size XL no longer offered → variant', h.orders[1].lines.find((l) => l.size === 'XL')?.status === 'variant');
check('Roman Urdu reply', /recent orders hain/.test(A.ai().text), A.ai().text);
check('no internal ids in the reply', !PRIVATE.test(JSON.stringify(A.ai())), JSON.stringify(A.ai()).slice(0, 300));
check('nothing added by showing history', (await cartLines()).length === 0);
const histList = h.list;

// ---------- whole order ----------
console.log('\n--- whole previous order');
await A.say('Mera last order repeat kar do');
let b = A.ro();
check('"Mera last order repeat kar do" → summary of the latest order, nothing added', b?.step === 'bulk' && b.orderNumber === oLast.orderNumber && b.addableCount === 1 && b.estimate === 8000 && (await cartLines()).length === 0, JSON.stringify(b));
check('every line handled separately: 1 available, 3 listed as not addable (short/inactive/out of stock)', b.lines.filter((l) => l.status !== 'available').length === 3 && b.hasShort === true);
check('asks for explicit confirmation (Roman Urdu)', /add kar dun\?/.test(A.ai().text), A.ai().text);
await A.say('Nahi rehny do');
check('"Nahi rehny do" → nothing added', /kuch add nahi kiya/.test(A.ai()?.text) && (await cartLines()).length === 0, A.ai()?.text);
await A.say('Haan ji');
check('"Haan ji" with nothing open → nothing added', (await cartLines()).length === 0);
await A.say('Repeat my last order');
b = A.ro();
await A.act('reorder_use_available', b.version, 'Use the available quantity');
b = A.ro();
check('"Use available quantity" → dupatta 1 instead of 3, now 2 pieces addable', b?.addableCount === 2 && b.lines.find((l) => l.name === R3.name)?.quantity === 1 && b.estimate === 9000, JSON.stringify(b));
// price changes between preview and confirmation
const r1doc = await Product.findById(R1._id); r1doc.price = 4200; await r1doc.save();
await A.act('reorder_confirm', b.version, 'Yes, add the available pieces');
check('price changed before confirming → nothing added, fresh summary with the new price', (await cartLines()).length === 0 && /changed since you saw the summary/.test(A.ai()?.text) && A.ro()?.estimate === 9400, A.ai()?.text);
const vOld = b.version;
b = A.ro();
await A.act('reorder_confirm', b.version, 'Yes, add the available pieces');
let l1 = await lineOf(R1, 'M'), l3 = await lineOf(R3);
check('confirmed → added to the REAL cart: suit M Black ×2, dupatta ×1', l1?.quantity === 2 && l1.color === 'Black' && l3?.quantity === 1 && (await cartLines()).length === 2, JSON.stringify(await cartLines()));
check('…reply says exactly what was added and what was not (inactive / out of stock)', /Added 3 pieces|3 piece bag mein add/.test(A.ai().text) && new RegExp(R4.name).test(A.ai().text) && new RegExp(R5.name).test(A.ai().text), A.ai().text);
check('…cart card with the real total, marked as changed; no order created', A.ai().cart?.step === 'cart' && A.ai().cart.total === 4200 * 2 + 1000 + 250 && A.ai().cartChanged === true && (await ordersOf(ua)) === 3, JSON.stringify(A.ai().cart?.total));
let w = (await call('GET', '/cart', { token: TA })).data;
check('website /api/cart shows the same lines (shared cart)', w.items?.length === 2 && w.summary.total === 9650, JSON.stringify(w?.summary));
await A.act('reorder_confirm', b.version, 'Yes, add the available pieces');
await A.act('reorder_confirm', vOld, 'Yes');
check('double click / old button → nothing added twice', (await lineOf(R1, 'M'))?.quantity === 2 && (await cartLines()).length === 2);
check('no automation events (adding to the cart is not an order)', (await eventsOf(ua)) === 0);

// ---------- one piece ----------
console.log('\n--- one piece');
await A.say('Black wala dress jo last time liya tha woh chahiye');
let it = A.ro();
check('"Black wala dress jo last time liya tha" → that dress from the history, with the historical details', it?.step === 'item' && it.product.name === R2.name && it.size === 'M' && it.color === 'Black' && it.quantity === 1, JSON.stringify(it));
check('price changed (paid Rs 5,500, now Rs 5,000) → explained in Roman Urdu, not added yet', /current price Rs 5,000 hai\. Last time aap ne Rs 5,500/.test(A.ai().text) && !(await lineOf(R2)), A.ai().text);
await A.say('Size L mein dobara chahiye');
it = A.ro();
check('"Size L mein dobara chahiye" → new preview size L (must be confirmed)', it?.size === 'L' && it.step === 'item' && !(await lineOf(R2)), JSON.stringify(it));
await A.say('Do pieces add krdo');
it = A.ro();
check('"Do pieces add krdo" → quantity 2 preview (new details are confirmed first)', it?.quantity === 2 && !(await lineOf(R2)), JSON.stringify(it));
await A.say('Haan ji');
check('"Haan ji" → dress L Black ×2 added at the CURRENT price', (await lineOf(R2, 'L'))?.quantity === 2 && /Rs 19,400/.test(A.ai()?.text) && A.ai().cart?.items?.some((i) => i.product.name === R2.name && i.unitPrice === 5000), A.ai()?.text);

await A.say('Wohi suit dobara chahiye');
let pk = A.ro();
check('"Wohi suit dobara chahiye" with several suits bought → asks which one (no guess)', pk?.step === 'pick' && pk.options.length >= 3 && !(await lineOf(R1, 'XL')), JSON.stringify(pk));
const pickZoyaXL = pk.options.findIndex((o) => /XL/.test(o.label));
await A.act('reorder_pick', pickZoyaXL, 'Zoya XL');
it = A.ro();
check('picked the XL suit → size XL no longer offered: explained, options shown, cannot add as is', it?.step === 'item' && it.status === 'variant' && it.sizes.includes('M') && /no longer offered in size XL|size XL mein ab available nahi/.test(A.ai().text), A.ai()?.text);
await A.act('reorder_confirm', it.version, 'Add');
check('confirming an unavailable variant → refused, nothing added', !(await lineOf(R1, 'XL')) && (await lineOf(R1, 'M'))?.quantity === 2, A.ai()?.text);
await A.act('reorder_set', 'size:XXL', 'XXL');
check('forged size (XXL) → still not addable', A.ro()?.status === 'variant' && !(await lineOf(R1, 'XXL')));
await A.act('reorder_set', 'size:M', 'Size M');
it = A.ro();
check('size M chosen → available; merges with the cart line already there', it?.status === 'available' && it.size === 'M');
await A.act('reorder_confirm', it.version, 'Add');
check('already in the cart → same line, quantity 2 → 3 (no duplicate line)', (await lineOf(R1, 'M'))?.quantity === 3 && (await cartLines()).filter((l) => String(l.product) === String(R1._id)).length === 1, JSON.stringify(await cartLines()));

await A.say('Last order ka pehla product add kar do');
it = A.ro();
check('"Last order ka pehla product add kar do" → first line of the latest order (suit M Black ×2)', it?.step === 'item' && it.product.name.startsWith('RI Zoya') && it.size === 'M' && it.historical.quantity === 2, JSON.stringify(it));
await A.act('reorder_set', 'qty:99', 'Quantity 99');
check('forged quantity 99 → refused', /between 1 and 10|1 se 10 tak/.test(A.ai()?.text) && (await lineOf(R1, 'M'))?.quantity === 3, A.ai()?.text);
await A.say('Abhi cart mein add nahi karna');
check('"Abhi cart mein add nahi karna" → nothing added', /nothing was added|kuch add nahi kiya/.test(A.ai()?.text) && (await lineOf(R1, 'M'))?.quantity === 3, A.ai()?.text);

// insufficient stock with the cart: only 1 dupatta exists and it is already in the cart
await A.act('reorder_item', `${histList}:0:1`, 'Reorder the dupatta');
check('dupatta: all stock already in the bag → out of stock, never added, similar option shown', !A.ro() && (await lineOf(R3))?.quantity === 1 && A.ai()?.products?.some((p) => p.name === A3.name) && !A.ai().products.some((p) => p.name === R3.name), A.ai()?.text);

// ---------- alternatives ----------
console.log('\n--- alternatives');
await A.act('reorder_item', `${histList}:0:2`, 'Reorder the maroon suit');
let names = (A.ai()?.products || []).map((p) => p.name);
check('inactive suit → explained, similar suits from the live catalogue (same category, near price)', /no longer available/.test(A.ai()?.text) && names.includes(A1.name) && names[0] === A1.name, `${A.ai()?.text} ${names}`);
check('…no unrelated or far-priced product (bridal Rs 25,000, the inactive one, sold-out ones)', !names.includes(AFAR.name) && !names.includes(R4.name) && !names.includes(R5.name), names.join(', '));
check('…alternatives are real products with current price and stock', (A.ai().products || []).every((p) => p.price > 0 && p.orderable === true));
check('…nothing was replaced automatically', !(await lineOf(A1)) && !(await lineOf(R4)));
await A.say('Iska koi aur option dikhao');
const names2 = (A.ai()?.products || []).map((p) => p.name);
check('"Iska koi aur option dikhao" → options already shown are not repeated', !names2.some((n) => names.includes(n)), `${A.ai()?.text} ${names2}`);
await A.act('reorder_item', `${histList}:0:2`, 'Reorder the maroon suit');
await A.say('Sasta wala dikhao');
const cheap = A.ai()?.products || [];
check('"Sasta wala dikhao" → only cheaper similar pieces (< Rs 4,500)', cheap.length > 0 && cheap.every((p) => p.price < 4500), JSON.stringify(cheap.map((p) => [p.name, p.price])));
await A.say('Add to cart', { action: { type: 'cart_add_product', value: String(A1._id) } });
check('selecting an alternative goes through the normal cart flow (asks the size first)', A.ai()?.cart?.step === 'size' && !(await lineOf(A1)), A.ai()?.text);
await A.say('nahi');

// ---------- specific order / cross-customer ----------
console.log('\n--- specific order, security');
await A.say(`${oOld.orderNumber} wala order dobara karna hai`);
check('specific own order by number → its summary', A.ro()?.step === 'bulk' && A.ro().orderNumber === oOld.orderNumber, A.ai()?.text);
await A.say('no');
await A.say(`${oB.orderNumber} wala order dobara karna hai`);
check('another customer\'s order number → not found, nothing revealed', /couldn't find order|nahi mila/.test(A.ai()?.text) && !A.ro(), A.ai()?.text);
const Bc = chat(TB);
await Bc.say('Mera last order repeat kar do');
check('customer B only sees their own order', Bc.ro()?.orderNumber === oB.orderNumber);
const vB = Bc.ro().version;
await Bc.say('x', { action: { type: 'reorder_confirm', value: String(vB) }, customer: String(ua._id), userId: String(ua._id) });
check('forged customer id in the body is ignored: B\'s reorder lands in B\'s cart only', (await lineOf(R1, 'S', ub))?.quantity === 1 && !(await lineOf(R1, 'S')));
const A2c = chat(TA);
await A.say('Repeat my last order');
const vA = A.ro().version;
await A2c.say('Yes', { action: { type: 'reorder_confirm', value: String(vA) } });
check('another conversation (same customer) cannot confirm this summary', /expired|no longer/i.test(A2c.ai()?.text) && (await lineOf(R1, 'M'))?.quantity === 3, A2c.ai()?.text);
await A.say('no');
for (const [type, value] of [['reorder_confirm', '$gt'], ['reorder_set', 'price:1'], ['reorder_item', '1:2'], ['reorder_set', 'qty:<script>']]) {
  const r = await call('POST', '/support/messages', { token: TA, session: A.session, json: { text: 'x', clientId: cid(), action: { type, value } } });
  check(`invalid action value rejected: ${type} "${value}"`, r.status === 400);
}
const forged = await call('POST', '/support/messages', { token: TA, session: A.session, json: { text: 'add', clientId: cid(), action: { type: 'cart_add_product', value: String(R4._id) } } });
check('forged product id (inactive product) → not added', !(await lineOf(R4)) && forged.status === 200);
await A.say('میرا پچھلا آرڈر دوبارہ کر دو');
check('Urdu script "میرا پچھلا آرڈر دوبارہ کر دو" → summary of the last order', A.ro()?.step === 'bulk' && A.ro().orderNumber === oLast.orderNumber, A.ai()?.text);
await A.say('no');
await A.say('Show me products I bought last time');
check('English history request → English reply', /most recent orders/.test(A.ai()?.text) && A.ro()?.step === 'history', A.ai()?.text);
check('real orders untouched so far (count)', (await db.collection('orders').countDocuments()) - (await db.collection('orders').countDocuments({ customer: { $in: [ua._id, ub._id, ue._id] } })) === realOrdersBefore);

// ================= Part C: in-process =================
console.log('\n--- Part C: concurrency, expiry, handover, Gemini hint (in-process)');
process.env.GEMINI_API_KEY = '';
process.env.N8N_WEBHOOK_BASE_URL = '';
process.env.CHATWOOT_BASE_URL = 'http://127.0.0.1:1';
process.env.CHATWOOT_ACCOUNT_ID = '1';
process.env.CHATWOOT_CHAT_INBOX_ID = '3';
process.env.CHATWOOT_CHAT_INBOX_IDENTIFIER = 'ri-chat-inbox';
process.env.CHATWOOT_BOT_TOKEN = 'ri-bot';
process.env.CHATWOOT_WEBHOOK_SECRET = 'ri-secret-' + crypto.randomBytes(8).toString('hex');
const support = await import(new URL('../../services/supportService.js', import.meta.url));
const userB = await User.findById(ub._id);
let tokC = null;
const sayC = async (text, extra = {}) => {
  const res = await support.handleCustomerMessage({ token: tokC, user: userB, body: { text, clientId: cid(), ...extra }, ...(extra.opts || {}) });
  if (res.sessionToken) { tokC = res.sessionToken; tokens.push(tokC); }
  return res;
};
const lastAi = (res) => [...res.messages].reverse().find((m) => m.role === 'ai');

await Cart.deleteOne({ customer: ub._id });
let res = await sayC('Repeat my last order');
const vC = lastAi(res).reorder.version;
const [c1, c2, c3] = await Promise.all([1, 2, 3].map(() => sayC('Yes', { action: { type: 'reorder_confirm', value: String(vC) } })));
check('three simultaneous confirmations → added exactly once', (await lineOf(R1, 'S', ub))?.quantity === 1 && [c1, c2, c3].filter((r) => /Added 1 piece/.test(lastAi(r).text)).length === 1, JSON.stringify([c1, c2, c3].map((r) => lastAi(r).text.slice(0, 50))));

res = await sayC('Repeat my last order');
const sess = await SupportSession.findOne({ tokenHash: hashOf(tokC) });
await SupportSession.updateOne({ _id: sess._id }, { $set: { 'reorderAction.expiresAt': new Date(Date.now() - 1000) } });
res = await sayC('Yes', { action: { type: 'reorder_confirm', value: String(lastAi(res).reorder.version) } });
check('expired summary → not added, customer told', (await lineOf(R1, 'S', ub))?.quantity === 1 && /expired|again/i.test(lastAi(res).text), lastAi(res).text);
res = await sayC('haan');
check('"haan" after expiry → still nothing added', (await lineOf(R1, 'S', ub))?.quantity === 1);

// stock race: sold out between preview and confirmation
res = await sayC('Repeat my last order');
const vS = lastAi(res).reorder.version;
await Product.updateOne({ _id: R1._id }, { $set: { stock: 1 } });
res = await sayC('Yes', { action: { type: 'reorder_confirm', value: String(vS) } });
check('stock dropped before confirming → nothing added, updated summary', (await lineOf(R1, 'S', ub))?.quantity === 1 && /changed since you saw the summary/.test(lastAi(res).text), lastAi(res).text);
await Product.updateOne({ _id: R1._id }, { $set: { stock: 20 } });

res = await sayC('Repeat my last order');
const vH = lastAi(res).reorder.version;
res = await support.requestHandover({ token: tokC, user: userB, body: { reason: 'reorder question' } });
check('handover → AI paused', ['handover_requested', 'human_active'].includes(res.state));
const sH = await SupportSession.findOne({ tokenHash: hashOf(tokC) }).lean();
check('…the pending reorder is closed (never applied later)', sH.reorderAction?.status === 'closed' && sH.reorderAction?.endedReason === 'handover');
check('…agent note line names the unfinished reorder, no personal details', /Unfinished reorder in the chat \(NOT added\): order STL-261214-RI/.test(rs.reorderNote(sH.reorderAction)) && !/03001234567|RI Town/.test(rs.reorderNote(sH.reorderAction)));
await SupportSession.updateOne({ _id: sH._id }, { $set: { state: 'resolved' } });
res = await sayC('Yes', { action: { type: 'reorder_confirm', value: String(vH) } });
check('…confirming after the handover → nothing added', (await lineOf(R1, 'S', ub))?.quantity === 1, lastAi(res).text);

const aiHint = async () => ({ data: { answer: 'You bought the Golden Suit last time!', productRefs: [], intent: 'show_purchases' } });
res = await sayC('mujhe yaad dilao', { opts: { provider: aiHint } });
check('Gemini "show_purchases" hint → purchase history from MongoDB, not the AI\'s invented text', lastAi(res).reorder?.step === 'history' && !/Golden Suit/.test(lastAi(res).text), lastAi(res).text);

check('M2 cart still works: "Mera cart dikhao"', lastAi(await sayC('Mera cart dikhao')).cart?.step === 'cart');
check('M3 tracking still works: "Where is my order?"', /order/i.test(lastAi(await sayC('Where is my order?')).text));
check('M1 ordering still starts: "Order this"', Boolean(lastAi(await sayC('I want to order this', { action: { type: 'order_product', value: String(A1._id) } })).checkout));
check('no orders created by reordering (counts unchanged)', (await ordersOf(ua)) === 3 && (await ordersOf(ub)) === 1);
check('no automation events for the test customers', (await eventsOf(ua)) === 0 && (await eventsOf(ub)) === 0);
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error:', err?.stack || err);
} finally {
  await cleanup();
  check('real products, orders, users and carts unchanged', (await fingerprint()) === before);
  const left = await Promise.all([
    db.collection('users').countDocuments({ email: /@ri\.test$/ }),
    db.collection('products').countDocuments({ name: /^RI / }),
    db.collection('orders').countDocuments({ orderNumber: /^STL-261214-RI/ }),
    db.collection('supportsessions').countDocuments({ tokenHash: { $in: tokens.map(hashOf) } }),
  ]);
  check('test data removed', left.every((n) => n === 0), left.join(','));
  check('real orders count unchanged', (await db.collection('orders').countDocuments()) === realOrdersBefore);
  api.kill();
  await mongoose.disconnect();
  if (fail) console.log('\n--- API log (tail)\n' + apiLog.split('\n').slice(-25).join('\n'));
  console.log(`\nPhase I reorder: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
