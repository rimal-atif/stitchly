// Phase 4 API tests (run from the scratchpad; uses the server's node_modules)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { idsOf, removeTestAudits, removeTestEvents } from './lib/testEvents.mjs';
// Paths are relative to this file, so the tests work wherever the project is cloned
const SERVER = fileURLToPath(new URL('../../', import.meta.url)); // the server folder
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
// The admin account that currently exists in the database (may differ from ADMIN_* in .env)
const ADMIN = { email: process.env.TEST_ADMIN_EMAIL || process.env.ADMIN_EMAIL, password: process.env.TEST_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD };
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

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
const T = (await call('POST', '/auth/login', { json: ADMIN })).data.token;
check('admin login still works', !!T);

// ---------- Fixtures (created through the admin API) ----------
const mkCat = async (fields) => (await call('POST', '/admin/categories', { token: T, form: formOf(fields) })).data.category;
const parent = await mkCat({ name: 'P4 Parent', isActive: true });
const child = await mkCat({ name: 'P4 Child', parentCategory: parent._id, isActive: true });
const hiddenCat = await mkCat({ name: 'P4 Hidden', isActive: false });
const orphan = await mkCat({ name: 'P4 Under Hidden', parentCategory: hiddenCat._id, isActive: true });

const base = { description: 'P4 test item', productType: 'Clothing', sizes: ['S'], colors: ['Red'], fabric: 'Lawn', isActive: true };
const mkProd = async (fields) => (await call('POST', '/admin/products', { token: T, form: formOf({ ...base, ...fields }) })).data.product;
const pFeatured = await mkProd({ name: 'P4 Featured Kurta', category: parent._id, price: 5000, stock: 10, isFeatured: true });
const pNew = await mkProd({ name: 'P4 New Dupatta', category: child._id, price: 2000, stock: 3, isNewArrival: true });
const pOut = await mkProd({ name: 'P4 Sold Out Shawl', category: parent._id, price: 9000, stock: 0 });
const pInactive = await mkProd({ name: 'P4 Inactive Item', category: parent._id, price: 1000, stock: 5, isActive: false });
const pHiddenCat = await mkProd({ name: 'P4 In Hidden Category', category: hiddenCat._id, price: 1500, stock: 5 });
const pOrphan = await mkProd({ name: 'P4 Under Hidden Parent', category: orphan._id, price: 1600, stock: 5 });
check('fixtures created', [pFeatured, pNew, pOut, pInactive, pHiddenCat, pOrphan].every(Boolean));

console.log('\n--- Public categories');
const cats = await call('GET', '/store/categories');
const flat = []; const walk = (list) => list.forEach((c) => { flat.push(c); walk(c.subcategories); }); walk(cats.data.categories);
const names = flat.map((c) => c.name);
check('GET /store/categories works without login', cats.status === 200);
check('active categories returned', names.includes('P4 Parent') && names.includes('P4 Child'));
check('inactive category NOT returned', !names.includes('P4 Hidden'));
check('active child of inactive parent NOT returned', !names.includes('P4 Under Hidden'));
const parentNode = cats.data.categories.find((c) => c.name === 'P4 Parent');
check('subcategory nested under parent', parentNode?.subcategories.some((c) => c.name === 'P4 Child'));
check('productCount counts active products incl. subcategories', parentNode?.productCount === 3, `count=${parentNode?.productCount}`);
check('no isActive field exposed on categories', !('isActive' in parentNode));

console.log('\n--- Public products');
const all = await call('GET', '/store/products?search=P4&limit=48');
const pNames = all.data.products.map((p) => p.name);
check('GET /store/products works without login', all.status === 200);
check('active products returned (incl. out of stock)', ['P4 Featured Kurta', 'P4 New Dupatta', 'P4 Sold Out Shawl'].every((n) => pNames.includes(n)));
check('inactive product NOT returned', !pNames.includes('P4 Inactive Item'));
check('product in inactive category NOT returned', !pNames.includes('P4 In Hidden Category'));
check('product under inactive parent category NOT returned', !pNames.includes('P4 Under Hidden Parent'));
const sample = all.data.products[0];
check('admin-only fields not exposed (isActive, updatedAt, __v)', !('isActive' in sample) && !('updatedAt' in sample) && !('__v' in sample));
check('stockStatus provided', all.data.products.find((p) => p.name === 'P4 Sold Out Shawl').stockStatus === 'out_of_stock' && all.data.products.find((p) => p.name === 'P4 New Dupatta').stockStatus === 'low_stock');

