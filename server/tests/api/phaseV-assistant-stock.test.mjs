// Phase V (Admin AI Assistant, Phase 3B) — stock changes prepared by the assistant and confirmed by the admin
//
// Isolation: a SEPARATE test database ("<your db>_stock_test") on the same MongoDB server, dropped again at the end, and a
// second copy of the API on port 5084 without Gemini, n8n or Chatwoot. Gemini is never called: its plans are stand-ins.
// Products, customers and orders are made up; the real database is fingerprinted before and after.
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

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_stock_test`;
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
  for (const c of names) out[c] = crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(await database.collection(c).find().sort({ _id: 1 }).toArray())).digest('hex').slice(0, 16);
  return out;
};
const REAL = ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'auditlogs', 'automationevents', 'orderalerts', 'adminsettings', ...CHAT];
const mainConn = await mongoose.createConnection(mainUri).asPromise();
const realBefore = JSON.stringify(await hashDb(mainConn.db, { only: REAL }));

await mongoose.connect(testUri.toString(), { monitorCommands: true });
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_stock_test')) throw new Error('refusing to drop a non-test database');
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

const PORT = 5084;
const LIMIT = 500;
let apiLog = '';
let api;
const startApi = async () => {
  api = spawn(process.execPath, ['server.js'], {
    cwd: SERVER,
    env: { ...process.env, PORT: String(PORT), MONGO_URI: testUri.toString(), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '', ADMIN_ASSISTANT_RATE_LIMIT: '500', ADMIN_ASSISTANT_ACTION_RATE_LIMIT: String(LIMIT) },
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
  const admin = await person('PV Admin One', 'one@pv.test', 'admin');
  const admin2 = await person('PV Admin Two', 'two@pv.test', 'admin');
  const admin3 = await person('PV Admin Three', 'three@pv.test', 'admin');
  const ayesha = await person('Ayesha Khan', 'ayesha.secret@pv.test');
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

  const bags = await Category.create({ name: 'Bags' });
  const make = (name, stock, extra = {}) => Product.create({ name, description: 'Plain', price: 1000, category: category._id, stock, sizes: ['M'], colors: ['Ivory'], ...extra });
  const stockOf = async (p) => (await fresh(p))?.stock;
  const plan = (args) => ({ kind: 'action', calls: [], action: { tool: 'change_stock', args } });
  const facts = (card) => Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
  const stockLogs = (p) => AuditLog.find({ action: 'inventory.stock_changed', targetId: String(p._id) }).sort({ createdAt: 1 }).lean();
  const CHAT_ONLY = ['adminactionconfirmations', 'adminchatmessages', 'adminchatsessions'];

  // ============================================================ 1. previews
  console.log('\n--- 1. The preview: complete, and it changes nothing');
  const suit = await make('Sapphire Lawn Suit', 25, { price: 5500, salePrice: 5000 });
  eq('stock is the only new action', ACTION_NAMES.filter((a) => !['update_order_status', 'update_shipping', 'retry_order_verification', 'approve_review', 'hide_review', 'close_alert'].includes(a)), ['change_stock']);
  let was = await hashDb(db, { skip: CHAT });
  const seen = await writesDuring(() => propose('Increase the stock of Sapphire Lawn Suit by 10.'));
  let x = seen.out;
  eq('only the chat and the confirmation are written', seen.seen.filter((c) => !CHAT_ONLY.includes(c)), []);
  eq('product, operation, difference', [x.card.target.value, x.card.target.link.to, facts(x.card).Operation, facts(x.card).Difference], ['Sapphire Lawn Suit', `/admin/products/${suit._id}`, 'Increase by 10', '+10']);
  eq('category, price and product number', [facts(x.card).Category, facts(x.card).Price, facts(x.card)['Product number']], ['Kurtas', 'Rs 5,000 (was Rs 5,500)', `#${String(suit._id).slice(-6)}`]);
  eq('current and new stock', x.card.changes, [{ label: 'Stock', from: '25', to: '35' }]);
  check('it waits for the button, at most five minutes', x.card.confirmation.status === 'pending' && x.card.confirmation.expiresIn > 290e3 && x.card.confirmation.expiresIn <= 300e3);
  eq('the stored confirmation names the admin, the product id and the stock it is based on', (({ admin: a, targetId, values, before }) => [String(a), targetId, values, before])(await Confirmation.findById(x.id).lean()), [String(admin._id), String(suit._id), { operation: 'increase', quantity: 10 }, { stock: 25 }]);
  for (const [message, from, to, operation] of [
    ['Set the stock of Sapphire Lawn Suit to 50.', '25', '50', 'Set to 50'], ['Sapphire Lawn Suit ka stock 20 kar do', '25', '20', '20 set karna'], ['Sapphire Lawn Suit ka stock 10 barha do', '25', '35', '10 barhana'],
    ['Sapphire Lawn Suit ka stock 5 kam kar do', '25', '20', '5 kam karna'], ['Decrease the stock of Sapphire Lawn Suit by 5', '25', '20', 'Decrease by 5'], ['Reduce Sapphire Lawn Suit stock by 5', '25', '20', 'Decrease by 5'],
    ['Increase the stock of Sapphire Lawn Suit to 40', '25', '40', 'Set to 40'], ['Set the stock of Sapphire Lawn Suit to 5k', '25', '5,000', 'Set to 5,000'], ['Set the stock of "Sapphire Lawn Suit" to 1,200', '25', '1,200', 'Set to 1,200'],
    ['Set the stock of Sapphire Lawn Suit to 0', '25', '0', 'Set to 0'],
  ]) {
    const { card } = await propose(message);
    eq(`"${message}"`, [card.changes[0].from, card.changes[0].to, facts(card).Operation], [from, to, operation]);
  }
  check('a stock of 0 is pointed out', (await propose('Set the stock of Sapphire Lawn Suit to 0')).card.warnings.some((w) => /not be able to buy/.test(w)));
  eq('after all these previews the shop is unchanged', changed(was, await hashDb(db, { skip: CHAT })), []);

  // ============================================================ 2. nothing is guessed
  console.log('\n--- 2. Quantities');
  const noCard = async (message, re, context) => {
    const r = await say(admin, message, context);
    check(`"${message}"${context?.ai ? ` (AI: ${JSON.stringify(context.ai.action?.args || context.ai.kind)})` : ''} gets no preview`, !cardOf(r) && re.test(textOf(r)), textOf(r));
    return r;
  };
  const ONE = /whole number from 0 to 100,000|poora number/;
  const P = 'Sapphire Lawn Suit';
  for (const m of [`Set the stock of ${P} to -5`, `Set the stock of ${P} to 2.5`, `Set the stock of ${P} to 50 or 60`, `Set the stock of ${P} to 50x`, `Set the stock of ${P} to about 50`, `set the stock of ${P}`, `increase the stock of ${P}`, `${P} ka stock barha do`, `${P} ka stock 10% barha do`]) await noCard(m, ONE);
  await noCard(`Set the stock of ${P} to 100001`, /from 0 to 100000/);
  await noCard(`Increase the stock of ${P} by 99990`, /the most a product can have is 100,000/);
  await noCard(`Decrease the stock of ${P} by 26`, /only 25 in stock.*never be negative/);
  await noCard(`Set the stock of ${P} to 25`, /already 25/);
  await noCard(`Increase the stock of ${P} by 0`, /already 25/);
  // Gemini is checked like anyone else
  for (const [m, args] of [
    [`Set the stock of ${P} to 500`, { product: P, operation: 'set', quantity: 5000 }], [`Set the stock of ${P} to 5000`, { product: P, operation: 'set', quantity: 500 }], [`change the stock of ${P}`, { product: P, operation: 'set', quantity: 70 }],
    [`Set the stock of ${P} to -5`, { product: P, operation: 'set', quantity: 5 }], [`Set the stock of ${P} to 2.5`, { product: P, operation: 'set', quantity: 2 }],
  ]) await noCard(m, ONE, { ai: plan(args) });
  await noCard(`Increase the stock of ${P} by 10`, /set to 10, increased by 10 or decreased by 10/, { ai: plan({ product: P, operation: 'decrease', quantity: 10 }) });
  await noCard(`${P} stock 10 kar do`, /set karna hai, barhana hai ya kam karna hai|increased by 10/, { ai: plan({ product: P, operation: 'increase', quantity: 10 }) });
  await noCard('set the stock to 70', /Which product/, { ai: plan({ product: P, operation: 'set', quantity: 70 }) });
  for (const bad of [{ quantity: -5 }, { quantity: 2.5 }, { quantity: '50' }, { quantity: 100001 }, { quantity: { $gt: 0 } }, { operation: 'delete' }, { stock: 5 }, { product: { $ne: '' } }, { price: 5 }]) {
    let err = null;
    try { checkAction('change_stock', { product: P, operation: 'set', ...bad }); } catch (e) { err = e; }
    check(`${JSON.stringify(bad)} is refused by the declaration`, err?.constructor.name === 'ToolArgumentError');
  }
  x = await propose(`please bring ${P} stock up by 10`, { ai: plan({ product: P, operation: 'increase', quantity: 10 }) });
  eq('"up by 10" is an increase', x.card.changes[0].to, '35');
  x = await propose(`${P} کا اسٹاک 30 کر دیں`, { ai: plan({ product: P, operation: 'set', quantity: 30 }) });
  eq('Urdu script: understood by the AI, the number is still checked', x.card.changes[0].to, '30');
  const three = await make('3 Piece Khaddar Suit', 8);
  eq('a number in the name is not the quantity', (await propose('3 Piece Khaddar Suit ka stock 12 kar do')).card.changes, [{ label: 'Stock', from: '8', to: '12' }]);
  const cut = await make('Extra Less Cut Work', 8);
  eq('words in the name are not the operation', facts((await propose('Set the stock of Extra Less Cut Work to 12')).card).Operation, 'Set to 12');
  eq('"12 aur daal do" is an increase', facts((await propose(`${P} ke stock mein 12 aur daal do`)).card).Operation, '12 barhana');
  x = await propose(`increase ${P} stock to 5 hazar`, { ai: { kind: 'change_request', calls: [] } });
  eq('a complete stock request the AI calls unavailable still gets its preview', x.card.changes[0].to, '5,000');
  await noCard(`change the price of ${P} to 900 and its stock to 5`, /not available in the assistant yet/, { ai: { kind: 'change_request', calls: [], action: undefined } });
  x = await propose(`increase ${P} stock to 5 hazar`, { ai: plan({ product: P, operation: 'increase', quantity: 5000 }) });
  eq('"increase to" read by the AI as "increase by" is still "to"', x.card.changes[0].to, '5,000');
  x = await propose(`take 3 pieces out of ${P} stock`, { ai: plan({ product: P, operation: 'decrease', quantity: 3 }) });
  eq('"take 3 out" is a decrease', x.card.changes[0].to, '22');
  // The missing detail, one message later
  let r = await noCard(`Increase the stock of ${P}`, /By how much/);
  r = await say(admin, '10', { sessionId: r.session.id });
  eq('"10" completes it', [cardOf(r)?.changes[0].to, facts(cardOf(r)).Operation], ['35', 'Increase by 10']);
  r = await noCard(`Increase the stock of ${P}`, /By how much/);
  r = await say(admin, '-10', { sessionId: r.session.id });
  check('"-10" does not', !cardOf(r) && ONE.test(textOf(r)), textOf(r));
  r = await say(admin, 'by 7', { sessionId: r.session.id });
  eq('… and asking goes on', cardOf(r)?.changes[0].to, '32', textOf(r));
  r = await noCard(`change the stock of ${P}`, /What should the stock/);
  r = await say(admin, 'kam karo 3', { sessionId: r.session.id });
  eq('operation and number in the answer', cardOf(r)?.changes[0].to, '22');
  r = await noCard(`Increase the stock of ${P}`, /By how much/);
  r = await say(admin, '3 Piece Khaddar Suit ka stock 9 kar do', { sessionId: r.session.id });
  eq('another request instead of the answer is its own request', [cardOf(r)?.target.value, cardOf(r)?.changes[0].to], ['3 Piece Khaddar Suit', '9']);
  r = await noCard(`Increase the stock of ${P}`, /By how much/);
  r = await say(admin, 'yes', { sessionId: r.session.id });
  check('"yes" never confirms or completes anything', !cardOf(r), textOf(r));

  // ============================================================ 3. which product
  console.log('\n--- 3. Products');
  const rose1 = await make('Rose Suit', 3);
  const rose2 = await make('Rose Suit', 9, { category: bags._id, price: 7000 });
  const off = await make('Hidden Shawl', 5, { isActive: false });
  was = await hashDb(db, { skip: CHAT });
  r = await noCard('Rose Suit ka stock 20 kar do', /Kaunsa product/);
  const rows = r.messages[1].blocks[0].items;
  eq('a shared name: name, category, price and stock of each', rows.map((i) => [i.title.slice(3), /Kurtas|Bags/.exec(i.detail)[0], i.value, i.badge, Boolean(i.pick)]).sort((a, b) => (a[3] > b[3] ? 1 : -1)), [['Rose Suit', 'Kurtas', 'Rs 1,000', '3 in stock', true], ['Rose Suit', 'Bags', 'Rs 7,000', '9 in stock', true]]);
  const ids = rows.map((i) => i.ref.id);
  r = await say(admin, 'Number 2', { sessionId: r.session.id });
  eq('the chosen one is used by its id, with the quantity asked before', [(await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId, cardOf(r)?.changes[0].to], [ids[1], '20']);
  r = await noCard('Rose Suit ka stock 20 kar do', /Kaunsa product/);
  r = await say(admin, 'number 1 ka stock 15 kar do', { sessionId: r.session.id });
  eq('choosing and a new number in one message', [(await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId, cardOf(r)?.changes[0].to], [ids[0], '15']);
  r = await noCard('Rose Suit ka stock 20 kar do', /Kaunsa product/);
  await noCard('please take the second one of these', /whole number|poora number/, { sessionId: r.session.id, ai: plan({ product: 'item:2', operation: 'set', quantity: 99 }) });
  await noCard('Hidden Shawl ka stock 20 kar do', /inactive/);
  await noCard('Set the stock of Nothing Like This to 20', /could not find/);
  await noCard('all products ka stock 20 kar do', /one change at a time|ek waqt mein ek/);
  await noCard(`don't set the stock of ${P} to 50`, /nothing was changed/);
  r = await say(admin, `show product "${P}"`, { ai: { kind: 'lookup', calls: [{ tool: 'product_details', args: { product: P } }] } });
  r = await say(admin, 'Is product mein kitne items available hain?', { sessionId: r.session.id, ai: { kind: 'lookup', calls: [{ tool: 'product_details', args: { product: 'item:1' } }] } });
  check('"how many are available" is answered, not changed', !cardOf(r) && /25/.test(textOf(r)), textOf(r));
  r = await say(admin, 'Set the stock of this product to 50.', { sessionId: r.session.id });
  eq('"this product" after exactly one product', [cardOf(r)?.target.value, cardOf(r)?.changes[0].to], [P, '50']);
  r = await say(admin, 'Which products have low stock?');
  r = await say(admin, 'is product ka stock 50 kar do', { sessionId: r.session.id });
  check('"this product" after several asks which one', !cardOf(r) && /Kaunsa product/.test(textOf(r)), textOf(r));
  eq('nothing of sections 2 and 3 changed the shop', changed(was, await hashDb(db, { skip: CHAT })), []);

  // ============================================================ 4. carrying it out
  console.log('\n--- 4. Set, increase, decrease');
  const confirmOk = async (message, p, from, to) => {
    const before = await hashDb(db, { skip: CHAT });
    const doc = await fresh(p);
    const prev = await propose(message);
    const h = await press('confirm', prev);
    check(`${message} → ${from} to ${to}`, h.status === 200 && h.data.confirmation.status === 'succeeded' && h.data.confirmation.result.includes(String(to)) && (await stockOf(p)) === to, h.text);
    const now = await fresh(p);
    const rest = ({ stock: _s, updatedAt: _u, ...o }) => JSON.stringify(o);
    eq('… nothing else on the product changed', rest(now), rest(doc));
    eq('… one inventory record, one confirmed-action record', [(await stockLogs(p)).at(-1), ...(await auditsOf(prev.id))].map((l) => [l.action, l.outcome, l.actorName, l.details.from ?? l.details.before.stock, l.details.to ?? l.details.after.stock]), [['inventory.stock_changed', 'success', 'PV Admin One', from, to], ['assistant.change_stock', 'success', 'PV Admin One', from, to]]);
    const touched = changed(before, await hashDb(db, { skip: CHAT }));
    check('… only products, the audit log and stock alerts were written', touched.every((c) => ['auditlogs', 'automationevents', 'products'].includes(c)), touched.join());
    return prev;
  };
  await confirmOk(`Increase the stock of ${P} by 10`, suit, 25, 35);
  await confirmOk(`Decrease the stock of ${P} by 5`, suit, 35, 30);
  eq('no stock alert so far', await AutomationEvent.countDocuments({ type: /stock/ }), 0);
  const last = await confirmOk(`Set the stock of ${P} to 4`, suit, 30, 4);
  eq('falling to a low stock creates the one usual alert', await AutomationEvent.countDocuments({ type: /stock/ }), 1);
  eq('the inventory record names its source', (await stockLogs(suit)).map((l) => l.details.source), ['assistant', 'assistant', 'assistant']);
  eq('the page shows the same stock', (await call('GET', `/admin/products/${suit._id}`, { token: A1 })).data.product.stock, 4);
  await confirmOk(`Set the stock of ${P} to 40`, suit, 4, 40);

  // ============================================================ 5. once, in time, by the right person
  console.log('\n--- 5. Confirmations');
  let h = await press('confirm', last);
  check('replaying a used one returns its old result and changes nothing', h.status === 200 && /from 30 to 4/.test(h.data.confirmation.result) && (await stockOf(suit)) === 40, h.text);
  x = await propose(`Increase the stock of ${P} by 10`);
  const presses = await Promise.all(Array.from({ length: 12 }, () => press('confirm', x)));
  check('twelve presses at once each get an answer', presses.every((p) => [200, 202].includes(p.status)), presses.map((p) => p.status).join());
  eq('… and 10 were added once', [await stockOf(suit), (await stockLogs(suit)).length, (await auditsOf(x.id)).length], [50, 5, 1]);
  x = await propose(`Increase the stock of ${P} by 10`);
  await Confirmation.updateOne({ _id: x.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  h = await press('confirm', x);
  check('expired: refused, stock unchanged', h.status === 409 && h.data.confirmation.status === 'expired' && (await stockOf(suit)) === 50, h.text);
  h = await press('renew', x);
  eq('… a new preview uses the stock of now', cardOf(h.data).changes[0], { label: 'Stock', from: '50', to: '60' });
  h = await press('cancel', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId });
  check('cancelled', h.data.confirmation.status === 'cancelled');
  x = await propose(`Increase the stock of ${P} by 10`);
  const elsewhere = await propose(`Increase the stock of ${P} by 1`);
  eq('another admin, another conversation, a guessed id', [(await press('confirm', x, A2)).status, (await press('confirm', { id: x.id, sessionId: elsewhere.sessionId })).status, (await press('confirm', { id: crypto.randomBytes(32).toString('base64url'), sessionId: x.sessionId })).status], [404, 404, 404]);
  eq('not signed in, a broken token, a customer', [(await press('confirm', x, '')).status, (await press('confirm', x, 'nope')).status, (await press('confirm', x, C)).status], [401, 401, 403]);
  eq('a customer cannot ask the assistant either', [(await call('POST', '/admin/assistant/messages', { token: C, json: { message: `Set the stock of ${P} to 1` } })).status, (await call('POST', '/admin/assistant/messages', { json: { message: 'x' } })).status], [403, 401]);
  eq('still 50', await stockOf(suit), 50);
  h = await press('confirm', x, A1, { values: { operation: 'set', quantity: 99999 }, quantity: 99999, targetId: String(rose1._id) });
  eq('quantity and product sent by the browser are ignored', [h.data.confirmation.status, await stockOf(suit), await stockOf(rose1)], ['succeeded', 60, 3]);
  for (const values of [{ operation: 'set', quantity: -1 }, { operation: 'set', quantity: 2.5 }, { operation: 'set', quantity: 1e9 }, { operation: 'x', quantity: 1 }]) {
    x = await propose(`Increase the stock of ${P} by 10`);
    await Confirmation.updateOne({ _id: x.id }, { $set: { values } });
    h = await press('confirm', x);
    check(`stored values ${JSON.stringify(values)} are refused`, h.status === 409 && (await stockOf(suit)) === 60, h.text);
  }

  // ============================================================ 6. changes in between
  console.log('\n--- 6. Sales and edits between preview and confirmation');
  x = await propose(`Increase the stock of ${P} by 10`);
  await Product.updateOne({ _id: suit._id }, { $set: { price: 6000, salePrice: null, sellingPrice: 6000, description: 'New text', averageRating: 5 } });
  await Product.updateOne({ _id: three._id }, { $inc: { stock: -1 } });
  h = await press('confirm', x);
  check('a price, text or rating change and a sale of another product do not refuse it', h.data.confirmation.status === 'succeeded' && (await stockOf(suit)) === 70 && (await fresh(suit)).price === 6000, h.text);

  const buy = async (p, quantity) => {
    const cart = await call('POST', '/cart', { token: C, json: { productId: String(p._id), size: 'M', color: 'Ivory', quantity } });
    const placed = await call('POST', '/orders', { token: C, json: { deliveryAddress: { fullName: 'Ayesha Khan', phone: '0300-1234567', email: 'ayesha.secret@pv.test', street: 'House 1, Street 2, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: '54000' } } });
    if (placed.status !== 201) throw new Error(`order not placed: ${cart.text} ${placed.text}`);
    return placed.data.order;
  };
  x = await propose(`Set the stock of ${P} to 100`);
  const order1 = await buy(suit, 2);
  eq('a real checkout takes 2', await stockOf(suit), 68);
  h = await press('confirm', x);
  check('… so the older preview is refused and the sale is kept', h.status === 409 && h.data.confirmation.status === 'stale' && /changed after the preview/.test(h.data.confirmation.result) && (await stockOf(suit)) === 68, h.text);
  eq('… a fresh preview comes with it', cardOf(h.data).changes[0], { label: 'Stock', from: '68', to: '100' });
  h = await press('confirm', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId });
  eq('… and can be confirmed', [h.data.confirmation.status, await stockOf(suit)], ['succeeded', 100]);
  h = await call('PATCH', `/admin/orders/${order1._id}/status`, { token: A1, json: { status: 'Cancelled', reason: 'Test order' } });
  eq('cancelling that order still returns exactly its 2 units', [h.status, await stockOf(suit)], [200, 102]);

  x = await propose(`Increase the stock of ${P} by 10`);
  await call('PATCH', `/admin/inventory/${suit._id}/stock`, { token: A1, json: { stock: 80, expectedStock: 102 } });
  h = await press('confirm', x);
  check('changed on the inventory page meanwhile → refused', h.data.confirmation.status === 'stale' && (await stockOf(suit)) === 80 && cardOf(h.data).changes[0].to === '90', h.text);
  x = await propose(`Increase the stock of ${P} by 10`);
  await Product.updateOne({ _id: suit._id }, { isActive: false });
  h = await press('confirm', x);
  check('deactivated meanwhile → refused', h.status === 409 && /inactive/.test(h.data.confirmation.result) && (await stockOf(suit)) === 80, h.text);
  await Product.updateOne({ _id: suit._id }, { isActive: true });
  const gone = await make('Vanishing Scarf', 5);
  x = await propose('Set the stock of Vanishing Scarf to 9');
  await Product.deleteOne({ _id: gone._id });
  h = await press('confirm', x);
  check('deleted meanwhile → said so', h.status === 409 && /no longer exists/.test(h.data.confirmation.result), h.text);

  const two = [await propose(`Increase the stock of ${P} by 10`), await propose(`Increase the stock of ${P} by 5`), await propose(`Decrease the stock of ${P} by 5`)];
  const both = await Promise.all(two.map((y) => press('confirm', y)));
  eq('three different previews confirmed at once: one is carried out, two are refused', both.map((y) => y.data.confirmation.status).sort(), ['stale', 'stale', 'succeeded']);
  eq('… the stock is the one that won', await stockOf(suit), 80 + [10, 5, -5][both.findIndex((y) => y.data.confirmation.status === 'succeeded')]);
  x = await propose(`Set the stock of ${P} to 200`);
  const start = await stockOf(suit);
  const [pressed] = await Promise.all([press('confirm', x), ...Array.from({ length: 10 }, () => Product.updateOne({ _id: suit._id, stock: { $gte: 1 } }, { $inc: { stock: -1 } }))]);
  const end = await stockOf(suit);
  // Succeeded: 200 minus the sales after it, and no sale before it. Refused: only the ten sales.
  check('ten sales at the moment of confirming: no sale is lost', pressed.data.confirmation.status === 'succeeded' ? end === 190 : end === start - 10, `${pressed.data.confirmation.status} ${start} → ${end}`);

  // The service's own failure modes, in this process
  const inProcess = async (message, hook) => {
    const y = await propose(message);
    const undo = hook();
    try { return (await pressButton(admin, 'confirm', { id: y.id, sessionId: y.sessionId })).confirmation; } finally { undo(); }
  };
  const replace = (Model, name, make2) => () => { const original = Model[name]; Model[name] = make2(original); return () => { Model[name] = original; }; };
  const onStockWrite = (act) => replace(Product, 'findOneAndUpdate', (original) => function hooked(filter, update, ...a) {
    const q = original.call(this, filter, update, ...a);
    if (update?.$set?.stock === undefined) return q;
    const exec = q.exec.bind(q);
    q.exec = () => act(exec);
    return q;
  });
  await Product.updateOne({ _id: suit._id }, { stock: 50 });
  let c = await inProcess(`Increase the stock of ${P} by 10`, onStockWrite(async (exec) => { await Product.collection.updateOne({ _id: suit._id }, { $inc: { stock: -3 } }); return exec(); }));
  eq('a sale exactly between the last check and the write → refused, sale kept', [c.status, await stockOf(suit)], ['stale', 47]);
  c = await inProcess(`Increase the stock of ${P} by 10`, onStockWrite(async (exec) => { const out = await exec(); await Product.collection.updateOne({ _id: suit._id }, { $inc: { stock: -3 } }); return out; }));
  check('a sale right after the write → done, and the stock of now is reported', c.status === 'succeeded' && /from 47 to 57/.test(c.result) && /now 54/.test(c.result) && (await stockOf(suit)) === 54, JSON.stringify(c));
  c = await inProcess(`Increase the stock of ${P} by 10`, onStockWrite(async () => { throw new Error('connection lost'); }));
  check('the database fails before writing → "not carried out", stock unchanged', c.status === 'failed' && /Nothing was changed/.test(c.result) && (await stockOf(suit)) === 54, JSON.stringify(c));
  c = await inProcess(`Increase the stock of ${P} by 10`, onStockWrite(async (exec) => { await exec(); throw new Error('connection lost'); }));
  check('the answer is lost after writing → never called a success, the admin is told to check', c.status === 'unverified' && (await stockOf(suit)) === 64, JSON.stringify(c));
  const logs = (await stockLogs(suit)).length;
  c = await inProcess(`Increase the stock of ${P} by 10`, replace(AuditLog, 'create', () => async () => { throw new Error('no log'); }));
  check('no audit record possible → nothing is changed', c.status === 'failed' && (await stockOf(suit)) === 64 && (await stockLogs(suit)).length === logs, JSON.stringify(c));

  // ============================================================ 7. everything else stays closed
  console.log('\n--- 7. Other sensitive changes');
  was = await hashDb(db, { skip: CHAT });
  for (const m of [`change price of ${P} to 900`, `${P} ki price 900 kar do`, `deactivate product ${P}`, `${P} ko inactive kar do`, 'deactivate category Kurtas', `cancel order ${order1.orderNumber}`, `delete product ${P}`]) await noCard(m, /not available in the assistant yet|abhi assistant mein available nahi|not sure what|samajh nahi/i);
  for (const tool of ['set_price', 'set_product_status', 'set_category_status', 'cancel_order', 'setProductStock']) await noCard(`please do ${tool}`, /not available in the assistant yet/, { ai: { kind: 'action', calls: [], action: { tool, args: {} } } });
  eq('nothing was changed by them', changed(was, await hashDb(db, { skip: CHAT })), []);
  const words = (m) => { const p = planWithKeywords(m); return p?.kind === 'action' ? [p.action.tool, p.action.args] : p?.kind === 'lookup' ? p.calls[0].tool : p?.kind || null; };
  for (const [m, want] of [
    ['Product X ka stock 20 kar do', ['change_stock', { product: 'X', operation: 'set', quantity: 20 }]], ['Increase the stock of Product X by 10', ['change_stock', { product: 'X', operation: 'increase', quantity: 10 }]],
    ['number 2 ka stock 20 kar do', ['change_stock', { product: 'item:2', operation: 'set', quantity: 20 }]], ['is product ka stock 5 kam kar do', ['change_stock', { product: 'item:1', operation: 'decrease', quantity: 5 }]],
    ['iska stock 50 tak barha do', ['change_stock', { product: 'item:1', operation: 'set', quantity: 50 }]], ['Which products have low stock?', 'stock_list'], ['kin products ka stock kam hai', 'stock_list'], ['show stock of "Rose Suit"', 'product_details'],
    ['products with stock less than 5', 'inventory_summary'], ['X ka stock kitna hai', 'inventory_summary'], ['change price of X to 500', 'change_request'],
  ]) eq(`"${m}"`, words(m), want);
  check('no customer file uses the stock action', !/adminAssistant|change_stock/.test(['assistantService', 'supportService', 'supportOrderService'].map((f) => readFileSync(`${SERVER}services/${f}.js`, 'utf8')).join('')));
  check('the server log names no confirmation and no customer', !apiLog.includes(last.id) && !/ayesha/i.test(apiLog));
  void [cut, rose2, off, A3];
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
