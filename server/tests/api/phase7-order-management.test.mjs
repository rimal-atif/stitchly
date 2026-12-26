// Phase 7 API tests — admin order management, status workflow, shipping, cancellation + restock
// Uses only temporary @p7.test accounts and "P7 …" products, all removed at the end.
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
const stockOf = async (id) => (await db.collection('products').findOne({ _id: oid(id) }))?.stock;

// Clean any leftovers from an earlier interrupted run (test data only)
const cleanup = async () => {
  const users = await db.collection('users').find({ email: /@p7\.test$/ }).toArray();
  const ids = users.map((u) => u._id);
  await db.collection('orders').deleteMany({ customer: { $in: ids } });
  await db.collection('carts').deleteMany({ customer: { $in: ids } });
  const prods = await db.collection('products').find({ name: /^P7 / }).toArray();
  await removeTestEvents(db, { users: ids, products: prods });
  await db.collection('products').deleteMany({ _id: { $in: prods.map((p) => p._id) } });
  await db.collection('categories').deleteMany({ name: 'P7 Category' });
  await db.collection('users').deleteMany({ email: /@p7\.test$/ });
};
await cleanup();

// Temporary admin (generated password, never printed)
const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
await User.create({ name: 'P7 Admin', email: 'admin@p7.test', password: adminPw, role: 'admin' });
const T = (await call('POST', '/auth/login', { json: { email: 'admin@p7.test', password: adminPw } })).data.token;

const cat = (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'P7 Category', isActive: true }) })).data.category;
const mk = async (f) => (await call('POST', '/admin/products', { token: T, form: formOf({ description: 'P7 item', productType: 'Clothing', category: cat._id, isActive: true, ...f }) })).data.product;
const P1 = await mk({ name: 'P7 Lawn Suit', price: 4000, stock: 10, sizes: ['S', 'M', 'L'], colors: ['Ivory'] });
const P2 = await mk({ name: 'P7 Clutch', price: 2500, stock: 10, sizes: [], colors: [] });
const P3 = await mk({ name: 'P7 Dupatta', price: 1500, stock: 10, sizes: [], colors: [] });
const P4 = await mk({ name: 'P7 To Delete', price: 3000, stock: 5, sizes: [], colors: [] });
check('fixtures created', [P1, P2, P3, P4].every(Boolean));

const reg = async (name, email) => (await call('POST', '/auth/register', { json: { name, email, password: 'Secret123', phone: '0300 1234567' } })).data.token;
const C1 = await reg('Hira Siddiqui', 'hira@p7.test');
const C2 = await reg('Usman Tariq', 'usman@p7.test');
const C1user = await db.collection('users').findOne({ email: 'hira@p7.test' });
const address = { fullName: 'Hira Siddiqui', phone: '0300-1234567', email: 'hira@p7.test', street: 'House 5, Street 9, DHA Phase 6', city: 'Karachi', province: 'Sindh', postalCode: '75500' };

// Places an order for a customer: lines = [{ productId, size, color, quantity }]
const address2 = { ...address, fullName: 'Usman Tariq', email: 'usman@p7.test' };
const placeOrder = async (token, lines, notes = '') => {
  for (const l of lines) {
    const r = await call('POST', '/cart', { token, json: l });
    if (r.status >= 300) throw new Error('cart add failed: ' + r.data?.message);
  }
  const r = await call('POST', '/orders', { token, json: { deliveryAddress: token === C2 ? address2 : address, customerNotes: notes, paymentMethod: 'Cash on Delivery' } });
  if (r.status !== 201) throw new Error('order failed: ' + r.data?.message);
  return r.data.order;
};
const setStatus = (id, status, extra = {}, token = T) => call('PATCH', `/admin/orders/${id}/status`, { token, json: { status, ...extra } });

console.log('\n--- Access control');
check('guest GET /admin/orders -> 401', (await call('GET', '/admin/orders')).status === 401);
check('customer GET /admin/orders -> 403', (await call('GET', '/admin/orders', { token: C1 })).status === 403);
check('customer GET /admin/orders/stats -> 403', (await call('GET', '/admin/orders/stats', { token: C1 })).status === 403);