const s = await call('GET', '/store/products?search=dupatta&limit=48');
check('search by name', s.data.products.some((p) => p.name === 'P4 New Dupatta'));
// Since Phase 5, search also matches descriptions and category names — check every hit really matches one of them
const sDetails = await Promise.all(s.data.products.map(async (p) => (await call('GET', `/store/products/${p._id}`)).data.product));
check('every search result matches name, description, fabric or category', sDetails.every((p) => /dupatta/i.test(`${p.name} ${p.description} ${p.fabric} ${p.category?.name}`)));
const byParent = await call('GET', `/store/products?category=${parent._id}`);
check('category filter includes subcategory products', byParent.data.pagination.total === 3, `total=${byParent.data.pagination.total}`);
const byChild = await call('GET', `/store/products?category=${child._id}`);
check('subcategory filter', byChild.data.pagination.total === 1 && byChild.data.products[0].name === 'P4 New Dupatta');
check('hidden category filter -> 404', (await call('GET', `/store/products?category=${hiddenCat._id}`)).status === 404);
check('malformed category filter -> 404', (await call('GET', '/store/products?category=abc')).status === 404);

const asc = (await call('GET', '/store/products?search=P4&sort=price_asc')).data.products.map((p) => p.price);
check('sort price low-high', asc.join() === '2000,5000,9000', asc.join());
const desc = (await call('GET', '/store/products?search=P4&sort=price_desc')).data.products.map((p) => p.price);
check('sort price high-low', desc.join() === '9000,5000,2000', desc.join());
const nameSort = (await call('GET', '/store/products?search=P4&sort=name_asc')).data.products.map((p) => p.name);
check('sort name A-Z', nameSort.join() === [...nameSort].sort().join());
const newest = (await call('GET', '/store/products?search=P4&sort=newest')).data.products[0].name;
check('sort newest', newest === 'P4 Sold Out Shawl', newest);
const pg = await call('GET', '/store/products?search=P4&limit=2&page=2');
check('pagination', pg.data.pagination.pages === 2 && pg.data.products.length === 1 && pg.data.pagination.total === 3);
check('limit capped at 48', (await call('GET', '/store/products?limit=1000')).data.pagination.limit === 48);
const feat = await call('GET', '/store/products?featured=true&search=P4');
check('featured products', feat.data.products.length === 1 && feat.data.products[0].name === 'P4 Featured Kurta');
const na = await call('GET', '/store/products?newArrival=true&search=P4');
check('new arrivals', na.data.products.length === 1 && na.data.products[0].name === 'P4 New Dupatta');
check('availability=in', (await call('GET', '/store/products?availability=in&search=P4')).data.products.every((p) => p.stock > 0));
check('availability=out', (await call('GET', '/store/products?availability=out&search=P4')).data.products.map((p) => p.name).join() === 'P4 Sold Out Shawl');

const one = await call('GET', `/store/products/${pFeatured._id}`);
check('single active product (with description)', one.status === 200 && one.data.product.description === 'P4 test item' && !('isActive' in one.data.product));
check('single inactive product -> 404', (await call('GET', `/store/products/${pInactive._id}`)).status === 404);
check('single product in hidden category -> 404', (await call('GET', `/store/products/${pHiddenCat._id}`)).status === 404);
check('malformed product id -> 400', (await call('GET', '/store/products/xyz')).status === 400);
check('store has no write endpoints (POST -> 404)', (await call('POST', '/store/products', { json: {} })).status === 404);

console.log('\n--- Registration');
const email = 'p4.customer@test.local';
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: { $regex: /@test\.local$/ } }) });
await db.collection('users').deleteMany({ email: { $regex: /@test\.local$/ } });
const reg = await call('POST', '/auth/register', { json: { name: 'Ayesha Test', email: 'P4.Customer@Test.local', password: 'Secret123', phone: '+92 300 1234567', role: 'admin' } });
check('register customer -> 201 with token', reg.status === 201 && !!reg.data.token, reg.data.message);
check('role forced to customer even when "admin" sent', reg.data.user?.role === 'customer');
check('email normalised to lowercase', reg.data.user?.email === email);
check('no password in response', reg.data.user && !('password' in reg.data.user));
const stored = await db.collection('users').findOne({ email });
check('password stored as bcrypt hash', /^\$2[aby]\$12\$/.test(stored.password) && stored.password !== 'Secret123');
check('stored role is customer', stored.role === 'customer');
const dup = await call('POST', '/auth/register', { json: { name: 'Dup', email: 'p4.customer@test.local', password: 'Secret123' } });
check('duplicate email -> 409', dup.status === 409 && dup.data.errors?.email, dup.data.message);
const inv = await call('POST', '/auth/register', { json: { name: 'A', email: 'bad', password: 'short', phone: 'abc' } });
check('invalid registration -> 400 with field errors', inv.status === 400 && ['name', 'email', 'password', 'phone'].every((k) => inv.data.errors?.[k]), JSON.stringify(inv.data.errors));
const weak = await call('POST', '/auth/register', { json: { name: 'Weak', email: 'weak@test.local', password: 'onlyletters' } });
check('password without a number -> 400', weak.status === 400 && weak.data.errors?.password);
const sneaky = await call('POST', '/auth/register', { json: { name: 'Sneaky', email: 'sneaky@test.local', password: 'Secret123', role: 'admin', isAdmin: true } });
check('second admin attempt also becomes customer', sneaky.status === 201 && (await db.collection('users').findOne({ email: 'sneaky@test.local' })).role === 'customer');

