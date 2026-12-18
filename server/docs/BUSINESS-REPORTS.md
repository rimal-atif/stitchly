# Daily and weekly business reports (Phase 4B)

Admin → Automation → **Business reports**. A daily report covers the last finished day, a weekly report the last finished week from
Monday to Sunday. Both are calculated from MongoDB by the server, stored, and e-mailed to `ALERT_EMAIL`. No AI is involved: the
short summary is built from the figures with fixed sentences.

Switch: `BUSINESS_REPORTS_ENABLED`, **off** unless it is `true`. While off nothing is made, scheduled or e-mailed; stored reports can
still be read. On the VM: `sudo /opt/stitchly/scripts/set-business-reports.sh on|off`.

## Periods

All days are Pakistan days (`Asia/Karachi`, UTC+5, no daylight saving time); MongoDB stores UTC. Every range is
`from <= date < to`:

| Report | Example | from (UTC) | to (UTC, excluded) |
| --- | --- | --- | --- |
| Daily | 25 Nov 2026 | 2026-11-24 19:00 | 2026-11-25 19:00 |
| Weekly | Monday 23 to Sunday 29 Nov 2026 | 2026-11-22 19:00 | 2026-11-29 19:00 |

A period that has not ended is refused everywhere. By hand, daily reports can be made for the last 92 days, weekly ones for 366 days.

## Formulas

Two dates are used and never mixed: orders **placed** count on the day of the order, **completed** sales on the day of delivery. The
definitions are those of the Admin Assistant (`ADMIN-ASSISTANT.md`, "Sales figures"), so both give the same numbers.

| Figure | Formula |
| --- | --- |
| Orders placed | number of orders with `createdAt` in the period, all statuses |
| Gross order value | sum of `totalAmount` of these orders, cancelled ones included |
| Net order value | gross minus the `totalAmount` of the cancelled ones. Ordered, **not** received. Equals the Assistant's "value of orders placed" |
| Average order value | net order value / orders that are not cancelled; N/A without any |
| Completed sales | number and `totalAmount` of Delivered orders with their delivery date in the period (`deliveredAt`, else the status history) |
| Revenue | the part of completed sales with payment status Paid |
| Delivered, not paid | the rest of completed sales |
| Cancelled / cancellation rate | cancelled orders among those placed in the period / orders placed |
| Cancelled in this period | orders whose cancellation date lies in the period, whenever they were placed (`cancelledAt`, else the status history) |
| Orders by status, payment status, payment method | orders placed in the period, number and `totalAmount` |
| Product units, value, orders | lines of orders placed in the period and not cancelled: sum of `quantity`, sum of `lineTotal`, number of different orders |
| Category units, value, orders, share | the same lines, grouped by the category the product has now; share = part of the value of all lines |
| New customers | customer accounts with `createdAt` in the period |
| Customers who ordered | different customers with an order in the period that is not cancelled |
| Returning | those of them with an earlier order that is not cancelled; the others are first orders |
| Stock | active products at the moment the report is made: out = 0, low = 1 to 5 (`LOW_STOCK_THRESHOLD`), available = more |
| Restock soon | products with high priority in Inventory insights (same rules and settings) |
| Failed notifications / e-mails | automation events created in the period with status failed / with a failed e-mail result |
| System alerts | Phase 4A alerts first detected in the period; critical and high ones open now |

- Order totals include delivery charges, product and category values do not.
- Money is added up inside MongoDB as whole paisa, so nothing is lost by rounding. Only the display is rounded, to whole rupees.
- Names and prices are the snapshots stored in the order. A deleted product keeps its name and is marked.
- A broken old value (missing, text, negative) counts as 0, the order still counts, and the report says how many there were.

**Weekly comparison** with the week before: previous, current, difference = current − previous, change = difference / previous in
percent with one decimal. N/A when the previous value is 0 or a rate does not exist. The previous week is calculated at the same moment
with the same formulas, not read from its stored report. More or less is never called good or bad.

## Making, storing, making again

- One document per type and period in `businessreports` (unique index `one_report_per_period`). Asking again returns the stored report.
- A calculation is claimed with one conditional write and saves only with its own token. Two requests at once give one report. An
  interrupted calculation can be taken over after 5 minutes.