const O1 = await placeOrder(C1, [
  { productId: P1._id, size: 'M', color: 'Ivory', quantity: 2 },
  { productId: P1._id, size: 'L', color: 'Ivory', quantity: 1 },
  { productId: P2._id, quantity: 1 },
], 'Please call before delivery');
check('customer PATCH admin status -> 403', (await setStatus(O1._id, 'Confirmed', {}, C1)).status === 403);
check('customer GET admin order details -> 403', (await call('GET', `/admin/orders/${O1._id}`, { token: C1 })).status === 403);
check('stock deducted at placement (Phase 6 still works)', (await stockOf(P1._id)) === 7 && (await stockOf(P2._id)) === 9);
check('new order starts with an "Order placed" history entry', O1.statusHistory?.length === 1 && O1.statusHistory[0].to === 'Pending');

console.log('\n--- 1/3. Admin list + details');
const list = await call('GET', '/admin/orders?search=p7.test&limit=50', { token: T });
const row = list.data.orders?.find((o) => o._id === O1._id);
check('admin can fetch orders', list.status === 200 && Boolean(row));
check('list row has customer name, email, item count, total, payment, status',
  row && row.customer.name === 'Hira Siddiqui' && row.customer.email === 'hira@p7.test' && row.itemCount === 4 && row.totalAmount === O1.totalAmount && row.paymentMethod === 'Cash on Delivery' && row.orderStatus === 'Pending');

// Edit the product after ordering — the order must keep its snapshot
await call('PUT', `/admin/products/${P1._id}`, { token: T, form: formOf({ name: 'P7 Lawn Suit RENAMED', price: 9999, expectedPrice: P1.price, expectedSalePrice: '', description: 'P7 item', productType: 'Clothing', category: cat._id, stock: 7, sizes: ['S', 'M', 'L'], colors: ['Ivory'], isActive: true }) });
const det = await call('GET', `/admin/orders/${O1._id}`, { token: T });
check('admin can view order details', det.status === 200 && det.data.order.orderNumber === O1.orderNumber);
check('details include customer email + phone and delivery address', det.data.order.customer?.email === 'hira@p7.test' && det.data.order.deliveryAddress.city === 'Karachi' && det.data.order.deliveryAddress.postalCode === '75500' && det.data.order.customerNotes === 'Please call before delivery');
const snap = det.data.order.items.find((i) => i.size === 'M');
check('items use saved snapshots (name/price unchanged after product edit)', snap.name === 'P7 Lawn Suit' && snap.price === 4000 && snap.lineTotal === 8000);
check('allowed next statuses for Pending = Confirmed, Cancelled', JSON.stringify(det.data.order.allowedStatuses) === JSON.stringify(['Confirmed', 'Cancelled']));
check('invalid order id -> 400', (await call('GET', '/admin/orders/abc', { token: T })).status === 400);
check('unknown order id -> 404', (await call('GET', '/admin/orders/507f1f77bcf86cd799439011', { token: T })).status === 404);

console.log('\n--- 4/5. Status updates + invalid transitions');
check('unknown status value -> 400', (await setStatus(O1._id, 'Lost')).status === 400);
check('missing status -> 400', (await call('PATCH', `/admin/orders/${O1._id}/status`, { token: T, json: {} })).status === 400);
check('Pending -> Shipped (skipping steps) -> 409', (await setStatus(O1._id, 'Shipped')).status === 409);
check('Pending -> Delivered -> 409', (await setStatus(O1._id, 'Delivered')).status === 409);
check('Pending -> Pending -> 409', (await setStatus(O1._id, 'Pending')).status === 409);
const c1 = await setStatus(O1._id, 'Confirmed', { note: 'Confirmed by phone' });
check('Pending -> Confirmed -> 200', c1.status === 200 && c1.data.order.orderStatus === 'Confirmed', c1.data?.message);
check('Confirmed -> Pending (going back) -> 409', (await setStatus(O1._id, 'Pending')).status === 409);
check('Confirmed -> Delivered -> 409', (await setStatus(O1._id, 'Delivered')).status === 409);
const c2 = await setStatus(O1._id, 'Preparing');
check('Confirmed -> Preparing -> 200', c2.status === 200 && c2.data.order.orderStatus === 'Preparing');
check('invalid tracking number -> 400', (await setStatus(O1._id, 'Shipped', { shipping: { trackingNumber: '<script>' } })).status === 400);
const c3 = await setStatus(O1._id, 'Shipped', { shipping: { courier: 'TCS', trackingNumber: 'TCS-778899', notes: 'Expected in 2-3 days' } });
check('Preparing -> Shipped with courier details -> 200', c3.status === 200 && c3.data.order.shipping?.courier === 'TCS' && c3.data.order.shipping?.trackingNumber === 'TCS-778899');
check('Shipped -> Cancelled -> 409', (await setStatus(O1._id, 'Cancelled')).status === 409);

