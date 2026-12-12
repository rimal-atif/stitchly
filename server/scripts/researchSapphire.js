/*
 * Sapphire catalogue research: reads Sapphire's official product sitemap and every product page, and records the
 * facts shown on that page (exact name, PKR price / sale price, colour, fabric, description, sizes and which are
 * in stock, the product's own gallery photos). Nothing is written to MongoDB here.
 *
 *   cd server
 *   node scripts/researchSapphire.js                 crawl (resumes: pages already recorded are skipped)
 *   node scripts/researchSapphire.js --refresh       crawl every page again
 *   node scripts/researchSapphire.js --limit=20      only the first N pages (testing)
 *   node scripts/researchSapphire.js --only=ID,ID    only these product ids
 *
 * Output: catalogue-import/sapphire-research/sapphire-products.json (one record per product, same shape the image
 * pipeline uses for Beechtree: handle, productUrl, name, price, originalPrice, images[{url, position}], …)
 *
 * Photo rule: only gallery photos whose file name starts with the product's own id are recorded, so pictures of
 * recommended / related products on the same page can never be attached to the wrong product.
 * Be gentle: two pages at a time with a pause; HTTP 429/403 stops the run (run again later to resume).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(SERVER, 'catalogue-import', 'sapphire-research');
const OUT = path.join(OUT_DIR, 'sapphire-products.json');
const SITE = 'https://pk.sapphireonline.pk';
const UA = { headers: { 'User-Agent': 'Mozilla/5.0 (StitchlyCatalogueResearch/1.0; university demo)' } };
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const CONCURRENCY = 2;
const PAUSE_MS = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const decode = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const text = (html) => decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div)>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*/g, '\n').trim();
const titleCase = (s) => s;

const fetchText = async (url) => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { ...UA, signal: AbortSignal.timeout(45000) });
      if (res.status === 429 || res.status === 403) return { status: res.status, limited: true };
      return { status: res.status, body: res.ok ? await res.text() : null };
    } catch (err) {
      if (attempt === 3) return { status: 0, error: err.cause?.code || err.name };
      await sleep(4000 * attempt);
    }
  }
  return { status: 0 };
};

