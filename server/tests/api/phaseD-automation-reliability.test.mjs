// Phase D (communication Phase 1) API tests — persistent automation events + the signed n8n automation API.
//
// Isolation: this file never touches the real database. It runs two extra copies of the API against a SEPARATE
// test database on the same MongoDB server ("<your db>_automation_test"), creates everything it needs there
// (admin, category, products, customers) and empties that test database again at the end. A fingerprint of the
// real database is taken before and after to prove nothing in it changed.
//   API "S1" (:5093) pushes events to a stand-in n8n receiver in this file (no real n8n, Brevo or WAHA).
//   API "S2" (:5094) points at an address where nothing listens — "n8n is down".
// The main API on :5000 (automation API not configured) is used only to check that it answers 503.
// Reliability fixes (H1 catch-up, M1 accepted status, M3 index readiness, L6 test cleanup, L7 retention) are tested
// at the end: catch-up with two more APIs on the test database (:5095, :5096, n8n not configured), index readiness
// with APIs on a second, throw-away test database "<your db>_automation_fresh_test" (:5097, :5098).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
process.env.NODE_ENV = 'test'; // keeps the event module quiet in this process

// ---------------------------------------------------------------- the separate test database
const mainUri = process.env.MONGO_URI;
const testUriObj = new URL(mainUri);
const mainDbName = testUriObj.pathname.replace(/^\//, '') || 'test';
const TEST_DB = `${mainDbName}_automation_test`;
testUriObj.pathname = `/${TEST_DB}`;
const TEST_URI = testUriObj.toString();
if (!TEST_DB.endsWith('_automation_test') || TEST_DB === mainDbName) throw new Error('refusing to run: test database name is not isolated');

const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const { default: AutomationEvent } = await import(new URL('../../models/AutomationEvent.js', import.meta.url));
const ev = await import(new URL('../../services/automationEvents.js', import.meta.url));
const readiness = await import(new URL('../../services/automationReadiness.js', import.meta.url));
const { removeTestEvents } = await import(new URL('./lib/testEvents.mjs', import.meta.url));

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT_SECRET = crypto.randomBytes(32).toString('hex'); // Stitchly -> n8n
const IN_SECRET = crypto.randomBytes(32).toString('hex'); // n8n -> Stitchly

// ---------------------------------------------------------------- stand-in n8n receiver (test only)
const received = [];
let mode = 'ok'; // ok | hang
const receiver = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    received.push({ headers: req.headers, raw, body: JSON.parse(raw || 'null') });
    if (mode === 'hang') return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
const RECEIVER_URL = `http://127.0.0.1:${receiver.address().port}`;

// ---------------------------------------------------------------- real-data fingerprint (main database, read only)
const mainConn = await mongoose.createConnection(mainUri).asPromise();
const fingerprint = async () => {
  const out = {};
  for (const c of ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'wishlistitems', 'automationevents']) {
    const docs = await mainConn.db.collection(c).find().sort({ _id: 1 }).toArray();
    out[c] = `${docs.length}:${crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(docs)).digest('hex').slice(0, 16)}`;
  }
  return out;
};
const before = await fingerprint();

// ---------------------------------------------------------------- test database
await mongoose.connect(TEST_URI);
const tdb = mongoose.connection.db;
if (tdb.databaseName !== TEST_DB) throw new Error('connected to the wrong database');
const emptyTestDb = async () => {
  if (mongoose.connection.db.databaseName !== TEST_DB) throw new Error('refusing to clean a non-test database');
  for (const { name } of await tdb.listCollections().toArray()) await tdb.collection(name).deleteMany({});
};
await emptyTestDb();
await AutomationEvent.syncIndexes(); // make sure unique + TTL indexes exist before testing them
const events = (filter = {}) => AutomationEvent.find(filter).sort({ createdAt: 1 }).lean();
const waitForEvent = async (filter, pred = () => true, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const doc = await AutomationEvent.findOne(filter).lean();
    if (doc && pred(doc)) return doc;
    await sleep(60);
  }
  return AutomationEvent.findOne(filter).lean();
};

// ---------------------------------------------------------------- helpers for the spawned APIs
const startApi = async (port, extraEnv) => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: SERVER,
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), MONGO_URI: TEST_URI, N8N_INBOUND_SECRET: IN_SECRET, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
const api = (port) => async (method, url, { token, json, form } = {}) => {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let b;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; b = JSON.stringify(json); }
  if (form) b = form;
  const t1 = Date.now();
  const r = await fetch(`http://localhost:${port}/api${url}`, { method, headers, body: b });
  return { status: r.status, data: await r.json().catch(() => null), ms: Date.now() - t1 };
};
const formOf = (o) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); return f; };

/** A request signed the way n8n will sign it. `tamper` lets a test break one part on purpose. */
const signedCall = (port) => async (method, url, body, tamper = {}) => {
  const path = `/api${url}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = tamper.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = tamper.nonce ?? crypto.randomBytes(16).toString('hex');
  const signature = tamper.signature ?? `sha256=${ev.signRequest(tamper.secret ?? IN_SECRET, { timestamp, nonce, method, path: tamper.signedPath ?? path, rawBody: tamper.signedBody ?? raw })}`;
  const headers = { 'X-Stitchly-Timestamp': timestamp, 'X-Stitchly-Nonce': nonce, 'X-Stitchly-Signature': signature };
  if (tamper.omit) delete headers[tamper.omit];
  if (tamper.bearer) headers.Authorization = `Bearer ${tamper.bearer}`;
  if (raw) headers['Content-Type'] = 'application/json';
  const r = await fetch(`http://localhost:${port}${path}`, { method, headers, body: raw || undefined });
  return { status: r.status, data: await r.json().catch(() => null), nonce, timestamp };
};

const FORBIDDEN_KEYS = ['password', 'token', 'jwt', 'street', 'postalCode', 'customerNotes', 'note', 'changedBy', 'changedByName', 'role', 'deliveryAddress', 'notes'];
const keysDeep = (o, out = []) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { out.push(k); keysDeep(v, out); } return out; };
const leaks = (payload) => keysDeep(payload).filter((k) => FORBIDDEN_KEYS.includes(k));
const address = (name, email) => ({ fullName: name, phone: '0300-1112223', email, street: 'House 1, Street 2, Gulberg', city: 'Lahore', province: 'Punjab', postalCode: '54000' });

