# Stitchly storefront on Vercel (frontend only)

```
Customer browser → Vercel (React build, static) → HTTPS → Azure VM: Caddy → Express API → MongoDB (on the VM)
```

Vercel hosts **only** the static React build from `client/`. The Express API, MongoDB, product images (GridFS), n8n,
Chatwoot and all secrets stay on the Azure VM (`stitchly.southindia.cloudapp.azure.com`). There is no second backend,
no Vercel functions and no Vercel `/api`.

| | |
|---|---|
| Vercel team / project | `bisma-85b1` / `stitchly` (Hobby plan, free) |
| Production URL | https://stitchly-lyart.vercel.app |
| API used by the build | https://stitchly.southindia.cloudapp.azure.com/api |
| Root directory | `client` (deploy from that folder) |
| Framework / install / build / output | Vite / `npm ci` / `npm run build` / `dist` (also pinned in `client/vercel.json`) |
| Git integration | Not connected. Deploys are made with the CLI from the `deploy/production` branch only. |

## Environment variables (Vercel → Production) — public values only

Everything with a `VITE_` prefix ends up in the browser bundle, so only public values go here:

| Name | Value |
|---|---|
| `VITE_API_BASE_URL` | `https://stitchly.southindia.cloudapp.azure.com/api` |
| `VITE_API_TIMEOUT_MS` | `15000` |
| `VITE_CHATWOOT_BASE_URL` | `https://stitchly.southindia.cloudapp.azure.com:8443` |
| `VITE_CHATWOOT_WEBSITE_TOKEN` | the Chatwoot *website* inbox token (public by design; type `config`) |

Never add database, JWT, Gemini, Brevo, n8n, Chatwoot API/HMAC or webhook secrets to Vercel. A production build
stops with an error if `VITE_API_BASE_URL` is missing, not https, or points at localhost (`client/vite.config.js`).

## Routing (`client/vercel.json`)

- Every path except `/api/*`, `/uploads/*` and `/assets/*` falls back to `index.html`, so refreshing
  `/products/:id`, `/account`, `/admin/orders`, … works; unknown paths show the app's own 404 page.
- `/api/*` and `/uploads/*` are never rewritten (they 404 on Vercel — the app always calls the Azure address).
- Headers match Caddy: `nosniff`, `X-Frame-Options: DENY`, referrer/permissions policies; hashed assets are
  cached for a year, pages are `no-cache`. `.vercelignore` keeps local `.env*`, `node_modules` and `dist` out of uploads.

## Azure side (CORS)

`STOREFRONT_URL` in `/opt/stitchly/.env` (default in `compose.yaml`: `https://stitchly-lyart.vercel.app`) becomes the API's
`CLIENT_URL`: the address of every page link in customer/admin e-mails, and always allowed by CORS.
`CORS_EXTRA_ORIGINS` lists any further exact https origins; during the watch period (below) it holds the old Azure
origin. No wildcards; Vercel's per-deployment preview URLs are deliberately **not** allowed. After changing a value: `cd /opt/stitchly && sudo docker compose up -d --no-deps api`.

## Deploying a new version

```
cd client
vercel whoami                 # must be the Stitchly Vercel account
vercel deploy --prod --yes    # builds on Vercel with the Production variables above
```

Then check the live site (home, shop, product page refresh, a 404 path, the chat widget) and the browser console.
To roll back: `vercel rollback` (or promote the previous deployment in the Vercel dashboard).

## Vercel is the only storefront (since 2026-12-15)

The Azure host serves the API, images, webhooks and Chatwoot only. Page requests there (old e-mail links, bookmarks)
get a **302** to the same path and query on Vercel (`deploy/azure/Caddyfile`). `deploy-update.sh` no longer builds or
uploads a storefront. Links are stored in each automation event when it is created; event ids do not contain the address.

**Watch period: 2026-12-15 10:51 UTC to 2026-12-22 (earliest) / 2026-12-29 (full two weeks).** Until then the old files
stay on the VM, unused, for a quick rollback. Rollback copies: `/var/backups/stitchly-manual/pre-frontend-retirement`
(old `Caddyfile`, `compose.yaml`, `.env`, `web.tgz`, server code; `SHA256SUMS`).
Rollback of the redirect: write the old `Caddyfile` back in place (`cat`, not `cp`/`mv` of a new file), then
`caddy reload`. Rollback of the e-mail links: restore the old `.env` + `compose.yaml`, then recreate only `api`.

Final cleanup, only after the watch period, a fresh verified backup and a passing live check:
1. Remove `./web:/srv/web:ro` from `compose.yaml`; empty `CORS_EXTRA_ORIGINS` in `.env` and reset its example.
2. `docker compose up -d --no-deps caddy`, then `docker compose up -d --no-deps api`. Never a plain `up -d` here.
3. Check the API, images, webhooks, certificate and redirects, then delete `/opt/stitchly/web` and
   `/opt/stitchly/web.pre-phase3` (exactly these two folders).
4. Keep the Azure host name, the Caddy site and the redirect: old e-mails still point there.

## Custom domain

Not configured. Adding one needs a DNS change at the domain owner and then the new address in `STOREFRONT_URL` and in the
`Caddyfile` redirect (keep the old Vercel origin in `CORS_EXTRA_ORIGINS` for a while).

## Live verification (2026-12-15)

- Build on Vercel: `npm ci` + `vite build`, Ready; bundle contains only the Azure API and Chatwoot addresses.
- Browser on https://stitchly-lyart.vercel.app: home (31 product images, all from Azure, none broken), Eastern/Western
  bands, product page refresh, protected `/admin/orders` and `/account` → sign-in pages, unknown path → 404 page,
  Chatwoot widget iframe from `:8443`; no console errors, no mixed content, no request to Vercel `/api`.
- API with `Origin: https://stitchly-lyart.vercel.app` (22/22): health, 194 products (56 Beechtree, 138 Sapphire),
  categories, Eastern filter, images, guest 401 / customer 403 / admin 200, wrong login 401 with CORS, multipart
  image upload (GridFS) by a temporary admin, cart → checkout → order (Cash on Delivery) → My Orders → admin order
  page, AI stylist, AI assistant, support-chat order tracking. Preflight with Authorization + Content-Type allowed
  for the Vercel origin and refused for unknown origins and Vercel preview URLs.
- Automation: the test order was verified and auto-confirmed; exactly one combined confirmation e-mail was delivered
  to the test alias; nothing else was sent.
- All temporary records (2 users, category, product + image, order, events, cart, support session) were removed by
  exact id; production returned to 194 active products and its 4 real orders.
