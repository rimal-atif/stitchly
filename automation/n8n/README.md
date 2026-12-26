# Stitchly n8n workflows

n8n sends Stitchly's e-mails and admin alerts and holds the prepared WhatsApp messaging. The Express API decides *what*
happened (it stores one event per registration, order, status change and stock alert); n8n decides *whether and how to
tell someone*, sends the message through Brevo, and reports the result back to the API.

```
Express API ── stores events ──► MongoDB
     ▲  ▲                                          ┌─► Email: … (5 workflows) ─┐
     │  └── signed "acknowledge / delivered" ◄──┐  │                           ▼
     │                                          Process event (router) ──► Admin alert: … (3) ──► Send email (Brevo) ──► inbox
     └── signed "events pending?" ── Event poller ─┘
                                    (every 2 minutes)          any workflow that fails ──► Error alert ──► admin
```

**None of these workflows uses AI.** They are scheduled, event-driven or rule-based. Stitchly's AI features (stylist,
support assistant, admin assistant) run in the Express API with Google Gemini, not in n8n.

- Exported from n8n **3.5.4** (the version in production). Use the same version to import them.
- The files hold no passwords, keys, e-mail addresses or customer data. Credentials are references by name; the values
  are entered in n8n.
- How the API side works (events, signatures, retries): [server/docs/EMAIL-AUTOMATION.md](../../server/docs/EMAIL-AUTOMATION.md).

## 1. Workflows

*Status* is the state on the project's own hosted n8n. Every file is exported as inactive, so importing starts nothing.

| Workflow name | Purpose | Trigger | Main integrations | Required credentials | Status |
|---|---|---|---|---|---|
| Stitchly - Event poller (schedule)<br>[event-poller.json](workflows/event-poller.json) | Collects new events from the API and passes each one to the router | Scheduled: every 2 minutes | Stitchly API | through *Signed API request* | Active |
| Stitchly - Process event (router)<br>[process-event-router.json](workflows/process-event-router.json) | Checks the event, drops duplicates, applies the send rules, picks the message workflow, acknowledges the event | Event-driven: called by the poller; rule-based | Stitchly API, data tables | through sub-workflows | Active |
| Stitchly - Signed API request<br>[signed-api-request.json](workflows/signed-api-request.json) | Signs one request to the API (HMAC-SHA256, time stamp, one-time number) | Called by other workflows | Stitchly API | Stitchly automation API (HMAC) | Active |
| Stitchly - Send email (Brevo)<br>[send-email-brevo.json](workflows/send-email-brevo.json) | The only place that sends e-mail: test/live mode, allowed recipients, duplicate protection, retries, delivery report | Called by other workflows; rule-based | Brevo, Stitchly API, data tables | Brevo account | Active |
| Stitchly - Email: Customer welcome<br>[email-customer-welcome.json](workflows/email-customer-welcome.json) | Welcome e-mail after registration | Event-driven: `customer.registered` | Brevo | through *Send email* | Active |
| Stitchly - Email: Order confirmation<br>[email-order-confirmation.json](workflows/email-order-confirmation.json) | "We received your order" with items and total | Event-driven: `order.created` | Brevo | through *Send email* | Active |
| Stitchly - Email: Order status update<br>[email-order-status-update.json](workflows/email-order-status-update.json) | Confirmed, preparing, shipped and delivered messages | Event-driven: `order.status_changed` | Brevo | through *Send email* | Active |
| Stitchly - Email: Order cancellation<br>[email-order-cancellation.json](workflows/email-order-cancellation.json) | Tells the customer that an order was cancelled | Event-driven: `order.cancelled` | Brevo | through *Send email* | Active |
| Stitchly - Email: Shipping update<br>[email-shipping-update.json](workflows/email-shipping-update.json) | New courier or tracking number | Event-driven: `order.shipping_updated` | Brevo | through *Send email* | Active |
| Stitchly - Admin alert: Low stock<br>[admin-alert-low-stock.json](workflows/admin-alert-low-stock.json) | Tells the shop owner that a product is running low | Event-driven: `inventory.low_stock` | Brevo | through *Send email* | Active |
| Stitchly - Admin alert: Out of stock<br>[admin-alert-out-of-stock.json](workflows/admin-alert-out-of-stock.json) | Tells the shop owner that a product is sold out | Event-driven: `inventory.out_of_stock` | Brevo | through *Send email* | Active |
| Stitchly - Admin alert: Recovery review<br>[admin-alert-recovery-review.json](workflows/admin-alert-recovery-review.json) | Events that are too old to e-mail a customer about go to the owner instead | Rule-based: called by the router | Brevo | through *Send email* | Active |
| Stitchly - Error alert (error workflow)<br>[error-alert.json](workflows/error-alert.json) | E-mails the admin when one of the workflows fails | n8n error trigger | Brevo | Brevo account | Active |
| Stitchly - WhatsApp: Inbound events (WAHA webhook)<br>[whatsapp-inbound-events.json](workflows/whatsapp-inbound-events.json) | Checks and logs WhatsApp session and message events; never stores message text | Event-driven: webhook | WAHA, data table | WAHA webhook HMAC (SHA-512) | Active |
| Stitchly - WhatsApp: Send message<br>[whatsapp-send-message.json](workflows/whatsapp-send-message.json) | Prepared WhatsApp sender. **Switched off**: `WHATSAPP_MODE=off` only logs, and `live` is refused in its code. No other live workflow calls it | Called by the test suite; rule-based | WAHA (mock), data tables | WAHA API key (X-Api-Key) | Active, sending off |
| Stitchly - WhatsApp: Mock WAHA (test only)<br>[whatsapp-mock-waha.json](workflows/whatsapp-mock-waha.json) | Stands in for WAHA in tests; never contacts WhatsApp | Event-driven: webhook | none | none | Active (test helper) |
| Stitchly - WhatsApp: Test suite (manual, mock only)<br>[whatsapp-test-suite.json](workflows/whatsapp-test-suite.json) | Runs 8 cases through the sender and the mock | Manual | Mock WAHA | WAHA API key (X-Api-Key) | Inactive (run by hand) |
| Stitchly - Brevo connection test<br>[brevo-connection-test.json](workflows/brevo-connection-test.json) | Checks the Brevo key and sends one test e-mail | Manual | Brevo | Brevo account | Inactive (run by hand) |
| Stitchly - Setup: Create data tables (run once)<br>[setup-data-tables.json](workflows/setup-data-tables.json) | Creates the three data tables and the default settings on a new n8n. Written for this repository; not part of the hosted n8n | Manual | data tables | none | Setup helper |

