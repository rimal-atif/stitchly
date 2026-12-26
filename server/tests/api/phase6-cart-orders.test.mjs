// Phase 6 API tests — cart, checkout, orders, stock safety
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
  return { status: r.status, data: await r.json().catch(() => null) };
};
const formOf = (o) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); return f; };

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const stockOf = async (id) => (await db.collection('products').findOne({ _id: oid(id) })).stock;
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: /@p6\.test$/ }) });
await db.collection('users').deleteMany({ email: /@p6\.test$/ });

// Temporary admin (generated password, deleted at the end)
const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
await User.create({ name: 'P6 Admin', email: 'admin@p6.test', password: adminPw, role: 'admin' });
const T = (await call('POST', '/auth/login', { json: { email: 'admin@p6.test', password: adminPw } })).data.token;

// Fixtures
const cat = (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'P6 Category', isActive: true }) })).data.category;
const mk = async (f) => (await call('POST', '/admin/products', { token: T, form: formOf({ description: 'P6 item', productType: 'Clothing', category: cat._id, isActive: true, ...f }) })).data.product;
const P1 = await mk({ name: 'P6 Lawn Suit', price: 4000, stock: 5, sizes: ['S', 'M', 'L'], colors: ['Ivory', 'Rose'] });
const P2 = await mk({ name: 'P6 Clutch', price: 2500, stock: 3, sizes: [], colors: [] });
const P3 = await mk({ name: 'P6 Sold Out', price: 3000, stock: 0, sizes: ['M'], colors: [] });
const P4 = await mk({ name: 'P6 Inactive', price: 3000, stock: 5, isActive: false });
const P5 = await mk({ name: 'P6 Last One', price: 7000, stock: 1, sizes: [], colors: [] });
check('fixtures created', [P1, P2, P3, P4, P5].every(Boolean));

const reg = async (name, email) => (await call('POST', '/auth/register', { json: { name, email, password: 'Secret123', phone: '0300 1234567' } })).data.token;
const C1 = await reg('Sana Khan', 'sana@p6.test');
const C2 = await reg('Ali Raza', 'ali@p6.test');
const address = { fullName: 'Sana Khan', phone: '0300-1234567', email: 'sana@p6.test', street: 'House 12, Street 4, Gulberg III', city: 'Lahore', province: 'Punjab', postalCode: '54660' };

console.log('\n--- Access control');
check('guest GET /cart -> 401', (await call('GET', '/cart')).status === 401);
check('guest POST /cart -> 401', (await call('POST', '/cart', { json: { productId: P1._id } })).status === 401);
check('admin GET /cart -> 403', (await call('GET', '/cart', { token: T })).status === 403);
check('guest POST /orders -> 401', (await call('POST', '/orders', { json: {} })).status === 401);
check('admin POST /orders -> 403', (await call('POST', '/orders', { token: T, json: { deliveryAddress: address } })).status === 403);
check('guest GET /orders/my-orders -> 401', (await call('GET', '/orders/my-orders')).status === 401);
check('admin GET /orders/my-orders -> 403', (await call('GET', '/orders/my-orders', { token: T })).status === 403);

