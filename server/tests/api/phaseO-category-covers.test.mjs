// Phase O: category covers are only ever taken from real product photos.
// Runs scripts/fixCatalogueGaps.js as a DRY RUN against its own temporary database (dropped at the end), so the
// catalogue is never touched. One small picture file is created in uploads/products/ and removed again.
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

const DB = `stitchly_phaseO_${crypto.randomBytes(5).toString('hex')}`;
const uri = new URL(process.env.MONGO_URI);
if (!['127.0.0.1', 'localhost'].includes(uri.hostname)) throw new Error('This test only runs against a local MongoDB');
uri.pathname = `/${DB}`;

// Files with every kind of image a product can have
const tag = `phaseO-${crypto.randomBytes(5).toString('hex')}`;
const file = (folder, ext) => ({ url: `/uploads/${folder}/${tag}.${ext}`, path: path.join(SERVER, 'uploads', folder, `${tag}.${ext}`) });
const photo = file('products', 'jpg'), drawing = file('products', 'svg'), demo = file('demo', 'svg'), demoJpg = file('demo', 'jpg');
const made = [];
const conn = mongoose.createConnection(uri.toString());
try {
  await conn.asPromise();
  for (const f of [photo, drawing, demo, demoJpg]) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, 'test', { flag: 'wx' });
    made.push(f.path);
  }
  const id = () => new mongoose.Types.ObjectId();
  const parent = id();
  const cats = ['Co-ord Sets', 'Only placeholders', 'Both kinds', 'No images'].map((name) => ({ _id: id(), name, image: '', isActive: true, parentCategory: parent }));
  const [coord, only, both, none] = cats;
  const keep = { _id: id(), name: 'Has a cover', image: '/uploads/categories/existing.jpg', isActive: true, parentCategory: parent };
  await conn.collection('categories').insertMany([{ _id: parent, name: 'Parent', image: '/uploads/categories/parent.jpg', isActive: true, parentCategory: null }, ...cats, keep]);
  const product = (name, category, images) => ({ _id: id(), name, category: category._id, images, isActive: true });
  await conn.collection('products').insertMany([
    product('A co-ord', coord, [demo.url]),
    product('A drawing', only, [drawing.url]),
    product('B demo', only, [demo.url]),
    product('C demo jpg', only, [demoJpg.url]),
    product('A drawing first', both, [drawing.url]),
    product('Z real photo', both, [photo.url]),
    product('Nothing', none, []),
    product('Missing field', none, undefined),
  ]);
  const snapshot = async () => JSON.stringify([await conn.collection('categories').find().toArray(), await conn.collection('products').find().toArray()]);
  const before = await snapshot();
  const out = execFileSync(process.execPath, ['scripts/fixCatalogueGaps.js'], { cwd: SERVER, env: { ...process.env, MONGO_URI: uri.toString() }, encoding: 'utf8' });

  const covers = out.split('\n').filter((l) => l.startsWith('  cover '));
  check('a category with a real photo gets that photo, not the placeholder before it', covers.length === 1 && covers[0].includes('Both kinds: photo of "Z real photo"'), out);
  check('categories with only placeholders are left without a cover', /Only placeholders: no product photo/.test(out) && /Co-ord Sets: no product photo/.test(out), out);
  check('products without images are handled', /No images: no product photo/.test(out), out);
  check('a category that has a cover is left alone', !out.includes('Has a cover'), out);
  check('the dry run changes nothing', before === (await snapshot()));
} catch (err) {
  fail++;
  console.log('ERROR', err);
} finally {
  for (const p of made) fs.rmSync(p, { force: true });
  if (conn.readyState === 1 && conn.name === DB) await conn.dropDatabase();
  await conn.close();
}
console.log(`\nPhase O category covers: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
