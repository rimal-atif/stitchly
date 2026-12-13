# Stitchly on Microsoft Azure

Production deployment of the Stitchly MERN app plus its n8n email automation on a single Ubuntu VM running Docker Compose.
This file contains no secrets.

**Public URL:** https://stitchly.southindia.cloudapp.azure.com

## Architecture

```
Internet ──443/80──▶ Caddy (automatic Let's Encrypt HTTPS, security headers)
                       ├─ /            → React storefront (static build, SPA fallback)
                       ├─ /api/*       → api:5000   (Express 5, Node 24)
                       ├─ /uploads/*   → api:5000   (images served from MongoDB GridFS)
                       ├─ /webhook/*   → n8n:5678   (production webhooks only; /webhook/waha* → 404)
                       └─ /api/automation/* → 404   (n8n reaches it privately at http://api:5000)
Private Docker network: mongo:27017 (MongoDB 9.0.9, auth on) · n8n 3.5.4 · n8n task runners 3.5.4
Internal "data" network (no internet, no published ports): postgres:5432 (PostgreSQL 16 + pgvector) · redis:6379 (7.4)
Internal "automation" network (no internet): waha:3000 (WAHA 2026.11.1, GOWS) <-> n8n:5678 (WhatsApp webhooks)
Loopback only (SSH tunnel): MongoDB 127.0.0.1:27017 · n8n editor 127.0.0.1:5678
```

### Memory limits and data services (Phase 1, 2026-12-13)

| Container | Limit (RAM / RAM+swap) | Peak seen before limits |
|---|---|---|
| caddy | 256 MB / 320 MB | 45 MB |
| mongo (WiredTiger cache 1 GB) | 1750 MB / 2200 MB | 619 MB (data migration) |
| api | 512 MB / 640 MB | 81 MB |
| n8n | 1536 MB / 1920 MB | 733 MB |
| task-runners | 512 MB / 640 MB | 110 MB |
| postgres | 768 MB / 960 MB | new |
| redis (`maxmemory 192mb`, `noeviction`, AOF on) | 256 MB / 320 MB | new |

Limits were applied to the running containers with `docker update` (no restart) and are also in `compose.yaml`.
`health.sh` alerts when any container passes 90 % of its limit.

- **PostgreSQL** is for Chatwoot (Phase 3). `postgres-init/01-chatwoot.sh` creates, on an empty volume only, database
  `chatwoot` owned by the restricted role `chatwoot` (no superuser/createdb/createrole) and the extensions Chatwoot
  needs (`vector`, `pg_trgm`, `pgcrypto`, `pg_stat_statements`), so Chatwoot never needs superuser rights. The
  `postgres` superuser is used only for backups and administration (local socket inside the container).
- **WAHA does not use PostgreSQL** in our configuration: its default local file storage keeps the WhatsApp session in
  a Docker volume (backed up in Phase 2). WAHA's Chatwoot integration needs Redis only; it will get its own Redis
  ACL user in Phase 2.
- **Redis** ACL users: `default` disabled, `admin` (health checks, backups), `chatwoot` (no admin, `FLUSHALL`,
  `FLUSHDB`, `DEBUG` or `SHUTDOWN`).
- Passwords: `POSTGRES_SUPERUSER_PASSWORD`, `CHATWOOT_DB_PASSWORD`, `REDIS_ADMIN_PASSWORD`, `REDIS_CHATWOOT_PASSWORD`
  in `/opt/stitchly/.env` (random, 48 hex characters).

### WhatsApp infrastructure (Phase 2, 2026-12-13) — no WhatsApp account linked, sending disabled

| Item | Configuration |
|---|---|
| Image | `devlikeapro/waha:gows-2026.11.1` (Apache-2.0, Core edition — all former Plus features free since 2026.6.1), engine GOWS (no browser) |
| Networks | `automation` + `data`, **both internal**: WAHA has no internet access, no published port and no Caddy route. WhatsApp cannot be reached until egress is deliberately added in the linking phase |
| API auth | `WAHA_API_KEY=sha512:<hash>`; clients send the plain key (`WAHA_API_KEY_PLAIN`) in `X-Api-Key`. Only `/ping` is unauthenticated |
| Dashboard | enabled, user `stitchly-admin`, password `WAHA_DASHBOARD_PASSWORD`; reachable only from inside the Docker networks. Swagger disabled (credentials set so WAHA never generates and logs one) |
| Sessions | local file storage in volume `stitchly_waha_sessions` (`/app/.sessions`); no PostgreSQL. `WHATSAPP_RESTART_ALL_SESSIONS=false` (stopped sessions are never auto-started) |
| Webhooks | `http://n8n:5678/webhook/waha-events`, events `session.status,message,message.ack`, HMAC-SHA512 (`WAHA_WEBHOOK_HMAC_KEY`, header `X-Webhook-Hmac`), exponential retries ×6 |
| Chatwoot app | `WAHA_APPS_ENABLED=true`, `WAHA_APPS_ON=chatwoot`, Redis queues `waha-stitchly:*` (Redis ACL user `waha`: only `waha-*` keys, no admin/dangerous commands). Inert until a Chatwoot app is added to a session |
| Memory | `mem_limit 640m`, Node heap capped at 320 MB (image default allowed 16 GB). Idle ≈ 230 MB |

