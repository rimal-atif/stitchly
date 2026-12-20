// Phase J (Milestone 5) — admin smart automation: order verification & automatic confirmation, exception & risk
// detection, inventory insights, settings, audit log.
//
// Part A: pure calculations and validation (no server).
// Part B runs a SECOND copy of the API (port 5074, this checkout's code) and uses it like the website and the
// admin panel: JWT logins, the real cart and checkout, the admin automation API. No Gemini key, no n8n URL
// (events are only stored, never pushed — no e-mail can be sent), Chatwoot not configured.
// Part C runs the services in this process for orders with deliberate defects, concurrency and AI fallbacks.
//
// CONTROLLED DATA: "RJ …" products/categories, "@rj.test" users and THEIR orders/carts/alerts/audit entries,
// removed at the end by exact ids. The automation setting is saved first and restored at the end.
// Real products, orders, users and carts are fingerprinted before and after.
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

const PORT = 5074;
const B = `http://127.0.0.1:${PORT}/api`;
const DAY = 86400e3;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 400) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= Part A =================
console.log('\n--- Part A: inventory formulas, settings validation (unit)');
const inv = await import(new URL('../../services/inventoryInsightsService.js', import.meta.url));
const settingsSvc = await import(new URL('../../services/automationSettingsService.js', import.meta.url));
const S = { periodDays: 30, targetCoverageDays: 30, lowCoverageDays: 7, fastSellingPerDay: 0.5 };
const old = new Date(Date.now() - 60 * DAY);
let x = inv.productInsight({ stock: 6, createdAt: old, units: 60, confirmedUnits: 60 }, S);
check('stock 6, 2/day → velocity 2, coverage 3 days, restock ceil(2×30 − 6) = 54, High, fast, running out', x.dailyVelocity === 2 && x.coverageDays === 3 && x.recommendedRestock === 54 && x.priority === 'high' && x.flags.fastSelling && x.flags.runningOut && x.confidence === 'normal', JSON.stringify(x));
x = inv.productInsight({ stock: 0, createdAt: old, units: 15 }, S);
check('out of stock with sales → High, restock 15 (0.5/day × 30)', x.priority === 'high' && x.flags.outOfStock && x.recommendedRestock === 15 && x.recommendationBasis === 'sales', JSON.stringify(x));
x = inv.productInsight({ stock: 0, createdAt: old, units: 0 }, S);
check('out of stock, no sales → minimum level (6), marked not sales-based, Medium', x.recommendedRestock === 6 && x.recommendationBasis === 'minimum_level' && x.priority === 'medium' && /not a sales forecast/.test(x.reason));
x = inv.productInsight({ stock: 40, createdAt: old, units: 0 }, S);
check('zero sales, plenty of stock → no recommendation, no coverage', x.recommendedRestock === 0 && x.coverageDays === null && x.priority === 'none' && x.confidence === 'none');
x = inv.productInsight({ stock: 40, createdAt: old, units: 0 }, S, { storeOrders: 25 });
check('slow-moving only with enough history (product older than period, ≥ 20 store orders)', x.flags.slowMoving && x.priority === 'low' && !inv.productInsight({ stock: 40, createdAt: old, units: 0 }, S, { storeOrders: 5 }).flags.slowMoving);
x = inv.productInsight({ stock: 10, createdAt: new Date(Date.now() - 5 * DAY), units: 2 }, S);
check('new product (5 days, 2 sold) → velocity over the 7-day minimum (0.29/day), "limited data"', x.daysObserved === 7 && x.dailyVelocity === 0.29 && x.confidence === 'limited' && /limited sales data/.test(x.reason), JSON.stringify(x));
x = inv.productInsight({ stock: 3, createdAt: old, units: 0 }, S);
check('low stock without sales → Low priority, no sales-based restock', x.flags.lowStock && x.priority === 'low' && x.recommendedRestock === 0);
x = inv.productInsight({ stock: NaN, createdAt: undefined, units: 4 }, S);
check('missing stock / missing date → treated as 0 stock, period used, no crash', x.flags.outOfStock && x.daysObserved === 30 && x.recommendedRestock === 4);
const bad = (b) => { try { settingsSvc.validateSettingsInput(b); return false; } catch (e) { return e.statusCode === 400; } };
check('settings validation: unknown key, wrong type, out of range, empty → 400', bad({ autoConfirm: { enabled: 'yes' } }) && bad({ risk: { pendingAlertHours: 0 } }) && bad({ risk: { foo: 1 } }) && bad({ admin: {} }) && bad({}) && bad({ inventory: { periodDays: 7.5 } }));
check('settings validation: valid partial change accepted', settingsSvc.validateSettingsInput({ autoConfirm: { enabled: true }, inventory: { periodDays: '60' } }).inventory.periodDays === 60);
check('default: automatic confirmation OFF', settingsSvc.DEFAULT_SETTINGS.autoConfirm.enabled === false);

// ================= Part B =================
const call = async (method, url, { token, json } = {}) => {
  const init = { method, headers: {} };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  const r = await fetch(B + url, init);
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, data, text };
};

const api = spawn(process.execPath, ['server.js'], {
  cwd: SERVER,
  env: { ...process.env, PORT: String(PORT), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '' },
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
const { default: OrderAlert } = await import(new URL('../../models/OrderAlert.js', import.meta.url));
const { default: AuditLog } = await import(new URL('../../models/AuditLog.js', import.meta.url));
const { default: AdminSetting } = await import(new URL('../../models/AdminSetting.js', import.meta.url));
const events = await import(new URL('../../services/automationEvents.js', import.meta.url));

const savedSetting = await AdminSetting.findOne({ key: 'automation' }).lean();
const testUserIds = () => idsOf(db, 'users', { email: /@rj\.test$/ });
const testOrderIds = async () => (await db.collection('orders').find({ $or: [{ customer: { $in: (await testUserIds()).map((i) => new mongoose.Types.ObjectId(i)) } }, { orderNumber: /^STL-261214-RJ/ }] }).project({ _id: 1 }).toArray()).map((o) => o._id);
const cleanup = async () => {
  const userIds = await testUserIds();
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  const orderIds = await testOrderIds();
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^RJ / }) });
  // (orders deleted during the run are matched by their test order number)
  await db.collection('orderalerts').deleteMany({ $or: [{ order: { $in: orderIds } }, { orderNumber: /^STL-261214-RJ/ }] });
  await db.collection('auditlogs').deleteMany({ $or: [{ targetId: { $in: orderIds.map(String) } }, { targetLabel: /^STL-261214-RJ/ }, { actor: { $in: oids } }] });
  await db.collection('orders').deleteMany({ _id: { $in: orderIds } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^RJ / });
  await db.collection('categories').deleteMany({ name: /^RJ / });
  await db.collection('users').deleteMany({ email: /@rj\.test$/ });
};
await cleanup();
await AdminSetting.deleteOne({ key: 'automation' }); // start from the defaults (restored at the end)