WhatsApp conversations with customers do not go through these workflows: they run WhatsApp → WAHA → Chatwoot → Express API
(see [deploy/azure/README.md](../../deploy/azure/README.md)).

## 2. Credentials and settings

| Credential / variable | Purpose | Where to configure | Required for |
|---|---|---|---|
| `Stitchly automation API (HMAC)` (type *Crypto*, field *HMAC Secret*) | Signs every request to the API | n8n → Credentials. Same value as `N8N_INBOUND_SECRET` | All e-mails and alerts |
| `Brevo account` (type *Brevo*, field *API Key*) | Sends e-mail | n8n → Credentials. Key from the Brevo dashboard → SMTP & API → API keys | All e-mails and alerts |
| `WAHA webhook HMAC (SHA-512)` (type *Crypto*, field *HMAC Secret*) | Verifies webhooks from WAHA | n8n → Credentials. Same value as `WAHA_WEBHOOK_HMAC_KEY` | Inbound WhatsApp log only |
| `WAHA API key (X-Api-Key)` (type *Header Auth*, name `X-Api-Key`) | Logs in to WAHA | n8n → Credentials. Same value as `WAHA_API_KEY_PLAIN` (any text when testing with the mock) | WhatsApp sender and its test suite |
| `N8N_INBOUND_SECRET` | Lets n8n use `/api/automation/*`. At least 32 characters | `server/.env` (Express API) | All e-mails and alerts |
| `CLIENT_URL` | Shop address used for the links in e-mails | `server/.env` | Links in customer e-mails |
| `N8N_ENCRYPTION_KEY`, `N8N_RUNNERS_AUTH_TOKEN` | Protect n8n's stored credentials and its code runners | `docker/.env` | Running n8n with Docker |
| `MODE` | `test`: customer e-mails only to the allowed addresses, others are held. `live`: send to real customers | n8n → Data tables → `stitchly_settings` | All customer e-mails |
| `TEST_ALLOWED_RECIPIENTS` | Addresses that may receive customer e-mails in test mode | `stitchly_settings` | Testing |
| `ADMIN_ALERT_EMAIL` | Receives stock, review and error alerts (also in test mode) | `stitchly_settings` | Admin alerts |
| `SENDER_EMAIL`, `SENDER_NAME` | Sender; the address must be verified in Brevo | `stitchly_settings` | All e-mails and alerts |
| `STITCHLY_API_BASE` | The API as seen from n8n, without `/api` | `stitchly_settings` | All e-mails and alerts |
| `AUTOMATION_START`, `RECOVERY_MAX_AGE_MINUTES`, `POLL_LIMIT` | Do not e-mail about old events; events per poll | `stitchly_settings` | Router and poller |
| `WHATSAPP_MODE`, `WAHA_API_BASE`, `WAHA_SESSION`, `WHATSAPP_TEST_URL` | WhatsApp sender. Leave `WHATSAPP_MODE` at `off`, or `test` for the mock | `stitchly_settings` | WhatsApp sender only |

Settings live in a data table, not in environment variables, because n8n runs with
`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`: a workflow cannot read `$env`, so it can never reveal the container's secrets.