console.log('\n--- Cart');
const empty = await call('GET', '/cart', { token: C1 });
check('new customer has an empty cart', empty.status === 200 && empty.data.items.length === 0 && empty.data.summary.itemCount === 0 && empty.data.summary.canCheckout === false);
const a1 = await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'M', color: 'Ivory', quantity: 2 } });
check('add item -> 201', a1.status === 201 && a1.data.items.length === 1 && a1.data.summary.itemCount === 2, a1.data.message);
const a2 = await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'm', color: 'ivory', quantity: 1 } });
check('same variant (case-insensitive) increases quantity, no duplicate line', a2.status === 200 && a2.data.items.length === 1 && a2.data.items[0].quantity === 3);
const a3 = await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'L', color: 'Rose', quantity: 1 } });
check('different variant -> separate line', a3.data.items.length === 2 && a3.data.summary.itemCount === 4);
const a4 = await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'S', color: 'Rose', quantity: 2 } });
check('total across variants cannot exceed stock (4 + 2 > 5) -> 409', a4.status === 409, a4.data.message);
check('missing size -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P1._id, color: 'Ivory' } })).status === 400);
check('invalid size -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'XXL', color: 'Ivory' } })).status === 400);
check('missing colour -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'M' } })).status === 400);
check('size on product without sizes -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P2._id, size: 'M' } })).status === 400);
check('invalid product id -> 400', (await call('POST', '/cart', { token: C1, json: { productId: 'abc' } })).status === 400);
check('unknown product -> 404', (await call('POST', '/cart', { token: C1, json: { productId: '507f1f77bcf86cd799439011' } })).status === 404);
check('inactive product -> 404', (await call('POST', '/cart', { token: C1, json: { productId: P4._id } })).status === 404);
check('out-of-stock product -> 409', (await call('POST', '/cart', { token: C1, json: { productId: P3._id, size: 'M' } })).status === 409);
check('quantity 0 -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 0 } })).status === 400);
check('quantity 1.5 -> 400', (await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 1.5 } })).status === 400);
check('quantity above stock -> 409', (await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 4 } })).status === 409);
check('client-sent price is ignored', (await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 1, price: 1 } })).data.items.find((i) => i.product.name === 'P6 Clutch').unitPrice === 2500);

let cart = (await call('GET', '/cart', { token: C1 })).data;
const lineM = cart.items.find((i) => i.size === 'M');
const lineL = cart.items.find((i) => i.size === 'L');
check('cart totals from MongoDB (3×4000 + 1×4000 + 1×2500 = 18,500; free delivery ≥ 10,000)', cart.summary.subtotal === 18500 && cart.summary.deliveryFee === 0 && cart.summary.total === 18500, JSON.stringify(cart.summary));
const upd = await call('PATCH', `/cart/${lineM._id}`, { token: C1, json: { quantity: 2 } });
check('decrease quantity', upd.status === 200 && upd.data.items.find((i) => i.size === 'M').quantity === 2);
check('increase above available -> 409', (await call('PATCH', `/cart/${lineM._id}`, { token: C1, json: { quantity: 5 } })).status === 409);
check('invalid item id -> 400', (await call('PATCH', '/cart/xyz', { token: C1, json: { quantity: 1 } })).status === 400);
check('customer B cannot update A\'s item -> 404', (await call('PATCH', `/cart/${lineM._id}`, { token: C2, json: { quantity: 1 } })).status === 404);
check('customer B cannot delete A\'s item -> 404', (await call('DELETE', `/cart/${lineM._id}`, { token: C2 })).status === 404);
const rem = await call('DELETE', `/cart/${lineL._id}`, { token: C1 });
check('remove item', rem.status === 200 && rem.data.items.length === 2);
check('cart persists in MongoDB (new request, same data)', (await call('GET', '/cart', { token: C1 })).data.summary.itemCount === 3);
const relog = (await call('POST', '/auth/login', { json: { email: 'sana@p6.test', password: 'Secret123' } })).data.token;
check('cart survives logout/login (new token)', (await call('GET', '/cart', { token: relog })).data.summary.itemCount === 3);
const clr = await call('DELETE', '/cart', { token: C1 });
check('clear cart', clr.status === 200 && clr.data.items.length === 0);

console.log('\n--- Stock / price / availability changes after adding');
await call('POST', '/cart', { token: C1, json: { productId: P1._id, size: 'M', color: 'Rose', quantity: 3 } });
await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 1 } });
await call('PATCH', `/admin/products/${P1._id}/stock`, { token: T, json: { stock: 2 } });
cart = (await call('GET', '/cart', { token: C1 })).data;
const low = cart.items.find((i) => i.product.name === 'P6 Lawn Suit');
check('stock reduced below cart qty -> warning, cannot checkout', low.status === 'insufficient_stock' && low.maxQuantity === 2 && cart.summary.canCheckout === false, low.message);
const blocked = await call('POST', '/orders', { token: C1, json: { deliveryAddress: address } });
check('checkout with insufficient stock -> 409 with item list', blocked.status === 409 && blocked.data.errors?.items?.length === 1, blocked.data.message);
check('cart retained after failed checkout', (await call('GET', '/cart', { token: C1 })).data.items.length === 2);
await call('PATCH', `/cart/${low._id}`, { token: C1, json: { quantity: 2 } });
check('after lowering quantity the cart is valid', (await call('GET', '/cart', { token: C1 })).data.summary.canCheckout === true);

