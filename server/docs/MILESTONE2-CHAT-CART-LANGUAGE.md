# AI Shopping Agent — Milestone 2: AI cart management + Roman Urdu understanding

Customers can manage their **real Stitchly shopping cart** in the existing "Ask Stitchly" Boutique Assistant. It
is not a new chatbot and not a second cart. They can write in English, informal Roman Urdu, a mix of both, or
basic Urdu script, and the assistant answers in their language. The chat and the website bag are the same
`Cart` document: a change made in one appears in the other at once.

## What a customer can do

| Need | Examples (all tested) | What happens |
|---|---|---|
| Add | "Add this suit to my cart", "Ye dress cart mein add kar do", "Mujhe ye wala pasand hai, cart mein daal do", "Ye suit add krdo", "Do black suits add kar do", "Add the second recommended product", **Add to cart** button | The product is resolved on the server (page being viewed, cards shown earlier, or a catalogue search). Only the missing size/colour is asked. Then it is added through `cartService.addCartItem` with the live price and stock, and the reply confirms it. |
| Remove | "Remove the black dress", "Ye wala hata do", "Cart se second item delete kar do", "Mujhe ab ye suit nahi chahiye", "Black wala remove krdo" | If exactly one line matches, it is removed and the reply says what was removed. If several match ("the black one"), the customer is asked which one. |
| Quantity | "Make quantity 2", "Do pieces kar do", "Quantity barha do", "Sirf ek rakhna", "Iski quantity 3 kar do", +/− buttons | The quantity is set or changed (+1/−1). Never above stock (shared by all sizes/colours of the product) or above 10. A refusal says the limit and changes nothing. |
| Size / colour | "Size medium krdo", "Change the size to L", "Iska colour maroon kar do" | The variant is changed. An unavailable choice shows the product's real options and is never substituted silently. If the new choice matches another line, the two lines are merged. |
| View / total | "Show my cart", "Mere cart mein kya kya hai?", "Cart ka total batao", "Mera total kitna ban raha hai?", "How much do I need to pay?" | A cart card with image, name, size/colour, quantity, unit price, line total, subtotal, delivery and total, all from `buildCartView` (MongoDB). The card has +/−/Remove, "View bag" and "Go to checkout". |
| Delivery | "Delivery charges kitne hain?" | Answered from `config/orders.js`: Rs 250, free from Rs 10,000. |
| Clear | "Cart khali kar do", "Empty my cart" | **Always asks first.** Only "Yes" / the confirmation button of the current question clears it. |
| Outfit on a budget | "Mujhe wedding ke liye 20 hazar ke andar complete outfit bana do", "15 hazar sy kam mein outfit bna do" | Uses the existing AI Stylist (`recommendOutfits`, same shortlist and validation). If Gemini is unavailable, a catalogue outfit is built from the same shortlist. The card shows the breakdown, total and budget left. **Nothing is added** until the customer says yes, picks size/colour per piece, and approves a final summary. Then all pieces are added together, or none are. |
| Not now | "Order abhi nahi karna" | No checkout is started. An order draft still being collected is dropped. Nothing is ordered. |
| Recommendations | "Sasta wala suggest kro", "Koi aur dikhao", "Mujhe ye pasand nahi aya", "Ye available hai?", "Is outfit ke sath matching accessories suggest karo" | Answered by the Boutique Assistant. "Cheaper" means below the cheapest piece just shown. "Another" and "dislike" repeat the same search without the pieces already shown. **Never changes the cart.** |
| Interest | "Ye acha hai", "Mujhe ye wala pasand hai" | "Ye acha hai" changes nothing. "Pasand hai" offers to add (**Add to cart** / Not now), and adds only after a yes. |

Placing an order is unchanged: Milestone 1's single-product chat checkout ("I want to order this", "Ye order kar
do"), with its explicit summary confirmation. For the whole cart, the assistant links to the website checkout.

## Language understanding

`services/supportLanguage.js` handles language detection and parsing:

