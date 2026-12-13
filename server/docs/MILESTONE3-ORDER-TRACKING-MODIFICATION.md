# Milestone 3 — AI order tracking, cancellation and modification

The Boutique Assistant (website chat) can now show a logged-in customer their own orders, cancel an eligible
order and make safe changes to it — always from MongoDB, through the shared order services, after an explicit
confirmation. Gemini may only suggest *what kind* of request a message is; it never decides who the customer is,
which order is meant, or whether anything changes.

## 1. Features

| Customer asks | What happens |
|---|---|
| "Where is my order?", "Mera order kahan tak pohancha?", "Order kab deliver hoga?", "Mera order dispatch hua?" | The open order (or a pick list if several), detail card from the database |
| "Mera latest order dikhao", "Pichla wala order show kro" | The newest order, detail card |
| "Mere previous orders dikhao", "Show all my orders" | History: up to 5 summary cards, each with **View details** |
| "Order number STL-…/ST-12345 ka kya status hai?" | Looked up **only inside the customer's own orders**; otherwise "not found" |
| "Cancel my order", "Mera order cancel kar do", "Mujhe ye order nahi chahiye", "Order rok do", "STL-… cancel krna hai" | Identify order → summary → explicit confirmation → cancel → real result |
| "Mujhe address change krwana hai", "Change the phone number on my order", "Change size of … to L", "Make the quantity … 3", "Remove the dupatta from my order" | Collect → validate → old vs new + total difference → confirmation → re-check → apply → updated order |
| Refund, damaged/missing/wrong item, delivery dispute | Not handled by the AI: existing policy reply + "Talk to our team" |

Order detail card: number, date, status badge, products with image/size/colour/qty/line total, delivery charge,
total, payment method, courier and tracking number **only when stored** (Shipped/Delivered), and a **masked**
delivery address (first words of the street, city, phone as `0300 ***567`). The full address stays on My Orders.

## 2. Status lifecycle (unchanged)

`Pending → Confirmed → Preparing → Shipped → Delivered`, and `Cancelled` from Pending/Confirmed/Preparing (admin).
Statuses are only ever changed by the admin workflow (`changeOrderStatus`) or by the customer cancellation below.
Gemini never changes a status. Status texts (English and Roman Urdu) are built from the record only
(`describeOrderStatus`); a shipped order without a tracking number says so instead of inventing one.

## 3. Cancellation policy (explicit)

| Status | Customer (chat) | Why |
|---|---|---|
| Pending, Confirmed | **May cancel** after confirming | Nothing has been prepared yet |
| Preparing | Team only (handover offered) | The boutique may already have cut/packed it; the admin can still cancel |
| Shipped, Delivered | No (handover offered) | With the courier / already delivered |
| Cancelled | "Already cancelled" | — |
| payment status ≠ Pending | Team only | No refund mechanism exists (COD) |

The admin's existing rule (`CANCELLABLE = Pending/Confirmed/Preparing`) is unchanged; the customer rule is a
stricter subset (`CUSTOMER_CANCELLABLE`, `customerCancelBlock` in `orderFulfilmentService.js`).

`cancelOrderAsCustomer(orderId, customer)` uses the same mechanism as the admin cancel: one compare-and-set on
`{ _id, customer, orderStatus: <status seen> }` sets Cancelled + cancelledAt + reason + restock lines and pushes a
`statusHistory` entry with `changedByRole: 'customer'`; stock goes back through the existing `restoreStock`
(per-line claim, never twice). Two requests at once → one cancels, the other gets "already cancelled".

## 4. Modification policy (explicit)

| Change | Allowed while | Notes |
|---|---|---|
| Delivery address (street + city) | Pending, Confirmed | Validated like checkout; the province is cleared if the city changes |
| Contact number | Pending, Confirmed | Pakistani mobile, normalised to `03XXXXXXXXX` |
| Size / colour | Pending | Must be one of the product's live options; same product → same unit price, no stock change |
| Quantity | Pending | 1…10; increase needs live stock **and** the live price equal to the ordered price (else team); decrease gives stock back |
| Remove item | Pending | Not the last item (cancel instead); stock given back |
| Anything at Preparing/Shipped/Delivered/Cancelled, or payment ≠ Pending | — | Team (handover) |

Totals are recomputed by the server (`deliveryFeeFor`: Rs 250, free from Rs 10,000) and the preview shows old and
new total and the difference. Payment is Cash on Delivery, so a changed total is simply the amount paid on
delivery — **no refund, charge or COD-adjustment mechanism was invented**. Saved account details are never changed.