n8n (all new; no existing workflow changed). Credentials `WahaApiKeyCred01` (header auth) and `WahaHookHmacCred1` (crypto)
were imported with the n8n CLI on the server. Data table `stitchly_whatsapp_log` (`daFtFrtDRom0aRRq`); new
`stitchly_settings` rows `WHATSAPP_MODE=off`, `WAHA_API_BASE`, `WAHA_SESSION`, `WHATSAPP_TEST_URL`. Source:
`n8n/whatsapp-workflows.js` (run in the editor's browser session; idempotent).

| Workflow | Purpose |
|---|---|
| `Stitchly - WhatsApp: Inbound events (WAHA webhook)` (published) | Verifies HMAC-SHA512 over the raw body, timestamp ≤ 5 min, schema; dedups by WhatsApp message id (also under concurrent delivery); logs; applies delivery acks to outbound rows. 401 bad/missing signature, 400 invalid payload, 200 duplicate |
| `Stitchly - WhatsApp: Send message` (published sub-workflow) | `WHATSAPP_MODE`: `off` = log only, `test` = mock WAHA, `live` = **refused in code** until WhatsApp is approved. Validates number/text/eventId, dedups by eventId, 3 tries 2 s apart, logs masked numbers |
| `Stitchly - WhatsApp: Mock WAHA (test only)` (published) | Simulates `/api/sendText` (`[mock:ok|flaky|fail|bad]`), requires the WAHA API key |
| `Stitchly - WhatsApp: Test suite (manual, mock only)` | 8 sender cases; run manually |

The Stitchly backend never calls WAHA; WhatsApp delivery is n8n's job (the backend only records opted-in contacts).
The event router is not wired to the WhatsApp sender yet (later phase), so live order events cannot trigger WhatsApp.

Phase 2 tests (2026-12-13): inbound 12/12 (valid, retry duplicate, new-envelope duplicate, wrong key, tampered body,
no signature, wrong algorithm, stale timestamp, malformed JSON, unknown event, missing id, session FAILED); concurrent
duplicates 5/5 (3 simultaneous deliveries → 1 processed, 2 duplicates); sender off/test/live all as designed; delivery
ack updates the outbound row; mock rejects missing/wrong API key (403); WAHA restart keeps sessions; killed process
is restarted by Docker; WAHA session backup restored from Blob into a network-less WAHA. Test rows and the test
session were deleted afterwards.

Known limits: the sender retries client errors (4xx) too (3 tries, harmless); WAHA publishes no RAM figures per
WhatsApp session (measure after linking); a real WAHA-signed delivery was observed reaching n8n once (retried on 404
before the workflow existed) but end-to-end message events can only be verified after a number is linked.

**Linking a WhatsApp number later (NOT done — needs your approval and a dedicated number):**
1. Give WAHA internet egress: add a non-internal network for `waha` only (e.g. `waha_egress`), `docker compose up -d --no-deps waha`.
2. Open the dashboard through SSH: temporarily publish `127.0.0.1:3001:3000` for `waha`, then
   `ssh -i ~/.ssh/stitchly_azure -L 3001:127.0.0.1:3001 azureuser@stitchly.southindia.cloudapp.azure.com` and open
   `http://localhost:3001/dashboard` (user `stitchly-admin`). Remove the published port afterwards.
3. Create and start session `default`, and scan the QR code with WhatsApp on the dedicated phone (Linked devices).
4. Confirm `session.status` `WORKING` arrives in `stitchly_whatsapp_log`; health checks then alert on `FAILED`/`SCAN_QR_CODE`.
5. Change the hard stop in the sender's `Prepare` node, wire the event router to the sender for opted-in customers,
   test with your own number in `test`-like conditions, then set `WHATSAPP_MODE=live`.

| Item | Value |
|---|---|
| Subscription | Azure Free Trial (`FreeTrial_2014-09-01`), spending limit **on** |
| Region | South India (Chennai) — Central India and UAE North offer no suitable VM sizes to Free Trial subscriptions |
| Resource group | `stitchly-production-rg` |
| VM | `stitchly-vm`, Standard_D2as_v5 (2 vCPU, 8 GB RAM) + 2 GB swap, Ubuntu 24.04 LTS |
| Disk | 64 GB Standard SSD (E6) |
| Public IP | Standard static, DNS label `stitchly` |
| Backups | Storage account `stitchlybk…` (Cool, LRS, private, managed-identity access only), container `backups` |
| Monitoring | Azure metric alerts (CPU, memory, VM availability) + `scripts/health.sh` every 5 minutes |

### Monthly cost (Azure retail prices, South India, USD, checked 2026-12-13)

| Resource | $/month |
|---|---|
| VM D2as_v5 Linux ($0.121/h × 730) | 88.33 |
| OS disk E6 Standard SSD 64 GB | 4.80 |
| Standard static public IPv4 | 3.65 |
| Blob backups (~1–3 GB Cool + operations) | < 0.20 |
| 3 metric alert rules | 0.30 |
| Outbound data (first 100 GB/month free) | 0.00 |
| **Total** | **≈ 97.30** |

Budgets: `stitchly-monthly-138` ($138/month) and `stitchly-total-200` ($200), with email alerts at 50 %, 75 %, 90 %,
100 % and a 100 % forecast alert. **Budget alerts only send email — they never stop resources or spending.**
On the Free Trial the spending limit stops the subscription when the credit runs out; after the trial period ends the
subscription is disabled unless it is upgraded to pay-as-you-go (a decision only the account owner should make).

## Security

- NSG: SSH (22) only from the admin's IP; 80/443 from the internet; everything else denied. ufw mirrors this on the VM.
- SSH: key only (`~/.ssh/stitchly_azure` on the admin PC), no passwords, no root login, fail2ban.
- Unattended security upgrades, automatic reboot at 03:30 PKT if a kernel update needs it.
- Docker logs rotate (10 MB × 5). Containers run with `no-new-privileges`; all have `restart: unless-stopped`.
- MongoDB requires authentication; the API uses a least-privilege user (`readWrite` + `dbAdmin` on `boutique_db`).
- Secrets live only in `/opt/stitchly/.env` on the VM (mode 600) and in the admin's private copy
  `C:\Users\user\stitchly-automation\azure-prod\.env`. `env.example` lists the names.
- The n8n editor is not public. Open it with `scripts/n8n-tunnel.ps1`, then browse to http://localhost:5680.

> **MongoDB version note:** MongoDB 9.0.0–9.0.3 refuse to start on Ubuntu's 7.0 kernels (SERVER-121912). Keep
> `mongo:9.0.4` or later.

## Files

| Path | Purpose |
|---|---|
| `cloud-init.yaml` | First-boot hardening + Docker install |
| `compose.yaml`, `Caddyfile`, `mongo-init/` | The stack (copied to `/opt/stitchly`) |
| `../../server/Dockerfile` | API image |
| `scripts/migrate-data.mjs` | One-time data + image migration (dry run by default) |
| `scripts/backup.sh` | Daily backup (cron 02:15 PKT) |
| `scripts/health.sh` | Health check (cron every 5 min) |
| `scripts/deploy-update.sh` | Ship code changes from the PC |
| `scripts/update-ssh-ip.ps1` | Re-allow SSH after your home IP changes |
| `scripts/n8n-tunnel.ps1` | Open the n8n editor over SSH |

## Everyday operations

```powershell
ssh -i $env:USERPROFILE\.ssh\stitchly_azure azureuser@stitchly.southindia.cloudapp.azure.com
```

On the VM (`cd /opt/stitchly`):

- Status: `docker compose ps` · Logs: `docker compose logs -f api` · Health log: `tail /var/log/stitchly/health.log`
- Restart one service: `docker compose restart api` · Run a backup now: `sudo scripts/backup.sh`
- Test the alert email: `sudo HEALTH_TEST=1 scripts/health.sh` (sends a labelled test alert), then
  `sudo rm -f /var/lib/stitchly-health/alerted` so real alerts are not held back for 6 hours.
  `HEALTH_DRY=1` checks and logs without emailing.
- `BREVO_API_KEY` in `.env` must be the same valid key as the n8n "Brevo account" credential (health alerts use it).

Ship code changes (Git Bash, repo root): `bash deploy/azure/scripts/deploy-update.sh`

Stop paying for compute while keeping everything (disk, IP and storage still cost ≈ $9/month):

```powershell
az vm deallocate -g stitchly-production-rg -n stitchly-vm
az vm start -g stitchly-production-rg -n stitchly-vm
```

## Backups and restore

`scripts/backup.sh` writes `/var/backups/stitchly/<UTC timestamp>/` (kept 7 days) and copies it to Blob
`backups/backups/<timestamp>/` (deleted automatically after 35 days):

- `mongo-boutique_db.archive.gz` — `mongodump` of the whole database, **including all images** (GridFS)
- `n8n-database.sqlite.gz` — consistent SQLite backup (workflows, credentials, data tables, owner account)
- `n8n-files.tgz` — the rest of the n8n folder, including the `config` file with the encryption key
- `postgres-all.sql.gz` — `pg_dumpall` of every PostgreSQL database plus roles (checked for the completion marker)
- `redis.rdb` — Redis snapshot taken through the `admin` ACL user
- `waha-sessions.tgz` — WAHA session storage; SQLite files copied with `.backup` and integrity-checked
- `config.tgz` — `.env` (all secrets), compose file, Caddyfile, mongo-init, postgres-init, scripts
- `SHA256SUMS`

The Blob copy contains secrets: the container is private and only the VM's managed identity and the account owner can
read it.

Restore the database (on the VM):

```bash
gunzip -c mongo-boutique_db.archive.gz | docker compose exec -T mongo sh -c \
  'mongorestore -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive --drop'
```

Restore n8n: `docker compose stop n8n task-runners`, replace `database.sqlite` in the `stitchly_n8n_data` volume with the
unzipped backup (owner uid 1000, remove any `-wal`/`-shm` files), start again. The `N8N_ENCRYPTION_KEY` in `.env`
must be the original key.

Restore PostgreSQL (all databases and roles; `--clean` drops and recreates them):

```bash
gunzip -c postgres-all.sql.gz | docker compose exec -T postgres psql -U postgres -q
```

(Two "current user cannot be dropped" errors for the `postgres` role are expected.) Restore Redis: `docker compose stop
redis`, copy `redis.rdb` to `dump.rdb` in the `stitchly_redis_data` volume, remove the `appendonlydir` folder, start.
Restore WAHA: `docker compose stop waha`, empty the `stitchly_waha_sessions` volume, extract `waha-sessions.tgz` into it,
`docker compose start waha`.

Restore test 2026-12-13: marker rows written to PostgreSQL and Redis, backup taken, downloaded back from Blob (all
checksums matched), restored into throwaway containers on an isolated network: marker, `chatwoot` role (no superuser),
database owner and all five extensions came back; Redis marker came back. Markers and containers removed afterwards.

## Email automation (LIVE since 2026-12-12T22:53:56Z)

The hosted n8n is a copy of the local installation: same 14 workflows and IDs, both credentials, owner account and
encryption key. Settings: `MODE=live`, `AUTOMATION_START=2026-12-12T22:53:56.098Z` (go-live; nothing that happened
before it is emailed to customers), `RECOVERY_MAX_AGE_MINUTES=120`, `STITCHLY_API_BASE=http://api:5000`.
The hosted event poller is published (every 2 minutes). **The local poller must stay unpublished permanently** —
only one installation may ever process events.

Rollback (immediately on any duplicate or unexpected email): open the editor with `scripts/n8n-tunnel.ps1`,
unpublish "Stitchly - Event poller (schedule)", and set `MODE` back to `test` in the `stitchly_settings` data table.
Unprocessed events stay queued in MongoDB.

## Verification at deployment (2026-12-13)

| Check | Result |
|---|---|
| Pre-migration backup restored into a throwaway DB | identical to live, all 9 collections |
| Migration (dry run, then apply) | categories 26, products 194 (active only), users 4, orders 3, reviews 1, wishlist 3, carts 3; 858 images SHA-256 verified, 0 duplicates |
| Excluded | 51 inactive SVG placeholder products, 2 wishlist items and 1 cart line pointing at them |
| Public ports | 80/443 open; 22 admin IP only; 27017, 5000, 5678, 5679 closed |
| HTTPS | Let's Encrypt certificate, HTTP→HTTPS redirect, HSTS |
| API test suite against the public URL | phases 4, 5, 6, 7, 8, A, B and inventory pass; the only differences are expected: placeholder products not migrated (2 checks) and a forged token rejected with 401 instead of 403 (new JWT secret). Phases C/D start their own local servers and are run locally |
| Storefront | desktop and mobile: 0 broken images, 0 console errors, no horizontal overflow |
| n8n | 14 workflows (same IDs), 2 credentials decrypt, owner account; poller unpublished, MODE=test |
| HMAC | n8n → `http://api:5000` signed requests accepted (pending + ack) |
| Brevo end to end | temporary customer `rimalatif7+azure@gmail.com` → welcome email sent, public links only; fixtures removed by exact IDs |
| Backup → Blob → restore into a throwaway MongoDB | counts, 42 indexes and image bytes identical; n8n SQLite integrity ok |