1. **Detection**: `detectLanguage` returns `en`, `roman_ur` or `ur`. Urdu script is detected by its characters. Roman Urdu is detected by common Roman Urdu words such as mujhe/krdo/chahiye/nahi/hazar/dikhao. The conversation remembers the language (`SupportSession.lang`), so a neutral reply like "M" or "2" keeps it.
2. **Normalisation (parsing only)**: `normalize` rewrites Roman Urdu or Urdu into the English keywords the existing parsers already understand:
   - verbs: "daal do" → add, "hata do / nikal do / delete kar do" → remove, "dikhao" → show, "barha do" → increase
   - quantities and amounts: "do pieces" → two pieces, "20 hazar ke andar / 15 hazar sy kam / 10k tak" → under 20 thousand
   - replies: "haan / ji / theek hai" → yes; "nahi, rehny do" → no cancel; "abhi nahi" → not now
   - pointing and ordering words: "ye / isko / iski" → this; "wala" → one; "dusra" → second
   - spelling variants: krdo/kardo/kar do, chahiye/chaheye, nhi/nahi/nai, mjhe/mujhe, sy/se
   
   It is ordered, rule-based, and reads meaning, not exact commands. The customer's own words are stored and shown; English messages are parsed exactly as typed.
3. **Gemini**: the Boutique Assistant prompt now says to answer in the customer's language (simple, informal Roman Urdu for Roman Urdu; never formal Urdu). For anything the rules do not recognise, Gemini returns a structured intent: `add_to_cart`, `remove_from_cart`, `update_quantity`, `update_variant`, `view_cart`, `calculate_cart_total`, `create_outfit` or `recommend_products`, plus optional `productRef`, `quantity`, `size` and `colour`. This is only a hint:
   - the product must be one of the refs given in that request
   - the cart service validates everything again
   - Gemini is told it cannot change the cart and must never say it did
4. **Server replies**: cart steps and Milestone 1 ordering steps use English or simple Roman Urdu templates (`say()`). Urdu-script customers get Roman Urdu templates; Gemini's free-text answers can be in Urdu script.

Intent names used in code:
- rule intents: `add`, `remove`, `quantity`, `variant`, `view`, `clear`, `outfit`, `delivery`, `not_now`, `interest`, `checkout_cart`, `cart_update_vague`
- confirm/cancel: `cart_confirm` / `cart_cancel` buttons, or yes/no on an open question

## Architecture

```
Browser (BoutiqueAssistant + AssistantCart cards)
   │ POST /api/support/messages { text, clientId, productId?, action? }   JWT → req.user (customers only)
   ▼
supportService.aiReply
   wantsHuman → language (detect + normalize) → supportCartService.handleCartTurn
   → Milestone 1 handleCheckoutTurn → delivery charges → policy/order rules
   → Boutique Assistant (Gemini) → Gemini cart intent → handleCartTurn
   ▼
supportCartService ── cartService (addCartItem / addCartItems / setCartItemQuantity /
                                   changeCartItemVariant / removeCartItem / clearCartItems / buildCartView)
                                   ▲
website /api/cart (cartController) ┘   same functions, same rules, same messages and status codes
```

- **One cart, one rule set.** The cart rules moved from `cartController` into `cartService`: visible product, size/colour validation, stock shared across variants, max 10 per line, latest selling price. The website controller and the chat both call these functions. The website's responses are unchanged (same messages, status codes and error shape; internal error codes are stripped).
- **Concurrent updates.** `Cart` uses Mongoose optimistic concurrency (`__v`). Changes retry on a version conflict, and a new cart created concurrently is caught by the unique index, so simultaneous website and chat changes are never lost. The order service's cart clear bumps `__v` too.
- **Website ↔ chat sync.** A chat reply that changed the cart carries `cartChanged: true`, and the client invalidates the website cart query (`['customer', userId, 'cart']`). Every chat answer reads the cart fresh from MongoDB, so website changes always appear in the chat.

## Security and confirmations

