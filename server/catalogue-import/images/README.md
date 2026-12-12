# Product photos

Put each product's photos in its own folder here. Photos are kept out of Git (see `../.gitignore`).

```
images/
├── noor-lawn-3-piece/        ← folder name = product name in lower case, spaces → "-"
│   ├── 01-cover.webp         ← cover: front view, plain background (shown on product cards)
│   ├── 02.webp               ← back / side view
│   ├── 03.webp               ← close-up of embroidery or fabric
│   └── 04.webp               ← dupatta / details / styled shot   (up to 06)
└── gold-kundan-jhumkay/
    └── 01-cover.webp
```

In the CSV, list them in display order, cover first:

`noor-lawn-3-piece/01-cover.webp|noor-lawn-3-piece/02.webp|noor-lawn-3-piece/03.webp`

**Folder name rule:** lower case, letters/numbers only, spaces become `-`, other symbols are dropped.
`Rang-e-Chaman 3-Piece (Pret)` → `rang-e-chaman-3-piece-pret`. The dry run tells you the expected name if it differs.

**Photo checklist**

- Taken by the boutique or used with written permission — never copied from other brands, Instagram or marketplaces.
- JPG, PNG or WebP (WebP preferred), at most **2 MB** each, at most **6** per product.
- Portrait 4:5, at least 1200 px on the short side (e.g. 1200×1500). Same background and lighting across products.
- The colour in the photo matches the `colours` column; one photo per colour if a product comes in several.
- File names: `01-cover`, `02`, `03` … so the order is obvious.
