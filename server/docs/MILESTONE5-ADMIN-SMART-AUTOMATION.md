# Milestone 5 — Admin smart automation

Three admin-side automations that reduce manual work without taking control away from the admin:

1. **Order verification & automatic confirmation.** Every new order is checked against MongoDB. When automatic
   confirmation is on and every check passes, the order moves from Pending to Confirmed on its own. The customer
   then gets the normal confirmation e-mail through the existing event → n8n → Brevo pipeline.
2. **Order exception & risk detection.** Fixed, deterministic rules raise "Needs attention" alerts with a priority,
   a reason and a recommended action. Alerts never change, cancel or reject an order, and never contact the customer.
3. **Inventory insights & restocking recommendations.** Read-only stock coverage and restock advice from real stock
   and sales history. Stock is never changed and no supplier order is placed.

Admin UI: **Admin → Automation** (Overview · Needs attention · Inventory insights · Activity · Settings). Every
order page also has an **Automatic checks** panel.

## 1. Order verification and automatic confirmation

### When it runs

- Right after an order is created, for both the website checkout (`POST /api/orders`) and the chat checkout
  (Milestone 1). It runs after `order.created` has been stored, in the background: it can never fail or delay
  the checkout.
- When an admin clicks **Check again** on a Pending order (`POST /api/admin/automation/orders/:id/verify`).
- When an admin clicks **Verify pending orders** (`POST /api/admin/automation/verify-pending`). This checks up to
  25 Pending orders that were never checked, for example orders placed before this milestone.

No scheduler or retry queue was added. An interrupted check (process crash) becomes claimable again after
2 minutes, and the admin can re-run it.

### Checks (all must pass)

| Key | Check | Fails when |
|---|---|---|
| `customer` | Customer account exists and is a customer account | account deleted / not a customer |
| `status` | Pending, Cash on Delivery, payment Pending | already handled or paid |
| `products` | Every product exists, is active and in a visible category | deleted, inactive or hidden |
| `variants` | Every size/colour is one the product offers | e.g. size XXL no longer offered |
| `quantities` | Whole numbers 1–10 per line (`MAX_QTY_PER_ITEM`) | 0, negative, fractional, > 10 |
| `stock` | Stock was reserved when the order was created, and product stock is not negative | no reservation recorded / inventory inconsistent |
| `prices` | Each unit price equals the product's current selling price (sale rule included) | price changed / tampered line |
| `totals` | Line totals, subtotal, delivery charge (`config/orders.js`) and total add up | any mismatch |
| `delivery` | Name, valid Pakistani mobile, e-mail, street (≥ 5 chars), city | missing / invalid |
| `duplicate` | No identical earlier order (same products, sizes, colours, quantities) by the same customer within the duplicate window | double submission |

After the checks pass, the risk rules (section 2) also run. A **High** priority finding (for example 6+
cancellations in 30 days) holds the order for the admin: it is verified but not confirmed. Medium and Low
findings never block confirmation.

Nothing is ever changed to make an order pass. Quantities, sizes, colours, prices, delivery details and totals
are left exactly as ordered.

### Stock

Checkout already deducts stock with a conditional atomic update before the order is saved
(`Product.findOneAndUpdate({ stock: { $gte: qty } }, { $inc: { stock: -qty } })`, with compensation on the
standalone MongoDB). Two orders can therefore never take the same last unit. The verification **does not deduct
stock again**. It confirms that the reservation exists:

- New orders carry `stockReserved: true`.
- Orders placed before this milestone count as reserved when their history starts with the customer placing
  them, because every checkout since Phase 7 deducts stock before saving.

An order with no recorded reservation goes to review and is never confirmed. No MongoDB transactions are used.

### Idempotency and concurrency

1. **Claim.** One atomic update moves `verification.status` from (absent | stale running | passed/failed for a
   re-run) to `running`, with a random `runId`. A second trigger (retry, double click, second process) finds
   nothing to claim and is reported as `skipped`.
