# Stitchly application guide

How the shop and the admin panel work, page by page, with every API route. To install, run, test or deploy the project see
the [main README](../README.md).

| Topic | Guide |
| --- | --- |
| Support chat, assistant, handover to a person, WhatsApp | [PHASE4-AI-SUPPORT.md](../server/docs/PHASE4-AI-SUPPORT.md) |
| Ordering, tracking and reordering in the chat | [Milestone 1](../server/docs/MILESTONE1-CONVERSATIONAL-ORDERING.md) · [2](../server/docs/MILESTONE2-CHAT-CART-LANGUAGE.md) · [3](../server/docs/MILESTONE3-ORDER-TRACKING-MODIFICATION.md) · [4](../server/docs/MILESTONE4-AI-REORDER-ASSISTANT.md) |
| Automatic order checks and the admin automation page | [MILESTONE5-ADMIN-SMART-AUTOMATION.md](../server/docs/MILESTONE5-ADMIN-SMART-AUTOMATION.md) |
| Admin Assistant | [ADMIN-ASSISTANT.md](../server/docs/ADMIN-ASSISTANT.md) |
| Events and e-mails | [EMAIL-AUTOMATION.md](../server/docs/EMAIL-AUTOMATION.md) · [n8n workflows](../automation/n8n/README.md) |
| Alerts and business reports | [MONITORING.md](../server/docs/MONITORING.md) · [BUSINESS-REPORTS.md](../server/docs/BUSINESS-REPORTS.md) |

**How the project was built**

| Phase | Scope |
| ----- | ----- |
| 1 | MERN foundation, storefront shell, health check |
| 2 | Data models, secure admin sign-in, dashboard |
| 3 | Product and category management, image uploads, category seed |
| 4 | Branding, public store API, customer registration, login and account |
| 5 | Product page, related products, wishlist, reviews and moderation, search and filters |
| 6 | Shopping bag, checkout with Cash on Delivery, safe order placement, customer orders |
| 7 | Admin orders, inventory and customers |
| 8 | AI stylist, AI assistant, support chat with handover (Chatwoot), ordering, tracking and reordering in the chat |
| 9 | Order e-mails and automation (n8n, Brevo), automatic order checks, admin automation page, Admin Assistant |
| 10 | Production: website on Vercel, backend on an Azure VM, WhatsApp |

