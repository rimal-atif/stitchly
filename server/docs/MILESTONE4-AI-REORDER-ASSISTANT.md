# Milestone 4 — AI Reorder Assistant

A logged-in customer can ask the Boutique Assistant to buy again what they bought before — one piece or a whole
earlier order — see what they bought with today's availability, get similar pieces when something is no longer
available, and add the chosen pieces to their **existing cart** after an explicit confirmation. Nothing is ordered:
the customer checks out on the website as usual (Cash on Delivery, address validation, order creation unchanged).

## 1. Supported requests

| Intent | Examples (EN / Roman Urdu / mixed / Urdu) | Result |
|---|---|---|
| Purchase history | "Show me products I bought last time", "Show my previous purchases", "Maine pehle kya kya order kiya tha?", "Previous order ke products show kro" | Last 5 non-cancelled orders, every piece with today's availability and price, **Reorder all** / **Reorder** buttons |
| Whole order | "Repeat my last order", "Reorder my previous purchase", "Mera last order repeat kar do", "STL-… wala order dobara karna hai", "میرا پچھلا آرڈر دوبارہ کر دو" | Reorder summary → confirm → added |
| One piece | "Can I buy the same dress again?", "Wohi suit dobara chahiye", "Black wala dress jo last time liya tha woh chahiye", "Last order ka pehla product add kar do", "Mujhe previous order wala large size dress chahiye", "Same black dress cart mein daal do" | Matching purchase (pick list if several) → piece card → confirm → added |
| Change the piece | "Size L mein dobara chahiye", "Do pieces add krdo", size/colour/qty buttons | New preview (confirmed again) |
| Alternatives | "Iska koi aur option dikhao", "Is product ka koi similar option dikhao", "Sasta wala dikhao", "Similar options" button | Similar live products (cards with the existing Add to cart / Order this) |
| Confirm / decline | "Haan ji", "Add kar do", "yes" / "Nahi rehny do", "Abhi cart mein add nahi karna", "Not now" | Only for the open reorder of this conversation |

"Mera previous order dikhao" / "Mera last order dikhao" stay Milestone 3 tracking (order status cards).
"Wohi black wala suit chahiye" without "again/last time" is a *weak* request: handled only when a purchase matches,
otherwise the normal shopping assistant answers.

## 2. Purchase history and matching

