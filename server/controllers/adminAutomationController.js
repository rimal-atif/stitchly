import mongoose from 'mongoose';
import Order from '../models/Order.js';
import OrderAlert, { ALERT_PRIORITIES } from '../models/OrderAlert.js';
import AuditLog from '../models/AuditLog.js';
import ApiError from '../utils/ApiError.js';
import { getAutomationSettings, updateAutomationSettings } from '../services/automationSettingsService.js';
import { assertPendingForRerun, toVerificationView, verifyBacklog, verifyOrder } from '../services/orderVerificationService.js';
import { closeAlert, explainAlert, listAlerts, refreshAllAlerts } from '../services/orderRiskService.js';
import { getInventoryInsights, VIEWS } from '../services/inventoryInsightsService.js';
import { toAuditView } from '../services/auditService.js';

/*
 * Admin smart automation (Milestone 5) — mounted at /api/admin/automation (admin token required, adminRoutes.js).
 */
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const parseDay = (value, endOfDay, field) => {
  if (!DATE_REGEX.test(value)) throw new ApiError(400, `${field} must be a date like 2026-12-14`);
  const d = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, `${field} is not a valid date`);
  return d;
};
const range = (q, defaultDays = 30) => {
  const to = q.to ? parseDay(String(q.to), true, 'To date') : new Date();
  const from = q.from ? parseDay(String(q.from), false, 'From date') : new Date(to.getTime() - defaultDays * 86400e3);
  if (from > to) throw new ApiError(400, 'From date must be before To date');
  if (to - from > 366 * 86400e3) throw new ApiError(400, 'The date range can be at most one year');
  return { from, to };
};
const intParam = (value, def, min, max, field) => {
  if (value === undefined || value === '') return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, `${field} must be a whole number from ${min} to ${max}`);
  return n;
};

// GET /api/admin/automation/overview?from=&to=
export const getOverview = async (req, res) => {
  const { from, to } = range(req.query);
  await refreshAllAlerts();
  const settings = await getAutomationSettings();
  const inRange = { createdAt: { $gte: from, $lte: to } };
  const [autoConfirmed, verifiedFailed, passedWaiting, notVerified, openByPriority, inventory, recent] = await Promise.all([
    Order.countDocuments({ ...inRange, 'verification.autoConfirmed': true }),
    Order.countDocuments({ orderStatus: 'Pending', 'verification.status': 'failed' }),
    Order.countDocuments({ orderStatus: 'Pending', 'verification.status': 'passed' }),
    Order.countDocuments({ orderStatus: 'Pending', $or: [{ 'verification.status': { $exists: false } }, { 'verification.status': 'running' }] }),
    OrderAlert.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$priority', n: { $sum: 1 } } }]),
    getInventoryInsights({ view: 'restock' }),
    AuditLog.find({}).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  const open = Object.fromEntries(ALERT_PRIORITIES.map((p) => [p, 0]));
  openByPriority.forEach((r) => { open[r._id] = r.n; });
  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    period: { from: from.toISOString(), to: to.toISOString() },
    automations: {
      autoConfirm: { enabled: settings.autoConfirm.enabled },
      riskDetection: { enabled: true },
      inventoryInsights: { enabled: true, periodDays: settings.inventory.periodDays },
    },
    orders: {
      autoConfirmed,
      needsReview: verifiedFailed,
      verifiedAwaitingAdmin: passedWaiting,
      awaitingVerification: notVerified,
    },
    alerts: { open, openTotal: open.high + open.medium + open.low },
    inventory: {
      lowStock: inventory.summary.lowStock,
      outOfStock: inventory.summary.outOfStock,
      restockRecommendations: inventory.summary.restockRecommendations,
      runningOut: inventory.summary.runningOut,
      fastSelling: inventory.summary.fastSelling,
      period: inventory.period,
    },
    recentActivity: recent.map(toAuditView),
  });
};

// GET /api/admin/automation/settings
export const getSettings = async (req, res) => res.json({ success: true, settings: await getAutomationSettings() });

// PATCH /api/admin/automation/settings  body: { autoConfirm?: { enabled }, risk?: {...}, inventory?: {...}, expectedVersion? }
export const patchSettings = async (req, res) => {
  const settings = await updateAutomationSettings(req.user, req.body);
  res.json({ success: true, message: 'Automation settings saved', settings });
};

// GET /api/admin/automation/exceptions?status=open|closed|all|resolved|dismissed|auto_resolved&priority=&from=&to=&page=&limit=
export const getExceptions = async (req, res) => {
  const status = String(req.query.status || 'open');
  if (!['open', 'closed', 'all', 'resolved', 'dismissed', 'auto_resolved'].includes(status)) throw new ApiError(400, 'Unknown status filter');
  const priority = String(req.query.priority || '');
  if (priority && !ALERT_PRIORITIES.includes(priority)) throw new ApiError(400, 'Priority must be low, medium or high');
  const rule = String(req.query.rule || '');
  if (rule && !/^[a-z_]{3,40}$/.test(rule)) throw new ApiError(400, 'Unknown rule');
  const dates = req.query.from || req.query.to ? range(req.query, 365) : {};
  const page = intParam(req.query.page, 1, 1, 1000, 'Page');
  const limit = intParam(req.query.limit, 20, 1, 50, 'Limit');
  const scan = await refreshAllAlerts({ force: req.query.refresh === '1' });
  const data = await listAlerts({ status, priority, rule, ...dates, page, limit });
  res.json({ success: true, generatedAt: new Date().toISOString(), scan, ...data });
};