`applyModification` (`orderModificationService.js`): loads the order with `{ _id, customer }`, refuses if
`updatedAt` differs from the preview, re-plans (eligibility, options, stock, price), reserves stock for increases
with a conditional atomic `$inc` (`stock >= qty`), writes the order with a compare-and-set on
`{ _id, customer, orderStatus, updatedAt }`, then gives back stock for decreases/removals; if the order write does
not happen, the reserved stock is returned. Each change is appended to a new `modifications` audit array
(type, summary, totals before/after, by customer). No `statusHistory` entry → no status e-mail and nothing for
the n8n catch-up to rebuild. Low/out-of-stock alerts reuse `stockAlertEvents`.

## 5. API / service changes

- `services/orderFulfilmentService.js` — `CUSTOMER_CANCELLABLE`, `customerCancelBlock`, `cancelOrderAsCustomer`; `historyEntry` accepts an actor role.
- `services/orderModificationService.js` (new) — `modificationBlock`, `planModification`, `applyModification`, validators.
- `services/supportOrderActionService.js` (new) — `detectOrderIntent`, `handleOrderTurn`, pending-action state, `endOrderActionForHandover`.
- `services/supportOrderService.js` — Roman Urdu status text, detail cards (lines, masked delivery), latest/previous/history, loose numbers ("ST-12345").
- `services/supportService.js` — order turn runs before the cart (not during an M1 draft unless an order number is named; not for "place an order" requests); Gemini `track_order/cancel_order/modify_order` only routed as a hint; handover closes the order action and adds it to the Chatwoot note; message fields `orderAction`, `orderList`, `orderChanged`.
- `services/supportLanguage.js` — Roman Urdu/Urdu order words and reply texts. `services/assistantService.js` — three new intents.
- `config/support.js` — `ORDER_ACTIONS` (`order_view`, `order_pick`, `order_confirm`, `order_cancel_action`, `order_change`, `order_value`, `order_pick_item`), each value validated (`version`, `index`, `list:index`, change type).
- Client — `AssistantOrderAction.jsx` (cancel / change / pick cards), detail order card, styles in `assistant.css`.
- No new REST endpoint; the chat endpoint (`POST /api/support/messages`, JWT optional) is the only entry.

## 6. Pending-action lifecycle

`SupportSession.orderAction` (server only): `{ status open|running|closed, kind cancel|modify|pick, version,
expiresAt (10 min), orderId, orderNumber, updatedAt seen, change, preview, awaiting }`.
- Created when a confirmation/answer is needed; the card carries only `version`.
- Answered by a button (`order_confirm` with the same version) or text: "haan / ji / yes / confirm" confirms only
  this open action; "nahi / rehne do / no / keep my order" closes it; repeating "cancel" asks again (never a confirmation).
- Claimed atomically (`open → running` by version and not expired) before anything runs → double clicks, repeated
  messages and two tabs cannot run it twice; released if nothing was done.
- Expired → "please ask again"; a new order request replaces an unanswered one; handover closes it
  (`endedReason: 'handover'`), so it can never be applied later.

## 7. Security