2. **Confirm.** A compare-and-set on `{ orderStatus: 'Pending', 'verification.runId', 'verification.status':
   'running', updatedAt (from the claim) }`. If the customer or an admin changed the order meanwhile, nothing is
   confirmed and the order goes to review with the reason "The order changed while it was being verified".
3. **One event.** The confirmation pushes one `statusHistory` entry
   `{ from: 'Pending', to: 'Confirmed', changedByRole: 'system', changedByName: 'Stitchly automation' }` and emits
   the existing `order.status_changed` event. Its id is derived from that entry
   (`orderId:Pending->Confirmed:changedAt`), so a retry or the automation catch-up can never create a second event
   or a second e-mail.

### Result stored on the order (admin-only, never sent to customers)

`order.verification = { status: running | passed | failed | confirmed, trigger, checkedAt, attempts,
checks[{ key, label, ok, detail }], failures[{ key, message, action }], autoConfirmed, autoConfirmEnabled,
blockedBy }`. `blockedBy` is `auto_confirm_disabled` or `alert:<rules>` when a passed order was not confirmed.
The `runId` is never returned by the API. The customer API (`toCustomerOrder`) does not include `verification`
or `stockReserved`, and the system note is not shown to the customer.

### Setting and defaults

`autoConfirm.enabled` is stored in MongoDB (`AdminSetting`, key `automation`).

- **Code default: OFF.** Until an admin saves the setting, every order is still checked and the result is shown,
  but confirmation stays manual. This is the existing workflow.
- **Production:** switched ON on 2026-12-14 after the live verification (section 10). Admins can switch it off
  at any time in Admin → Automation → Settings.

When the setting is off, the existing manual "Confirm order" button is unchanged. Manual status changes are now
also written to the audit log.

## 2. Exception and risk detection

Rules live in `services/orderRiskService.js`. Thresholds come from the settings. "Open" means Pending, Confirmed
or Preparing.

| Rule | Priority | Condition |
|---|---|---|
| `duplicate_order` | High | identical lines, same customer, an earlier non-cancelled order within `risk.duplicateWindowMinutes` (30) — the later order is flagged |
| `similar_orders` | Medium | overlapping products within the same window (not identical) |
| `verification_failed` | High / Medium | Pending order failed verification. High for product, variant, stock, price, total, quantity or customer problems; Medium for delivery-detail problems only |
| `repeated_verification_failures` | Medium | 3+ of the customer's orders failed verification in 7 days |
| `repeated_cancellations` | Medium (High at 2× threshold) | ≥ `risk.cancellationThreshold` (3) cancelled orders in the last 30 days |
| `unusual_amount` | Medium | ≥ 3 earlier non-cancelled orders, this total > 3× their average and ≥ Rs 15,000 |
| `large_first_order` | Low | first order with total ≥ `risk.largeOrderAmount` (Rs 50,000) |
| `unusual_quantity` | Low | 20+ pieces in one order |
| `pending_too_long` | Low (Medium at 3×) | Pending longer than `risk.pendingAlertHours` (24 h) |
| `confirmed_not_progressed` | Low | Confirmed for more than 5 days |
| `restock_incomplete` | Medium | cancelled order whose stock was not fully returned after 10 minutes |

- **One alert per (order, rule).** A unique index keeps repeated scans from duplicating alerts. A dismissed or
  resolved alert is never reopened. When a condition no longer holds (order confirmed, cancelled, delivered,
  deleted), the open alert closes automatically (`auto_resolved`, audited).
- **When scans run.** For the order itself, right after its verification. For the whole store, when an admin
  opens the automation pages: at most once a minute, or on **Refresh**. A scan covers open orders from the last
  90 days, cancelled orders with stock still to return, and orders with open alerts. No scheduler is used.
- **Wording.** Titles describe the pattern ("Several recent cancellations on this account"), never the person.
  Nothing says fraud or suspicious.
- **Admin actions.** Mark resolved (optional note) or Dismiss. Both are compare-and-set on `status: open`, so a
  second click returns 409. Both are audited with the admin's name.
