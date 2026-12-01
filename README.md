# Stitchly — AI-Powered Boutique Management and Customer Ordering System

**Stitchly** is an online Pakistani fashion boutique with a built-in management system, built for a university Web Engineering project strictly on the **MERN** stack (MongoDB, Express, React, Node.js). The project is developed in phases (maximum 10).

| Phase | Scope | Status |
| ----- | ----- | ------ |
| 1 | MERN foundation, storefront shell, health check | ✅ Done |
| 2 | MongoDB data models, secure admin authentication, admin dashboard foundation | ✅ Done |
| 3 | Admin product & category management, image uploads, category seeding | ✅ Done |
| 4 | Stitchly branding, customer storefront, public store API, customer registration/login/account | ✅ Done |
| 5 | Full product page, related products, wishlist, reviews & ratings, admin review moderation, enhanced search & filters | ✅ Done |
| 6 | Shopping bag (persistent cart), checkout with Cash on Delivery, safe order placement, order confirmation, customer orders | ✅ Done |
| 7+ | To be announced | — |

> Brand settings (name, tagline, hero images, social links) live in one file: `client/src/config/site.js`. The browser title is in `client/index.html`.

---

## 1. Project structure

```
stitchly web/                              (project root)
├── client/                                React + Vite frontend
│   ├── public/favicon.svg
│   ├── src/
│   │   ├── components/
│   │   │   ├── Logo.jsx, Navbar.jsx, Footer.jsx, BackendStatus.jsx
│   │   │   ├── AdminRoute.jsx             Admin-only pages
│   │   │   ├── CustomerRoute.jsx          Customer-only pages (/account, /wishlist, /cart, /checkout, /my-orders…)
│   │   │   ├── store/                     ProductCard, ProductGrid, CategoryTile, PasswordField,
│   │   │   │                              WishlistButton, Stars (+ StarInput), ReviewsSection,
│   │   │   │                              CartSummary, OrderDetails
│   │   │   └── admin/                     Admin UI components (tables, forms, uploader, modals…)
│   │   ├── config/                        site.js, adminNav.js, productOptions.js
│   │   ├── context/
│   │   │   ├── AuthContext.jsx            One auth context for admins + customers
│   │   │   ├── WishlistContext.jsx        Saved-product ids for all heart buttons
│   │   │   └── CartContext.jsx            Server-validated bag for the navbar, bag page and checkout
│   │   ├── hooks/                         useDebounce, useStoreCategories
│   │   ├── layouts/                       MainLayout (storefront), AdminLayout (sidebar)
│   │   ├── pages/
│   │   │   ├── Home, Shop, Categories, ProductDetails, About, NotFound
│   │   │   ├── Login, Register, Account, Wishlist, Cart, Checkout, OrderSuccess, MyOrders
│   │   │   └── admin/                     AdminLogin, AdminDashboard, AdminProducts…, AdminCategories, AdminReviews
│   │   ├── services/api.js                Axios instance + every API call
│   │   ├── styles/                        global, store, store-product, store-cart, admin, admin-catalog
│   │   └── utils/format.js
│   └── package.json
│
├── server/                                Node + Express backend
│   ├── config/                            db.js, uploads.js, reviews.js (moderation), orders.js (delivery fee)
│   ├── controllers/
│   │   ├── authController.js              register, login, me, update profile
│   │   ├── storeController.js             PUBLIC categories, products, related products
│   │   ├── reviewController.js            Public reviews + customer write/edit/delete
│   │   ├── wishlistController.js          Customer wishlist
│   │   ├── adminReviewController.js       Admin review moderation
│   │   ├── cartController.js              Customer shopping bag
│   │   ├── orderController.js             Checkout + customer's own orders
│   │   ├── categoryController.js, productController.js, adminController.js, healthController.js
│   ├── middleware/                        protect, adminOnly, customerOnly, optionalAuth, errors, uploads, ObjectId check
│   ├── models/                            User, Category, Product, Order, Review, WishlistItem, Cart
│   ├── routes/                            index, health, auth, store, wishlist, review, cart, order, admin, category, product, adminReview
│   ├── services/
│   │   ├── catalogService.js              What customers may see (active products in visible categories)
│   │   ├── reviewService.js               Rating statistics, public reviewer names
│   │   ├── cartService.js                 Checks a cart against live products (stock, options, prices)
│   │   └── orderService.js                Order placement: atomic stock updates + transaction / rollback
│   ├── scripts/                           seedAdmin.js, seedCategories.js
│   ├── uploads/                           Uploaded images (git-ignored)
│   ├── utils/                             ApiError, generateToken, validators, fileStorage
│   └── server.js
│
├── .env.example, .gitignore, package.json, README.md
```

