/*
 * Daily and weekly business reports (docs/BUSINESS-REPORTS.md). Read when needed, so a restarted server and the tests always see
 * the current environment. No report is made, scheduled or e-mailed unless BUSINESS_REPORTS_ENABLED is true.
 */
const on = (value) => /^(?:1|true|on|yes)$/i.test(String(value || '').trim());
const int = (value, fallback, min, max) => {
  const n = Number(value);
  return String(value ?? '').trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};
const MIN = 60e3;
const HOUR = 60 * MIN;

export const reportsEnabled = () => on(process.env.BUSINESS_REPORTS_ENABLED);

export const reportSettings = () => ({
  hour: int(process.env.BUSINESS_REPORTS_HOUR, 8, 1, 23), // Pakistan time; the weekly report is made on Monday at this hour
  // E-mails of the shared daily Brevo quota that reports never touch. Higher than the reserve of the failure alerts (100).
  emailReserve: int(process.env.BUSINESS_REPORTS_EMAIL_RESERVE, 150, 20, 100000),
  emailDailyLimit: int(process.env.BUSINESS_REPORTS_EMAIL_DAILY_LIMIT, 4, 1, 20), // attempts, scheduled and by hand together
});

export const REPORT_RULES = Object.freeze({
  calculationVersion: 1, // raise it whenever a formula in services/reports/calculate.js changes
  checkEveryMs: 3.5 * MIN, // however often n8n polls
  generationLockMs: 5 * MIN, // a calculation that takes longer was interrupted
  generationAttempts: 5, // by the schedule; an admin can always try again
  generationRetryMs: 10 * MIN,
  sendingMs: 10 * MIN, // an e-mail "being sent" longer than this has an unknown result
  retryMs: [30 * MIN, 2 * HOUR, 6 * HOUR], // after the 1st, 2nd and 3rd refused attempt; then the e-mail is given up
  quotaRetryMs: 2 * HOUR,
  giveUpMs: { daily: 24 * HOUR, weekly: 72 * HOUR }, // after the due time; older news is not e-mailed by itself any more
  history: { daily: 92, weekly: 366 }, // how many days back an admin can ask for a report
  revisions: 10, // earlier versions kept of one report; further regenerations are refused
  manual: { limit: 10, windowMs: 10 * MIN }, // generate, regenerate and send, per admin
});
