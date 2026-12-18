# Admin Assistant

`/admin/assistant` answers an administrator's questions about the shop's own data, in English or Roman Urdu, and prepares a
few everyday changes that happen only when the administrator presses **Confirm Action**. It is separate from the customer
chat: its own routes, models, history, confirmations and rate limits.

## How a question is answered

1. `POST /api/admin/assistant/messages` (admin only, rate limited, 500 characters at most).
2. Gemini gets the question, with e-mail addresses, phone numbers and secrets removed, and returns only **which lookups** to
   run. A suggested question, or a question while Gemini is unavailable, is understood by fixed keyword rules instead.
3. `services/adminAssistant/registry.js` checks the tool name against a fixed list, the arguments against that tool's
   description and the admin role. One unknown tool name rejects the whole plan.
4. The lookups read MongoDB through the existing services, and the server writes the answer from what they return.

Gemini never receives a record or a figure, and no text it writes is shown. There is no lookup that changes anything.

## Changes the assistant can prepare

| Action | What it does | Existing service | Refused when |
| --- | --- | --- | --- |
| `update_order_status` | next status: Confirmed, Preparing, Shipped, Delivered | `orderAdminService.updateStatus` | it is not the next step, or the order is final |
| `update_shipping` | courier and/or tracking number; whatever is not mentioned, notes included, is kept | `orderAdminService.updateShipping` | the order is not Preparing, Shipped or Delivered; the value looks like a phone number or e-mail address |
| `retry_order_verification` | runs the automatic checks again | `orderVerificationService.rerunOrderVerification` | the order is not Pending, or is being checked right now |
| `approve_review`, `hide_review` | shows or hides one review; its text is never changed | `reviewAdminService.setReviewStatus` | it already is |
| `close_alert` | resolves (default) or dismisses one open alert | `orderRiskService.closeAlert` | it is closed, or stock of a cancelled order is still to be returned |
| `change_stock` | sets, increases or decreases the stock of one product | `inventoryService.setProductStock` | the product is inactive, or the result would be negative, above 100,000 or the same |
| `activate_product`, `deactivate_product` | switches one product on or off | `productAdminService.setProductStatus` | it already is; the effect cannot be read |
| `activate_category`, `deactivate_category` | switches one category on or off | `categoryAdminService.setCategoryStatus` | it already is; the effect cannot be read; a parent is missing or the parents form a loop |
| `change_price` (only while switched on, see Phase 3D) | regular or sale price of one product: set, increase, decrease, or end the sale | `productAdminService.setProductPrice` | the result is not a valid price, not whole rupees, the sale price would not be below the regular one, or it is the same |
| `cancel_order` (only while switched on, see Phase 3E) | cancels one order, with a reason | `orderAdminService.updateStatus` | it is Shipped, Delivered or Cancelled, its payment is not Pending, or it is being checked right now |

**Not available on purpose:** cancelling several orders, refunds, prices of several products, deleting
anything, customer and admin accounts, automation settings, sending messages. The assistant says that these need a separate
controlled workflow.

### From a request to a change

1. **Request.** Gemini or the keyword rules name one action from the fixed list in `services/adminAssistant/actions/`. An
   unknown action, a wrong argument, or an action mixed with lookups rejects the plan. Several records at once are refused.
2. **Nothing is guessed.** An order, review or alert, a status, a courier and a tracking number count only if the
   administrator wrote them (or chose one from a list). Otherwise the assistant asks, with the possible records to choose from.
3. **Preview.** The record is read and the rules are checked. The card shows current and proposed values and what will happen.
   Only the chat and a confirmation record (`AdminActionConfirmation`) are written.
4. **Confirm Action.** The server claims the confirmation, checks everything again, writes the audit record, calls the existing
   service, reads the record again and reports what it found.

A message never confirms anything: "yes", "ok" or "kar do" is answered with a pointer to the button.

### Confirmation rules

```
pending ─▶ executing ─▶ succeeded | failed | stale | unverified
        └▶ cancelled | expired
```

