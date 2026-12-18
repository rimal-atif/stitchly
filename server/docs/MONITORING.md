# Failure alerts and automation health (Phase 4A)

Stitchly looks for failed or stuck automation and raises **system alerts** in Admin → Automation → Needs attention → System.
It only watches: it never restarts, retries, restores or repairs anything, and never writes to customers.

Switch: `MONITORING_ENABLED`, **off** unless it is `true`. While off nothing is detected, stored or e-mailed; existing alerts can still
be read and closed. On the VM: `sudo /opt/stitchly/scripts/set-monitoring.sh on|off`.

## Two triggers, no new scheduler

| Trigger | Every | Checks |
|---|---|---|
| n8n's poll `GET /api/automation/events/pending` | 2 min (checks at most every 4) | Stitchly's own records: assistant actions, notification events, and whether the VM's health check still reports |
| VM cron `scripts/health.sh` → `POST /api/automation/monitoring/report` | 5 min | containers, API, databases, disk, certificate, backups, n8n workflows, and whether n8n still polls |

Each trigger notices when the other one stops. `health.sh` sends its report from inside the `api` container
(`server/scripts/sendHostReport.js`), signed like every n8n request (`N8N_INBOUND_SECRET`, timestamp, nonce). Caddy answers 404 for
`/api/automation/*`, so the endpoint cannot be reached from the internet. The report has codes and numbers only, no free text.

**If the API or MongoDB is down**, no alert can be stored. Then `health.sh` e-mails the admin itself, exactly as it did before Phase 4A,
and the outage is added to the alert history when the API is back (if it lasted 8 minutes or more). If the whole VM is down, only the
Azure availability alert can tell.

## Signals

One source per signal. "Clears" is when the alert closes by itself.

| Signal | Source of truth | Raised when | Severity | Against false alarms | Clears |
|---|---|---|---|---|---|
| `assistant.unfinished` | `auditlogs`, outcome `started` | no result 10 min after Confirm Action | High | previews, expired, cancelled and refused confirmations never have such a record | the record gets a result |
| `assistant.incomplete` | `auditlogs`, result `unverified` | a change was made but a step after it failed | High | same | a cancelled order's stock and e-mail event are complete; otherwise an admin closes it |
| `assistant.failed` | `auditlogs`, cause `error` | a server error stopped a confirmed action | Medium | refusals by a business rule are cause `refused` | an admin closes it |
| `notifications.stuck` | `automationevents` not final | waiting more than 30 min (normal: under 4) | Medium, High from 2 h | time before n8n resumed polling is not counted | nothing waits that long |
| `notifications.retrying` | `automationevents.attempts` | 3 or more attempts, not yet 30 min old | Medium | one or two attempts are normal | confirmed, or it becomes stuck or failed |
| `notifications.failed` | `automationevents`, status `failed` | given up after 10 attempts; one alert per type and day | High, stock alerts Medium | only final failures | all were confirmed late |
| `notifications.email_failed` | `deliveries.email` reported by n8n | reported failed although the workflow finished | Medium | only a reported failure | a later report says sent |
| `n8n.poller` | time of the last signed poll | none for 10 min | High, Critical from 30 min | counted from the API's start at the earliest; not raised when the n8n container itself is down | it polls again |
| `n8n.workflow_disabled` | n8n's database, `active` | a required workflow is off | High; Critical for poller, router, sender, signed request | two reports in a row | active again |
| `n8n.workflow_failing` | n8n's database, executions | the last 3 or more finished runs all failed | High | **no runs is never a problem**; one success ends it | the newest run succeeded |
| `backup.overdue` | complete folders in `/var/backups/stitchly` | newest good backup older than 26 h | High, Critical from 52 h or none at all | the daily backup is at 21:15 UTC | a new good backup |
| `backup.failed` | newest folder, its `SHA256SUMS` and `backup.log` | unfinished after 45 min, a file missing, a checksum wrong, or not copied to Blob | High | a running backup is ignored; checksums are read once per backup | a newer good backup |
| `backup.restore_test` | marker of `scripts/restore-test.sh` | no successful restore test for 30 days | Low | a backup is **not** proof that it can be restored, so this is separate | a restore test succeeds |
| `host.silent` | time of the last report | none for 20 min | High | counted from the API's start at the earliest | it reports again |
| `infra.*` | `health.sh` | container down, restarted or near its memory limit, API not public, PostgreSQL, Redis, WAHA, Chatwoot, certificate under 14 days, disk 85 % / 95 %, low memory | by effect: Critical when customers cannot use the shop | two reports in a row (restarts, certificate and disk at once) | not reported any more (restart: after 1 h) |
| `api.outage` | failed reports of `health.sh` | API or MongoDB unreachable for 8 min or more | Critical | a deployment takes seconds | recorded afterwards, already closed |