- Stored: period, time, who asked, calculation version, figures, and separately the state of the calculation and of the e-mail.
- **Make again** (admin) calculates the order figures of the same period again; stock and alerts are as of now. The version before is
  always kept and can be opened. After an e-mail the admin has to confirm it. At most 10 earlier versions.
- A change of a formula must raise `calculationVersion` in `config/businessReports.js`. Old reports are not changed.

## Schedule

No new scheduler and no change in n8n: n8n's signed poll (`GET /api/automation/events/pending`, every 2 minutes) gets its answer, and
then the API checks, at most every 3.5 minutes, whether a report is due.

| Report | Due (Pakistan time) | Covers |
| --- | --- | --- |
| Daily | every day 08:00 | the day before |
| Weekly | Monday 08:00 | Monday to Sunday before |

The first check after that time makes it, normally within 4 minutes. If the server was down, the newest day and week are caught up;
older gaps can be filled by hand. Only reports that fall due **after** the switch was turned on are made: turning it on sends no
old news. A calculation that fails is tried again after 10 minutes, up to 5 times.

## E-mail

Directly from the API through Brevo to `ALERT_EMAIL`, never to a customer. "Sent" means Brevo accepted it, not that it is in the inbox.

- At most once: a report is claimed before it is sent. A refused e-mail is tried again after 30 minutes, 2 and 6 hours, then given up.
- If the answer is lost (time-out, server stopped while sending) it may have arrived. It is marked failed, "result unknown", and
  **never repeated by itself**. Check the inbox, then use "Send e-mail".
- Customers first: a report goes out only while more than 150 e-mails of the day are left after subtracting the customer notifications
  still waiting. If Brevo does not say how many are left, nothing is sent. It is asked again every 2 hours.
- At most 4 report e-mails a day, scheduled and by hand together.
- A daily report older than 24 hours, or a weekly one older than 72 hours after its due time, is not e-mailed any more.
- A report made by hand for an older period is not e-mailed by itself.

## Settings

| Setting | Default |
| --- | --- |
| `BUSINESS_REPORTS_ENABLED` | off |
| `BUSINESS_REPORTS_HOUR` | 8 (Pakistan time, 1 to 23) |
| `BUSINESS_REPORTS_EMAIL_RESERVE` | 150 |
| `BUSINESS_REPORTS_EMAIL_DAILY_LIMIT` | 4 |

`ALERT_EMAIL`, `ALERT_SENDER` and `BREVO_API_KEY` are shared with the failure alerts.

## API (admin login required)

Under `/api/admin/automation/reports`. `:period` is the day, or the Monday of the week.

| Request | Purpose |
| --- | --- |
| `GET /?type=&page=&limit=` | history and the next due times |
| `GET /:type/:period?version=` | one report |
| `POST /` `{ type, date }` | make one (201), or the existing one (200) |
| `POST /:type/:period/regenerate` `{ replaceSent? }` | make it again |
| `POST /:type/:period/send` | e-mail it now |

Making, remaking and sending: 10 requests in 10 minutes per admin, 409 while the switch is off. Every one is in the activity log.

## Limits of the data

- Refund amounts are not stored, so none are deducted. There are no guest orders.
- Statuses are those at the time of the report: an order placed yesterday can still be cancelled tomorrow. "Make again" shows that.
- Orders store no category. Moving a product to another category moves its past sales in new reports.
- Stock history is not stored. A report made later shows the stock of that moment.
- Delivered orders without any recorded delivery date cannot be given to a day. The report says how many there are.
- Monitoring figures begin with the day Phase 4A was switched on.

## Switching off, rollback, backup

1. `sudo /opt/stitchly/scripts/set-business-reports.sh off` stops everything new at once. Monitoring and customer e-mails are separate.
2. Code: `docker tag stitchly-api:pre-phase4b stitchly-api:latest`, then `docker compose up -d --no-deps api` in `/opt/stitchly`. The older version ignores the
   collection `businessreports` and the setting `business-reports`.
3. Reports are part of MongoDB and so of the daily backup (`scripts/backup.sh`, `scripts/restore-test.sh`).

## Code

`services/reports/`: `period.js`, `calculate.js`, `reportStore.js`, `present.js` (summary, views, e-mail), `delivery.js`, `schedule.js`. Model
`BusinessReport`. Page `client/src/components/admin/BusinessReports.jsx`. Tests: `tests/api/phaseZ-reports.test.mjs`.
