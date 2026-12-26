// Phase Z (Phase 4B) — daily and weekly business reports (docs/BUSINESS-REPORTS.md)
//
// Isolation: a SEPARATE test database ("<your db>_reports_test") on the same MongoDB server, dropped again at the end, and a copy of
// the API on port 5082. Brevo is a stand-in on this machine (port 5090), so no e-mail can leave it. All orders and customers are
// made up and the schedule runs on simulated time; the real database is fingerprinted before and after.
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const SECRET = crypto.randomBytes(32).toString('hex');
const BREVO_PORT = 5090;
for (const k of Object.keys(process.env)) if (/^(MONITORING|BUSINESS_REPORTS)_/.test(k)) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: 'test',
  N8N_WEBHOOK_BASE_URL: '',
  N8N_INBOUND_SECRET: SECRET,
  GEMINI_API_KEY: '',
  CLIENT_URL: 'https://shop.example',
  BREVO_API_KEY: 'test-key-not-real',
  BREVO_API_BASE: `http://127.0.0.1:${BREVO_PORT}`,
  ALERT_EMAIL: 'owner@pz.test',
  ALERT_SENDER: 'sender@pz.test',
});

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_reports_test`;
testUri.pathname = `/${TEST_DB}`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 900) : ''}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = (path) => import(new URL(`../../${path}.js`, import.meta.url));
const errorOf = async (run) => { try { await run(); return null; } catch (err) { return [err.statusCode, err.message]; } };
const statusOf = async (run) => (await errorOf(run))?.[0] ?? 'ok';

const hashDb = async (database, names) => {
  const out = {};
  for (const c of names || (await database.listCollections().toArray()).map((x) => x.name).sort()) out[c] = crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(await database.collection(c).find().sort({ _id: 1 }).toArray())).digest('hex');
  return out;
};
const REAL = ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'auditlogs', 'automationevents', 'orderalerts', 'adminsettings', 'systemalerts', 'monitoringstates', 'businessreports'];
const BUSINESS = ['users', 'products', 'categories', 'orders', 'automationevents', 'orderalerts', 'systemalerts', 'monitoringstates'];
const mainConn = await mongoose.createConnection(mainUri).asPromise();
const realBefore = JSON.stringify(await hashDb(mainConn.db, REAL));

await mongoose.connect(testUri.toString());
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_reports_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

// ------------------------------------------------------------ the stand-in for Brevo
const OK = { status: 201, body: { messageId: 'x' } };
const brevo = { mails: [], accountCalls: 0, credits: 299, answer: OK };
const brevoServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (req.url === '/account') { brevo.accountCalls += 1; return brevo.credits === null ? reply(500, {}) : reply(200, { plan: [{ type: 'free', creditsType: 'sendLimit', credits: brevo.credits }] }); }
    brevo.mails.push(JSON.parse(body));
    if (brevo.answer === 'hang up') return req.socket.destroy();
    return reply(brevo.answer.status, brevo.answer.body);
  });
});
await new Promise((r) => brevoServer.listen(BREVO_PORT, '127.0.0.1', r));
const takeMails = () => brevo.mails.splice(0);

const model = async (name) => (await load(`models/${name}`)).default;
const [User, Category, Product, Order, AutomationEvent, AuditLog, SystemAlert, MonitoringState, OrderAlert, AdminSetting, BusinessReport] =
  await Promise.all(['User', 'Category', 'Product', 'Order', 'AutomationEvent', 'AuditLog', 'SystemAlert', 'MonitoringState', 'OrderAlert', 'AdminSetting', 'BusinessReport'].map(model));
await Promise.all([User.init(), Order.init(), AdminSetting.init()]);
const { reportsEnabled, reportSettings, REPORT_RULES } = await load('config/businessReports');
const period = await load('services/reports/period');
const { calculateReport, change, limitations } = await load('services/reports/calculate');
const { createReport, regenerateReport, listReports, findReport } = await load('services/reports/reportStore');
const { reportMail, reportView, summaryOf, warningsOf, metricText, rs } = await load('services/reports/present');
const { sendReportNow } = await load('services/reports/delivery');
const { afterPollReports, scheduleStatus } = await load('services/reports/schedule');
const { getSalesReport, getBestSellers } = await load('services/salesAnalyticsService');
const { getInventoryInsights } = await load('services/inventoryInsightsService');
const { LOW_STOCK_THRESHOLD } = await load('services/catalogService');
const { signRequest } = await load('services/automationEvents');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A moment on a clock in Pakistan */
const pk = (text) => new Date(`${text.replace(' ', 'T')}+05:00`);
const at = (text) => pk(text).getTime();

let api = null, apiLog = '';
const PORT = 5082;
const startApi = async (env = {}) => {
  api = spawn(process.execPath, ['server.js'], { cwd: SERVER, env: { ...process.env, PORT: String(PORT), MONGO_URI: testUri.toString(), CHATWOOT_BASE_URL: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout.on('data', (d) => { apiLog += d; });
  api.stderr.on('data', (d) => { apiLog += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch { /* starting */ }
  }
  throw new Error(`test API did not start:\n${apiLog}`);
};
const stopApi = async () => { if (!api) return; const gone = new Promise((r) => api.once('exit', r)); api.kill(); await gone; api = null; };
const call = async (method, url, { token, json } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: json !== undefined ? JSON.stringify(json) : undefined });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, data, text };
};
const signedPoll = async (secret = SECRET) => {
  const path = '/api/automation/events/pending', nonce = crypto.randomBytes(16).toString('hex'), timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${signRequest(secret, { timestamp, nonce, method: 'GET', path, rawBody: '' })}`;
  return (await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: { 'X-Stitchly-Timestamp': timestamp, 'X-Stitchly-Nonce': nonce, 'X-Stitchly-Signature': signature } })).status;
};