`reorderService.js`: `recentPurchases` (customer's own orders, Cancelled left out — they were never bought),
`ownOrder` (by number, inside `{ customer }`, any status), `purchasedLines` (newest first, one per
product+size+colour across the last 20 orders) and `matchPurchased` (words compared with the historical name,
colour and size; a garment word not in the name rules a line out; nothing matches → the history is shown; several
match → the customer picks; never a random choice). Historical order records are never changed.

## 3. Availability and price (every preview AND again at confirmation)

`checkLine(line, { customerId, want })` reads the live product with `findVisibleProduct` (active product in a visible
category; a deleted product or an invalid reference → `unavailable`), the variant with the product's own options
(`variant` when the size/colour is no longer offered — never swapped silently), stock minus what is already in the
customer's cart (`short` with `canAdd`, or `out_of_stock`), and the **current selling price** (`sellingPrice`). The
original price is shown only for comparison; a different price is explained ("current price Rs 6,200 … last time
Rs 5,500") and the piece is added at the current price only after confirming. A whole order is checked line by line
(two variants of one product share the stock check). Short stock is never reduced automatically: the customer taps
"Use available quantity" / "Use N instead", which produces a new preview to confirm.

## 4. Alternatives

`findAlternatives`: same category first, then the same family (parent category, e.g. Eastern), same product type,
active, visible, in stock, price within ±40 % of the original (or below it for "cheaper"), ranked by same colour,
fabric, the customer's size, occasion and price closeness. Pieces already shown in this conversation are not
repeated (except for a "cheaper" request, which is a new filter). No match → an honest "no close match" + team offer.
Alternatives are shown as normal product cards; choosing one goes through the Milestone 2 cart flow (size → colour
→ add). An unavailable piece is never replaced automatically.

## 5. Cart and checkout

Adds use `cartService.addCartItem` / `addCartItems` (the website cart: same document, merge of identical
variants, per-product stock rule, 10 per line limit, optimistic concurrency). A whole order is added all-or-nothing
for the available lines; the reply lists exactly what was added and what was not (with the reason). The reply shows
the existing cart card (View bag / Checkout); the website bag refreshes at once (`cartChanged`). No order and no
`order.created` event is created by a reorder.

## 6. Pending action lifecycle

`SupportSession.reorderAction` (server only): `{ status open|running|closed, kind item|bulk|pick, version,
expiresAt (10 min), orderNumber, line, want, snapshot (product, variant, qty, price, status) }`.
Confirmation (`reorder_confirm` with the card version, or "haan / yes / add kar do" while it is open in this
conversation): claim open → running atomically → ownership of the order checked again → live check again → if
anything material differs from the snapshot (price, availability, variant, quantity, product) nothing is added and a
fresh preview is shown → add through the cart service → closed. Double clicks, repeated messages, a second tab or
another conversation cannot add twice; expired actions are refused; "nahi / rehne do / not now", a new request and a
human handover close it.

## 7. Security

JWT identity only (role customer); every order read is filtered by `customer: user._id`; another customer's order
number → the same "not found" as a non-existing one. Product references come only from the customer's own
historical lines or the server's own lists (buttons carry a list version + index, never ids). Inputs validated in
`validateMessageInput` (`reorder_order` `v:i`, `reorder_item` `v:i:j`, versions as digits, `reorder_set`
`size|color|qty:value`); quantity 1–10; sizes/colours must be the product's own options; prices and stock always
from MongoDB. Rate limit: 20 reorder confirmations per customer per hour. No addresses, phones or tokens logged.

## 8. Language

`supportLanguage.js` additions: dobara / phir se → again, wohi / wahi → same, liya tha / kharida → bought,
pichli dafa → last time, "order kiya tha" → ordered, maine → i, "kya kya" → what, Urdu script دوبارہ / پچھلا / وہی /
خریدا; reply texts in English and Roman Urdu. Gemini intents `reorder` and `show_purchases` are hints only: the
server finds the purchases itself and Gemini's own text is not used for them.

## 9. Chatwoot

Offered when a piece is no longer available and no alternative fits, and by the existing rules (refunds, damaged or
wrong items, disputes go to the team; the reorder detector ignores those messages). On handover the pending reorder
is closed and the private note gets "Unfinished reorder in the chat (NOT added): …" (order number / piece / variant,
no personal details).

## 10. Automation

No new event, no Brevo call, no scheduler. Adding to the cart emits nothing; the real checkout emits the existing
`order.created`.

## 11. API / service / database changes

- New: `services/reorderService.js`, `services/supportReorderService.js`, `client/src/components/store/AssistantReorder.jsx`, `tests/api/phaseI-ai-reorder.test.mjs`.
- Changed: `supportService.js` (reorder turn before tracking/cart; Gemini hint; handover), `supportLanguage.js`, `assistantService.js` (two intents), `supportCartService.js` (`cartCard` exported), `config/support.js` (`REORDER_ACTIONS`), `SupportSession` (`reorderAction`, `reorderList`, `reorderFocus`, focus `reorder`), `SupportMessage` (`reorder`), `BoutiqueAssistant.jsx`, `assistant.css`.
- Database: additive optional fields on chat sessions/messages only; no order, product or cart schema change; no migration. Old documents remain valid; the previous code ignores the new fields.

## 12. Tests

`phaseI-ai-reorder.test.mjs` — **123 checks**: intents (EN, Roman Urdu, mixed, Urdu script; not-reorder messages),
guest, empty history, history with live availability (available / short / inactive / out of stock / variant gone),
whole order (summary, decline, "Haan ji" with nothing open, use available quantity, price change between preview and
confirmation, added lines + not-added list, shared website cart, double click), one piece (historical details,
price change, size and quantity changes, confirmation), ambiguous match → pick, variant no longer offered, forged
size and quantity, merge with an existing cart line, ordinal, stock already in the cart, alternatives (same
category, near price, no unrelated/far-priced, not repeated, cheaper), choosing an alternative via the cart flow,
specific own order, other customer's order, forged customer id, other conversation, invalid action values, forged
product id, three simultaneous confirmations, expiry, stock race, handover, Gemini hint, M1/M2/M3 still working, no
orders/events, real-data fingerprint and cleanup.

Full regression (15 files): inventory 91, phase4 61, phase5 107, phase6 73, phase7 101, phase8 71, phaseA 73,
phaseB 79, phaseC 62, phaseD 142, phaseE 95, phaseF 92, phaseG 171, phaseH 134, phaseI 123 — **1,475 checks,
0 failures**. Client production build OK.

## 13. Limitations

- History shows the last 5 non-cancelled orders; matching searches the last 20.
- Gemini only routes vague requests; matching a described piece is rule-based (name / colour / size words).
- Choosing an alternative uses the normal cart flow (the Add to cart tap is the confirmation).
- Delivery charge is not part of the reorder estimate; the cart card shows the real total.

## 14. Backup, deployment and rollback

- **Backup before deploy:** `/var/backups/stitchly/20261214T173248Z` (backup.sh; 9/9 checksums OK, Mongo archive
  `gzip -t` OK) + manual copies `/var/backups/stitchly-manual/pre-milestone4` (.env, compose.yaml, Caddyfiles,
  server.tgz, web.tgz; root-only).
- **Deployed commit:** `245b534` on `deploy/production` (author Bisma Aslam, pushed as bismaaslam655). Only the
  `api` container was rebuilt/recreated and the web bundle rsynced; n8n, PostgreSQL, Redis, Chatwoot and WAHA were
  not restarted.
- **Rollback (code only, no data rollback needed — only optional chat fields were added):**
  ```
  cd /opt/stitchly && sudo rm -rf server && sudo tar -xzf /var/backups/stitchly-manual/pre-milestone4/server.tgz
  sudo docker compose build api && sudo docker compose up -d --no-deps api
  sudo rm -rf web && sudo tar -xzf /var/backups/stitchly-manual/pre-milestone4/web.tgz
  ```
  (or redeploy commit `3211cad`). A full data restore from the backup above is only for a data incident.

## 15. Production verification (2026-12-14)

- Health: api healthy, site / API / Chatwoot 200, `health.sh` OK; other containers not restarted.
- Live smoke (inside the api container; controlled users `rimalatif7+m4smoke…@gmail.com` and their orders backdated
  at once; temporary "ZZ M4" products): **18/18** — Roman Urdu purchase history with live availability, whole-order
  summary (today's price, inactive piece listed), "Nahi rehny do", confirmation → real cart line at the current
  price with the not-added piece named, double confirmation blocked, website `/api/cart` shows the same line, one
  piece with the price change explained, "Size L mein dobara chahiye" + "Haan ji", inactive piece → similar live
  option, other customer's order → not found, guest → login, M1/M2/M3 still working, handover available, no new
  order, no automation event, real orders/carts/products unchanged (fingerprint).
- Cleanup by exact ids: 2 orders, 3 products, 1 category, 2 users, 1 cart, 2 chat sessions / 32 messages, 0 events;
  the guest browser check session (2 messages) removed by its token hash.
- Integrations: n8n 16 active workflows, poller 15/15 successful in the last 30 min, MODE live, WHATSAPP_MODE off,
  no automation events stored or sent in the last hour, Brevo: no events for the smoke addresses.
