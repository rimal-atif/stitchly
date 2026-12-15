// Phase H (AI Shopping Agent, Milestone 3) — order tracking, cancellation and modification in the support chat
//
// Part A: language + intent unit checks (no server).
// Part B runs a SECOND copy of the API (port 5072, this checkout's code) and talks to it over HTTP like the website:
// JWT logins, the X-Support-Session token and button actions. No Gemini key, no n8n URL (automation events are only
// stored, never pushed — no e-mail can be sent), Chatwoot not configured.
// Part C runs the services in this process: simultaneous cancels / changes, stock races, expired actions,
// handover during a pending cancellation, Gemini intent as a hint only.
//
// CONTROLLED DATA: "PH …" products and category, "@ph.test" customers and THEIR orders, all created by this file and
// removed at the end by exact ids (with the automation events that refer to them by id). Real products, orders,
// users and carts are fingerprinted before and after.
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

const PORT = 5072;
const B = `http://127.0.0.1:${PORT}/api`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cid = () => crypto.randomBytes(9).toString('base64url');
const tokens = [];

// ================= Part A: language and intents =================
console.log('\n--- Part A: language and order intents (unit)');
const lang = await import(new URL('../../services/supportLanguage.js', import.meta.url));
const oas = await import(new URL('../../services/supportOrderActionService.js', import.meta.url));
const N = (t) => (lang.detectLanguage(t) === 'en' ? t : lang.normalize(t));
const D = (t) => oas.detectOrderIntent(N(t), t);

const intents = [
  ['Where is my order?', 'track'], ['Mera order kahan tak pohancha?', 'track'], ['Order kab deliver hoga?', 'track'],
  ['Mera latest order dikhao', 'track'], ['Mujhe apna order status batao', 'track'], ['Mera order dispatch hua?', 'track'],
  ['Order number ST-12345 ka kya status hai?', 'track'], ['Mere previous orders dikhao', 'track'], ['Mera order kahan hai?', 'track'],
  ['Order ka status batao', 'track'], ['Mera parcel dispatch ho gaya?', 'track'], ['Pichla wala order show kro', 'track'],
  ['Mera order kidhar hai?', 'track'], ['میرا آرڈر کہاں ہے؟', 'track'],
  ['Cancel my order', 'cancel'], ['Mera order cancel kar do', 'cancel'], ['Mujhe ye order nahi chahiye', 'cancel'], ['Order rok do', 'cancel'],
  ['ST-12345 cancel krna hai', 'cancel'], ['Is order ko cancel krdo', 'cancel'], ['Mera order cancel kardo', 'cancel'],
  ['Order cancel nahi karna', 'cancel_negated'], ["Don't cancel my order", 'cancel_negated'],
  ['Mujhe address change krwana hai', 'modify'], ['Change the phone number on my order', 'modify'], ['Change size of my order to L', 'modify'],
  ['Remove the dupatta from my order', 'modify'], ['I want to change my order', 'modify'],
];
for (const [t, want] of intents) check(`intent: "${t}" → ${want}`, D(t)?.intent === want, `${JSON.stringify(D(t))} (norm: ${N(t)})`);
for (const t of ['Can I order in size M?', 'What payment methods for orders?', 'Show my cart', 'I want to order this suit', 'Do you deliver to Lahore?',
  'What are delivery charges?', 'Can I return my order?', 'My order arrived damaged', 'Show me red suits', 'Change my saved address', 'Order abhi nahi karna', 'Haan ji confirm', 'Nahi rehny do']) {
  check(`not an order action: "${t}"`, !['cancel', 'modify'].includes(D(t)?.intent), JSON.stringify(D(t)));
}
check('refund / damaged / dispute go to the team (not handled here)', ['I want a refund for my order', 'My order is missing an item', 'Wrong size in my order delivered'].every((t) => D(t) === null));
check('modify types: address / phone / size / remove', D('Mujhe address change krwana hai').modType === 'address' && D('Change the phone number on my order').modType === 'phone' && D('Change size of my order to L').modType === 'size' && D('Remove the dupatta from my order').modType === 'remove_item');
check('Roman Urdu normaliser: "Haan ji confirm" → yes, "Nahi rehny do" → no', /\byes\b/.test(N('Haan ji confirm')) && /\bno\b/.test(N('Nahi rehny do')));
check('Roman Urdu order replies', /cancel ho gaya/.test(lang.say('roman_ur', 'cancelDone', { number: 'X' })) && /has been cancelled/.test(lang.say('en', 'cancelDone', { number: 'X' })));
const sos = await import(new URL('../../services/supportOrderService.js', import.meta.url));
check('status wording, Roman Urdu: Shipped without tracking never invents one', /Tracking number abhi add nahi hua/.test(sos.describeOrderStatus({ orderNumber: 'X', orderStatus: 'Shipped', shipping: {} }, 'roman_ur')));
check('status wording, English: every real status explained from the record', ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'].every((s) => sos.describeOrderStatus({ orderNumber: 'X', orderStatus: s, shipping: {} }).includes('X')));
const fs = await import(new URL('../../services/orderFulfilmentService.js', import.meta.url));
check('cancel policy: Pending/Confirmed yes; Preparing/Shipped/Delivered no; Cancelled already',
  fs.customerCancelBlock({ orderStatus: 'Pending' }) === '' && fs.customerCancelBlock({ orderStatus: 'Confirmed' }) === '' && fs.customerCancelBlock({ orderStatus: 'Preparing' }) === 'preparing'
  && fs.customerCancelBlock({ orderStatus: 'Shipped' }) === 'shipped' && fs.customerCancelBlock({ orderStatus: 'Delivered' }) === 'delivered' && fs.customerCancelBlock({ orderStatus: 'Cancelled' }) === 'already_cancelled');
const oms = await import(new URL('../../services/orderModificationService.js', import.meta.url));
check('modify policy: address Pending+Confirmed; items Pending only; later statuses blocked',
  oms.modificationBlock({ orderStatus: 'Confirmed' }, 'address') === '' && oms.modificationBlock({ orderStatus: 'Confirmed' }, 'size') === 'confirmed'
  && oms.modificationBlock({ orderStatus: 'Preparing' }, 'phone') === 'preparing' && oms.modificationBlock({ orderStatus: 'Shipped' }, 'address') === 'shipped'
  && oms.modificationBlock({ orderStatus: 'Pending', paymentStatus: 'Paid' }, 'quantity') === 'payment');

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
  c.oa = () => c.ai()?.orderAction;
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
const { default: SupportSession } = await import(new URL('../../models/SupportSession.js', import.meta.url));

const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex');
const testUserIds = () => idsOf(db, 'users', { email: /@ph\.test$/ });
const cleanup = async () => {
  const userIds = await testUserIds();
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^PH / }) });
  const sessions = await db.collection('supportsessions').find({ $or: [{ tokenHash: { $in: tokens.map(hashOf) } }, { user: { $in: oids } }] }).project({ _id: 1 }).toArray();
  await db.collection('supportmessages').deleteMany({ session: { $in: sessions.map((s) => s._id) } });
  await db.collection('supportsessions').deleteMany({ _id: { $in: sessions.map((s) => s._id) } });
  await db.collection('orders').deleteMany({ customer: { $in: oids } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^PH / });
  await db.collection('categories').deleteMany({ name: /^PH / });
  await db.collection('users').deleteMany({ email: /@ph\.test$/ });
};
await cleanup();

