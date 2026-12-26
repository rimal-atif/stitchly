// Phase C API tests — business events for email automation (Stitchly -> n8n webhook; n8n/Brevo NOT connected)
//
// Part 1 tests services/automationEvents.js directly (payloads, ids, signatures, delivery outcomes).
// Part 2 starts a SECOND copy of the API on a spare port, configured to send its events to a local stand-in
// receiver (a tiny HTTP server in this file that plays the n8n webhook), and runs the real flows through it:
// register -> order -> status change -> cancel. It also checks that a failing, unreachable or slow receiver never
// breaks registration or checkout. The running API (http://localhost:5000, or STITCHLY_API_URL; n8n not configured) is used for the "not connected" case.
//
// Only temporary records are created (emails @pc.test, products/categories starting "PC ") and all are removed
// again; a fingerprint of every real document is compared before and after.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import { idsOf, removeTestEvents } from './lib/testEvents.mjs';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const ev = await import(new URL('../../services/automationEvents.js', import.meta.url));
const { getAutomationConfig } = await import(new URL('../../config/automation.js', import.meta.url));

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = crypto.randomBytes(32).toString('hex');
const FORBIDDEN_KEYS = ['password', 'token', 'jwt', 'phone', 'street', 'postalCode', 'customerNotes', 'note', 'changedBy', 'changedByName', 'role', 'stock', 'restock', 'address', 'deliveryAddress'];
const keysDeep = (o, out = []) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { out.push(k); keysDeep(v, out); } return out; };
const leaks = (event) => keysDeep(event).filter((k) => FORBIDDEN_KEYS.includes(k));

// ---------------------------------------------------------------- stand-in n8n receiver (test only)
const received = [];
let mode = 'ok'; // ok | fail | hang
const receiver = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    received.push({ headers: req.headers, raw, body: JSON.parse(raw || 'null'), at: Date.now() });
    if (mode === 'hang') return; // never answers
    res.writeHead(mode === 'fail' ? 500 : 200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
const RECEIVER_URL = `http://127.0.0.1:${receiver.address().port}`;
const waitFor = async (pred, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const hit = received.find(pred); if (hit) return hit; await sleep(50); } return null; };

// ---------------------------------------------------------------- real-data fingerprint (before)
await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const isTestUser = (u) => /@pc\.test$/.test(u.email || '');
const fingerprint = async () => {
  const users = (await db.collection('users').find().sort({ _id: 1 }).toArray()).filter((u) => !isTestUser(u));
  const realIds = new Set(users.map((u) => String(u._id)));
  const own = async (c) => (await db.collection(c).find().sort({ _id: 1 }).toArray()).filter((d) => realIds.has(String(d.customer)));
  const products = (await db.collection('products').find().sort({ _id: 1 }).toArray()).filter((p) => !/^PC /.test(p.name));
  const categories = (await db.collection('categories').find().sort({ _id: 1 }).toArray()).filter((c) => !/^PC /.test(c.name));
  const h = (x) => crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(x)).digest('hex').slice(0, 16);
  return { users: h(users), orders: h(await own('orders')), carts: h(await own('carts')), wishlist: h(await own('wishlistitems')), products: h(products), categories: h(categories), reviews: h(await db.collection('reviews').find().sort({ _id: 1 }).toArray()) };
};
const cleanup = async () => {
  const ids = (await db.collection('users').find({ email: /@pc\.test$/ }).project({ _id: 1 }).toArray()).map((u) => u._id);
  // Stored automation events caused by this file: exact ids of its own customers/products (never names/emails)
  await removeTestEvents(db, { users: ids, products: await idsOf(db, 'products', { name: /^PC / }) });
  await db.collection('orders').deleteMany({ customer: { $in: ids } });
  await db.collection('carts').deleteMany({ customer: { $in: ids } });
  await db.collection('wishlistitems').deleteMany({ customer: { $in: ids } });
  await db.collection('products').deleteMany({ name: /^PC / });
  await db.collection('categories').deleteMany({ name: /^PC / });
  await db.collection('users').deleteMany({ email: /@pc\.test$/ });
};
await cleanup(); // leftovers from an interrupted earlier run
const before = await fingerprint();