- **Gemini (optional).** The **Explain** button sends only the alert's own facts to Gemini: rule, priority,
  reason, numbers, and the order's status, total and piece count. No names, addresses or contacts are sent.
  Gemini only rewords them. The server falls back to the standard text when any of these happen:
  - no API key is set
  - there is an error or timeout
  - the reply contains a number that is not in the facts
  - the reply uses accusing words

  Gemini never decides anything.

## 3. Inventory insights and restocking recommendations

Logic in `services/inventoryInsightsService.js`. It is read-only.

| Item | Definition |
|---|---|
| Period | `inventory.periodDays` (30). The admin can choose 7–180 per view |
| Units sold | Order lines created in the period. **Cancelled orders excluded.** Pending orders **included and shown separately as "reserved"**, because checkout already took their stock. Modified orders count as they are now, so nothing is counted twice |
| Days observed | min(period, days since the product was added), at least 7, so one busy day cannot drive a huge recommendation |
| Daily velocity | units ÷ days observed |
| Stock lasts | stock ÷ velocity (none when there were no sales) |
| Recommended restock | ceil(velocity × `targetCoverageDays` (30) − stock), at least 0 |
| Out of stock, no sales | LOW_STOCK_THRESHOLD + 1 (6), labelled "minimum level — not a sales forecast" |
| Fast-selling | ≥ 5 units and velocity ≥ `fastSellingPerDay` (0.5) |
| Slow-moving | only with enough history (product older than the period and ≥ 20 store orders in the period), no sales, stock > 5 |
| Priority | **High**: out of stock with sales, or lasts ≤ `lowCoverageDays` (7). **Medium**: out of stock without sales, low stock with sales, or lasts ≤ 14 days. **Low**: low stock without sales, slow-moving |
| Confidence | "Limited data" when fewer than 14 days were observed or fewer than 3 units were sold |

**Example (from the tests).** Stock 6 and 60 units sold in 30 days give 2 per day. The stock lasts 3 days, which
makes it High priority. The restock recommendation is ceil(2 × 30 − 6) = 54.

- **Variants.** Stitchly stores **one stock number per product**, shared by its sizes and colours. Coverage is
  therefore per product, and units sold per size/colour are shown for context.
- **No invented data.** Supplier lead times, costs and suppliers are not used because they are not in the
  database. Inactive products are listed for information only. Every response carries the period and a
  last-updated timestamp. Each row links to the product and to the Inventory page to update stock manually.

## 4. Admin dashboard

The **Admin → Automation** sidebar item opens the following tabs:

- **Overview:**
  - status of the three automations
  - cards: confirmed automatically (date range), needing review, verified but waiting for an admin, awaiting
    verification, open alerts by priority, low stock, out of stock, restock recommendations
  - a "Verify pending orders" call-out
  - recent activity, the period and a last-updated time
- **Needs attention:**
  - alert cards with order number, customer, order date, amount, order status, issue, reason, priority label,
    recommended action
  - Mark resolved / Dismiss / Explain
  - open, closed and all views, plus a priority filter
- **Inventory insights:** views (needs attention, restock, low, out, fast, slow, all), the period, a calculation
  note, reasons and per-variant sales.
- **Activity:** the audit log, filterable by automatic or manual.
- **Settings:** the automatic confirmation switch and the thresholds. Saves are compare-and-set, so two admins
  saving at the same time get a 409 instead of a silent overwrite.
- **Order page:** an **Automatic checks** panel shows every check, the failures with recommended actions, the
  order's alerts and **Check again** (Pending only).

The pages use the existing brown/cream tokens and components and are responsive (tabs scroll on phones). They
have loading, empty and error states, and buttons are disabled while busy.

