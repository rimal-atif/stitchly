// Inventory + Customer management API tests. Uses only temporary @p8.test accounts and "P8 …" products.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { idsOf, removeTestEvents } from './lib/testEvents.mjs';
// Paths are relative to this file, so the tests work wherever the project is cloned
const SERVER = fileURLToPath(new URL('../../', import.meta.url)); // the server folder
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));

const B = (process.env.STITCHLY_API_URL || 'http://localhost:5000') + '/api';
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const call = async (method, url, { token, json, form } = {}) => {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const r = await fetch(B + url, { method, headers, body });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { /* not JSON (e.g. an HTML error page): data stays null */ }
  return { status: r.status, data, text };
};
const formOf = (o) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); return f; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const stockOf = async (id) => (await db.collection('products').findOne({ _id: oid(id) }))?.stock;

const cleanup = async () => {
  const users = await db.collection('users').find({ email: /@p8\.test$/ }).toArray();
  const ids = users.map((u) => u._id);
  await db.collection('orders').deleteMany({ customer: { $in: ids } });
  await db.collection('carts').deleteMany({ customer: { $in: ids } });
  await removeTestEvents(db, { users: ids, products: await idsOf(db, 'products', { name: /^P8 / }) });
  await db.collection('products').deleteMany({ name: /^P8 / });
  await db.collection('categories').deleteMany({ name: 'P8 Category' });
  await db.collection('users').deleteMany({ email: /@p8\.test$/ });
};
await cleanup();

const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
await User.create({ name: 'P8 Admin', email: 'admin@p8.test', password: adminPw, role: 'admin' });
const T = (await call('POST', '/auth/login', { json: { email: 'admin@p8.test', password: adminPw } })).data.token;
const cat = (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'P8 Category', isActive: true }) })).data.category;
const mk = async (name, price, stock) => (await call('POST', '/admin/products', { token: T, form: formOf({ name, description: 'P8 item', productType: 'Clothing', category: cat._id, isActive: true, price, stock, sizes: [], colors: [] }) })).data.product;
const P0 = await mk('P8 Empty Shawl', 3000, 0);
const P3 = await mk('P8 Bangles', 1200, 3);
const P5 = await mk('P8 Clutch', 2500, 5);
const P6 = await mk('P8 Dupatta', 1800, 6);
const P20 = await mk('P8 Abaya', 6500, 20);
check('fixtures created', [P0, P3, P5, P6, P20].every(Boolean));

const reg = async (name, email, phone) => (await call('POST', '/auth/register', { json: { name, email, password: 'Secret123', phone } })).data.token;
const C1 = await reg('Zainab Qureshi', 'zainab@p8.test', '0345 1234567');
await sleep(30);
const C2 = await reg('Faraz Ahmed', 'faraz@p8.test', '0311-7654321');
await sleep(30);
await reg('Ayla Noor', 'ayla@p8.test', ''); // a third customer (no phone) for the customer list tests
const ids = Object.fromEntries((await db.collection('users').find({ email: /@p8\.test$/ }).toArray()).map((u) => [u.email, String(u._id)]));
const adminId = ids['admin@p8.test'];
const address = (n, e) => ({ fullName: n, phone: '0300-1234567', email: e, street: 'House 1, Street 2, Model Town', city: 'Lahore', province: 'Punjab', postalCode: '54000' });
const order = async (token, lines, who) => {
  for (const l of lines) { const r = await call('POST', '/cart', { token, json: l }); if (r.status >= 300) throw new Error(r.data?.message); }
  const r = await call('POST', '/orders', { token, json: { deliveryAddress: address(...who) } });
  if (r.status !== 201) throw new Error(r.data?.message);
  return r.data.order;
};
const status = (id, s) => call('PATCH', `/admin/orders/${id}/status`, { token: T, json: { status: s } });

console.log('\n--- Security');
for (const url of ['/admin/inventory', '/admin/customers', '/admin/customers/stats', `/admin/customers/${ids['zainab@p8.test']}`]) {
  check(`guest GET ${url.replace(/[a-f\d]{24}/, ':id')} -> 401`, (await call('GET', url)).status === 401);
  check(`customer GET ${url.replace(/[a-f\d]{24}/, ':id')} -> 403`, (await call('GET', url, { token: C1 })).status === 403);
}
check('guest PATCH stock -> 401', (await call('PATCH', `/admin/inventory/${P3._id}/stock`, { json: { stock: 99 } })).status === 401);
check('customer PATCH stock -> 403', (await call('PATCH', `/admin/inventory/${P3._id}/stock`, { token: C1, json: { stock: 99 } })).status === 403);
check('stock unchanged after unauthorised attempts', (await stockOf(P3._id)) === 3);

