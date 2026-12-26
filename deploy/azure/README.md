# Stitchly on Microsoft Azure

Production **backend** of Stitchly: Express API, MongoDB, Chatwoot and its n8n email automation on a single Ubuntu VM running Docker Compose.
This file contains no secrets. Services, ports and variables at a glance, and how to run things locally with Docker:
[docker/README.md](../../docker/README.md).

**Storefront:** https://mystitchly.vercel.app (Vercel only, see `../vercel/README.md`)
**API host:** https://stitchly-api.southindia.cloudapp.azure.com (`/api`, `/uploads`, `/webhook`; Chatwoot on `:8443`; every other path is 404)

## Architecture

```
Internet ──443/80──▶ Caddy (automatic Let's Encrypt HTTPS, security headers)
                       ├─ /            → 404 (no website here; the storefront is on Vercel)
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

| Container | Limit (RAM / RAM+swap) | Peak seen (2026-12-13) |
|---|---|---|
| caddy | 192 MB / 240 MB | 49 MB |
| mongo (WiredTiger cache 1 GB) | 1536 MB / 1920 MB | 619 MB (data migration) |
| api | 384 MB / 480 MB | 122 MB |
| n8n | 1280 MB / 1600 MB | 733 MB |
| task-runners | 384 MB / 480 MB | 110 MB |
| postgres (shared_buffers 128 MB, 60 connections) | 512 MB / 640 MB | 146 MB |
| redis — Chatwoot (`maxmemory 160mb`, `noeviction`, AOF) | 224 MB / 288 MB | 15 MB |
| redis-waha — WAHA (`maxmemory 48mb`, `noeviction`, AOF) | 96 MB / 128 MB | 9 MB |
| waha (Node heap capped at 320 MB) | 512 MB / 640 MB | 272 MB |
| chatwoot-web | 1024 MB / 1280 MB | 813 MB |
| chatwoot-sidekiq (image processing with libvips) | 896 MB / 1152 MB | 592 MB |
| caddy-chat | 128 MB / 160 MB | 59 MB |
| **Sum of limits** | **7168 MB** of 7932 MB RAM (+ 2 GB swap) | real use ≈ 2.8 GB |

Limits are applied to running containers with `docker update` (no restart) and are also in `compose.yaml`. Revised
2026-12-13 (post-Phase 3) so the sum (7.0 GB) stays below physical RAM: ~760 MB stays free for the OS and Docker even
if every container reached its limit at once, plus 2 GB swap; typical free memory is ~5 GB.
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
| Networks | Internal `automation`, `waha-redis`, `waha-chatwoot`, `waha-gateway`, plus `waha-egress` for outbound HTTPS only (see "WhatsApp inbox" below). No published port and no Caddy route to WAHA |
| API auth | `WAHA_API_KEY=sha512:<hash>`; clients send the plain key (`WAHA_API_KEY_PLAIN`) in `X-Api-Key`. Only `/ping` is unauthenticated |
| Dashboard | enabled, user `stitchly-admin`, password `WAHA_DASHBOARD_PASSWORD`; reachable only from inside the Docker networks. Swagger disabled (credentials set so WAHA never generates and logs one) |
| Sessions | local file storage in volume `stitchly_waha_sessions` (`/app/.sessions`); no PostgreSQL. `WHATSAPP_RESTART_ALL_SESSIONS=false` (stopped sessions are never auto-started) |
| Webhooks | `http://n8n:5678/webhook/waha-events`, event `session.status` only since 2026-12-16 (no messages), HMAC-SHA512 (`WAHA_WEBHOOK_HMAC_KEY`, header `X-Webhook-Hmac`), exponential retries ×6 |
| Chatwoot app | `WAHA_APPS_ENABLED=true`, `WAHA_APPS_ON=chatwoot`, Redis queues `waha-stitchly:*` (Redis ACL user `waha`: only `waha-*` keys, no admin/dangerous commands). Used by the WhatsApp inbox, see below |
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

### WhatsApp inbox (WAHA + Chatwoot) — phone linked 2026-12-16

