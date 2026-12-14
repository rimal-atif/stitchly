/*
 * Email automation (n8n) — server-side configuration only.
 *
 * Stitchly only EMITS business events. n8n receives them on one webhook, decides which workflow runs and
 * sends the email through Brevo (the Brevo API key lives in n8n's credential store, never here).
 *
 * Delivery is OFF until both N8N_WEBHOOK_BASE_URL and N8N_WEBHOOK_SECRET are set in server/.env.
 * Nothing here is ever sent to the browser.
 */

// Shared secret must be long enough to make the HMAC signature meaningful
export const MIN_SECRET_LENGTH = 32;
const DEFAULT_PATH = '/webhook/stitchly-events';
const DEFAULT_TIMEOUT_MS = 5000;

/** Reads the configuration from the environment on every call (tests and restarts pick up changes). */
export const getAutomationConfig = () => {
  const base = (process.env.N8N_WEBHOOK_BASE_URL || '').trim().replace(/\/+$/, '');
  const secret = process.env.N8N_WEBHOOK_SECRET || '';
  let path = (process.env.N8N_EMAIL_WORKFLOW_WEBHOOK_PATH || DEFAULT_PATH).trim();
  if (!path.startsWith('/')) path = `/${path}`;
  const timeout = Number(process.env.N8N_WEBHOOK_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeout) && timeout >= 500 && timeout <= 30000 ? timeout : DEFAULT_TIMEOUT_MS;

  if (!base) return { enabled: false, reason: 'N8N_WEBHOOK_BASE_URL is not set' };

  let url;
  try {
    url = new URL(base + path);
  } catch {
    return { enabled: false, reason: 'N8N_WEBHOOK_BASE_URL is not a valid URL' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) return { enabled: false, reason: 'the n8n webhook URL must use http or https' };
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    return { enabled: false, reason: 'in production the n8n webhook URL must use https' };
  }
  // An unsigned webhook would let anyone who learns the URL fake Stitchly events, so never send without a secret
  if (secret.length < MIN_SECRET_LENGTH) {
    return { enabled: false, reason: `N8N_WEBHOOK_SECRET must be set (at least ${MIN_SECRET_LENGTH} characters)` };
  }

  return { enabled: true, url: url.toString(), secret, timeoutMs };
};

// ---------------------------------------------------------------- persistent events (Phase 1)

const intFromEnv = (name, fallback, min, max) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/**
 * Settings for the stored events and the pending endpoint. All optional; defaults shown in .env.example.
 *   retentionDays          a COMPLETED ("sent") event is removed by MongoDB (TTL) this many days after n8n confirmed it
 *                          (default 90). Unresolved events (pending, processing, accepted, failed) never expire.
 *   pushGraceSeconds       a freshly stored or unsuccessfully pushed event is only offered on the pending endpoint
 *                          after this delay, so the live push and n8n's catch-up run do not race (default 120).
 *                          Not applied to new events when the push is not configured (polling only): they are due at once.
 *   claimSeconds           how long an event claimed through the pending endpoint stays reserved (default 300)
 *   confirmTimeoutSeconds  how long an event n8n ACCEPTED (webhook 2xx) may stay unconfirmed before it is offered
 *                          again on the pending endpoint (default 900 = 15 minutes)
 *   maxAttempts            after this many pushes + claims without n8n confirming the event, it is marked failed (default 10)
 */
export const getEventStoreConfig = () => ({
  retentionDays: intFromEnv('AUTOMATION_EVENT_RETENTION_DAYS', 90, 1, 365),
  pushGraceSeconds: intFromEnv('AUTOMATION_PUSH_GRACE_SECONDS', 120, 0, 3600),
  claimSeconds: intFromEnv('AUTOMATION_CLAIM_SECONDS', 300, 30, 3600),
  confirmTimeoutSeconds: intFromEnv('AUTOMATION_CONFIRM_TIMEOUT_SECONDS', 900, 30, 86400),
  maxAttempts: intFromEnv('AUTOMATION_MAX_ATTEMPTS', 10, 1, 100),
});

/**
 * Catch-up: rebuilds events that were lost between a business write and the event insert (see
 * services/automationCatchUp.js). Runs only inside GET /api/automation/events/pending — never on a timer.
 *   enabled          AUTOMATION_CATCHUP_ENABLED=false switches it off (default on)
 *   windowHours      only business records from the last N hours are examined (default 48)
 *   minAgeSeconds    records younger than this are left to the live path, which is still running (default 60)
 *   maxRecords       at most this many business records are examined per poll; the next poll continues (default 500)
 *   intervalSeconds  a process runs catch-up at most once per this many seconds (default 60; 0 = every poll)
 */
export const getCatchUpConfig = () => ({
  enabled: (process.env.AUTOMATION_CATCHUP_ENABLED || 'true').trim().toLowerCase() !== 'false',
  windowHours: intFromEnv('AUTOMATION_CATCHUP_WINDOW_HOURS', 48, 1, 168),
  minAgeSeconds: intFromEnv('AUTOMATION_CATCHUP_MIN_AGE_SECONDS', 60, 0, 3600),
  maxRecords: intFromEnv('AUTOMATION_CATCHUP_MAX_RECORDS', 500, 10, 5000),
  intervalSeconds: intFromEnv('AUTOMATION_CATCHUP_INTERVAL_SECONDS', 60, 0, 3600),
});

/**
 * n8n -> Stitchly requests (GET pending events, POST acknowledgements and delivery reports) are signed with a
 * SEPARATE secret, so a leaked outbound secret cannot be used to call Stitchly and vice versa.
 * The automation API is switched off (HTTP 503) until N8N_INBOUND_SECRET is set.
 */
export const INBOUND_MAX_AGE_SECONDS = 300;
export const getInboundConfig = () => {
  const secret = process.env.N8N_INBOUND_SECRET || '';
  if (!secret) return { enabled: false, reason: 'N8N_INBOUND_SECRET is not set' };
  if (secret.length < MIN_SECRET_LENGTH) {
    return { enabled: false, reason: `N8N_INBOUND_SECRET must be at least ${MIN_SECRET_LENGTH} characters` };
  }
  if (secret === process.env.N8N_WEBHOOK_SECRET) {
    return { enabled: false, reason: 'N8N_INBOUND_SECRET must be different from N8N_WEBHOOK_SECRET' };
  }
  return { enabled: true, secret, maxAgeSeconds: INBOUND_MAX_AGE_SECONDS };
};
