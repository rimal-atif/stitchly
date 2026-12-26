/**
 * Creates the boutique's starter categories.
 * Safe to run any number of times:
 *  - a category is only created if no category with the same name exists (case-insensitive)
 *  - existing categories are never modified, so admin edits are preserved
 *
 *   cd server
 *   npm run seed:categories
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import Category from '../models/Category.js';
import { escapeRegex } from '../utils/validators.js';

// Final structure (Phase A): three parents, each with its subcategories.
// New Arrivals, Sale, Eid, Wedding, Summer, Winter… are collections/filters, not categories.
// Bridal Wear and Jewellery were retired (no products) and must not come back through this script.
const STARTER_CATEGORIES = [
  { name: 'Eastern Wear', description: 'Shalwar kameez, kurtas and traditional Pakistani outfits.' },
  { name: 'Western Wear', description: 'Tops, dresses, trousers and contemporary western styles.' },
  { name: 'Accessories', description: 'Bags, footwear, dupattas, scarves and finishing touches.' },
  { name: 'Ready to Wear', parent: 'Eastern Wear', description: 'Stitched, ready-to-wear 2- and 3-piece suits.' },
  { name: 'Unstitched Suits', parent: 'Eastern Wear', description: 'Unstitched fabric suits — lawn, cotton, khaddar and more.' },
  { name: 'Casual Wear', parent: 'Eastern Wear', description: 'Comfortable everyday ready-to-wear pieces.' },
  { name: 'Formal & Festive Wear', parent: 'Eastern Wear', description: 'Embellished and embroidered outfits for formal and festive occasions.' },
  { name: 'Kurtas & Shirts', parent: 'Eastern Wear', description: 'Kurtas, kurtis and shirts to pair with trousers or palazzos.' },
  { name: 'Co-ord Sets', parent: 'Eastern Wear', description: 'Matching eastern shirt and trouser sets.' },
  { name: 'Trousers & Shalwars', parent: 'Eastern Wear', description: 'Stitched eastern bottoms: trousers, shalwars, culottes and shararas to pair with kurtas.' },
  { name: 'Abayas & Modest Wear', parent: 'Eastern Wear', description: 'Abayas, kaftan abaya sets and modest wear.' },
  { name: 'Tops & Shirts', parent: 'Western Wear', description: 'Tops, blouses, shirts and kaftan tops.' },
  { name: 'Trousers & Pants', parent: 'Western Wear', description: 'Trousers, jeans, culottes and pants.' },
  { name: 'Dresses & Maxis', parent: 'Western Wear', description: 'Dresses, maxis and gowns.' },
  { name: 'Western Co-ord Sets', parent: 'Western Wear', description: 'Matching western top and bottom sets.' },
  { name: 'Jackets & Outerwear', parent: 'Western Wear', description: 'Jackets, coats, shrugs and outerwear.' },
  { name: 'Skirts', parent: 'Western Wear', description: 'Western and chic skirts.' },
  { name: 'Handbags & Clutches', parent: 'Accessories', description: 'Clutches, handbags and potlis.' },
  { name: 'Footwear & Khussa', parent: 'Accessories', description: 'Khussas, heels, sandals and flats.' },
  { name: 'Dupattas & Shawls', parent: 'Accessories', description: 'Dupattas, shawls and stoles.' },
  { name: 'Scarves', parent: 'Accessories', description: 'Scarves and hijabs.' },
];

const sameName = (name) => ({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') });

const run = async () => {
  if (!(await connectDB())) return 1;

  let created = 0;
  let skipped = 0;
  // Parents come first in the list, so they exist before their subcategories
  for (const item of STARTER_CATEGORIES) {
    const exists = await Category.exists(sameName(item.name));
    if (exists) {
      skipped += 1;
      continue;
    }
    const { parent: parentName, ...fields } = item;
    const parent = parentName ? await Category.findOne(sameName(parentName)) : null;
    if (parentName && !parent) {
      console.warn(`  ! Skipped "${item.name}" — parent "${parentName}" does not exist`);
      skipped += 1;
      continue;
    }
    await Category.create({ ...fields, parentCategory: parent?._id || null, isActive: true });
    created += 1;
    console.log(`  + ${item.name}${parentName ? ` (under ${parentName})` : ''}`);
  }

  console.log(`✔ Categories seeded: ${created} created, ${skipped} already existed (left unchanged).`);
  return 0;
};

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ Category seeding failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
