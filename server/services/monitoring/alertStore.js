import SystemAlert, { CATEGORIES, SEVERITIES } from '../../models/SystemAlert.js';
import ApiError from '../../utils/ApiError.js';
import { MONITORING_RULES, monitoringSettings } from '../../config/monitoring.js';
import { actorOf, audit } from '../auditService.js';
import { SIGNALS } from './signals.js';

/* Turns findings into incidents: one ongoing document per fingerprint (docs/MONITORING.md, "An alert's life"). */
const DUPLICATE = 11000;
const CLOSED = ['resolved', 'dismissed', 'auto_resolved'];
const shown = ({ signal, subject, category, severity, rank, title, what, why, action, reference, size }) => ({ signal, subject, category, severity, rank, title, what, why, action, size, ...(reference ? { reference } : {}) });
const confirmationsFor = (f) => SIGNALS[f.signal].confirm || 1;

/** Closed by an admin: finished records open it again when more are added, a lasting problem when it stays or gets worse (unless dismissed) */
const opensAgain = (doc, f, now) => {
  if (!['resolved', 'dismissed'].includes(doc.status)) return false;
  if (SIGNALS[f.signal].records) return f.size > (doc.closedSize ?? doc.size);
  if (doc.status === 'dismissed') return false;
  return f.rank > doc.rank || now - doc.closedAt.getTime() > monitoringSettings().reminderMs;
};

const seeAgain = async (f, now) => {
  const before = await SystemAlert.findOneAndUpdate({ fingerprint: f.fingerprint, ongoing: true }, { $set: { ...shown(f), lastDetectedAt: new Date(now) }, $inc: { occurrences: 1 } }, { returnDocument: 'before', runValidators: true }).lean();
  if (!before) return false;
  if (before.status === 'watching' && before.occurrences + 1 >= confirmationsFor(f)) await SystemAlert.updateOne({ _id: before._id, status: 'watching' }, { $set: { status: 'open' } });
  if (opensAgain(before, f, now)) await SystemAlert.updateOne({ _id: before._id, status: before.status }, { $set: { status: 'open', 'mail.again': true }, $unset: { closedAt: '', closedBy: '', closedByName: '', closingNote: '', closedSize: '', acknowledgedAt: '' } });
  return true;
};

const record = async (f, now) => {
  if (await seeAgain(f, now)) return;
  const at = new Date(now);
  try {
    // Back soon after it ended by itself: still the same incident
    const same = await SystemAlert.findOneAndUpdate(
      { fingerprint: f.fingerprint, ongoing: false, status: 'auto_resolved', closedAt: { $gte: new Date(now - MONITORING_RULES.reopenMs) } },
      { $set: { ...shown(f), ongoing: true, status: 'open', lastDetectedAt: at, 'mail.again': true, closingNote: '' }, $inc: { occurrences: 1 }, $unset: { closedAt: '', acknowledgedAt: '' } },
      { sort: { closedAt: -1 } }
    ).lean();
    if (same) return;
    const recurrence = await SystemAlert.countDocuments({ fingerprint: f.fingerprint });
    await SystemAlert.create({ ...shown(f), fingerprint: f.fingerprint, status: confirmationsFor(f) > 1 ? 'watching' : 'open', ongoing: true, recurrence, firstDetectedAt: at, lastDetectedAt: at });
  } catch (err) {
    if (err?.code !== DUPLICATE) throw err;
    await seeAgain(f, now); // another check stored it at the same moment
  }
};

/** Stores what a check found, and closes what it looked at and did not find any more. */
export const applyFindings = async ({ findings, covers }, now) => {
  for (const f of findings) await record(f, now);
  const found = new Set(findings.map((f) => f.fingerprint));
  for (const a of await SystemAlert.find({ ongoing: true }).limit(1000).lean()) {
    if (found.has(a.fingerprint) || !SIGNALS[a.signal] || !covers(a)) continue;
    if (now - a.lastDetectedAt.getTime() < (SIGNALS[a.signal].holdMs || 0)) continue;
    const unchanged = { _id: a._id, ongoing: true, status: a.status, lastDetectedAt: a.lastDetectedAt };
    if (a.status === 'watching') await SystemAlert.deleteOne(unchanged); // seen once only, never became an alert
    else if (a.status === 'open') await SystemAlert.updateOne(unchanged, { $set: { ongoing: false, status: 'auto_resolved', closedAt: new Date(now), closingNote: 'The problem is no longer detected.' } });
    else await SystemAlert.updateOne(unchanged, { $set: { ongoing: false } });
  }
};

/** An incident that is already over, kept for the history (the server itself e-mailed the admin during it). */
export const recordFinished = async (f, { from, to }) => {
  await SystemAlert.updateOne(
    { fingerprint: `${f.signal}:${from.toISOString()}` },
    { $setOnInsert: { ...shown(f), ongoing: false, status: 'auto_resolved', firstDetectedAt: from, lastDetectedAt: to, closedAt: to, closingNote: 'Recorded after the outage ended.', 'mail.status': 'host' } },
    { upsert: true, runValidators: true }
  );
};

