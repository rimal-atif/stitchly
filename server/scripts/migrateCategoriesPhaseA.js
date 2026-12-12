/*
 * Phase A — final category hierarchy (one-off, safe to run again).
 *
 *   node scripts/migrateCategoriesPhaseA.js            -> dry run: prints the plan, changes nothing
 *   node scripts/migrateCategoriesPhaseA.js --apply    -> applies it
 *
 * - Existing categories are RENAMED / MOVED in place, so their ids (and every product, cart, order
 *   and wishlist link) stay the same. Nothing is deleted.
 * - New Arrivals, Sale and the lowercase "skirts" are retired (made inactive, not deleted).
 * - Products are moved only where listed below, after checking their actual details.
 * - Fills in the stored selling price for products saved before Phase A (no price is changed).
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Category from '../models/Category.js';
import Product from '../models/Product.js';

const APPLY = process.argv.includes('--apply');

// Existing category -> new name / parent. `parent: null` = top level.
const EXISTING = [
  { from: 'Eastern Wear', name: 'Eastern Wear', parent: null },
  { from: 'Western Wear', name: 'Western Wear', parent: null },
  { from: 'Accessories', name: 'Accessories', parent: null },
  { from: 'Unstitched', name: 'Unstitched Suits', parent: 'Eastern Wear' },
  { from: 'Formal Wear', name: 'Formal & Festive Wear', parent: 'Eastern Wear' },
  { from: 'Casual Wear', name: 'Casual Wear', parent: 'Eastern Wear' },
  { from: 'Bridal Wear', name: 'Bridal Wear', parent: 'Eastern Wear' },
  { from: 'Bags', name: 'Handbags & Clutches', parent: 'Accessories' },
  { from: 'Footwear', name: 'Footwear & Khussa', parent: 'Accessories' },
  { from: 'Jewelry', name: 'Jewellery', parent: 'Accessories' },
  // Retired (inactive). New Arrivals = the "new arrival" flag; Sale = real sale prices.
  { from: 'New Arrivals', name: 'New Arrivals', parent: null, retire: true },
  { from: 'Sale', name: 'Sale', parent: null, retire: true },
  // Renamed so it does not clash with the new "Skirts" (category names are unique, ignoring case)
  { from: 'skirts', name: 'skirts (retired)', parent: null, retire: true },
];

const NEW = [
  { name: 'Ready to Wear', parent: 'Eastern Wear', description: 'Stitched, ready-to-wear 2- and 3-piece suits.' },
  { name: 'Kurtas & Shirts', parent: 'Eastern Wear', description: 'Kurtas, kurtis and shirts to pair with trousers or palazzos.' },
  { name: 'Co-ord Sets', parent: 'Eastern Wear', description: 'Matching eastern shirt and trouser sets.' },
  { name: 'Tops & Shirts', parent: 'Western Wear', description: 'Tops, blouses, shirts and kaftan tops.' },
  { name: 'Trousers & Pants', parent: 'Western Wear', description: 'Trousers, jeans, culottes and pants.' },
  { name: 'Dresses & Maxis', parent: 'Western Wear', description: 'Dresses, maxis and gowns.' },
  { name: 'Western Co-ord Sets', parent: 'Western Wear', description: 'Matching western top and bottom sets.' },
  { name: 'Jackets & Outerwear', parent: 'Western Wear', description: 'Jackets, coats, shrugs and outerwear.' },
  { name: 'Skirts', parent: 'Western Wear', description: 'Western and chic skirts.' },
  { name: 'Dupattas & Shawls', parent: 'Accessories', description: 'Dupattas, shawls and stoles.' },
  { name: 'Scarves', parent: 'Accessories', description: 'Scarves and hijabs.' },
];

// Product name -> category (only products whose current category is no longer the right place)
const PRODUCT_MOVES = {
  'Noor-e-Bahar Embroidered Lawn 3-Piece': 'Ready to Wear', // stitched lawn shirt, dupatta, trousers
  'Gulzar Printed Lawn 2-Piece': 'Ready to Wear', // stitched shirt + trousers
  'Rang-e-Chaman Digital Print 3-Piece': 'Ready to Wear', // stitched shirt, dupatta, trousers
  'Mehrunisa Chikankari Kurta': 'Kurtas & Shirts', // single kurta
  'Everyday Cotton Kurti': 'Kurtas & Shirts', // single kurti (pret)
  'Khaddar Winter Kurta': 'Kurtas & Shirts', // single kurta
  'Embroidered Fusion Kurti': 'Kurtas & Shirts', // east-meets-west kurti, still a kurti
  'Summer Sale Lawn Kurti': 'Kurtas & Shirts', // was in the retired "Sale" category
  'Flowy Cotton Kaftan Top': 'Tops & Shirts', // western top, "pair with jeans or culottes"
};

const log = (...a) => console.log(APPLY ? '' : '[dry run]', ...a);

await mongoose.connect(process.env.MONGO_URI);
try {
  const byName = async (name) => Category.findOne({ name });

  // 1. Top-level parents first, then everything that hangs below them
  for (const step of [...EXISTING].sort((a, b) => (a.parent ? 1 : 0) - (b.parent ? 1 : 0))) {
    const cat = (await byName(step.from)) || (await byName(step.name));
    if (!cat) throw new Error(`Category "${step.from}" not found — stopping, nothing guessed`);
    const parent = step.parent ? await byName(step.parent) : null;
    if (step.parent && !parent) throw new Error(`Parent "${step.parent}" not found`);
    const update = { name: step.name, parentCategory: parent?._id || null, ...(step.retire ? { isActive: false } : {}) };
    const changed =
      cat.name !== update.name ||
      String(cat.parentCategory || '') !== String(update.parentCategory || '') ||
      (step.retire && cat.isActive);
    log(`${changed ? 'update' : 'ok    '} ${cat._id} "${cat.name}" -> "${update.name}"${step.parent ? ` under ${step.parent}` : ' (top level)'}${step.retire ? ' [inactive]' : ''}`);
    if (APPLY && changed) await Category.updateOne({ _id: cat._id }, { $set: update });
  }

  // 2. New subcategories (skipped when they already exist)
  for (const n of NEW) {
    const parent = await byName(n.parent);
    if (!parent && APPLY) throw new Error(`Parent "${n.parent}" not found`);
    const existing = await byName(n.name);
    log(`${existing ? 'exists' : 'create'} "${n.name}" under ${n.parent}${existing ? ` (${existing._id})` : ''}`);
    if (APPLY && !existing) await Category.create({ name: n.name, description: n.description, parentCategory: parent._id, isActive: true });
  }

  // 3. Product moves (category only — price, stock and everything else untouched)
  for (const [productName, categoryName] of Object.entries(PRODUCT_MOVES)) {
    const product = await Product.findOne({ name: productName }).populate('category', 'name');
    if (!product) {
      log(`skip   product "${productName}" (not found)`);
      continue;
    }
    const target = await byName(categoryName);
    if (!target && APPLY) throw new Error(`Category "${categoryName}" not found`);
    const already = target && String(product.category?._id) === String(target._id);
    log(`${already ? 'ok    ' : 'move  '} "${productName}": ${product.category?.name} -> ${categoryName}`);
    if (APPLY && !already) await Product.updateOne({ _id: product._id }, { $set: { category: target._id } });
  }

  // 4. Stored selling price for products saved before Phase A (= their price; nobody is on sale yet)
  const missing = await Product.countDocuments({ sellingPrice: { $exists: false } });
  log(`selling price to fill in: ${missing} product(s)`);
  if (APPLY && missing) {
    await Product.collection.updateMany({ sellingPrice: { $exists: false } }, [
      {
        $set: {
          sellingPrice: {
            $cond: [
              { $and: [{ $gt: ['$salePrice', 0] }, { $lt: ['$salePrice', '$price'] }] },
              '$salePrice',
              '$price',
            ],
          },
        },
      },
    ]);
  }
  if (APPLY) await Product.createIndexes(); // adds the new sellingPrice index; never drops any
  console.log(APPLY ? 'Phase A migration applied.' : 'Dry run finished — run with --apply to make these changes.');
} finally {
  await mongoose.disconnect();
}