- The id has 256 random bits and works only together with the same administrator and the same conversation. The browser sends
  only the two ids; the action, record and values are stored on the server, so nothing else in a request is looked at.
- It can be confirmed for **5 minutes**. Expired and cancelled ones never run; "New preview" makes a new one.
- **Once:** one atomic update moves `pending` to `executing`. Double clicks, two tabs and a request repeated after a lost
  connection run it once; the others get the stored result (or 202 while it is running).
- **Stale:** the record must be as it was for the preview. For orders and reviews the service repeats that check inside its
  own write (`unchangedSince`), so a change at the last moment is noticed too. The answer then contains a fresh preview.
- **Restart:** nothing resumes by itself. A waiting one still needs the button. One that was interrupted is shown as "please
  check this record" after two minutes and is never repeated.
- They are removed together with their conversation.

### Audit

Every confirmed action writes `assistant.<action>` with the administrator, record, confirmation id, values before and after, and
the result. This is in addition to the record the existing service writes.

The record is written **before** the change with outcome `started`; if that fails, nothing is changed. It is completed afterwards
with `success` or `failed`. If completing it fails, the action is shown as "please check this record" instead of done, and the
`started` record remains. A confirmation refused because the record changed is logged as `assistant.action_rejected`, with the
reason. A preview itself is logged only for `cancel_order` (`assistant.preview_created`). Names,
addresses, phone numbers, e-mail addresses, shipping notes and review text are never recorded.

## API

All routes need a signed-in administrator (401 / 403 otherwise), checked again on every request.

| Route (`/api/admin/assistant`) | Purpose |
| --- | --- |
| `GET /`, `GET /sessions`, `GET /sessions/:id` | page settings, own conversations, one conversation with the current state of its confirmations |
| `POST /messages` `{ message, sessionId? }` | a question or a request |
| `POST /confirmations/:id/confirm` `{ sessionId }` | 200 done (also when repeated), 202 running, 409 not carried out with the reason |
| `POST /confirmations/:id/cancel` `{ sessionId }` | 200 cancelled, 409 already used or expired |
| `POST /confirmations/:id/renew` `{ sessionId }` | a new preview for an expired or failed one |

Unknown ids, another administrator's and another conversation's all answer 404.

## Sales figures

| Figure | Orders counted | Date used |
| --- | --- | --- |
| Orders placed, value, average | every order that is not cancelled | order date |
| Delivered revenue | Delivered **and** Paid | delivery date |
| Delivered, not paid | Delivered, payment pending or refunded (shown apart, never added) | delivery date |
| Cancelled | cancelled orders (shown apart, never added) | order date |

Amounts are the stored order totals, delivery charges included. Days are Pakistan days (UTC+5), weeks start on Monday. A
running period is compared with the same stretch of the period before. A delivered order without any known delivery date
counts in "all time" only.

## Settings

`ADMIN_ASSISTANT_RATE_LIMIT` (questions and requests), `ADMIN_ASSISTANT_ACTION_RATE_LIMIT` (button presses),
`ADMIN_ASSISTANT_RATE_WINDOW_MINUTES` and `ADMIN_ASSISTANT_RETENTION_DAYS` (see `.env.example`)
are optional. `ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED` and `ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT`: see Phase 3D.
`ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED`: see Phase 3E.
Conversations belong to one admin and are removed automatically after the retention time.

## Adding a lookup

Add it to a file in `services/adminAssistant/tools/` with its argument rules. It must only read: the test
`tests/api/phaseR-admin-assistant.test.mjs` runs every lookup, records the commands that reach MongoDB and fails on any write.

## Adding an action

Add it to a file in `services/adminAssistant/actions/`, ending in a call to an existing service; the steps are described in
`actions/registry.js`. `tests/api/phaseS-admin-actions.test.mjs` covers previews that write nothing, confirmation, concurrency,
stale records, audit, restart and failures, in its own database and without calling Gemini.

## Stock changes (Phase 3B)

"Increase the stock of Rose Suit by 10", "Rose Suit ka stock 20 kar do", "5 kam kar do". The files are `actions/stock.js` and
`stockWords.js`.