console.log('\n--- Login & tokens');
const cl = await call('POST', '/auth/login', { json: { email, password: 'Secret123' } });
check('customer login', cl.status === 200 && cl.data.user.role === 'customer');
const CT = cl.data.token;
const wrongPw = await call('POST', '/auth/login', { json: { email, password: 'Wrong999' } });
const noUser = await call('POST', '/auth/login', { json: { email: 'nobody@test.local', password: 'Wrong999' } });
check('invalid login -> 401, same message for unknown email', wrongPw.status === 401 && noUser.status === 401 && wrongPw.data.message === noUser.data.message);
const meC = await call('GET', '/auth/me', { token: CT });
check('/auth/me with customer token', meC.status === 200 && meC.data.user.role === 'customer' && meC.data.user.email === email);
const meA = await call('GET', '/auth/me', { token: T });
check('/auth/me with admin token', meA.status === 200 && meA.data.user.role === 'admin');
check('customer token -> admin stats 403', (await call('GET', '/admin/dashboard/stats', { token: CT })).status === 403);
check('customer token -> admin products 403', (await call('GET', '/admin/products', { token: CT })).status === 403);
check('admin token -> admin stats 200', (await call('GET', '/admin/dashboard/stats', { token: T })).status === 200);
const forged = jwt.sign({ id: stored._id.toString(), role: 'admin' }, process.env.JWT_SECRET);
check('customer token claiming admin role -> still 403', (await call('GET', '/admin/dashboard/stats', { token: forged })).status === 403);
const expired = jwt.sign({ id: stored._id.toString(), role: 'customer' }, process.env.JWT_SECRET, { expiresIn: -5 });
const exp = await call('GET', '/auth/me', { token: expired });
check('expired token -> 401', exp.status === 401, exp.data.message);

console.log('\n--- Profile update');
const up = await call('PUT', '/auth/me', { token: CT, json: { name: 'Ayesha Khan', phone: '0300-7654321', address: { street: '12 Test Street', city: 'Lahore', province: 'Punjab', postalCode: '54000' }, role: 'admin', email: 'hacker@test.local', password: 'x' } });
check('update own profile', up.status === 200 && up.data.user.name === 'Ayesha Khan' && up.data.user.address.city === 'Lahore');
const after = await db.collection('users').findOne({ _id: stored._id });
check('role/email/password NOT changed by profile update', after.role === 'customer' && after.email === email && after.password === stored.password);
check('invalid profile -> 400', (await call('PUT', '/auth/me', { token: CT, json: { name: '', phone: 'xx' } })).status === 400);
check('profile update without token -> 401', (await call('PUT', '/auth/me', { json: { name: 'X Y' } })).status === 401);

// ---------- Cleanup ----------
await removeTestEvents(db, { products: [pFeatured, pNew, pOut, pInactive, pHiddenCat, pOrphan] });
for (const p of [pFeatured, pNew, pOut, pInactive, pHiddenCat, pOrphan]) await call('DELETE', `/admin/products/${p._id}`, { token: T });
for (const c of [child, orphan, parent, hiddenCat]) await call('DELETE', `/admin/categories/${c._id}`, { token: T });
await removeTestAudits(db, [pFeatured, pNew, pOut, pInactive, pHiddenCat, pOrphan, child, orphan, parent, hiddenCat]);
await removeTestEvents(db, { users: await idsOf(db, 'users', { email: { $regex: /@test\.local$/ } }) });
await db.collection('users').deleteMany({ email: { $regex: /@test\.local$/ } });
check('cleanup complete', (await db.collection('products').countDocuments({ name: /^P4 / })) === 0 && (await db.collection('categories').countDocuments({ name: /^P4 / })) === 0);

await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