// ---------- one product page ----------
export const parseProductPage = (html, url) => {
  const pid = url.match(/\/products\/([^/.]+)\.html/)?.[1];
  const flat = html.replace(/\s+/g, ' ');
  const layer = flat.match(/var dataLayerEvent = (\{.*?\});\s*var ga4DataLayerEvent/)?.[1];
  let gtm = null;
  try { gtm = JSON.parse(layer).ecommerce.detail.products[0]; } catch { /* not a product page */ }
  if (!gtm || !pid) return null;

  const name = decode(flat.match(/class="product-name[^"]*"[^>]*>([^<]+)</)?.[1] || gtm.name).trim();
  const prices = [...flat.matchAll(/class="value cc-price" content="([\d.]+)"/g)].map((m) => Math.round(Number(m[1])));
  const sale = Math.round(Number(gtm.price));
  const compare = Math.round(Number(gtm.compare_price || 0));
  const price = Number.isFinite(sale) && sale > 0 ? sale : prices.at(-1);
  const originalPrice = compare > price ? compare : null;

  // "Details" / "Description" tab: Colour, Fabric, then the description text
  // (some pages put Colour / Fabric in "Details" and the text in "Description", others put everything in one tab)
  const tabDetails = flat.match(/id="nav-details"[^>]*>([\s\S]*?)<div class="tab-pane fade detail-content-pane" id="nav-description"/)?.[1] || '';
  const tabDescription = flat.match(/id="nav-description"[^>]*>([\s\S]*?)<div class="tab-pane fade detail-content-pane" id="nav-size"/)?.[1] || '';
  const details = [text(tabDetails), text(tabDescription)].filter(Boolean).join('\n');
  const field = (label) => details.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*:\\s*([^\\n]+)`, 'i'))?.[1]?.trim() || null;
  const colour = field('Colou?r');
  const fabric = field('Fabric');
  const lines = details.split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(Colou?r|Fabric|Note|Model Height|Model Wears|Care|Disclaimer)\s*:/i.test(l) && !/^Note:/i.test(l) && !/actual product colou?r may vary/i.test(l));
  const description = lines.join('\n').trim();
  const pieces = [...details.matchAll(/(?:^|\n)\s*(Shirt|Dupatta|Trousers?|Shalwar|Pants?|Kurta|Top|Bottoms?|Sleeves?|Front|Back)\s*:\s*([^\n]+)/gi)].map((m) => `${m[1]}: ${m[2].trim()}`);

  // Sizes: the radio list in the "size" attribute block; a size is in stock unless marked otherwise
  const sizeBlock = flat.match(/<div data-attr="size">([\s\S]*?)<div class="attribute quantity/)?.[1] || '';
  const sizes = [...sizeBlock.matchAll(/<input type="radio"[^>]*data-attr-value="([^"]*)"[^>]*>\s*<\/div>\s*<span for="[^"]*" data-stock-status="([^"]*)" class="([^"]*)">\s*([^<]*?)\s*<\/span>/g)]
    .map((m) => ({ value: m[1], label: decode(m[4]).trim(), stockStatus: m[2] || null, available: !/(out|unavailable|unselectable|disabled|sold)/i.test(`${m[2]} ${m[3]}`) }));
  const notifyHidden = /<div class="notifyMe-wrapper d-none">/.test(flat);
  const inStock = notifyHidden && (sizes.length === 0 || sizes.some((s) => s.available));

  // Gallery: this product's own photos only. On Sapphire's product page only the main gallery uses
  // data-high-src (recommended products use other attributes). As a second check every photo must share the
  // same file stem (e.g. U2DDDS26V357_2.JPG, _3, _4 …); anything else is dropped.
  const seen = new Map();
  for (const m of flat.matchAll(/data-high-src="((?:https:\/\/pk\.sapphireonline\.pk)?\/dw\/image\/v2\/BKSB_PRD\/on\/demandware\.static\/-\/Sites-sapphire-master-catalog\/default\/[^/"' ]+\/images\/[^"' ?]+?\/([^/"' ?]+\.(?:jpe?g|png|webp)))/gi)) {
    const file = m[2].toUpperCase();
    const base = m[1].startsWith('http') ? m[1] : `${SITE}${m[1]}`;
    if (!seen.has(file)) seen.set(file, base);
  }
  const stem = (f) => f.replace(/_\d+\.(?:JPE?G|PNG|WEBP)$/, '');
  const stems = {};
  for (const f of seen.keys()) stems[stem(f)] = (stems[stem(f)] || 0) + 1;
  const mainStem = Object.entries(stems).sort((a, b) => b[1] - a[1])[0]?.[0];
  const order = (f) => Number(f.match(/_(\d+)\.(?:jpe?g|png|webp)$/i)?.[1] ?? 99);
  const images = [...seen.entries()].filter(([f]) => stem(f) === mainStem)
    .sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0])).map(([, u], i) => ({ url: u, position: i + 1 }));

  const crumbs = text(flat.match(/<ol class="breadcrumb[\s\S]*?<\/ol>/)?.[0] || '').split('\n').map((s) => s.trim()).filter(Boolean);
  return {
    id: `sapphire-${pid}`,
    handle: pid.toLowerCase(),
    sku: pid,
    productUrl: url,
    name,
    brand: 'Sapphire',
    sapphireCategory: gtm.category || null,
    sapphireCategoryId: gtm.categoryID || null,
    sitemapCollection: url.match(/\/collections\/([^/]+)\/products\//)?.[1] || null,
    breadcrumb: crumbs,
    price,
    originalPrice,
    currency: 'PKR',
    onSale: Boolean(originalPrice),
    colour,
    fabric,
    pieces,
    description,
    sizes,
    availableSizes: sizes.filter((s) => s.available).map((s) => s.label),
    inStock,
    images,
    checkedAt: new Date().toISOString(),
  };
};

// ---------- crawl ----------
const main = async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const existing = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : [];
  const byHandle = new Map(existing.map((r) => [r.handle, r]));
  const failures = fs.existsSync(path.join(OUT_DIR, 'failures.json')) ? JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'failures.json'), 'utf8')) : {};

  const sm = await fetchText(`${SITE}/sitemap_0-product.xml`);
  if (!sm.body) throw new Error(`product sitemap: HTTP ${sm.status}`);
  let urls = [...new Set([...sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decode(m[1])))];
  // one URL per product id
  const byId = new Map();
  for (const u of urls) { const id = u.match(/\/products\/([^/.]+)\.html/)?.[1]; if (id && !byId.has(id)) byId.set(id, u); }
  urls = [...byId.values()];
  if (args.only) { const want = new Set(String(args.only).split(',').map((s) => s.toUpperCase())); urls = urls.filter((u) => want.has(u.match(/\/products\/([^/.]+)\.html/)[1].toUpperCase())); }
  if (args.limit) urls = urls.slice(0, Number(args.limit));
  const todo = urls.filter((u) => args.refresh || !byHandle.has(u.match(/\/products\/([^/.]+)\.html/)[1].toLowerCase()));
  console.log(`Sitemap: ${byId.size} products. To crawl now: ${todo.length}.`);

  let done = 0; let limited = false; let lastSave = Date.now();
  const save = () => {
    fs.writeFileSync(OUT, JSON.stringify([...byHandle.values()], null, 1));
    fs.writeFileSync(path.join(OUT_DIR, 'failures.json'), JSON.stringify(failures, null, 1));
  };
  const queue = [...todo];
  const worker = async () => {
    while (queue.length && !limited) {
      const url = queue.shift();
      const r = await fetchText(url);
      if (r.limited) { limited = true; console.log(`HTTP ${r.status}: stopping (run again later to resume)`); break; }
      const id = url.match(/\/products\/([^/.]+)\.html/)[1];
      if (!r.body) failures[id] = { url, status: r.status, error: r.error || null, at: new Date().toISOString() };
      else {
        const rec = parseProductPage(r.body, url);
        if (rec) { byHandle.set(rec.handle, rec); delete failures[id]; } else failures[id] = { url, status: r.status, error: 'not a product page (no product data)', at: new Date().toISOString() };
      }
      done += 1;
      if (done % 50 === 0) console.log(`  ${done}/${todo.length}`);
      if (Date.now() - lastSave > 20000) { save(); lastSave = Date.now(); }
      await sleep(PAUSE_MS);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  save();
  const all = [...byHandle.values()];
  console.log(`Recorded ${all.length} products (${all.filter((p) => p.inStock).length} in stock, ${all.filter((p) => p.images.length).length} with photos). Failures: ${Object.keys(failures).length}.`);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exitCode = 1; });
}
