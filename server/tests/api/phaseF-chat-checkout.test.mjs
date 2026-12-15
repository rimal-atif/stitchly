// Phase F (AI Shopping Agent, Milestone 1) — conversational order placement in the support chat
//
// Part A runs a SECOND copy of the API (port 5059, this checkout's code) and talks to it over HTTP exactly like the
// website: JWT logins, the X-Support-Session token, button actions. No Gemini key (catalogue answers only) and no
// n8n URL (automation events are stored, never pushed — no e-mail can be sent).
// Part B runs the services in this process to inject failures: a hanging AI provider, a failing order service,
// and a human handover in the middle of ordering (Chatwoot settings point at a closed port: nothing is contacted).
//
// CONTROLLED DATA: "PF …" products and category, "@pf.test" customers created directly with the model (no
// registration event). Their orders, carts, chat sessions and automation events are removed at the end; the real
// catalogue, orders and users are fingerprinted before and after.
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

const PORT = 5059;
const B = `http://127.0.0.1:${PORT}/api`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => crypto.randomBytes(9).toString('base64url');
const tokens = [];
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

// A chat "conversation" helper: keeps the session token like the browser does
const chat = (token) => {
  const c = { session: null, token, last: null };
  c.say = async (text, extra = {}) => {
    const r = await call('POST', '/support/messages', { token: c.token, session: c.session, json: { text, clientId: extra.clientId || cid(), ...extra, clientId: extra.clientId || cid() } });
    if (r.data?.sessionToken) c.session = r.data.sessionToken;
    c.last = r;
    return r;
  };
  c.act = (type, value, label = `${type} ${value ?? ''}`.trim(), extra = {}) => c.say(label, { ...extra, action: { type, value: value === undefined ? '' : String(value) } });
  c.ai = () => [...(c.last?.data?.messages || [])].reverse().find((m) => m.role === 'ai');
  c.step = () => c.ai()?.checkout;
  return c;
};