JWT identity only (`role: customer`); every read/write filtered by `customer: user._id`; typed or AI-suggested order
numbers looked up inside that filter (another customer's number → "not found"). The browser never receives order
ids, customer ids or the full address; actions carry only versions/indexes/values the server re-validates.
Eligibility and ownership are checked again inside the atomic write. Prices, stock and totals come from MongoDB.
Rate limit: 10 confirmed order changes/cancellations per customer per hour (plus the existing message limits).
No PII or tokens are logged (failures log a trimmed error message only).

## 8. Roman Urdu

Detection/normalisation extended: kahan/kahaan/kidhar → where, kab → when, pohancha/pahuncha → arrived,
"dispatch hua / ho gaya" → dispatched, "deliver hoga" → will deliver, pichla/pichle → previous, rok do → cancel,
krwana/karwana dropped, Urdu script کہاں / منسوخ / میرا. "Order cancel nahi karna" → explicitly *not* a cancel;
"Haan ji" confirms only an open action of the same conversation. Replies use the conversation language.

## 9. Chatwoot handover

Offered for: not cancellable/modifiable, Preparing/Shipped/Delivered, price changed, product unavailable, refunds,
damage, disputes, technical failure. On handover the pending order action is closed and the private note contains
the customer's recent orders (existing) plus "Unfinished request in the chat (NOT applied): cancel/change order …".
Same conversation, team assignment and AI silence as before.

## 10. Automation

A chat cancellation stores the **same** `order.cancelled` event as an admin cancellation (`orderStatusEvent`,
deterministic id `orderId:from->Cancelled:changedAt`, so the catch-up can never create a second one); n8n/Brevo
send the e-mail as before. Modifications emit no order event (no new event type was needed). No direct Brevo calls,
no new scheduler/queue.

## 11. Tests

`tests/api/phaseH-order-actions.test.mjs` — **134 checks**: language/intents (EN, Roman Urdu, Urdu script, spelling
variants, negations), guests, empty account, tracking (open/latest/specific/unknown/history/view details), cross-
customer read and cancel, every cancel status, confirmation rules, double click, status changed before confirming,
address/phone/size/colour/quantity/remove, price difference, insufficient stock, price changed, last item, Confirmed
and Shipped blocks, stale preview, invalid action values, simultaneous cancels (stock restored once, one event),
concurrent modifications (stock reserved once), stock sold out before confirming, expired action, handover during a
pending cancel, Gemini intent as hint only, M1/M2 still working, real data fingerprint and cleanup.

Full regression (14 files): inventory 91, phase4 61, phase5 107, phase6 73, phase7 101, phase8 71, phaseA 73,
phaseB 79, phaseC 62, phaseD 142, phaseE 95, phaseF 92, phaseG 171, phaseH 134 — **1,352 checks, 0 failures**.
Client production build OK.

## 12. Limitations

- Only website chat (WhatsApp stays off). One change per confirmation.
- No refund/collection mechanism (COD): paid or post-Preparing orders always go to the team.
- Courier tracking is what the admin stored; there is no live courier API.
- A quantity increase is refused (team) when the product price changed since ordering.
- Address change covers street + city (province cleared if the city changes; the team can add it).

## 13. Backup, deployment and rollback

- **Backup before deploy:** `/var/backups/stitchly/20261213T212019Z` (backup.sh; 9 checksums OK, Mongo archive
  `gzip -t` OK) + manual copies `/var/backups/stitchly-manual/pre-milestone3` (.env, compose.yaml, Caddyfiles,
  server.tgz, web.tgz; root-only).
- **Deployed commit:** `5521645` on `deploy/production` (author Bisma Aslam, pushed as bismaaslam655). Only the
  `api` container was rebuilt/recreated and the web bundle rsynced; n8n, PostgreSQL, Redis, Chatwoot and WAHA were
  not restarted.
- **Database:** no migration. New optional fields only (`Order.modifications`, `SupportSession.orderAction /
  orderList / orderFocus`, `SupportMessage.orderAction / orderList / orderChanged`, focus value `order`). Old
  documents are valid as they are; the previous code ignores the new fields.
- **Rollback:** restore the code only (no data rollback needed):
  ```
  cd /opt/stitchly && sudo rm -rf server && sudo tar -xzf /var/backups/stitchly-manual/pre-milestone3/server.tgz
  sudo docker compose build api && sudo docker compose up -d --no-deps api
  sudo rm -rf web && sudo tar -xzf /var/backups/stitchly-manual/pre-milestone3/web.tgz
  ```
  (or redeploy commit `bd619a9`). A full data restore from the backup above is only for a data incident.

## 14. Production verification (2026-12-14)

- Health: api healthy, site/API/Chatwoot 200, `health.sh` OK; all 12 containers up, untouched ones not restarted.
- Live smoke (inside the api container, controlled user `rimalatif7+m3smoke…@gmail.com` and orders/products,
  backdated at once): **25/25** — Roman Urdu and English tracking, specific order with stored courier/tracking,
  history + View details, cross-customer blocked, "Nahi abhi cancel nahi karna" kept, "Haan ji confirm" cancelled
  (stock +1 once, exactly one `order.cancelled` event — deleted by exact eventId with the test order 0.1 s later,
  before dispatch and before the catch-up age), shipped order refused with team offer, address change with
  preview, size change confirmed with "haan", quantity change with total difference and stock −1, no events from
  changes, M2 cart add, M1 "Order this", handover available, real orders unchanged (count + fingerprint).
- Cleanup by exact ids: 2 orders, 2 products, 1 category, 2 users, 1 cart, 3 chat sessions / 48 messages; the
  guest browser check session (2 messages) removed by its token hash.
- Integrations: n8n 16 active workflows, poller 15/15 successful in the last 30 min, MODE live, WHATSAPP_MODE off,
  no automation events stored or sent in the last 30 min, Brevo: no events for the smoke addresses.
