/*
 * Product import from catalogue-import/products.csv.
 *
 *   cd server
 *   node scripts/importProducts.js                                  (DRY RUN: checks catalogue-import/products.csv)
 *   node scripts/importProducts.js --file catalogue-import/products-example.csv
 *   node scripts/importProducts.js --file <csv> --images <folder>   (images folder, default catalogue-import/images)
 *   node scripts/importProducts.js --apply           (import real products: isDemo false)
 *   node scripts/importProducts.js --apply --demo    (import demo products: isDemo true)
 *
 * Without --apply it only READS the CSV, the image files and MongoDB and prints a report.
 *
 * With --apply it first runs exactly the same checks. If there is any error, nothing is imported. Then it:
 *   1. copies every image into uploads/products/ under a new random name (same rule as an admin upload)
 *      and checks each copy byte for byte;
 *   2. inserts the new products (isActive true, isDemo per --demo). Existing products are never updated
 *      or deleted, and no other collection is touched;
 *   3. checks that every inserted product and image is really there.
 * If any step fails, it removes ONLY what this run created (its own new products and copied images)
 * and reports the problem. A record of the run is written to catalogue-import/last-import.json.
 *
 * Exit code: 0 = no errors, 1 = errors found (or the file could not be read, or the import was rolled back).
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_SIZE_MB, MAX_PRODUCT_IMAGES, UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';
import { PRODUCT_OCCASIONS, PRODUCT_SEASONS, PRODUCT_STYLES } from '../config/productAttributes.js';

// Never build indexes or create collections just because models are loaded
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
const { default: Category } = await import('../models/Category.js');
const { default: Product, PRODUCT_TYPES } = await import('../models/Product.js');

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? path.resolve(process.cwd(), process.argv[i + 1]) : fallback;
};
const CSV_FILE = arg('--file', path.join(SERVER, 'catalogue-import', 'products.csv'));
const IMAGES_DIR = arg('--images', path.join(SERVER, 'catalogue-import', 'images'));

export const COLUMNS = ['productName', 'description', 'parentCategory', 'subcategory', 'productType', 'price', 'salePrice', 'colours', 'fabric', 'sizes', 'stock', 'occasions', 'seasons', 'styles', 'imageFiles', 'isFeatured', 'isNewArrival'];
const TARGETS = { 'Eastern Wear': 25, 'Western Wear': 10, Accessories: 10 };
// Product type each main category normally uses (a different one is allowed, but flagged)
const EXPECTED_TYPES = {
  'Eastern Wear': ['Clothing'],
  'Western Wear': ['Clothing'],
  Jewellery: ['Jewelry'],
  'Handbags & Clutches': ['Bags'],
  'Footwear & Khussa': ['Footwear'],
  'Dupattas & Shawls': ['Accessories', 'Clothing'],
  Scarves: ['Accessories'],
};
const LIST_SEPARATOR = '|';
const EXT_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

const APPLY = process.argv.includes('--apply');
const DEMO = process.argv.includes('--demo');
const LOG_FILE = path.join(SERVER, 'catalogue-import', 'last-import.json');

// ---------- CSV (RFC 4180: quotes, commas and line breaks inside quotes, UTF-8 BOM from Excel) ----------
export const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // drop the UTF-8 byte-order mark Excel adds
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return { rows: rows.filter((r) => r.some((c) => c.trim() !== '')), unclosedQuote: quoted };
};

// ---------- Image checks (same rules as the admin upload: JPEG/PNG/WebP, real file signature, size limit) ----------
const SIGNATURES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

// Width/height from the file header, without any image library
export const imageSize = (b, type) => {
  try {
    if (type === 'image/png') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (type === 'image/webp') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        }
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch {
    /* fall through */
  }
  return null;
};

