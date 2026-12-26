// Phase Y (Admin AI Assistant, Phase 3E) — cancelling one order through the assistant
//
// Isolation: a SEPARATE test database ("<your db>_cancel_test") on the same MongoDB server, dropped again at the end, and a
// second copy of the API on port 5087 without Gemini, n8n or Chatwoot, so no e-mail or message can leave it. Gemini is never
// called: its plans are stand-ins. Products, customers and orders are made up; the real database is fingerprinted before and after.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
process.env.NODE_ENV = 'test';
process.env.N8N_WEBHOOK_BASE_URL = '';
process.env.GEMINI_API_KEY = '';
process.env.ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED = 'true'; // off by default
process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED = 'true';

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_cancel_test`;
testUri.pathname = `/${TEST_DB}`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 600) : ''}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = (path) => import(new URL(`../../${path}.js`, import.meta.url));

const CHAT = ['adminchatsessions', 'adminchatmessages', 'adminactionconfirmations'];
const hashDb = async (database, { only, skip = [] } = {}) => {
  const names = (only || (await database.listCollections().toArray()).map((c) => c.name)).filter((c) => !skip.includes(c)).sort();
  const out = {};
  for (const c of names) {
    const docs = await database.collection(c).find().sort({ _id: 1 }).toArray();
    if (docs.length) out[c] = crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(docs)).digest('hex').slice(0, 16); // Mongoose may create an empty collection at any time
  }
  return out;
};
const REAL = ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'auditlogs', 'automationevents', 'orderalerts', 'adminsettings', ...CHAT];
const mainConn = await mongoose.createConnection(mainUri).asPromise();
const realBefore = JSON.stringify(await hashDb(mainConn.db, { only: REAL }));

await mongoose.connect(testUri.toString(), { monitorCommands: true });
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_cancel_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

const model = async (name) => (await load(`models/${name}`)).default;
const [User, Category, Product, Order, Review, OrderAlert, AutomationEvent, AuditLog, AdminChatMessage, Confirmation] =
  await Promise.all(['User', 'Category', 'Product', 'Order', 'Review', 'OrderAlert', 'AutomationEvent', 'AuditLog', 'AdminChatMessage', 'AdminActionConfirmation'].map(model));
await Promise.all([Confirmation.init(), AutomationEvent.init(), OrderAlert.init()]);
const { ACTION_NAMES, checkAction } = await load('services/adminAssistant/actions/registry');
const { planWithKeywords } = await load('services/adminAssistant/keywordPlanner');
const { ask, pressButton } = await load('services/adminAssistant/conversations');
const { runCatchUp } = await load('services/automationCatchUp');
const { getOrderById } = await load('services/orderAdminService');
const { cancellationNotice } = await load('services/orderNotificationService');

const PORT = 5087;
let apiLog = '';
let api;
const startApi = async (limit = 500) => {
  api = spawn(process.execPath, ['server.js'], {
    cwd: SERVER,
    env: { ...process.env, PORT: String(PORT), MONGO_URI: testUri.toString(), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '', ADMIN_ASSISTANT_RATE_LIMIT: '500', ADMIN_ASSISTANT_ACTION_RATE_LIMIT: String(limit) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout.on('data', (d) => { apiLog += d; });
  api.stderr.on('data', (d) => { apiLog += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch { /* starting */ }
  }
  throw new Error(`test API did not start:\n${apiLog}`);
};
const stopApi = async () => { const gone = new Promise((r) => api.once('exit', r)); api.kill(); await gone; };
const call = async (method, url, { token, json } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, data, text };
};

// Every write command with its collection, while `run` is running
const WRITES = ['insert', 'update', 'delete', 'findAndModify', 'findandmodify', 'bulkWrite', 'create', 'drop', 'createIndexes', 'renameCollection'];
const writesDuring = async (run) => {
  const seen = new Set();
  const on = (e) => {
    if (WRITES.includes(e.commandName)) seen.add(String(e.command[e.commandName]));
    if (e.commandName === 'aggregate' && /"\$(out|merge)"/.test(JSON.stringify(e.command.pipeline))) seen.add('aggregate that writes');
  };
  const client = mongoose.connection.getClient();
  client.on('commandStarted', on);
  const out = await run().finally(() => client.off('commandStarted', on));
  return { seen: [...seen].sort(), out };
};
const changed = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((c) => a[c] !== b[c]).sort();

try {
  await startApi();

  // ------------------------------------------------------------ fixtures
  const pw = 'Tst-' + crypto.randomBytes(6).toString('hex');
  const person = (name, email, role = 'customer') => User.create({ name, email, password: pw, role });
  const admin = await person('PY Admin One', 'one@py.test', 'admin');
  const admin2 = await person('PY Admin Two', 'two@py.test', 'admin');
  const admin3 = await person('PY Admin Three', 'three@py.test', 'admin');
  const ayesha = await person('Ayesha Khan', 'ayesha.secret@py.test');
  const sign = (u) => jwt.sign({ id: String(u._id), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const [A1, A2, A3, C] = [admin, admin2, admin3, ayesha].map(sign);
  const category = await Category.create({ name: 'Kurtas' });
  const say = async (who, message, context = {}) => ask(who, { message, sessionId: context.sessionId || null }, { provider: context.ai === undefined ? undefined : async (req) => { context.seen?.push(req); return { data: context.ai, model: 'test' }; } });
  const cardOf = (r) => r.messages.at(-1).blocks.find((b) => b.type === 'action');
  const textOf = (r) => r.messages.at(-1).text;
  const propose = async (message, context) => {
    const r = await say(admin, message, context);
    const card = cardOf(r);
    if (!card) throw new Error(`no preview for "${message}": ${textOf(r)}`);
    return { r, card, id: card.confirmationId, sessionId: r.session.id };
  };
  const press = (op, { id, sessionId }, token = A1, body = {}) => call('POST', `/admin/assistant/confirmations/${id}/${op}`, { token, json: { sessionId, ...body } });
  const fresh = (doc) => doc.constructor.findById(doc._id).lean();
  const auditsOf = (id) => AuditLog.find({ 'details.confirmationId': id }).lean();

  // ------------------------------------------------------------ orders
  const ayesha2 = await person('Ayesha Khan', 'ayesha.other@py.test');
  const bilal = await person('Bilal Ahmed', 'bilal@py.test');
  await User.updateOne({ _id: bilal._id }, { $set: { phone: '0321-7654321' } });
  const make = (name, price, extra = {}) => Product.create({ name, description: 'Plain', price, category: category._id, stock: 25, sizes: ['M'], colors: ['Ivory'], ...extra });
  const suit = await make('Black Lawn Suit', 4000);
  const shawl = await make('Rose Shawl', 1500);
  const day = 86400e3;
  let count = 0;
  const order = async (status = 'Pending', { by = ayesha, items = [[suit, 2], [shawl, 1]], number, ...extra } = {}) => {
    count += 1;
    const lines = items.map(([p, quantity]) => ({ product: p._id, name: p.name, price: p.price, size: 'M', color: 'Ivory', quantity, lineTotal: p.price * quantity }));
    const subtotal = lines.reduce((n, l) => n + l.lineTotal, 0);
    const at = new Date(Date.now() - 4 * day + count * 60e3);
    const o = await Order.create({
      orderNumber: number || `STL-261213-PY${String(count).padStart(3, '0')}`, customer: by._id, items: lines, subtotal, deliveryCharges: 250, totalAmount: subtotal + 250, orderStatus: status,
      deliveryAddress: { fullName: by.name, phone: '0300-1234567', email: by.email, street: 'House 1, Street 2', city: 'Lahore' }, statusHistory: [{ from: '', to: 'Pending', changedAt: at, changedByRole: 'customer' }], createdAt: at, ...extra,
    });
    return o;
  };
  const REASON = 'Customer requested cancellation';
  const plan = (args) => ({ kind: 'action', calls: [], action: { tool: 'cancel_order', args } });
  const facts = (card) => Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
  const stocks = async () => [(await fresh(suit)).stock, (await fresh(shawl)).stock];
  const mailsOf = (o) => AutomationEvent.find({ type: 'order.cancelled', 'payload.order.id': String(o._id) }).lean();
  const CHAT_ONLY = ['adminactionconfirmations', 'adminchatmessages', 'adminchatsessions'];
  const BUSINESS = { skip: [...CHAT, 'auditlogs'] };
  const noCard = async (message, re, context) => {
    const r = await say(admin, message, context);
    check(`"${message.slice(0, 90)}"${context?.ai ? ` (AI: ${JSON.stringify(context.ai.action || context.ai.kind)})` : ''} gets no preview`, !cardOf(r) && re.test(textOf(r)), textOf(r));
    return r;
  };
  const itemsOf = (r) => r.messages.at(-1).blocks[0]?.items || [];

  // ============================================================ 1. the preview
  console.log('\n--- 1. The preview: complete, and it changes nothing');
  eq('one action cancels', ACTION_NAMES.filter((a) => /cancel/.test(a)), ['cancel_order']);
  const o1 = await order('Pending');
  const n1 = o1.orderNumber;
  let was = await hashDb(db, BUSINESS);
  const seen = await writesDuring(() => propose(`Cancel order ${n1}, customer wants to change the item.`));
  let x = seen.out;
  eq('only the chat, the confirmation and the activity log are written', seen.seen.filter((c) => !CHAT_ONLY.includes(c)), ['auditlogs']);
  eq('no order, stock, payment or e-mail event changed', changed(was, await hashDb(db, BUSINESS)), []);
  eq('title, order and link', [x.card.title, x.card.target.value, x.card.target.link.to], ['Cancel order', n1, `/admin/orders/${o1._id}`]);
  const f1 = facts(x.card);
  eq('customer, products, total, payment, city and reason', [f1.Customer, f1.Products, f1['Order total'], f1.Payment, f1['Delivery to'], f1.Reason], ['Ayesha Khan', 'Black Lawn Suit (M, Ivory) × 2; Rose Shawl (M, Ivory) × 1', 'Rs 9,750, delivery Rs 250 included', 'Cash on Delivery · Pending', 'Lahore', 'Customer wants to change the item']);
  check('order date', /Dec 2026|20\d\d/.test(f1['Placed on']), f1['Placed on']);
  eq('current and proposed status', x.card.changes, [{ label: 'Order status', from: 'Pending', to: 'Cancelled' }]);
  eq('the required warning, word for word', x.card.warnings, ['This action will cancel this order. It cannot be undone by restoring the previous code. The order must be recreated or handled through the existing recovery process if cancellation was incorrect.']);
  const roman = (await propose(`order ${n1} cancel kar do, duplicate order`)).card;
  check('… also on a Roman Urdu card, with its translation', roman.warnings[0] === x.card.warnings[0] && /^Is se ye order cancel/.test(roman.warnings[1]), JSON.stringify(roman.warnings));
  check('what happens to stock and payment', /3 items go back to stock.*payment record stay as they are, and nothing is refunded/.test(x.card.impact[0]), x.card.impact[0]);
  check('what the customer gets, without a promise of delivery', /existing cancellation e-mail for the customer is queued, with this reason.*not guaranteed/.test(x.card.impact[1]), x.card.impact[1]);
  check('no street, phone number or e-mail address on it', !/House 1|1234567|ayesha\.secret/.test(JSON.stringify(x.card)));
  eq('the button that does not cancel says so', x.card.dismiss, { button: 'Keep order', heading: 'Order kept' });
  check('it waits for the button, at most five minutes', x.card.confirmation.status === 'pending' && x.card.confirmation.expiresIn > 290e3 && x.card.confirmation.expiresIn <= 300e3);
  const stored = await Confirmation.findById(x.id).lean();
  eq('stored: admin, order id, the exact reason, what was seen', [String(stored.admin), stored.targetId, stored.values, stored.before.orderStatus, stored.before.paymentStatus, stored.before.totalAmount, stored.before.updatedAt], [String(admin._id), String(o1._id), { reason: 'Customer wants to change the item' }, 'Pending', 'Pending', 9750, o1.updatedAt.toISOString()]);
  let logs = await auditsOf(x.id);
  eq('activity log: preview created', logs.map((l) => [l.action, l.actorName, l.targetType, l.targetId, l.targetLabel, l.summary, l.details.request.reason]), [['assistant.preview_created', 'PY Admin One', 'order', String(o1._id), n1, 'cancel_order: preview created, nothing changed', 'Customer wants to change the item']]);
  const gone = await person('Deleted Person', 'deleted@py.test');
  const orphan = await order('Pending', { by: gone });
  await User.deleteOne({ _id: gone._id });
  check('customer account deleted → no e-mail is announced', /no longer has an account, so no cancellation e-mail/.test((await propose(`cancel order ${orphan.orderNumber} because duplicate order`)).card.impact[1]));
  const shipInfo = await order('Preparing', { shipping: { courier: 'TCS', trackingNumber: '99887766', notes: 'INTERNAL NOTE' } });
  x = await propose(`cancel order ${shipInfo.orderNumber} because product unavailable`);
  check('courier is shown, the internal note is not', facts(x.card).Courier === 'TCS · 99887766' && !/INTERNAL NOTE/.test(JSON.stringify(x.card)));

  // ============================================================ 2. which order
  console.log('\n--- 2. Exactly one order, never guessed');
  for (const [m, reason] of [
    [`Cancel order ${n1} because the customer requested it`, REASON], [`Cancel this order ${n1.toLowerCase()}: duplicate order`, 'Duplicate order'], [`Order ${n1} cancel kar do kyunke product available nahi`, 'Product available nahi'], [`Customer ne order ${n1} cancel karne ko kaha hai`, REASON],
    [`Because the address is wrong, cancel order ${n1}`, 'The address is wrong'], [`product available nahi is liye order ${n1} cancel kar do`, 'Product available nahi'], [`order ${n1} stock na hone ki wajah se cancel kar do`, 'Stock na hone ki wajah se'], [`Mark order ${n1} as cancelled, payment verification issue`, 'Payment verification issue'],
    [`can you cancel order ${n1} due to incorrect customer details?`, 'Incorrect customer details'], [`cancel order ${o1._id} because duplicate`, 'Duplicate'], [`Cancel order ${n1} because customers do not want all items and asked for a refund`, 'Customers do not want all items and asked for a refund'], [`customer ki request par order ${n1} cancel kar do`, REASON],
  ]) {
    const { card } = await propose(m);
    eq(`"${m.replace(String(o1._id), '<order id>')}"`, [card.target.value, facts(card).Reason], [n1, reason]);
  }
  const o2 = await order('Confirmed', { by: ayesha2 });
  const o3 = await order('Pending');
  const b1 = await order('Pending', { by: bilal });
  const bDone = await order('Delivered', { by: bilal, paymentStatus: 'Paid' });
  await noCard('cancel order STL-999999-NOPE because duplicate', /could not find an order matching/);
  await noCard('cancel order 99999999 because duplicate', /could not find an order matching/);
  await noCard(`cancel order ${'a'.repeat(24)} because duplicate`, /no longer exists/);
  let r = await noCard(`cancel order ${n1.slice(-5)} because duplicate order`, /Which order do you mean/);
  eq('a part of a number never selects, even when only one matches', itemsOf(r).map((i) => i.ref.id), [String(o1._id)]);
  const choice = itemsOf(r)[0];
  check('the choice shows number, customer, date, products, total, status', /^1\. STL/.test(choice.title) && /Ayesha Khan · .*20\d\d · Black Lawn Suit \(M, Ivory\) × 2, Rose Shawl/.test(choice.detail) && choice.value === 'Rs 9,750' && choice.badge === 'Pending', JSON.stringify(choice));
  check('… and no phone number, address or e-mail', !/1234567|House|@py/.test(JSON.stringify(r.messages)));
  r = await say(admin, 'Number 1', { sessionId: r.session.id });
  eq('choosing it keeps the reason given before', [cardOf(r)?.target.value, facts(cardOf(r)).Reason], [n1, 'Duplicate order']);
  r = await noCard('cancel the order of Ayesha Khan because duplicate order', /Which order do you mean/);
  const ids = itemsOf(r).map((i) => i.ref.id);
  check('two customers with one name: the orders of both, only those that can be cancelled', ids.length >= 4 && [o1, o2, o3].every((o) => ids.includes(String(o._id))), JSON.stringify(itemsOf(r)));
  r = await say(admin, 'the second one', { sessionId: r.session.id });
  eq('… the second one is the second one', (await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId, ids[1]);
  r = await noCard('Bilal Ahmed ka order cancel kar do', /Kaunsa order/);
  eq('a name with one open order still asks, and leaves out the delivered one', itemsOf(r).map((i) => i.ref.id), [String(b1._id)]);
  r = await noCard('Cancel order for 03217654321, duplicate order', /Which order/);
  eq('a phone number finds the customer', itemsOf(r).map((i) => i.ref.id), [String(b1._id)]);
  r = await noCard('cancel the order please', /Which order|phone|order/, { ai: plan({ customer: 'Bilal Ahmed' }) });
  check('a customer the admin did not write is not used', itemsOf(r).length > 1, JSON.stringify(itemsOf(r)));
  await noCard('cancel order of Nobody Here', /could not find/);
  r = await say(admin, `details of order ${o3.orderNumber}`);
  r = await say(admin, 'Cancel this order because the customer requested it.', { sessionId: r.session.id });
  eq('"this order" after exactly one order', cardOf(r)?.target.value, o3.orderNumber);
  r = await say(admin, 'show orders', { ai: { kind: 'lookup', calls: [{ tool: 'list_orders', args: {} }] } });
  r = await noCard('cancel this order because duplicate order', /Which order/, { sessionId: r.session.id });
  check('"this order" after several asks', itemsOf(r).length > 1);
  r = await say(admin, 'customer details "bilal@py.test"', { ai: { kind: 'lookup', calls: [{ tool: 'search_customers', args: { search: 'Bilal' } }] } });
  r = await noCard('Cancel the order placed by this customer.', /Which order/, { sessionId: r.session.id });
  eq('"this customer": their orders to choose from', itemsOf(r).map((i) => i.ref.id), [String(b1._id)]);
  for (const m of ['cancel all orders', 'cancel all pending orders because the shop is closed', `cancel orders ${n1} and ${o3.orderNumber}`, `cancel order ${n1} and ${o3.orderNumber} because duplicate`, 'sab orders cancel kar do', 'cancel both orders', 'cancel every order of Ayesha Khan']) await noCard(m, /one change at a time|ek hi change/);
  await noCard(`cancel order ${n1} and refund it`, /not available in the assistant/);
  for (const m of [`don't cancel order ${n1}`, `order ${n1} ko cancel mat karo`]) await noCard(m, /nothing was changed|kuch change nahi hua/i);
  eq('another order named only in the reason is not the target', (await propose(`cancel order ${n1}, duplicate of ${o3.orderNumber}`, { ai: plan({ order: o3.orderNumber }) })).card.target.value, n1);
  await noCard('cancel order', /Which order/, { ai: plan({ order: o2.orderNumber }) });
  eq('a tampered or invented argument is dropped, the words are used', (await propose(`cancel order ${n1} because duplicate`, { ai: plan({ order: n1, status: 'Cancelled' }) })).card.target.value, n1);
  eq('a request the AI calls unavailable still becomes a preview', (await propose(`cancel order ${n1} because duplicate`, { ai: { kind: 'change_request', calls: [] } })).card.target.value, n1);
  await noCard(`tell me about ${n1}`, /Do you want to cancel/, { ai: plan({ order: n1 }) });
  const prompts = [];
  await say(admin, `cancel order ${n1} because duplicate`, { ai: plan({ order: n1 }), seen: prompts });
  check('Gemini knows the action, is not asked for a reason and gets no customer or order data', /cancel_order/.test(prompts[0].system) && !prompts[0].schema.properties.action.properties.args.properties.reason && !/Ayesha|9750|9,750/.test(prompts[0].prompt));

  // ============================================================ 3. questions
  console.log('\n--- 3. A question never prepares a cancellation');
  for (const [m, re] of [[`Can order ${n1} be cancelled?`, /^Yes, .* can still be cancelled/], [`Order ${n1} ko cancel kar sakte hain?`, /^Ji, .* abhi cancel ho sakta hai/], [`Can I cancel order ${bDone.orderNumber}?`, /^No\. .*has been delivered/], [`What is the current status of order ${n1}?`, /is Pending/], [`Show me the details of order ${n1}`, /is Pending/], [`why was order ${n1} cancelled?`, /is Pending/]]) {
    r = await say(admin, m);
    check(`"${m}" is answered`, !cardOf(r) && re.test(textOf(r)), textOf(r));
  }
  r = await say(admin, `Can order ${n1} be cancelled?`, { ai: plan({ order: n1 }) });
  check('… even when the AI mistakes it for a request', !cardOf(r) && /^Yes/.test(textOf(r)), textOf(r));
  r = await say(admin, `details of order ${n1}`);
  r = await say(admin, 'Is order ko cancel kar sakte hain?', { sessionId: r.session.id });
  check('"is order ko …" after one order', /^Ji,/.test(textOf(r)), textOf(r));

  const asQuestion = (order) => ({ kind: 'lookup', calls: [{ tool: 'order_details', args: { order, ask: 'cancel' } }] });
  for (const m of [`Cancel order ${n1} because customer requested cancellation`, `Customer ne order ${n1} cancel karne ko kaha hai`]) {
    r = await say(admin, m, { ai: asQuestion(n1) });
    eq(`"${m}" is a request, even when the AI takes it for the question`, [cardOf(r)?.target.value, cardOf(r) && facts(cardOf(r)).Reason], [n1, REASON]);
  }
  await noCard(`cancel order ${n1}`, /Why should/, { ai: asQuestion(n1) });
  await noCard('cancel all orders', /one change at a time|not available/, { ai: asQuestion(n1) });
  r = await say(admin, `Can order ${n1} be cancelled?`, { ai: asQuestion(n1) });
  check('… and the question stays a question', !cardOf(r) && /^Yes/.test(textOf(r)), textOf(r));

  // ============================================================ 4. the reason
  console.log('\n--- 4. The reason');
  const WHY = /Why should .* be cancelled\?/;
  for (const m of [`Cancel order ${n1}`, `Cancel order ${n1}.   `, `cancel order ${n1} because`, `cancel order ${n1} because   .`, `cancel order ${n1}, please`, `cancel order ${n1} because no reason`, `cancel order ${n1} reason: n/a`, `cancel order ${n1} because ok`]) await noCard(m, WHY);
  await noCard(`cancel order ${n1}`, WHY, { ai: plan({ order: n1 }) });
  await noCard(`cancel order ${n1} because <script>alert(1)</script>`, /plain text, without links or code/);
  await noCard(`cancel order ${n1} because see https://evil.example`, /plain text/);
  await noCard(`cancel order ${n1} because call 0300-7654321`, /phone number/);
  await noCard(`cancel order ${n1} because ${'long '.repeat(70)}`, /too long \(at most 300/);
  await noCard(`cancel order ${n1} because wrong address, don't email the customer`, /cannot be left out here/);
  for (const [answer, reason] of [['Product unavailable', 'Product unavailable'], ['because the customer moved to another city', 'The customer moved to another city'], ['  duplicate   order ', 'Duplicate order'], ['customer wants to cancel', REASON], ['Product out of stock', 'Product out of stock'], [`duplicate of ${o3.orderNumber}`, `Duplicate of ${o3.orderNumber}`], ['No stock available', 'No stock available'], ['don\'t need it any more, says the customer', "Don't need it any more, says the customer"]]) {
    r = await noCard(`cancel order ${n1}`, WHY);
    r = await say(admin, answer, { sessionId: r.session.id });
    eq(`the answer "${answer.trim()}" completes the request`, [cardOf(r)?.target.value, cardOf(r) && facts(cardOf(r)).Reason], [n1, reason]);
  }
  for (const [answer, re] of [['<b>bad</b> reason', /plain text/], ['x', WHY], ['yes', /button|no prepared action/], ["don't cancel it", /nothing was changed/i], ['leave it', /nothing was changed/i], ['show pending orders', /pending order/i]]) {
    r = await noCard(`cancel order ${n1}`, WHY);
    await noCard(answer, re, { sessionId: r.session.id });
  }
  r = await noCard(`cancel order ${n1}`, WHY);
  r = await say(admin, `cancel order ${o3.orderNumber} because duplicate`, { sessionId: r.session.id });
  eq('a new request replaces the open one', cardOf(r)?.target.value, o3.orderNumber);

  // ============================================================ 5. which orders may be cancelled
  console.log('\n--- 5. The existing rules');
  for (const [status, extra, re] of [['Shipped', {}, /already with the courier/], ['Delivered', { paymentStatus: 'Paid' }, /delivered orders cannot be cancelled/], ['Cancelled', {}, /already cancelled/], ['Pending', { paymentStatus: 'Paid' }, /payment .* is marked Paid.*refunds nothing/], ['Confirmed', { paymentStatus: 'Failed' }, /marked Failed/], ['Preparing', { paymentStatus: 'Refunded' }, /marked Refunded/], ['Pending', { verification: { status: 'running', runId: 'r1', startedAt: new Date() } }, /being checked automatically right now/]]) {
    const o = await order(status, extra);
    was = await hashDb(db, BUSINESS);
    await noCard(`cancel order ${o.orderNumber} because duplicate`, re);
    await noCard(`cancel order ${o.orderNumber}`, re); // said at once, without asking for a reason first
    eq(`${status} ${JSON.stringify(extra.paymentStatus || '')}: nothing changed`, changed(was, await hashDb(db, BUSINESS)), []);
  }
  await noCard(`cancel the order of Bilal Ahmed`, /Which order/);
  const crashed = await order('Pending', { verification: { status: 'running', runId: 'r2', startedAt: new Date(Date.now() - 3600e3) } });
  check('a check that crashed long ago does not block', Boolean((await propose(`cancel order ${crashed.orderNumber} because duplicate`)).card));

  // ============================================================ 6. carrying it out
  console.log('\n--- 6. Pending, Confirmed, Preparing');
  let last;
  for (const status of ['Pending', 'Confirmed', 'Preparing']) {
    const o = await order(status);
    const before = await hashDb(db, { skip: CHAT });
    const doc = await fresh(o);
    const stock = await stocks();
    const others = JSON.stringify(await Order.find({ _id: { $ne: o._id } }).sort({ _id: 1 }).lean());
    x = await propose(`cancel order ${o.orderNumber}, customer requested cancellation`);
    const h = await press('confirm', x);
    check(`${status} → cancelled, stock and e-mail reported truthfully`, h.status === 200 && h.data.confirmation.status === 'succeeded' && h.data.confirmation.result === `Order ${o.orderNumber} is now Cancelled. 3 items returned to stock. The cancellation e-mail for the customer is queued. Its delivery has not been confirmed yet.`, h.text);
    const now = await fresh(o);
    eq('… status, reason, time, history', [now.orderStatus, now.cancelReason, Boolean(now.cancelledAt), now.statusHistory.length, (({ from, to, note, changedByName, changedByRole }) => [from, to, note, changedByName, changedByRole])(now.statusHistory.at(-1))], ['Cancelled', REASON, true, 2, [status, 'Cancelled', REASON, 'PY Admin One', 'admin']]);
    const keep = ({ items, subtotal, deliveryCharges, totalAmount, paymentMethod, paymentStatus, deliveryAddress, customer, createdAt }) => JSON.stringify([items, subtotal, deliveryCharges, totalAmount, paymentMethod, paymentStatus, deliveryAddress, customer, createdAt]);
    check('… items, totals, payment and address are as before', keep(now) === keep(doc));
    eq('… stock back once per product', [await stocks(), now.restock.status, now.restock.items.map((l) => l.state)], [[stock[0] + 2, stock[1] + 1], 'done', ['restored', 'restored']]);
    const mails = await mailsOf(o);
    eq('… one event, with the reason and no internal data', [mails.length, mails[0].payload.cancellation.reason, mails[0].payload.change.from, mails[0].payload.order.status, mails[0].status, mails[0].payload.customer.email], [1, REASON, status, 'Cancelled', 'pending', 'ayesha.secret@py.test']);
    check('… neither phone, street nor admin in it', !/1234567|House 1|PY Admin/.test(JSON.stringify(mails[0].payload)));
    eq('… no status_changed event as well', await AutomationEvent.countDocuments({ type: 'order.status_changed', 'payload.order.id': String(o._id) }), 0);
    logs = (await auditsOf(x.id)).sort((a, b) => a.createdAt - b.createdAt);
    eq('… activity log: preview, then the cancellation', logs.map((l) => [l.action, l.outcome]), [['assistant.preview_created', 'success'], ['assistant.cancel_order', 'success']]);
    eq('… with statuses, reason, stock and notification', [logs[1].targetLabel, logs[1].actorName, logs[1].details.request, logs[1].details.affected, logs[1].details.before, logs[1].details.after], [o.orderNumber, 'PY Admin One', { reason: REASON }, { orderNumber: o.orderNumber, items: 3, totalAmount: 9750 }, { orderStatus: status, paymentStatus: 'Pending', stock: 'none', itemsReturned: 0, notification: 'none' }, { orderStatus: 'Cancelled', paymentStatus: 'Pending', stock: 'done', itemsReturned: 3, notification: 'queued' }]);
    eq('… and the order\'s own record, as from the order page', (await AuditLog.find({ action: 'order.status_changed', targetId: String(o._id) }).lean()).map((l) => l.summary), [`${status} → Cancelled (manual)`]);
    eq('… nothing else was written', changed(before, await hashDb(db, { skip: CHAT })), ['auditlogs', 'automationevents', 'orders', 'products']);
    check('… no other order changed', JSON.stringify(await Order.find({ _id: { $ne: o._id } }).sort({ _id: 1 }).lean()) === others);
    last = { ...x, o };
  }
  let h = await call('GET', `/admin/orders/${last.o._id}`, { token: A1 });
  eq('order page: cancelled, with the reason, final', [h.data.order.orderStatus, h.data.order.cancelReason, h.data.order.allowedStatuses], ['Cancelled', REASON, []]);
  h = await call('GET', '/admin/orders?status=Cancelled&limit=50', { token: A1 });
  check('orders list shows it', h.data.orders.some((o) => o._id === String(last.o._id) && o.orderStatus === 'Cancelled'));
  h = await call('GET', `/orders/${last.o._id}`, { token: C });
  check('the customer sees status and total, no admin name or check result', h.data.order.orderStatus === 'Cancelled' && h.data.order.totalAmount === 9750 && !/PY Admin|verification/.test(h.text), h.text);

  // the same as pressing "Cancel order" on the order page
  const viaPage = await order('Confirmed');
  const viaChat = await order('Confirmed');
  await call('PATCH', `/admin/orders/${viaPage._id}/status`, { token: A1, json: { status: 'Cancelled', cancelReason: REASON } });
  await press('confirm', await propose(`cancel order ${viaChat.orderNumber} because the customer requested it`));
  const shape = async (o) => { const d = await fresh(o); const [m] = await mailsOf(o); return JSON.stringify([d.orderStatus, d.paymentStatus, d.cancelReason, d.statusHistory.map((s) => [s.from, s.to, s.note, s.changedByRole, s.changedByName]), d.restock.status, d.restock.items.map((l) => [l.name, l.quantity, l.state]), m.type, Object.keys(m.payload), m.payload.cancellation.reason]); };
  check('chat and order page leave the same order and the same event', (await shape(viaPage)) === (await shape(viaChat)), `${await shape(viaPage)}\n${await shape(viaChat)}`);

  // ============================================================ 7. once, in time, by the right person
  console.log('\n--- 7. Confirmations');
  const quiet = async (o, act) => {
    const s = [await stocks(), (await mailsOf(o)).length, await fresh(o)];
    const out = await act();
    return { out, same: JSON.stringify([await stocks(), (await mailsOf(o)).length, await fresh(o)]) === JSON.stringify(s) };
  };
  let q = await quiet(last.o, () => press('confirm', last));
  check('replaying a used one returns its old result and changes nothing', q.same && q.out.status === 200 && /is now Cancelled/.test(q.out.data.confirmation.result), q.out.text);
  let o = await order('Pending');
  let s0 = await stocks();
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  const presses = await Promise.all(Array.from({ length: 12 }, () => press('confirm', x)));
  check('twelve presses at once each get an answer', presses.every((p) => [200, 202].includes(p.status)), presses.map((p) => p.status).join());
  eq('… one cancellation, one event, stock once, one history entry', [(await fresh(o)).orderStatus, (await mailsOf(o)).length, await stocks(), (await fresh(o)).statusHistory.length, (await auditsOf(x.id)).filter((l) => l.action === 'assistant.cancel_order').length], ['Cancelled', 1, [s0[0] + 2, s0[1] + 1], 2, 1]);
  o = await order('Pending');
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  await Confirmation.updateOne({ _id: x.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  q = await quiet(o, () => press('confirm', x));
  check('expired: refused, nothing changed', q.same && q.out.status === 409 && q.out.data.confirmation.status === 'expired', q.out.text);
  h = await press('renew', x);
  eq('… a new preview keeps order and reason', [cardOf(h.data).target.value, facts(cardOf(h.data)).Reason], [o.orderNumber, 'Duplicate']);
  q = await quiet(o, () => press('cancel', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId }));
  check('"Keep order" keeps it', q.same && q.out.data.confirmation.status === 'cancelled', q.out.text);
  q = await quiet(o, () => press('confirm', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId }));
  check('… and that preview never runs afterwards', q.same && q.out.status === 409);
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  const elsewhere = await propose(`cancel order ${o3.orderNumber} because duplicate`);
  q = await quiet(o, async () => [
    [(await press('confirm', x, A2)).status, (await press('confirm', { id: x.id, sessionId: elsewhere.sessionId })).status, (await press('confirm', { id: crypto.randomBytes(32).toString('base64url'), sessionId: x.sessionId })).status],
    [(await press('confirm', x, '')).status, (await press('confirm', x, 'nope')).status, (await press('confirm', x, C)).status],
    [(await press('confirm', x, jwt.sign({ id: String(admin._id), role: 'admin' }, process.env.JWT_SECRET, { expiresIn: -5 }))).status, (await press('confirm', x, jwt.sign({ id: String(admin._id), role: 'admin' }, 'another secret'))).status],
    [(await call('POST', '/admin/assistant/messages', { token: C, json: { message: `cancel order ${o.orderNumber}` } })).status, (await call('POST', '/admin/assistant/messages', { json: { message: 'x' } })).status],
  ]);
  eq('another admin, another conversation, a guessed id · not signed in, broken token, customer · expired and forged login · asking as a customer or guest', q.out, [[404, 404, 404], [401, 401, 403], [401, 401], [403, 401]]);
  check('… and the order is untouched', q.same);
  h = await press('confirm', x, A1, { targetId: String(o3._id), values: { reason: 'Tampered' }, order: o3.orderNumber });
  eq('order and reason sent by the browser are ignored', [h.data.confirmation.status, (await fresh(o)).cancelReason, (await fresh(o3)).orderStatus], ['succeeded', 'Duplicate', 'Pending']);
  for (const values of [{}, { reason: '' }, { reason: '<b>hello</b> there' }, { reason: 'x'.repeat(301) }, { reason: { $ne: '' } }, { reason: 'fine', status: 'Delivered' }]) {
    o = await order('Pending');
    x = await propose(`cancel order ${o.orderNumber} because duplicate`);
    await Confirmation.updateOne({ _id: x.id }, { $set: { values } });
    q = await quiet(o, () => press('confirm', x));
    check(`stored values ${JSON.stringify(values).slice(0, 40)} are refused`, q.same && q.out.status === 409, q.out.text);
  }

  // ============================================================ 8. changes in between
  console.log('\n--- 8. Changes between preview and confirmation');
  const status = (id, json, token = A2) => call('PATCH', `/admin/orders/${id}/status`, { token, json });
  for (const [what, from, act, re] of [
    ['another admin confirmed it', 'Pending', (d) => status(d._id, { status: 'Confirmed' }), /./], ['another admin cancelled it', 'Pending', (d) => status(d._id, { status: 'Cancelled', cancelReason: 'Other' }), /already cancelled/], ['it was shipped', 'Preparing', (d) => status(d._id, { status: 'Shipped' }), /already with the courier/],
    ['the customer changed the items', 'Pending', (d) => Order.updateOne({ _id: d._id }, { $set: { 'items.0.quantity': 1 }, $push: { modifications: { type: 'quantity', summary: '2 → 1' } } }), /./], ['the payment was marked Paid', 'Pending', (d) => Order.updateOne({ _id: d._id }, { $set: { paymentStatus: 'Paid' } }), /marked Paid/],
    ['courier details were added', 'Preparing', (d) => call('PATCH', `/admin/orders/${d._id}/shipping`, { token: A2, json: { courier: 'TCS', trackingNumber: '123456' } }), /./],
  ]) {
    o = await order(from);
    x = await propose(`cancel order ${o.orderNumber} because duplicate`);
    await act(o);
    q = await quiet(o, () => press('confirm', x));
    check(`${what} → refused, nothing changed by it`, q.same && q.out.status === 409 && q.out.data.confirmation.status === 'stale' && /was changed after the preview/.test(q.out.data.confirmation.result) && re.test(textOf(q.out.data)), q.out.text);
    eq('… logged as refused', (await auditsOf(x.id)).filter((l) => l.action === 'assistant.action_rejected').map((l) => [l.outcome, l.summary, /changed after the preview/.test(l.details.reason)]), [['failed', 'cancel_order: the record changed after the preview', true]]);
    if (/confirmed|items/.test(what)) check('… with a fresh preview', cardOf(q.out.data)?.confirmation.status === 'pending');
  }
  o = await order('Pending');
  s0 = await stocks();
  const two = [x = await propose(`cancel order ${o.orderNumber} because duplicate`)];
  const second = await say(admin2, `cancel order ${o.orderNumber} because product unavailable`);
  const both = await Promise.all([press('confirm', two[0]), press('confirm', { id: cardOf(second).confirmationId, sessionId: second.session.id }, A2), status(o._id, { status: 'Cancelled', cancelReason: 'From the order page' }, A1)]);
  eq('two admins in the chat and one on the order page at once: exactly one cancels', both.filter((p) => p.status === 200).length, 1);
  eq('… one event, stock once, one history entry', [(await mailsOf(o)).length, await stocks(), (await fresh(o)).statusHistory.length], [1, [s0[0] + 2, s0[1] + 1], 2]);
  o = await order('Pending');
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  await Order.deleteOne({ _id: o._id });
  h = await press('confirm', x);
  check('deleted meanwhile → said so', h.status === 409 && /no longer exists/.test(h.data.confirmation.result), h.text);
  o = await order('Pending');
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  await Product.updateOne({ _id: suit._id }, { $inc: { stock: -3 }, $set: { price: 4400 } });
  h = await press('confirm', x);
  check('a sale or price change of the product does not matter', h.data.confirmation.status === 'succeeded' && (await fresh(o)).totalAmount === 9750, h.text);

  // ============================================================ 9. partial failures
  console.log('\n--- 9. When a step fails');
  const inProcess = async (doc, hook) => {
    const y = await propose(`cancel order ${doc.orderNumber} because duplicate`);
    const undo = hook();
    try { return { ...(await pressButton(admin, 'confirm', { id: y.id, sessionId: y.sessionId })).confirmation, y }; } finally { undo(); }
  };
  const replace = (Model, name, make2) => () => { const original = Model[name]; Model[name] = make2(original); return () => { Model[name] = original; }; };
  const onWrite = (act) => replace(Order, 'findOneAndUpdate', (original) => function hooked(filter, update, ...a) {
    const query = original.call(this, filter, update, ...a);
    const exec = query.exec.bind(query);
    query.exec = () => act(exec);
    return query;
  });
  const result = async (c) => (await auditsOf(c.y.id)).find((l) => l.action === 'assistant.cancel_order');

  o = await order('Pending'); s0 = await stocks();
  let c = await inProcess(o, onWrite(async () => { throw new Error('connection lost'); }));
  check('the database fails before writing → "not carried out", nothing changed', c.status === 'failed' && (await fresh(o)).orderStatus === 'Pending' && JSON.stringify(await stocks()) === JSON.stringify(s0) && !(await mailsOf(o)).length, JSON.stringify(c));
  eq('… logged as failed', [(await result(c)).outcome, (await result(c)).details.result], ['failed', 'failed']);

  c = await inProcess(o, onWrite(async (exec) => { await Order.updateOne({ _id: o._id }, { $set: { orderStatus: 'Confirmed' } }); return exec(); }));
  check('a status change exactly between the last check and the write → refused', ['stale', 'failed'].includes(c.status) && (await fresh(o)).orderStatus === 'Confirmed' && !(await mailsOf(o)).length, JSON.stringify(c));

  o = await order('Pending'); s0 = await stocks();
  c = await inProcess(o, onWrite(async (exec) => { await exec(); throw new Error('connection lost'); }));
  check('connection lost right after the write → not called a success, and says what is open', c.status === 'unverified' && /not every step is complete/.test(c.result) && /Retry restock/.test(c.result) && /not queued yet/.test(c.result), JSON.stringify(c));
  eq('… logged as failed with the open steps', [(await result(c)).outcome, (await result(c)).details.after], ['failed', { orderStatus: 'Cancelled', paymentStatus: 'Pending', stock: 'pending', itemsReturned: 0, notification: 'missing' }]);
  await runCatchUp({ force: true, now: new Date(Date.now() + 120e3) });
  h = await call('POST', `/admin/orders/${o._id}/restock`, { token: A1 });
  eq('… the existing recovery finishes both, once', [h.status, (await mailsOf(o)).length, (await mailsOf(o))[0]?.origin, await stocks()], [200, 1, 'catch-up', [s0[0] + 2, s0[1] + 1]]);
  h = await call('POST', `/admin/orders/${o._id}/restock`, { token: A1 });
  eq('… stock cannot be returned a second time', [h.status, await stocks()], [409, [s0[0] + 2, s0[1] + 1]]);

  o = await order('Pending');
  c = await inProcess(o, replace(AutomationEvent, 'create', () => async () => { throw new Error('events down'); }));
  check('cancelled, but the e-mail event could not be stored → said, not claimed', c.status === 'unverified' && /is now Cancelled, but not every step/.test(c.result) && /3 items returned to stock/.test(c.result) && /not queued yet/.test(c.result), JSON.stringify(c));
  eq('… recorded as missing', [(await result(c)).details.after.notification, (await result(c)).outcome], ['missing', 'failed']);
  q = await quiet(o, () => press('confirm', { id: c.y.id, sessionId: c.y.sessionId }));
  check('… pressing again repeats nothing', q.same && q.out.status === 409);
  await runCatchUp({ force: true, now: new Date(Date.now() + 120e3) });
  await runCatchUp({ force: true, now: new Date(Date.now() + 240e3) });
  eq('… the catch-up creates the event once', [(await mailsOf(o)).length, await cancellationNotice(await getOrderById(o._id))], [1, 'queued']);

  o = await order('Pending'); s0 = await stocks();
  c = await inProcess(o, replace(Product, 'updateOne', (original) => function hooked(filter, ...a) { if (String(filter._id) === String(shawl._id)) throw new Error('stock down'); return original.call(this, filter, ...a); }));
  check('one product cannot be restocked → said, with the button that finishes it', c.status === 'unverified' && /Retry restock/.test(c.result) && /is queued/.test(c.result), JSON.stringify(c));
  eq('… only the other one was returned', await stocks(), [s0[0] + 2, s0[1]]);
  await call('POST', `/admin/orders/${o._id}/restock`, { token: A1 });
  eq('… "Retry restock" returns exactly the rest', [await stocks(), (await mailsOf(o)).length], [[s0[0] + 2, s0[1] + 1], 1]);

  o = await order('Pending');
  c = await inProcess(o, replace(AuditLog, 'create', () => async () => { throw new Error('no log'); }));
  check('no activity log possible → nothing is cancelled', c.status === 'failed' && (await fresh(o)).orderStatus === 'Pending' && !(await mailsOf(o)).length, JSON.stringify(c));

  // what is said about the e-mail follows what n8n reported
  const reported = last.o;
  for (const [set, want] of [[{ status: 'accepted' }, 'queued'], [{ status: 'sent', deliveries: { email: { status: 'sent' } } }, 'sent'], [{ status: 'sent', deliveries: { email: { status: 'failed' } } }, 'failed'], [{ status: 'failed', deliveries: {} }, 'failed']]) {
    await AutomationEvent.updateOne({ type: 'order.cancelled', 'payload.order.id': String(reported._id) }, { $set: set });
    eq(`event ${set.status}${set.deliveries?.email ? `, e-mail ${set.deliveries.email.status}` : ''} → ${want}`, await cancellationNotice(await getOrderById(reported._id)), want);
  }
  h = await press('confirm', await propose(`cancel order ${orphan.orderNumber} because duplicate order`));
  check('customer account deleted: cancelled, no event, and that is said', h.data.confirmation.status === 'succeeded' && /no cancellation e-mail is sent/.test(h.data.confirmation.result) && !(await mailsOf(orphan)).length, h.text);

  // ============================================================ 10. a real checkout
  console.log('\n--- 10. An order placed in the shop');
  await call('POST', '/cart', { token: C, json: { productId: String(suit._id), size: 'M', color: 'Ivory', quantity: 3 } });
  s0 = await stocks();
  h = await call('POST', '/orders', { token: C, json: { deliveryAddress: { fullName: 'Ayesha Khan', phone: '0300-1234567', email: 'ayesha.secret@py.test', street: 'House 1, Street 2, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: '54000' } } });
  const bought = h.data.order;
  for (let i = 0; i < 60 && !(await Order.findById(bought._id).lean()).verification?.checkedAt; i += 1) await sleep(100);
  eq('checkout took 3 from stock', (await stocks())[0], s0[0] - 3);
  h = await press('confirm', await propose(`Order ${bought.orderNumber} cancel kar do, customer ne mana kar diya`));
  check('cancelled in Roman Urdu', h.data.confirmation.status === 'succeeded' && /ab Cancelled hai\. 3 item stock mein wapas/.test(h.data.confirmation.result), h.text);
  eq('… the 3 are back', await stocks(), s0);

  // ============================================================ 11. the switch
  console.log('\n--- 11. The switch');
  o = await order('Pending');
  const open = await propose(`cancel order ${o.orderNumber} because duplicate`);
  const expired = await propose(`cancel order ${o.orderNumber} because duplicate`);
  await Confirmation.updateOne({ _id: expired.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  for (const value of ['', 'false', '0', 'no', 'maybe', undefined]) {
    if (value === undefined) delete process.env.ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED; else process.env.ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED = value;
    let refused = false;
    try { checkAction('cancel_order', {}); } catch { refused = true; }
    check(`switch ${JSON.stringify(value)} → the action does not exist`, refused);
  }
  await stopApi();
  await startApi();
  q = await quiet(o, () => press('confirm', open));
  check('a preview made before is refused and says why', q.same && q.out.status === 409 && /switched off/.test(q.out.data.confirmation.result), q.out.text);
  h = await press('renew', expired);
  check('… and cannot be renewed', h.status === 409 && /switched off/.test(h.text), h.text);
  was = await hashDb(db, { skip: CHAT });
  for (const m of [`cancel order ${o.orderNumber}`, `cancel order ${o.orderNumber} because duplicate`, `${o.orderNumber} cancel kar do`]) await noCard(m, /not available in the assistant yet|abhi assistant mein available nahi/);
  await noCard(`cancel order ${o.orderNumber} because duplicate`, /not available in the assistant yet/, { ai: plan({ order: o.orderNumber }) });
  await noCard(`cancel order ${o.orderNumber} because duplicate`, /not available in the assistant yet/, { ai: { kind: 'change_request', calls: [] } });
  for (const m of [`Cancel order ${o.orderNumber} because customer requested cancellation`, `${o.orderNumber} cancel kar do`]) await noCard(m, /not available in the assistant yet|abhi assistant mein available nahi/, { ai: asQuestion(o.orderNumber) });
  prompts.length = 0;
  await say(admin, 'help me', { ai: { kind: 'help', calls: [] }, seen: prompts });
  check('Gemini is not told about it', !/cancel_order/.test(JSON.stringify(prompts[0])) && /or to cancel, delete, refund/.test(prompts[0].system));
  r = await say(admin, `Can order ${o.orderNumber} be cancelled?`);
  check('the question still works and points at the order page', /^Yes, .* on its order page/.test(textOf(r)), textOf(r));
  eq('nothing was changed or logged', changed(was, await hashDb(db, { skip: CHAT })), []);
  for (const m of ['Increase the stock of Rose Shawl by 10', 'Change the price of Rose Shawl to 1600', 'Deactivate product Rose Shawl', 'Activate product Rose Shawl', 'Deactivate category Kurtas', `confirm order ${o.orderNumber}`]) check(`"${m}" still works`, (await press('confirm', await propose(m))).data.confirmation.status === 'succeeded');
  h = await status(o._id, { status: 'Cancelled', cancelReason: 'From the order page' }, A1);
  check('the order page still cancels', h.status === 200 && (await fresh(o)).orderStatus === 'Cancelled');
  process.env.ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED = 'true';
  check('without a login every assistant route answers 401', (await Promise.all([call('GET', '/admin/assistant/sessions'), call('POST', '/admin/assistant/messages', { json: { message: 'x' } }), call('POST', `/admin/assistant/confirmations/${open.id}/confirm`, { json: { sessionId: open.sessionId } })])).every((y) => y.status === 401));

  // ============================================================ 12. limits and neighbours
  console.log('\n--- 12. Rate limit and everything else');
  await stopApi();
  await startApi(3);
  o = await order('Pending');
  x = await propose(`cancel order ${o.orderNumber} because duplicate`);
  const wrong = { id: crypto.randomBytes(32).toString('base64url'), sessionId: x.sessionId };
  const tries = [];
  for (let i = 0; i < 4; i += 1) tries.push((await press('confirm', wrong)).status);
  eq('button presses are limited', tries, [404, 404, 404, 429]);
  check('… and a limited press cancels nothing', (await press('confirm', x)).status === 429 && (await fresh(o)).orderStatus === 'Pending');
  for (const tool of ['cancelOrder', 'cancel_orders', 'refund_order', 'delete_order']) await noCard(`please do ${tool}`, /not available in the assistant yet/, { ai: { kind: 'action', calls: [], action: { tool, args: {} } } });
  await noCard(`mark order ${o.orderNumber} as cancelled`, /Why should/, { ai: { kind: 'action', calls: [], action: { tool: 'update_order_status', args: { order: o.orderNumber, status: 'Cancelled' } } } });
  const words = (m) => { const p = planWithKeywords(m); return p?.kind === 'action' ? [p.action.tool, p.action.args] : p?.kind === 'lookup' ? [p.calls[0].tool, p.calls[0].args] : p?.kind || null; };
  for (const [m, want] of [
    ['Show cancelled orders', ['list_orders', { status: 'Cancelled' }]], ['how many orders were cancelled', ['orders_overview', { status: 'Cancelled' }]], ['cancel the sale price of Rose Suit', 'change_request'], ['remove the sale price of Rose Suit', ['change_price', { product: 'Rose Suit' }]], ['confirm order STL-261215-AB12C', ['update_order_status', { order: 'STL-261215-AB12C', status: 'Confirmed' }]],
    ['X ka stock 20 kar do', ['change_stock', { product: 'X', operation: 'set', quantity: 20 }]], ['deactivate product X', ['deactivate_product', { product: 'X' }]], ['delete order STL-261215-AB12C', 'change_request'], ['cancel order 12345', ['cancel_order', { order: '12345' }]],
  ]) eq(`"${m}"`, words(m), want);
  check('no customer file uses the admin cancellation', !/adminAssistant|actions\/cancel/.test(['assistantService', 'supportService', 'supportOrderService', 'supportOrderActionService', 'whatsappService'].map((f) => readFileSync(`${SERVER}services/${f}.js`, 'utf8')).join('')));
  check('no event left this machine: nothing was pushed or sent by the API', !(await AutomationEvent.exists({ acceptedAt: { $exists: true } })));
  check('the server log names no confirmation and no customer', !apiLog.includes(last.id) && !/ayesha/i.test(apiLog));
  void [admin3, A3, Review, OrderAlert, AdminChatMessage];
} catch (error) {
  check('ran to the end without crashing', false, error.stack);
} finally {
  api.kill();
  await sleep(300);
  await dropTestDb();
}
check('real database unchanged', JSON.stringify(await hashDb(mainConn.db, { only: REAL })) === realBefore);
await mongoose.disconnect();
await mainConn.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