- **Product:** through `productTarget.js`, so a shared name is always a question, and the id is used from then on.
- **Operation and quantity** must be in the administrator's own words; whatever Gemini returns is compared with them
  (`stockWasSaid`) and asked for when it differs. "Increase **to** 50" sets 50, "increase **by** 50" adds 50. Whole numbers from 0
  to 100,000 only.
- **Preview:** category, price, product number, operation, difference, stock now and afterwards.
- **Conflict:** only the stock is compared, inside the write itself. A sale of this product or an edit of its stock refuses the
  preview (a fresh one follows); a new price, text or rating, or a sale of another product, does not.
- **Records:** the usual `inventory.stock_changed` (source `assistant`) and low-stock alert, plus `assistant.change_stock`.
- **Result:** what the database reported for this write. When its answer is lost, the card says "Please check this record".

Tests: `tests/api/phaseV-assistant-stock.test.mjs` (164 checks).

## Products and categories on and off (Phase 3C)

"Deactivate product Rose Suit", "Eastern category ko temporarily hide kar do", "activate category Lawn". The files are
`actions/status.js`, `statusWords.js`, `categoryTarget.js` and `services/statusImpactService.js` (reads only).

- **There is no cascade.** A status belongs to one record. Switching a category writes that one category; its subcategories
  and products keep their own status. Customers see a product when it, its category and every category above are active
  (`catalogService.visibleCategories`). So a category that is off hides everything below it, and switching it on again shows
  only what is active itself: nothing has to be remembered or restored. Each change is one atomic write, so a hierarchy can
  never be half changed.
- **Preview:** the same rule is applied to the status as it is and as it would be. The difference is "affected": subcategories,
  products, and the Pending orders that contain one of those products. It also says when the record stays invisible because
  of a category above it. The lookup `category_status` answers "which products will be affected?" without preparing anything.
- **Pending orders** are only counted. They are not changed, cancelled or e-mailed about. The automatic order check does not
  confirm an order with a hidden product, so such an order waits for an admin, who can still confirm it by hand. When orders or
  products cannot be read, there is no preview.
- **Conflict:** the preview stores the statuses and parents above and below, the counts, and a hash of the ids of the products and
  orders. All of it is read again when the button is pressed and once more right before the write; any difference refuses it.
  The record's own status (and parent) is also compared inside the write. Names, prices, texts and stock do not matter.
  MongoDB runs without transactions here, so an order placed in the last milliseconds before the write can still slip
  in; the result, which is read afterwards, then says so.
- **Direction:** "activate" or "deactivate" must be in the administrator's own words, otherwise the assistant asks.
- **Records:** `product.status_changed` or `category.status_changed`, plus `assistant.<action>` with the affected counts.
- **Undoing one:** ask for the opposite action, or use the switch on the Products or Categories page. A rollback of the code does not
  change any status: look up `assistant.deactivate_*` in the activity log and switch those records back on.

Tests: `tests/api/phaseW-assistant-status.test.mjs` (241 checks).

## Prices (Phase 3D)

"Change the price of black lawn suit to 5000", "X ki price 10% kam kar do", "Set sale price of X to 4500", "Remove the sale price from X".
The files are `actions/prices.js` and `priceWords.js`.

- **Switch:** `ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED`, **off** unless it is `true`. While off the action does not exist: Gemini is not
  told about it, requests are answered as "not available", and a preview made before is refused. Everything else, the question
  "what is the price of X?" included, works either way. Local: `server/.env`, then restart. On the VM:
  `sudo /opt/stitchly/scripts/set-assistant-prices.sh on|off` (one line in `.env`, then only the api container is recreated).
- **Price model** (`utils/pricing.js`): `price` is the regular price, `salePrice` an optional lower one, and `sellingPrice`, what
  customers pay, follows from both. "The price" means the regular price; "sale price" must be said. Each request writes one of
  them, and the other stays.
- **Who reads the amount:** the server, from the admin's own words (`numbers.js`). Gemini only names the product and the kind of
  request. Minus, decimal, foreign-currency, approximate or several numbers are asked about. "10% discount" asks for the sale price.
