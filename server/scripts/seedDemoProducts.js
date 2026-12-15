/**
 * Adds ~20 demo Pakistani boutique products so the shop is not empty while real
 * photography is being prepared.
 *
 *   cd server
 *   npm run seed:demo
 *
 * Safe to run any number of times:
 *  - a demo product is only created if no product with the same name exists
 *  - existing products (demo or real) are never modified or deleted — admin edits are kept
 *  - categories and user accounts are never touched; products whose category is missing are skipped
 *  - demo products are marked isDemo: true so they are easy to find and replace later
 *
 * Images: simple, clearly-labelled SVG placeholders ("DEMO IMAGE") are generated into
 * server/uploads/demo/. No real product photography is used. Replace them from the admin panel.
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import Category from '../models/Category.js';
import Product from '../models/Product.js';
import { UPLOADS_ROOT, UPLOADS_URL } from '../config/uploads.js';
import { escapeRegex } from '../utils/validators.js';

const DEMO_DIR = path.join(UPLOADS_ROOT, 'demo');

// [name, category, productType, price (PKR), stock, fabric, sizes, colours, featured, newArrival, description]
const DEMO_PRODUCTS = [
  ['Noor-e-Bahar Embroidered Lawn 3-Piece', 'Ready to Wear', 'Clothing', 8950, 18, 'Lawn', ['S', 'M', 'L', 'XL'], ['Mint', 'Ivory'], true, true,
    'Embroidered lawn shirt with a scalloped hem, printed chiffon dupatta and dyed cambric trousers.\nPerfect for summer gatherings.'],
  ['Gulzar Printed Lawn 2-Piece', 'Ready to Wear', 'Clothing', 5490, 25, 'Lawn', ['XS', 'S', 'M', 'L', 'XL'], ['Peach', 'Sky Blue'], false, true,
    'Digitally printed lawn shirt with matching straight trousers. Breathable and easy to wear every day.'],
  ['Mehrunisa Chikankari Kurta', 'Kurtas & Shirts', 'Clothing', 6750, 14, 'Cotton', ['S', 'M', 'L', 'XL'], ['White', 'Powder Pink'], false, false,
    'Hand-finished chikankari embroidery on soft cotton. A timeless kurta that pairs with any trouser or palazzo.'],
  ['Rang-e-Chaman Digital Print 3-Piece', 'Ready to Wear', 'Clothing', 7200, 10, 'Lawn', ['S', 'M', 'L'], ['Coral', 'Teal'], true, false,
    'Bold floral digital print shirt, printed dupatta and plain trousers — a bright choice for daytime events.'],
  ['Saba Unstitched Embroidered Lawn 3-Piece', 'Unstitched Suits', 'Clothing', 6990, 30, 'Lawn', ['Free Size'], ['Lilac', 'Olive'], false, true,
    'Unstitched: 3m embroidered lawn shirt, 2.5m chiffon dupatta and 2.5m dyed trouser fabric. Stitch it your way.'],
  ['Zarnish Unstitched Khaddar 3-Piece', 'Unstitched Suits', 'Clothing', 5850, 22, 'Khaddar', ['Free Size'], ['Mustard', 'Maroon'], false, false,
    'Warm khaddar shirt, shawl-style dupatta and trouser fabric for the winter season. Unstitched.'],
  ['Shehnaz Velvet Shawl Suit (Unstitched)', 'Unstitched Suits', 'Clothing', 12500, 8, 'Velvet', ['Free Size'], ['Bottle Green', 'Burgundy'], true, false,
    'From the velvet collection: embroidered velvet shirt front with a matching velvet shawl and trouser fabric.'],
  ['Sitara Embellished Chiffon Formal', 'Formal & Festive Wear', 'Clothing', 18900, 6, 'Chiffon', ['S', 'M', 'L'], ['Champagne', 'Dusty Rose'], true, false,
    'Sequinned and threadwork chiffon shirt with an organza dupatta and raw-silk trousers for evening events.'],
  ['Mahpara Velvet Formal Suit', 'Formal & Festive Wear', 'Clothing', 24500, 5, 'Velvet', ['S', 'M', 'L'], ['Emerald', 'Black'], false, true,
    'Velvet collection: rich velvet kameez with zardozi neckline, paired with a net dupatta and silk trousers.'],
  ['Raat Ki Rani Organza Festive Set', 'Formal & Festive Wear', 'Clothing', 16750, 9, 'Organza', ['XS', 'S', 'M', 'L'], ['Ivory', 'Gold'], false, true,
    'Festive wear: layered organza shirt with delicate pearl work, sharara and a scalloped dupatta.'],
  ['Eid Edit Jacquard Kurta Set', 'Formal & Festive Wear', 'Clothing', 11200, 12, 'Jacquard', ['S', 'M', 'L', 'XL'], ['Mint', 'Lemon'], false, false,
    'Festive jacquard kurta with gota detailing and matching cigarette pants — made for Eid mornings.'],
  ['Zarina Hand-Embellished Bridal Lehenga', 'Formal & Festive Wear', 'Clothing', 285000, 2, 'Raw Silk', ['S', 'M', 'L'], ['Red', 'Maroon'], true, false,
    'Bridal wear: hand-embellished raw-silk lehenga with a fully worked choli and a double dupatta. Made to order.'],
  ['Noor Jahan Walima Maxi', 'Formal & Festive Wear', 'Clothing', 165000, 3, 'Net', ['S', 'M', 'L'], ['Ivory', 'Silver'], false, true,
    'A soft ivory net maxi with silver tilla work, ideal for a walima or reception.'],
  ['Mehndi Gharara Set', 'Formal & Festive Wear', 'Clothing', 58000, 4, 'Silk', ['S', 'M', 'L'], ['Mustard', 'Green'], false, false,
    'Bright silk short shirt with a flared gharara and gota-trimmed dupatta for mehndi celebrations.'],
  ['Everyday Cotton Kurti', 'Kurtas & Shirts', 'Clothing', 2950, 40, 'Cotton', ['XS', 'S', 'M', 'L', 'XL'], ['Navy', 'Mustard', 'White'], false, false,
    'Pret: a relaxed cotton kurti with side slits — your go-to for work, university or errands.'],
  ['Linen Straight Shirt & Trouser (Pret)', 'Casual Wear', 'Clothing', 6490, 16, 'Linen', ['S', 'M', 'L', 'XL'], ['Beige', 'Olive'], false, true,
    'Ready-to-wear linen 2-piece with minimal embroidery on the yoke. Smart, simple and comfortable.'],
  ['Khaddar Winter Kurta', 'Kurtas & Shirts', 'Clothing', 4850, 0, 'Khaddar', ['S', 'M', 'L', 'XL'], ['Rust', 'Grey'], false, false,
    'Warm khaddar kurta with contrast buttons. Currently out of stock — back soon.'],
  ['Flowy Cotton Kaftan Top', 'Tops & Shirts', 'Clothing', 3850, 20, 'Cotton', ['Free Size'], ['Terracotta', 'Sage'], false, false,
    'An easy, flowy kaftan top with block-print details — pair it with jeans or culottes.'],
  ['Embroidered Fusion Kurti', 'Kurtas & Shirts', 'Clothing', 4500, 7, 'Cotton', ['S', 'M', 'L'], ['Indigo', 'White'], false, true,
    'East-meets-west kurti with a shirt collar and embroidered placket.'],
  ['Summer Sale Lawn Kurti', 'Kurtas & Shirts', 'Clothing', 2250, 3, 'Lawn', ['S', 'M', 'L'], ['Yellow', 'Pink'], false, false,
    'Sale: printed lawn kurti from last season at a special price. Limited stock.'],
];

// Soft colours for the placeholder images (named after the product colours)
const COLOR_HEX = {
  mint: '#cfe8dc', ivory: '#f4eedc', peach: '#f6d5c0', 'sky blue': '#d4e5f2', white: '#f2efe9', 'powder pink': '#f3d9de', coral: '#f2c0ae',
  teal: '#b9dad7', lilac: '#e1d6ec', olive: '#d6d8b8', mustard: '#efd9a0', maroon: '#d9b1b4', 'bottle green': '#bcd3c3', burgundy: '#d7b0b8',
  champagne: '#efe3cc', 'dusty rose': '#e9c9c6', emerald: '#bfdccc', black: '#cfc8c2', gold: '#efdcae', lemon: '#f3ecb5', red: '#ecbcb8',
  silver: '#e1e2e4', green: '#cfe1c5', navy: '#c8d0e0', beige: '#ebdcc7', rust: '#e5c0ad', grey: '#dcdad7', terracotta: '#e8c2b0', sage: '#d5e0d0',
  indigo: '#cbd0e6', yellow: '#f3e6a6', pink: '#f2d0da',
};
const hexFor = (name) => COLOR_HEX[name.toLowerCase()] || '#ebdcc7';

const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A clearly-labelled placeholder: soft gradient, dashed "stitch" frame, product name and "DEMO IMAGE"
const placeholderSvg = (name, colour, variant) => {
  const base = hexFor(colour);
  const words = name.split(' ');
  const lines = [];
  words.forEach((w) => {
    const last = lines[lines.length - 1];
    if (last && (last + ' ' + w).length <= 22) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  });
  const text = lines
    .slice(0, 3)
    .map((l, i) => `<text x="300" y="${470 + i * 40}" text-anchor="middle" font-family="Georgia, serif" font-size="30" font-style="italic" fill="#3f2e22">${escapeXml(l)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fcfaf6"/><stop offset="1" stop-color="${base}"/></linearGradient></defs>
  <rect width="600" height="800" fill="url(#g)"/>
  <rect x="28" y="28" width="544" height="744" fill="none" stroke="#a8826a" stroke-width="2" stroke-dasharray="10 8" opacity="0.6"/>
  <g fill="none" stroke="#6b4f3a" stroke-width="2" opacity="0.35">
    <path d="M240 140 L300 110 L360 140 L380 200 L350 210 L350 380 L250 380 L250 210 L220 200 Z"/>
    <path d="M270 120 Q300 150 330 120"/>
  </g>
  <text x="300" y="70" text-anchor="middle" font-family="Georgia, serif" font-size="34" font-style="italic" fill="#6b4f3a">Stitchly</text>
  ${text}
  <text x="300" y="${470 + Math.min(lines.length, 3) * 40 + 20}" text-anchor="middle" font-family="Arial, sans-serif" font-size="18" letter-spacing="3" fill="#8a7562">${escapeXml(colour.toUpperCase())} · ${variant}</text>
  <rect x="180" y="690" width="240" height="44" rx="22" fill="#3f2e22" opacity="0.85"/>
  <text x="300" y="719" text-anchor="middle" font-family="Arial, sans-serif" font-size="17" letter-spacing="4" fill="#f8f3ea">DEMO IMAGE</text>
</svg>`;
};

// Writes the placeholder files for a product (only if missing) and returns their public paths
const ensureImages = async (name, colours) => {
  await fs.mkdir(DEMO_DIR, { recursive: true });
  const slug = slugify(name);
  const files = [
    [`${slug}-1.svg`, colours[0], 'FRONT'],
    [`${slug}-2.svg`, colours[1] || colours[0], 'DETAIL'],
  ];
  for (const [file, colour, variant] of files) {
    const target = path.join(DEMO_DIR, file);
    try {
      await fs.access(target);
    } catch {
      await fs.writeFile(target, placeholderSvg(name, colour, variant), 'utf8');
    }
  }
  return files.map(([file]) => `${UPLOADS_URL}/demo/${file}`);
};

const run = async () => {
  if (!(await connectDB())) return 1;

  const categories = await Category.find().select('name isActive').lean();
  const categoryByName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));

  let created = 0;
  let existing = 0;
  let skipped = 0;
  let imagesRestored = 0;

  for (const [name, categoryName, productType, price, stock, fabric, sizes, colors, isFeatured, isNewArrival, description] of DEMO_PRODUCTS) {
    const category = categoryByName.get(categoryName.toLowerCase());
    if (!category) {
      console.warn(`  ! Skipped "${name}" — category "${categoryName}" does not exist`);
      skipped += 1;
      continue;
    }

    const found = await Product.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') }).select('isDemo images').lean();
    if (found) {
      existing += 1;
      // A fresh clone has no uploads folder: recreate missing demo placeholder files (never changes the product)
      if (found.isDemo && found.images.some((img) => img.startsWith(`${UPLOADS_URL}/demo/`))) {
        const before = (await fs.readdir(DEMO_DIR).catch(() => [])).length;
        await ensureImages(name, colors);
        imagesRestored += (await fs.readdir(DEMO_DIR)).length - before;
      }
      continue;
    }

    const images = await ensureImages(name, colors);
    await Product.create({
      name,
      description,
      price,
      category: category._id,
      images,
      sizes,
      colors,
      fabric,
      stock,
      productType,
      isFeatured,
      isNewArrival,
      isActive: true,
      isDemo: true,
    });
    created += 1;
    console.log(`  + ${name}  (${categoryName}, Rs ${price.toLocaleString('en-PK')})`);
  }

  console.log(
    `✔ Demo products: ${created} created, ${existing} already existed (left unchanged), ${skipped} skipped` +
      (imagesRestored ? `, ${imagesRestored} placeholder image(s) restored` : '') +
      '.'
  );
  return 0;
};

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ Demo seeding failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