console.log('\n--- 6. Status history');
const h = c3.data.order.statusHistory;
check('history has 4 entries (placed, confirmed, preparing, shipped)', h.length === 4, JSON.stringify(h.map((x) => x.to)));
check('history records previous + new status', h[1].from === 'Pending' && h[1].to === 'Confirmed' && h[3].from === 'Preparing' && h[3].to === 'Shipped');
check('history records date and admin', h.slice(1).every((x) => x.changedAt && x.changedByName === 'P7 Admin' && x.changedByRole === 'admin' && x.changedBy));
check('history keeps the admin note', h[1].note === 'Confirmed by phone');
check('rejected changes are NOT recorded', (await db.collection('orders').findOne({ _id: oid(O1._id) })).statusHistory.length === 4);

console.log('\n--- 7. Shipping details');
const s1 = await call('PATCH', `/admin/orders/${O1._id}/shipping`, { token: T, json: { courier: 'Leopards', trackingNumber: 'LP 12345/67', notes: 'Re-booked with Leopards' } });
check('shipping details can be updated', s1.status === 200 && s1.data.order.shipping.courier === 'Leopards' && s1.data.order.shipping.trackingNumber === 'LP 12345/67');
check('empty shipping update -> 400', (await call('PATCH', `/admin/orders/${O1._id}/shipping`, { token: T, json: {} })).status === 400);
check('too-long courier -> 400', (await call('PATCH', `/admin/orders/${O1._id}/shipping`, { token: T, json: { courier: 'x'.repeat(81) } })).status === 400);

console.log('\n--- 8/9. Customer tracking + privacy');
const mine = await call('GET', `/orders/${O1._id}`, { token: C1 });
check('customer can view own order with latest status', mine.status === 200 && mine.data.order.orderStatus === 'Shipped');
check('customer sees shipping info', mine.data.order.shipping?.courier === 'Leopards' && mine.data.order.shipping?.trackingNumber === 'LP 12345/67');
check('customer sees the status timeline', mine.data.order.statusHistory.length === 4 && mine.data.order.statusHistory[3].to === 'Shipped');
check('customer does NOT see admin names, ids or internal notes', mine.data.order.statusHistory.every((x) => !('changedByName' in x) && !('changedBy' in x)) && mine.data.order.statusHistory[1].note === '');
check('customer response has no restock/internal fields', !('restock' in mine.data.order) && !('allowedStatuses' in mine.data.order));
check('customer list shows the order', (await call('GET', '/orders/my-orders', { token: C1 })).data.orders.some((o) => o._id === O1._id));
check('another customer cannot open it -> 404', (await call('GET', `/orders/${O1._id}`, { token: C2 })).status === 404);
check("another customer's list does not include it", !(await call('GET', '/orders/my-orders', { token: C2 })).data.orders.some((o) => o._id === O1._id));

console.log('\n--- 12. Delivered is final');
const d1 = await setStatus(O1._id, 'Delivered');
check('Shipped -> Delivered -> 200, payment marked Paid', d1.status === 200 && d1.data.order.orderStatus === 'Delivered' && d1.data.order.paymentStatus === 'Paid' && d1.data.order.deliveredAt);
const stockBeforeDeliveredCancel = [await stockOf(P1._id), await stockOf(P2._id)];
const dc = await setStatus(O1._id, 'Cancelled');
check('Delivered -> Cancelled -> 409', dc.status === 409 && /Delivered orders cannot be cancelled/.test(dc.data.message), dc.data?.message);
check('no stock restored for delivered order', (await stockOf(P1._id)) === stockBeforeDeliveredCancel[0] && (await stockOf(P2._id)) === stockBeforeDeliveredCancel[1]);
check('Delivered -> Shipped -> 409', (await setStatus(O1._id, 'Shipped')).status === 409);