## 2. Technologies

| Layer      | Technology                                          |
| ---------- | --------------------------------------------------- |
| Frontend   | React 19, Vite 8, React Router 7, Axios             |
| Backend    | Node.js, Express 5, dotenv, cors, multer            |
| Database   | MongoDB, Mongoose 9                                 |
| Security   | bcryptjs (password hashing), jsonwebtoken (JWT)     |
| Dev tools  | nodemon, concurrently                               |

No PHP, MySQL, Next.js, Laravel, Python or Firebase. No UI component library — plain CSS. **Phases 4 and 5 added no new dependencies.**

## 3. Setup

**Prerequisites:** Node.js 18+ (tested with Node 24) and MongoDB (local or Atlas).

```bash
npm run install:all                                   # install root, server and client packages
cp server/.env.example server/.env                    # PowerShell: Copy-Item server/.env.example server/.env
cd server
npm run seed:admin                                    # create the first admin (from ADMIN_* in .env)
npm run seed:categories                               # create the 12 starter categories
npm run seed:demo                                     # optional: 20 demo products with placeholder images
cd ..
npm run dev                                           # start backend (5000) + frontend (5173)
```

### Environment variables (`server/.env`)

| Variable         | Purpose                                         | Example                                   |
| ---------------- | ----------------------------------------------- | ----------------------------------------- |
| `PORT`           | Express port                                    | `5000`                                    |
| `MONGO_URI`      | MongoDB connection string                       | `mongodb://127.0.0.1:27017/boutique_db`   |
| `CLIENT_URL`     | Frontend origin allowed by CORS                 | `http://localhost:5173`                   |
| `NODE_ENV`       | `development` / `production`                    | `development`                             |
| `JWT_SECRET`     | Signs login tokens — **required**               | long random string                        |
| `JWT_EXPIRES_IN` | Login lifetime                                  | `1d`                                      |
| `ADMIN_NAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | First admin account (used only by `npm run seed:admin`) | |
| `REVIEWS_REQUIRE_APPROVAL` | `false` (default): new reviews appear immediately and the admin can hide them. `true`: new and edited reviews wait for admin approval | `false` |
| `DELIVERY_FEE` | Flat delivery charge in PKR | `250` |
| `FREE_DELIVERY_THRESHOLD` | Subtotal (PKR) from which delivery is free; `0` = never free | `10000` |

Changing `ADMIN_EMAIL`/`ADMIN_PASSWORD` in `.env` does not change an existing admin — run `npm run seed:admin` again to create an admin with the new details.

### Commands

| Command | Where | What it does |
| ------- | ----- | ------------ |
| `npm run dev` | root | Backend + frontend together |
| `npm run dev` | `server/` or `client/` | Run one app |
| `npm run build` | root or `client/` | Production build of the frontend |
| `npm run seed:admin` | `server/` | Create the first admin (safe to repeat) |
| `npm run seed:categories` | `server/` | Create starter categories (safe to repeat) |
| `npm run seed:demo` | `server/` | Create the 20 demo products + placeholder images (safe to repeat) |

### Demo products (`npm run seed:demo`)

`server/scripts/seedDemoProducts.js` adds **20 demo Pakistani boutique products** so the shop is never empty while real photography is prepared:

| Category | Demo products |
| -------- | ------------- |
| Eastern Wear | Noor-e-Bahar Embroidered Lawn 3-Piece, Gulzar Printed Lawn 2-Piece, Mehrunisa Chikankari Kurta, Rang-e-Chaman Digital Print 3-Piece |
| Unstitched | Saba Unstitched Embroidered Lawn 3-Piece, Zarnish Unstitched Khaddar 3-Piece, Shehnaz Velvet Shawl Suit (Unstitched) |
| Formal Wear (incl. festive & velvet) | Sitara Embellished Chiffon Formal, Mahpara Velvet Formal Suit, Raat Ki Rani Organza Festive Set, Eid Edit Jacquard Kurta Set |
| Bridal Wear | Zarina Hand-Embellished Bridal Lehenga, Noor Jahan Walima Maxi, Mehndi Gharara Set |
| Casual Wear (pret) | Everyday Cotton Kurti, Linen Straight Shirt & Trouser (Pret), Khaddar Winter Kurta (out of stock on purpose) |
| Western Wear | Flowy Cotton Kaftan Top, Embroidered Fusion Kurti |
| Sale | Summer Sale Lawn Kurti (low stock) |

Prices range from Rs 2,250 to Rs 285,000, with realistic fabrics (lawn, chiffon, velvet, organza, khaddar, silk, net…), sizes, colours, stock levels, 5 featured and 8 new-arrival products.

- **Safe & idempotent:** a product is only created if no product with the same name exists; existing products (demo or real) are never modified or deleted, so admin edits survive re-runs. Categories and user accounts are never touched; a product whose category is missing is skipped. The database is never reset.
- **Marked as demo:** demo products have `isDemo: true` (shown as a blue **Demo** flag in the admin product list; not exposed to customers).
- **Placeholder images (no real photography):** for each product the script writes two clearly-labelled SVG placeholders to `server/uploads/demo/` — a soft gradient in the product's colour, a simple garment outline, the product name, the colour and a **"DEMO IMAGE"** label. They are served by Express like uploaded images and work everywhere (cards, gallery thumbnails, bag, checkout, orders, admin). After a fresh clone the script recreates any missing placeholder files.
- **Replacing them later:** open the product in Admin → Products → Edit, remove the demo images, upload real photos and save. Or delete demo products entirely (their placeholder files are deleted with them).

## 4. Routes

### Customer storefront

| Route | Page | Access |
| ----- | ---- | ------ |
| `/` | Homepage — hero, categories, featured, new arrivals | Everyone |
| `/shop` | Shop — search, category, price, availability, collections, sort, pagination | Everyone |
| `/categories` | All active categories with subcategories | Everyone |
| `/products/:id` | Full product page, reviews, related products | Everyone |
| `/about` | About Stitchly | Everyone |
| `/login`, `/register` | Customer login / registration | Guests |
| `/account` | Customer profile | **Customers only** |
| `/wishlist` | Saved products (heart icon in the header) | **Customers only** (guests are sent to login and returned) |
| `/cart` | Shopping bag | **Customers only** (guests are sent to login) |
| `/checkout` | Delivery details, order summary, Cash on Delivery | **Customers only** (guests return here after login) |
| `/order-success/:orderId` | Order confirmation (own orders only) | **Customers only** |
| `/my-orders`, `/my-orders/:orderId` | Order history and order details (own orders only) | **Customers only** |

### Admin (separate login and layout)

| Route | Page |
| ----- | ---- |
| `/admin/login` | Admin login (customer accounts are refused) |
| `/admin/dashboard` | Live statistics |
| `/admin/products…` | Product management |
| `/admin/categories` | Category management |
| `/admin/reviews` | **Review moderation (Phase 5)** |
| `/admin/orders`, `/customers`, `/inventory` | Placeholders for later phases (orders are already counted on the dashboard) |

**Role-aware routing:** guests visiting `/account` or `/wishlist` go to `/login` and return afterwards; customers visiting `/admin/*` go back to the store; admins visiting `/login`, `/register`, `/account` or `/wishlist` go to `/admin/dashboard`. Admins never see hearts, wishlist links or the review form.

