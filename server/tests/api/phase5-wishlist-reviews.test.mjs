// Phase 5 API tests — wishlist, reviews, moderation, enhanced search, related products
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { idsOf, removeTestAudits, removeTestEvents } from './lib/testEvents.mjs';
// Paths are relative to this file, so the tests work wherever the project is cloned
const SERVER = fileURLToPath(new URL('../../', import.meta.url)); // the server folder
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');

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
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: /@p5\.test$/ }) });
await db.collection('users').deleteMany({ email: /@p5\.test$/ });

const T = (await call('POST', '/auth/login', { json: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).data?.token;
check('new admin (from .env) can log in', !!T);

// ---------- Fixtures ----------
const mkCat = async (f) => (await call('POST', '/admin/categories', { token: T, form: formOf(f) })).data.category;
const cat = await mkCat({ name: 'P5 Formals', isActive: true });
const sub = await mkCat({ name: 'P5 Sharara', parentCategory: cat._id, isActive: true });
const other = await mkCat({ name: 'P5 Casuals', isActive: true });
const hidden = await mkCat({ name: 'P5 Hidden', isActive: false });
const base = { description: 'Phase five test item with embroidery', productType: 'Clothing', sizes: ['S', 'M', 'L'], colors: ['Ivory', 'Rose'], fabric: 'Chiffon', isActive: true };
const mkProd = async (f) => (await call('POST', '/admin/products', { token: T, form: formOf({ ...base, ...f }) })).data.product;
const A = await mkProd({ name: 'P5 Alpha Formal', category: cat._id, price: 12000, stock: 5 });
const Bp = await mkProd({ name: 'P5 Beta Formal', category: cat._id, price: 8000, stock: 0 });
const C = await mkProd({ name: 'P5 Gamma Sharara', category: sub._id, price: 15000, stock: 9, fabric: 'Silk' });
const Dp = await mkProd({ name: 'P5 Delta Kurti', category: other._id, price: 3000, stock: 20, fabric: 'Lawn' });
const H = await mkProd({ name: 'P5 Hidden Cat Item', category: hidden._id, price: 5000, stock: 5 });
const I = await mkProd({ name: 'P5 Inactive Item', category: cat._id, price: 6000, stock: 5, isActive: false });
check('fixtures created', [cat, sub, other, hidden, A, Bp, C, Dp, H, I].every(Boolean));

// Customers
const reg = async (name, email) => (await call('POST', '/auth/register', { json: { name, email, password: 'Secret123' } })).data.token;
const C1 = await reg('Ayesha Malik', 'ayesha@p5.test');
const C2 = await reg('Bilal Ahmed', 'bilal@p5.test');
check('two customers registered', !!C1 && !!C2);

console.log('\n--- Product details & related');
const pd = await call('GET', `/store/products/${A._id}`);
check('valid product loads with rating fields', pd.status === 200 && pd.data.product.ratingAverage === 0 && pd.data.product.ratingCount === 0);
check('invalid product id -> 400', (await call('GET', '/store/products/not-an-id')).status === 400);
check('inactive product -> 404', (await call('GET', `/store/products/${I._id}`)).status === 404);
check('product in hidden category -> 404', (await call('GET', `/store/products/${H._id}`)).status === 404);
const rel = await call('GET', `/store/products/${A._id}/related?limit=8`);
const relNames = rel.data.products.map((p) => p.name);
check('related: excludes current product', !relNames.includes('P5 Alpha Formal'));
check('related: same category first (Beta), then subcategory (Gamma)', relNames[0] === 'P5 Beta Formal' || relNames.slice(0, 2).includes('P5 Beta Formal'), relNames.join(', '));
check('related: includes subcategory product', relNames.includes('P5 Gamma Sharara'));
check('related: no inactive / hidden-category products', !relNames.includes('P5 Inactive Item') && !relNames.includes('P5 Hidden Cat Item'));
check('related for hidden product -> 404', (await call('GET', `/store/products/${I._id}/related`)).status === 404);

console.log('\n--- Wishlist');
check('guest GET /wishlist -> 401', (await call('GET', '/wishlist')).status === 401);
check('guest POST /wishlist -> 401', (await call('POST', '/wishlist', { json: { productId: A._id } })).status === 401);
check('admin GET /wishlist -> 403', (await call('GET', '/wishlist', { token: T })).status === 403);
const add = await call('POST', '/wishlist', { token: C1, json: { productId: A._id } });
check('customer adds product -> 201', add.status === 201 && add.data.count === 1);
const dup = await call('POST', '/wishlist', { token: C1, json: { productId: A._id } });
check('duplicate add -> 409', dup.status === 409, dup.data.message);
check('still exactly one entry in MongoDB', (await db.collection('wishlistitems').countDocuments({ product: new mongoose.Types.ObjectId(A._id) })) === 1);
check('invalid product id -> 400', (await call('POST', '/wishlist', { token: C1, json: { productId: 'xyz' } })).status === 400);
check('missing product id -> 400', (await call('POST', '/wishlist', { token: C1, json: {} })).status === 400);
check('inactive product cannot be added -> 404', (await call('POST', '/wishlist', { token: C1, json: { productId: I._id } })).status === 404);
check('hidden-category product cannot be added -> 404', (await call('POST', '/wishlist', { token: C1, json: { productId: H._id } })).status === 404);
await call('POST', '/wishlist', { token: C1, json: { productId: C._id } });
const wl = await call('GET', '/wishlist', { token: C1 });
check('customer views wishlist (newest first)', wl.status === 200 && wl.data.count === 2 && wl.data.items[0].product.name === 'P5 Gamma Sharara');
check('wishlist items have public fields only', !('isActive' in wl.data.items[0].product));
const ids = await call('GET', '/wishlist/ids', { token: C1 });
check('wishlist ids endpoint', ids.data.productIds.length === 2);
check('check endpoint: in wishlist', (await call('GET', `/wishlist/check/${A._id}`, { token: C1 })).data.inWishlist === true);
check('check endpoint: not in wishlist', (await call('GET', `/wishlist/check/${Dp._id}`, { token: C1 })).data.inWishlist === false);
check('customer B sees an empty wishlist (not A\'s)', (await call('GET', '/wishlist', { token: C2 })).data.count === 0);
check('customer B cannot remove A\'s item -> 404', (await call('DELETE', `/wishlist/${A._id}`, { token: C2 })).status === 404);
check('A\'s item still there after B\'s attempt', (await call('GET', '/wishlist/ids', { token: C1 })).data.productIds.length === 2);
// product later deactivated → shown as unavailable
await call('PATCH', `/admin/products/${C._id}/status`, { token: T, json: { isActive: false } });
const wl2 = await call('GET', '/wishlist', { token: C1 });
const cItem = wl2.data.items.find((i) => i.product._id === C._id);
check('deactivated product shown as unavailable in wishlist', cItem && cItem.available === false && !('stock' in cItem.product));
await call('PATCH', `/admin/products/${C._id}/status`, { token: T, json: { isActive: true } });
const rm = await call('DELETE', `/wishlist/${A._id}`, { token: C1 });
check('customer removes product', rm.status === 200 && rm.data.count === 1);
check('removing again -> 404', (await call('DELETE', `/wishlist/${A._id}`, { token: C1 })).status === 404);
const clr = await call('DELETE', '/wishlist', { token: C1 });
check('clear wishlist', clr.status === 200 && (await call('GET', '/wishlist', { token: C1 })).data.count === 0);

console.log('\n--- Reviews');
const R = (id) => `/store/products/${id}/reviews`;
check('guest cannot post review -> 401', (await call('POST', R(A._id), { json: { rating: 5, comment: 'Lovely fabric and fit' } })).status === 401);
const adminRev = await call('POST', R(A._id), { token: T, json: { rating: 5, comment: 'Admin should not review' } });
check('admin cannot post review -> 403', adminRev.status === 403, adminRev.data.message);
const badRating = await call('POST', R(A._id), { token: C1, json: { rating: 6, comment: 'Lovely fabric and fit' } });
check('rating 6 -> 400', badRating.status === 400 && badRating.data.errors.rating);
check('rating 0 -> 400', (await call('POST', R(A._id), { token: C1, json: { rating: 0, comment: 'Lovely fabric and fit' } })).status === 400);
check('rating 3.5 -> 400', (await call('POST', R(A._id), { token: C1, json: { rating: 3.5, comment: 'Lovely fabric and fit' } })).status === 400);
const empty = await call('POST', R(A._id), { token: C1, json: { rating: 4, comment: '   ' } });
check('empty comment -> 400', empty.status === 400 && empty.data.errors.comment);
check('too-short comment -> 400', (await call('POST', R(A._id), { token: C1, json: { rating: 4, comment: 'ok' } })).status === 400);
check('too-long comment -> 400', (await call('POST', R(A._id), { token: C1, json: { rating: 4, comment: 'x'.repeat(1001) } })).status === 400);
check('review on inactive product -> 404', (await call('POST', R(I._id), { token: C1, json: { rating: 4, comment: 'Lovely fabric and fit' } })).status === 404);
check('review with invalid product id -> 400', (await call('POST', '/store/products/bad/reviews', { token: C1, json: { rating: 4, comment: 'Lovely fabric and fit' } })).status === 400);

const r1 = await call('POST', R(A._id), { token: C1, json: { rating: 5, comment: 'Beautiful embroidery, true to size.' } });
check('customer 1 submits valid review -> 201', r1.status === 201 && r1.data.review.isApproved === true);
const r2 = await call('POST', R(A._id), { token: C2, json: { rating: 2, comment: 'Colour was lighter than the photos.' } });
check('customer 2 submits valid review', r2.status === 201);
const dupRev = await call('POST', R(A._id), { token: C1, json: { rating: 4, comment: 'Trying to review twice here.' } });
check('duplicate review -> 409', dupRev.status === 409, dupRev.data.message);

let pub = await call('GET', R(A._id));
check('public reviews visible to guests', pub.status === 200 && pub.data.reviews.length === 2);
check('average calculated from MongoDB (5+2)/2 = 3.5', pub.data.summary.average === 3.5 && pub.data.summary.count === 2);
check('rating distribution', pub.data.summary.distribution['5'] === 1 && pub.data.summary.distribution['2'] === 1 && pub.data.summary.distribution['3'] === 0);
check('reviewer shown as "Ayesha M." (no email / user id)', pub.data.reviews.some((r) => r.reviewer === 'Ayesha M.') && !JSON.stringify(pub.data.reviews).includes('@'));
check('guest gets no myReview', pub.data.myReview === null);
const mine = await call('GET', R(A._id), { token: C1 });
check('customer sees their own review as myReview', mine.data.myReview?.rating === 5 && mine.data.myReview.isMine === true);
let prod = (await call('GET', `/store/products/${A._id}`)).data.product;
check('product ratingAverage/Count updated', prod.ratingAverage === 3.5 && prod.ratingCount === 2);

const r1id = r1.data.review._id;
const r2id = r2.data.review._id;
const upd = await call('PUT', `/reviews/${r1id}`, { token: C1, json: { rating: 4, comment: 'Updated: still lovely, slightly long.' } });
check('update own review', upd.status === 200 && upd.data.review.rating === 4);
check('average recalculated after update (4+2)/2 = 3', (await call('GET', R(A._id))).data.summary.average === 3);
check('cannot update another customer\'s review -> 403', (await call('PUT', `/reviews/${r2id}`, { token: C1, json: { rating: 5, comment: 'Hijacking this review now.' } })).status === 403);
check('cannot delete another customer\'s review -> 403', (await call('DELETE', `/reviews/${r2id}`, { token: C1 })).status === 403);
check('admin cannot use customer review edit -> 403', (await call('PUT', `/reviews/${r2id}`, { token: T, json: { rating: 5, comment: 'Admin editing review.' } })).status === 403);
check('invalid review id -> 400', (await call('PUT', '/reviews/abc', { token: C1, json: { rating: 5, comment: 'Valid comment here.' } })).status === 400);
check('unknown review id -> 404', (await call('DELETE', '/reviews/507f1f77bcf86cd799439011', { token: C1 })).status === 404);
check('invalid update data -> 400', (await call('PUT', `/reviews/${r1id}`, { token: C1, json: { rating: 9, comment: '' } })).status === 400);

console.log('\n--- Admin moderation');
check('customer -> admin reviews 403', (await call('GET', '/admin/reviews', { token: C1 })).status === 403);
check('guest -> admin reviews 401', (await call('GET', '/admin/reviews')).status === 401);
const list = await call('GET', '/admin/reviews', { token: T });
check('admin lists reviews (with customer email + product)', list.status === 200 && list.data.reviews.length >= 2 && list.data.reviews[0].customer.email && list.data.reviews[0].product.name);
check('admin search by customer name', (await call('GET', '/admin/reviews?search=bilal', { token: T })).data.reviews.every((r) => r.customer.name === 'Bilal Ahmed'));
check('admin search by product name', (await call('GET', '/admin/reviews?search=Alpha', { token: T })).data.pagination.total === 2);
check('admin search by comment text', (await call('GET', '/admin/reviews?search=lighter', { token: T })).data.pagination.total === 1);
check('filter by product', (await call('GET', `/admin/reviews?product=${A._id}`, { token: T })).data.pagination.total === 2);
check('filter by rating', (await call('GET', `/admin/reviews?product=${A._id}&rating=2`, { token: T })).data.pagination.total === 1);
check('invalid rating filter -> 400', (await call('GET', '/admin/reviews?rating=7', { token: T })).status === 400);
check('invalid product filter -> 400', (await call('GET', '/admin/reviews?product=zz', { token: T })).status === 400);
const reviewed = await call('GET', '/admin/reviews/products', { token: T });
check('reviewed-products list for filter', reviewed.data.products.some((p) => p.name === 'P5 Alpha Formal' && p.count === 2));

const hide = await call('PATCH', `/admin/reviews/${r2id}/status`, { token: T, json: { isApproved: false } });
check('admin hides review', hide.status === 200 && hide.data.review.isApproved === false);
pub = await call('GET', R(A._id));
check('hidden review not shown publicly', pub.data.reviews.length === 1 && pub.data.reviews[0].rating === 4);
check('average after hiding = 4 (only approved counted)', pub.data.summary.average === 4 && pub.data.summary.count === 1);
prod = (await call('GET', `/store/products/${A._id}`)).data.product;
check('product rating fields updated after hiding', prod.ratingAverage === 4 && prod.ratingCount === 1);
const own = await call('GET', R(A._id), { token: C2 });
check('author still sees own hidden review (isApproved=false)', own.data.myReview?.isApproved === false);
check('filter by status=hidden', (await call('GET', '/admin/reviews?status=hidden', { token: T })).data.reviews.every((r) => r.isApproved === false));
const approve = await call('PATCH', `/admin/reviews/${r2id}/status`, { token: T, json: { isApproved: true } });
check('admin re-approves review', approve.status === 200 && (await call('GET', R(A._id))).data.summary.count === 2);
check('status with non-boolean -> 400', (await call('PATCH', `/admin/reviews/${r2id}/status`, { token: T, json: { isApproved: 'yes' } })).status === 400);
check('status on malformed id -> 400', (await call('PATCH', '/admin/reviews/bad/status', { token: T, json: { isApproved: true } })).status === 400);
check('status on unknown id -> 404', (await call('PATCH', '/admin/reviews/507f1f77bcf86cd799439011/status', { token: T, json: { isApproved: true } })).status === 404);
check('customer cannot moderate -> 403', (await call('PATCH', `/admin/reviews/${r2id}/status`, { token: C1, json: { isApproved: false } })).status === 403);
const adel = await call('DELETE', `/admin/reviews/${r2id}`, { token: T });
check('admin deletes review', adel.status === 200 && (await call('GET', R(A._id))).data.summary.count === 1);
const cdel = await call('DELETE', `/reviews/${r1id}`, { token: C1 });
check('customer deletes own review', cdel.status === 200);
pub = await call('GET', R(A._id));
prod = (await call('GET', `/store/products/${A._id}`)).data.product;
check('no reviews -> average 0, count 0 (product too)', pub.data.summary.count === 0 && pub.data.summary.average === 0 && prod.ratingCount === 0 && prod.ratingAverage === 0);

console.log('\n--- Enhanced search & filters');
// give C a 5-star review so it ranks first by rating
await call('POST', R(C._id), { token: C1, json: { rating: 5, comment: 'Gorgeous silk sharara set.' } });
await call('POST', R(Dp._id), { token: C1, json: { rating: 3, comment: 'Comfortable everyday kurti.' } });
const q = (s) => call('GET', `/store/products?${s}`);
check('search by name', (await q('search=gamma')).data.products.map((p) => p.name).join() === 'P5 Gamma Sharara');
check('search by description', (await q('search=phase%20five')).data.pagination.total === 4);
check('search by fabric', (await q('search=silk')).data.products.some((p) => p.name === 'P5 Gamma Sharara'));
const byCatName = (await q('search=P5%20Formals')).data.products.map((p) => p.name);
check('search by category name finds products incl. subcategory', ['P5 Alpha Formal', 'P5 Beta Formal', 'P5 Gamma Sharara'].every((n) => byCatName.includes(n)), byCatName.join(', '));
check('search + category filter stays inside category', (await q(`search=P5&category=${other._id}`)).data.products.map((p) => p.name).join() === 'P5 Delta Kurti');
const price = (await q('search=P5&minPrice=5000&maxPrice=13000')).data.products.map((p) => p.price).sort((a, b) => a - b);
check('price range 5,000–13,000', price.join() === '8000,12000', price.join());
check('min price only', (await q('search=P5&minPrice=14000')).data.products.every((p) => p.price >= 14000));
check('max price only', (await q('search=P5&maxPrice=3000')).data.products.map((p) => p.name).join() === 'P5 Delta Kurti');
check('min > max -> 400', (await q('minPrice=10&maxPrice=5')).status === 400);
check('negative price -> 400', (await q('minPrice=-5')).status === 400);
const pr = (await q(`category=${cat._id}`)).data.priceRange;
check('priceRange for category (incl. subcategory)', pr.min === 8000 && pr.max === 15000, JSON.stringify(pr));
check('category + subcategory filter', (await q(`category=${cat._id}`)).data.pagination.total === 3);
check('subcategory filter', (await q(`category=${sub._id}`)).data.pagination.total === 1);
check('availability=out with price', (await q(`category=${cat._id}&availability=out&maxPrice=9000`)).data.products.map((p) => p.name).join() === 'P5 Beta Formal');
const rated = (await q('search=P5&sort=rating')).data.products.map((p) => p.name);
check('sort by highest rated', rated[0] === 'P5 Gamma Sharara' && rated[1] === 'P5 Delta Kurti', rated.join(', '));
check('sort price_desc still works', (await q('search=P5&sort=price_desc')).data.products[0].price === 15000);
const pg = await q('search=P5&limit=2&page=2&sort=price_asc');
check('pagination with filters', pg.data.pagination.total === 4 && pg.data.pagination.pages === 2 && pg.data.products[0].price === 12000);
check('public products expose ratingAverage/Count', (await q('search=gamma')).data.products[0].ratingAverage === 5);

console.log('\n--- Clean-up on product delete');
await call('POST', '/wishlist', { token: C2, json: { productId: Dp._id } });
await call('DELETE', `/admin/products/${Dp._id}`, { token: T });
check('deleting a product removes its reviews and wishlist entries',
  (await db.collection('reviews').countDocuments({ product: new mongoose.Types.ObjectId(Dp._id) })) === 0 &&
  (await db.collection('wishlistitems').countDocuments({ product: new mongoose.Types.ObjectId(Dp._id) })) === 0);

// ---------- Cleanup ----------
await removeTestEvents(db, { products: [A, Bp, C, Dp, H, I] });
for (const p of [A, Bp, C, H, I]) await call('DELETE', `/admin/products/${p._id}`, { token: T });
for (const c of [sub, cat, other, hidden]) await call('DELETE', `/admin/categories/${c._id}`, { token: T });
await removeTestAudits(db, [A, Bp, C, Dp, H, I, sub, cat, other, hidden, r2id]);
const testUsers = await db.collection('users').find({ email: /@p5\.test$/ }).project({ _id: 1 }).toArray();
await db.collection('wishlistitems').deleteMany({ customer: { $in: testUsers.map((u) => u._id) } });
await db.collection('reviews').deleteMany({ customer: { $in: testUsers.map((u) => u._id) } });
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: /@p5\.test$/ }) });
await db.collection('users').deleteMany({ email: /@p5\.test$/ });
check('cleanup complete',
  (await db.collection('products').countDocuments({ name: /^P5 / })) === 0 &&
  (await db.collection('categories').countDocuments({ name: /^P5 / })) === 0 &&
  (await db.collection('reviews').countDocuments({ customer: { $in: testUsers.map((u) => u._id) } })) === 0 &&
  (await db.collection('wishlistitems').countDocuments({ customer: { $in: testUsers.map((u) => u._id) } })) === 0 &&
  (await db.collection('users').countDocuments({ email: /@p5\.test$/ })) === 0);

await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
