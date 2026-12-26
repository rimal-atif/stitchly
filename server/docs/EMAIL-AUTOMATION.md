# Stitchly — communication automation (events → n8n → Brevo / WAHA)

**Status:** live since 2026-12-12. Stitchly stores every business event in MongoDB; the hosted n8n collects new events every
2 minutes and sends the e-mails through Brevo. The workflows and how to run them yourself: [automation/n8n](../../automation/n8n/README.md).

- The n8n → Stitchly automation API answers `503` until `N8N_INBOUND_SECRET` is set.
- Pushing events to an n8n webhook is optional and not used: it stays off until `N8N_WEBHOOK_BASE_URL` and `N8N_WEBHOOK_SECRET` are set.
- Events are stored either way, so nothing is lost while n8n is missing.
- WhatsApp conversations do not use this path; they run through WAHA and Chatwoot (`deploy/azure/README.md`). The WhatsApp
  sender in n8n is prepared but switched off.

## 1. Who does what

| Part | Responsibility | Does **not** |
|---|---|---|
| **Stitchly** (Express + MongoDB) | Runs the business logic. After a change has been **saved**, it stores one event (`automationevents`) and pushes it once, signed, to n8n. It answers n8n's signed requests for missed events and records delivery results. | Send email or WhatsApp, call Brevo or WAHA, schedule anything, run a queue worker or retry on a timer. |
| **n8n** | Receives events, verifies signatures, drops duplicates by event id, decides channels and content, retries, and collects missed events on its own schedule. It reports results back. | Hold business rules about orders or stock. |
| **Brevo** | Delivers email. Called only by n8n, with the Brevo credential stored in n8n. | Talk to Stitchly or the browser. |
| **WAHA** | Connects WhatsApp. Used by Chatwoot for support conversations; n8n's own WhatsApp sender is switched off. | Talk to Stitchly or the browser. |

```
Customer / admin ─► Stitchly API ─► save business change ─► emitEvent(): INSERT automationevents (status pending)
                                                                 │
                                                                 └─(background, once)─ signed POST ─► n8n webhook
                                                                       2xx  → status accepted (received, not yet confirmed)
                                                                       fail / timeout / not configured → stays pending

n8n (on its own schedule) ── signed GET /api/automation/events/pending ──► 1. catch-up rebuilds lost events
                                                                          2. claims due events (status processing)
n8n ── signed POST /api/automation/events/:id/ack {"status":"completed"} ► status sent (final; retention starts)
n8n ── signed POST /api/automation/events/:id/ack {"status":"received"} ─► status accepted
n8n ── signed POST /api/automation/events/:id/delivery ─────────────────► deliveries.email / deliveries.whatsapp
```

## 2. Code

| File | Purpose |
|---|---|
| `server/models/AutomationEvent.js` | The persistent event record (source of truth), with indexes and a TTL. |
| `server/models/AutomationNonce.js` | Nonces used by signed n8n requests, for replay protection (TTL ~10 minutes). |
| `server/config/automation.js` | Reads the settings: outbound webhook, inbound secret, retention, grace period, claim length, max attempts. |
| `server/services/automationEvents.js` | Event builders, deterministic ids, HMAC signing (both directions), storing, and the single push to n8n. |
| `server/services/automationEventStore.js` | Claim, acknowledge, and per-channel delivery recording, each as atomic conditional writes. |
| `server/middleware/automationAuth.js` | Signature, timestamp and nonce checks for `/api/automation/*`. |
| `server/controllers/automationController.js`, `server/routes/automationRoutes.js` | The automation API. |
| `server/controllers/authController.js` | Emits `customer.registered`. |
| `server/controllers/orderController.js` | Emits `order.created`. |
| `server/services/orderService.js` | Emits stock alerts for checkout deductions, only after the order has been placed. |
| `server/services/orderAdminService.js` | Emits `order.status_changed` / `order.cancelled` and `order.shipping_updated`. |
| `server/services/inventoryService.js` | Emits stock alerts for admin stock changes (inventory screen, stock endpoint, product editor). |
| `server/models/User.js` | `communication` consent block (marketing email and WhatsApp, each with opt-in and opt-out times). |
| `server/tests/api/phaseC-email-events.test.mjs` | Payloads, signatures, push outcomes, and API flows with a stand-in n8n. |
| `server/tests/api/phaseD-automation-reliability.test.mjs` | Persistence, new events, the automation API, claims, delivery reports and authentication. It runs against a separate test database. |
| `server/services/automationCatchUp.js` | Rebuilds events lost between a business write and the event insert (section 3a). |
| `server/services/automationReadiness.js` | Builds and verifies the required indexes at start-up; the automation API answers 503 until that has succeeded (section 3b). |
| `server/tests/api/lib/testEvents.mjs` | Test helper: removes only the events that refer, by exact id, to records a test file created. |