- **Calculation:** from the price in the database. Nothing is rounded: if a percentage does not give whole rupees, the exact
  price is asked for. Then the shop's own rules apply (`validatePriceInput`): above 0, at most Rs 10,000,000, sale below regular.
- **Preview:** both prices and what customers pay, now and proposed, the difference in rupees and percent. A change of
  `ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT` (default 30) or more gets a warning; it is not refused. A change of the sale price is
  measured on what customers pay. It also says when a sale hides a new regular price, and how many Pending orders contain the product.
- **Conflict:** both prices are compared when the button is pressed and inside the write. A different one refuses it and a fresh
  preview follows; stock, texts and other products do not matter.
- **Orders** hold their own copy of name, price and line total; nothing here writes one. New orders and bags use the new price. The
  automatic check of a Pending order compares its price with the current one, so such an order waits for an admin, who can still
  confirm it at the old price.
- **Records:** `product.price_changed`, and `assistant.change_price` with the request and the prices before and after. A refused one
  is `assistant.action_rejected`.
- **Undoing one:** set the old price again; it is in the activity log. A rollback of the code does not change any price.

Tests: `tests/api/phaseX-assistant-price.test.mjs` (236 checks).

## Cancelling an order (Phase 3E)

"Cancel order STL-261215-AB12C because the customer requested it", "Order STL-… cancel kar do kyunke …", "Cancel the order of Ayesha Khan".
The files are `actions/cancel.js` and `cancelWords.js`.

- **Switch:** `ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED`, **off** unless it is `true`; it works like the price switch. While off, requests
  are answered as "not available" and an open preview is refused. Local: `server/.env`, then restart. On the VM:
  `sudo /opt/stitchly/scripts/set-assistant-cancellations.sh on|off`.
- **One implementation:** it calls `orderAdminService.updateStatus` with `Cancelled`, exactly like the button on the order page.
- **Which order:** only a full order number, an id, or a choice from a list selects one. A customer's name, e-mail address or phone
  number, or a part of an order number, gives a list to choose from, even when only one order matches.
- **Which orders:** Pending, Confirmed and Preparing. Shipped, Delivered and Cancelled are refused by the existing rules. The assistant
  also refuses an order whose payment is not Pending (nothing is refunded, and the e-mail says no payment was taken) and one whose
  automatic check is running. The order page is unchanged.
- **Reason:** required, at most 300 characters, read by the server from the admin's own words; Gemini is not asked for it. Links, code,
  phone numbers and e-mail addresses are refused, because the **customer sees the reason** in the e-mail and on their order page.
- **"Can this order be cancelled?"** is only answered (`order_details` with `ask: cancel`), also while the switch is off.
- **Conflict:** status, payment, total, item changes and `updatedAt` must be those of the preview. They are compared when the button is
  pressed, and status, item changes and `updatedAt` again inside the write.
- **Stock:** `restoreStock` claims each product line before returning it, so it is returned once. **Payment:** not touched. Cash on
  Delivery is the only method and is collected on delivery, so a cancelled order has nothing to refund.
- **E-mail:** the one `order.cancelled` event, stored after the order was changed. n8n collects it and sends the existing e-mail. Its id
  follows from the order and the moment, so it cannot exist twice. The answer says "queued" until n8n reports a delivery.
- **Order of steps:** activity record `started` → order cancelled (one atomic write) → stock → event → activity record completed. If a step
  after the write fails, the card says "Please check this record" and names what is open; pressing again repeats nothing.
  Stock: "Retry restock" on the order page. Event: `automationCatchUp.js` rebuilds it from the order's history (48 hours).
- **Records:** `assistant.preview_created`, `assistant.cancel_order` (reason, status, stock and notification before and after) or
  `assistant.action_rejected`, and the order's own `order.status_changed`.
- **Undoing one:** not possible; a cancelled order is final. The order has to be placed again. A rollback of the code changes no order.

Tests: `tests/api/phaseY-assistant-cancel.test.mjs` (292 checks).

## Failure alerts (Phase 4A)

