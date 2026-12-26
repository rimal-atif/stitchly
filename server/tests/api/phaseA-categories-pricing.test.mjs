// Phase A API tests — final category hierarchy, sale price (one selling price everywhere),
// occasion/season/style tags, and the AI Stylist product context.
// Real data is only READ here. Test records use the "PA " name prefix / @pa.test emails and are removed at the end.
// No real AI call is made: the Stylist checks use the service functions directly.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { idsOf, removeTestAudits, removeTestEvents } from './lib/testEvents.mjs';
const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const { default: User } = await import(new URL('../../models/User.js', import.meta.url));
const stylist = await import(new URL('../../services/stylistService.js', import.meta.url));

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

// Leftovers from an interrupted earlier run
const oldUsers = (await db.collection('users').find({ email: /@pa\.test$/ }).project({ _id: 1 }).toArray()).map((u) => u._id);
await db.collection('orders').deleteMany({ customer: { $in: oldUsers } });
await db.collection('carts').deleteMany({ customer: { $in: oldUsers } });
await db.collection('wishlistitems').deleteMany({ customer: { $in: oldUsers } });
await removeTestEvents(db, { users: oldUsers, products: await idsOf(db, 'products', { name: /^PA / }) });
await db.collection('products').deleteMany({ name: /^PA / });
await db.collection('categories').deleteMany({ name: /^PA / });
await db.collection('users').deleteMany({ email: /@pa\.test$/ });

const adminPw = 'Tst-' + crypto.randomBytes(6).toString('hex');
await User.create({ name: 'PA Admin', email: 'admin@pa.test', password: adminPw, role: 'admin' });
const T = (await call('POST', '/auth/login', { json: { email: 'admin@pa.test', password: adminPw } })).data.token;
const C1 = (await call('POST', '/auth/register', { json: { name: 'Hina Test', email: 'hina@pa.test', password: 'Secret123', phone: '0300 1234567' } })).data.token;
check('temporary admin and customer ready', Boolean(T && C1));

// ---------------------------------------------------------------- 1. Hierarchy (real data, read-only)
console.log('\n--- Category hierarchy');
const EXPECTED = {
  // Sapphire catalogue phase: Trousers & Shalwars and Abayas & Modest Wear added; Bridal Wear and Jewellery
  // retired (their only products were placeholder-only demos)
  'Eastern Wear': ['Abayas & Modest Wear', 'Casual Wear', 'Co-ord Sets', 'Formal & Festive Wear', 'Kurtas & Shirts', 'Ready to Wear', 'Trousers & Shalwars', 'Unstitched Suits'],
  'Western Wear': ['Dresses & Maxis', 'Jackets & Outerwear', 'Skirts', 'Tops & Shirts', 'Trousers & Pants', 'Western Co-ord Sets'],
  Accessories: ['Dupattas & Shawls', 'Footwear & Khussa', 'Handbags & Clutches', 'Scarves'],
};
const tree = (await call('GET', '/store/categories')).data.categories;
const realRoots = tree.filter((c) => !c.name.startsWith('PA '));
check('store shows exactly three main categories', JSON.stringify(realRoots.map((c) => c.name).sort()) === JSON.stringify(Object.keys(EXPECTED).sort()), realRoots.map((c) => c.name).join(', '));
for (const [root, subs] of Object.entries(EXPECTED)) {
  const node = tree.find((c) => c.name === root);
  const names = (node?.subcategories || []).map((s) => s.name).filter((n) => !n.startsWith('PA ')).sort();
  check(`${root} has the agreed subcategories`, JSON.stringify(names) === JSON.stringify(subs), names.join(', '));
}
const flat = tree.flatMap((c) => [c, ...c.subcategories]);
check('retired categories are hidden from the store', !flat.some((c) => ['New Arrivals', 'Sale', 'skirts', 'skirts (retired)', 'Bridal Wear', 'Jewellery'].includes(c.name)));