## 3. Persistent event lifecycle

| Status | Meaning | Next |
|---|---|---|
| `pending` | Stored; n8n has not received it. The push failed, timed out, or n8n is not configured. | `accepted` on a 2xx push. Offered on the pending endpoint once `nextAttemptAt` has passed. |
| `accepted` | n8n's webhook answered 2xx (or n8n sent ack `received`): n8n **received** it but has **not confirmed** that its workflow finished. | `sent` on ack `completed`. Without a confirmation within `AUTOMATION_CONFIRM_TIMEOUT_SECONDS` (15 min) it is offered again on the pending endpoint. |
| `processing` | Claimed by n8n through the pending endpoint. | `sent` on ack `completed`, `accepted` on ack `received`. Offered again when `claim.expiresAt` passes. |
| `sent` | n8n **explicitly confirmed completion** (ack `completed`). | Final: nothing moves a `sent` event to another status. Delivery reports still update `deliveries.*`. |
| `failed` | Offered `AUTOMATION_MAX_ATTEMPTS` times (pushes plus claims) without a completion confirmation. | Not offered again. A late ack `completed` still moves it to `sent`; ack `received` does not re-open it. |
| `superseded` | An `order.created` event of an order confirmed automatically at checkout: its customer gets ONE combined e-mail through the confirmation's `order.status_changed` event (`data.notification.template = "order_received_and_confirmed"`). See MILESTONE5-ADMIN-SMART-AUTOMATION.md section 12. | Never offered or sent; final like `sent`; expires like `sent`. Such events are stored with a `gate` and are not offered until the gate is resolved. |

Rules:

- **Acceptance is not completion.** A webhook 2xx only proves n8n received the event. Only `POST /ack` with `{"status":"completed"}` makes it `sent`. An ack without a status is rejected (`400`).
- **Delivery reports are separate.** `POST /delivery` records a per-channel result and never changes the event status. A failed channel report is never recorded as delivered, and channels are independent.
- **No downgrade.** Every status change is one conditional atomic update whose filter excludes `sent`, so concurrent pushes, claims and acks can never move a completed event back.
- **Attempts.** Each push and each claim counts once (`$inc` inside the same atomic update).
- **Backward compatible.** Records written before `accepted` existed keep their status; the pending endpoint and acks handle them unchanged.

How each step works:

- **Store first, then push.** `emitEvent()` builds the event and inserts it (awaited, a single small insert). Only then is the push started in the background.
  - The request never waits for n8n and never fails because of n8n.
  - If the insert itself fails (MongoDB error), the push is still attempted and the failure is logged; catch-up (3a) rebuilds the record later.
- **Push once.** One HTTP POST with a 5 s timeout by default. 2xx → `accepted`, with `nextAttemptAt = now + AUTOMATION_CONFIRM_TIMEOUT_SECONDS`. A non-2xx answer or a network error leaves the event `pending`, with `attempts` increased and `lastError` set.
  - `lastError` holds a short reason with no URL or secret, for example `push failed (ECONNREFUSED)`.
  - `nextAttemptAt` is set to now + `AUTOMATION_PUSH_GRACE_SECONDS`.
- **Timeouts are ambiguous.** n8n may have received the event even though Stitchly gave up waiting. The event stays `pending` with `lastError = "push timed out (n8n may still have received it)"`.
  - n8n will see the same event id again, through the pending endpoint, and must drop it as a duplicate.
- **Grace period.** When the push is configured, a new event is offered on the pending endpoint only after `AUTOMATION_PUSH_GRACE_SECONDS` (default 120 s). This stops the live push and n8n's catch-up run from processing the same event at the same time.
  - **Polling only (production): no grace.** Without `N8N_WEBHOOK_BASE_URL`/`N8N_WEBHOOK_SECRET` nothing is pushed, so nothing can race: a new event is due at once and the next poll (every 2 minutes) sends it. Until 2026-12-15 the grace was applied here too, and every customer e-mail arrived 2–4 minutes late (see MILESTONE5 §13).

### Retention (TTL)

- **Only `sent` events expire.** `expiresAt` is set in the same atomic update that makes an event `sent`: `acknowledgedAt + AUTOMATION_EVENT_RETENTION_DAYS` (default 90). MongoDB's TTL index then removes the record (its monitor runs about once a minute).
- **Unresolved events never expire.** `pending`, `accepted`, `processing` and `failed` events carry no `expiresAt`, and every transition into one of these statuses removes it (`$unset`). They stay until n8n confirms them or someone resolves them deliberately.
- **Legacy records.** At start-up, `automationReadiness.js` removes `expiresAt` from any unresolved record and gives any `sent` record without one `acknowledgedAt` (or `updatedAt`) + retention. On correct data this changes nothing. The existing TTL index is kept as it is.