console.log('\n--- 10/11. Cancellation restores stock exactly once');
const before2 = { p1: await stockOf(P1._id), p2: await stockOf(P2._id), p3: await stockOf(P3._id) };
const O2 = await placeOrder(C1, [
  { productId: P1._id, size: 'S', color: 'Ivory', quantity: 1 },
  { productId: P1._id, size: 'M', color: 'Ivory', quantity: 2 },
  { productId: P2._id, quantity: 1 },
  { productId: P3._id, quantity: 3 },
]);
check('placing O2 deducted stock', (await stockOf(P1._id)) === before2.p1 - 3 && (await stockOf(P2._id)) === before2.p2 - 1 && (await stockOf(P3._id)) === before2.p3 - 3);
await setStatus(O2._id, 'Confirmed');
const x1 = await setStatus(O2._id, 'Cancelled', { cancelReason: 'Customer changed their mind' });
check('Confirmed -> Cancelled -> 200', x1.status === 200 && x1.data.order.orderStatus === 'Cancelled', x1.data?.message);
check('stock restored for every product (multiple variants grouped)', (await stockOf(P1._id)) === before2.p1 && (await stockOf(P2._id)) === before2.p2 && (await stockOf(P3._id)) === before2.p3);
check('restock record complete', x1.data.order.restock.status === 'done' && x1.data.order.restock.items.length === 3 && x1.data.order.restock.items.every((l) => l.state === 'restored'));
check('cancel reason + date saved', x1.data.order.cancelReason === 'Customer changed their mind' && x1.data.order.cancelledAt);
check('message reports returned stock', /7 item\(s\) returned to stock/.test(x1.data.message), x1.data.message);
const again = await setStatus(O2._id, 'Cancelled');
check('repeating cancellation -> 409', again.status === 409);
const retry = await call('POST', `/admin/orders/${O2._id}/restock`, { token: T });
check('retry restock on a finished restock -> 409', retry.status === 409);
check('stock NOT restored twice', (await stockOf(P1._id)) === before2.p1 && (await stockOf(P2._id)) === before2.p2 && (await stockOf(P3._id)) === before2.p3);

console.log('\n--- 13. Cancelled is final');
for (const s of ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered']) {
  check(`Cancelled -> ${s} -> 409`, (await setStatus(O2._id, s)).status === 409);
}
check('shipping details on a cancelled order -> 409', (await call('PATCH', `/admin/orders/${O2._id}/shipping`, { token: T, json: { courier: 'TCS' } })).status === 409);
const custCancelled = (await call('GET', `/orders/${O2._id}`, { token: C1 })).data.order;
check('customer sees Cancelled + reason', custCancelled.orderStatus === 'Cancelled' && custCancelled.cancelReason === 'Customer changed their mind');

console.log('\n--- Concurrency');
const before3 = await stockOf(P3._id);
const O3 = await placeOrder(C2, [{ productId: P3._id, quantity: 2 }]);
const results = await Promise.all(Array.from({ length: 6 }, () => setStatus(O3._id, 'Cancelled')));
check('6 parallel cancels -> exactly one succeeds', results.filter((r) => r.status === 200).length === 1 && results.filter((r) => r.status === 409).length === 5, results.map((r) => r.status).join(','));
check('parallel cancels restored stock exactly once', (await stockOf(P3._id)) === before3);
const O3b = await placeOrder(C2, [{ productId: P3._id, quantity: 1 }]);
const conf = await Promise.all(Array.from({ length: 5 }, () => setStatus(O3b._id, 'Confirmed')));
check('5 parallel confirms -> exactly one succeeds', conf.filter((r) => r.status === 200).length === 1);
check('only one Confirmed entry in history', (await db.collection('orders').findOne({ _id: oid(O3b._id) })).statusHistory.filter((x) => x.to === 'Confirmed').length === 1);