// Ids from before Phase A must still exist, now with their new names
const PRESERVED = {
  '6b0aa5a7297568b444cd0ec8': 'Eastern Wear', '6b0aa5a7297568b444cd0ec9': 'Western Wear', '6b0aa5a7297568b444cd0ece': 'Accessories',
  '6b0aa5a7297568b444cd0eca': 'Unstitched Suits', '6b0aa5a7297568b444cd0ecb': 'Formal & Festive Wear', '6b0aa5a7297568b444cd0ecd': 'Casual Wear',
  '6b0aa5a7297568b444cd0ecf': 'Handbags & Clutches', '6b0aa5a7297568b444cd0ed0': 'Footwear & Khussa',
};
// Retired categories, deleted in production (2026-12-15). An older database may still have the records, but only
// inactive and without active products. (New Arrivals is a product flag and Sale a sale price, not categories;
// "skirts (retired)" was replaced by Skirts under Western Wear.)
const RETIRED = {
  '6b0aa5a7297568b444cd0ecc': 'Bridal Wear', '6b0aa5a7297568b444cd0ed1': 'Jewellery', '6b0aa5a7297568b444cd0ed2': 'New Arrivals',
  '6b0aa5a7297568b444cd0ed3': 'Sale', '6b11d1b7d25c53f60dd4351c': 'skirts (retired)',
};
const retiredIds = Object.keys(RETIRED).map(oid);
const presentIds = await db.collection('categories').find({ _id: { $in: Object.keys(PRESERVED).map(oid) } }).toArray();
// (A new installation, filled by seed:categories, has its own ids: then there is nothing to preserve.)
check('all 8 original category ids still in use preserved with their new names', [0, 8].includes(presentIds.length) && presentIds.every((c) => PRESERVED[String(c._id)] === c.name), presentIds.length ? '' : 'new installation');
check('no retired category is active, and no active product or subcategory uses one',
  (await db.collection('categories').countDocuments({ $or: [{ _id: { $in: retiredIds } }, { name: { $in: Object.values(RETIRED) } }], isActive: true })) === 0
  && (await db.collection('products').countDocuments({ category: { $in: retiredIds }, isActive: true })) === 0
  && (await db.collection('categories').countDocuments({ parentCategory: { $in: retiredIds } })) === 0);
check('category names stay unique ignoring case ("Skirts" has no clash)', (await db.collection('categories').countDocuments({ name: /^skirts$/i })) === 1);

// Every active real product is in a visible category; carts / orders / wishlists still point at real products
const realProducts = await db.collection('products').find({ name: { $not: /^PA / } }).toArray();
const activeProducts = realProducts.filter((p) => p.isActive);
const visibleIds = new Set(flat.map((c) => String(c._id)));
// (dynamic: the catalogue grows; the rule is that EVERY product, however many, is visible and priced correctly)
const notVisible = activeProducts.filter((p) => !visibleIds.has(String(p.category)));
check(`all ${activeProducts.length} active products sit in a visible category`, activeProducts.length > 0 && notVisible.length === 0, notVisible.map((p) => p.name).join(', '));
// The one price rule: selling price = sale price when on sale (a whole number below the price), otherwise the price
const wrongPrice = realProducts.filter((p) => (p.salePrice == null
  ? p.sellingPrice !== p.price
  : !(Number.isInteger(p.salePrice) && p.salePrice > 0 && p.salePrice < p.price && p.sellingPrice === p.salePrice)));
check('every existing product has its selling price stored (sale price when on sale, otherwise the price)', wrongPrice.length === 0, wrongPrice.map((p) => p.name).join(', '));
const productIds = new Set(realProducts.map((p) => String(p._id)));
const refsOk = async (col, pick) => (await db.collection(col).find({ customer: { $nin: [] } }).toArray()).every((d) => pick(d).every((id) => productIds.has(String(id))));
check('existing carts still point at existing products', await refsOk('carts', (c) => c.items.map((i) => i.product)));
check('existing orders still point at existing products', await refsOk('orders', (o) => o.items.map((i) => i.product)));
check('existing wishlists still point at existing products', await refsOk('wishlistitems', (w) => [w.product]));

