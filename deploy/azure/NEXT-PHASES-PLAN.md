# Stitchly — next phases on the existing Azure VM

> **Historical plan (2026-12-13).** Host names and the storefront described below have changed: the storefront is on
> Vercel and the API host is `stitchly-api.southindia.cloudapp.azure.com` since 2026-12-15. See `README.md`.

**Status:** Phases 1, 2 and 3 done 2026-12-13 (see README). Post-Phase-3 hardening done (Redis isolation, memory limits, 2FA support, Chatwoot SMTP); Chatwoot admin password changed and 2FA enabled by the owner (2026-12-13). **Phase 4 (AI customer support + Chatwoot handover) done 2026-12-13** (see README). **AI Shopping Agent Milestone 1 (conversational ordering) done 2026-12-13.** **Milestone 2 (AI cart management + Roman Urdu) done 2026-12-13.** **Milestone 3 (AI order tracking, cancellation + modification) done 2026-12-14** (commit 5521645, see server/docs/MILESTONE3-ORDER-TRACKING-MODIFICATION.md). **Milestone 4 (AI reorder assistant) done 2026-12-14** (commit 245b534, see server/docs/MILESTONE4-AI-REORDER-ASSISTANT.md). **Milestone 5 (admin smart automation) done 2026-12-14** (see server/docs/MILESTONE5-ADMIN-SMART-AUTOMATION.md); follow-up 2026-12-15: one combined e-mail for automatically confirmed orders (commit f70cc0e, section 12). Phase 5 (WhatsApp) not started — needs separate approval.

Audit date: 2026-12-13. Nothing in this plan has been provisioned. No secrets in this file.

## 1. Existing infrastructure (audited)

| Item | Finding |
|---|---|
| Subscription | Azure Free Trial, spending limit on, enabled |
| Credit | $200.00 sign-up credit; **estimated balance $199.06** (first ~14 h cost $0.94; Azure billing lags ~1 day) |
| Credit expiry | **2027-01-11 20:18 UTC** — the credit is one-off, not monthly; unused credit is lost at expiry |
| VM | Standard_D2as_v5, 2 vCPU (AMD EPYC 7763, not burstable), 7.9 GB RAM, 2 GB swap (unused), South India |
| Disk | 64 GB Standard SSD: 12 GB used, **50 GB free** (20 %) |
| Load | 1-min load peak 0.78 since launch; typical 0.1–0.4 |
| Containers (RAM now) | n8n 369 MB · MongoDB 252 MB · API 61 MB · Caddy 33 MB · task runners 8 MB → **≈ 720 MB** |
| Free memory | lowest "available" since launch: 6.3 GB |
| Health | 153 OK checks, 0 real problems (3 entries were the controlled alert tests) |
| Email automation | LIVE since 2026-12-12 22:53:56 UTC; 910 successful poller runs/24 h; 0 events queued |
| Backups | daily 02:15 PKT to private Blob (35-day retention); restore tested |
| Monitoring | 5-minute health check with Brevo alert (delivery verified), Azure CPU/memory/availability alerts |
| Budgets | `stitchly-monthly-138` ($138/month) and `stitchly-total-200` ($200), alerts 50/75/90/100 % + forecast |
| Network | Public: 80/443 only; SSH 22 from the admin IP only (rule updated 2026-12-13 after the home IP changed) |

## 2. Costs

| | $/month |
|---|---|
| Current: VM 88.33 + disk 4.80 + IP 3.65 + Blob/alerts < 0.50 | **≈ 97.30** |
| Proposed additions (Option A below) | **+ 0.00 – 0.10** (slightly larger backups) |
| Proposed total | **≈ 97.40** |

Credit forecast at ~$3.20/day: about **$93 used by the expiry date, about $106 of credit left unused and lost**.

> **Important budget conflict.** After 2027-01-11 the subscription must be upgraded to pay-as-you-go or it is disabled
> (site, n8n and email automation stop). From then on the ≈ $97/month is charged to your card. A $200 *absolute*
> ceiling on real money would be reached after ~2 months of paid running (≈ mid-March 2027). Decide before January:
> upgrade and accept ≈ $97/month, or plan a shutdown/export.

## 3. Capacity analysis (realistic, not "Docker can start it")

Sources: Chatwoot requires "4GB RAM … minimum" and recommends 4 cores **for up to 10,000 conversations/day**, plus
≥ 1 GB swap; Sidekiq "can use 1GB+" when very active; Redis ≈ 100 MB to start; Postgres 5–10 GB disk. WAHA's GOWS
engine runs without a browser (WAHA publishes no per-session figures — estimates below are from comparable Go/Node
WhatsApp clients and must be measured in Phase 2).

