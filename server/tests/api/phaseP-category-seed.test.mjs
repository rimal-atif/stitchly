// Phase P: the seed scripts never bring back the retired categories.
// Runs scripts/seedCategories.js and scripts/seedDemoProducts.js for real, but only against this test's own
// temporary databases (dropped at the end). Placeholder pictures the demo seed writes are removed again.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${extra}`}`); };

const base = new URL(process.env.MONGO_URI);
if (!['127.0.0.1', 'localhost'].includes(base.hostname)) throw new Error('This test only runs against a local MongoDB');
const RETIRED = /^(bridal wear|jewell?ery|new arrivals|sale|skirts \(retired\))$/i;
const TREE = {
  'Eastern Wear': ['Casual Wear', 'Co-ord Sets', 'Formal & Festive Wear', 'Kurtas & Shirts', 'Ready to Wear', 'Unstitched Suits'],
  'Western Wear': ['Dresses & Maxis', 'Jackets & Outerwear', 'Skirts', 'Tops & Shirts', 'Trousers & Pants', 'Western Co-ord Sets'],
  Accessories: ['Dupattas & Shawls', 'Footwear & Khussa', 'Handbags & Clutches', 'Scarves'],
};
// The live shop has these two as well (added by the catalogue import)
const LIVE_TREE = { ...TREE, 'Eastern Wear': [...TREE['Eastern Wear'], 'Abayas & Modest Wear', 'Trousers & Shalwars'].sort() };

const demoDir = path.join(SERVER, 'uploads', 'demo');
const demoFiles = () => (fs.existsSync(demoDir) ? fs.readdirSync(demoDir) : []);
const filesBefore = new Set(demoFiles());
const open = [];

const tempDb = async () => {
  const name = `stitchly_phaseP_${crypto.randomBytes(5).toString('hex')}`;
  const uri = new URL(base);
  uri.pathname = `/${name}`;
  const conn = await mongoose.createConnection(uri.toString()).asPromise();
  open.push({ conn, name });
  return {
    db: conn,
    all: (col) => conn.collection(col).find().sort({ _id: 1 }).toArray(),
    run: (script) => {
      const out = execFileSync(process.execPath, [`scripts/${script}`], { cwd: SERVER, env: { ...process.env, MONGO_URI: uri.toString() }, encoding: 'utf8', stdio: 'pipe' });
      if (!out.includes(`/${name}`)) throw new Error(`${script} used another database`);
      return out;
    },
  };
};
const treeOf = (cats) => Object.fromEntries(cats.filter((c) => !c.parentCategory)
  .map((r) => [r.name, cats.filter((c) => String(c.parentCategory) === String(r._id)).map((c) => c.name).sort()]));
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

try {
  console.log('\n--- Empty database');
  const a = await tempDb();
  let out = a.run('seedCategories.js');
  const cats = await a.all('categories');
  check('creates the 19 starter categories under the right parents', cats.length === 19 && same(treeOf(cats), TREE), out);
  check('Bridal Wear, Jewellery and the other retired categories are not created', !cats.some((c) => RETIRED.test(c.name)), out);
  out = a.run('seedCategories.js');
  check('running it again changes nothing', /0 created, 19 already existed/.test(out) && JSON.stringify(cats) === JSON.stringify(await a.all('categories')), out);

  console.log('\n--- Demo products');
  out = a.run('seedDemoProducts.js');
  const products = await a.all('products');
  const nameOf = new Map(cats.map((c) => [String(c._id), c.name]));
  check('all 20 demo products are created, none skipped', products.length === 20 && /20 created, 0 already existed \(left unchanged\), 0 skipped/.test(out), out);
  check('every demo product is in an existing category', products.every((p) => nameOf.has(String(p.category))));
  const festive = products.filter((p) => /Bridal Lehenga|Walima Maxi|Gharara Set/.test(p.name));
  check('the former bridal demo products are in Formal & Festive Wear', festive.length === 3 && festive.every((p) => nameOf.get(String(p.category)) === 'Formal & Festive Wear'));
  check('the demo seed does not touch categories', JSON.stringify(cats) === JSON.stringify(await a.all('categories')));
  out = a.run('seedDemoProducts.js');
  check('running the demo seed again changes nothing', /0 created, 20 already existed/.test(out) && JSON.stringify(products) === JSON.stringify(await a.all('products')), out);

  console.log('\n--- A shop that already has the 21 live categories');
  const b = await tempDb();
  for (const [root, subs] of Object.entries(LIVE_TREE)) {
    const { insertedId } = await b.db.collection('categories').insertOne({ name: root, description: 'Edited by the admin', image: '/uploads/categories/x.jpg', parentCategory: null, isActive: true });
    await b.db.collection('categories').insertMany(subs.map((name) => ({ name, description: 'Edited by the admin', image: '/uploads/categories/x.jpg', parentCategory: insertedId, isActive: true })));
  }
  const live = await b.all('categories');
  out = b.run('seedCategories.js');
  const after = await b.all('categories');
  check('nothing is created', live.length === 21 && after.length === 21 && /0 created, 19 already existed/.test(out), out);
  check('all 21 categories keep every field and parent', JSON.stringify(live) === JSON.stringify(after));
} catch (err) {
  fail++;
  console.log('ERROR', err);
} finally {
  for (const f of demoFiles()) if (!filesBefore.has(f)) fs.rmSync(path.join(demoDir, f), { force: true });
  for (const { conn, name } of open) {
    if (conn.name === name) await conn.dropDatabase();
    await conn.close();
  }
}
console.log(`\nPhase P category seed: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
