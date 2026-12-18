import crypto from 'node:crypto';
import AdminSetting from '../../models/AdminSetting.js';
import AutomationEvent from '../../models/AutomationEvent.js';
import BusinessReport from '../../models/BusinessReport.js';
import { REPORT_RULES, reportSettings } from '../../config/businessReports.js';
import { alertMail } from '../../config/monitoring.js';
import ApiError from '../../utils/ApiError.js';
import { actorOf, audit } from '../auditService.js';
import { brevo, creditsLeft } from '../monitoring/notifier.js';
import { dueAt, periodFor } from './period.js';
import { reportMail } from './present.js';
import { findReport, reportTarget } from './reportStore.js';

/*
 * E-mailing a report to the shop's alert address, at most once (docs/BUSINESS-REPORTS.md, "E-mail").
 *
 * The report is claimed with one conditional write before anything is sent. Only a clear refusal is tried again. When the answer is
 * lost (time-out, broken connection, server stopped in between) the e-mail may have gone out, so it is never repeated by itself.
 *
 *   sent     Brevo accepted it              held     the quota is kept for customers; asked again later, costs no attempt
 *   refused  Brevo said no, or no contact   unknown  no answer after the request was sent
 */
export const STATE = { key: 'business-reports' }; // the AdminSetting document with the schedule's state
const UNKNOWN = 'The result is unknown. Check the inbox before sending it again.';
const NO_CONTACT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];

/** Counts one e-mail of today; false when the day's limit is used up */
const takeOne = async (limit, now) => {
  const day = new Date(now).toISOString().slice(0, 10);
  await AdminSetting.updateOne(STATE, { $setOnInsert: { value: {} } }, { upsert: true });
  await AdminSetting.updateOne({ ...STATE, 'value.mailDay': { $ne: day } }, { $set: { 'value.mailDay': day, 'value.mailCount': 0 } });
  return (await AdminSetting.updateOne({ ...STATE, 'value.mailDay': day, 'value.mailCount': { $lt: limit } }, { $inc: { 'value.mailCount': 1 } })).modifiedCount === 1;
};

const send = async (report, now) => {
  const mail = alertMail();
  if (!mail.configured) return { result: 'refused', error: 'No alert address is configured' };
  const { emailReserve, emailDailyLimit } = reportSettings();
  // Customers first: their unsent notifications are already subtracted, and without a clear answer nothing is sent
  const [credits, customers] = await Promise.all([creditsLeft(mail), AutomationEvent.countDocuments({ status: { $in: ['pending', 'accepted', 'processing'] } })]);
  if (credits === null) return { result: 'held', error: 'Brevo did not say how many e-mails are left today' };
  if (credits - customers <= emailReserve) return { result: 'held', error: "Today's remaining e-mails are kept for customers" };
  if (!(await takeOne(emailDailyLimit, now))) return { result: 'held', error: 'Daily limit of report e-mails reached' };
  const body = reportMail(report, mail);
  try {
    const res = await brevo(mail, '/smtp/email', body);
    if (res.ok) return { result: 'sent', error: '' };
    const { code } = await res.json().catch(() => ({}));
    if (res.status === 402 || code === 'not_enough_credits') return { result: 'held', error: 'The daily Brevo limit is reached' };
    return { result: 'refused', error: `Brevo answered ${res.status}` };
  } catch (err) {
    return NO_CONTACT.includes(err?.cause?.code) ? { result: 'refused', error: 'Brevo could not be reached' } : { result: 'unknown', error: UNKNOWN };
  }
};