| Service | Idle RAM | Busy RAM | Proposed hard limit |
|---|---|---|---|
| OS, Docker, Caddy | 0.7 GB | 0.8 GB | — |
| MongoDB (cache capped at 1 GB) | 0.25 | 1.3 | 1.6 GB |
| Stitchly API | 0.06 | 0.25 | 0.5 GB |
| n8n + task runners | 0.38 | 0.8 | 1.2 GB |
| **PostgreSQL 16 + pgvector** (Chatwoot) | 0.15 | 0.5 | 0.75 GB |
| **Redis 7** (Chatwoot + WAHA apps, maxmemory 192 MB) | 0.02 | 0.15 | 0.25 GB |
| **Chatwoot web** (1 Puma worker, 5 threads) | 0.55 | 0.9 | 1.0 GB |
| **Chatwoot Sidekiq** (concurrency 5) | 0.45 | 1.0 | 1.0 GB |
| **WAHA (GOWS, 1 session)** | 0.12 | 0.3 | 0.5 GB |
| **Total** | **≈ 2.7 GB** | **≈ 6.0 GB** | 7.9 GB RAM + 2 GB swap |

- **RAM:** fits. Normal use ≈ 3–4 GB; a simultaneous worst case ≈ 6 GB leaves ≈ 1.9 GB plus swap. Hard memory
  limits stop Chatwoot/WAHA from starving MongoDB and the shop.
- **CPU:** 2 vCPU is half of Chatwoot's recommendation, which is sized for 10,000 conversations/day. For a boutique
  (tens to a few hundred conversations/day) it is adequate; expect slower Chatwoot pages during its first start and
  database migrations (run off-peak). Watch the existing CPU alert (> 90 % for 15 min).
- **Disk:** + ≈ 5 GB for images (Chatwoot ≈ 2.5 GB, WAHA ≈ 1 GB, Postgres, Redis), Postgres data grows slowly.
  50 GB free → **no extra disk needed**.
- **Verdict:** all components **can run safely on the current VM** at Stitchly's expected volume, *with* memory limits
  and Chatwoot tuned small. Not suitable for heavy agent teams or thousands of conversations a day.

**Fallback if Phase 1–3 measurements exceed 6.5 GB used:** resize to Standard_E2as_v5 (2 vCPU, **16 GB**) —
$116.07/month → total ≈ $125/month (within $138; allowed for this Free Trial in South India). Needs a ~5-minute
restart. 4 vCPU/16 GB (D4as_v5, $177.39) would exceed $138. No second VM is needed.

## 4. Architecture (same VM, same Caddy, same backups)

```
Internet ─443─▶ Caddy ─┬─ stitchly.southindia.cloudapp.azure.com       → storefront, /api, /uploads, /webhook (as today)
                       └─ stitchly.southindia.cloudapp.azure.com:8443  → Chatwoot (Option A)
Private Docker network only:
  mongo · api · n8n · task-runners            (unchanged — not duplicated)
  postgres:16 (pgvector) → database chatwoot, restricted user chatwoot (WAHA does not use Postgres)
  redis:7.4     → ACL users: admin, chatwoot; Phase 2 adds a separate waha user
  chatwoot-web · chatwoot-sidekiq
  waha (devlikeapro/waha, GOWS)   → never public; dashboard only via SSH tunnel
WAHA ──HMAC-signed webhooks──▶ http://n8n:5678/webhook/... (internal)
WAHA ◀──▶ Chatwoot (WAHA built-in Chatwoot app, internal URLs)
n8n ──▶ Stitchly API (existing signed /api/automation), WAHA API (X-Api-Key), Chatwoot API (agent token)
```

**Chatwoot hostname.** Chatwoot needs its own origin (sub-path hosting is not supported) and an Azure public IP has
only one DNS label. No domain purchase:
- **Option A (recommended, $0):** same hostname on port **8443** with the existing Let's Encrypt certificate.
  Needs NSG + ufw rule for 8443. Drawback: a few strict networks block non-443 ports (widget may not load there).
- Option B (+$3.65/month): second static public IP with DNS label `stitchly-chat` on the same VM (secondary NIC IP
  configuration). Clean `https://stitchly-chat.southindia.cloudapp.azure.com`.