const eastern = tree.find((c) => c.name === 'Eastern Wear');
const easternList = (await call('GET', `/store/products?category=${eastern._id}&limit=48`)).data;
check('parent category filter includes its subcategories', easternList.pagination.total === eastern.productCount && eastern.productCount >= 19, `${easternList.pagination.total} / ${eastern.productCount}`);
const rtw = eastern.subcategories.find((s) => s.name === 'Ready to Wear');
// The store list must be exactly the active products filed under Ready to Wear in MongoDB (however many),
// and the three stitched lawn suits moved there by the Phase A migration must still be among them.
const rtwList = (await call('GET', `/store/products?category=${rtw._id}&limit=48`)).data.products.map((p) => p.name).sort();
const rtwInDb = (await db.collection('products').find({ category: oid(rtw._id), isActive: true, name: { $not: /^PA / } }).project({ name: 1 }).toArray()).map((p) => p.name).sort();
const MIGRATED_LAWN_SUITS = ['Gulzar Printed Lawn 2-Piece', 'Noor-e-Bahar Embroidered Lawn 3-Piece', 'Rang-e-Chaman Digital Print 3-Piece'];
check('Ready to Wear lists exactly its active products from MongoDB', rtwList.length > 0 && JSON.stringify(rtwList) === JSON.stringify(rtwInDb), `${rtwList.length} listed / ${rtwInDb.length} in MongoDB`);
// (placeholder-only demo products, hidden in the Sapphire phase: still filed under Ready to Wear, not deleted)
const lawnInDb = await db.collection('products').find({ name: { $in: MIGRATED_LAWN_SUITS }, category: oid(rtw._id) }).project({ name: 1 }).toArray();
check('the stitched lawn suits are still filed under Ready to Wear', lawnInDb.length === MIGRATED_LAWN_SUITS.length, MIGRATED_LAWN_SUITS.filter((n) => !lawnInDb.some((p) => p.name === n)).join(', '));
for (const [id, name] of Object.entries(RETIRED)) {
  check(`the retired category "${name}" cannot be browsed (404)`, (await call('GET', `/store/products?category=${id}`)).status === 404);
}
const kurtas = eastern.subcategories.find((s) => s.name === 'Kurtas & Shirts');
const detail = (await call('GET', `/store/products/${activeProducts.find((p) => String(p.category) === String(kurtas._id))._id}`)).data.product;
check('product details include subcategory and parent', detail.category.name === 'Kurtas & Shirts' && detail.category.parent?.name === 'Eastern Wear');

// ---------------------------------------------------------------- 2. Admin category management
console.log('\n--- Admin category management');
const parentRes = await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'PA Parent', isActive: true }) });
const PARENT = parentRes.data.category;
const SUB = (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'PA Sub', parentCategory: PARENT._id, isActive: true }) })).data.category;
check('admin can create a parent and a subcategory', parentRes.status === 201 && String(SUB?.parentCategory?._id || SUB?.parentCategory) === String(PARENT._id));
check('a second "skirts" (any case) is refused', (await call('POST', '/admin/categories', { token: T, form: formOf({ name: 'SKIRTS' }) })).status === 409);
check('a parent with subcategories cannot be deleted', (await call('DELETE', `/admin/categories/${PARENT._id}`, { token: T })).status === 409);
const renamed = await call('PUT', `/admin/categories/${SUB._id}`, { token: T, form: formOf({ name: 'PA Sub Renamed', parentCategory: PARENT._id, isActive: true }) });
check('admin can rename a subcategory (id kept)', renamed.status === 200 && renamed.data.category.name === 'PA Sub Renamed' && String(renamed.data.category._id) === String(SUB._id));
const adminList = (await call('GET', '/admin/categories', { token: T })).data;
const adminNames = (adminList.categories || []).map((c) => c.name);
check('admin list shows the new subcategories', ['Ready to Wear', 'Skirts', 'Scarves'].every((n) => adminNames.includes(n)));

// ---------------------------------------------------------------- 3. Sale price + tags (validation)
console.log('\n--- Product sale price and tags');
const base = { description: 'PA party suit in ivory organza', productType: 'Clothing', category: SUB._id, isActive: true, sizes: ['S', 'M'], colors: ['Ivory'], fabric: 'Organza', stock: 6 };
const bad = async (extra) => (await call('POST', '/admin/products', { token: T, form: formOf({ ...base, name: 'PA Bad', price: 5000, ...extra }) }));
let r = await bad({ salePrice: 5000 });
check('sale price equal to the price -> 400', r.status === 400 && Boolean(r.data.errors?.salePrice));
check('sale price above the price -> 400', (await bad({ salePrice: 6000 })).status === 400);
check('sale price 0 -> 400', (await bad({ salePrice: 0 })).status === 400);
check('sale price not a number -> 400', (await bad({ salePrice: 'cheap' })).status === 400);
r = await bad({ occasions: ['Party', 'Disco'] });
check('unknown occasion -> 400', r.status === 400 && /Disco/.test(r.data.errors?.occasions || ''));
check('unknown season -> 400', (await bad({ seasons: ['Autumn only'] })).status === 400);
check('unknown style -> 400', (await bad({ styles: ['Gothic'] })).status === 400);
check('no invalid product was saved', (await db.collection('products').countDocuments({ name: 'PA Bad' })) === 0);

