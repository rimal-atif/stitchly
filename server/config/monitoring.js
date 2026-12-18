/*
 * Failure alerts and automation health (docs/MONITORING.md). Every threshold lives here and is read when needed, so a restarted
 * server and the tests always see the current environment. Nothing is detected or sent unless MONITORING_ENABLED is true.
 */
const on = (value) => /^(?:1|true|on|yes)$/i.test(String(value || '').trim());
const int = (value, fallback, min, max) => {
  const n = Number(value);
  return String(value ?? '').trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

export const monitoringEnabled = () => on(process.env.MONITORING_ENABLED);

export const monitoringSettings = () => {
  const diskWarning = int(process.env.MONITORING_DISK_WARNING_PERCENT, 85, 50, 99);
  return {
    pollerTimeoutMs: int(process.env.MONITORING_POLLER_TIMEOUT_MINUTES, 10, 5, 1440) * MIN,
    hostTimeoutMs: int(process.env.MONITORING_HOST_TIMEOUT_MINUTES, 20, 10, 1440) * MIN,
    stuckEventMs: int(process.env.MONITORING_STUCK_EVENT_MINUTES, 30, 10, 2880) * MIN,
    eventAttempts: int(process.env.MONITORING_EVENT_ATTEMPTS, 3, 2, 50),
    stuckActionMs: int(process.env.MONITORING_STUCK_ACTION_MINUTES, 10, 3, 1440) * MIN,
    workflowFailures: int(process.env.MONITORING_WORKFLOW_FAILURES, 3, 1, 50),
    backupAgeMs: int(process.env.MONITORING_BACKUP_AGE_HOURS, 26, 2, 720) * HOUR,
    restoreTestMs: int(process.env.MONITORING_RESTORE_TEST_DAYS, 30, 1, 365) * 24 * HOUR,
    diskWarning,
    diskCritical: Math.max(diskWarning, int(process.env.MONITORING_DISK_CRITICAL_PERCENT, 95, 50, 100)),
    reminderMs: int(process.env.MONITORING_REMINDER_HOURS, 24, 1, 720) * HOUR,
    emailDailyLimit: int(process.env.MONITORING_EMAIL_DAILY_LIMIT, 10, 1, 100),
    emailReserve: int(process.env.MONITORING_EMAIL_RESERVE, 100, 20, 100000),
  };
};

export const MONITORING_RULES = Object.freeze({
  checkEveryMs: 3.5 * MIN, // Stitchly's own records are checked at most this often, however often n8n polls
  reopenMs: HOUR, // a problem that returns within this time after it ended is the same incident
  outageMs: 8 * MIN, // a shorter outage is a deployment or one lost report
  certificateDays: 14,
  historyMs: 7 * 24 * HOUR, // how far back finished records are read
  reportsPerWindow: 30, // host reports accepted in 10 minutes
});

/** Where alert e-mails go. Not configured: the alert is stored and the missing e-mail is recorded on it. */
export const alertMail = () => {
  const key = (process.env.BREVO_API_KEY || '').trim();
  const to = (process.env.ALERT_EMAIL || '').trim();
  const base = process.env.NODE_ENV === 'production' ? '' : (process.env.BREVO_API_BASE || '').trim(); // (tests only)
  return { configured: Boolean(key && to), key, to, from: (process.env.ALERT_SENDER || '').trim() || to, base: base || 'https://api.brevo.com/v3' };
};