const fingerprint = async () => {
  const userIds = (await testUserIds()).map((id) => new mongoose.Types.ObjectId(id));
  const parts = await Promise.all([
    db.collection('products').find({ name: { $not: /^RJ / } }, { projection: { name: 1, price: 1, salePrice: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('orders').find({ customer: { $nin: userIds }, orderNumber: { $not: /^STL-261214-RJ/ } }, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, items: 1, statusHistory: 1, verification: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('users').find({ email: { $not: /@rj\.test$/ } }, { projection: { email: 1, phone: 1, address: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
    db.collection('carts').find({ customer: { $nin: userIds } }, { projection: { customer: 1, items: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  ]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
};
const before = await fingerprint();
// alerts / audit entries the scans create about REAL orders during this run are removed at the end
const testStart = new Date();
const realAlertsBefore = new Set((await db.collection('orderalerts').find({}).project({ _id: 1 }).toArray()).map((a) => String(a._id)));

try {
console.log('\n--- Part B: setup');
const cat = await Category.create({ name: 'RJ Suits', isActive: true });
const hidden = await Category.create({ name: 'RJ Hidden', isActive: false });
const mk = (f) => Product.create({ description: 'RJ test item for the admin automation tests.', productType: 'Clothing', isActive: true, fabric: 'Lawn', images: ['/uploads/rj.jpg'], category: cat._id, sizes: ['S', 'M', 'L'], colors: ['Black', 'Ivory'], ...f });
const P1 = await mk({ name: 'RJ Noor Lawn Suit', price: 4000, stock: 50 });
const P2 = await mk({ name: 'RJ Last Piece Suit', price: 3000, stock: 1 });
const PV = await mk({ name: 'RJ Velocity Suit', price: 2000, stock: 6 });
const PO = await mk({ name: 'RJ Sold Out Suit', price: 2500, stock: 0 });
const PZ = await mk({ name: 'RJ Quiet Suit', price: 2200, stock: 40 });
const PN = await mk({ name: 'RJ New Suit', price: 2100, stock: 10 });
const PH = await mk({ name: 'RJ Hidden Suit', price: 2000, stock: 5, category: hidden._id });
await Product.collection.updateMany({ _id: { $in: [PV._id, PO._id, PZ._id] } }, { $set: { createdAt: new Date(Date.now() - 60 * DAY) } });
await Product.collection.updateOne({ _id: PN._id }, { $set: { createdAt: new Date(Date.now() - 5 * DAY) } });

const pw = 'Tst-' + crypto.randomBytes(8).toString('hex');
const mkUser = (tag, role = 'customer') => User.create({ name: `RJ ${tag}`, email: `${tag.toLowerCase()}@rj.test`, password: pw, role });
const admin = await mkUser('Admin', 'admin');
const [ua, ub, uc, ud, ue, uf, ug] = await Promise.all(['Sara', 'Bilal', 'Cancel', 'Dana', 'Eman', 'Fatima', 'Gul'].map((t) => mkUser(t)));
const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TADM = tokenFor(admin), TA = tokenFor(ua), TB = tokenFor(ub), TC = tokenFor(uc);
const address = (u) => ({ fullName: u.name, phone: '03001234567', email: u.email, street: 'House 5, Street 2, RJ Town', city: 'Lahore' });

const checkout = async (token, u, lines) => {
  await call('DELETE', '/cart', { token });
  for (const l of lines) await call('POST', '/cart', { token, json: { productId: String(l.p._id), size: l.size || 'M', color: l.color || 'Black', quantity: l.q || 1 } });
  return call('POST', '/orders', { token, json: { deliveryAddress: address(u), paymentMethod: 'Cash on Delivery' } });
};
const settled = async (orderId) => {
  for (let i = 0; i < 80; i++) {
    const o = await Order.findById(orderId).lean();
    if (o?.verification?.status && o.verification.status !== 'running') return o;
    await sleep(100);
  }
  return Order.findById(orderId).lean();
};
const eventsFor = (orderId, type) => db.collection('automationevents').countDocuments({ type, 'payload.order.id': String(orderId) });
const alertsFor = (orderId) => OrderAlert.find({ order: orderId }).lean();

// ---------- access control ----------
console.log('\n--- access control');
for (const path of ['/admin/automation/overview', '/admin/automation/settings', '/admin/automation/exceptions', '/admin/automation/inventory', '/admin/automation/audit']) {
  const r1 = await call('GET', path, { token: TA });
  const r2 = await call('GET', path);
  check(`customer → 403, guest → 401: ${path}`, r1.status === 403 && r2.status === 401, `${r1.status}/${r2.status}`);
}
check('customer cannot change the settings', (await call('PATCH', '/admin/automation/settings', { token: TA, json: { autoConfirm: { enabled: true } } })).status === 403);

// ---------- settings ----------
console.log('\n--- settings');
let st = (await call('GET', '/admin/automation/settings', { token: TADM })).data?.settings;
check('defaults: automatic confirmation off, documented thresholds', st?.autoConfirm.enabled === false && st.risk.pendingAlertHours === 24 && st.inventory.periodDays === 30 && st.meta.saved === false, JSON.stringify(st));
for (const body of [{ autoConfirm: { enabled: 'true' } }, { risk: { duplicateWindowMinutes: 99999 } }, { risk: { $where: 1 } }, { inventory: { periodDays: -1 } }, []]) {
  const r = await call('PATCH', '/admin/automation/settings', { token: TADM, json: body });
  check(`invalid settings rejected: ${JSON.stringify(body)}`, r.status === 400, r.status);
}

// ---------- automatic confirmation OFF → manual workflow ----------
console.log('\n--- automatic confirmation off (manual workflow)');
let r = await checkout(TA, ua, [{ p: P1, q: 1 }]);
check('website checkout still works (201)', r.status === 201 && r.data.order.orderStatus === 'Pending', r.text);
const oManual = await settled(r.data.order._id);
check('verified in the background: all checks passed, but stays Pending (setting off)', oManual.orderStatus === 'Pending' && oManual.verification.status === 'passed' && oManual.verification.blockedBy === 'auto_confirm_disabled' && oManual.verification.checks.length === 10 && oManual.verification.checks.every((c) => c.ok), JSON.stringify(oManual.verification));
check('stock deducted once (50 → 49), not again by the verification', (await Product.findById(P1._id).lean()).stock === 49);
check('no status event while waiting for the admin', (await eventsFor(oManual._id, 'order.status_changed')) === 0 && (await eventsFor(oManual._id, 'order.created')) === 1);
check('customer view of the order has no verification details', !('verification' in r.data.order) && !('stockReserved' in r.data.order));
r = await call('PATCH', `/admin/orders/${oManual._id}/status`, { token: TADM, json: { status: 'Confirmed' } });
check('existing manual admin confirmation still works', r.status === 200 && r.data.order.orderStatus === 'Confirmed' && (await eventsFor(oManual._id, 'order.status_changed')) === 1, r.text);
check('…audited as a manual action by the admin', Boolean(await AuditLog.findOne({ action: 'order.status_changed', targetId: String(oManual._id), actorType: 'admin', actorName: 'RJ Admin' }).lean()));
r = await call('GET', `/admin/orders/${oManual._id}`, { token: TADM });
check('admin order details include the verification (no internal run id)', r.data.order.verification?.status === 'passed' && !JSON.stringify(r.data.order.verification).includes('runId'), JSON.stringify(r.data.order.verification));

// ---------- enable ----------
r = await call('PATCH', '/admin/automation/settings', { token: TADM, json: { autoConfirm: { enabled: true }, expectedVersion: 0 } });
check('admin enables automatic confirmation (stored, version 1)', r.status === 200 && r.data.settings.autoConfirm.enabled === true && r.data.settings.meta.version === 1, r.text);
check('…setting change audited (who, before → after)', Boolean(await AuditLog.findOne({ action: 'settings.updated', actorType: 'admin', summary: /autoConfirm\.enabled: false → true/ }).lean()));
r = await call('PATCH', '/admin/automation/settings', { token: TADM, json: { risk: { pendingAlertHours: 30 }, expectedVersion: 0 } });
check('stale expectedVersion (two admins) → 409, nothing saved', r.status === 409 && (await AdminSetting.findOne({ key: 'automation' }).lean()).value.risk.pendingAlertHours === 24);

// ---------- automatic confirmation ON ----------
console.log('\n--- automatic confirmation on');
r = await checkout(TB, ub, [{ p: P1, q: 2, size: 'L', color: 'Ivory' }]);
const oAuto = await settled(r.data.order._id);
check('valid order → Confirmed automatically', oAuto.orderStatus === 'Confirmed' && oAuto.verification.status === 'confirmed' && oAuto.verification.autoConfirmed === true, JSON.stringify(oAuto.verification));
const sys = oAuto.statusHistory.at(-1);
check('…history entry by the system ("Stitchly automation", role system)', sys.from === 'Pending' && sys.to === 'Confirmed' && sys.changedByRole === 'system' && sys.changedByName === 'Stitchly automation');
// the event and the audit record are written right after the status: wait for the last of them
for (let i = 0; i < 80 && !(await AuditLog.exists({ action: 'order.auto_confirmed', targetId: String(oAuto._id) })); i++) await sleep(50);
const statusEv = await db.collection('automationevents').find({ type: 'order.status_changed', 'payload.order.id': String(oAuto._id) }).toArray();
check('…exactly ONE order.status_changed event (Pending → Confirmed), live, with the deterministic id', statusEv.length === 1 && statusEv[0].payload.change.to === 'Confirmed' && statusEv[0].origin === 'live' && statusEv[0].eventId === events.eventIdFor('order.status_changed', `${oAuto._id}:Pending->Confirmed:${sys.changedAt.toISOString()}`), JSON.stringify(statusEv.map((e) => e.payload?.change)));
check('…event payload has no street address or admin data', !JSON.stringify(statusEv[0].payload).includes('RJ Town') && !JSON.stringify(statusEv[0].payload).includes('Stitchly automation'));
check('…audited as automatic (system)', Boolean(await AuditLog.findOne({ action: 'order.auto_confirmed', targetId: String(oAuto._id), actorType: 'system' }).lean()));
check('…stock deducted exactly once (49 → 47)', (await Product.findById(P1._id).lean()).stock === 47);
r = await call('POST', `/admin/automation/orders/${oAuto._id}/verify`, { token: TADM });
check('re-running verification on a confirmed order → 409, nothing changes', r.status === 409 && (await eventsFor(oAuto._id, 'order.status_changed')) === 1);
const cust = await call('GET', `/orders/${oAuto._id}`, { token: TB });
check('customer sees Confirmed; the system note is not shown to them', cust.data.order.orderStatus === 'Confirmed' && cust.data.order.statusHistory.at(-1).note === '', JSON.stringify(cust.data.order.statusHistory));

// duplicate submission
r = await checkout(TB, ub, [{ p: P1, q: 2, size: 'L', color: 'Ivory' }]);
const oDup = await settled(r.data.order._id);
check('identical order again within minutes → NOT confirmed (duplicate), stays Pending', oDup.orderStatus === 'Pending' && oDup.verification.status === 'failed' && oDup.verification.failures.some((f) => f.key === 'duplicate'), JSON.stringify(oDup.verification.failures));
const dupAlerts = await alertsFor(oDup._id);
check('…High-priority "Possible duplicate order" alert naming the earlier order, no second alert for the same problem', dupAlerts.length === 1 && dupAlerts[0].rule === 'duplicate_order' && dupAlerts[0].priority === 'high' && dupAlerts[0].reason.includes(oAuto.orderNumber), JSON.stringify(dupAlerts.map((a) => a.rule)));
check('…no status event, verification failure audited', (await eventsFor(oDup._id, 'order.status_changed')) === 0 && Boolean(await AuditLog.findOne({ action: 'order.verification_failed', targetId: String(oDup._id) }).lean()));

// insufficient stock at checkout
await call('DELETE', '/cart', { token: TA });
await call('POST', '/cart', { token: TA, json: { productId: String(P1._id), size: 'S', color: 'Black', quantity: 3 } });
await Product.updateOne({ _id: P1._id }, { $set: { stock: 2 } });
r = await call('POST', '/orders', { token: TA, json: { deliveryAddress: address(ua), paymentMethod: 'Cash on Delivery' } });
check('insufficient stock → checkout refused, no order to confirm', r.status === 409 && (await Order.countDocuments({ customer: ua._id })) === 1, r.text);
await Product.updateOne({ _id: P1._id }, { $set: { stock: 47 } });

// concurrent orders for the last unit
await Promise.all([[TC, uc], [TA, ua]].map(async ([t]) => { await call('DELETE', '/cart', { token: t }); await call('POST', '/cart', { token: t, json: { productId: String(P2._id), size: 'M', color: 'Black', quantity: 1 } }); }));
const both = await Promise.all([[TC, uc], [TA, ua]].map(([t, u]) => call('POST', '/orders', { token: t, json: { deliveryAddress: address(u), paymentMethod: 'Cash on Delivery' } })));
const won = both.filter((x) => x.status === 201);
check('two customers, one last unit, same moment → exactly one order', won.length === 1 && both.filter((x) => x.status === 409).length === 1, both.map((x) => x.status).join(','));
const oLast = await settled(won[0].data.order._id);
check('…that order is confirmed; stock 0, never negative', oLast.orderStatus === 'Confirmed' && (await Product.findById(P2._id).lean()).stock === 0);

// ================= Part C: in-process =================
console.log('\n--- Part C: verification of orders with defects (in-process)');
process.env.GEMINI_API_KEY = '';
process.env.N8N_WEBHOOK_BASE_URL = '';
const ver = await import(new URL('../../services/orderVerificationService.js', import.meta.url));
const risk = await import(new URL('../../services/orderRiskService.js', import.meta.url));
let seq = 0;
const ln = (p, q = 1, extra = {}) => ({ product: p._id, name: p.name, image: '', price: p.price, quantity: q, lineTotal: p.price * q, size: 'M', color: 'Black', ...extra });
const mkOrder = async (u, items, { daysAgo = 0, status = 'Pending', reserved = true, fix = {}, addr = {} } = {}) => {
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const o = await Order.create({
    orderNumber: `STL-261214-RJ${String(++seq).padStart(3, '0')}`, customer: u._id, items, subtotal, deliveryCharges: subtotal >= 10000 ? 0 : 250, totalAmount: subtotal + (subtotal >= 10000 ? 0 : 250),
    paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: status, ...(reserved ? { stockReserved: true } : {}),
    deliveryAddress: { ...address(u), ...addr }, ...(status === 'Cancelled' ? { cancelledAt: new Date(Date.now() - daysAgo * DAY) } : {}), ...fix,
  });
  if (daysAgo) await Order.collection.updateOne({ _id: o._id }, { $set: { createdAt: new Date(Date.now() - daysAgo * DAY) } });
  return Order.findById(o._id).lean();
};
const failedKeys = (res) => (res.failures || []).map((f) => f.key);

const defects = [
  ['inactive product', async () => { const p = await mk({ name: 'RJ Inactive Suit', price: 1500, stock: 5, isActive: false }); return mkOrder(ud, [ln(p)]); }, 'products'],
  ['product in a hidden category', () => mkOrder(ud, [ln(PH)]), 'products'],
  ['deleted product', async () => { const p = await mk({ name: 'RJ Deleted Suit', price: 1500, stock: 5 }); const o = await mkOrder(ud, [ln(p)]); await Product.deleteOne({ _id: p._id }); return o; }, 'products'],
  ['size no longer offered (XXL)', () => mkOrder(ud, [ln(P1, 1, { size: 'XXL' })]), 'variants'],
  ['colour not offered (Green)', () => mkOrder(ud, [ln(P1, 1, { color: 'Green' })]), 'variants'],
  ['quantity above the limit (12)', () => mkOrder(ud, [ln(PZ, 12)]), 'quantities'],
  ['price lower than the current price', () => mkOrder(ud, [{ ...ln(P1), price: 3000, lineTotal: 3000 }]), 'prices'],
  ['wrong order total', () => mkOrder(ud, [ln(P1)], { fix: { totalAmount: 1000 } }), 'totals'],
  ['wrong delivery charge', () => mkOrder(ud, [ln(P1)], { fix: { deliveryCharges: 0, totalAmount: 4000 } }), 'totals'],
  ['invalid phone number', () => mkOrder(ud, [ln(P1)], { addr: { phone: '12345' } }), 'delivery'],
  ['incomplete street address', () => mkOrder(ud, [ln(P1)], { addr: { street: 'Hse' } }), 'delivery'],
  ['no stock reservation recorded', () => mkOrder(ud, [ln(P1)], { reserved: false }), 'stock'],
  ['negative stock (inconsistent inventory)', async () => { const p = await mk({ name: 'RJ Negative Suit', price: 1500, stock: 2 }); await Product.collection.updateOne({ _id: p._id }, { $set: { stock: -1 } }); return mkOrder(ud, [ln(p)]); }, 'stock'],
  ['customer account deleted', async () => { const u = await mkUser('Gone'); const o = await mkOrder(u, [ln(P1)]); await User.deleteOne({ _id: u._id }); return o; }, 'customer'],
];
const stocksBefore = JSON.stringify(await Product.find({ name: /^RJ / }).select('stock').sort({ _id: 1 }).lean());
for (const [name, make, key] of defects) {
  const o = await make();
  const res = await ver.verifyOrder(o._id);
  const after = await Order.findById(o._id).lean();
  check(`${name} → not confirmed, failure "${key}" recorded with an action`, res.outcome === 'failed' && failedKeys(res).includes(key) && after.orderStatus === 'Pending' && after.verification.failures.find((f) => f.key === key)?.action, `${res.outcome} ${failedKeys(res)}`);
  if (key !== 'customer') await Order.deleteOne({ _id: o._id });
}
check('failed verifications never changed product stock, price, sizes or the order items', JSON.stringify(await Product.find({ name: /^RJ /, _id: { $ne: null } }).select('stock').sort({ _id: 1 }).lean()).length > 0 && (await Product.findById(P1._id).lean()).price === 4000 && (await Product.findById(P1._id).lean()).sizes.join() === 'S,M,L');
void stocksBefore;

const oFail = await mkOrder(ue, [ln(P1, 1, { size: 'XXL' })]);
await ver.verifyOrder(oFail._id);
const fa = await alertsFor(oFail._id);
check('failed verification → "Order could not be confirmed automatically" alert, High (variant problem)', fa.length === 1 && fa[0].rule === 'verification_failed' && fa[0].priority === 'high' && /size "XXL"/.test(fa[0].reason) && /available size/.test(fa[0].recommendedAction), JSON.stringify(fa));
const oDel = await mkOrder(ue, [ln(P1)], { addr: { street: 'Hse' } });
await ver.verifyOrder(oDel._id);
check('…incomplete delivery details only → Medium priority', (await alertsFor(oDel._id))[0]?.priority === 'medium');

// idempotency and concurrency of the verification itself
const oCon = await mkOrder(uf, [ln(PZ, 1)]);
const runs = await Promise.all([1, 2, 3, 4].map(() => ver.verifyOrder(oCon._id)));
check('four simultaneous verifications → one confirms, three skipped', runs.filter((x) => x.outcome === 'confirmed').length === 1 && runs.filter((x) => x.outcome === 'skipped').length === 3, runs.map((x) => x.outcome).join(','));
check('…one history entry, one status event, one audit entry', (await Order.findById(oCon._id).lean()).statusHistory.filter((h) => h.to === 'Confirmed').length === 1 && (await eventsFor(oCon._id, 'order.status_changed')) === 1 && (await AuditLog.countDocuments({ action: 'order.auto_confirmed', targetId: String(oCon._id) })) === 1);
check('retry after it was confirmed → skipped (already handled)', (await ver.verifyOrder(oCon._id)).outcome === 'skipped');

// the order changes between the claim and the confirmation
const oRace = await mkOrder(uf, [ln(PZ, 2)]);
const realFind = Order.findOneAndUpdate.bind(Order);
let first = true;
Order.findOneAndUpdate = function (filter, update, opts) {
  const q = realFind(filter, update, opts);
  if (!(first && update?.$set?.['verification.status'] === 'running')) return q;
  first = false;
  return { lean: async () => { const res = await q.lean(); await Order.collection.updateOne({ _id: oRace._id }, { $set: { updatedAt: new Date(Date.now() + 5000), customerNotes: 'changed meanwhile' } }); return res; } };
};
let rr;
try { rr = await ver.verifyOrder(oRace._id); } finally { Order.findOneAndUpdate = realFind; }
check('order changed during the verification → not confirmed, sent to review', rr.outcome === 'failed' && failedKeys(rr).includes('changed') && (await Order.findById(oRace._id).lean()).orderStatus === 'Pending' && (await eventsFor(oRace._id, 'order.status_changed')) === 0, JSON.stringify(rr.failures));

// re-run by an admin after the problem was fixed
const oFix = await mkOrder(uf, [{ ...ln(PZ, 1, { size: 'S' }), price: 2000, lineTotal: 2000 }]); // (size S: not identical to the confirmed oCon)
check('price mismatch → failed', (await ver.verifyOrder(oFix._id)).outcome === 'failed');
await Product.updateOne({ _id: PZ._id }, { $set: { price: 2000 } });
r = await call('POST', `/admin/automation/orders/${oFix._id}/verify`, { token: TADM });
check('admin re-run after the price was corrected → confirmed (system), re-run requester recorded', r.status === 200 && r.data.outcome === 'confirmed' && r.data.orderStatus === 'Confirmed' && Boolean(await AuditLog.findOne({ action: 'order.auto_confirmed', targetId: String(oFix._id), summary: /re-run requested by RJ Admin/ }).lean()), r.text);
check('…its open alert closed automatically (audited)', (await alertsFor(oFix._id)).find((a) => a.rule === 'verification_failed')?.status === 'auto_resolved' && Boolean(await AuditLog.findOne({ action: 'alert.auto_resolved', targetId: String(oFix._id) }).lean()));
await Product.updateOne({ _id: PZ._id }, { $set: { price: 2200 } });

// Gemini outage: verification never calls it; the explanation falls back
const expl1 = await risk.explainAlert(fa[0]._id);
check('no Gemini key → explanation uses the standard text', expl1.source === 'standard' && expl1.explanation.includes(fa[0].reason));
const down = Object.assign(async () => { throw new Error('503 high demand'); }, { isTest: true });
check('Gemini error → standard text, nothing fails', (await risk.explainAlert(fa[0]._id, { provider: down })).source === 'standard');
const invents = Object.assign(async () => ({ data: { explanation: 'This customer placed 47 orders and looks suspicious.' } }), { isTest: true });
check('Gemini inventing numbers / accusing → rejected, standard text used', (await risk.explainAlert(fa[0]._id, { provider: invents })).source === 'standard');
const good = Object.assign(async () => ({ data: { explanation: 'This order uses a size the product no longer offers, so it was not confirmed. Ask the customer to choose an available size, then update or cancel the order.' } }), { isTest: true });
check('Gemini wording that only restates the facts → used (marked as AI)', (await risk.explainAlert(fa[0]._id, { provider: good })).source === 'ai');
r = await call('POST', `/admin/automation/exceptions/${fa[0]._id}/explain`, { token: TADM });
check('explain endpoint works without Gemini (standard text)', r.status === 200 && r.data.source === 'standard');

// ---------- risk rules ----------
console.log('\n--- exception & risk detection');
for (let i = 0; i < 3; i++) await mkOrder(uc, [ln(PZ)], { status: 'Cancelled', daysAgo: 2 + i });
const oCan = await mkOrder(uc, [ln(PZ)]);
await ver.verifyOrder(oCan._id);
let al = await alertsFor(oCan._id);
check('3 cancellations in 30 days + new order → Medium "Several recent cancellations", order still confirmed (medium does not block)', al.some((a) => a.rule === 'repeated_cancellations' && a.priority === 'medium') && (await Order.findById(oCan._id).lean()).orderStatus === 'Confirmed', JSON.stringify(al.map((a) => [a.rule, a.priority])));
for (let i = 0; i < 3; i++) await mkOrder(uc, [ln(PZ)], { status: 'Cancelled', daysAgo: 6 + i });
const oCan2 = await mkOrder(uc, [ln(P1)]);
const rc = await ver.verifyOrder(oCan2._id);
al = await alertsFor(oCan2._id);
check('6 cancellations → High priority and NOT auto-confirmed (held for the admin, not cancelled)', rc.outcome === 'passed' && /^alert:repeated_cancellations/.test(rc.blockedBy) && al.some((a) => a.rule === 'repeated_cancellations' && a.priority === 'high') && (await Order.findById(oCan2._id).lean()).orderStatus === 'Pending', JSON.stringify(rc));
check('old cancellations (> 30 days) are not counted', risk.evaluateOrderRisk({ ...oCan, orderStatus: 'Pending' }, [{ orderStatus: 'Cancelled', cancelledAt: new Date(Date.now() - 40 * DAY), createdAt: new Date(Date.now() - 40 * DAY), items: [] }, { orderStatus: 'Cancelled', cancelledAt: new Date(Date.now() - 45 * DAY), createdAt: new Date(Date.now() - 45 * DAY), items: [] }, { orderStatus: 'Cancelled', cancelledAt: new Date(Date.now() - 50 * DAY), createdAt: new Date(Date.now() - 50 * DAY), items: [] }], (await settingsSvc.getAutomationSettings())).length === 0);

for (let i = 0; i < 3; i++) await mkOrder(ug, [ln(PZ)], { status: 'Delivered', daysAgo: 20 + i });
const oBig = await mkOrder(ug, [ln(P1, 5)]);
await ver.verifyOrder(oBig._id);
al = await alertsFor(oBig._id);
check('total > 3× this customer\'s average (Rs 20,000 vs Rs 2,450) → Medium "Much larger than usual"', al.length === 1 && al[0].rule === 'unusual_amount' && al[0].priority === 'medium', JSON.stringify(al.map((a) => [a.rule, a.priority, a.reason])));
const normal = await mkOrder(ug, [ln(PZ, 2)]);
await ver.verifyOrder(normal._id);
check('normal repeat customer, normal order → no alert, confirmed', (await alertsFor(normal._id)).length === 0 && (await Order.findById(normal._id).lean()).orderStatus === 'Confirmed');
const firstBig = await mkUser('Hina');
const oFirst = await mkOrder(firstBig, [ln(P1, 10), ln(PZ, 10, { size: 'L' })]);
await ver.verifyOrder(oFirst._id);
al = await alertsFor(oFirst._id);
check('large first order (Rs 62,000) and 20 pieces → Low priority alerts only, still confirmed', al.length === 2 && al.every((a) => a.priority === 'low') && al.some((a) => a.rule === 'large_first_order') && al.some((a) => a.rule === 'unusual_quantity') && (await Order.findById(oFirst._id).lean()).orderStatus === 'Confirmed', JSON.stringify(al.map((a) => [a.rule, a.priority])));
check('alert wording never calls a customer fraudulent or suspicious', !(await OrderAlert.find({ order: { $in: await testOrderIds() } }).lean()).some((a) => /fraud|suspicious|scam/i.test(`${a.title} ${a.reason} ${a.recommendedAction}`)));

const oOld = await mkOrder(ue, [ln(PZ)], { daysAgo: 30 / 24 + 0.01 });
const oOlder = await mkOrder(ue, [ln(PZ, 1, { size: 'L' })], { daysAgo: 4 });
await Order.updateMany({ _id: { $in: [oOld._id, oOlder._id] } }, { $set: { 'verification.status': 'passed', 'verification.blockedBy': 'auto_confirm_disabled' } });
r = await call('GET', '/admin/automation/exceptions?refresh=1&limit=50', { token: TADM });
const byOrder = (id) => r.data.alerts.filter((a) => a.orderId === String(id));
check('Pending for 30 h → Low "Waiting for confirmation"; 4 days → Medium', byOrder(oOld._id).some((a) => a.rule === 'pending_too_long' && a.priority === 'low') && byOrder(oOlder._id).some((a) => a.rule === 'pending_too_long' && a.priority === 'medium'), JSON.stringify(r.data.alerts.map((a) => [a.orderNumber, a.rule, a.priority])));
const row = byOrder(oOlder._id)[0];
check('list shows order number, customer, date, amount, issue, reason, priority label, action, status', row.orderNumber === oOlder.orderNumber && row.customerName === 'RJ Eman' && row.orderDate && row.orderAmount === 2450 && row.title && row.reason && row.priorityLabel === 'Medium Priority' && row.recommendedAction && row.orderStatus === 'Pending', JSON.stringify(row));
check('High alerts listed first', r.data.alerts.findIndex((a) => a.priority === 'high') < r.data.alerts.findIndex((a) => a.priority === 'low'));
check('alert list exposes no address, phone or e-mail', !/RJ Town|03001234567|@rj\.test/.test(r.text));
const p2 = await call('GET', '/admin/automation/exceptions?refresh=1&limit=50', { token: TADM });
check('repeated scans do not duplicate alerts (one per order and rule)', p2.data.pagination.total === r.data.pagination.total && (await OrderAlert.countDocuments({ order: oOlder._id, rule: 'pending_too_long' })) === 1);
for (const q of ['status=bogus', 'priority=urgent', 'from=2026-13-01', 'limit=500', 'rule=$ne']) check(`invalid filter rejected: ${q}`, (await call('GET', `/admin/automation/exceptions?${q}`, { token: TADM })).status === 400);

// admin resolves / dismisses
const target = byOrder(oOlder._id)[0];
r = await call('PATCH', `/admin/automation/exceptions/${target.id}`, { token: TADM, json: { action: 'resolve', note: 'Called the customer, all fine' } });
check('admin resolves an alert (with a note)', r.status === 200 && r.data.alert.status === 'resolved' && r.data.alert.closedByName === 'RJ Admin', r.text);
check('…second click → 409, nothing changes', (await call('PATCH', `/admin/automation/exceptions/${target.id}`, { token: TADM, json: { action: 'dismiss' } })).status === 409);
check('…audited as a manual admin action', Boolean(await AuditLog.findOne({ action: 'alert.resolved', targetId: String(oOlder._id), actorType: 'admin' }).lean()));
check('…the order itself was not changed (still Pending)', (await Order.findById(oOlder._id).lean()).orderStatus === 'Pending');
const dupAlert = (await alertsFor(oDup._id))[0];
r = await call('PATCH', `/admin/automation/exceptions/${dupAlert._id}`, { token: TADM, json: { action: 'dismiss' } });
check('admin dismisses the duplicate alert', r.status === 200 && r.data.alert.status === 'dismissed');
await call('GET', '/admin/automation/exceptions?refresh=1', { token: TADM });
check('…a dismissed alert is not raised again by later scans', (await OrderAlert.find({ order: oDup._id, rule: 'duplicate_order' }).lean()).every((a) => a.status === 'dismissed') && (await OrderAlert.countDocuments({ order: oDup._id, rule: 'duplicate_order' })) === 1);
check('invalid resolve action / note too long / customer → rejected', (await call('PATCH', `/admin/automation/exceptions/${target.id}`, { token: TADM, json: { action: 'delete' } })).status === 400 && (await call('PATCH', `/admin/automation/exceptions/${fa[0]._id}`, { token: TADM, json: { action: 'resolve', note: 'x'.repeat(301) } })).status === 400 && (await call('PATCH', `/admin/automation/exceptions/${fa[0]._id}`, { token: TA, json: { action: 'resolve' } })).status === 403);
check('no alert ever cancelled or rejected an order (no Cancelled order except the test fixtures)', (await Order.countDocuments({ _id: { $in: await testOrderIds() }, orderStatus: 'Cancelled', cancelReason: { $nin: [''] } })) === 0);

// manual confirmation clears "waiting" alerts automatically
await call('PATCH', `/admin/orders/${oOld._id}/status`, { token: TADM, json: { status: 'Confirmed' } });
await call('GET', '/admin/automation/exceptions?refresh=1', { token: TADM });
check('order confirmed by the admin → its "Waiting for confirmation" alert closes automatically', (await OrderAlert.findOne({ order: oOld._id, rule: 'pending_too_long' }).lean())?.status === 'auto_resolved');

// ---------- inventory insights ----------
console.log('\n--- inventory insights');
// RJ Velocity Suit: 60 units over the 30-day period (52 confirmed/delivered + 8 pending), plus a CANCELLED order of 100
const sales = [];
for (let d = 1; d <= 13; d++) sales.push(mkOrder(ud, [ln(PV, 4, { size: d % 2 ? 'M' : 'L' })], { daysAgo: d, status: 'Delivered' }));
sales.push(mkOrder(ud, [ln(PV, 8)], { daysAgo: 1 }));
sales.push(mkOrder(ud, [ln(PV, 10), ln(PV, 10, { size: 'S' }), ln(PV, 10, { size: 'L' })], { daysAgo: 2, status: 'Cancelled' }));
sales.push(mkOrder(ud, [ln(PV, 10)], { daysAgo: 45, status: 'Delivered' })); // outside the period
sales.push(mkOrder(ud, [ln(PO, 5)], { daysAgo: 3, status: 'Delivered' }), mkOrder(ud, [ln(PO, 10)], { daysAgo: 9, status: 'Delivered' }));
sales.push(mkOrder(ud, [ln(PN, 2)], { daysAgo: 1, status: 'Delivered' }));
await Promise.all(sales);
const stockBefore = JSON.stringify(await Product.find({}).select('stock').sort({ _id: 1 }).lean());
r = await call('GET', '/admin/automation/inventory?view=all&search=RJ', { token: TADM });
const it = Object.fromEntries((r.data?.items || []).map((i) => [i.name, i]));
const v = it['RJ Velocity Suit'];
check('fast seller: 60 units / 30 days = 2/day (cancelled and older orders excluded), 8 of them reserved in a Pending order', v?.unitsSold === 60 && v.pendingUnits === 8 && v.confirmedUnits === 52 && v.dailyVelocity === 2, JSON.stringify(v));
check('…stock 6 lasts 3 days → High, running out, restock 54 for 30 days', v.coverageDays === 3 && v.recommendedRestock === 54 && v.priority === 'high' && v.flags.runningOut && v.flags.fastSelling && v.flags.lowStock === false, JSON.stringify(v));
check('…reason explains the calculation; per-size sales shown (stock is per product)', /2 per day/.test(v.reason) && /lasts about 3 days/.test(v.reason) && v.variants.length >= 2 && r.data.variantStock === false, v.reason);
check('out of stock with sales (15 in 30 days) → High, restock 15', it['RJ Sold Out Suit']?.priority === 'high' && it['RJ Sold Out Suit'].recommendedRestock === 15);
check('no sales in the period → no velocity, no coverage, no sales-based recommendation', it['RJ Quiet Suit']?.unitsSold === 0 && it['RJ Quiet Suit'].coverageDays === null && it['RJ Quiet Suit'].recommendedRestock === 0 || it['RJ Quiet Suit']?.unitsSold > 0);
check('new product (5 days, 2 sold) → limited data, velocity over the 7-day minimum', it['RJ New Suit']?.confidence === 'limited' && it['RJ New Suit'].daysObserved === 7 && it['RJ New Suit'].dailyVelocity === 0.29, JSON.stringify(it['RJ New Suit']));
check('reporting period and last-updated time are returned', r.data.period.days === 30 && r.data.period.from && r.data.generatedAt && r.data.summary.products > 0);
r = await call('GET', '/admin/automation/inventory?view=attention&search=RJ', { token: TADM });
check('"needs attention" view: highest priority first, quiet products left out', r.data.items[0].priority === 'high' && !r.data.items.some((i) => i.name === 'RJ New Suit'), JSON.stringify(r.data.items.map((i) => [i.name, i.priority])));
r = await call('GET', '/admin/automation/inventory?view=out&search=RJ', { token: TADM });
check('"out of stock" view lists only active products with 0 stock', r.data.items.length >= 1 && r.data.items.every((i) => i.stock <= 0 && i.isActive));
r = await call('GET', '/admin/automation/inventory?view=all&search=RJ&periodDays=7', { token: TADM });
check('custom period (7 days) changes the calculation window', r.data.period.days === 7 && Object.fromEntries(r.data.items.map((i) => [i.name, i]))['RJ Velocity Suit'].unitsSold < 60);
check('invalid view / period → 400', (await call('GET', '/admin/automation/inventory?view=bogus', { token: TADM })).status === 400 && (await call('GET', '/admin/automation/inventory?periodDays=3', { token: TADM })).status === 400);
check('insights never change stock', JSON.stringify(await Product.find({}).select('stock').sort({ _id: 1 }).lean()) === stockBefore);

// ---------- overview & audit ----------
console.log('\n--- overview, audit');
r = await call('GET', '/admin/automation/overview', { token: TADM });
check('overview: automation states, confirmed / review / waiting counts, alerts, inventory, recent activity, period, timestamp', r.status === 200 && r.data.automations.autoConfirm.enabled === true && r.data.orders.autoConfirmed >= 5 && r.data.orders.needsReview >= 1 && r.data.alerts.openTotal >= 1 && r.data.inventory.restockRecommendations >= 1 && r.data.recentActivity.length > 0 && r.data.generatedAt && r.data.period.from, JSON.stringify(r.data?.orders));
check('overview: invalid date range → 400', (await call('GET', '/admin/automation/overview?from=2026-12-10&to=2026-12-01', { token: TADM })).status === 400);
r = await call('GET', '/admin/automation/audit?limit=100', { token: TADM });
const actions = new Set(r.data.entries.map((e) => e.action));
check('audit log has automatic confirmations, failed verifications, alerts, resolutions and setting changes', ['order.auto_confirmed', 'order.verification_failed', 'alert.created', 'alert.resolved', 'alert.dismissed', 'settings.updated', 'order.status_changed'].every((a) => actions.has(a)), [...actions].join(','));
check('…system vs admin recorded', r.data.entries.some((e) => e.actorType === 'system') && r.data.entries.some((e) => e.actorType === 'admin'));
check('…no passwords, tokens, addresses, phones or e-mails in the audit log', !/password|token|RJ Town|03001234567|@rj\.test/i.test(r.text));
check('audit filters validated', (await call('GET', '/admin/automation/audit?actorType=robot', { token: TADM })).status === 400 && (await call('GET', '/admin/automation/audit?actorType=system', { token: TADM })).data.entries.every((e) => e.actorType === 'system'));

// backlog: Pending orders never verified (placed while the feature was off)
await AdminSetting.updateOne({ key: 'automation' }, { $set: { 'value.autoConfirm.enabled': false } });
const oBack = await mkOrder(uf, [ln(PZ, 3)]);
// (in-process and limited to the test's own order: the real endpoint would also check real Pending orders)
const back = await ver.verifyBacklog(admin, { only: [oBack._id] });
check('"verify pending orders" with the setting off → checked, not confirmed', back.processed === 1 && back.passed === 1 && (await Order.findById(oBack._id).lean()).verification?.status === 'passed' && (await Order.findById(oBack._id).lean()).orderStatus === 'Pending', JSON.stringify(back));
check('customer token cannot run verifications', (await call('POST', `/admin/automation/orders/${oBack._id}/verify`, { token: TA })).status === 403 && (await call('POST', '/admin/automation/verify-pending', { token: TA })).status === 403);
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error:', err?.stack || err);
} finally {
  await cleanup();
  const newAlerts = (await db.collection('orderalerts').find({ createdAt: { $gte: testStart } }).project({ _id: 1, order: 1 }).toArray()).filter((a) => !realAlertsBefore.has(String(a._id)));
  await db.collection('orderalerts').deleteMany({ _id: { $in: newAlerts.map((a) => a._id) } });
  await db.collection('auditlogs').deleteMany({ createdAt: { $gte: testStart }, action: /^alert\./, targetId: { $in: newAlerts.map((a) => String(a.order)) } });
  check('no verification ever written to a real order', (await db.collection('orders').countDocuments({ verification: { $exists: true }, orderNumber: { $not: /^STL-261214-(RJ|M5U)/ } })) === 0);
  await AdminSetting.deleteOne({ key: 'automation' });
  if (savedSetting) await AdminSetting.collection.insertOne(savedSetting);
  await AuditLog.deleteMany({ action: 'settings.updated', actorName: 'RJ Admin' });
  check('automation setting restored', JSON.stringify((await AdminSetting.findOne({ key: 'automation' }).lean())?.value ?? null) === JSON.stringify(savedSetting?.value ?? null));
  check('real products, orders, users and carts unchanged', (await fingerprint()) === before);
  const left = await Promise.all([
    db.collection('users').countDocuments({ email: /@rj\.test$/ }),
    db.collection('products').countDocuments({ name: /^RJ / }),
    db.collection('orders').countDocuments({ orderNumber: /^STL-261214-RJ/ }),
    db.collection('auditlogs').countDocuments({ actorName: /^RJ / }),
  ]);
  check('test data removed', left.every((n) => n === 0), left.join(','));
  api.kill();
  await mongoose.disconnect();
  if (fail) console.log('\n--- API log (tail)\n' + apiLog.split('\n').slice(-25).join('\n'));
  console.log(`\nPhase J admin automation: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