## 5. API (all `/api/admin/automation/*`; JWT + admin role via `adminRoutes.js`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/overview?from=&to=` | overview numbers, automation states, recent activity |
| GET | `/settings` | settings with defaults and metadata |
| PATCH | `/settings` | `{ autoConfirm?: { enabled }, risk?: {...}, inventory?: {...}, expectedVersion? }`. Validated: unknown keys or out-of-range values → 400; stale version → 409 |
| GET | `/exceptions?status=&priority=&rule=&from=&to=&page=&limit=&refresh=1` | alerts, highest priority first |
| PATCH | `/exceptions/:id` | `{ action: resolve \| dismiss, note? }` |
| POST | `/exceptions/:id/explain` | optional AI wording, with fallback |
| GET | `/orders/:id/verification` | checks and alerts of one order |
| POST | `/orders/:id/verify` | re-run the checks (Pending only; confirms only if the setting is on) |
| POST | `/verify-pending` | check up to 25 never-verified Pending orders |
| GET | `/inventory?view=&periodDays=&search=` | inventory insights |
| GET | `/audit?action=&actorType=&order=&page=&limit=` | audit log |

`GET /api/admin/orders/:id` now also returns `verification` (without the run id).

## 6. Database changes (additive, no migration)

- **Order:** new optional fields `stockReserved` (Boolean) and `verification` (subdocument), plus an index on
  `{ 'verification.status', orderStatus }`. Existing orders stay valid, and earlier code ignores the fields.
- **New collections:**
  - `adminsettings`: the automation settings
  - `orderalerts`: alerts, unique on `{ order, rule }`
  - `auditlogs`: the audit trail

Historical orders are never rewritten.

## 7. Security and audit

- **Access.** All endpoints require admin JWT and role through the existing `protect, adminOnly` middleware.
  Customers get 403 and guests get 401. All query, body and ObjectId inputs are validated.
- **Audit actions:**
  - `order.auto_confirmed` (system)
  - `order.verification_failed`
  - `order.verification_passed`
  - `order.status_changed` (manual, admin)
  - `alert.created`
  - `alert.auto_resolved` (system)
  - `alert.resolved`, `alert.dismissed` (admin)
  - `settings.updated` (admin, with before → after)

  Each record has `actorType` (system or admin) and the actor's name, target and order number. It also has the
  customer **id** for per-customer history. Passwords, tokens, addresses, phone numbers and e-mail addresses are
  never written to the audit log. Event payloads are unchanged: no street address and no admin identity.
- **Business rules.** Alerts never cancel, reject or modify an order, and nothing is sent to customers about
  alerts.

## 8. Automation pipeline

No new event types, n8n workflows, e-mail senders, schedulers or Brevo calls were added. An automatic
confirmation emits the existing `order.status_changed` (Pending → Confirmed) exactly once. The existing n8n
workflow sends the "order confirmed" e-mail. Since the follow-up in section 12, an order confirmed automatically
right after checkout gets **one** combined e-mail instead of "order received" + "order confirmed".

## 9. Tests

`tests/api/phaseJ-admin-automation.test.mjs`: **128 checks**.

- **Formulas:** velocity, coverage, restock, minimum level, limited data, slow-moving rule, missing data.
- **Settings validation.**
- **Admin-only access** on every endpoint.
- **Automatic confirmation off:** checked, stays Pending, existing manual confirm works and is audited.
- **Automatic confirmation on:**
  - confirmed by the system
  - exactly one live `order.status_changed` with the deterministic id
  - stock deducted once
  - re-run refused
  - customer view hides internals
- **Duplicate submission:** not confirmed, one High alert.
- **Checkout with insufficient stock:** refused.
- **Two customers, one last unit:** one order, confirmed, stock 0.
- **14 defective orders:** inactive, hidden or deleted product; size; colour; quantity; price; total; delivery
  charge; phone; street; no reservation; negative stock; deleted customer. Each one fails with the right key and
  recommended action, and nothing is modified.
- **Verification concurrency and changes:**
  - four simultaneous verifications → one confirmation, one event, one audit
  - an order changed during verification goes to review
  - an admin re-run after a fix confirms the order and auto-closes the alert
- **Gemini:** without a key, with an error, inventing numbers or accusing → standard text; faithful wording
  accepted.
- **Risk rules:**
  - cancellations (Medium, and High that blocks without cancelling)
  - old cancellations ignored
  - unusual amount
  - normal customer gets no alert
  - large first order and quantity (Low)
  - pending 30 h / 4 days (Low / Medium)
