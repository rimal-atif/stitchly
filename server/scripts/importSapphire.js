/*
 * Sapphire catalogue import + catalogue corrections (university demo, authorised photos only).
 *
 *   cd server
 *   node scripts/importSapphire.js              DRY RUN: build the plan from the research data, change nothing
 *   node scripts/importSapphire.js --apply      back up the database, then: create the new subcategories, insert the
 *                                               Sapphire products (with a temporary Stitchly placeholder each) and apply
 *                                               the catalogue corrections. Any failure rolls the whole run back.
 *   node scripts/seedProductImages.js --brand=sapphire --auto     (the existing photo pipeline: download, validate, seed)
 *   node scripts/importSapphire.js --finalize   after the photos: hide any Sapphire product still without photos, set
 *                                               Featured / New Arrival from Sapphire's own data, give new subcategories a
 *                                               cover photo, hide subcategories that are left empty
 *   node scripts/importSapphire.js --undo       reverse --apply / --finalize using the run log
 *
 * Source: catalogue-import/sapphire-research/sapphire-products.json (scripts/researchSapphire.js; every value was read
 * from the product's own page on pk.sapphireonline.pk). Names, prices (sale + original), colour, fabric, sizes in stock
 * and description are copied as published. Not invented:
 *   - stock: Sapphire publishes no quantities, so the Beechtree demo rule is used (5 per in-stock size, at most 25;
 *     5 for one-size items) and every description ends with a note saying so;
 *   - seasons are derived from the published fabric (lawn/cotton/voile... = Summer, khaddar/velvet/wool... = Winter);
 *   - styles follow the Stitchly category (Eastern / Western).
 * Products that are sold out on Sapphire, have no photos, or fit no Stitchly category are listed as not imported.
 *
 * Corrections to the existing catalogue (all logged with their previous values, so --undo restores them):
 *   - Beechtree "FLOW" fusion pieces with traditional embroidery move from Western Wear to Eastern Wear;
 *   - the Stitchly demo products that only have a placeholder drawing (no real photo of that product exists) are
 *     hidden (isActive: false). They are not deleted, so orders, carts and wishlists that mention them keep working.
 * Users, orders, carts, wishlists and reviews are never modified.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';

mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
const { default: Product } = await import('../models/Product.js');
const { default: Category } = await import('../models/Category.js');

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI = path.join(SERVER, 'catalogue-import');
const OUT = path.join(CI, 'sapphire-import');
const RESEARCH = path.join(CI, 'sapphire-research', 'sapphire-products.json');
const HOMEPAGE = path.join(CI, 'sapphire-research', 'sapphire-homepage-products.json');
const PLAN = path.join(OUT, 'import-plan.json');
const LOG = path.join(OUT, 'last-import.json');
const SEED_LOG = path.join(CI, 'sapphire-images', 'last-image-seed.json');
const PLACEHOLDER_DIR = path.join(UPLOADS_ROOT, 'demo', 'sapphire');
const PLACEHOLDER_URL = `${UPLOADS_URL}/demo/sapphire`;
const FLAGS = new Set(process.argv.slice(2));
const MODE = FLAGS.has('--apply') ? 'apply' : FLAGS.has('--finalize') ? 'finalize' : FLAGS.has('--undo') ? 'undo' : 'dry-run';
const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
const rel = (p) => path.relative(SERVER, p).split(path.sep).join('/');
const STOCK_NOTE = 'Stock note: the stock quantity shown is a Stitchly demo figure for testing, not Sapphire supplier stock (Sapphire does not publish stock numbers).';

// ---------- new subcategories (Sapphire sells these; Stitchly had no place for them) ----------
const NEW_CATEGORIES = [
  { name: 'Trousers & Shalwars', parent: 'Eastern Wear', description: 'Stitched eastern bottoms: trousers, shalwars, culottes and shararas to pair with kurtas.' },
  { name: 'Abayas & Modest Wear', parent: 'Eastern Wear', description: 'Abayas, kaftan abaya sets and modest wear.' },
  { name: 'Belts & Small Accessories', parent: 'Accessories', description: 'Belts and small finishing accessories.' },
];

// ---------- mapping a Sapphire product to a Stitchly subcategory ----------
const has = (re, s) => re.test(s);
const FESTIVE = /\b(festive|formal|luxe|luxury|embellished|velvet|organza|tissue|net|silk|zari|sequin(ned)?|eid|chiffon|jamawar|banarsi|mirror|tilla|gota)\b/i;
export const mapProduct = (r) => {
  const n = ` ${r.name.toLowerCase()} `;
  const col = r.sitemapCollection;
  const isSet = has(/\b(\d|two|three|one)[\s-]*(pc|pcs|piece)s?\b|\bsuit\b|\bset\b|co-?ord/, n);
  if (col === 'viewall-fragrances') return { exclude: 'fragrance (Stitchly has no fragrance category)' };

  if (col === 'unstitched') {
    if (has(/\b(dupatta|shawl|stole)\b/, n) && !isSet) return { category: 'Dupattas & Shawls', productType: 'Accessories' };
    return { category: 'Unstitched Suits', productType: 'Clothing', style: 'Eastern' };
  }

  if (col === 'ready-to-wear') {
    if (has(/\b(dupatta|shawl|stole)s?\b/, n) && !isSet && !has(/\b(kurta|shirt|kameez)\b/, n)) return { category: 'Dupattas & Shawls', productType: 'Accessories' };
    if (has(/co-?ord|matching separates/, n)) return { category: 'Co-ord Sets', productType: 'Clothing', style: 'Eastern' };
    if (has(/\bskirts?\b/, n) && !isSet) return { category: 'Skirts', productType: 'Clothing', style: 'Western' };
    if (has(/\bjackets?\b/, n) && !isSet) return { category: 'Jackets & Outerwear', productType: 'Clothing', style: 'Western' };
    if (has(/\bchuridars?\b/, n) && !isSet) return { category: 'Trousers & Shalwars', productType: 'Clothing', style: 'Eastern' };
    if (has(/\b(trousers?|shalwar|pants?|culottes?|sharara|gharara|tights|bottoms?|palazzo|pajama|pyjama)\b/, n) && !isSet && !has(/\b(kurta|shirt|kameez|top)\b/, n)) {
      return { category: 'Trousers & Shalwars', productType: 'Clothing', style: 'Eastern' };
    }
    if (isSet) {
      if (FESTIVE.test(n) || /^\dSF|SFW|SFS|SFF/i.test(r.sku)) return { category: 'Formal & Festive Wear', productType: 'Clothing', style: 'Eastern' };
      if (has(/\bprinted\b/, n) && !has(/\bembroidered\b/, n)) return { category: 'Casual Wear', productType: 'Clothing', style: 'Eastern' };
      return { category: 'Ready to Wear', productType: 'Clothing', style: 'Eastern' };
    }
    if (has(/\b(kurta|kurti|shirt|tunic|kameez|top|kaftan|angrakha|frock|peshwas)\b|\b(1|one)[\s-]*(pc|piece)\b|\bstitched\b/, n)) return { category: 'Kurtas & Shirts', productType: 'Clothing', style: 'Eastern' };
    return { exclude: 'ready-to-wear item that is not a suit, kurta, bottom or dupatta (no matching Stitchly category)' };
  }

  if (col === 'western-wear') {
    if (has(/\b(bra|briefs?|panty|panties|lingerie|sleep|night|pyjamas?|pajamas?|lounge)\b/, n)) return { exclude: 'sleepwear / intimates (no Stitchly category)' };
    if (has(/\b(scarf|scarves|stole)\b/, n)) return { category: 'Scarves', productType: 'Accessories' };
    if (has(/co-?ord|\bset\b/, n)) return { category: 'Western Co-ord Sets', productType: 'Clothing', style: 'Western' };
    if (has(/\b(dress|dresses|jumpsuit|playsuit|romper)\b/, n)) return { category: 'Dresses & Maxis', productType: 'Clothing', style: 'Western' };
    if (has(/\bbelts?\b/, n)) return { category: 'Belts & Small Accessories', productType: 'Accessories' };
    if (has(/\bskirts?\b|\bskort\b/, n)) return { category: 'Skirts', productType: 'Clothing', style: 'Western' };
    if (has(/\b(jacket|coat|blazer|sweaters?|cardigan|hoodie|sweatshirt|puffer|gilet|pullover|shrug|waistcoat|cape|overshirt|shacket|bomber)\b/, n)) return { category: 'Jackets & Outerwear', productType: 'Clothing', style: 'Western' };
    if (has(/\b(jeans|trousers?|pants?|culottes?|shorts|leggings?|joggers?|bottoms?|chinos?)\b/, n)) return { category: 'Trousers & Pants', productType: 'Clothing', style: 'Western' };
    if (has(/\b(top|shirt|tee|t-shirt|blouse|tank|cami|camisole|bodysuit|tunic|polo|crop|kaftan|vest|henley)\b/, n)) return { category: 'Tops & Shirts', productType: 'Clothing', style: 'Western' };
    if (has(/\b(knit|knitted)\b/, n)) return { category: 'Jackets & Outerwear', productType: 'Clothing', style: 'Western' };
    return { exclude: 'western item with no matching Stitchly category' };
  }

  if (col === 'modest-wear') {
    if (has(/\b(hijab|scarf|underscarf|niqab)\b/, n)) return { category: 'Scarves', productType: 'Accessories' };
    if (has(/\b(abaya|abbaya|kaftan|jilbab|prayer|isdal|modest)\b/, n) || /ABBAYA|ABAYA/i.test(r.sku)) return { category: 'Abayas & Modest Wear', productType: 'Clothing', style: 'Eastern' };
    // Sapphire's modest-wear separates are western cuts (wide-leg pants, button-down tops)
    if (has(/\b(pants?|trousers?|culottes?|bottoms?)\b/, n)) return { category: 'Trousers & Pants', productType: 'Clothing', style: 'Western' };
    if (has(/\b(top|shirt|button down|blouse|tunic)\b/, n)) return { category: 'Tops & Shirts', productType: 'Clothing', style: 'Western' };
    return { exclude: 'modest-wear item with no matching Stitchly category' };
  }

  if (col === 'accessories') {
    if (has(/\b(bags?|tote|clutch|wallet|pouch|purse|backpack|satchel|crossbody|wristlet|handle|hobo|baguette|sling)\b/, n)) return { category: 'Handbags & Clutches', productType: 'Bags' };
    if (has(/\b(earrings?|necklace|bracelet|rings?|bangles?|anklet|jewell?ery|pendant|choker|jhumkas?|brooch|cuff|studs?|hoops?|tikka|maang)\b/, n)) return { category: 'Jewellery', productType: 'Jewelry' };
    if (has(/\b(shoes?|khussa|sandals?|heels?|flats?|slides?|mules?|pumps?|slippers?|kolhapuri|sneakers?|loafers?|boots?|wedges?|chappal|peshawari|slingbacks?|ballerinas?|stilettos?|block)\b/, n)) return { category: 'Footwear & Khussa', productType: 'Footwear' };
    if (has(/\b(scarf|scarves|stole)\b/, n)) return { category: 'Scarves', productType: 'Accessories' };
    if (has(/\b(shawl|dupatta)\b/, n)) return { category: 'Dupattas & Shawls', productType: 'Accessories' };
    if (has(/\bbelts?\b/, n)) return { category: 'Belts & Small Accessories', productType: 'Accessories' };
    return { exclude: 'accessory type with no matching Stitchly category' };
  }
  return { exclude: `unknown Sapphire section "${col}"` };
};

const SUMMER = /\b(lawn|cotton|voile|cambric|linen|chambray|muslin|mulmul|swiss)\b/i;
const WINTER = /\b(khaddar|khaddi|velvet|wool|woollen|karandi|marina|fleece|corduroy|tweed|dhanak|pashmina|cashmere|acrylic)\b/i;
const seasonsFor = (fabric, name) => {
  const s = `${fabric || ''} ${name}`;
  if (WINTER.test(s)) return ['Winter'];
  if (SUMMER.test(s)) return ['Summer'];
  return [];
};
const stockFor = (r) => (r.sizes.length ? Math.min(25, 5 * r.availableSizes.length) : 5);

const buildDescription = (r) => {
  const facts = [r.colour && `Colour: ${r.colour}`, r.fabric && `Fabric: ${r.fabric}`].filter(Boolean).join('\n');
  let body = (r.description || '').trim();
  const head = 'Brand: Sapphire\n\n';
  const tail = `\n\n${STOCK_NOTE}`;
  const room = 3000 - head.length - tail.length - (facts ? facts.length + 2 : 0);
  if (body.length > room) body = body.slice(0, room - 1).replace(/\s+\S*$/, '') + '…';
  return `${head}${[body, facts].filter(Boolean).join('\n\n')}${tail}`;
};

// ---------- plan ----------
const buildPlan = (research, cats) => {
  const proposed = []; const excluded = []; const seen = new Set(); const seenContent = new Map();
  for (const r of research) {
    const why = (reason) => excluded.push({ handle: r.handle, name: r.name, productUrl: r.productUrl, sapphireSection: r.sitemapCollection, reason });
    if (seen.has(r.handle)) { why('duplicate product id'); continue; }
    seen.add(r.handle);
    const m = mapProduct(r);
    if (m.exclude) { why(m.exclude); continue; }
    if (!r.inStock) { why('sold out on Sapphire (no size in stock)'); continue; }
    if (!r.images.length) { why('no product photos on its Sapphire page'); continue; }
    if (!(r.price > 0)) { why('no price on its Sapphire page'); continue; }
    if (r.name.length > 120) { why('name longer than 120 characters'); continue; }
    // Same photos as an already planned product = the same item listed twice
    const key = r.images[0].url.replace(/\?.*$/, '').replace(/\/dw[0-9a-f]{8}\//, '/');
    if (seenContent.has(key)) { why(`duplicate of ${seenContent.get(key)} (same photos)`); continue; }
    seenContent.set(key, r.handle);
    const cat = cats.get(m.category);
    if (!cat && !NEW_CATEGORIES.some((c) => c.name === m.category)) { why(`Stitchly category "${m.category}" not found`); continue; }
    const doc = {
      name: r.name.trim(),
      description: buildDescription(r),
      price: r.originalPrice || r.price,
      salePrice: r.originalPrice ? r.price : null,
      category: cat ? String(cat._id) : null,
      categoryName: m.category,
      categoryPath: `${cat?.parentName || NEW_CATEGORIES.find((c) => c.name === m.category)?.parent} > ${m.category}`,
      images: [`${PLACEHOLDER_URL}/${r.handle}.svg`],
      occasions: [],
      seasons: seasonsFor(r.fabric, r.name),
      styles: m.style ? [m.style] : [],
      sizes: r.availableSizes,
      colors: r.colour ? [r.colour] : [],
      fabric: (r.fabric || '').slice(0, 60),
      stock: stockFor(r),
      productType: m.productType,
      isFeatured: false,
      isNewArrival: false,
      isActive: true,
      isDemo: true,
    };
    proposed.push({
      source: { sapphireId: r.id, handle: r.handle, sku: r.sku, productUrl: r.productUrl, checkedAt: r.checkedAt, exactName: r.name, sapphireSection: r.sitemapCollection, sapphireCategory: r.sapphireCategory, photos: r.images.length },
      doc,
      derived: { stock: 'demo rule (Sapphire publishes no stock numbers): 5 per in-stock size, max 25', seasons: doc.seasons.length ? 'from the published fabric' : 'none (fabric gives no season)', styles: 'from the Stitchly category', sizes: 'Sapphire sizes currently in stock' },
    });
  }
  return { proposed, excluded };
};

// Beechtree FLOW fusion pieces with traditional (desi) embroidery: Western Wear -> Eastern Wear
const RECATEGORISE = [
  { name: 'EMBROIDERED POLY CREPE TUNIC(FLOW)', to: 'Kurtas & Shirts', why: 'kurta-length embroidered tunic worn over trousers (eastern)' },
  { name: 'EMBROIDERED TOP', to: 'Kurtas & Shirts', why: 'short kurta with traditional floral embroidery (eastern)' },
  { name: 'BASIC TWILL DRESS (FLOW)', to: 'Kurtas & Shirts', why: 'Beechtree describes it as a long-length tunic, worn over trousers (eastern)' },
  { name: '2 PIECE EMBROIDERED TWO WAY SLUB SUIT (FLOW)', to: 'Co-ord Sets', why: 'embroidered 2-piece kurta set (eastern co-ord)' },
  { name: '2 PIECE EMBROIDERED JACQUARD SUIT (FLOW)', to: 'Co-ord Sets', why: 'Beechtree calls it a fusion top with embroidered placket (eastern co-ord)' },
  { name: '2 PIECE EMBROIDERED POLY CREPE SUIT (FLOW)', to: 'Co-ord Sets', why: 'embroidered 2-piece with hand work (eastern co-ord)' },
  { name: 'EMBROIDERED POLY CREPE SUIT (FLOW)', to: 'Co-ord Sets', why: 'embroidered shirt with embroidered pants (eastern co-ord)' },
  { name: 'EMBROIDERED CO-ORD SET', to: 'Co-ord Sets', why: 'embroidered top with hand work, paired with pants (eastern co-ord)' },
];

// ---------- database backup (EJSON, every collection; refuses to overwrite) ----------
const backupDatabase = async (db, dir) => {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const { name } of await db.listCollections().toArray()) {
    const docs = await db.collection(name).find().toArray();
    fs.writeFileSync(path.join(dir, `${name}.ejson`), mongoose.mongo.BSON.EJSON.stringify(docs, { relaxed: false }), { flag: 'wx' });
    out[name] = docs.length;
  }
  // verify: every file parses back to the same number of documents
  for (const [name, n] of Object.entries(out)) {
    const back = mongoose.mongo.BSON.EJSON.parse(fs.readFileSync(path.join(dir, `${name}.ejson`), 'utf8'));
    if (back.length !== n) throw new Error(`backup check failed for ${name}`);
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ createdAt: new Date().toISOString(), collections: out }, null, 2), { flag: 'wx' });
  return out;
};

const escapeXml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const placeholderSvg = (name) => `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000"><rect width="800" height="1000" fill="#f1e8dc"/><text x="400" y="470" text-anchor="middle" font-family="Georgia,serif" font-size="44" fill="#6b422f">Stitchly</text><text x="400" y="530" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" fill="#6a574a">${escapeXml(name.slice(0, 48))}</text><text x="400" y="570" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" fill="#8b6955">photo being added</text></svg>`;

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
let exitCode = 0;
try {
  const allCats = await Category.find().lean();
  const byId = new Map(allCats.map((c) => [String(c._id), c]));
  const cats = new Map(allCats.filter((c) => c.parentCategory).map((c) => [c.name, { ...c, parentName: byId.get(String(c.parentCategory))?.name }]));
  const parents = new Map(allCats.filter((c) => !c.parentCategory).map((c) => [c.name, c]));

  if (MODE === 'dry-run' || MODE === 'apply') {
    const research = readJson(RESEARCH, []);
    if (!research.length) throw new Error(`no research data in ${rel(RESEARCH)} — run scripts/researchSapphire.js first`);
    const { proposed, excluded } = buildPlan(research, cats);

    // existing catalogue
    const existing = await Product.find().select('name description images category isActive').lean();
    const already = new Set(existing.filter((p) => /^Brand: Sapphire/.test(p.description)).map((p) => p.name));
    const recats = RECATEGORISE.map((r) => {
      const p = existing.find((e) => e.name === r.name && /Beechtree/.test(e.description));
      return { ...r, productId: p ? String(p._id) : null, from: p ? byId.get(String(p.category))?.name : null };
    });
    const placeholderOnly = existing.filter((p) => p.isActive && p.images.length && p.images.every((u) => /\.svg$/i.test(u)) && !/^Brand: (Sapphire|Beechtree)/.test(p.description));
    const counts = {};
    for (const x of proposed) counts[x.doc.categoryPath] = (counts[x.doc.categoryPath] || 0) + 1;
    const reasons = {};
    for (const e of excluded) reasons[e.reason.replace(/duplicate of .*/, 'duplicate (same photos)')] = (reasons[e.reason.replace(/duplicate of .*/, 'duplicate (same photos)')] || 0) + 1;

    const plan = {
      preparedAt: new Date().toISOString(), mode: MODE, researchRecords: research.length,
      summary: { toImport: proposed.length, excluded: excluded.length, excludedByReason: reasons, perCategory: counts, photosRecorded: proposed.reduce((a, x) => a + Math.min(6, x.source.photos), 0), newCategories: NEW_CATEGORIES.filter((c) => !cats.has(c.name) && proposed.some((x) => x.doc.categoryName === c.name)).map((c) => `${c.parent} > ${c.name}`), recategorise: recats.length, hidePlaceholderProducts: placeholderOnly.length, alreadyImported: already.size },
      newCategories: NEW_CATEGORIES, proposed, excluded,
      corrections: { recategorise: recats, hide: placeholderOnly.map((p) => ({ productId: String(p._id), name: p.name, category: byId.get(String(p.category))?.name, reason: 'only a Stitchly placeholder drawing; no real photo of this product exists' })) },
    };
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1));
    fs.writeFileSync(path.join(OUT, 'IMPORT-PLAN.md'), [
      `# Sapphire import plan (${MODE})`, '', `Prepared ${plan.preparedAt} from ${research.length} Sapphire product pages.`, '',
      `- To import: **${proposed.length}** products (${plan.summary.photosRecorded} photos to download, max 6 each)`,
      `- Not imported: **${excluded.length}** — ${Object.entries(reasons).map(([k, v]) => `${k}: ${v}`).join('; ')}`,
      `- New subcategories: ${plan.summary.newCategories.join(', ') || 'none'}`,
      `- Beechtree pieces moved to Eastern Wear: ${recats.filter((r) => r.productId).length}`,
      `- Placeholder-only Stitchly demo products to hide: ${placeholderOnly.length}`, '',
      '## Products per subcategory', '', '| Subcategory | Products |', '|---|---|', ...Object.entries(counts).sort().map(([k, v]) => `| ${k} | ${v} |`), '',
      '## Recategorised', '', '| Product | From | To | Why |', '|---|---|---|---|', ...recats.map((r) => `| ${r.name} | ${r.from || 'not found'} | ${r.to} | ${r.why} |`), '',
      '## Hidden (placeholder only)', '', ...placeholderOnly.map((p) => `- ${p.name} (${byId.get(String(p.category))?.name})`), '',
      '## Not imported', '', '| Product | Section | Reason | Page |', '|---|---|---|---|', ...excluded.map((e) => `| ${e.name} | ${e.sapphireSection} | ${e.reason} | ${e.productUrl} |`), '',
    ].join('\n'));
    console.log(JSON.stringify(plan.summary, null, 1));
    if (already.size && MODE === 'apply') throw new Error(`${already.size} Sapphire products are already in MongoDB — run --undo first or import is done`);

    if (MODE === 'apply') {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = path.join(OUT, 'backup', `pre-import-${ts}`);
      const backedUp = await backupDatabase(db, backupDir);
      console.log(`Backup: ${rel(backupDir)} (${Object.entries(backedUp).map(([k, v]) => `${k} ${v}`).join(', ')})`);
      const log = { appliedAt: new Date().toISOString(), backup: rel(backupDir), createdCategories: [], insertedProducts: [], recategorised: [], hidden: [], placeholders: [] };
      const fingerprint = async () => {
        const h = {};
        for (const c of ['users', 'orders', 'carts', 'wishlistitems', 'reviews']) h[c] = crypto.createHash('sha256').update(JSON.stringify(await db.collection(c).find().sort({ _id: 1 }).toArray())).digest('hex');
        return h;
      };
      const customerBefore = await fingerprint();
      try {
        const used = new Set(proposed.map((x) => x.doc.categoryName));
        for (const c of NEW_CATEGORIES) {
          if (cats.has(c.name) || !used.has(c.name)) continue;
          const parent = parents.get(c.parent);
          if (!parent) throw new Error(`parent category ${c.parent} not found`);
          const doc = await Category.create({ name: c.name, description: c.description, parentCategory: parent._id, isActive: true });
          log.createdCategories.push(String(doc._id));
          cats.set(c.name, { ...doc.toObject(), parentName: c.parent });
        }
        fs.mkdirSync(PLACEHOLDER_DIR, { recursive: true });
        for (const x of proposed) {
          const file = path.join(PLACEHOLDER_DIR, `${x.source.handle}.svg`);
          if (!fs.existsSync(file)) { fs.writeFileSync(file, placeholderSvg(x.doc.name)); log.placeholders.push(rel(file)); }
          const { categoryName, categoryPath, ...doc } = x.doc;
          doc.category = cats.get(categoryName)._id;
          const created = await Product.create(doc);
          log.insertedProducts.push({ id: String(created._id), handle: x.source.handle, name: created.name });
        }
        for (const r of recats.filter((r) => r.productId)) {
          const to = cats.get(r.to);
          const before = await Product.findById(r.productId).select('category').lean();
          await Product.updateOne({ _id: r.productId }, { $set: { category: to._id } });
          log.recategorised.push({ id: r.productId, name: r.name, from: String(before.category), to: String(to._id) });
        }
        for (const p of placeholderOnly) {
          await Product.updateOne({ _id: p._id }, { $set: { isActive: false } });
          log.hidden.push({ id: String(p._id), name: p.name, wasActive: true });
        }
        const customerAfter = await fingerprint();
        if (JSON.stringify(customerAfter) !== JSON.stringify(customerBefore)) throw new Error('customer data changed during the run');
        fs.writeFileSync(LOG, JSON.stringify(log, null, 1));
        console.log(`Applied: ${log.insertedProducts.length} products inserted, ${log.createdCategories.length} subcategories created, ${log.recategorised.length} recategorised, ${log.hidden.length} hidden. Log: ${rel(LOG)}`);
      } catch (err) {
        console.error(`FAILED: ${err.message} — rolling back`);
        await Product.deleteMany({ _id: { $in: log.insertedProducts.map((p) => p.id) } });
        for (const r of log.recategorised) await Product.updateOne({ _id: r.id }, { $set: { category: new mongoose.Types.ObjectId(r.from) } });
        for (const h of log.hidden) await Product.updateOne({ _id: h.id }, { $set: { isActive: true } });
        await Category.deleteMany({ _id: { $in: log.createdCategories } });
        for (const f of log.placeholders) fs.rmSync(path.join(SERVER, f), { force: true });
        exitCode = 1;
      }
    }
  }

  if (MODE === 'finalize') {
    const log = readJson(LOG, null);
    if (!log) throw new Error('no import log — run --apply first');
    const ids = log.insertedProducts.map((p) => p.id);
    const prods = await Product.find({ _id: { $in: ids } }).select('name images category isFeatured isNewArrival isActive').lean();
    const research = new Map(readJson(RESEARCH, []).map((r) => [r.handle, r]));
    const handleOf = new Map(log.insertedProducts.map((p) => [p.id, p.handle]));
    log.finalize = { at: new Date().toISOString(), hiddenNoPhotos: [], featured: [], newArrivals: [], covers: [], hiddenCategories: [] };

    // 1) still on the placeholder -> hide (never show a placeholder instead of the product's own photo)
    for (const p of prods.filter((p) => p.images.some((u) => u.startsWith(`${PLACEHOLDER_URL}/`)))) {
      await Product.updateOne({ _id: p._id }, { $set: { isActive: false } });
      log.finalize.hiddenNoPhotos.push({ id: String(p._id), name: p.name });
    }
    const live = prods.filter((p) => !p.images.some((u) => u.startsWith(`${PLACEHOLDER_URL}/`)));
    // 2) Featured = products Sapphire links from its own homepage
    const home = new Set((readJson(HOMEPAGE, { productIds: [] }).productIds || []).map((s) => s.toLowerCase()));
    for (const p of live) if (home.has(handleOf.get(String(p._id)))) {
      await Product.updateOne({ _id: p._id }, { $set: { isFeatured: true } });
      log.finalize.featured.push({ id: String(p._id), name: p.name, before: p.isFeatured });
    }
    // 3) New Arrivals = the newest upload month in Sapphire's own image folders (images/<Mon><YY>/...)
    const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const monthOf = (h) => {
      const m = research.get(h)?.images[0]?.url.match(/\/images\/([A-Za-z]{3})[A-Za-z]*(\d{2})\//);
      return m && MONTHS.includes(m[1].toLowerCase()) ? Number(m[2]) * 12 + MONTHS.indexOf(m[1].toLowerCase()) : null;
    };
    const dated = live.map((p) => ({ p, month: monthOf(handleOf.get(String(p._id))) })).filter((x) => x.month != null).sort((a, b) => b.month - a.month);
    const newest = [];
    for (const x of dated) { if (newest.length >= 24 && x.month < newest.at(-1).month) break; newest.push(x); }
    for (const { p } of newest) {
      await Product.updateOne({ _id: p._id }, { $set: { isNewArrival: true } });
      log.finalize.newArrivals.push({ id: String(p._id), name: p.name, before: p.isNewArrival });
    }
    // 4) Cover photo for the new subcategories (one of their own Sapphire product photos)
    for (const cid of log.createdCategories) {
      const cat = await Category.findById(cid).lean();
      if (!cat || cat.image) continue;
      const first = await Product.findOne({ category: cid, isActive: true, images: { $not: { $size: 0 } } }).sort({ isFeatured: -1, createdAt: 1 }).lean();
      if (!first) continue;
      const src = path.join(UPLOADS_ROOT, first.images[0].replace(new RegExp(`^${UPLOADS_URL}/`), ''));
      if (!fs.existsSync(src)) continue;
      const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(src)}`;
      fs.mkdirSync(path.join(UPLOADS_ROOT, 'categories'), { recursive: true });
      fs.copyFileSync(src, path.join(UPLOADS_ROOT, 'categories', name), fs.constants.COPYFILE_EXCL);
      await Category.updateOne({ _id: cid }, { $set: { image: `${UPLOADS_URL}/categories/${name}` } });
      log.finalize.covers.push({ category: cat.name, image: `${UPLOADS_URL}/categories/${name}`, from: first.name });
    }
    // 5) Subcategories left with no active product are hidden (an empty listing helps nobody)
    for (const c of await Category.find({ parentCategory: { $ne: null }, isActive: true }).lean()) {
      if (await Product.countDocuments({ category: c._id, isActive: true })) continue;
      await Category.updateOne({ _id: c._id }, { $set: { isActive: false } });
      log.finalize.hiddenCategories.push({ id: String(c._id), name: c.name, reason: 'no active products (no authorised photos for its products; Sapphire sells none of this type)' });
    }
    fs.writeFileSync(LOG, JSON.stringify(log, null, 1));
    console.log(JSON.stringify({ hiddenNoPhotos: log.finalize.hiddenNoPhotos.length, featured: log.finalize.featured.length, newArrivals: log.finalize.newArrivals.length, covers: log.finalize.covers, hiddenCategories: log.finalize.hiddenCategories.map((c) => c.name) }, null, 1));
  }

  if (MODE === 'undo') {
    const log = readJson(LOG, null);
    if (!log) throw new Error('no import log to undo');
    const ids = log.insertedProducts.map((p) => p.id);
    const used = new Set();
    for (const c of await db.collection('carts').find().toArray()) for (const i of c.items || []) used.add(String(i.product));
    for (const w of await db.collection('wishlistitems').find().toArray()) used.add(String(w.product));
    for (const o of await db.collection('orders').find().toArray()) for (const i of o.items || []) used.add(String(i.product));
    const keep = ids.filter((id) => used.has(id));
    // seeded photo files of the imported products
    const seeded = readJson(SEED_LOG, { products: [] }).products.filter((p) => ids.includes(p.id));
    const remove = ids.filter((id) => !used.has(id));
    for (const p of seeded.filter((s) => remove.includes(s.id))) for (const f of p.images) fs.rmSync(path.join(UPLOADS_ROOT, f.seededAs.replace(new RegExp(`^${UPLOADS_URL}/`), '')), { force: true });
    await Product.deleteMany({ _id: { $in: remove } });
    if (keep.length) await Product.updateMany({ _id: { $in: keep } }, { $set: { isActive: false } });
    for (const r of log.recategorised) await Product.updateOne({ _id: r.id }, { $set: { category: new mongoose.Types.ObjectId(r.from) } });
    for (const h of log.hidden) await Product.updateOne({ _id: h.id }, { $set: { isActive: true } });
    for (const c of log.finalize?.hiddenCategories || []) await Category.updateOne({ _id: c.id }, { $set: { isActive: true } });
    for (const cid of log.createdCategories) if (!(await Product.countDocuments({ category: cid }))) await Category.deleteOne({ _id: cid });
    for (const c of log.finalize?.covers || []) fs.rmSync(path.join(UPLOADS_ROOT, c.image.replace(new RegExp(`^${UPLOADS_URL}/`), '')), { force: true });
    for (const f of log.placeholders) fs.rmSync(path.join(SERVER, f), { force: true });
    fs.renameSync(LOG, LOG.replace(/\.json$/, `.undone-${Date.now()}.json`));
    console.log(`Undone: ${remove.length} products deleted, ${keep.length} kept hidden (referenced by a cart, wishlist or order), corrections restored.`);
  }
} finally {
  await mongoose.disconnect();
}
process.exitCode = exitCode;