// ================================================================ Part 1 — the event module
console.log('\n--- Configuration');
const ENV_KEYS = ['N8N_WEBHOOK_BASE_URL', 'N8N_WEBHOOK_SECRET', 'N8N_EMAIL_WORKFLOW_WEBHOOK_PATH', 'N8N_WEBHOOK_TIMEOUT_MS', 'NODE_ENV'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const setEnv = (o) => { for (const k of ENV_KEYS) delete process.env[k]; Object.assign(process.env, { NODE_ENV: 'test' }, o); };
setEnv({});
check('no URL -> delivery off', getAutomationConfig().enabled === false);
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL });
check('URL without secret -> delivery off (never sends unsigned events)', getAutomationConfig().enabled === false && /SECRET/.test(getAutomationConfig().reason));
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: 'short' });
check('secret shorter than 32 characters -> delivery off', getAutomationConfig().enabled === false);
setEnv({ N8N_WEBHOOK_BASE_URL: 'not a url', N8N_WEBHOOK_SECRET: SECRET });
check('invalid URL -> delivery off', getAutomationConfig().enabled === false);
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: SECRET, NODE_ENV: 'production' });
process.env.NODE_ENV = 'production';
check('plain http refused in production', getAutomationConfig().enabled === false && /https/.test(getAutomationConfig().reason));
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL + '/', N8N_WEBHOOK_SECRET: SECRET, N8N_EMAIL_WORKFLOW_WEBHOOK_PATH: 'webhook/stitchly-events' });
const cfg = getAutomationConfig();
check('valid config -> enabled, URL joined cleanly, default timeout 5000', cfg.enabled && cfg.url === `${RECEIVER_URL}/webhook/stitchly-events` && cfg.timeoutMs === 5000, cfg.url);