- **Identity**: only the JWT user. A customer id in a message is never used, guests have no cart, and admins are treated as guests. A chat session belongs to its login (403 otherwise). Customer B cannot read or touch A's cart; tested.
- **Server values only**: products, prices, stock, options and totals are re-read from MongoDB for every step. Button values only name a choice: a size, a quantity, a card version, an index in the last cart card, or a product id that is re-checked. Cart line ids are never sent to the browser.
- **Pending actions** are stored in `SupportSession.cartAction` with these fields: kind, the exact thing to do, version, 15-minute expiry, and language. Rules:
  - A clear single add/remove/update runs once validated, and the reply says what was done.
  - An ambiguous reference asks which one.
  - Clearing the cart and adding a complete outfit always ask first.
  - "Haan" only answers the open question of *this* conversation. With nothing pending it does nothing; for an expired action it says it expired and does nothing; in another conversation it does not reach this one.
  - A confirmation button must name the current version.
  - A new request replaces an unanswered one.
- **No double execution**: every answer to a pending action first claims it atomically (`open → running`, by version). Cart-card buttons claim their card snapshot atomically. Each customer message is answered once (`SupportMessage.answeringAt`; a concurrent duplicate gets the stored answer). A double click, two tabs or a retried request cannot apply a change twice.
- **Product changes while pending**: a product that was deactivated, sold out or changed price is caught at the moment of execution:
  - a deactivated product → "no longer available"
  - a sold-out product → "sold out"
  - a price change → the live price is used
  - an outfit whose prices changed since it was shown is not added; the updated summary is shown instead
- **Failures**: a database/cart error gives an honest "couldn't update your cart — nothing was changed". If Gemini times out, the rules still work and the assistant falls back to the catalogue; the stylist falls back to a catalogue outfit with a notice.
- **Human handover**: requesting a person closes any pending cart action (`endedReason: 'handover'`) and, as in Milestone 1, any order draft. Nothing pending can be applied later.

## API / data changes (additive, no migration)

| Area | Change |
|---|---|
| `models/Cart.js` | `optimisticConcurrency: true` (uses the existing `__v`; no data change) |
| `models/SupportSession.js` | `cartAction`, `cartSnapshot` (Mixed), `cartFocus`, `focus` ('', checkout, cart), `lang` (en, roman_ur), all with defaults |
| `models/SupportMessage.js` | `cart` (card shown), `cartChanged`, `answeringAt` (hidden) |
| `config/support.js` | `CART_ACTIONS`: cart_add_product, cart_size, cart_color, cart_qty, cart_pick, cart_confirm, cart_cancel, cart_continue, cart_remove, cart_inc, cart_dec, cart_view; values validated by type |
| `GET /api/support/session` and message responses | messages may carry `cart` and `cartChanged`; the session carries `cartAction: { version }` while a question is open |
| `/api/cart` | unchanged contract |

Existing documents need no migration: the new fields default to empty, and old sessions/messages work as before.

## Frontend

- `components/store/AssistantCart.jsx` (new) renders these steps:
  - `cart`: lines with images, size/colour, qty, unit price, line total and highlight of the changed line; +/−/Remove; subtotal, delivery, total; View bag / Go to checkout
  - `size` / `color` / `quantity` choices
  - `pick` (which item?)
  - `interest` (Add to cart / Not now)
  - `confirm_clear`
  - `outfit` / `outfit_final` (breakdown, total, budget left, Add complete outfit / No thanks)
  - `checkout_link`, `login`
- `BoutiqueAssistant.jsx`: an **Add to cart** button next to "Order this" on the newest product cards. Only the newest cart card is live; a question card is live only while it is the open action on the server. Cart changes refresh the website bag.
- Styles are in `styles/assistant.css` (`.assistant-cart*`), with the same brown/mocha/beige/cream palette. They are responsive (≤380 px stacks the buttons), have visible focus outlines and aria labels, and preserve chat history.

## Tests