await call('PATCH', `/admin/products/${P2._id}/status`, { token: T, json: { isActive: false } });
cart = (await call('GET', '/cart', { token: C1 })).data;
check('deactivated product shown as unavailable', cart.items.find((i) => i.product.name === 'P6 Clutch').status === 'unavailable' && !cart.summary.canCheckout);
check('checkout with deactivated product -> 409', (await call('POST', '/orders', { token: C1, json: { deliveryAddress: address } })).status === 409);
await call('PATCH', `/admin/products/${P2._id}/status`, { token: T, json: { isActive: true } });

// Price change: admin edits price 4000 → 4500
const pf = formOf({ name: 'P6 Lawn Suit', description: 'P6 item', productType: 'Clothing', category: cat._id, price: 4500, expectedPrice: 4000, expectedSalePrice: '', stock: 2, sizes: ['S', 'M', 'L'], colors: ['Ivory', 'Rose'], isActive: true, existingImages: [] });
await call('PUT', `/admin/products/${P1._id}`, { token: T, form: pf });
cart = (await call('GET', '/cart', { token: C1 })).data;
const priced = cart.items.find((i) => i.product.name === 'P6 Lawn Suit');
check('price change detected and new price used', priced.priceChanged === true && priced.unitPrice === 4500 && priced.priceWhenAdded === 4000);
check('subtotal uses new price (2×4500 + 2500 = 11,500)', cart.summary.subtotal === 11500 && cart.summary.total === 11500);
const stale = await call('POST', '/orders', { token: C1, json: { deliveryAddress: address, expectedTotal: 10500 } });
check('checkout with outdated total -> 409 TOTAL_CHANGED', stale.status === 409 && stale.data.errors?.code === 'TOTAL_CHANGED' && stale.data.errors.total === 11500);

console.log('\n--- Checkout validation');
const bad = await call('POST', '/orders', { token: C1, json: { deliveryAddress: { fullName: '', phone: '12345', email: 'x', street: '', city: '' } } });
check('missing/invalid fields -> 400 with field errors', bad.status === 400 && ['fullName', 'phone', 'email', 'street', 'city'].every((k) => bad.data.errors?.[k]), JSON.stringify(Object.keys(bad.data.errors || {})));
for (const phone of ['0300123456', '04212345678', '+9230012345678', 'abc']) {
  check(`invalid phone "${phone}" -> 400`, (await call('POST', '/orders', { token: C1, json: { deliveryAddress: { ...address, phone } } })).data.errors?.phone !== undefined);
}
check('non-COD payment -> 400', (await call('POST', '/orders', { token: C1, json: { deliveryAddress: address, paymentMethod: 'Card' } })).data.errors?.paymentMethod !== undefined);