try {
  // ============================================================ 1. calendar
  console.log('\n--- 1. Days and weeks in Pakistan');
  const { periodFor, periodAround, lastCompleted, checkAvailable, weekBefore, dueAt, nextRun, periodLabel, dayKeys } = period;
  const iso = (p) => [p.key, p.from.toISOString(), p.to.toISOString()];
  eq('a day runs from 19:00 UTC to 19:00 UTC', iso(periodFor('daily', '2026-11-25')), ['2026-11-25', '2026-11-24T19:00:00.000Z', '2026-11-25T19:00:00.000Z']);
  eq('a week runs from Monday to Sunday', iso(periodFor('weekly', '2026-11-23')), ['2026-11-23', '2026-11-22T19:00:00.000Z', '2026-11-29T19:00:00.000Z']);
  eq('one second before midnight, yesterday is the day before', lastCompleted('daily', at('2026-11-25 23:59:59')).key, '2026-11-24');
  eq('at midnight the day is complete', lastCompleted('daily', at('2026-11-26 00:00:00')).key, '2026-11-25');
  eq('04:59 in Pakistan is still the day before in UTC; the report follows Pakistan', lastCompleted('daily', at('2026-11-26 04:59:00')).key, '2026-11-25');
  eq('start of a month', lastCompleted('daily', at('2026-12-01 08:00:00')).key, '2026-11-30');
  eq('start of March in a leap year', lastCompleted('daily', at('2028-03-01 08:00:00')).key, '2028-02-29');
  eq('start of a year', iso(lastCompleted('daily', at('2027-01-01 08:00:00'))), ['2026-12-31', '2026-12-30T19:00:00.000Z', '2026-12-31T19:00:00.000Z']);
  eq('Sunday 23:59 belongs to the running week', lastCompleted('weekly', at('2026-11-29 23:59:59')).key, '2026-11-16');
  eq('from Monday 00:00 the week is complete', lastCompleted('weekly', at('2026-11-30 00:00:00')).key, '2026-11-23');
  eq('a week across New Year', iso(lastCompleted('weekly', at('2027-01-05 10:00:00'))), ['2026-12-28', '2026-12-27T19:00:00.000Z', '2027-01-03T19:00:00.000Z']);
  eq('the days of that week', dayKeys(periodFor('weekly', '2026-12-28')), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  eq('the week before', weekBefore(periodFor('weekly', '2026-11-30')).key, '2026-11-23');
  eq('any day names its week', ['2026-11-23', '2026-11-26', '2026-11-29', '2026-11-30'].map((d) => periodAround('weekly', d).key), ['2026-11-23', '2026-11-23', '2026-11-23', '2026-11-30']);
  eq('labels', [periodLabel(periodFor('daily', '2026-11-25')), periodLabel(periodFor('weekly', '2026-11-23'))], ['Wednesday, 25 Nov 2026', '23 Nov 2026 to 29 Nov 2026']);
  eq('due at 08:00 of the next day, and on Monday', [dueAt(periodFor('daily', '2026-11-25'), 8).toISOString(), dueAt(periodFor('weekly', '2026-11-23'), 8).toISOString()], [pk('2026-11-26 08:00:00').toISOString(), pk('2026-11-30 08:00:00').toISOString()]);
  eq('the next runs', [nextRun('daily', 8, at('2026-11-26 07:59:00')), nextRun('daily', 8, at('2026-11-26 08:00:00')), nextRun('weekly', 8, at('2026-11-26 12:00:00')), nextRun('weekly', 8, at('2026-11-30 07:00:00'))].map((d) => d.toISOString()), ['2026-11-26 08:00:00', '2026-11-27 08:00:00', '2026-11-30 08:00:00', '2026-11-30 08:00:00'].map((t) => pk(t).toISOString()));
  const wrong = [['monthly', '2026-11-25'], ['constructor', '2026-11-25'], [{ $ne: 1 }, '2026-11-25'], [undefined, undefined], ['daily', '2026-02-30'], ['daily', '2026-13-01'], ['daily', '25-11-2026'], ['daily', { $gt: '' }], ['daily', ['2026-11-25']], ['weekly', '2026-11-25']];
  eq('wrong types and dates are refused', await Promise.all(wrong.map(([t, d]) => statusOf(() => periodFor(t, d)))), wrong.map(() => 400));
  const now0 = at('2026-11-26 10:00:00');
  eq('today, this week, the future and the distant past are refused', [['daily', '2026-11-26'], ['weekly', '2026-11-23'], ['daily', '2027-01-01'], ['daily', '2026-08-01'], ['weekly', '2025-11-03']].map(([t, d]) => { try { checkAvailable(periodFor(t, d), now0); return 'ok'; } catch (e) { return e.statusCode; } }), [400, 400, 400, 400, 400]);
  check('yesterday and last week are fine', [['daily', '2026-11-25'], ['weekly', '2026-11-16']].every(([t, d]) => checkAvailable(periodFor(t, d), now0) === undefined));

  // ============================================================ 2. fixtures
  const admin = await User.create({ name: 'PZ Admin', email: 'admin@pz.test', password: 'Password123!', role: 'admin' });
  const kurtas = await Category.create({ name: 'PZ Kurtas' });
  const shawls = await Category.create({ name: 'PZ Shawls' });
  const product = async (name, category, stock, extra = {}) => Product.create({ name, price: 9999, category: category._id, stock, ...extra });
  const A = await product('PZ Kurta (renamed today)', kurtas, 3);
  const B = await product('PZ Gown', kurtas, 0);
  const C = await product('PZ Shawl', shawls, 50);
  await product('PZ Hidden', shawls, 0, { isActive: false });
  const GONE = new mongoose.Types.ObjectId();
  const customer = async (n, created) => {
    const _id = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id, name: `Ayesha Secret ${n}`, email: `ayesha${n}@pz.test`, role: 'customer', createdAt: created, updatedAt: created });
    return _id;
  };
  const [c1, c2, c3, c4, c5] = [
    await customer(1, pk('2026-11-25 00:00:00')), // first moment of the day
    await customer(2, pk('2026-11-01 12:00:00')),
    await customer(3, new Date(at('2026-11-26 00:00:00') - 1)), // last moment
    await customer(4, pk('2026-11-26 00:00:00')), // the next day
    await customer(5, pk('2026-11-17 12:00:00')), // the week before
  ];
  let n = 0;
  const line = (p, name, quantity, price, extra = {}) => ({ product: p?._id || p, name, quantity, price, lineTotal: Math.round(quantity * price * 100) / 100, size: 'M', color: '', image: '', ...extra });
  const order = async (cust, created, status, items, total, extra = {}) => {
    n += 1;
    const doc = {
      orderNumber: `STL-PZ-${n}`, customer: cust, items, subtotal: total, deliveryCharges: 0, totalAmount: total, paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: status,
      deliveryAddress: { fullName: 'Ayesha Secret', phone: '03001234567', street: 'Secret Street 1', city: 'Lahore' }, statusHistory: [], createdAt: created, updatedAt: created, ...extra,
    };
    for (const k of Object.keys(doc)) if (doc[k] === undefined) delete doc[k];
    await Order.collection.insertOne(doc);
    return doc;
  };
  const DAY_D = '2026-11-25';
  // the day of the report
  await order(c1, pk(`${DAY_D} 10:00:00`), 'Pending', [line(A, 'PZ Kurta', 2, 1000.1), line(A, 'PZ Kurta', 1, 1000.1, { size: 'L' })], 3250.3, { deliveryCharges: 250 });
  await order(c2, pk(`${DAY_D} 11:00:00`), 'Delivered', [line(B, 'PZ Gown', 1, 5000), line(C, 'PZ Shawl', 2, 2000)], 9000, { paymentStatus: 'Paid', deliveredAt: pk(`${DAY_D} 18:00:00`) });
  await order(c1, pk(`${DAY_D} 12:00:00`), 'Cancelled', [line(C, 'PZ Shawl', 5, 2000)], 10250, { deliveryCharges: 250, cancelledAt: pk('2026-11-26 09:00:00') });
  await order(c3, pk(`${DAY_D} 13:00:00`), 'Confirmed', [line(GONE, 'PZ Old Dupatta', 4, 500)], 2250, { deliveryCharges: 250 });
  await order(c3, pk(`${DAY_D} 14:00:00`), 'Shipped', [{ name: 'PZ Legacy', quantity: 'abc', price: 'x' }], undefined, { subtotal: undefined, deliveryCharges: undefined, paymentMethod: undefined, paymentStatus: undefined, statusHistory: undefined });
  await order(c4, pk(`${DAY_D} 00:00:00`), 'Preparing', [line(C, 'PZ Shawl', 1, 2000)], 2000); // the first moment
  // around it
  await order(c4, pk('2026-11-26 00:00:00'), 'Pending', [line(C, 'PZ Shawl', 1, 2000)], 2000); // the first moment of the next day
  await order(c2, new Date(at(`${DAY_D} 00:00:00`) - 1), 'Delivered', [line(A, 'PZ Kurta', 1, 1500)], 1500, { statusHistory: [{ to: 'Delivered', changedAt: pk(`${DAY_D} 12:00:00`) }] }); // no deliveredAt, not paid
  await order(c5, new Date(at('2026-11-30 00:00:00') - 1), 'Pending', [line(C, 'PZ Shawl', 1, 100)], 100); // the last moment of the week
  await order(c5, pk('2026-11-30 00:00:00'), 'Pending', [line(C, 'PZ Shawl', 1, 7777)], 7777); // the next week
  await order(c5, pk('2026-11-20 12:00:00'), 'Delivered', [line(A, 'PZ Kurta', 2, 2000)], 4000, { paymentStatus: 'Paid', deliveredAt: pk('2026-11-24 10:00:00') }); // the week before, delivered in this one
  await order(c1, pk('2026-11-18 12:00:00'), 'Cancelled', [line(C, 'PZ Shawl', 1, 1000)], 1000, { statusHistory: [{ to: 'Cancelled', changedAt: pk('2026-11-18 15:00:00') }] });
  await order(c2, pk('2026-10-01 12:00:00'), 'Delivered', [line(A, 'PZ Kurta', 1, 800)], 800, { paymentStatus: 'Paid' }); // no delivery date at all
  const businessBefore = JSON.stringify(await hashDb(db, BUSINESS));

  // ============================================================ 3. the day
  console.log('\n--- 3. Daily figures');
  const day = periodFor('daily', DAY_D);
  const d = await calculateReport(day);
  eq('overview', d.overview, {
    ordersPlaced: 6, grossOrderValue: 26750.3, netOrders: 5, netOrderValue: 16500.3, deliveryCharges: 500, averageOrderValue: 3300.06,
    completedSales: { count: 2, value: 10500 }, revenue: { count: 1, value: 9000 }, deliveredNotPaid: { count: 1, value: 1500 },
  });
  eq('orders by status', d.byStatus, [['Pending', 1, 3250.3], ['Confirmed', 1, 2250], ['Preparing', 1, 2000], ['Shipped', 1, 0], ['Delivered', 1, 9000], ['Cancelled', 1, 10250]].map(([status, count, value]) => ({ status, count, value })));
  eq('the statuses add up to the orders placed', d.byStatus.reduce((s, x) => s + x.count, 0), 6);
  eq('cancellations: of the orders placed, and by the day they happened', d.cancellations, { ofOrdersPlaced: 1, value: 10250, rate: 16.7, cancelledInPeriod: { count: 0, value: 0 } });
  eq('… counted the day after', (await calculateReport(periodFor('daily', '2026-11-26'))).cancellations, { ofOrdersPlaced: 0, value: 0, rate: 0, cancelledInPeriod: { count: 1, value: 10250 } });
  eq('… the date can come from the status history', (await calculateReport(periodFor('daily', '2026-11-18'))).cancellations.cancelledInPeriod, { count: 1, value: 1000 });
  eq('payment status', d.byPaymentStatus, [{ name: 'Pending', count: 4, value: 17750.3 }, { name: 'Not recorded', count: 1, value: 0 }, { name: 'Paid', count: 1, value: 9000 }]);
  eq('payment method', d.byPaymentMethod, [{ name: 'Cash on Delivery', count: 5, value: 26750.3 }, { name: 'Not recorded', count: 1, value: 0 }]);
  const row = (x) => [x.name, x.units, x.deliveredUnits, x.orders, x.value, x.inCatalogue];
  eq('best sellers by units: names of the order, two sizes in one order are one order', d.products.byUnits.map(row), [['PZ Old Dupatta', 4, 0, 1, 2000, false], ['PZ Shawl', 3, 2, 2, 6000, true], ['PZ Kurta', 3, 0, 1, 3000.3, true], ['PZ Gown', 1, 1, 1, 5000, true], ['PZ Legacy', 0, 0, 1, 0, false]]);
  eq('by order value', d.products.byValue.map((x) => x.name), ['PZ Shawl', 'PZ Gown', 'PZ Kurta', 'PZ Old Dupatta', 'PZ Legacy']);
  eq('totals use the prices of the order, not the price of today', [d.products.sold, d.products.units, d.products.value], [5, 11, 16000.3]);
  eq('products and delivery charges give the net order value', Math.round((d.products.value + d.overview.deliveryCharges) * 100) / 100, d.overview.netOrderValue);
  eq('categories', d.categories, [
    { name: 'PZ Kurtas', units: 4, orders: 2, value: 8000.3, share: 50 },
    { name: 'PZ Shawls', units: 3, orders: 2, value: 6000, share: 37.5 },
    { name: 'Products no longer in the catalogue', units: 4, orders: 2, value: 2000, share: 12.5 },
  ]);
  const i = d.inventory;
  eq('stock: active products only, with the existing low-stock level', [i.threshold, i.activeProducts, i.available, i.lowStock, i.outOfStock, i.hiddenProducts], [LOW_STOCK_THRESHOLD, 3, 1, 1, 1, 1]);
  eq('the products to check', [i.lowStockItems, i.outOfStockItems], [{ total: 1, items: [{ name: A.name, category: 'PZ Kurtas', stock: 3 }] }, { total: 1, items: [{ name: 'PZ Gown', category: 'PZ Kurtas', stock: 0 }] }]);
  const insights = (await getInventoryInsights({ view: 'attention' })).items.filter((x) => x.priority === 'high');
  eq('restock warnings are those of Inventory insights', i.warnings.items.map((x) => x.name), insights.map((x) => x.name));
  eq('customers', d.customers, { newRegistrations: 2, totalRegistered: 5, ordering: 4, returning: 1, firstTime: 3 });
  eq('broken old values are counted as 0 and reported', d.dataIssues, { amounts: 2, unknownStatus: 0, undatedDelivered: 1, stock: 0 });
  check('a daily report has no comparison', !('comparison' in d) && !('days' in d));
  const assistant = await getSalesReport(day);
  eq('the Admin Assistant gives the same sales figures', [assistant.placed.count, assistant.delivered.revenue, assistant.delivered.count, assistant.delivered.unpaid.count, assistant.cancelled.count], [5, 9000, 1, 1, 1]);
  eq('… and the same best sellers', (await getBestSellers(day, { limit: 2 })).map((x) => [x.units, x.amount]), [[4, 2000], [3, 6000]]);
  const empty = await calculateReport(periodFor('daily', '2026-11-10'));
  eq('a day without anything', [empty.overview.ordersPlaced, empty.overview.netOrderValue, empty.overview.averageOrderValue, empty.cancellations.rate, empty.products, empty.categories, empty.customers.ordering], [0, 0, null, null, { sold: 0, units: 0, value: 0, byUnits: [], byValue: [] }, [], 0]);

  // many small amounts that floating point cannot add exactly
  const tiny = [];
  for (let k = 0; k < 1000; k++) tiny.push({ orderNumber: `STL-PZT-${k}`, customer: c1, items: [line(A, 'PZ Kurta', 1, 0.1)], totalAmount: 0.1, orderStatus: 'Pending', createdAt: pk('2026-10-10 10:00:00') });
  await Order.collection.insertMany(tiny);
  const t = await calculateReport(periodFor('daily', '2026-10-10'));
  eq('1,000 × Rs 0.10 is exactly Rs 100', [t.overview.grossOrderValue, t.overview.averageOrderValue, t.products.value, t.products.byUnits[0].orders], [100, 0.1, 100, 1000]);
  await Order.collection.deleteMany({ orderNumber: /^STL-PZT-/ });
  // hostile old data
  const odd = pk('2026-10-12 10:00:00');
  await Order.collection.insertMany([
    { orderNumber: 'STL-PZO-1', customer: null, totalAmount: -5, orderStatus: 'Lost', items: [], createdAt: odd },
    { orderNumber: 'STL-PZO-2', customer: c1, totalAmount: '4500', orderStatus: 'Pending', items: [{ product: C._id, quantity: 2, price: 100 }], createdAt: odd },
    { orderNumber: 'STL-PZO-3', customer: c1, totalAmount: NaN, orderStatus: 'Pending', items: null, createdAt: odd },
    { orderNumber: 'STL-PZO-4', customer: c1, totalAmount: { x: 1 }, orderStatus: 'Pending', createdAt: odd },
    { orderNumber: 'STL-PZO-5', customer: c1, totalAmount: Infinity, orderStatus: 'Pending', items: [{ product: C._id, quantity: -3, price: 100, lineTotal: 1e300 }], createdAt: odd },
    { orderNumber: 'STL-PZO-6', customer: c1, totalAmount: 10, orderStatus: 'Pending' }, // no date: belongs to no day
  ]);
  const o = await calculateReport(periodFor('daily', '2026-10-12'));
  eq('malformed orders never break the report', [o.overview.ordersPlaced, o.overview.grossOrderValue, o.dataIssues.unknownStatus, o.dataIssues.amounts, o.customers.ordering], [5, 4500, 1, 5, 1]);
  eq('a missing line total is price × quantity; a product without a name still counts', o.products.byUnits.map((x) => [x.name, x.units, x.value]), [['Unnamed product', 2, 200]]);
  await Order.collection.deleteMany({ orderNumber: /^STL-PZO-/ });

  // ============================================================ 4. the week
  console.log('\n--- 4. Weekly figures');
  const week = periodFor('weekly', '2026-11-23');
  const w = await calculateReport(week);
  eq('overview', w.overview, {
    ordersPlaced: 9, grossOrderValue: 30350.3, netOrders: 8, netOrderValue: 20100.3, deliveryCharges: 500, averageOrderValue: 2512.54,
    completedSales: { count: 3, value: 14500 }, revenue: { count: 2, value: 13000 }, deliveredNotPaid: { count: 1, value: 1500 },
  });
  eq('day by day', w.days.map((x) => [x.day, x.ordersPlaced, x.cancelled, x.netOrderValue, x.completedOrders, x.completedSales]), [
    ['2026-11-23', 0, 0, 0, 0, 0], ['2026-11-24', 1, 0, 1500, 1, 4000], ['2026-11-25', 6, 1, 16500.3, 2, 10500], ['2026-11-26', 1, 0, 2000, 0, 0],
    ['2026-11-27', 0, 0, 0, 0, 0], ['2026-11-28', 0, 0, 0, 0, 0], ['2026-11-29', 1, 0, 100, 0, 0],
  ]);
  eq('the days add up to the week', [w.days.reduce((s, x) => s + x.ordersPlaced, 0), Math.round(w.days.reduce((s, x) => s + x.netOrderValue, 0) * 100) / 100, w.days.reduce((s, x) => s + x.completedSales, 0)], [9, 20100.3, 14500]);
  eq('customers', w.customers, { newRegistrations: 3, totalRegistered: 5, ordering: 5, returning: 2, firstTime: 3 });
  const cmp = Object.fromEntries(w.comparison.metrics.map((m) => [m.key, [m.previous, m.current, m.difference, m.percent]]));
  eq('compared with the week before', [w.comparison.period, w.comparison.label, cmp], ['2026-11-16', '16 Nov 2026 to 22 Nov 2026', {
    ordersPlaced: [2, 9, 7, 350], grossOrderValue: [5000, 30350.3, 25350.3, 507], netOrderValue: [4000, 20100.3, 16100.3, 402.5], averageOrderValue: [4000, 2512.54, -1487.46, -37.2],
    completedOrders: [0, 3, 3, null], completedSales: [0, 14500, 14500, null], revenue: [0, 13000, 13000, null], cancelledOrders: [1, 1, 0, 0], cancellationRate: [50, 11.1, -38.9, -77.8],
    newRegistrations: [1, 3, 2, 200], orderingCustomers: [1, 5, 4, 400], returningCustomers: [0, 2, 2, null],
  }]);
  eq('the previous figures are those of its own report', (await calculateReport(periodFor('weekly', '2026-11-16'))).overview.grossOrderValue, 5000);
  eq('changes: zero before, zero twice, nothing to compare, less', [change(5, 0), change(0, 0), change(null, 4), change(1, 4)].map((x) => [x.difference, x.percent]), [[5, null], [0, null], [null, null], [-3, -75]]);
  eq('as text, N/A instead of a made-up percentage', [metricText({ kind: 'money', ...change(1500, 0) }), metricText({ kind: 'rate', ...change(5, 7.5) }), metricText({ kind: 'money', ...change(null, 100) })], [
    { previous: 'Rs 0', current: 'Rs 1,500', difference: '+Rs 1,500', percent: 'N/A' }, { previous: '7.5%', current: '5%', difference: '-2.5 points', percent: '-33.3%' }, { previous: 'Rs 100', current: 'N/A', difference: 'N/A', percent: 'N/A' },
  ]);
  eq('rupees', [rs(0), rs(1234567.5), rs(999.4)], ['Rs 0', 'Rs 1,234,568', 'Rs 999']);

  // ============================================================ 5. operations
  console.log('\n--- 5. Operational figures');
  eq('monitoring off: not available, never 0', d.operations.monitoring, null);
  check('… and the report says so', limitations(day, d, new Date()).some((x) => /monitoring was switched off/.test(x)));
  process.env.MONITORING_ENABLED = 'true';
  await MonitoringState.create({ _id: 'main' });
  await MonitoringState.collection.updateOne({ _id: 'main' }, { $set: { createdAt: pk(`${DAY_D} 09:00:00`) } });
  const alert = (signal, category, severity, status, first, extra = {}) => SystemAlert.create({ fingerprint: `${signal}:${n++}`, signal, category, severity, rank: ['low', 'medium', 'high', 'critical'].indexOf(severity), title: `PZ ${signal}`, what: 'x', why: 'x', action: 'x', status, ongoing: status === 'open', firstDetectedAt: first, lastDetectedAt: first, ...extra });
  await alert('n8n.poller', 'automation', 'critical', 'open', pk(`${DAY_D} 10:00:00`));
  await alert('infra.disk', 'infrastructure', 'medium', 'open', pk(`${DAY_D} 11:00:00`));
  await alert('backup.failed', 'backup', 'high', 'auto_resolved', pk('2026-11-20 11:00:00'));
  await alert('infra.redis_down', 'infrastructure', 'critical', 'watching', pk(`${DAY_D} 11:00:00`));
  const event = (status, created, extra = {}) => AutomationEvent.collection.insertOne({ eventId: crypto.randomUUID(), type: 'order.created', status, createdAt: created, updatedAt: created, occurredAt: created, payload: { customer: { email: 'ayesha1@pz.test' } }, ...extra });
  await event('failed', pk(`${DAY_D} 10:00:00`));
  await event('failed', pk('2026-11-26 00:00:00'));
  await event('sent', pk(`${DAY_D} 10:00:00`), { deliveries: { email: { status: 'failed' } } });
  const ops = (await calculateReport(day)).operations;
  eq('operations', ops, { failedNotifications: 1, failedEmails: 1, waitingOrders: 4, openOrderAlerts: 0, monitoring: { since: pk(`${DAY_D} 09:00:00`).toISOString(), partial: true, problems: 2, serious: 1, automation: 1, openSerious: 1, openList: [{ title: 'PZ n8n.poller', severity: 'critical' }] } });
  const full = { ...d, operations: ops };
  check('a period before monitoring began is marked', limitations(day, full, new Date()).some((x) => /Monitoring started on 25 Nov 2026/.test(x)));
  const warn = warningsOf(full);
  check('warnings name the alert, the failed notification and the unpaid order', [/^1 critical or high system alert is open: PZ n8n.poller/, /^1 customer notification of this period/, /not marked as paid \(Rs 1,500\)/].every((re) => warn.some((x) => re.test(x))), warn);
  check('the limits are stated', ['Refund amounts are not recorded', 'no guest orders', 'category they have now', '1 delivered order has no recorded delivery date', '2 unusable amounts were'].every((x) => limitations(day, full, new Date()).some((y) => y.includes(x))), limitations(day, full, new Date()));
  eq('the summary', summaryOf('daily', full), [
    '6 orders worth Rs 26,750 were placed. 1 was cancelled (16.7%), which leaves Rs 16,500.',
    '2 orders were delivered, worth Rs 10,500; Rs 9,000 of it is marked as paid.', 'Best seller: PZ Old Dupatta (4 units).', '2 new customer accounts. 1 active product is out of stock and 1 low on stock.',
  ]);
  eq('the summary of a week names the change', summaryOf('weekly', w)[0], '9 orders worth Rs 30,350 were placed. 1 was cancelled (11.1%), which leaves Rs 20,100. That is Rs 16,100 more than the week before (+402.5%).');
  eq('the summary of an empty day', summaryOf('daily', empty).slice(0, 2), ['No orders were placed on this day.', 'No orders were delivered.']);
  check('no customer data in any report', !/ayesha|0300|Secret/i.test(JSON.stringify([d, w, full])));
  await Promise.all([SystemAlert.deleteMany({}), AutomationEvent.deleteMany({}), MonitoringState.deleteMany({})]);
  eq('calculating changed no business record', JSON.stringify(await hashDb(db, BUSINESS)), businessBefore);

  // ============================================================ 6. the switch
  console.log('\n--- 6. Switched off');
  eq('off by default', reportsEnabled(), false);
  const DUE = at('2026-11-26 08:02:00');
  eq('a poll does nothing', [await afterPollReports(DUE), await BusinessReport.countDocuments(), await AdminSetting.countDocuments(), brevo.mails.length, brevo.accountCalls], [{ ran: false }, 0, 0, 0, 0]);
  for (const v of ['false', '0', 'off', '', 'maybe']) { process.env.BUSINESS_REPORTS_ENABLED = v; check(`"${v}" means off`, !reportsEnabled()); }
  process.env.BUSINESS_REPORTS_ENABLED = 'true';
  check('"true" means on', reportsEnabled());
  eq('default settings', reportSettings(), { hour: 8, emailReserve: 150, emailDailyLimit: 4 });
  Object.assign(process.env, { BUSINESS_REPORTS_HOUR: '99', BUSINESS_REPORTS_EMAIL_RESERVE: '-1', BUSINESS_REPORTS_EMAIL_DAILY_LIMIT: 'x' });
  eq('impossible values do not count', reportSettings(), { hour: 8, emailReserve: 150, emailDailyLimit: 4 });
  for (const k of ['HOUR', 'EMAIL_RESERVE', 'EMAIL_DAILY_LIMIT']) delete process.env[`BUSINESS_REPORTS_${k}`];

  // ============================================================ 7. the schedule
  console.log('\n--- 7. The schedule');
  const all = async () => (await BusinessReport.find().sort({ from: 1, type: 1 }).lean()).map((r) => `${r.type} ${r.period} ${r.generation.status} ${r.delivery.status}`);
  const setting = async () => (await AdminSetting.findOne({ key: 'business-reports' }).lean())?.value;
  eq('switched on on a Thursday evening: yesterday and last week are old news', [await afterPollReports(at('2026-11-26 18:00:00')), await all()], [{ ran: true, made: 0, sent: 0 }, []]);
  eq('before 08:00 nothing is due', [(await afterPollReports(at('2026-11-27 07:59:00'))).made, await all()], [0, []]);
  const polls = await Promise.all(Array.from({ length: 5 }, () => afterPollReports(at('2026-11-27 08:05:00'))));
  eq('five polls at once after 08:00: one report of the finished day, one e-mail', [polls.filter((x) => x.ran).length, await all(), brevo.mails.length], [1, ['daily 2026-11-26 ready sent'], 1]);
  takeMails();
  for (let k = 1; k <= 100; k++) await afterPollReports(at('2026-11-27 08:05:00') + k * 12 * MIN); // the rest of the day, past midnight
  eq('100 more polls until the next morning: nothing new', [await all(), brevo.mails.length], [['daily 2026-11-26 ready sent'], 0]);
  await afterPollReports(at('2026-11-28 21:00:00'));
  eq('the server was down at 08:00: made later on the same day', await all(), ['daily 2026-11-26 ready sent', 'daily 2026-11-27 ready sent']);
  takeMails();
  await afterPollReports(at('2026-11-30 07:58:00'));
  eq('on Monday before 08:00 the week is not reported yet', (await all()).length, 2);
  eq('Monday 08:02: the day and the week', [await afterPollReports(at('2026-11-30 08:02:00')), (await all()).filter((x) => /11-23|11-29/.test(x))], [{ ran: true, made: 2, sent: 2 }, ['weekly 2026-11-23 ready sent', 'daily 2026-11-29 ready sent']]);
  eq('both were sent to the alert address only', takeMails().map((m) => [m.to, m.subject]), [[[{ email: 'owner@pz.test' }], '[Stitchly] Weekly business report: 23 Nov 2026 to 29 Nov 2026'], [[{ email: 'owner@pz.test' }], '[Stitchly] Daily business report: Sunday, 29 Nov 2026']]);
  const stored = await findReport(week);
  eq('what is stored', [stored.from, stored.to, stored.revision, stored.calculationVersion, stored.generatedBy, stored.data.overview.netOrderValue, stored.delivery.revision], [week.from, week.to, 1, REPORT_RULES.calculationVersion, '', 20100.3, 1]);
  process.env.BUSINESS_REPORTS_ENABLED = 'false';
  eq('switched off: nothing is made or sent', [await afterPollReports(at('2026-12-01 08:02:00')), (await all()).length, (await setting()).activeSince], [{ ran: false }, 4, null]);
  process.env.BUSINESS_REPORTS_ENABLED = 'true';
  eq('switched on again at noon: no report about the time in between', [(await afterPollReports(at('2026-12-01 12:00:00'))).made, (await all()).length], [0, 4]);
  eq('… the next one comes as usual', [(await afterPollReports(at('2026-12-02 08:00:00'))).made, (await all()).at(-1)], [1, 'daily 2026-12-01 ready sent']);
  takeMails();
  const st = await scheduleStatus(at('2026-12-02 12:00:00'));
  eq('what comes next', [st.enabled, st.emailConfigured, st.next.daily, st.next.weekly, st.newest], [true, true, { at: pk('2026-12-03 08:00:00'), label: 'Wednesday, 2 Dec 2026' }, { at: pk('2026-12-07 08:00:00'), label: '30 Nov 2026 to 6 Dec 2026' }, { daily: '2026-12-01', weekly: '2026-11-23' }]);

  // ============================================================ 8. e-mail failures and the quota
  console.log('\n--- 8. Failed e-mails, quota, customers first');
  const fresh = async (credits = 299, answer = OK) => { // the schedule at work since yesterday, and nothing stored
    await BusinessReport.deleteMany({});
    await AdminSetting.deleteMany({});
    await AutomationEvent.deleteMany({});
    await AdminSetting.create({ key: 'business-reports', value: { activeSince: pk('2026-12-02 12:00:00') } });
    Object.assign(brevo, { credits, answer, accountCalls: 0 });
    takeMails();
  };
  const T = at('2026-12-03 08:00:00');
  const D3 = periodFor('daily', '2026-12-02');
  const delivery = async (p = D3) => { const x = (await findReport(p)).delivery; return [x.status, x.attempts, x.error]; };
  await fresh(299, { status: 500, body: {} });
  await afterPollReports(T);
  eq('refused: recorded, never "sent"', [await delivery(), (await findReport(D3)).delivery.sentAt, (await findReport(D3)).generation.status], [['waiting', 1, 'Brevo answered 500'], null, 'ready']);
  for (let k = 1; k <= 7; k++) await afterPollReports(T + k * 4 * MIN);
  eq('polls in the next half hour do not try again', brevo.mails.length, 1);
  brevo.answer = OK;
  await afterPollReports(T + 32 * MIN);
  eq('after 30 minutes it is sent, once', [await delivery(), brevo.mails.length], [['sent', 1, ''], 2]);
  await afterPollReports(T + 10 * HOUR);
  eq('… and never again', brevo.mails.length, 2);
  eq('the activity log has the report, the failure and the success', (await AuditLog.find({ targetId: 'daily:2026-12-02' }).sort({ _id: 1 }).lean()).map((x) => `${x.action} ${x.outcome} ${x.actorType}`), ['report.generated success system', 'report.emailed failed system', 'report.emailed success system']);

  await fresh(299, { status: 400, body: { code: 'invalid_parameter' } });
  for (let k = 0; k < 340; k++) await afterPollReports(T + k * 4 * MIN);
  eq('always refused: four tries, then given up', [await delivery(), brevo.mails.length], [['failed', 4, 'Brevo answered 400'], 4]);

  await fresh(299, 'hang up');
  await afterPollReports(T);
  brevo.answer = OK;
  for (let k = 1; k < 30; k++) await afterPollReports(T + k * 40 * MIN);
  eq('no answer: it may have arrived, so it is not repeated', [(await delivery())[0], /result is unknown/.test((await delivery())[2]), brevo.mails.length], ['failed', true, 1]);

  await fresh(150);
  await afterPollReports(T);
  eq('the reserve is kept for customers', [await delivery(), brevo.mails.length], [['waiting', 0, "Today's remaining e-mails are kept for customers"], 0]);
  brevo.credits = 151;
  await event('pending', new Date());
  await afterPollReports(T + 121 * MIN);
  eq('customer notifications that still wait count first', [await delivery(), brevo.mails.length], [['waiting', 0, "Today's remaining e-mails are kept for customers"], 0]);
  brevo.credits = null;
  await afterPollReports(T + 242 * MIN);
  eq('Brevo does not say what is left: nothing is sent', [(await delivery())[2], brevo.mails.length], ['Brevo did not say how many e-mails are left today', 0]);
  const waitingEvent = JSON.stringify(await AutomationEvent.find().lean());
  brevo.credits = 152;
  await afterPollReports(T + 363 * MIN);
  eq('enough left again: sent', [await delivery(), brevo.mails.length], [['sent', 0, ''], 1]);
  eq('the customer notification was not touched', JSON.stringify(await AutomationEvent.find().lean()), waitingEvent);
  await fresh(299, { status: 402, body: { code: 'not_enough_credits' } });
  await afterPollReports(T);
  eq('Brevo has no credits left: waits without using up a try', await delivery(), ['waiting', 0, 'The daily Brevo limit is reached']);
  await fresh(10);
  for (let k = 0; k < 13; k++) await afterPollReports(T + k * 2.1 * HOUR);
  eq('a day later it is old news', [await delivery(), brevo.mails.length], [['failed', 0, "Not sent in time. Today's remaining e-mails are kept for customers"], 0]);
  await fresh();
  process.env.ALERT_EMAIL = '';
  await afterPollReports(T);
  eq('without an address the report is still made', [(await findReport(D3)).generation.status, (await delivery())[2]], ['ready', 'No alert address is configured']);
  process.env.ALERT_EMAIL = 'owner@pz.test';
  await fresh();
  await AdminSetting.updateOne({ key: 'business-reports' }, { $set: { 'value.mailDay': new Date(T).toISOString().slice(0, 10), 'value.mailCount': 4 } });
  await afterPollReports(T);
  eq('not more than the daily number of report e-mails', [(await delivery())[2], brevo.mails.length], ['Daily limit of report e-mails reached', 0]);
  await fresh();
  await createReport(D3, { now: T });
  await BusinessReport.updateOne({ period: D3.key }, { $set: { 'delivery.status': 'sending', 'delivery.lastAttemptAt': new Date(T) } });
  await afterPollReports(T + 5 * MIN);
  eq('being sent: left alone', (await delivery())[0], 'sending');
  await afterPollReports(T + 11 * MIN);
  eq('the server stopped while sending: unknown, not repeated', [(await delivery())[0], brevo.mails.length], ['failed', 0]);

  // ============================================================ 9. one report per period
  console.log('\n--- 9. One report per period, versions');
  await fresh();
  const ten = await Promise.all(Array.from({ length: 10 }, (_, k) => createReport(k % 2 ? day : week, { admin })));
  eq('ten requests at once: one report each', [ten.filter((x) => x.created).length, await BusinessReport.countDocuments()], [2, 2]);
  const first = JSON.stringify(await findReport(day));
  eq('asking again gives the same report', [(await createReport(day, { admin })).created, JSON.stringify(await findReport(day)) === first], [false, true]);
  eq('made by hand: not e-mailed by itself', [await delivery(day), brevo.mails.length], [['none', 0, ''], 0]);
  eq('the index allows no second one', (await BusinessReport.collection.insertOne({ type: 'daily', period: DAY_D }).catch((e) => e.code)), 11000);

  const realAggregate = Order.aggregate;
  const broken = async (run) => { Order.aggregate = () => { throw new Error('mongodb://secret'); }; try { return await run(); } finally { Order.aggregate = realAggregate; } };
  const silent = console.error; console.error = () => {};
  eq('a failed calculation is refused in plain words', await broken(() => errorOf(() => createReport(D3, { admin }))), [503, 'The report could not be calculated. Please try again in a moment.']);
  eq('… and recorded', (await findReport(D3)).generation.status, 'failed');
  eq('… a second request makes it', [(await createReport(D3, { admin })).created, (await findReport(D3)).generation.status, (await findReport(D3)).revision], [true, 'ready', 1]);
  eq('making it again fails: the old one stays', [(await broken(() => errorOf(() => regenerateReport(D3, admin))))[0], (await findReport(D3)).generation.status, (await findReport(D3)).revision, (await findReport(D3)).generation.lockUntil], [503, 'ready', 1, null]);
  await fresh();
  await broken(() => afterPollReports(T));
  eq('the schedule fails: nothing is e-mailed', [(await findReport(D3)).generation, brevo.mails.length].map((x) => x.status ?? x), ['failed', 0]);
  await broken(() => afterPollReports(T + 5 * MIN));
  eq('… waits ten minutes', (await findReport(D3)).generation.attempts, 1);
  await afterPollReports(T + 11 * MIN);
  eq('… then makes and sends it', [await all(), brevo.mails.length], [['daily 2026-12-02 ready sent'], 1]);
  console.error = silent;
  await fresh();
  await BusinessReport.create({ type: 'daily', period: DAY_D, from: day.from, to: day.to, generation: { status: 'running', token: 'old', lockUntil: new Date(Date.now() + MIN) } });
  eq('someone else is calculating it', [(await createReport(day, { admin })).created, (await findReport(day)).generation.status], [false, 'running']);
  await BusinessReport.updateOne({}, { $set: { 'generation.lockUntil': new Date(Date.now() - 1) } });
  eq('an interrupted calculation is taken over', [(await createReport(day, { admin })).created, (await findReport(day)).generation.status], [true, 'ready']);

  await sendReportNow(day, admin);
  eq('sent by hand', [await delivery(day), takeMails().length], [['sent', 0, ''], 1]);
  eq('not twice', [await statusOf(() => sendReportNow(day, admin)), brevo.mails.length], [409, 0]);
  const sentData = JSON.stringify((await findReport(day)).data);
  eq('a report that was e-mailed is not replaced silently', await errorOf(() => regenerateReport(day, admin)), [409, 'This report was already e-mailed. Confirm that you want a new version; the e-mailed one is kept.']);
  await Order.collection.updateOne({ orderNumber: 'STL-PZ-1' }, { $set: { orderStatus: 'Confirmed' } });
  const two = await Promise.allSettled([regenerateReport(day, admin, { replaceSent: true }), regenerateReport(day, admin, { replaceSent: true })]);
  eq('confirmed, two clicks at once: one new version', two.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  let r = await findReport(day);
  eq('the e-mailed version is kept unchanged', [r.revision, r.revisions.length, r.revisions[0].revision, JSON.stringify(r.revisions[0].data) === sentData, r.delivery.status, r.delivery.revision], [2, 1, 1, true, 'sent', 1]);
  eq('the new one has the new figures', [r.data.byStatus[0].count, r.data.byStatus[1].count, r.generatedBy], [0, 2, 'PZ Admin']);
  eq('both can be read', [reportView(r).data.byStatus[0].count, reportView(r, 1).data.byStatus[0].count, reportView(r, 9), reportView(r).versions.map((v) => v.revision)], [0, 1, null, [2, 1]]);
  eq('a newer version can be sent by hand, once', [(await sendReportNow(day, admin)).delivery.revision, await statusOf(() => sendReportNow(day, admin)), takeMails().length], [2, 409, 1]);
  await BusinessReport.updateOne({ _id: r._id }, { $set: { revisions: Array.from({ length: 10 }, (_, k) => ({ revision: k + 1 })) } });
  eq('the number of versions is limited', await statusOf(() => regenerateReport(day, admin, { replaceSent: true })), 409);
  eq('a report that does not exist', [await statusOf(() => regenerateReport(periodFor('daily', '2026-11-11'), admin)), await statusOf(() => sendReportNow(periodFor('daily', '2026-11-11'), admin))], [404, 404]);
  await Order.collection.updateOne({ orderNumber: 'STL-PZ-1' }, { $set: { orderStatus: 'Pending' } });

  await fresh();
  await createReport(week, { admin });
  brevo.credits = 100;
  eq('by hand the quota counts as well', [await errorOf(() => sendReportNow(week, admin)), (await delivery(week))[0]], [[409, "Not sent: Today's remaining e-mails are kept for customers"], 'none']);
  Object.assign(brevo, { credits: 299 });
  const clicks = await Promise.allSettled([1, 2, 3].map(() => sendReportNow(week, admin)));
  eq('three clicks at once: one e-mail', [clicks.filter((x) => x.status === 'fulfilled').length, takeMails().length], [1, 1]);

  // ============================================================ 10. the e-mails
  console.log('\n--- 10. The e-mails');
  const mailOf = async (p) => reportMail(await findReport(p), { to: 'owner@pz.test', from: 'sender@pz.test' });
  await createReport(day, { admin });
  const dm = await mailOf(day), wm = await mailOf(week);
  eq('daily: subject and sender', [dm.subject, dm.sender, dm.to], ['[Stitchly] Daily business report: Wednesday, 25 Nov 2026', { name: 'Stitchly reports', email: 'sender@pz.test' }, [{ email: 'owner@pz.test' }]]);
  for (const [name, m] of [['daily', dm], ['weekly', wm]]) {
    check(`${name}: orders, sales, cancellations, best seller, stock, warnings in both versions`, [m.textContent, m.htmlContent].every((x) => ['Orders placed', 'Completed sales', 'Cancelled of these', 'Average order value', 'PZ Shawl', 'Rs ', 'out of stock', 'Warnings', 'not money received'].every((y) => x.includes(y))), m.textContent);
    check(`${name}: no undefined, null, NaN or customer data`, !/undefined|null|NaN|ayesha|0300|\[object/i.test(m.textContent + m.htmlContent));
  }
  check('daily: link to the report behind the login', dm.htmlContent.includes('href="https://shop.example/admin/automation?tab=reports&amp;report=daily-2026-11-25"'));
  check('weekly: days, comparison and categories', ['Monday, 23 Nov 2026', 'Compared with 16 Nov 2026 to 22 Nov 2026', 'Best categories', '+350%'].every((y) => wm.textContent.includes(y) && wm.htmlContent.includes(y)), wm.textContent);
  check('the daily one has none of them', !/Compared with|Best categories|Day by day/.test(dm.textContent));
  const evil = await findReport(day);
  evil.data.products.byUnits[0].name = '<script>alert(1)</script>"';
  check('names are escaped', !reportMail(evil, { to: 'a', from: 'b' }).htmlContent.includes('<script>'));

  // ============================================================ 11. the admin API
  console.log('\n--- 11. The admin API');
  await fresh();
  const token = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const customerAccount = await User.create({ name: 'PZ Customer', email: 'customer@pz.test', password: 'Password123!' });
  const X = token(admin), Y = token(customerAccount);
  const LIST = '/admin/automation/reports';
  const realNow = Date.now();
  const yesterday = lastCompleted('daily', realNow), lastWeek = lastCompleted('weekly', realNow);
  const one = `${LIST}/daily/${yesterday.key}`;
  await startApi({ BUSINESS_REPORTS_ENABLED: 'false' });
  eq('switched off: nothing can be made or sent', [(await call('POST', LIST, { token: X, json: { type: 'daily', date: yesterday.key } })).status, (await call('POST', `${one}/regenerate`, { token: X, json: {} })).status, (await call('POST', `${one}/send`, { token: X, json: {} })).status], [409, 409, 409]);
  r = await call('GET', LIST, { token: X });
  eq('… the page still works and says so', [r.status, r.data.schedule.enabled, r.data.schedule.next, r.data.reports], [200, false, null, []]);
  eq('a poll makes nothing', [await signedPoll(), await BusinessReport.countDocuments()], [200, 0]);
  eq('the rest of the page is unaffected', [(await call('GET', '/admin/automation/overview', { token: X })).status, (await call('GET', '/admin/automation/system-alerts', { token: X })).status, (await call('GET', '/store/products')).status], [200, 200, 200]);
  await stopApi();
  await AdminSetting.updateOne({ key: 'business-reports' }, { $set: { 'value.activeSince': new Date(realNow - 60 * DAY) } });

  await startApi({ BUSINESS_REPORTS_ENABLED: 'true', BUSINESS_REPORTS_HOUR: '1' });
  for (const [name, tk, status] of [['nobody', undefined, 401], ['a customer', Y, 403], ['a forged login', `${X.slice(0, -4)}AAAA`, 401]]) {
    const answers = await Promise.all([call('GET', LIST, { token: tk }), call('GET', one, { token: tk }), call('POST', LIST, { token: tk, json: { type: 'daily', date: yesterday.key } }), call('POST', `${one}/regenerate`, { token: tk, json: {} }), call('POST', `${one}/send`, { token: tk, json: {} })]);
    eq(`${name} can do nothing`, answers.map((x) => x.status), Array(5).fill(status));
  }
  eq('nothing was stored', await BusinessReport.countDocuments(), 0);
  let refused = await signedPoll('wrong'.repeat(8));
  for (let k = 0; k < 50 && refused === 503; k++) { await sleep(100); refused = await signedPoll('wrong'.repeat(8)); } // 503 = just restarted, indexes not ready yet
  eq('a poll with a wrong signature is refused', [refused, await BusinessReport.countDocuments()], [401, 0]);
  eq('n8n polls', await signedPoll(), 200);
  const settled = async () => (await BusinessReport.countDocuments({ type: 'weekly' })) === 1 && !(await BusinessReport.countDocuments({ 'delivery.status': { $nin: ['sent', 'failed'] } }));
  for (let k = 0; k < 60 && !(await settled()); k++) await sleep(100);
  // (late in the week that one is too old to be e-mailed, so the number of e-mails depends on the weekday)
  eq('its signed poll made the report of last week', (await findReport(lastWeek))?.generation.status, 'ready');
  const state1 = JSON.stringify(await BusinessReport.find().lean());
  eq('one e-mail for each report that says "sent"', brevo.mails.length, await BusinessReport.countDocuments({ 'delivery.status': 'sent' }));
  takeMails();
  await signedPoll();
  await sleep(300);
  eq('a second poll changes nothing', [JSON.stringify(await BusinessReport.find().lean()) === state1, brevo.mails.length], [true, 0]);
  await BusinessReport.deleteMany({});

  r = await call('POST', LIST, { token: X, json: { type: 'daily', date: yesterday.key } });
  eq('an admin makes a report', [r.status, r.data.created, r.data.report.label, r.data.report.delivery.status, r.data.report.generatedBy], [201, true, periodLabel(yesterday), 'none', 'PZ Admin']);
  r = await call('POST', LIST, { token: X, json: { type: 'daily', date: yesterday.key } });
  eq('a second time: the same one', [r.status, r.data.created], [200, false]);
  eq('today, a wrong type, a wrong date, an operator', await Promise.all([{ type: 'daily', date: period.dayKeys({ type: 'daily', from: yesterday.to })[0] }, { type: 'yearly', date: yesterday.key }, { type: 'daily', date: 'x' }, { type: { $ne: 1 }, date: { $gt: '' } }].map(async (json) => (await call('POST', LIST, { token: X, json })).status)), [400, 400, 400, 400]);
  r = await call('GET', one, { token: X });
  eq('the full report', [r.status, r.data.report.shownRevision, r.data.report.summary.length >= 3, r.data.report.notes.length >= 4, r.data.report.data.byStatus.length], [200, 1, true, true, 6]);
  check('no database ids, tokens or customer data in the answers', !/_id|token|ayesha|[0-9a-f]{24}/i.test(r.text + (await call('GET', LIST, { token: X })).text), r.text);
  eq('wrong addresses', await Promise.all([`${LIST}/daily/2026-02-30`, `${LIST}/hourly/${yesterday.key}`, `${LIST}/weekly/2026-11-25`, `${one}?version=abc`, `${one}?version=7`, `${LIST}/daily/2020-01-01`].map(async (u) => (await call('GET', u, { token: X })).status)), [400, 400, 400, 400, 404, 404]);
  eq('lists', await Promise.all(['?type=daily', '?type=weekly', '?type=x', '?page=0', '?limit=51', '?limit=abc'].map(async (q) => { const x = await call('GET', LIST + q, { token: X }); return x.data.reports?.length ?? x.status; })), [1, 0, 400, 400, 400, 400]);
  eq('made again', [(await call('POST', `${one}/regenerate`, { token: X, json: {} })).data.report.revision, (await call('GET', `${one}?version=1`, { token: X })).data.report.shownRevision], [2, 1]);
  eq('sent', [(await call('POST', `${one}/send`, { token: X, json: {} })).data.report.delivery.status, takeMails().length], ['sent', 1]);
  eq('"replaceSent" must be true, not just anything', [(await call('POST', `${one}/regenerate`, { token: X, json: { replaceSent: 'yes' } })).status, (await findReport(yesterday)).revision], [409, 2]);
  let limited = 0;
  for (let k = 0; k < 12; k++) if ((await call('POST', LIST, { token: X, json: { type: 'daily', date: yesterday.key } })).status === 429) limited += 1;
  check('too many requests are refused', limited >= 8, limited);
  eq('… reading is not limited', (await call('GET', LIST, { token: X })).status, 200);
  eq('the list with pages', [(await listReports({ limit: 1 })).pagination, (await call('GET', LIST, { token: X })).data.reports[0].figures.ordersPlaced], [{ page: 1, limit: 1, total: 1, pages: 1 }, 0]);
  check('no secret or stack trace in the log', ![SECRET, 'test-key-not-real', 'ayesha', process.env.JWT_SECRET].some((s) => apiLog.includes(s)) && !/\bat .+:\d+:\d+/.test(apiLog), apiLog);
  await User.deleteOne({ _id: customerAccount._id });
  eq('after everything no order, product, category or customer has changed', JSON.stringify(await hashDb(db, ['users', 'products', 'categories', 'orders'])), JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(businessBefore)).filter(([k]) => ['users', 'products', 'categories', 'orders'].includes(k)))));
} catch (error) {
  check('ran to the end without crashing', false, error.stack);
} finally {
  await stopApi();
  await dropTestDb();
}
check('real database unchanged', JSON.stringify(await hashDb(mainConn.db, REAL)) === realBefore);
await mongoose.disconnect();
await mainConn.close();
brevoServer.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