### 3a. Catch-up of lost events (`automationCatchUp.js`)

MongoDB runs standalone here, so the business write and the event insert cannot share a transaction. A crash or a failed insert in between would lose the event. Catch-up rebuilds it from the business records:

- **When.** Only inside `GET /api/automation/events/pending`, before claiming. No timer or scheduler. At most once per `AUTOMATION_CATCHUP_INTERVAL_SECONDS` (60) per process; simultaneous polls in one process share one run.
- **Window.** Records from the last `AUTOMATION_CATCHUP_WINDOW_HOURS` (48) that are older than `AUTOMATION_CATCHUP_MIN_AGE_SECONDS` (60), so the live path is never raced.
- **Bounded.** Read-only queries in pages of 100, sorted by date and `_id`, at most `AUTOMATION_CATCHUP_MAX_RECORDS` (500) per run. A run that hits the limit continues from that position on the next poll.
- **Same ids.** It uses the same builders as the live path, so a rebuilt event has exactly the id the live event would have had. It inserts only ids that do not exist yet (unordered `insertMany`). The unique `eventId` index makes concurrent catch-up in several processes safe. **An existing event is never overwritten, re-opened or duplicated**, whatever its status.
- **Lifecycle.** Rebuilt events are stored as `pending` with `origin: "catch-up"` and are offered to n8n like any other event. Their envelope carries `origin: "catch-up"` and `recoveredAt`. What n8n may send for them is governed by section 3c.

| Event | Rebuilt? | From |
|---|---|---|
| `customer.registered` | yes | users with role `customer` created in the window (registration is the only path that creates customers) |
| `order.created` | yes | orders created in the window |
| `order.status_changed`, `order.cancelled` | yes | `statusHistory` entries with a non-empty `from` and `changedAt` in the window (written only by an admin status change, which always emits) |
| `order.shipping_updated` | **no** | `shipping.updatedAt` is also written by a status change to Shipped, and earlier courier/tracking values are not kept, so a missing event cannot be told apart from "nothing to send" |
| `inventory.low_stock`, `inventory.out_of_stock` | **no** | a crossing depends on the stock level before the change, which is not recorded |

Payloads are built from the records as they are **now** (for example a later order total). Events for a deleted customer, or older than the window, are not rebuilt. Business records are never modified.

### 3c. Policy for rebuilt (catch-up) events: what n8n may send

Catch-up exists to close a rare crash gap, not to replay history. A rebuilt event can describe something that happened hours ago, or before automation was switched on. **n8n must not send a customer message for a rebuilt event unless the rule below allows it.** Admin alerts are always allowed.

**How to tell them apart.** Every envelope carries `origin`. The field is set by Stitchly, is part of the signed body, and n8n must route on it.

| | Live event | Rebuilt event |
|---|---|---|
| `origin` | `"live"` | `"catch-up"` |
| `recoveredAt` | absent | when Stitchly rebuilt it (ISO time) |
| `occurredAt` | when it happened | when it happened (unchanged; compare with `recoveredAt` to see the delay) |
| Arrives via | webhook push, or the pending endpoint | the pending endpoint only (never pushed) |
| Stored record | `origin: "live"` | `origin: "catch-up"` |

**Live events are never affected by this policy.** n8n processes every `origin: "live"` event normally, whatever its age, including live events that arrive late through the pending endpoint after a failed push. Catch-up never relabels a live event: it only inserts ids that do not exist, so an event already stored live stays live. If a live push reached n8n but its insert failed, catch-up later rebuilds the same id. n8n already has that id and drops it as a duplicate, so the customer gets exactly one message.

**First production poll.** Catch-up cannot tell a lost event from one that was never emitted. When the automation API is first enabled, or after it has been off for a while, the first polls can return rebuilt events for registrations, orders and status changes from the previous 48 hours, including some made **before automation existed**. Those customers must not suddenly receive welcome or order emails. The rules below ensure that. Before going live, set `AUTOMATION_START` in n8n to the moment automation is switched on.

**Rules (n8n settings: `AUTOMATION_START`, `RECOVERY_MAX_AGE` = 2 hours):**

1. **Before automation started.** `origin` is `catch-up` and `occurredAt` < `AUTOMATION_START` → **excluded**. Send no customer message. Ack `completed` so the event is resolved, and log it as `excluded: before automation start`.
2. **Too old to be useful.** `origin` is `catch-up` and `recoveredAt − occurredAt` > `RECOVERY_MAX_AGE` → **review**. Send no customer message. Post one summary to the shop owner listing the events, then ack `completed`. The owner contacts the customer personally if needed.
3. **Recent recovery of a real gap.** `origin` is `catch-up`, the event is within `RECOVERY_MAX_AGE`, and the per-type condition below holds → **process automatically**, exactly like a live event.
4. Anything else → **review** (rule 2).

