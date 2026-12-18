// Phase Z (Phase 4A) — failure alerts and automation health (docs/MONITORING.md)
//
// Isolation: a SEPARATE test database ("<your db>_monitoring_test") on the same MongoDB server, dropped again at the end, and
// copies of the API on port 5088. Brevo is a stand-in on this machine (port 5089), so no e-mail can leave it. All incidents are
// made up and time is simulated; the real database is fingerprinted before and after.
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const SECRET = crypto.randomBytes(32).toString('hex');
const BREVO_PORT = 5089;
for (const k of Object.keys(process.env)) if (k.startsWith('MONITORING_')) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: 'test',
  N8N_WEBHOOK_BASE_URL: '',
  N8N_INBOUND_SECRET: SECRET,
  GEMINI_API_KEY: '',
  CLIENT_URL: 'https://shop.example',
  BREVO_API_KEY: 'test-key-not-real',
  BREVO_API_BASE: `http://127.0.0.1:${BREVO_PORT}`,
  ALERT_EMAIL: 'alerts@pz.test',
  ALERT_SENDER: 'sender@pz.test',
});

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_monitoring_test`;
testUri.pathname = `/${TEST_DB}`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 700) : ''}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = (path) => import(new URL(`../../${path}.js`, import.meta.url));

const hashDb = async (database, names) => {
  const out = {};
  for (const c of names || (await database.listCollections().toArray()).map((x) => x.name).sort()) out[c] = crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(await database.collection(c).find().sort({ _id: 1 }).toArray())).digest('hex').slice(0, 16);
  return out;
};
const REAL = ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'auditlogs', 'automationevents', 'orderalerts', 'adminsettings', 'systemalerts', 'monitoringstates'];
const mainConn = await mongoose.createConnection(mainUri).asPromise();
const realBefore = JSON.stringify(await hashDb(mainConn.db, REAL));

await mongoose.connect(testUri.toString(), { monitorCommands: true });
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_monitoring_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

// ------------------------------------------------------------ the stand-in for Brevo
const brevo = { mails: [], accountCalls: 0, credits: 299, answer: { status: 201, body: { messageId: 'x' } }, keys: new Set() };
const brevoServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    brevo.keys.add(req.headers['api-key']);
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (req.url === '/account') { brevo.accountCalls += 1; return brevo.credits === null ? reply(500, {}) : reply(200, { plan: [{ type: 'free', creditsType: 'sendLimit', credits: brevo.credits }] }); }
    if (brevo.answer === 'hang up') return req.socket.destroy();
    const mail = JSON.parse(body);
    brevo.mails.push({ ...mail, ok: brevo.answer.status < 300 });
    return reply(brevo.answer.status, brevo.answer.body);
  });
});
await new Promise((r) => brevoServer.listen(BREVO_PORT, '127.0.0.1', r));
const takeMails = () => brevo.mails.splice(0);

const model = async (name) => (await load(`models/${name}`)).default;
const [User, Category, Product, Order, AutomationEvent, AuditLog, SystemAlert, State, OrderAlert, Confirmation] =
  await Promise.all(['User', 'Category', 'Product', 'Order', 'AutomationEvent', 'AuditLog', 'SystemAlert', 'MonitoringState', 'OrderAlert', 'AdminActionConfirmation'].map(model));
await Promise.all([AutomationEvent.init(), OrderAlert.init(), Confirmation.init(), User.init()]);
const { afterPoll, receiveReport, parseReport } = await load('services/monitoring/monitor');
const { applyFindings, listSystemAlerts } = await load('services/monitoring/alertStore');
const { finding, SIGNALS, WORKFLOWS, CONTAINERS, PROBLEM_CODES } = await load('services/monitoring/signals');
const { monitoringSettings, monitoringEnabled } = await load('config/monitoring');
const { signRequest } = await load('services/automationEvents');
const { ask, pressButton } = await load('services/adminAssistant/conversations');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (t) => new Date(t).toISOString().slice(0, 19) + 'Z';
const START = Date.now();
let now = START; // simulated time
const LONG_AGO = START - 30 * DAY; // "the API has been running for a month"
const goodWorkflows = () => Object.fromEntries(Object.keys(WORKFLOWS).map((k) => [k, { active: true, failures: 0 }]));
const healthy = (changes = {}) => ({ problems: [], disk: 44, certDays: 60, workflows: goodWorkflows(), backup: { lastGoodAt: iso(now - 5 * HOUR), newest: 'ok', restoreTestedAt: iso(now - 2 * DAY) }, outageSince: null, ...changes });
const report = (changes) => receiveReport(healthy(changes), now, LONG_AGO);
const poll = () => afterPoll(now, LONG_AGO);
const later = (ms) => { now += ms; };
const alerts = (filter = {}) => SystemAlert.find(filter).sort({ _id: 1 }).lean();
const of = async (signal, subject = '') => (await alerts({ fingerprint: `${signal}:${subject}` })).at(-1);
const openSignals = async () => (await alerts({ status: 'open' })).map((a) => a.fingerprint).sort();
const reset = async () => {
  await Promise.all([SystemAlert.deleteMany({}), AutomationEvent.deleteMany({}), AuditLog.deleteMany({}), Order.deleteMany({})]);
  await State.updateOne({ _id: 'main' }, { $set: { lastPollAt: new Date(now), pollingSince: new Date(LONG_AGO), lastReportAt: new Date(now), nextOwnCheckAt: null, reportLockUntil: null, mailDay: '', mailCount: 0 } });
  takeMails();
  Object.assign(brevo, { credits: 299, answer: { status: 201, body: { messageId: 'x' } }, accountCalls: 0 });
};
let n = 0;
const event = async (status, age, extra = {}) => {
  n += 1;
  const at = new Date(now - age);
  const doc = { eventId: crypto.randomUUID(), type: 'order.created', status, occurredAt: at, attempts: 0, createdAt: at, updatedAt: at, payload: { order: { id: 'x', orderNumber: `STL-261213-PZ${String(n).padStart(3, '0')}` }, customer: { name: 'Ayesha Secret', email: 'ayesha.secret@pz.test' } }, ...extra };
  await AutomationEvent.collection.insertOne(doc);
  return doc;
};
const log = async (action, outcome, age, details = {}, extra = {}) => {
  const doc = { action, outcome, actorType: 'admin', actorName: 'PZ', targetType: 'order', targetId: String(new mongoose.Types.ObjectId()), targetLabel: 'STL-261213-LOG01', summary: '', details, createdAt: new Date(now - age), ...extra };
  return { ...doc, _id: (await AuditLog.collection.insertOne(doc)).insertedId };
};

let api = null, apiLog = '';
const PORT = 5088;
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
const signed = async (method, url, body, { secret = SECRET, nonce = crypto.randomBytes(16).toString('hex'), timestamp = String(Math.floor(Date.now() / 1000)), sent } = {}) => {
  const path = `/api${url}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const signature = `sha256=${signRequest(secret, { timestamp, nonce, method, path, rawBody: raw })}`;
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { 'content-type': 'application/json', 'X-Stitchly-Timestamp': timestamp, 'X-Stitchly-Nonce': nonce, 'X-Stitchly-Signature': signature }, body: sent ?? (raw || undefined) });
  const text = await r.text();
  return { status: r.status, data: JSON.parse(text), text };
};