| Part | How it works |
|---|---|
| Outbound | Only `waha` joins `waha-egress` (bridge `br-waha-out`). `scripts/waha-firewall.sh` allows Azure DNS and TCP 443 to public addresses; other ports, this server, private ranges and Azure's metadata service are dropped. Applied at boot by `stitchly-waha-firewall.service` before Docker; `health.sh` checks it |
| WAHA → Chatwoot | `https://<SITE_ADDRESS>:8443`, resolved on `waha-gateway` to `caddy-chat` (valid certificate, traffic stays on the server) |
| Chatwoot → WAHA | Inbox callback `https://<SITE_ADDRESS>:8443/waha-callback/default/<app id>`. `Caddyfile.chat` accepts POST on that exact path from `SERVER_PUBLIC_IP` only; `waha-callback` then checks Chatwoot's HMAC signature, age (5 min) and repeats, because WAHA does not check it. Chatwoot's protection against private addresses stays on |
| Inbox | "Stitchly WhatsApp" (API, id 2), one conversation per contact, no greeting. The AI assistant answers, see below. WAHA uses the existing administrator's access token, stored in WAHA's volume |
| Session | `default`, WORKING. Groups, status, channels and broadcasts ignored; WAHA keeps no chat or message copies |
| Privacy | n8n gets no messages. Queue jobs (they contain text) are kept 1 h, failed ones 24 h. WAHA logs the text of undeliverable messages, so its log is limited to 2 × 2 MB |

Set up again on a new server: `setup-whatsapp-inbox.sh inbox`, `waha-firewall.sh install`,
`docker compose up -d --no-deps waha waha-callback caddy-chat`, `setup-whatsapp-inbox.sh connect`.
The "WhatsApp Integration (WAHA)" conversation in the inbox controls the session: `status` and `help` are harmless,
`start`, `restart`, `qr`, `stop` and `logout` act on the phone connection. If the inbox's signing secret is ever reset,
run `setup-whatsapp-inbox.sh inbox` and recreate `waha-callback`.

**Linking the phone (owner only):** run `scripts/waha-tunnel.ps1`, open `http://localhost:3001/dashboard` (user
`stitchly-admin`, `WAHA_DASHBOARD_PASSWORD`; API key `WAHA_API_KEY_PLAIN`), start session `default` and scan the QR code.
**Undo:** stop the session, then delete the Chatwoot app in WAHA; the inbox can stay.
Automated sending stays off (`WHATSAPP_MODE=off`, and `live` is refused in the sender's code).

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

### Chatwoot customer support (Phase 3, 2026-12-13)

| Item | Configuration |
|---|---|
| Version | `chatwoot/chatwoot:v4.20.3-ce` (MIT Community Edition), Rails 8, Puma single mode, Sidekiq 5 threads |
| URL | **https://stitchly-api.southindia.cloudapp.azure.com:8443** (agent sign-in at `/app/login`) |
| Services | `chatwoot-web` (1024 MB / 1280 MB), `chatwoot-sidekiq` (1024 MB / 1280 MB), `caddy-chat` (128 MB / 160 MB); `restart: unless-stopped`, `no-new-privileges` |
| Health checks | web: `GET /api` (database + queue status); worker: built-in sidekiq-alive heartbeat `:7433`; `health.sh` also checks `https://…:8443/api` from outside every 5 min |
| HTTPS | Separate Caddy (`caddy-chat`, `Caddyfile.chat`) on **8443 only**, sharing the main Caddy's certificate storage (same Let's Encrypt certificate, renewed by the main Caddy). HSTS, `nosniff`; `/super_admin` and `/monitoring` return 404 publicly. Plain HTTP on 8443 is refused (400); there is no HTTP→HTTPS redirect for 8443 because port 80 belongs to the main Caddy |
| Ports | NSG rule `Allow-Chatwoot-8443` (priority 130, free) + ufw. Rails port 3000 is not published except `127.0.0.1:3002` on the VM (super-admin console over an SSH tunnel) |
| Networks | `chat` (caddy-chat, web, worker; outbound internet for email/updates) and internal `data` (PostgreSQL, Redis, WAHA). Chatwoot cannot reach MongoDB, the API or n8n |
| Database | Existing PostgreSQL, database `chatwoot`, role `chatwoot` (no superuser/createdb/createrole), 114 tables |
| Redis | Existing Redis (`redis`), ACL user `chatwoot` (no admin/`FLUSHALL`/`FLUSHDB`/`DEBUG`/`SHUTDOWN`). Used only by Chatwoot: WAHA has its own instance `redis-waha` (see below) |
| Files | Volume `stitchly_chatwoot_storage` (attachments, avatars) — in the daily backup as `chatwoot-storage.tgz` |
| Secrets | `CHATWOOT_SECRET_KEY_BASE`, `CHATWOOT_DB_PASSWORD`, `REDIS_CHATWOOT_PASSWORD` in `.env`. Original admin sign-in in `/root/stitchly-secrets/chatwoot-admin.env` (VM, root only) and the owner's offline copy (password since changed by the owner; 2FA on); admin API token in `/root/stitchly-secrets/chatwoot-api-token` |
| Sign-up | Public sign-up disabled. Telemetry disabled (Chatwoot still sends a version check to chatwoot.com) |

