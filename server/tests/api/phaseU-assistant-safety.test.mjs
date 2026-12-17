// Phase U (Admin AI Assistant, Phase 3A) — safety groundwork: exact numbers, products that share a name, field-level checks,
// the price-only service and old product forms. Prices cannot be changed by the assistant; that is checked too.
//
// Isolation: a SEPARATE test database ("<your db>_safety_test") on the same MongoDB server, dropped again at the end, and a
// second copy of the API on port 5083 without Gemini, n8n or Chatwoot. The real database is fingerprinted before and after.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
process.env.NODE_ENV = 'test';
process.env.N8N_WEBHOOK_BASE_URL = '';

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const mainDbName = testUri.pathname.replace(/^\//, '') || 'test';
const TEST_DB = `${mainDbName}_safety_test`;
testUri.pathname = `/${TEST_DB}`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const svc = (name) => import(new URL(`../../services/${name}.js`, import.meta.url));
const model = async (name) => (await import(new URL(`../../models/${name}.js`, import.meta.url))).default;

const mainConn = await mongoose.createConnection(mainUri).asPromise();
const fingerprint = async () => {
  const out = {};
  for (const c of ['users', 'products', 'categories', 'orders', 'carts', 'reviews', 'auditlogs', 'automationevents']) {
    const docs = await mainConn.db.collection(c).find().sort({ _id: 1 }).toArray();
    out[c] = crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(docs)).digest('hex').slice(0, 16);
  }
  return JSON.stringify(out);
};
const before = await fingerprint();

await mongoose.connect(testUri.toString());
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_safety_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

const [Product, User, Category, AuditLog] = await Promise.all(['Product', 'User', 'Category', 'AuditLog'].map(model));
const products = await svc('productAdminService');
const inventory = await svc('inventoryService');
const categories = await svc('categoryAdminService');
const versions = await svc('fieldVersions');
const { numberIn, numberWasSaid } = await svc('adminAssistant/numbers');
const { findProductTarget } = await svc('adminAssistant/productTarget');
const { wasSaid } = await svc('adminAssistant/actions/target');
const { ACTION_NAMES } = await svc('adminAssistant/actions/registry');

const PORT = 5083;
const api = spawn(process.execPath, ['server.js'], {
  cwd: SERVER,
  env: { ...process.env, PORT: String(PORT), MONGO_URI: testUri.toString(), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '', TRUST_PROXY: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (d) => { apiLog += d; });
api.stderr.on('data', (d) => { apiLog += d; });
const call = async (method, url, { token, json, form, ip } = {}) => {
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) };
  let body = form;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const t0 = performance.now();
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, { method, headers, body });
  return { status: r.status, data: await r.json().catch(() => null), retryAfter: r.headers.get('retry-after'), ms: performance.now() - t0 };
};
const formOf = (o) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); return f; };

/** Runs `intruder` once, right before the next call of Model[method] (between a service's read and its write). */
const interleave = (Model, method, intruder) => {
  const original = Model[method];
  let used = false;
  Model[method] = function hooked(...args) {
    if (used) return original.apply(this, args);
    used = true;
    Model[method] = original;
    const query = original.apply(this, args);
    const exec = query.exec.bind(query);
    query.exec = async (...a) => { await intruder(); return exec(...a); };
    return query;
  };
  return () => { Model[method] = original; return used; };
};

const stockOf = async (p) => (await Product.findById(p._id).lean())?.stock;
const audits = (filter) => AuditLog.find(filter).sort({ createdAt: 1 }).lean();
const rejection = (p) => p.then(() => null, (e) => e);

