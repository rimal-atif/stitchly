/*
 * Product photo seeding for the Beechtree demo products (gallery images, authorised sources only).
 *
 *   cd server
 *   node scripts/seedProductImages.js --init       create the staging folders (one per product) + templates
 *   node scripts/seedProductImages.js              DRY RUN: validate and match, write the report, change nothing
 *   node scripts/seedProductImages.js --download   download the recorded Beechtree image URLs, but ONLY for
 *                                                  products covered by an authorisation that allows it
 *   node scripts/seedProductImages.js --apply      seed every product whose photos are authorised and valid
 *   node scripts/seedProductImages.js --check-sources  visit every product page (slowly): confirm the recorded
 *                                                  photos still belong to that product and look for reuse terms
 *   node scripts/seedProductImages.js --auto       the whole process: --check-sources, --download, validation,
 *                                                  mapping and --apply in one run (each step still needs authorisation)
 *
 * Downloads are optimised at the source: for Shopify CDN images a resized copy is requested (width 1600, then
 * 1200 / 1000 if a file would exceed the upload limit), so no image library is needed and quality is kept.
 *
 * Content guard: every run fingerprints the name, description, prices, stock, category, sizes, colours and fabric
 * of all Beechtree products at the start; --apply re-checks them after its update (any difference -> rollback)
 * and the report states whether every description is byte-identical before and after.
 *
 * Staging folder: catalogue-import/beechtree-images/<beechtree-handle>/  (git-ignored)
 *   - Put the photos for one product in its folder (JPG, PNG or WebP). File order = gallery order (first = cover).
 *   - Photos are only used when catalogue-import/beechtree-images/authorizations.json holds an authorisation
 *     that covers the product (who granted it, when, the evidence, and what it allows). Educational use alone
 *     is NOT treated as permission. With no authorisation, nothing is downloaded or seeded.
 *
 * Checks (every run): authorisation, image signature (real JPEG/PNG/WebP), dimensions (short side >= 500 px),
 * size <= the admin upload limit, at most 6 per product, no duplicate files, and product matching: the folder
 * name must be the product's Beechtree handle, the product must be one of the Beechtree demo products in
 * MongoDB, and a downloaded file must come from a URL recorded for THAT product in the research data.
 *
 * --apply: backs up each product's current image list (EJSON) and its placeholder files, copies the photos into
 * uploads/products/ under new random names (same rule as an admin upload, byte-checked), changes ONLY the
 * images field, then verifies every product through the running API (product page data + every image URL).
 * Any failure rolls back that run (image lists restored, copied files removed). Names, prices, descriptions,
 * stock and categories are never touched, and no product is created or deleted.
 *
 * Brands: --brand=beechtree (default) or --brand=sapphire. Each brand has its own staging folder, research file,
 * import plan, placeholder folder and authorizations.json; every rule above applies to both. For Sapphire
 * (pk.sapphireonline.pk, Salesforce Commerce Cloud) the research crawl (scripts/researchSapphire.js) is the
 * live-page check, image URLs are requested at 1000x1200 (then 800x960), and downloads run a few products at a time.
 *
 * Exit code: 0 = ok (including "nothing to seed"), 1 = errors / rolled back.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_SIZE_MB, MAX_PRODUCT_IMAGES, UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';

mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
const { default: Product } = await import('../models/Product.js');

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI = path.join(SERVER, 'catalogue-import');
const FLAGS = new Set(process.argv.slice(2));
const BRAND = (process.argv.find((a) => a.startsWith('--brand='))?.split('=')[1] || 'beechtree').toLowerCase();
// Per-brand settings (everything else — authorisation, validation, matching, apply, rollback — is shared)
const sapphireSized = (u) => [[1000, 1200], [800, 960]].map(([w, h]) => `${u.replace(/\?.*$/, '')}?sw=${w}&sh=${h}`);
const BRANDS = {
  beechtree: {
    label: 'Beechtree', staging: 'beechtree-images', research: ['beechtree-research', 'beechtree-products.json'], plan: ['beechtree-replacement', 'replacement-plan.json'],
    placeholder: 'beechtree', sized: (u) => (/cdn\.shopify\.com|\/cdn\/shop\//.test(u) ? [1600, 1200, 1000].map((w) => `${u}${u.includes('?') ? '&' : '?'}width=${w}`) : [u]),
    delayMs: 1500, concurrency: 1, liveCheck: 'shopify',
  },
  sapphire: {
    label: 'Sapphire', staging: 'sapphire-images', research: ['sapphire-research', 'sapphire-products.json'], plan: ['sapphire-import', 'import-plan.json'],
    placeholder: 'sapphire', sized: sapphireSized, delayMs: 250, concurrency: 4, liveCheck: 'research',
  },
};
const B = BRANDS[BRAND];
if (!B) throw new Error(`Unknown --brand=${BRAND} (use ${Object.keys(BRANDS).join(' or ')})`);
const STAGING = process.env.IMAGE_SEED_STAGING ? path.resolve(process.env.IMAGE_SEED_STAGING) : path.join(CI, B.staging); // override only for tests
const AUTH_FILE = path.join(STAGING, 'authorizations.json');
const RESEARCH = path.join(CI, ...B.research);
const PLAN = path.join(CI, ...B.plan);
const API = (process.env.STITCHLY_API_URL || 'http://localhost:5000') + '/api';
const AUTO = FLAGS.has('--auto');
const STEPS = {
  init: FLAGS.has('--init'),
  check: AUTO || FLAGS.has('--check-sources'),
  download: AUTO || FLAGS.has('--download'),
  apply: AUTO || FLAGS.has('--apply'),
};
const MODE = AUTO ? 'auto' : STEPS.apply ? 'apply' : STEPS.download ? 'download' : STEPS.check ? 'check-sources' : STEPS.init ? 'init' : 'dry-run';
const UA = { headers: { 'User-Agent': 'StitchlyImageSeed/1.0 (university demo)' } };
const normUrl = (u) => String(u).replace(/^https?:/, '').replace(/\?.*$/, '');
// The image hosts resize on request: ask for a web-sized copy instead of the multi-megabyte original
const sizedUrls = (u) => B.sized(u);
const CONTENT_FIELDS = 'name description price salePrice sellingPrice stock category sizes colors fabric isActive';
const contentHash = (p) => sha(JSON.stringify(CONTENT_FIELDS.split(' ').map((k) => [k, k === 'category' ? String(p[k]) : p[k] ?? null])));
const MAX_BYTES = MAX_IMAGE_SIZE_MB * 1024 * 1024;
const MIN_SHORT_SIDE = 500;
const PLACEHOLDER_PREFIX = `${UPLOADS_URL}/demo/${B.placeholder}/`;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(SERVER, p).split(path.sep).join('/');

// ---------- image inspection (no extra dependencies) ----------
const sniff = (b) => {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
};
const dimensions = (b, type) => {
  try {
    if (type === 'image/png') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (type === 'image/webp') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
      if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    }
    if (type === 'image/jpeg') {
      let i = 2;
      while (i < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
  } catch { /* fall through */ }
  return null;
};

