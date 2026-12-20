# Phase 4 — AI customer support with human handover

## What already existed (inspected before building)
- **AI Boutique Assistant** (`services/assistantService.js`): MongoDB retrieval first (budget, size, colour, fabric,
  type, occasion, season, sale), Gemini only words the answer from short refs (`P1…`), every price in the answer is
  checked against the database, sold-out items are never offered, catalogue fallback when Gemini fails.
- **Gemini** (`services/stylistAI.js`, `services/aiJson.js`): server-only `GEMINI_API_KEY`, free-tier model
  allow-list (no paid fallback), timeouts, key-scrubbed logging. Shared by the Stylist, Assistant, descriptions.
- **Orders** (`models/Order.js`): `orderNumber` (`STL-YYMMDD-XXXXX`), `customer`, `orderStatus`, `statusHistory`,
  `shipping { courier, trackingNumber }`, `deliveredAt`, `cancelledAt`. JWT auth (`protect` / `optionalAuth`).
- **Chatwoot v4.20.3**: account 1, website inbox 1 (the Contact Us chat and form), team "stitchly support", label
  `ai-handover`. Findings that shape the design:
  - The Application API cannot post *customer* (incoming) messages into a website inbox, only into API inboxes.
    The website inbox's own **widget API** (`/api/v1/widget/*`, website token + per-contact `X-Auth-Token`) can.
  - Webhooks are signed: `X-Chatwoot-Signature: sha256=HMAC_SHA256(secret, "<X-Chatwoot-Timestamp>.<body>")`.
    Chatwoot refuses private-network webhook URLs (SSRF guard), so the webhook goes to the public site URL.
    Chatwoot v4 only *delivers* account-type webhooks (inbox-type ones are stored but never sent), so the webhook is
    account-wide and the API ignores every conversation it did not start and every other inbox.
  - Agent-bot tokens may create conversation messages, assignments and labels. Assignments made by the bot (not
    by the agent themself) trigger Chatwoot's own "conversation assigned" notification/email to the agent.
- **n8n**: live email workflows + poller. Not needed here: Chatwoot already notifies the assigned agent (in-app
  and by email through Brevo SMTP), so no n8n workflow or event type is added and the email system is untouched.

## Design
One assistant, one panel: the existing "Ask Stitchly" panel becomes the support chat. It is the only
floating chat: direct human chat is on the Contact Us page (since 2026-12-15; before that, a Chatwoot bubble).

> Since 2026-12-16 every chat is copied to Chatwoot from its first message, into its own inbox "Stitchly AI Chatbot".
> The widget API is now used only by the Contact Us form.

```
browser ──/api/support/*──► Express ──► assistantService / orders / cart          [ai_active]
                                  └──► supportSyncService ──► Chatwoot conversation  [always, in the background]
Chatwoot ──signed webhook──► /api/support/chatwoot/webhook ──► SupportMessage (agent reply) ──► browser polls
```

- `models/SupportSession.js`, `models/SupportMessage.js` — server-side conversation + state
  (`ai_active → handover_requested → human_active → resolved → ai_active`), 90-day TTL.
- `services/supportOrderService.js` — order intent + read-only answers for `req.user` only; never Gemini.
- `services/supportSyncService.js` — the copy in Chatwoot: order, retries, no duplicates, handover, return to the AI.
- `services/chatwootService.js` — all Chatwoot HTTP calls (chat inbox client API for contacts and conversations, bot token for
  messages, notes, assignment and labels, widget API for the Contact Us form) + webhook signature check.
- `services/supportService.js` — session token, routing by state, handover, webhook handling.
- `controllers/supportController.js`, `routes/supportRoutes.js` — `GET /session`, `POST /messages`,
  `POST /handover`, `POST /chatwoot/webhook`.
- Client: `BoutiqueAssistant.jsx` reads the conversation from the server, polls only while a human is involved.

## Rules enforced in code
- One chat = one Chatwoot conversation, before, during and after a handover. Each message carries a reference
  (`stitchly_ref`); after an unclear failure Chatwoot is asked whether it already has it before it is sent again.
- The customer never waits for Chatwoot while the AI answers. Failed copies are retried every minute.
- Not copied: status notices, answers to the address and phone questions, card-like numbers, passwords; phone numbers
  and saved addresses are hidden while the AI answers. What is written to a person arrives unchanged.
