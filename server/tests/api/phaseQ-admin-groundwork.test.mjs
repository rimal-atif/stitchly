// Phase Q (Admin AI Assistant, Phase 0) — groundwork: safe stock changes, cancellation restock, admin audit log, login limit
//
// Isolation: everything runs in a SEPARATE test database ("<your db>_groundwork_test") on the same MongoDB server,
// dropped again at the end. A second copy of the API (port 5076) uses that database too. No n8n URL, no Gemini key,
// no Chatwoot: events are only stored, nothing is ever sent. The real database is fingerprinted before and after.
//
// The races are made repeatable instead of hoping for good timing: the test hooks the model method the service uses
// for its write and performs the competing change exactly between the service's read and its write.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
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
const TEST_DB = `${mainDbName}_groundwork_test`;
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
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_groundwork_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

const [Product, Order, User, Category, Review, AuditLog, AutomationEvent] = await Promise.all(['Product', 'Order', 'User', 'Category', 'Review', 'AuditLog', 'AutomationEvent'].map(model));
const products = await svc('productAdminService');
const inventory = await svc('inventoryService');
const fulfilment = await svc('orderFulfilmentService');
const orderAdmin = await svc('orderAdminService');
const modification = await svc('orderModificationService');
const { createLoginLimiter, networkOf } = await svc('loginLimiter');

const PORT = 5076;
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
let orderSeq = 0;