r = await call('POST', '/admin/products', { token: T, form: formOf({ ...base, name: 'PA Sale Suit', price: 5000, salePrice: 3500, occasions: ['party', 'Wedding', 'Party'], seasons: ['Summer'], styles: ['eastern'] }) });
const SALE = r.data.product;
check('product with sale price and tags -> 201', r.status === 201, r.data.message);
check('tags are normalised and de-duplicated', JSON.stringify(SALE.occasions) === '["Party","Wedding"]' && JSON.stringify(SALE.styles) === '["Eastern"]' && JSON.stringify(SALE.seasons) === '["Summer"]');
let doc = await db.collection('products').findOne({ _id: oid(SALE._id) });
check('regular price kept, selling price stored as the sale price', doc.price === 5000 && doc.salePrice === 3500 && doc.sellingPrice === 3500);
const PLAIN = (await call('POST', '/admin/products', { token: T, form: formOf({ ...base, name: 'PA Plain Suit', price: 4000 }) })).data.product;
doc = await db.collection('products').findOne({ _id: oid(PLAIN._id) });
check('product without sale/tags still works (backward compatible)', doc.salePrice === null && doc.sellingPrice === 4000 && doc.occasions.length === 0);
const meta = (await call('GET', '/admin/products/meta', { token: T })).data;
check('product form options include occasions, seasons and styles', meta.occasions?.includes('Party') && meta.seasons?.includes('Winter') && meta.styles?.includes('Western') && !meta.occasions.includes('Other'));

// ---------------------------------------------------------------- 4. Store uses the selling price
console.log('\n--- Store');
const sd = (await call('GET', `/store/products/${SALE._id}`)).data.product;
check('store detail: price = sale price, regular price shown as originalPrice', sd.price === 3500 && sd.originalPrice === 5000 && sd.onSale === true);
check('store detail: subcategory + parent + tags', sd.category.name === 'PA Sub Renamed' && sd.category.parent?.name === 'PA Parent' && sd.occasions.includes('Party'));
const pd = (await call('GET', `/store/products/${PLAIN._id}`)).data.product;
check('store detail without sale: originalPrice null, onSale false', pd.price === 4000 && pd.originalPrice === null && pd.onSale === false);
const names = async (q) => (await call('GET', `/store/products?category=${PARENT._id}&${q}`)).data.products.map((p) => p.name);
check('price filter uses the selling price (3000–3600 finds the sale item)', JSON.stringify(await names('minPrice=3000&maxPrice=3600')) === '["PA Sale Suit"]');
check('price filter: regular price no longer matches while on sale', !(await names('minPrice=4500&maxPrice=5500')).includes('PA Sale Suit'));
check('sort by price uses the selling price', JSON.stringify(await names('sort=price_asc')) === '["PA Sale Suit","PA Plain Suit"]');
check('onSale=true collection', JSON.stringify(await names('onSale=true')) === '["PA Sale Suit"]');
check('occasion filter (Wedding)', JSON.stringify(await names('occasion=wedding')) === '["PA Sale Suit"]');
check('season filter (Winter -> nothing)', (await names('season=Winter')).length === 0);
check('style filter (Eastern)', JSON.stringify(await names('style=Eastern')) === '["PA Sale Suit"]');
check('unknown filter value -> 400', (await call('GET', '/store/products?occasion=Disco')).status === 400);
const range = (await call('GET', `/store/products?category=${PARENT._id}`)).data.priceRange;
check('price range uses selling prices', range.min === 3500 && range.max === 4000, JSON.stringify(range));

// ---------------------------------------------------------------- 5. Wishlist, cart, checkout, order
console.log('\n--- Wishlist, cart, checkout');
await call('POST', '/wishlist', { token: C1, json: { productId: SALE._id } });
const wl = (await call('GET', '/wishlist', { token: C1 })).data.items.find((i) => String(i.product._id) === String(SALE._id));
check('wishlist shows the sale price', wl?.product.price === 3500 && wl.product.originalPrice === 5000);
let cart = (await call('POST', '/cart', { token: C1, json: { productId: SALE._id, size: 'M', color: 'Ivory', quantity: 2 } })).data;
let line = cart.items[0];
check('cart line: unit price = sale price, price when added = sale price', line.unitPrice === 3500 && line.priceWhenAdded === 3500 && line.lineTotal === 7000 && line.product.onSale === true && line.product.originalPrice === 5000);
check('cart subtotal uses the sale price', cart.summary.subtotal === 7000);