console.log('\n--- Deleted products + interrupted restock');
const before4 = await stockOf(P2._id);
const O4 = await placeOrder(C2, [{ productId: P4._id, quantity: 2 }, { productId: P2._id, quantity: 1 }]);
await call('DELETE', `/admin/products/${P4._id}`, { token: T });
const x4 = await setStatus(O4._id, 'Cancelled');
const l4 = x4.data.order?.restock?.items || [];
check('cancelling with a deleted product succeeds', x4.status === 200 && x4.data.order.restock.status === 'done');
check('deleted product line skipped, other line restored', l4.find((l) => l.product === P4._id)?.state === 'skipped' && l4.find((l) => l.product === P2._id)?.state === 'restored' && (await stockOf(P2._id)) === before4);
check('order snapshot still shows the deleted product', x4.data.order.items.some((i) => i.name === 'P7 To Delete'));

// Simulate a restock that was interrupted half-way (one line done, one still pending)
const before5 = { p2: await stockOf(P2._id), p3: await stockOf(P3._id) };
const O5 = await placeOrder(C2, [{ productId: P2._id, quantity: 2 }, { productId: P3._id, quantity: 1 }]);
await db.collection('orders').updateOne({ _id: oid(O5._id) }, {
  $set: {
    orderStatus: 'Cancelled', cancelledAt: new Date(),
    restock: { status: 'pending', items: [
      { product: oid(P2._id), name: 'P7 Clutch', quantity: 2, state: 'restored', at: new Date() },
      { product: oid(P3._id), name: 'P7 Dupatta', quantity: 1, state: 'pending' },
    ] },
  },
});
await db.collection('products').updateOne({ _id: oid(P2._id) }, { $inc: { stock: 2 } }); // the line that "was" restored
const r5 = await call('POST', `/admin/orders/${O5._id}/restock`, { token: T });
check('retry finishes an interrupted restock', r5.status === 200 && r5.data.order.restock.status === 'done');
check('retry only restores the pending line', (await stockOf(P2._id)) === before5.p2 && (await stockOf(P3._id)) === before5.p3);
const r5b = await Promise.all([1, 2, 3].map(() => call('POST', `/admin/orders/${O5._id}/restock`, { token: T })));
check('further retries change nothing', r5b.every((r) => r.status === 409) && (await stockOf(P3._id)) === before5.p3);

console.log('\n--- 14. Existing (pre-Phase-7) orders stay compatible');
const legacyId = new mongoose.Types.ObjectId();
await db.collection('orders').insertOne({
  _id: legacyId, orderNumber: 'STL-P7LEG-' + crypto.randomBytes(2).toString('hex').toUpperCase(), customer: C1user._id,
  items: [{ product: oid(P2._id), name: 'Old Clutch', image: '', price: 2000, size: '', color: '', quantity: 1, lineTotal: 2000 }],
  subtotal: 2000, deliveryCharges: 250, totalAmount: 2250, paymentMethod: 'Cash on Delivery', paymentStatus: 'Pending', orderStatus: 'Confirmed',
  deliveryAddress: { fullName: 'Hira Siddiqui', phone: '03001234567', email: 'hira@p7.test', street: 'Old address 1', city: 'Lahore', province: '', postalCode: '' },
  customerNotes: '', createdAt: new Date(Date.now() - 86400000 * 3), updatedAt: new Date(Date.now() - 86400000 * 2),
});
const lg = await call('GET', `/admin/orders/${legacyId}`, { token: T });
check('admin opens an order without history', lg.status === 200 && Array.isArray(lg.data.order.statusHistory) && lg.data.order.statusHistory.length === 0);
check('customer opens an order without history', (await call('GET', `/orders/${legacyId}`, { token: C1 })).data.order.statusHistory.length === 0);
const lgp = await setStatus(legacyId, 'Preparing');
check('old order can continue the workflow; history starts recording', lgp.status === 200 && lgp.data.order.statusHistory.length === 1 && lgp.data.order.statusHistory[0].from === 'Confirmed');
const before6 = await stockOf(P2._id);
const lgc = await setStatus(legacyId, 'Cancelled');
check('old order can be cancelled with stock restored', lgc.status === 200 && (await stockOf(P2._id)) === before6 + 1);