// ---------------------------------------------------------------- admin
const view = (a) => ({
  id: String(a._id),
  signal: a.signal,
  category: a.category,
  severity: a.severity,
  title: a.title,
  what: a.what,
  why: a.why,
  recommendedAction: a.action,
  reference: a.reference?.to ? { to: a.reference.to, label: a.reference.label } : null,
  status: a.status,
  stillDetected: a.ongoing,
  occurrences: a.occurrences,
  recurrence: a.recurrence,
  affected: a.size,
  firstDetectedAt: a.firstDetectedAt,
  lastDetectedAt: a.lastDetectedAt,
  acknowledgedAt: a.acknowledgedAt || null,
  acknowledgedByName: a.acknowledgedAt ? a.acknowledgedByName : '',
  closedAt: a.closedAt || null,
  closedByName: a.closedByName || '',
  closingNote: a.closingNote || '',
  mail: { status: a.mail?.status || 'none', sentAt: a.mail?.sentAt || null, sent: a.mail?.sent || 0, error: a.mail?.error || '' },
});

const oneOf = (value, list, what) => {
  const v = String(value ?? '');
  if (v && !list.includes(v)) throw new ApiError(400, `Unknown ${what}`);
  return v;
};
const whole = (value, fallback, max, what) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, `${what} must be a whole number from 1 to ${max}`);
  return n;
};

export const listSystemAlerts = async (query = {}) => {
  const status = oneOf(query.status, ['open', 'closed', 'all', ...CLOSED], 'status filter') || 'open';
  const severity = oneOf(query.severity, SEVERITIES, 'severity');
  const category = oneOf(query.category, CATEGORIES, 'category');
  const page = whole(query.page, 1, 1000, 'Page');
  const limit = whole(query.limit, 10, 50, 'Limit');
  const states = { all: { $ne: 'watching' }, closed: { $in: CLOSED } };
  const filter = { status: states[status] || status, ...(severity ? { severity } : {}), ...(category ? { category } : {}) };
  // Open ones by importance, closed ones by time
  const sort = status === 'open' ? { rank: -1, lastDetectedAt: -1, _id: -1 } : { lastDetectedAt: -1, _id: -1 };
  const [rows, total] = await Promise.all([SystemAlert.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean(), SystemAlert.countDocuments(filter)]);
  return { alerts: rows.map(view), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } };
};

export const countOpenSystemAlerts = async () => {
  const open = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const r of await SystemAlert.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$severity', n: { $sum: 1 } } }])) open[r._id] = r.n;
  return { ...open, total: Object.values(open).reduce((a, b) => a + b, 0) };
};

const load = async (id) => {
  const a = await SystemAlert.findOne({ _id: id, status: { $ne: 'watching' } }).lean();
  if (!a) throw new ApiError(404, 'Alert not found');
  return a;
};
export const getSystemAlert = async (id) => view(await load(id));

const DONE = { acknowledge: 'acknowledged', resolve: 'resolved', dismiss: 'dismissed' };

/** acknowledge (stays open, no more reminders), resolve or dismiss. A second click changes nothing. */
export const updateSystemAlert = async (id, admin, { action, note = '' }) => {
  if (typeof action !== 'string' || !Object.hasOwn(DONE, action)) throw new ApiError(400, 'Action must be acknowledge, resolve or dismiss');
  const alert = await load(id);
  const byName = String(admin.name || 'Admin').slice(0, 80);
  const at = new Date();
  const updated = action === 'acknowledge'
    ? await SystemAlert.findOneAndUpdate({ _id: id, status: 'open', acknowledgedAt: null }, { $set: { acknowledgedAt: at, acknowledgedByName: byName } }, { returnDocument: 'after' }).lean()
    : await SystemAlert.findOneAndUpdate({ _id: id, status: 'open' }, { $set: { status: DONE[action], closedAt: at, closedBy: admin._id, closedByName: byName, closingNote: note, closedSize: alert.size } }, { returnDocument: 'after', runValidators: true }).lean();
  if (!updated) {
    const { status } = await load(id);
    throw new ApiError(409, status === 'open' ? 'This alert is already acknowledged.' : `This alert is already ${status.replace('_', ' ')}.`, { code: 'ALERT_CLOSED', status });
  }
  await audit({
    action: `system_alert.${DONE[action]}`,
    actor: actorOf(admin),
    targetType: 'system_alert',
    targetId: updated._id,
    targetLabel: updated.title,
    summary: `${updated.title}${note ? ` — ${note}` : ''}`,
    details: { signal: updated.signal, severity: updated.severity },
  });
  return view(updated);
};
