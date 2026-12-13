# AI Shopping Agent — Milestone 1: conversational order placement

Customers can now order a product **inside the existing "Ask Stitchly" Boutique Assistant**. This is not a new
chatbot. The assistant leads the customer from "I'd like to order this" to a real order, and the order is placed
only after the customer explicitly confirms a summary that the server built from MongoDB.

## Conversation flow

```
"order this dress" / "order the second one" / "order the black lawn suit" / "Order this" button
        │  product resolved on the SERVER: page being viewed, cards shown earlier (stored ids), or a catalogue search
        ▼
  size?  → colour? (only if more than one) → quantity?        (only what is missing is asked; "order it in M, 2 pieces" fills both)
        ▼
  not logged in? → "Log in to continue" (choices kept; the same chat continues after login)
        ▼
  saved details on the account?  → "Shall I deliver this order there?"  [Use these details] [Different address]
  missing/invalid saved details  → asks only for the missing/invalid field (name, mobile, address, city)
        ▼
  SUMMARY (server values): image, name, size, colour, qty, unit price, subtotal, delivery, total,
                           Cash on Delivery, delivery details        [Confirm order · Rs …] [Change …] [Cancel]
        ▼  "Yes, confirm my order" / "Place the order" / Confirm button (must name the CURRENT summary)
  orderService.placeDirectOrder  → real order STL-YYMMDD-XXXXX, stock deducted, order.created event (once)
        ▼
  "Your order is placed! Order number STL-…"  [View in My Orders]
```

- Changes work at any step: "I want to change my size", "Change the quantity to 2", "change the delivery
  address", or the Change buttons. Each change **regenerates the summary with a new version** and asks for
  confirmation again. Confirming an older summary is refused ("That summary is out of date").
- "No, cancel it", "never mind", or the Cancel button cancels the draft. No order is created.
- Switching to another product while a draft is pending replaces the draft, and the reply says so.
- Unrelated questions while a draft is pending are answered normally. A reminder ("Your order for … is still
  waiting") is shown, and a question never changes the draft ("do you have silk in size M?" does not change the size).
- Interest alone ("I love this kurta") never starts or places an order. Gemini is never asked to decide anything
  about ordering.

## Saved customer details (secure retrieval)

- Ordering requires a **customer** login. The website has no guest checkout (`/api/orders` is `protect,
  customerOnly` and `Order.customer` is required), so guests keep their choices and are asked to log in. An
  admin login is treated like a guest.
- The customer is the user of the verified JWT (`optionalAuth` → `req.user`). Saved details are read from **that
  account only** (`User.findById(req.user._id)`: name, email, phone, address). Any id, email or name typed in the
  chat is ignored.
- Saved details are only **offered**. They are used after the customer agrees ("Use these details" or yes).
- Details given in the chat are validated with the website checkout's own rules (`validateCheckoutInput`:
  Pakistani mobile, full address, city), are used for that order only, and **never change the account**.
- When a guest taps "Log in to continue", the browser keeps that one chat token for the login that follows. The
  server attaches a guest chat to an account only while the chat is still AI-only (existing Phase 4 rule).

## Backend

| Piece | What it does |
|---|---|
| `services/orderService.js` | `placeOrder` (website checkout, unchanged behaviour) and new `placeDirectOrder` share **one** core, `createOrderFromLines`: the same `buildCartView` re-validation (active, visible, options, stock, live price), `expectedTotal` check (`TOTAL_CHANGED`), atomic conditional stock deduction with compensation on a standalone MongoDB, order number, statusHistory. The chat path does not touch the customer's bag. |
| `services/supportCheckoutService.js` | The conversational checkout: intent and choice parsing, product resolution, the draft state machine, the summary, confirmation, failure handling, the reminder and handover clean-up. |
| `models/SupportSession.js` → `checkout` | Server-side draft per conversation: status (`none → collecting → confirming → placing → placed / cancelled`), product, size, colour, qty, address choice, quote, **version**, pending prompt, order number. |
| `models/SupportMessage.js` → `checkout` | The step/summary/result shown with a message (the chat history renders it again after a reload). |
| `services/supportService.js` | Ordering is routed **before** the policy and order-question rules, so "No, cancel it" means the draft. The handover ends an unfinished draft and gives the agent a "NOT placed" note. |
| `POST /api/support/messages` | Accepts an optional `action: { type, value }` for buttons. Types: `order_product, size, color, quantity, use_saved, confirm, cancel, change, continue`. The action carries only a choice, never a price, customer or order. Prices or totals sent by the browser are ignored. |
| `GET /api/support/session` | Also returns `checkout: { status, version }` so the browser knows which summary is current (no ids). |

### Confirmation and duplicates

1. The confirm must target a draft in `confirming` with the **current version**.
2. A summary older than `SUPPORT_QUOTE_VALID_MINUTES` (30) is re-checked first.
3. One atomic `findOneAndUpdate({ status: 'confirming', version, user })` → `placing`. Only one request can win.
   Double clicks, retries, two tabs and repeated "yes" get "already placed" or "being placed".
4. `placeDirectOrder(user, [line], savedOrGivenAddress, expectedTotal = confirmed total)` re-validates
   everything against MongoDB. If the price changed, it returns `TOTAL_CHANGED` and the customer sees a new
   summary. Out of stock, inactive or option gone: the draft ends or asks again. No order is created in any of
   these cases.
5. The draft is set to `placed` with the order number, then `emitEvent(orderCreatedEvent)` runs once. The
   unique event id per order makes even a repeated emit idempotent. The same message `clientId` is never
   processed twice (Phase 4).
