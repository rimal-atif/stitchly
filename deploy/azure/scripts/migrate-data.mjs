// One-time migration: local boutique_db -> hosted MongoDB (through an SSH tunnel), plus referenced images -> GridFS.
//
//   node deploy/azure/scripts/migrate-data.mjs --target-env <path to production .env> [--port 27019] [--apply]
//
// Without --apply it is a dry run: it reads both sides and reports what it would copy, writing nothing.
// Rules: only active products; reviews/wishlist/cart lines that point at excluded (placeholder) products are dropped;
// _id values are preserved; the target collections must be empty (no duplicates); the local DB is only read.
// Images: every file referenced by a migrated product, category or order line is stored in GridFS bucket "uploads"
// under its public path and verified by SHA-256 after upload. Prints no secrets.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const mongoose = require('mongoose');
const { MongoClient, GridFSBucket } = mongoose.mongo;

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };
const APPLY = process.argv.includes('--apply');
const envFile = arg('--target-env'); if (!envFile) throw new Error('--target-env is required');
const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const TARGET = `mongodb://${env.MONGO_APP_USER}:${env.MONGO_APP_PASSWORD}@127.0.0.1:${arg('--port', '27019')}/boutique_db?authSource=boutique_db&directConnection=true`;
const SOURCE = 'mongodb://127.0.0.1:27017';
const UPLOADS = path.resolve(new URL('../../../server/uploads', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const CT = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const src = new MongoClient(SOURCE), dst = new MongoClient(TARGET);
await src.connect(); await dst.connect();
const S = src.db('boutique_db'), T = dst.db('boutique_db');
const all = (c, q = {}) => S.collection(c).find(q).toArray();

// ---- select ----
const products = await all('products', { isActive: true });
const keep = new Set(products.map((p) => String(p._id)));
const categories = await all('categories');
const catIds = new Set(categories.map((c) => String(c._id)));
const users = await all('users');
const userIds = new Set(users.map((u) => String(u._id)));
const orders = await all('orders');
const reviews = (await all('reviews')).filter((r) => keep.has(String(r.product)));
const wishlistitems = (await all('wishlistitems')).filter((w) => keep.has(String(w.product)));
const cartsRaw = await all('carts');
const carts = cartsRaw.map((c) => ({ ...c, items: (c.items || []).filter((i) => keep.has(String(i.product))) }));
const automationevents = await all('automationevents');
const plan = { categories, products, users, orders, reviews, wishlistitems, carts, automationevents };

const problems = [];
for (const p of products) if (!catIds.has(String(p.category))) problems.push(`product ${p._id} has unknown category`);
for (const o of orders) if (!userIds.has(String(o.customer))) problems.push(`order ${o.orderNumber} has unknown customer`);
for (const x of [...reviews, ...wishlistitems, ...carts]) if (!userIds.has(String(x.customer))) problems.push(`${x._id} has unknown customer`);
if (products.some((p) => (p.images || []).some((i) => /\.svg$/i.test(i)))) problems.push('an active product still uses a placeholder SVG');

const images = new Set([
  ...products.flatMap((p) => p.images || []),
  ...categories.map((c) => c.image).filter(Boolean),
  ...orders.flatMap((o) => o.items.map((i) => i.image)).filter(Boolean),
]);
const missing = [...images].filter((p) => !fs.existsSync(path.join(UPLOADS, p.replace(/^\/uploads\//, ''))));

console.log(`mode: ${APPLY ? 'APPLY' : 'DRY RUN (nothing written)'}`);
for (const [c, docs] of Object.entries(plan)) console.log(`  ${c.padEnd(17)} ${docs.length}`);
console.log(`  excluded: ${(await S.collection('products').countDocuments()) - products.length} inactive products, ` +
  `${(await S.collection('reviews').countDocuments()) - reviews.length} reviews, ${(await S.collection('wishlistitems').countDocuments()) - wishlistitems.length} wishlist items, ` +
  `${cartsRaw.reduce((n, c) => n + (c.items || []).length, 0) - carts.reduce((n, c) => n + c.items.length, 0)} cart lines (placeholder products)`);
console.log(`  images referenced: ${images.size}, missing locally: ${missing.length}`);
if (problems.length || missing.length) { console.log('PROBLEMS:', [...problems, ...missing.map((m) => 'missing ' + m)].slice(0, 20)); process.exit(1); }

const nonEmpty = [];
for (const c of Object.keys(plan)) if (await T.collection(c).estimatedDocumentCount()) nonEmpty.push(c);
console.log(`  target non-empty collections: ${nonEmpty.length ? nonEmpty.join(', ') : 'none'}`);
if (nonEmpty.length) { console.log('ABORT: target already has data — refusing to create duplicates'); process.exit(1); }
if (!APPLY) { await src.close(); await dst.close(); process.exit(0); }

// ---- apply: documents + indexes ----
for (const [c, docs] of Object.entries(plan)) {
  if (docs.length) await T.collection(c).insertMany(docs, { ordered: true }); else await T.createCollection(c).catch(() => {});
  for (const i of await S.collection(c).indexes()) { if (i.name === '_id_') continue; const { key, v, ns, ...opts } = i; await T.collection(c).createIndex(key, opts); }
}
for (const c of ['automationnonces']) { await T.createCollection(c).catch(() => {}); for (const i of await S.collection(c).indexes()) { if (i.name === '_id_') continue; const { key, v, ns, ...opts } = i; await T.collection(c).createIndex(key, opts); } }

// ---- apply: images ----
const bucket = new GridFSBucket(T, { bucketName: 'uploads' });
let uploaded = 0, bytes = 0;
for (const pub of images) {
  const buf = fs.readFileSync(path.join(UPLOADS, pub.replace(/^\/uploads\//, '')));
  if (await T.collection('uploads.files').findOne({ filename: pub, length: buf.length })) continue;
  await new Promise((res, rej) => bucket.openUploadStream(pub, { metadata: { contentType: CT[path.extname(pub).toLowerCase()] || 'application/octet-stream', sha256: sha(buf) } }).on('finish', res).on('error', rej).end(buf));
  uploaded++; bytes += buf.length;
}

// ---- verify ----
let ok = true;
for (const [c, docs] of Object.entries(plan)) { const n = await T.collection(c).countDocuments(); if (n !== docs.length) ok = false; console.log(`  verify ${c.padEnd(17)} target ${n} / expected ${docs.length}`); }
let imgOk = 0;
for (const pub of images) {
  const local = sha(fs.readFileSync(path.join(UPLOADS, pub.replace(/^\/uploads\//, ''))));
  const chunks = []; await new Promise((res, rej) => bucket.openDownloadStreamByName(pub).on('data', (d) => chunks.push(d)).on('end', res).on('error', rej));
  if (sha(Buffer.concat(chunks)) === local) imgOk++; else { ok = false; console.log('  image mismatch', pub); }
}
const dupFiles = await T.collection('uploads.files').aggregate([{ $group: { _id: '$filename', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]).toArray();
console.log(`  images uploaded now: ${uploaded} (${(bytes / 1048576).toFixed(1)} MB); verified by SHA-256: ${imgOk}/${images.size}; duplicate filenames: ${dupFiles.length}`);
console.log(ok && !dupFiles.length ? 'MIGRATION VERIFIED' : 'MIGRATION HAS PROBLEMS');
await src.close(); await dst.close();