| Event type | Admin alert | Customer message for a rebuilt event |
|---|---|---|
| `customer.registered` | yes | Welcome email only under rule 3. Never for a registration from before `AUTOMATION_START`. |
| `order.created` | yes (marked "recovered") | Confirmation only under rule 3, and only if `data.order.status` is still `Pending`. Once the order has moved on, a later status message is the right one. |
| `order.status_changed` | yes | Only under rule 3, and only if `data.order.status` equals `data.change.to` (the change is still current). A superseded change is excluded, so no "Confirmed" email after the order was already shipped. |
| `order.cancelled` | yes | Only under rule 3. Otherwise review: a cancellation should reach the customer, but late, and ideally personally. |
| `order.shipping_updated` | — | Never rebuilt. |
| `inventory.*` | — | Never rebuilt. Admin-only anyway. |

Notes:

- Rebuilt payloads describe the record as it is **now** (see 3a), which is what the "still current" checks rely on.
- Exclusion and review happen in n8n. Stitchly never deletes or hides an event: every rebuilt event is stored, visible and auditable. To switch rebuilding off entirely, set `AUTOMATION_CATCHUP_ENABLED=false`. That costs the crash-gap protection.
- Marketing messages are never sent for any event without marketing consent; this policy only narrows transactional messages further.

### 3b. Index readiness (`automationReadiness.js`)

Duplicate prevention (unique `eventId`) and replay protection (unique `nonce`) need their unique indexes. At start-up, after connecting, Stitchly runs `AutomationEvent.createIndexes()` and `AutomationNonce.createIndexes()`, which only add missing indexes (nothing is dropped or rebuilt), and then checks that both unique indexes are present.

- Until that has succeeded, `/api/automation/*` answers `503 The automation API is temporarily unavailable`. The shop starts immediately and keeps working.
- If it fails (for example, existing duplicate event ids make the unique index impossible), the reason is logged and the API stays at 503. A later automation request retries at most every 30 s, so the API recovers on its own once the cause is fixed.
- Event inserts right after start-up wait briefly (up to 3 s) for the index build.

Indexes on `automationevents`:

- `eventId` (unique);
- `{ status, nextAttemptAt }` and `{ status, claim.expiresAt }`, for the pending query;
- `{ type, createdAt }`;
- `expiresAt` (TTL; only `sent` events carry it).

## 4. Idempotency and duplicates

Delivery is **at least once**, never "exactly once". Duplicates are stopped at three points:

1. **Deterministic ids.** The same business fact always produces the same id (SHA-256, UUID-shaped):

   | Event | Id derived from |
   |---|---|
   | `customer.registered` | user id |
   | `order.created` | order id |
   | `order.status_changed` / `order.cancelled` | `orderId:from->to:changedAt` |
   | `order.shipping_updated` | `orderId:shipping:<shipping.updatedAt>` |
   | `inventory.low_stock` / `inventory.out_of_stock` | `productId:<before>-><after>:<time of the stock write>` |

2. **Unique index in MongoDB.** Storing an event whose id already exists is a no-op (`duplicate`), and a duplicate is never pushed again. This survives restarts and works across several API processes. The earlier in-memory "last 2,000 ids" cache has been removed.
3. **n8n de-duplicates by `id`.** It must, because an event can reach n8n twice: after a push timeout, or when a claim expires.
   - Use a data table keyed on `id`, or "Remove Duplicates" across executions with scope "Workflow".
   - Claim the id **before** sending a message, so a retried run does not send twice.

Business guards that stop duplicate facts in the first place:

- Status changes are compare-and-set, so a double click produces one change.
- A cancellation emits only `order.cancelled`, not `order.status_changed` as well.
- Stock alerts fire only when a single atomic write **crosses** a threshold.

## 5. Events