- **Alert list and actions:**
  - list fields and ordering
  - no personal data in the list
  - no duplicate alerts
  - invalid filters rejected
  - resolve, dismiss and double click
  - dismissed stays dismissed
  - no order cancelled
  - alert auto-closed after manual confirmation
- **Inventory over HTTP:** cancelled and old orders excluded, pending counted as reserved, per-variant sales,
  views, custom period, invalid input, stock unchanged.
- **Overview and audit content:** no personal data.
- **Backlog verification** of the test's own order only.
- **Real data protection:** fingerprint and "no verification ever written to a real order".

**Full regression:** 16 files and **1,603 checks, 0 failures**. The client production build passes.

During development, an early version of the test called the real "verify pending orders" endpoint. In the local
development database this wrote a verification result onto two real **local** Pending orders. Their status was
not changed, because automatic confirmation was off. The fields were removed again, and the endpoint is now
tested only on the test's own order (`only` option). The suite now also asserts that no real order ever gets a
verification. Production was not involved.

## 10. Deployment and production verification (2026-12-14)

- **Backup before deployment:**
  - `/var/backups/stitchly/20261214T183701Z`: 9/9 SHA-256 checksums OK; the MongoDB archive (GridFS catalogue
    images included) passes the gzip test
  - `/var/backups/stitchly-manual/pre-milestone5`: `.env`, compose and Caddy config, previous `server/` and
    `web/`
- **Deployed commit:** `d184123`, the API image rebuilt (healthy) and the web client rebuilt. Only the `api`
  container was restarted.
- **Live smoke test: 30/30.** It used an isolated temporary admin, customer, category and product, backdated at
  once, with e-mail only to the owner's test alias.
  - Access: customer 403, guest 401.
  - Settings: stored and audited; invalid input rejected.
  - Real website checkout, then:
    - verified (10/10 checks) and **confirmed automatically by the system**
    - exactly one `order.created` and one `order.status_changed`
    - stock deducted once
    - customer view has no internals
    - re-run refused
  - Duplicate submission and an invalid size were held with High alerts, resolved by the admin (audited), and the
    orders were left unchanged.
  - Inventory insights read-only (stock unchanged); overview and audit with no personal data.
  - Milestone 2/3/4 chat (cart, tracking, purchase history) still work.
  - Real orders fingerprint unchanged; no real order received a verification.
- **E-mail:**
  - n8n sent both events (1 attempt each)
  - Brevo delivered exactly one "received" and one "confirmed" e-mail to the test alias
  - nothing to the admin alias, nothing to real customers
- **Cleanup by exact ids:** 2 events, 1 order, 2 users, 1 product, 1 category, 1 cart, 1 chat session, 7 audit
  entries. Duplicate and defect orders were deleted 1 s after creation, so there was no catch-up. Nothing was
  left, and catch-up rebuilt nothing.
- **Integrations afterwards:** n8n 16 active workflows, poller executions successful, MODE live, WhatsApp off.
- **Production state:**
  - Automatic confirmation is **ON**. Audit: "autoConfirm.enabled: false → true" by "Stitchly deployment (M5)".
    Admins can switch it off in Admin → Automation → Settings.
  - Existing orders were not verified. Only new orders are checked automatically; older Pending orders are
    checked only if an admin clicks "Verify pending orders".
  - The first scan raised 3 Low/Medium "Waiting for confirmation" alerts for real Pending orders. These are
    alerts only; the orders are unchanged.

## 11. Limitations

- Stock is per product, not per variant (schema). Coverage is per product.
- The whole-store alert scan runs when admins open the automation pages, not on a schedule. Alerts for "pending
  too long" appear at the next visit.
- "Verify pending orders" handles 25 orders per click.
- If the verification has not decided within 2 minutes (crash, overload), the order falls back to the two
  separate e-mails — never to none.

## 12. Follow-up (2026-12-15): one e-mail for an automatically confirmed order

### Behaviour