Not detectable, so not claimed: whether an e-mail reached the inbox ("sent" means Brevo accepted it), a fault inside Brevo, and a
workflow that has not run because there was nothing to do. A missing part of a report means **unknown**: it neither raises nor closes an alert.

## An alert's life

`watching` (not shown) → `open` → `auto_resolved`, or `resolved` / `dismissed` by an admin (the same two ways as order alerts).

- **Fingerprint** = signal + subject, for example `n8n.workflow_failing:router`. A unique index allows one ongoing incident per
  fingerprint, so two checks at once cannot create two. Each check updates the incident: last seen, occurrences, severity, text.
- **Comes back within 1 hour** after it closed itself: the same incident is reopened. **Later:** a new incident, with "happened before".
- **Acknowledge:** it stays open, no more reminders.
- **Mark resolved:** if it is still detected 24 h later, or gets worse, it opens again. **Dismiss:** stays closed until the problem has
  ended once. Single records (a failed action, a given-up notification) only open again when more are added.
- Nothing is deleted. Closing and acknowledging are in the activity log.

## E-mails to the admin

Sent by the API straight to Brevo (the same provider, key, sender and recipient as `health.sh`), because an alert about n8n must not
depend on n8n. The recipient is always `ALERT_EMAIL`; nothing else can be chosen.

- One e-mail per check at most, listing everything that is new. Low is shown in the dashboard only.
- Again only when the severity rises, the problem comes back, or after 24 h (High and Critical, not acknowledged).
- **Customers first:** Brevo's free plan has 300 e-mails a day for everything. Before sending, the remaining credit is read; below 100 only
  Critical alerts are sent, and below 20 none. At most 10 alert e-mails a day (20 with Critical ones).
- A failed attempt is stored on the alert and tried again after 30 min, 2 h, then daily; after 5 failures it stops. The alert stays.

## Settings

All in `config/monitoring.js`, read from the environment; on the VM add the line to `/opt/stitchly/.env` and recreate only `api`.

| Variable | Default | Raise it when |
|---|---|---|
| `MONITORING_POLLER_TIMEOUT_MINUTES` | 10 | the poller runs less often |
| `MONITORING_HOST_TIMEOUT_MINUTES` | 20 | `health.sh` runs less often |
| `MONITORING_STUCK_EVENT_MINUTES` | 30 | notifications normally take longer |
| `MONITORING_EVENT_ATTEMPTS` | 3 | short Brevo problems are too noisy |
| `MONITORING_STUCK_ACTION_MINUTES` | 10 | – |
| `MONITORING_WORKFLOW_FAILURES` | 3 | single failures are normal |
| `MONITORING_BACKUP_AGE_HOURS` | 26 | backups are made less often than daily |
| `MONITORING_RESTORE_TEST_DAYS` | 30 | – |
| `MONITORING_DISK_WARNING_PERCENT` / `_CRITICAL_PERCENT` | 85 / 95 | – |
| `MONITORING_REMINDER_HOURS` | 24 | reminders are too frequent |
| `MONITORING_EMAIL_DAILY_LIMIT` | 10 | – |
| `MONITORING_EMAIL_RESERVE` | 100 | lower only if customers need fewer e-mails |

Business reports (Phase 4B) use the same poll, sender and `ALERT_EMAIL`, with their own switch: [BUSINESS-REPORTS.md](BUSINESS-REPORTS.md).

## Code

`services/monitoring/`: `signals.js` (texts and rules), `detectors.js`, `alertStore.js`, `notifier.js`, `monitor.js`. Models `SystemAlert`,
`MonitoringState`. Admin API under `/api/admin/automation/system-alerts`. Tests: `tests/api/phaseZ-monitoring.test.mjs`.