const PORT_S1 = 5093;
const PORT_S2 = 5094;
let S1, S2;
const extra = []; // further APIs started by the reliability-fix sections
try {
  // Catch-up is switched off on S1/S2 so the lifecycle checks see only live events; it is tested on S3/S4 below.
  const lifecycleEnv = { AUTOMATION_PUSH_GRACE_SECONDS: '0', AUTOMATION_CLAIM_SECONDS: '60', AUTOMATION_MAX_ATTEMPTS: '3', AUTOMATION_CATCHUP_ENABLED: 'false' };
  S1 = await startApi(PORT_S1, { N8N_WEBHOOK_BASE_URL: RECEIVER_URL, N8N_WEBHOOK_SECRET: OUT_SECRET, N8N_WEBHOOK_TIMEOUT_MS: '1000', ...lifecycleEnv });
  S2 = await startApi(PORT_S2, { N8N_WEBHOOK_BASE_URL: 'http://127.0.0.1:1', N8N_WEBHOOK_SECRET: OUT_SECRET, ...lifecycleEnv });
  const call = api(PORT_S1);
  const callDown = api(PORT_S2);
  const signed = signedCall(PORT_S1);

  // ============================================================ model and indexes
  console.log('\n--- Model and indexes');
  const idx = await AutomationEvent.collection.indexes();
  check('unique index on eventId', idx.some((i) => i.key.eventId === 1 && i.unique));
  check('TTL index on expiresAt (completed records clean themselves up)', idx.some((i) => i.key.expiresAt === 1 && i.expireAfterSeconds === 0));
  // L7 real TTL proof, checked at the end (MongoDB's TTL monitor runs about once a minute):
  const ttlSent = ev.eventIdFor('order.created', 'pd-ttl-sent');
  const ttlUnresolved = ['pending', 'accepted', 'processing', 'failed'].map((st) => ({ st, id: ev.eventIdFor('order.created', `pd-ttl-${st}`) }));
  const ttlStart = Date.now();
  await AutomationEvent.create({ eventId: ttlSent, type: 'order.created', occurredAt: new Date(), payload: { pdUnitTest: true }, status: 'sent', acknowledgedAt: new Date(Date.now() - 91 * 86400e3), expiresAt: new Date(Date.now() - 1000) });
  for (const { st, id } of ttlUnresolved) {
    await AutomationEvent.create({ eventId: id, type: 'order.created', occurredAt: new Date(Date.now() - 200 * 86400e3), payload: { pdUnitTest: true }, status: st, nextAttemptAt: new Date(Date.now() + 365 * 86400e3), ...(st === 'processing' ? { claim: { token: 'x', expiresAt: new Date(Date.now() + 365 * 86400e3) } } : {}) });
  }
  check('index for due pending events', idx.some((i) => i.key.status === 1 && i.key.nextAttemptAt === 1));

  // ============================================================ fixtures (test database only)
  const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
  await User.create({ name: 'PD Admin', email: 'admin@pd.test', password: adminPw, role: 'admin' });
  const T = (await call('POST', '/auth/login', { json: { email: 'admin@pd.test', password: adminPw } })).data.token;
  const cat = (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'PD Category', isActive: true }) })).data.category;
  const mk = async (name, stock) => (await call('POST', '/admin/products', { token: T, form: formOf({ name, description: 'PD item', productType: 'Clothing', category: cat._id, isActive: true, price: 2000, stock, sizes: [], colors: [] }) })).data.product;
  const P = await mk('PD Lawn Kurta', 50);
  const L = await mk('PD Stock Watch', 8);
  check('fixtures ready in the test database', Boolean(T && cat && P && L));
  const order = async (token, productId, qty, who) => {
    await call('POST', '/cart', { token, json: { productId, quantity: qty } });
    return call('POST', '/orders', { token, json: { deliveryAddress: address(who, `${who.toLowerCase()}@pd.test`) } });
  };

  // ============================================================ 1 + 18: registration
  console.log('\n--- Registration');
  const reg = await call('POST', '/auth/register', { json: { name: 'Sana', email: 'sana@pd.test', password: 'Secret123', phone: '0300 1112223' } });
  check('registration still works (201 + token)', reg.status === 201 && Boolean(reg.data?.token));
  const C = reg.data.token;
  const sanaId = reg.data.user?._id || reg.data.user?.id;
  const regEvt = await waitForEvent({ type: 'customer.registered', 'payload.customer.email': 'sana@pd.test' }, (d) => d.status !== 'pending');
  check('1. registration stores a customer.registered event', Boolean(regEvt));
  check('M1 webhook 2xx -> "accepted" (received by n8n), not "sent"', regEvt?.status === 'accepted' && Boolean(regEvt.acceptedAt) && received.some((x) => x.body?.id === regEvt.eventId));
  check('M1 accepted is not completed: no acknowledgedAt, re-offered only after the 15-minute confirmation timeout', regEvt && !regEvt.acknowledgedAt && Math.abs(new Date(regEvt.nextAttemptAt) - new Date(regEvt.acceptedAt) - 900e3) < 5e3);
  check('live push envelope says origin "live" (no recoveredAt)', received.find((x) => x.body?.id === regEvt?.eventId)?.body.origin === 'live' && !('recoveredAt' in (received.find((x) => x.body?.id === regEvt?.eventId)?.body || {})));
  check('   …push carries the stored event id', received.find((x) => x.body?.id === regEvt?.eventId)?.headers['x-stitchly-event-id'] === regEvt?.eventId);
  check('   …payload has no password, hash, token or phone (no WhatsApp consent)', regEvt && leaks(regEvt.payload).length === 0 && !JSON.stringify(regEvt.payload).includes('0300') && !regEvt.payload.customer.whatsapp);
  check('L7 an accepted (unconfirmed) event has no expiry date', regEvt && regEvt.expiresAt === undefined);
  const newUser = await User.findOne({ email: 'sana@pd.test' }).lean();
  check('new customers start with no WhatsApp and no marketing consent', newUser.communication?.whatsapp?.optedIn === false && newUser.communication?.marketingEmail?.optedIn === false);
  const me = await call('GET', '/auth/me', { token: C });
  check('login session (/auth/me) still works', me.status === 200 && me.data.user.email === 'sana@pd.test' && !me.data.user.password);

  // ============================================================ 2 + 6 + 18: order creation and low stock
  console.log('\n--- Checkout and low-stock alerts');
  const o1 = await order(C, L._id, 4, 'Sana'); // 8 -> 4 crosses the threshold (5)
  check('order creation still works (201)', o1.status === 201, o1.data?.message);
  const O1 = o1.data.order;
  check('stock deducted and bag emptied as before', (await tdb.collection('products').findOne({ _id: new mongoose.Types.ObjectId(L._id) })).stock === 4 && (await call('GET', '/cart', { token: C })).data.items.length === 0);
  const ocEvt = await waitForEvent({ type: 'order.created', 'payload.order.orderNumber': O1.orderNumber });
  check('2. order creation stores an order.created event', Boolean(ocEvt) && ocEvt.payload.order.totalAmount === O1.totalAmount);
  check('   …without street, phone, postal code or customer notes', ocEvt && leaks(ocEvt.payload).length === 0 && !JSON.stringify(ocEvt.payload).includes('House 1') && !JSON.stringify(ocEvt.payload).includes('0300'));
  const low1 = await waitForEvent({ type: 'inventory.low_stock', 'payload.product.id': String(L._id) });
  check('6. crossing the low-stock threshold (8 -> 4) stores inventory.low_stock', Boolean(low1) && low1.payload.product.stock === 4 && low1.payload.product.previousStock === 8 && low1.payload.product.threshold === 5 && low1.payload.product.name === 'PD Stock Watch');
  check('   …with sku null (products have no SKU) and admin links', low1?.payload.product.sku === null && /\/admin\/products\//.test(low1?.payload.links.adminProductUrl || ''));

  // ============================================================ 7: no repeats while already low
  const inv1 = await call('PATCH', `/admin/inventory/${L._id}/stock`, { token: T, json: { stock: 3, expectedStock: 4 } });
  check('admin inventory update still works', inv1.status === 200 && inv1.data.product.stock === 3, inv1.data?.message);
  await order(C, L._id, 1, 'Sana'); // 3 -> 2
  const prodStock = await call('PATCH', `/admin/products/${L._id}/stock`, { token: T, json: { stock: 2 } });
  check('admin product stock update still works', prodStock.status === 200 && prodStock.data.product.stock === 2);
  await sleep(300);
  check('7. further updates below the threshold create no new low-stock alert', (await events({ type: 'inventory.low_stock' })).length === 1);

  // ============================================================ 8: refill, then cross again
  await call('PATCH', `/admin/inventory/${L._id}/stock`, { token: T, json: { stock: 20 } });
  await sleep(10);
  await call('PATCH', `/admin/products/${L._id}/stock`, { token: T, json: { stock: 5 } }); // 20 -> 5 (at the threshold)
  await sleep(300);
  const lows = await events({ type: 'inventory.low_stock' });
  check('8. after a refill, crossing again creates a new low-stock alert', lows.length === 2 && lows[1].payload.product.previousStock === 20 && lows[1].payload.product.stock === 5 && lows[0].eventId !== lows[1].eventId);
  await call('PATCH', `/admin/inventory/${L._id}/stock`, { token: T, json: { stock: 0 } }); // 5 -> 0
  const out1 = await waitForEvent({ type: 'inventory.out_of_stock' });
  check('reaching 0 stores inventory.out_of_stock', Boolean(out1) && out1.payload.product.stock === 0 && out1.payload.product.previousStock === 5);
  await call('PATCH', `/admin/inventory/${L._id}/stock`, { token: T, json: { stock: 30 } });
  const fullForm = (stock) => formOf({ name: 'PD Stock Watch', description: 'PD item', productType: 'Clothing', category: cat._id, isActive: true, price: 2000, stock, expectedStock: 30, sizes: [], colors: [], existingImages: [] }); // expectedStock: the stock the form was opened with (as the admin page sends it)
  const edit = await call('PUT', `/admin/products/${L._id}`, { token: T, form: fullForm(0) }); // 30 -> 0 in the product editor
  await sleep(300);
  check('product editor still saves', edit.status === 200 && edit.data.product.stock === 0, edit.data?.message);
  check('a drop from above the threshold straight to 0 gives one out_of_stock alert (no extra low_stock)', (await events({ type: 'inventory.out_of_stock' })).length === 2 && (await events({ type: 'inventory.low_stock' })).length === 2);
  await call('PATCH', `/admin/inventory/${L._id}/stock`, { token: T, json: { stock: 0 } });
  await sleep(200);
  check('setting 0 again (no change) creates nothing', (await events({ type: 'inventory.out_of_stock' })).length === 2);

  // ============================================================ 3 + 4: status changes and cancellation
  console.log('\n--- Status changes');
  const s1 = await call('PATCH', `/admin/orders/${O1._id}/status`, { token: T, json: { status: 'Confirmed', note: 'internal admin note' } });
  check('status update still works', s1.status === 200 && s1.data.order.orderStatus === 'Confirmed');
  check('admin order response does not include the consent block', s1.data.order.customer && s1.data.order.customer.communication === undefined && s1.data.order.customer.email === 'sana@pd.test');
  const scEvt = await waitForEvent({ type: 'order.status_changed', 'payload.order.id': String(O1._id) });
  check('3. status change stores order.status_changed (Pending -> Confirmed)', scEvt?.payload.change.from === 'Pending' && scEvt.payload.change.to === 'Confirmed' && !JSON.stringify(scEvt.payload).includes('internal admin note'));
  const cx = await call('PATCH', `/admin/orders/${O1._id}/status`, { token: T, json: { status: 'Cancelled', cancelReason: 'Customer asked' } });
  check('cancellation still works', cx.status === 200 && cx.data.order.orderStatus === 'Cancelled');
  const cxEvt = await waitForEvent({ type: 'order.cancelled', 'payload.order.id': String(O1._id) });
  check('4. cancellation stores order.cancelled with the reason', cxEvt?.payload.cancellation.reason === 'Customer asked');
  check('   …and no order.status_changed for the cancellation', (await events({ type: 'order.status_changed', 'payload.order.id': String(O1._id) })).length === 1);

  // ============================================================ 5: shipping updates
  console.log('\n--- Shipping updates');
  const o2 = await order(C, P._id, 1, 'Sana');
  const O2 = o2.data.order;
  await call('PATCH', `/admin/orders/${O2._id}/status`, { token: T, json: { status: 'Confirmed' } });
  await call('PATCH', `/admin/orders/${O2._id}/status`, { token: T, json: { status: 'Preparing' } });
  const sh1 = await call('PATCH', `/admin/orders/${O2._id}/shipping`, { token: T, json: { courier: 'TCS', trackingNumber: 'TCS-1001', notes: 'fragile, internal' } });
  check('shipping update still works', sh1.status === 200 && sh1.data.order.shipping.trackingNumber === 'TCS-1001');
  const shEvt = await waitForEvent({ type: 'order.shipping_updated', 'payload.order.id': String(O2._id) });
  check('5. shipping details store order.shipping_updated', shEvt?.payload.shipping.courier === 'TCS' && shEvt.payload.shipping.trackingNumber === 'TCS-1001' && shEvt.payload.shipping.trackingUrl === null);
  check('   …with customer id/email and order number, without internal notes', shEvt?.payload.customer.email === 'sana@pd.test' && shEvt.payload.order.orderNumber === O2.orderNumber && !JSON.stringify(shEvt.payload).includes('fragile'));
  await call('PATCH', `/admin/orders/${O2._id}/shipping`, { token: T, json: { courier: 'TCS', trackingNumber: 'TCS-1001', notes: 'changed internal note only' } });
  await sleep(300);
  check('a notes-only edit emits nothing', (await events({ type: 'order.shipping_updated' })).length === 1);
  await call('PATCH', `/admin/orders/${O2._id}/shipping`, { token: T, json: { courier: 'TCS', trackingNumber: 'TCS-2002' } });
  await sleep(300);
  const shs = await events({ type: 'order.shipping_updated' });
  check('a changed tracking number emits a new event', shs.length === 2 && shs[1].payload.shipping.trackingNumber === 'TCS-2002' && shs[1].payload.shipping.changedFields.join() === 'trackingNumber');

  // ============================================================ WhatsApp consent in payloads
  console.log('\n--- Consent');
  const optedIn = await User.create({ name: 'Hina', email: 'hina@pd.test', password: 'Secret123', phone: '0301 2223334', role: 'customer', communication: { whatsapp: { optedIn: true, optedInAt: new Date(), phone: '0301-2223334', source: 'test' } } });
  const H = (await call('POST', '/auth/login', { json: { email: 'hina@pd.test', password: 'Secret123' } })).data.token;
  const o3 = await order(H, P._id, 1, 'Hina');
  const waEvt = await waitForEvent({ type: 'order.created', 'payload.order.orderNumber': o3.data.order.orderNumber });
  check('opted-in customer: order event carries the WhatsApp number in international form', waEvt?.payload.customer.whatsapp?.phone === '923012223334');
  check('customer with a phone but no consent: no WhatsApp number in events', !ocEvt.payload.customer.whatsapp);
  check('an opt-out after the opt-in removes the number', ev.whatsappContactOf({ communication: { whatsapp: { optedIn: true, optedInAt: new Date('2026-01-01'), optedOutAt: new Date('2026-02-01'), phone: '03012223334' } } }) === null);
  check('marketing consent is separate from WhatsApp consent', optedIn.communication.marketingEmail.optedIn === false);

  // ============================================================ 9: duplicate ids
  console.log('\n--- Duplicates');
  const dupEvent = ev.buildEvent('order.created', `pd-dup-${crypto.randomUUID()}`, { pdUnitTest: true });
  const d1 = await ev.emitEvent(() => dupEvent);
  const d2 = await ev.emitEvent(() => dupEvent);
  await Promise.all([d1.delivery, d2.delivery]);
  check('9. the same event id is stored once; the second emit is reported as duplicate', d1.status === 'stored' && d2.status === 'duplicate' && (await AutomationEvent.countDocuments({ eventId: dupEvent.id })) === 1);
  let dupErr = null;
  try { await AutomationEvent.create({ eventId: dupEvent.id, type: 'x', occurredAt: new Date(), payload: {}, expiresAt: new Date(Date.now() + 1e6) }); } catch (e) { dupErr = e; }
  check('   …the database itself refuses a second record with that id', dupErr?.code === 11000);
  const sameFact = await Promise.all([1, 2, 3].map(() => ev.storeEvent(ev.buildEvent('order.created', 'pd-race', { pdUnitTest: true }))));
  check('   …three simultaneous stores of one fact give exactly one record', sameFact.filter((r) => r.status === 'stored').length === 1 && (await AutomationEvent.countDocuments({ eventId: ev.eventIdFor('order.created', 'pd-race') })) === 1);

  // ============================================================ 17: n8n unavailable or slow
  console.log('\n--- n8n unavailable or slow');
  const down = await callDown('POST', '/auth/register', { json: { name: 'Zara', email: 'zara@pd.test', password: 'Secret123', phone: '0300 1112226' } });
  check('n8n unreachable: registration still 201', down.status === 201);
  const downEvt = await waitForEvent({ 'payload.customer.email': 'zara@pd.test' }, (d) => d.attempts >= 1);
  check('17. the event is stored even though n8n is unreachable', Boolean(downEvt));
  check('    …it stays pending with the failure recorded (no URL or secret in it)', downEvt?.status === 'pending' && /push failed/.test(downEvt.lastError) && !downEvt.lastError.includes('127.0.0.1') && !downEvt.lastError.includes(OUT_SECRET));
  check('L7 a pending event has no expiry date', downEvt && downEvt.expiresAt === undefined);
  const downOrder = await (async () => { await callDown('POST', '/cart', { token: down.data.token, json: { productId: P._id, quantity: 1 } }); return callDown('POST', '/orders', { token: down.data.token, json: { deliveryAddress: address('Zara', 'zara@pd.test') } }); })();
  check('n8n unreachable: order still 201 and stored as pending', downOrder.status === 201 && (await waitForEvent({ type: 'order.created', 'payload.customer.email': 'zara@pd.test' }, (d) => d.attempts >= 1))?.status === 'pending');
  mode = 'hang';
  const slow = await call('POST', '/auth/register', { json: { name: 'Omar', email: 'omar@pd.test', password: 'Secret123', phone: '0300 1112225' } });
  check('n8n never answering: registration still 201 and not held up by the 1 s timeout', slow.status === 201 && slow.ms < reg.ms + 700, `${slow.ms} ms vs ${reg.ms} ms`);
  const slowEvt = await waitForEvent({ 'payload.customer.email': 'omar@pd.test' }, (d) => d.attempts >= 1, 5000);
  mode = 'ok';
  check('a timeout is treated as ambiguous: event stays pending, noted as possibly received', slowEvt?.status === 'pending' && /timed out \(n8n may still have received it\)/.test(slowEvt.lastError));

  // ============================================================ 14, 15, 16: authentication of the automation API
  console.log('\n--- Automation API authentication');
  // (these use the ack of the registration event, so they do not claim anything the claim tests below need)
  const ackPath = `/automation/events/${regEvt.eventId}/ack`;
  const DONE = { status: 'completed' };
  check('M1 an ack without an explicit status -> 400 (acceptance is never mistaken for completion)', (await signed('POST', ackPath)).status === 400 && (await signed('POST', ackPath, { status: 'ok' })).status === 400);
  check('M1 the accepted event is still accepted after the rejected acks', (await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean()).status === 'accepted');
  const firstAck = await signed('POST', ackPath, DONE);
  check('valid signature is accepted', firstAck.status === 200);
  const regDone = await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean();
  check('M1 ack "completed" -> sent, with acknowledgedAt', firstAck.data?.status === 'sent' && regDone.status === 'sent' && Boolean(regDone.acknowledgedAt));
  check('L7 becoming sent sets the expiry: acknowledgedAt + 90 days', Math.abs(new Date(regDone.expiresAt) - new Date(regDone.acknowledgedAt) - 90 * 86400e3) < 1000);
  check('14. missing signature -> 401', (await signed('GET', '/automation/events/pending', undefined, { omit: 'X-Stitchly-Signature' })).status === 401);
  check('    wrong secret -> 401', (await signed('GET', '/automation/events/pending', undefined, { secret: OUT_SECRET })).status === 401);
  check('    signature of another path -> 401', (await signed('GET', '/automation/events/pending?limit=100', undefined, { signedPath: '/api/automation/events/pending?limit=1' })).status === 401);
  check('    tampered body -> 401', (await signed('POST', `/automation/events/${regEvt.eventId}/delivery`, { channel: 'email', status: 'delivered' }, { signedBody: JSON.stringify({ channel: 'email', status: 'failed' }) })).status === 401);
  const stale = await signed('GET', '/automation/events/pending', undefined, { timestamp: String(Math.floor(Date.now() / 1000) - 600) });
  check('15. stale timestamp (10 min old) -> 401', stale.status === 401 && /timestamp/.test(stale.data?.message || ''));
  check('    timestamp from the future -> 401', (await signed('GET', '/automation/events/pending', undefined, { timestamp: String(Math.floor(Date.now() / 1000) + 600) })).status === 401);
  const once = await signed('POST', ackPath, DONE);
  const replay = await signed('POST', ackPath, DONE, { nonce: once.nonce, timestamp: once.timestamp });
  check('    the same signed request replayed -> 401', once.status === 200 && replay.status === 401 && /already used/.test(replay.data?.message || ''));
  const adminJwt = await fetch(`http://localhost:${PORT_S1}/api/automation/events/pending`, { headers: { Authorization: `Bearer ${T}` } });
  const customerJwt = await fetch(`http://localhost:${PORT_S1}/api/automation/events/${regEvt.eventId}/ack`, { method: 'POST', headers: { Authorization: `Bearer ${C}` } });
  check('16. admin JWT without signature -> 401', adminJwt.status === 401);
  check('    customer JWT without signature -> 401', customerJwt.status === 401);
  check('    admin JWT plus a bad signature -> 401', (await signed('GET', '/automation/events/pending', undefined, { bearer: T, secret: 'x'.repeat(64) })).status === 401);
  const unconfigured = await fetch(`${process.env.STITCHLY_API_URL || 'http://localhost:5000'}/api/automation/events/pending`);
  // The main API either has no inbound secret (automation API off -> 503) or has one (unsigned call -> 401); never 200
  const unconfiguredMsg = (await unconfigured.json()).message || '';
  check('    main API: unsigned call refused (503 when N8N_INBOUND_SECRET is unset, 401 when set)',
    (unconfigured.status === 503 && /not configured/.test(unconfiguredMsg)) || (unconfigured.status === 401 && /Missing automation signature/.test(unconfiguredMsg)), `${unconfigured.status}`);

  // ============================================================ 10 + 11: pending retrieval and claims
  console.log('\n--- Pending events and claims');
  await AutomationEvent.create({ eventId: ev.eventIdFor('order.created', 'pd-future'), type: 'order.created', occurredAt: new Date(), payload: { pdUnitTest: true }, nextAttemptAt: new Date(Date.now() + 3600e3) });
  // a legacy-style due pending event that still carries an expiry (written before the retention rule)
  const legacyDue = ev.eventIdFor('order.created', 'pd-legacy-due');
  await AutomationEvent.collection.insertOne({ eventId: legacyDue, type: 'order.created', version: 1, occurredAt: new Date(), payload: { pdUnitTest: true }, status: 'pending', attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 86400e3), createdAt: new Date(), updatedAt: new Date() });
  const pendingIds = (await events({ status: 'pending', nextAttemptAt: { $lte: new Date() } })).map((d) => d.eventId);
  const [b1, b2] = await Promise.all([signed('GET', '/automation/events/pending?limit=100'), signed('GET', '/automation/events/pending?limit=100')]);
  const got1 = b1.data.events.map((e) => e.eventId);
  const got2 = b2.data.events.map((e) => e.eventId);
  const gotAll = [...got1, ...got2];
  check('10. pending endpoint returns every due pending event', pendingIds.length >= 3 && pendingIds.every((id) => gotAll.includes(id)), `${pendingIds.length} due`);
  check('    …never sent events or events not yet due', !gotAll.includes(regEvt.eventId) && !gotAll.includes(ev.eventIdFor('order.created', 'pd-future')));
  check('    …with id, type, timestamps, attempts and the full envelope', b1.data.events.concat(b2.data.events).every((e) => e.eventId && e.type && e.occurredAt && e.createdAt && e.attempts >= 1 && e.event?.id === e.eventId && e.event.data));
  check('11. two simultaneous calls never receive the same event', got1.every((id) => !got2.includes(id)));
  check('    claimed events are marked processing with a claim token', (await events({ eventId: { $in: gotAll } })).every((d) => d.status === 'processing' && d.claim?.token && d.claim.expiresAt > new Date()));
  check('L7 claiming removes any expiry (a processing event can never be TTL-deleted)', gotAll.includes(legacyDue) && (await AutomationEvent.findOne({ eventId: legacyDue }).lean()).expiresAt === undefined);
  const again = await signed('GET', '/automation/events/pending?limit=100');
  check('    a third call during the claim returns none of them', again.data.events.every((e) => !gotAll.includes(e.eventId)));
  check('    limit is validated', (await signed('GET', '/automation/events/pending?limit=0')).status === 400 && (await signed('GET', '/automation/events/pending?limit=101')).status === 400);
  const target = gotAll[0];
  await AutomationEvent.updateOne({ eventId: target }, { $set: { 'claim.expiresAt': new Date(Date.now() - 1000) } }); // simulate an expired claim
  const reclaim = await signed('GET', '/automation/events/pending?limit=100');
  const re = reclaim.data.events.find((e) => e.eventId === target);
  check('    an expired claim makes the event available again (attempts counted)', Boolean(re) && re.attempts >= 2);
  await AutomationEvent.updateOne({ eventId: target }, { $set: { 'claim.expiresAt': new Date(Date.now() - 1000), attempts: 3 } });
  const gaveUp = await signed('GET', '/automation/events/pending?limit=100');
  const failedDoc = await AutomationEvent.findOne({ eventId: target }).lean();
  check('    after AUTOMATION_MAX_ATTEMPTS it is marked failed and no longer handed out', failedDoc.status === 'failed' && !gaveUp.data.events.some((e) => e.eventId === target) && gaveUp.data.markedFailed >= 1);
  check('L7 a failed event has no expiry date', failedDoc.expiresAt === undefined);

  // ============================================================ M1: accepted events and the confirmation timeout
  console.log('\n--- M1 accepted / confirmation timeout');
  const accEvt = await waitForEvent({ type: 'order.created', 'payload.order.orderNumber': O1.orderNumber }, (d) => d.status === 'accepted');
  check('M1 the accepted order event is not offered while the confirmation timeout runs', accEvt?.status === 'accepted' && !gotAll.includes(accEvt.eventId) && !again.data.events.some((e) => e.eventId === accEvt.eventId));
  await AutomationEvent.updateOne({ eventId: accEvt.eventId }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } }); // the 15 minutes have passed
  const recovered = await signed('GET', '/automation/events/pending?limit=100');
  const recDoc = await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean();
  check('M1 an unconfirmed accepted event becomes recoverable after the timeout (claimed, attempts counted)', recovered.data.events.some((e) => e.eventId === accEvt.eventId) && recDoc.status === 'processing' && recDoc.attempts === accEvt.attempts + 1);
  const rec2 = await signed('GET', '/automation/events/pending?limit=100');
  check('M1 …and is handed to only one caller at a time', !rec2.data.events.some((e) => e.eventId === accEvt.eventId));
  const received1 = await signed('POST', `/automation/events/${accEvt.eventId}/ack`, { status: 'received' });
  const recvDoc = await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean();
  check('M1 ack "received" -> accepted again with a new confirmation deadline, claim released', received1.data.status === 'accepted' && recvDoc.status === 'accepted' && !recvDoc.claim?.token && new Date(recvDoc.nextAttemptAt) > new Date(Date.now() + 800e3) && recvDoc.expiresAt === undefined);
  const delivWhileAccepted = await signed('POST', `/automation/events/${accEvt.eventId}/delivery`, { channel: 'email', status: 'delivered' });
  check('M1 a delivery report does not complete the event (still accepted)', delivWhileAccepted.data.applied && (await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean()).status === 'accepted');
  const fin = await signed('POST', `/automation/events/${accEvt.eventId}/ack`, DONE);
  const finDoc = await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean();
  check('M1 ack "completed" moves it to sent', fin.data.status === 'sent' && finDoc.status === 'sent' && finDoc.expiresAt instanceof Date);
  const back = await signed('POST', `/automation/events/${accEvt.eventId}/ack`, { status: 'received' });
  await AutomationEvent.updateOne({ eventId: accEvt.eventId }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
  const afterSent = await signed('GET', '/automation/events/pending?limit=100');
  const fin2 = await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean();
  check('M1 no downgrade: "received" after sent changes nothing, and a sent event is never claimed', back.status === 200 && back.data.changed === false && back.data.status === 'sent' && !afterSent.data.events.some((e) => e.eventId === accEvt.eventId) && fin2.status === 'sent' && String(fin2.expiresAt) === String(finDoc.expiresAt));
  const failingDeliv = await signed('POST', `/automation/events/${accEvt.eventId}/delivery`, { channel: 'whatsapp', status: 'failed', error: 'not on WhatsApp' });
  const fin3 = await AutomationEvent.findOne({ eventId: accEvt.eventId }).lean();
  check('M1 channels independent: a failed WhatsApp report leaves the delivered email and the sent status alone', failingDeliv.data.applied && fin3.deliveries.whatsapp.status === 'failed' && fin3.deliveries.email.status === 'delivered' && fin3.status === 'sent');

  // ============================================================ acknowledgements
  const others = gotAll.filter((id) => id !== target);
  const ackTarget = others[0];
  const ack1 = await signed('POST', `/automation/events/${ackTarget}/ack`, DONE);
  const ack2 = await signed('POST', `/automation/events/${ackTarget}/ack`, DONE);
  check('ack marks a claimed event sent; repeating it is harmless', ack1.status === 200 && ack1.data.status === 'sent' && ack1.data.alreadyAcknowledged === false && ack2.status === 200 && ack2.data.alreadyAcknowledged === true);
  check('ack of an unknown event -> 404, of a malformed id -> 400', (await signed('POST', `/automation/events/${crypto.randomUUID()}/ack`, DONE)).status === 404 && (await signed('POST', '/automation/events/not-an-id/ack', DONE)).status === 400);
  const lateRecv = await signed('POST', `/automation/events/${target}/ack`, { status: 'received' });
  check('"received" does not re-open a failed event', lateRecv.data.changed === false && (await AutomationEvent.findOne({ eventId: target }).lean()).status === 'failed');
  const lateAck = await signed('POST', `/automation/events/${target}/ack`, DONE);
  check('a late ack also recovers a failed event', lateAck.data.status === 'sent' && (await AutomationEvent.findOne({ eventId: target }).lean()).status === 'sent');

  // ============================================================ 12 + 13: delivery reports
  console.log('\n--- Delivery reports');
  const dId = others[1];
  const r1 = await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'sent', providerMessageId: '<202612090001.123@smtp-relay.mailin.fr>' });
  let doc = await AutomationEvent.findOne({ eventId: dId }).lean();
  check('12. delivery report records the email result and provider id', r1.status === 200 && r1.data.applied && doc.deliveries.email.status === 'sent' && doc.deliveries.email.providerMessageId === '<202612090001.123@smtp-relay.mailin.fr>');
  check('M1 …and does NOT mark the event sent (delivery reporting is separate from completion)', doc.status === 'processing' && Boolean(doc.claim?.token));
  await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'delivered' });
  const wa = await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'whatsapp', status: 'failed', error: 'number not on WhatsApp' });
  doc = await AutomationEvent.findOne({ eventId: dId }).lean();
  check('13. a failed WhatsApp delivery does not touch the delivered email', wa.data.applied && doc.deliveries.whatsapp.status === 'failed' && doc.deliveries.email.status === 'delivered' && doc.deliveries.email.providerMessageId.startsWith('<2026'));
  const lateSent = await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'sent' });
  const lateFail = await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'failed', error: 'stale' });
  doc = await AutomationEvent.findOne({ eventId: dId }).lean();
  check('    a late "sent" or "failed" never downgrades a delivered email', lateSent.data.applied === false && lateFail.data.applied === false && doc.deliveries.email.status === 'delivered' && doc.deliveries.email.error === '');
  const bounce = await signed('POST', `/automation/events/${regEvt.eventId}/delivery`, { channel: 'email', status: 'sent' });
  const bounce2 = await signed('POST', `/automation/events/${regEvt.eventId}/delivery`, { channel: 'email', status: 'failed', error: 'hard_bounce' });
  check('    a bounce after "sent" is recorded as failed', bounce.data.applied && bounce2.data.applied && (await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean()).deliveries.email.status === 'failed');
  const waRead = await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'whatsapp', status: 'read' });
  check('    WhatsApp can later move from failed to read (retry succeeded)', waRead.data.applied && (await AutomationEvent.findOne({ eventId: dId }).lean()).deliveries.whatsapp.status === 'read');
  check('    bad channel -> 400', (await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'sms', status: 'sent' })).status === 400);
  check('    bad status -> 400', (await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'opened' })).status === 400);
  check('    bad provider id -> 400', (await signed('POST', `/automation/events/${dId}/delivery`, { channel: 'email', status: 'sent', providerMessageId: 'x y <script>' })).status === 400);
  check('    unknown event -> 404', (await signed('POST', `/automation/events/${crypto.randomUUID()}/delivery`, { channel: 'email', status: 'sent' })).status === 404);
  const longErr = await signed('POST', `/automation/events/${regEvt.eventId}/delivery`, { channel: 'whatsapp', status: 'failed', error: 'e'.repeat(1000) });
  check('    error text is trimmed to 300 characters', longErr.status === 200 && (await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean()).deliveries.whatsapp.error.length === 300);

  // ============================================================ privacy over everything stored
  console.log('\n--- Privacy');
  const all = await events();
  const leaky = all.filter((d) => leaks(d.payload).length || /\$2[aby]\$|Secret123|House 1|54000/.test(JSON.stringify(d.payload)));
  check(`no stored event (${all.length}) contains passwords, hashes, tokens, streets or notes`, leaky.length === 0, leaky.map((d) => d.type).join(','));
  const phones = all.filter((d) => /(?<![0-9a-f])(03\d{2}[- ]?\d{7}|923\d{9})(?![0-9a-f])/.test(JSON.stringify(d.payload)));
  check('the only phone number stored is the opted-in customer\'s', phones.length >= 1 && phones.every((d) => d.payload.customer?.email === 'hina@pd.test'));
  check('n8n secrets never appear in the API logs', !S1.log().includes(OUT_SECRET) && !S1.log().includes(IN_SECRET) && !S2.log().includes(OUT_SECRET) && !S2.log().includes(IN_SECRET));

  // ============================================================ L6: test events are removed by exact ids only
  console.log('\n--- L6 test-event cleanup');
  const oidStr = () => String(new mongoose.Types.ObjectId());
  const fixtureUser = oidStr();
  const realUser = oidStr();
  const realProduct = oidStr();
  const l6 = [
    { key: 'fixture', payload: { customer: { id: fixtureUser, name: 'P6 Fixture', email: 'fixture@p6.test' } } },
    { key: 'real-lookalike-customer', payload: { customer: { id: realUser, name: 'P6 Fixture', email: 'shopper@p6.test' } } },
    { key: 'real-lookalike-product', payload: { product: { id: realProduct, name: 'P6 Lawn Suit' } } },
  ].map((x) => ({ ...x, id: ev.eventIdFor('customer.registered', `pd-l6-${x.key}`) }));
  for (const x of l6) await AutomationEvent.create({ eventId: x.id, type: 'customer.registered', occurredAt: new Date(), payload: x.payload });
  const l6Removed = await removeTestEvents(tdb, { users: [fixtureUser] });
  const l6Left = (await events({ eventId: { $in: l6.map((x) => x.id) } })).map((d) => d.eventId);
  check('L6 the test record\'s event is removed (exact customer id)', l6Removed === 1 && !l6Left.includes(l6[0].id));
  check('L6 an event with the same name/email pattern but another id is preserved', l6Left.includes(l6[1].id) && l6Left.includes(l6[2].id));
  check('L6 nothing identified -> nothing removed (no broad delete)', (await removeTestEvents(tdb, {})) === 0 && (await removeTestEvents(tdb, { users: ['not-an-id', {}, null], eventIds: ['x'] })) === 0 && (await events({ eventId: { $in: [l6[1].id, l6[2].id] } })).length === 2);
  check('L6 exact event ids can be removed (unit-test events)', (await removeTestEvents(tdb, { eventIds: [l6[1].id] })) === 1 && (await events({ eventId: l6[2].id })).length === 1);

  // ============================================================ H1: catch-up of lost events
  console.log('\n--- H1 catch-up');
  const catchEnv = { N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_SECRET: '', AUTOMATION_PUSH_GRACE_SECONDS: '0', AUTOMATION_CATCHUP_MIN_AGE_SECONDS: '0', AUTOMATION_CATCHUP_INTERVAL_SECONDS: '0' };
  const S3 = await startApi(5095, catchEnv);
  extra.push(S3);
  const S4 = await startApi(5096, catchEnv);
  extra.push(S4);
  const call3 = api(5095);
  const lostReg = await call3('POST', '/auth/register', { json: { name: 'Lost Customer', email: 'lost@pd.test', password: 'Secret123', phone: '0300 1112227' } });
  const lostId = lostReg.data.user?._id || lostReg.data.user?.id;
  await call3('POST', '/cart', { token: lostReg.data.token, json: { productId: P._id, quantity: 1 } });
  const lostOrder = (await call3('POST', '/orders', { token: lostReg.data.token, json: { deliveryAddress: address('Lost', 'lost@pd.test') } })).data.order;
  await call3('PATCH', `/admin/orders/${lostOrder._id}/status`, { token: T, json: { status: 'Confirmed' } });
  const lostHist = (await tdb.collection('orders').findOne({ _id: new mongoose.Types.ObjectId(lostOrder._id) })).statusHistory.find((h) => h.to === 'Confirmed');
  const lostIds = {
    reg: ev.eventIdFor('customer.registered', String(lostId)),
    order: ev.eventIdFor('order.created', String(lostOrder._id)),
    status: ev.eventIdFor('order.status_changed', `${lostOrder._id}:Pending->Confirmed:${lostHist.changedAt.toISOString()}`),
  };
  await sleep(300);
  check('H1 the live path stored all three events under the deterministic ids', (await events({ eventId: { $in: Object.values(lostIds) } })).length === 3);
  // Simulate a crash between each business write and its event insert: the three events are lost
  await AutomationEvent.deleteMany({ eventId: { $in: Object.values(lostIds) } });

  // Records that must NOT produce events
  const lostOid = new mongoose.Types.ObjectId(String(lostId));
  const H72 = new Date(Date.now() - 72 * 3600e3);
  const oldUser = await tdb.collection('users').insertOne({ name: 'Old Customer', email: 'old@pd.test', password: 'x', role: 'customer', createdAt: H72, updatedAt: H72 });
  const orderTemplate = await tdb.collection('orders').findOne({ _id: new mongoose.Types.ObjectId(lostOrder._id) });
  const mkOrder = async (suffix, fields) => (await tdb.collection('orders').insertOne({ ...orderTemplate, _id: new mongoose.Types.ObjectId(), orderNumber: `STL-PD-${suffix}`, customer: lostOid, ...fields })).insertedId;
  const oldOrder = await mkOrder('OLD', { createdAt: H72, updatedAt: new Date(), orderStatus: 'Confirmed', statusHistory: [{ from: '', to: 'Pending', changedAt: H72 }, { from: 'Pending', to: 'Confirmed', changedAt: new Date(H72.getTime() + 3600e3) }] });
  const H1ago = new Date(Date.now() - 3600e3);
  const noHistOrder = await mkOrder('NOHIST', { createdAt: H1ago, updatedAt: H1ago, orderStatus: 'Shipped', statusHistory: [{ from: '', to: 'Pending', changedAt: H1ago }] });
  const legacyOrder = await mkOrder('LEGACY', { createdAt: H1ago, updatedAt: H1ago, orderStatus: 'Delivered', statusHistory: undefined });
  // A brand-new live registration right before the poll: catch-up sees the same user, must leave its event live
  const freshLive = await call3('POST', '/auth/register', { json: { name: 'New Live', email: 'newlive@pd.test', password: 'Secret123', phone: '0300 1112229' } });
  const freshLiveId = ev.eventIdFor('customer.registered', String(freshLive.data.user?._id || freshLive.data.user?.id));
  await waitForEvent({ eventId: freshLiveId });
  const sentBefore = await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean();
  const countBefore = await AutomationEvent.countDocuments();

  // Two Stitchly processes poll at the same moment -> both run catch-up concurrently
  const sign3 = signedCall(5095);
  const sign4 = signedCall(5096);
  const [c3, c4] = await Promise.all([sign3('GET', '/automation/events/pending?limit=100'), sign4('GET', '/automation/events/pending?limit=100')]);
  check('H1 the pending endpoint still answers on both processes', c3.status === 200 && c4.status === 200, `${c3.status}/${c4.status}`);
  const rebuiltDocs = await events({ origin: 'catch-up' });
  const byId = (id) => rebuiltDocs.find((d) => d.eventId === id);
  check('H1 missing registration rebuilt with the same deterministic id', byId(lostIds.reg)?.type === 'customer.registered' && byId(lostIds.reg).payload.customer.email === 'lost@pd.test');
  check('H1 missing order.created rebuilt with the same id', byId(lostIds.order)?.payload.order.orderNumber === lostOrder.orderNumber);
  check('H1 missing status change rebuilt from the recorded statusHistory entry (same id)', byId(lostIds.status)?.payload.change.from === 'Pending' && byId(lostIds.status).payload.change.to === 'Confirmed');
  const noHistEvents = await events({ 'payload.order.id': String(noHistOrder) });
  check('H1 an order whose history does not record a status change gets no status event (only order.created)', noHistEvents.length === 1 && noHistEvents[0].type === 'order.created');
  const legacyEvents = await events({ 'payload.order.id': String(legacyOrder) });
  check('H1 an order without statusHistory gets no status event', legacyEvents.length === 1 && legacyEvents[0].type === 'order.created');
  check('H1 records outside the 48-hour window are not rebuilt', (await events({ 'payload.order.id': String(oldOrder) })).length === 0 && (await events({ 'payload.customer.id': String(oldUser.insertedId) })).length === 0);
  check('H1 admins are never treated as registrations', (await events({ type: 'customer.registered', 'payload.customer.email': 'admin@pd.test' })).length === 0);
  const sentAfter = await AutomationEvent.findOne({ eventId: regEvt.eventId }).lean();
  check('H1 an existing (sent) event is not overwritten or re-opened', sentAfter.status === 'sent' && String(sentAfter.updatedAt) === String(sentBefore.updatedAt) && String(sentAfter.acknowledgedAt) === String(sentBefore.acknowledgedAt));
  const dupCounts = await AutomationEvent.aggregate([{ $group: { _id: '$eventId', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
  const totalRebuilt = (c3.data.rebuilt || 0) + (c4.data.rebuilt || 0);
  check('H1 concurrent catch-up: no duplicate records, and the rebuilt count matches the new records', dupCounts.length === 0 && totalRebuilt === rebuiltDocs.length && (await AutomationEvent.countDocuments()) === countBefore + rebuiltDocs.length, `${totalRebuilt} rebuilt, ${rebuiltDocs.length} records`);
  const handed = [...c3.data.events, ...c4.data.events].map((e) => e.eventId);
  check('H1 rebuilt events enter the normal lifecycle: claimed once, marked origin catch-up', Object.values(lostIds).every((id) => handed.filter((h) => h === id).length === 1) && [...c3.data.events, ...c4.data.events].filter((e) => Object.values(lostIds).includes(e.eventId)).every((e) => e.origin === 'catch-up') && Object.values(lostIds).every((id) => byId(id)?.status === 'processing'));
  const envs = [...c3.data.events, ...c4.data.events];
  const rebuiltEnv = envs.filter((e) => Object.values(lostIds).includes(e.eventId));
  check('H1 rebuilt envelopes are marked origin "catch-up" with recoveredAt, apart from occurredAt', rebuiltEnv.length === 3 && rebuiltEnv.every((e) => e.event.origin === 'catch-up' && !Number.isNaN(Date.parse(e.event.recoveredAt)) && e.event.recoveredAt !== e.event.occurredAt));
  const liveEnv = envs.filter((e) => e.origin === 'live');
  const freshEnv = envs.find((e) => e.eventId === freshLiveId);
  check('H1 a new live event offered in the same poll stays origin "live" (catch-up never relabels or suppresses it)', freshEnv?.event.origin === 'live' && !('recoveredAt' in freshEnv.event) && (await AutomationEvent.findOne({ eventId: freshLiveId }).lean()).origin === 'live' && liveEnv.every((e) => e.event.origin === 'live'));
  check('H1 rebuilt events carry no expiry (unresolved)', rebuiltDocs.every((d) => d.expiresAt === undefined));
  const again3 = await sign3('GET', '/automation/events/pending?limit=100');
  const again4 = await sign4('GET', '/automation/events/pending?limit=100');
  check('H1 repeated catch-up is idempotent (nothing more rebuilt, no duplicates)', again3.data.rebuilt === 0 && again4.data.rebuilt === 0 && (await AutomationEvent.countDocuments({ origin: 'catch-up' })) === rebuiltDocs.length);
  check('H1 catch-up changed no business record', (await tdb.collection('orders').findOne({ _id: legacyOrder })).orderStatus === 'Delivered' && (await tdb.collection('users').countDocuments({ email: 'lost@pd.test' })) === 1);

  // ============================================================ L7: retention for legacy records
  console.log('\n--- L7 retention');
  const legacyPending = ev.eventIdFor('order.created', 'pd-legacy-pending');
  const legacySent = ev.eventIdFor('order.created', 'pd-legacy-sent');
  const ackAt = new Date(Date.now() - 86400e3);
  await AutomationEvent.collection.insertMany([
    { eventId: legacyPending, type: 'order.created', version: 1, occurredAt: new Date(), payload: { pdUnitTest: true }, status: 'pending', attempts: 0, nextAttemptAt: new Date(Date.now() + 86400e3), expiresAt: new Date(Date.now() + 86400e3), createdAt: new Date(), updatedAt: new Date() },
    { eventId: legacySent, type: 'order.created', version: 1, occurredAt: new Date(), payload: { pdUnitTest: true }, status: 'sent', attempts: 1, acknowledgedAt: ackAt, createdAt: new Date(), updatedAt: new Date() },
  ]);
  const readyNow = await readiness.ensureAutomationIndexes();
  const lp = await AutomationEvent.findOne({ eventId: legacyPending }).lean();
  const ls = await AutomationEvent.findOne({ eventId: legacySent }).lean();
  check('L7 start-up removes the expiry from a legacy unresolved event', readyNow === true && lp.expiresAt === undefined);
  check('L7 start-up gives a legacy sent event its expiry (acknowledgedAt + retention)', ls.expiresAt instanceof Date && new Date(ls.expiresAt) - ackAt === 90 * 86400e3);
  check('L7 no unresolved event in the test database carries an expiry', (await AutomationEvent.countDocuments({ status: { $ne: 'sent' }, expiresAt: { $exists: true } })) === 0);
  check('L7 every sent event carries an expiry', (await AutomationEvent.countDocuments({ status: 'sent', expiresAt: { $exists: false } })) === 0);

  // ============================================================ M3: index readiness (separate throw-away database)
  console.log('\n--- M3 index readiness');
  const FRESH_DB = `${mainDbName}_automation_fresh_test`;
  if (!FRESH_DB.endsWith('_automation_fresh_test') || FRESH_DB === mainDbName) throw new Error('refusing: fresh test database name is not isolated');
  const freshUriObj = new URL(mainUri);
  freshUriObj.pathname = `/${FRESH_DB}`;
  const FRESH_URI = freshUriObj.toString();
  const fconn = await mongoose.createConnection(FRESH_URI).asPromise();
  const resetFresh = async () => {
    if (fconn.db.databaseName !== FRESH_DB) throw new Error('refusing to reset a non-test database');
    for (const { name } of await fconn.db.listCollections().toArray()) {
      // the automation collections are dropped so their indexes are gone too ("fresh"); this database is test-only
      if (name.startsWith('automation')) await fconn.db.dropCollection(name);
      else await fconn.db.collection(name).deleteMany({});
    }
  };
  try {
    await resetFresh();
    check('M3 the fresh test database has no automation collections or indexes', (await fconn.db.listCollections({ name: /^automation/ }).toArray()).length === 0);
    const S5 = await startApi(5097, { MONGO_URI: FRESH_URI, N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_SECRET: '' });
    extra.push(S5);
    const firstCall = await signedCall(5097)('GET', '/automation/events/pending');
    const fIdx = await fconn.db.collection('automationevents').indexes();
    const nIdx = await fconn.db.collection('automationnonces').indexes();
    check('M3 fresh database: the very first automation call succeeds', firstCall.status === 200, String(firstCall.status));
    check('M3 …and the unique eventId + nonce indexes and both TTL indexes exist by then', fIdx.some((i) => i.key.eventId === 1 && i.unique) && nIdx.some((i) => i.key.nonce === 1 && i.unique) && fIdx.some((i) => i.key.expiresAt === 1 && i.expireAfterSeconds === 0) && nIdx.some((i) => i.key.expiresAt === 1 && Number.isFinite(i.expireAfterSeconds)));
    S5.child.kill();
    await sleep(300);

    // Failure: duplicate event ids already in the collection make the unique index impossible to build
    await resetFresh();
    await fconn.db.collection('automationevents').insertMany([{ eventId: 'pd-dup-index', status: 'sent' }, { eventId: 'pd-dup-index', status: 'sent' }]);
    const S6 = await startApi(5098, { MONGO_URI: FRESH_URI, N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_SECRET: '', AUTOMATION_LOG_READINESS: 'true' });
    extra.push(S6);
    const blocked = await signedCall(5098)('GET', '/automation/events/pending');
    check('M3 unique index unavailable -> automation API answers 503', blocked.status === 503 && /temporarily unavailable/.test(blocked.data?.message || ''), String(blocked.status));
    const call6 = api(5098);
    const health = await call6('GET', '/health');
    const shop = await call6('GET', '/store/products');
    const reg6 = await call6('POST', '/auth/register', { json: { name: 'Fresh Customer', email: 'fresh@pd.test', password: 'Secret123', phone: '0300 1112228' } });
    check('M3 …while the rest of Stitchly works (health, shop, registration)', health.status === 200 && shop.status === 200 && reg6.status === 201, `${health.status}/${shop.status}/${reg6.status}`);
    check('M3 …the failure is logged without secrets', /automation API unavailable/.test(S6.log()) && !S6.log().includes(IN_SECRET));
    check('M3 …and nothing was dropped or rebuilt: the existing records are untouched, no unique index forced', (await fconn.db.collection('automationevents').countDocuments({ eventId: 'pd-dup-index' })) === 2 && !(await fconn.db.collection('automationevents').indexes()).some((i) => i.key.eventId === 1 && i.unique));
    S6.child.kill();
    await sleep(300);
  } finally {
    await resetFresh().catch(() => {});
    await fconn.close();
  }

  // ============================================================ L7: TTL really removes only sent events
  console.log('\n--- L7 TTL (waits for the MongoDB TTL monitor, up to ~75 s)');
  while (Date.now() - ttlStart < 75e3 && (await AutomationEvent.countDocuments({ eventId: ttlSent }))) await sleep(1000);
  check('L7 an expired sent event is removed by MongoDB', (await AutomationEvent.countDocuments({ eventId: ttlSent })) === 0, `${Math.round((Date.now() - ttlStart) / 1000)} s`);
  const survivors = await events({ eventId: { $in: ttlUnresolved.map((x) => x.id) } });
  check('L7 pending, accepted, processing and failed events (200 days old) are not removed', survivors.length === 4 && ttlUnresolved.every(({ st, id }) => survivors.find((d) => d.eventId === id)?.status === st));
} catch (err) {
  check('automation reliability tests ran to the end without crashing', false, err.stack);
} finally {
  S1?.child.kill();
  S2?.child.kill();
  for (const x of extra) x.child.kill();
  receiver.closeAllConnections?.();
  receiver.close();
}

// ---------------------------------------------------------------- cleanup + real data unchanged
await sleep(300);
await emptyTestDb();
check('test database emptied', (await AutomationEvent.estimatedDocumentCount()) === 0 && (await User.estimatedDocumentCount()) === 0);
const after = await fingerprint();
check('real database unchanged (users, products, categories, orders, carts, reviews, wishlist, automation events)', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(Object.keys(before).filter((k) => before[k] !== after[k])));

await mongoose.disconnect();
await mainConn.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