// The admin changes the sale: the cart shows the new price and flags the change
const edit = await call('PUT', `/admin/products/${SALE._id}`, { token: T, form: formOf({ ...base, name: 'PA Sale Suit', price: 5000, salePrice: 3000, expectedPrice: 5000, expectedSalePrice: 3500, occasions: SALE.occasions, seasons: SALE.seasons, styles: SALE.styles, existingImages: [] }) });
check('admin edits the sale price -> 200', edit.status === 200 && (await db.collection('products').findOne({ _id: oid(SALE._id) })).sellingPrice === 3000);
cart = (await call('GET', '/cart', { token: C1 })).data;
line = cart.items[0];
check('cart picks up the new sale price and flags the change', line.unitPrice === 3000 && line.priceChanged === true && cart.summary.subtotal === 6000);

const address = { fullName: 'Hina Test', phone: '0300-1234567', email: 'hina@pa.test', street: 'House 1, Street 2, DHA Phase 5', city: 'Lahore', province: 'Punjab', postalCode: '54000' };
const placed = await call('POST', '/orders', { token: C1, json: { deliveryAddress: address, expectedTotal: cart.summary.total } });
const order = placed.data.order;
check('checkout -> order placed', placed.status === 201, placed.data.message);
const orderLine = order?.items?.[0];
check('order line price = selling price, totals add up', orderLine?.price === 3000 && orderLine.lineTotal === 6000 && order.subtotal === 6000 && order.totalAmount === order.subtotal + order.deliveryCharges, JSON.stringify({ subtotal: order?.subtotal, fee: order?.deliveryCharges, total: order?.totalAmount }));
check('stock reduced by the ordered quantity', (await db.collection('products').findOne({ _id: oid(SALE._id) })).stock === 4);

// Ending the sale: the selling price goes back to the regular price
await call('PUT', `/admin/products/${SALE._id}`, { token: T, form: formOf({ ...base, name: 'PA Sale Suit', price: 5000, salePrice: '', expectedPrice: 5000, expectedSalePrice: 3000, stock: 4, occasions: SALE.occasions, seasons: SALE.seasons, styles: SALE.styles, existingImages: [] }) });
const ended = (await call('GET', `/store/products/${SALE._id}`)).data.product;
check('removing the sale price ends the sale everywhere', ended.price === 5000 && ended.onSale === false && (await db.collection('products').findOne({ _id: oid(SALE._id) })).sellingPrice === 5000);
const orderAfter = await db.collection('orders').findOne({ _id: oid(order._id) });
check('past order keeps the price it was placed at', orderAfter.items[0].price === 3000 && orderAfter.totalAmount === order.totalAmount);
// back on sale for the Stylist checks
await call('PUT', `/admin/products/${SALE._id}`, { token: T, form: formOf({ ...base, name: 'PA Sale Suit', price: 5000, salePrice: 3000, expectedPrice: 5000, expectedSalePrice: '', stock: 4, occasions: SALE.occasions, seasons: SALE.seasons, styles: SALE.styles, existingImages: [] }) });

// ---------------------------------------------------------------- 6. AI Stylist context (no AI call)
console.log('\n--- AI Stylist product context (service only, no AI call)');
// Controlled comparison pieces, identical to the sale suit except for their tags, within the same budget.
// They get MORE stock than the sale suit (4), so they would win any tie: only a higher score ranks the sale suit above them.
const control = async (name, tags) => (await call('POST', '/admin/products', { token: T, form: formOf({ ...base, name, price: 3100, stock: 6, ...tags }) })).data.product;
const UNTAGGED = await control('PA Untagged Suit', {});
const MISMATCHED = await control('PA Mismatched Suit', { occasions: ['Wedding'], seasons: ['Winter'], styles: ['Western'] });
check('controlled comparison products created', Boolean(UNTAGGED?._id && MISMATCHED?._id));
const input = stylist.validateStylistInput({ occasion: 'Party', weather: 'Hot', style: 'Eastern', budgetMax: 3200 });
const shortlist = await stylist.buildShortlist(input);
const inList = shortlist.find((p) => String(p._id) === String(SALE._id));
check('budget check uses the selling price (Rs 3,000 fits Rs 3,200; regular Rs 5,000 would not)', Boolean(inList));
check('Rs 4,000 product above the budget is left out', !shortlist.some((p) => String(p._id) === String(PLAIN._id)));
const rank = (p) => { const i = shortlist.findIndex((s) => String(s._id) === String(p._id)); return i === -1 ? Infinity : i; };
check('tagged Party/Eastern/Summer piece ranks above the same piece untagged and with mismatched tags',
  rank(SALE) < rank(UNTAGGED) && rank(SALE) < rank(MISMATCHED), `ranks ${rank(SALE)} / ${rank(UNTAGGED)} / ${rank(MISMATCHED)}`);