`tests/api/phaseG-chat-cart.test.mjs` has three parts:
- **Part A**: language detection, normalisation, intents and quantities for every phrase in the brief, with spelling variants and English/Roman Urdu/mixed messages.
- **Part B** (over HTTP on a second API copy, port 5071): every cart operation in Roman Urdu and English, website/chat consistency, duplicates and simultaneous updates, other customers, invalid input, product changes while pending, outfits, Milestone 1 ordering alongside the cart, and switching conversations.
- **Part C** (in-process): Gemini and stylist timeouts, a cart database failure, a Gemini intent with an unknown ref, a handover during a pending clear, and cheaper/another/dislike recommendations.

The test data ("PG …" products, "@pg.test" customers) is removed by exact ids. Real products, orders, users and carts are fingerprinted before and after.

## Production deployment and verification (2026-12-13)

- **Commit and tests:** milestone commit `012f839` on `deploy/production`, authored by Bisma Aslam and pushed by the verified `bismaaslam655` account (write access).
  - Local: phaseG 171/171; full regression 13/13 files, 1,218 checks, 0 failures; client build OK.
- **Before deploying:** health OK and a fresh verified backup `/var/backups/stitchly/20261213T202519Z` (all 9 checksums OK, Mongo archive gzip-tested). Manual copies (.env, compose, Caddyfiles, server.tgz, web.tgz) are in `/var/backups/stitchly-manual/pre-milestone2`.
- **Database:** no migration. All production carts already had `__v`; the new session/message fields default to empty.
- **Deploy:** only the `api` container was rebuilt and recreated (`--no-deps`); the web bundle was rsynced. No other container was restarted.
- **Live smoke test** (temporary "ZZ M2 Smoke" products and one controlled customer): **24/24 passed**. It covered:
  - Roman Urdu add → size → colour → real cart, with the backend total in Roman Urdu
  - quantity change; an over-stock refusal; a size change; an unavailable size
  - a website add showing up in the chat (same total); total and delivery charges; removal
  - "Ye acha hai" and "haan" with nothing pending changing nothing
  - clearing the cart with a confirmation that was then cancelled
  - a Gemini stylist outfit within budget (2 pieces, Rs 13,838) with nothing added
  - Gemini answering "Sasta wala suggest kro" in Roman Urdu
  - the Milestone 1 "Ye order kar do" flow, then cancelled (no order)
  - a guest asked to log in
- **Browser check as a guest:** "Add to cart" next to "Order this" on the product cards; Gemini replied in Roman Urdu; the guest got the login card.
- **Integrations:** n8n 16 active workflows, poller 30/30 successful; `MODE=live`, `WHATSAPP_MODE=off`; Chatwoot widget 200; no Brevo email to the smoke address; health OK.
- **Clean-up by exact ids:** 2 products, 1 category, 1 customer, 1 cart, 3 chat sessions (46 messages), 0 automation events.
  - Customer e-mails were avoided: the smoke customer's `createdAt` was backdated immediately, outside the automation catch-up window (48 h, records older than 60 s), so no welcome e-mail was rebuilt.
  - No order, no Chatwoot conversation and no e-mail was created.
- **Rollback:** restore `server.tgz` / `web.tgz` from `pre-milestone2`, then `docker compose build api && docker compose up -d --no-deps api`. The data needs no rollback because the changes are additive.

## Limitations

- Placing an order for the **whole cart** in the chat is not part of this milestone. The chat links to the website checkout, and single-product chat ordering (Milestone 1) is unchanged.
- Urdu script is understood (common words plus Gemini). Server-written step messages answer Urdu-script customers in Roman Urdu; Gemini's free answers can be in Urdu script.
- The rules cover the common phrasing. Unusual phrasing relies on Gemini's intent, which needs the Gemini free tier to be available (it sometimes returns 503). Without it, the assistant answers from the catalogue and asks the customer to rephrase.
- Guests: as on the website, there is no server-side guest cart. The chat asks guests to log in.
- Outfit building uses the Stylist's required fields with defaults inferred from the message: occasion (otherwise Other), weather (otherwise Moderate), and style (from the occasion).