try {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { /* starting */ }
    if (i === 79) throw new Error(`test API did not start:\n${apiLog}`);
  }

  const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
  const admin = await User.create({ name: 'PQ Admin', email: 'admin@pq.test', password: adminPw, role: 'admin' });
  const customer = await User.create({ name: 'PQ Customer', email: 'customer@pq.test', password: adminPw, role: 'customer' });
  const T = jwt.sign({ id: String(admin._id), role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const C = jwt.sign({ id: String(customer._id), role: 'customer' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const cat = await Category.create({ name: 'PQ Category' });
  const mk = (o) => Product.create({ name: 'PQ Suit', description: 'Plain', price: 4000, category: cat._id, stock: 20, sizes: ['S', 'M'], colors: ['Ivory'], ...o });
  const editorForm = (p, o = {}) => ({ name: p.name, description: p.description, category: String(p.category), productType: p.productType, price: p.price, stock: p.stock, expectedStock: p.stock, expectedPrice: p.price, expectedSalePrice: p.salePrice ?? '', sizes: p.sizes, colors: p.colors, isActive: p.isActive, existingImages: [], ...o });
  const mkOrder = (items, o = {}) => {
    const lines = items.map(([p, quantity, size = '']) => ({ product: p._id, name: p.name, price: p.price, size, color: '', quantity, lineTotal: p.price * quantity }));
    const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
    return Order.create({
      orderNumber: `PQ-${++orderSeq}`, customer: customer._id, items: lines, subtotal, deliveryCharges: 0, totalAmount: subtotal, stockReserved: true,
      deliveryAddress: { fullName: 'PQ Customer', phone: '03001112223', email: 'customer@pq.test', street: 'House 1, Street 2', city: 'Lahore' },
      statusHistory: [{ from: '', to: 'Pending', changedByRole: 'customer' }], ...o,
    });
  };

  // ============================================================ 1. product editor never overwrites sold stock
  console.log('\n--- 1. Product editor and stock');
  const p1 = await mk({ name: 'PQ Editor Suit', stock: 10 });
  const opened = await Product.findById(p1._id).lean(); // the admin opens the form at stock 10
  await Product.updateOne({ _id: p1._id }, { $inc: { stock: -3 } }); // a customer buys 3 meanwhile
  let r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf(editorForm(opened, { description: 'New text', price: 4200 })) });
  check('old form, stock not touched → details saved, the sale is kept (10 → 7)', r.status === 200 && r.data.product.stock === 7 && r.data.product.description === 'New text' && r.data.product.price === 4200 && (await stockOf(p1)) === 7, JSON.stringify(r.data));
  check('…the selling price follows the new price', (await Product.findById(p1._id).lean()).sellingPrice === 4200);

  r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf(editorForm(opened, { stock: 50, description: 'Must not be saved' })) });
  let doc = await Product.findById(p1._id).lean();
  check('old form, stock edited → 409 STOCK_CHANGED with the real stock', r.status === 409 && r.data.errors?.code === 'STOCK_CHANGED' && r.data.errors.currentStock === 7, JSON.stringify(r.data));
  check('…and nothing at all was saved', doc.stock === 7 && doc.description === 'New text');
  r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf(editorForm(doc, { stock: 50 })) });
  check('fresh form, stock edited → saved', r.status === 200 && r.data.product.stock === 50 && (await stockOf(p1)) === 50);
  const { expectedStock: _e, ...legacy } = editorForm(doc, { stock: 7 }); // a page opened before this version
  r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf(legacy) });
  check('old client (no expectedStock) with an outdated stock → 409, stock unchanged', r.status === 409 && r.data.errors?.code === 'STOCK_NOT_CONFIRMED' && (await stockOf(p1)) === 50, JSON.stringify(r.data));
  r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf({ ...legacy, stock: 50, fabric: 'Lawn' }) });
  check('old client with the current stock → still saves', r.status === 200 && r.data.product.fabric === 'Lawn' && (await stockOf(p1)) === 50);
  const { stock: _s, ...noStock } = legacy;
  r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf(noStock) });
  check('no stock in the request → stock unchanged (not reset to 0)', r.status === 200 && (await stockOf(p1)) === 50);
  for (const bad of ['-1', '2.5', 'abc']) {
    r = await call('PUT', `/admin/products/${p1._id}`, { token: T, form: formOf({ ...editorForm(doc), stock: bad, expectedStock: 50 }) });
    check(`editor: invalid stock "${bad}" → 400`, r.status === 400 && Boolean(r.data.errors?.stock) && (await stockOf(p1)) === 50);
  }

  // The sale lands between the editor's read and its write
  const sold = (p, n) => () => Product.collection.updateOne({ _id: p._id }, { $inc: { stock: -n } });
  const withSaleDuringSave = async (body) => {
    const originalSave = Product.prototype.save;
    Product.prototype.save = async function save(...a) { Product.prototype.save = originalSave; await sold(p1, 4)(); return originalSave.apply(this, a); };
    try { return await rejection(products.updateProduct(p1._id, admin, body)); } finally { Product.prototype.save = originalSave; }
  };
  doc = await Product.findById(p1._id).lean();
  let err = await withSaleDuringSave(editorForm(doc, { description: 'During a sale' }));
  check('sale during the save, stock not touched → both kept (50 → 46, text saved)', err === null && (await stockOf(p1)) === 46 && (await Product.findById(p1._id).lean()).description === 'During a sale', err?.message);
  doc = await Product.findById(p1._id).lean();
  err = await withSaleDuringSave(editorForm(doc, { stock: 60, description: 'Nope' }));
  doc = await Product.findById(p1._id).lean();
  check('sale during the save, stock edited → 409, sale kept, nothing saved', err?.statusCode === 409 && err.details.code === 'STOCK_CHANGED' && doc.stock === 42 && doc.description === 'During a sale', `${err?.message} ${doc.stock}`);

  // ============================================================ 2. one safe stock operation
  console.log('\n--- 2. Stock endpoints');
  for (const [label, path] of [['inventory', 'inventory'], ['product page', 'products']]) {
    const p = await mk({ name: `PQ Stock ${label}`, stock: 20 });
    const patch = (json) => call('PATCH', `/admin/${path}/${p._id}/stock`, { token: T, json });
    r = await patch({ stock: 15, expectedStock: 20 });
    check(`${label}: correct expectedStock → saved`, r.status === 200 && r.data.product.stock === 15 && r.data.success === true);
    r = await patch({ stock: 99, expectedStock: 20 });
    check(`${label}: outdated expectedStock → 409 with the current stock`, r.status === 409 && r.data.errors?.code === 'STOCK_CHANGED' && r.data.errors.currentStock === 15 && (await stockOf(p)) === 15, JSON.stringify(r.data));
    const many = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((n) => patch({ stock: 100 + n, expectedStock: 15 })));
    check(`${label}: 8 simultaneous changes from the same number → exactly one wins`, many.filter((x) => x.status === 200).length === 1 && many.filter((x) => x.status === 409).length === 7, many.map((x) => x.status).join());
    check(`${label}: …and the stored stock is the winner's`, (await stockOf(p)) === many.find((x) => x.status === 200).data.product.stock);
    r = await patch({ stock: 30 });
    check(`${label}: without expectedStock still works (API compatibility)`, r.status === 200 && r.data.product.stock === 30);
    for (const bad of [-1, 1.5, 'abc', '', null, undefined, 100001]) {
      const res = await patch({ stock: bad });
      check(`${label}: invalid stock ${JSON.stringify(bad)} → 400`, res.status === 400 && (await stockOf(p)) === 30, `${res.status}`);
    }
    check(`${label}: invalid expectedStock → 400`, (await patch({ stock: 5, expectedStock: -2 })).status === 400);
    check(`${label}: customer → 403, guest → 401`, (await call('PATCH', `/admin/${path}/${p._id}/stock`, { token: C, json: { stock: 1 } })).status === 403 && (await call('PATCH', `/admin/${path}/${p._id}/stock`, { json: { stock: 1 } })).status === 401);
    check(`${label}: unknown product → 404`, (await call('PATCH', `/admin/${path}/${new mongoose.Types.ObjectId()}/stock`, { token: T, json: { stock: 1 } })).status === 404);
  }
  const pSale = await mk({ name: 'PQ Sale Race', stock: 100 });
  const mixed = await Promise.all([
    ...Array.from({ length: 20 }, () => Product.updateOne({ _id: pSale._id, stock: { $gte: 1 } }, { $inc: { stock: -1 } }).then(() => 'sale')),
    ...Array.from({ length: 10 }, () => inventory.setProductStock(pSale._id, admin, { stock: 500, expectedStock: 100 }).then(() => 'set', (e) => e.details?.code)),
  ]);
  const wins = mixed.filter((x) => x === 'set').length;
  const left = await stockOf(pSale);
  check('20 sales + 10 admin changes at once: no sale is ever lost', wins === 1 ? left > 479 && left <= 500 : wins === 0 && left === 80, `${wins} wins, stock ${left}`);
  const pAlert = await mk({ name: 'PQ Alert', stock: 10 });
  await call('PATCH', `/admin/products/${pAlert._id}/stock`, { token: T, json: { stock: 3, expectedStock: 10 } });
  check('crossing the low-stock line still stores exactly one alert event', (await AutomationEvent.countDocuments({ type: 'inventory.low_stock', 'payload.product.id': String(pAlert._id) })) === 1);

  // ============================================================ 3. cancellation returns the order's real items
  console.log('\n--- 3. Cancellation and stock');
  const a = await mk({ name: 'PQ A', stock: 50 });
  const b = await mk({ name: 'PQ B', stock: 50 });
  const cancels = {
    admin: (o) => fulfilment.changeOrderStatus(o._id, admin, { status: 'Cancelled', cancelReason: 'test' }),
    customer: (o) => fulfilment.cancelOrderAsCustomer(o._id, customer, { reason: 'test' }),
  };
  for (const [who, cancel] of Object.entries(cancels)) {
    // Stock numbers are what is left after the order took its units: 50 - 3 and 50 - 2
    const reset = async () => { await Product.updateOne({ _id: a._id }, { stock: 47 }); await Product.updateOne({ _id: b._id }, { stock: 48 }); return mkOrder([[a, 3], [b, 2]]); };

    let o = await reset();
    const change = (c) => async () => modification.applyModification(o._id, customer, c);
    let undo = interleave(Order, 'findOneAndUpdate', change({ type: 'remove_item', itemIndex: 1 }));
    await cancel(o);
    check(`${who}: the competing change really ran`, undo());
    let saved = await Order.findById(o._id).lean();
    check(`${who}: item removed while cancelling → stock back to exactly 50/50`, (await stockOf(a)) === 50 && (await stockOf(b)) === 50, `${await stockOf(a)}/${await stockOf(b)}`);
    check(`${who}: …the restock record lists only the items still in the order`, saved.orderStatus === 'Cancelled' && saved.restock.status === 'done' && saved.restock.items.length === 1 && saved.restock.items[0].quantity === 3 && saved.statusHistory.filter((h) => h.to === 'Cancelled').length === 1);

    o = await reset();
    undo = interleave(Order, 'findOneAndUpdate', change({ type: 'quantity', itemIndex: 0, quantity: 5 }));
    await cancel(o);
    undo();
    check(`${who}: quantity raised while cancelling → nothing lost (50/50)`, (await stockOf(a)) === 50 && (await stockOf(b)) === 50, `${await stockOf(a)}/${await stockOf(b)}`);

    // Same millisecond: updatedAt is identical, only the recorded modification gives the change away
    o = await reset();
    undo = interleave(Order, 'findOneAndUpdate', async () => {
      const live = await Order.findById(o._id).lean();
      await Order.collection.updateOne({ _id: o._id }, { $set: { 'items.0.quantity': 1 }, $push: { modifications: { at: new Date(), type: 'quantity', summary: 'same ms' } } });
      await Product.collection.updateOne({ _id: a._id }, { $inc: { stock: 2 } });
      if (String((await Order.findById(o._id).lean()).updatedAt) !== String(live.updatedAt)) throw new Error('updatedAt changed');
    });
    await cancel(o);
    undo();
    check(`${who}: change within the same millisecond is noticed too`, (await stockOf(a)) === 50 && (await stockOf(b)) === 50, `${await stockOf(a)}/${await stockOf(b)}`);

    o = await reset();
    const many = await Promise.all(Array.from({ length: 8 }, () => rejection(cancel(o))));
    saved = await Order.findById(o._id).lean();
    check(`${who}: 8 simultaneous cancellations → stock returned once, one history entry`, (await stockOf(a)) === 50 && (await stockOf(b)) === 50 && saved.statusHistory.filter((h) => h.to === 'Cancelled').length === 1 && many.every((e) => e === null || e.statusCode === 409), many.map((e) => e?.message).join('|'));
    const again = await rejection(cancel(o));
    check(`${who}: cancelling again changes nothing`, (who === 'admin' ? again?.statusCode === 409 : again === null) && (await stockOf(a)) === 50);

    // Brute force: real simultaneous cancel + change, whichever wins the books must balance
    let balanced = true;
    for (let i = 0; i < 12; i++) {
      o = await reset();
      await Promise.all([rejection(cancel(o)), rejection(change({ type: i % 2 ? 'remove_item' : 'quantity', itemIndex: i % 2, quantity: 1 + (i % 5) })())]);
      saved = await Order.findById(o._id).lean();
      const inOrder = (p) => (saved.orderStatus === 'Cancelled' ? 0 : saved.items.filter((l) => String(l.product) === String(p._id)).reduce((s, l) => s + l.quantity, 0));
      if ((await stockOf(a)) + inOrder(a) !== 50 || (await stockOf(b)) + inOrder(b) !== 50) balanced = false;
    }
    check(`${who}: 12 real cancel/change races → stock + ordered units always add up`, balanced);
  }
  const both = await mkOrder([[a, 3]]);
  await Product.updateOne({ _id: a._id }, { stock: 47 });
  await Promise.all([rejection(cancels.admin(both)), rejection(cancels.customer(both))]);
  check('admin and customer cancel at the same time → stock returned once', (await stockOf(a)) === 50);
  const shipped = await mkOrder([[a, 1]], { orderStatus: 'Preparing' });
  let undoShip = interleave(Order, 'findOneAndUpdate', () => Order.collection.updateOne({ _id: shipped._id }, { $set: { orderStatus: 'Shipped' } }));
  err = await rejection(cancels.admin(shipped));
  undoShip();
  check('order shipped while being cancelled → refused, no stock returned', err?.statusCode === 409 && err.details.code === 'STATUS_CHANGED' && (await stockOf(a)) === 50);

  // ============================================================ 4. audit log
  console.log('\n--- 4. Admin audit log');
  const since = new Date();
  const one = async (name, filter, cond = () => true) => {
    const rows = await audits({ createdAt: { $gte: since }, ...filter });
    const row = rows[0];
    check(name, rows.length === 1 && row.actorType === 'admin' && String(row.actor) === String(admin._id) && row.actorName === 'PQ Admin' && cond(row), JSON.stringify(rows));
  };
  r = await call('POST', '/admin/products', { token: T, form: formOf({ name: 'PQ Audited', description: 'x', price: 1000, category: String(cat._id), productType: 'Clothing', stock: 9 }) });
  const ap = r.data.product;
  check('create product: 201 and the same answer as before', r.status === 201 && ap.category?.name === 'PQ Category' && r.data.message === 'Product created');
  await one('product.created recorded with target', { action: 'product.created', targetId: ap._id }, (x) => x.targetType === 'product' && x.targetLabel === 'PQ Audited' && x.details.price === 1000 && x.outcome === 'success');
  const apForm = { ...editorForm(await Product.findById(ap._id).lean()) };
  await call('PUT', `/admin/products/${ap._id}`, { token: T, form: formOf({ ...apForm, price: 1200, description: 'a secret long text', stock: 8 }) });
  await one('product.updated lists before → after, long text only by name', { action: 'product.updated', targetId: ap._id }, (x) => x.details.changes.length === 2 && x.details.changes.some((c) => c.field === 'price' && c.from === 1000 && c.to === 1200) && x.details.changes.some((c) => c.field === 'description' && c.changed) && !JSON.stringify(x).includes('secret'));
  await one('…its stock change is one separate stock record', { action: 'inventory.stock_changed', targetId: ap._id }, (x) => x.details.from === 9 && x.details.to === 8 && x.details.source === 'product_editor');
  await call('PUT', `/admin/products/${ap._id}`, { token: T, form: formOf({ ...apForm, price: 1200, description: 'a secret long text', stock: 8, expectedStock: 8 }) });
  check('saving without changes records nothing', (await audits({ createdAt: { $gte: since }, targetId: ap._id })).length === 3);
  await Promise.all([1, 2, 3].map(() => call('PATCH', `/admin/products/${ap._id}/status`, { token: T, json: { isActive: false } })));
  await one('product.status_changed: 3 identical requests → one record', { action: 'product.status_changed', targetId: ap._id }, (x) => x.details.changes[0].from === true && x.details.changes[0].to === false);
  await call('PATCH', `/admin/inventory/${ap._id}/stock`, { token: T, json: { stock: 77, expectedStock: 1 } });
  await one('a refused stock change is recorded as failed', { action: 'inventory.stock_changed', targetId: ap._id, outcome: 'failed' }, (x) => x.details.code === 'STOCK_CHANGED' && /^Not saved/.test(x.summary));
  await call('PATCH', `/admin/inventory/${ap._id}/stock`, { token: T, json: { stock: -5 } });
  check('wrong input (400) is not recorded', (await audits({ targetId: ap._id, outcome: 'failed' })).length === 1);
  await Promise.all([1, 2].map(() => call('DELETE', `/admin/products/${ap._id}`, { token: T })));
  await one('product.deleted: 2 simultaneous requests → one record', { action: 'product.deleted', targetId: ap._id });

  r = await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'PQ Audited Category', description: '' }) });
  const ac = r.data.category;
  check('create category: 201', r.status === 201 && r.data.message === 'Category created');
  await one('category.created', { action: 'category.created', targetId: ac._id, outcome: 'success' });
  await call('PUT', `/admin/categories/${ac._id}`, { token: T, form: formOf({ name: 'PQ Renamed Category', description: '' }) });
  await one('category.updated with before → after', { action: 'category.updated', targetId: ac._id }, (x) => x.details.changes.length === 1 && x.details.changes[0].from === 'PQ Audited Category' && x.details.changes[0].to === 'PQ Renamed Category');
  r = await call('PATCH', `/admin/categories/${ac._id}/status`, { token: T, json: { isActive: false } });
  check('category status answer unchanged', r.status === 200 && r.data.category.isActive === false && r.data.message === 'Category deactivated');
  await one('category.status_changed', { action: 'category.status_changed', targetId: ac._id });
  r = await call('DELETE', `/admin/categories/${cat._id}`, { token: T });
  check('a category with products is still refused', r.status === 409 && r.data.errors?.productCount > 0);
  await one('…and recorded as failed', { action: 'category.deleted', targetId: String(cat._id), outcome: 'failed' });
  await call('DELETE', `/admin/categories/${ac._id}`, { token: T });
  await one('category.deleted', { action: 'category.deleted', targetId: ac._id, outcome: 'success' });

  const so = await mkOrder([[a, 1]], { orderStatus: 'Preparing' });
  const shipBody = { courier: 'TCS', trackingNumber: 'TCS-1', notes: 'call 0300 1112223' };
  const ships = await Promise.all([1, 2].map(() => call('PATCH', `/admin/orders/${so._id}/shipping`, { token: T, json: shipBody })));
  check('shipping saved, answer unchanged', ships.every((x) => x.status === 200 && x.data.message === 'Shipping details saved' && x.data.order.shipping.courier === 'TCS'));
  await one('order.shipping_updated: 2 identical requests → one record, notes not copied', { action: 'order.shipping_updated', targetId: String(so._id) }, (x) => x.details.changes.some((c) => c.field === 'courier' && c.to === 'TCS') && !JSON.stringify(x).includes('0300') && String(x.customer) === String(customer._id));
  check('…and one shipping event for the customer', (await AutomationEvent.countDocuments({ type: 'order.shipping_updated', 'payload.order.id': String(so._id) })) === 1);
  const pend = await mkOrder([[a, 1]]);
  r = await call('PATCH', `/admin/orders/${pend._id}/shipping`, { token: T, json: shipBody });
  check('shipping on a Pending order still refused', r.status === 409 && r.data.errors?.code === 'INVALID_STATUS');
  await one('…and recorded as failed', { action: 'order.shipping_updated', targetId: String(pend._id), outcome: 'failed' });
  r = await call('PATCH', `/admin/orders/${pend._id}/status`, { token: T, json: { status: 'Confirmed' } });
  check('status change answer unchanged', r.status === 200 && r.data.order.orderStatus === 'Confirmed' && r.data.order.allowedStatuses.join() === 'Preparing,Cancelled' && r.data.order.customer.communication === undefined);
  await one('order.status_changed still recorded exactly once', { action: 'order.status_changed', targetId: String(pend._id) }, (x) => x.summary === 'Pending → Confirmed (manual)');
  const stuck = await mkOrder([[a, 1]], { orderStatus: 'Cancelled', restock: { status: 'pending', items: [{ product: a._id, name: a.name, quantity: 1, state: 'pending' }] } });
  r = await call('POST', `/admin/orders/${stuck._id}/restock`, { token: T });
  check('restock retry answer unchanged', r.status === 200 && r.data.message === 'Stock restored');
  await one('order.restock_retried', { action: 'order.restock_retried', targetId: String(stuck._id) }, (x) => x.outcome === 'success');

  const rev = await Review.create({ customer: customer._id, product: a._id, rating: 2, comment: 'Private words' });
  r = await call('PATCH', `/admin/reviews/${rev._id}/status`, { token: T, json: { isApproved: false } });
  check('review hidden, answer unchanged', r.status === 200 && r.data.message === 'Review hidden' && r.data.review.isApproved === false && r.data.review.customer.name === 'PQ Customer');
  await one('review.status_changed, without the customer or the text', { action: 'review.status_changed', targetId: String(rev._id) }, (x) => x.targetLabel === 'PQ A' && !/Private|PQ Customer|pq\.test/.test(JSON.stringify(x)));
  r = await call('DELETE', `/admin/reviews/${rev._id}`, { token: T });
  check('review deleted, answer unchanged', r.status === 200 && r.data.message === 'Review deleted');
  await one('review.deleted', { action: 'review.deleted', targetId: String(rev._id) });

  const everything = JSON.stringify(await audits({}));
  check('no password, hash, token, e-mail, phone or address anywhere in the audit log', !/\$2[aby]\$|eyJ|@pq\.test|0300|House 1|Street 2/.test(everything) && !everything.includes(adminPw));
  r = await call('GET', '/admin/automation/audit?limit=100', { token: T });
  check('the existing activity list shows the new records with their outcome', r.status === 200 && r.data.entries.some((x) => x.action === 'product.updated' && x.outcome === 'success') && r.data.entries.some((x) => x.outcome === 'failed'));

  // ============================================================ 5. login limit
  console.log('\n--- 5. Login limit');
  let clock = 1e12;
  const lim = createLoginLimiter({ perAccount: 3, perAddress: 5, windowMs: 900e3 }, () => clock);
  const tryIt = (ip, mail) => { try { return lim.begin(ip, mail); } catch (e) { return e; } };
  [1, 2, 3].forEach(() => tryIt('1.1.1.1', 'a@x.test'));
  let e = tryIt('1.1.1.1', 'A@x.test ');
  check('limit reached → 429 with a wait time (e-mail case and spaces ignored)', e.statusCode === 429 && e.retryAfterSeconds === 900 && /15 minutes/.test(e.message), e.message);
  check('another address can still log in to that account (no account lock-out)', Boolean(tryIt('2.2.2.2', 'a@x.test').succeeded));
  clock += 600e3;
  tryIt('1.1.1.1', 'a@x.test');
  clock += 301e3;
  check('refused tries do not extend the wait: open again after 15 minutes', Boolean(tryIt('1.1.1.1', 'a@x.test').succeeded));
  clock += 1000e3;
  ['a', 'b', 'c', 'd', 'e'].forEach((m) => tryIt('3.3.3.3', `${m}@x.test`));
  check('one address trying many e-mails is limited too', tryIt('3.3.3.3', 'f@x.test').statusCode === 429);
  for (let i = 0; i < 12; i++) lim.begin('4.4.4.4', 'ok@x.test').succeeded();
  check('successful logins are never limited', Boolean(lim.begin('4.4.4.4', 'ok@x.test').succeeded));
  for (let i = 0; i < 12; i++) lim.begin('5.5.5.5', 'db@x.test').cancelled();
  check('attempts that could not be checked (outage) do not count', Boolean(lim.begin('5.5.5.5', 'db@x.test').succeeded));
  check('IPv6 addresses of one network count together, IPv4 stays exact', networkOf('2001:db8:0:1::1') === networkOf('2001:0db8:0:1:ffff::9') && networkOf('2001:db8:0:1::1') !== networkOf('2001:db8:0:2::1') && networkOf('::ffff:9.8.7.6') === '9.8.7.6');

  const login = (email, password, ip) => call('POST', '/auth/login', { json: { email, password }, ip });
  r = await login('admin@pq.test', adminPw, '10.0.0.1');
  check('normal admin login unchanged (200, token, user without password)', r.status === 200 && Boolean(r.data.token) && r.data.user.role === 'admin' && !r.data.user.password && r.data.message === 'Login successful');
  const lifetime = (token) => { const t = jwt.decode(token); return t.exp - t.iat; };
  check('…token still lasts as configured', lifetime(r.data.token) === lifetime(jwt.sign({}, 'x', { expiresIn: process.env.JWT_EXPIRES_IN || '1d' })));
  const known = await Promise.all(Array.from({ length: 14 }, () => login('admin@pq.test', 'wrong-password', '10.0.0.2')));
  const unknown = await Promise.all(Array.from({ length: 14 }, () => login('nobody@pq.test', 'wrong-password', '10.0.0.3')));
  const shape = (list) => list.map((x) => x.status).sort().join();
  check('14 simultaneous wrong passwords → 10 checked, 4 refused', known.filter((x) => x.status === 401).length === 10 && known.filter((x) => x.status === 429).length === 4, shape(known));
  check('an unknown e-mail behaves and answers exactly the same', shape(unknown) === shape(known) && new Set([...known, ...unknown].map((x) => x.data.message)).size === 2);
  const limited = known.find((x) => x.status === 429);
  check('the 429 is clear, has Retry-After and reveals nothing', /Too many login attempts/.test(limited.data.message) && Number(limited.retryAfter) > 0 && !limited.data.errors);
  check('the real admin logs in from another address meanwhile', (await login('admin@pq.test', adminPw, '10.0.0.4')).status === 200);
  const t1 = [], t2 = [];
  for (let i = 0; i < 4; i++) { t1.push((await login('customer@pq.test', 'wrong-password', '10.0.0.5')).ms); t2.push((await login(`no${i}@pq.test`, 'wrong-password', '10.0.0.5')).ms); }
  const mid = (l) => [...l].sort((x, y) => x - y)[1];
  check('known and unknown e-mails take about the same time', mid(t2) > mid(t1) * 0.5 && mid(t2) < mid(t1) * 2, `${Math.round(mid(t1))} / ${Math.round(mid(t2))} ms`);
  check('customer login still works, a success clears the count', (await login('customer@pq.test', adminPw, '10.0.0.5')).status === 200);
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