> **Frontend data layer:** the React app loads server data with **TanStack Query** and handles pages/URLs with **TanStack Router** (both are plain frontend libraries inside the existing React + Vite app — the Express API, MongoDB and JWT login are unchanged). See [section 2a](#2a-frontend-data--routing-tanstack-query--tanstack-router).

> Brand settings (name, tagline, hero products, social links) live in one file: `client/src/config/site.js`. A new shop does not have those hero products, so its homepage shows featured products instead. The browser title is in `client/index.html`.

---

## 1. Project structure

```
stitchly/                                  (project root)
├── client/                                React + Vite frontend
│   ├── public/favicon.svg
│   ├── src/
│   │   ├── main.jsx                       Starts React: QueryClientProvider + RouterProvider
│   │   ├── router.jsx                     TanStack Router: every page and URL (the route tree)
│   │   ├── components/
│   │   │   ├── Logo.jsx, Navbar.jsx, Footer.jsx, BackendStatus.jsx
│   │   │   ├── AdminRoute.jsx             Guard for admin pages (waits for the session check)
│   │   │   ├── CustomerRoute.jsx          Guard for customer pages (/account, /wishlist, /cart, /checkout, /my-orders…)
│   │   │   ├── Redirect.jsx               Sends the visitor to another page once (used by guards and login pages)
│   │   │   ├── NavLink.jsx                Menu link that knows whether its page is open
│   │   │   ├── store/                     ProductCard, ProductGrid, CategoryTile, PasswordField,
│   │   │   │                              WishlistButton, Stars (+ StarInput), ReviewsSection,
│   │   │   │                              CartSummary, CartToast, OrderDetails, OrderTimeline
│   │   │   └── admin/                     Admin UI components (tables, forms, uploader, modals…)
│   │   ├── config/                        queryClient.js (TanStack Query setup + cache helpers),
│   │   │                                  site.js, adminNav.js, productOptions.js, orderStatus.js
│   │   ├── context/
│   │   │   ├── AuthContext.jsx            One auth context for admins + customers (session check via TanStack Query)
│   │   │   ├── WishlistContext.jsx        Saved-product ids for all heart buttons
│   │   │   └── CartContext.jsx            Server-validated bag for the navbar, bag page and checkout
│   │   ├── hooks/                         useAdminMutations (all admin actions), useStoreCategories,
│   │   │                                  useUrlSearchParams, useUrlFilters, useDebounce
│   │   ├── layouts/                       RootLayout (app-wide providers + "page not found"),
│   │   │                                  MainLayout (storefront), AdminLayout (sidebar)
│   │   ├── pages/
│   │   │   ├── Home, Shop, Categories, ProductDetails, About, NotFound
│   │   │   ├── Contact, Stylist, WhatsAppConnect
│   │   │   ├── Login, Register, Account, Wishlist, Cart, Checkout, OrderSuccess, MyOrders
│   │   │   └── admin/                     AdminLogin, AdminDashboard, AdminProducts…, AdminCategories, AdminReviews,
│   │   │                                  AdminOrders…, AdminInventory, AdminCustomers…, AdminAutomation, AdminAssistant
│   │   ├── services/api.js                Axios instance + every API call
│   │   ├── styles/                        global, store, store-product, store-cart, orders, admin, admin-catalog, admin-manage
│   │   └── utils/                         format.js, linkTo.js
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
│   ├── scripts/                           Seeding and catalogue import/maintenance tools (run by hand)
│   ├── docs/                              AI support, email automation and milestone guides
│   ├── tests/api/                         API test suites (npm run test:api)
│   ├── uploads/                           Uploaded images (git-ignored)
│   ├── utils/                             ApiError, generateToken, validators, fileStorage
│   └── server.js
│
├── automation/n8n/                        Exported n8n workflows and their guide
├── docker/                                Local MongoDB and n8n, Docker guide
├── deploy/                                vercel/ (frontend guide), azure/ (backend stack, scripts, guide)
├── docs/                                  This guide, screenshots
├── .gitignore, package.json, README.md
```

## 2. Technologies

| Layer      | Technology                                          |
| ---------- | --------------------------------------------------- |
| Frontend   | React 19, Vite 8, TanStack Query 5, TanStack Router 1, Axios |
| Backend    | Node.js, Express 5, dotenv, cors, multer            |
| Database   | MongoDB, Mongoose 9                                 |
| Security   | bcryptjs (password hashing), jsonwebtoken (JWT)     |
| Dev tools  | nodemon, concurrently                               |

No PHP, MySQL, Next.js, Laravel, Python or Firebase. No UI component library — plain CSS.

## 2a. Frontend data & routing (TanStack Query + TanStack Router)

The app is still a classic **MERN** project: the browser talks to the **Express REST API** through **Axios** (`client/src/services/api.js`), the API reads and writes **MongoDB** with Mongoose, and logins use a **JWT** stored in `localStorage` (`stitchly_token`). TanStack Query and TanStack Router are ordinary React libraries inside the Vite app — there is no TanStack Start, no server-side rendering and no Next.js.

### How the app starts

`client/src/main.jsx` renders `<QueryClientProvider client={queryClient}>` (the data cache) around `<RouterProvider router={router}>` (the pages). The root route (`layouts/RootLayout.jsx`) then renders the `AuthProvider`, `WishlistProvider` and `CartProvider` once for every page — they use router hooks, so they live inside the router, and they never remount when the page changes.

### TanStack Query — server data

**Setup** (`config/queryClient.js`): one shared `QueryClient`.

| Default | Value | Why |
| ------- | ----- | --- |
| `staleTime` | 1 minute | Revisiting a shop page within a minute makes no new request |
| `gcTime` | 5 minutes | Unused data is dropped from memory after 5 minutes |
| `retry` | once, only for no answer / 5xx | A 400 or 404 will not change on a second try |
| `refetchOnWindowFocus` | off | Lists do not reload just because the tab was focused |
| `refetchOnReconnect` | on | Data reloads when the internet comes back |
| Admin keys (`['admin', …]`) | `staleTime: 0` | Admin data is re-checked every time an admin page opens (the cached copy shows instantly meanwhile) |
| Customer keys (`['customer', …]`) | `staleTime: 0` | The bag, wishlist and own reviews are always re-checked |

**Query keys** — the first part says *whose* data it is, which makes clean-up simple:

| Key | Data | Used in |
| --- | ---- | ------- |
| `['auth', 'me']` | The logged-in user (session check) | `AuthContext` |
| `['store', 'categories']` | Category tree | `useStoreCategories` |
| `['store', 'products', filters]` | Product lists (one entry per filter combination) | Home, Shop |
| `['store', 'product', id]`, `['store', 'related', id]` | One product and its related products | ProductDetails |
| `['store', 'reviews', productId]` | First page of reviews for guests and admins | ReviewsSection |
| `['customer', userId, 'cart' \| 'wishlist-ids' \| 'wishlist']` | One customer's bag and wishlist | CartContext, WishlistContext, Wishlist page |
| `['customer', userId, 'reviews', productId]` | Reviews as seen by that customer (includes their own `myReview`) | ReviewsSection |
| `['admin', area, …]` | Admin lists and details, e.g. `['admin', 'products', filters]`, `['admin', 'order', id]`, `['admin', 'dashboard-stats']` | Admin pages |

The JWT is **never** part of a query key.

**After a change (cache invalidation):**

- Every admin action is a `useMutation` in `hooks/useAdminMutations.js`. On success it updates the changed item from the server's answer and calls `invalidateAdmin([...areas])` for the other admin lists that depend on it, plus `markStoreStale()` so shop pages reload their data the next time they are shown. A per-action lock stops a fast double-click from sending the same action twice.
- Cart actions store the full, server-validated cart the API returns; wishlist hearts change instantly and are changed back if the server refuses. A slower background reload can never overwrite a newer action.
- Writing, editing or deleting a review reloads the reviews and marks shop data stale (the product's rating changed).

**Session clean-up:** `clearSessionData()` removes everything under `['auth']`, `['customer']` and `['admin']` (shop data under `['store']` is kept). It runs on logout, on an automatic logout after a 401, and **before** a new login is shown, so one account's bag, wishlist, reviews or admin data can never appear for another account. Because customer keys contain the user id, a cached copy is also never shown to a different customer.

**Loading / error states:** pages read `isPending`, `isError`, `isFetching` and `isPlaceholderData` from their query; paged lists use `placeholderData: keepPreviousData` so the old page stays visible while the next one loads.

### Authentication & protected pages

`AuthContext` is the only source of login state. `useAuth().status` is one of:

| Status | Meaning | What protected pages show |
| ------ | ------- | ------------------------- |
| `guest` | No saved login | Redirect to `/login` (customers) or `/admin/login` (admin), then back to the page afterwards |
| `checking` | A saved login is being verified with `GET /api/auth/me` | "Loading your account…" / "Verifying your session…" |
| `authenticated` | The server confirmed the user and role | The page |
| `unavailable` | A saved login exists but the server cannot be reached (no answer, timeout or 5xx) | "We can't reach the server right now…" with a **Try again** button — the login is **kept** |

Only a **401** ends the session. Temporary failures are retried 3 times with growing pauses, then every 15 s, whenever the connection comes back, and when "Try again" is pressed. Logging in, out or switching account in another browser tab is followed by every open tab (the `storage` event on `stitchly_token`).

`CustomerRoute` and `AdminRoute` are layout routes: they render nothing private until `status` is `authenticated` with the right role. Admins opening customer pages go to `/admin/dashboard`; customers opening admin pages go to `/`.

### TanStack Router — pages and URLs

All routes are defined in code in `client/src/router.jsx` (no file-based routing, no code generation):

```
root (RootLayout: providers)            not found → storefront "Page not found" (also for unknown /admin/… URLs)
├── storefront layout (MainLayout)
│   ├── /  /shop  /categories  /products/$id  /about  /contact  /stylist  /login  /register
│   └── customer guard (CustomerRoute)
│       └── /account  /whatsapp  /wishlist  /cart  /checkout  /order-success/$orderId  /my-orders  /my-orders/$orderId
├── /admin/login
└── /admin (AdminRoute guard) → admin layout (AdminLayout)
    ├── /admin → redirects to /admin/dashboard
    └── dashboard, products, products/new, products/$id, products/$id/edit, categories, reviews,
        orders, orders/$id, inventory, customers, customers/$id, automation, assistant
```

- **Search parameters stay plain strings** (`?page=2&category=…`), exactly as before — the router is set up with `URLSearchParams`-based `parseSearch` / `stringifySearch`. Pages read and change them with `hooks/useUrlSearchParams.js` (or `useUrlFilters.js` for admin lists), so filters survive refreshes and the Back button.
- **Scroll:** a new page starts at the top; Back/Forward return to where you were (`scrollRestoration`); filter, sort and page changes keep the scroll position; `#reviews` links scroll to the reviews.
- **Links:** use `<Link to="/shop" search={{ category: id }}>` (the query string goes in `search`, not in `to`). `utils/linkTo.js` turns a saved URL such as `/shop?new=true` into those props. Menu links use `components/NavLink.jsx`.
- **Redirects** inside components use `components/Redirect.jsx` (it navigates once). The `/admin` index redirect uses `beforeLoad` + `redirect()`.
- No route loaders and no link preloading are used — pages load their data with TanStack Query, so there are no duplicate requests.
- TanStack Router puts itself on `window.__TSR_ROUTER__` for its developer tools; the production build removes that global again.

### Conventions for contributors

- Load server data with `useQuery` and change it with `useMutation`; give every query a key from the table above (`['store', …]` public, `['customer', userId, …]` per customer, `['admin', area, …]` admin) and never put the token in a key.
- After an admin change, invalidate the affected `['admin', area]` lists and call `markStoreStale()` if shoppers can see the data.
- Never render TanStack Router's `<Navigate>` in a guard (use `Redirect`), and never derive state that writes back to the URL from `useLocation()` — while the next page loads, the router already reports the new URL although the old page is still on screen. Read a page's own query with `useUrlSearchParams` / `useSearch({ strict: false })`.
- State that follows a prop or newer server data is adjusted while rendering (compare with the value it was last set from), not with `setState` inside `useEffect`.
- Test data must use its own prefix (e.g. `@m6f.test`, "M6F …"); the API test suites own `@p4.test`–`@p8.test` and product names starting with "P4 "–"P8 ", and their clean-up deletes everything with those prefixes.

## 3. Demo data

Installation and all commands: [main README](../README.md).

### Demo products (`npm run seed:demo`)

`server/scripts/seedDemoProducts.js` adds **20 demo Pakistani boutique products** so the shop is never empty while real photography is prepared:

| Category | Demo products |
| -------- | ------------- |
| Eastern Wear | Noor-e-Bahar Embroidered Lawn 3-Piece, Gulzar Printed Lawn 2-Piece, Mehrunisa Chikankari Kurta, Rang-e-Chaman Digital Print 3-Piece |
| Unstitched | Saba Unstitched Embroidered Lawn 3-Piece, Zarnish Unstitched Khaddar 3-Piece, Shehnaz Velvet Shawl Suit (Unstitched) |
| Formal Wear (incl. festive & velvet) | Sitara Embellished Chiffon Formal, Mahpara Velvet Formal Suit, Raat Ki Rani Organza Festive Set, Eid Edit Jacquard Kurta Set, Zarina Hand-Embellished Bridal Lehenga, Noor Jahan Walima Maxi, Mehndi Gharara Set |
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
| `/contact` | Human support: live chat with the team (Chatwoot) and a contact form | Everyone |
| `/stylist` | AI Stylist: outfits for an occasion, weather, style and budget | Everyone |
| `/login`, `/register` | Customer login / registration | Guests |
| `/account` | Customer profile | **Customers only** |
| `/whatsapp` | One-time code that links a WhatsApp chat to the account | **Customers only** |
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
| `/admin/orders`, `/admin/orders/:id` | Order management: status updates, shipping details, cancellations and restocking (Phase 7) |
| `/admin/inventory` | Stock levels with search, filters and quick stock edits (Phase 7) |
| `/admin/customers`, `/admin/customers/:id` | Customer list and customer details with order history (Phase 7) |
| `/admin/automation` | Order checks, items that need attention, inventory insights, business reports, activity log, settings |
| `/admin/assistant` | Admin Assistant: questions about the shop, and changes that are applied only after confirmation |

Unknown URLs (including unknown `/admin/…` URLs) show the storefront "Page not found" page. `/admin` redirects to `/admin/dashboard`.

**Role-aware routing:** guests visiting `/account` or `/wishlist` go to `/login` and return afterwards; customers visiting `/admin/*` go back to the store; admins visiting `/login`, `/register`, `/account` or `/wishlist` go to `/admin/dashboard`. Admins never see hearts, wishlist links or the review form.

## 5. Product details page (Phase 5)

`/products/:id` loads the product from `GET /api/store/products/:id` (active products in visible categories only; anything else shows "This product is not available").

- **Gallery:** large main image, thumbnails (click to switch), previous/next arrows, ←/→ keys, wrap-around; a monogram placeholder when there are no images; responsive.
- **Information:** name, category (linked), price in **Rs**, rating summary (links to reviews), stock status (In stock / Only a few left — N left / Out of stock), Featured and New-arrival badges, description, fabric, type, available sizes and colours.
- **Size selection:** buttons for each size; required when the product has sizes.
- **Colour selection:** pill buttons with a real colour swatch when the colour name is a known CSS colour (e.g. Ivory, Gold); required when the product has colours; a single colour is pre-selected.
- **Quantity:** − / + buttons and a typed value, always kept between 1 and the available stock.
- **Out of stock:** every option and the button are disabled and the button reads "Out of stock".
- **"Add to bag" (Phase 6):** validates size, colour and quantity, adds the item to the customer's saved bag and shows "Added to your bag … View bag (N)". Guests are sent to login and brought back; admins see "Admin accounts cannot place orders".
- **Wishlist button**, **reviews section** and **related products** (below).

### Related products

`GET /api/store/products/:id/related` returns up to 4 products: first from the same category (including its subcategories), then from sibling categories (same parent), then of the same product type. The current product, inactive products and products in hidden categories are never included. The section is hidden when there is nothing related.

## 6. Wishlist (Phase 5)

- **Model:** `WishlistItem { customer, product, createdAt }` — one document per saved product, with a **unique index on (customer, product)** so duplicates are impossible (also under concurrent requests). The `User` model is unchanged.
- **Access:** every `/api/wishlist` route requires a logged-in **customer** (`protect` + `customerOnly`); admins get 403, guests 401. Every query is filtered by the logged-in customer's id, so nobody can read or change another customer's wishlist.
- **Validation:** product id must be a valid ObjectId (400), the product must exist, be active and be in a visible category (404), duplicates → 409.
- **Products that become unavailable** (deactivated by the admin) stay in the wishlist marked "No longer available" (no link, no stock data) so the customer can remove them. Deleting a product also deletes its wishlist entries.
- **Frontend:** a heart on every product card and a "Add to wishlist / Saved to wishlist" button on the product page. `WishlistContext` keeps the saved ids in memory, so hearts update instantly (optimistic update, rolled back if the request fails) without page reloads. Guests who click a heart are sent to `/login` and returned to the same page afterwards. The navbar shows **Wishlist** with a live count.
- **`/wishlist` page:** image, name, category, price in Rs, stock status, View product, Remove, Clear wishlist (with confirmation), and an empty state.

## 7. Reviews & ratings (Phase 5)

- **Model:** the existing `Review` model now has `isApproved` (moderation flag, default `true`), an integer-rating rule and indexes. One review per customer per product (unique index).
- **Who can write:** only logged-in **customers** (`customerOnly`); admins get "Admin accounts cannot write customer reviews". Guests see "Log in to write a review" (returns to the reviews after login).
- **Validation:** rating must be a whole number 1–5; comment 10–1,000 characters; product must exist, be active and be in a visible category. A second review for the same product → 409 ("edit your existing review instead").
- **Edit / delete:** customers can edit or delete **only their own** review (403 for anyone else's; 400 for malformed ids; 404 for unknown ids).
- **Public display:** average rating, total count, 5→1 star distribution bars, and the approved reviews (newest first, "Show more" pagination) with the reviewer's **first name and last initial** (e.g. "Ayesha M."), stars, comment and date. No emails or user ids are exposed. With no approved reviews the page shows: *"No reviews yet. Be the first to review this product."*
- **Your own review:** a logged-in customer always sees their own review (marked "Hidden by the store" or "Awaiting approval" if it is not public) with Edit and Delete.
- **Rating statistics are always calculated from MongoDB** (`services/reviewService.js`): an aggregation over **approved** reviews gives the average, count and distribution. After every create, edit, approve, hide or delete, the product's `ratingAverage` and `ratingCount` fields are recalculated, so the product page, product cards ("★★★★☆ (12)") and the "Highest rated" sort are always correct. Deleting a product deletes its reviews.

## 8. Admin review moderation (Phase 5)

`/admin/reviews` (the former placeholder) — all endpoints are behind `protect` + `adminOnly`.

- **List:** customer name and email, product (thumbnail + link), stars, comment, date, status (Visible / Hidden), with pagination and a "N visible · N hidden" summary.
- **Search** in comments, customer names/emails and product names; **filters** by product (only products that have reviews), rating (1–5) and status.
- **Actions:** **Hide** (unapprove) / **Approve**, and **Delete** with a confirmation dialog. Every action recalculates the product's rating.
- Invalid ids → 400, unknown review → 404, invalid filters → 400. Customers get 403, guests 401.

## 9. Enhanced product discovery (Phase 5)

All filtering happens in the backend (`GET /api/store/products`); Phase 4 behaviour is unchanged.

| Feature | Details |
| ------- | ------- |
| Search | product name, description, fabric **and category name** (searching "western" also finds products in "Western Wear" and its subcategories) |
| Category | choosing a category includes its subcategories; subcategories can be chosen on their own |
| Price | `minPrice` / `maxPrice` in whole Rupees; min > max or negative → 400; the price inputs show the real min/max of the current category as placeholders (`priceRange` in the response) |
| Availability | in stock / out of stock |
| Collections | New arrivals, Featured |
| Sort | Newest, Price low→high, Price high→low, Name A–Z, **Highest rated** (uses the stored rating fields, so it is efficient) |
| Pagination | 12 per page, Previous / Page x of y / Next — filters are kept when paging |

**Filter UX:** every active filter appears as a removable chip above the results ("“sharara” ×", "Rs 15,000 – Rs 25,000 ×"…), plus **Clear all** (keeps the chosen sort). All filters live in the URL (`/shop?category=…&minPrice=15000&sort=rating`), so they survive refreshes and can be shared. On mobile the filters open in a slide-in drawer with a "Show N results" button.

## 9a. Shopping bag, checkout & orders (Phase 6)

### Persistent cart

- **Model:** `Cart { customer (unique), items: [{ product, size, color, quantity, priceWhenAdded }] }` — one cart per customer, stored in MongoDB, so it survives refreshes, closing the browser and logging out/in. Prices are **never** stored as trusted values: every response re-reads the products. `priceWhenAdded` is only used to show "Price dropped/increased from Rs …".
- **Variants:** the same product with a different size or colour is a separate line; adding the exact same variant again increases its quantity (size/colour matching ignores letter case).
- **Server-side checks on every add/update:** product exists, is active and in a visible category; size and colour are real options of the product (required when the product has them); quantity is a whole number 1–10 per line; the **total across all variants of a product never exceeds its stock**; out-of-stock products cannot be added. Prices, ids, quantities or stock sent by the browser are never trusted.
- **Live warnings:** each `GET /api/cart` checks every line again. Lines whose product was deactivated/removed, whose size/colour is no longer offered, that are out of stock or exceed the remaining stock are flagged with a clear message, excluded from the subtotal, and **checkout is blocked until they are fixed**. Deleting a product removes it from every cart.
- **Delivery:** flat `DELIVERY_FEE` (Rs 250), free from `FREE_DELIVERY_THRESHOLD` (Rs 10,000). All totals are calculated on the server.

### Bag page (`/cart`)

Images, names (linked), size and colour, unit price (with price-change notes), − / + quantity controls limited by stock, line totals, remove, clear bag (with confirmation), continue shopping, subtotal / delivery / total box with a "free delivery" hint, Proceed to checkout (disabled while items need attention), and an empty state. The navbar shows a **bag icon with the live item count** (also on mobile), updated instantly through `CartContext`.

### Checkout (`/checkout`)

- Customers only; guests are redirected to login and returned to checkout.
- Delivery form prefilled from the profile and editable for this order: full name, Pakistani mobile number (`03XX XXXXXXX` / `+92 3XX…`, normalised to `03XXXXXXXXX`), email, complete address, city, province, postal code, optional delivery instructions — validated on both sides.
- Order summary (items, size, colour, quantity, unit price, line totals, subtotal, delivery, total) from the server.
- **Payment: Cash on Delivery only**, clearly explained ("Pay in cash when your order is delivered").
- The browser sends the total it showed (`expectedTotal`); if prices changed in the meantime the server refuses with "Prices in your bag have changed…" and the page shows the new total — the customer never pays a price they did not see. The value is only compared, never used.

### Order placement (`POST /api/orders`)

1. Authenticated customer only. 2. Delivery details validated. 3–6. The cart is re-checked against MongoDB (active, visible, options, stock — all variants of a product combined). 7–9. Unit prices, subtotal, delivery fee and total are calculated from MongoDB. 10–11. The order is created with a **snapshot** of each item (name, image, price, size, colour, quantity, line total) and a readable **order number** (`STL-YYMMDD-XXXXX`). 12. Stock is deducted. 13. The cart is cleared only after the order is saved. 14. The order is returned.

**Stock safety:** stock is deducted with a conditional atomic update — `updateOne({ _id, isActive: true, stock: { $gte: qty } }, { $inc: { stock: -qty } })` — so two customers can never both buy the last item.

**All-or-nothing:** if MongoDB runs as a replica set, stock deduction, order creation and cart clearing happen in **one transaction**. The local MongoDB in this project is a standalone server (checked: version 9.0.2, no replica set), where transactions are not available, so the code automatically uses **compensation**: if any product cannot be deducted (or the order cannot be saved), every unit already deducted is added back, no order is kept, the cart is left untouched and the customer gets a clear 409 message. Inventory failures are never ignored.

**Statuses:** new orders are `Pending` with payment `Pending`. The existing order model (Phase 2) defines `Pending → Confirmed → Preparing → Shipped → Delivered` plus `Cancelled`; "Preparing" plays the role of "Processing". Admin order processing is Phase 7.

### Confirmation & my orders

- `/order-success/:orderId` — success message, order number, date, items, delivery address, Cash on Delivery, total payable, status, "View my orders" and "Continue shopping". The server only returns orders that belong to the logged-in customer (another customer gets "Order not found").
- `/my-orders` — order number, date, item count, payment method, status badge and total (newest first, paginated); `/my-orders/:orderId` shows the full details.
- The account page links to My orders, Wishlist and Shopping bag.

## 10. API endpoints

### Public storefront (no login)

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| GET | `/api/store/categories` | Active categories as a tree, with product counts |
| GET | `/api/store/products` | `search`, `category`, `minPrice`, `maxPrice`, `availability=in\|out`, `featured=true`, `newArrival=true`, `sort=newest\|price_asc\|price_desc\|name_asc\|rating`, `page`, `limit` (max 48) → `{ products, pagination, priceRange }` |
| GET | `/api/store/products/:id` | One visible product (with description, `ratingAverage`, `ratingCount`) |
| GET | `/api/store/products/:id/related?limit=4` | Related visible products |
| GET | `/api/store/products/:id/reviews?page=&limit=&sort=newest\|highest\|lowest` | `{ summary {average, count, distribution}, reviews, pagination, myReview }` (`myReview` only for a logged-in customer) |

### Customer only (JWT, role = customer)

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| POST | `/api/store/products/:id/reviews` | Write a review `{ rating, comment }` |
| PUT | `/api/reviews/:id` | Edit **own** review |
| DELETE | `/api/reviews/:id` | Delete **own** review |
| GET | `/api/wishlist` | Saved products `{ items: [{ product, available, addedAt }] }` |
| GET | `/api/wishlist/ids` | Saved product ids |
| GET | `/api/wishlist/check/:productId` | `{ inWishlist }` |
| POST | `/api/wishlist` | Save `{ productId }` (409 if already saved) |
| DELETE | `/api/wishlist/:productId` | Remove one product |
| DELETE | `/api/wishlist` | Clear the wishlist |
| GET | `/api/cart` | Validated cart `{ items, summary {itemCount, subtotal, deliveryFee, total, hasIssues, canCheckout}, delivery }` |
| POST | `/api/cart` | Add `{ productId, size, color, quantity }` |
| PATCH | `/api/cart/:itemId` | Change quantity `{ quantity }` |
| DELETE | `/api/cart/:itemId` | Remove one line |
| DELETE | `/api/cart` | Clear the cart |
| POST | `/api/orders` | Place order `{ deliveryAddress {fullName, phone, email, street, city, province?, postalCode?}, customerNotes?, paymentMethod: "Cash on Delivery", expectedTotal? }` |
| GET | `/api/orders/my-orders?page=&limit=` | Own orders |
| GET | `/api/orders/:orderId` | One **own** order (404 for anyone else's) |

### Authentication

`POST /api/auth/register` (always creates a customer) · `POST /api/auth/login` (admins + customers) · `GET /api/auth/me` · `PUT /api/auth/me` (own name, phone, address) · `GET`/`POST /api/auth/google` · `POST /api/auth/google/link`.

### AI and support (guests and customers)

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| GET / POST | `/api/stylist/options`, `/api/stylist/recommendations` | AI Stylist choices and outfits |
| GET / POST | `/api/assistant/status`, `/api/assistant/chat` | AI boutique assistant |
| GET | `/api/support/session`, `/api/support/inbox`, `/api/support/chat-identity` | Support chat: current conversation, new replies, identity for the Contact page chat |
| POST | `/api/support/messages`, `/api/support/handover`, `/api/support/contact`, `/api/support/whatsapp-code` | Send a message, ask for a person, contact form, WhatsApp link code |
| POST | `/api/support/chatwoot/webhook` | Called by Chatwoot only (signature checked) |

### Automation (n8n only)

`GET /api/automation/events/pending` · `POST /api/automation/events/:eventId/ack` · `POST /api/automation/events/:eventId/delivery` ·
`POST /api/automation/monitoring/report`. Every call must be signed with `N8N_INBOUND_SECRET`; a login token is not accepted.

### Admin only (JWT, role = admin)

| Area | Endpoints |
| ---- | --------- |
| Dashboard | `GET /api/admin/dashboard/stats` |
| Categories | `GET/POST /api/admin/categories`, `GET/PUT/DELETE /api/admin/categories/:id`, `PATCH /api/admin/categories/:id/status` |
| Products | `GET /api/admin/products`, `GET /api/admin/products/meta`, `POST /api/admin/products`, `GET/PUT/DELETE /api/admin/products/:id`, `PATCH /api/admin/products/:id/status`, `PATCH /api/admin/products/:id/stock` |
| **Reviews** | `GET /api/admin/reviews?search=&product=&rating=&status=approved\|hidden&page=` · `GET /api/admin/reviews/products` · `PATCH /api/admin/reviews/:id/status` `{ isApproved }` · `DELETE /api/admin/reviews/:id` |
| Orders | `GET /api/admin/orders`, `GET /api/admin/orders/stats`, `GET /api/admin/orders/:id`, `PATCH /api/admin/orders/:id/status`, `PATCH /api/admin/orders/:id/shipping`, `POST /api/admin/orders/:id/restock` |
| Inventory | `GET /api/admin/inventory`, `PATCH /api/admin/inventory/:id/stock` |
| Customers | `GET /api/admin/customers`, `GET /api/admin/customers/stats`, `GET /api/admin/customers/:id` |
| Automation | `/api/admin/automation/…`: `overview`, `settings`, `exceptions`, `system-alerts`, `inventory`, `audit`, `reports`, `orders/:id/verification` |
| Assistant | `GET /api/admin/assistant`, `GET /api/admin/assistant/sessions`, `POST /api/admin/assistant/messages`, `POST /api/admin/assistant/confirmations/:id/confirm` (also `cancel`, `renew`) |
| Descriptions | `POST /api/admin/ai/product-description` |

**Status codes:** 400 validation / malformed id / empty bag · 401 not logged in or invalid/expired token · 403 wrong role (e.g. admin using the wishlist, cart or orders, customer using admin routes, editing someone else's review) · 404 not found or not visible to customers (including other customers' orders and cart items) · 409 duplicate (email, category name, wishlist item, review) or a stock/price conflict (not enough stock, items need attention, prices changed). Error responses never include stack traces.

## 11. Tests

`npm run test:api` runs every file in `server/tests/api` ([how to run them](../README.md#10-testing)).

| Files | What they check |
| --- | --- |
| `phase4` … `phase7`, `inventory-customers` | Accounts and roles, wishlist, reviews, bag, checkout, races for the last piece, order management, inventory, customers |
| `phaseA`, `phaseO`, `phaseP` | Categories, prices, category covers, seed scripts |
| `phase8`, `phaseB`, `phaseU` | AI stylist, AI assistant, answers that must match the catalogue |
| `phaseC`, `phaseD`, `phaseK`, `phaseL`, `phaseM` | Events, signatures, retries, e-mail texts, delays, links in e-mails |
| `phaseE` … `phaseI`, `phaseT` | Support chat, handover, ordering, tracking and reordering in the chat, WhatsApp |
| `phaseJ`, `phaseQ` … `phaseS`, `phaseV` … `phaseY` | Admin automation, Admin Assistant and its confirmed changes |
| `phaseN`, `phaseZ-google-login` | Contact form and human support, Google sign-in |
| `phaseZ-monitoring`, `phaseZ-reports`, `phaseZ-whatsapp-orders` | Alerts, business reports, ordering on WhatsApp |

The files use stand-ins for Gemini, n8n, Brevo and Chatwoot, so nothing is sent.

## 12. Not implemented

- Online payments (only Cash on Delivery, by design)
- Per-size stock levels (stock is tracked per product)
- Password reset

## 13. Limitations

- The Instagram, Facebook and TikTok links in the footer open the start pages of those sites (`client/src/config/site.js`).
- Stock is per product, not per size/colour, so individual sizes cannot be marked unavailable (all options are disabled when the product is out of stock).
- Reviews are not yet tied to purchases, so any logged-in customer can review a product once.
- The local MongoDB is standalone, so orders use the rollback (compensation) strategy instead of a transaction; running MongoDB as a replica set (or Atlas) enables the transaction path automatically.
- Customers cancel or change orders through the support chat, not from the order page; delivery fee is a single flat rate (no per-city rates).
- The home page shows photographs of catalogue products. With the demo products it falls back to their placeholder pictures or to the brand design. Locally, uploaded images are stored in `server/uploads`; in production they are in MongoDB.
- Repeated failed logins and all AI and chat requests are limited; registration and review submission are not.