| Situation | Customer e-mails |
|---|---|
| **A. Confirmed automatically** at checkout | **one**: "Your Stitchly Order is Confirmed - STL-…" (order received + confirmed, items with size/colour/quantity, totals, Cash on Delivery, delivery city, next steps, link to the order) |
| **B. Verification fails / held for review** | "Order STL-… received - thank you!" now; the normal "Order STL-…: Confirmed" when an admin confirms later |
| **C. Automatic confirmation off** | exactly as before: "received" at checkout, "confirmed" after manual confirmation |
| Later changes (Shipped, Delivered, shipping details, cancellation) | unchanged, for every order |

### How it works (event sequence)

1. **Checkout.** When automatic confirmation is on, the order is saved with `notificationPlan: 'pending'`. Its
   `order.created` event is stored as usual (same deterministic id), with a **gate**:
   `gate: { order, until: createdAt + 120 s, resolution: null }`.
   - The pending endpoint never offers an event whose gate is unresolved.
   - A gated event is never pushed.
2. **Verification.** The background verification decides the plan exactly once, by atomic compare-and-set on the
   order (only from `pending`):
   - **Confirms the order:** the **same** atomic update that moves the order Pending → Confirmed sets
     `notificationPlan: 'combined'`.
     - The `order.status_changed` event for that change carries
       `data.notification = { template: 'order_received_and_confirmed', includesOrderReceived: true }`.
     - The gated `order.created` event becomes **`superseded`**: a final status, never offered, never sent,
       expiring like a sent event.
   - **Does not confirm** (any failed check, high-priority alert, setting switched off, error):
     `notificationPlan: 'separate'`, and the gate is **released**. The normal "order received" e-mail is sent, and
     a later confirmation (admin, or a re-run) sends the normal "order confirmed" e-mail.
   - **An admin changes the order first** (confirm or cancel): the plan becomes `separate` and the gate is released
     *before* the admin's status event is stored.
3. **Every n8n poll** (`GET /api/automation/events/pending`) resolves every gate it can, from the order's plan,
   before claiming:
   - `combined` → superseded
   - `separate`, or no plan → released
   - `pending` past `until` → set to `separate`, then released

   Because the plan is stored on the order and written once, a crash at any point only delays the e-mail. Nothing
   is lost and nothing is doubled.
4. **n8n.** The router is unchanged: "Confirmed" was already a customer-notified status. The "Email: Order status
   update" workflow's *Build email* node (`deploy/azure/n8n/order-status-email.code.js`) renders the combined
   template **only** when `data.notification.template` says so. Every other status e-mail is byte-for-byte the
   previous code. Acknowledgement happens only after the send succeeded, exactly as before.

### Why duplicates cannot happen

- `combined` can only be written while the plan is `pending`.
- The gated "received" event is only released once the plan has left `pending`.
- A customer can therefore never get both the received e-mail and the combined one.
- Every event keeps its deterministic id. The live path, catch-up and retries all hit the unique index, and n8n's
  event log de-duplicates by id, so retries cannot resend.
- Catch-up rebuilds a lost `order.created` **with** its gate, and a lost confirmation event **with** the combined
  flag (both derived from the order).
- An acknowledgement for a superseded event changes nothing.
- HMAC signing, claims, the confirmation timeout, max attempts, retention and the recovered-event policy are
  unchanged. The only schema changes are additive and need no migration:
  - `Order.notificationPlan`
  - `AutomationEvent.gate`
  - the `superseded` status

### Tests

`tests/api/phaseK-order-email-routing.test.mjs` (**41 checks**):
- **Setup.** It runs on an isolated test database with a copy of the API and the offer delay set to 0, the worst
  case for the race.
- **Stand-in n8n.** It polls the signed endpoint, de-duplicates by event id, renders the real n8n template code,
  and acknowledges.
- **Coverage:**
  - Scenarios A, B (including a later manual confirmation) and C, plus the setting switched on after checkout.
  - Polling before verification and after confirmation.
  - A lost acknowledgement followed by a re-offer.
  - Duplicate acknowledgements and re-storing.
  - n8n outage and recovery; a lost confirmation event rebuilt by catch-up.
  - Verification never finishing (gate timeout → received), then a late confirmation.
  - Concurrent verifications, gate resolution and polls.
  - An admin cancelling before the verification decided.
  - Shipped, Delivered, shipping and cancellation e-mails unchanged.
  - The real database fingerprinted.

