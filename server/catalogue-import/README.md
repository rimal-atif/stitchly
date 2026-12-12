# Stitchly catalogue import (Phase B — preparation)

This folder holds everything needed to add the boutique's **real** products in one go.
Nothing here changes the shop until an import is approved. The checker below is a **dry run**:
it reads the CSV, the photos and the database and reports problems; it never writes anything.

```
server/catalogue-import/
├── README.md                 ← this guide
├── products-template.csv     ← 45 empty rows, categories already filled in (copy this)
├── products-example.csv      ← ONE example row showing the format (not a real product)
├── products.csv              ← YOUR filled-in copy (create it; kept out of Git)
├── .gitignore                ← keeps photos and products.csv out of Git
└── images/
    ├── README.md
    ├── <product-folder>/     ← one folder per product, named after the product
    │   ├── 01-cover.webp     ← first image = cover (shown on product cards)
    │   ├── 02.webp
    │   └── … up to 06.webp
    └── …
```

## 1. Fill in the CSV

1. Copy `products-template.csv` to `products.csv` (same folder).
2. Open it in Excel / Google Sheets / LibreOffice and fill in one row per product.
   The 45 rows already have `parentCategory`, `subcategory` and `productType` filled in for the target mix
   (Eastern 25 · Western 10 · Accessories 10). Change a row's subcategory if your stock is different —
   the checker shows how many products you have per main category.
3. Save as **CSV UTF-8 (Comma delimited)**. Rows you leave empty are skipped.

| Column | Required | Format / allowed values |
|---|---|---|
| `productName` | yes | 2–120 characters, unique (not already in the shop, not twice in the file) |
| `description` | yes | up to 3000 characters; 150–400 recommended (design, what is included, fabric, care) |
| `parentCategory` | yes | `Eastern Wear`, `Western Wear` or `Accessories` |
| `subcategory` | yes | an existing active subcategory **of that parent** (list below) |
| `productType` | yes | `Clothing`, `Accessories`, `Bags`, `Footwear`, `Jewelry`, `Other` |
| `price` | yes | whole rupees, e.g. `8500` or `8,500` (no "Rs", no decimals) |
| `salePrice` | no | whole rupees **below** `price`; empty = not on sale |
| `colours` | yes | one or more, separated by `\|` e.g. `Ivory\|Gold` |
| `fabric` | no* | e.g. `Lawn`, `Chiffon`, `Khaddar` (*recommended for clothing — the AI Stylist uses it) |
| `sizes` | yes | separated by `\|` e.g. `S\|M\|L\|XL`, `36\|37\|38`, or `Free Size` / `One Size` |
| `stock` | yes | whole number, 0 or more |
| `occasions` | no* | `Wedding`, `Party`, `University`, `Office`, `Casual`, `Formal Event`, `Festive Occasion` |
| `seasons` | no* | `Summer`, `Winter`, `Monsoon`, `Spring/Autumn`, `All Season` |
| `styles` | no* | `Eastern`, `Western`, `Traditional`, `Modern`, `Casual`, `Formal` |
| `imageFiles` | yes | 1–6 paths inside `images/`, separated by `\|`; the **first is the cover** |
| `isFeatured` | no | `true` / `false` (empty = false) |
| `isNewArrival` | no | `true` / `false` (empty = false) |

\* Tags are optional but recommended: they drive collections (Wedding, Eid, Summer, Sale…) and the AI Stylist.
Several values are separated by `|`, e.g. `Party|Festive Occasion`. Upper/lower case does not matter.

**Subcategories**

- Eastern Wear: Ready to Wear · Unstitched Suits · Casual Wear · Formal & Festive Wear · Kurtas & Shirts · Co-ord Sets · Bridal Wear
- Western Wear: Tops & Shirts · Trousers & Pants · Dresses & Maxis · Western Co-ord Sets · Jackets & Outerwear · Skirts
- Accessories: Jewellery (`Jewelry`) · Handbags & Clutches (`Bags`) · Footwear & Khussa (`Footwear`) · Dupattas & Shawls (`Accessories`) · Scarves (`Accessories`)

New categories are not created by the import — ask for them first.

## 2. Prepare the photos

See `images/README.md`. In short: one folder per product named after the product
(`Noor Lawn 3-Piece` → `images/noor-lawn-3-piece/`), files `01-cover.webp`, `02.webp` … `06.webp`,
portrait 4:5 (e.g. 1200×1500 px), at most **2 MB** each, JPG / PNG / WebP only.

Use only photographs the boutique took itself or has written permission to use.
Never download or copy photos from other brands' websites, Instagram or marketplaces.

## 3. Run the dry run

```
cd server
node scripts/importProducts.js
```

Options: `--file <csv>` (default `catalogue-import/products.csv`) and `--images <folder>`
(default `catalogue-import/images`). Try it on the example: `node scripts/importProducts.js --file catalogue-import/products-example.csv`.

It checks, for every row:

- the main category and subcategory exist, are active, and the subcategory belongs to that parent;
- the product name is valid and not a duplicate (inside the file **and** against every product already in the shop, demo products included);
- the example row is not left in;
- price and sale price are valid whole rupees, sale price below price; stock is 0 or more;
- colours and sizes are present; product type is one of the schema's values (and sensible for the category);
- occasions / seasons / styles use the allowed values;
- every image: inside `images/`, exists, JPG/PNG/WebP, **really** that type (file signature, same check as the admin upload), ≤ 2 MB, size readable, at most 6, plus warnings for small or non-portrait photos, identical pictures and files no row uses;
- finally the row is validated against the real product schema (without saving).

Errors (✖) must be fixed; warnings (!) are advice. The summary shows rows ready, the count per main
category against the target, and how many photos are not WebP yet. Exit code 1 means errors were found.
`--apply` is intentionally disabled: the real import is added only after the owner approves.

## About WebP

The shop's current upload system stores JPG, PNG and WebP files **as they are** (it does not convert).
So for WebP on the site, either export the photos as WebP before putting them in `images/`
(any photo editor, or a free converter such as Squoosh), or approve adding an image library
(`sharp`) to the import step so it converts and resizes automatically. The dry run accepts all three
formats and tells you how many are not WebP yet. When imported, files are copied into
`server/uploads/products/` with new random names — exactly like an admin upload.