console.log('\n--- Inventory: summary, search, filters, sort, pagination');
const inv = await call('GET', '/admin/inventory', { token: T });
const all = await db.collection('products').find({}).toArray();
const exp = { totalProducts: all.length, totalStock: all.reduce((s, p) => s + p.stock, 0), lowStock: all.filter((p) => p.stock > 0 && p.stock <= 5).length, outOfStock: all.filter((p) => p.stock <= 0).length };
check('summary matches MongoDB', inv.status === 200 && ['totalProducts', 'totalStock', 'lowStock', 'outOfStock'].every((k) => inv.data.summary[k] === exp[k]), JSON.stringify(inv.data.summary));
check('low stock threshold is 5', inv.data.summary.lowStockThreshold === 5);
const row = (await call('GET', '/admin/inventory?search=p8 bangles', { token: T })).data.products;
check('search by name (case-insensitive)', row.length === 1 && row[0].name === 'P8 Bangles');
check('row has image, name, category, price, stock, status', row[0].category?.name === 'P8 Category' && row[0].price === 1200 && row[0].stock === 3 && row[0].stockStatus === 'low' && 'image' in row[0]);
const q = async (qs) => (await call('GET', `/admin/inventory?search=P8&limit=50&${qs}`, { token: T })).data.products.map((p) => p.name);
check('category filter', (await call('GET', `/admin/inventory?category=${cat._id}&limit=50`, { token: T })).data.products.length === 5);
check('filter: in stock (> 5)', JSON.stringify((await q('stock=in')).sort()) === JSON.stringify(['P8 Abaya', 'P8 Dupatta']));
check('filter: low stock (1–5, includes exactly 5)', JSON.stringify((await q('stock=low')).sort()) === JSON.stringify(['P8 Bangles', 'P8 Clutch']));
check('filter: out of stock', JSON.stringify(await q('stock=out')) === JSON.stringify(['P8 Empty Shawl']));
check('sort by stock ascending', JSON.stringify(await q('sort=stock_asc')) === JSON.stringify(['P8 Empty Shawl', 'P8 Bangles', 'P8 Clutch', 'P8 Dupatta', 'P8 Abaya']));
check('sort by stock descending', (await q('sort=stock_desc'))[0] === 'P8 Abaya');
check('sort by name A–Z', JSON.stringify(await q('sort=name_asc')) === JSON.stringify(['P8 Abaya', 'P8 Bangles', 'P8 Clutch', 'P8 Dupatta', 'P8 Empty Shawl']));
check('sort by name Z–A', (await q('sort=name_desc'))[0] === 'P8 Empty Shawl');
const pg = await call('GET', '/admin/inventory?search=P8&limit=2&page=3&sort=name_asc', { token: T });
check('pagination', pg.data.pagination.total === 5 && pg.data.pagination.pages === 3 && pg.data.products.length === 1 && pg.data.products[0].name === 'P8 Empty Shawl');
check('invalid stock filter -> 400', (await call('GET', '/admin/inventory?stock=some', { token: T })).status === 400);
check('invalid sort -> 400', (await call('GET', '/admin/inventory?sort=price', { token: T })).status === 400);
check('invalid category -> 400', (await call('GET', '/admin/inventory?category=abc', { token: T })).status === 400);

console.log('\n--- Inventory: stock updates');
const up = (id, body) => call('PATCH', `/admin/inventory/${id}/stock`, { token: T, json: body });
const u1 = await up(P3._id, { stock: 12, expectedStock: 3 });
check('valid update -> 200', u1.status === 200 && u1.data.product.stock === 12 && u1.data.product.stockStatus === 'in', u1.data?.message);
check('update persisted in MongoDB', (await stockOf(P3._id)) === 12);
check('response includes refreshed summary', u1.data.summary.totalStock === exp.totalStock + 9);
for (const [label, value] of [['negative', -1], ['decimal', 1.5], ['text', 'abc'], ['empty', ''], ['missing', undefined], ['too large', 100001]]) {
  check(`${label} stock -> 400`, (await up(P3._id, { stock: value })).status === 400);
}
check('stock never became negative or invalid', (await stockOf(P3._id)) === 12);
check('setting 0 is allowed', (await up(P0._id, { stock: 0, expectedStock: 0 })).status === 200);
const stale = await up(P3._id, { stock: 50, expectedStock: 3 });
check('stale expectedStock -> 409 with current value', stale.status === 409 && stale.data.errors?.currentStock === 12, stale.data?.message);
check('stale update did not change stock', (await stockOf(P3._id)) === 12);
check('unknown product -> 404', (await up('507f1f77bcf86cd799439011', { stock: 1 })).status === 404);
check('invalid id -> 400', (await up('abc', { stock: 1 })).status === 400);
check('update without expectedStock still works', (await up(P3._id, { stock: 10 })).status === 200 && (await stockOf(P3._id)) === 10);
const par = await Promise.all([11, 12, 13, 14, 15].map((n) => up(P3._id, { stock: n, expectedStock: 10 })));
check('5 parallel updates from the same starting value -> exactly one wins', par.filter((r) => r.status === 200).length === 1 && par.filter((r) => r.status === 409).length === 4);