console.log('\n--- Successful order');
const p1Before = await stockOf(P1._id), p2Before = await stockOf(P2._id);
const placed = await call('POST', '/orders', { token: C1, json: { deliveryAddress: { ...address, phone: '+92 300 1234567' }, customerNotes: 'Please call before delivery', paymentMethod: 'Cash on Delivery', expectedTotal: 11500, totalAmount: 1 } });
const order = placed.data.order;
check('order placed -> 201', placed.status === 201, placed.data.message);
check('order number format STL-YYMMDD-XXXXX', /^STL-\d{6}-[0-9A-Z]{5}$/.test(order.orderNumber), order.orderNumber);
check('totals from MongoDB, client totalAmount ignored', order.subtotal === 11500 && order.deliveryCharges === 0 && order.totalAmount === 11500);
check('item snapshots (name, price, size, colour, qty, line total)', order.items.length === 2 && order.items.some((i) => i.name === 'P6 Lawn Suit' && i.price === 4500 && i.size === 'M' && i.color === 'Rose' && i.quantity === 2 && i.lineTotal === 9000));
check('status Pending, COD, payment Pending', order.orderStatus === 'Pending' && order.paymentMethod === 'Cash on Delivery' && order.paymentStatus === 'Pending');
check('phone normalised, address + notes saved', order.deliveryAddress.phone === '03001234567' && order.deliveryAddress.city === 'Lahore' && order.customerNotes === 'Please call before delivery');
check('no customer id / internal fields exposed', !('customer' in order) && !('__v' in order));
check('inventory deducted (Lawn 2→0, Clutch 3→2)', (await stockOf(P1._id)) === p1Before - 2 && (await stockOf(P2._id)) === p2Before - 1);
check('cart cleared after order', (await call('GET', '/cart', { token: C1 })).data.items.length === 0);
check('empty cart checkout -> 400', (await call('POST', '/orders', { token: C1, json: { deliveryAddress: address } })).status === 400);
const mine = await call('GET', '/orders/my-orders', { token: C1 });
check('customer sees own order list', mine.status === 200 && mine.data.orders.length === 1 && mine.data.orders[0].orderNumber === order.orderNumber);
check('customer reads own order', (await call('GET', `/orders/${order._id}`, { token: C1 })).data.order?.orderNumber === order.orderNumber);
check('customer B cannot read A\'s order -> 404', (await call('GET', `/orders/${order._id}`, { token: C2 })).status === 404);
check('customer B list does not include A\'s order', (await call('GET', '/orders/my-orders', { token: C2 })).data.orders.length === 0);
check('guest cannot read an order -> 401', (await call('GET', `/orders/${order._id}`)).status === 401);
check('admin cannot use customer order endpoint -> 403', (await call('GET', `/orders/${order._id}`, { token: T })).status === 403);
check('invalid order id -> 400', (await call('GET', '/orders/abc', { token: C1 })).status === 400);
check('admin dashboard order count updated', (await call('GET', '/admin/dashboard/stats', { token: T })).data.stats.orders >= 1);
check('delivery fee applied below threshold', await (async () => {
  await call('POST', '/cart', { token: C2, json: { productId: P2._id, quantity: 1 } });
  const s = (await call('GET', '/cart', { token: C2 })).data.summary;
  return s.subtotal === 2500 && s.deliveryFee === 250 && s.total === 2750;
})());
await call('DELETE', '/cart', { token: C2 });

console.log('\n--- Concurrency: two customers, one item left');
let wins = 0, losses = 0, okInvariant = true;
for (let trial = 0; trial < 5; trial++) {
  await db.collection('products').updateOne({ _id: oid(P5._id) }, { $set: { stock: 1 } });
  await call('POST', '/cart', { token: C1, json: { productId: P5._id, quantity: 1 } });
  await call('POST', '/cart', { token: C2, json: { productId: P5._id, quantity: 1 } });
  const ordersBefore = await db.collection('orders').countDocuments();
  const [r1, r2] = await Promise.all([
    call('POST', '/orders', { token: C1, json: { deliveryAddress: address } }),
    call('POST', '/orders', { token: C2, json: { deliveryAddress: { ...address, fullName: 'Ali Raza', email: 'ali@p6.test' } } }),
  ]);
  const created = [r1, r2].filter((r) => r.status === 201).length;
  const rejected = [r1, r2].filter((r) => r.status === 409).length;
  wins += created; losses += rejected;
  const stock = await stockOf(P5._id);
  const newOrders = (await db.collection('orders').countDocuments()) - ordersBefore;
  if (!(created === 1 && rejected === 1 && stock === 0 && newOrders === 1)) okInvariant = false;
  // loser keeps their cart
  const loser = r1.status === 409 ? C1 : C2;
  if ((await call('GET', '/cart', { token: loser })).data.items.length !== 1) okInvariant = false;
  await call('DELETE', '/cart', { token: C1 }); await call('DELETE', '/cart', { token: C2 });
}
check('5 races: always exactly 1 order, stock never negative, loser keeps cart', okInvariant, `orders=${wins} rejected=${losses}`);

