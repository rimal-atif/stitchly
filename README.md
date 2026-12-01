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

