import MonitoringState from '../../models/MonitoringState.js';
import SystemAlert from '../../models/SystemAlert.js';
import ApiError from '../../utils/ApiError.js';
import { MONITORING_RULES, monitoringEnabled, monitoringSettings } from '../../config/monitoring.js';
import { createRateLimiter } from '../../utils/rateLimit.js';
import { applyFindings, recordFinished } from './alertStore.js';
import { checkOwnRecords, checkReport } from './detectors.js';
import { notifyAdmin } from './notifier.js';
import { duration, finding, PROBLEM_CODES, WORKFLOWS } from './signals.js';

/*
 * The two triggers of the monitoring (docs/MONITORING.md): n8n's poll and the VM's report. Both do nothing while
 * MONITORING_ENABLED is off. Silence is counted from the start of this process at the earliest: before that nobody listened.
 */
const STARTED_AT = Date.now();
const REPORT_LOCK_MS = 60e3;
const DUPLICATE = 11000;

let ready = null;
/** The unique index is what prevents double incidents, so nothing is stored without it */
const prepare = () => {
  ready ??= (async () => {
    await SystemAlert.createIndexes();
    await MonitoringState.updateOne({ _id: 'main' }, { $setOnInsert: { mailCount: 0 } }, { upsert: true }).catch((err) => {
      if (err?.code !== DUPLICATE) throw err;
    });
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
};

const ms = (date) => (date ? new Date(date).getTime() : 0);
const due = (field, now) => ({ $or: [{ [field]: null }, { [field]: { $lte: new Date(now) } }] });

/** Called after n8n has its answer. Never throws. */
export const afterPoll = async (now = Date.now(), startedAt = STARTED_AT) => {
  if (!monitoringEnabled()) return { ran: false };
  try {
    await prepare();
    const state = await MonitoringState.findOneAndUpdate({ _id: 'main' }, { $set: { lastPollAt: new Date(now) } }, { returnDocument: 'before' }).lean();
    let pollingSince = ms(state.pollingSince);
    if (!pollingSince || now - ms(state.lastPollAt) > monitoringSettings().pollerTimeoutMs) {
      pollingSince = now;
      await MonitoringState.updateOne({ _id: 'main' }, { $set: { pollingSince: new Date(now) } });
    }
    // One check at a time, also with several polls or API processes
    const mine = await MonitoringState.updateOne({ _id: 'main', ...due('nextOwnCheckAt', now) }, { $set: { nextOwnCheckAt: new Date(now + MONITORING_RULES.checkEveryMs) } });
    if (!mine.modifiedCount) return { ran: false };
    await applyFindings(await checkOwnRecords({ now, pollingSince, lastReportAt: ms(state.lastReportAt), startedAt }), now);
    return { ran: true, told: await notifyAdmin(now) };
  } catch (err) {
    console.error(`[monitoring] check failed: ${err?.name || 'Error'}`);
    return { ran: false, failed: true };
  }
};

// ---------------------------------------------------------------- the VM's report
const bad = (what) => {
  throw new ApiError(400, `Invalid monitoring report: ${what}`);
};
const only = (v, keys, what) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k))) bad(what);
};
const number = (v, min, max, what) => {
  if (v === null) return null;
  if (!Number.isInteger(v) || v < min || v > max) bad(what);
  return v;
};
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const date = (v, now, what) => {
  if (v === null) return null;
  const t = typeof v === 'string' && ISO.test(v) ? Date.parse(v) : NaN;
  if (!Number.isFinite(t) || t > now + 5 * 60e3) bad(what);
  return t;
};
const BACKUP_STATES = ['ok', 'incomplete', 'files_missing', 'checksum_failed', 'not_copied'];

/** Only known codes, names, whole numbers and dates get through. null means "could not be checked". */
export const parseReport = (body, now = Date.now()) => {
  only(body, ['problems', 'disk', 'certDays', 'workflows', 'backup', 'outageSince'], 'unknown content');
  if (!Array.isArray(body.problems) || body.problems.length > 60) bad('problems');
  const problems = body.problems.map((p) => {
    only(p, ['code', 'subject'], 'problem');
    if (typeof p.code !== 'string' || !Object.hasOwn(PROBLEM_CODES, p.code) || !PROBLEM_CODES[p.code].includes(p.subject ?? '')) bad('problem code');
    return { code: p.code, subject: p.subject ?? '' };
  });
  let workflows = null;
  if (body.workflows != null) {
    only(body.workflows, Object.keys(WORKFLOWS), 'workflows');
    workflows = {};
    for (const [key, w] of Object.entries(body.workflows)) {
      only(w, ['active', 'failures'], 'workflow');
      if (typeof w.active !== 'boolean') bad('workflow state');
      workflows[key] = { active: w.active, failures: number(w.failures ?? null, 0, 1000, 'workflow failures') ?? 0 };
    }
  }
  let backup = null;
  if (body.backup != null) {
    only(body.backup, ['lastGoodAt', 'newest', 'restoreTestedAt'], 'backup');
    if (!BACKUP_STATES.includes(body.backup.newest)) bad('backup state');
    backup = { newest: body.backup.newest, lastGoodAt: date(body.backup.lastGoodAt ?? null, now, 'backup date'), restoreTestedAt: date(body.backup.restoreTestedAt ?? null, now, 'restore test date') };
  }
  return { problems, workflows, backup, disk: number(body.disk ?? null, 0, 100, 'disk'), certDays: number(body.certDays ?? null, -10000, 10000, 'certificate'), outageSince: date(body.outageSince ?? null, now, 'outage') };
};

/** Used by the route: a broken script cannot keep the API busy */
export const reportLimiter = createRateLimiter(() => ({ limit: MONITORING_RULES.reportsPerWindow, windowMs: 10 * 60e3 }), (minutes) => `Too many monitoring reports. Try again in ${minutes} min.`);

/**
 * One report of scripts/health.sh. @returns { enabled, handled } — handled: alerts and e-mails are taken care of here, so the
 * script does not e-mail the admin itself.
 */
export const receiveReport = async (body, now = Date.now(), startedAt = STARTED_AT) => {
  const report = parseReport(body, now);
  if (!monitoringEnabled()) return { enabled: false, handled: false };
  await prepare();
  const state = await MonitoringState.findOneAndUpdate({ _id: 'main', ...due('reportLockUntil', now) }, { $set: { reportLockUntil: new Date(now + REPORT_LOCK_MS) } }, { returnDocument: 'before' }).lean();
  if (!state) return { enabled: true, handled: true }; // another report is being worked on
  try {
    await MonitoringState.updateOne({ _id: 'main' }, { $set: { lastReportAt: new Date(now) } });
    if (report.outageSince && now - report.outageSince >= MONITORING_RULES.outageMs) {
      await recordFinished(finding('api.outage', { lasted: duration(now - report.outageSince) }), { from: new Date(report.outageSince), to: new Date(now) });
    }
    await applyFindings(checkReport(report, { now, lastPollAt: ms(state.lastPollAt), startedAt }), now);
    await notifyAdmin(now);
  } finally {
    await MonitoringState.updateOne({ _id: 'main' }, { $set: { reportLockUntil: null } });
  }
  return { enabled: true, handled: true };
};

export const monitoringStatus = async () => {
  const state = await MonitoringState.findById('main').lean();
  return { enabled: monitoringEnabled(), lastPollAt: state?.lastPollAt || null, lastReportAt: state?.lastReportAt || null };
};