/** @returns the outcome, or null when another attempt has this report */
const attempt = async (report, now, admin = null) => {
  const before = report.delivery;
  const token = crypto.randomUUID();
  const claim = await BusinessReport.updateOne(
    { _id: report._id, revision: report.revision, 'generation.status': 'ready', 'delivery.status': before.status, 'delivery.token': before.token },
    { $set: { 'delivery.status': 'sending', 'delivery.token': token, 'delivery.lastAttemptAt': new Date(now) } }
  );
  if (!claim.modifiedCount) return null;

  const { result, error } = await send(report, now).catch((err) => {
    console.error(`[reports] e-mail not sent: ${err?.name || 'Error'}`);
    return { result: 'refused', error: 'The e-mail could not be prepared' };
  });
  const wait = REPORT_RULES.retryMs[before.attempts];
  const set = {
    sent: { status: 'sent', sentAt: new Date(now), revision: report.revision, nextAt: null },
    unknown: { status: 'failed', nextAt: null, attempts: before.attempts + 1 },
    // A try by hand leaves the schedule as it was
    held: admin ? { status: before.status } : { status: 'waiting', nextAt: new Date(now + REPORT_RULES.quotaRetryMs) },
    refused: admin
      ? { status: ['waiting', 'sent'].includes(before.status) ? before.status : 'failed' }
      : { attempts: before.attempts + 1, ...(wait ? { status: 'waiting', nextAt: new Date(now + wait) } : { status: 'failed', nextAt: null }) },
  }[result];
  await BusinessReport.updateOne({ _id: report._id, 'delivery.token': token }, { $set: Object.fromEntries(Object.entries({ ...set, error }).map(([k, v]) => [`delivery.${k}`, v])) });
  if (result !== 'held') {
    const p = periodFor(report.type, report.period);
    await audit({ action: 'report.emailed', actor: actorOf(admin), ...reportTarget(p), outcome: result === 'sent' ? 'success' : 'failed', summary: result === 'sent' ? `Version ${report.revision} was accepted by Brevo for the alert address.` : error });
  }
  if (result !== 'sent') console.warn(`[reports] ${report.type} ${report.period} not e-mailed: ${error}`);
  return { result, error };
};

/** An admin sends a report by hand: one that was not sent yet, or a newer version of it */
export const sendReportNow = async (p, admin, now = Date.now()) => {
  const report = await findReport(p);
  if (!report) throw new ApiError(404, 'This report does not exist yet');
  if (report.generation.status !== 'ready') throw new ApiError(409, 'This report is not ready yet');
  if (report.delivery.status === 'sending') throw new ApiError(409, 'This report is being e-mailed right now');
  if (report.delivery.status === 'sent' && report.delivery.revision === report.revision) throw new ApiError(409, 'This report was already e-mailed');
  const out = await attempt(report, now, admin);
  if (!out) throw new ApiError(409, 'This report is being e-mailed or changed right now');
  if (out.result !== 'sent') throw new ApiError(409, out.result === 'unknown' ? out.error : `Not sent: ${out.error}`);
  return findReport(p);
};

/** Sends everything the schedule has waiting. @returns how many were accepted by Brevo */
export const deliverWaiting = async (now) => {
  const { hour } = reportSettings();
  await BusinessReport.updateMany(
    { 'delivery.status': 'sending', 'delivery.lastAttemptAt': { $lte: new Date(now - REPORT_RULES.sendingMs) } },
    { $set: { 'delivery.status': 'failed', 'delivery.nextAt': null, 'delivery.error': UNKNOWN } }
  );
  const waiting = await BusinessReport.find({ 'delivery.status': 'waiting', 'delivery.nextAt': { $lte: new Date(now) } }).sort({ from: 1 }).limit(5).lean();
  let sent = 0;
  for (const report of waiting) {
    const due = dueAt({ to: new Date(report.to) }, hour).getTime();
    if (now - due > REPORT_RULES.giveUpMs[report.type]) {
      await BusinessReport.updateOne(
        { _id: report._id, 'delivery.status': 'waiting', 'delivery.token': report.delivery.token },
        { $set: { 'delivery.status': 'failed', 'delivery.nextAt': null, 'delivery.error': `Not sent in time. ${report.delivery.error}`.trim().slice(0, 160) } }
      );
      continue;
    }
    const out = await attempt(report, now);
    if (out?.result === 'sent') sent += 1;
  }
  return sent;
};