// PATCH /api/admin/automation/exceptions/:id  body: { action: resolve|dismiss, note? }
export const updateException = async (req, res) => {
  const action = String(req.body?.action || '');
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  if (note.length > 300) throw new ApiError(400, 'The note can be at most 300 characters');
  const alert = await closeAlert(req.params.id, req.user, { action, note });
  res.json({ success: true, message: action === 'resolve' ? 'Alert marked as resolved' : 'Alert dismissed', alert });
};

// POST /api/admin/automation/exceptions/:id/explain — optional AI wording (falls back to the standard text)
export const explainException = async (req, res) => {
  const out = await explainAlert(req.params.id);
  res.json({ success: true, ...out });
};

// GET /api/admin/automation/orders/:id/verification
export const getOrderVerification = async (req, res) => {
  const order = await Order.findById(req.params.id).select('orderNumber orderStatus verification').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  const alerts = await OrderAlert.find({ order: order._id }).sort({ lastDetectedAt: -1 }).lean();
  res.json({
    success: true,
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    verification: toVerificationView(order.verification),
    alerts: alerts.map((a) => ({ id: String(a._id), rule: a.rule, priority: a.priority, title: a.title, reason: a.reason, recommendedAction: a.recommendedAction, status: a.status, lastDetectedAt: a.lastDetectedAt })),
  });
};

// POST /api/admin/automation/orders/:id/verify — re-run the checks (confirms only if automatic confirmation is on)
export const rerunVerification = async (req, res) => {
  await assertPendingForRerun(req.params.id);
  const result = await verifyOrder(req.params.id, { trigger: 'admin_rerun', admin: req.user });
  if (result.outcome === 'skipped') throw new ApiError(409, result.reason === 'in_progress' ? 'This order is being verified right now. Try again in a moment.' : 'This order can no longer be verified.', { code: 'VERIFY_SKIPPED', reason: result.reason });
  const order = await Order.findById(req.params.id).select('orderNumber orderStatus verification').lean();
  const messages = {
    confirmed: `Order ${order.orderNumber} passed every check and was confirmed automatically.`,
    passed: result.blockedBy === 'auto_confirm_disabled' ? 'All checks passed. Automatic confirmation is off — confirm the order manually.' : 'All checks passed, but a high-priority alert needs your review first.',
    failed: 'Some checks did not pass — see the details below.',
  };
  res.json({ success: true, outcome: result.outcome, message: messages[result.outcome], orderStatus: order.orderStatus, verification: toVerificationView(order.verification) });
};

// POST /api/admin/automation/verify-pending — verify Pending orders that were never verified (max 25 per call)
export const verifyPendingBacklog = async (req, res) => {
  const result = await verifyBacklog(req.user, { limit: 25 });
  res.json({ success: true, message: `${result.processed} order(s) checked`, result });
};

// GET /api/admin/automation/inventory?view=&periodDays=&search=
export const getInventoryInsightsHandler = async (req, res) => {
  const view = String(req.query.view || 'attention');
  if (!VIEWS.includes(view)) throw new ApiError(400, `View must be one of: ${VIEWS.join(', ')}`);
  const periodDays = req.query.periodDays ? intParam(req.query.periodDays, 30, 7, 180, 'Period') : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  res.json({ success: true, ...(await getInventoryInsights({ view, periodDays, search })) });
};

// GET /api/admin/automation/audit?action=&actorType=&page=&limit=
export const getAuditLog = async (req, res) => {
  const page = intParam(req.query.page, 1, 1, 1000, 'Page');
  const limit = intParam(req.query.limit, 25, 1, 100, 'Limit');
  const filter = {};
  const action = String(req.query.action || '');
  if (action) {
    if (!/^[a-z_.]{3,60}$/.test(action)) throw new ApiError(400, 'Unknown action');
    filter.action = action;
  }
  const actorType = String(req.query.actorType || '');
  if (actorType) {
    if (!['system', 'admin'].includes(actorType)) throw new ApiError(400, 'Actor must be system or admin');
    filter.actorType = actorType;
  }
  if (req.query.order) {
    if (!mongoose.isValidObjectId(req.query.order)) throw new ApiError(400, 'Invalid order id');
    filter.targetId = String(req.query.order);
  }
  const [rows, total] = await Promise.all([AuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), AuditLog.countDocuments(filter)]);
  res.json({ success: true, entries: rows.map(toAuditView), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
};