console.log('\n--- All-or-nothing: multi-item order where one item fails');
let compensated = 0, invariantOk = true;
for (let trial = 0; trial < 8; trial++) {
  await db.collection('products').updateOne({ _id: oid(P2._id) }, { $set: { stock: 5 } });
  await db.collection('products').updateOne({ _id: oid(P5._id) }, { $set: { stock: 1 } });
  // C1 orders Clutch + Last One; C2 races for Last One
  await call('POST', '/cart', { token: C1, json: { productId: P2._id, quantity: 2 } });
  await call('POST', '/cart', { token: C1, json: { productId: P5._id, quantity: 1 } });
  await call('POST', '/cart', { token: C2, json: { productId: P5._id, quantity: 1 } });
  const before = await db.collection('orders').countDocuments({ 'items.product': oid(P2._id) });
  const [r1, r2] = await Promise.all([
    call('POST', '/orders', { token: C1, json: { deliveryAddress: address } }),
    call('POST', '/orders', { token: C2, json: { deliveryAddress: { ...address, fullName: 'Ali Raza', email: 'ali@p6.test' } } }),
  ]);
  const clutch = await stockOf(P2._id);
  const c1Orders = (await db.collection('orders').countDocuments({ 'items.product': oid(P2._id) })) - before;
  if (r1.status === 409) {
    if (r1.data.errors?.code === 'OUT_OF_STOCK') compensated++;
    // C1 failed: clutch stock must be fully restored, no C1 order, C1 cart kept
    if (clutch !== 5 || c1Orders !== 0 || (await call('GET', '/cart', { token: C1 })).data.items.length !== 2) invariantOk = false;
  } else if (r1.status === 201) {
    if (clutch !== 3 || c1Orders !== 1 || r2.status !== 409) invariantOk = false;
  } else invariantOk = false;
  if ((await stockOf(P5._id)) !== 0) invariantOk = false;
  await call('DELETE', '/cart', { token: C1 }); await call('DELETE', '/cart', { token: C2 });
}
check('no partial orders / no lost stock in 8 races', invariantOk, `rollback after partial deduction happened ${compensated} time(s)`);

console.log('\n--- Product deletion cleans carts');
await db.collection('products').updateOne({ _id: oid(P2._id) }, { $set: { stock: 5 } });
await call('POST', '/cart', { token: C2, json: { productId: P2._id, quantity: 1 } });
await call('DELETE', `/admin/products/${P2._id}`, { token: T });
check('deleted product removed from carts', (await call('GET', '/cart', { token: C2 })).data.items.length === 0);

// ---------- Cleanup ----------
const testUsers = (await db.collection('users').find({ email: /@p6\.test$/ }).project({ _id: 1 }).toArray()).map((u) => u._id);
await removeTestEvents(db, { products: [P1, P2, P3, P4, P5] });
for (const p of [P1, P3, P4, P5]) await call('DELETE', `/admin/products/${p._id}`, { token: T });
await call('DELETE', `/admin/categories/${cat._id}`, { token: T });
await db.collection('orders').deleteMany({ customer: { $in: testUsers } });
await db.collection('carts').deleteMany({ customer: { $in: testUsers } });
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: /@p6\.test$/ }) });
await db.collection('users').deleteMany({ email: /@p6\.test$/ });
check('cleanup complete',
  (await db.collection('products').countDocuments({ name: /^P6 / })) === 0 &&
  (await db.collection('categories').countDocuments({ name: /^P6 / })) === 0 &&
  (await db.collection('orders').countDocuments({ customer: { $in: testUsers } })) === 0 &&
  (await db.collection('users').countDocuments({ email: /@p6\.test$/ })) === 0);

await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
