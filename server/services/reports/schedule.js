import AdminSetting from '../../models/AdminSetting.js';
import BusinessReport, { REPORT_TYPES } from '../../models/BusinessReport.js';
import { REPORT_RULES, reportsEnabled, reportSettings } from '../../config/businessReports.js';
import { alertMail } from '../../config/monitoring.js';
import { deliverWaiting, STATE } from './delivery.js';
import { dueAt, lastCompleted, nextRun, periodLabel } from './period.js';
import { createReport, findReport, prepareReports } from './reportStore.js';

/*
 * The schedule has no clock of its own: n8n's signed poll (every 2 minutes) asks "is something due?" after it got its answer.
 * The report of the newest finished day is due at 08:00 in Pakistan, that of the week on Monday at 08:00. A poll that comes later
 * (server was down) catches up the newest day and week; older gaps can be filled by an admin.
 *
 * activeSince: only reports that fall due after the switch was turned on are made, so switching on never sends old news.
 */
let resting = false;

/** Called after n8n has its answer. Never throws. */
export const afterPollReports = async (now = Date.now()) => {
  try {
    if (!reportsEnabled()) {
      if (!resting) await AdminSetting.updateOne(STATE, { $set: { 'value.activeSince': null } }); // (only if it was ever on)
      resting = true;
      return { ran: false };
    }
    resting = false;
    await prepareReports();
    await AdminSetting.updateOne(STATE, { $setOnInsert: { value: {} } }, { upsert: true });
    await AdminSetting.updateOne({ ...STATE, 'value.activeSince': null }, { $set: { 'value.activeSince': new Date(now) } });
    // One check at a time, also with several polls or API processes
    const mine = await AdminSetting.findOneAndUpdate(
      { ...STATE, $or: [{ 'value.nextCheckAt': null }, { 'value.nextCheckAt': { $lte: new Date(now) } }] },
      { $set: { 'value.nextCheckAt': new Date(now + REPORT_RULES.checkEveryMs) } },
      { returnDocument: 'after' }
    ).lean();
    if (!mine) return { ran: false };

    const { hour } = reportSettings();
    let made = 0;
    for (const type of REPORT_TYPES) {
      const p = lastCompleted(type, now);
      const due = dueAt(p, hour);
      if (due.getTime() > now || due < new Date(mine.value.activeSince)) continue;
      if (await makeDue(p, now)) made += 1;
    }
    return { ran: true, made, sent: await deliverWaiting(now) };
  } catch (err) {
    console.error(`[reports] check failed: ${err?.name || 'Error'}`);
    return { ran: false, failed: true };
  }
};

const makeDue = async (p, now) => {
  let report = await findReport(p);
  let created = false;
  if (report?.generation.status !== 'ready') {
    const { attempts = 0, nextAt = null } = report?.generation || {};
    if (attempts >= REPORT_RULES.generationAttempts || (nextAt && new Date(nextAt).getTime() > now)) return false;
    try {
      ({ report, created } = await createReport(p, { now }));
    } catch {
      return false; // stored on the report and logged; the next check after nextAt tries again
    }
  }
  // Only a report nobody e-mailed yet: one that was sent, refused or given up stays as it is
  await BusinessReport.updateOne({ _id: report._id, 'generation.status': 'ready', 'delivery.status': 'none' }, { $set: { 'delivery.status': 'waiting', 'delivery.nextAt': new Date(now) } });
  return created;
};

/** For the page: is it on, and what comes next */
export const scheduleStatus = async (now = Date.now()) => {
  const enabled = reportsEnabled();
  const { hour } = reportSettings();
  const next = (type) => {
    const at = nextRun(type, hour, now);
    return { at, label: periodLabel(lastCompleted(type, at.getTime())) };
  };
  return { enabled, emailConfigured: alertMail().configured, next: enabled ? { daily: next('daily'), weekly: next('weekly') } : null, newest: { daily: lastCompleted('daily', now).key, weekly: lastCompleted('weekly', now).key }, history: REPORT_RULES.history };
};