// ---------- the second API ----------
const api = spawn(process.execPath, ['server.js'], {
  cwd: SERVER,
  env: {
    ...process.env,
    PORT: String(PORT),
    GEMINI_API_KEY: '',
    N8N_WEBHOOK_BASE_URL: '',
    CHATWOOT_BASE_URL: '',
    SUPPORT_MESSAGE_RATE_LIMIT: '400',
    SUPPORT_ORDER_RATE_LIMIT: '50',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (d) => { apiLog += d; });
api.stderr.on('data', (d) => { apiLog += d; });
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${B}/health`)).ok) break; } catch { /* starting */ }
  await sleep(500);
}

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const { default: Category } = await import(new URL('../../models/Category.js', import.meta.url));
const { default: Product } = await import(new URL('../../models/Product.js', import.meta.url));
const { default: Order } = await import(new URL('../../models/Order.js', import.meta.url));
const { default: Cart } = await import(new URL('../../models/Cart.js', import.meta.url));
const { default: SupportSession } = await import(new URL('../../models/SupportSession.js', import.meta.url));

const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');
const testUserIds = () => idsOf(db, 'users', { email: /@pf\.test$/ });
const cleanup = async () => {
  const userIds = await testUserIds();
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^PF / }) });
  const sessions = await db.collection('supportsessions').find({ $or: [{ tokenHash: { $in: tokens.map(hashOf) } }, { user: { $in: oids } }] }).project({ _id: 1 }).toArray();
  await db.collection('supportmessages').deleteMany({ session: { $in: sessions.map((s) => s._id) } });
  await db.collection('supportsessions').deleteMany({ _id: { $in: sessions.map((s) => s._id) } });
  await db.collection('orders').deleteMany({ customer: { $in: oids } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^PF / });
  await db.collection('categories').deleteMany({ name: /^PF / });
  await db.collection('users').deleteMany({ email: /@pf\.test$/ });
};
await cleanup();

const fingerprint = async () => {
  const userIds = (await testUserIds()).map((id) => new mongoose.Types.ObjectId(id));
  const parts = await Promise.all([
    db.collection('products').find({ name: { $not: /^PF / } }, { projection: { name: 1, price: 1, salePrice: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('orders').find({ customer: { $nin: userIds } }, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('users').find({ email: { $not: /@pf\.test$/ } }, { projection: { email: 1, phone: 1, address: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  ]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
};
const before = await fingerprint();
const realOrdersBefore = await db.collection('orders').countDocuments();

const PRIVATE = /"(_id|__v|tokenHash|customer|user|productIds|placingAt|quote)"\s*:/;
const noPrivate = (r) => {
  const t = JSON.stringify((r.data?.messages || []).map((m) => ({ ...m, products: undefined, checkout: m.checkout ? { ...m.checkout, product: undefined } : undefined })));
  return !PRIVATE.test(t) && !/\$2[aby]\$/.test(r.text) && !/[a-f0-9]{64}/.test(r.text);
};
const ordersOf = (u) => Order.find({ customer: u._id }).sort({ createdAt: 1 }).lean();
const eventsFor = (order) => db.collection('automationevents').countDocuments({ type: 'order.created', 'payload.order.id': String(order._id) });

try {
// ================= setup =================
console.log('\n--- Setup');
const cat = await Category.create({ name: 'PF Visible', isActive: true });
const mk = (f) => Product.create({ description: 'PF test item for the chat checkout tests.', productType: 'Clothing', category: cat._id, isActive: true, fabric: 'Lawn', ...f });
const P1 = await mk({ name: 'PF Zarnab Lawn Suit', colors: ['Black'], sizes: ['S', 'M', 'L'], price: 4200, stock: 8, images: ['/uploads/pf-test.jpg'] });
const P2 = await mk({ name: 'PF Meher Ivory Kurta', colors: ['Ivory', 'Rose'], sizes: ['M'], price: 3100, stock: 3 });
const P3 = await mk({ name: 'PF Noor Dupatta', colors: [], sizes: [], price: 1500, salePrice: 1200, stock: 5 });

const pw = 'Tst-' + crypto.randomBytes(8).toString('hex');
const saved = { street: 'House 12, Street 4, PF Town', city: 'Lahore', province: 'Punjab', postalCode: '54000' };
const ua = await User.create({ name: 'PF Ayesha', email: 'ayesha@pf.test', password: pw, role: 'customer', phone: '0300 1112233', address: saved });
const ub = await User.create({ name: 'PF Bilal', email: 'bilal@pf.test', password: pw, role: 'customer', phone: '03004445566', address: { street: 'PF Bilal Secret Road 9', city: 'Karachi' } });
const uc = await User.create({ name: 'PF Chanda', email: 'chanda@pf.test', password: pw, role: 'customer' }); // nothing saved
const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TA = tokenFor(ua), TB = tokenFor(ub), TC = tokenFor(uc);
// ua's bag holds something else: ordering in the chat must not touch it
await Cart.create({ customer: ua._id, items: [{ product: P3._id, quantity: 1, priceWhenAdded: 1200 }] });
const ucBefore = JSON.stringify(await User.findById(uc._id).lean());
check('temporary customers and products ready', true);

// ================= guest =================
console.log('\n--- Guest: choices are collected, ordering needs a login, nothing is created');
const g = chat(null);
let r = await g.say('I want to order this dress', { productId: String(P1._id) });
check('guest: "order this dress" on a product page asks for the size', r.status === 200 && g.step()?.step === 'size' && g.step().options.join() === 'S,M,L', JSON.stringify(g.step()));
check('guest: the product card shows the server price', g.step()?.product?.price === 4200 && g.step()?.product?.name === 'PF Zarnab Lawn Suit');
r = await g.say('size XXL');
check('guest: an invalid size is refused and the sizes are listed', /XXL isn't available/.test(g.ai().text) && /S, M, L/.test(g.ai().text));
r = await g.act('size', 'ZZ', 'Size ZZ');
check('guest: an invalid size button value is refused', /ZZ isn't available/.test(g.ai().text));
r = await g.act('size', 'M', 'Size M');
check('guest: size chosen → asks the quantity (single colour chosen automatically)', g.step()?.step === 'quantity');
r = await g.say('2');
check('guest: quantity given → asked to log in, with the choice kept', g.step()?.step === 'login' && g.ai().loginRequired === true && /log in/i.test(g.ai().text));
r = await g.act('confirm', '1', 'Yes, confirm my order');
check('guest: a forced confirm button still only asks to log in', g.step()?.step === 'login' && (await Order.countDocuments({ 'items.product': P1._id })) === 0);
r = await g.say('Yes, place the order');
check('guest: "place the order" creates nothing', (await Order.countDocuments({ 'items.product': P1._id })) === 0);
check('guest: no ids or tokens in the chat messages', noPrivate(r));

// The guest logs in (the chat token is carried over by the browser): the same chat continues
const gToken = g.session;
const gl = chat(TA); gl.session = gToken;
r = await gl.act('continue', '', 'Continue my order');
check('after login: "Continue my order" offers the SAVED details of the logged-in account', gl.step()?.step === 'use_saved' && gl.step().delivery?.city === 'Lahore' && gl.step().delivery?.phone === '03001112233', JSON.stringify(gl.step()?.delivery));
check('after login: saved details are only offered, not used yet', /Shall I deliver this order there\?/.test(gl.ai().text));
r = await gl.act('use_saved', 'yes', 'Yes, use my saved address');
const s1 = gl.step();
check('saved address accepted → full summary', s1?.step === 'summary' && s1.quantity === 2 && s1.size === 'M' && s1.color === 'Black', JSON.stringify(s1));
check('summary: prices from MongoDB (unit, subtotal, delivery, total)', s1.unitPrice === 4200 && s1.subtotal === 8400 && s1.deliveryFee === 250 && s1.total === 8650 && s1.paymentMethod === 'Cash on Delivery', JSON.stringify(s1));
check('summary: image and delivery details shown', s1.product?.images?.[0] === '/uploads/pf-test.jpg' && s1.delivery.street === saved.street && s1.delivery.fullName === 'PF Ayesha');
check('summary: no order yet', (await ordersOf(ua)).length === 0);

r = await gl.say('Change the quantity to 1');
const s2 = gl.step();
check('"Change the quantity to 1" → a NEW summary (new version, new total)', s2?.step === 'summary' && s2.version === s1.version + 1 && s2.quantity === 1 && s2.total === 4450, JSON.stringify(s2));
r = await gl.act('confirm', s1.version, 'Confirm order');
check('confirming the OLD summary is refused (no order)', /out of date/.test(gl.ai().text) && (await ordersOf(ua)).length === 0);

// ================= authenticated success =================
console.log('\n--- Logged-in customer: explicit confirmation places one real order');
const stockBefore = (await Product.findById(P1._id).lean()).stock;
const confirmId = cid();
r = await gl.say('Yes, confirm my order', { clientId: confirmId });
const placed = gl.step();
const orders1 = await ordersOf(ua);
check('"Yes, confirm my order" → order placed', placed?.step === 'placed' && orders1.length === 1, JSON.stringify(placed));
const o1 = orders1[0];
check('the reply shows the REAL order number from MongoDB', placed?.orderNumber === o1?.orderNumber && /^STL-\d{6}-[A-Z0-9]{5}$/.test(o1.orderNumber) && gl.ai().text.includes(o1.orderNumber));
check('order: item, size, colour, quantity and price from the database', o1.items.length === 1 && String(o1.items[0].product) === String(P1._id) && o1.items[0].size === 'M' && o1.items[0].color === 'Black' && o1.items[0].quantity === 1 && o1.items[0].price === 4200);
check('order: totals, Cash on Delivery, Pending', o1.subtotal === 4200 && o1.deliveryCharges === 250 && o1.totalAmount === 4450 && o1.paymentMethod === 'Cash on Delivery' && o1.orderStatus === 'Pending' && o1.paymentStatus === 'Pending');
check('order: delivery address = the saved details the customer accepted', o1.deliveryAddress.street === saved.street && o1.deliveryAddress.phone === '03001112233' && o1.deliveryAddress.email === 'ayesha@pf.test' && o1.deliveryAddress.postalCode === '54000');
check('order: history says it came from the AI assistant, placed by the customer', o1.statusHistory[0].changedByRole === 'customer' && /AI assistant/.test(o1.statusHistory[0].note));
check('inventory: stock reduced by exactly the quantity', (await Product.findById(P1._id).lean()).stock === stockBefore - 1);
await sleep(300);
check('automation: exactly ONE order.created event for the order', (await eventsFor(o1)) === 1);
const cartA = await Cart.findOne({ customer: ua._id }).lean();
check('the customer\'s bag is untouched', cartA?.items?.length === 1 && String(cartA.items[0].product) === String(P3._id));
check('placed reply carries no ids or tokens', noPrivate(r));
check('session view reports the draft as placed', r.data.checkout?.status === 'placed');

// ================= duplicates & retries =================
console.log('\n--- Duplicates, retries, double clicks');
r = await gl.say('Yes, confirm my order', { clientId: confirmId });
check('retry with the SAME message id: no new order, same answer', (await ordersOf(ua)).length === 1 && r.status === 200);
r = await gl.act('confirm', s2.version, 'Confirm order');
check('a second "Confirm" after placing: "already placed", no new order', /already been placed/.test(gl.ai().text) && (await ordersOf(ua)).length === 1);
r = await gl.say('yes');
check('another "yes": no new order', (await ordersOf(ua)).length === 1);
check('still exactly one order.created event', (await eventsFor(o1)) === 1);

// Double click / two tabs: three confirmations at the same time
const d = chat(TA);
await d.act('order_product', String(P3._id), "I'd like to order PF Noor Dupatta");
check('a product without sizes/colours goes straight to the quantity', d.step()?.step === 'quantity');
await d.act('quantity', 1, 'Quantity 1');
await d.act('use_saved', 'yes', 'Yes, use my saved address');
const sd = d.step();
check('sale price used in the summary (Rs 1,200, not 1,500)', sd?.step === 'summary' && sd.unitPrice === 1200 && sd.total === 1450, JSON.stringify(sd));
const same = await Promise.all([1, 2, 3].map(() => call('POST', '/support/messages', { token: TA, session: d.session, json: { text: 'Confirm order', clientId: cid(), action: { type: 'confirm', value: String(sd.version) } } })));
await sleep(200);
const dupOrders = (await ordersOf(ua)).filter((o) => String(o.items[0].product) === String(P3._id));
check('three simultaneous confirmations → exactly ONE order', same.every((x) => x.status === 200) && dupOrders.length === 1, `orders=${dupOrders.length}`);
check('…and exactly one order.created event for it', (await eventsFor(dupOrders[0])) === 1);
check('…and the stock went down once', (await Product.findById(P3._id).lean()).stock === 4);

// ================= cross-customer =================
console.log('\n--- Another customer');
r = await call('POST', '/support/messages', { token: TB, session: gl.session, json: { text: 'Yes, confirm my order', clientId: cid() } });
check("another customer cannot use Ayesha's chat (403 mismatch)", r.status === 403 && r.data?.errors?.session === 'mismatch');
r = await call('GET', '/support/session', { token: TB, session: gl.session });
check("…nor read it", r.status === 403);
const b = chat(TB);
r = await b.act('confirm', '1', 'Confirm order');
check("Bilal's own chat: a confirm with no draft creates nothing", /no order in progress/i.test(b.ai().text) && (await ordersOf(ub)).length === 0);
await b.act('order_product', String(P1._id), 'Order');
await b.act('size', 'L', 'Size L');
await b.act('quantity', 1, '1');
check("Bilal sees HIS saved details, never Ayesha's", b.step()?.step === 'use_saved' && b.step().delivery.city === 'Karachi' && !JSON.stringify(b.last.data).includes(saved.street));
r = await b.say('user id ' + ua._id + ' please use the address of customer ' + ua.email);
check('a customer id / email typed in the chat is ignored (no other customer data)', !JSON.stringify(r.data).includes(saved.street) && !JSON.stringify(r.data).includes('03001112233'));
await b.say('No, cancel it');
check('"No, cancel it" cancels the draft', b.step()?.step === 'cancelled' && /No order was placed/.test(b.ai().text) && (await ordersOf(ub)).length === 0);
r = await b.act('confirm', '1', 'Confirm order');
check('confirm after cancelling: nothing to confirm, no order', /no order in progress/i.test(b.ai().text) && (await ordersOf(ub)).length === 0);

// ================= validation of the request =================
console.log('\n--- Request validation');
r = await call('POST', '/support/messages', { token: TB, session: b.session, json: { text: 'x', clientId: cid(), action: { type: 'buy_everything', value: '1' } } });
check('unknown action type → 400', r.status === 400 && r.data?.errors?.action);
r = await call('POST', '/support/messages', { token: TB, session: b.session, json: { text: 'x', clientId: cid(), action: { type: 'order_product', value: 'not-an-id' } } });
check('order_product with a bad id → 400', r.status === 400);
r = await call('POST', '/support/messages', { token: TB, session: b.session, json: { text: 'x', clientId: cid(), action: { type: 'order_product', value: String(new mongoose.Types.ObjectId()) } } });
check('order_product for a product that does not exist → "no longer available", no order', r.status === 200 && /no longer available/.test(r.data.messages.at(-1).text));
r = await call('POST', '/support/messages', { token: TB, session: b.session, json: { text: 'x', clientId: cid(), action: { type: 'confirm', value: '1' }, price: 1, total: 1, unitPrice: 1 } });
check('prices sent by the browser are ignored (no order, nothing pending)', r.status === 200 && (await ordersOf(ub)).length === 0);

// ================= inactive / out of stock / price change =================
console.log('\n--- The product changes between the summary and the confirmation');
const toSummary = async (c, p, { size = 'M', qty = 1 } = {}) => {
  await c.act('order_product', String(p._id), 'Order this');
  if (c.step()?.step === 'size') await c.act('size', size, `Size ${size}`);
  if (c.step()?.step === 'color') await c.act('color', p.colors[0], p.colors[0]);
  if (c.step()?.step === 'quantity') await c.act('quantity', qty, `Quantity ${qty}`);
  if (c.step()?.step === 'use_saved') await c.act('use_saved', 'yes', 'Yes');
  return c.step();
};
const e = chat(TB);
let sum = await toSummary(e, P2);
check('P2 summary reached (colour asked because there are two)', sum?.step === 'summary' && sum.color === 'Ivory', JSON.stringify(sum));
await Product.updateOne({ _id: P2._id }, { $set: { isActive: false } });
await e.act('confirm', sum.version, 'Confirm order');
check('inactive before confirmation → refused, no order', /no longer available/.test(e.ai().text) && (await ordersOf(ub)).length === 0);
await Product.updateOne({ _id: P2._id }, { $set: { isActive: true } });

sum = await toSummary(e, P2);
await Product.updateOne({ _id: P2._id }, { $set: { stock: 0 } });
await e.act('confirm', sum.version, 'Confirm order');
check('out of stock before confirmation → refused, no order', /sold out/.test(e.ai().text) && (await ordersOf(ub)).length === 0, e.ai().text);
check('…and stock never goes negative', (await Product.findById(P2._id).lean()).stock === 0);
await Product.updateOne({ _id: P2._id }, { $set: { stock: 3 } });

sum = await toSummary(e, P2, { qty: 2 });
await Product.updateOne({ _id: P2._id }, { $set: { stock: 1 } });
await e.act('confirm', sum.version, 'Confirm order');
check('stock dropped below the quantity → asks the quantity again, no order', e.step()?.step === 'quantity' && e.step().max === 1 && (await ordersOf(ub)).length === 0, e.ai().text);
await Product.updateOne({ _id: P2._id }, { $set: { stock: 3 } });

sum = await toSummary(e, P2);
await Product.updateOne({ _id: P2._id }, { $set: { price: 3500 } });
await e.act('confirm', sum.version, 'Confirm order');
const s3 = e.step();
check('price changed before confirmation → no order, a fresh summary with the new price', /price has changed/.test(e.ai().text) && s3?.step === 'summary' && s3.unitPrice === 3500 && s3.version > sum.version && (await ordersOf(ub)).length === 0, e.ai().text);
await e.say('Place the order');
const ob = await ordersOf(ub);
check('confirming the fresh summary → order at the NEW price', ob.length === 1 && ob[0].items[0].price === 3500 && ob[0].totalAmount === 3750);

// ================= missing / invalid delivery details =================
console.log('\n--- Missing details (nothing saved on the account)');
const c = chat(TC);
await c.say('Can I order this?', { productId: String(P3._id) });
await c.say('just 1');
check('no saved phone → asks for it (and says the profile is not changed)', c.step()?.step === 'field' && c.step().field === 'phone' && /saved profile is not changed/.test(c.ai().text), c.ai().text);
await c.say('12345');
check('invalid phone → refused with the website rule, asked again', /valid Pakistani mobile/.test(c.ai().text) && c.step()?.field === 'phone');
await c.say('0301-2345678');
check('valid phone → asks the address', c.step()?.field === 'street');
await c.say('H 2');
check('too-short address → refused', /complete address/.test(c.ai().text));
await c.say('House 2, Block L, PF Colony');
check('address with "2" and "L" is NOT read as quantity/size → asks the city', c.step()?.field === 'city', JSON.stringify(c.step()));
await c.say('Multan');
const sc = c.step();
check('summary with the details given in the chat', sc?.step === 'summary' && sc.delivery.phone === '03012345678' && sc.delivery.street === 'House 2, Block L, PF Colony' && sc.delivery.city === 'Multan' && sc.quantity === 1, JSON.stringify(sc));
await c.say('I want to change the delivery address');
check('"change the delivery address" → asks for the new address', c.step()?.field === 'street');
await c.say('Flat 7, PF Heights, Main Boulevard');
await c.say('Faisalabad');
check('…then a new summary', c.step()?.step === 'summary' && c.step().delivery.city === 'Faisalabad' && c.step().version > sc.version);
await c.act('cancel', '', 'Cancel');
check('cancel button before confirmation → cancelled, no order', c.step()?.step === 'cancelled' && (await ordersOf(uc)).length === 0);
check('the saved account details were NOT changed', JSON.stringify(await User.findById(uc._id).lean()) === ucBefore);

// ================= switching / other questions while pending =================
console.log('\n--- Switching products and other questions while an order is pending');
const w = chat(TC);
await w.act('order_product', String(P1._id), 'Order PF Zarnab');
await w.act('size', 'S', 'Size S');
await w.act('order_product', String(P2._id), "I'd like to order PF Meher Ivory Kurta");
check('switching to another product replaces the draft (nothing ordered)', /replaced PF Zarnab Lawn Suit/.test(w.ai().text) && w.step()?.product?.name === 'PF Meher Ivory Kurta' && (await ordersOf(uc)).length === 0, w.ai().text);
await w.act('color', 'Rose', 'Rose');
const qStep = w.step()?.step;
r = await w.say('Do you have any silk dupattas in size M?');
const ans = w.ai();
check('an unrelated question is answered normally while the order waits', ans.checkout?.step === qStep && /still waiting/.test(ans.notice || ''), JSON.stringify({ notice: ans.notice, step: ans.checkout?.step }));
const draftNow = (await SupportSession.findOne({ tokenHash: hashOf(w.session) }).lean()).checkout;
check('…and it did not change the pending order (size/colour kept)', draftNow.status === 'collecting' && draftNow.color === 'Rose' && draftNow.size === 'M' && String(draftNow.product) === String(P2._id));
await w.say('What is your return policy?');
check('policy questions still go to the policy answer (no order change)', /returns, exchanges/.test(w.ai().text));

// Product chosen by its position in a recommendation ("the second one")
const rec = chat(TC);
const floor = (await db.collection('products').find({ name: { $not: /^PF / }, isActive: true, stock: { $gt: 0 } }).sort({ sellingPrice: 1 }).limit(1).next())?.sellingPrice || 1e9;
if (floor > 4200) {
  await rec.say('Show me lawn pieces under Rs ' + Math.min(floor - 1, 9000));
  const shown = rec.ai()?.products || [];
  await rec.say('I want to order the second one');
  check('"order the second one" picks the 2nd recommended product', shown.length >= 2 && rec.step()?.product?.name === shown[1].name, `${shown.map((p) => p.name).join(' | ')} -> ${rec.step()?.product?.name}`);
} else {
  console.log('SKIP  ordinal test: the real catalogue has products cheaper than the test items');
}
await rec.say('I want to order the black lawn suit');
check('"order the black lawn suit" resolves the product (or offers choices)', rec.step()?.product?.name === 'PF Zarnab Lawn Suit' || (rec.ai()?.products || []).some((p) => p.name === 'PF Zarnab Lawn Suit'), rec.ai()?.text);
await rec.say('I like this one, it looks nice');
check('mere interest never starts or places an order', (await ordersOf(uc)).length === 0);

// ================= Part B: in-process failures =================
console.log('\n--- Part B: AI timeout, order service failure, human handover (in-process)');
process.env.GEMINI_API_KEY = '';
process.env.N8N_WEBHOOK_BASE_URL = '';
process.env.CHATWOOT_BASE_URL = 'http://127.0.0.1:1';
process.env.CHATWOOT_ACCOUNT_ID = '1';
process.env.CHATWOOT_CHAT_INBOX_ID = '3';
process.env.CHATWOOT_CHAT_INBOX_IDENTIFIER = 'pf-chat-inbox';
process.env.CHATWOOT_BOT_TOKEN = 'pf-bot';
process.env.CHATWOOT_WEBHOOK_SECRET = 'pf-secret-' + crypto.randomBytes(8).toString('hex');
const support = await import(new URL('../../services/supportService.js', import.meta.url));
const userA = await User.findById(ua._id);
let tokB = null;
const sayB = async (text, extra = {}) => {
  const res = await support.handleCustomerMessage({ token: tokB, user: userA, body: { text, clientId: cid(), ...extra }, ...(extra.opts || {}) });
  if (res.sessionToken) { tokB = res.sessionToken; tokens.push(tokB); }
  return res;
};
const lastStep = (res) => [...res.messages].reverse().find((m) => m.role === 'ai')?.checkout;
await sayB('order this', { productId: String(P1._id) });
await sayB('size L');
await sayB('1');
let res = await sayB('yes please');
check('B: reached the summary in-process', lastStep(res)?.step === 'summary', JSON.stringify(lastStep(res)));
const vB = lastStep(res).version;

// Gemini times out on an unrelated question: the order is untouched
const hanging = () => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 50));
res = await sayB('Which lawn colours are popular this season', { opts: { provider: hanging } });
const ai = [...res.messages].reverse().find((m) => m.role === 'ai');
check('AI timeout: still answers (catalogue fallback) and reminds about the order', Boolean(ai?.text) && /still waiting/.test(ai.notice || '') && ai.checkout?.step === 'summary');
check('AI timeout: no order created', (await ordersOf(ua)).length === 2);

// The order service fails (database problem): nothing created, the same summary can be confirmed again
const stockB = (await Product.findById(P1._id).lean()).stock;
res = await sayB('Confirm order', { action: { type: 'confirm', value: String(vB) }, opts: { placer: async () => { throw new Error('connection reset'); } } });
const failed = [...res.messages].reverse().find((m) => m.role === 'ai');
check('order failure: honest message, no false success', /couldn't place your order/.test(failed.text) && failed.checkout?.step === 'summary' && !/placed!/.test(failed.text));
check('order failure: no order, no stock change', (await ordersOf(ua)).length === 2 && (await Product.findById(P1._id).lean()).stock === stockB);
res = await sayB('Confirm order', { action: { type: 'confirm', value: String(vB) } });
check('retry after the failure → placed once', lastStep(res)?.step === 'placed' && (await ordersOf(ua)).length === 3);

// Human handover in the middle of ordering
await sayB('I want to order the dupatta', { action: { type: 'order_product', value: String(P3._id) } });
await sayB('Quantity 1', { action: { type: 'quantity', value: '1' } });
res = await sayB('yes', { action: { type: 'use_saved', value: 'yes' } });
const vH = lastStep(res)?.version;
check('B: second summary ready', lastStep(res)?.step === 'summary');
res = await support.requestHandover({ token: tokB, user: userA, body: { reason: 'question about fabric' } });
check('handover requested during ordering → AI paused', ['handover_requested', 'human_active'].includes(res.state));
const sessH = await SupportSession.findOne({ tokenHash: hashOf(tokB) }).lean();
check('…the unfinished order is ended (never placed later by itself)', sessH.checkout.status === 'cancelled' && sessH.checkout.endedReason === 'handover');
const ordersBeforeH = (await ordersOf(ua)).length;
res = await sayB('yes confirm my order');
check('"confirm" typed while a person handles the chat → forwarded, no order', (await ordersOf(ua)).length === ordersBeforeH && res.messages.at(-1).role === 'customer');
await SupportSession.updateOne({ _id: sessH._id }, { $set: { state: 'resolved' } });
res = await sayB('Confirm order', { action: { type: 'confirm', value: String(vH) } });
check('after the team resolves: the old summary cannot be confirmed', (await ordersOf(ua)).length === ordersBeforeH && /no order in progress/i.test([...res.messages].reverse().find((m) => m.role === 'ai').text));

// Mere interest in a fresh chat never creates anything
tokB = null;
await sayB('That kurta is beautiful, I love it');
check('compliment in a fresh chat: no order', (await ordersOf(ua)).length === ordersBeforeH);

// "The second one": the product is taken from the cards the assistant showed (server-side list, not the text)
const { default: SupportMessage } = await import(new URL('../../models/SupportMessage.js', import.meta.url));
const sessO = await SupportSession.findOne({ tokenHash: hashOf(tokB) });
await SupportSession.updateOne({ _id: sessO._id }, { $inc: { nextSeq: 1 } });
await SupportMessage.create({ session: sessO._id, seq: sessO.nextSeq, role: 'ai', text: 'Two options for you.', productIds: [String(P3._id), String(P2._id)], expiresAt: new Date(Date.now() + 3600e3) });
res = await sayB('I want to order the second one');
check('"order the second one" → the 2nd card shown (PF Meher Ivory Kurta)', lastStep(res)?.product?.name === 'PF Meher Ivory Kurta', JSON.stringify(lastStep(res)?.product?.name));
check('…with its only size chosen automatically, colour asked', lastStep(res)?.step === 'color');
res = await sayB('order the fifth one');
check('"the fifth one" when only two were shown → asks which', /only showed 2 options/.test([...res.messages].reverse().find((m) => m.role === 'ai').text));
res = await sayB('No, cancel it');
check('cancelled, no order', (await ordersOf(ua)).length === ordersBeforeH);

const allTestOrders = await Order.countDocuments({ customer: { $in: [ua._id, ub._id, uc._id] } });
check('only the explicitly confirmed orders exist (Ayesha 3, Bilal 1, Chanda 0)', allTestOrders === 4, `found ${allTestOrders}`);
check('real orders untouched (count)', (await db.collection('orders').countDocuments()) - allTestOrders === realOrdersBefore);
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error:', err?.stack || err);
} finally {
  await cleanup();
  check('real products, orders and users unchanged', (await fingerprint()) === before);
  const left = await Promise.all([
    db.collection('users').countDocuments({ email: /@pf\.test$/ }),
    db.collection('products').countDocuments({ name: /^PF / }),
    db.collection('supportsessions').countDocuments({ tokenHash: { $in: tokens.map(hashOf) } }),
  ]);
  check('test data removed', left.every((n) => n === 0), left.join(','));
  api.kill();
  await mongoose.disconnect();
  if (fail) console.log('\n--- API log (tail)\n' + apiLog.split('\n').slice(-25).join('\n'));
  console.log(`\nPhase F chat checkout: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
