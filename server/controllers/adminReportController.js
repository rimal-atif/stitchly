import ApiError from '../utils/ApiError.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';
import { REPORT_RULES, reportsEnabled } from '../config/businessReports.js';
import { sendReportNow } from '../services/reports/delivery.js';
import { checkAvailable, periodAround, periodFor } from '../services/reports/period.js';
import { listView, reportView } from '../services/reports/present.js';
import { createReport, findReport, listReports, regenerateReport } from '../services/reports/reportStore.js';
import { scheduleStatus } from '../services/reports/schedule.js';

/*
 * Daily and weekly business reports — mounted at /api/admin/automation/reports (admin token required, adminRoutes.js).
 * Stored reports can always be read; making and e-mailing them needs BUSINESS_REPORTS_ENABLED. docs/BUSINESS-REPORTS.md
 */
const limiter = createRateLimiter(() => REPORT_RULES.manual, (minutes) => `Too many report requests. Please try again in ${minutesText(minutes)}.`);

const allowChange = (req) => {
  if (!reportsEnabled()) throw new ApiError(409, 'Business reports are switched off');
  limiter.hit(String(req.user._id));
};

// GET /?type=&page=&limit=
export const getReports = async (req, res) => {
  const [{ rows, pagination }, schedule] = await Promise.all([listReports(req.query), scheduleStatus()]);
  res.json({ success: true, schedule, reports: rows.map((r) => listView(r)), pagination });
};

// GET /:type/:period?version=
export const getReport = async (req, res) => {
  const p = periodFor(req.params.type, req.params.period);
  const wanted = req.query.version;
  if (wanted !== undefined && !/^\d{1,3}$/.test(wanted)) throw new ApiError(400, 'The version must be a whole number');
  const report = await findReport(p);
  const view = report && reportView(report, wanted === undefined ? undefined : Number(wanted));
  if (!view) throw new ApiError(404, report ? 'This version does not exist' : 'This report does not exist yet');
  res.json({ success: true, report: view });
};

// POST /  body: { type, date }  (weekly: any day of the week)
export const postReport = async (req, res) => {
  allowChange(req);
  const p = periodAround(req.body?.type, req.body?.date);
  checkAvailable(p);
  const { report, created } = await createReport(p, { admin: req.user });
  const ready = report.generation.status === 'ready';
  res.status(created ? 201 : ready ? 200 : 202).json({ success: true, created, message: created ? 'The report is ready' : ready ? 'This report already exists' : 'This report is being made right now', report: reportView(report) });
};

// POST /:type/:period/regenerate  body: { replaceSent? }
export const postRegenerate = async (req, res) => {
  allowChange(req);
  const p = periodFor(req.params.type, req.params.period);
  const report = await regenerateReport(p, req.user, { replaceSent: req.body?.replaceSent === true });
  res.json({ success: true, message: 'The report was made again with the current records. The version before is kept.', report: reportView(report) });
};

// POST /:type/:period/send
export const postSend = async (req, res) => {
  allowChange(req);
  const report = await sendReportNow(periodFor(req.params.type, req.params.period), req.user);
  res.json({ success: true, message: 'Brevo accepted the e-mail', report: reportView(report) });
};