**Hardening after Phase 3 (2026-12-13):**
- **Redis isolation:** WAHA moved to its own Redis process `redis-waha` (volume `stitchly_redis_waha_data`, users
  `admin` + `waha`, `default` off) on internal network `waha-redis`, which only WAHA joins. WAHA left the `data`
  network: it can no longer reach PostgreSQL, Chatwoot's Redis or MongoDB. WAHA and Chatwoot talk only over the
  internal `waha-chatwoot` network (for the future WhatsApp inbox). The `waha` login was removed from Chatwoot's
  Redis. Verified: Chatwoot cannot resolve or connect to `redis-waha`; WAHA's credentials are rejected by `redis`;
  anonymous access is refused by both. Backups add `redis-waha.rdb`; `health.sh` checks it.
- **2FA:** Active Record encryption keys (`CHATWOOT_AR_*` in `.env`) enable Chatwoot's two-factor authentication.
  **Keep these keys**: without them 2FA secrets and encrypted integration tokens cannot be read (they are in `.env`,
  the private copy and every `config.tgz` backup).
- **Hub calls blocked:** `extra_hosts` points `hub.2.chatwoot.com` to 127.0.0.1 in both Chatwoot containers, so the
  daily version check no longer sends the host name/version (side effect: no "new version available" banner).
