// Phase K (Milestone 5 follow-up) — ONE e-mail for an automatically confirmed order.
//
// Isolation: this file never touches the real database. Everything runs on a SEPARATE test database on the same
// MongoDB server ("<your db>_email_routing_test"), which is dropped at the end; the real database is fingerprinted
// before and after. A copy of the API (:5076) runs against the test database with the signed n8n API enabled
// (random secret, no push URL) and AUTOMATION_PUSH_GRACE_SECONDS=0, so a freshly stored event is offered at once —
// the worst case for the "order.created is collected before the verification has finished" race.
//
// "n8n" here is a stand-in in this file that behaves like the production workflows: it polls the SIGNED pending
// endpoint, de-duplicates by event id in its own log (like stitchly_event_log), decides the customer e-mail the
// way the router + message workflows do, renders the order-status e-mail with the REAL n8n code
// (deploy/azure/n8n/order-status-email.code.js), puts it in a mailbox and then acknowledges the event.
// Nothing is ever sent: no n8n, Brevo or WAHA is contacted.
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
process.env.NODE_ENV = 'test';
// same automation settings as the API copy below (in-process events are offered at once, never pushed)
Object.assign(process.env, { AUTOMATION_PUSH_GRACE_SECONDS: '0', AUTOMATION_CATCHUP_INTERVAL_SECONDS: '0', AUTOMATION_CLAIM_SECONDS: '30', N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_URL: '', N8N_WEBHOOK_SECRET: '', GEMINI_API_KEY: '' });

const mainUri = process.env.MONGO_URI;
const u = new URL(mainUri);
const mainDb = u.pathname.replace(/^\//, '') || 'test';
const TEST_DB = `${mainDb}_email_routing_test`;
u.pathname = `/${TEST_DB}`;
const TEST_URI = u.toString();
if (!TEST_DB.endsWith('_email_routing_test') || TEST_DB === mainDb) throw new Error('refusing to run: test database is not isolated');

const PORT = 5076;
const B = `http://127.0.0.1:${PORT}/api`;
const IN_SECRET = crypto.randomBytes(32).toString('hex');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 500) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- real database fingerprint (read only)
const realConn = await mongoose.createConnection(mainUri).asPromise();
const realFp = async () => crypto.createHash('sha256').update(JSON.stringify(await Promise.all(
  ['orders', 'automationevents', 'users', 'products', 'adminsettings', 'carts'].map((c) => realConn.db.collection(c).find({}).sort({ _id: 1 }).toArray())
))).digest('hex');
const realBefore = await realFp();

// ---------------------------------------------------------------- test database + in-process services
process.env.MONGO_URI = TEST_URI;
await mongoose.connect(TEST_URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const { default: Category } = await import(new URL('../../models/Category.js', import.meta.url));
const { default: Product } = await import(new URL('../../models/Product.js', import.meta.url));
const { default: Order } = await import(new URL('../../models/Order.js', import.meta.url));
const { default: AutomationEvent } = await import(new URL('../../models/AutomationEvent.js', import.meta.url));
const ev = await import(new URL('../../services/automationEvents.js', import.meta.url));
const store = await import(new URL('../../services/automationEventStore.js', import.meta.url));
const catchUp = await import(new URL('../../services/automationCatchUp.js', import.meta.url));
const notif = await import(new URL('../../services/orderNotificationService.js', import.meta.url));
const ver = await import(new URL('../../services/orderVerificationService.js', import.meta.url));
const settingsSvc = await import(new URL('../../services/automationSettingsService.js', import.meta.url));
await AutomationEvent.init();
await Order.init();

// ---------------------------------------------------------------- API copy on the test database
const api = spawn(process.execPath, ['server.js'], {
  cwd: SERVER,
  env: {
    ...process.env, NODE_ENV: 'test', PORT: String(PORT), MONGO_URI: TEST_URI, N8N_INBOUND_SECRET: IN_SECRET,
    N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_URL: '', GEMINI_API_KEY: '', CHATWOOT_BASE_URL: '',
    AUTOMATION_PUSH_GRACE_SECONDS: '0', AUTOMATION_CATCHUP_INTERVAL_SECONDS: '0', AUTOMATION_CLAIM_SECONDS: '30',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (d) => { apiLog += d; });
api.stderr.on('data', (d) => { apiLog += d; });
let up = false;
for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(`${B}/health`)).ok; } catch { /* starting */ } if (!up) await sleep(250); }
check('API copy on the isolated test database started', up, apiLog.slice(-500));