// ---------- Helpers ----------
const list = (value) => String(value || '').split(LIST_SEPARATOR).map((s) => s.trim()).filter(Boolean);
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const slugify = (s) => norm(s).normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const wholeNumber = (text) => (/^\d+$/.test(String(text).replace(/,/g, '').trim()) ? Number(String(text).replace(/,/g, '')) : NaN);
const BOOLEANS = { true: true, yes: true, '1': true, false: false, no: false, '0': false, '': false };
const matchEnum = (values, allowed) => values.map((v) => ({ v, match: allowed.find((a) => a.toLowerCase() === v.toLowerCase()) }));
const isEmptySlot = (r) => ['productName', 'description', 'price', 'colours', 'sizes', 'stock', 'imageFiles'].every((c) => !String(r[c] || '').trim());

// ---------- Main ----------
const report = { errors: 0, warnings: 0 };
const say = (kind, where, message) => {
  report[kind === 'ERROR' ? 'errors' : 'warnings'] += 1;
  console.log(`  ${kind === 'ERROR' ? '✖ ERROR  ' : '! warning'}  ${where}: ${message}`);
};

const run = async () => {
  console.log(APPLY
    ? `Stitchly product import — APPLY (${DEMO ? 'demo products, isDemo: true' : 'real products, isDemo: false'}): checks first, imports only if there are no errors`
    : 'Stitchly product import — DRY RUN (nothing is written to MongoDB, no files are changed)');
  console.log(`  CSV:    ${path.relative(process.cwd(), CSV_FILE) || CSV_FILE}`);
  console.log(`  Images: ${path.relative(process.cwd(), IMAGES_DIR) || IMAGES_DIR}\n`);

  if (!fs.existsSync(CSV_FILE)) {
    console.log(`✖ CSV file not found. Copy catalogue-import/products-template.csv to products.csv and fill it in.`);
    return 1;
  }
  const { rows, unclosedQuote } = parseCsv(fs.readFileSync(CSV_FILE, 'utf8'));
  if (unclosedQuote) say('ERROR', 'CSV', 'a quote (") is not closed — the file is damaged or a cell contains an unmatched quote');
  const [header = [], ...data] = rows;
  const head = header.map((h) => h.trim());
  if (head.length === 1 && head[0].includes(';')) {
    console.log('✖ The CSV uses ";" instead of ",". In Excel choose "Save as → CSV UTF-8 (Comma delimited)".');
    return 1;
  }
  const missing = COLUMNS.filter((c) => !head.includes(c));
  const extra = head.filter((c) => !COLUMNS.includes(c));
  if (missing.length) {
    console.log(`✖ Missing columns: ${missing.join(', ')}\n  Expected exactly: ${COLUMNS.join(', ')}`);
    return 1;
  }
  if (extra.length) say('WARNING', 'CSV', `unknown column(s) ignored: ${extra.join(', ')}`);

  await mongoose.connect(process.env.MONGO_URI);
  // READ-ONLY queries
  const categories = await Category.find().select('name parentCategory isActive').lean();
  const existingProducts = await Product.find().select('name isDemo').lean();
  const existingNames = new Map(existingProducts.map((p) => [norm(p.name), p]));
  const byName = new Map(categories.map((c) => [norm(c.name), c]));

  const seenNames = new Map();
  const seenImages = new Map();
  const seenHashes = new Map();
  const counts = {};
  let filled = 0;
  let emptySlots = 0;
  let rowsOk = 0;
  const notWebp = new Set();
  const prepared = []; // rows that passed every check: { doc, sources } (used only with --apply)

  for (const [index, cells] of data.entries()) {
    const line = index + 2; // spreadsheet row number (row 1 = header)
    const r = Object.fromEntries(head.map((h, i) => [h, (cells[i] ?? '').trim()]));
    const where = `row ${line}${r.productName ? ` "${r.productName.slice(0, 50)}"` : ''}`;
    if (cells.length > head.length && cells.slice(head.length).some((c) => c.trim())) {
      say('ERROR', where, `has ${cells.length} cells but the header has ${head.length} — check for an unquoted comma`);
    }
    if (isEmptySlot(r)) {
      emptySlots += 1;
      continue; // template slot not filled in yet
    }
    filled += 1;
    const before = report.errors;
    const err = (m) => say('ERROR', where, m);
    const warn = (m) => say('WARNING', where, m);

    // Name
    const name = r.productName.replace(/\s+/g, ' ');
    if (!name) err('productName is required');
    else if (name.length < 2 || name.length > 120) err('productName must be 2–120 characters');
    if (/^example\b/i.test(name) || /not a real product/i.test(name)) err('this is the EXAMPLE row — replace it with a real product or delete it');
    if (name) {
      const key = norm(name);
      if (seenNames.has(key)) err(`duplicate product name — same as row ${seenNames.get(key)}`);
      else seenNames.set(key, line);
      const inDb = existingNames.get(key);
      if (inDb) err(`a product called "${inDb.name}" already exists in the shop${inDb.isDemo ? ' (demo product)' : ''} — rename it or remove the row`);
    }

    // Description
    if (!r.description) err('description is required (what it is, what is included, fabric/embroidery details)');
    else if (r.description.length > 3000) err('description cannot exceed 3000 characters');
    else if (r.description.length < 60) warn(`description is short (${r.description.length} characters) — 150–400 is recommended`);

    // Category
    const parent = byName.get(norm(r.parentCategory));
    const sub = byName.get(norm(r.subcategory));
    if (!r.parentCategory) err('parentCategory is required');
    else if (!parent) err(`parentCategory "${r.parentCategory}" does not exist`);
    else if (parent.parentCategory) err(`"${parent.name}" is a subcategory, not a main category`);
    else if (!parent.isActive) err(`main category "${parent.name}" is inactive`);
    if (!r.subcategory) err('subcategory is required');
    else if (!sub) err(`subcategory "${r.subcategory}" does not exist (new categories need approval first)`);
    else if (!sub.isActive) err(`subcategory "${sub.name}" is inactive (retired)`);
    else if (parent && String(sub.parentCategory) !== String(parent._id)) err(`"${sub.name}" is not under "${parent.name}"`);
    if (parent && !parent.parentCategory) counts[parent.name] = (counts[parent.name] || 0) + 1;

    // Product type
    if (!PRODUCT_TYPES.includes(r.productType)) err(`productType must be one of: ${PRODUCT_TYPES.join(', ')}`);
    else {
      const expected = EXPECTED_TYPES[sub?.name] || EXPECTED_TYPES[parent?.name];
      if (expected && !expected.includes(r.productType)) warn(`productType "${r.productType}" is unusual for ${sub?.name || parent?.name} (expected ${expected.join(' or ')})`);
    }

    // Price
    const price = wholeNumber(r.price);
    if (!r.price) err('price is required');
    else if (!Number.isFinite(price)) err(`price "${r.price}" must be a whole number of rupees (no "Rs", no decimals)`);
    else if (price <= 0) err('price must be greater than 0');
    else if (price > 10000000) err('price is unrealistically high');
    if (r.salePrice) {
      const sale = wholeNumber(r.salePrice);
      if (!Number.isFinite(sale)) err(`salePrice "${r.salePrice}" must be a whole number (or leave it empty)`);
      else if (sale <= 0) err('salePrice must be greater than 0 (leave empty for no sale)');
      else if (Number.isFinite(price) && sale >= price) err(`salePrice (${sale}) must be lower than price (${price})`);
    }

    // Stock
    const stock = wholeNumber(r.stock);
    if (r.stock === '') err('stock is required (0 is allowed)');
    else if (!Number.isFinite(stock)) err(`stock "${r.stock}" must be a whole number, 0 or more`);

    // Variants
    const colours = list(r.colours);
    const sizes = list(r.sizes);
    if (!colours.length) err('at least one colour is required');
    if (colours.length > 20 || colours.some((c) => c.length > 30)) err('up to 20 colours, each 30 characters or fewer');
    if (!sizes.length) err('at least one size is required (use "Free Size" or "One Size" when there is no size)');
    if (sizes.length > 20 || sizes.some((s) => s.length > 30)) err('up to 20 sizes, each 30 characters or fewer');
    if (new Set(colours.map(norm)).size !== colours.length) warn('a colour is listed twice');
    if (new Set(sizes.map(norm)).size !== sizes.length) warn('a size is listed twice');
    if (r.fabric.length > 60) err('fabric cannot exceed 60 characters');
    if (!r.fabric && r.productType === 'Clothing') warn('fabric is empty — the AI Stylist uses it to match the weather');

    // Tags
    for (const [col, allowed, label] of [['occasions', PRODUCT_OCCASIONS, 'occasion'], ['seasons', PRODUCT_SEASONS, 'season'], ['styles', PRODUCT_STYLES, 'style']]) {
      const values = list(r[col]);
      const unknown = matchEnum(values, allowed).filter((x) => !x.match).map((x) => x.v);
      if (unknown.length) err(`unknown ${label}(s): ${unknown.join(', ')} — allowed: ${allowed.join(', ')}`);
      if (!values.length) warn(`${col} is empty — tags power collections and help the AI Stylist`);
    }

    // Flags
    for (const col of ['isFeatured', 'isNewArrival']) {
      if (!(norm(r[col]) in BOOLEANS)) err(`${col} must be true or false`);
    }

    // Images
    const files = list(r.imageFiles);
    if (!files.length) err(`at least one image is required (the first one is the cover)`);
    if (files.length > MAX_PRODUCT_IMAGES) err(`at most ${MAX_PRODUCT_IMAGES} images per product (${files.length} listed)`);
    const expectedFolder = slugify(name);
    let folderWarned = false;
    files.slice(0, MAX_PRODUCT_IMAGES + 2).forEach((file, i) => {
      const label = `image ${i + 1}${i === 0 ? ' (cover)' : ''} "${file}"`;
      if (file.includes('\\')) return err(`${label}: use "/" between folder and file name`);
      if (path.isAbsolute(file) || file.split('/').includes('..')) return err(`${label}: must be a path inside the images folder`);
      const absolute = path.resolve(IMAGES_DIR, file);
      if (!absolute.startsWith(path.resolve(IMAGES_DIR) + path.sep)) return err(`${label}: must be inside the images folder`);
      const ext = path.extname(file).toLowerCase();
      const type = EXT_TYPES[ext];
      if (!type) return err(`${label}: only ${Object.values(ALLOWED_IMAGE_TYPES).join(', ')} files are accepted`);
      if (expectedFolder && path.posix.dirname(file) !== expectedFolder && !folderWarned) {
        folderWarned = true;
        warn(`images should be in the folder "${expectedFolder}/" (matches the product name), found "${path.posix.dirname(file)}/"`);
      }
      const reuse = seenImages.get(file.toLowerCase());
      if (reuse) warn(`${label}: the same file is also used by row ${reuse}`);
      else seenImages.set(file.toLowerCase(), line);
      if (!fs.existsSync(absolute)) return err(`${label}: file not found`);
      const stat = fs.statSync(absolute);
      if (!stat.isFile()) return err(`${label}: is not a file`);
      if (stat.size === 0) return err(`${label}: file is empty`);
      if (stat.size > MAX_IMAGE_SIZE_MB * 1024 * 1024) err(`${label}: ${(stat.size / 1048576).toFixed(1)} MB — the shop accepts at most ${MAX_IMAGE_SIZE_MB} MB per image (resize/compress it)`);
      const buffer = fs.readFileSync(absolute);
      if (!SIGNATURES[type](buffer)) return err(`${label}: is not a real ${type.split('/')[1].toUpperCase()} image (renamed or damaged file)`);
      const size = imageSize(buffer, type);
      if (!size?.width || !size?.height) err(`${label}: image size could not be read (damaged file?)`);
      else {
        if (Math.min(size.width, size.height) < 800) warn(`${label}: ${size.width}×${size.height} px is small — 1200 px or more on the short side looks sharp`);
        const ratio = size.height / size.width;
        if (ratio < 1.1 || ratio > 1.6) warn(`${label}: ${size.width}×${size.height} px — product photos look best in portrait 4:5 (e.g. 1200×1500)`);
      }
      if (type !== 'image/webp') notWebp.add(file);
      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      const same = seenHashes.get(hash);
      if (same && same.line !== line) warn(`${label}: identical picture to "${same.file}" (row ${same.line})`);
      else if (!same) seenHashes.set(hash, { line, file });
    });

    // Final check against the real product schema (validation only — nothing is saved here)
    if (report.errors === before) {
      const doc = new Product({
        name, description: r.description, category: sub._id, productType: r.productType, price,
        salePrice: r.salePrice ? wholeNumber(r.salePrice) : null, stock, colors: colours, sizes, fabric: r.fabric,
        occasions: matchEnum(list(r.occasions), PRODUCT_OCCASIONS).map((x) => x.match),
        seasons: matchEnum(list(r.seasons), PRODUCT_SEASONS).map((x) => x.match),
        styles: matchEnum(list(r.styles), PRODUCT_STYLES).map((x) => x.match),
        images: files.map((f, i) => `${UPLOADS_URL}/products/check-${i}${path.extname(f).toLowerCase()}`),
        isFeatured: BOOLEANS[norm(r.isFeatured)], isNewArrival: BOOLEANS[norm(r.isNewArrival)], isActive: true, isDemo: DEMO,
      });
      try {
        await doc.validate(); // checks only — the document is never saved
        prepared.push({ doc, line, sources: files.map((f) => path.resolve(IMAGES_DIR, f)) });
      } catch (invalid) {
        Object.values(invalid.errors || { x: invalid }).forEach((e) => err(`schema: ${e.message}`));
      }
    }
    if (report.errors === before) rowsOk += 1;
  }

  // Images in the folder that no row uses
  if (fs.existsSync(IMAGES_DIR)) {
    const used = new Set([...seenImages.keys()]);
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const unused = walk(IMAGES_DIR)
      .map((f) => path.relative(IMAGES_DIR, f).split(path.sep).join('/'))
      .filter((f) => EXT_TYPES[path.extname(f).toLowerCase()] && !used.has(f.toLowerCase()));
    if (unused.length) say('WARNING', 'images', `${unused.length} image file(s) not used by any row: ${unused.slice(0, 5).join(', ')}${unused.length > 5 ? ' …' : ''}`);
  }

  console.log('\nSummary');
  console.log(`  rows filled in:        ${filled}   (empty template slots skipped: ${emptySlots})`);
  console.log(`  rows ready to import:  ${rowsOk}`);
  for (const [cat, target] of Object.entries(TARGETS)) console.log(`  ${cat.padEnd(22)} ${String(counts[cat] || 0).padStart(2)} / target ${target}`);
  if (notWebp.size) console.log(`  images not yet WebP:   ${notWebp.size} (accepted as they are; see README about WebP)`);
  console.log(`  errors: ${report.errors}   warnings: ${report.warnings}`);
  if (!APPLY) {
    console.log(report.errors ? '\n✖ Fix the errors above and run the dry run again.' : filled ? '\n✔ No errors. Nothing was imported (dry run only).' : '\nNothing filled in yet.');
    return report.errors ? 1 : 0;
  }
  if (report.errors || !filled || prepared.length !== filled) {
    console.log('\n✖ Import refused: every row must pass the checks first. Nothing was imported.');
    return 1;
  }
  return applyImport(prepared);
};