## 3. Set up n8n on your computer

You need Docker and a running Stitchly API ([main README](../../README.md)). Nothing here touches the live system.

**1. Give the API and n8n a shared secret.** Create one and put it in `server/.env` as `N8N_INBOUND_SECRET`, then restart the API:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**2. Start n8n** (settings explained in [docker/README.md](../../docker/README.md)). From the `docker` folder:

```bash
cp .env.example .env            # fill in N8N_ENCRYPTION_KEY and N8N_RUNNERS_AUTH_TOKEN
docker compose -f compose.n8n.yaml up -d --wait
```

Open http://localhost:5678 and create the owner account (it exists only in your n8n).

**3. Import the credentials.** Copy `automation/n8n/n8n-credentials.example.json` to `automation/n8n/credentials.json` (ignored
by Git) and replace the placeholders. Leave the Brevo or WAHA placeholder if you do not have that account. Then, from `docker`:

```bash
docker compose -f compose.n8n.yaml exec n8n n8n import:credentials --input=/stitchly/credentials.json
```

Delete `credentials.json` afterwards: n8n keeps its own encrypted copy. (You can also create the credentials by hand; use
exactly the names in section 2.)

**4. Import the workflows.** This keeps their ids, which the workflows use to call each other:

```bash
docker compose -f compose.n8n.yaml exec n8n n8n import:workflow --separate --input=/stitchly/workflows
```

Git Bash on Windows changes paths that start with `/`: use PowerShell, or run `export MSYS_NO_PATHCONV=1` first.

*Without the command line:* in n8n choose **Import from file** for each file. n8n then gives each workflow a new id, so
open every *Execute workflow* node and select its workflow again, and update the ids in the router's code node and in the
*Error workflow* setting. The command above is much easier.

**5. Create the data tables.** In n8n open *Stitchly - Setup: Create data tables (run once)* and click **Execute workflow**.
Then open **Data tables → stitchly_settings** and set `ADMIN_ALERT_EMAIL`, `SENDER_EMAIL` and `TEST_ALLOWED_RECIPIENTS`.
Leave `MODE` at `test`.

**6. Publish the workflows** (a few minutes; or press **Publish** in each one):

```bash
docker compose -f compose.n8n.yaml exec n8n sh /stitchly/scripts/publish-workflows.sh
docker compose -f compose.n8n.yaml restart n8n
```

**7. Start the poller last:** open *Stitchly - Event poller (schedule)* and press **Publish**. To stop all e-mail at any
time, unpublish this one workflow; the API keeps the events until it runs again.

## 4. Webhook addresses

| Address (local) | Used by | Protection |
|---|---|---|
| `POST http://localhost:5678/webhook/waha-events` | WAHA → *WhatsApp: Inbound events* | HMAC-SHA512 signature; unsigned calls get 401 |
| `POST http://localhost:5678/webhook/waha-mock/api/sendText` | *WhatsApp: Send message* in test mode → *Mock WAHA* | Test only; contacts nothing |

In production the first address is reachable only inside the private Docker network. E-mail needs no webhook: n8n asks the
API for new events, so n8n never has to be public. (The API can also push events to an n8n webhook through
`N8N_WEBHOOK_BASE_URL`. This is optional, it is not used, and no exported workflow listens for it.)

## 5. Test it

| Test | How | Expected | Needs |
|---|---|---|---|
| Files | `npm run check:workflows` in the project root | `No problems found` | nothing |
| Whole e-mail path without sending | `MODE=test`, `TEST_ALLOWED_RECIPIENTS` empty; register a customer in the shop; wait up to 2 minutes | A row in `stitchly_event_log` with status `held`, and no e-mail is sent | API only |
| Real test e-mail | Your address in `TEST_ALLOWED_RECIPIENTS`; register with it | The welcome e-mail arrives | Brevo |
| Brevo key | Put your verified sender and your own inbox into *Brevo connection test* and execute it | One test e-mail | Brevo |
| WhatsApp sender | `WHATSAPP_MODE=test`; execute *WhatsApp: Test suite* | 8 results: 2 simulated sends (one after retries), 1 duplicate skipped, 2 failures reported, 3 invalid messages refused | nothing (mock) |
| Webhook protection | `curl -i -X POST http://localhost:5678/webhook/waha-events -H "Content-Type: application/json" -d "{}"` | 401 | nothing |

**External services:** Brevo (free account) for every real e-mail; WAHA with a linked phone only for the inbound WhatsApp
log. Google Gemini and Chatwoot are used by the API, not by these workflows.

## 6. Keep the exports up to date

After changing a workflow in n8n, export it, remove what n8n adds (owner, project, version data) and check the result:

```bash
npm run check:workflows
```

The check fails on invalid JSON, missing connections or sub-workflows, undocumented credentials, personal e-mail
addresses and anything that looks like a key. Never commit `credentials.json` or an n8n database file.