const call = async (method, url, { token, json } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(B + url, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { /* */ }
  return { status: r.status, data, text };
};
const signed = async (method, url, body) => {
  const path = `/api${url}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = `sha256=${ev.signRequest(IN_SECRET, { timestamp, nonce, method, path, rawBody: raw })}`;
  const headers = { 'X-Stitchly-Timestamp': timestamp, 'X-Stitchly-Nonce': nonce, 'X-Stitchly-Signature': signature };
  if (raw) headers['Content-Type'] = 'application/json';
  const r = await fetch(B + url, { method, headers, body: raw || undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};

// ---------------------------------------------------------------- stand-in n8n (router + message workflows)
const statusEmailCode = readFileSync(new URL('../../../deploy/azure/n8n/order-status-email.code.js', import.meta.url), 'utf8');
const renderStatusEmail = (event) => new Function('$input', statusEmailCode)({ first: () => ({ json: { event } }) })[0].json;
const NOTIFY = ['Confirmed', 'Shipped', 'Delivered'];
const n8nLog = new Map(); // eventId -> 'sent' | 'no_message' (like stitchly_event_log)
const mailbox = []; // { orderNumber, kind, subject, eventId }
const n8n = {
  down: false,
  async poll({ ack = true } = {}) {
    if (this.down) return { offered: [] };
    const r = await signed('GET', '/automation/events/pending?limit=100');
    const offered = r.data?.events || [];
    for (const item of offered) {
      const e = item.event;
      if (!n8nLog.has(e.id)) {
        const d = e.data || {};
        let mail = null;
        if (e.type === 'order.created') mail = { kind: 'received', subject: `Order ${d.order.orderNumber} received - thank you!` };
        else if (e.type === 'order.status_changed' && NOTIFY.includes(d.change?.to)) {
          const m = renderStatusEmail(e);
          mail = { kind: d.notification?.template === 'order_received_and_confirmed' ? 'combined' : `status:${d.change.to}`, subject: m.subject, html: m.html };
        } else if (e.type === 'order.cancelled') mail = { kind: 'cancelled', subject: `Order ${d.order.orderNumber} cancelled` };
        else if (e.type === 'order.shipping_updated') mail = { kind: 'shipping', subject: 'shipping' };
        if (mail) mailbox.push({ ...mail, orderNumber: d.order?.orderNumber, eventId: e.id });
        n8nLog.set(e.id, mail ? 'sent' : 'no_message');
      }
      if (ack) await signed('POST', `/automation/events/${e.id}/ack`, { status: 'completed' });
    }
    return { offered, status: r.status };
  },
};
const mailsFor = (orderNumber) => mailbox.filter((m) => m.orderNumber === orderNumber);
const kinds = (orderNumber) => mailsFor(orderNumber).map((m) => m.kind).join(',');

// ---------------------------------------------------------------- fixtures (test database only)
const admin = await User.create({ name: 'RK Admin', email: 'admin@rk.test', password: 'Rk-' + crypto.randomBytes(9).toString('hex'), role: 'admin' });
const TA = jwt.sign({ id: String(admin._id), role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '1h' });
const cat = await Category.create({ name: 'RK Suits', isActive: true });
const P = await Product.create({ name: 'RK Lawn Suit', description: 'Test item for the e-mail routing tests.', productType: 'Clothing', category: cat._id, isActive: true, fabric: 'Lawn', sizes: ['S', 'M', 'L'], colors: ['Black', 'Ivory'], price: 4000, stock: 200, images: ['/uploads/rk.jpg'] });
let nCust = 0;
const newCustomer = async () => {
  nCust += 1;
  const c = await User.create({ name: `RK Customer ${nCust}`, email: `c${nCust}@rk.test`, password: 'Rk-' + crypto.randomBytes(9).toString('hex'), role: 'customer' });
  return { user: c, token: jwt.sign({ id: String(c._id), role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
};
const addr = (n) => ({ fullName: `RK Customer ${n}`, phone: '03001234567', email: `c${n}@rk.test`, street: 'House 7, Test Street', city: 'Lahore' });
const checkout = async (cust, { size = 'M', quantity = 1 } = {}) => {
  await call('POST', '/cart', { token: cust.token, json: { productId: String(P._id), size, color: 'Black', quantity } });
  const r = await call('POST', '/orders', { token: cust.token, json: { deliveryAddress: addr(nCust), paymentMethod: 'Cash on Delivery' } });
  if (r.status !== 201) throw new Error('checkout failed: ' + r.text);
  return r.data.order;
};
const settled = async (id, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const o = await Order.findById(id).lean();
    if (o && o.notificationPlan !== 'pending' && o.verification?.status !== 'running' && o.verification?.status) return o;
    await sleep(50);
  }
  return Order.findById(id).lean();
};
const setAuto = async (enabled) => (await call('PATCH', '/admin/automation/settings', { token: TA, json: { autoConfirm: { enabled } } })).status;
const eventsOf = (orderId) => AutomationEvent.find({ 'payload.order.id': String(orderId) }).sort({ _id: 1 }).lean();

try {
  // ============================================================ Scenario A: automatically confirmed
  console.log('\n--- Scenario A: automatic confirmation on → one combined e-mail');
  check('automatic confirmation switched on (admin API)', (await setAuto(true)) === 200);
  const a = await newCustomer();
  const oA = await checkout(a);
  // n8n polls at once — possibly while the verification is still running (grace 0)
  const early = await n8n.poll();
  check('poll right after checkout never offers the held "order received" event', !early.offered.some((x) => x.type === 'order.created' && x.event.data.order.orderNumber === oA.orderNumber));
  const sA = await settled(oA._id);
  check('order confirmed automatically, e-mail plan "combined"', sA.orderStatus === 'Confirmed' && sA.notificationPlan === 'combined' && sA.verification.autoConfirmed === true, JSON.stringify({ s: sA.orderStatus, p: sA.notificationPlan }));
  await n8n.poll();
  await n8n.poll();
  check('1. exactly ONE customer e-mail: the combined one', kinds(oA.orderNumber) === 'combined', kinds(oA.orderNumber));
  const mA = mailsFor(oA.orderNumber)[0];
  check('   subject "Your Stitchly Order is Confirmed", body: received + confirmed, number, items with size/colour/qty, total, COD, city, next steps',
    /^Your Stitchly Order is Confirmed/.test(mA?.subject) && mA.subject.includes(oA.orderNumber) && /received your order/.test(mA.html) && /confirmed/.test(mA.html) && /RK Lawn Suit/.test(mA.html) && /Size M/.test(mA.html) && /Black/.test(mA.html) && /× 1/.test(mA.html) && /PKR 4,250/.test(mA.html) && /Cash on Delivery/.test(mA.html) && /Lahore/.test(mA.html) && /What happens next/.test(mA.html), mA?.subject);
  check('   e-mail has no street, phone, internal ids or tokens', !/Test Street|03001234567|admin\/orders|Bearer|runId/.test(mA.html) && !mA.html.includes(String(a.user._id)));
  const evA = await eventsOf(oA._id);
  const createdA = evA.find((e) => e.type === 'order.created');
  check('2. its "order received" event is superseded (never offered, never sent), gate resolved', createdA?.status === 'superseded' && createdA.gate?.resolution === 'superseded' && createdA.attempts === 0 && createdA.expiresAt, JSON.stringify(createdA && { s: createdA.status, g: createdA.gate }));
  check('   one status event, sent, carrying the combined template', evA.filter((e) => e.type === 'order.status_changed').length === 1 && evA.find((e) => e.type === 'order.status_changed').status === 'sent' && evA.find((e) => e.type === 'order.status_changed').payload.notification?.template === 'order_received_and_confirmed');
  const custView = await call('GET', `/orders/${oA._id}`, { token: a.token });
  check('   customer API does not expose the e-mail plan', custView.status === 200 && !('notificationPlan' in custView.data.order));

  // ============================================================ Scenario B: needs review
  console.log('\n--- Scenario B: verification fails → received only; admin confirms later → normal confirmation');
  const oB1 = await checkout(a, { size: 'L' });
  await settled(oB1._id);
  const oB = await checkout(a, { size: 'L' }); // identical lines within the duplicate window → fails "duplicate"
  const sB = await settled(oB._id);
  check('duplicate order not confirmed, plan "separate"', sB.orderStatus === 'Pending' && sB.verification.status === 'failed' && sB.notificationPlan === 'separate', JSON.stringify({ s: sB.orderStatus, v: sB.verification?.status, p: sB.notificationPlan }));
  await n8n.poll();
  check('3. failed verification → only the "order received" e-mail', kinds(oB.orderNumber) === 'received', kinds(oB.orderNumber));
  const conf = await call('PATCH', `/admin/orders/${oB._id}/status`, { token: TA, json: { status: 'Confirmed' } });
  await n8n.poll();
  check('4. admin confirms later → the normal "order confirmed" e-mail (no combined template)', conf.status === 200 && kinds(oB.orderNumber) === 'received,status:Confirmed' && /^Order .*: Confirmed$/.test(mailsFor(oB.orderNumber)[1]?.subject), kinds(oB.orderNumber) + ' ' + conf.status);

  // ============================================================ Scenario C: automatic confirmation off
  console.log('\n--- Scenario C: automatic confirmation off → existing manual workflow');
  check('automatic confirmation switched off', (await setAuto(false)) === 200);
  const c = await newCustomer();
  const oC = await checkout(c);
  const sC = await settled(oC._id);
  const createdC = (await eventsOf(oC._id)).find((e) => e.type === 'order.created');
  check('no e-mail plan, no gate (exactly the previous behaviour)', sC.notificationPlan === undefined && createdC && createdC.gate === undefined && sC.orderStatus === 'Pending' && sC.verification.blockedBy === 'auto_confirm_disabled');
  await n8n.poll();
  check('5a. "order received" e-mail sent at once', kinds(oC.orderNumber) === 'received');
  await call('PATCH', `/admin/orders/${oC._id}/status`, { token: TA, json: { status: 'Confirmed' } });
  await n8n.poll();
  check('5b. manual confirmation → normal "order confirmed" e-mail', kinds(oC.orderNumber) === 'received,status:Confirmed', kinds(oC.orderNumber));
  // switched on AFTER checkout: an admin re-run confirms with the normal e-mail (received already went out)
  const oC2 = await checkout(c, { size: 'S' });
  await settled(oC2._id);
  await n8n.poll();
  await setAuto(true);
  const rerun = await call('POST', `/admin/automation/orders/${oC2._id}/verify`, { token: TA });
  await n8n.poll();
  check('   setting switched on later + admin re-run → normal confirmation e-mail, never a second "received"', rerun.data?.outcome === 'confirmed' && kinds(oC2.orderNumber) === 'received,status:Confirmed', kinds(oC2.orderNumber) + ' ' + rerun.text);

  // ============================================================ 6. race: poll before and after the confirmation (in-process, step by step)
  console.log('\n--- 6–10. ordering, retries, duplicates, outage, concurrency');
  const d = await newCustomer();
  const mkOrder = async (cust, extra = {}) => {
    const n = crypto.randomBytes(3).toString('hex').toUpperCase();
    return Order.create({
      orderNumber: `STL-261215-RK${n}`, customer: cust.user._id, stockReserved: true,
      items: [{ product: P._id, name: P.name, image: '', price: 4000, size: 'M', color: 'Ivory', quantity: 1, lineTotal: 4000 }],
      subtotal: 4000, deliveryCharges: 250, totalAmount: 4250, paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: 'Pending',
      deliveryAddress: { fullName: cust.user.name, phone: '03001234567', email: cust.user.email, street: 'House 7, Test Street', city: 'Lahore' },
      statusHistory: [{ from: '', to: 'Pending', changedAt: new Date(), changedByRole: 'customer', changedByName: cust.user.name }],
      ...extra,
    });
  };
  const o6 = await mkOrder(d);
  const gate6 = await notif.prepareOrderNotification(o6);
  await ev.emitEvent(() => ev.orderCreatedEvent(o6, d.user), { gate: gate6 });
  const p6a = await n8n.poll(); // BEFORE the verification has even started
  check('6a. poll before verification: the gated "received" event is not offered', gate6 && !p6a.offered.some((x) => x.event.data?.order?.orderNumber === o6.orderNumber));
  const r6 = await ver.verifyNewOrder(o6._id);
  await n8n.poll(); await n8n.poll();
  check('6b. poll after confirmation: exactly one combined e-mail, no "received"', r6.outcome === 'confirmed' && kinds(o6.orderNumber) === 'combined', kinds(o6.orderNumber) + ' ' + JSON.stringify({ o: r6.outcome, f: r6.failures, b: r6.blockedBy }));

  // 7. n8n retry: claimed, e-mail sent, crash before the ack → offered again → n8n's log stops a second e-mail
  const o7 = await mkOrder(d, { items: [{ product: P._id, name: P.name, image: '', price: 4000, size: 'S', color: 'Black', quantity: 1, lineTotal: 4000 }] });
  const g7 = await notif.prepareOrderNotification(o7);
  await ev.emitEvent(() => ev.orderCreatedEvent(o7, d.user), { gate: g7 });
  await ver.verifyNewOrder(o7._id);
  await n8n.poll({ ack: false }); // e-mail "sent", ack lost
  const st7 = (await eventsOf(o7._id)).find((e) => e.type === 'order.status_changed');
  await AutomationEvent.updateOne({ _id: st7._id }, { $set: { 'claim.expiresAt': new Date(Date.now() - 1000) } }); // claim expires
  const again7 = await n8n.poll();
  check('7. re-offered after a lost ack (same event id) → no second e-mail, now acknowledged', again7.offered.some((x) => x.eventId === st7.eventId) && kinds(o7.orderNumber) === 'combined' && (await AutomationEvent.findById(st7._id).lean()).status === 'sent', kinds(o7.orderNumber));

  // 8. duplicate deliveries / acknowledgements
  const ackTwice = await Promise.all([signed('POST', `/automation/events/${st7.eventId}/ack`, { status: 'completed' }), signed('POST', `/automation/events/${st7.eventId}/ack`, { status: 'completed' })]);
  const created7 = (await eventsOf(o7._id)).find((e) => e.type === 'order.created');
  const ackSup = await signed('POST', `/automation/events/${created7.eventId}/ack`, { status: 'completed' });
  const recvSup = await signed('POST', `/automation/events/${created7.eventId}/ack`, { status: 'received' });
  const dupStore = await ev.emitEvent(() => ev.orderCreatedEvent(o7, d.user), { gate: g7 });
  check('8. duplicate acks are idempotent; an ack for the superseded event changes nothing; re-storing it is a no-op', ackTwice.every((x) => x.status === 200) && ackSup.data?.changed === false && recvSup.data?.changed === false && (await AutomationEvent.findById(created7._id).lean()).status === 'superseded' && dupStore.status === 'duplicate', JSON.stringify([ackSup.data, recvSup.data, dupStore.status]));
  await catchUp.runCatchUp({ force: true, now: new Date(Date.now() + 5 * 60e3) });
  await n8n.poll();
  check('   catch-up afterwards rebuilds nothing and sends nothing more', kinds(o6.orderNumber) === 'combined' && kinds(o7.orderNumber) === 'combined' && (await eventsOf(o7._id)).length === 2);

  // 9. n8n outage: everything happens while n8n is down; after recovery the right single e-mail goes out
  n8n.down = true;
  const e9 = await newCustomer();
  const o9 = await checkout(e9);
  const s9 = await settled(o9._id);
  check('9a. during the outage the order is confirmed and both events stay stored', s9.orderStatus === 'Confirmed' && (await eventsOf(o9._id)).length === 2);
  n8n.down = false;
  await n8n.poll(); await n8n.poll();
  check('9b. after recovery exactly one combined e-mail (nothing lost, nothing doubled)', kinds(o9.orderNumber) === 'combined', kinds(o9.orderNumber));
  // crash between the confirmation and storing its event: catch-up rebuilds the SAME combined event
  const o9b = await mkOrder(e9, { items: [{ product: P._id, name: P.name, image: '', price: 4000, size: 'L', color: 'Ivory', quantity: 1, lineTotal: 4000 }] });
  const g9b = await notif.prepareOrderNotification(o9b);
  await ev.emitEvent(() => ev.orderCreatedEvent(o9b, e9.user), { gate: g9b });
  await ver.verifyNewOrder(o9b._id);
  await AutomationEvent.deleteOne({ type: 'order.status_changed', 'payload.order.id': String(o9b._id) }); // "lost"
  await n8n.poll();
  check('   status event lost: the "received" event is still never sent', kinds(o9b.orderNumber) === '', kinds(o9b.orderNumber));
  await catchUp.runCatchUp({ force: true, now: new Date(Date.now() + 5 * 60e3) });
  const rebuilt = (await eventsOf(o9b._id)).find((e) => e.type === 'order.status_changed');
  await AutomationEvent.updateOne({ _id: rebuilt?._id }, { $set: { origin: 'live' } }); // stand-in n8n has no catch-up policy
  await n8n.poll();
  check('   catch-up rebuilds it with the combined template → one combined e-mail', rebuilt?.origin === 'catch-up' && rebuilt.payload.notification?.template === 'order_received_and_confirmed' && kinds(o9b.orderNumber) === 'combined', kinds(o9b.orderNumber));
  // the verification crashed / never ran: the gate time passes and the normal received e-mail goes out
  const o9c = await mkOrder(e9, { items: [{ product: P._id, name: P.name, image: '', price: 4000, size: 'S', color: 'Ivory', quantity: 2, lineTotal: 8000 }], subtotal: 8000, totalAmount: 8250 });
  const g9c = await notif.prepareOrderNotification(o9c);
  await ev.emitEvent(() => ev.orderCreatedEvent(o9c, e9.user), { gate: g9c });
  await n8n.poll();
  check('   verification never finished: held while the gate time runs', kinds(o9c.orderNumber) === '');
  await AutomationEvent.updateOne({ 'gate.order': o9c._id }, { $set: { 'gate.until': new Date(Date.now() - 1000) } });
  await n8n.poll();
  const s9c = await Order.findById(o9c._id).lean();
  check('   after the gate time → plan "separate", normal "received" e-mail (never lost)', s9c.notificationPlan === 'separate' && kinds(o9c.orderNumber) === 'received', kinds(o9c.orderNumber));
  const late = await ver.verifyOrder(o9c._id, { trigger: 'admin_rerun' });
  await n8n.poll();
  check('   a late confirmation then sends the normal confirmation (not the combined one)', late.outcome === 'confirmed' && kinds(o9c.orderNumber) === 'received,status:Confirmed', kinds(o9c.orderNumber) + ' ' + JSON.stringify({ o: late.outcome, f: late.failures, b: late.blockedBy, r: late.reason }));

  // 10. concurrent confirmation attempts
  const f = await newCustomer();
  const o10 = await mkOrder(f);
  const g10 = await notif.prepareOrderNotification(o10);
  await ev.emitEvent(() => ev.orderCreatedEvent(o10, f.user), { gate: g10 });
  const runs = await Promise.all([ver.verifyNewOrder(o10._id), ver.verifyOrder(o10._id, { trigger: 'admin_rerun' }), ver.verifyOrder(o10._id, { trigger: 'admin_rerun' }), notif.resolveGatedEvents(), n8n.poll()]);
  await n8n.poll(); await n8n.poll();
  const s10 = await Order.findById(o10._id).lean();
  check('10. concurrent verifications + gate resolution → one confirmation, one e-mail', runs.slice(0, 3).filter((r) => r.outcome === 'confirmed').length === 1 && s10.statusHistory.filter((h) => h.to === 'Confirmed').length === 1 && mailsFor(o10.orderNumber).length === 1, kinds(o10.orderNumber) + ' ' + JSON.stringify(runs.slice(0, 3).map((r) => r.outcome)));
  // admin decides while the verification is still undecided → the received e-mail is released at once
  const o10b = await mkOrder(f, { items: [{ product: P._id, name: P.name, image: '', price: 4000, size: 'L', color: 'Black', quantity: 1, lineTotal: 4000 }] });
  const g10b = await notif.prepareOrderNotification(o10b);
  await ev.emitEvent(() => ev.orderCreatedEvent(o10b, f.user), { gate: g10b });
  await call('PATCH', `/admin/orders/${o10b._id}/status`, { token: TA, json: { status: 'Cancelled' } });
  await n8n.poll();
  check('    admin cancels before the verification decided → "received" + "cancelled", nothing held', kinds(o10b.orderNumber) === 'received,cancelled' && (await Order.findById(o10b._id).lean()).notificationPlan === 'separate', kinds(o10b.orderNumber));

  // ============================================================ 11. later e-mails unchanged
  console.log('\n--- 11. shipping, delivery and cancellation e-mails unchanged');
  for (const st of ['Preparing', 'Shipped', 'Delivered']) await call('PATCH', `/admin/orders/${oA._id}/status`, { token: TA, json: { status: st } });
  await n8n.poll();
  const later = (await eventsOf(oA._id)).filter((e) => e.type === 'order.status_changed').slice(1);
  check('11a. automatically confirmed order: Shipped and Delivered e-mails as before (Preparing has none), no combined flag', kinds(oA.orderNumber) === 'combined,status:Shipped,status:Delivered' && later.every((e) => !e.payload.notification), kinds(oA.orderNumber));
  const g = await newCustomer();
  const o11 = await checkout(g, { size: 'S' });
  await settled(o11._id);
  await call('PATCH', `/admin/orders/${o11._id}/status`, { token: TA, json: { status: 'Cancelled' } });
  await n8n.poll();
  check('11b. cancelling an automatically confirmed order → combined + cancellation e-mail', kinds(o11.orderNumber) === 'combined,cancelled', kinds(o11.orderNumber));
  await call('PATCH', `/admin/orders/${oB._id}/status`, { token: TA, json: { status: 'Preparing' } });
  const sh = await call('PATCH', `/admin/orders/${oB._id}/shipping`, { token: TA, json: { courier: 'TCS', trackingNumber: 'RK123456' } });
  await n8n.poll();
  check('11c. shipping update e-mail unchanged', sh.status === 200 && kinds(oB.orderNumber).endsWith('shipping'), kinds(oB.orderNumber) + ' ' + sh.status);
  check('11d. normal "order confirmed" e-mail text unchanged for non-combined confirmations', renderStatusEmail({ id: 'x', type: 'order.status_changed', data: { customer: { name: 'A', email: 'a@x' }, order: { orderNumber: 'N1' }, change: { from: 'Pending', to: 'Confirmed' }, links: {} } }).subject === 'Order N1: Confirmed');

  // ============================================================ totals
  const perOrder = new Map();
  for (const m of mailbox) perOrder.set(`${m.orderNumber}:${m.kind}`, (perOrder.get(`${m.orderNumber}:${m.kind}`) || 0) + 1);
  check('no order ever received the same e-mail twice', [...perOrder.values()].every((n) => n === 1), JSON.stringify([...perOrder].filter(([, n]) => n > 1)));
  check('no order ever received both "received" and the combined e-mail', [...new Set(mailbox.map((m) => m.orderNumber))].every((n) => !(kinds(n).includes('received') && kinds(n).includes('combined'))));
  check('unit: combined flag only for a system Pending → Confirmed change of a "combined" order', ev.isCombinedConfirmation({ notificationPlan: 'combined' }, { from: 'Pending', to: 'Confirmed', changedByRole: 'system' }) && !ev.isCombinedConfirmation({ notificationPlan: 'combined' }, { from: 'Pending', to: 'Confirmed', changedByRole: 'admin' }) && !ev.isCombinedConfirmation({ notificationPlan: 'separate' }, { from: 'Pending', to: 'Confirmed', changedByRole: 'system' }) && !ev.isCombinedConfirmation({ notificationPlan: 'combined' }, { from: 'Confirmed', to: 'Preparing', changedByRole: 'system' }));
  check('API log shows no errors', !/Error|unhandled/i.test(apiLog.replace(/\[events\][^\n]*/g, '')), apiLog.slice(-800));
} catch (err) {
  fail++;
  console.log('FAIL  unexpected error', err?.stack || err);
} finally {
  api.kill();
  await mongoose.connection.db.dropDatabase().catch(() => {});
  check('real database unchanged (orders, events, users, products, settings, carts)', (await realFp()) === realBefore);
  await mongoose.disconnect();
}
console.log(`\nPhase K order e-mail routing: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