// ---------- Import (--apply) ----------
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const applyImport = async (rows) => {
  const destDir = path.join(UPLOADS_ROOT, 'products');
  const copied = []; // absolute paths this run created
  const insertedIds = rows.map((r) => r.doc._id); // ids are assigned up front, so a rollback knows exactly what to remove
  const startedAt = new Date();
  let step = 'checking names';
  console.log(`\nImporting ${rows.length} product(s)…`);
  try {
    // Names may have been added since the checks ran: check again right before writing
    const names = rows.map((r) => r.doc.name);
    const clash = await Product.findOne({ name: { $in: names } }).collation({ locale: 'en', strength: 2 }).select('name').lean();
    if (clash) throw new Error(`a product called "${clash.name}" now exists in the shop`);

    step = 'copying images';
    fs.mkdirSync(destDir, { recursive: true });
    for (const row of rows) {
      const urls = [];
      for (const source of row.sources) {
        const fileName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(source).toLowerCase()}`;
        const target = path.join(destDir, fileName);
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL); // never overwrites an existing file
        copied.push(target);
        if (sha256(source) !== sha256(target)) throw new Error(`copy of ${path.basename(source)} does not match the original`);
        urls.push(`${UPLOADS_URL}/products/${fileName}`);
      }
      row.doc.images = urls;
      row.doc.isActive = true;
      row.doc.isDemo = DEMO;
      await row.doc.validate(); // re-run with the real image paths (also refreshes sellingPrice)
    }
    console.log(`  ✔ ${copied.length} image(s) copied to ${path.relative(SERVER, destDir)}${path.sep} and checked`);

    step = 'inserting products';
    await Product.insertMany(rows.map((r) => r.doc), { ordered: true });

    step = 'verifying';
    const saved = await Product.find({ _id: { $in: insertedIds } }).select('name images isDemo isActive').lean();
    if (saved.length !== rows.length) throw new Error(`${saved.length} of ${rows.length} products found after inserting`);
    for (const p of saved) {
      if (p.isDemo !== DEMO || p.isActive !== true) throw new Error(`"${p.name}" has wrong isDemo/isActive`);
      for (const url of p.images) {
        const file = path.join(UPLOADS_ROOT, url.slice(UPLOADS_URL.length + 1));
        if (!fs.existsSync(file)) throw new Error(`"${p.name}": image ${url} is missing on disk`);
      }
    }
    fs.writeFileSync(LOG_FILE, `${JSON.stringify({
      importedAt: startedAt.toISOString(), csv: path.relative(SERVER, CSV_FILE), isDemo: DEMO,
      products: rows.map((r) => ({ id: String(r.doc._id), name: r.doc.name, row: r.line, images: r.doc.images })),
    }, null, 2)}\n`);
    console.log(`  ✔ ${saved.length} product(s) inserted and verified (isDemo: ${DEMO}, isActive: true)`);
    console.log(`  record of this import: ${path.relative(SERVER, LOG_FILE)}`);
    console.log('\n✔ Import complete.');
    return 0;
  } catch (error) {
    console.log(`\n✖ Import failed while ${step}: ${error.message}`);
    console.log('  Rolling back — removing only what this run created…');
    try {
      const { deletedCount } = await Product.deleteMany({ _id: { $in: insertedIds }, createdAt: { $gte: startedAt } });
      console.log(`  removed ${deletedCount} product(s) inserted by this run`);
    } catch (rollbackError) {
      console.log(`  ✖ could not remove inserted products: ${rollbackError.message} — ids: ${insertedIds.join(', ')}`);
    }
    let removed = 0;
    for (const file of copied) {
      try { fs.unlinkSync(file); removed += 1; } catch { /* already gone */ }
    }
    console.log(`  removed ${removed} of ${copied.length} copied image(s)`);
    console.log('  Existing products and all other data were not touched.');
    return 1;
  }
};

run()
  .then((code) => { process.exitCode = code; })
  .catch((error) => { console.error(`✖ ${APPLY ? 'Import' : 'Dry run'} failed:`, error.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