console.log('\n--- Payloads');
const user = { _id: new mongoose.Types.ObjectId(), name: 'Sana Test', email: 'sana@pc.test', phone: '0300 1112223', password: '$2a$10$hash', role: 'customer', createdAt: new Date() };
const order = {
  _id: new mongoose.Types.ObjectId(), orderNumber: 'STL-261208-TEST1', orderStatus: 'Pending', createdAt: new Date(), paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending',
  items: [{ product: new mongoose.Types.ObjectId(), name: 'PC Kurta', image: '/x.jpg', price: 2500, size: 'M', color: 'Ivory', quantity: 2, lineTotal: 5000 }],
  subtotal: 5000, deliveryCharges: 250, totalAmount: 5250, customerNotes: 'leave at gate',
  deliveryAddress: { fullName: 'Sana Test', phone: '0300 1112223', email: 'sana@pc.test', street: 'House 1, Street 2', city: 'Lahore', province: 'Punjab', postalCode: '54000' },
  statusHistory: [{ from: '', to: 'Pending', changedAt: new Date(), changedBy: new mongoose.Types.ObjectId(), changedByName: 'Admin', changedByRole: 'admin', note: 'internal' }],
};
const reg = ev.customerRegisteredEvent(user);
check('customer.registered: envelope (id, type, version, source, occurredAt)', reg.type === 'customer.registered' && reg.version === 1 && reg.source === 'stitchly' && /^[0-9a-f-]{36}$/.test(reg.id) && !Number.isNaN(Date.parse(reg.occurredAt)));
check('customer.registered: name + email only', reg.data.customer.email === 'sana@pc.test' && reg.data.customer.name === 'Sana Test' && reg.data.customer.id === String(user._id));
check('customer.registered: no password, hash, phone or role', leaks(reg).length === 0, leaks(reg).join(','));
const oc = ev.orderCreatedEvent(order, user);
check('order.created: order number, items, totals in PKR', oc.data.order.orderNumber === 'STL-261208-TEST1' && oc.data.order.items[0].unitPrice === 2500 && oc.data.order.itemCount === 2 && oc.data.order.totalAmount === 5250 && oc.data.order.currency === 'PKR');
check('order.created: city/province only, links present', oc.data.order.deliveryCity === 'Lahore' && /\/my-orders\//.test(oc.data.links.customerOrderUrl) && /\/admin\/orders\//.test(oc.data.links.adminOrderUrl));
check('order.created: no street, phone, postal code, customer notes, images or admin data', leaks(oc).length === 0 && !JSON.stringify(oc).includes('House 1') && !JSON.stringify(oc).includes('0300') && !JSON.stringify(oc).includes('/x.jpg'), leaks(oc).join(','));
const t = new Date('2026-12-08T10:00:00Z');
const sc = ev.orderStatusEvent({ ...order, orderStatus: 'Shipped', shipping: { courier: 'TCS', trackingNumber: 'T1', notes: 'internal' } }, user, { from: 'Preparing', to: 'Shipped', changedAt: t, note: 'internal note', changedByName: 'Admin' });
check('order.status_changed: from/to/time + courier and tracking', sc.type === 'order.status_changed' && sc.data.change.from === 'Preparing' && sc.data.change.to === 'Shipped' && sc.data.shipping.trackingNumber === 'T1');
check('order.status_changed: no admin note, admin name or shipping notes', leaks(sc).length === 0 && !JSON.stringify(sc).includes('internal'), leaks(sc).join(','));
const cx = ev.orderStatusEvent({ ...order, orderStatus: 'Cancelled', cancelReason: 'Out of town', cancelledAt: t }, user, { from: 'Pending', to: 'Cancelled', changedAt: t });
check('a cancellation is order.cancelled (not order.status_changed) with the reason', cx.type === 'order.cancelled' && cx.data.cancellation.reason === 'Out of town');

console.log('\n--- Idempotent ids');
check('same business fact -> same id', ev.orderCreatedEvent(order, user).id === oc.id && ev.customerRegisteredEvent(user).id === reg.id);
check('different transition or time -> different id', ev.orderStatusEvent(order, user, { from: 'Pending', to: 'Confirmed', changedAt: t }).id !== ev.orderStatusEvent(order, user, { from: 'Confirmed', to: 'Preparing', changedAt: t }).id
  && ev.orderStatusEvent(order, user, { from: 'Pending', to: 'Confirmed', changedAt: t }).id !== ev.orderStatusEvent(order, user, { from: 'Pending', to: 'Confirmed', changedAt: new Date(t.getTime() + 1000) }).id);
check('different event types never share an id', new Set([reg.id, oc.id, sc.id, cx.id]).size === 4);

console.log('\n--- Signatures');
const ts = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify(oc);
const sig = `sha256=${ev.signPayload(SECRET, ts, body)}`;
check('valid signature verifies', ev.verifySignature({ secret: SECRET, timestamp: ts, signature: sig, rawBody: body }));
check('tampered body is rejected', !ev.verifySignature({ secret: SECRET, timestamp: ts, signature: sig, rawBody: body.replace('5250', '1') }));
check('wrong secret is rejected', !ev.verifySignature({ secret: SECRET + 'x', timestamp: ts, signature: sig, rawBody: body }));
check('old timestamp (replay) is rejected', !ev.verifySignature({ secret: SECRET, timestamp: String(Number(ts) - 3600), signature: `sha256=${ev.signPayload(SECRET, String(Number(ts) - 3600), body)}`, rawBody: body }));

console.log('\n--- Delivery outcomes (stand-in receiver)');
ev._resetEmittedForTests();
setEnv({});
check('not configured -> skipped, nothing sent, no error', (await ev.deliverEvent(ev.buildEvent('order.created', 'skip-1', {}))).status === 'skipped' && received.length === 0);
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: SECRET });
const r1 = await ev.deliverEvent(oc);
const got = received.at(-1);
check('configured -> sent (HTTP 200)', r1.status === 'sent' && r1.httpStatus === 200);
check('request carries type, id, idempotency key and timestamp headers', got?.headers['x-stitchly-event'] === 'order.created' && got.headers['x-stitchly-event-id'] === oc.id && got.headers['idempotency-key'] === oc.id && /^\d+$/.test(got.headers['x-stitchly-timestamp']));
check('receiver can verify the signature of the raw body', ev.verifySignature({ secret: SECRET, timestamp: got?.headers['x-stitchly-timestamp'], signature: got?.headers['x-stitchly-signature'], rawBody: got?.raw }));
check('body is exactly the event', got?.body?.id === oc.id && got.body.data.order.orderNumber === 'STL-261208-TEST1');
const n = received.length;
const once = ev.buildEvent('order.created', `pc-dup-${crypto.randomUUID()}`, { pcUnitTest: true });
const e1 = await ev.emitEvent(() => once);
await e1.delivery;
const e2 = await ev.emitEvent(() => once);
await e2.delivery;
check('the same event is stored once and not emitted twice', e1.status === 'stored' && e2.status === 'duplicate' && received.length === n + 1);
await removeTestEvents(db, { eventIds: [once.id] }); // the unit-test event, removed by its exact id
mode = 'fail';
const r3 = await ev.deliverEvent(ev.buildEvent('order.created', 'fail-1', {}));
check('receiver answers 500 -> "failed", no exception', r3.status === 'failed' && r3.httpStatus === 500);
mode = 'ok';
setEnv({ N8N_WEBHOOK_BASE_URL: 'http://127.0.0.1:1', N8N_WEBHOOK_SECRET: SECRET });
const r4 = await ev.deliverEvent(ev.buildEvent('order.created', 'down-1', {}));
check('receiver unreachable -> "failed", no exception', r4.status === 'failed');
setEnv({ N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: SECRET, N8N_WEBHOOK_TIMEOUT_MS: '600' });
mode = 'hang';
const t0 = Date.now();
const r5 = await ev.deliverEvent(ev.buildEvent('order.created', 'hang-1', {}));
check('receiver never answers -> times out ("failed") after the configured timeout', r5.status === 'failed' && r5.error === 'timed out' && Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
mode = 'ok';
const r6 = await ev.emitEvent(() => { throw new Error('boom'); });
check('a bug while building an event cannot throw into the caller', r6.status === 'failed');
for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }

