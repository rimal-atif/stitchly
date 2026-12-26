// Phase W (Admin AI Assistant, Phase 3C) — switching products and categories on and off through the assistant
//
// Isolation: a SEPARATE test database ("<your db>_status_test") on the same MongoDB server, dropped again at the end, and a
// second copy of the API on port 5085 without Gemini, n8n or Chatwoot. Gemini is never called: its plans are stand-ins.
// Products, categories, customers and orders are made up; the real database is fingerprinted before and after.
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
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_status_test`;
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
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_status_test')) throw new Error('refusing to drop a non-test database');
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

const PORT = 5085;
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
  const admin = await person('PW Admin One', 'one@pw.test', 'admin');
  const admin2 = await person('PW Admin Two', 'two@pw.test', 'admin');
  const admin3 = await person('PW Admin Three', 'three@pw.test', 'admin');
  const ayesha = await person('Ayesha Khan', 'ayesha.secret@pw.test');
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

  // ------------------------------------------------------------ the shop of these tests
  const cat = (name, parent = null, isActive = true) => Category.create({ name, parentCategory: parent?._id || null, isActive, description: `About ${name}` });
  const make = (name, where, extra = {}) => Product.create({ name, description: 'Plain', price: 1000, category: where._id, stock: 10, sizes: ['M'], colors: ['Ivory'], images: ['/uploads/products/x.webp'], ...extra });
  const bags = await cat('Bags');
  const eastern = await cat('Eastern Wear');
  const lawn = await cat('Lawn', eastern);
  const silk = await cat('Silk', eastern);
  const old = await cat('Old Season', eastern, false); // switched off on its own
  const prints = await cat('Prints', lawn); // two levels down
  const black = await make('Black Lawn Suit', lawn, { price: 5500, salePrice: 5000, stock: 25 });
  const sky = await make('Sky Print Kurta', prints);
  const silkSuit = await make('Silk Suit', silk);
  const retired = await make('Retired Kurta', lawn, { isActive: false }); // switched off on its own
  const oldOne = await make('Season Shawl', old);
  const tote = await make('Beige Tote', bags);
  const direct = await make('Formal Gown', eastern);
  const address = { fullName: 'Ayesha Khan', phone: '0300-1234567', email: 'ayesha.secret@pw.test', street: 'House 1, Street 2, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: '54000' };
  let n = 0;
  const order = (products, orderStatus = 'Pending') => {
    const items = products.map((p) => ({ product: p._id, name: p.name, price: p.salePrice || p.price, size: 'M', color: 'Ivory', quantity: 1, lineTotal: p.salePrice || p.price }));
    const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
    return Order.create({ orderNumber: `STL-261217-PW${String(++n).padStart(3, '0')}`, customer: ayesha._id, items, subtotal, deliveryCharges: 250, totalAmount: subtotal + 250, deliveryAddress: address, orderStatus, stockReserved: true, statusHistory: [{ from: '', to: 'Pending', changedByRole: 'customer' }] });
  };

  const plan = (tool, args) => ({ kind: 'action', calls: [], action: { tool, args } });
  const facts = (card) => Object.fromEntries(card.facts.map((f) => [f.label, f.value]));
  const changesOf = (card) => card.changes.map((c) => [c.label, c.from, c.to]);
  const CHAT_ONLY = ['adminactionconfirmations', 'adminchatmessages', 'adminchatsessions'];
  const shop = async () => {
    const products = (await call('GET', '/store/products?limit=50')).data.products.map((p) => p.name).sort();
    const flat = (nodes) => nodes.flatMap((c) => [c.name, ...flat(c.subcategories)]);
    const categories = flat((await call('GET', '/store/categories')).data.categories).sort();
    return { products, categories };
  };
  const state = async () => ({ products: Object.fromEntries((await Product.find().sort({ name: 1 }).lean()).map((p) => [p.name, p.isActive])), categories: Object.fromEntries((await Category.find().sort({ name: 1 }).lean()).map((c) => [c.name, c.isActive])) });
  const noCard = async (message, re, context) => {
    const r = await say(admin, message, context);
    check(`"${message}"${context?.ai ? ` (AI: ${JSON.stringify(context.ai.action || context.ai.kind)})` : ''} gets no preview`, !cardOf(r) && re.test(textOf(r)), textOf(r));
    return r;
  };
  const all = () => hashDb(db, { skip: CHAT });
  // A confirmed change may touch one record (its status) and the audit log, and nothing else
  const only = (doc) => { const { isActive: _i, updatedAt: _u, ...rest } = doc; return JSON.stringify(rest); };
  const docsOf = async (Model) => new Map((await Model.find().lean()).map((d) => [String(d._id), d]));
  const confirmOk = async (message, doc, Model, isActive, context) => {
    const [before, pBefore, cBefore] = [await all(), await docsOf(Product), await docsOf(Category)];
    const prev = await propose(message, context);
    const h = await press('confirm', prev);
    check(`${message} → ${isActive ? 'active' : 'inactive'}`, h.status === 200 && h.data.confirmation.status === 'succeeded' && (await fresh(doc)).isActive === isActive, h.text);
    const different = [];
    for (const [was, M] of [[pBefore, Product], [cBefore, Category]]) for (const [id, d] of await docsOf(M)) if (JSON.stringify(d) !== JSON.stringify(was.get(id))) different.push([M.modelName, id, only(d) === only(was.get(id))]);
    eq('… exactly one record differs, and only in its status', different, [[Model.modelName, String(doc._id), true]]);
    eq('… besides it only the audit log was written: no order, event or message', changed(before, await all()), ['auditlogs', Model === Product ? 'products' : 'categories'].sort());
    const type = Model === Product ? 'product' : 'category';
    const own = await AuditLog.find({ action: `${type}.status_changed`, targetId: String(doc._id) }).sort({ createdAt: -1 }).limit(1).lean();
    eq('… the service recorded it once', own.map((l) => [l.outcome, l.actorName, l.details.changes]), [['success', 'PW Admin One', [{ field: 'isActive', from: !isActive, to: isActive }]]]);
    eq('… and so did the assistant', (await auditsOf(prev.id)).map((l) => [l.action, l.outcome, l.targetId, l.targetLabel, l.details.before, l.details.after, l.details.result]), [[`assistant.${isActive ? 'activate' : 'deactivate'}_${type}`, 'success', String(doc._id), doc.name, { isActive: !isActive }, { isActive }, 'succeeded']]);
    return { ...prev, h };
  };

  // ============================================================ 1. products
  console.log('\n--- 1. Products: preview, off and on again');
  eq('the new actions', ACTION_NAMES.slice(7, 11), ['activate_product', 'deactivate_product', 'activate_category', 'deactivate_category']);
  eq('what customers see at the start', await shop(), { products: ['Beige Tote', 'Black Lawn Suit', 'Formal Gown', 'Silk Suit', 'Sky Print Kurta'], categories: ['Bags', 'Eastern Wear', 'Kurtas', 'Lawn', 'Prints', 'Silk'] });
  const pending = await order([black, tote]);
  await order([black], 'Delivered');
  await order([black], 'Cancelled');
  let was = await all();
  const seen = await writesDuring(() => propose('Deactivate product Black Lawn Suit'));
  let x = seen.out;
  eq('a preview writes only the chat and the confirmation', seen.seen.filter((c) => !CHAT_ONLY.includes(c)), []);
  eq('name, category, price, stock, pending orders', [x.card.target.value, x.card.target.link.to, facts(x.card).Category, facts(x.card).Price, facts(x.card).Stock, facts(x.card)['Pending orders affected']], ['Black Lawn Suit', `/admin/products/${black._id}`, 'Lawn', 'Rs 5,000 (was Rs 5,500)', '25', '1']);
  eq('current and proposed status', changesOf(x.card), [['Status', 'Active', 'Inactive'], ['Shown in the shop', 'Yes', 'No']]);
  check('the Pending order is pointed out, nothing else is promised', x.card.warnings.length === 1 && /1 Pending order contains.*manual review/.test(x.card.warnings[0]) && x.card.impact.some((t) => /Nothing is deleted/.test(t)) && x.card.impact.some((t) => /no message is sent/.test(t)), JSON.stringify(x.card));
  check('it waits for the button, at most five minutes', x.card.confirmation.status === 'pending' && x.card.confirmation.expiresIn > 290e3 && x.card.confirmation.expiresIn <= 300e3);
  const stored = await Confirmation.findById(x.id).lean();
  eq('bound to admin, action and product id', [String(stored.admin), stored.action, stored.targetId, stored.before.isActive, stored.before.pendingOrders], [String(admin._id), 'deactivate_product', String(black._id), true, 1]);
  for (const [m, name, tool] of [
    ['Disable the black lawn suit.', 'Black Lawn Suit', 'deactivate_product'], ['Black Lawn Suit ko deactivate kar do.', 'Black Lawn Suit', 'deactivate_product'], ['product Black Lawn Suit ko band kar do', 'Black Lawn Suit', 'deactivate_product'],
    ['please hide "Black Lawn Suit" from the shop', 'Black Lawn Suit', 'deactivate_product'], ['make Black Lawn Suit inactive', 'Black Lawn Suit', 'deactivate_product'], ['turn off product Black Lawn Suit', 'Black Lawn Suit', 'deactivate_product'],
    ['Activate product Retired Kurta', 'Retired Kurta', 'activate_product'], ['Retired Kurta ko active kar do', 'Retired Kurta', 'activate_product'], ['enable Retired Kurta again', 'Retired Kurta', 'activate_product'],
  ]) {
    const { card, id } = await propose(m);
    eq(`"${m}"`, [card.target.value, (await Confirmation.findById(id).lean()).action], [name, tool]);
  }
  eq('after all these previews the shop is unchanged', changed(was, await all()), []);

  const orderDocs = async () => JSON.stringify(await Order.find().sort({ _id: 1 }).lean());
  const ordersBefore = await orderDocs();
  const off = await confirmOk('Deactivate product Black Lawn Suit', black, Product, false);
  check('the result names the Pending order', /now inactive.*cannot see it.*1 Pending order/.test(off.h.data.confirmation.result), off.h.data.confirmation.result);
  eq('the record keeps the number of Pending orders', (await auditsOf(off.id))[0].details.affected, { pendingOrders: 1 });
  check('customers no longer see it', !(await shop()).products.includes('Black Lawn Suit') && (await call('GET', `/store/products/${black._id}`)).status === 404);
  eq('… and cannot put it in the bag', (await call('POST', '/cart', { token: C, json: { productId: String(black._id), size: 'M', color: 'Ivory', quantity: 1 } })).status >= 400, true);
  check('the customer still sees the past and the Pending order with the old price', (await call('GET', `/orders/${pending._id}`, { token: C })).data.order.items[0].price === 5000);
  eq('every order is exactly as before', await orderDocs(), ordersBefore);
  await noCard('Deactivate product Black Lawn Suit', /already inactive/);
  await noCard('Activate product Beige Tote', /already active/);
  let r = await say(admin, 'Is product Black Lawn Suit currently active?');
  check('"is it active?" is answered, not changed', !cardOf(r) && /inactive/.test(textOf(r)) && r.messages.at(-1).blocks[1].items.some((i) => i.label === 'Status' && i.value === 'Inactive'), JSON.stringify(r.messages.at(-1)));
  await confirmOk('Black Lawn Suit ko activate kar do', black, Product, true);
  eq('price, sale price, stock, pictures and sizes came back as they were', (({ price, salePrice, stock, images, sizes }) => [price, salePrice, stock, images, sizes])(await fresh(black)), [5500, 5000, 25, ['/uploads/products/x.webp'], ['M']]);
  check('customers see it again', (await shop()).products.includes('Black Lawn Suit'));

  // ============================================================ 2. which product
  console.log('\n--- 2. Nothing is guessed');
  const rose1 = await make('Rose Suit', lawn, { stock: 3 });
  const rose2 = await make('Rose Suit', bags, { price: 7000, stock: 9, isActive: false });
  was = await all();
  r = await noCard('Deactivate product Rose Suit', /Which product/);
  const rows = r.messages.at(-1).blocks[0].items;
  eq('a shared name: category, status, price and stock of each', rows.map((i) => [/Lawn|Bags/.exec(i.detail)[0], /Active|Inactive/.exec(i.detail)[0], i.value, i.badge]).sort(), [['Bags', 'Inactive', 'Rs 7,000', '9 in stock'], ['Lawn', 'Active', 'Rs 1,000', '3 in stock']]);
  const at = rows.findIndex((i) => i.ref.id === String(rose1._id)) + 1;
  r = await say(admin, `Number ${at}`, { sessionId: r.session.id });
  eq('the chosen one is used by its id', (await Confirmation.findById(cardOf(r)?.confirmationId).lean())?.targetId, String(rose1._id));
  r = await noCard('Activate product Rose Suit', /Which product/);
  r = await say(admin, `Number ${at}`, { sessionId: r.session.id });
  check('choosing the one that is already active is refused', !cardOf(r) && /already active/.test(textOf(r)), textOf(r));
  await noCard('Deactivate product No Such Thing', /could not find/);
  await noCard('Deactivate product', /Which product/);
  await noCard('deactivate all products', /one change at a time/);
  await noCard('please do not deactivate product Beige Tote', /nothing was changed/i);
  await noCard('disable Eastern Wear', /no product called "Eastern Wear", but there is a category/);
  const OFFER = /activated or deactivated/;
  await noCard('change the status of Beige Tote', OFFER, { ai: plan('deactivate_product', { product: 'Beige Tote' }) });
  await noCard('activate product Retired Kurta', OFFER, { ai: plan('deactivate_product', { product: 'Retired Kurta' }) });
  await noCard('hide or activate product Beige Tote', OFFER, { ai: plan('deactivate_product', { product: 'Beige Tote' }) });
  await noCard('deactivate that product', /Which product/, { ai: plan('deactivate_product', { product: 'Beige Tote' }) });
  x = await propose('Beige Tote کو بند کر دیں', { ai: plan('deactivate_product', { product: 'Beige Tote' }) });
  eq('Urdu script: understood by the AI, shown in the preview', changesOf(x.card)[0], ['Status', 'Active', 'Inactive']);
  x = await propose('Deactivate product Beige Tote', { ai: { kind: 'change_request', calls: [] } });
  eq('a complete request the AI calls unavailable still gets its preview', x.card.target.value, 'Beige Tote');
  for (const bad of [{ product: { $ne: '' } }, { product: ['Beige Tote'] }, { isActive: false }, { id: String(tote._id) }, { status: 'inactive' }]) {
    let err = null;
    try { checkAction('deactivate_product', { product: 'Beige Tote', ...bad }); } catch (e) { err = e; }
    check(`${JSON.stringify(bad)} is refused by the declaration`, err?.constructor.name === 'ToolArgumentError');
  }
  await Product.collection.deleteOne({ _id: rose2._id });
  r = await say(admin, 'show product "Beige Tote"', { ai: { kind: 'lookup', calls: [{ tool: 'product_details', args: { product: 'Beige Tote' } }] } });
  r = await say(admin, 'Deactivate this product.', { sessionId: r.session.id });
  eq('"this product" after exactly one product', cardOf(r)?.target.value, 'Beige Tote');
  await Product.collection.insertOne(rose2.toObject());

  // ============================================================ 3. categories
  console.log('\n--- 3. Categories: what is affected');
  await order([sky]);
  await order([silkSuit, tote]);
  await order([retired]); // a product that is hidden anyway
  was = await all();
  r = await say(admin, 'Show me which products will be affected if I deactivate category Eastern Wear');
  check('asked as a question: the products by name, nothing prepared', !cardOf(r) && /5 products and 3 subcategories.*3 Pending orders/.test(textOf(r)), textOf(r));
  eq('… exactly those that would disappear', r.messages.at(-1).blocks[2].items.map((i) => i.title), ['Black Lawn Suit', 'Formal Gown', 'Rose Suit', 'Silk Suit', 'Sky Print Kurta']);
  r = await say(admin, 'Deactivate this category', { sessionId: r.session.id });
  eq('"this category" is the one just shown', cardOf(r)?.target.value, 'Eastern Wear');
  x = await propose('Eastern Wear category ko temporarily hide kar do.');
  eq('hierarchy and counts', [facts(x.card)['Parent category'], facts(x.card)['Subcategories affected'], facts(x.card)['Products affected'], facts(x.card)['Pending orders affected']], ['None (main category)', '3 of 4', '5 of 7', '3']);
  eq('current and proposed status', changesOf(x.card), [['Status', 'Active', 'Inactive'], ['Shown in the shop', 'Haan', 'Nahi']]);
  check('it says what is inactive on its own, and that only this category is written', x.card.impact.some((t) => /1 subcategories aur 1 products/.test(t)) && x.card.impact.some((t) => /Sirf is category ka status/.test(t)) && /3 Pending orders/.test(x.card.warnings[0]), JSON.stringify(x.card));
  for (const m of ['Deactivate the Eastern category.', 'Deactivate category Eastern Wear', 'disable "Eastern Wear" category', 'category Eastern Wear ko band kar do', 'turn off the Eastern Wear category']) eq(`"${m}"`, (await propose(m)).card.target.value, 'Eastern Wear');
  eq('a subcategory shows its parents', facts((await propose('Deactivate category Prints')).card)['Parent category'], 'Eastern Wear › Lawn');
  await cat('Lawn Prints Two', bags);
  r = await noCard('Deactivate category Prin', /Which category/);
  eq('several matches: parent and products of each, to choose from', r.messages.at(-1).blocks[0].items.map((i) => [i.title, i.detail, i.badge]), [['1. Lawn Prints Two', 'in Bags · 0 products', 'Active'], ['2. Prints', 'in Lawn · 1 product', 'Active']]);
  r = await say(admin, 'Number 2', { sessionId: r.session.id });
  eq('… by number', cardOf(r)?.target.value, 'Prints');
  await Category.deleteOne({ name: 'Lawn Prints Two' });
  await noCard('Deactivate category Shoes', /could not find a category/);
  await noCard('Activate category Bags', /already active/);
  await noCard('Deactivate category Old Season', /already inactive/);
  await noCard('deactivate all categories', /one change at a time/);
  eq('no question or preview changed anything', changed(was, await all()), []);

  console.log('\n--- 4. Categories: off, inside, and on again');
  const start = await state();
  const ordersNow = await orderDocs();
  const hid = await confirmOk('Deactivate category Eastern Wear', eastern, Category, false);
  check('the result gives the real figures', /Hidden with it: 3 subcategories and 5 products.*3 Pending orders/.test(hid.h.data.confirmation.result), hid.h.data.confirmation.result);
  eq('the record keeps the counts', (await auditsOf(hid.id))[0].details.affected, { subcategories: 4, inactiveSubcategories: 1, affectedSubcategories: 3, products: 7, inactiveProducts: 1, affectedProducts: 5, pendingOrders: 3 });
  eq('customers see only the rest', await shop(), { products: ['Beige Tote'], categories: ['Bags', 'Kurtas'] });
  eq('every other status is as before', await state(), { ...start, categories: { ...start.categories, 'Eastern Wear': false } });
  x = await propose('Deactivate category Lawn');
  check('a subcategory of a hidden one: 0 affected, and why', facts(x.card)['Products affected'] === '0 of 4' && /already cannot see it.*Eastern Wear/.test(x.card.warnings.join()), JSON.stringify(x.card));
  await confirmOk('Deactivate category Lawn', lawn, Category, false); // an intentional, individual decision
  x = await propose('Activate category Old Season');
  check('switching on under a hidden parent: says it stays invisible', changesOf(x.card)[1].join() === 'Shown in the shop,No,No' && /still will not see it.*Eastern Wear/.test(x.card.warnings.join()), JSON.stringify(x.card));
  x = await propose('Deactivate product Silk Suit');
  eq('a product in a hidden category is already not shown', changesOf(x.card)[1], ['Shown in the shop', 'No', 'No']);
  x = await propose('Activate product Retired Kurta');
  check('activating a product in a hidden category says so', /still will not see it.*Lawn, Eastern Wear/.test(x.card.warnings.join()), JSON.stringify(x.card));
  x = await propose('Activate category Eastern Wear');
  eq('on again: only what is active itself', [facts(x.card)['Subcategories affected'], facts(x.card)['Products affected'], x.card.warnings.length], ['1 of 4', '2 of 7', 0]);
  const shownAgain = await confirmOk('Activate category Eastern Wear', eastern, Category, true);
  check('… the result says the same', /Visible again with it: 1 subcategory and 2 products/.test(shownAgain.h.data.confirmation.result), shownAgain.h.data.confirmation.result);
  eq('Lawn, Old Season and Retired Kurta keep their own inactive status', await state(), { ...start, categories: { ...start.categories, Lawn: false } });
  eq('… so customers see exactly the rest', await shop(), { products: ['Beige Tote', 'Formal Gown', 'Silk Suit'], categories: ['Bags', 'Eastern Wear', 'Kurtas', 'Silk'] });
  await confirmOk('Activate category Lawn', lawn, Category, true);
  eq('back to the start', await state(), start);
  eq('no order was touched by any of this', await orderDocs(), ordersNow);
  eq('no automation event, so no e-mail', await AutomationEvent.countDocuments(), 0);

  // ============================================================ 5. changes in between
  console.log('\n--- 5. Changes between preview and confirmation');
  const meanwhile = async (name, message, act, undo, re = /changed after the preview/, freshCard = true) => {
    const p = await propose(message);
    await act();
    const between = await all();
    const h = await press('confirm', p);
    check(`${name} → refused`, h.status === 409 && ['stale', 'failed'].includes(h.data.confirmation.status) && re.test(h.data.confirmation.result), h.text);
    eq('… nothing was written but the audit log', changed(between, await all()), ['auditlogs']);
    if (freshCard) check('… a fresh preview comes with it', Boolean(cardOf(h.data)), h.text);
    else check('… without a new preview', (!h.data.messages.length || !cardOf(h.data)) && /already|no longer/.test(h.data.messages.at(-1)?.text || h.data.confirmation.result), h.text);
    await undo?.();
    return h;
  };
  const set = (doc, fields) => () => doc.constructor.collection.updateOne({ _id: doc._id }, { $set: fields });
  await meanwhile('the product was switched off by someone else', 'Deactivate product Silk Suit', set(silkSuit, { isActive: false }), set(silkSuit, { isActive: true }), undefined, false);
  await meanwhile('a new Pending order with the product', 'Deactivate product Silk Suit', () => order([silkSuit]), () => Order.deleteOne({ orderNumber: `STL-261217-PW${String(n).padStart(3, '0')}` }));
  await meanwhile('the category of the product was hidden', 'Deactivate product Silk Suit', set(silk, { isActive: false }), set(silk, { isActive: true }));
  for (const [name, act, undo] of [
    ['a subcategory was switched off', set(silk, { isActive: false }), set(silk, { isActive: true })],
    ['a subcategory was moved elsewhere', set(silk, { parentCategory: bags._id }), set(silk, { parentCategory: eastern._id })],
    ['a subcategory was added', () => cat('New Sub', lawn), () => Category.deleteOne({ name: 'New Sub' })],
    ['a product was added', () => make('New Product', prints), () => Product.deleteOne({ name: 'New Product' })],
    ['a product was switched off', set(sky, { isActive: false }), set(sky, { isActive: true })],
    ['a product left and another came (same count)', async () => { await set(sky, { category: bags._id })(); await set(tote, { category: prints._id })(); }, async () => { await set(sky, { category: prints._id })(); await set(tote, { category: bags._id })(); }],
    ['a new Pending order', () => order([direct]), () => Order.deleteOne({ orderNumber: `STL-261217-PW${String(n).padStart(3, '0')}` })],
  ]) await meanwhile(name, 'Deactivate category Eastern Wear', act, undo);
  await meanwhile('the category above was switched off', 'Deactivate category Lawn', set(eastern, { isActive: false }), set(eastern, { isActive: true }));
  await meanwhile('the category itself was switched off', 'Deactivate category Lawn', set(lawn, { isActive: false }), set(lawn, { isActive: true }), undefined, false);
  const gone = await make('Vanishing Scarf', bags);
  await meanwhile('the product was deleted', 'Deactivate product Vanishing Scarf', () => Product.collection.deleteOne({ _id: gone._id }), null, /no longer exists/, false);
  const goneCat = await cat('Vanishing');
  await meanwhile('the category was deleted', 'Deactivate category Vanishing', () => Category.collection.deleteOne({ _id: goneCat._id }), null, /no longer exists/, false);

  x = await propose('Deactivate product Silk Suit');
  await Product.updateOne({ _id: silkSuit._id }, { $set: { price: 1200, sellingPrice: 1200, description: 'New text', ratingAverage: 5 }, $inc: { stock: -2 } });
  let h = await press('confirm', x);
  const s = await fresh(silkSuit);
  check('a price, text or rating change and a sale do not refuse it, and are kept', h.data.confirmation.status === 'succeeded' && s.isActive === false && s.price === 1200 && s.stock === 8 && s.description === 'New text', h.text);
  await set(silkSuit, { isActive: true })();
  x = await propose('Deactivate category Bags');
  await set(bags, { name: 'Bags & Totes', description: 'New' })();
  h = await press('confirm', x);
  check('a new name or text of the category does not refuse it, and is kept', h.data.confirmation.status === 'succeeded' && (await fresh(bags)).name === 'Bags & Totes', h.text);
  await set(bags, { name: 'Bags', isActive: true })();
  await set(prints, { parentCategory: new mongoose.Types.ObjectId() })();
  await noCard('Deactivate category Prints', /not set up correctly/);
  await set(prints, { parentCategory: lawn._id })();
  await set(eastern, { parentCategory: lawn._id })();
  await noCard('Deactivate category Lawn', /not set up correctly/);
  await set(eastern, { parentCategory: null })();

  // ============================================================ 6. once, in time, by the right person
  console.log('\n--- 6. Confirmations');
  const logsOf = (doc) => AuditLog.countDocuments({ action: /status_changed/, targetId: String(doc._id), outcome: 'success' });
  let logs = await logsOf(tote);
  x = await propose('Deactivate product Beige Tote');
  const elsewhere = await propose('Deactivate product Silk Suit');
  eq('another admin, another conversation, a guessed id', [(await press('confirm', x, A2)).status, (await press('confirm', { id: x.id, sessionId: elsewhere.sessionId })).status, (await press('confirm', { id: crypto.randomBytes(32).toString('base64url'), sessionId: x.sessionId })).status], [404, 404, 404]);
  eq('not signed in, a broken token, a customer', [(await press('confirm', x, '')).status, (await press('confirm', x, 'nope')).status, (await press('confirm', x, C)).status], [401, 401, 403]);
  eq('a customer cannot ask the assistant either', (await call('POST', '/admin/assistant/messages', { token: C, json: { message: 'Deactivate product Beige Tote' } })).status, 403);
  eq('still active', (await fresh(tote)).isActive, true);
  const presses = await Promise.all(Array.from({ length: 12 }, () => press('confirm', x, A1, { targetId: String(silkSuit._id), action: 'activate_category', values: { isActive: true } })));
  check('twelve presses at once, with other data from the browser, each get an answer', presses.every((p) => [200, 202].includes(p.status)), presses.map((p) => p.status).join());
  eq('… one product was switched off, once', [(await fresh(tote)).isActive, (await fresh(silkSuit)).isActive, (await logsOf(tote)) - logs, (await auditsOf(x.id)).length], [false, true, 1, 1]);
  await set(tote, { isActive: true })();
  h = await press('confirm', x);
  check('replaying it later returns the old result and changes nothing', h.status === 200 && (await fresh(tote)).isActive === true, h.text);
  for (const [message, doc] of [['Deactivate product Beige Tote', tote], ['Deactivate category Bags', bags]]) {
    x = await propose(message);
    await Confirmation.updateOne({ _id: x.id }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    h = await press('confirm', x);
    check(`${message}: expired → refused`, h.status === 409 && h.data.confirmation.status === 'expired' && (await fresh(doc)).isActive === true, h.text);
    h = await press('renew', x);
    check('… a new preview is possible', cardOf(h.data)?.target.value === doc.name, h.text);
    h = await press('cancel', { id: cardOf(h.data).confirmationId, sessionId: x.sessionId });
    h = await press('confirm', { id: h.data.confirmation.id, sessionId: x.sessionId });
    check('… and a cancelled one never runs', h.data.confirmation.status === 'cancelled' && (await fresh(doc)).isActive === true, h.text);
  }
  x = await propose('Deactivate product Beige Tote');
  await Confirmation.updateOne({ _id: x.id }, { $set: { values: { isActive: true } } });
  h = await press('confirm', x);
  check('stored values that do not belong there are refused', h.status === 409 && (await fresh(tote)).isActive === true, h.text);
  const two = [await propose('Deactivate category Eastern Wear'), await propose('Deactivate category Eastern Wear'), await propose('Deactivate category Lawn')];
  logs = await logsOf(eastern);
  const raced = await Promise.all(two.map((y) => press('confirm', y)));
  const ends = raced.map((y) => y.data.confirmation.status);
  const [e1, l1] = [(await fresh(eastern)).isActive, (await fresh(lawn)).isActive];
  check('three previews of the same branch confirmed at once: each result is true', ends.slice(0, 2).filter((v) => v === 'succeeded').length === (e1 ? 0 : 1) && (ends[2] === 'succeeded') === !l1 && (await logsOf(eastern)) - logs === (e1 ? 0 : 1) && ends.every((v) => ['succeeded', 'stale', 'failed'].includes(v)), `${ends} ${e1} ${l1}`);
  await set(eastern, { isActive: true })();
  await set(lawn, { isActive: true })();

  // ============================================================ 7. failures
  console.log('\n--- 7. Failures on the way');
  const inProcess = async (message, hook) => {
    const y = await propose(message);
    const undo = hook();
    try { return { ...(await pressButton(admin, 'confirm', { id: y.id, sessionId: y.sessionId })), cid: y.id }; } finally { undo(); }
  };
  const replace = (Model, name, make2) => () => { const original = Model[name]; Model[name] = make2(original); return () => { Model[name] = original; }; };
  const onWrite = (Model, act) => replace(Model, 'findOneAndUpdate', (original) => function hooked(filter, update, ...a) {
    const q = original.call(this, filter, update, ...a);
    if (typeof update?.isActive !== 'boolean') return q;
    const exec = q.exec.bind(q);
    q.exec = () => act(exec);
    return q;
  });
  for (const [type, Model, doc, message] of [['product', Product, tote, 'Deactivate product Beige Tote'], ['category', Category, eastern, 'Deactivate category Eastern Wear']]) {
    const others = await state();
    let c = await inProcess(message, onWrite(Model, async () => { throw new Error('connection lost'); }));
    check(`${type}: the database fails before writing → "not carried out"`, c.confirmation.status === 'failed' && /Nothing was changed/.test(c.confirmation.result) && (await fresh(doc)).isActive === true, JSON.stringify(c.confirmation));
    eq('… no part of the hierarchy was changed', await state(), others);
    c = await inProcess(message, onWrite(Model, async (exec) => { await Model.collection.updateOne({ _id: doc._id }, { $set: { isActive: false } }); return exec(); }));
    check(`${type}: switched by someone else exactly before the write → refused`, c.confirmation.status === 'stale', JSON.stringify(c.confirmation));
    await set(doc, { isActive: true })();
    c = await inProcess(message, onWrite(Model, async (exec) => { await exec(); throw new Error('connection lost'); }));
    check(`${type}: the answer is lost after writing → never called a success, the admin is told to check`, c.confirmation.status === 'unverified' && /check the record/i.test(c.confirmation.result) && (await auditsOf(c.cid))[0].outcome === 'failed', JSON.stringify(c.confirmation));
    await set(doc, { isActive: true })();
    c = await inProcess(message, replace(AuditLog, 'create', () => async () => { throw new Error('no log'); }));
    check(`${type}: no audit record possible → nothing is changed`, c.confirmation.status === 'failed' && (await fresh(doc)).isActive === true, JSON.stringify(c.confirmation));
    const failing = replace(Order, 'find', () => () => { throw new Error('no answer'); });
    let undo = failing();
    r = await say(admin, message);
    undo();
    check(`${type}: Pending orders cannot be read → no preview, and why`, !cardOf(r) && /Pending orders could not be checked/.test(textOf(r)), textOf(r));
    c = await inProcess(message, failing);
    check(`${type}: … nor a confirmation`, c.confirmation.status === 'failed' && (await fresh(doc)).isActive === true, JSON.stringify(c.confirmation));
  }
  let c = await inProcess('Deactivate category Eastern Wear', onWrite(Category, async (exec) => { const out = await exec(); await set(sky, { isActive: false })(); return out; }));
  check('a product changed at the very moment: done, but the figures are not claimed', c.confirmation.status === 'succeeded' && /changed at the same moment/.test(c.confirmation.result) && !/Hidden with it/.test(c.confirmation.result), JSON.stringify(c.confirmation));
  await set(sky, { isActive: true })();
  await set(eastern, { isActive: true })();
  // An order placed between the first check and the write
  c = await inProcess('Deactivate product Beige Tote', replace(AuditLog, 'create', (original) => async function hooked(...a) { await order([tote]); return original.apply(this, a); }));
  check('a Pending order placed while it is being confirmed → refused', c.confirmation.status === 'stale' && (await fresh(tote)).isActive === true, JSON.stringify(c.confirmation));

  // ============================================================ 8. Pending orders afterwards
  console.log('\n--- 8. The order check and a hidden product');
  const waiting = await order([silkSuit]);
  await confirmOk('Deactivate category Silk', silk, Category, false);
  h = await call('POST', `/admin/automation/orders/${waiting._id}/verify`, { token: A1 });
  let w = await fresh(waiting);
  check('the automatic check sends it to review, as the preview said', w.orderStatus === 'Pending' && w.verification.status === 'failed' && /hidden category/.test(JSON.stringify(w.verification.failures)), h.text);
  eq('… price, items and total are untouched', [w.items[0].price, w.items.length, w.totalAmount], [1000, 1, 1250]);
  await confirmOk('Activate category Silk', silk, Category, true);
  h = await call('PATCH', `/admin/orders/${waiting._id}/status`, { token: A1, json: { status: 'Confirmed' } });
  w = await fresh(waiting);
  check('the admin can still confirm it', h.status === 200 && w.orderStatus === 'Confirmed', h.text);

  // ============================================================ 9. everything else
  console.log('\n--- 9. Words, and what stays closed');
  was = await all();
  for (const m of ['change price of Beige Tote to 900', `cancel order ${pending.orderNumber}`, 'delete product Beige Tote', 'delete category Bags', 'turn off automatic confirmation', 'deactivate customer Ayesha Khan']) await noCard(m, /not available in the assistant yet|not sure what/);
  for (const tool of ['set_price', 'delete_product', 'cancel_order', 'setCategoryStatus', 'delete_category']) await noCard(`please do ${tool}`, /not available in the assistant yet/, { ai: plan(tool, {}) });
  eq('nothing was changed by them', changed(was, await all()), []);
  const words = (m) => { const p = planWithKeywords(m, { listed: { product: 2 } }); return p?.kind === 'action' ? [p.action.tool, p.action.args] : p?.kind === 'lookup' ? [p.calls[0].tool, p.calls[0].args] : p?.kind || null; };
  for (const [m, want] of [
    ['Deactivate this product.', ['deactivate_product', { product: 'item:1' }]], ['isko deactivate kar do', ['deactivate_product', { product: 'item:1' }]], ['number 2 ko band kar do', ['deactivate_product', { product: 'item:2' }]],
    ['Activate product X Y.', ['activate_product', { product: 'X Y' }]], ['Product Rose ko deactivate kar do.', ['deactivate_product', { product: 'Rose' }]], ['set product "Active Wear Set" to inactive', ['deactivate_product', { product: 'Active Wear Set' }]],
    ['unhide the Rose Suit', ['activate_product', { product: 'Rose Suit' }]], ['switch on category Lawn', ['activate_category', { category: 'Lawn' }]], ['Active Wear category ko band kar do', ['deactivate_category', { category: 'Active Wear' }]],
    ['is category ko hide kar do', ['deactivate_category', { category: 'item:1' }]], ['category ko chalu kar do', ['activate_category', {}]],
    ['Is product X currently active?', ['product_details', { product: 'X' }]], ['kya category Lawn active hai?', ['category_status', { category: 'Lawn' }]], ['What happens if I deactivate the Lawn category?', ['category_status', { category: 'Lawn' }]],
    ['show inactive products', ['search_products', {}]], ['kitni categories inactive hain', ['categories_overview', { status: 'inactive' }]], ['hide review #a1b2c3', ['hide_review', { review: '#a1b2c3' }]],
    ['alert band kar do', ['close_alert', { how: 'resolve' }]], ['disable automatic confirmation', 'change_request'], ['turn off whatsapp', 'change_request'],
  ]) eq(`"${m}"`, words(m), want);
  check('no customer file uses these actions', !/adminAssistant|statusImpact/.test(['assistantService', 'supportService', 'supportOrderService', 'whatsappService'].map((f) => readFileSync(`${SERVER}services/${f}.js`, 'utf8')).join('')));
  check('the server log names no confirmation and no customer', !apiLog.includes(off.id) && !/ayesha/i.test(apiLog));
  void [oldOne, admin3, A3];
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