Confirmed actions that never got a result, were carried out only partly, or were stopped by a server error appear as alerts in
Admin → Automation → Needs attention → System, together with problems of notifications, n8n, backups and the server.

- Categories: `assistant`, `automation` (n8n), `notifications`, `backup`, `infrastructure`. Severities: critical, high, medium, low.
- Previews, expired or cancelled confirmations and changes refused by a rule never raise one. For that, a failed action's audit
  record has `details.cause`: `error` (server) or `refused` (rule). Records from before Phase 4A have no cause and raise nothing.
- Switch: `MONITORING_ENABLED` (default off), on the VM `sudo /opt/stitchly/scripts/set-monitoring.sh on|off`. It does not affect the
  assistant or the switches above. When off, nothing new is detected or e-mailed; existing alerts can be read and closed.
- Main thresholds: action without result 10 min, notification waiting 30 min, n8n silent 10 min, workflow failing 3 times in a row,
  backup 26 h, restore test 30 days, disk 85 % / 95 %.
- The admin gets one e-mail when a medium or worse alert first needs action, again only when it gets worse or comes back, and every 24 h
  while a high or critical one is neither closed nor acknowledged. Customers never get one, and the last 100 e-mails of the day stay theirs.
- The assistant's `close_alert` action and "open alerts" answer still cover order alerts only.

All signals, rules and settings: [MONITORING.md](MONITORING.md). Tests: `tests/api/phaseZ-monitoring.test.mjs`.

## Daily and weekly business reports (Phase 4B)

Not part of the chat: they are on Admin → Automation → Business reports, use the sales definitions above and contain no AI text. See
[BUSINESS-REPORTS.md](BUSINESS-REPORTS.md).

## Groundwork for sensitive changes (Phase 3A)

Used by the stock, status and price actions.

- **Exact numbers** (`numbers.js`). `numberWasSaid(5000, message)` is true only when the message contains exactly that one
  number: `5000`, `5,000`, `5k`, `5 hazar`, `Rs 5,000/-`. Two numbers, `50,00`, `5.5`, `sarhe 5 hazar`, `10%` or `by 500` are not
  clear, so the admin must be asked (`by 500` is clear for an increase or decrease: option `relative`). Pass the product name as `ignore`, because names contain numbers too.
- **Products with the same name** (`productTarget.js`). Never picks one of several: the admin chooses from name, category, price
  and stock, and the result is a product id. Inactive and deleted products are refused (inactive ones unless asked for).
- **Field-level checks** (`services/fieldVersions.js`). An action's `version()` should return the version of the field it changes,
  and its `run()` should pass `expected` to the service, which compares it inside the write:

  | Change | Compared | Service | Conflict |
  | --- | --- | --- | --- |
  | Stock | `stock` | `setProductStock` (`expectedStock`) | `STOCK_CHANGED` |
  | Price | `price`, `salePrice` | `setProductPrice` (`expected`) | `PRICE_CHANGED` |
  | Product on/off | `isActive` | `setProductStatus` (`expected`) | `PRODUCT_STATUS_CHANGED` |
  | Category on/off | own status and parent, categories above and below | `setCategoryStatus` (`expected`) | `CATEGORY_CHANGED` |

  For a category, its own fields are compared inside the write and the others immediately before it (MongoDB runs without
  transactions here).
- **Old product forms.** The product form sends the prices it was opened with (`expectedPrice`, `expectedSalePrice`). An untouched
  price is not written; a changed one is refused with a message when the price moved meanwhile. A page opened before this version
  sends neither: it can save everything except a different price (`PRICE_NOT_CONFIRMED`).

Tests: `tests/api/phaseU-assistant-safety.test.mjs` (180 checks). Full suite on 17 December 2026: 27 of 27 files, none failed.

## Test results (Phase 2, 15 December 2026)

The full suite: 25 of 25 files, 2,407 checks, none failed. Phase 2 adds `phaseS` with 249 checks; `phaseR` (Phase 1) keeps its
313, where the wording of refused requests and the meaning of "order confirm kar do" were updated. The page was checked in a
browser on desktop and phone sizes with a separate test database.