// Only pieces that match on all three trusted tags can score as high, so only they may be ranked ahead of it
const suitsHot = ['Summer', 'All Season'];
const ahead = shortlist.slice(0, rank(SALE));
const wronglyAhead = ahead.filter((p) => !(p.occasions?.includes('Party') && p.styles?.includes('Eastern') && p.seasons?.some((s) => suitsHot.includes(s))));
check('only products tagged Party + Eastern + a hot-weather season rank ahead of it', rank(SALE) !== Infinity && wronglyAhead.length === 0, wronglyAhead.map((p) => p.name).join(' | ') || `${ahead.length} equally tagged ahead`);
const { prompt, refs } = stylist.buildPrompt(input, shortlist);
const ref = [...refs.entries()].find(([, p]) => String(p._id) === String(SALE._id))?.[0];
const catalogue = JSON.parse(prompt.split('Available products (all in stock, prices in PKR):\n')[1].split('\n')[0]);
const entry = catalogue.find((c) => c.ref === ref);
check('prompt includes subcategory AND parent category', entry?.category === 'PA Sub Renamed' && entry?.parentCategory === 'PA Parent');
check('prompt includes occasion, season and style tags', JSON.stringify(entry?.occasions) === '["Party","Wedding"]' && JSON.stringify(entry?.seasons) === '["Summer"]' && JSON.stringify(entry?.styles) === '["Eastern"]');
check('prompt price is the selling price', entry?.price === 3000);
const realEntry = catalogue.find((c) => c.name === 'Gulzar Printed Lawn 2-Piece');
check('real product in prompt shows Eastern Wear > Ready to Wear', !realEntry || (realEntry.parentCategory === 'Eastern Wear' && realEntry.category === 'Ready to Wear'));
check('prompt still carries no ids or stock numbers', !/"_id"|"stock"/.test(prompt));
const checked = stylist.checkAiOutfits({ outfits: [{ label: 'Best Match', title: 't', explanation: 'e', items: [{ ref, reason: 'r' }] }] }, refs, input);
check('outfit total and remaining budget use the selling price', checked.outfits[0]?.total === 3000 && checked.outfits[0].remainingBudget === 200 && checked.outfits[0].items[0].product.originalPrice === 5000);
const overInput = stylist.validateStylistInput({ occasion: 'Party', weather: 'Hot', style: 'Eastern', budgetMax: 2900 });
const overChecked = stylist.checkAiOutfits({ outfits: [{ label: 'Best Match', title: 't', explanation: 'e', items: [{ ref, reason: 'r' }] }] }, refs, overInput);
check('an outfit above the budget is still dropped', overChecked.outfits.length === 0 && overChecked.dropped === 1);

// ---------------------------------------------------------------- Cleanup
const testUsers = (await db.collection('users').find({ email: /@pa\.test$/ }).project({ _id: 1 }).toArray()).map((u) => u._id);
await db.collection('orders').deleteMany({ customer: { $in: testUsers } });
await db.collection('carts').deleteMany({ customer: { $in: testUsers } });
await db.collection('wishlistitems').deleteMany({ customer: { $in: testUsers } });
await removeTestEvents(db, { users: testUsers, products: await idsOf(db, 'products', { name: /^PA / }) });
for (const p of [SALE, PLAIN, UNTAGGED, MISMATCHED].filter(Boolean)) await call('DELETE', `/admin/products/${p._id}`, { token: T });
await call('DELETE', `/admin/categories/${SUB._id}`, { token: T });
await call('DELETE', `/admin/categories/${PARENT._id}`, { token: T });
await removeTestAudits(db, [SALE, PLAIN, UNTAGGED, MISMATCHED, SUB, PARENT]);
await db.collection('users').deleteMany({ email: /@pa\.test$/ });
check('cleanup complete',
  (await db.collection('products').countDocuments({ name: /^PA / })) === 0 &&
  (await db.collection('categories').countDocuments({ name: /^PA / })) === 0 &&
  (await db.collection('orders').countDocuments({ customer: { $in: testUsers } })) === 0 &&
  (await db.collection('users').countDocuments({ email: /@pa\.test$/ })) === 0);

await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
