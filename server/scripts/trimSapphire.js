/**
 * Trim the imported Sapphire catalogue to a balanced selection (university demo).
 *
 *   node scripts/trimSapphire.js            DRY RUN: choose the products to keep, write the plan, change nothing
 *   node scripts/trimSapphire.js --apply    full database backup, then: keep the selected products (3-4 photos each),
 *                                           remove the other imported Sapphire products and move their photo files
 *                                           (served copies + staging folders) into the backup folder
 *   node scripts/trimSapphire.js --restore  put back everything --apply removed (products, photo arrays and files)
 *
 * Only products inserted by scripts/importSapphire.js (last-import.json) are ever touched. Beechtree products, the
 * hidden Stitchly demo products, categories and all customer collections are left as they are, and a fingerprint of
 * users/orders/carts/wishlistitems/reviews/categories is compared before and after. An imported product that a cart,
 * wishlist or order refers to is kept (hidden if it was not selected) instead of being deleted.
 * Nothing is invented: names, prices, categories and photos stay exactly as imported; photos are only reduced to the
 * first 4 in Sapphire's own gallery order.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';

const { default: Product } = await import('../models/Product.js');
const { default: Category } = await import('../models/Category.js');

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI = path.join(SERVER, 'catalogue-import');
const OUT = path.join(CI, 'sapphire-trim');
const IMPORT_LOG = path.join(CI, 'sapphire-import', 'last-import.json');
const SEED_LOG = path.join(CI, 'sapphire-images', 'last-image-seed.json');
const STAGING = path.join(CI, 'sapphire-images');
const RESEARCH = path.join(CI, 'sapphire-research', 'sapphire-products.json');
const HOMEPAGE = path.join(CI, 'sapphire-research', 'sapphire-homepage-products.json');
const PLAN = path.join(OUT, 'trim-plan.json');
const LOG = path.join(OUT, 'last-trim.json');
const FLAGS = new Set(process.argv.slice(2));
const MODE = FLAGS.has('--apply') ? 'apply' : FLAGS.has('--restore') ? 'restore' : 'dry-run';
const MAX_PHOTOS = 4;
const MIN_PHOTOS = 3;
const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
const rel = (p) => path.relative(SERVER, p).split(path.sep).join('/');
const fileOf = (url) => path.join(UPLOADS_ROOT, url.replace(new RegExp(`^${UPLOADS_URL}/`), ''));

// How many products each subcategory keeps (fewer when Sapphire has fewer suitable products).
const QUOTA = {
  'Eastern Wear > Unstitched Suits': 16,
  'Eastern Wear > Kurtas & Shirts': 12,
  'Eastern Wear > Ready to Wear': 12,
  'Eastern Wear > Formal & Festive Wear': 12,
  'Eastern Wear > Casual Wear': 8,
  'Eastern Wear > Trousers & Shalwars': 8,
  'Eastern Wear > Abayas & Modest Wear': 6,
  'Western Wear > Tops & Shirts': 10,
  'Western Wear > Trousers & Pants': 8,
  'Western Wear > Dresses & Maxis': 8,
  'Western Wear > Skirts': 5,
  'Western Wear > Jackets & Outerwear': 4,
  'Accessories > Handbags & Clutches': 8,
  'Accessories > Dupattas & Shawls': 8,
  'Accessories > Scarves': 5,
  'Accessories > Footwear & Khussa': 8,
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (rec) => {
  const m = rec?.images?.[0]?.url.match(/\/images\/([A-Za-z]{3})[A-Za-z]*(\d{2})\//);
  return m && MONTHS.includes(m[1].toLowerCase()) ? Number(m[2]) * 12 + MONTHS.indexOf(m[1].toLowerCase()) : 0;
};
const colourKey = (c) => (c || '').toLowerCase().split(/[&,/]| and /)[0].trim() || '-';
const styleKey = (name) => {
  const n = name.toLowerCase();
  const pieces = (n.match(/(\d)\s*piece/) || [])[1] || '1';
  const tech = ['embroidered', 'printed', 'jacquard', 'dyed', 'solid', 'yarn dyed', 'schiffli', 'embellished'].find((t) => n.includes(t)) || 'other';
  return `${pieces}|${tech}`;
};

const fingerprint = async (db) => {
  const out = {};
  for (const c of ['users', 'orders', 'carts', 'wishlistitems', 'reviews', 'categories']) {
    const docs = await db.collection(c).find().sort({ _id: 1 }).toArray();
    out[c] = { count: docs.length, hash: crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(docs)).digest('hex').slice(0, 16) };
  }
  out.otherProducts = await (async () => {
    const ids = new Set(readJson(IMPORT_LOG, { insertedProducts: [] }).insertedProducts.map((p) => p.id));
    const docs = (await db.collection('products').find().sort({ _id: 1 }).toArray()).filter((d) => !ids.has(String(d._id)));
    return { count: docs.length, hash: crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(docs)).digest('hex').slice(0, 16) };
  })();
  return out;
};

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
let exitCode = 0;
try {
  fs.mkdirSync(OUT, { recursive: true });

  if (MODE === 'dry-run' || MODE === 'apply') {
    const importLog = readJson(IMPORT_LOG, null);
    if (!importLog) throw new Error('no import log (catalogue-import/sapphire-import/last-import.json)');
    if (MODE === 'apply' && fs.existsSync(LOG)) throw new Error('a trim was already applied (last-trim.json); run --restore first or remove the log');
    const handleOf = new Map(importLog.insertedProducts.map((p) => [p.id, p.handle]));
    const research = new Map(readJson(RESEARCH, []).map((r) => [r.handle, r]));
    const home = new Set(readJson(HOMEPAGE, { productIds: [] }).productIds.map((s) => s.toLowerCase()));
    const seeded = new Map(readJson(SEED_LOG, { products: [] }).products.map((p) => [p.id, p]));
    const cats = await Category.find().lean();
    const catById = new Map(cats.map((c) => [String(c._id), c]));
    const pathOf = (cid) => { const c = catById.get(String(cid)); return c ? `${catById.get(String(c.parentCategory))?.name} > ${c.name}` : '?'; };

    const used = new Set();
    for (const c of await db.collection('carts').find().toArray()) for (const i of c.items || []) used.add(String(i.product));
    for (const w of await db.collection('wishlistitems').find().toArray()) used.add(String(w.product));
    for (const o of await db.collection('orders').find().toArray()) for (const i of o.items || []) used.add(String(i.product));

    const prods = await Product.find({ _id: { $in: [...handleOf.keys()] } }).lean();
    const items = prods.map((p) => {
      const handle = handleOf.get(String(p._id));
      const rec = research.get(handle);
      return { p, handle, rec, cat: pathOf(p.category), home: home.has(handle), month: monthOf(rec), colour: colourKey(p.colors?.[0] || rec?.colour), fabric: (p.fabric || rec?.fabric || '-').toLowerCase(), style: styleKey(p.name), price: p.sellingPrice ?? p.salePrice ?? p.price };
    });
    const eligible = (x) => x.p.isActive && x.p.images.length >= MIN_PHOTOS && !x.p.images.some((u) => /\.svg$/i.test(u)) && seeded.has(String(x.p._id));

    const keep = new Map();
    const perCategory = {};
    for (const [cat, quota] of Object.entries(QUOTA)) {
      const pool = items.filter((x) => x.cat === cat && eligible(x));
      const prices = pool.map((x) => x.price).sort((a, b) => a - b);
      const band = (v) => (prices.length ? [0.25, 0.5, 0.75].filter((q) => v > prices[Math.floor(q * (prices.length - 1))]).length : 0);
      const maxMonth = Math.max(0, ...pool.map((x) => x.month));
      const seen = { colour: new Map(), fabric: new Map(), style: new Map(), band: new Map() };
      const picked = [];
      const rest = [...pool].sort((a, b) => a.handle.localeCompare(b.handle));
      while (picked.length < quota && rest.length) {
        let best = 0; let bestScore = -Infinity;
        rest.forEach((x, i) => {
          const s = (x.home ? 4 : 0) + (x.month === maxMonth ? 1.5 : x.month >= maxMonth - 2 ? 0.75 : 0) + (x.p.images.length >= MAX_PHOTOS ? 0.5 : 0)
            - 1.5 * (seen.colour.get(x.colour) || 0) - 1 * (seen.fabric.get(x.fabric) || 0) - 1 * (seen.style.get(x.style) || 0) - 0.75 * (seen.band.get(band(x.price)) || 0);
          if (s > bestScore) { bestScore = s; best = i; }
        });
        const x = rest.splice(best, 1)[0];
        picked.push(x);
        for (const [k, v] of [['colour', x.colour], ['fabric', x.fabric], ['style', x.style], ['band', band(x.price)]]) seen[k].set(v, (seen[k].get(v) || 0) + 1);
      }
      for (const x of picked) keep.set(String(x.p._id), x);
      perCategory[cat] = { available: pool.length, quota, kept: picked.length };
    }
    // referenced by a cart/wishlist/order: never deleted
    const referenced = items.filter((x) => used.has(String(x.p._id)) && !keep.has(String(x.p._id)));

    const kept = [...keep.values()].map((x) => {
      const s = seeded.get(String(x.p._id));
      const keepUrls = x.p.images.slice(0, MAX_PHOTOS);
      return {
        id: String(x.p._id), handle: x.handle, name: x.p.name, category: x.cat, price: x.p.price, salePrice: x.p.salePrice ?? null,
        colour: x.p.colors?.[0] || '', fabric: x.p.fabric || '', sapphireHomepage: x.home, productUrl: x.rec?.productUrl,
        images: keepUrls, removeImages: x.p.images.slice(MAX_PHOTOS),
        sources: keepUrls.map((u) => s.images.find((i) => i.seededAs === u)?.source || null),
      };
    });
    const remove = items.filter((x) => !keep.has(String(x.p._id)) && !used.has(String(x.p._id))).map((x) => ({ id: String(x.p._id), handle: x.handle, name: x.p.name, category: x.cat, images: x.p.images }));
    const plan = {
      preparedAt: new Date().toISOString(),
      summary: {
        importedProducts: items.length, keep: kept.length, remove: remove.length, keepHiddenReferenced: referenced.length,
        imagesKept: kept.reduce((n, k) => n + k.images.length, 0),
        imagesRemoved: kept.reduce((n, k) => n + k.removeImages.length, 0) + remove.reduce((n, r) => n + r.images.length, 0),
        featuredCandidates: kept.filter((k) => k.sapphireHomepage).length,
      },
      perCategory, kept, referenced: referenced.map((x) => ({ id: String(x.p._id), name: x.p.name })), remove,
    };
    if (MODE === 'dry-run') {
      fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1));
      const md = ['# Sapphire catalogue trim — plan', '', `Prepared ${plan.preparedAt}. Dry run: nothing has been changed.`, '',
        `- Imported Sapphire products: **${plan.summary.importedProducts}**`, `- Keep: **${plan.summary.keep}** (photos kept: ${plan.summary.imagesKept}, 3–4 each)`,
        `- Remove: **${plan.summary.remove}** imported products (photo files removed: ${plan.summary.imagesRemoved}, moved into the backup folder, not deleted)`,
        `- Imported products referenced by a cart, wishlist or order (kept, hidden if not selected): ${plan.summary.keepHiddenReferenced}`,
        '- Not touched: Beechtree products, the hidden Stitchly demo products, categories, users, orders, carts, wishlists, reviews.', '',
        'Selection per subcategory: products Sapphire links from its own homepage first, then newest collection, then the widest spread of colours, fabrics, piece/technique types and price bands. Only products with at least 3 of their own photos are eligible.', '',
        '| Subcategory | Suitable | Quota | Kept |', '|---|---|---|---|', ...Object.entries(perCategory).map(([c, v]) => `| ${c} | ${v.available} | ${v.quota} | ${v.kept} |`), '',
        '## Products kept', '', '| # | Category | Name | Price (PKR) | Sale | Colour | Photos | Sapphire page |', '|---|---|---|---|---|---|---|---|',
        ...kept.sort((a, b) => a.category.localeCompare(b.category)).map((k, i) => `| ${i + 1} | ${k.category} | ${k.name} | ${k.price} | ${k.salePrice ?? ''} | ${k.colour} | ${k.images.length} | ${k.productUrl} |`)];
      fs.writeFileSync(path.join(OUT, 'TRIM-PLAN.md'), md.join('\n') + '\n');
      console.log(JSON.stringify({ ...plan.summary, perCategory }, null, 1));
      console.log(`Plan: ${rel(PLAN)} and ${rel(path.join(OUT, 'TRIM-PLAN.md'))}`);
    }

    if (MODE === 'apply') {
      const saved = readJson(PLAN, null);
      if (!saved || saved.kept.length !== kept.length || saved.kept.some((k, i) => !keep.has(k.id))) throw new Error('trim-plan.json is missing or out of date: run the dry run first and review it');
      const before = await fingerprint(db);
      // 1) full backup of every collection
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = path.join(OUT, 'backup', `pre-trim-${ts}`);
      fs.mkdirSync(path.join(backupDir, 'uploads-products'), { recursive: true });
      fs.mkdirSync(path.join(backupDir, 'staging'), { recursive: true });
      const manifest = {};
      for (const { name } of await db.listCollections().toArray()) {
        const docs = await db.collection(name).find().toArray();
        fs.writeFileSync(path.join(backupDir, `${name}.ejson`), mongoose.mongo.BSON.EJSON.stringify(docs, { relaxed: false }), { flag: 'wx' });
        const back = mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(path.join(backupDir, `${name}.ejson`), 'utf8'));
        if (back.length !== docs.length) throw new Error(`backup of ${name} did not verify`);
        manifest[name] = docs.length;
      }
      fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({ at: new Date().toISOString(), collections: manifest, fingerprint: before }, null, 1));
      const log = { appliedAt: new Date().toISOString(), backup: rel(backupDir), deleted: [], hiddenReferenced: [], trimmed: [], movedFiles: [], movedStaging: [] };
      const moveFile = (url) => {
        const src = fileOf(url);
        if (!fs.existsSync(src)) return;
        const dst = path.join(backupDir, 'uploads-products', path.basename(src));
        fs.renameSync(src, dst);
        log.movedFiles.push({ url, to: rel(dst) });
      };
      try {
        // 2) kept products: photos reduced to the first 4 (Sapphire's own order)
        for (const k of kept.filter((k) => k.removeImages.length)) {
          const cur = await Product.findById(k.id).select('images').lean();
          const r = await Product.updateOne({ _id: k.id, images: cur.images }, { $set: { images: k.images } });
          if (r.modifiedCount !== 1) throw new Error(`${k.name}: photo list changed meanwhile`);
          log.trimmed.push({ id: k.id, name: k.name, before: cur.images, after: k.images });
        }
        // 3) referenced but not selected: hidden, never deleted
        for (const x of referenced) {
          await Product.updateOne({ _id: x.p._id }, { $set: { isActive: false } });
          log.hiddenReferenced.push({ id: String(x.p._id), name: x.p.name, wasActive: x.p.isActive });
        }
        // 4) the rest of the imported products: deleted (full documents are in the backup)
        const delIds = remove.map((r) => r.id);
        const res = await Product.deleteMany({ _id: { $in: delIds }, isDemo: true });
        if (res.deletedCount !== delIds.length) throw new Error(`expected to delete ${delIds.length}, deleted ${res.deletedCount}`);
        log.deleted = remove.map((r) => ({ id: r.id, handle: r.handle, name: r.name }));
        // 5) photo files no product uses any more -> moved into the backup folder
        const stillUsed = new Set((await Product.find().select('images').lean()).flatMap((p) => p.images));
        for (const u of [...kept.flatMap((k) => k.removeImages), ...remove.flatMap((r) => r.images)]) if (!stillUsed.has(u) && u.startsWith(`${UPLOADS_URL}/products/`)) moveFile(u);
        for (const r of remove) {
          const dir = path.join(STAGING, r.handle);
          if (!fs.existsSync(dir)) continue;
          const dst = path.join(backupDir, 'staging', r.handle);
          fs.renameSync(dir, dst);
          log.movedStaging.push({ from: rel(dir), to: rel(dst) });
        }
        for (const k of kept.filter((k) => k.removeImages.length)) {
          // staging copies beyond the 4 kept photos
          const dir = path.join(STAGING, k.handle);
          const sources = readJson(path.join(dir, 'sources.json'), {});
          const keepSrc = new Set(k.sources);
          for (const [f, s] of Object.entries(sources)) {
            if (keepSrc.has(s.url) || !fs.existsSync(path.join(dir, f))) continue;
            fs.mkdirSync(path.join(backupDir, 'staging-extra', k.handle), { recursive: true });
            fs.renameSync(path.join(dir, f), path.join(backupDir, 'staging-extra', k.handle, f));
            log.movedStaging.push({ from: rel(path.join(dir, f)), to: rel(path.join(backupDir, 'staging-extra', k.handle, f)) });
          }
        }
        const after = await fingerprint(db);
        if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error(`protected data changed: ${JSON.stringify({ before, after })}`);
        log.fingerprint = after;
        fs.writeFileSync(LOG, JSON.stringify(log, null, 1));
        console.log(`Trimmed: ${kept.length} kept (${log.trimmed.length} reduced to ${MAX_PHOTOS} photos), ${log.deleted.length} deleted, ${log.hiddenReferenced.length} hidden (referenced). Files moved to backup: ${log.movedFiles.length} served, ${log.movedStaging.length} staging. Backup: ${log.backup}`);
      } catch (e) {
        fs.writeFileSync(LOG, JSON.stringify({ ...log, failed: e.message }, null, 1));
        console.error(`FAILED: ${e.message}\nRun: node scripts/trimSapphire.js --restore`);
        exitCode = 1;
      }
    }
  }

  if (MODE === 'restore') {
    const log = readJson(LOG, null);
    if (!log) throw new Error('no trim log to restore');
    const backupDir = path.join(SERVER, log.backup);
    const products = mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(path.join(backupDir, 'products.ejson'), 'utf8'));
    const byId = new Map(products.map((p) => [String(p._id), p]));
    for (const m of log.movedFiles) if (fs.existsSync(path.join(SERVER, m.to))) fs.renameSync(path.join(SERVER, m.to), fileOf(m.url));
    for (const m of log.movedStaging) if (fs.existsSync(path.join(SERVER, m.to))) { fs.mkdirSync(path.dirname(path.join(SERVER, m.from)), { recursive: true }); fs.renameSync(path.join(SERVER, m.to), path.join(SERVER, m.from)); }
    const missing = log.deleted.map((d) => byId.get(d.id)).filter(Boolean);
    const existing = new Set((await db.collection('products').find({ _id: { $in: missing.map((d) => d._id) } }).project({ _id: 1 }).toArray()).map((d) => String(d._id)));
    const toInsert = missing.filter((d) => !existing.has(String(d._id)));
    if (toInsert.length) await db.collection('products').insertMany(toInsert);
    for (const t of log.trimmed) await Product.updateOne({ _id: t.id }, { $set: { images: t.before } });
    for (const h of log.hiddenReferenced) await Product.updateOne({ _id: h.id }, { $set: { isActive: h.wasActive } });
    fs.renameSync(LOG, LOG.replace(/\.json$/, `.restored-${Date.now()}.json`));
    console.log(`Restored: ${toInsert.length} products re-inserted, ${log.trimmed.length} photo lists restored, ${log.movedFiles.length + log.movedStaging.length} files moved back.`);
  }
} finally {
  await mongoose.disconnect();
}
process.exitCode = exitCode;