Envelope (identical in the push, in the pending endpoint's `event` field, and in the stored record, where `data` is kept as `payload`):

```json
{ "id": "uuid-shaped deterministic id", "type": "order.created", "version": 1, "source": "stitchly",
  "origin": "live", "occurredAt": "ISO-8601 time of the business change", "data": { ... } }
```

A rebuilt event has `"origin": "catch-up"` and an extra `"recoveredAt"` (section 3c). Records stored before `origin` existed are reported as `"live"`.

| Type | Emitted by | When |
|---|---|---|
| `customer.registered` | `POST /api/auth/register` | after the account is created |
| `order.created` | `POST /api/orders` | after stock, order and cart are saved |
| `order.status_changed` | `PATCH /api/admin/orders/:id/status` | any saved change except to `Cancelled`; includes `shipping` if courier or tracking is set |
| `order.cancelled` | same | a saved change to `Cancelled` (instead of `order.status_changed`) |
| `order.shipping_updated` | `PATCH /api/admin/orders/:id/shipping` | courier or tracking number **changed**; a notes-only edit or an unchanged save emits nothing |
| `inventory.low_stock` | checkout, `PATCH /api/admin/inventory/:id/stock`, `PATCH /api/admin/products/:id/stock`, `PUT /api/admin/products/:id` | stock moves from **above** the threshold to 1…threshold |
| `inventory.out_of_stock` | same | stock moves from above 0 to 0 |

Stock alert rules:

- The threshold is the existing inventory threshold, `LOW_STOCK_THRESHOLD = 5` in `services/catalogService.js`. The inventory screen uses the same value.
- Updates that stay at or below the threshold emit nothing, so there are no repeated alerts.
- A refill above the threshold followed by a new drop emits a new alert.
- A single drop from above the threshold straight to 0 emits only `inventory.out_of_stock`, the more urgent alert.
- Increases never emit anything (refills, cancellation restocks, compensation after a failed checkout).
- Checkout alerts are emitted only after the order has really been placed. A rolled-back attempt emits nothing.
- Creating a product, and the restock after a cancellation, are not crossings and emit nothing.

### Payload examples

`customer.registered`:

```json
"data": {
  "customer": { "id": "6b20aa0000000000000000a1", "name": "Sana Khan", "email": "sana@example.com", "registeredAt": "2026-12-08T10:15:00.000Z" },
  "links": { "shopUrl": "http://localhost:5173/shop", "accountUrl": "http://localhost:5173/account" }
}
```

`order.created`:

```json
"data": {
  "customer": { "id": "6b20aa0000000000000000a1", "name": "Sana Khan", "email": "sana@example.com" },
  "order": {
    "id": "6b20aa0000000000000000b2", "orderNumber": "STL-261208-4K9QZ", "status": "Pending",
    "placedAt": "2026-12-08T10:20:00.000Z", "paymentMethod": "Cash on Delivery", "paymentStatus": "Pending", "currency": "PKR",
    "items": [ { "name": "2 Piece - Embroidered Dobby Set", "size": "M", "color": "Off White", "quantity": 1, "unitPrice": 6993, "lineTotal": 6993 } ],
    "itemCount": 1, "subtotal": 6993, "deliveryCharges": 250, "totalAmount": 7243, "deliveryCity": "Lahore", "deliveryProvince": "Punjab"
  },
  "links": { "customerOrderUrl": "http://localhost:5173/my-orders/6b20aa0000000000000000b2", "adminOrderUrl": "http://localhost:5173/admin/orders/6b20aa0000000000000000b2" }
}
```

`order.status_changed` / `order.cancelled`: the same `customer`, `order` and `links`, plus:

```json
"change":       { "from": "Preparing", "to": "Shipped", "changedAt": "2026-12-09T09:00:00.000Z" },
"shipping":     { "courier": "TCS", "trackingNumber": "TCS123456789" },
"cancellation": { "reason": "Customer asked to cancel", "cancelledAt": "2026-12-08T12:00:00.000Z" }
```

`shipping` appears only on non-cancellation changes when a courier or tracking number is set. `cancellation` appears only on `order.cancelled`.

`order.shipping_updated`:

```json
"data": {
  "customer": { "id": "6b20aa0000000000000000a1", "name": "Sana Khan", "email": "sana@example.com" },
  "order": { "id": "6b20aa0000000000000000b2", "orderNumber": "STL-261208-4K9QZ", "status": "Shipped" },
  "shipping": { "courier": "TCS", "trackingNumber": "TCS-2002", "trackingUrl": null, "updatedAt": "2026-12-09T09:30:00.000Z", "changedFields": ["trackingNumber"] },
  "links": { "customerOrderUrl": "…/my-orders/6b20…b2", "adminOrderUrl": "…/admin/orders/6b20…b2" }
}
```

`trackingUrl` is always `null`, because Stitchly stores no tracking URL. n8n can build one from the courier. Internal shipping notes are never included.

`inventory.low_stock` / `inventory.out_of_stock` (admin alerts, no customer data):

```json
"data": {
  "product": { "id": "6b20aa0000000000000000c3", "name": "Silver Clutch", "sku": null, "stock": 4, "previousStock": 8, "threshold": 5 },
  "links": { "adminProductUrl": "http://localhost:5173/admin/products/6b20aa0000000000000000c3", "adminInventoryUrl": "http://localhost:5173/admin/inventory" }
}
```

`sku` is always `null`, because products have no SKU field.

### Privacy rules (enforced by tests)

- **Never in an event:**
  - passwords or hashes, JWTs, API keys, payment details;
  - street addresses, postal codes;
  - customer notes, admin notes, admin names or ids, shipping notes.
- **Phone numbers** appear **only** as `data.customer.whatsapp = { phone: "923XXXXXXXXX", optedInAt }`, and only for a customer whose `communication.whatsapp` block records an explicit opt-in (`optedIn: true` with `optedInAt`) that was not followed by an opt-out. A phone number on the account or on an order is **not** consent.

## 6. Communication preferences (`User.communication`)

```js
communication: {
  marketingEmail: { optedIn: false, optedInAt, optedOutAt, source },
  whatsapp:       { optedIn: false, optedInAt, optedOutAt, source, phone },
}
```

- **Transactional email** (confirmations, status updates) is part of the service and is not a preference.
- **Marketing email** and **WhatsApp** are separate, explicit opt-ins. They default to "not opted in".
- Existing customers were **not** changed. A missing block reads as "not opted in".
- No screen or endpoint can change these yet. Opt-in flows belong to the later WhatsApp phase.
- The block is never part of the admin order view.

## 7. Automation API (n8n → Stitchly)

Every route requires a signed request (section 8). A customer or admin JWT gives **no** access.

The API is off (`503 The automation API is not configured`) until `N8N_INBOUND_SECRET` is set, and answers `503 The automation API is temporarily unavailable` until the required indexes are confirmed (section 3b). Responses use the usual `{ success, ... }` / `{ success: false, message }` shape.

### `GET /api/automation/events/pending?limit=25`

Claims and returns the events that are due:

- `pending` events whose `nextAttemptAt` has passed;
- `accepted` events whose confirmation timeout (`nextAttemptAt`) has passed;
- `processing` events whose claim expired.

Before claiming, the catch-up (section 3a) rebuilds missing events. `sent` events are never returned. The response also carries `rebuilt` (events rebuilt by this poll) and each event's `origin` (`live` or `catch-up`).

How claiming works:

- Each event is claimed by its own atomic update, so two simultaneous calls never receive the same event.
- Claimed events are not returned again until `claimExpiresAt`, which is now + `AUTOMATION_CLAIM_SECONDS`, default 300 s.
- `limit` must be 1–100 (default 25). Anything else gets `400`.
- Due events that were already offered `AUTOMATION_MAX_ATTEMPTS` times are marked `failed` instead. Their number is returned as `markedFailed`.

```json
{ "success": true, "count": 1, "claimToken": "c0a8…", "claimExpiresAt": "2026-12-09T10:05:00.000Z", "markedFailed": 0, "rebuilt": 1,
  "events": [ { "eventId": "91ce…", "type": "order.created", "origin": "catch-up", "occurredAt": "…", "createdAt": "…", "attempts": 1,
                "event": { "id": "91ce…", "type": "order.created", "version": 1, "source": "stitchly", "origin": "catch-up",
                           "recoveredAt": "…", "occurredAt": "…", "data": { … } } } ] }
```

### `POST /api/automation/events/:eventId/ack`

Body (required): `{ "status": "completed" }` or `{ "status": "received" }`.

- `completed`: n8n's workflow for this event **finished**. Status becomes `sent` from `pending`, `accepted`, `processing` or `failed`, and the retention expiry is set.
- `received`: n8n has the event but has not finished (for example it collected it from the pending endpoint and will process it asynchronously). Status becomes `accepted` from `pending` or `processing`, the claim is released, and the confirmation timeout starts.
- A missing or other status gets `400`, so a bare ack can never be mistaken for completion.
- Repeating an ack is harmless: the answer includes `changed: false` (and `alreadyAcknowledged: true` once `sent`). A `sent` event is never changed.
- A malformed id gets `400`; an unknown event gets `404`.

### `POST /api/automation/events/:eventId/delivery`

Body:

```json
{ "channel": "email", "status": "delivered", "providerMessageId": "<2026…@smtp-relay.mailin.fr>", "error": "" }
```

| Field | Rules |
|---|---|
| `channel` | `email` or `whatsapp` |
| `status` | `sent`, `delivered`, `read`, `failed` or `skipped` |
| `providerMessageId` | optional, up to 200 characters from `A–Z a–z 0–9 < > @ . _ : + = / -` |
| `error` | optional text, kept only when `status` is `failed` and trimmed to 300 characters |

How a report is recorded:

- Each channel is stored separately (`deliveries.email`, `deliveries.whatsapp`), so a failed WhatsApp report never touches the email result.
- Within one channel, the allowed transitions are checked inside the same atomic update:

  | New status | Allowed when the current status is |
  |---|---|
  | `skipped` | nothing, `skipped` |
  | `failed` | nothing, `skipped`, `failed`, `sent` (a bounce after `sent` is accepted) |
  | `sent` | nothing, `skipped`, `failed`, `sent` |
  | `delivered` | anything except `read` |
  | `read` | anything |

  Once `delivered` or `read` is recorded, a late `sent` or `failed` is ignored. The answer is then `200` with `applied: false` and a `reason`, so n8n does not treat it as an error.
- A delivery report **never changes the event status**. Completion is confirmed only with `POST /ack` `{"status":"completed"}`.
- Errors: invalid body `400`, unknown event `404`, bad signature `401`.

## 8. Authentication and signatures

| Direction | Secret | Headers | Signed string |
|---|---|---|---|
| Stitchly → n8n (push) | `N8N_WEBHOOK_SECRET` | `X-Stitchly-Event`, `X-Stitchly-Event-Id`, `Idempotency-Key`, `X-Stitchly-Timestamp`, `X-Stitchly-Signature` | `"<timestamp>.<raw body>"` |
| n8n → Stitchly (automation API) | `N8N_INBOUND_SECRET` (must differ from the outbound secret) | `X-Stitchly-Timestamp`, `X-Stitchly-Nonce`, `X-Stitchly-Signature` | `"<timestamp>.<nonce>.<METHOD>.<path including query>.<raw body>"` |

Both signatures are `sha256=` followed by the hex HMAC-SHA256.

Inbound rules:

- **Timestamp:** unix seconds, at most 300 s away from the server clock, in either direction.
- **Nonce:** 16–128 characters from `A–Z a–z 0–9 _ -`. Each nonce is accepted **once**; it is stored in MongoDB with a TTL, so replays are rejected even after a restart.
- **Path:** exactly as requested, for example `/api/automation/events/pending?limit=25`.
- **Body:** the exact raw JSON. Use an empty string for GET or for a body-less POST.
- Signatures are compared in constant time.
- Secrets and authentication headers are never logged or sent to the browser.

### Verifying a push in n8n (Code node)

```js
const crypto = require('crypto');                       // self-hosted n8n may need NODE_FUNCTION_ALLOW_BUILTIN=crypto [verify]
const secret = $env.STITCHLY_WEBHOOK_SECRET;             // same value as N8N_WEBHOOK_SECRET
const ts = $json.headers['x-stitchly-timestamp'];
const sig = $json.headers['x-stitchly-signature'];
const raw = /* raw request body string (Webhook node option "Raw Body") */;
const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
if (!fresh || expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) throw new Error('Invalid Stitchly signature');
return $input.all();
```

n8n's Crypto node ("Hmac", SHA256, hex) can be used instead of the Code node.

### Signing a request to Stitchly (Code node, before an HTTP Request node)

```js
const crypto = require('crypto');
const secret = $env.STITCHLY_INBOUND_SECRET;             // same value as N8N_INBOUND_SECRET
const method = 'GET';
const path = '/api/automation/events/pending?limit=25';
const body = '';                                          // JSON.stringify(payload) for POST
const timestamp = String(Math.floor(Date.now() / 1000));
const nonce = crypto.randomBytes(16).toString('hex');
const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${nonce}.${method}.${path}.${body}`).digest('hex');
return [{ json: { timestamp, nonce, signature, path, body } }];
```

Then send `X-Stitchly-Timestamp`, `X-Stitchly-Nonce` and `X-Stitchly-Signature`. For POSTs, also send `Content-Type: application/json` and **exactly** the `body` string that was signed.

## 9. Environment variables (`server/.env`, server only)

| Variable | Required | Default | Notes |
|---|---|---|---|
| `N8N_WEBHOOK_BASE_URL` | to push | (empty = push off) | Must be https when `NODE_ENV=production`. |
| `N8N_WEBHOOK_SECRET` | to push | — | At least 32 characters. The same value goes in n8n. |
| `N8N_EMAIL_WORKFLOW_WEBHOOK_PATH` | no | `/webhook/stitchly-events` | Path of the n8n Webhook node. |
| `N8N_WEBHOOK_TIMEOUT_MS` | no | `5000` | 500–30000. |
| `N8N_INBOUND_SECRET` | to enable `/api/automation` | (empty = API answers 503) | At least 32 characters and different from `N8N_WEBHOOK_SECRET`. The same value goes in n8n. |
| `AUTOMATION_EVENT_RETENTION_DAYS` | no | `90` | 1–365. Days a `sent` event is kept after n8n confirmed it. Unresolved events never expire. |
| `AUTOMATION_CONFIRM_TIMEOUT_SECONDS` | no | `900` | 30–86400. How long an `accepted` event may stay unconfirmed before it is offered again. |
| `AUTOMATION_CATCHUP_ENABLED` | no | `true` | `false` switches catch-up off. |
| `AUTOMATION_CATCHUP_WINDOW_HOURS` | no | `48` | 1–168. Look-back window of catch-up. |
| `AUTOMATION_CATCHUP_MIN_AGE_SECONDS` | no | `60` | 0–3600. Records younger than this are left to the live path. |
| `AUTOMATION_CATCHUP_MAX_RECORDS` | no | `500` | 10–5000. Business records examined per run. |
| `AUTOMATION_CATCHUP_INTERVAL_SECONDS` | no | `60` | 0–3600. Minimum time between runs in one process. |
| `AUTOMATION_PUSH_GRACE_SECONDS` | no | `120` | 0–3600. Delay before a new or failed event is offered on the pending endpoint. Applies only when the push is configured; with polling only, new events are due at once. |
| `AUTOMATION_CLAIM_SECONDS` | no | `300` | 30–3600. How long a claim reserves an event. |
| `AUTOMATION_MAX_ATTEMPTS` | no | `10` | 1–100. Pushes plus claims before an unconfirmed event is marked `failed`. |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

There are deliberately **no** `BREVO_*` or `WAHA_*` variables in Stitchly, and nothing in `client/.env`. Those credentials live in n8n.

## 10. Design notes for the n8n side

Written before the workflows existed. What was built (polling instead of an ingress webhook) is described in
[automation/n8n](../../automation/n8n/README.md).

1. **Ingress workflow.** Webhook (raw body) → verify signature → claim the event `id` in a data table (stop if seen) → answer 2xx (event becomes `accepted`) → route on `type` → when the workflow has finished, POST `/ack` `{"status":"completed"}`.
2. **Catch-up workflow.** (Apply the recovered-event policy, section 3c, to every `origin: "catch-up"` event before any customer message.) Schedule Trigger (for example every 10 minutes) → sign → `GET /pending` → for each event, run the same steps as the ingress after the signature check → POST `/ack` `{"status":"completed"}` when finished (or `{"status":"received"}` first, if the work continues asynchronously).
3. **Message workflows.** Send through Brevo (and WAHA later), then POST `/delivery` with the provider message id.
4. **Provider status workflow.** Brevo and WAHA delivery webhooks → POST `/delivery` (`delivered`, `read`, `failed`).
5. **Retries and errors.** "Retry On Fail" on the Brevo and WAHA nodes, plus an error workflow that alerts the shop owner.

Suggested messages per event:

| Event | Message |
|---|---|
| `customer.registered` | welcome email |
| `order.created` | confirmation to the customer, alert to the owner |
| `order.status_changed` | updates on Confirmed, Shipped and Delivered |
| `order.cancelled` | cancellation notice |
| `order.shipping_updated` | tracking details |
| `inventory.*` | alert to the owner only |

## 11. Known limitations

- **Small gap between the business write and the event insert.** These are two separate writes, not one transaction (MongoDB runs standalone). If the process dies exactly in between, or the event insert fails, the event is missing until catch-up (section 3a) rebuilds it on a later poll — within the 48-hour window, and only for the event types catch-up supports. Shipping updates and stock alerts lost this way are not recovered.
- **Catch-up rebuilds from the current state.** A rebuilt event's payload reflects the record as it is when rebuilt. Catch-up also cannot tell a lost event from one that never existed: the first production poll can rebuild events for records created before automation was enabled (inside the 48-hour window). They are marked `origin: "catch-up"`, and n8n's policy (section 3c) keeps them from triggering historical customer emails. That protection lives in n8n, so it must be built before the automation API is enabled in production.
- **Confirmation depends on n8n.** An event n8n accepted but never confirms is offered again after 15 minutes, so n8n's workflows must send the `completed` ack and must de-duplicate by `id`.
- **At least once.** n8n can receive an event twice, after a push timeout or an expired claim. n8n must de-duplicate by `id` (section 4).
- **The pending endpoint is a GET that changes state.** It claims events. It is only reachable with a signed, single-use request, so caches or prefetchers cannot trigger it.
- **No tracking URL or SKU in Stitchly.** `trackingUrl` and `sku` are always `null`.
- **Stock alerts depend on the write path.**
  - They come from the four write paths that already exist: checkout, inventory screen, stock endpoint and product editor.
  - A stock change made directly in the database (for example an import script) emits nothing.
  - The product editor saves a stock change as a compare-and-set on the stock the form was opened with, so the crossing check always uses the real value before the change.
- **Index readiness is per process.** A failed index build leaves only the automation API at 503; the reason is in the server log.
- **No consent screens yet.** WhatsApp numbers appear in events only after a later phase adds the opt-in flow.
- **Clock skew.** n8n's clock must be within 5 minutes of the API server's, or signed requests are rejected.