- Guests appear as "Website visitor XXXX", without an e-mail address. Logged-in customers are matched to their account.
- AI replies only in `ai_active`; in `handover_requested`/`human_active` it is silent. An agent who replies in an
  `ai_active` chat takes it over: the AI stops and anything it was collecting (order, cart question) is dropped.
- Agent replies are accepted only from signed webhooks, only `outgoing`, non-private, from a human user, for a
  conversation linked to a session; deduplicated by Chatwoot message id and delivery id (no loops, no repeats).
- Resolution in Chatwoot → `resolved`; the AI resumes only on the customer's next message after that.
- Order answers: logged-in customer only, `Order.find({ customer: req.user._id })`, order numbers matched only
  inside that list (an unknown or foreign number gets the same "not found on your account" answer).
- Chatwoot down: the customer's messages are stored and re-sent automatically every minute.

## The same assistant on WhatsApp (2026-12-16)
- `services/whatsappService.js` takes signed Chatwoot events of the WhatsApp inbox, asks `supportService.aiReply` (the website's
  engine) and posts the answer into the same conversation; WAHA delivers it. Stitchly never calls WAHA.
- `services/whatsappText.js` writes cards and buttons as text. "1", YES and NO stand for the action the website's button
  sends (kept on the session), so every version, stock and price check is the same.
- `services/whatsappAccountService.js` connects a chat to an account with a one-time code (10 minutes, stored hashed, ends
  after 30 days). Account phone numbers are not verified, so nothing is ever matched by number.
- One session per Chatwoot conversation (`tokenHash` "whatsapp:<id>", which no browser token can match). A message is stored
  once (unique Chatwoot id) and answered at most once; one worker per chat.
- Right before sending: still `ai_active`? not sent before? no newer agent reply? Otherwise the answer is dropped. Only the
  result of something already done (order placed, order or cart changed) is always delivered.
- An order needs a clear "yes" ("ok" or "thanks" is not one), not a sentence containing one, and one written after the
  summary was sent.
- A message that WAHA would run as a command (`wa/…`) can never be sent.
- Delivery details are in the WhatsApp conversation itself, so agents can see them there (unlike in the copied website chats).
- Tests: `tests/api/phaseT-whatsapp-ai.test.mjs`.

### Context and complete orders in the chat (2026-12-20)
- MongoDB decides what is available, not the AI. `assistantService.findProducts` returns available / sold_out / none_active /
  not_found; an AI answer that contradicts it is replaced by the catalogue answer. Seasons, "warm", "sardi" and category names
  all lead to the same search. If the catalogue cannot be read, the customer is told that availability can't be checked.
- `SupportSession.memory` keeps the last search and its result, the stored messages keep what was shown, `checkout` keeps the
  order. Nothing is kept only in memory, so a restart changes nothing. "Are you sure?" repeats the search and corrects an
  earlier wrong answer.
- `services/whatsappProductService.js` answers "the second one", "in black?", "its price?" from MongoDB without the AI.
- Ordering needs no account and no cart: product, options, name, phone, address, city, e-mail, summary, YES. It ends in the
  same `placeDirectOrder` and `order.created` event as the website. A connected account's saved address is offered first.
- A customer without an account gets a guest record (`User.guest`) for this one Chatwoot contact: an internal login address
  nobody can use, the given address in `contactEmail`. It is never matched to an account by phone or e-mail. Connecting an
  account with the website code moves the guest orders there.
- One order per confirmation: an atomic claim with the summary's version (valid 30 minutes). If the answer of the order service
  is lost or the server restarts, the order is looked up before anything is tried again.
- Saving the address: after a new address and before the summary the customer is asked once whether to keep it (stored in the
  draft as `saveChoice` + `saveFor`, so a restart loses nothing). Connected account: YES writes name, phone and address to the
  profile through `customerProfileService.updateProfile`, the same code as the account page; there is one saved address, so a
  second one replaces it, and the customer is shown the old one first. If the profile changed meanwhile, it is asked again.
  Guest: YES keeps it on the guest record only (`address` + `savedContact`, 30 days). NO, or going on with the order, saves
  nothing. Saving never confirms an order; orders keep their own copy of the address.
- Messages with delivery details are marked `personal` and never sent to the AI.
- Product photos are not sent (text with a link to the product page).
- Tests: `tests/api/phaseZ-whatsapp-orders.test.mjs` (its own throwaway database).