- **Email (enabled 2026-12-13):** Chatwoot sends through the Brevo SMTP relay (`smtp-relay.brevo.com:587`,
  STARTTLS, login auth) as **Stitchly <verified sender>** — the same verified Brevo sender and name as the n8n
  customer emails. The SMTP login and SMTP key are only in `/opt/stitchly/.env` (`CHATWOOT_SMTP_*`, mode 600) and
  the private copies (`azure-prod\.env`, `azure-prod\brevo-smtp-key.txt`, readable only by the admin's Windows user).
  Test email delivered 2026-12-13 16:04 UTC (Brevo: delivered + opened). Inbound email is off (no email inbox, no
  inbound service). To rotate the key: replace `brevo-smtp-key.txt` and rerun
  `bash deploy/azure/scripts/enable-chatwoot-smtp.sh` (recreates only the Chatwoot containers, sends one test email).
  Brevo free plan: 300 emails/day shared with n8n.
- `deploy-update.sh` never recreates Redis or n8n (see *Deploying*).

**Configured:** account *Stitchly*; administrator *Stitchly Admin* (the project's admin alert email, super admin);
inbox *Stitchly Website* (website widget, colour #6B422F, greeting, auto-assignment on, admin is a member);
team *stitchly support*; labels `order delivery return exchange sizing payment complaint ai-handover whatsapp`
(`ai-handover` is reserved for the future AI→human hand-over); 6 canned responses (`/greeting /ordernumber /delivery
/cod /sizing /thanks`). Conversation statuses (open / pending / snoozed / resolved) are Chatwoot's built-ins.

**Human support on the storefront:** only on the **Contact Us** page (`/contact`). *Start a Conversation* loads
Chatwoot's SDK and opens the website inbox's chat window (`client/src/services/supportChat.js`); Chatwoot's floating
launcher is switched off, so the AI assistant is the only floating chat. Enabled at build time by
`VITE_CHATWOOT_BASE_URL` and `VITE_CHATWOOT_WEBSITE_TOKEN` (the inbox token is public by design; both are set in
Vercel, see `../vercel/README.md`).

| Part | How it works |
|---|---|
| Contact form | `POST /api/support/contact` → the same inbox (the visitor's open conversation, or a new one), with name, email, order number and a private note for the agent. "Sent" only after Chatwoot accepted it; the same form sent twice is delivered once; 5 per visitor per hour (`SUPPORT_CONTACT_RATE_LIMIT`) |
| Unread replies | `GET /api/support/inbox` asks Chatwoot's widget API with the visitor's own chat token: a count on the *Contact Us* menu link, a dot on the phone menu button. Checked on page load, every minute while the tab is visible, and on return to the tab |
| Customer identity | Logged-in customers are identified with Chatwoot's signed identity (`CHATWOOT_HMAC_TOKEN`, server only), so agents see who writes and the conversation follows the customer to another device. Logging out ends the chat in that browser |
| Reply emails | 2 minutes after an agent's reply Chatwoot emails it to the customer through Brevo, unless they have read it in the chat (Contact Us or the AI panel). Needs the customer's email (form, login, or typed in the chat) |

Setup (done 2026-12-15, safe to run again): `sudo /opt/stitchly/scripts/setup-contact-support.sh`. It fixes
"Channel email domain not present" and writes `CHATWOOT_HMAC_TOKEN`. Customers who answer the *email* write to the
sender mailbox, not to Chatwoot: there is no inbound mail domain. Their answer in the chat does reach the conversation.

**Signing in:** open the URL and sign in as the admin with your own password and a code from your authenticator
app. **Done 2026-12-13:** the owner changed the admin password and enabled two-factor authentication. The password in
the setup file `chatwoot-admin.env` is the original one and is no longer valid (kept only as a setup record). The
admin API token and the "Stitchly AI" bot token used by the site are separate and keep working.
Agents sign in only over HTTPS on 8443. The super-admin console is not public: `ssh -L 3002:127.0.0.1:3002 …` then
http://localhost:3002/super_admin.

**Email setup reference (now enabled — see the hardening notes above):** Chatwoot needs SMTP. The Brevo account has the SMTP relay (`smtp-relay.brevo.com:587`)
and `ALERT_SENDER` is a verified sender, but the Brevo **API key is not an SMTP key**. To enable: create an SMTP key
in Brevo (SMTP & API → SMTP), add to `/opt/stitchly/.env`: `SMTP_ADDRESS=smtp-relay.brevo.com`, `SMTP_PORT=587`,
`SMTP_USERNAME=<Brevo SMTP login>`, `SMTP_PASSWORD=<SMTP key>`, `SMTP_AUTHENTICATION=login`,
`SMTP_ENABLE_STARTTLS_AUTO=true`, add the same names to both Chatwoot services' `environment`, then
`docker compose up -d --no-deps chatwoot-web chatwoot-sidekiq`. Inbound email (customers answering by email into Chatwoot) is off.

**WhatsApp:** see "WhatsApp inbox" above.

### AI assistant on WhatsApp (2026-12-16)

WhatsApp customers talk to the same assistant as on the website; only the wording is different (numbers and YES/NO instead
of buttons). Code: `server/services/whatsappService.js`, design: `server/docs/PHASE4-AI-SUPPORT.md`.

```
customer -> WAHA -> Chatwoot "Stitchly WhatsApp" -> signed account webhook -> api
customer <- WAHA <- waha-callback <- the same conversation <- reply posted by the bot "Stitchly AI"
```

| Topic | Rule |
|---|---|
| Switch | `sudo scripts/setup-whatsapp-ai.sh on` or `off`, then `sudo docker compose up -d --no-deps api`. Off: agents answer by themselves |
| Pausing the AI | Reply in Chatwoot, or from the phone itself; or the customer types "agent" / asks for a person |
| Giving it back | **Resolve** the conversation. The AI answers the customer's next message |
| Answered | Text messages in private chats. Not answered: groups, calls, reactions, messages older than 10 minutes |
| Cart and orders | Only after the customer sends a one-time code from `<shop>/whatsapp` (behind their login). Never by phone number |
| Orders and changes | Only after a plain YES to the current summary |
| Limits | `WHATSAPP_AI_MESSAGE_LIMIT` (20 per chat in 10 minutes), `_DAILY_LIMIT` (100 per chat), `_HOURLY_LIMIT` (300 in all chats) |
| Assignment | Automatic assignment is off for this inbox; a handover still assigns and e-mails the agent |

Messages that reach Chatwoot while the API is down are not sent to it again: answer them in Chatwoot. WAHA is an unofficial
WhatsApp client, so WhatsApp can restrict the number; the assistant only ever replies, it never writes first.

### All customer channels in one Chatwoot workspace (2026-12-16)

| Inbox | Channel | Who answers |
|---|---|---|
| Stitchly AI Chatbot | Website "Ask Stitchly" chat, from the first message | AI; a person after a handover or when an agent replies |
| Stitchly Website | Contact Us page: live chat and contact form | Agents |
| Stitchly WhatsApp | WhatsApp through WAHA | AI; a person after a handover or when an agent replies |
| Stitchly Email | Dedicated support Gmail account (connected 2026-12-16) | Agents |

**Why a separate chatbot inbox:** the website inbox sends a greeting, asks guests for an e-mail address and assigns (and
e-mails) an agent for every new conversation. That is right for people who want a person, wrong for every AI chat. An API
inbox also accepts both directions and keeps one conversation per chat.

**Working with it:** *Conversations → All* shows everything; the inbox name is on every conversation. AI chats are
unassigned, handed-over ones are under *Mine*. The first agent reply silences the AI; **Resolve** gives the chat back to it
(it answers the customer's next message). Private notes never reach the customer.

**Connecting the support Gmail account (owner only):** create the account, turn on 2-Step Verification, create an app
password, then run `scripts/connect-support-email.ps1`. Gmail is read by IMAP and answered through Gmail's SMTP; the
Brevo settings are not touched. Undo: delete the app password in the Google account.

Chatwoot's *e-mail continuity for API inboxes* is on, so an agent's reply the customer has not read on the website is
e-mailed to them (as in the website inbox). AI answers are marked as read and are not e-mailed. It is an account-wide
setting: a WhatsApp contact who also has an e-mail address in Chatwoot can get an unread agent reply by e-mail too.

### AI customer support + Chatwoot handover (Phase 4, 2026-12-13)

The storefront's existing **"Ask Stitchly"** panel is now the support chat (the only
floating chat; direct human support is on the Contact Us page). Details and design: `server/docs/PHASE4-AI-SUPPORT.md`.

| Item | Configuration |
|---|---|
| AI | Existing Boutique Assistant (Gemini free tier via `STYLIST_MODEL`, no paid fallback). Products are retrieved from MongoDB first (only matching in-stock items go to Gemini); every price in an answer is checked against the database |
| Orders | Answered by the API itself, **never sent to Gemini**: logged-in customer only, `Order.find({ customer: <login> })`, read-only (no cancel/edit/refund), no address/phone/ids |
| Chatbot inbox | Every chat is copied into the Chatwoot inbox **"Stitchly AI Chatbot"** (API type) from its first message: customer messages as incoming, AI answers as outgoing from the bot "Stitchly AI", label `ai-chat`, nobody assigned. Set up by `scripts/setup-chatbot-inbox.sh` |
| Handover | Customer taps "Talk to our team" → in the **same** conversation: private note, team "stitchly support" + agent 1, label `ai-handover`. An agent can also join by simply replying |
| Agent replies | Chatwoot **account webhook** (id 1, `message_created`, `conversation_status_changed`) → `https://<SITE_ADDRESS>/api/support/chatwoot/webhook`, HMAC-SHA256 signed (`X-Chatwoot-Signature`, timestamp ≤ 5 min, delivery + message ids de-duplicated). Other inboxes are ignored before anything is stored. The browser polls every 5 s while a person is involved, every 15 s while an AI chat is open |
| States | `ai_active` → `handover_requested` → `human_active` → `resolved` (Chatwoot "Resolve") → AI answers again from the customer's next message |
| Outage | Customer messages are stored first; Chatwoot calls that fail are retried every minute until delivered |
| Secrets | `.env` only: `CHATWOOT_BOT_TOKEN`, `CHATWOOT_WEBHOOK_SECRET`, `CHATWOOT_HMAC_TOKEN` (by `setup-contact-support.sh`), `CHATWOOT_CHAT_INBOX_IDENTIFIER` (by `setup-chatbot-inbox.sh`) (+ public `CHATWOOT_WEBSITE_TOKEN`, `CHATWOOT_CHAT_INBOX_ID`, `CHATWOOT_TEAM_ID`, `CHATWOOT_ASSIGNEE_ID`); written by `scripts/setup-support-handover.sh` without being displayed |
| Data | MongoDB `supportsessions`, `supportmessages` (deleted 90 days after the last activity), `supportwebhookdeliveries` (1 day) |
| n8n / email | Unchanged. Agents are notified by Chatwoot itself (in-app; e-mail per their Chatwoot notification settings) |

Agents reply in Chatwoot as usual. To hand a conversation back to the AI, **Resolve** it. Private notes are never
shown to the customer.

## Security

- NSG: SSH (22) only from the admin's IP; 80/443 and 8443 (Chatwoot) from the internet; everything else denied. ufw mirrors this on the VM.
- SSH: key only (`~/.ssh/stitchly_azure` on the admin PC), no passwords, no root login, fail2ban.
- Unattended security upgrades, automatic reboot at 03:30 PKT if a kernel update needs it.
- Docker logs rotate (10 MB × 5). Containers run with `no-new-privileges`; all have `restart: unless-stopped`.
- MongoDB requires authentication; the API uses a least-privilege user (`readWrite` + `dbAdmin` on `boutique_db`).
- Secrets live only in `/opt/stitchly/.env` on the VM (mode 600) and in the admin's private copy outside the
  repository. `env.example` lists the names.
- The n8n editor is not public. Open it with `scripts/n8n-tunnel.ps1`, then browse to http://localhost:5680.

> **MongoDB version note:** MongoDB 9.0.0–9.0.3 refuse to start on Ubuntu's 7.0 kernels (SERVER-121912). Keep
> `mongo:9.0.4` or later.

## Files

| Path | Purpose |
|---|---|
| `cloud-init.yaml` | First-boot hardening + Docker install |
| `compose.yaml`, `Caddyfile`, `Caddyfile.chat`, `mongo-init/`, `postgres-init/` | The stack (copied to `/opt/stitchly`) |
| `../../server/Dockerfile` | API image |
| `scripts/migrate-data.mjs` | One-time data + image migration (dry run by default) |
| `scripts/backup.sh` | Daily backup (cron 02:15 PKT) |
| `scripts/health.sh` | Health check (cron every 5 min) |
| `scripts/deploy-update.sh` | Ship the committed backend from the PC: `api` (default), `caddy` or `config`; restarts only what it changes |
| `scripts/update-ssh-ip.ps1` | Re-allow SSH after your home IP changes |
| `scripts/n8n-tunnel.ps1` | Open the n8n editor over SSH |
| `scripts/waha-tunnel.ps1` | Open WAHA's private dashboard over SSH |
| `scripts/waha-firewall.sh` | On the VM: limit WAHA's outbound traffic (`install`, `check`, `remove`) |
| `scripts/setup-chatbot-inbox.sh` | On the VM: the inbox for the website chatbot, its label and `.env` values |
| `scripts/connect-support-email.ps1` | Owner only: connect the support Gmail account (runs `setup-email-inbox.sh` on the VM) |
| `scripts/setup-whatsapp-inbox.sh` | On the VM: Chatwoot inbox, WAHA session and app, without starting the session |
| `scripts/enable-chatwoot-smtp.sh` | Turn on Chatwoot email once a Brevo SMTP key exists |
| `scripts/setup-support-handover.sh` | On the VM: create/reuse the Chatwoot agent bot + signed webhook for the AI support handover, write their values into `.env` |

## Everyday operations

```powershell
ssh -i $env:USERPROFILE\.ssh\stitchly_azure azureuser@stitchly-api.southindia.cloudapp.azure.com
```

On the VM (`cd /opt/stitchly`):

- Status: `docker compose ps` · Logs: `docker compose logs -f api` · Health log: `tail /var/log/stitchly/health.log`
- Restart one service: `docker compose restart api` · Run a backup now: `sudo scripts/backup.sh`
- Price changes in Admin → Assistant: `sudo scripts/set-assistant-prices.sh on` or `off` (recreates only the api container).
- Cancelling an order in Admin → Assistant: `sudo scripts/set-assistant-cancellations.sh on` or `off` (the same way).
- Failure alerts in Admin → Automation: `sudo scripts/set-monitoring.sh on` or `off` (the same way). While on, `health.sh` reports to the API,
  which e-mails the admin; it e-mails itself only when the API cannot take the report (`server/docs/MONITORING.md`).
- Daily and weekly business reports in Admin → Automation: `sudo scripts/set-business-reports.sh on` or `off` (the same way;
  `server/docs/BUSINESS-REPORTS.md`).
- "Continue with Google" for customers: `sudo scripts/set-google-login.sh <client ID>` or `off`; what to create in the Google Cloud
  Console is in `server/docs/GOOGLE-LOGIN.md`.
- Prove once a month that the newest backup can be restored: `sudo scripts/restore-test.sh` (temporary containers, live data untouched).
- Test the alert email: `sudo HEALTH_TEST=1 scripts/health.sh` (sends a labelled test alert), then
  `sudo rm -f /var/lib/stitchly-health/alerted` so real alerts are not held back for 6 hours.
  `HEALTH_DRY=1` checks and logs without emailing.
- `BREVO_API_KEY` in `.env` must be the same valid key as the n8n "Brevo account" credential (health alerts use it).

## Deploying

| Part | Where | How |
|---|---|---|
| Frontend | Vercel only | `cd client && vercel deploy --prod --yes` (see `../vercel/README.md`) |
| API | this VM | `bash deploy/azure/scripts/deploy-update.sh` — exact pushed commit, rebuilds and restarts only `api`, goes back to the previous image if it does not become healthy |
| Caddy routes | this VM | `bash deploy/azure/scripts/deploy-update.sh caddy` — validated first, then reloaded |
| `compose.yaml`, scripts | this VM | `bash deploy/azure/scripts/deploy-update.sh config`, then `sudo docker compose up -d --no-deps <changed service>` |
| Database | this VM | MongoDB container + volume `stitchly_mongo_data`; never part of a deployment |

Never run a plain `docker compose up -d` for an update: it can also recreate MongoDB, PostgreSQL, Redis, WAHA and n8n.

## Host names

| Name | Azure resource | Purpose |
|---|---|---|
| `stitchly-api.southindia.cloudapp.azure.com` | `stitchly-ip` (the VM) | API, images, webhooks, Chatwoot (`:8443`), SSH |
| `stitchly.southindia…` (retired 2026-12-15) | `stitchly-ip2` (not attached to anything) | Serves nothing. The name is only kept reserved so nobody else can claim it and impersonate the shop in old e-mail links (about $3.65/month). Deleting `stitchly-ip2` releases it |

`SITE_ADDRESS` in `.env` is the API host; `STOREFRONT_URL` is the Vercel site (e-mail links, CORS). Do not mix them.
To change the API host: make the new name work beside the old one first (an Azure public IP has one DNS label), update
Vercel `VITE_API_BASE_URL` + `VITE_CHATWOOT_BASE_URL`, then `SITE_ADDRESS`, recreate `api`, `chatwoot-web`,
`chatwoot-sidekiq`, `n8n`, `caddy`, `caddy-chat` (each with `--no-deps`) and run `setup-support-handover.sh`.
Rollback copies of the 2026-12-15 move: `/var/backups/stitchly-manual/pre-api-hostname`.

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

All workflows are exported, without credentials, in [automation/n8n](../../automation/n8n/README.md); that guide lists
what each one does. The hosted n8n started as a copy of the local installation: same workflows and IDs, both credentials, owner account and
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
| Brevo end to end | temporary customer with a test address → welcome email sent, public links only; fixtures removed by exact IDs |
| Backup → Blob → restore into a throwaway MongoDB | counts, 42 indexes and image bytes identical; n8n SQLite integrity ok |