try {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { /* starting */ }
    if (i === 79) throw new Error(`test API did not start:\n${apiLog}`);
  }

  const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
  const admin = await User.create({ name: 'PU Admin', email: 'admin@pu.test', password: adminPw, role: 'admin' });
  const customer = await User.create({ name: 'PU Customer', email: 'customer@pu.test', password: adminPw, role: 'customer' });
  const T = jwt.sign({ id: String(admin._id), role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const C = jwt.sign({ id: String(customer._id), role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const cat = await Category.create({ name: 'PU Category' });
  const mk = (o) => Product.create({ name: 'PU Suit', description: 'Plain', price: 4000, category: cat._id, stock: 20, sizes: ['S', 'M'], colors: ['Ivory'], ...o });
  const editorForm = (p, o = {}) => ({ name: p.name, description: p.description, category: String(p.category), productType: p.productType, price: p.price, stock: p.stock, expectedStock: p.stock, expectedPrice: p.price, expectedSalePrice: p.salePrice ?? '', sizes: p.sizes, colors: p.colors, isActive: p.isActive, existingImages: [], ...o });
  const price = async (p) => { const d = await Product.findById(p._id).lean(); return [d.price, d.salePrice ?? null, d.sellingPrice]; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const put = (p, body) => call('PUT', `/admin/products/${p._id}`, { token: T, form: formOf(body) });
  const sell = (p, n = 2) => Product.collection.updateOne({ _id: p._id }, { $inc: { stock: -n }, $set: { updatedAt: new Date() } });

  // ============================================================ 1. exact numbers
  console.log('\n--- 1. Exact numbers');
  for (const [text, want] of [
    ['5000', 5000], ['5,000', 5000], ['5k', 5000], ['5K', 5000], ['5 k', 5000], ['5 hazar', 5000], ['5 hazaar', 5000], ['5hazar', 5000], ['5 thousand', 5000],
    ['1.5k', 1500], ['2 lakh', 200000], ['1,50,000', 150000], ['150,000', 150000], ['1,234,567', 1234567], ['Rs 5,000', 5000], ['Rs.5,000/-', 5000], ['PKR 5000', 5000],
    ['5000 rupees', 5000], ['5000rs', 5000], ['0', 0], ['set the price to 5000.', 5000], ['price 5000 kar do', 5000], ['"5000"', 5000], ['5000 yes, 5,000', 5000], ['500', 500],
  ]) check(`"${text}" is ${want}`, numberIn(text).value === want, JSON.stringify(numberIn(text)));
  for (const text of ['50,00', '5,0000', '5000x', 'x5000', '5.5', '5000.50', '05000', '-5', '- 5', '5-6', '5 hazar 500', '5k 6k', 'sarhe 5 hazar', '10%', '10 percent', '5 sau', 'by 500', 'about 5000', '5000 hazar', '1.2345k', 'hazar', '5000/6000', '5e3', '٥٠٠٠', '<5000', '99999999999', '5 million'])
    check(`"${text}" is not clear`, numberIn(text).problem === 'unclear', JSON.stringify(numberIn(text)));
  for (const text of ['5000 or 500', 'from 4000 to 5000', '1 500']) check(`"${text}" has several numbers`, numberIn(text).problem === 'several', JSON.stringify(numberIn(text)));
  for (const text of ['', null, undefined, 'change the price', 'ok']) check(`${JSON.stringify(text)} has no number`, numberIn(text).problem === 'none');
  for (const [value, text, want] of [
    [500, '5000', false], [5000, '500', false], [5000, '5000', true], [5000, '5k', true], [5000, '5 hazar', true], [5000, '5,000', true], [5000, '50000', false], [5000, '15000', false],
    [5000, '5001', false], [500, '5 hazar', false], [5, '5k', false], [50, '5,000', false], [5000, 'price', false], ['5000', '5000', false], [null, 'ok', false], [NaN, 'x', false], [5000.5, '5000.5', false],
  ]) check(`expected ${JSON.stringify(value)}, typed "${text}" → ${want ? 'accepted' : 'refused'}`, numberWasSaid(value, text) === want);
  let wrong = 0;
  for (let i = 0; i < 4000; i += 1) {
    const [a, b] = [crypto.randomInt(0, 20000), crypto.randomInt(0, 20000)];
    for (const text of [String(b), b.toLocaleString('en-US'), `Rs ${b}`]) if (numberWasSaid(a, text) !== (a === b)) wrong += 1;
    if (!numberWasSaid(b, `set it to ${b.toLocaleString('en-US')}`)) wrong += 1;
  }
  check('4,000 random pairs: accepted exactly when equal', wrong === 0, String(wrong));
  check('a number in the product name is not the new value', numberIn('3 Piece Lawn Suit ka stock 12 kar do', { ignore: ['3 Piece Lawn Suit'] }).value === 12);
  check('…without the name it is not guessed', numberIn('3 Piece Lawn Suit ka stock 12 kar do').problem === 'several');
  check('names with special characters are safe to ignore', numberIn('Suit (3+1) price 900', { ignore: ['Suit (3+1)'] }).value === 900);
  for (const [value, message, want] of [['500', 'price 5000', false], ['500', 'price 1500', false], ['500', 'price 1,500', false], ['12', 'STL-1200', false], ['5000', 'price 5000', true], ['STL-261215-T001', 'order stl-261215-t001 please', true], ['TCS123456', 'tracking TCS 123 456', true], ['123.456', 'tracking 123.456', true], ['Leopards', 'via leopards', true], ['Ivory Lawn Kurta', 'the ivory lawn kurta', true]])
    check(`existing actions: "${value}" in "${message}" → ${want}`, wasSaid(value, { message }) === want);

  // ============================================================ 2. products that share a name
  console.log('\n--- 2. Products that share a name');
  const cat2 = await Category.create({ name: 'PU Other' });
  const d1 = await mk({ name: 'PU Rose Suit', price: 4000, stock: 3 });
  const d2 = await mk({ name: 'PU Rose Suit', price: 5500, salePrice: 5000, stock: 9, category: cat2._id });
  const only = await mk({ name: 'PU Rose Suit Deluxe' });
  const off = await mk({ name: 'PU Hidden Suit', isActive: false });
  const ctx = (message, extra = {}) => ({ lang: 'en', message, turns: [], refs: [], draft: null, ...extra });
  let t = await findProductTarget('PU Rose Suit', ctx('price of PU Rose Suit'));
  const items = t.blocks?.[0]?.items || [];
  check('two with one name → the admin is asked, none is chosen', !t.id && items.length === 2 && /Which product/.test(t.ask), JSON.stringify(t));
  const shown = (p) => JSON.stringify(items.find((i) => i.ref.id === String(p._id)));
  check('…each choice shows name, category, price and stock', /PU Rose Suit/.test(shown(d1)) && /PU Category/.test(shown(d1)) && /4,000/.test(shown(d1)) && /3 in stock/.test(shown(d1)) && /PU Other/.test(shown(d2)) && /5,000/.test(shown(d2)) && /5,500/.test(shown(d2)) && /9 in stock/.test(shown(d2)), JSON.stringify(items));
  const refs = items.map((i) => i.ref);
  for (const n of [1, 2]) check(`choosing number ${n} gives exactly that product's id`, (await findProductTarget(`item:${n}`, ctx(`Number ${n}`, { refs }))).id === refs[n - 1].id);
  check('a choice that was not shown asks again', !(await findProductTarget('item:7', ctx('Number 7', { refs }))).id);
  check('a name only one product has → its id', (await findProductTarget('pu rose suit deluxe', ctx('pu rose suit deluxe'))).id === String(only._id));
  check('a name the admin did not write is not used', !(await findProductTarget('PU Rose Suit Deluxe', ctx('change the price'))).id);
  t = await findProductTarget('PU Hidden Suit', ctx('PU Hidden Suit'));
  check('an inactive product is refused', !t.id && /inactive/.test(t.ask), JSON.stringify(t));
  check('…but found where that makes sense', (await findProductTarget('PU Hidden Suit', ctx('PU Hidden Suit'), { inactive: true })).id === String(off._id));
  await Product.updateOne({ _id: d2._id }, { isActive: false });
  check('two names, one inactive → still asked', !(await findProductTarget('PU Rose Suit', ctx('PU Rose Suit'))).id);
  await Product.updateOne({ _id: d2._id }, { isActive: true });
  check('an unknown name is not replaced by another product', !(await findProductTarget('PU Nothing', ctx('PU Nothing'))).id);
  const goneId = String(new mongoose.Types.ObjectId());
  t = await findProductTarget(goneId, ctx(goneId));
  check('a product that no longer exists is refused', !t.id && /no longer exists/.test(t.ask), JSON.stringify(t));
  await Promise.all(Array.from({ length: 60 }, (_, i) => mk({ name: `PU Many ${i}` })));
  t = await findProductTarget('PU Many', ctx('PU Many'));
  check('too many matches → the full name is asked for', !t.id && t.blocks.length === 0 && /60/.test(t.ask), JSON.stringify(t).slice(0, 300));

  // ============================================================ 3. field-level checks
  console.log('\n--- 3. Field-level checks');
  const f = await mk({ name: 'PU Field Suit', price: 4000, salePrice: 3500, stock: 20 });
  const seen = await Product.findById(f._id).lean();
  const sv = versions;
  await sell(f);
  await Product.updateOne({ _id: f._id }, { description: 'Other text', averageRating: 4 });
  let now = await Product.findById(f._id).lean();
  check('a sale and a text edit: updatedAt moved, price and status versions did not', now.updatedAt > seen.updatedAt && sv.sameVersion(sv.priceVersion(now), sv.priceVersion(seen)) && sv.sameVersion(sv.productStatusVersion(now), sv.productStatusVersion(seen)));
  check('…the stock version did', !sv.sameVersion(sv.stockVersion(now), sv.stockVersion(seen)));
  let e = await rejection(inventory.setProductStock(f._id, admin, { stock: 30, expectedStock: sv.stockVersion(seen).stock }));
  check('stock: a sale between preview and confirmation → refused, stock kept', e?.details?.code === 'STOCK_CHANGED' && (await stockOf(f)) === 18);
  const out = await products.setProductPrice(f._id, admin, { price: 4500 }, { expected: sv.priceVersion(seen) });
  check('price: the same sale does not refuse it', same(await price(f), [4500, 3500, 3500]) && (await stockOf(f)) === 18 && out.after.price === 4500, JSON.stringify(out));
  e = await rejection(products.setProductPrice(f._id, admin, { price: 4600 }, { expected: sv.priceVersion(seen) }));
  check('price: another price meanwhile → 409 PRICE_CHANGED', e?.statusCode === 409 && e.details.code === 'PRICE_CHANGED' && e.details.currentPrice === 4500 && same(await price(f), [4500, 3500, 3500]));
  await Product.updateOne({ _id: f._id }, { price: 4600, sellingPrice: 3500 });
  now = await products.setProductStatus(f._id, admin, false, { expected: { isActive: true } });
  check('status: sale and price change do not refuse it', now.isActive === false);
  e = await rejection(products.setProductStatus(f._id, admin, true, { expected: { isActive: true } }));
  check('status: changed meanwhile → 409, unchanged', e?.details?.code === 'PRODUCT_STATUS_CHANGED' && (await Product.findById(f._id).lean()).isActive === false);
  e = await rejection(products.setProductStatus(goneId, admin, true, { expected: { isActive: true } }));
  check('status: missing product → 404', e?.statusCode === 404);
  check('status: without an expected value as before', (await products.setProductStatus(f._id, admin, true)).isActive === true);

  const top = await Category.create({ name: 'PU Top' });
  const mid = await Category.create({ name: 'PU Mid', parentCategory: top._id });
  const low = await Category.create({ name: 'PU Low', parentCategory: mid._id });
  const version = () => categories.getCategoryStatusVersion(mid._id);
  const setMid = (isActive, expected) => rejection(categories.setCategoryStatus(mid._id, admin, isActive, { expected }));
  let v = await version();
  await Category.updateOne({ _id: mid._id }, { description: 'New words' });
  await Category.updateOne({ _id: cat2._id }, { isActive: false });
  await mk({ name: 'PU In Mid', category: mid._id });
  check('category: a text, an unrelated category and a new product do not refuse it', (await setMid(false, v)) === null && (await Category.findById(mid._id).lean()).isActive === false);
  e = await setMid(false, v);
  check('category: status changed meanwhile → 409', e?.details?.code === 'CATEGORY_CHANGED');
  for (const [what, id, change, back] of [
    ['a parent switched off', top._id, { isActive: false }, { isActive: true }], ['a sub-category switched off', low._id, { isActive: false }, { isActive: true }],
    ['moved to another parent', mid._id, { parentCategory: cat._id }, { parentCategory: top._id }], ['a sub-category moved away', low._id, { parentCategory: null }, { parentCategory: mid._id }],
  ]) {
    v = await version();
    await Category.updateOne({ _id: id }, change);
    e = await setMid(true, v);
    check(`category: ${what} → 409, unchanged`, e?.details?.code === 'CATEGORY_CHANGED' && (await Category.findById(mid._id).lean()).isActive === false, e?.message);
    await Category.updateOne({ _id: id }, back);
  }
  v = await version();
  let undo = interleave(Category, 'findOneAndUpdate', () => Category.collection.updateOne({ _id: mid._id }, { $set: { parentCategory: cat._id } }));
  e = await setMid(true, v);
  check('category: moved exactly between check and write → 409', undo() && e?.details?.code === 'CATEGORY_CHANGED' && (await Category.findById(mid._id).lean()).isActive === false, e?.message);
  check('category: a missing one → 404', (await rejection(categories.setCategoryStatus(goneId, admin, true, { expected: v })))?.statusCode === 404);
  check('category: without an expected version as before', (await categories.setCategoryStatus(mid._id, admin, true)).isActive === true);

  // ============================================================ 4. the price-only service
  console.log('\n--- 4. Price-only service');
  const pp = await mk({ name: 'PU Price Suit', price: 4000, stock: 10 });
  const whole = async () => { const { price: _p, salePrice: _s, sellingPrice: _x, updatedAt: _u, ...rest } = await Product.findById(pp._id).lean(); return JSON.stringify(rest); };
  const other = await whole();
  const set = async (values, expected) => rejection(products.setProductPrice(pp._id, admin, values, { expected: expected || sv.priceVersion(await Product.findById(pp._id).lean()) }));
  for (const [what, values, want] of [['a sale price', { salePrice: 3000 }, [4000, 3000, 3000]], ['a new regular price keeps the sale', { price: 5000 }, [5000, 3000, 3000]], ['both', { price: 6000, salePrice: 5500 }, [6000, 5500, 5500]], ['ending the sale', { salePrice: null }, [6000, null, 6000]]])
    check(`${what}: price, sale and selling price agree`, (await set(values)) === null && same(await price(pp), want), JSON.stringify(await price(pp)));
  check('nothing else on the product was touched', (await whole()) === other);
  const rows = await audits({ action: 'product.price_changed', targetId: String(pp._id) });
  check('each change has one audit record with before and after', rows.length === 4 && rows.every((x) => x.outcome === 'success' && String(x.actor) === String(admin._id) && x.targetLabel === 'PU Price Suit') && rows[1].details.changes.some((c) => c.field === 'price' && c.from === 4000 && c.to === 5000), JSON.stringify(rows.map((x) => x.details)));
  check('the same price again writes no record', (await set({ price: 6000 })) === null && (await audits({ action: 'product.price_changed', targetId: String(pp._id) })).length === 4);
  for (const bad of [{ price: 0 }, { price: -5 }, { price: 10000001 }, { price: 99.5 }, { price: '5000' }, { price: null }, { price: NaN }, { salePrice: 6000 }, { salePrice: 7000 }, { salePrice: 0 }, { salePrice: '' }, {}]) {
    e = await set(bad);
    check(`${JSON.stringify(bad)} → 400, unchanged`, e?.statusCode === 400 && same(await price(pp), [6000, null, 6000]), e?.message);
  }
  check('without the price it is based on → 400', (await rejection(products.setProductPrice(pp._id, admin, { price: 1 })))?.statusCode === 400);
  check('a missing product → 404', (await rejection(products.setProductPrice(goneId, admin, { price: 100 }, { expected: { price: 1, salePrice: null } })))?.statusCode === 404);
  undo = interleave(Product, 'findOneAndUpdate', () => Product.collection.updateOne({ _id: pp._id }, { $set: { price: 7000, sellingPrice: 7000 } }));
  e = await set({ price: 6500 });
  check('another price exactly between check and write → 409, the other one stays', undo() && e?.details?.code === 'PRICE_CHANGED' && same(await price(pp), [7000, null, 7000]), e?.message);
  undo = interleave(Product, 'findOneAndUpdate', () => sell(pp, 4));
  check('a sale at that moment → both kept', (await set({ price: 6500 })) === null && undo() && same(await price(pp), [6500, null, 6500]) && (await stockOf(pp)) === 6);
  const many = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => set({ price: 8000 + n }, { price: 6500, salePrice: null })));
  check('six at once from one price → exactly one wins', many.filter((x) => x === null).length === 1 && many.filter((x) => x?.statusCode === 409).length === 5);
  await Product.collection.updateOne({ _id: pp._id }, { $unset: { salePrice: 1 } });
  check('an old product without the sale price field works', (await set({ price: 4000 })) === null && same(await price(pp), [4000, null, 4000]));

  // ============================================================ 5. old product forms
  console.log('\n--- 5. Old product forms');
  const q = await mk({ name: 'PU Form Suit', price: 4000, salePrice: 3500, stock: 10 });
  const opened = await Product.findById(q._id).lean();
  await products.setProductPrice(q._id, admin, { price: 5000, salePrice: 4500 }, { expected: sv.priceVersion(opened) });
  let r = await put(q, editorForm(opened, { salePrice: 3500, description: 'Only the text' }));
  check('old form, prices not touched → text saved, the newer prices stay', r.status === 200 && r.data.product.description === 'Only the text' && same(await price(q), [5000, 4500, 4500]), JSON.stringify(r.data));
  check('…and the audit shows no price change', !JSON.stringify((await audits({ action: 'product.updated', targetId: String(q._id) })).at(-1)?.details).includes('rice'));
  for (const [what, change] of [['price', { price: 4200 }], ['sale price', { salePrice: 3000 }], ['end of sale', { salePrice: '' }]]) {
    r = await put(q, editorForm(opened, { salePrice: 3500, description: 'Must not be saved', ...change }));
    check(`old form, ${what} edited → 409, nothing saved`, r.status === 409 && r.data.errors?.code === 'PRICE_CHANGED' && r.data.errors.currentPrice === 5000 && r.data.errors.currentSalePrice === 4500 && same(await price(q), [5000, 4500, 4500]) && (await Product.findById(q._id).lean()).description === 'Only the text', JSON.stringify(r.data));
  }
  check('…the message says what happened and what to do', /Rs 5,000, on sale for Rs 4,500/.test(r.data.message) && /nothing was saved/.test(r.data.message) && /reload/.test(r.data.message) && /now Rs 5,000/.test(r.data.errors.price), r.data.message);
  r = await put(q, editorForm(opened, { price: 5000, salePrice: 4500, description: 'Only the text' }));
  check('old form with the prices the product has by now → nothing to overwrite, accepted', r.status === 200 && same(await price(q), [5000, 4500, 4500]), JSON.stringify(r.data));
  let doc = await Product.findById(q._id).lean();
  r = await put(q, editorForm(doc, { price: 5200, salePrice: '' }));
  check('fresh form, prices edited → saved', r.status === 200 && same(await price(q), [5200, null, 5200]), JSON.stringify(r.data));
  doc = await Product.findById(q._id).lean();
  await sell(q, 3);
  r = await put(q, editorForm(doc, { price: 5300 }));
  check('a sale while the form was open does not refuse a price edit', r.status === 200 && same(await price(q), [5300, null, 5300]) && (await stockOf(q)) === 7);
  doc = await Product.findById(q._id).lean();
  const { expectedPrice: _a, expectedSalePrice: _b, ...legacy } = editorForm(doc);
  r = await put(q, { ...legacy, description: 'Old page' });
  check('a page from before this version, same prices → saves', r.status === 200 && r.data.product.description === 'Old page');
  r = await put(q, { ...legacy, price: 5000 });
  check('…with other prices → 409 instead of overwriting', r.status === 409 && r.data.errors?.code === 'PRICE_NOT_CONFIRMED' && same(await price(q), [5300, null, 5300]));
  for (const bad of [{ expectedPrice: 'abc' }, { expectedPrice: '' }, { expectedSalePrice: '-1' }]) {
    r = await put(q, editorForm(doc, { price: 5400, ...bad }));
    check(`expected ${JSON.stringify(bad)} → 400`, r.status === 400 && same(await price(q), [5300, null, 5300]), JSON.stringify(r.data));
  }
  for (const bad of ['0', '-1', 'abc', '']) check(`price "${bad}" → 400 as before`, (await put(q, editorForm(doc, { price: bad }))).data.errors?.price !== undefined);
  const during = async (change, body) => {
    const original = Product.prototype.save;
    Product.prototype.save = async function save(...a) { Product.prototype.save = original; await Product.collection.updateOne({ _id: q._id }, change); return original.apply(this, a); };
    try { return await rejection(products.updateProduct(q._id, admin, body)); } finally { Product.prototype.save = original; }
  };
  const failed = (x) => (x?.statusCode ? x : null); // rejection() gives null on success
  doc = await Product.findById(q._id).lean();
  e = await during({ $set: { price: 6000, sellingPrice: 6000 } }, editorForm(doc, { price: 5400, description: 'Nope' }));
  check('price changed exactly during the save, price edited → 409, nothing saved', failed(e)?.details?.code === 'PRICE_CHANGED' && same(await price(q), [6000, null, 6000]) && (await Product.findById(q._id).lean()).description === 'Old page', e?.message);
  doc = await Product.findById(q._id).lean();
  e = await during({ $set: { price: 6100, sellingPrice: 6100 } }, editorForm(doc, { description: 'Text wins too' }));
  check('…price not edited → both kept', e === null && same(await price(q), [6100, null, 6100]) && (await Product.findById(q._id).lean()).description === 'Text wins too', e?.message);
  doc = await Product.findById(q._id).lean();
  e = await during({ $inc: { stock: -1 } }, editorForm(doc, { price: 6200, stock: 40 }));
  check('price and stock edited, a sale during the save → 409 STOCK_CHANGED, neither saved', failed(e)?.details?.code === 'STOCK_CHANGED' && same(await price(q), [6100, null, 6100]) && (await stockOf(q)) === 6, e?.message);
  doc = await Product.findById(q._id).lean();
  r = await put(q, editorForm(doc, { price: 6200, stock: 40 }));
  check('price and stock edited together → both saved', r.status === 200 && same(await price(q), [6200, null, 6200]) && (await stockOf(q)) === 40);

  // ============================================================ 6. normal product management, and nothing new for the assistant
  console.log('\n--- 6. Product CRUD and the assistant');
  r = await call('POST', '/admin/products', { token: T, form: formOf({ name: 'PU New', description: 'x', price: 1000, salePrice: 900, category: String(cat._id), productType: 'Clothing', stock: 4 }) });
  const id = r.data.product?._id;
  check('create → 201', r.status === 201 && r.data.product.salePrice === 900);
  check('read → 200', (await call('GET', `/admin/products/${id}`, { token: T })).data.product?.name === 'PU New');
  check('switch off and on', (await call('PATCH', `/admin/products/${id}/status`, { token: T, json: { isActive: false } })).data.product?.isActive === false && (await call('PATCH', `/admin/products/${id}/status`, { token: T, json: { isActive: true } })).data.product?.isActive === true);
  check('stock box', (await call('PATCH', `/admin/products/${id}/stock`, { token: T, json: { stock: 6, expectedStock: 4 } })).data.product?.stock === 6);
  check('delete → gone', (await call('DELETE', `/admin/products/${id}`, { token: T })).status === 200 && (await call('GET', `/admin/products/${id}`, { token: T })).status === 404);
  check('customers are refused', (await call('PUT', `/admin/products/${q._id}`, { token: C, form: formOf(editorForm(doc)) })).status === 403);
  check('there is no price-only address yet', (await call('PATCH', `/admin/products/${q._id}/price`, { token: T, json: { price: 1 } })).status === 404);
  check('the assistant has exactly the approved actions', same([...ACTION_NAMES], ['update_order_status', 'update_shipping', 'retry_order_verification', 'approve_review', 'hide_review', 'close_alert', 'change_stock', 'activate_product', 'deactivate_product', 'activate_category', 'deactivate_category', 'change_price', 'cancel_order']));
  const dir = `${SERVER}services/adminAssistant/`;
  const code = readdirSync(dir, { recursive: true }).map(String).filter((x) => x.endsWith('.js')).map((x) => [x, readFileSync(dir + x, 'utf8')]);
  check('no assistant file uses a form or a deletion', !code.some(([, s]) => /updateProduct\b|updateCategory\b|deleteProduct|deleteCategory/.test(s)));
  check('only the status actions set a status', same(code.filter(([, s]) => /setProductStatus|setCategoryStatus/.test(s)).map(([x]) => x.replaceAll('\\', '/')), ['actions/status.js']));
  check('only the price action sets a price', same(code.filter(([, s]) => /setProductPrice/.test(s)).map(([x]) => x.replaceAll('\\', '/')), ['actions/prices.js']));
  check('only the stock action sets stock', same(code.filter(([, s]) => /setProductStock/.test(s)).map(([x]) => x.replaceAll('\\', '/')), ['actions/stock.js']));
} catch (error) {
  check('ran to the end without crashing', false, error.stack);
} finally {
  api.kill();
  await sleep(300);
  await dropTestDb();
}
check('real database unchanged', (await fingerprint()) === before);
await mongoose.disconnect();
await mainConn.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
