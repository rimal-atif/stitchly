# Stitchly: AI-Powered Boutique Management and Customer Ordering System

Stitchly is an online Pakistani fashion boutique with its own management system, built with **MongoDB, Express, React and
Node.js (MERN)** as a university Web Technology project. Customers browse, order with Cash on Delivery and get help from an
AI assistant; the shop owner runs products, stock, orders and customers from an admin panel.

| | |
|---|---|
| **Live shop** | https://mystitchly.vercel.app |
| **Live admin sign-in** | https://mystitchly.vercel.app/admin/login (accounts are not public) |
| **Demo video** | [Stitchly - Project Demo Video](https://drive.google.com/drive/folders/1HP-g2RcH4vKquHhNIZgN9n71c-NDoGkh) |
| **Main branch for evaluation** | `deploy/production` (the code that is live) |

**Contents:** [Features](#1-features) · [Screenshots](#2-screenshots) · [Technology](#3-technology-stack) ·
[Repository structure](#4-repository-structure) · [Prerequisites](#5-prerequisites) · [Installation](#6-installation) ·
[Environment](#7-environment-configuration) · [Database](#8-database-setup) · [Run](#9-run-the-project) ·
[Testing](#10-testing) · [Docker](#11-docker) · [n8n](#12-n8n-automation) · [Deployment](#13-live-deployment) ·
[Security](#14-security-notes) · [Problems](#15-if-something-does-not-work)

## 1. Features

**Shop**
- Product catalogue with search, categories, price and availability filters, sorting and pages; sizes, colours, reviews, related products, wishlist
- Customer accounts, saved shopping bag, checkout with Cash on Delivery, order history with a status timeline
- Prices, stock and totals are always checked again on the server; two customers can never both buy the last piece

**Admin panel**
- Dashboard, products with image uploads, categories, inventory, orders (status, shipping, cancellation with restocking), customers, review moderation
- Automatic order checks, alerts that need attention, inventory insights and business reports

**AI (Google Gemini, called only by the server)**
- *AI Stylist*: complete outfits from products that are really in stock
- *Ask Stitchly*: chat in English or Roman Urdu for product questions, bag, orders, tracking and reordering, with handover to a person
- *Admin Assistant*: answers questions about orders, stock and sales, and prepares changes that only happen after the admin confirms
- Product description drafts for the admin

**Automation and messaging**
- n8n sends welcome, order and shipping e-mails and stock alerts through Brevo ([18 exported workflows](automation/n8n/README.md); rule-based, not AI)
- Chatwoot is the inbox for human support; the same AI assistant also answers on WhatsApp (through WAHA) on the live system

Without any outside account the whole shop and admin panel work locally. AI, e-mail, live chat and WhatsApp switch on when
their keys are set, and say so politely when they are not.

A detailed description of every page and API route: [docs/APPLICATION-GUIDE.md](docs/APPLICATION-GUIDE.md).

## 2. Screenshots

From a local installation with the demo products (drawn placeholder pictures and made-up customers).

| Shop | Product page |
|---|---|
| ![Shop page with categories, search and filters](docs/images/shop.jpg) | ![Product page with size, colour and quantity](docs/images/product.jpg) |
| **Checkout** | **Admin dashboard** |
| ![Checkout with delivery details and order summary](docs/images/checkout.jpg) | ![Admin dashboard with live totals](docs/images/admin-dashboard.jpg) |
| **Order management** | **Admin Assistant** |
| ![Admin orders list with status counts](docs/images/admin-orders.jpg) | ![Admin Assistant with suggested questions](docs/images/admin-assistant.jpg) |

## 3. Technology stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 8, TanStack Query 5, TanStack Router 1, Axios, plain CSS |
| Backend | Node.js, Express 5, Mongoose 9, Multer |
| Database | MongoDB 9 |
| Security | JSON Web Tokens, bcryptjs, role checks on every private route, signed webhooks (HMAC) |
| AI | Google Gemini API |
| Automation | n8n 3.5.4, Brevo (e-mail) |
| Support | Chatwoot, WAHA (WhatsApp), PostgreSQL, Redis |
| Hosting | Vercel (frontend), Microsoft Azure VM with Docker Compose and Caddy (backend) |

## 4. Repository structure

```
stitchly/
├── client/                 React app (Vite): pages, components, hooks, styles
├── server/                 Express API
│   ├── config/  controllers/  middleware/  models/  routes/  services/  utils/
│   ├── scripts/            Database seeds and catalogue tools
│   ├── tests/api/          API tests
│   ├── docs/               How the AI, automation, reports and monitoring work
│   ├── .env.example        Backend settings template
│   └── Dockerfile          Image of the API used in production
├── automation/n8n/         Exported n8n workflows, import guide, credential template
├── docker/                 Docker guide, optional local MongoDB + n8n
├── deploy/
│   ├── azure/              Production Docker Compose stack, scripts, operations guide
│   └── vercel/             Frontend hosting guide
├── docs/                   Application guide and screenshots
└── package.json            Commands that start, build and check everything
```

## 5. Prerequisites

| Software | Version | Needed for |
|---|---|---|
| [Node.js](https://nodejs.org) with npm | **22.12 or newer** (tested with 24) | everything |
| [MongoDB Community Server](https://www.mongodb.com/try/download/community) | 7 or newer (tested with 9.0) | database; or a free [Atlas](https://www.mongodb.com/atlas) cluster, or [Docker](docker/README.md#1-local-services) |
| [Git](https://git-scm.com) | any | cloning |
| [Docker Desktop](https://www.docker.com/products/docker-desktop) | any recent | only for n8n, or for MongoDB in a container |

Ports **5000** (API) and **5173** (website) must be free. On Windows use PowerShell or Git Bash.

## 6. Installation

Run in the folder where the project should be:

```bash
git clone --branch deploy/production https://github.com/rimal-atif/stitchly.git
cd stitchly
npm run install:all
```

`install:all` installs the packages of the project root, `server/` and `client/`.

## 7. Environment configuration

Create the backend settings from the template (project root):

```bash
# macOS, Linux, Git Bash
cp server/.env.example server/.env
```

```powershell
# Windows PowerShell
Copy-Item server/.env.example server/.env
```

Open `server/.env` and set these values. Everything else can stay as it is.

| Variable | Purpose | Example |
|---|---|---|
| `MONGO_URI` | Database address | `mongodb://127.0.0.1:27017/boutique_db` (already set) |
| `JWT_SECRET` | Signs login tokens. Any long random text | output of the command below |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Your own first admin account; password of 8 characters or more | `admin@example.com` |

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

**Optional features.** Each one stays off until its values are set; the comments in the template explain them.

| Feature | Variables in `server/.env` | You need |
|---|---|---|
| AI Stylist, assistant, descriptions | `GEMINI_API_KEY` | a free [Google AI Studio](https://aistudio.google.com/apikey) key |
| E-mails through n8n | `N8N_INBOUND_SECRET` | n8n and a Brevo account: [guide](automation/n8n/README.md) |
| Continue with Google | `GOOGLE_CLIENT_ID` | a Google OAuth client: [guide](server/docs/GOOGLE-LOGIN.md) |
| Failure alerts, business reports | `MONITORING_ENABLED`, `BUSINESS_REPORTS_ENABLED`, `ALERT_EMAIL`, `ALERT_SENDER`, `BREVO_API_KEY` | a Brevo account: [monitoring](server/docs/MONITORING.md), [reports](server/docs/BUSINESS-REPORTS.md) |
| Human support chat, WhatsApp | `CHATWOOT_…`, `WHATSAPP_AI_ENABLED` | a Chatwoot server: [guide](server/docs/PHASE4-AI-SUPPORT.md) |

The website needs no settings file for local work: it uses `http://localhost:5000/api`. To change that, copy
`client/.env.example` to `client/.env`. Templates for Docker: [docker/.env.example](docker/.env.example) (local) and
[deploy/azure/env.example](deploy/azure/env.example) (production).

## 8. Database setup

Start MongoDB first. With Docker instead of an installed MongoDB (from `docker/`, no settings needed):

```bash
docker compose -f compose.mongo.yaml up -d --wait
```

Then fill the empty database, from the `server` folder. All three commands can be repeated safely and never change or delete existing records.

```bash
cd server
npm run seed:admin        # your admin account from server/.env
npm run seed:categories   # 21 categories
npm run seed:demo         # 20 demo products with placeholder pictures
cd ..
```

## 9. Run the project

From the project root:

```bash
npm run dev
```

| Open | Address |
|---|---|
| Shop | http://localhost:5173 |
| Admin panel | http://localhost:5173/admin/login (the `ADMIN_EMAIL` and `ADMIN_PASSWORD` you chose) |
| API health | http://localhost:5000/api/health → `"database":"connected"` |

Stop both with `Ctrl+C`. To run them in two terminals: `npm run server` and `npm run client`.

**A quick tour:** register a customer → open a product, choose size and colour, *Add to bag* → *Proceed to checkout* → place
the order → sign in at `/admin/login` → *Orders* → open the order and confirm it → the customer sees the new status in *My orders*.

**Production build** of the website. It needs the public address of an API, and refuses to build with a local one:

```bash
# macOS, Linux, Git Bash
VITE_API_BASE_URL=https://stitchly-api.southindia.cloudapp.azure.com/api npm run build
```

```powershell
# Windows PowerShell
$env:VITE_API_BASE_URL="https://stitchly-api.southindia.cloudapp.azure.com/api"; npm run build; Remove-Item Env:VITE_API_BASE_URL
```

The result is in `client/dist`. Do not use this address for local development: it is the live shop.

| Command (project root) | What it does |
|---|---|
| `npm run dev` | API and website together, restarting on changes |
| `npm run server` / `npm run client` | Only one of them |
| `npm run build` | Production build of the website |
| `npm run test:api` | All API tests |
| `npm run check:workflows` | Checks the exported n8n workflows |
| `npm run check:compose` | Checks the Docker Compose files (needs Docker) |

## 10. Testing

The API tests need MongoDB, a filled database (section 8) and the API running in another terminal (`npm run server`):

```bash
npm run test:api
```

They run 35 files one after another in about 10 to 15 minutes and end with `35 of 35 test files passed`. The tests use
stand-ins for Gemini, n8n, Brevo and Chatwoot, so no key is needed and nothing is sent. They create temporary accounts, products and orders and remove
them again. **Use a development database only, never one with real customers.** One file:
`node server/tests/api/phase6-cart-orders.test.mjs`.

If the API runs on another port, set `STITCHLY_API_URL` (for example `http://localhost:5100`) before starting the tests.

## 11. Docker

Local development needs no Docker. The Compose files are explained in **[docker/README.md](docker/README.md)**:

| File | Use |
|---|---|
| [docker/compose.mongo.yaml](docker/compose.mongo.yaml) | Optional local MongoDB |
| [docker/compose.n8n.yaml](docker/compose.n8n.yaml) | Optional local n8n |
| [deploy/azure/compose.yaml](deploy/azure/compose.yaml) | The live backend: API, MongoDB, n8n, Chatwoot, WAHA and their services (13 containers). For the Azure VM only |

## 12. n8n automation

The workflows that send Stitchly's e-mails are exported in [automation/n8n/workflows](automation/n8n/workflows), without
credentials. **[automation/n8n/README.md](automation/n8n/README.md)** lists every workflow with its trigger and status and
shows how to start n8n, import, configure, activate and test them. The shop works without n8n: events are stored and wait.

## 13. Live deployment

| Part | Where | Guide |
|---|---|---|
| Website | Vercel: https://mystitchly.vercel.app | [deploy/vercel/README.md](deploy/vercel/README.md) |
| API, MongoDB, n8n, Chatwoot, WAHA | Azure VM with Docker Compose: https://stitchly-api.southindia.cloudapp.azure.com/api/health | [deploy/azure/README.md](deploy/azure/README.md) |

```
Browser ──► Vercel (React app)
   └──────► Caddy (HTTPS) ──► Express API ──► MongoDB
                                  ├──► Google Gemini
                                  ├──► Chatwoot ◄──► WAHA ◄──► WhatsApp
                                  └──◄ n8n (asks for new events) ──► Brevo ──► e-mail
```

## 14. Security notes

- No password, key or token is in this repository. Real values belong in `.env` files, which Git ignores; only `*.example` templates are committed.
- Never put a secret in `client/` or in a `VITE_` variable: those are visible to every visitor.
- Passwords are stored as bcrypt hashes. Every admin route checks the role on the server.
- n8n workflow files contain credential *names* only. `npm run check:workflows` fails if a key slips in.
- Use your own values for `JWT_SECRET` and `ADMIN_PASSWORD`; the ones in the template are placeholders.

## 15. If something does not work

| Problem | Solution |
|---|---|
| `JWT_SECRET is not set` or the API stops at once | `server/.env` is missing: section 7 |
| `"database":"disconnected"`, or a seed cannot connect | MongoDB is not running, or `MONGO_URI` is wrong |
| `EADDRINUSE` on 5000 | Another program uses the port. Set another `PORT` in `server/.env` **and** the same port in `client/.env` (`VITE_API_BASE_URL`) |
| The website opens but shows no products | Run the seeds (section 8); open the shop as `http://localhost:5173`, the address in `CLIENT_URL` |
| `VITE_API_BASE_URL must be the https address…` | Use the production build command in section 9 |
| *The AI stylist is not switched on yet* | Expected without `GEMINI_API_KEY` |

**Team:** Rimal Atif and Bisma Aslam