console.log('\n--- 15. Search, filters, sorting, pagination');
const q = async (qs) => (await call('GET', `/admin/orders?${qs}`, { token: T })).data;
check('search by full order number', (await q(`search=${O2.orderNumber}`)).orders.length === 1);
check('search by part of the order number (case-insensitive)', (await q(`search=${O2.orderNumber.slice(-5).toLowerCase()}`)).orders.some((o) => o._id === O2._id));
check('search by order id', (await q(`search=${O3._id}`)).orders.map((o) => o._id).join() === O3._id);
check('search by customer name', (await q('search=usman tariq&limit=50')).orders.length === 4);
check('search by customer email', (await q('search=hira@p7.test&limit=50')).orders.length === 3);
check('status filter', (await q('search=p7.test&status=Cancelled&limit=50')).orders.length === 5);
check('status + search filter', (await q('search=usman&status=Confirmed')).orders.length === 1);
const today = new Date(); const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
check('date filter: from today includes new orders, excludes 3-day-old order', (await q(`search=p7.test&from=${ymd(today)}&limit=50`)).orders.length === 6);
check('date filter: up to 2 days ago -> only the old order', (await q(`search=p7.test&to=${ymd(new Date(Date.now() - 86400000 * 2))}&limit=50`)).orders.length === 1);
const newest = (await q('search=p7.test&limit=50')).orders;
const oldest = (await q('search=p7.test&sort=oldest&limit=50')).orders;
check('newest first by default', new Date(newest[0].createdAt) >= new Date(newest[newest.length - 1].createdAt));
check('oldest first', oldest[0]._id === String(legacyId) && oldest.map((o) => o._id).join() === [...newest].reverse().map((o) => o._id).join());
const p1 = await q('search=p7.test&limit=3&page=1'); const p2 = await q('search=p7.test&limit=3&page=2'); const p3 = await q('search=p7.test&limit=3&page=3');
check('pagination totals', p1.pagination.total === 7 && p1.pagination.pages === 3 && p1.orders.length === 3 && p3.orders.length === 1);
check('pages do not overlap', new Set([...p1.orders, ...p2.orders, ...p3.orders].map((o) => o._id)).size === 7);
check('invalid status filter -> 400', (await call('GET', '/admin/orders?status=Lost', { token: T })).status === 400);
check('invalid date -> 400', (await call('GET', '/admin/orders?from=28-11-2026', { token: T })).status === 400);
check('from after to -> 400', (await call('GET', '/admin/orders?from=2026-12-01&to=2026-11-01', { token: T })).status === 400);
check('invalid sort -> 400', (await call('GET', '/admin/orders?sort=price', { token: T })).status === 400);
check('regex characters in search are safe', (await call('GET', '/admin/orders?search=.*(', { token: T })).status === 200);

console.log('\n--- 16. Statistics');
const st = (await call('GET', '/admin/orders/stats', { token: T })).data.stats;
const all = await db.collection('orders').find({}).toArray();
const exp = { total: all.length, sales: all.filter((o) => o.orderStatus === 'Delivered').reduce((s, o) => s + o.totalAmount, 0) };
const statusOk = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'].every((s) => st.byStatus[s] === all.filter((o) => o.orderStatus === s).length);
check('total orders matches MongoDB', st.total === exp.total, `${st.total} vs ${exp.total}`);
check('every status count matches MongoDB', statusOk, JSON.stringify(st.byStatus));
check('total sales = delivered orders only', st.deliveredSales === exp.sales && exp.sales >= O1.totalAmount, `${st.deliveredSales}`);
check('stats are admin-only', (await call('GET', '/admin/orders/stats', { token: C2 })).status === 403);

await cleanup();
check('cleanup complete', (await db.collection('users').countDocuments({ email: /@p7\.test$/ })) === 0 && (await db.collection('products').countDocuments({ name: /^P7 / })) === 0);
await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