6. On a database or other technical failure, nothing is created or reserved. The draft goes back to
   `confirming` and the customer gets an honest message ("No order was created"). A crashed `placing` draft is
   recovered after 2 minutes: the order is found if it exists, otherwise confirming is allowed again.
7. Chat orders are rate-limited per customer: `SUPPORT_ORDER_RATE_LIMIT` (5) per
   `SUPPORT_ORDER_RATE_WINDOW_MINUTES` (60). The website checkout is not affected.

No MongoDB transaction that needs a replica set is used. The order core keeps its existing transaction-if-replica-set
and compensation-if-standalone logic.

### Security protections

- The identity comes from the JWT only. The chat session is bound to its login (403 `mismatch` for any other
  customer, Phase 4). The confirm is re-checked against `session.user`.
- No MongoDB ids of orders, users or sessions, and no tokens, are returned. Product ids are public (they appear
  in product URLs).
- Prices, stock and availability always come from MongoDB at summary time **and** at confirmation time.
- Button values are validated (`CHECKOUT_ACTIONS`, ObjectId for `order_product`, 40-character cap).
- An unfinished draft is ended when a person takes over, so nothing can be placed later by an old button.

## Frontend

- `client/src/components/store/AssistantCheckout.jsx` holds the size, colour and quantity choice chips, the saved
  details card, the login and continue step, the summary card, the placed card, and the cancel/change controls.
  Only the newest ordering card is live. A summary is live only while it is the current version.
- `BoutiqueAssistant.jsx` adds an "Order this" button on recommended product cards (newest answer only) and sends
  button actions with a readable label as the customer's message. It also carries the chat over a "Log in to
  continue" login. Loading, error and retry come from the existing send/retry flow. Success is shown only from
  the server's `placed` step, which carries the real order number.
- Styles are in `client/src/styles/assistant.css` (brown, chocolate, cream, blush; larger touch targets on mobile).

## Database changes

These are additive only: the `checkout` sub-document on `supportsessions` and the `checkout` field on
`supportmessages`. No migration is needed. Existing sessions read as `status: 'none'`. Orders use the existing
schema (statusHistory note "Order placed through the Stitchly AI assistant").

## Tests

`tests/api/phaseF-chat-checkout.test.mjs` has 92 checks. Part A runs a separate API copy over HTTP; Part B runs
in-process with injected failures. Controlled `PF …` / `@pf.test` data only, everything is removed afterwards,
and real data is fingerprinted.

Covered:
- authenticated success; guest; guest → login continuation
- cross-customer access; inactive product; out of stock; stock below quantity; price change
- missing address; invalid phone or address; invalid size or option
- cancel; old-summary confirm; duplicate confirmation; same-message retry; 3 simultaneous confirms → 1 order
- Gemini timeout; order service failure and retry; switching products; unrelated questions while pending
- human handover during ordering; "second one" / description / page product resolution; mere interest
- exactly one `order.created` per order; stock deducted once; bag untouched; saved account unchanged

## Production verification (2026-12-13, commit 6393cc2)

- Backup first: `/var/backups/stitchly/20261213T193253Z` (9/9 checksums OK, Mongo archive intact, Blob copy by
  `backup.sh`) plus `/var/backups/stitchly-manual/pre-milestone1` (`.env`, compose, Caddyfiles, `server.tgz`,
  `web.tgz`).
- Deploy: server code uploaded, `docker compose build api && docker compose up -d --no-deps api`, and the web
  bundle synced in place. No other container was restarted.
- Live smoke test, run inside the api container against the public HTTPS site with a temporary product and
  temporary customers on the owner's own inbox aliases:
  - health, website, JWT auth, AI recommendations
  - guest login prompt, saved-details offer, server-priced summary, change → new version
  - cross-customer 403; a double confirm → exactly one order with the real order number, correct values and
    stock 20 → 19; one `order.created` event
  - My Orders isolation; extra "yes" → no second order; account unchanged
  - admin dashboard and orders; empty-bag checkout path; AI Stylist (200)
  - Chatwoot handover during ordering: conversation created, draft ended, AI silent, resolved via webhook
  - the ordering UI checked in a browser as a guest
- Automation: n8n claimed the order event on its 2-minute schedule. "Order confirmation" → Brevo succeeded
  (sent to the test alias only).
- Clean-up by exact ids: order, product, category, 2 users, 4 chat sessions (37 messages), 3 events. One
  resolved Chatwoot test conversation ("M1 smoke test (please ignore)", guest without email) remains in Chatwoot.
- **Lesson for future production tests:** the API's automation catch-up rebuilds a missing `customer.registered`
  event for any user created directly in MongoDB. The two temporary test customers therefore received the
  welcome email, delivered to the owner's own plus-aliases (no real customer was contacted). Future production
  smoke tests should reuse a long-lived test customer, or expect that welcome email.

## Limitations

- One product per chat order. Several products, or the bag, are for later (AI Cart Management).
- Cash on Delivery only, and no customer notes in the chat flow (same payment rule as the website).
- Ordering needs a customer account. There is no guest checkout anywhere on the site.
- Language understanding is rule-based (English plus a few common Urdu words such as "haan" and "ji"). Unclear
  messages fall back to the buttons or the normal assistant.
- The "Order this" button is shown on the newest recommendation only. Older cards can still be ordered by name
  or position ("the second one").
- The chat order rate limit is per API process (in-memory), like the other assistant limits.