**Access control.** Chatwoot: signups disabled (default), owner-created agents only, 2FA for agents,
`/super_admin` restricted to the admin IP in Caddy; the widget/API endpoints stay public (required for website chat).
WAHA: API key stored as `sha512:` hash, dashboard + Swagger passwords, no public route at all, webhooks HMAC-SHA512.
Postgres/Redis: no published ports, passwords, Redis `maxmemory-policy noeviction` for Sidekiq.

**Backups/monitoring additions.** `backup.sh` gains `pg_dumpall` (done in Phase 1), the WAHA session volume (Phase 2) and the Chatwoot
`/storage` volume; restore test repeated. `health.sh` gains postgres, redis, chatwoot-web/sidekiq and waha
(container health + WAHA session status `WORKING`/`FAILED`, once a number is linked).

## 5. WhatsApp without a number (Phase 2 scope)

- WAHA running (GOWS engine, `WHATSAPP_DEFAULT_ENGINE=GOWS`), sessions in WAHA's default local file storage on a
  backed-up Docker volume (verified: PostgreSQL is optional for WAHA, so it is not used), media lifetime limited.
- API key auth (`WAHA_API_KEY=sha512:…`, plain copy only where the Chatwoot app requires it), scoped keys for n8n.
- Webhooks: `session.status`, `message`, `message.ack` → n8n internal webhook, HMAC verified in n8n,
  retries `exponential`, dedup by WhatsApp message id in a new n8n data table (`stitchly_whatsapp_log`).
- Test workflows with **mock** WAHA events (signed fixtures): inbound message, duplicate delivery, out-of-order ack,
  bad signature, WAHA down (retry + admin alert). Outbound sends go to a mock endpoint — no WhatsApp traffic.
- Outbound WhatsApp for order events reuses the existing event system: `deliveries.whatsapp` already exists in
  `AutomationEvent`, and customers' WhatsApp **opt-in** (`communication.whatsapp`) already exists — only opted-in
  customers would ever be messaged. A per-channel switch `WHATSAPP_MODE=off|test|live` in `stitchly_settings`
  keeps WhatsApp fully off until approved, independent of the live email `MODE`.
- QR linking procedure documented (dedicated business phone, WhatsApp app → Linked devices → scan in WAHA dashboard
  over the SSH tunnel). **Not performed.**
- Limitation: WAHA is an unofficial WhatsApp Web client. WhatsApp can ban numbers that use unofficial clients or
  message people who did not opt in. Use a dedicated number, low volume, opt-in customers only. The official
  WhatsApp Business Platform (Cloud API) is the compliant alternative (per-conversation fees, needs Meta business
  verification).

## 6. Chatwoot (Phase 3 scope)

- `chatwoot/chatwoot` CE image pinned to a version tag, `RAILS_ENV=production`, `SECRET_KEY_BASE` generated,
  `FRONTEND_URL=https://…:8443`, `ENABLE_ACCOUNT_SIGNUP=false`, `ACTIVE_STORAGE_SERVICE=local` (volume, backed up),
  `RACK_TIMEOUT_SERVICE_TIMEOUT=60`, tuned `WEB_CONCURRENCY=1`, `RAILS_MAX_THREADS=5`, `SIDEKIQ_CONCURRENCY=5`.
- First start: `db:chatwoot_prepare`, then the owner creates the admin account in the browser (password typed by you).
- Email notifications from Chatwoot need SMTP: Brevo SMTP relay (free plan) — **you create an SMTP key in Brevo**
  and paste it into the server `.env` yourself.
- Inboxes: Website (live-chat widget added to the storefront for all pages, identity verification with an HMAC
  of the logged-in customer id so customers see their own history) and later an API inbox for WhatsApp via WAHA.
- Agent setup: one team "Stitchly Support", canned responses (delivery times, COD, returns), business hours (PKT),
  conversation auto-resolve after 7 days, labels (order, return, exchange, sizing).

## 7. Website automation (reusing the existing event system and n8n)

Existing today: 7 event types (customer.registered, order.created, order.status_changed, order.cancelled,
order.shipping_updated, inventory.low_stock, inventory.out_of_stock), the signed poll/ack API, catch-up runner, router
with live-event age guard, 8 email workflows, courier/tracking fields, status history, stock restock-on-cancel logic,
Gemini assistant + stylist.

