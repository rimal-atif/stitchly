# Admin Assistant (read-only chat)

`/admin/assistant` answers an administrator's questions about the shop's own data, in English or Roman Urdu. It is separate
from the customer chat: its own routes, models, history and rate limit.

## How a question is answered

1. `POST /api/admin/assistant/messages` (admin only, rate limited, 500 characters at most).
2. Gemini gets the question, with e-mail addresses, phone numbers and secrets removed, and returns only **which lookups** to
   run. A suggested question, or a question while Gemini is unavailable, is understood by fixed keyword rules instead.
3. `services/adminAssistant/registry.js` checks the tool name against a fixed list, the arguments against that tool's
   description and the admin role. One unknown tool name rejects the whole plan.
4. The lookups read MongoDB through the existing services, and the server writes the answer from what they return.

Gemini never receives a record or a figure, and no text it writes is shown. There is no lookup that changes anything.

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

`ADMIN_ASSISTANT_RATE_LIMIT`, `ADMIN_ASSISTANT_RATE_WINDOW_MINUTES` and `ADMIN_ASSISTANT_RETENTION_DAYS` (see `.env.example`)
are optional. Conversations belong to one admin and are removed automatically after the retention time.

## Adding a lookup

Add it to a file in `services/adminAssistant/tools/` with its argument rules. It must only read: the test
`tests/api/phaseR-admin-assistant.test.mjs` runs every lookup, records the commands that reach MongoDB and fails on any write.