const fingerprint = async () => {
  const userIds = (await testUserIds()).map((id) => new mongoose.Types.ObjectId(id));
  const parts = await Promise.all([
    db.collection('products').find({ name: { $not: /^PH / } }, { projection: { name: 1, price: 1, salePrice: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('orders').find({ customer: { $nin: userIds } }, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, items: 1, deliveryAddress: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('users').find({ email: { $not: /@ph\.test$/ } }, { projection: { email: 1, phone: 1, address: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('carts').find({ customer: { $nin: userIds } }, { projection: { customer: 1, items: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  ]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
};
const before = await fingerprint();
const realOrdersBefore = await db.collection('orders').countDocuments();
const PRIVATE = /"(__v|tokenHash|customer|user|productIds|orderId|_id)"\s*:/;

try {
console.log('\n--- Part B: setup');
const cat = await Category.create({ name: 'PH Visible', isActive: true });
const mk = (f) => Product.create({ description: 'PH test item for the order action tests.', productType: 'Clothing', category: cat._id, isActive: true, fabric: 'Lawn', ...f });
const P1 = await mk({ name: 'PH Sana Lawn Suit', colors: ['Black', 'Maroon'], sizes: ['S', 'M', 'L'], price: 4000, stock: 10, images: ['/uploads/ph-test.jpg'] });
const P2 = await mk({ name: 'PH Noor Dupatta', productType: 'Accessories', colors: ['Ivory'], sizes: [], price: 3000, stock: 3 });
const P3 = await mk({ name: 'PH Raat Silk Kurta', colors: ['Navy'], sizes: ['M'], price: 5000, stock: 5, images: ['/uploads/ph-kurta.jpg'] });
const pw = 'Tst-' + crypto.randomBytes(8).toString('hex');
const ua = await User.create({ name: 'PH Hina', email: 'hina@ph.test', password: pw, role: 'customer' });
const ub = await User.create({ name: 'PH Omar', email: 'omar@ph.test', password: pw, role: 'customer' });
const uc = await User.create({ name: 'PH Empty', email: 'empty@ph.test', password: pw, role: 'customer' });
const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TA = tokenFor(ua), TB = tokenFor(ub), TC = tokenFor(uc);
let seq = 0;
const num = () => `STL-261214-PH${String(++seq).padStart(3, '0')}`;
const line = (p, q, extra = {}) => ({ product: p._id, name: p.name, image: p.images?.[0] || '', price: p.price, quantity: q, lineTotal: p.price * q, size: p.sizes[0] || '', color: p.colors[0] || '', ...extra });
const mkOrder = async (u, status, items, extra = {}) => {
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const deliveryCharges = subtotal >= 10000 ? 0 : 250;
  return Order.create({
    orderNumber: num(), customer: u._id, items, subtotal, deliveryCharges, totalAmount: subtotal + deliveryCharges,
    paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: status,
    deliveryAddress: { fullName: u.name, phone: '03001234567', email: u.email, street: 'House 5, Street 2, PH Town', city: 'Lahore' },
    statusHistory: status === 'Pending' ? [] : [{ from: 'Pending', to: status, changedAt: new Date(), changedByRole: 'admin', changedByName: 'PH Admin' }],
    ...extra,
  });
};
const ev = (u, type) => db.collection('automationevents').countDocuments({ 'payload.customer.id': String(u._id), ...(type ? { type } : {}) });
const stockOf = async (p) => (await Product.findById(p._id).lean()).stock;

// ---------- guests ----------
console.log('\n--- guests and empty accounts');
const g = chat(null);
await g.say('Where is my order?');
check('guest: tracking → asked to log in, no order data', g.ai()?.loginRequired === true && !g.ai()?.orders);
await g.say('Mera order cancel kar do');
check('guest: cancel → asked to log in (Roman Urdu)', g.ai()?.loginRequired === true && /login/i.test(g.ai()?.text), g.ai()?.text);
const e = chat(TC);
await e.say('Where is my order?');
check('no orders: honest "no orders yet"', /don't have any orders/i.test(e.ai()?.text), e.ai()?.text);
await e.say('Cancel my order');
check('no orders: nothing to cancel', /don't have any orders/i.test(e.ai()?.text) && !e.oa(), e.ai()?.text);

// ---------- tracking ----------
console.log('\n--- tracking');
const oShipped = await mkOrder(ua, 'Shipped', [line(P3, 1)], { shipping: { courier: 'TCS', trackingNumber: 'PH-TRK-1', updatedAt: new Date() }, createdAt: new Date(Date.now() - 5 * 864e5) });
const oDelivered = await mkOrder(ua, 'Delivered', [line(P2, 1)], { deliveredAt: new Date(Date.now() - 3 * 864e5), createdAt: new Date(Date.now() - 8 * 864e5) });
const A = chat(TA);
await A.say('Where is my order?');
check('"Where is my order?" → the one open order, from the database', A.ai()?.orders?.length === 1 && A.ai().orders[0].orderNumber === oShipped.orderNumber && /shipped/i.test(A.ai().text), A.ai()?.text);
const card = A.ai().orders[0];
check('order card: number, date, status, products with image/size/colour/qty, total, payment, tracking, masked address',
  card.placedAt && card.status === 'Shipped' && card.lines?.[0]?.image && card.lines[0].size === 'M' && card.lines[0].color === 'Navy' && card.lines[0].quantity === 1
  && card.totalText && card.paymentMethod === 'Cash on Delivery' && card.courier === 'TCS' && card.trackingNumber === 'PH-TRK-1' && card.delivery?.city === 'Lahore' && /\*\*\*/.test(card.delivery.phone) && !/Street 2, PH Town/.test(card.delivery.street), JSON.stringify(card));
check('no internal ids in the reply', !PRIVATE.test(JSON.stringify(A.ai())), JSON.stringify(A.ai()).slice(0, 300));
await A.say('Mera order kahan tak pohancha?');
check('Roman Urdu tracking → Roman Urdu answer with the real courier/tracking', /ship ho gaya/.test(A.ai()?.text) && /PH-TRK-1/.test(A.ai().text), A.ai()?.text);
await A.say('Mera order dispatch hua?');
check('"Mera order dispatch hua?" → status answer', /ship ho gaya/.test(A.ai()?.text), A.ai()?.text);
await A.say(`Order number ${oDelivered.orderNumber} ka kya status hai?`);
check('specific order number (own) → that order', A.ai()?.orders?.[0]?.orderNumber === oDelivered.orderNumber && /deliver ho chuka/.test(A.ai().text), A.ai()?.text);
await A.say('Order number ST-12345 ka kya status hai?');
check('unknown number "ST-12345" → not found, nothing invented', /nahi mila|couldn't find/i.test(A.ai()?.text), A.ai()?.text);
await A.say('Mere previous orders dikhao');
check('"Mere previous orders dikhao" → history list (summary cards)', A.ai()?.orders?.length === 2 && !A.ai().orders[0].lines && typeof A.ai().orderList === 'number', JSON.stringify(A.ai()).slice(0, 300));
await A.act('order_view', `${A.ai().orderList}:1`, 'Show order');
check('history "View details" → full card for that order', A.ai()?.orders?.[0]?.orderNumber === oDelivered.orderNumber && A.ai().orders[0].lines?.length === 1, A.ai()?.text);
await A.act('order_view', '999:0', 'Show order');
check('stale "View details" → no order shown', !A.ai()?.orders, A.ai()?.text);
await A.say('Mera latest order dikhao');
check('"Mera latest order dikhao" → newest order', A.ai()?.orders?.[0]?.orderNumber === oShipped.orderNumber);

// cross-customer: B asks for A's order number
const Bc = chat(TB);
await Bc.say(`What is the status of ${oShipped.orderNumber}?`);
check('cross-customer: another customer\'s order number → not found, nothing leaked', /couldn't find/i.test(Bc.ai()?.text) && !JSON.stringify(Bc.ai()).includes('PH-TRK-1'), Bc.ai()?.text);
await Bc.say(`Cancel order ${oShipped.orderNumber}`);
check('cross-customer: cancelling another customer\'s order → not found, unchanged', /couldn't find/i.test(Bc.ai()?.text) && (await Order.findById(oShipped._id).lean()).orderStatus === 'Shipped', Bc.ai()?.text);

// ---------- cancellation ----------
console.log('\n--- cancellation');
await A.say('Cancel my order');
check('shipped order → cannot cancel, team offered, nothing changed', /already been shipped/.test(A.ai()?.text), A.ai()?.text);
check('…status unchanged', (await Order.findById(oShipped._id).lean()).orderStatus === 'Shipped');
await A.say(`Cancel ${oDelivered.orderNumber}`);
check('delivered order → cannot cancel', /already been delivered/.test(A.ai()?.text), A.ai()?.text);

const stock1 = await stockOf(P1);
const oPend = await mkOrder(ua, 'Pending', [line(P1, 2)]);
const oConf = await mkOrder(ua, 'Confirmed', [line(P2, 1)]);
await A.say('Mera order cancel kar do');
check('two open eligible orders (+1 shipped) → asks which order (pick list), nothing cancelled', A.oa()?.step === 'pick' && A.oa().options.length === 3 && (await Order.countDocuments({ customer: ua._id, orderStatus: 'Cancelled' })) === 0, JSON.stringify(A.oa()));
const pickIdx = A.oa().options.findIndex((o) => o.orderNumber === oPend.orderNumber);
await A.act('order_pick', pickIdx, oPend.orderNumber);
check('picked → summary + explicit confirmation asked, still Pending', A.oa()?.step === 'cancel_confirm' && /Nothing has been cancelled yet|Abhi kuch cancel nahi/.test(A.ai().text) && (await Order.findById(oPend._id).lean()).orderStatus === 'Pending', A.ai()?.text);
await A.say('Is order ko cancel krdo');
check('repeating "cancel" is NOT a confirmation → asks again', A.oa()?.step === 'cancel_confirm' && (await Order.findById(oPend._id).lean()).orderStatus === 'Pending', A.ai()?.text);
await A.say('Nahi abhi cancel nahi karna');
check('"Nahi abhi cancel nahi karna" → kept, not cancelled', /NAHI|NOT/.test(A.ai()?.text) && (await Order.findById(oPend._id).lean()).orderStatus === 'Pending', A.ai()?.text);
await A.say('Haan ji confirm');
check('"Haan ji" with nothing open → does not cancel anything', (await Order.findById(oPend._id).lean()).orderStatus === 'Pending');

await A.say(`${oPend.orderNumber} cancel krna hai`);
check('order number + cancel → confirmation for exactly that order', A.oa()?.step === 'cancel_confirm' && A.oa().order.orderNumber === oPend.orderNumber, JSON.stringify(A.oa()));
const vCancel = A.oa().version;
await A.say('Haan ji confirm');
const cancelled = await Order.findById(oPend._id).lean();
check('"Haan ji confirm" → cancelled in the database, success only after it', cancelled.orderStatus === 'Cancelled' && /cancel ho gaya/.test(A.ai()?.text) && A.ai().orderChanged === true, A.ai()?.text);
check('…history entry by the customer, reason kept', cancelled.statusHistory.at(-1).changedByRole === 'customer' && cancelled.statusHistory.at(-1).from === 'Pending' && /customer/i.test(cancelled.cancelReason));
check('…stock restored exactly once (+2)', (await stockOf(P1)) === stock1 + 2 && cancelled.restock.status === 'done', `${await stockOf(P1)} vs ${stock1}`);
check('…one order.cancelled event (stored, not sent)', (await ev(ua, 'order.cancelled')) === 1);
await A.act('order_confirm', vCancel, 'Yes, cancel order');
check('double click on the old confirm → no second cancel, no second restock or event', (await stockOf(P1)) === stock1 + 2 && (await ev(ua, 'order.cancelled')) === 1, A.ai()?.text);
await A.say(`Cancel ${oPend.orderNumber}`);
check('cancelling it again → "already cancelled"', /already cancelled/.test(A.ai()?.text), A.ai()?.text);

// Preparing → team
const oPrep = await mkOrder(ua, 'Preparing', [line(P3, 1)]);
await A.say(`Cancel order ${oPrep.orderNumber}`);
check('Preparing → explained, offered the team, unchanged', /being prepared/.test(A.ai()?.text) && (await Order.findById(oPrep._id).lean()).orderStatus === 'Preparing', A.ai()?.text);

// Confirmed → allowed; the admin moves it on before the customer confirms → nothing cancelled
await A.say(`Cancel ${oConf.orderNumber}`);
check('Confirmed → confirmation asked', A.oa()?.step === 'cancel_confirm');
await Order.updateOne({ _id: oConf._id }, { $set: { orderStatus: 'Shipped' } });
await A.act('order_confirm', A.oa().version, 'Yes, cancel order');
check('status changed to Shipped before confirming → rechecked, NOT cancelled, explained', (await Order.findById(oConf._id).lean()).orderStatus === 'Shipped' && /shipped/i.test(A.ai()?.text) && !/has been cancelled/.test(A.ai().text), A.ai()?.text);
await Order.updateOne({ _id: oConf._id }, { $set: { orderStatus: 'Confirmed' } });

// ---------- modification ----------
console.log('\n--- modification');
const oMod = await mkOrder(ua, 'Pending', [line(P1, 1, { size: 'S', color: 'Black' }), line(P2, 1)]);
const M = chat(TA);
await M.say(`I want to change the address of order ${oMod.orderNumber}`);
check('address change → asks for the new address', M.oa()?.step === 'field' && M.oa().field === 'street', M.ai()?.text);
await M.say('abc');
check('too-short address → validation message, still asking', /complete address/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).deliveryAddress.street === 'House 5, Street 2, PH Town');
await M.say('House 77, Block C, Gulberg III');
check('street accepted → asks the city', M.oa()?.step === 'field' && M.oa().field === 'city' && M.oa().options[0] === 'Lahore', JSON.stringify(M.oa()));
await M.act('order_value', 'Lahore', 'Lahore');
check('preview: old vs new address, total unchanged, nothing saved yet', M.oa()?.step === 'modify_confirm' && M.oa().preview.before.street === 'House 5, Street 2, PH Town' && M.oa().preview.after.street === 'House 77, Block C, Gulberg III' && M.oa().preview.difference === 0
  && (await Order.findById(oMod._id).lean()).deliveryAddress.street === 'House 5, Street 2, PH Town', JSON.stringify(M.oa()));
await M.act('order_confirm', M.oa().version, 'Yes, confirm the change');
let om = await Order.findById(oMod._id).lean();
check('confirmed → address updated in the database, audit entry, no status event', om.deliveryAddress.street === 'House 77, Block C, Gulberg III' && om.modifications?.[0]?.type === 'address' && om.orderStatus === 'Pending' && (await ev(ua, 'order.status_changed')) === 0, M.ai()?.text);
check('…saved account details untouched', !(await User.findById(ua._id).lean()).address?.street);

await M.say('Change the phone number on my order to 0333 7654321');
check('phone with number in the message → preview straight away', M.oa()?.step === 'modify_confirm' && M.oa().preview.after.phone === '03337654321', M.ai()?.text);
await M.say('Nahi rehny do');
check('"Nahi rehny do" → not changed', /not been changed|change nahi kiya/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).deliveryAddress.phone === '03001234567', M.ai()?.text);
await M.say('Change the phone number on my order');
await M.say('12345');
check('invalid phone → validation, still asking', /valid Pakistani mobile/.test(M.ai()?.text));
await M.say('0321 1112223');
await M.say('yes');
check('valid phone + "yes" → updated', (await Order.findById(oMod._id).lean()).deliveryAddress.phone === '03211112223', M.ai()?.text);

// size (same product, stock unchanged)
const s1 = await stockOf(P1);
await M.say('Change size of the Sana suit in my order to L');
check('size change → preview S → L, total unchanged', M.oa()?.step === 'modify_confirm' && M.oa().preview.before.size === 'S' && M.oa().preview.after.size === 'L' && M.oa().preview.difference === 0, M.ai()?.text);
await M.act('order_confirm', M.oa().version, 'Confirm');
om = await Order.findById(oMod._id).lean();
check('…size saved, stock unchanged', om.items[0].size === 'L' && (await stockOf(P1)) === s1);
await M.say('Change the colour of the Sana suit in my order to purple');
check('unavailable colour → refused with the real options', /Black|Maroon/.test(M.ai()?.text) && om.items[0].color === 'Black', M.ai()?.text);
await M.say('no');

// quantity up: price difference shown, stock reserved
await M.say('Make the quantity of Sana suit in my order 3');
const p = M.oa()?.preview;
check('quantity 1 → 3: preview shows the total difference (+8,000, delivery becomes free)', M.oa()?.step === 'modify_confirm' && p.totalBefore === 7250 && p.totalAfter === 15000 && p.difference === 7750 && /15,000/.test(M.ai().text), M.ai()?.text + ' ' + JSON.stringify(p));
await M.act('order_confirm', M.oa().version, 'Confirm');
om = await Order.findById(oMod._id).lean();
check('…saved: qty 3, totals recomputed by the server, stock −2', om.items[0].quantity === 3 && om.totalAmount === 15000 && om.deliveryCharges === 0 && (await stockOf(P1)) === s1 - 2, JSON.stringify([om.items[0].quantity, om.totalAmount, await stockOf(P1)]));

// insufficient stock
await M.say('Make the quantity of the Noor dupatta in my order 9');
check('quantity over stock → refused, nothing saved', /Only 3 more|between 1 and/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).items[1].quantity === 1, M.ai()?.text);
await M.say('no');

// price changed since the order → team
await Product.updateOne({ _id: P2._id }, { $set: { price: 3500 } });
await M.say('Make the quantity of the Noor dupatta in my order 2');
check('price changed since ordering → no silent price, handed to the team', /price of this item has changed/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).items[1].quantity === 1, M.ai()?.text);
await Product.updateOne({ _id: P2._id }, { $set: { price: 3000 } });

// remove item: stock back
const s2 = await stockOf(P2);
await M.say('Remove the dupatta from my order');
check('remove item → preview with the lower total', M.oa()?.step === 'modify_confirm' && M.oa().preview.type === 'remove_item' && M.oa().preview.difference === -3000, M.ai()?.text);
await M.act('order_confirm', M.oa().version, 'Confirm');
om = await Order.findById(oMod._id).lean();
check('…removed, stock +1, total 12,000', om.items.length === 1 && (await stockOf(P2)) === s2 + 1 && om.totalAmount === 12000, JSON.stringify([om.items.length, await stockOf(P2), om.totalAmount]));
await M.say('Remove the suit from my order');
check('removing the last item → told to cancel instead', /cancel the order instead/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).items.length === 1, M.ai()?.text);

// Confirmed: item changes go to the team, address still allowed
await M.say(`Change the size in order ${oConf.orderNumber}`);
check('Confirmed order: item change → team, nothing changed', /can't be changed automatically/.test(M.ai()?.text) && M.ai().handoverOffered !== false, M.ai()?.text);
await M.say(`Change the address of order ${oShipped.orderNumber}`);
check('Shipped order: address change → team', /can't be changed automatically/.test(M.ai()?.text), M.ai()?.text);
await M.say('Mujhe address change krwana hai');
check('Roman Urdu "Mujhe address change krwana hai" → asks which order or the address', ['pick', 'field'].includes(M.oa()?.step), JSON.stringify(M.oa()));
await M.say('no');

// stale preview: the order changed after the summary was shown
await M.say(`Change the phone number on order ${oMod.orderNumber} to 0300 5556667`);
const vStale = M.oa()?.version;
await Order.updateOne({ _id: oMod._id }, { $set: { customerNotes: 'admin edit' } });
await M.act('order_confirm', vStale, 'Confirm');
check('order changed after the preview → nothing applied, honest message', /changed since you saw the summary/.test(M.ai()?.text) && (await Order.findById(oMod._id).lean()).deliveryAddress.phone === '03211112223', M.ai()?.text);

// language
await M.say(`Order ${oMod.orderNumber} ka phone number change karna hai`);
check('Roman Urdu change request → Roman Urdu prompt', /likh dein/.test(M.ai()?.text), M.ai()?.text);
await M.say('nahi');

// input validation
const bad = await call('POST', '/support/messages', { token: TA, session: M.session, json: { text: 'x', clientId: cid(), action: { type: 'order_confirm', value: '$where' } } });
check('invalid action values are rejected (400)', bad.status === 400);
const bad2 = await call('POST', '/support/messages', { token: TA, session: M.session, json: { text: 'x', clientId: cid(), action: { type: 'order_change', value: 'totalAmount' } } });
check('unknown change type rejected (400)', bad2.status === 400);
check('real orders untouched so far (count)', (await db.collection('orders').countDocuments({ customer: { $nin: [ua._id, ub._id, uc._id] } })) === realOrdersBefore);

// ================= Part C: in-process races =================
console.log('\n--- Part C: races, expiry, handover, Gemini hint (in-process)');
process.env.GEMINI_API_KEY = '';
process.env.N8N_WEBHOOK_BASE_URL = '';
process.env.CHATWOOT_BASE_URL = 'http://127.0.0.1:1';
process.env.CHATWOOT_ACCOUNT_ID = '1';
process.env.CHATWOOT_CHAT_INBOX_ID = '3';
process.env.CHATWOOT_CHAT_INBOX_IDENTIFIER = 'ph-chat-inbox';
process.env.CHATWOOT_BOT_TOKEN = 'ph-bot';
process.env.CHATWOOT_WEBHOOK_SECRET = 'ph-secret-' + crypto.randomBytes(8).toString('hex');
const support = await import(new URL('../../services/supportService.js', import.meta.url));
const userB = await User.findById(ub._id);
let tokC = null;
const sayC = async (text, extra = {}) => {
  const res = await support.handleCustomerMessage({ token: tokC, user: userB, body: { text, clientId: cid(), ...extra }, ...(extra.opts || {}) });
  if (res.sessionToken) { tokC = res.sessionToken; tokens.push(tokC); }
  return res;
};
const lastAi = (res) => [...res.messages].reverse().find((m) => m.role === 'ai');

// simultaneous cancels (direct service, two requests at once)
const sP3 = await stockOf(P3);
const oRace = await mkOrder(ub, 'Pending', [line(P3, 2)]);
const both = await Promise.allSettled([fs.cancelOrderAsCustomer(oRace._id, userB), fs.cancelOrderAsCustomer(oRace._id, userB)]);
const okCount = both.filter((r) => r.status === 'fulfilled' && !r.value.already).length;
check('two simultaneous cancels → exactly one cancels', okCount === 1, JSON.stringify(both.map((r) => r.status === 'fulfilled' ? (r.value.already ? 'already' : 'done') : r.reason?.message)));
check('…stock restored exactly once (+2)', (await stockOf(P3)) === sP3 + 2, `${await stockOf(P3)} vs ${sP3}`);
const ra = await Order.findById(oRace._id).lean();
check('…one history entry', ra.statusHistory.filter((h) => h.to === 'Cancelled').length === 1);
const cross = await fs.cancelOrderAsCustomer(oMod._id, userB).catch((err) => err);
check('service: another customer cannot cancel (404), order unchanged', cross?.statusCode === 404 && (await Order.findById(oMod._id).lean()).orderStatus === 'Pending');

// simultaneous cancels over the chat (two confirms of the same card at once)
const oRace2 = await mkOrder(ub, 'Pending', [line(P3, 1)]);
let res = await sayC(`Cancel ${oRace2.orderNumber}`);
const vR = lastAi(res).orderAction.version;
const evBefore = await ev(ub, 'order.cancelled');
const [r1, r2] = await Promise.all([
  sayC('Yes', { action: { type: 'order_confirm', value: String(vR) } }),
  sayC('Yes', { action: { type: 'order_confirm', value: String(vR) } }),
]);
const texts = [lastAi(r1).text, lastAi(r2).text];
check('two confirm clicks at once → one cancellation message, the other "already handled"', texts.filter((t) => /has been cancelled/.test(t)).length === 1, JSON.stringify(texts));
check('…exactly one new order.cancelled event', (await ev(ub, 'order.cancelled')) === evBefore + 1);

// concurrent modifications (same preview applied twice at once)
const oCm = await mkOrder(ub, 'Pending', [line(P1, 1), line(P3, 1)]);
const sCm = await stockOf(P1);
const fresh = await Order.findById(oCm._id).lean();
const mods = await Promise.allSettled([
  oms.applyModification(oCm._id, userB, { type: 'quantity', itemIndex: 0, quantity: 2 }, { updatedAt: fresh.updatedAt }),
  oms.applyModification(oCm._id, userB, { type: 'quantity', itemIndex: 0, quantity: 2 }, { updatedAt: fresh.updatedAt }),
]);
const cm = await Order.findById(oCm._id).lean();
check('two concurrent changes → one applied, the other refused', mods.filter((r) => r.status === 'fulfilled').length === 1 && cm.modifications.length === 1, JSON.stringify(mods.map((r) => r.status)));
check('…stock taken once (−1), reserved stock of the refused change given back', (await stockOf(P1)) === sCm - 1 && cm.items[0].quantity === 2, `${await stockOf(P1)} vs ${sCm}`);

// stock race: preview OK, stock sold out before confirming
await Product.updateOne({ _id: P3._id }, { $set: { stock: 1 } });
res = await sayC(`Make the quantity of the Raat kurta in my order ${oCm.orderNumber} 2`);
check('preview with stock available', lastAi(res).orderAction?.step === 'modify_confirm', lastAi(res).text);
await Product.updateOne({ _id: P3._id }, { $set: { stock: 0 } });
res = await sayC('Yes', { action: { type: 'order_confirm', value: String(lastAi(res).orderAction.version) } });
check('stock sold out before confirming → not applied, stock not negative', (await Order.findById(oCm._id).lean()).items[1].quantity === 1 && (await stockOf(P3)) === 0, lastAi(res).text);
await Product.updateOne({ _id: P3._id }, { $set: { stock: 5 } });

// expired action
res = await sayC(`Cancel ${oCm.orderNumber}`);
const sess = await SupportSession.findOne({ tokenHash: hashOf(tokC) });
await SupportSession.updateOne({ _id: sess._id }, { $set: { 'orderAction.expiresAt': new Date(Date.now() - 1000) } });
res = await sayC('Yes', { action: { type: 'order_confirm', value: String(lastAi(res).orderAction?.version) } });
check('expired confirmation → not cancelled, customer told', (await Order.findById(oCm._id).lean()).orderStatus === 'Pending' && /expired|no longer|purana|again/i.test(lastAi(res).text), lastAi(res).text);
res = await sayC('haan');
check('"haan" after expiry → still not cancelled', (await Order.findById(oCm._id).lean()).orderStatus === 'Pending');

// handover during a pending cancellation
res = await sayC(`Cancel ${oCm.orderNumber}`);
const vH = lastAi(res).orderAction.version;
res = await support.requestHandover({ token: tokC, user: userB, body: { reason: 'order question' } });
check('handover → AI paused', ['handover_requested', 'human_active'].includes(res.state));
const sH = await SupportSession.findOne({ tokenHash: hashOf(tokC) }).lean();
check('…the pending cancellation is closed (never applied later)', sH.orderAction?.status === 'closed' && sH.orderAction?.endedReason === 'handover');
await SupportSession.updateOne({ _id: sH._id }, { $set: { state: 'resolved' } });
res = await sayC('Yes', { action: { type: 'order_confirm', value: String(vH) } });
check('…confirming after the handover → nothing cancelled', (await Order.findById(oCm._id).lean()).orderStatus === 'Pending', lastAi(res).text);

// Gemini intent is only a hint
const aiCancel = async () => ({ data: { answer: 'I have cancelled your order!', productRefs: [], intent: 'cancel_order' } });
res = await sayC('please do the thing with it', { opts: { provider: aiCancel } });
check('Gemini "cancel_order" intent → server asks for confirmation, never says it cancelled', (await Order.findById(oCm._id).lean()).orderStatus === 'Pending' && !/I have cancelled/.test(lastAi(res).text), lastAi(res).text);
await sayC('no');

check('M2 cart still works: "Mera cart dikhao"', /khali|cart/i.test(lastAi(await sayC('Mera cart dikhao')).text));
check('M1 ordering still starts: "I want to order this"', Boolean(lastAi(await sayC('I want to order this', { productId: String(P1._id) })).checkout), 'no checkout card');
check('real orders untouched (count)', (await db.collection('orders').countDocuments()) - (await db.collection('orders').countDocuments({ customer: { $in: [ua._id, ub._id, uc._id] } })) === realOrdersBefore);
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error:', err?.stack || err);
} finally {
  await cleanup();
  check('real products, orders, users and carts unchanged', (await fingerprint()) === before);
  const left = await Promise.all([
    db.collection('users').countDocuments({ email: /@ph\.test$/ }),
    db.collection('products').countDocuments({ name: /^PH / }),
    db.collection('orders').countDocuments({ orderNumber: /^STL-261214-PH/ }),
    db.collection('supportsessions').countDocuments({ tokenHash: { $in: tokens.map(hashOf) } }),
  ]);
  check('test data removed', left.every((n) => n === 0), left.join(','));
  api.kill();
  await mongoose.disconnect();
  if (fail) console.log('\n--- API log (tail)\n' + apiLog.split('\n').slice(-25).join('\n'));
  console.log(`\nPhase H order actions: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