| Feature | Status | Implementation (no new scheduler/queue) |
|---|---|---|
| Guided checkout | single-page form | Frontend steps (bag → address → delivery/COD → review) on `Checkout.jsx`, inline validation, assistant help |
| Order confirmation | **live (email)** | Add WhatsApp channel later behind `WHATSAPP_MODE` |
| Order tracking | fields + shipping email exist | Order timeline from `statusHistory` on My Orders; optional guest lookup (order number + phone, rate-limited) |
| Cancellation requests | admin-only today | `POST /api/orders/:id/cancel` for the customer while `Pending`/`Confirmed` (eligible) → reuses existing cancel + restock; later statuses → `order.cancellation_requested` for admin review |
| Returns/exchanges | none | New `ReturnRequest` model (within N days of `Delivered`), admin review page, events `return.requested/approved/rejected` |
| Abandoned-cart reminders | none | Detected by the **existing catch-up runner** (cart idle 2–48 h, not ordered, customer opted in to marketing email) → `cart.abandoned` (one per cart version, dedup by event id) |
| Back-in-stock | none | New `StockSubscription` (customer, product, size); `stockAlertEvents` emits `inventory.back_in_stock` on 0 → > 0; one event per subscriber |
| Low-stock alerts | **live (admin email)** | unchanged |
| Admin new-order notification | not built | New sub-workflow for `order.created` (admin copy) added to the router |
| AI-assisted support | assistant + stylist live | Logged-in order-status answers in the assistant; "Talk to a person" opens the Chatwoot widget; later an n8n agent bot in Chatwoot with human hand-off |

**Live-email safety for new work.** Email `MODE` is live, so new event types must not reach customers untested:
add `ENABLED_EVENT_TYPES` to `stitchly_settings` — the router treats any type not listed as `hold` (stored, admin
review, never customer email). Each new type is enabled only after its own test with fixtures, so the existing live
emails are never interrupted. Router changes are published as new versions only after a dry run of all existing
cases.

## 8. Phased plan and approval gates

| Phase | Work | Azure cost change | Risk to live site |
|---|---|---|---|
| 0 | This audit + plan | none | none |
| 1 ✅ | Memory limits (live, no restarts); PostgreSQL 16 + Redis 7.4 (private); backup/health extended; restore test | $0 | none (done 2026-12-13) |
| 2 ✅ | WAHA (no account, no internet), n8n WhatsApp workflows tested with mock events, `WHATSAPP_MODE=off` | $0 | none (done 2026-12-13) |
| 3 ✅ | Chatwoot v4.20.3 on :8443 (Option A), admin account, website inbox + widget, labels/team, backup + restore test | $0 | none (done 2026-12-13; storefront redeployed in place) |
| 4 | Website automations + `ENABLED_EVENT_TYPES` gate, each feature tested then enabled | $0 | router publish (dry-run first) |
| 5 | AI support/Chatwoot bot; WhatsApp linking when a number exists (you scan the QR) | $0 | WhatsApp ban risk (see §5) |

Measure RAM after each phase; if used memory stays above 6.5 GB, stop and propose the 16 GB resize (+$27.74/month).

## AI Shopping Agent roadmap (after Phase 4)
Each milestone builds on the Boutique Assistant + support chat (`/api/support`) and reuses the existing order service.

| Milestone | Work | Status |
|---|---|---|
| 1 | Conversational order placement + saved customer details (see `server/docs/MILESTONE1-CONVERSATIONAL-ORDERING.md`) | ✅ done — deployed and verified in production 2026-12-13 (commit 6393cc2) |
| 2 | AI cart management + Roman Urdu/Urdu/English understanding (see `server/docs/MILESTONE2-CHAT-CART-LANGUAGE.md`) | ✅ done — deployed and verified in production 2026-12-13 (commit 012f839) |
| 3 ✅ | Order tracking + modification from the chat | done 2026-12-14 — commit 5521645, verified in production (25/25 live smoke) |
| 4 ✅ | AI reorder (see `server/docs/MILESTONE4-AI-REORDER-ASSISTANT.md`) | done 2026-12-14 — commit 245b534, verified in production (18/18 live smoke) |
| 5 ✅ | Smart admin automation — order verification + automatic confirmation, Needs-attention alerts, inventory insights (see `server/docs/MILESTONE5-ADMIN-SMART-AUTOMATION.md`) | done 2026-12-14; one combined e-mail for automatically confirmed orders 2026-12-15 (f70cc0e) |
| — | WhatsApp (Phase 5) | not started; `WHATSAPP_MODE=off`; needs separate approval |

## Needs from you
1. Approve Phase 1 (and the Chatwoot hostname option A or B).
2. Decide the post-trial plan (upgrade to pay-as-you-go before 2027-01-11, ≈ $97/month).
3. Later: Brevo SMTP key (for Chatwoot email), a dedicated WhatsApp number, and the Chatwoot admin sign-up.
