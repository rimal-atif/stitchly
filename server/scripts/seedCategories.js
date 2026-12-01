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

const STARTER_CATEGORIES = [
  { name: 'Eastern Wear', description: 'Shalwar kameez, kurtas and traditional Pakistani outfits.' },
  { name: 'Western Wear', description: 'Tops, dresses, trousers and contemporary western styles.' },
  { name: 'Unstitched', description: 'Unstitched fabric suits — lawn, cotton, khaddar and more.' },
  { name: 'Formal Wear', description: 'Embellished and embroidered outfits for formal occasions.' },
  { name: 'Bridal Wear', description: 'Bridal lehengas, shararas and wedding couture.' },
  { name: 'Casual Wear', description: 'Comfortable everyday ready-to-wear pieces.' },
  { name: 'Accessories', description: 'Dupattas, shawls, scarves and finishing touches.' },
  { name: 'Bags', description: 'Clutches, handbags and potlis.' },
  { name: 'Footwear', description: 'Khussas, heels, sandals and flats.' },
  { name: 'Jewelry', description: 'Earrings, necklaces, bangles and traditional jewelry.' },
  { name: 'New Arrivals', description: 'The latest additions to the boutique.' },
  { name: 'Sale', description: 'Discounted pieces for a limited time.' },
];

const run = async () => {
  if (!(await connectDB())) return 1;

  let created = 0;
  let skipped = 0;
  for (const item of STARTER_CATEGORIES) {
    const exists = await Category.exists({ name: new RegExp(`^${escapeRegex(item.name)}$`, 'i') });
    if (exists) {
      skipped += 1;
      continue;
    }
    await Category.create({ ...item, isActive: true });
    created += 1;
    console.log(`  + ${item.name}`);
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