// ================================================================ Part 2 — real API flows
const startApi = async (port, extraEnv) => {
  const child = spawn(process.execPath, ['server.js'], { cwd: SERVER, env: { ...process.env, PORT: String(port), ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://localhost:${port}/api/health`)).ok) return { child, log: () => log }; } catch { /* starting */ }
  }
  child.kill();
  throw new Error(`test API on :${port} did not start:\n${log}`);
};
const api = (base) => async (method, url, { token, json, form } = {}) => {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let b;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; b = JSON.stringify(json); }
  if (form) b = form;
  const t1 = Date.now();
  const r = await fetch(`${base}/api${url}`, { method, headers, body: b });
  return { status: r.status, data: await r.json().catch(() => null), ms: Date.now() - t1 };
};
const formOf = (o) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); return f; };
const address = { fullName: 'Sana Test', phone: '0300-1112223', email: 'sana@pc.test', street: 'House 1, Street 2, Gulberg', city: 'Lahore', province: 'Punjab', postalCode: '54000' };

const PORT_A = 5091; // events -> stand-in receiver
const PORT_B = 5092; // events -> unreachable address
let A, B;
try {
  A = await startApi(PORT_A, { N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: SECRET, N8N_EMAIL_WORKFLOW_WEBHOOK_PATH: '/webhook/stitchly-events', N8N_WEBHOOK_TIMEOUT_MS: '1000' });
  B = await startApi(PORT_B, { N8N_WEBHOOK_BASE_URL: 'http://127.0.0.1:1', N8N_WEBHOOK_SECRET: SECRET });
  const callA = api(`http://localhost:${PORT_A}`);
  const callB = api(`http://localhost:${PORT_B}`);
  const callMain = api(process.env.STITCHLY_API_URL || 'http://localhost:5000');
  received.length = 0;

  console.log('\n--- Registration');
  const regRes = await callA('POST', '/auth/register', { json: { name: 'Sana Test', email: 'sana@pc.test', password: 'Secret123', phone: '0300 1112223' } });
  check('registration still works (201, token)', regRes.status === 201 && Boolean(regRes.data?.token));
  const C = regRes.data.token;
  const regEvt = await waitFor((x) => x.body?.type === 'customer.registered' && x.body.data.customer.email === 'sana@pc.test');
  check('customer.registered reached the webhook path', Boolean(regEvt) && regEvt.headers['x-stitchly-event'] === 'customer.registered');
  check('…with a valid signature', regEvt && ev.verifySignature({ secret: SECRET, timestamp: regEvt.headers['x-stitchly-timestamp'], signature: regEvt.headers['x-stitchly-signature'], rawBody: regEvt.raw }));
  check('…and without password, hash, phone or token', regEvt && leaks(regEvt.body).length === 0 && !regEvt.raw.includes('Secret123') && !regEvt.raw.includes('$2') && !regEvt.raw.includes('0300'));
  const dupReg = await callA('POST', '/auth/register', { json: { name: 'Sana Test', email: 'sana@pc.test', password: 'Secret123', phone: '0300 1112223' } });
  await sleep(400);
  check('a rejected (duplicate) registration emits nothing', dupReg.status === 409 && received.filter((x) => x.body?.type === 'customer.registered').length === 1);

  console.log('\n--- Checkout');
  const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
  await User.create({ name: 'PC Admin', email: 'admin@pc.test', password: adminPw, role: 'admin' });
  const T = (await callA('POST', '/auth/login', { json: { email: 'admin@pc.test', password: adminPw } })).data.token;
  const cat = (await callA('POST', '/admin/categories', { token: T, form: formOf({ name: 'PC Category', isActive: true }) })).data.category;
  const P = (await callA('POST', '/admin/products', { token: T, form: formOf({ name: 'PC Lawn Kurta', description: 'PC item', productType: 'Clothing', category: cat._id, isActive: true, price: 2500, stock: 5, sizes: ['M'], colors: ['Ivory'] }) })).data.product;
  check('temporary admin, category and product ready', Boolean(T && cat && P));
  const regCount = received.length;
  await callA('POST', '/cart', { token: C, json: { productId: P._id, size: 'M', color: 'Ivory', quantity: 2 } });
  const orderRes = await callA('POST', '/orders', { token: C, json: { deliveryAddress: address, customerNotes: 'please call first', paymentMethod: 'Cash on Delivery' } });
  check('order creation still works (201)', orderRes.status === 201 && /^STL-/.test(orderRes.data?.order?.orderNumber || ''), orderRes.data?.message);
  const O = orderRes.data.order;
  check('stock deducted and bag emptied as before', (await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(P._id) })).stock === 3 && (await callA('GET', '/cart', { token: C })).data.items.length === 0);
  const ocEvt = await waitFor((x) => x.body?.type === 'order.created' && x.body.data.order.orderNumber === O.orderNumber);
  check('order.created sent once, with order number, items and totals', Boolean(ocEvt) && ocEvt.body.data.order.items[0].quantity === 2 && ocEvt.body.data.order.totalAmount === O.totalAmount && ocEvt.body.data.customer.email === 'sana@pc.test');
  check('order.created leaves out street, phone, postal code and customer notes', ocEvt && leaks(ocEvt.body).length === 0 && !ocEvt.raw.includes('House 1') && !ocEvt.raw.includes('please call first') && !ocEvt.raw.includes('54000'));
  const emptyOrder = await callA('POST', '/orders', { token: C, json: { deliveryAddress: address } });
  await sleep(400);
  check('a refused order (empty bag) emits nothing', emptyOrder.status === 400 && received.filter((x) => x.body?.type === 'order.created').length === 1 && received.length === regCount + 1);

  console.log('\n--- Status changes');
  const s1 = await callA('PATCH', `/admin/orders/${O._id}/status`, { token: T, json: { status: 'Confirmed', note: 'internal admin note' } });
  check('status update still works', s1.status === 200 && s1.data.order.orderStatus === 'Confirmed', s1.data?.message);
  const scEvt = await waitFor((x) => x.body?.type === 'order.status_changed' && x.body.data.change.to === 'Confirmed');
  check('order.status_changed sent (Pending -> Confirmed)', Boolean(scEvt) && scEvt.body.data.change.from === 'Pending' && scEvt.body.data.order.status === 'Confirmed');
  check('admin note and admin identity are not in the event', scEvt && !scEvt.raw.includes('internal admin note') && !scEvt.raw.includes('PC Admin'));
  const again = await callA('PATCH', `/admin/orders/${O._id}/status`, { token: T, json: { status: 'Confirmed' } });
  await sleep(400);
  check('repeating the same change is refused and emits nothing', again.status === 409 && received.filter((x) => x.body?.type === 'order.status_changed').length === 1);
  const s2 = await callA('PATCH', `/admin/orders/${O._id}/status`, { token: T, json: { status: 'Cancelled', cancelReason: 'Customer asked to cancel' } });
  check('cancellation still works and restores stock', s2.status === 200 && s2.data.order.orderStatus === 'Cancelled' && (await db.collection('products').findOne({ _id: new mongoose.Types.ObjectId(P._id) })).stock === 5);
  const cxEvt = await waitFor((x) => x.body?.type === 'order.cancelled');
  await sleep(300);
  check('order.cancelled sent once with the reason', Boolean(cxEvt) && cxEvt.body.data.cancellation.reason === 'Customer asked to cancel' && received.filter((x) => x.body?.type === 'order.cancelled').length === 1);
  check('…and no extra order.status_changed for the cancellation', received.filter((x) => x.body?.type === 'order.status_changed').length === 1);
  check('every delivered event has a unique id', new Set(received.map((x) => x.body?.id)).size === received.length);

  console.log('\n--- n8n failing, slow or unreachable never breaks the shop');
  mode = 'fail';
  const r500 = await callA('POST', '/auth/register', { json: { name: 'Hina Test', email: 'hina@pc.test', password: 'Secret123', phone: '0300 1112224' } });
  check('webhook answering 500: registration still 201', r500.status === 201);
  mode = 'hang';
  const slow = await callA('POST', '/auth/register', { json: { name: 'Omar Test', email: 'omar@pc.test', password: 'Secret123', phone: '0300 1112225' } });
  check('webhook never answering: registration still 201 and not delayed by the 1 s webhook timeout', slow.status === 201 && slow.ms < regRes.ms + 700, `${slow.ms} ms vs ${regRes.ms} ms normally`);
  const C3 = slow.data.token;
  await callA('POST', '/cart', { token: C3, json: { productId: P._id, size: 'M', color: 'Ivory', quantity: 1 } });
  const slowOrder = await callA('POST', '/orders', { token: C3, json: { deliveryAddress: { ...address, fullName: 'Omar Test' } } });
  check('webhook never answering: order still 201 and not delayed', slowOrder.status === 201 && slowOrder.ms < 900, `${slowOrder.ms} ms`);
  mode = 'ok';
  const down = await callB('POST', '/auth/register', { json: { name: 'Zara Test', email: 'zara@pc.test', password: 'Secret123', phone: '0300 1112226' } });
  check('n8n unreachable: registration still 201', down.status === 201);
  await callB('POST', '/cart', { token: down.data.token, json: { productId: P._id, size: 'M', color: 'Ivory', quantity: 1 } });
  const downOrder = await callB('POST', '/orders', { token: down.data.token, json: { deliveryAddress: { ...address, fullName: 'Zara Test' } } });
  check('n8n unreachable: order still 201', downOrder.status === 201, downOrder.data?.message);
  const downStatus = await callB('PATCH', `/admin/orders/${downOrder.data.order._id}/status`, { token: T, json: { status: 'Cancelled', cancelReason: 'test' } });
  check('n8n unreachable: status change / cancellation still 200', downStatus.status === 200);
  await sleep(500);
  check('unreachable n8n is logged without the secret', /could not be delivered to n8n/.test(B.log()) && !B.log().includes(SECRET));

  console.log('\n--- n8n not configured (the running API)');
  const main = await callMain('POST', '/auth/register', { json: { name: 'Noor Test', email: 'noor@pc.test', password: 'Secret123', phone: '0300 1112227' } });
  check('registration on the unconfigured API works', main.status === 201);
  const health = await callMain('GET', '/health');
  check('health endpoint does not expose any n8n setting', health.status === 200 && !JSON.stringify(health.data).toLowerCase().includes('n8n'));
} catch (err) {
  check('event flow tests ran to the end without crashing', false, err.message);
} finally {
  A?.child.kill();
  B?.child.kill();
  receiver.closeAllConnections?.();
  receiver.close();
}

// ---------------------------------------------------------------- cleanup + real data unchanged
await cleanup();
check('cleanup removed every PC record', (await db.collection('users').countDocuments({ email: /@pc\.test$/ })) === 0 && (await db.collection('products').countDocuments({ name: /^PC / })) === 0);
const after = await fingerprint();
check('real customers, orders, carts, wishlists, reviews, products and categories unchanged', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(Object.keys(before).filter((k) => before[k] !== after[k])));

await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
