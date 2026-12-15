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

```
browser ──/api/support/*──► Express ──► assistantService (products, Gemini)      [ai_active]
                                  ├──► supportOrderService (orders, no Gemini)     [ai_active, logged in]
                                  └──► chatwootService ──widget API──► Chatwoot   [handover_requested / human_active]
Chatwoot ──signed webhook──► /api/support/chatwoot/webhook ──► SupportMessage (agent reply) ──► browser polls
```

- `models/SupportSession.js`, `models/SupportMessage.js` — server-side conversation + state
  (`ai_active → handover_requested → human_active → resolved → ai_active`), 90-day TTL.
- `services/supportOrderService.js` — order intent + read-only answers for `req.user` only; never Gemini.
- `services/chatwootService.js` — all Chatwoot HTTP calls (widget API for the customer side, bot token for the
  private transcript note, team/agent assignment and labels) + webhook signature check.
- `services/supportService.js` — session token, routing by state, handover, webhook handling, outage queue.
- `controllers/supportController.js`, `routes/supportRoutes.js` — `GET /session`, `POST /messages`,
  `POST /handover`, `POST /chatwoot/webhook`.
- Client: `BoutiqueAssistant.jsx` reads the conversation from the server, polls only while a human is involved.

## Rules enforced in code
- AI replies only in `ai_active`; in `handover_requested`/`human_active` customer messages go to Chatwoot only.
- Agent replies are accepted only from signed webhooks, only `outgoing`, non-private, from a human user, for a
  conversation linked to a session; deduplicated by Chatwoot message id and delivery id (no loops, no repeats).
- Resolution in Chatwoot → `resolved`; the AI resumes only on the customer's next message after that.
- Order answers: logged-in customer only, `Order.find({ customer: req.user._id })`, order numbers matched only
  inside that list (an unknown or foreign number gets the same "not found on your account" answer).
- Chatwoot down: the customer's messages are stored and re-sent automatically every minute.