console.log('\n--- Checkout + cancellation still work with manual stock');
await up(P20._id, { stock: 8, expectedStock: 20 });
const oA = await order(C1, [{ productId: P20._id, quantity: 2 }], ['Zainab Qureshi', 'zainab@p8.test']);
check('checkout deducts from the manually set stock (8 -> 6)', (await stockOf(P20._id)) === 6);
const staleAfterSale = await up(P20._id, { stock: 30, expectedStock: 8 });
check('admin edit based on the pre-sale number is refused (sale not overwritten)', staleAfterSale.status === 409 && (await stockOf(P20._id)) === 6);
const oC = await order(C1, [{ productId: P20._id, quantity: 3 }], ['Zainab Qureshi', 'zainab@p8.test']);
check('second order deducts (6 -> 3)', (await stockOf(P20._id)) === 3);
await up(P20._id, { stock: 10, expectedStock: 3 });
await status(oC._id, 'Cancelled');
check('cancellation restores on top of the manual change (10 + 3 = 13)', (await stockOf(P20._id)) === 13);
check('repeat cancel does not restore again', (await status(oC._id, 'Cancelled')).status === 409 && (await stockOf(P20._id)) === 13);
await up(P5._id, { stock: 1, expectedStock: 5 });
check('cannot add more than the manual stock to the bag', (await call('POST', '/cart', { token: C2, json: { productId: P5._id, quantity: 2 } })).status === 409);
check('out-of-stock product cannot be added', (await call('POST', '/cart', { token: C2, json: { productId: P0._id, quantity: 1 } })).status === 409);
const oB = await order(C1, [{ productId: P6._id, quantity: 1 }], ['Zainab Qureshi', 'zainab@p8.test']);
const oD = await order(C2, [{ productId: P5._id, quantity: 1 }], ['Faraz Ahmed', 'faraz@p8.test']);
check('ordering the last unit works and stock hits 0', (await stockOf(P5._id)) === 0);
for (const s of ['Confirmed', 'Preparing', 'Shipped', 'Delivered']) await status(oA._id, s);

console.log('\n--- Customers: stats, list, spending');
const st = (await call('GET', '/admin/customers/stats', { token: T })).data.stats;
const custs = await db.collection('users').find({ role: 'customer' }).toArray();
const withIds = new Set((await db.collection('orders').distinct('customer')).map(String));
const since = Date.now() - 30 * 86400000;
check('total customers matches MongoDB', st.total === custs.length, `${st.total}`);
check('new customers (30 days) matches MongoDB', st.newLast30Days === custs.filter((c) => +c.createdAt >= since).length);
check('with / without orders match MongoDB', st.withOrders === custs.filter((c) => withIds.has(String(c._id))).length && st.withoutOrders === st.total - st.withOrders);

const list = await call('GET', '/admin/customers?search=p8.test&limit=50', { token: T });
const byEmail = Object.fromEntries(list.data.customers.map((c) => [c.email, c]));
check('list returns only customers (no admins)', list.data.customers.length === 3 && !byEmail['admin@p8.test']);
check('row has name, email, phone, registration date, orders, spending', byEmail['zainab@p8.test'] && byEmail['zainab@p8.test'].name === 'Zainab Qureshi' && 'phone' in byEmail['zainab@p8.test'] && byEmail['zainab@p8.test'].createdAt);
const zSpend = oA.totalAmount + oB.totalAmount;
check('spending excludes cancelled orders', byEmail['zainab@p8.test'].totalSpending === zSpend, `${byEmail['zainab@p8.test'].totalSpending} vs ${zSpend} (cancelled ${oC.totalAmount})`);
check('order counts include cancelled, shown separately', byEmail['zainab@p8.test'].totalOrders === 3 && byEmail['zainab@p8.test'].cancelledOrders === 1);
check('customer with one order', byEmail['faraz@p8.test'].totalOrders === 1 && byEmail['faraz@p8.test'].totalSpending === oD.totalAmount);
check('customer without orders', byEmail['ayla@p8.test'].totalOrders === 0 && byEmail['ayla@p8.test'].totalSpending === 0);
check('no password or hash in the list response', !/password|\$2[aby]\$/.test(list.text));

