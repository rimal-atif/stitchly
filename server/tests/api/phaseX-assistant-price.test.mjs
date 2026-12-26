// Phase X (Admin AI Assistant, Phase 3D) — changing the regular and sale price of one product through the assistant
//
// Isolation: a SEPARATE test database ("<your db>_price_test") on the same MongoDB server, dropped again at the end, and a
// second copy of the API on port 5086 without Gemini, n8n or Chatwoot. Gemini is never called: its plans are stand-ins.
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
process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED = 'true'; // off by default
delete process.env.ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT;

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_price_test`;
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
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_price_test')) throw new Error('refusing to drop a non-test database');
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

const PORT = 5086;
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
  const admin = await person('PX Admin One', 'one@px.test', 'admin');
  const admin2 = await person('PX Admin Two', 'two@px.test', 'admin');
  const admin3 = await person('PX Admin Three', 'three@px.test', 'admin');
  const ayesha = await person('Ayesha Khan', 'ayesha.secret@px.test');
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
  const make = (name, price, extra = {}) => Product.create({ name, description: 'Plain', price, category: category._id, stock: 25, sizes: ['M'], colors: ['Ivory'], ...extra });
  const pricesOf = async (p) => (({ price, salePrice, sellingPrice }) => [price, salePrice ?? null, sellingPrice])(await fresh(p));
  const reset = (p, price, salePrice = null) => Product.updateOne({ _id: p._id }, { $set: { price, salePrice, sellingPrice: salePrice || price } });
  const plan = (args) => ({ kind: 'action', calls: [], action: { tool: 'change_price', args } });
  const facts = (card) => Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
  const rows = (card) => card.changes.map((c) => [c.label, c.from, c.to]);
  const priceLogs = (p) => AuditLog.find({ action: 'product.price_changed', targetId: String(p._id) }).sort({ createdAt: 1 }).lean();
  const CHAT_ONLY = ['adminactionconfirmations', 'adminchatmessages', 'adminchatsessions'];
  const noCard = async (message, re, context) => {
    const r = await say(admin, message, context);
    check(`"${message}"${context?.ai ? ` (AI: ${JSON.stringify(context.ai.action?.args || context.ai.kind)})` : ''} gets no preview`, !cardOf(r) && re.test(textOf(r)), textOf(r));
    return r;
  };

  // ============================================================ 1. previews
  console.log('\n--- 1. The preview: complete, and it changes nothing');
  const P = 'Black Lawn Suit';
  const suit = await make(P, 4000);
  const dress = await make('Ivory Frock', 5000, { salePrice: 4000, category: bags._id });
  eq('one action changes prices', ACTION_NAMES.filter((a) => /price/.test(a)), ['change_price']);
  let was = await hashDb(db, { skip: CHAT });
  const seen = await writesDuring(() => propose('Change the price of black lawn suit to 5000.'));
  let x = seen.out;
  eq('only the chat and the confirmation are written', seen.seen.filter((c) => !CHAT_ONLY.includes(c)), []);
  eq('title, product and link', [x.card.title, x.card.target.value, x.card.target.link.to], ['Change regular price', P, `/admin/products/${suit._id}`]);
  eq('category, number, status, operation, difference', facts(x.card), { Category: 'Kurtas', 'Product number': `#${String(suit._id).slice(-6)}`, Status: 'Active', Operation: 'Set the regular price to Rs 5,000', Difference: '+Rs 1,000 (+25%)' });
  eq('all three prices, now and proposed', rows(x.card), [['Regular price', 'Rs 4,000', 'Rs 5,000'], ['Sale price', 'None', 'None'], ['Customers pay', 'Rs 4,000', 'Rs 5,000']]);
  check('existing orders are said to keep their prices', x.card.impact.some((i) => /Existing orders keep their original item prices and totals/.test(i)));
  eq('no warning for an ordinary change', x.card.warnings, []);
  check('it waits for the button, at most five minutes', x.card.confirmation.status === 'pending' && x.card.confirmation.expiresIn > 290e3 && x.card.confirmation.expiresIn <= 300e3);
  eq('the stored confirmation names the admin, the product id, the exact operation and both prices', (({ admin: a, targetId, values, before }) => [String(a), targetId, values, before])(await Confirmation.findById(x.id).lean()), [String(admin._id), String(suit._id), { field: 'regular', operation: 'set', amount: 5000, unit: 'rupees' }, { price: 4000, salePrice: null }]);
  for (const [message, regular, sale, pays, difference] of [
    ['Set product Ivory Frock price to Rs 5,500.', 5500, 4000, 4000, '+Rs 500 (+10%)'], ['Increase the price of Ivory Frock by 500', 5500, 4000, 4000, '+Rs 500 (+10%)'], ['Decrease the price of Ivory Frock by 500', 4500, 4000, 4000, '−Rs 500 (−10%)'],
    ['Increase the price of Ivory Frock by 10%', 5500, 4000, 4000, '+Rs 500 (+10%)'], ['Decrease the price of Ivory Frock by 10 percent', 4500, 4000, 4000, '−Rs 500 (−10%)'], ['Increase the price of Ivory Frock to 6k', 6000, 4000, 4000, '+Rs 1,000 (+20%)'],
    ['Set sale price of product Ivory Frock to 4500.', 5000, 4500, 4500, '+Rs 500 (+12.5%)'], ['Remove the sale price from product Ivory Frock.', 5000, null, 5000, '+Rs 1,000 (+25%)'], ['Lower the sale price of Ivory Frock by 5%', 5000, 3800, 3800, '−Rs 200 (−5%)'],
    ['Increase the sale price of Ivory Frock by Rs. 100/-', 5000, 4100, 4100, '+Rs 100 (+2.5%)'], ['Ivory Frock ki price 5500 kar do', 5500, 4000, 4000, '+Rs 500 (+10%)'], ['Ivory Frock ki price 500 kam kar do', 4500, 4000, 4000, '−Rs 500 (−10%)'],
    ['Ivory Frock ki price 10% barha do', 5500, 4000, 4000, '+Rs 500 (+10%)'], ['Ivory Frock ki sale price 3900 kar do', 5000, 3900, 3900, '−Rs 100 (−2.5%)'], ['Ivory Frock ki sale price hata do', 5000, null, 5000, '+Rs 1,000 (+25%)'],
    ['put Ivory Frock on sale for 3,900', 5000, 3900, 3900, '−Rs 100 (−2.5%)'], ['delete the sale price of Ivory Frock', 5000, null, 5000, '+Rs 1,000 (+25%)'], ['add a sale price of 4200 to Ivory Frock', 5000, 4200, 4200, '+Rs 200 (+5%)'],
  ]) {
    const { card } = await propose(message);
    const show = (n) => (n ? `Rs ${n.toLocaleString('en-US')}` : /\b(?:ki|do)\b/.test(message) ? 'Koi nahi' : 'None');
    eq(`"${message}"`, [card.changes.map((c) => c.to), facts(card).Difference], [[show(regular), show(sale), show(pays)], difference]);
  }
  check('a regular price under a sale: customers keep paying the sale price', (await propose('Set product Ivory Frock price to 5500')).card.warnings.some((w) => /customers keep paying the sale price of Rs 4,000/.test(w)));
  eq('titles say which kind of change it is', [(await propose('Set sale price of product Ivory Frock to 4500.')).card.title, (await propose('Remove the sale price from product Ivory Frock.')).card.title], ['Change sale price', 'Remove sale price']);

  for (const [message, big] of [['Set the price of Black Lawn Suit to 5199', false], ['Set the price of Black Lawn Suit to 5200', true], ['Decrease the price of Black Lawn Suit by 29%', false], ['Decrease the price of Black Lawn Suit by 30%', true], ['Set the price of Black Lawn Suit to 40000', true], ['Set the sale price of Black Lawn Suit to 1000', true]]) {
    const w = (await propose(message)).card.warnings.filter((t) => /large (?:in|de)crease/.test(t));
    check(`"${message}" ${big ? 'warns about a large change' : 'is an ordinary change'}`, w.length === (big ? 1 : 0), w.join());
  }
  check('the warning shows previous and proposed price, difference and percentage', /large increase: from Rs 4,000 to Rs 40,000, a difference of Rs 36,000 \(900%\)/.test((await propose('Set the price of Black Lawn Suit to 40000')).card.warnings[0]));
  process.env.ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT = '10';
  eq('the limit for "large" is one setting', (await propose('Set the price of Black Lawn Suit to 4400')).card.warnings.length, 1);
  delete process.env.ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT;
  eq('after all these previews the shop is unchanged', changed(was, await hashDb(db, { skip: CHAT })), []);

  // ============================================================ 2. nothing is guessed
  console.log('\n--- 2. Amounts and rules');
  for (const m of [`increase the price of ${P}`, `${P} ki price barha do`]) await noCard(m, /By how much|kitni barhani/);
  for (const m of [`Set the price of ${P}`, `Set the price of ${P} to -5`, `Set the price of ${P} to 4500.50`, `Set the price of ${P} to 50,00`, `Set the price of ${P} to 5000 or 6000`, `Set the price of ${P} to 5000x`, `Set the price of ${P} to about 5000`, `Set the price of ${P} to $50`, `Set the price of ${P} to 50 dollars`, `Set the price of ${P} to 10%`, `change the price of ${P} by 500`, `Set the regular price of ${P} to 5000 and sale price to 4000`]) await noCard(m, /What exactly|regular price or the sale price/);
  for (const m of [`Increase the price of ${P} by 12.5%`, `Decrease the price of ${P} by 10% or 20%`, `Increase the price of ${P} by 10% and 500`, `Increase the price of ${P} by -10%`]) await noCard(m, /By how much/);
  await noCard(`give 10% discount on the price of ${P}`, /What exactly should the sale price/);
  await noCard(`Set the price of ${P} to 0`, /must be greater than 0/);
  await noCard(`Decrease the price of ${P} by 4000`, /must be greater than 0/);
  await noCard(`Decrease the price of ${P} by 5000`, /−Rs 1,000; a price must be greater than 0/);
  await noCard(`Decrease the price of ${P} by 100%`, /must be greater than 0/);
  await noCard(`Set the price of ${P} to 10000001`, /highest possible price is Rs 10,000,000/);
  await noCard(`Increase the price of ${P} by 9999000`, /highest possible price/);
  await noCard(`Set the price of ${P} to 4000`, /already Rs 4,000/);
  await noCard(`Set the sale price of ${P} to 4000`, /must be lower than the regular price \(Rs 4,000\)/);
  await noCard(`Set the sale price of ${P} to 4500`, /must be lower than the regular price/);
  await noCard(`Set the sale price of ${P} to 0`, /must be greater than 0/);
  await noCard(`Remove the sale price from ${P}`, /has no sale price/);
  await noCard(`Decrease the sale price of ${P} by 10%`, /has no sale price.*What exactly/);
  await noCard('Set product Ivory Frock price to 4000', /must stay above the sale price, which is Rs 4,000/);
  await noCard('Set product Ivory Frock price to 3500', /must stay above the sale price/);
  const odd = await make('Odd Scarf', 4999);
  let r = await noCard('Decrease the price of Odd Scarf by 10%', /Rs 4,499\.1, which is not a whole number of rupees, and prices are never rounded.*What exactly/);
  r = await say(admin, '4500', { sessionId: r.session.id });
  eq('… the exact price in the answer is used', cardOf(r)?.changes[0], { label: 'Regular price', from: 'Rs 4,999', to: 'Rs 4,500' });
  await Product.collection.updateOne({ _id: odd._id }, { $set: { price: 4999.5, sellingPrice: 4999.5 } });
  await noCard('Set the sale price of Odd Scarf to 4000', /not whole rupees/);
  await reset(odd, 4999);

  // The amount is the admin's, whatever the AI says
  for (const [ai, message, to] of [
    [{ product: P, field: 'regular', operation: 'set', amount: 500, unit: 'rupees' }, `Change the price of ${P} to 5000`, 'Rs 5,000'], [{ product: P, operation: 'set' }, `Increase the price of ${P} by 500`, 'Rs 4,500'],
    [{ product: P, field: 'regular', operation: 'increase' }, `Reduce the price of ${P} by 10%`, 'Rs 3,600'], [{ product: P, field: 'sale', operation: 'set' }, `Make the price of ${P} 4400`, 'Rs 4,400'],
  ]) eq(`AI said ${JSON.stringify(ai)}, the admin "${message}"`, (await propose(message, { ai: plan(ai) })).card.changes[0].to, to);
  await noCard(`increase the price of ${P}`, /By how much/, { ai: plan({ product: P, operation: 'increase', amount: 500, unit: 'rupees' }) });
  await noCard('change the price to 5000', /Which product/, { ai: plan({ product: 'Ivory Frock' }) });
  eq('a complete request the AI calls unavailable still becomes a preview', (await propose(`Change the price of ${P} to 5000`, { ai: { kind: 'change_request', calls: [] } })).card.changes[0].to, 'Rs 5,000');
  eq('a plan with an invented argument is dropped, the words are used', (await propose(`Change the price of ${P} to 5000`, { ai: plan({ product: P, price: 1 }) })).card.changes[0].to, 'Rs 5,000');
  r = await say(admin, `${P} کی قیمت 4500 کر دو`, { ai: plan({ product: P }) });
  check('Urdu script without a known direction is asked about', !cardOf(r) && /set karni hai|be set to/.test(textOf(r)), textOf(r));
  const prompts = [];
  await say(admin, `Change the price of ${P} to 5000`, { ai: plan({ product: P }), seen: prompts });
  check('Gemini is told the action but not asked for an amount, and gets no product data', /change_price/.test(prompts[0].system) && !prompts[0].schema.properties.action.properties.args.properties.amount && !/4000|4,000/.test(prompts[0].prompt));

  // ============================================================ 3. questions, names
  console.log('\n--- 3. Questions and products');
  r = await say(admin, 'What is the current price of product Ivory Frock?');
  const shown = JSON.stringify(r.messages.at(-1).blocks);
  check('the price question is answered with regular and sale price', !cardOf(r) && /4,000/.test(textOf(r)) && /"Regular price","value":"Rs 5,000"/.test(shown) && /"Sale price","value":"Rs 4,000"/.test(shown), shown);
  for (const m of ['Show me the current and sale price of product Ivory Frock.', 'Ivory Frock ki price kitni hai?']) { r = await say(admin, m); check(`"${m}" changes nothing`, !cardOf(r) && /4,000/.test(JSON.stringify(r.messages.at(-1))), textOf(r)); }
  r = await say(admin, 'What is the price of product Ivory Frock?');
  r = await say(admin, "Increase this product's price by 500.", { sessionId: r.session.id });
  eq('"this product" after exactly one product', [cardOf(r)?.target.value, cardOf(r)?.changes[0].to], ['Ivory Frock', 'Rs 5,500']);
  const rose1 = await make('Rose Suit', 3000, { stock: 3 });
  const rose2 = await make('Rose Suit', 7000, { stock: 9, category: bags._id, salePrice: 6500 });
  r = await noCard('Change the price of Rose Suit to 3500', /Which product/);
  const items = r.messages.at(-1).blocks[0].items;
  check('each choice shows category, price and stock', items.length === 2 && /Kurtas.*3,000.*3 in stock|Kurtas/.test(JSON.stringify(items)) && /Bags/.test(JSON.stringify(items)) && /6,500 \(was Rs 7,000\)/.test(JSON.stringify(items)) && /9 in stock/.test(JSON.stringify(items)), JSON.stringify(items));
  const ids = items.map((i) => i.ref.id);
  r = await say(admin, 'Number 2', { sessionId: r.session.id });
  eq('the chosen one gets the amount asked for before', [(await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId, (await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.values.amount], ids[1] === String(rose1._id) ? [ids[1], 3500] : [undefined, undefined]);
  await reset(rose2, 7000);
  r = await noCard('Increase the price of Rose Suit by 10%', /Which product/);
  r = await say(admin, 'the first one', { sessionId: r.session.id });
  check('… and 10% of exactly that product\'s price', (await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId === ids[0] && ['Rs 3,300', 'Rs 7,700'].includes(cardOf(r)?.changes[0].to), textOf(r));
  r = await noCard('3 Piece Khaddar Suit ki price 5000 kar do', /nahi mila/);
  await make('3 Piece Khaddar Suit', 6000);
  eq('a number in the name is not the price', (await propose('3 Piece Khaddar Suit ki price 5000 kar do')).card.changes[0].to, 'Rs 5,000');
  await noCard('Set the price of Nothing Like This to 20', /could not find/);
  await noCard('reduce the price of all products by 10%', /one change at a time/);
  await noCard(`don't change the price of ${P} to 5000`, /nothing was changed/);
  await noCard(`Change the price of ${P} to 900 and its stock to 5`, /not available/);
  r = await noCard(`increase the price of ${P}`, /By how much/);
  r = await say(admin, 'by 10%', { sessionId: r.session.id });
  eq('the answer completes the request', cardOf(r)?.changes[0], { label: 'Regular price', from: 'Rs 4,000', to: 'Rs 4,400' });
  r = await noCard(`Set the sale price of ${P}`, /What exactly should the sale price/);
  r = await say(admin, '3,600', { sessionId: r.session.id });
  eq('… for a sale price too', cardOf(r)?.changes[1], { label: 'Sale price', from: 'None', to: 'Rs 3,600' });
  r = await noCard('yes', /button/, { sessionId: r.session.id });
  eq('… and "yes" confirms nothing', (await pricesOf(suit)), [4000, null, 4000]);
  const hidden = await make('Hidden Shawl', 2000, { isActive: false });
  eq('an inactive product says so', facts((await propose('Set the price of Hidden Shawl to 2200')).card).Status, 'Inactive');

  // ============================================================ 4. carrying it out
  console.log('\n--- 4. Set, increase, decrease, sale');
  const confirmOk = async (message, p, want, said) => {
    const before = await hashDb(db, { skip: CHAT });
    const doc = await fresh(p);
    const prev = await propose(message);
    const h = await press('confirm', prev);
    check(`${message} → done`, h.status === 200 && h.data.confirmation.status === 'succeeded' && said.test(h.data.confirmation.result), h.text);
    eq('… regular, sale and customer price', await pricesOf(p), want);
    const rest = ({ price: _p, salePrice: _s, sellingPrice: _e, updatedAt: _u, ...o }) => JSON.stringify(o);
    eq('… nothing else on the product changed', rest(await fresh(p)), rest(doc));
    const [log] = await auditsOf(prev.id);
    eq('… the audit record: who, what, before, after, outcome', [log.action, log.outcome, log.actorName, log.targetId, log.targetLabel, log.details.request.operation, log.details.before, log.details.after], ['assistant.change_price', 'success', 'PX Admin One', String(p._id), p.name, /Remove/.test(message) ? 'remove' : log.details.request.operation, { price: doc.price, salePrice: doc.salePrice ?? null, sellingPrice: doc.sellingPrice }, { price: want[0], salePrice: want[1], sellingPrice: want[2] }]);
    eq('… and one price record', [(await priceLogs(p)).at(-1).outcome, (await priceLogs(p)).at(-1).actorName], ['success', 'PX Admin One']);
    const touched = changed(before, await hashDb(db, { skip: CHAT }));
    eq('… only products and the audit log were written', touched, ['auditlogs', 'products']);
    return prev;
  };
  const last = await confirmOk(`Change the price of ${P} to 5000`, suit, [5000, null, 5000], /regular price of Black Lawn Suit was changed from Rs 4,000 to Rs 5,000\. Customers now pay Rs 5,000\./);
  await confirmOk(`Increase the price of ${P} by 500`, suit, [5500, null, 5500], /from Rs 5,000 to Rs 5,500/);
  await confirmOk(`Decrease the price of ${P} by 10%`, suit, [4950, null, 4950], /to Rs 4,950/);
  await confirmOk(`Set the sale price of ${P} to 4500`, suit, [4950, 4500, 4500], /sale price of Black Lawn Suit was changed from none to Rs 4,500\. Customers now pay Rs 4,500/);
  await confirmOk(`Set the price of ${P} to 6000`, suit, [6000, 4500, 4500], /Customers now pay Rs 4,500/);
  eq('admin product, admin list and shop show it', await Promise.all([call('GET', `/admin/products/${suit._id}`, { token: A1 }).then((h) => [h.data.product.price, h.data.product.salePrice]), call('GET', '/admin/products?search=Black', { token: A1 }).then((h) => [h.data.products[0].price, h.data.products[0].salePrice]), call('GET', `/store/products/${suit._id}`).then((h) => [h.data.product.originalPrice, h.data.product.price])]), [[6000, 4500], [6000, 4500], [6000, 4500]]);
  await confirmOk(`Remove the sale price from ${P}`, suit, [6000, null, 6000], /sale price of Black Lawn Suit \(Rs 4,500\) was removed\. Customers now pay Rs 6,000/);

  // ============================================================ 5. once, in time, by the right person
  console.log('\n--- 5. Confirmations');
  let h = await press('confirm', last);
  check('replaying a used one returns its old result and changes nothing', h.status === 200 && /from Rs 4,000 to Rs 5,000/.test(h.data.confirmation.result) && (await fresh(suit)).price === 6000, h.text);
  const before5 = (await priceLogs(suit)).length;
  x = await propose(`Increase the price of ${P} by 10%`);
  const presses = await Promise.all(Array.from({ length: 12 }, () => press('confirm', x)));
  check('twelve presses at once each get an answer', presses.every((p) => [200, 202].includes(p.status)), presses.map((p) => p.status).join());
  eq('… and 10% were added once', [(await fresh(suit)).price, (await priceLogs(suit)).length - before5, (await auditsOf(x.id)).length], [6600, 1, 1]);
  x = await propose(`Increase the price of ${P} by 100`);
  await Confirmation.updateOne({ _id: x.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  h = await press('confirm', x);
  check('expired: refused, price unchanged', h.status === 409 && h.data.confirmation.status === 'expired' && (await fresh(suit)).price === 6600, h.text);
  await reset(suit, 7000);
  h = await press('renew', x);
  eq('… a new preview uses the price of now', cardOf(h.data).changes[0], { label: 'Regular price', from: 'Rs 7,000', to: 'Rs 7,100' });
  h = await press('cancel', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId });
  check('cancelled', h.data.confirmation.status === 'cancelled');
  x = await propose(`Increase the price of ${P} by 100`);
  const elsewhere = await propose(`Increase the price of ${P} by 1`);
  eq('another admin, another conversation, a guessed id', [(await press('confirm', x, A2)).status, (await press('confirm', { id: x.id, sessionId: elsewhere.sessionId })).status, (await press('confirm', { id: crypto.randomBytes(32).toString('base64url'), sessionId: x.sessionId })).status], [404, 404, 404]);
  eq('not signed in, a broken token, a customer', [(await press('confirm', x, '')).status, (await press('confirm', x, 'nope')).status, (await press('confirm', x, C)).status], [401, 401, 403]);
  eq('a customer or guest cannot ask either', [(await call('POST', '/admin/assistant/messages', { token: C, json: { message: `Set the price of ${P} to 1` } })).status, (await call('POST', '/admin/assistant/messages', { json: { message: 'x' } })).status], [403, 401]);
  eq('still 7000', await pricesOf(suit), [7000, null, 7000]);
  h = await press('confirm', x, A1, { values: { field: 'regular', operation: 'set', amount: 1, unit: 'rupees' }, amount: 1, targetId: String(rose1._id) });
  eq('amount and product sent by the browser are ignored', [h.data.confirmation.status, (await fresh(suit)).price, (await fresh(rose1)).price], ['succeeded', 7100, 3000]);
  for (const values of [{ field: 'regular', operation: 'set', amount: -1, unit: 'rupees' }, { field: 'regular', operation: 'set', amount: 10.5, unit: 'rupees' }, { field: 'regular', operation: 'set', amount: 1e9, unit: 'rupees' }, { field: 'stock', operation: 'set', amount: 5, unit: 'rupees' }, { field: 'sale', operation: 'set', amount: 9000, unit: 'rupees' }, { field: 'regular', operation: 'set', amount: 0, unit: 'rupees' }]) {
    x = await propose(`Increase the price of ${P} by 100`);
    await Confirmation.updateOne({ _id: x.id }, { $set: { values } });
    h = await press('confirm', x);
    check(`stored values ${JSON.stringify(values)} are refused`, h.status === 409 && (await fresh(suit)).price === 7100 && !(await fresh(suit)).salePrice, h.text);
  }

  // ============================================================ 6. changes in between
  console.log('\n--- 6. Changes between preview and confirmation');
  await reset(suit, 4000);
  x = await propose(`Change the price of ${P} to 5000`);
  await Product.updateOne({ _id: suit._id }, { $inc: { stock: -2 }, $set: { description: 'New text', averageRating: 5 } });
  await reset(rose1, 3100);
  h = await press('confirm', x);
  check('a sale, a text edit and another product\'s price do not refuse it', h.data.confirmation.status === 'succeeded' && (await fresh(suit)).price === 5000 && (await fresh(suit)).stock === 23, h.text);
  await reset(suit, 4000);
  x = await propose(`Change the price of ${P} to 5000`);
  await reset(suit, 4500);
  h = await press('confirm', x);
  check('the price became 4,500 meanwhile → refused, 4,500 kept', h.status === 409 && h.data.confirmation.status === 'stale' && /price or sale price of this product was changed after the preview/.test(h.data.confirmation.result) && (await fresh(suit)).price === 4500, h.text);
  eq('… a fresh preview comes with it', cardOf(h.data).changes[0], { label: 'Regular price', from: 'Rs 4,500', to: 'Rs 5,000' });
  check('… the old one stays refused', (await press('confirm', x)).data.confirmation.status === 'stale' && (await fresh(suit)).price === 4500);
  eq('… and the refusal is in the audit log', (await auditsOf(x.id)).map((l) => [l.action, l.outcome, l.summary]), [['assistant.action_rejected', 'failed', 'change_price: the record changed after the preview']]);
  for (const [message, act] of [[`Change the price of ${P} to 5000`, () => reset(suit, 4500, 4200)], [`Set the sale price of ${P} to 4000`, () => reset(suit, 4500, 4100)], [`Remove the sale price from ${P}`, () => reset(suit, 4500, 3000)], [`Set the sale price of ${P} to 4000`, () => reset(suit, 3900, 3000)]]) {
    const now = await pricesOf(suit);
    x = await propose(message);
    await act();
    const then = await pricesOf(suit);
    h = await press('confirm', x);
    check(`"${message}", prices ${now} → ${then} meanwhile → refused`, h.data.confirmation.status === 'stale' && JSON.stringify(await pricesOf(suit)) === JSON.stringify(then), h.text);
  }
  await reset(suit, 4000);
  x = await propose(`Increase the price of ${P} by 10%`);
  const form = await fresh(suit);
  h = await call('PUT', `/admin/products/${suit._id}`, { token: A1, json: { name: form.name, description: form.description, category: String(form.category), productType: form.productType, price: 4200, salePrice: '', stock: form.stock, expectedStock: form.stock, expectedPrice: 4000, expectedSalePrice: '', sizes: form.sizes, colors: form.colors, isActive: true, existingImages: '[]' } });
  check('the product page still saves a price', h.status === 200 && (await fresh(suit)).price === 4200, h.text);
  h = await press('confirm', x);
  check('… and refuses the older preview', h.data.confirmation.status === 'stale' && cardOf(h.data).changes[0].to === 'Rs 4,620', h.text);
  const gone = await make('Vanishing Scarf', 500);
  x = await propose('Set the price of Vanishing Scarf to 600');
  await Product.deleteOne({ _id: gone._id });
  h = await press('confirm', x);
  check('deleted meanwhile → said so', h.status === 409 && /no longer exists/.test(h.data.confirmation.result), h.text);
  await reset(suit, 4000);
  const three = [await propose(`Increase the price of ${P} by 100`), await propose(`Increase the price of ${P} by 200`), await propose(`Set the sale price of ${P} to 3500`)];
  const all = await Promise.all(three.map((y) => press('confirm', y)));
  eq('three previews confirmed at once: one is carried out, two are refused', all.map((y) => y.data.confirmation.status).sort(), ['stale', 'stale', 'succeeded']);
  eq('… the prices are those of the one that won', await pricesOf(suit), [[4100, null, 4100], [4200, null, 4200], [4000, 3500, 3500]][all.findIndex((y) => y.data.confirmation.status === 'succeeded')]);

  // The service's own failure modes, in this process
  const inProcess = async (message, hook) => {
    const y = await propose(message);
    const undo = hook();
    try { return (await pressButton(admin, 'confirm', { id: y.id, sessionId: y.sessionId })).confirmation; } finally { undo(); }
  };
  const replace = (Model, name, make2) => () => { const original = Model[name]; Model[name] = make2(original); return () => { Model[name] = original; }; };
  const onWrite = (act) => replace(Product, 'findOneAndUpdate', (original) => function hooked(filter, update, ...a) {
    const q = original.call(this, filter, update, ...a);
    const exec = q.exec.bind(q);
    q.exec = () => act(exec);
    return q;
  });
  await reset(suit, 4000);
  let c = await inProcess(`Increase the price of ${P} by 100`, onWrite(async (exec) => { await reset(suit, 4300); return exec(); }));
  eq('a price change exactly between the last check and the write → refused, it is kept', [c.status, (await fresh(suit)).price], ['stale', 4300]);
  c = await inProcess(`Increase the price of ${P} by 100`, onWrite(async (exec) => { const out = await exec(); await reset(suit, 4900); return out; }));
  check('changed again right after the write → done, and the price of now is reported', c.status === 'succeeded' && /from Rs 4,300 to Rs 4,400/.test(c.result) && /now Rs 4,900/.test(c.result), JSON.stringify(c));
  c = await inProcess(`Increase the price of ${P} by 100`, onWrite(async () => { throw new Error('connection lost'); }));
  check('the database fails before writing → "not carried out"', c.status === 'failed' && /Nothing was changed/.test(c.result) && (await fresh(suit)).price === 4900, JSON.stringify(c));
  c = await inProcess(`Increase the price of ${P} by 100`, onWrite(async (exec) => { await exec(); throw new Error('connection lost'); }));
  check('the answer is lost after writing → never called a success', c.status === 'unverified' && (await fresh(suit)).price === 5000, JSON.stringify(c));
  c = await inProcess(`Increase the price of ${P} by 100`, replace(AuditLog, 'create', () => async () => { throw new Error('no log'); }));
  check('no audit record possible → nothing is changed', c.status === 'failed' && (await fresh(suit)).price === 5000, JSON.stringify(c));

  // ============================================================ 7. orders
  console.log('\n--- 7. Orders keep the price they were placed at');
  await reset(suit, 4000);
  const address = { deliveryAddress: { fullName: 'Ayesha Khan', phone: '0300-1234567', email: 'ayesha.secret@px.test', street: 'House 1, Street 2, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: '54000' } };
  const toCart = (p, quantity) => call('POST', '/cart', { token: C, json: { productId: String(p._id), size: 'M', color: 'Ivory', quantity } });
  const buy = async (p, quantity) => {
    const cart = await toCart(p, quantity);
    const placed = await call('POST', '/orders', { token: C, json: address });
    if (placed.status !== 201) throw new Error(`order not placed: ${cart.text} ${placed.text}`);
    return placed.data.order;
  };
  const old = await buy(suit, 2);
  eq('a real checkout at Rs 4,000', [old.items[0].price, old.items[0].lineTotal, old.subtotal], [4000, 8000, 8000]);
  const views = async () => {
    const get = async (url, token) => { const o = await call('GET', url, { token }); if (o.status !== 200) throw new Error(`${url} ${o.status}`); return o.data; };
    const money = (o) => JSON.stringify([o.items.map((i) => [i.name, i.price, i.quantity, i.lineTotal]), o.subtotal, o.deliveryCharges, o.totalAmount]);
    const [mine, list, one, adminList] = [await get(`/orders/${old._id}`, C), await get('/orders/my-orders', C), await get(`/admin/orders/${old._id}`, A1), await get('/admin/orders', A1)];
    return { customerOrder: money(mine.order), customerList: list.orders.map((o) => o.totalAmount), adminOrder: money(one.order), adminList: adminList.orders.map((o) => o.totalAmount) };
  };
  const rawOrder = async () => mongoose.mongo.BSON.EJSON.stringify(await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(String(old._id)) }));
  // The order's own check runs right after it was placed; only then is the order at rest
  for (let i = 0; i < 60 && !(await Order.findById(old._id).lean()).verification?.checkedAt; i += 1) await sleep(100);
  const [rawBefore, viewsBefore] = [await rawOrder(), await views()];
  const mails = async () => JSON.stringify((await AutomationEvent.find({ type: /^order\./ }).sort({ createdAt: 1 }).lean()).map((e) => e));
  const mailsBefore = await mails();
  x = await propose(`Change the price of ${P} to 5000`);
  check('the preview points at the Pending order', x.card.warnings.some((w) => /1 Pending order contains this product. It keeps its price/.test(w)), x.card.warnings.join());
  await toCart(suit, 1);
  h = await press('confirm', x);
  check('confirmed', h.data.confirmation.status === 'succeeded', h.text);
  check('the order document is byte for byte the same', (await rawOrder()) === rawBefore, `${rawBefore}\n${await rawOrder()}`.slice(0, 6000));
  eq('customer history and details, admin list and details show the same amounts', await views(), viewsBefore);
  check('no order e-mail was created or changed', (await mails()) === mailsBefore);
  h = await call('GET', '/cart', { token: C });
  eq('the bag shows the new price and says it changed', [h.data.items?.[0]?.unitPrice ?? h.data.cart?.items[0].unitPrice, h.data.items?.[0]?.priceChanged ?? h.data.cart?.items[0].priceChanged], [5000, true]);
  const newer = (await call('POST', '/orders', { token: C, json: address })).data.order;
  eq('a new order uses the new price', [newer.items[0].price, newer.subtotal], [5000, 5000]);
  h = await call('PATCH', `/admin/orders/${old._id}/status`, { token: A1, json: { status: 'Confirmed' } });
  const mail = await AutomationEvent.findOne({ type: 'order.status_changed', 'payload.order.id': String(old._id) }).sort({ createdAt: -1 }).lean();
  const payload = JSON.stringify(mail);
  check('the confirmation e-mail of the old order still has Rs 4,000 and its total', h.status === 200 && /"unitPrice":4000/.test(payload) && /"lineTotal":8000/.test(payload) && !/"unitPrice":5000/.test(payload), `${h.text} ${payload}`.slice(0, 500));
  await confirmOk(`Set the sale price of ${P} to 4500`, suit, [5000, 4500, 4500], /Rs 4,500/);
  eq('a new order uses the sale price', (await buy(suit, 1)).items[0].price, 4500);

  // ============================================================ 8. the switch
  console.log('\n--- 8. The switch');
  const open = await propose(`Change the price of ${P} to 5200`);
  const expired = await propose(`Change the price of ${P} to 5300`);
  await Confirmation.updateOne({ _id: expired.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
  for (const value of ['', 'false', '0', 'no', 'maybe', undefined]) {
    if (value === undefined) delete process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED; else process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED = value;
    let refused = false;
    try { checkAction('change_price', {}); } catch { refused = true; }
    check(`switch ${JSON.stringify(value)} → the action does not exist`, refused);
  }
  await stopApi();
  await startApi();
  was = await hashDb(db, { skip: [...CHAT, 'auditlogs'] });
  h = await press('confirm', open);
  check('a preview made before is refused and says why', h.status === 409 && h.data.confirmation.status === 'failed' && /switched off/.test(h.data.confirmation.result), h.text);
  h = await press('renew', expired);
  check('… and cannot be renewed', h.status === 409 && /switched off/.test(h.text), h.text);
  for (const m of [`change price of ${P} to 900`, `${P} ki price 900 kar do`, `Remove the sale price from ${P}`]) await noCard(m, /not available in the assistant yet|abhi assistant mein available nahi/);
  await noCard(`change price of ${P} to 900`, /not available in the assistant yet/, { ai: plan({ product: P }) });
  await noCard(`change price of ${P} to 900`, /not available in the assistant yet/, { ai: { kind: 'change_request', calls: [] } });
  prompts.length = 0;
  await say(admin, 'help me', { ai: { kind: 'help', calls: [] }, seen: prompts });
  check('Gemini is not told about it', !/change_price/.test(JSON.stringify(prompts[0])) && /or to change prices, products \(other than their stock or status\)/.test(prompts[0].system));
  r = await say(admin, `What is the price of ${P}?`);
  check('the price question still works', /4,500/.test(textOf(r)), textOf(r));
  eq('nothing was changed', changed(was, await hashDb(db, { skip: [...CHAT, 'auditlogs'] })), []);
  for (const m of [`Increase the stock of ${P} by 10`, `Deactivate product ${P}`, `Activate product ${P}`]) check(`"${m}" still works`, (await press('confirm', await propose(m))).data.confirmation.status === 'succeeded');
  process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED = 'true';

  // ============================================================ 9. everything else stays closed
  console.log('\n--- 9. Other changes');
  was = await hashDb(db, { skip: CHAT });
  for (const m of [`cancel order ${old.orderNumber}`, `delete product ${P}`, `change the delivery price to 100`]) await noCard(m, /not available in the assistant yet|not sure what|could not find|Which product/i);
  for (const tool of ['set_price', 'setProductPrice', 'cancel_order', 'delete_product']) await noCard(`please do ${tool}`, /not available in the assistant yet/, { ai: { kind: 'action', calls: [], action: { tool, args: {} } } });
  eq('nothing was changed by them', changed(was, await hashDb(db, { skip: CHAT })), []);
  const words = (m) => { const p = planWithKeywords(m); return p?.kind === 'action' ? [p.action.tool, p.action.args] : p?.kind === 'lookup' ? [p.calls[0].tool, p.calls[0].args] : p?.kind || null; };
  for (const [m, want] of [
    ['Change the price of black lawn suit to 5000.', ['change_price', { product: 'black lawn suit' }]], ['iski price 500 barha do', ['change_price', { product: 'item:1' }]], ['number 2 ki price 900 kar do', ['change_price', { product: 'item:2' }]], ['take Rose Suit off sale', ['change_price', { product: 'Rose Suit' }]],
    ['end the sale on Rose Suit', ['change_price', { product: 'Rose Suit' }]], ['increase the price', ['change_price', {}]], ['X ka stock 20 kar do', ['change_stock', { product: 'X', operation: 'set', quantity: 20 }]], ['X ki price kya hai', ['product_details', { product: 'X' }]],
    ['aaj ki sales kitni hain', ['sales_report', { period: 'today' }]], ['aaj ki sale dikhao', ['sales_report', { period: 'today' }]], ['deactivate product X', ['deactivate_product', { product: 'X' }]],
  ]) eq(`"${m}"`, words(m), want);
  check('no customer file uses the price action', !/adminAssistant|change_price/.test(['assistantService', 'supportService', 'supportOrderService', 'whatsappService'].map((f) => readFileSync(`${SERVER}services/${f}.js`, 'utf8')).join('')));
  check('the server log names no confirmation and no customer', !apiLog.includes(last.id) && !/ayesha/i.test(apiLog));
  void [hidden, admin3, A3, Review, OrderAlert, LIMIT, AdminChatMessage, dress];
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