try {
  // ============================================================ 1. the switch
  console.log('\n--- 1. Switched off: nothing is detected, stored or sent');
  eq('off by default', monitoringEnabled(), false);
  await event('pending', 5 * HOUR);
  await log('assistant.change_price', 'started', HOUR);
  eq('a poll does nothing', await poll(), { ran: false });
  eq('a report is checked but not used', await report({ problems: [{ code: 'container_down', subject: 'mongo' }] }), { enabled: false, handled: false });
  eq('no alert, no e-mail, no request to Brevo', [await SystemAlert.countDocuments(), await State.countDocuments(), brevo.mails.length, brevo.accountCalls], [0, 0, 0, 0]);
  for (const v of ['false', '0', 'off', '', 'maybe']) { process.env.MONITORING_ENABLED = v; check(`"${v}" means off`, !monitoringEnabled()); }
  process.env.MONITORING_ENABLED = 'true';
  check('"true" means on', monitoringEnabled());
  eq('default thresholds', Object.values(monitoringSettings()), [10 * MIN, 20 * MIN, 30 * MIN, 3, 10 * MIN, 3, 26 * HOUR, 30 * DAY, 85, 95, DAY, 10, 100]);
  Object.assign(process.env, { MONITORING_BACKUP_AGE_HOURS: '48', MONITORING_STUCK_EVENT_MINUTES: '-5', MONITORING_DISK_CRITICAL_PERCENT: '60', MONITORING_EVENT_ATTEMPTS: 'abc' });
  eq('a changed threshold counts; impossible values do not', [monitoringSettings().backupAgeMs, monitoringSettings().stuckEventMs, monitoringSettings().diskCritical, monitoringSettings().eventAttempts], [48 * HOUR, 30 * MIN, 85, 3]);
  for (const k of ['BACKUP_AGE_HOURS', 'STUCK_EVENT_MINUTES', 'DISK_CRITICAL_PERCENT', 'EVENT_ATTEMPTS']) delete process.env[`MONITORING_${k}`];

  // ============================================================ 2. everything healthy
  console.log('\n--- 2. A healthy shop raises nothing');
  await poll();
  await reset();
  await event('sent', 2 * DAY, { attempts: 1, deliveries: { email: { status: 'sent' } } });
  await event('superseded', 2 * DAY);
  await event('pending', 3 * MIN);
  await event('accepted', 20 * MIN, { attempts: 2 });
  await log('assistant.change_price', 'success', HOUR, { result: 'succeeded' });
  await log('assistant.change_price', 'started', 2 * MIN);
  eq('poll', (await poll()).ran, true);
  eq('report', await report(), { enabled: true, handled: true });
  eq('no alert and no e-mail', [await SystemAlert.countDocuments(), brevo.mails.length, brevo.accountCalls], [0, 0, 0]);

  // ============================================================ 3. assistant actions
  console.log('\n--- 3. Admin Assistant actions');
  await reset();
  await log('assistant.preview_created', 'success', 5 * HOUR);
  await log('assistant.action_rejected', 'failed', 5 * HOUR, { action: 'change_price', cause: 'refused' });
  await log('assistant.action_rejected', 'failed', 5 * HOUR, { action: 'change_price' });
  await log('assistant.change_price', 'failed', 5 * HOUR, { result: 'failed', cause: 'refused' });
  await log('assistant.change_price', 'failed', 5 * HOUR, { result: 'stale' });
  for (const status of ['pending', 'expired', 'cancelled']) await Confirmation.collection.insertOne({ _id: `c-${status}`, status, createdAt: new Date(now - DAY), expiresAt: new Date(now - DAY), startedAt: null });
  await poll();
  eq('previews, expired, cancelled and refused confirmations are no problem', await SystemAlert.countDocuments(), 0);
  await Confirmation.collection.deleteMany({});

  const hung = await log('assistant.change_stock', 'started', 11 * MIN, {}, { targetType: 'product', targetLabel: 'Rose Shawl' });
  later(4 * MIN); await poll();
  let a = await of('assistant.unfinished', String(hung._id));
  eq('an action without a result', [a?.status, a?.severity, a?.category, a?.reference], ['open', 'high', 'assistant', { label: 'Open the product', to: `/admin/products/${hung.targetId}` }]);
  check('… is described', /^A stock change for Rose Shawl was confirmed, but no result was recorded/.test(a.what) && a.why && a.action, a.what);
  await AuditLog.updateOne({ _id: hung._id }, { $set: { outcome: 'success', details: { result: 'succeeded' } } });
  later(4 * MIN); await poll();
  eq('… and closes when the result arrives', [(await of('assistant.unfinished', String(hung._id))).status], ['auto_resolved']);

  const broken = await log('assistant.change_price', 'failed', MIN, { result: 'failed', cause: 'error' });
  const review = await log('assistant.hide_review', 'failed', MIN, { result: 'failed', cause: 'error' }, { targetType: 'review', targetLabel: 'ayesha.secret wrote: my phone is 0300' });
  later(4 * MIN); await poll();
  eq('a server error is a medium alert', [(await of('assistant.failed', String(broken._id))).severity, (await of('assistant.failed', String(broken._id))).title], ['medium', 'An assistant action failed']);
  check("a review's own words are never copied", !JSON.stringify(await of('assistant.failed', String(review._id))).includes('ayesha'));

  const customer = await User.create({ name: 'Ayesha Secret', email: 'ayesha.secret@pz.test', password: 'Tst-' + crypto.randomBytes(6).toString('hex') });
  const category = await Category.create({ name: 'Kurtas' });
  const product = await Product.create({ name: 'PZ Shawl', description: 'Plain', price: 1500, category: category._id, stock: 25, sizes: ['M'], colors: ['Ivory'] });
  const order = await Order.create({ orderNumber: 'STL-261213-PART1', customer: customer._id, items: [{ product: product._id, name: 'PZ Shawl', price: 1500, size: 'M', color: 'Ivory', quantity: 1, lineTotal: 1500 }], subtotal: 1500, deliveryCharges: 250, totalAmount: 1750, orderStatus: 'Cancelled', restock: { status: 'pending' }, deliveryAddress: { fullName: 'Ayesha Secret', phone: '0300-1234567', email: 'ayesha.secret@pz.test', street: 'House 1', city: 'Lahore' }, statusHistory: [{ from: 'Pending', to: 'Cancelled', changedAt: new Date(now - MIN), changedByRole: 'admin' }] });
  const partly = await log('assistant.cancel_order', 'failed', MIN, { result: 'unverified', after: { stock: 'pending', notification: 'missing' } }, { targetId: String(order._id), targetLabel: order.orderNumber });
  later(4 * MIN); await poll();
  a = await of('assistant.incomplete', String(partly._id));
  check('a partly completed cancellation says what is open', a?.severity === 'high' && /Still open: returning its stock and queueing the cancellation e-mail/.test(a.what) && /Retry restock/.test(a.action), JSON.stringify(a));
  await Order.updateOne({ _id: order._id }, { $set: { 'restock.status': 'done' } });
  later(4 * MIN); await poll();
  eq('stock returned but the e-mail event still missing: stays open', (await of('assistant.incomplete', String(partly._id))).status, 'open');
  await User.deleteOne({ _id: customer._id }); // no account: no notification is expected
  later(4 * MIN); await poll();
  eq('everything complete: closed by itself', (await of('assistant.incomplete', String(partly._id))).status, 'auto_resolved');
  later(8 * DAY); await poll();
  eq('an old failed action stays open until an admin closes it', (await of('assistant.failed', String(broken._id))).status, 'open');

  console.log('\n    (through the real confirmation code)');
  await reset();
  const admin = await User.create({ name: 'PZ Admin', email: 'admin@pz.test', password: 'Tst-' + crypto.randomBytes(6).toString('hex'), role: 'admin' });
  const preview = async (text) => { const r = await ask(admin, { message: text, sessionId: null }, {}); return { id: r.messages.at(-1).blocks.find((b) => b.type === 'action')?.confirmationId, sessionId: r.session.id }; };
  const pressConfirm = (x) => pressButton(admin, 'confirm', x);
  let x = await preview('increase stock of PZ Shawl by 5');
  check('a preview exists', Boolean(x.id));
  now = Date.now() + HOUR; await State.updateOne({ _id: 'main' }, { $set: { nextOwnCheckAt: null, lastReportAt: new Date(now) } }); await poll();
  eq('an unconfirmed preview raises nothing', await SystemAlert.countDocuments(), 0);
  const update = Product.findOneAndUpdate;
  Product.findOneAndUpdate = () => { throw new Error('database gone'); };
  const quiet = console.error; console.error = () => {};
  await pressConfirm(x).finally(() => { Product.findOneAndUpdate = update; console.error = quiet; });
  let entry = await AuditLog.findOne({ action: 'assistant.change_stock' }).lean();
  eq('a server error is recorded as one', [entry?.outcome, entry?.details.result, entry?.details.cause], ['failed', 'failed', 'error']);
  x = await preview('increase stock of PZ Shawl by 5');
  await Product.updateOne({ _id: product._id }, { $set: { isActive: false } });
  await pressConfirm(x);
  entry = await AuditLog.findOne({ 'details.confirmationId': x.id, action: 'assistant.action_rejected' }).lean();
  check('a refusal is recorded as one', entry && entry.details.cause === 'refused', JSON.stringify(entry));
  now = Date.now() + 5 * MIN; await State.updateOne({ _id: 'main' }, { $set: { nextOwnCheckAt: null, lastReportAt: new Date(now) } }); await poll();
  eq('only the server error becomes an alert', await openSignals(), [`assistant.failed:${(await AuditLog.findOne({ 'details.cause': 'error' }).lean())._id}`]);

  // ============================================================ 4. notifications
  console.log('\n--- 4. Customer notifications');
  await reset();
  const late = await event('pending', 40 * MIN);
  await event('processing', 45 * MIN, { attempts: 1 });
  await poll();
  a = await of('notifications.stuck');
  eq('stuck: one alert for both', [a.status, a.severity, a.size, (await alerts()).length], ['open', 'medium', 2, 1]);
  check('… with order numbers, without the customer', a.what.includes(late.payload.order.orderNumber) && !/ayesha/i.test(JSON.stringify(a)), a.what);
  for (let i = 0; i < 24; i++) { later(5 * MIN); await poll(); }
  eq('… more serious after 2 hours', (await of('notifications.stuck')).severity, 'high');
  await AutomationEvent.updateMany({}, { $set: { status: 'sent' } });
  later(4 * MIN); await poll();
  eq('… closed when they are sent', (await of('notifications.stuck')).status, 'auto_resolved');

  await reset();
  await event('pending', 6 * HOUR);
  await State.updateOne({ _id: 'main' }, { $set: { lastPollAt: new Date(now - 5 * HOUR) } });
  await poll();
  eq('a backlog after an n8n outage gets its normal time first', await SystemAlert.countDocuments(), 0);
  for (let i = 0; i < 8; i++) { later(5 * MIN); await poll(); }
  eq('… and is reported when it still waits', await openSignals(), ['host.silent:', 'notifications.stuck:']);

  await reset();
  await event('accepted', 15 * MIN, { attempts: 3 });
  await poll();
  eq('repeated attempts', [(await of('notifications.retrying')).severity, (await alerts()).length], ['medium', 1]);

  await reset();
  await event('failed', 3 * HOUR, { attempts: 10, lastAttemptAt: new Date(now - HOUR) });
  await event('failed', 3 * HOUR, { attempts: 10, lastAttemptAt: new Date(now - HOUR), type: 'inventory.low_stock', payload: { product: { name: 'X' } } });
  await event('sent', 3 * HOUR, { deliveries: { email: { status: 'failed' } }, type: 'customer.registered' });
  await poll();
  const day = iso(now - HOUR).slice(0, 10), day3 = iso(now - 3 * HOUR).slice(0, 10);
  eq('given up: one alert per type and day', [(await of('notifications.failed', `order.created:${day}`))?.severity, (await of('notifications.failed', `inventory.low_stock:${day}`))?.severity], ['high', 'medium']);
  check('reported as failed by the provider', /n8n finished its work, but reported 1 e-mail/.test((await of('notifications.email_failed', `customer.registered:${day3}`))?.what));
  check('"sent" is never called "delivered"', !/deliver/i.test(JSON.stringify(await alerts())));
  eq('no event was changed or sent again', (await AutomationEvent.distinct('status')).sort(), ['failed', 'sent']);

  // ============================================================ 5. n8n
  console.log('\n--- 5. n8n');
  await reset();
  later(9 * MIN); await report();
  eq('9 minutes without a poll is fine', await SystemAlert.countDocuments(), 0);
  later(2 * MIN); await report();
  a = await of('n8n.poller');
  eq('11 minutes: alert', [a.severity, a.status], ['high', 'open']);
  later(20 * MIN); await report();
  eq('31 minutes: critical', (await of('n8n.poller')).severity, 'critical');
  await poll(); later(MIN); await report();
  eq('it polls again: closed', (await of('n8n.poller')).status, 'auto_resolved');
  await reset(); later(40 * MIN);
  await receiveReport(healthy(), now, now - 5 * MIN);
  eq('the API was only just started: no alarm', await SystemAlert.countDocuments(), 0);
  await report({ problems: [{ code: 'container_down', subject: 'n8n' }] });
  check('n8n itself is down: one cause, one alert', !(await of('n8n.poller')) && Boolean(await of('infra.container_down', 'n8n')));

  await reset();
  await report();
  eq('workflows without any run are healthy', await SystemAlert.countDocuments(), 0);
  const wf = (key, w) => ({ workflows: { ...goodWorkflows(), [key]: w } });
  await report(wf('welcome', { active: true, failures: 2 }));
  eq('two failures in a row: not yet', await SystemAlert.countDocuments(), 0);
  await report(wf('welcome', { active: true, failures: 3 }));
  a = await of('n8n.workflow_failing', 'welcome');
  check('three failures in a row', a.status === 'open' && a.title === 'An n8n workflow keeps failing: Email: Customer welcome' && /last 3 runs/.test(a.what), JSON.stringify(a));
  await report({ workflows: null });
  eq("n8n's database could not be read: unknown, stays open", (await of('n8n.workflow_failing', 'welcome')).status, 'open');
  await report();
  eq('a successful run closes it', (await of('n8n.workflow_failing', 'welcome')).status, 'auto_resolved');
  await report(wf('router', { active: false, failures: 0 }));
  eq('switched off: not shown after one report', [(await of('n8n.workflow_disabled', 'router')).status, (await listSystemAlerts({ status: 'all' })).alerts.filter((y) => y.signal === 'n8n.workflow_disabled').length], ['watching', 0]);
  later(5 * MIN); await poll(); await report(wf('router', { active: false, failures: 0 }));
  eq('… shown after two, critical for the router', [(await of('n8n.workflow_disabled', 'router')).status, (await of('n8n.workflow_disabled', 'router')).severity], ['open', 'critical']);

  // ============================================================ 6. backups
  console.log('\n--- 6. Backups');
  await reset();
  const backup = (b) => ({ backup: { lastGoodAt: iso(now - 5 * HOUR), newest: 'ok', restoreTestedAt: iso(now - DAY), ...b } });
  await report(backup({ lastGoodAt: iso(now - 25 * HOUR) }));
  eq('25 hours old is fine', await SystemAlert.countDocuments(), 0);
  await report(backup({ lastGoodAt: iso(now - 27 * HOUR) }));
  eq('27 hours: high', [(await of('backup.overdue')).severity, (await of('backup.overdue')).what], ['high', 'The newest complete backup is 27 hours old.']);
  await report(backup({ lastGoodAt: iso(now - 53 * HOUR) }));
  eq('53 hours: critical', (await of('backup.overdue')).severity, 'critical');
  await report({ backup: null });
  eq('not readable: unknown, stays open', (await of('backup.overdue')).status, 'open');
  await report(backup({}));
  eq('a new backup closes it', (await of('backup.overdue')).status, 'auto_resolved');
  await reset(); await report(backup({ lastGoodAt: null }));
  eq('no backup at all: critical', [(await of('backup.overdue')).severity, (await of('backup.overdue')).what], ['critical', 'There is no complete backup on the server.']);
  for (const [state, re] of [['incomplete', /stopped before it was complete/], ['files_missing', /missing or empty/], ['checksum_failed', /does not match its own checksums/], ['not_copied', /not copied to Azure/]]) {
    await reset(); await report(backup({ newest: state }));
    a = await of('backup.failed');
    check(`newest backup: ${state}`, a?.severity === 'high' && re.test(a.what) && !(await of('backup.overdue')), a?.what);
  }
  await reset(); await report(backup({ restoreTestedAt: null }));
  eq('a backup is not a restore test: low, dashboard only', [(await of('backup.restore_test')).severity, (await of('backup.restore_test')).what, brevo.mails.length], ['low', 'No successful restore test has been recorded.', 0]);
  await report(backup({ restoreTestedAt: iso(now - 31 * DAY) }));
  check('… or an old one', /31 days ago/.test((await of('backup.restore_test')).what));
  await report(backup({}));
  eq('… closed by a new test', (await of('backup.restore_test')).status, 'auto_resolved');

  // ============================================================ 7. server
  console.log('\n--- 7. Server and services');
  await reset();
  const problem = (code, subject) => ({ problems: [{ code, ...(subject ? { subject } : {}) }] });
  await report(problem('api_public_down'));
  eq('seen once: not shown, no e-mail', [(await of('infra.api_public_down')).status, brevo.mails.length], ['watching', 0]);
  await report();
  eq('gone at the next check: forgotten', await SystemAlert.countDocuments(), 0);
  await report(problem('api_public_down')); await report(problem('api_public_down'));
  eq('seen twice: critical', [(await of('infra.api_public_down')).status, (await of('infra.api_public_down')).severity], ['open', 'critical']);
  for (const [subject, severity] of [['mongo', 'critical'], ['waha', 'high'], ['n8n', 'high']]) { await report(problem('container_down', subject)); await report(problem('container_down', subject)); eq(`container ${subject} down`, (await of('infra.container_down', subject)).severity, severity); }
  for (const code of Object.keys(PROBLEM_CODES)) { const f = finding(`infra.${code}`, { subject: PROBLEM_CODES[code][0] }); check(`${code} has complete texts`, f.title && f.what && f.why && f.action && !/undefined|null|NaN/.test(JSON.stringify(f)), JSON.stringify(f)); }
  await reset(); await report({ disk: 84 });
  eq('disk 84 %: fine', await SystemAlert.countDocuments(), 0);
  await report({ disk: 85 }); eq('85 %: medium', (await of('infra.disk')).severity, 'medium');
  await report({ disk: 96 }); eq('96 %: critical', [(await of('infra.disk')).severity, (await of('infra.disk')).title], ['critical', "The server's disk is 96 % full"]);
  await report({ disk: null }); eq('unknown: stays open', (await of('infra.disk')).status, 'open');
  await report({ disk: 50 }); eq('50 %: closed', (await of('infra.disk')).status, 'auto_resolved');
  await reset(); await report({ certDays: 13 }); eq('certificate: medium', (await of('infra.certificate')).severity, 'medium');
  await report({ certDays: 2 }); eq('… critical in the last days', (await of('infra.certificate')).severity, 'critical');
  await reset(); await report(problem('container_restarted', 'api')); later(5 * MIN); await poll(); await report();
  eq('a restart stays visible for an hour', (await of('infra.container_restarted', 'api')).status, 'open');
  for (let i = 0; i < 12; i++) { later(5 * MIN); await poll(); await report(); }
  eq('… then closes', (await of('infra.container_restarted', 'api')).status, 'auto_resolved');
  await reset(); later(21 * MIN); await poll();
  eq('the health check went silent', [(await of('host.silent')).severity, (await of('host.silent')).what], ['high', 'It normally reports every 5 minutes. The last report was 21 minutes ago.']);
  await report(); later(4 * MIN); await poll();
  eq('… and reports again', (await of('host.silent')).status, 'auto_resolved');
  await reset();
  await report({ outageSince: iso(now - 5 * MIN) });
  eq('an outage of 5 minutes (a deployment) is not recorded', await SystemAlert.countDocuments(), 0);
  const since = iso(now - 25 * MIN);
  await report({ outageSince: since }); await report({ outageSince: since });
  const outage = await alerts();
  eq('a longer one is added to the history once, already closed', outage.map((y) => [y.signal, y.status, y.severity, y.mail.status]), [['api.outage', 'auto_resolved', 'critical', 'host']]);
  check('… without a second e-mail', brevo.mails.length === 0 && /about 25 minutes/.test(outage[0].what));

  // ============================================================ 8. one incident, one alert
  console.log('\n--- 8. Duplicates, recurrence and the admin\'s decision');
  await reset();
  const first = now;
  for (let i = 0; i < 10; i++) { await report({ disk: 88 }); later(5 * MIN); await State.updateOne({ _id: 'main' }, { $set: { lastPollAt: new Date(now) } }); }
  let list = await alerts();
  eq('ten checks: one alert, counted', [list.length, list[0].occurrences, list[0].firstDetectedAt.getTime() === first, list[0].lastDetectedAt.getTime() === now - 5 * MIN], [1, 10, true, true]);
  await report(); await report({ disk: 88 });
  list = await alerts();
  eq('back within an hour: the same incident', [list.length, list[0].status, list[0].firstDetectedAt.getTime() === first], [1, 'open', true]);
  await report(); later(2 * HOUR); await State.updateOne({ _id: 'main' }, { $set: { lastPollAt: new Date(now) } }); await report({ disk: 88 });
  list = await alerts();
  eq('back after two hours: a new incident, the old one kept', list.map((y) => [y.status, y.recurrence]), [['auto_resolved', 0], ['open', 1]]);

  await reset();
  const f = finding('infra.disk', { percent: 90 });
  await Promise.all(Array.from({ length: 12 }, () => applyFindings({ findings: [f], covers: () => false }, now)));
  eq('twelve checks at the same moment: one alert', [(await alerts()).length, (await alerts())[0].occurrences], [1, 12]);
  await reset();
  await event('failed', HOUR, { attempts: 10 });
  const ran = await Promise.all(Array.from({ length: 10 }, () => poll()));
  eq('ten polls at once: one check, one e-mail', [ran.filter((r) => r.ran).length, (await alerts()).length, brevo.mails.length], [1, 1, 1]);
  later(MIN); eq('a poll soon after does not check again', (await poll()).ran, false);
  await reset();
  await Promise.all(Array.from({ length: 6 }, () => report({ disk: 96 })));
  eq('six reports at once: one alert, one e-mail', [(await alerts()).length, brevo.mails.length], [1, 1]);

  const { updateSystemAlert } = await load('services/monitoring/alertStore');
  const act = async (signal, subject, action, note) => updateSystemAlert(String((await of(signal, subject))._id), admin, { action, note });
  const tick = async (ms, changes) => { later(ms); await State.updateOne({ _id: 'main' }, { $set: { lastPollAt: new Date(now) } }); await report(changes); };
  // (closing uses the real clock, so the simulated clock starts there)
  now = Date.now(); await reset(); await report({ disk: 88 });
  await act('infra.disk', '', 'dismiss', 'known');
  await tick(5 * MIN, { disk: 88 }); await tick(2 * DAY, { disk: 97 });
  eq('dismissed: stays closed while the problem lasts', (await alerts()).map((y) => [y.status, y.ongoing, y.closingNote]), [['dismissed', true, 'known']]);
  await tick(5 * MIN, { disk: 50 }); await tick(5 * MIN, { disk: 88 });
  eq('… the next time it is a new incident', (await alerts()).map((y) => y.status), ['dismissed', 'open']);
  now = Date.now(); await reset(); await report({ disk: 88 });
  await act('infra.disk', '', 'resolve');
  await tick(HOUR, { disk: 88 });
  eq('resolved but still there after an hour: quiet', (await of('infra.disk')).status, 'resolved');
  await tick(24 * HOUR, { disk: 88 });
  eq('… opened again after a day', [(await of('infra.disk')).status, (await of('infra.disk')).closedAt], ['open', undefined]);
  now = Date.now(); await reset(); await event('pending', 40 * MIN); await poll();
  await act('notifications.stuck', '', 'resolve'); await event('pending', 40 * MIN);
  for (let i = 0; i < 25 * 12; i++) { later(5 * MIN); await poll(); }
  eq('… also when more records are affected by now', [(await of('notifications.stuck')).status, (await of('notifications.stuck')).size], ['open', 2]);
  now = Date.now(); await reset(); await report({ disk: 88 });
  await act('infra.disk', '', 'resolve'); await SystemAlert.updateOne({ signal: 'infra.disk' }, { $set: { closedAt: new Date(now) } });
  await tick(5 * MIN, { disk: 97 });
  eq('… at once when it gets worse', (await of('infra.disk')).status, 'open');
  now = Date.now(); await reset();
  const when = now - HOUR;
  await event('failed', HOUR, { attempts: 10, lastAttemptAt: new Date(when) }); await poll();
  const fday = iso(when).slice(0, 10);
  await act('notifications.failed', `order.created:${fday}`, 'resolve');
  later(3 * DAY); await State.updateOne({ _id: 'main' }, { $set: { lastReportAt: new Date(now) } }); await poll();
  eq('finished records an admin has handled stay closed', (await of('notifications.failed', `order.created:${fday}`)).status, 'resolved');
  await event('failed', HOUR, { attempts: 10, lastAttemptAt: new Date(when) }); later(4 * MIN); await poll();
  eq('… until there are more of them', [(await of('notifications.failed', `order.created:${fday}`)).status, (await of('notifications.failed', `order.created:${fday}`)).size], ['open', 2]);

  // ============================================================ 9. e-mails to the admin
  console.log('\n--- 9. E-mails to the admin');
  now = Date.now(); await reset();
  await report({ disk: 88 });
  let mails = takeMails();
  eq('the first detection sends one', [mails.length, mails[0].to, mails[0].sender, mails[0].subject], [1, [{ email: 'alerts@pz.test' }], { name: 'Stitchly monitor', email: 'sender@pz.test' }, "[Stitchly] Medium: The server's disk is 88 % full"]);
  check('… with what, why, what to do, when, and the link', ['88 % of the disk is used', 'stop working', 'What to do:', 'First seen:', 'https://shop.example/admin/automation?tab=attention&source=system'].every((t) => mails[0].textContent.includes(t)), mails[0].textContent);
  a = await of('infra.disk');
  eq('… and is recorded', [a.mail.status, a.mail.sent, a.mail.sentAt?.getTime() === now], ['sent', 1, true]);
  for (let i = 0; i < 30; i++) await tick(5 * MIN, { disk: 88 });
  eq('thirty more checks: no other e-mail', takeMails().length, 0);
  await tick(5 * MIN, { disk: 96 });
  mails = takeMails();
  check('more serious: one more', mails.length === 1 && /more serious now/.test(mails[0].textContent) && /Critical/.test(mails[0].subject), JSON.stringify(mails));
  await tick(5 * MIN, { disk: 88 }); await tick(5 * MIN, { disk: 96 });
  eq('up and down again: none', takeMails().length, 0);
  await tick(23 * HOUR, { disk: 96 }); eq('after 23 hours: none', takeMails().length, 0);
  await tick(HOUR, { disk: 96 }); eq('after 24 hours: one reminder', takeMails().map((m) => /still there/.test(m.textContent)), [true]);
  await act('infra.disk', '', 'acknowledge');
  await tick(3 * DAY, { disk: 96 }); eq('acknowledged: no reminder', takeMails().length, 0);
  await tick(5 * MIN, {}); await tick(10 * MIN, { disk: 88 });
  mails = takeMails();
  check('it came back: told again', mails.length === 1 && /is back/.test(mails[0].textContent), JSON.stringify(mails.map((m) => m.textContent)));
  await reset(); await report({ disk: 88 }); takeMails(); await tick(5 * DAY, { disk: 88 });
  eq('a medium alert has no reminders', takeMails().length, 0);
  await reset();
  for (let i = 0; i < 12; i++) { await tick(5 * MIN, { disk: 88 }); await tick(5 * MIN, { disk: 50 }); }
  check('a problem that comes and goes for two hours: at most three e-mails', takeMails().length <= 3);
  await reset();
  await report({ disk: 96, ...backup({ newest: 'incomplete' }), certDays: 5, ...wf('welcome', { active: true, failures: 5 }) });
  mails = takeMails();
  check('several problems at once: one e-mail, the worst first', mails.length === 1 && /^\[Stitchly\] 4 alerts, most serious: The server's disk/.test(mails[0].subject), mails.map((m) => m.subject).join());

  console.log('\n    (limits and failures)');
  await reset(); brevo.credits = 100; await report({ disk: 88 });
  a = await of('infra.disk');
  eq('few e-mails left today: kept for customers', [brevo.mails.length, a.status, a.mail.status, a.mail.error], [0, 'open', 'skipped', "Today's remaining e-mails are kept for customers"]);
  const asked = brevo.accountCalls;
  for (let i = 0; i < 20; i++) await tick(5 * MIN, { disk: 88 });
  eq('… no tight retry', [brevo.mails.length, brevo.accountCalls - asked], [0, 0]);
  await tick(5 * MIN, { disk: 96 }); later(6 * HOUR); await tick(0, { disk: 96 });
  eq('a critical alert may still be sent', [takeMails().length, (await of('infra.disk')).mail.status], [1, 'sent']);
  await reset(); brevo.credits = 20; await report({ disk: 96 });
  eq('… but never the last twenty', brevo.mails.length, 0);
  await reset(); brevo.answer = { status: 402, body: { code: 'not_enough_credits' } }; await report({ disk: 96 });
  eq('Brevo says the limit is reached', [(await of('infra.disk')).mail.status, (await of('infra.disk')).mail.failures], ['skipped', 0]);
  await reset(); brevo.answer = { status: 500, body: { message: 'secret internal text' } };
  for (let i = 0; i < 12 * 24 * 8; i += 6) await tick(30 * MIN, { disk: 96 });
  a = await of('infra.disk');
  eq('Brevo fails for eight days: five attempts, then no more; the alert stays', [takeMails().length, a.mail.status, a.mail.failures, a.mail.error, a.status], [5, 'failed', 5, 'Brevo answered 500', 'open']);
  await reset(); brevo.answer = 'hang up'; await report({ disk: 96 });
  eq('Brevo not reachable', [(await of('infra.disk')).mail.status, (await of('infra.disk')).mail.error], ['failed', 'Brevo could not be reached']);
  brevo.answer = { status: 201, body: {} }; await tick(5 * MIN, { disk: 96 }); eq('… not at the next check', takeMails().length, 0);
  await tick(30 * MIN, { disk: 96 }); eq('… but after 30 minutes', [takeMails().length, (await of('infra.disk')).mail.status], [1, 'sent']);
  await reset(); brevo.credits = null; await report({ disk: 96 }); eq('the credit cannot be read: still sent', takeMails().length, 1);
  await reset(); delete process.env.ALERT_EMAIL; await report({ disk: 96 });
  eq('no address configured: recorded', [brevo.mails.length, (await of('infra.disk')).mail.error], [0, 'No alert address is configured']);
  process.env.ALERT_EMAIL = 'alerts@pz.test';
  await reset(); await State.updateOne({ _id: 'main' }, { $set: { mailDay: iso(now).slice(0, 10), mailCount: 10 } }); await report({ disk: 88 });
  eq('ten alert e-mails today: no eleventh', [brevo.mails.length, (await of('infra.disk')).mail.error], [0, 'Daily limit of alert e-mails reached']);
  await reset();
  const mine = await event('pending', 40 * MIN); await event('failed', HOUR, { attempts: 10 });
  const before = JSON.stringify(await AutomationEvent.find().sort({ _id: 1 }).lean());
  await poll();
  eq('customer events are only read', JSON.stringify(await AutomationEvent.find().sort({ _id: 1 }).lean()) === before && Boolean(mine), true);
  mails = takeMails();
  eq('only the alert address is written to', [...new Set(mails.flatMap((m) => m.to.map((t) => t.email)))], ['alerts@pz.test']);
  check('no customer name or address in an e-mail', !/ayesha/i.test(JSON.stringify(mails)));
  check('texts are escaped', !/<script/.test((await load('services/monitoring/notifier')).buildMail([{ reason: 'new', alert: { ...a, title: '<script>x</script>' } }], { to: 'a', from: 'b' }).htmlContent));
  eq('only the configured key is used', [...brevo.keys], ['test-key-not-real']);

  // ============================================================ 10. what the checks cost
  console.log('\n--- 10. Reads and writes of a check');
  await reset();
  const seen = { writes: new Set(), count: 0 };
  const on = (e) => { if (['find', 'aggregate', 'insert', 'update', 'delete', 'findAndModify', 'count'].includes(e.commandName)) { seen.count += 1; if (['insert', 'update', 'delete', 'findAndModify'].includes(e.commandName)) seen.writes.add(e.command[e.commandName]); } };
  const client = mongoose.connection.getClient(); client.on('commandStarted', on);
  await poll(); const pollCost = seen.count; await report(); client.off('commandStarted', on);
  check(`a healthy check needs few queries (poll ${pollCost}, report ${seen.count - pollCost})`, pollCost <= 10 && seen.count - pollCost <= 8);
  eq('and writes only its own state', [...seen.writes], ['monitoringstates']);
  for (let i = 0; i < 300; i++) await event('pending', 2 * HOUR);
  later(4 * MIN); await poll();
  eq('300 stuck events: one alert, a limited read', [(await alerts()).filter((y) => y.signal === 'notifications.stuck').length, (await of('notifications.stuck')).size], [1, 200]);
  const { afterPoll: broken2 } = await load('services/monitoring/monitor');
  const find = AutomationEvent.find; AutomationEvent.find = () => { throw new Error('mongodb://user:pw@host'); };
  let printed = ''; const err0 = console.error; console.error = (m) => { printed += m; };
  later(4 * MIN); const failedRun = await broken2(now, LONG_AGO); AutomationEvent.find = find; console.error = err0;
  check('a failing check never reaches n8n and prints no details', failedRun.failed === true && !/mongodb:/.test(printed), printed);

  // ============================================================ 11. the report
  console.log('\n--- 11. Invalid reports are refused');
  const refused = (name, body) => { let e = null; try { parseReport(body, now); } catch (err) { e = err; } check(name, e?.statusCode === 400 && !/mongodb|hunter2/.test(e.message), e?.message || 'accepted'); };
  refused('not an object', null); refused('a list', []); refused('empty', {}); refused('unknown field', { ...healthy(), note: 'hunter2' });
  refused('unknown code', healthy(problem('rm_rf'))); refused('a name from the prototype', healthy(problem('constructor'))); refused('unknown container', healthy(problem('container_down', 'evil<script>')));
  refused('free text in a problem', healthy({ problems: [{ code: 'redis_down', text: 'hunter2' }] })); refused('too many problems', healthy({ problems: Array(61).fill({ code: 'redis_down' }) }));
  refused('disk as text', healthy({ disk: '44' })); refused('disk 101', healthy({ disk: 101 })); refused('unknown workflow', healthy({ workflows: { evil: { active: true, failures: 0 } } })); refused('workflow state as text', healthy(wf('router', { active: 'yes', failures: 0 })));
  refused('negative failures', healthy(wf('router', { active: true, failures: -1 }))); refused('unknown backup state', healthy(backup({ newest: 'great' }))); refused('a date in the future', healthy(backup({ lastGoodAt: iso(now + DAY) }))); refused('not a date', healthy({ outageSince: 'yesterday' }));
  const { database, ...noDb } = { database: 1, ...healthy() }; void database;
  eq('a correct one is accepted', parseReport({ ...noDb, problems: [{ code: 'container_down', subject: 'api' }] }, now).problems, [{ code: 'container_down', subject: 'api' }]);
  const script = readFileSync(new URL('../../../deploy/azure/scripts/health.sh', import.meta.url), 'utf8');
  const used = [...new Set([...script.matchAll(/(?:^|[\s;|&)])p ([a-z_]+) /gm)].map((m) => m[1]))].sort();
  eq('health.sh uses exactly the known codes', used, Object.keys(PROBLEM_CODES).sort());
  eq('… the known containers', script.match(/^SERVICES="([^"]+)"/m)[1].split(' ').sort(), Object.keys(CONTAINERS).sort());
  eq('… and the known workflows', [...script.matchAll(/\('([a-z_]+)','[A-Za-z0-9]{16}'\)/g)].map((m) => m[1]).sort(), Object.keys(WORKFLOWS).sort());
  check('… and reports only while the switch is on', /if \[ "\$\{MONITORING_ENABLED:-\}" = true \]/.test(script));
  const doc = readFileSync(`${SERVER}docs/MONITORING.md`, 'utf8');
  eq('every signal is documented', Object.keys(SIGNALS).filter((s) => !s.startsWith('infra.') && !doc.includes(`\`${s}\``)), []);
  check('every setting is documented', [...readFileSync(`${SERVER}config/monitoring.js`, 'utf8').matchAll(/env\.(MONITORING_[A-Z_]+)/g)].every(([, name]) => doc.includes(name) || name === 'MONITORING_DISK_CRITICAL_PERCENT'));
  check('Caddy keeps the endpoint private', /handle \/api\/automation\/\* \{\s*respond 404/.test(readFileSync(new URL('../../../deploy/azure/Caddyfile', import.meta.url), 'utf8')));

  // ============================================================ 12. over HTTP
  console.log('\n--- 12. The API: signed reports and the admin page');
  now = Date.now(); await reset(); await event('failed', HOUR, { attempts: 10 });
  const shopper = await User.create({ name: 'PZ Shopper', email: 'shopper@pz.test', password: 'Tst-' + crypto.randomBytes(6).toString('hex') });
  const sign = (u) => jwt.sign({ id: String(u._id), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const [A, C] = [sign(admin), sign(shopper)];
  const REPORT = '/automation/monitoring/report', LIST = '/admin/automation/system-alerts';
  await startApi({ MONITORING_ENABLED: 'false' });
  const ok = () => healthy({ disk: 96 });
  for (let i = 0; i < 40 && (await signed('GET', '/automation/events/pending')).status === 503; i++) await sleep(250);
  eq('switched off: accepted, not used', (await signed('POST', REPORT, ok())).data, { success: true, enabled: false, handled: false });
  await SystemAlert.deleteMany({});
  await applyFindings({ findings: [finding('infra.disk', { percent: 88 })], covers: () => false }, now);
  let r = await call('GET', LIST, { token: A });
  eq('switched off: existing alerts can be read', [r.status, r.data.alerts.length, r.data.monitoring.enabled], [200, 1, false]);
  r = await call('PATCH', `${LIST}/${r.data.alerts[0].id}`, { token: A, json: { action: 'resolve', note: 'done' } });
  eq('… and closed', [r.status, r.data.alert.status, r.data.alert.closedByName, r.data.alert.closingNote], [200, 'resolved', 'PZ Admin', 'done']);
  await stopApi();

  await reset(); await event('failed', HOUR, { attempts: 10 });
  await startApi({ MONITORING_ENABLED: 'true' });
  for (let i = 0; i < 40 && (await signed('POST', '/automation/nothing', {})).status === 503; i++) await sleep(250);
  eq('a report without a signature', (await call('POST', REPORT, { json: ok() })).status, 401);
  eq("with an admin's login", (await call('POST', REPORT, { token: A, json: ok() })).status, 401);
  eq('with a wrong secret', (await signed('POST', REPORT, ok(), { secret: 'wrong' })).status, 401);
  eq('changed after signing', (await signed('POST', REPORT, ok(), { sent: JSON.stringify(healthy()) })).status, 401);
  eq('an old one', (await signed('POST', REPORT, ok(), { timestamp: String(Math.floor(Date.now() / 1000) - 900) })).status, 401);
  eq('nothing was stored by any of them', await SystemAlert.countDocuments(), 0);
  const nonce = crypto.randomBytes(16).toString('hex');
  eq('a correct one', (await signed('POST', REPORT, ok(), { nonce })).data, { success: true, enabled: true, handled: true });
  eq('the same one again', (await signed('POST', REPORT, ok(), { nonce })).status, 401);
  r = await signed('POST', REPORT, { ...ok(), password: 'hunter2' });
  check('an invalid one, without repeating it', r.status === 400 && !/hunter2|stack|at /.test(r.text.replace(/"at/g, '')), r.text);
  eq('n8n polls and gets its usual answer', [(await signed('GET', '/automation/events/pending')).data.success], [true]);
  for (let i = 0; i < 40 && (await SystemAlert.countDocuments({ signal: 'notifications.failed' })) === 0; i++) await sleep(100);
  eq('the poll started the check of the notifications', await SystemAlert.countDocuments({ signal: 'notifications.failed' }), 1);

  const sent = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/sendHostReport.js'], { cwd: SERVER, env: { ...process.env, PORT: String(PORT) }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); child.on('exit', () => resolve(out.trim())); child.stdin.end(JSON.stringify(ok(), null, 2));
  });
  eq('the script of the server delivers a report', sent, 'handled');

  for (const [name, token, status] of [['nobody', undefined, 401], ['a customer', C, 403]]) {
    eq(`${name} cannot list, open or change alerts`, [(await call('GET', LIST, { token })).status, (await call('GET', `${LIST}/${admin._id}`, { token })).status, (await call('PATCH', `${LIST}/${admin._id}`, { token, json: { action: 'resolve' } })).status], [status, status, status]);
  }
  await reset();
  await applyFindings({ findings: [finding('infra.disk', { percent: 88 }), finding('backup.failed', { state: 'incomplete' }), finding('n8n.workflow_failing', { subject: 'router', size: 3, severity: 'critical' }), finding('backup.restore_test', {}), finding('infra.redis_down', {})], covers: () => false }, now);
  r = await call('GET', LIST, { token: A });
  eq('open alerts, worst first; one seen only once is not listed', r.data.alerts.map((y) => y.severity), ['critical', 'high', 'medium', 'low']);
  eq('a full alert', Object.keys(r.data.alerts[0]), ['id', 'signal', 'category', 'severity', 'title', 'what', 'why', 'recommendedAction', 'reference', 'status', 'stillDetected', 'occurrences', 'recurrence', 'affected', 'firstDetectedAt', 'lastDetectedAt', 'acknowledgedAt', 'acknowledgedByName', 'closedAt', 'closedByName', 'closingNote', 'mail']);
  eq('filter by severity', (await call('GET', `${LIST}?severity=high`, { token: A })).data.alerts.map((y) => y.signal), ['backup.failed']);
  eq('filter by category', (await call('GET', `${LIST}?category=backup`, { token: A })).data.alerts.map((y) => y.signal), ['backup.failed', 'backup.restore_test']);
  eq('pages', [(await call('GET', `${LIST}?limit=3&page=2`, { token: A })).data.alerts.length, (await call('GET', `${LIST}?limit=3`, { token: A })).data.pagination], [1, { page: 1, limit: 3, total: 4, pages: 2 }]);
  eq('unknown filters', await Promise.all(['severity=x', 'category=x', 'status=watching', 'limit=999', 'page=0'].map(async (q) => (await call('GET', `${LIST}?${q}`, { token: A })).status)), [400, 400, 400, 400, 400]);
  const id = r.data.alerts[1].id;
  eq('one alert', (await call('GET', `${LIST}/${id}`, { token: A })).data.alert.title, 'The newest backup is not usable');
  eq('an unknown one, and a wrong id', [(await call('GET', `${LIST}/${admin._id}`, { token: A })).status, (await call('GET', `${LIST}/abc`, { token: A })).status], [404, 400]);
  eq('a hidden one', (await call('GET', `${LIST}/${(await of('infra.redis_down'))._id}`, { token: A })).status, 404);
  const patch = (body) => call('PATCH', `${LIST}/${id}`, { token: A, json: body });
  eq('wrong actions', [(await patch({ action: 'delete' })).status, (await patch({ action: 'constructor' })).status, (await patch({ action: { $ne: 1 } })).status, (await patch({})).status, (await patch({ action: 'resolve', note: 'x'.repeat(301) })).status], [400, 400, 400, 400, 400]);
  r = await patch({ action: 'acknowledge' });
  eq('acknowledge: stays open', [r.status, r.data.alert.status, r.data.alert.acknowledgedByName], [200, 'open', 'PZ Admin']);
  eq('… once', (await patch({ action: 'acknowledge' })).status, 409);
  const both = await Promise.all([patch({ action: 'resolve' }), patch({ action: 'dismiss' })]);
  eq('two clicks at once: one counts', both.map((y) => y.status).sort(), [200, 409]);
  eq('both lists are right', [(await call('GET', LIST, { token: A })).data.pagination.total, (await call('GET', `${LIST}?status=closed`, { token: A })).data.alerts.map((y) => y.id)], [3, [id]]);
  eq('the activity log has both steps', (await AuditLog.find({ targetType: 'system_alert', targetId: id }).sort({ createdAt: 1 }).lean()).map((y) => y.action.replace(/resolved|dismissed/, 'closed')), ['system_alert.acknowledged', 'system_alert.closed']);
  eq('the overview counts them', (await call('GET', '/admin/automation/overview', { token: A })).data.systemAlerts, { low: 1, medium: 1, high: 0, critical: 1, total: 3 });
  eq('order alerts are separate and unchanged', (await call('GET', '/admin/automation/exceptions', { token: A })).data.pagination.total, 0);
  let limited = 0;
  for (let i = 0; i < 40; i++) if ((await signed('POST', REPORT, healthy())).status === 429) limited += 1;
  check('too many reports are refused', limited >= 8 && limited <= 16, limited);
  const all = JSON.stringify([await alerts(), (await call('GET', `${LIST}?status=all`, { token: A })).data, apiLog]);
  check('no secret, customer or stack trace in alerts, answers or the server log', ![SECRET, 'test-key-not-real', 'ayesha', 'mongodb://', process.env.JWT_SECRET].some((s) => all.includes(s)) && !/\bat .+:\d+:\d+/.test(all));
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