### Deployment and production verification (2026-12-15)

- **Backup:**
  - `/var/backups/stitchly/20261214T192145Z`: 9/9 checksums OK; the MongoDB and n8n archives pass gzip -t
  - `/var/backups/stitchly-manual/pre-email-routing`: `.env`, compose, the previous `server/`, and the previous
    n8n workflow export
- **n8n first** (backward compatible: only events carrying the new flag render differently). The workflow
  "Email: Order status update" was imported and published with the n8n CLI. It is the old code plus the combined
  branch. 16 workflows stay active.
- **API second:** commit `f70cc0e`, built and started healthy. Only the `api` container was restarted.
- **Live smoke test: 8/8.** It used an isolated, backdated test customer and admin, and a temporary product.
  - **Order A** was confirmed automatically. Its "received" event was superseded, and its confirmation carried the
    combined template.
  - **Order B** was identical, so it failed the duplicate check. It got "received", and the admin's confirmation
    produced the normal e-mail.
  - Customer API: no plan exposed. No real order changed.
- **Brevo (test alias only):**
  - Order A: exactly **one** e-mail, "Your Stitchly Order is Confirmed - STL-261215-0LHNV", delivered.
  - Order B: "Order STL-261215-YDSVG received - thank you!", then "Order STL-261215-YDSVG: Confirmed".
  - Nothing to the admin alias or to any real customer.
- **Cleanup by exact ids:** 4 events, 2 orders, 2 users, 1 product, 1 category, 1 cart, 1 alert, 4 audit
  entries. Catch-up rebuilt nothing afterwards; there are no unresolved events.
- **Afterwards:** poller runs successful, MODE live, WhatsApp off, automatic confirmation ON.

## 13. Follow-up (2026-12-15): e-mail delay with polling-only delivery

**Report:** customers were "not receiving" their confirmation e-mail after an order was confirmed.

**Diagnosis (production, nothing lost):** the two most recent confirmations (one automatic, one by an admin) were both
delivered by Brevo (one was opened); the poller had 720 successful runs in 24 h and Brevo had no bounce or block. The
e-mails were **late**, not missing: 3 min 16 s and 2 min 21 s after the order / confirmation.

**Root cause:** production delivers events by polling only (no n8n push configured), but `storeEvent()` still set
`nextAttemptAt = now + AUTOMATION_PUSH_GRACE_SECONDS` (120 s) — a wait meant only to keep a live push and the poll from
racing. Every event therefore waited 2 minutes for a push that never happens, then up to another 2 minutes for the next
poll (worst case ≈ 4 minutes). Automatic and manual confirmations, "order received", welcome and status e-mails were all
affected in the same way.

**Fix (commit 2dcd988):** `server/services/automationEvents.js` — when the push is not configured, a new event is due at
once; with a push configured the grace period is unchanged. Event ids, idempotency, claims, acknowledgements, retries,
the catch-up and the combined-e-mail gate are untouched. No n8n workflow, setting or Azure resource was changed.

**Tests:** `tests/api/phaseL-event-latency.test.mjs` (11 checks) + the full suite, 18/18 files.

**Production verification (2026-12-15, test alias only, records removed afterwards):**

| Case | Result |
|---|---|
| Automatically confirmed order | exactly one combined "Your Stitchly Order is Confirmed" e-mail, delivered 16 s after the order; "received" superseded |
| Order needing review (duplicate) | "Order … received" delivered |
| Admin confirms that order | normal "Order …: Confirmed" delivered 18 s after the click, after the "received" e-mail |
| Duplicate delivery (re-store events, re-acknowledge, forced catch-up, two further polls) | no new event, no second e-mail (3 e-mails in total) |
| Failed / delayed automation | unchanged retry and recovery paths, covered by phaseD (claim expiry, max attempts) and phaseK §9 (outage → exactly one e-mail after recovery) |

Expected delay now: up to one poll interval (2 minutes, typically about 1 minute). No existing order needs a resend:
every confirmation found in production had been delivered.