const names = async (qs) => (await call('GET', `/admin/customers?${qs}`, { token: T })).data.customers.map((c) => c.name);
check('search by name', JSON.stringify(await names('search=zainab')) === JSON.stringify(['Zainab Qureshi']));
check('search by email', JSON.stringify(await names('search=faraz@p8')) === JSON.stringify(['Faraz Ahmed']));
const zPhone = (await db.collection('users').findOne({ email: 'zainab@p8.test' })).phone;
check('search by phone as stored', (await names(`search=${encodeURIComponent(zPhone)}`)).includes('Zainab Qureshi'), zPhone);
check('search by phone digits without spaces', (await names('search=03451234567')).includes('Zainab Qureshi'));
check('search by partial phone', (await names('search=7654321')).includes('Faraz Ahmed'));
check('filter: with orders', JSON.stringify((await names('search=p8.test&orders=with')).sort()) === JSON.stringify(['Faraz Ahmed', 'Zainab Qureshi']));
check('filter: without orders', JSON.stringify(await names('search=p8.test&orders=without')) === JSON.stringify(['Ayla Noor']));
check('sort: newest', JSON.stringify(await names('search=p8.test&sort=newest')) === JSON.stringify(['Ayla Noor', 'Faraz Ahmed', 'Zainab Qureshi']));
check('sort: oldest', JSON.stringify(await names('search=p8.test&sort=oldest')) === JSON.stringify(['Zainab Qureshi', 'Faraz Ahmed', 'Ayla Noor']));
check('sort: highest spending', (await names('search=p8.test&sort=spending'))[0] === 'Zainab Qureshi' && (await names('search=p8.test&sort=spending'))[2] === 'Ayla Noor');
check('sort: most orders', JSON.stringify(await names('search=p8.test&sort=orders')) === JSON.stringify(['Zainab Qureshi', 'Faraz Ahmed', 'Ayla Noor']));
const cp = await call('GET', '/admin/customers?search=p8.test&limit=1&page=2&sort=oldest', { token: T });
check('pagination', cp.data.pagination.total === 3 && cp.data.pagination.pages === 3 && cp.data.customers[0].name === 'Faraz Ahmed');
check('invalid sort -> 400', (await call('GET', '/admin/customers?sort=name', { token: T })).status === 400);
check('invalid orders filter -> 400', (await call('GET', '/admin/customers?orders=many', { token: T })).status === 400);
check('regex characters in search are safe', (await call('GET', '/admin/customers?search=(.*', { token: T })).status === 200);

console.log('\n--- Customer details');
const d = await call('GET', `/admin/customers/${ids['zainab@p8.test']}`, { token: T });
check('details -> 200 with profile', d.status === 200 && d.data.customer.name === 'Zainab Qureshi' && d.data.customer.email === 'zainab@p8.test' && d.data.customer.createdAt);
check('no password, hash or role leaks', !/password|\$2[aby]\$/.test(d.text) && !('role' in d.data.customer));
check('complete order history, newest first', JSON.stringify(d.data.orders.map((o) => o.orderNumber)) === JSON.stringify([oB.orderNumber, oC.orderNumber, oA.orderNumber]));
check('history has status, total, item count and id for linking', d.data.orders.find((o) => o.orderNumber === oA.orderNumber).orderStatus === 'Delivered' && d.data.orders.find((o) => o.orderNumber === oC.orderNumber).orderStatus === 'Cancelled' && d.data.orders.every((o) => o._id && o.itemCount > 0));
check('summary: spending excludes cancelled', d.data.summary.totalSpending === zSpend && d.data.summary.cancelledOrders === 1 && d.data.summary.totalOrders === 3);
check('summary: delivered value + average', d.data.summary.deliveredSpending === oA.totalAmount && d.data.summary.averageOrderValue === Math.round(zSpend / 2));
check('summary: status breakdown', d.data.summary.byStatus.Delivered === 1 && d.data.summary.byStatus.Cancelled === 1 && d.data.summary.byStatus.Pending === 1);
const none = await call('GET', `/admin/customers/${ids['ayla@p8.test']}`, { token: T });
check('customer without orders shows empty history', none.status === 200 && none.data.orders.length === 0 && none.data.summary.totalSpending === 0 && none.data.summary.lastOrderAt === null);
check('admin account is not a customer -> 404', (await call('GET', `/admin/customers/${adminId}`, { token: T })).status === 404);
check('unknown id -> 404', (await call('GET', '/admin/customers/507f1f77bcf86cd799439011', { token: T })).status === 404);
check('invalid id -> 400', (await call('GET', '/admin/customers/abc', { token: T })).status === 400);
check('linked admin order details open', (await call('GET', `/admin/orders/${d.data.orders[0]._id}`, { token: T })).status === 200);

await cleanup();
check('cleanup complete', (await db.collection('users').countDocuments({ email: /@p8\.test$/ })) === 0 && (await db.collection('products').countDocuments({ name: /^P8 / })) === 0);
await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
