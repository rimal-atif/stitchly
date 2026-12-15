/*
 * Fills catalogue gaps without inventing anything (2026-12-06):
 *   1. The empty "Co-ord Sets" subcategory (Eastern Wear: "Matching eastern shirt and trouser sets") receives the
 *      two existing Stitchly demo products that are exactly that: a shirt with matching trousers and no dupatta.
 *      Only their category field changes. Beechtree products are never moved.
 *   2. Every active category without an image gets a cover copied from a real photo of one of its OWN products.
 *      Placeholder drawings are never used: without a photo the category stays without a cover (the admin panel
 *      and the storefront then show a neutral icon). Files are copied into uploads/categories/ under new names, so
 *      editing a product never breaks a category cover.
 *
 *   cd server
 *   node scripts/fixCatalogueGaps.js           dry run (prints the plan, changes nothing)
 *   node scripts/fixCatalogueGaps.js --apply   apply; writes catalogue-import/catalogue-fix/last-fix.json (undo data)
 *   node scripts/fixCatalogueGaps.js --undo    restore the categories/images recorded in last-fix.json
 *
 * Only the products' "category" field and the categories' "image" field are written; any mismatch rolls back.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(SERVER, 'catalogue-import', 'catalogue-fix', 'last-fix.json');
const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo');

// Exact matches for "Matching eastern shirt and trouser sets" (descriptions checked: shirt + matching trousers, no dupatta)
const COORD_MOVES = ['Linen Straight Shirt & Trouser (Pret)', 'Eid Edit Jacquard Kurta Set'];
const COORD_CATEGORY = 'Co-ord Sets';

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const Products = db.collection('products');
const Categories = db.collection('categories');
let exitCode = 0;

const fileOf = (url) => path.join(UPLOADS_ROOT, url.replace(new RegExp(`^${UPLOADS_URL}/`), ''));
// Real photos are JPEG/PNG/WebP files in uploads/products/; placeholders are SVG drawings or live in other folders
const isPhoto = (url) => typeof url === 'string' && url.startsWith(`${UPLOADS_URL}/products/`) && /\.(jpe?g|png|webp)$/i.test(url);

try {
  if (UNDO) {
    const log = JSON.parse(fs.readFileSync(LOG, 'utf8'));
    for (const m of log.moves) await Products.updateOne({ _id: new mongoose.Types.ObjectId(m.id), category: new mongoose.Types.ObjectId(m.to) }, { $set: { category: new mongoose.Types.ObjectId(m.from) } });
    for (const c of log.covers) {
      await Categories.updateOne({ _id: new mongoose.Types.ObjectId(c.id), image: c.image }, { $set: { image: '' } });
      fs.rmSync(fileOf(c.image), { force: true });
    }
    console.log(`Undone: ${log.moves.length} product move(s), ${log.covers.length} category cover(s).`);
  } else {
    const cats = await Categories.find().toArray();
    const coord = cats.find((c) => c.name === COORD_CATEGORY && c.parentCategory);
    if (!coord) throw new Error(`"${COORD_CATEGORY}" category not found`);

    // ---- 1. product moves (planned) ----
    const moves = [];
    const coordCount = await Products.countDocuments({ category: coord._id });
    if (coordCount === 0) {
      for (const name of COORD_MOVES) {
        const p = await Products.findOne({ name });
        if (!p) throw new Error(`product "${name}" not found`);
        if (p.images.some(isPhoto)) throw new Error(`"${name}" looks like a Beechtree product; not moving it`);
        moves.push({ id: String(p._id), name, from: String(p.category), fromName: cats.find((c) => String(c._id) === String(p.category))?.name, to: String(coord._id) });
      }
    }

    // ---- 2. category covers (planned, using product data as it will be after the moves) ----
    const prods = await Products.find({ isActive: { $ne: false } }).project({ name: 1, images: 1, category: 1 }).toArray();
    const catOf = (p) => moves.find((m) => m.id === String(p._id))?.to || String(p.category);
    const used = new Set();
    const pick = (list) => {
      const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
      return sorted.find((p) => isPhoto(p.images?.[0]) && !used.has(p.images[0]) && fs.existsSync(fileOf(p.images[0])));
    };
    const covers = [];
    const active = cats.filter((c) => c.isActive && !c.image);
    // subcategories first, so parents can take a different photo from their children
    for (const c of [...active.filter((x) => x.parentCategory), ...active.filter((x) => !x.parentCategory)]) {
      const ids = new Set([String(c._id), ...cats.filter((k) => String(k.parentCategory) === String(c._id)).map((k) => String(k._id))]);
      const p = pick(prods.filter((x) => ids.has(catOf(x))));
      if (!p) { console.log(`  ${c.name}: no product photo to use (left without a cover)`); continue; }
      used.add(p.images[0]);
      covers.push({ id: String(c._id), name: c.name, from: p.images[0], product: p.name });
    }

    console.log(`Plan (${APPLY ? 'APPLY' : 'dry run'}):`);
    moves.forEach((m) => console.log(`  move "${m.name}": ${m.fromName} -> ${COORD_CATEGORY}`));
    covers.forEach((c) => console.log(`  cover ${c.name}: photo of "${c.product}"`));

    if (APPLY && (moves.length || covers.length)) {
      const done = { moves: [], covers: [] };
      try {
        for (const m of moves) {
          const r = await Products.updateOne({ _id: new mongoose.Types.ObjectId(m.id), category: new mongoose.Types.ObjectId(m.from) }, { $set: { category: new mongoose.Types.ObjectId(m.to) } });
          if (r.modifiedCount !== 1) throw new Error(`${m.name}: changed during the run`);
          done.moves.push(m);
        }
        fs.mkdirSync(path.join(UPLOADS_ROOT, 'categories'), { recursive: true });
        for (const c of covers) {
          const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(c.from)}`;
          const to = path.join(UPLOADS_ROOT, 'categories', name);
          fs.copyFileSync(fileOf(c.from), to, fs.constants.COPYFILE_EXCL);
          const image = `${UPLOADS_URL}/categories/${name}`;
          const r = await Categories.updateOne({ _id: new mongoose.Types.ObjectId(c.id), image: '' }, { $set: { image } });
          if (r.modifiedCount !== 1) { fs.rmSync(to, { force: true }); throw new Error(`${c.name}: changed during the run`); }
          done.covers.push({ ...c, image });
        }
        fs.mkdirSync(path.dirname(LOG), { recursive: true });
        fs.writeFileSync(LOG, JSON.stringify({ appliedAt: new Date().toISOString(), ...done }, null, 2));
        console.log(`Applied: ${done.moves.length} move(s), ${done.covers.length} cover(s). Undo data: ${path.relative(SERVER, LOG)}`);
      } catch (err) {
        console.error(`FAILED: ${err.message} — rolling back`);
        for (const m of done.moves) await Products.updateOne({ _id: new mongoose.Types.ObjectId(m.id) }, { $set: { category: new mongoose.Types.ObjectId(m.from) } });
        for (const c of done.covers) { await Categories.updateOne({ _id: new mongoose.Types.ObjectId(c.id) }, { $set: { image: '' } }); fs.rmSync(fileOf(c.image), { force: true }); }
        exitCode = 1;
      }
    }
  }
} finally {
  await mongoose.disconnect();
}
process.exitCode = exitCode;