// ---------- data ----------
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const research = readJson(RESEARCH, []);
const plan = readJson(PLAN, { proposed: [] });
const byHandle = new Map(research.map((r) => [r.handle, r]));
const planByHandle = new Map(plan.proposed.map((x) => [x.source.handle, x]));
const auths = (readJson(AUTH_FILE, { authorizations: [] }).authorizations || []).filter((a) =>
  a && a.id && a.grantedBy && a.evidence && a.date && a.scope && (a.scope.products === 'all' || Array.isArray(a.scope.products)));
const authFor = (handle, kind) => auths.find((a) => (a.scope.products === 'all' || a.scope.products.includes(handle)) && a.scope[kind] === true);

const TEMPLATE = {
  _readme: 'Add one entry per permission you hold. Photos are only downloaded/seeded for products covered here. Educational use alone is not permission.',
  authorizations: [],
  _example: {
    id: 'beechtree-email-2026-12-10',
    grantedBy: 'Name, role, Beechtree (or: own photography by <name>)',
    date: '2026-12-10',
    evidence: 'Where the written permission is kept, e.g. catalogue-import/beechtree-images/permission-email.pdf',
    terms: 'What the permission allows, in the grantor\'s words (e.g. "use on the Stitchly university demo site")',
    scope: { products: 'all', allowDownloadFromRecordedUrls: true, suppliedFiles: true },
  },
};

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
let exitCode = 0;
try {
  // The brand's demo products, matched by handle through their placeholder path or the last seed log
  const seedLog = readJson(path.join(STAGING, 'last-image-seed.json'), { products: [] });
  const seededIds = new Map(seedLog.products.map((p) => [p.handle, p.id]));
  const dbProducts = await Product.find({ isDemo: true }).select(`${CONTENT_FIELDS} images`).lean();
  const products = [];
  for (const [handle, rec] of byHandle) {
    const planned = planByHandle.get(handle);
    if (!planned) continue; // e.g. the 3 gift items that were never imported
    const p = dbProducts.find((d) => d.images.includes(`${PLACEHOLDER_PREFIX}${handle}.svg`))
      || dbProducts.find((d) => String(d._id) === seededIds.get(handle));
    products.push({ handle, rec, planned, product: p || null });
  }
  // Content snapshot (everything except images) taken before any step runs
  const contentBefore = new Map(products.filter((x) => x.product).map((x) => [String(x.product._id), { hash: contentHash(x.product), description: x.product.description }]));
  const recheckContent = async () => {
    const now = await Product.find({ _id: { $in: [...contentBefore.keys()] } }).select(CONTENT_FIELDS).lean();
    const diffs = [];
    let identicalDescriptions = 0;
    for (const d of now) {
      const b = contentBefore.get(String(d._id));
      if (d.description === b.description) identicalDescriptions += 1;
      if (contentHash(d) !== b.hash) diffs.push(d.name);
    }
    return { products: contentBefore.size, found: now.length, identicalDescriptions, identicalContent: now.length - diffs.length, changed: diffs };
  };

  if (STEPS.init) {
    fs.mkdirSync(STAGING, { recursive: true });
    if (!fs.existsSync(AUTH_FILE)) fs.writeFileSync(AUTH_FILE, JSON.stringify(TEMPLATE, null, 2));
    for (const x of products) fs.mkdirSync(path.join(STAGING, x.handle), { recursive: true });
    console.log(`Staging ready: ${rel(STAGING)} (${products.length} product folders, authorizations.json template)`);
  }

  // ---------- check sources: visit every product page (identity + reuse terms) ----------
  const sourceCheck = readJson(path.join(STAGING, 'source-check.json'), { products: {} });
  if (STEPS.check) {
    const TERMS = /creative commons|cc-by|cc by[- ]|royalty[- ]free|free to (use|download)|press kit|media kit|image licen[cs]e|permission to use|may be reused/i;
    let limited = false;
    for (const x of products) {
      if (B.liveCheck === 'research') {
        // Sapphire: the research crawl read every live product page; use what it recorded there
        sourceCheck.products[x.handle] = { checkedAt: x.rec.checkedAt, url: x.rec.productUrl, title: x.rec.name, titleMatches: x.rec.name?.trim() === x.planned.doc.name.trim(),
          livePhotos: x.rec.images.length, recordedPhotosStillOnPage: x.rec.images.length, recordedPhotos: x.rec.images.length, copyright: null, reuseTermsFound: null, status: 'checked' };
        continue;
      }
      const c = { checkedAt: new Date().toISOString(), url: x.rec.productUrl };
      sourceCheck.products[x.handle] = c;
      if (limited) { c.status = 'not checked (rate limited)'; continue; }
      try {
        const js = await fetch(`${x.rec.productUrl}.js`, UA);
        if (js.status === 429 || js.status === 430) { limited = true; c.status = 'not checked (rate limited)'; continue; }
        if (!js.ok) { c.status = `product page HTTP ${js.status}`; continue; }
        const data = await js.json();
        const live = new Set((data.images || []).map(normUrl));
        c.title = data.title;
        c.titleMatches = data.title?.trim() === x.planned.doc.name.trim();
        c.livePhotos = live.size;
        c.recordedPhotosStillOnPage = x.rec.images.filter((i) => live.has(normUrl(i.url))).length;
        c.recordedPhotos = x.rec.images.length;
        await sleep(1500);
        const page = await fetch(x.rec.productUrl, UA);
        if (page.status === 429 || page.status === 430) { limited = true; c.status = 'identity checked; terms not checked (rate limited)'; continue; }
        const text = (await page.text()).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        c.copyright = (text.match(/©\s*\d{4}[^.|]{0,40}/) || [null])[0]?.trim() || null;
        c.reuseTermsFound = (text.match(TERMS) || [null])[0];
        c.status = 'checked';
      } catch (err) { c.status = `error: ${err.message}`; }
      await sleep(1500); // the site rate-limits quick requests
    }
    fs.mkdirSync(STAGING, { recursive: true });
    fs.writeFileSync(path.join(STAGING, 'source-check.json'), JSON.stringify(sourceCheck, null, 2));
    const vals = Object.values(sourceCheck.products);
    console.log(`Source check: ${vals.filter((v) => v.status === 'checked').length}/${products.length} pages checked, ${vals.filter((v) => v.titleMatches).length} names match, ${vals.filter((v) => v.reuseTermsFound).length} with possible reuse terms${limited ? ' (stopped early: rate limited)' : ''}.`);
  }

  if (STEPS.download) {
    let downloaded = 0; let refused = 0; let limited = false; let doneProducts = 0;
    const downloadOne = async (x) => {
      const auth = authFor(x.handle, 'allowDownloadFromRecordedUrls');
      if (!auth) { refused += 1; return; }
      if (limited) return;
      const dir = path.join(STAGING, x.handle);
      fs.mkdirSync(dir, { recursive: true });
      const sourcesFile = path.join(dir, 'sources.json');
      const sources = readJson(sourcesFile, {});
      for (const img of x.rec.images.slice(0, MAX_PRODUCT_IMAGES)) {
        const done = Object.entries(sources).find(([f, s]) => s.url === img.url && fs.existsSync(path.join(dir, f)));
        if (done && sha(fs.readFileSync(path.join(dir, done[0]))) === done[1].sha256) continue; // resume: already downloaded
        let buf = null; let fetchedUrl = null;
        for (const u of sizedUrls(img.url)) { // optimised copy first; a smaller one if over the upload limit
          let res = null;
          for (let attempt = 1; attempt <= 3 && !res; attempt++) { // retry network errors (timeouts) before giving up
            try { res = await fetch(u, { ...UA, signal: AbortSignal.timeout(30000) }); } catch (err) { console.log(`  ${x.handle}: ${err.cause?.code || err.name} (attempt ${attempt}/3)`); await sleep(5000 * attempt); }
          }
          if (!res) { console.log(`  ${x.handle}: could not download ${img.url}`); break; }
          await sleep(B.delayMs); // be gentle: the site rate-limits quick requests
          if (res.status === 429 || res.status === 430) { limited = true; break; }
          if (!res.ok) { console.log(`  ${x.handle}: HTTP ${res.status} ${u}`); break; }
          const b = Buffer.from(await res.arrayBuffer());
          if (b.length > MAX_BYTES) continue;
          buf = b; fetchedUrl = u; break;
        }
        if (limited) { console.log('Rate limited by the image host — stopping; run again later.'); break; }
        if (!buf) continue;
        const type = sniff(buf);
        if (!type) { console.log(`  ${x.handle}: not an image ${img.url}`); continue; }
        const file = `${String(img.position).padStart(2, '0')}-${BRAND}${ALLOWED_IMAGE_TYPES[type]}`;
        fs.writeFileSync(path.join(dir, file), buf);
        sources[file] = { url: img.url, fetchedUrl, sha256: sha(buf), authorization: auth.id, downloadedAt: new Date().toISOString() };
        fs.writeFileSync(sourcesFile, JSON.stringify(sources, null, 2)); // saved per file so an interrupted run can resume
        downloaded += 1;
      }
      fs.writeFileSync(sourcesFile, JSON.stringify(sources, null, 2));
      doneProducts += 1;
      if (doneProducts % 100 === 0) console.log(`  ${doneProducts}/${products.length} products, ${downloaded} file(s) downloaded`);
    };
    const queue = [...products];
    await Promise.all(Array.from({ length: B.concurrency }, async () => { while (queue.length && !limited) await downloadOne(queue.shift()); }));
    console.log(`Downloaded ${downloaded} file(s). Products without a download authorisation (nothing fetched): ${refused}.`);
  }

  // ---------- validation + matching (every mode except init) ----------
  const rows = [];
  for (const x of products) {
    const row = { handle: x.handle, productId: x.product ? String(x.product._id) : null, name: x.planned.doc.name, beechtreeUrl: x.rec.productUrl, recordedImageUrls: x.rec.images.length, files: [], errors: [], warnings: [], status: '' };
    rows.push(row);
    if (!x.product) { row.errors.push(`no matching ${B.label} demo product in MongoDB`); row.status = 'not-found'; continue; }
    if (x.product.name !== x.planned.doc.name) row.errors.push(`MongoDB name "${x.product.name}" differs from the verified data`);
    const dir = path.join(STAGING, x.handle);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort() : [];
    if (!files.length) { row.status = 'missing'; continue; }
    const sources = readJson(path.join(dir, 'sources.json'), {});
    const recorded = new Set(x.rec.images.map((i) => i.url));
    const seen = new Set();
    for (const f of files.slice(0, MAX_PRODUCT_IMAGES)) {
      const buf = fs.readFileSync(path.join(dir, f));
      const type = sniff(buf);
      const dim = type && dimensions(buf, type);
      const hash = sha(buf);
      const src = sources[f];
      const auth = src ? auths.find((a) => a.id === src.authorization) : authFor(x.handle, 'suppliedFiles');
      const info = { file: f, bytes: buf.length, type, width: dim?.width ?? null, height: dim?.height ?? null, sha256: hash, source: src ? src.url : 'supplied file', authorization: auth?.id || null };
      row.files.push(info);
      if (!type) row.errors.push(`${f}: not a real JPEG, PNG or WebP image`);
      else if (ALLOWED_IMAGE_TYPES[type] !== path.extname(f).toLowerCase().replace('.jpeg', '.jpg')) row.errors.push(`${f}: extension does not match the content (${type})`);
      if (buf.length > MAX_BYTES) row.errors.push(`${f}: ${(buf.length / 1048576).toFixed(2)} MB is over the ${MAX_IMAGE_SIZE_MB} MB upload limit`);
      if (type && !dim) row.errors.push(`${f}: could not read the image dimensions`);
      if (dim && Math.min(dim.width, dim.height) < MIN_SHORT_SIDE) row.errors.push(`${f}: ${dim.width}x${dim.height} is too small (short side < ${MIN_SHORT_SIDE}px)`);
      if (dim && dim.width > dim.height) row.warnings.push(`${f}: landscape image (product cards are portrait and will crop it)`);
      if (seen.has(hash)) row.errors.push(`${f}: duplicate of another photo in this folder`);
      seen.add(hash);
      if (src && !recorded.has(src.url)) row.errors.push(`${f}: source URL is not one recorded for this product`);
      if (src && src.sha256 !== hash) row.errors.push(`${f}: file changed since it was downloaded`);
      if (!auth) row.errors.push(`${f}: no authorisation covers this product's ${src ? 'downloaded' : 'supplied'} photos`);
    }
    if (files.length > MAX_PRODUCT_IMAGES) row.warnings.push(`${files.length - MAX_PRODUCT_IMAGES} extra file(s) ignored (max ${MAX_PRODUCT_IMAGES} per product)`);
    const alreadySeeded = !x.product.images.some((u) => u.startsWith(PLACEHOLDER_PREFIX));
    row.status = row.errors.length ? (row.errors.every((e) => /authoris/.test(e)) ? 'unauthorized' : 'invalid') : alreadySeeded ? 'already-seeded' : 'ready';
  }

  const count = (s) => rows.filter((r) => r.status === s).length;
  const summary = { mode: MODE, checkedAt: new Date().toISOString(), products: rows.length, authorizations: auths.length, ready: count('ready'), alreadySeeded: count('already-seeded'), missing: count('missing'), unauthorized: count('unauthorized'), invalid: count('invalid'), notFound: count('not-found') };

  // ---------- apply ----------
  let applied = [];
  if (STEPS.apply && summary.ready > 0) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(STAGING, 'backup', ts);
    fs.mkdirSync(path.join(backupDir, 'files'), { recursive: true });
    const ready = rows.filter((r) => r.status === 'ready');
    const docs = await Product.find({ _id: { $in: ready.map((r) => r.productId) } }).select('name images').lean();
    fs.writeFileSync(path.join(backupDir, 'product-images.ejson'), mongoose.mongo.BSON.EJSON.stringify(docs, { relaxed: false }, 1), { flag: 'wx' });
    for (const d of docs) for (const u of d.images) {
      const src = path.join(UPLOADS_ROOT, u.replace(new RegExp(`^${UPLOADS_URL}/`), ''));
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(backupDir, 'files', path.basename(src)), fs.constants.COPYFILE_EXCL);
    }
    const copied = []; const changed = [];
    try {
      for (const r of ready) {
        const before = docs.find((d) => String(d._id) === r.productId).images;
        const urls = [];
        for (const f of r.files) {
          const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ALLOWED_IMAGE_TYPES[f.type]}`;
          const to = path.join(UPLOADS_ROOT, 'products', name);
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(path.join(STAGING, r.handle, f.file), to, fs.constants.COPYFILE_EXCL);
          copied.push(to);
          if (sha(fs.readFileSync(to)) !== f.sha256) throw new Error(`copy check failed for ${r.handle}/${f.file}`);
          urls.push(`${UPLOADS_URL}/products/${name}`);
          f.seededAs = urls.at(-1);
        }
        const res = await Product.updateOne({ _id: r.productId, images: before }, { $set: { images: urls } });
        if (res.modifiedCount !== 1) throw new Error(`${r.name}: product changed during the run, not updated`);
        changed.push({ id: r.productId, before });
      }
      // Content guard: only the images field may have changed
      const guard = await recheckContent();
      if (guard.changed.length || guard.found !== guard.products) throw new Error(`product content changed (${guard.changed.join(', ') || 'products missing'})`);
      // Verify through the running app: product page data and every image URL
      for (const r of ready) {
        const page = await fetch(`${API}/store/products/${r.productId}`);
        const data = page.ok ? await page.json() : null;
        const urls = r.files.map((f) => f.seededAs);
        if (JSON.stringify(data?.product?.images) !== JSON.stringify(urls)) throw new Error(`${r.name}: product page does not show the new photos`);
        for (const f of r.files) {
          const img = await fetch(API.replace(/\/api$/, '') + f.seededAs);
          const buf = img.ok ? Buffer.from(await img.arrayBuffer()) : null;
          if (!buf || !/^image\//.test(img.headers.get('content-type') || '') || sha(buf) !== f.sha256) throw new Error(`${r.name}: ${f.seededAs} is not served correctly`);
        }
        r.status = 'seeded';
      }
      applied = ready;
      const prior = seedLog.products.filter((p) => !ready.some((r) => r.handle === p.handle));
      fs.writeFileSync(path.join(STAGING, 'last-image-seed.json'), JSON.stringify({ seededAt: new Date().toISOString(), backup: rel(backupDir), products: [...prior, ...ready.map((r) => ({ handle: r.handle, id: r.productId, name: r.name, images: r.files.map((f) => ({ file: f.file, seededAs: f.seededAs, source: f.source, authorization: f.authorization })) }))] }, null, 2));
    } catch (err) {
      console.error(`FAILED: ${err.message} — rolling back this run`);
      for (const c of changed) await Product.updateOne({ _id: c.id }, { $set: { images: c.before } });
      for (const f of copied) fs.rmSync(f, { force: true });
      for (const r of ready) r.status = 'ready';
      exitCode = 1;
    }
    summary.seeded = applied.length;
  }

  // ---------- reports ----------
  if (MODE !== 'init') {
    summary.contentCheck = await recheckContent();
    if (summary.contentCheck.changed.length) exitCode = 1;
    fs.mkdirSync(STAGING, { recursive: true });
    // Mapping: one entry per product (MongoDB ID, name, original image URLs, files, count, verification, reuse status)
    const mapping = rows.map((r) => {
      const x = products.find((p) => p.handle === r.handle);
      const c = sourceCheck.products[r.handle] || {};
      const authorised = Boolean(authFor(r.handle, 'allowDownloadFromRecordedUrls') || authFor(r.handle, 'suppliedFiles'));
      const reason = authorised ? 'authorised (see authorizations.json)'
        : `not reused: no licence, permission or reuse terms from ${B.label}${c.status === 'checked' ? ` (product page checked ${c.checkedAt.slice(0, 10)}: ${c.reuseTermsFound ? `mentions "${c.reuseTermsFound}" — needs manual review, not treated as permission` : 'no reuse terms'}${c.copyright ? `; page shows "${c.copyright}"` : ''})` : ''}; images left unchanged`;
      return {
        productId: r.productId, name: r.name, handle: r.handle, beechtreeUrl: r.beechtreeUrl,
        originalImageUrls: x.rec.images.map((i) => i.url),
        livePageCheck: c.status ? { status: c.status, titleMatches: c.titleMatches ?? null, recordedPhotosStillOnPage: c.recordedPhotosStillOnPage ?? null, livePhotos: c.livePhotos ?? null } : null,
        downloadedFiles: r.files.map((f) => ({ file: f.file, source: f.source, seededAs: f.seededAs || null, width: f.width, height: f.height, bytes: f.bytes })),
        imageCount: r.status === 'seeded' || r.status === 'already-seeded' ? (r.files.length || x.product?.images.length || 0) : 0,
        currentImages: r.status === 'seeded' ? r.files.map((f) => f.seededAs) : x.product?.images || [],
        verificationStatus: r.status, reuseStatus: authorised ? 'authorised' : 'not authorised', reason,
      };
    });
    fs.writeFileSync(path.join(STAGING, 'image-mapping.json'), JSON.stringify({ generatedAt: summary.checkedAt, mode: MODE, contentCheck: summary.contentCheck, products: mapping }, null, 2));
    fs.writeFileSync(path.join(STAGING, 'IMAGE-MAPPING.md'), [
      `# ${B.label} product image mapping`, '',
      `Generated ${summary.checkedAt} (${MODE}). Descriptions identical before/after: **${summary.contentCheck.identicalDescriptions}/${summary.contentCheck.products}**; all other product content identical: **${summary.contentCheck.identicalContent}/${summary.contentCheck.products}**.`, '',
      '| # | MongoDB ID | Product name | Original image URLs | Live page | Downloaded files | Images seeded | Status | Reason |', '|---|---|---|---|---|---|---|---|---|',
      ...mapping.map((m, i) => `| ${i + 1} | ${m.productId || '—'} | ${m.name} | ${m.originalImageUrls.length} ([first](${m.originalImageUrls[0]})) | ${m.livePageCheck ? `${m.livePageCheck.status}${m.livePageCheck.titleMatches ? ', name matches' : m.livePageCheck.titleMatches === false ? ', NAME DIFFERS' : ''}${m.livePageCheck.recordedPhotosStillOnPage != null ? `, ${m.livePageCheck.recordedPhotosStillOnPage}/${m.originalImageUrls.length} photos still there` : ''}` : 'not checked'} | ${m.downloadedFiles.map((f) => f.file).join('<br>') || '—'} | ${m.imageCount} | ${m.verificationStatus} | ${m.reason} |`), '',
    ].join('\n'));
    fs.writeFileSync(path.join(STAGING, 'image-seed-report.json'), JSON.stringify({ summary, products: rows }, null, 2));
    const line = (r) => `| ${r.productId || '—'} | ${r.name} | \`${r.handle}/\` | ${r.files.map((f) => `${f.file}${f.seededAs ? ` → ${f.seededAs}` : ''}`).join('<br>') || '—'} | ${[...new Set(r.files.map((f) => f.source))].join('<br>') || '—'} | ${r.status}${r.errors.length ? `: ${r.errors.join('; ')}` : ''} |`;
    const md = [
      `# ${B.label} product photo seeding: ${MODE} report`, '',
      `Checked ${summary.checkedAt}. Authorisations on file: **${summary.authorizations}**.`, '',
      `| Ready | Seeded | Already seeded | Missing photos | Not authorised | Invalid | Product not found |`, '|---|---|---|---|---|---|---|',
      `| ${summary.ready} | ${summary.seeded ?? 0} | ${summary.alreadySeeded} | ${summary.missing} | ${summary.unauthorized} | ${summary.invalid} | ${summary.notFound} |`, '',
      '| Product ID | Product name | Staging folder | Image file(s) | Source | Status |', '|---|---|---|---|---|---|',
      ...rows.map(line), '',
    ].join('\n');
    fs.writeFileSync(path.join(STAGING, 'IMAGE-SEED-REPORT.md'), md);
    const missing = rows.filter((r) => !['seeded', 'already-seeded'].includes(r.status));
    fs.writeFileSync(path.join(STAGING, 'MISSING-IMAGES.md'), [
      '# Products that still need authorised photos', '',
      `${missing.length} of ${rows.length} ${B.label} demo products still show their Stitchly placeholder.`,
      'For each one, put its photos (JPG/PNG/WebP, short side ≥ 500 px, ≤ 2 MB each, up to 6; first file = cover) in the folder shown,',
      'and record the permission in `authorizations.json`. Then run `node scripts/seedProductImages.js` (dry run) and `--apply`.', '',
      `| # | Product ID | Product name | Put photos in | ${B.label} page | Photos recorded there | Status |`, '|---|---|---|---|---|---|---|',
      ...missing.map((r, i) => `| ${i + 1} | ${r.productId || '—'} | ${r.name} | \`catalogue-import/${B.staging}/${r.handle}/\` | ${r.beechtreeUrl} | ${r.recordedImageUrls} | ${r.status} |`), '',
    ].join('\n'));
    console.log(JSON.stringify(summary, null, 1));
    console.log(`Reports: ${rel(path.join(STAGING, 'IMAGE-SEED-REPORT.md'))}, ${rel(path.join(STAGING, "IMAGE-MAPPING.md"))}, ${rel(path.join(STAGING, 'MISSING-IMAGES.md'))}`);
    if (rows.some((r) => r.status === 'invalid' || r.status === 'not-found')) exitCode = 1;
  }
} finally {
  await mongoose.disconnect();
}
// Let Node end on its own (process.exit() right after fetch() can trip a libuv assertion on Windows)
process.exitCode = exitCode;
